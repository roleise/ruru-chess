import {Position, PAWN, KNIGHT, BISHOP, ROOK, QUEEN, KING, F_CASTLE, moveFrom, moveTo, movePromo, pieceType, parseSquare, squareName, F_EP, F_CAPTURE, F_DOUBLE} from '../src/core/chess.ts';

// Enumerate the legal moves in rank/file order, then the king and castling.
// Direction priorities apply to the API presentation only, independently of
// the core move generator's search-optimized enumeration.
const directionOrder: Record<number, number[]> = {
  [KNIGHT]: [14, 31, 33, 18, -14, -31, -33, -18],
  [BISHOP]: [15, 17, -15, -17],
  [ROOK]: [16, 1, -16, -1],
  [QUEEN]: [15, 16, 17, 1, -15, -16, -17, -1],
  [KING]: [15, 16, 17, 1, -15, -16, -17, -1],
};

export function orderedLegalMoves(position: Pick<Position,'board'|'turn'|'legalMoves'>): number[] {
  function key(move: number): number[] {
    const from = moveFrom(move), to = moveTo(move);
    const piece = pieceType(position.board[from]);
    const file = (to & 7) - (from & 7), rank = (to >> 4) - (from >> 4);
    const origin = piece === KING ? 128 : (7 - (from >> 4)) * 16 + (from & 7);
    const promotion = [0, KNIGHT, BISHOP, ROOK, QUEEN].indexOf(movePromo(move));
    if (move & F_CASTLE) return [origin, 8, (to & 7) === 6 ? 0 : 1, promotion];
    if (piece === PAWN) {
      const forward = position.turn === 0 ? 1 : -1;
      const direction = file === 0 ? 0 : file === -forward ? 1 : 2;
      return [origin, direction, Math.abs(rank), promotion];
    }
    const offset = piece === KNIGHT ? to - from : Math.sign(rank) * 16 + Math.sign(file);
    return [origin, directionOrder[piece].indexOf(offset), Math.max(Math.abs(file), Math.abs(rank)), promotion];
  }
  return position.legalMoves().map(move => ({move, key: key(move)})).sort((a,b) => {
    for (let i=0; i<a.key.length; i++) if (a.key[i] !== b.key[i]) return a.key[i] - b.key[i];
    return 0;
  }).map(entry => entry.move);
}

export function terminalPositionResult(position: Pick<Position,'status'|'turn'>): string | undefined {
  const status = position.status();
  if (status === 'ongoing') return undefined;
  return status === 'checkmate' ? (position.turn === 0 ? '0-1' : '1-0') : '1/2-1/2';
}

export function legalMovesFrom(p: Pick<Position, 'board' | 'turn' | 'legalMoves' | 'san'>, field: string) {
    const square=/^[a-h][1-8]$/.test(field)?parseSquare(field):-1;if(square<0)return [];
    const pieces=' pnbrqk',color=p.turn===0?'w':'b';
    return p.legalMoves().filter(m=>moveFrom(m)===square).map(m=>{
     const from=squareName(moveFrom(m)),to=squareName(moveTo(m)),piece=pieces[p.board[moveFrom(m)]&7];
     let flags=(m&F_EP)?'e':(m&F_CASTLE)?((moveTo(m)&7)===6?'k':'q'):(m&F_CAPTURE)?'c':(m&F_DOUBLE)?'b':'n';
     const promo=movePromo(m);if(promo)flags+='p';
     const captured=(m&F_EP)?'p':(m&F_CAPTURE)?pieces[p.board[moveTo(m)]&7]:undefined;
     return {to,from,color,flags,piece,san:p.san(m),...(captured?{captured}:{}),...(promo?{promotion:pieces[promo]}:{})};
    }).sort((a,b)=>a.to.localeCompare(b.to)||String(a.promotion??'').localeCompare(String(b.promotion??'')));
}
