import { chess } from './schach.mjs';
import { german } from './stockfish.mjs';
import { replay, exchangeGain, lineText } from './motive.mjs';

const { WHITE, PAWN, KNIGHT, BISHOP, ROOK, QUEEN, F_EP, F_CASTLE, F_CAPTURE,
  moveFrom, moveTo, pieceType, pieceColor, squareName } = chess;
const pos = step => chess.Position.fromFen(step.fen);
const side = color => color === WHITE ? 'Weiß' : 'Schwarz';
const names = ['', 'Bauer', 'Springer', 'Läufer', 'Turm', 'Dame', 'König'];
const article = type => type === QUEEN ? 'die ' : 'den ';
const object = type => article(type) + (type === PAWN ? 'Bauern' : names[type]);

// Rebuild the recorded branch at its actual parent. No source prose is used as evidence.
function recorded(start, played) {
  const lines = [];
  for (const child of start.children ?? []) {
    if (child.move === played.move) continue;
    const nodes = [];
    for (let n = child; n && nodes.length < 4; n = n.children[0]) nodes.push(n);
    const line = replay(start, nodes.map(n => n.san));
    if (line.every((step, i) => step.fen === nodes[i].fen)) lines.push(line);
  }
  return lines;
}

function route(start, played, alternative) {
  const [first, reply, , next] = played;
  if (reply?.type !== KNIGHT || !next || next.from !== reply.to || next.type !== KNIGHT ||
      next.victim || reply.victim || reply.check || first.check || first.victim ||
      !alternative.length || alternative[0].move === first.move) return;
  const target = next.to;
  if (pos(played[2]).isAttacked(target, first.color)) return;
  const other = pos(alternative[0]);
  if (!other.legalMoves().includes(reply.move)) return;
  other.makeMove(reply.move);
  if (other.isAttacked(target, first.color)) return;
  // A line with the same reply gives a controlled comparison. An existing PGN line
  // is a checked example, not a claim about the engine's first choice at every ply.
  const plans = [alternative, ...recorded(start, first)].filter(line =>
    line.length >= 3 && line[0].move === alternative[0].move && line[1].move === reply.move);
  const control = step => step && !step.victim && !step.check &&
    pos(step).pieceAttacks(step.to, target) && !pos(step).isAttacked(step.to, reply.color);
  let plan = plans.find(line => control(line[2]));
  if (!plan) {
    // When the reply differs in the PV, test a quiet bishop move as an illustration.
    const options = other.legalMoves().filter(m => pieceType(other.board[moveFrom(m)]) === BISHOP &&
      !(m & F_CAPTURE)).map(m => {
        const board = other.clone();
        board.makeMove(m);
        return { move: m, to: moveTo(m), check: board.inCheck(), fen: board.fen() };
      }).filter(control);
    if (options.length !== 1) return;
    plan = replay(start, [alternative[0].san, reply.san, other.san(options[0].move)]);
  }
  const field = squareName(target), piece = names[plan[2].type];
  const actor = (plan[2].type === QUEEN ? 'die ' : 'der ') + piece + ' auf ' + squareName(plan[2].to);
  return {
    strategy: plan[0].check || plan[0].victim ? undefined : {
      line: plan.slice(0, 3),
      explanation: actor[0].toUpperCase() + actor.slice(1) + ' kontrolliert ' + field + '.'
    },
    detail: 'Nach ' + lineText(played, 4) + ' erreicht der Springer ' + field + '. In der Folge ' +
      lineText(plan, 3) + ' kontrolliert ' + actor + ' dieses Feld.',
    hint: 'Welches Feld möchte der gegnerische Springer als Nächstes erreichen?',
    more: 'Verfolge den Springer ab ' + squareName(reply.to) + '. Wie kannst du das Feld ' + field + ' kontrollieren?'
  };
}

function rookRetreat(start, played, alternative) {
  const [first, reply] = played;
  if (reply?.type !== PAWN || reply.victim || first.move & (F_CASTLE | F_EP) || first.check) return;
  const board = pos(reply);
  const rook = [reply.to - 15, reply.to - 17, reply.to + 15, reply.to + 17].find(sq =>
    board.board[sq] && pieceType(board.board[sq]) === ROOK && pieceColor(board.board[sq]) === first.color &&
    board.pieceAttacks(reply.to, sq) && sq !== first.to && (sq & 7) === (first.to & 7));
  if (rook === undefined) return;
  const direction = first.color === WHITE ? -16 : 16;
  if ((first.to - rook) * direction <= 0) return;
  if (!board.pieceAttacks(rook, first.to)) return;
  const choices = alternative[0]?.from === rook ? [alternative] : [alternative, ...recorded(start, first)];
  let example, strategy, candidatePlan;
  for (const choice of choices) {
    if (!choice.length || choice[0].move === first.move) continue;
    const position = pos(choice[0]);
    if (!position.legalMoves().includes(reply.move)) continue;
    position.makeMove(reply.move);
    if (position.board[rook] !== board.board[rook] || !position.pieceAttacks(reply.to, rook)) continue;
    const exits = position.legalMoves().filter(m => moveFrom(m) === rook &&
      (moveTo(m) & 7) === (rook & 7) && (moveTo(m) - rook) * direction > 0 && !(m & F_CAPTURE));
    if (!exits.some(m => moveTo(m) === first.to)) continue;
    const squares = exits.map(m => squareName(moveTo(m))).sort();
    const fields = squares.length < 2 ? squares[0] : squares.slice(0, -1).join(', ') + ' oder ' + squares.at(-1);
    const line = replay(start, [choice[0].san, reply.san]);
    const explanation = 'Der Turm kann nach ' + fields + ' zurückweichen.';
    example = 'Nach ' + lineText(line, 2) + ' könnte der Turm nach ' + fields + ' zurückweichen.';
    if (choice === alternative) candidatePlan = example;
    if (choice === alternative && !choice[0].check && !choice[0].victim && !reply.check)
      strategy = { line, explanation };
    break;
  }
  if (!example && alternative[0]?.from === rook) {
    example = 'Mit ' + alternative[0].label + ' verlässt der Turm die ' + squareName(rook)[0] +
      '-Linie und entzieht sich diesem Bauernangriff.';
    candidatePlan = example;
  }
  const actor = (first.type === QUEEN ? 'Die ' : 'Der ') + names[first.type];
  const point = side(reply.color) + ' greift mit ' + reply.label + ' den Turm auf ' + squareName(rook) +
    ' an. ' + actor + ' auf ' + squareName(first.to) + ' versperrt ihm den Rückweg auf der ' +
    squareName(rook)[0] + '-Linie.';
  return {
    strategy, point, plan: candidatePlan,
    detail: [point, example].filter(Boolean).join(' '),
    hint: 'Welche deiner Figuren kann ein gegnerischer Bauer angreifen? Welche Felder bleiben ihr dann?',
    more: 'Prüfe den Rückweg des Turms auf ' + squareName(rook) + ' entlang der ' + squareName(rook)[0] + '-Linie.'
  };
}

