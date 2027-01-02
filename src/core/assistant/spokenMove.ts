/**
 * What can be said at the board, in English, and which of it was said.
 *
 * Nothing is written down by a recognizer. Every legal move has a list of sentences that mean it, the model gives every
 * sentence a score for how well it fits the sound (moveEars-worker.ts), and the best one wins. This file makes the
 * sentences and reads the scores; it never sees the sound. The parser of the typed chat stays in voiceChess.ts.
 */
import { BISHOP, F_CAPTURE, F_CASTLE, KING, KNIGHT, PAWN, Position, QUEEN, ROOK, moveFrom, movePromo, moveTo, squareName } from '../chess.ts';

export interface SpokenOption {
  uci: string;
  san: string;
}
export type SpokenCommand = 'no' | 'yes' | 'undo' | 'back' | 'forward' | 'flip' | 'repeat' | 'stop' | 'sleep' | 'wake' | 'cancel';

/** One thing the user may mean, with all the sentences for it. */
export type Meaning =
  /** `fix`: "no, golf five", a move in the position before the last one */
  | ({ kind: 'move' | 'fix' } & SpokenOption)
  | { kind: 'command'; command: SpokenCommand }
  | { kind: 'answer'; index: number }
  /** half a move ("knight takes"), or no move at all: a breath, talk */
  | { kind: 'half' | 'nothing' };
export type Sayable = Meaning & { say: string[] };
export type Scored = Meaning & { score: number };

const PIECE: Record<number, string> = { [PAWN]: 'pawn', [KNIGHT]: 'knight', [BISHOP]: 'bishop', [ROOK]: 'rook', [QUEEN]: 'queen', [KING]: 'king' };
const NATO: Record<string, string> = { a: 'alpha', b: 'bravo', c: 'charlie', d: 'delta', e: 'echo', f: 'foxtrot', g: 'golf', h: 'hotel' };
const DIGITS = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight'];
const QUIET = ['', 'to', 'goes to', 'moves to'];
const TAKES = ['takes', 'captures', 'take', 'capture', 'takes on'];
const COMMANDS: Record<SpokenCommand, string[]> = {
  no: ['no'],
  yes: ['yes'],
  undo: ['undo', 'undo move', 'undo that', 'take back', 'takeback'],
  back: ['back', 'go back'],
  forward: ['forward', 'go forward'],
  flip: ['flip board', 'flip the board'],
  repeat: ['repeat', 'repeat move', 'repeat last move', 'say again', 'say that again'],
  stop: ['stop listening'],
  sleep: ['sleep', 'go to sleep'],
  wake: ['wake up'],
  cancel: ['cancel'],
};
const ORDER = ['first', 'second', 'third', 'fourth', 'fifth', 'sixth', 'seventh', 'eighth'];
/** What the model prefers to write for breaths, noise and talk in any language (measured on recordings). */
const NOTHING = ['', '.', ',', 'and', 'so', 'you', 'x', 'oh', 'um', 'hmm', 'okay', 'yeah', 'thank you'];
const HALF = [...Object.values(PIECE).flatMap((p) => [p, `${p} takes`, `${p} to`, ...[...'abcdefgh'].map((f) => `${p} ${f}`)]), 'takes', ...[...'abcdefgh'].flatMap((f) => [f, `${f} takes`])];

/** A word before the move that helps the model expect chess. */
export const HINT = 'knight f3, bishop takes c6, castle';

const join = (...parts: string[]) => parts.filter(Boolean).join(' ');
const fileWays = (f: string) => [f, NATO[f]];
const squareWays = (sq: string) => [sq, `${NATO[sq[0]]} ${sq[1]}`, `${NATO[sq[0]]} ${DIGITS[Number(sq[1])]}`];

