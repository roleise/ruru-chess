import { Position } from '../../core/chess.ts';
import { replayMainline, tokenToMove } from '../../core/codec.ts';
import type { GameDatabase, RankCandidate } from './store.ts';

// Ruru Chess v5.0.0, treeWorker.ts. Rank compact rows before fetching names and moves.
export function newestFirst(db: GameDatabase): boolean {
  const avg = (where: string, id: number) =>
    (db.db.prepare(`SELECT avg(date) AS d FROM games WHERE ${where} AND date > 0`).get(id) as { d: number | null }).d ?? 0;
  return avg('id <= ?', db.minId() + 500) > avg('id >= ?', db.maxId() - 500);
}

export function rankPositionGames<T extends RankCandidate>(rows: T[]): T[] {
  const strong = (g: T) => Math.min(g.welo, g.belo) >= 2400;
  return rows.sort((a, b) => Number(strong(b)) - Number(strong(a)) ||
    (strong(a) ? b.date - a.date : b.welo + b.belo - (a.welo + a.belo) || b.date - a.date));
}

export function positionGames(db: GameDatabase, pos: Position, ids: Int32Array, limit: number) {
  const top = rankPositionGames(db.rankCandidates(ids)).slice(0, limit).map(row => row.id);
  const moves = db.moveDataBatch(top);
  const scratch = new Position();
  return db.rows(top).map(({ id, white, black, welo, belo, result, date, event }) => {
    const next: string[] = [];
    let ply: number | undefined;
    const data = moves.get(id);
    if (data) replayMainline(data.tokens, scratch, data.fen, (p, at, token) => {
      if (ply === undefined && p.hashHi === pos.hashHi && p.hashLo === pos.hashLo) ply = at;
      if (ply === undefined) return false;
      if (token === 0xffff || next.length === 4) return true;
      next.push(p.san(tokenToMove(p, token)));
      return false;
    });
    return { id, white, black, welo, belo, result, date, event, next, ply };
  });
}
