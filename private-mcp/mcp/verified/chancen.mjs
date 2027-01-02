import { chess } from './schach.mjs';
import { materialBalance, exchangeGain, consequence, replay } from './motive.mjs';

const { WHITE, PAWN, KING, KNIGHT, F_CAPTURE, F_EP, pieceType, pieceColor, squareName, moveTo } = chess;
const squares = Array.from({ length: 64 }, (_, i) => chess.to88(i));
const value = [0, 1, 3, 3, 5, 9, 100];
const names = ['', 'Bauer', 'Springer', 'Läufer', 'Turm', 'Dame', 'König'];
const captured = step => step.to + (step.move & F_EP ? (step.color === WHITE ? -16 : 16) : 0);

export const asksForChances = /^(?:bitte )?(?:welche chancen habe ich (?:selbst )?verpasst|(?:zeige? (?:mir )?)?(?:meine )?verpasste[n]? chancen)(?: (?:für|von) (.+?))?[?!.]*$/iu;

function netGain(start, line, mover) {
  if (!line.length || line.at(-1).mate) return 0;
  const final = chess.Position.fromFen(line.at(-1).fen);
  const gain = materialBalance(final, mover) - materialBalance(start.position(), mover);
  if (gain <= 0) return 0;
  const consequenceOfLine = consequence(start, line);
  if (!consequenceOfLine || consequenceOfLine.unresolved) return 0;
  // A cut-off before a possible profitable recapture cannot prove a gain.
  const last = line.at(-1);
  if (last.victim && last.color === mover && exchangeGain(final, last.to) > 0) return 0;
  return gain;
}

function forkTarget(first, line, mover) {
  if (first.type !== KNIGHT) return;
  const next = chess.Position.fromFen(first.fen);
  const targets = squares.filter(sq => next.board[sq] && pieceColor(next.board[sq]) !== mover &&
    pieceType(next.board[sq]) > PAWN && next.pieceAttacks(first.to, sq));
  if (targets.length < 2) return;
  for (const step of line.slice(1)) {
    const target = captured(step);
    if (step.color !== mover || !step.victim || !targets.includes(target) ||
        pieceType(next.board[target]) === KING) continue;
    const earlier = line.slice(1, line.indexOf(step));
    if (earlier.some(m => m.from === target || m.to === target || (m.victim && captured(m) === target))) continue;
    return { target, fields: [first.from, first.to, ...targets], step };
  }
}

function missedMaterial(node, lines, mover) {
  const { best, actual, engine } = lines;
  const first = best[0];
  if (best.length < 2 || !first || first.move === node.move) return;
  const gain = netGain(node.parent, best, mover);
  if (gain <= 0) return;
  const fork = forkTarget(first, best, mover);
  if (!fork && !first.victim) return;
  const target = fork?.target ?? captured(first);
  const before = node.parent.position();
  const victim = pieceType(before.board[target]);
  if (!victim || pieceColor(before.board[target]) === mover) return;
  const played = replay(node.parent, [node.san]);
  for (const reply of [actual, engine]) {
    const line = [...played, ...reply];
    if (line.some(m => m.color === mover && m.victim && captured(m) === target)) return;
    if (reply.length && netGain(node.parent, line, mover) >= gain) return;
  }
  if (first.victim && !fork) {
    const after = chess.Position.fromFen(first.fen);
    const reclaims = after.legalMoves().filter(m => m & F_CAPTURE && moveTo(m) === first.to);
    if (reclaims.length && exchangeGain(after, first.to) >= valuesForCapture(first)) return;
  }
  const field = squareName(target);
  const lost = names[victim] + ' auf ' + field;
  const type = fork ? 'Springergabel' : victim === PAWN ? 'Bauerngewinn' : 'Figurengewinn';
  const detail = fork
    ? first.label + ' greift mehrere Ziele an. Mit ' + fork.step.label + ' fällt ' +
      (victim === chess.QUEEN ? 'die ' : 'der ') + lost + '.'
    : first.label + ' schlägt ' + (victim === chess.QUEEN ? 'die ' : 'den ') +
      (victim === PAWN ? 'Bauern auf ' + field : lost) + '.';
  return { type, target, fields: fork?.fields ?? [first.from, target], gain, detail: detail +
    ' Nach der gezeigten Folge verbessert sich die Materialbilanz um ' + gain +
    (gain === 1 ? ' Bauerneinheit.' : ' Bauerneinheiten.'),
    hint: fork ? 'Prüfe Springerzüge, die mehrere Ziele zugleich angreifen. Welche Antworten hat der Gegner?' :
      'Welche gegnerischen Figuren sind angreifbar? Prüfe die Deckung und rechne die möglichen Rückschläge aus.' };
}

function valuesForCapture(step) {
  return value[step.victim] +
    (chess.movePromo(step.move) ? value[chess.movePromo(step.move)] - 1 : 0);
}

export function missedChance(node, point, lines) {
  const { best, engine, actual } = lines;
  if (!best.length || !point.reason || node.parent.position().legalMoves().length < 2) return;
  const mover = node.parent.position().turn;
  const mate = best.at(-1);
  if (mate.mate && mate.color === mover) {
    if (!point.missedMate || node.position().isCheckmate() || engine.some(m => m.mate && m.color === mover)) return;
    return { type: 'Mattchance', fields: [best[0].from, best[0].to, node.parent.position().kingSq[mover ^ 1]],
      detail: best.length === 1 ? best[0].label + ' setzt sofort matt.' :
        'Die Alternative ' + best[0].label + ' führt in der geprüften Folge mit ' + mate.label + ' zum Matt.',
      hint: 'Prüfe Schachgebote und zähle die Fluchtfelder des Königs. Kann der Gegner schlagen oder dazwischenziehen?' };
  }
  if (point.missedMate) return;
  return missedMaterial(node, lines, mover);
}
