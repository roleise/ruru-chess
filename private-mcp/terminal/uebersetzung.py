"""Lokale Schachübersetzung mit dem installierten Glossar und der geprüften Zugroutine."""
import importlib.util
import json
from pathlib import Path
import re
import sys

MODEL = 'mlx-community--Qwen3.5-4B-OptiQ-4bit'
BASE = Path(__file__).resolve().parent / 'tools' / 'schach-workflow'
if not BASE.is_dir():
    BASE = Path.home() / 'schach-workflow'
SPEC = importlib.util.spec_from_file_location('schach_workflow', BASE / 'schach_workflow.py')
workflow = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(workflow)
original_blocks = workflow.translation_blocks

# Nur die eindeutigen Fachausdrücke schützen. Ein gewöhnlicher Abtausch bleibt "exchange".
TERMS = {
    'en-de': [
        (r'\bWhite offers an exchange sacrifice\b', 'Weiß bietet ein Qualitätsopfer an'),
        (r'\bBlack offers an exchange sacrifice\b', 'Schwarz bietet ein Qualitätsopfer an'),
        (r'\bWhite wins the exchange\b', 'Weiß gewinnt die Qualität'),
        (r'\bBlack wins the exchange\b', 'Schwarz gewinnt die Qualität'),
        (r'\bWhite pins the knight\b', 'Weiß fesselt den Springer'),
        (r'\bBlack pins the knight\b', 'Schwarz fesselt den Springer'),
        (r'\bthe knight is pinned\b', 'der Springer ist gefesselt'),
        (r'\bwins the exchange\b', 'gewinnt die Qualität'),
        (r'\bwin the exchange\b', 'die Qualität gewinnen'),
        (r'\bloses the exchange\b', 'verliert die Qualität'),
        (r'\bexchange sacrifice\b', 'Qualitätsopfer'),
        (r'\bexchange gain\b', 'Qualitätsgewinn'),
        (r'\bthe exchange\b', 'die Qualität'),
        (r'\bpawn units\b', 'Bauerneinheiten'),
        (r'\bcentipawns\b', 'Hundertstelbauern'),
    ],
    'de-en': [
        (r'\bgewinnt Weiß die Qualität\b', 'White wins the exchange'),
        (r'\bgewinnt Schwarz die Qualität\b', 'Black wins the exchange'),
        (r'\bWeiß gewinnt die Qualität\b', 'White wins the exchange'),
        (r'\bSchwarz gewinnt die Qualität\b', 'Black wins the exchange'),
        (r'\bgewinnt die Qualität\b', 'wins the exchange'),
        (r'\bverliert die Qualität\b', 'loses the exchange'),
        (r'\bQualitätsopfer\b', 'exchange sacrifice'),
        (r'\bQualitätsgewinn\b', 'gain of the exchange'),
        (r'\bBauerneinheiten\b', 'pawn units'),
        (r'\bHundertstelbauern\b', 'centipawns'),
    ],
}


def protected_blocks(text, direction):
    blocks = list(original_blocks(text, direction))
    for index, (start, end, value) in enumerate(blocks):
        source = text[start:end]
        for match in workflow.EVALUATION_QUANTITY.finditer(source):
            number, unit = match.groups()
            if unit.casefold() in ('bauerneinheiten', 'pawn units'):
                target = 'pawn units' if direction == 'de-en' else 'Bauerneinheiten'
                value = value.replace(number + (' pawns' if direction == 'de-en' else ' Bauern'), number + ' ' + target)
        blocks[index] = (start, end, value)
    for pattern, replacement in TERMS[direction]:
        for match in re.finditer(pattern, text, re.IGNORECASE):
            if any(start < match.end() and end > match.start() for start, end, _ in blocks):
                continue
            value = replacement
            if match.start() == 0:
                value = replacement[0].upper() + replacement[1:]
            blocks.append((match.start(), match.end(), value))
    yield from sorted(blocks)


def translate(text, direction):
    if direction not in TERMS or not text.strip():
        raise ValueError('Bitte Übersetzungsrichtung und Text angeben.')
    if len(text) > 4200:
        raise ValueError('Bitte höchstens 4.200 Zeichen je Auftrag senden.')
    # Diese Ergänzung lebt nur im kurzlebigen Übersetzungsprozess.
    workflow.translation_blocks = protected_blocks
    glossary = (BASE / 'schach-glossar.md').read_text(encoding='utf-8')
    parts = []
    for chunk in workflow.chunks(text, limit=900):
        metrics = {}
        output = workflow.translate(chunk, direction, glossary, MODEL, metrics)
        # Bei einer Wiederholung kann das Modell die Prüfhinweise mitübersetzen.
        # Einen solchen Zusatz nur als eigenständige Schlusszeile entfernen.
        instruction = r'(?im)^\s*(?:copy all (?:the )?placeholders|kopiere alle (?:zugblock-?)?platzhalter|do not add your own moves|füge keine eigenen züge|preserve the bracket sequence)\b'
        extra = re.search(instruction, output)
        if extra and not re.search(instruction, chunk):
            output = output[:extra.start()].rstrip()
        if not output or workflow.MARKER.search(output) or re.search(instruction, output):
            raise ValueError('Die Übersetzung enthält unerwartete Prüfhinweise.')
        if [workflow.translated_notation(m[0], direction) for m in workflow.TOKEN.finditer(chunk)] != [
                m[0] for m in workflow.TOKEN.finditer(output)]:
            raise ValueError('Die Zugfolge stimmt nach der Prüfung nicht überein.')
        if metrics and metrics.get('backend_model') != MODEL:
            raise ValueError('Unerwartetes Übersetzungsmodell.')
        if direction == 'en-de':
            output = re.sub(r'\b(Black|White)\b', lambda m: 'Schwarz' if m[0] == 'Black' else 'Weiß', output)
            output = re.sub(r'(^|[.!?]\s+)der Springer ist gefesselt', r'\1Der Springer ist gefesselt', output)
            output = re.sub(r'\bden ([a-h][1-8])-Bauer\b', r'den \1-Bauern', output)
            output = re.sub(r'\beinen Qualitätsopfer\b', 'ein Qualitätsopfer', output)
            output = re.sub(r'\b(bietet ein Qualitätsopfer) an (mit [^!?]+?)(?=[.!?]$|$)', r'\1 \2 an', output)
            output = re.sub(r'\b(Nach|Mit) ([^.!?\n]*?\d+\.{1,3}[^!?\n]*?) (Weiß|Schwarz) (gewinnt|fesselt)\b',
                            r'\1 \2 \4 \3', output)
        else:
            output = re.sub(r'\b(Knight|Bishop|Rook|Queen|Pawn|King)\b',
                            lambda m: m[0].lower() if m.start() and not output[:m.start()].rstrip().endswith(('.', '!', '?')) else m[0], output)
        parts.append(output)
    return '\n\n'.join(parts)


if __name__ == '__main__':
    try:
        job = json.load(sys.stdin)
        print(json.dumps({'text': translate(job['text'], job['direction'])}, ensure_ascii=False))
    except (OSError, ValueError, KeyError) as error:
        print(json.dumps({'error': str(error)}, ensure_ascii=False))
        sys.exit(1)

