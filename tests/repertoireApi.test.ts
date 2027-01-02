import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import type { Router } from '../src/server/http.ts';

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'ruru-repertoire-test-'));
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
/** databases the test opened: closed before the folder is removed (Windows keeps open files) */
const opened: Array<{ close(): void }> = [];
afterAll(() => {
  for (const d of opened) d.close();
  for (const [k, v] of Object.entries(prevEnv)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  fs.rmSync(home, { recursive: true, force: true, maxRetries: 3 });
});

type Handler = (req: unknown) => unknown;
/** records every route registerApi adds (get, post, put, del...) */
function mockRouter() {
  const routes = new Map<string, Handler>();
  const router = new Proxy({} as Record<string, unknown>, {
    get: (_t, m: string) => (p: string, fn: Handler) => {
      if (typeof p === 'string' && typeof fn === 'function') routes.set(`${m.toUpperCase()} ${p}`, fn);
    },
  });
  const call = (key: string, req: { body?: unknown; query?: string; params?: Record<string, string> } = {}) => {
    const fn = routes.get(key);
    if (!fn) throw new Error(`no route ${key}`);
    return fn({ params: req.params ?? {}, query: new URLSearchParams(req.query ?? ''), body: req.body });
  };
  return { router: router as unknown as Router, call };
}

const PGN = (white: string, black: string, moves: string, event = 'Rapid') => `[Event "${event}"]\n[White "${white}"]\n[Black "${black}"]\n[Date "2026.12.01"]\n[Result "*"]\n\n${moves} *\n\n`;

describe('deviation check', () => {
  it('of the games of one player, only those with the colour of the repertoire', async () => {
    const { Library } = await import('../src/server/library.ts');
    const { registerApi } = await import('../src/server/api.ts');
    type AnalysisManager = import('../src/server/analysis.ts').AnalysisManager;
    const lib = new Library();
    const { router, call } = mockRouter();
    registerApi(router, lib, {} as AnalysisManager);
    const base = async (name: string, pgn: string) => {
      const { entry } = (await call('POST /api/library/new', { body: { name } })) as { entry: { id: string } };
      opened.push(lib.handle(entry.id).db);
      await call('POST /api/db/:id/games', { params: { id: entry.id }, body: { pgn } });
      return entry.id;
    };
    const repertoire = await base('White', PGN('Repertoire', '?', '1. e4 c5 2. Nf3 d6 3. d4', 'Repertoire White'));
    const mine =
      PGN('Ana', 'r1', '1. e4 c5 2. Nf3 d6 3. Bb5+') + // left by Ana
      PGN('Ana', 'r2', '1. e4 c5 2. Nf3 e6') + // left by the opponent
      PGN('r3', 'Ana', '1. e4 c5 2. Nf3 d6 3. Bc4'); // Ana had Black
    type Reply = { player: string; mySide: string; totalScanned: number; deviations: Array<{ moveLabel: string; who: string }> };
    const check = (gamesDb: string) => call('POST /api/repertoire/deviations', { body: { repertoire, gamesDb } }) as Reply;
    const found = (r: Reply) => r.deviations.map((d) => `${d.moveLabel} ${d.who}`).sort();

    const own = check(await base('Ana', mine));
    expect([own.player, own.mySide, own.totalScanned]).toEqual(['Ana', 'white', 2]);
    expect(found(own)).toEqual(['2...e6 opponent', '3.Bb5+ mine']);

    // a collection of many players: every game
    const all = check(await base('Collection', PGN('a', 'b', '1. e4 c5 2. Nf3 d6 3. Bb5+') + PGN('c', 'd', '1. e4 c5 2. Nf3 e6') + PGN('e', 'f', '1. e4 c5 2. Nf3 d6 3. Bc4')));
    expect([all.player, all.totalScanned, all.deviations.length]).toEqual(['', 3, 3]);
  });
});
