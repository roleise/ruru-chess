import { afterAll, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  INDEX_MAX_PLY_MIN,
  INDEX_MAX_PLY_WHOLE,
  autoMaxPly,
  estimateIndexBytes,
  nextIndexDepth,
  normalizeIndexMaxPly,
} from '../src/core/indexDepth.ts';
import { Position } from '../src/core/chess.ts';
import { encodeGame } from '../src/core/codec.ts';
import { parseGame } from '../src/core/pgn.ts';
import { GameDatabase } from '../src/server/db/store.ts';
import { rebuildIndex } from '../src/server/db/importer.ts';
import { PositionIndex } from '../src/server/db/posindex.ts';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'knightbase-indexdepth-'));
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

describe('indexDepth', () => {
  it('autoMaxPly matches database size tiers', () => {
    expect(autoMaxPly(10_000)).toBe(INDEX_MAX_PLY_WHOLE);
    expect(autoMaxPly(300_000)).toBe(INDEX_MAX_PLY_WHOLE);
    expect(autoMaxPly(500_000)).toBe(80);
    expect(autoMaxPly(1_500_000)).toBe(40);
    expect(autoMaxPly(5_000_000)).toBe(24);
  });

  it('normalizeIndexMaxPly clamps and ignores empty/invalid inputs', () => {
    expect(normalizeIndexMaxPly(undefined)).toBeUndefined();
    expect(normalizeIndexMaxPly(null)).toBeUndefined();
    expect(normalizeIndexMaxPly('')).toBeUndefined();
    expect(normalizeIndexMaxPly(0)).toBeUndefined();
    expect(normalizeIndexMaxPly(-5)).toBeUndefined();
    expect(normalizeIndexMaxPly('bad')).toBeUndefined();
    expect(normalizeIndexMaxPly(4)).toBe(INDEX_MAX_PLY_MIN);
    expect(normalizeIndexMaxPly(60)).toBe(60);
    expect(normalizeIndexMaxPly('80')).toBe(80);
    expect(normalizeIndexMaxPly(999)).toBe(INDEX_MAX_PLY_WHOLE);
  });

  it('nextIndexDepth picks the next preset >= minPly', () => {
    expect(nextIndexDepth(25)).toBe(40);
    expect(nextIndexDepth(40)).toBe(40);
    expect(nextIndexDepth(41)).toBe(60);
    expect(nextIndexDepth(85)).toBe(120);
    expect(nextIndexDepth(150)).toBe(INDEX_MAX_PLY_WHOLE);
  });

  it('estimateIndexBytes scales monotonically with games and depth', () => {
    expect(estimateIndexBytes(0, 40)).toBe(0);
    const b24 = estimateIndexBytes(1_000_000, 24);
    const b40 = estimateIndexBytes(1_000_000, 40);
    const b80 = estimateIndexBytes(1_000_000, 80);
    const b400 = estimateIndexBytes(1_000_000, 400);
    expect(b24).toBeGreaterThan(200_000_000);
    expect(b40).toBeGreaterThan(b24);
    expect(b80).toBeGreaterThan(b40);
    expect(b400).toBeGreaterThan(b80);
  });

  it('rebuildIndex applies custom maxPly and indexes deeper positions accordingly', async () => {
    const file = path.join(dir, 'custom.kbdb');
    const base = file.replace(/\.kbdb$/, '');
    const db = new GameDatabase(file, { create: true });
    // 14 plies (7 full moves)
    const pgn = '[Event "T"]\n[White "A"]\n[Black "B"]\n[Result "1-0"]\n\n1. e4 e5 2. Nf3 Nc6 3. Bb5 a6 4. Ba4 Nf6 5. O-O Be7 6. Re1 b5 7. Bb3 d6 1-0\n';
    const { game } = parseGame(pgn);
    const enc = encodeGame(game);
    db.insertGame({ headers: game.headers, tokens: enc.tokens, comments: null, fen: null, flags: enc.flags, plies: 14 });

    // Position after 6. Re1 (ply 11)
    const pos11 = Position.start();
    for (const san of ['e4', 'e5', 'Nf3', 'Nc6', 'Bb5', 'a6', 'Ba4', 'Nf6', 'O-O', 'Be7', 'Re1']) {
      pos11.makeMove(pos11.parseSan(san)!);
    }

    await rebuildIndex(db, base, { maxPly: 10 });
    expect(db.getMeta('indexMaxPly')).toBe('10');
    let idx = new PositionIndex(base);
    expect(idx.maxPly).toBe(10);
    expect(idx.count(pos11.hashHi, pos11.hashLo)).toBe(0);
    idx.close();

    await rebuildIndex(db, base, { maxPly: 24 });
    expect(db.getMeta('indexMaxPly')).toBe('24');
    idx = new PositionIndex(base);
    expect(idx.maxPly).toBe(24);
    expect(idx.count(pos11.hashHi, pos11.hashLo)).toBe(1);
    idx.close();
    db.close();
  });
});
