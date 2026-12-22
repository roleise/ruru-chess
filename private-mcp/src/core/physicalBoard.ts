import { Position, PAWN, KING } from './chess.ts';

/** A sensor placement has no turn, clocks, en-passant or castling history. */
export function importedBoardFen(baseFen: string, placement: string, side: 'current' | 'white' | 'black' = 'current'): string {
  if (!/^[prnbqkPRNBQK1-8/]+$/.test(placement)) throw new Error('Invalid physical piece placement');
  const rows = placement.split('/');
  if (rows.length !== 8 || rows.some((r) => [...r].reduce((n, c) => n + (/[1-8]/.test(c) ? Number(c) : 1), 0) !== 8)) throw new Error('Invalid physical board dimensions');
  if ((placement.match(/K/g) ?? []).length !== 1 || (placement.match(/k/g) ?? []).length !== 1) throw new Error('Place exactly one king of each colour');
  const base = Position.fromFen(baseFen), parts = base.fen().split(' ');
  const turn = side === 'white' ? 'w' : side === 'black' ? 'b' : parts[1];
  const pos = Position.fromFen(`${placement} ${turn} ${parts[2]} - ${parts[4]} ${parts[5]}`);
  const count = [0, 0], pawns = [0, 0];
  for (let sq = 0; sq < 128; sq++) {
    if (sq & 0x88) continue;
    const piece = pos.board[sq];
    if (!piece) continue;
    const colour = piece >>> 3; count[colour]++;
    if ((piece & 7) === PAWN) {
      pawns[colour]++;
      if ((sq >>> 4) === 0 || (sq >>> 4) === 7) throw new Error('A pawn cannot be on the first or last rank');
    }
  }
  if (count.some((n) => n > 16) || pawns.some((n) => n > 8)) throw new Error('Too many pieces on the physical board');
  if (pos.isAttacked(pos.kingSq[pos.turn ^ 1], pos.turn)) throw new Error('The side not to move is in check');
  // Do not infer new rights from a king or rook placed on a different square.
  for (let right = 0; right < 4; right++) {
    const colour = right < 2 ? 0 : 1;
    if (pos.kingSq[colour] !== base.kingSq[colour] || pos.board[base.castleRook[right]] !== (4 | (colour << 3))) pos.castling &= ~(1 << right);
  }
  // The parser already removed rights with missing kings/rooks. Reparse to rebuild hashes/masks.
  const result = Position.fromFen(pos.fen());
  if ((result.board[result.kingSq[0]] & 7) !== KING) throw new Error('Invalid white king');
  return result.fen();
}
