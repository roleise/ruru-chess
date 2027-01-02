import { chess } from './schach.mjs';
import { replay, lineText } from './motive.mjs';
import { secondsText } from './bewertungsregeln.mjs';

const { BISHOP, PAWN, ROOK, KNIGHT, QUEEN, squareName, moveFrom, moveTo, pieceType, pieceColor } = chess;
const pos = step => chess.Position.fromFen(step.fen);
const side = color => color === chess.WHITE ? 'Weiß' : 'Schwarz';
const name = sq => squareName(sq);
const label = (board, move) => board.san(move).replace(/^B/, 'L');

// A pawn can clear a diagonal without moving a piece that blocks the other exit.
function diagonal(node, evidence) {
  const start = node.parent.position();
  const from = moveFrom(node.move), to = moveTo(node.move);
  if (pieceType(start.board[from]) !== PAWN || node.move & chess.F_CAPTURE ||
      Math.abs(to - from) !== 32 || !evidence.after?.length) return;
  const prefix = replay(node.parent, [node.san, evidence.after[0]]);
  const board = pos(prefix.at(-1));
  if (board.turn !== start.turn || board.board[from] || board.inCheck()) return;
  const bishops = board.legalMoves().filter(m => moveTo(m) === from && pieceType(board.board[moveFrom(m)]) === BISHOP);
  for (const move of bishops) {
    const bishop = moveFrom(move);
    if (start.board[bishop] !== board.board[bishop] || start.pieceAttacks(bishop, from) === false) continue;
    const routes = board.legalMoves().filter(m => moveFrom(m) === bishop && !(m & chess.F_CAPTURE) &&
      (moveTo(m) - bishop) % (from - bishop) === 0 && (moveTo(m) - bishop) / (from - bishop) > 0);
    const beyond = routes.find(m => Math.abs(moveTo(m) - bishop) > Math.abs(from - bishop));
    if (!beyond) continue;
    const blocked = [bishop + 15, bishop + 17, bishop - 15, bishop - 17].find(sq =>
      sq !== from && (sq & 0x88) === 0 && pieceType(board.board[sq]) === KNIGHT &&
      pieceColor(board.board[sq]) === board.turn && board.board[sq] === start.board[sq]);
    const line = replay(node.parent, [...prefix.map(x => x.san), board.san(move)]);
    const other = replay(node.parent, [...prefix.map(x => x.san), board.san(beyond)]);
    const text = 'Mit ' + prefix[0].label + ' räumt ' + side(start.turn) + ' ' + name(from) +
      ' für den Läufer auf ' + name(bishop) + '. Nach ' + lineText(prefix, 2) + ' sind ' +
      label(board, move) + ' und ' + label(board, beyond) + ' legal.' +
      (blocked === undefined ? '' : ' Der Springer auf ' + name(blocked) + ' kann stehen bleiben.');
    return { text, line, other, fields: [bishop, from, moveTo(beyond), blocked].filter(s => s !== undefined),
      focus: 2, source: 'Stockfish-Antwort und legale Brettbeispiele', ms: evidence.afterMs };
  }
}

// A rook can only use the file after the initial pawn has vacated a square on its route.
function rookPath(node, line) {
  const [pawn, reply, rook] = line;
  if (!rook || pawn.type !== PAWN || pawn.victim || rook.type !== ROOK || rook.victim ||
      rook.color !== pawn.color || (rook.from & 7) !== (rook.to & 7) ||
      (pawn.from & 7) !== (rook.from & 7) || (pawn.from - rook.from) * (rook.to - rook.from) <= 0 ||
      (pawn.to - rook.from) * (pawn.to - rook.to) <= 0) return;
  const start = node.parent.position(), board = pos(reply);
  if (start.board[rook.from] !== board.board[rook.from] || board.board[pawn.from] ||
      !board.legalMoves().includes(rook.move) || !pos(rook).pieceAttacks(rook.to, pawn.from)) return;
  const fields = [rook.from, pawn.from, rook.to, pawn.to];
  const text = 'Mit ' + pawn.label + ' räumt ' + side(pawn.color) + ' ' + name(pawn.from) +
    '. Nach ' + lineText(line, 3) + ' steht der Turm von ' + name(rook.from) +
    ' auf ' + name(rook.to) + ' und hat ' + name(pawn.from) + ' frei.';
  const wing = (pawn.from & 7) < 3 ? 'Damenflügel' : (pawn.from & 7) > 4 ? 'Königsflügel' : '';
  const targets = [pawn.to + (pawn.color === chess.WHITE ? 15 : -15), pawn.to + (pawn.color === chess.WHITE ? 17 : -17)]
    .filter(sq => !(sq & 0x88) && board.pieceAttacks(pawn.to, sq));
  const extra = wing && targets.length ? ' Der Bauer auf ' + name(pawn.to) +
    ' kontrolliert ' + targets.map(name).join(' und ') + ' und bremst den gegnerischen ' + wing + '.' : '';
  return { text: text + extra, line: line.slice(0, 3), focus: 3, fields: [...fields, ...targets] };
}

