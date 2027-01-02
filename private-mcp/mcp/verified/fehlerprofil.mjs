import { chess } from './schach.mjs';
import { german } from './stockfish.mjs';
import { phase } from './momente.mjs';
import { replay, consequence, exchangeGain, materialBalance } from './motive.mjs';
import { missedChance } from './chancen.mjs';

const { WHITE, pieceType, pieceColor, squareName, moveTo, moveFrom, movePromo, F_CAPTURE, F_EP,
  F_CASTLE, KNIGHT, BISHOP, ROOK, QUEEN, KING, PAWN } = chess;
const squares = Array.from({ length: 64 }, (_, i) => chess.to88(i));
const names = ['', 'Bauer', 'Springer', 'Läufer', 'Turm', 'Dame', 'König'];
const value = [0, 1, 3, 3, 5, 9, 0];
const side = color => color === WHITE ? 'Weiß' : 'Schwarz';
const capturedSquare = (pos, move) => moveTo(move) - (move & F_EP ? (pos.turn === WHITE ? 16 : -16) : 0);

function steps(start, line) {
  const pos = start.position();
  return line.map(m => {
    const label = pos.fullmove + (pos.turn === WHITE ? '.' : '…') + german(pos.san(m.move));
    pos.makeMove(m.move);
    if (pos.fen() !== m.fen) throw Error('Abweichender Brettnachweis.');
    return { label, fen: m.fen };
  });
}

// Never infer a variation from free text. A marked PGN branch must originate at the exact node.
function branch(start, exclude) {
  const marked = start.children.filter(n => n !== exclude && n.comment.startsWith('Stockfish-Variante.'));
  if (marked.length !== 1) return [];
  const sans = [];
  for (let n = marked[0]; n && sans.length < 10; n = n.children[0]) sans.push(n.san);
  return sans;
}

export function linesFor(node, saved) {
  const before = saved?.before?.length ? saved.before : branch(node.parent, node);
  const after = saved?.after?.length ? saved.after : branch(node, node.children[0]);
  const actual = [];
  for (let next = node.children[0]; next && actual.length < 10; next = next.children[0]) actual.push(next.san);
  const best = replay(node.parent, before);
  const engine = replay(node, after);
  const party = replay(node, actual);
  const played = replay(node.parent, [node.san]);
  const sourceFor = key => saved?.[key]?.length ?
    saved[key + 'Source'] ?? saved.source : 'Stockfish-Variante in der PGN';
  const beforeSource = before.length ? sourceFor('before') : '';
  const afterSource = after.length ? sourceFor('after') : '';
  const source = beforeSource && afterSource && beforeSource !== afterSource ?
    'Vorher: ' + beforeSource + ' · Antwort: ' + afterSource : beforeSource || afterSource || 'PGN · gespielte Hauptlinie';
  return { actual: party, engine, best: best[0]?.move === node.move ? [] : best,
    source, bestPlayed: best[0]?.move === node.move,
    proof: { played: steps(node.parent, played)[0], actual: steps(node, party), engine: steps(node, engine),
      alternative: best[0]?.move === node.move ? [] : steps(node.parent, best), possible: [] } };
}

// A legal exchange can be declined. En passant removes the pawn beside the target square.
function captureGain(pos, move) {
  const target = capturedSquare(pos, move);
  const gain = value[pieceType(pos.board[target])] + (movePromo(move) ? value[movePromo(move)] - 1 : 0);
  const next = pos.clone();
  next.makeMove(move);
  return gain - exchangeGain(next, moveTo(move));
}

function previousSquare(move, target) {
  if (target === moveTo(move)) return moveFrom(move);
  if (move & F_CASTLE) {
    const rook = (moveTo(move) & 0x70) | ((moveTo(move) & 7) === 6 ? 5 : 3);
    if (target === rook) return chess.castleRookSquare(move);
  }
  return target;
}

function wasExposed(before, target) {
  const other = before.turn ^ 1;
  if (before.isAttacked(before.kingSq[other], before.turn)) return false;
  const fen = before.fen().split(' ');
  // The earlier en passant right belongs to the player who has just moved.
  fen[1] = other === WHITE ? 'w' : 'b';
  fen[3] = '-';
  const position = chess.Position.fromFen(fen.join(' '));
  return position.legalMoves().some(m => (m & F_CAPTURE) && capturedSquare(position, m) === target &&
    captureGain(position, m) > 0);
}

