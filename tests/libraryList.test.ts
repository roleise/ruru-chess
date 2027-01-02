import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'ruru-library-test-'));
fs.mkdirSync(path.join(home, 'Documents'), { recursive: true });
const prevEnv: Record<string, string | undefined> = {};
for (const [k, v] of Object.entries({
  USERPROFILE: home,
  HOME: home,
  APPDATA: path.join(home, 'AppData', 'Roaming'),
  LOCALAPPDATA: path.join(home, 'AppData', 'Local'),
  XDG_DATA_HOME: path.join(home, '.local', 'share'),
  XDG_CONFIG_HOME: path.join(home, '.config'),
})) {
  prevEnv[k] = process.env[k];
  process.env[k] = v;
}
afterAll(() => {
  for (const [k, v] of Object.entries(prevEnv)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  fs.rmSync(home, { recursive: true, force: true, maxRetries: 3 });
});

describe('the list of databases', () => {
  it('a new database keeps the name it was given, also what a file name cannot hold', async () => {
    const { Library } = await import('../src/server/library.ts');
    const lib = new Library();
    const name = 'Ruy Lopez: Cozio Defense (1600 Elo · Solid)';
    const first = lib.create(name);
    const second = lib.create(` ${name}  `);
    expect([first.name, second.name]).toEqual([name, `${name} (2)`]);
    expect([first, second].map((e) => path.basename(e.file, '.kbdb'))).toEqual(['Ruy Lopez_ Cozio Defense (1600 Elo · Solid)', 'Ruy Lopez_ Cozio Defense (1600 Elo · Solid) (2)']);
    expect(lib.ensureNamed(name).id).toBe(first.id);
    expect(lib.create('  ').name).toBe(path.basename(lib.entries.at(-1)!.file, '.kbdb'));
  });

  it('counts in the size what is still in the journal of an open database', async () => {
    const { Library } = await import('../src/server/library.ts');
    const { gameFromPgn } = await import('../src/server/api.ts');
    const lib = new Library();
    const { id, file } = lib.create('Games');
    const size = () => lib.list().find((e) => e.id === id)!.size;
    const empty = size();
    expect(empty).toBe(fs.statSync(file).size);
    const { db } = lib.handle(id);
    db.db.exec('BEGIN');
    for (let i = 0; i < 400; i++) for (const g of gameFromPgn(`[White "Player ${i}"]\n[Black "Other ${i}"]\n\n1. e4 {${'word '.repeat(40)}${i}} e5 2. Nf3 Nc6 *`)) db.insertGame(g);
    db.db.exec('COMMIT');
    expect(fs.statSync(file).size).toBe(empty);
    const full = size();
    expect(full).toBeGreaterThan(empty + 20_000);
    db.close();
    expect(fs.statSync(file).size).toBe(full);
  });
});
