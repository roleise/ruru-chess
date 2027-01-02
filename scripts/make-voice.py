"""
The voice that says the moves (src/web/speech.ts): every phrase of the game, said once by Kokoro-82M (Apache-2.0,
https://huggingface.co/onnx-community/Kokoro-82M-v1.0-ONNX) and written one after the other in src/data/voice/moves.ogg
(Opus), with the place of each one in moves.json. It takes an hour or two.

Usage: python scripts/make-voice.py <folder of Kokoro: onnx/model.onnx, tokenizer.json, voices/> [voice]
Needs numpy, onnxruntime and ffmpeg.
"""
import json
import os
import re
import subprocess
import sys
from concurrent.futures import ThreadPoolExecutor

import numpy as np
import onnxruntime as ort

RATE = 24000
LETTERS = dict(a='ˈA', b='bˈi', c='sˈi', d='dˈi', e='ˈi', f='ˈɛf', g='ʤˈi', h='ˈAʧ')
DIGITS = dict(zip('12345678', ['wˈʌn', 'tˈu', 'θɹˈi', 'fˈɔɹ', 'fˈIv', 'sˈɪks', 'sˈɛvən', 'ˈAt']))
PIECES = dict(N='knight', B='bishop', R='rook', Q='queen', K='king')
WORDS = dict(
    knight='nˈIt', bishop='bˈɪʃəp', rook='ɹˈʊk', queen='kwˈin', king='kˈɪŋ', takes='tˈAks', to='tə', check='ʧˈɛk', checkmate='ʧˈɛkmˌAt',
    castles='kˈæsᵊlz', kingside='kˈɪŋsˌId', queenside='kwˈinsˌId', promotes='pɹəmˈOts', say='sˈA', which='wˈɪʧ',
    yes='jˈɛs', no='nˈO', one='wˈʌn', two='tˈu', three='θɹˈi', moves='mˈuvz', yet='jˈɛt', it='ɪt', its='ɪts', move='mˈuv', now='nˈW',
    taken='tˈAkən', back='bˈæk', again='əɡˈɛn', cancelled='kˈænsᵊld', catch='kˈæʧ', that='ðˈæt', your='jʊɹ',
    **{'is': 'ɪz', 'or': 'ɔɹ', 'not': 'nˈɑt', "didn't": 'dˈɪdᵊnt'},
)
FILES, RANKS = 'abcdefgh', '12345678'
SQUARES = [f + r for f in FILES for r in RANKS]
UNCLEAR = {
    '': 'fxe4 Na4 Nxa3 Nxe4 Bxe4 Rxa6 Kxa3 N2xe4 N3xe4 N5xe4 Ndxe3 Ndxe4 Nfxe4 Ngxe5 Ngxh8 '
    'R8xe4 Rah6 Rdxe3 Rdxe4 Rexe4 Rfxe4 Rgxe4 Rhh5 Qaxe4 Qdxe4 Qexe4 Qfxe3 Qhe4',
    '!': 'N4xe6 N5xe6 Nfxe3 Nfxe5 Nfxe6 Qexe3 Qexe5 Qexe6 Qfxe6',
}


def phrases() -> dict[str, str]:
    """name in moves.json -> what is said. A move is said in one breath: put together from pieces it sounds like a robot.
    What stands before | is said but not kept: "check" is the end of a move, not a new sentence."""
    p = {}
    for s in SQUARES:
        p[s] = f'{s}.'
        for k, piece in PIECES.items():
            p[k + s] = f'{piece} {s}.'
            p[f'{k}x{s}'] = f'{piece} takes {s}.'
        # when two of them can go there: "knight b to d7", "rook 1 takes e2" (and two queens, by file)
        f, r = FILES.index(s[0]), RANKS.index(s[1])
        which = dict(
            N=[c for i, c in enumerate(FILES) if abs(i - f) in (1, 2)] + [c for i, c in enumerate(RANKS) if abs(i - r) in (1, 2) and 0 <= 2 * r - i < 8],
            R=[*FILES, *(c for c in RANKS if c != s[1] and 0 < r < 7)],
            Q=FILES,
        )
        for k, marks in which.items():
            for c in marks:
                p[k + c + s] = f'{PIECES[k]} {c} to {s}.'
                p[f'{k}{c}x{s}'] = f'{PIECES[k]} {c} takes {s}.'
    for i, f in enumerate(FILES):
        for g in FILES[max(0, i - 1):i] + FILES[i + 1:i + 2]:
            for r in RANKS:
                p[f'{f}x{g}{r}'] = f'{f} takes {g}{r}.'
    for name in [m for m in p if re.fullmatch('([a-h]x)?[a-h][18]', m)]:
        for k in 'QRBN':
            p[f'{name}={k}'] = p[name].replace('.', f', promotes to {PIECES[k]}.')
    # what is left is put together after all: "queen 4 to" + "e1", or word by word
    for k in 'QB':
        for c in RANKS if k == 'Q' else FILES + RANKS:
            p[f'{k}{c}-'] = f'{PIECES[k]} {c} to,'
            p[f'{k}{c}x'] = f'{PIECES[k]} {c} takes,'
    for k in 'QRBN':
        p[f'{k}-'] = f'{PIECES[k]},'
    p.update({'-': 'to,', 'x': 'takes,', '+': 'rook takes e8, | check.', '#': 'rook takes e8, | checkmate.', 'O-O': 'castles kingside.', 'O-O-O': 'castles queenside.'})
    p.update({'yes-no': 'yes, or no?', 'one': 'one,', 'two': 'two,', 'three': 'three,', 'which': 'which one?'})
    p.update({'no-moves': 'no moves yet.', 'not-now': 'it is not your move now.', 'back': 'taken back.', 'back-again': 'taken back. say it again.'})
    p.update({'cancelled': 'cancelled.', 'again': "didn't catch that. say again."})
    # said like the others, these sound like another square: a3, c4 ("takes e4"), "queen a". A small pause or another end helps
    for k in ('Ke3', 'Ke8', 'Qe3'):
        p[k] = p[k].replace(' ', ', ')
    for k in p:
        if k.startswith('Qe') and len(k) > 3:
            p[k] = p[k].replace(' e ', ' e, ')
    p['Qee3'] = 'queen e, to, e3.'
    for end, names in UNCLEAR.items():
        for k in names.split():
            p[k] = p[k][:-1] + end
    return p


