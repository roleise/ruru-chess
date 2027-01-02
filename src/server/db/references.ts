import { Position } from '../../core/chess.ts';
import { HttpError, type Library } from '../library.ts';
import { scanGames, type ScanOptions } from './scan.ts';
import { positionGamesQuery } from './treePool.ts';
import type { PositionGamesSort } from './treeWorker.ts';

type ReferenceLibrary = Pick<Library, 'handle' | 'find' | 'busy'>;

export async function positionIds(lib: ReferenceLibrary, dbId: string, fen: string, opts: ScanOptions = {}): Promise<{ ids: Int32Array; total: number; limited: boolean }> {
  const h = lib.handle(dbId);
  const pos = Position.fromFen(fen);
  if (h.index && h.db.getMeta('indexStale') !== '1') {
    const res = h.index.gameIds(pos.hashHi, pos.hashLo, 2_000_000);
    // positions deeper than the index: supplement with scan on small databases
    const ply = (pos.fullmove - 1) * 2 + pos.turn;
    if (res.total > 0 || ply < h.index.maxPly || h.db.count() > 300_000) {
      return { ids: res.ids, total: res.ids.length, limited: ply >= h.index.maxPly && res.total === 0 };
    }
  }
  // without a (valid) index or beyond its depth: parallel scan with workers
  const ids = await scanGames(h.db.file, { kind: 'position', fen }, { minId: h.db.minId(), maxId: h.db.maxId() }, opts);
  return { ids, total: ids.length, limited: false };
}

export async function referenceGames(lib: ReferenceLibrary, dbId: string, fen: string, limit: number,
  signal?: AbortSignal, sort?: PositionGamesSort, deep = true) {
  const entry = lib.find(dbId);
  const job = lib.busy(dbId);
  if (job?.kind === 'import' || job?.kind === 'convert') throw new HttpError(409, 'Database busy.');
  if (job?.kind === 'index') return { total: 0, games: [], limited: true };
  if (deep) {
    const { db, index } = lib.handle(dbId);
    const pos = Position.fromFen(fen);
    const ply = (pos.fullmove - 1) * 2 + pos.turn;
    if (!index || ply >= index.maxPly || db.getMeta('indexStale') === '1') {
      const scanRange = { minId: db.minId(), maxId: db.maxId() };
      const result = await positionGamesQuery(entry.file, fen, limit, { sort, signal, scanRange });
      return { total: result.total, games: result.games, limited: false, fullScan: true };
    }
  }
  const res = await positionGamesQuery(entry.file, fen, limit, { sort, signal });
  if (!res.needsScan) return { total: res.total, games: res.games, ...(res.limited ? { limited: true } : {}) };
  const result = await positionIds(lib, dbId, fen, { signal });
  if (!result.ids.length) return { total: result.total, games: [] };
  const ranked = await positionGamesQuery(entry.file, fen, limit, {
    candidateIds: result.ids, candidateTotal: result.total, sort, signal
  });
  return { total: ranked.total, games: ranked.games };
}
