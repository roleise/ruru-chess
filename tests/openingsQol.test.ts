import { afterAll, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Position, START_FEN } from '../src/core/chess.ts';
import { encodeGame } from '../src/core/codec.ts';
import { parseGame } from '../src/core/pgn.ts';
import { parsePositionGamesSort, sortPositionGameRows } from '../src/server/api.ts';
import { rebuildIndex } from '../src/server/db/importer.ts';
import { PositionIndex } from '../src/server/db/posindex.ts';
import { GF_DELETED, GameDatabase } from '../src/server/db/store.ts';
import { positionGamesQuery, releaseTreeDb, shutdownTreeWorker } from '../src/server/db/treePool.ts';
import {
  DEFAULT_TREE_SORT,
  nextRefSort,
  nextTreeSort,
  serverRefSortOf,
  sortRefGames,
  sortTreeMoves,
  type SortableRefGame,
  type SortableTreeMove,
} from '../src/web/components/treeSort.ts';
import {
  EMPTY_OPENING_STATE,
  jumpOpeningPly,
  pushOpeningMoves,
  stepOpeningPly,
  type OpeningStep,
} from '../src/web/windows/db/openingNav.ts';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'knightbase-openings-qol-'));
afterAll(async () => {
  await shutdownTreeWorker();
  fs.rmSync(dir, { recursive: true, force: true });
});

const step = (uci: string, san: string): OpeningStep => ({ uci, san, fen: `fen:${uci}` });

describe('Openings tab non-destructive move navigation', () => {
  it('steps back and forward via ArrowLeft/ArrowRight/Home/End without erasing history', () => {
    let s = pushOpeningMoves(EMPTY_OPENING_STATE, [step('e2e4', 'e4'), step('e7e5', 'e5'), step('g1f3', 'Nf3')]);
    expect(s.ply).toBe(3);
    expect(s.line).toHaveLength(3);

    s = stepOpeningPly(s, -1);
    expect(s.ply).toBe(2);
    expect(s.line).toHaveLength(3);

    s = jumpOpeningPly(s, 0); // Home
    expect(s.ply).toBe(0);
    expect(s.line).toHaveLength(3);

    s = stepOpeningPly(s, -1); // clamped at 0
    expect(s.ply).toBe(0);

    s = jumpOpeningPly(s, s.line.length); // End
    expect(s.ply).toBe(3);

    s = stepOpeningPly(s, 1); // clamped at line.length
    expect(s.ply).toBe(3);
  });

  it('preserves future moves when re-entering the same move, and truncates on a diverging move', () => {
    let s = pushOpeningMoves(EMPTY_OPENING_STATE, [step('e2e4', 'e4'), step('e7e5', 'e5'), step('g1f3', 'Nf3')]);
    s = jumpOpeningPly(s, 1); // after 1.e4

    // Re-entering 1...e5 advances ply without dropping 2.Nf3
    s = pushOpeningMoves(s, [step('e7e5', 'e5')]);
    expect(s.ply).toBe(2);
    expect(s.line.map((m) => m.san)).toEqual(['e4', 'e5', 'Nf3']);

    // Playing a diverging move 1...c5 from ply 1 truncates 1...e5 2.Nf3
    s = jumpOpeningPly(s, 1);
    s = pushOpeningMoves(s, [step('c7c5', 'c5')]);
    expect(s.ply).toBe(2);
    expect(s.line.map((m) => m.san)).toEqual(['e4', 'c5']);
  });
});