function lossInLine(node, line, target) {
  const mover = node.parent.position().turn;
  const index = line.findIndex(m => m.color !== mover && m.victim &&
    (m.move & F_EP ? m.to + (m.color === WHITE ? -16 : 16) : m.to) === target);
  if (index < 0) return false;
  // Do not attribute a later loss to a piece that already left this square.
  if (line.slice(0, index).some(m => m.from === target || m.to === target)) return false;
  const played = replay(node.parent, [node.san, ...line.map(m => m.san)]);
  const result = consequence(node.parent, played);
  if (result?.exchange || played.at(-1).mate) return false;
  const final = chess.Position.fromFen(played.at(-1).fen);
  const loss = materialBalance(node.parent.position(), mover) - materialBalance(final, mover);
  if (loss <= 0) return false;
  if (!result?.unresolved || final.turn !== mover) return true;
  // An unrelated exchange at the end of the line cannot undo an earlier larger loss.
  const last = played.slice().reverse().find(m => m.victim);
  return !!last && exchangeGain(final, last.to) < loss;
}

function fork(pos, move) {
  const from = moveFrom(move), to = moveTo(move);
  if (pieceType(pos.board[from]) !== KNIGHT) return [];
  const after = pos.clone();
  after.makeMove(move);
  const targets = squares.filter(sq => after.board[sq] && pieceColor(after.board[sq]) === after.turn &&
    pieceType(after.board[sq]) > PAWN && after.pieceAttacks(to, sq));
  return targets.length < 2 ? [] : targets.filter(sq => pieceType(after.board[sq]) !== KING);
}

function effectiveAlignment(pos, move) {
  const to = moveTo(move);
  const next = pos.clone();
  next.makeMove(move);
  if (![BISHOP, ROOK, QUEEN].includes(pieceType(next.board[to]))) return null;
  const attacked = squares.filter(sq => next.board[sq] && pieceColor(next.board[sq]) === next.turn &&
    next.pieceAttacks(to, sq));
  for (const front of attacked) {
    const open = next.clone();
    open.board[front] = 0;
    const rear = squares.find(sq => open.board[sq] && pieceColor(open.board[sq]) === next.turn &&
      open.pieceAttacks(to, sq) && !next.pieceAttacks(to, sq));
    if (rear === undefined) continue;
    const frontType = pieceType(next.board[front]), rearType = pieceType(next.board[rear]);
    if (frontType !== KING && rearType !== KING && value[rearType] <= value[frontType]) continue;
    const replies = next.legalMoves();
    if (replies.some(m => (m & F_CAPTURE) && moveTo(m) === to)) continue;
    const leaves = replies.filter(m => moveFrom(m) === front && !next.pieceAttacks(to, moveTo(m)));
    if (rearType === KING) {
      if (next.pieceAttacks(to, front) && !leaves.length && pieceType(next.board[front]) !== PAWN && next.isAttacked(rear, next.turn ^ 1) === false)
        return { motif: 'Fesselung', target: front, fields: [to, front, rear] };
      continue;
    }
    if (!leaves.length || (frontType === KING && leaves.length !== replies.length)) continue;
    if (leaves.every(m => {
      const copy = next.clone();
      copy.makeMove(m);
      return exchangeGain(copy, rear) > 0;
    })) return { motif: frontType === KING ? 'Spieß' : 'Fesselung', target: rear, fields: [to, front, rear] };
  }
  return null;
}