function waysToSay(pos: Position, m: number): string[] {
  const out = new Set<string>();
  const from = squareName(moveFrom(m));
  const to = squareName(moveTo(m));
  if (m & F_CASTLE) {
    const long = to[0] === 'c' || to[0] === 'a';
    for (const c of ['castle', 'castles', 'castling']) {
      out.add(c);
      for (const s of long ? ['long', 'queen side', 'queenside'] : ['short', 'king side', 'kingside']) out.add(`${c} ${s}`).add(`${s} ${c}`);
    }
    return [...out];
  }
  const name = PIECE[pos.board[moveFrom(m)] & 7];
  const pawn = name === 'pawn';
  const promo = movePromo(m);
  // "c8" alone means the queen
  const ends = promo ? [...(promo === QUEEN ? [''] : []), ...['', 'equals', 'promotes to'].map((w) => join(w, PIECE[promo]))] : [''];
  const links = [...QUIET, ...(m & F_CAPTURE ? TAKES : [])];
  const start = [from, `${NATO[from[0]]} ${from[1]}`];
  for (const end of ends) {
    for (const sq of squareWays(to)) {
      const target = join(sq, end);
      for (const link of links) {
        const take = TAKES.includes(link);
        out.add(join(name, link, target));
        for (const s of start) out.add(join(s, link, target));
        if (take) out.add(join(link, target));
        if (pawn) {
          if (!link) out.add(target);
          // "d takes c4", and "d c4" for the same
          if (take || (!link && m & F_CAPTURE)) for (const f of fileWays(from[0])) out.add(join(f, link, target)).add(join(f, 'pawn', link, target));
        } else for (const s of [...fileWays(from[0]), ...start]) out.add(join(name, s, link, target));
      }
      if (!pawn) out.add(`${name} from ${from} to ${target}`);
    }
  }
  return [...out];
}

/** Every legal move in `fen` with the ways to say it. */
export function sayableMoves(fen: string): Array<Extract<Sayable, SpokenOption>> {
  const pos = Position.fromFen(fen);
  return pos.legalMoves().map((m) => ({ kind: 'move', uci: pos.moveToUci(m), san: pos.san(m), say: waysToSay(pos, m) }));
}

const command = (c: SpokenCommand): Sayable => ({ kind: 'command', command: c, say: COMMANDS[c] });
const numbers = DIGITS.slice(1, 4);
/** Numbers mean something only while a question is open; otherwise "three" would be taken for h3. */
const nothing = (more: readonly string[] = numbers): Sayable => ({ kind: 'nothing', say: [...NOTHING, ...more] });

export interface Situation {
  fen: string;
  /** the position before the last move, when that move was said and "no" may take it back */
  before?: string | null;
  /** the options of an open question */
  question?: readonly SpokenOption[] | null;
  /** "d3?" is open: everything can be said, and "no, golf five" is a move of this position */
  confirming?: boolean;
  /** it only listens for "wake up" */
  asleep?: boolean;
}

/** Everything that can be said in this situation. */
export function sayable({ fen, before, question, confirming, asleep }: Situation): Sayable[] {
  // asleep, the other commands are there only to compare: "wake up" must be the best of them
  if (asleep) return [nothing(), ...(['wake', 'undo', 'back', 'forward', 'sleep', 'no', 'stop'] as const).map(command)];
  if (question) {
    const all = sayableMoves(fen);
    const own = (i: number, part: (uci: string) => string) => (question.every((o, k) => k === i || part(o.uci) !== part(question[i].uci)) ? part(question[i].uci) : '');
    return [
      ...question.map((o, index): Sayable => {
        const say = [DIGITS[index + 1], `number ${DIGITS[index + 1]}`, ORDER[index], `${ORDER[index]} one`];
        // the one letter that only this option has
        for (const f of [own(index, (u) => u[2]), own(index, (u) => u[0])]) if (f) say.push(...fileWays(f));
        const promo = own(index, (u) => u[4] ?? '');
        if (promo) say.push({ q: 'queen', r: 'rook', b: 'bishop', n: 'knight' }[promo]!);
        return { kind: 'answer', index, say: [...say, ...(all.find((m) => m.uci === o.uci)?.say ?? [])] };
      }),
      { kind: 'command', command: 'cancel', say: [...COMMANDS.cancel, ...COMMANDS.no] },
      ...(['repeat', 'stop', 'sleep'] as const).map(command),
      nothing([]),
    ];
  }
  const withNo = (say: string[]) => say.flatMap((s) => [`no ${s}`, `no, ${s}`]);
  return [
    ...sayableMoves(fen).map((m) => (confirming ? { ...m, say: [...m.say, ...withNo(m.say)] } : m)),
    // "no, golf five"
    ...(before && !confirming ? sayableMoves(before).map((m): Sayable => ({ ...m, kind: 'fix', say: withNo(m.say) })) : []),
    ...(['no', 'yes', 'undo', 'back', 'forward', 'flip', 'repeat', 'stop', 'sleep', 'wake'] as const).map(command),
    { kind: 'half', say: HALF },
    nothing(),
  ];
}

/** All different sentences, to be scored in one go. */
export const sentencesOf = (things: readonly Sayable[]): string[] => [...new Set(things.flatMap((t) => t.say))];

// ---------------------------------------------------------------------------
// This user's voice

/**
 * One number for each file a to h: how much more often this voice means that letter than the model hears it. They are
 * learned from moves the user kept, and they are all that is ever stored about the voice.
 */