describe('TreePanel client sorting helpers', () => {
  const sampleGames: Array<SortableRefGame & { id: number }> = [
    { id: 1, white: 'Carlsen, Magnus', black: 'Nakamura, Hikaru', welo: 2830, belo: 2790, result: 1, date: 20240501, next: ['Nf3', 'Nc6'] },
    { id: 2, white: 'Anand, Viswanathan', black: 'Caruana, Fabiano', welo: 2750, belo: 2805, result: 3, date: 20190310, next: ['Bc4', 'Nf6'] },
    { id: 3, white: 'Gukesh, D', black: 'Ding, Liren', welo: 0, belo: 2720, result: 2, date: 20250101, next: [] },
    { id: 4, white: '?', black: 'Firouzja, Alireza', welo: 2600, belo: 0, result: 0, date: 0, next: ['d4', 'exd4'] },
  ];

  it('cycles Reference Games sort through default -> flipped -> reset (3-state)', () => {
    const s1 = nextRefSort(null, 'welo');
    expect(s1).toEqual({ col: 'welo', desc: true });
    const s2 = nextRefSort(s1, 'welo');
    expect(s2).toEqual({ col: 'welo', desc: false });
    const s3 = nextRefSort(s2, 'welo');
    expect(s3).toBeNull();

    // Text column starts ascending
    const w1 = nextRefSort(null, 'white');
    expect(w1).toEqual({ col: 'white', desc: false });
    expect(serverRefSortOf(w1)).toBeUndefined();
    expect(serverRefSortOf(s1)).toEqual({ col: 'welo', desc: true });
  });

  it('sorts all Reference Games columns and keeps 0 / unknown / empty values at the bottom', () => {
    expect(sortRefGames(sampleGames, { col: 'welo', desc: true }).map((g) => g.id)).toEqual([1, 2, 4, 3]);
    expect(sortRefGames(sampleGames, { col: 'welo', desc: false }).map((g) => g.id)).toEqual([4, 2, 1, 3]);

    expect(sortRefGames(sampleGames, { col: 'belo', desc: true }).map((g) => g.id)).toEqual([2, 1, 3, 4]);
    expect(sortRefGames(sampleGames, { col: 'belo', desc: false }).map((g) => g.id)).toEqual([3, 1, 2, 4]);

    expect(sortRefGames(sampleGames, { col: 'result', desc: true }).map((g) => g.id)).toEqual([1, 3, 2, 4]);
    expect(sortRefGames(sampleGames, { col: 'result', desc: false }).map((g) => g.id)).toEqual([2, 3, 1, 4]);

    expect(sortRefGames(sampleGames, { col: 'date', desc: true }).map((g) => g.id)).toEqual([3, 1, 2, 4]);
    expect(sortRefGames(sampleGames, { col: 'date', desc: false }).map((g) => g.id)).toEqual([2, 1, 3, 4]);

    expect(sortRefGames(sampleGames, { col: 'white', desc: false }).map((g) => g.id)).toEqual([2, 1, 3, 4]);
    expect(sortRefGames(sampleGames, { col: 'white', desc: true }).map((g) => g.id)).toEqual([3, 1, 2, 4]);
    expect(sortRefGames(sampleGames, { col: 'black', desc: false }).map((g) => g.id)).toEqual([2, 3, 4, 1]);

    expect(sortRefGames(sampleGames, { col: 'continuation', desc: false }).map((g) => g.id)).toEqual([2, 4, 1, 3]);
    expect(sortRefGames(sampleGames, { col: 'continuation', desc: true }).map((g) => g.id)).toEqual([1, 4, 2, 3]);
  });

  it('sorts all Opening Moves columns and toggles direction cleanly', () => {
    const moves: SortableTreeMove[] = [
      { san: 'e4', games: 100, w: 40, d: 30, l: 30, score: 0.55, elo: 2450, perf: 2500, year: 2025 },
      { san: 'd4', games: 80, w: 44, d: 20, l: 16, score: 0.675, elo: 2520, perf: 0, year: 2024 },
      { san: 'c4', games: 20, w: 6, d: 8, l: 6, score: 0.5, elo: 0, perf: 2400, year: 2026 },
    ];

    expect(nextTreeSort(DEFAULT_TREE_SORT, 'games')).toEqual({ col: 'games', desc: false });
    expect(nextTreeSort(DEFAULT_TREE_SORT, 'move')).toEqual({ col: 'move', desc: false });
    expect(nextTreeSort(DEFAULT_TREE_SORT, 'elo')).toEqual({ col: 'elo', desc: true });

    expect(sortTreeMoves(moves, { col: 'move', desc: false }).map((m) => m.san)).toEqual(['c4', 'd4', 'e4']);
    expect(sortTreeMoves(moves, { col: 'games', desc: false }).map((m) => m.san)).toEqual(['c4', 'd4', 'e4']);
    expect(sortTreeMoves(moves, { col: 'results', desc: true }).map((m) => m.san)).toEqual(['d4', 'e4', 'c4']);
    expect(sortTreeMoves(moves, { col: 'score', desc: true }).map((m) => m.san)).toEqual(['d4', 'e4', 'c4']);
    expect(sortTreeMoves(moves, { col: 'elo', desc: true }).map((m) => m.san)).toEqual(['d4', 'e4', 'c4']);
    expect(sortTreeMoves(moves, { col: 'elo', desc: false }).map((m) => m.san)).toEqual(['e4', 'd4', 'c4']);
    expect(sortTreeMoves(moves, { col: 'perf', desc: false }).map((m) => m.san)).toEqual(['c4', 'e4', 'd4']);
    expect(sortTreeMoves(moves, { col: 'year', desc: true }).map((m) => m.san)).toEqual(['c4', 'e4', 'd4']);
  });
});

