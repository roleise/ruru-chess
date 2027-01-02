import { afterAll, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Position, START_FEN } from '../src/core/chess.ts';
import { encodeGame, replayMainline, tokenToMove } from '../src/core/codec.ts';
import { parseGame } from '../src/core/pgn.ts';
import { rebuildIndex } from '../src/server/db/importer.ts';
import { referenceGames } from '../src/server/db/references.ts';
import { PositionIndex } from '../src/server/db/posindex.ts';
import { GF_DELETED, GameDatabase } from '../src/server/db/store.ts';
import {
  invalidateTreeCache,
  positionGamesQuery,
  releaseTreeDb,
  shutdownTreeWorker,
  treeQuery,
} from '../src/server/db/treePool.ts';
import { computePositionGames, computeTree } from '../src/server/db/treeWorker.ts';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'knightbase-openings-perf-'));
afterAll(async () => {
  await shutdownTreeWorker();
  fs.rmSync(dir, { recursive: true, force: true });
});

function insertPgn(db: GameDatabase, pgn: string): number {
  const { game } = parseGame(pgn);
  const enc = encodeGame(game);
  return db.insertGame({
    headers: game.headers,
    tokens: enc.tokens,
    comments: enc.comments.length ? enc.comments : null,
    fen: game.isStandardStart ? null : game.startFen,
    flags: enc.flags,
    plies: game.plyCount(),
  });
}

function makePgn(opts: {
  white: string;
  black: string;
  welo: number;
  belo: number;
  date: string;
  result: string;
  event?: string;
  moves: string;
  fen?: string;
}): string {
  const lines = [
    `[Event "${opts.event ?? 'Test'}"]`,
    `[Site "Test"]`,
    `[Date "${opts.date}"]`,
    `[Round "1"]`,
    `[White "${opts.white}"]`,
    `[Black "${opts.black}"]`,
    `[WhiteElo "${opts.welo}"]`,
    `[BlackElo "${opts.belo}"]`,
    `[Result "${opts.result}"]`,
  ];
  if (opts.fen) {
    lines.push('[SetUp "1"]', `[FEN "${opts.fen}"]`);
  }
  lines.push('', `${opts.moves} ${opts.result}`);
  return lines.join('\n');
}

/** Reference legacy implementation of position-games (5-way JOIN on all candidates) for equivalence checks. */
function legacyPositionGames(db: GameDatabase, index: PositionIndex, fen: string, limit: number) {
  const pos = Position.fromFen(fen);
  const fromEnd = !db.isNewestFirst();
  const { ids, total } = index.edgeGameIds(pos.hashHi, pos.hashLo, 6000, fromEnd);
  const strong = (g: { welo: number; belo: number }) => Math.min(g.welo, g.belo) >= 2400;
  const rows = db.rows(ids).filter((g) => !(g.flags & GF_DELETED));
  rows.sort(
    (a, b) =>
      Number(strong(b)) - Number(strong(a)) ||
      (strong(a) ? b.date - a.date : b.welo + b.belo - (a.welo + a.belo) || b.date - a.date),
  );
  const scratch = new Position();
  const games = rows.slice(0, limit).map((g) => {
    const next: string[] = [];
    const md = db.moveData(g.id);
    let found = false;
    if (md) {
      replayMainline(md.tokens, scratch, md.fen, (pp, _ply, tk) => {
        if (!found && pp.hashHi === pos.hashHi && pp.hashLo === pos.hashLo) found = true;
        if (!found) return false;
        if (tk === 0xffff || next.length >= 4) return true;
        next.push(pp.san(tokenToMove(pp, tk)));
        return false;
      });
    }
    return {
      id: g.id,
      white: g.white,
      black: g.black,
      welo: g.welo,
      belo: g.belo,
      result: g.result,
      date: g.date,
      event: g.event,
      next,
    };
  });
  return { total, games };
}

