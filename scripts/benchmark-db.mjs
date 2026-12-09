// Isolated SQLite write/index benchmark; never opens a user database.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { DatabaseSync } from 'node:sqlite';
import { GameDatabase, INDEXES } from '../src/server/db/store.ts';

const count = Number(process.argv.find((a) => a.startsWith('--games='))?.split('=')[1] ?? 120000);
if (!Number.isInteger(count) || count < 1 || count > 1000000) throw new Error('Invalid benchmark size');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ruru-db-benchmark-'));
const games = Array.from({ length: count }, (_, i) => ({
  headers: { White: `Player ${i % 30001}`, Black: `Player ${(i * 7 + 3) % 30001}`, Event: `Event ${i % 2000}`, Site: `Site ${i % 100}`, Date: `${1980 + i % 45}.01.01`, Result: ['1-0', '0-1', '1/2-1/2'][i % 3], WhiteElo: String(1200 + i % 1600), BlackElo: String(1200 + (i * 3) % 1600), ECO: `C${String(i % 100).padStart(2, '0')}` },
  tokens: new Uint16Array(80), comments: null, fen: null, flags: 0, plies: 80,
}));
try {
  for (let run = 0; run < 3; run++) {
    const file = path.join(dir, `run-${run}.kbdb`);
    const db = new GameDatabase(file, { create: true });
    db.dropIndexes(); db.beginBulk();
    const start = performance.now();
    for (let at = 0; at < count; at += 2000) {
      db.insertBatch(games.slice(at, at + 2000), at + 1);
      if ((at + 2000) % 20000 === 0) db.commitBulk();
    }
    db.endBulk();
    const inserted = performance.now();
    if (db.count() !== count) throw new Error('Incorrect row count');
    db.close();
    const connection = new DatabaseSync(file);
    if (process.argv.includes('--tuned-indexes')) connection.exec('PRAGMA cache_size=-65536; PRAGMA synchronous=NORMAL;');
    const indexStart = performance.now();
    connection.exec(INDEXES); connection.exec('ANALYZE');
    const indexMs = performance.now() - indexStart;
    const integrity = connection.prepare('PRAGMA quick_check').get();
    connection.close();
    console.log(JSON.stringify({ run, games: count, writeMs: Math.round(inserted - start), indexMs: Math.round(indexMs), gamesPerSecond: Math.round(count * 1000 / (inserted - start)), integrity }));
  }
} finally { fs.rmSync(dir, { recursive: true, force: true }); }