describe('Server-side position-games sorting across candidate pool', () => {
  it('validates sort payload and pulls the true top games by welo, belo, result, and date from >40 candidates', async () => {
    expect(parsePositionGamesSort({ col: 'welo', desc: true })).toEqual({ col: 'welo', desc: true });
    expect(parsePositionGamesSort({ col: 'white', desc: false })).toBeUndefined();
    expect(parsePositionGamesSort(null)).toBeUndefined();

    const file = path.join(dir, 'sorted-pg.kbdb');
    const base = file.replace(/\.kbdb$/, '');
    const db = new GameDatabase(file, { create: true });
    try {
      const insert = (white: string, black: string, welo: number, belo: number, date: string, result: string) => {
        const { game } = parseGame(
          `[Event "T"]\n[Site "S"]\n[Date "${date}"]\n[White "${white}"]\n[Black "${black}"]\n[WhiteElo "${welo}"]\n[BlackElo "${belo}"]\n[Result "${result}"]\n\n1. e4 e5 2. Nf3 Nc6 ${result}`,
        );
        const enc = encodeGame(game);
        return db.insertGame({ headers: game.headers, tokens: enc.tokens, comments: null, fen: null, flags: enc.flags, plies: 4 });
      };

      db.db.exec('BEGIN');
      for (let i = 0; i < 45; i++) {
        insert(`RecentW${i}`, `RecentB${i}`, 2450, 2450, `2025.06.${String((i % 28) + 1).padStart(2, '0')}`, '1/2-1/2');
      }
      const highWhiteId = insert('TopWhite', 'Opp', 2880, 2300, '2012.01.01', '1-0');
      const highBlackId = insert('Opp2', 'TopBlack', 2300, 2870, '2011.01.01', '0-1');
      const oldestId = insert('OldW', 'OldB', 2200, 2200, '1950.01.01', '1-0');
      const unratedId = insert('UnratedW', 'UnratedB', 0, 0, '0000.00.00', '*');
      db.db.exec('COMMIT');

      await rebuildIndex(db, base, { maxPly: 6 });
      const idx = new PositionIndex(base);
      try {
        const pos = Position.fromFen(START_FEN);
        const { ids } = idx.edgeGameIds(pos.hashHi, pos.hashLo, 6000, true);
        const allRows = db.rows(ids).filter((g) => !(g.flags & GF_DELETED));

        const def = sortPositionGameRows([...allRows]).slice(0, 5);
        expect(def.some((g) => g.id === highWhiteId)).toBe(false);

        const byWelo = sortPositionGameRows([...allRows], { col: 'welo', desc: true }).slice(0, 5);
        expect(byWelo[0].id).toBe(highWhiteId);

        const byBelo = sortPositionGameRows([...allRows], { col: 'belo', desc: true }).slice(0, 5);
        expect(byBelo[0].id).toBe(highBlackId);

        const byBlackWin = sortPositionGameRows([...allRows], { col: 'result', desc: false }).slice(0, 5);
        expect(byBlackWin[0].id).toBe(highBlackId);
        expect(byBlackWin.some((g) => g.id === unratedId)).toBe(false);

        const byOldest = sortPositionGameRows([...allRows], { col: 'date', desc: false }).slice(0, 5);
        expect(byOldest[0].id).toBe(oldestId);
        expect(byOldest.some((g) => g.id === unratedId)).toBe(false);

        // Also verify end-to-end through the real treePool worker (with independent sort cache keys)
        const wDef = await positionGamesQuery(file, START_FEN, 5);
        expect(wDef.games.some((g) => g.id === highWhiteId)).toBe(false);
        const wWelo = await positionGamesQuery(file, START_FEN, 5, { sort: { col: 'welo', desc: true } });
        expect(wWelo.games[0].id).toBe(highWhiteId);
        const wBelo = await positionGamesQuery(file, START_FEN, 5, { sort: { col: 'belo', desc: true } });
        expect(wBelo.games[0].id).toBe(highBlackId);
        const wRes = await positionGamesQuery(file, START_FEN, 5, { sort: { col: 'result', desc: false } });
        expect(wRes.games[0].id).toBe(highBlackId);
        const wOld = await positionGamesQuery(file, START_FEN, 5, { sort: { col: 'date', desc: false } });
        expect(wOld.games[0].id).toBe(oldestId);
      } finally {
        await releaseTreeDb(file);
        idx.close();
      }
    } finally {
      db.close();
    }
  });
});
