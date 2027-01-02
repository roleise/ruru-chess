import { chess } from './schach.mjs';
const { WHITE, F_CAPTURE, F_EP, moveFrom, moveTo, pieceType } = chess;

function capturedSquare(pos, move) {
  return move & F_EP ? moveTo(move) + (pos.turn === WHITE ? -16 : 16) : moveTo(move);
}

export function offers(node) {
  const pos = node.position();
  const before = node.parent.position();
  const captures = pos.legalMoves().filter(move => move & F_CAPTURE);
  const target = moveTo(node.move);
  const direct = captures.filter(move => capturedSquare(pos, move) === target);
  if (direct.length) return direct;
  // A move may uncover an attack on a different piece, e.g. a queen sacrifice.
  const exposed = captures.filter(move => {
    const square = capturedSquare(pos, move);
    if (pieceType(pos.board[square]) <= chess.PAWN || before.board[square] !== pos.board[square]) return false;
    return !before.pieceAttacks(moveFrom(move), square);
  });
  return exposed;
}