function knightRoute(node, line) {
  const start = node.parent.position(), played = node.position();
  const from = moveFrom(node.move), to = moveTo(node.move);
  if (pieceType(start.board[from]) !== KNIGHT || node.move & chess.F_CAPTURE) return;
  const attacked = (board, sq) => Array.from({ length: 64 }, (_, i) => chess.to88(i)).filter(field =>
    board.board[field] && pieceColor(board.board[field]) !== start.turn && board.pieceAttacks(sq, field));
  const first = attacked(played, to).find(sq => pieceType(played.board[sq]) === QUEEN);
  if (first === undefined) return;
  let square = from;
  for (const [i, step] of line.entries()) {
    if (step.color !== start.turn && step.victim && step.to === square) return;
    if (step.color !== start.turn || step.from !== square) continue;
    square = step.to;
    if (step.type !== KNIGHT || square === to || step.victim || step.check) continue;
    const board = pos(step);
    const rook = attacked(board, square).find(sq => pieceType(board.board[sq]) === ROOK);
    if (rook === undefined || !board.isAttacked(square, start.turn)) continue;
    const defender = Array.from({ length: 64 }, (_, n) => chess.to88(n)).find(sq =>
      pieceType(board.board[sq]) === ROOK && pieceColor(board.board[sq]) === start.turn && board.pieceAttacks(sq, square));
    const label = start.fullmove + (start.turn === chess.WHITE ? '.' : '…') + start.san(node.move).replace(/^N/, 'S');
    const text = 'Mit ' + label + ' greift der Springer auf ' + name(to) + ' die Dame auf ' + name(first) +
      ' an. In der Folge ' + lineText(line, i + 1) + ' erreicht er ' + name(square) +
      ' und greift den Turm auf ' + name(rook) + ' an. ' +
      (defender === undefined ? 'Der Springer ist dort gedeckt.' : 'Der Turm auf ' + name(defender) + ' deckt ihn dort.');
    return { text, line: line.slice(0, i + 1), focus: i + 1,
      fields: [square, rook, defender].filter(s => s !== undefined), playedFields: [to, first] };
  }
}

export function planFor(node, evidence) {
  if (!node?.parent || !evidence) return;
  const deep = evidence.tactical?.deep ?? evidence.pair?.deep;
  const pv = deep?.pv ?? evidence.before;
  if (!pv?.length) return;
  const line = replay(node.parent, pv);
  if (line[0].move === node.move) return diagonal(node, evidence);
  const plan = rookPath(node, line) ?? knightRoute(node, line);
  if (plan) return { ...plan, source: deep ? 'Stockfish · Vertiefung' : 'Stockfish · Prüfung vor dem Zug',
    ms: deep?.ms ?? evidence.beforeMs };
}

export function planDetails(plan) {
  return plan.source + ' · ' + (plan.ms ? secondsText(plan.ms) : 'Suchzeit unbekannt');
}

// Follow the exact SAN path, checking each resulting FEN. A transposition
// with the same final position is insufficient for the jump.
export function planPath(node, line) {
  let current = node.parent;
  const nodes = [];
  for (const step of line) {
    current = current.children.find(child => child.move === step.move);
    if (!current || current.fen !== step.fen || current.san !== step.san) return;
    nodes.push(current);
  }
  return nodes;
}

export function playablePlan(node, evidence) {
  const plan = planFor(node, evidence);
  if (!plan || !node.comment.includes(plan.text)) return;
  const path = planPath(node, plan.line);
  if (!path || (plan.other && !planPath(node, plan.other))) return;
  const steps = (nodes, line) => nodes.map((n, i) => ({
    nodeId: n.id, fen: n.fen, label: line[i].label
  }));
  return { text: plan.text, source: planDetails(plan), focus: plan.focus,
    fields: plan.fields.map(name), playedFields: (plan.playedFields ?? []).map(name),
    steps: steps(path, plan.line), other: plan.other && steps(planPath(node, plan.other), plan.other) };
}