// Compare the same quiet development move on both boards. Only a newly
// controlled square that the opponent actually uses warrants a side line.
export function developmentPlan(start, played, alternative) {
  const [first, reply] = played;
  const [other] = alternative;
  if (!other || !reply || reply.type < KNIGHT || reply.type > BISHOP ||
      other.type > BISHOP || first.move & F_CASTLE ||
      [first, reply, other].some(step => step.check || step.victim)) return;
  const target = reply.to;
  const board = pos(other);
  if (pos(first).isAttacked(target, first.color) || pos(reply).isAttacked(target, first.color) ||
      !board.pieceAttacks(other.to, target) ||
      !board.legalMoves().includes(reply.move)) return;
  board.makeMove(reply.move);
  if (!board.legalMoves().some(m => moveFrom(m) === other.to && moveTo(m) === target)) return;
  if (other.type !== PAWN && !board.isAttacked(other.to, first.color)) return;
  const line = replay(start, [other.san, reply.san]);
  const field = squareName(target);
  const explanation = 'Der ' + names[other.type] + ' auf ' + squareName(other.to) +
    ' greift den ' + names[reply.type] + ' auf ' + field + ' an.';
  return {
    strategy: { line, explanation },
    detail: 'Nach ' + lineText(played, 2) + ' steht der ' + names[reply.type] + ' auf ' + field +
      ' ohne gegnerischen Angriff. Nach ' + lineText(line, 2) + ' gerät er unter Druck. ' + explanation
  };
}

function capture(start, played, alternative) {
  const [first, reply] = played;
  if (!reply || reply.victim < KNIGHT || reply.victim > QUEEN || reply.to === first.to ||
      first.victim || first.check || reply.mate || !alternative.length) return;
  const board = pos(first);
  if (exchangeGain(board, reply.to) <= 0) return;
  const other = pos(alternative[0]);
  const possible = other.legalMoves().includes(reply.move);
  let contrast = ' Nach ' + alternative[0].label + ' ist dieser Schlag nicht möglich.';
  if (possible) {
    const next = other.clone();
    next.makeMove(reply.move);
    const counter = next.legalMoves().find(m => m & F_CAPTURE && moveFrom(m) === alternative[0].to &&
      pieceType(next.board[moveTo(m)]) >= KNIGHT && exchangeGain(next, moveTo(m)) > 0);
    if (!counter) return;
    const sequence = replay(start, [alternative[0].san, reply.san, next.san(counter)]);
    contrast = ' Nach ' + lineText(sequence, 2) + ' könnte ' + side(first.color) +
      ' mit ' + next.fullmove + (next.turn === WHITE ? '.' : '…') + german(next.san(counter)) + ' ' +
      object(pieceType(next.board[moveTo(counter)])) + ' auf ' + squareName(moveTo(counter)) + ' schlagen.';
  }
  const square = squareName(reply.to);
  const actor = (reply.type === QUEEN ? 'Die ' : 'Der ') + names[reply.type];
  const text = actor + ' schlägt mit ' + reply.label + ' ' + object(reply.victim) + ' auf ' + square + '.';
  return {
    point: text, plan: contrast.trim(),
    detail: text + contrast,
    hint: 'Welche deiner Figuren kann der Gegner nach deinem Zug schlagen?',
    more: 'Prüfe die Deckung auf ' + square + '. Kannst du nach dem Schlag zurückschlagen?'
  };
}

function checkOrder(played, alternative) {
  const [first, reply] = played;
  const [other, defense] = alternative;
  if (!first.check || !other?.check || !reply || !defense || reply.move === defense.move ||
      first.mate || other.mate || first.type === other.type) return;
  return {
    detail: 'Auf ' + first.label + ' folgt in der geprüften Variante ' + reply.label +
      '. Nach ' + other.label + ' spielt ' + side(defense.color) + ' dagegen ' + defense.label + '.',
    hint: 'Welche Schachgebote kommen infrage? Vergleiche die möglichen Abwehren.',
    more: 'Kann eine andere Figur Schach geben? Prüfe, ob der König ausweichen oder eine Figur dazwischenziehen kann.'
  };
}

// The two questions contain only board features. The compared moves are reserved for the explanation.
export function compareEvidence(start, played, alternative) {
  if (!played.length || !alternative.length || played[0].move === alternative[0].move || played[1]?.mate) return;
  return checkOrder(played, alternative) ?? rookRetreat(start, played, alternative) ??
    capture(start, played, alternative) ?? route(start, played, alternative);
}