export function classify(node, point, saved) {
  const pos = node.position();
  const before = node.parent.position();
  const mover = before.turn;
  const replies = pos.legalMoves();
  const lines = linesFor(node, saved);
  const { actual, engine, source, proof } = lines;
  const findings = [];
  const targets = new Set();
  function add(motif, detail, fields, options = {}) {
    const { response, inGame = false, confirmed = false, missed = false, cause = '', target, chance } = options;
    if (target !== undefined) {
      if (targets.has(target)) return;
      targets.add(target);
    }
    const possible = response ? steps(node, replay(node, [pos.san(response)])) : [];
    const flags = [cause, inGame && 'In der Partie ausgeführt', confirmed && 'In der Variante bestätigt',
      missed && 'Verpasste Chance', !inGame && !confirmed && response && 'Nur möglich'].filter(Boolean);
    findings.push({ motif, detail, evidence: response ? german(pos.san(response)) : undefined,
      inGame, confirmed, missed, possible: !!response && !inGame && !confirmed,
      flags, fields: [...new Set(fields.map(squareName))], proof: { ...proof, possible }, source, bestPlayed: lines.bestPlayed,
      chance: chance && { type: chance.type, gain: chance.gain, hint: chance.hint } });
  }
  const mateReply = replies.find(m => {
    const copy = pos.clone();
    copy.makeMove(m);
    return copy.isCheckmate();
  });
  const mating = engine.find(m => m.mate && m.color !== mover);
  const actualMate = actual.find(m => m.mate && m.color !== mover);
  const chance = missedChance(node, point, lines);
  if (chance) {
    add(chance.type + ' verpasst', chance.detail, chance.fields,
      { missed: true, confirmed: true, target: chance.target, chance });
  } else if (point.missedMate) {
    add('Mattchance ohne vollständigen Nachweis',
      'Die Bewertung zeigt eine Mattchance. Für einen Nachweis fehlt die vollständige Mattfolge.',
      [before.kingSq[mover ^ 1]], { cause: 'Nachweis fehlt' });
  }
  if (point.allowedMate || mateReply) {
    const response = mateReply ? [engine[0], actual[0]].find(m => m?.mate)?.move ?? mateReply : undefined;
    add(mateReply ? 'Matt in einem Zug zugelassen' : 'Matt zugelassen',
      mateReply ? 'Der König kann mit ' + german(pos.san(response)) + ' mattgesetzt werden.' :
        'Die Bewertung zeigt eine Mattdrohung. Prüfe die gegnerische Fortsetzung.',
      [pos.kingSq[mover], ...(response ? [moveFrom(response), moveTo(response)] : [])],
      { response, inGame: !!actualMate, confirmed: !!mating });
  }
  if (findings.length) return findings;

  const captures = replies.filter(m => m & F_CAPTURE && captureGain(pos, m) > 0);
  const observed = [engine[0]?.move, actual[0]?.move].filter(Boolean);
  for (const move of [...new Set([...observed.filter(m => captures.includes(m)), ...captures])]) {
    const target = capturedSquare(pos, move);
    const prior = previousSquare(node.move, target);
    const previous = wasExposed(before, prior);
    const inGame = actual[0]?.move === move && lossInLine(node, actual, target);
    const confirmed = engine[0]?.move === move && lossInLine(node, engine, target);
    if (!inGame && !confirmed && (observed.includes(move) || (node.move & F_CAPTURE && target === moveTo(node.move)))) continue;
    const piece = names[pieceType(pos.board[target])];
    const cause = previous ? 'Bereits gefährdet' : 'Neu gefährdet';
    const detail = piece + ' auf ' + squareName(target) + ' · ' +
      (previous ? 'Schon vor dem Zug war die Figur auf ' + squareName(prior) + ' angreifbar.' :
        'Erst nach dem Zug ist ein gewinnbringender Schlag möglich.') +
      ' ' + side(pos.turn) + ' kann mit ' + german(pos.san(move)) + ' schlagen.';
    const motif = previous ? 'Gefahr nicht beseitigt' : confirmed || inGame ? 'Figur eingestellt' : 'Möglicher Figurengewinn';
    add(motif, detail, [moveFrom(move), target],
      { response: move, inGame, confirmed, cause, target });
  }

  for (const move of [...new Set(observed)]) {
    if (!replies.includes(move)) continue;
    const forkTargets = fork(pos, move);
    const alignment = effectiveAlignment(pos, move);
    const possible = alignment ? [alignment.target] : forkTargets;
    for (const target of possible) {
      if (targets.has(target)) continue;
      const inGame = actual[0]?.move === move && lossInLine(node, actual, target);
      const confirmed = engine[0]?.move === move && lossInLine(node, engine, target);
      if (!inGame && !confirmed) continue;
      const motif = alignment?.motif ?? 'Springergabel';
      add(motif + ' zugelassen', german(pos.san(move)) + ' führt zum Verlust auf ' + squareName(target) +
        '. Die Folge zeigt, welche Figur verloren geht.', alignment?.fields ?? [moveTo(move), ...forkTargets],
        { response: move, inGame, confirmed, target });
    }
  }
  if (!findings.length) {
    const stage = point.phase ?? phase(before, node.ply, point.standardStart);
    const detail = 'Bewertung aus weißer Sicht: ' + point.before + ' → ' + point.evaluation +
      '. Für diesen Verlust ist kein eindeutiges taktisches Motiv belegt.';
    add('Bewertungsverlust ' + (stage === 'Eröffnung' ? 'in der Eröffnung' : 'im ' + stage), detail,
      [moveFrom(node.move), moveTo(node.move)]);
  }
  return findings;
}

export function classifyMistake(node, point, saved) {
  return classify(node, point, saved)[0];
}