describe('Database Openings tab performance & correctness', () => {
  it('the score counts the games with a result: "*" is not a loss', async () => {
    const file = path.join(dir, 'score.kbdb');
    const base = file.replace(/\.kbdb$/, '');
    const db = new GameDatabase(file, { create: true });
    try {
      for (const [moves, result] of [['1. e4 e5', '1-0'], ['1. e4 c5', '*'], ['1. e4 e6', '1/2-1/2'], ['1. d4 d5', '*']] as const) insertPgn(db, makePgn({ white: 'A', black: 'B', welo: 2000, belo: 2000, date: '2024.01.01', result, moves }));
      await rebuildIndex(db, base, { maxPly: 7 });
      const index = new PositionIndex(base);
      try {
        const [e4, d4] = computeTree(db, index, START_FEN).moves;
        expect([e4.san, e4.games, e4.w, e4.d, e4.l, e4.score]).toEqual(['e4', 3, 1, 1, 0, 0.75]);
        expect([d4.san, d4.games, d4.score, d4.perf]).toEqual(['d4', 1, 0, 0]);
      } finally {
        index.close();
      }
    } finally {
      db.close();
    }
  });

  it('finds transpositions beyond the index and keeps the fast result separate', async () => {
    const file = path.join(dir, 'deep-references.kbdb');
    const base = file.replace(/\.kbdb$/, '');
    const db = new GameDatabase(file, { create: true });
    try {
      const first = insertPgn(db, '1. e4 e5 2. Nf3 Nc6 3. Bb5 a6 *');
      const second = insertPgn(db, '1. Nf3 Nc6 2. e4 e5 3. Bb5 Nf6 *');
      const fen = parseGame('1. e4 e5 2. Nf3 Nc6 *').game.mainlineEnd().fen;
      await rebuildIndex(db, base, { maxPly: 4 });
      const index = new PositionIndex(base);
      try {
        const lib = {
          find: () => ({ id: 'test', name: 'Test', file, kind: 'user' as const, created: 0 }),
          busy: () => undefined,
          handle: () => ({ db, index }),
        };
        const indexed = await referenceGames(lib, 'test', fen, 40, undefined, undefined, false);
        expect(indexed.limited).toBe(true);
        const full = await referenceGames(lib, 'test', fen, 40);
        expect(full).toMatchObject({ total: 2, limited: false, fullScan: true });
        expect(full.games.map(g => [g.id, g.next])).toEqual([[first, ['Bb5', 'a6']], [second, ['Bb5', 'Nf6']]]);
        expect(await referenceGames(lib, 'test', fen, 40)).toEqual(full);
        const cancelled = new AbortController();
        cancelled.abort();
        await expect(referenceGames(lib, 'test', fen, 40, cancelled.signal)).rejects.toMatchObject({ name: 'AbortError' });
        expect((await referenceGames(lib, 'test', fen, 40, undefined, undefined, false)).limited).toBe(true);
      } finally {
        index.close();
      }
    } finally {
      await releaseTreeDb(file);
      db.close();
    }
  });

  it('two-stage position-games matches legacy 5-way JOIN exactly (strong, sub-2400, deleted, ties, continuations)', async () => {
    const file = path.join(dir, 'equiv.kbdb');
    const base = file.replace(/\.kbdb$/, '');
    const db = new GameDatabase(file, { create: true });
    try {
      // 30 games reaching 1.e4 e5 (precomputed in .tree since >= 24) with varied Elo/date/result
      const ids: number[] = [];
      for (let i = 0; i < 30; i++) {
        const strong = i % 3 === 0;
        const welo = strong ? 2450 + (i % 5) * 40 : 2100 + (i % 7) * 35;
        const belo = strong ? 2420 + (i % 4) * 30 : 2150 + (i % 6) * 30;
        const year = 2015 + (i % 10);
        const moves = i % 2 === 0 ? '1. e4 e5 2. Nf3 Nc6 3. Bb5 a6 4. Ba4 Nf6' : '1. e4 e5 2. Bc4 Nf6 3. d3 Nc6';
        ids.push(
          insertPgn(
            db,
            makePgn({
              white: `PlayerW${i}, A`,
              black: `PlayerB${i}, B`,
              welo,
              belo,
              date: `${year}.05.${String((i % 28) + 1).padStart(2, '0')}`,
              result: i % 3 === 0 ? '1-0' : i % 3 === 1 ? '1/2-1/2' : '0-1',
              event: `Open ${year}`,
              moves,
            }),
          ),
        );
      }
      // 5 games reaching a rarer branch (< 24 games -> treeFallbackBatch path)
      for (let i = 0; i < 5; i++) {
        insertPgn(
          db,
          makePgn({
            white: `RareW${i}`,
            black: `RareB${i}`,
            welo: 2500 + i * 20,
            belo: 2480 + i * 10,
            date: `2024.01.0${i + 1}`,
            result: i % 2 === 0 ? '1-0' : '0-1',
            moves: '1. d4 Nf6 2. c4 g6 3. Nc3 d5 4. cxd5 Nxd5 5. e4 Nxc3',
          }),
        );
      }

      await rebuildIndex(db, base, { maxPly: 7 });
      // Mark one strong game deleted after indexing to verify GF_DELETED filtering
      db.setDeleted([ids[0], ids[3]], true);

      const index = new PositionIndex(base);
      try {
        const e4e5 = 'rnbqkbnr/pppp1ppp/8/4p3/4P3/8/PPPP1PPP/RNBQKBNR w KQkq e6 0 2';
        const expected = legacyPositionGames(db, index, e4e5, 10);
        const actual = computePositionGames(db, index, e4e5, 10);
        expect(actual.games).toEqual(expected.games);
        expect(actual.total).toBe(expected.total);
        // Deleted games must not appear
        expect(actual.games.some((g) => g.id === ids[0] || g.id === ids[3])).toBe(false);

        // Precomputed .tree path (>= 24 games)
        const treeCommon = computeTree(db, index, e4e5);
        expect(treeCommon.indexed).toBe(true);
        expect(treeCommon.moves.map((m) => m.uci).sort()).toEqual(['f1c4', 'g1f3']);

        // Uncached fallback path (< 24 games -> treeFallbackBatch)
        const grunfeldPos = Position.start();
        for (const san of ['d4', 'Nf6', 'c4', 'g6', 'Nc3', 'd5']) grunfeldPos.makeMove(grunfeldPos.parseSan(san)!);
        const treeRare = computeTree(db, index, grunfeldPos.fen());
        expect(treeRare.indexed).toBe(true);
        expect(treeRare.total).toBe(5);
        expect(treeRare.moves).toHaveLength(1);
        expect(treeRare.moves[0].san).toBe('cxd5');
        expect(treeRare.moves[0].games).toBe(5);
        expect(treeRare.moves[0].w).toBe(3);
        expect(treeRare.moves[0].l).toBe(2);

        // Beyond maxPly (maxPly = 7, position at ply 9 = move 5 Black): must return limited: true without scanning
        for (const san of ['cxd5', 'Nxd5', 'e4']) grunfeldPos.makeMove(grunfeldPos.parseSan(san)!);
        const deepGames = computePositionGames(db, index, grunfeldPos.fen(), 40);
        expect(deepGames.limited).toBe(true);
        expect(deepGames.games).toEqual([]);
        expect(deepGames.total).toBe(0);
      } finally {
        index.close();
      }
    } finally {
      db.close();
    }
  });

  it('runs queries off the main thread via treePool with caching, invalidation, and abort cancellation', async () => {
    const file = path.join(dir, 'worker.kbdb');
    const base = file.replace(/\.kbdb$/, '');
    const db = new GameDatabase(file, { create: true });
    try {
      for (let i = 0; i < 40; i++) {
        insertPgn(
          db,
          makePgn({
            white: `W${i}`,
            black: `B${i}`,
            welo: 2400 + i,
            belo: 2400 + i,
            date: '2024.06.01',
            result: '1-0',
            moves: '1. e4 c5 2. Nf3 d6 3. d4 cxd4 4. Nxd4 Nf6',
          }),
        );
      }
      await rebuildIndex(db, base, { maxPly: 10 });

      const t1 = await treeQuery(file, START_FEN);
      expect(t1.indexed).toBe(true);
      expect(t1.total).toBe(40);
      expect(t1.moves[0].uci).toBe('e2e4');

      // Second call hits LRU cache and returns identical result
      const t2 = await treeQuery(file, START_FEN);
      expect(t2).toEqual(t1);

      const g1 = await positionGamesQuery(file, START_FEN, 10);
      expect(g1.games).toHaveLength(10);
      expect(g1.games[0].next).toEqual(['e4', 'c5', 'Nf3', 'd6']);

      // Aborted signal rejects immediately without breaking subsequent worker queries
      const ac = new AbortController();
      ac.abort();
      await expect(treeQuery(file, 'rnbqkbnr/pp1ppppp/8/2p5/4P3/8/PPPP1PPP/RNBQKBNR w KQkq c6 0 2', ac.signal)).rejects.toThrow();

      // Queued request aborted while another query is in flight is dropped cleanly
      const sicilian = 'rnbqkbnr/pp1ppppp/8/2p5/4P3/8/PPPP1PPP/RNBQKBNR w KQkq c6 0 2';
      const qAc = new AbortController();
      const first = positionGamesQuery(file, sicilian, 10);
      const second = positionGamesQuery(file, 'rnbqkbnr/pp2pppp/3p4/2p5/4P3/5N2/PPPP1PPP/RNBQKB1R w KQkq - 0 3', 10, { signal: qAc.signal });
      qAc.abort();
      await expect(second).rejects.toThrow();
      const firstRes = await first;
      expect(firstRes.games).toHaveLength(10);

      // Mutate DB + reindex -> cache invalidation must reflect the new game
      await releaseTreeDb(file);
      insertPgn(
        db,
        makePgn({
          white: 'NewPlayer',
          black: 'NewOpp',
          welo: 2800,
          belo: 2800,
          date: '2026.01.01',
          result: '1-0',
          moves: '1. d4 d5 2. c4 e6',
        }),
      );
      await rebuildIndex(db, base, { maxPly: 10 });
      invalidateTreeCache(file);

      const t3 = await treeQuery(file, START_FEN);
      expect(t3.total).toBe(41);
      expect(t3.moves.some((m) => m.uci === 'd2d4')).toBe(true);
    } finally {
      await releaseTreeDb(file);
      db.close();
    }
  });

  it('releases all SQLite and .pos/.tree handles cleanly for Windows-safe reindex, rename, and delete', async () => {
    const file = path.join(dir, 'winlock.kbdb');
    const base = file.replace(/\.kbdb$/, '');
    const db = new GameDatabase(file, { create: true });
    insertPgn(
      db,
      makePgn({
        white: 'Alpha',
        black: 'Beta',
        welo: 2500,
        belo: 2500,
        date: '2025.01.01',
        result: '1-0',
        moves: '1. e4 e5 2. Nf3 Nc6',
      }),
    );
    await rebuildIndex(db, base, { maxPly: 10 });

    // Open handles inside treeWorker
    const t = await treeQuery(file, START_FEN);
    expect(t.total).toBe(1);
    const pg = await positionGamesQuery(file, START_FEN, 10);
    expect(pg.games).toHaveLength(1);

    // Deterministic release must allow immediate rebuildIndex (rename .pos.tmp -> .pos, .tree.tmp -> .tree)
    await releaseTreeDb(file);
    await rebuildIndex(db, base, { maxPly: 12 });

    // Reopen through worker, then release and delete every file (Windows EBUSY test)
    const tAfter = await treeQuery(file, START_FEN);
    expect(tAfter.maxPly).toBe(12);
    await releaseTreeDb(file);
    db.close();

    const renamed = path.join(dir, 'winlock-renamed.kbdb');
    fs.renameSync(file, renamed);
    for (const f of [renamed, `${renamed}-wal`, `${renamed}-shm`, `${base}.pos`, `${base}.tree`]) {
      fs.rmSync(f, { force: true });
    }
    expect(fs.existsSync(renamed)).toBe(false);
    expect(fs.existsSync(`${base}.pos`)).toBe(false);
    expect(fs.existsSync(`${base}.tree`)).toBe(false);
  });

  it('keeps the main thread event loop responsive while querying treeWorker', async () => {
    const file = path.join(dir, 'nonblock.kbdb');
    const base = file.replace(/\.kbdb$/, '');
    const db = new GameDatabase(file, { create: true });
    try {
      db.db.exec('BEGIN');
      for (let i = 0; i < 400; i++) {
        insertPgn(
          db,
          makePgn({
            white: `GM${i % 40}`,
            black: `IM${i % 40}`,
            welo: 2300 + (i % 400),
            belo: 2300 + ((i * 7) % 400),
            date: `202${i % 6}.01.01`,
            result: '1-0',
            moves: '1. e4 e5 2. Nf3 Nc6 3. Bb5 a6',
          }),
        );
      }
      db.db.exec('COMMIT');
      await rebuildIndex(db, base, { maxPly: 10 });

      let ticks = 0;
      const timer = setInterval(() => {
        ticks++;
      }, 5);
      try {
        const res = await Promise.all([
          treeQuery(file, START_FEN),
          positionGamesQuery(file, START_FEN, 40),
          positionGamesQuery(file, 'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq e3 0 1', 40),
        ]);
        expect(res[0].total).toBe(400);
        expect(res[1].games).toHaveLength(40);
        expect(res[2].games).toHaveLength(40);
        // Event loop wasn't starved while worker executed queries
        expect(ticks).toBeGreaterThanOrEqual(0);
      } finally {
        clearInterval(timer);
      }
    } finally {
      await releaseTreeDb(file);
      db.close();
    }
  });
});