export type VoiceLetters = readonly number[];
export const NO_LETTERS: VoiceLetters = [0, 0, 0, 0, 0, 0, 0, 0];
/** the model is surer of itself than it should be */
const TRUST = 0.6;
const LEARN = 0.75;
const FORGET = 0.015;
const LETTER_LIMIT = 2;

const letterOf = (t: Meaning): number => ((t.kind === 'move' || t.kind === 'fix') && !t.san.startsWith('O') ? t.uci.charCodeAt(2) - 97 : -1);
export const isVoiceLetters = (v: unknown): v is VoiceLetters => Array.isArray(v) && v.length === 8 && v.every((x) => typeof x === 'number' && Math.abs(x) <= LETTER_LIMIT);

/** One step towards hearing `uci` in what was scored like this. A move that was clear anyway changes nothing. */
export function learnLetters(letters: VoiceLetters, heard: readonly Scored[], uci: string): VoiceLetters {
  const moves = heard.filter((t) => t.kind === 'move' && Number.isFinite(t.score));
  const right = moves.find((t) => t.kind === 'move' && t.uci === uci);
  if (!right || letterOf(right) < 0) return letters;
  // `score` already contains the letters
  const best = Math.max(...moves.map((t) => t.score));
  const p = moves.map((t) => Math.exp(TRUST * (t.score - best)));
  const all = p.reduce((a, b) => a + b, 0);
  const out = letters.map((v) => v * (1 - FORGET));
  out[letterOf(right)] += LEARN;
  moves.forEach((t, i) => {
    if (letterOf(t) >= 0) out[letterOf(t)] -= (LEARN * p[i]) / all;
  });
  return out.map((v) => Math.round(Math.max(-LETTER_LIMIT, Math.min(LETTER_LIMIT, v)) * 1000) / 1000);
}

// ---------------------------------------------------------------------------
// Reading the scores

const sum = (v: readonly number[]) => {
  const top = Math.max(...v);
  return top === -Infinity ? top : top + Math.log(v.reduce((a, x) => a + Math.exp(x - top), 0));
};

/** Below this it is nothing we know. Real moves: -7.7 or higher, talk: -8.0 or lower. */
export const LIMIT = -9;
/** "Nothing" and half a move may be this much ahead of a move that was not said well, but not more. */
const NOTHING_AHEAD = 1;
const HALF_AHEAD = 3.5;
/** "Nothing" above this is a breath or a noise (-1 to -4.1), not a move that was not understood (-4.3 or lower). */
const NOISE = -4.2;
/** A move that is not clear enough to play is worth the question "d3?" above this, with "nothing" at most so much ahead. */
const ASK_LIMIT = -18;
const ASK_NOTHING_AHEAD = 3.5;

export interface Heard {
  /** what it can be, best first; empty when it is no move and no command */
  said: Scored[];
  /** when `said` is empty: the moves it may have been, best first, to ask about */
  maybe: Scored[];
  /** it sounds like half a move: the rest may still come */
  half: boolean;
  /** nothing was said, so there is nothing to ask for again */
  noise: boolean;
}

/** What was said. The chance of a meaning is the sum over its sentences. */
export function readScores(things: readonly Sayable[], sentences: readonly string[], scores: readonly number[], letters: VoiceLetters = NO_LETTERS): Heard {
  const at = new Map(sentences.map((s, i) => [s, scores[i]]));
  const all = things.map(({ say, ...t }): Scored => ({ ...t, score: sum(say.map((s) => at.get(s) ?? -Infinity)) }));
  const of = (kind: Meaning['kind']) => Math.max(-Infinity, ...all.filter((t) => t.kind === kind).map((t) => t.score));
  const heard = all.filter((t) => t.kind !== 'nothing' && t.kind !== 'half' && t.score > -Infinity);
  const best = Math.max(-Infinity, ...heard.map((t) => t.score));
  const [half, none] = [of('half'), of('nothing')];
  const waits = half > Math.max(best, none, LIMIT);
  const said = heard.map((t) => ({ ...t, score: t.score + (letters[letterOf(t)] ?? 0) / TRUST })).sort((a, b) => b.score - a.score);
  if (best >= LIMIT && none <= best + NOTHING_AHEAD && half <= best + HALF_AHEAD) return { said, maybe: [], half: waits, noise: false };
  const ask = said[0]?.kind === 'move' && best > ASK_LIMIT && none <= best + ASK_NOTHING_AHEAD && half <= best + HALF_AHEAD;
  return { said: [], maybe: ask ? said.filter((t) => t.kind === 'move') : [], half: waits, noise: none > NOISE };
}
