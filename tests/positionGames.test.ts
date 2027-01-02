import { expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseGame } from '../src/core/pgn.ts';
import { encodeGame } from '../src/core/codec.ts';
import { GameDatabase, GF_DELETED } from '../src/server/db/store.ts';
import { positionGames } from '../src/server/db/positionGames.ts';

it('ranks position games before loading the continuations and keeps the first matching ply', () => {
  const folder = mkdtempSync(join(tmpdir(), 'position-games-'));
  const db = new GameDatabase(join(folder, 'reference.kbdb'), { create: true });
  try {
    const game = parseGame('1.e4 e5 2.Nf3 Nc6 3.Bb5 a6 4.Ba4 Nf6 *').game;
    const data = encodeGame(game);
    for (const [rating, year, flags] of [[2250, 2025, 0], [2400, 2020, 0], [2550, 2026, GF_DELETED]]) {
      db.insertGame({ ...data, flags, fen: null, plies: game.plyCount(), headers: {
        ...game.headers, WhiteElo: String(rating), BlackElo: String(rating), Date: year + '.01.01'
      } });
    }
    const ids = Int32Array.from([1, 2, 3]);
    const pos = game.mainline()[1].position();
    const hits = positionGames(db, pos, ids, 1);
    expect(hits).toHaveLength(1);
    expect(hits[0]).toMatchObject({ id: 2, ply: 2, next: ['Nf3', 'Nc6', 'Bb5', 'a6'] });
    expect(positionGames(db, game.mainlineEnd().position(), ids, 40).map(row => row.next)).toEqual([[], []]);
    expect(positionGames(db, game.root.position(), ids, 40).map(row => row.ply)).toEqual([0, 0]);
  } finally {
    db.close();
    rmSync(folder, { recursive: true, force: true });
  }
});