def phonemes(text: str) -> str:
    out = []
    for w in re.findall(r"[a-z']+|[1-8]|[.,?!]", re.sub(r'\b([a-h])([1-8])\b', r'\1 \2', text)):
        if w in '.,?!':
            out[-1] += w
        else:
            out.append(LETTERS.get(w) or DIGITS.get(w) or WORDS[w])
    # "to" before a vowel
    return re.sub(r'tə (?=ˈ[Aiɛ])', 'tʊ ', ' '.join(out))


class Kokoro:
    def __init__(self, folder: str, voice: str, threads: int = 4):
        o = ort.SessionOptions()
        o.intra_op_num_threads = threads
        self.net = ort.InferenceSession(f'{folder}/onnx/model.onnx', o, providers=['CPUExecutionProvider'])
        self.signs = json.load(open(f'{folder}/tokenizer.json', encoding='utf8'))['model']['vocab']
        self.style = np.fromfile(f'{folder}/voices/{voice}.bin', dtype='f4').reshape(-1, 1, 256)

    def say(self, text: str, speed: float = 1.0) -> np.ndarray:
        before, cut, after = text.partition('|')
        ids = [self.signs[c] for c in phonemes(before + after)]
        x = self.net.run(None, dict(input_ids=[[0, *ids, 0]], style=self.style[len(ids)], speed=np.array([speed], 'f4')))[0].reshape(-1)
        # only the voice: a breath before it and its end
        loud = np.flatnonzero(np.abs(x) > 0.015 * np.abs(x).max())
        if cut:
            # at the longest silence near the middle
            place = (loud[:-1] - loud[0]) / (loud[-1] - loud[0])
            loud = loud[np.argmax(np.diff(loud) * ((place > 0.5) & (place < 0.8))) + 1 :]
        x = x[max(0, loud[0] - RATE // 50): loud[-1] + RATE // 25].copy()
        n = RATE // 200
        x[:n] *= np.linspace(0, 1, n)
        x[-n * 4:] *= np.linspace(1, 0, n * 4)
        return x


def even(clips: dict[str, np.ndarray]) -> None:
    """all equally loud"""
    power = {k: np.sqrt(np.mean(np.sort(x**2)[-len(x) // 2:])) for k, x in clips.items()}
    level = float(np.median(list(power.values())))
    for k, x in clips.items():
        x *= level / power[k]
    top = max(np.abs(x).max() for x in clips.values())
    for x in clips.values():
        x *= 0.89 / top


def opus(x: np.ndarray) -> bytes:
    cmd = ['ffmpeg', '-v', 'error', '-f', 'f32le', '-ar', str(RATE), '-ac', '1', '-i', 'pipe:0', '-map_metadata', '-1', '-fflags', '+bitexact', '-flags:a', '+bitexact']
    cmd += ['-c:a', 'libopus', '-b:a', '20k', '-frame_duration', '60', '-f', 'ogg', 'pipe:1']
    return subprocess.run(cmd, input=x.astype('<f4').tobytes(), capture_output=True, check=True).stdout


def write(clips: dict[str, np.ndarray], voice: str) -> None:
    even(clips)
    out = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), 'src', 'data', 'voice')
    os.makedirs(out, exist_ok=True)
    data, places = [], {}
    at = 0
    with ThreadPoolExecutor() as pool:
        for name, b in zip(clips, pool.map(opus, clips.values())):
            places[name] = [at, len(b)]
            data.append(b)
            at += len(b)
    open(f'{out}/moves.ogg', 'wb').write(b''.join(data))
    json.dump(dict(voice=f'Kokoro-82M {voice}', clips=places), open(f'{out}/moves.json', 'w', newline='\n'), separators=(',', ':'))
    print(len(clips), 'phrases,', round(sum(map(len, clips.values())) / RATE), 'seconds,', at, 'bytes')


if __name__ == '__main__':
    voice = sys.argv[2] if len(sys.argv) > 2 else 'af_heart'
    k = Kokoro(sys.argv[1], voice)
    write({name: k.say(text) for name, text in phrases().items()}, voice)
