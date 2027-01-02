import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import type { Router } from '../src/server/http.ts';

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'ruru-autosave-test-'));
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

const PGN = (moves: string) => `[Event "Game with a friend"]\n[Site "play.ruruchess.com"]\n[White "Ana"]\n[Black "Bob"]\n[Result "*"]\n\n${moves} *\n`;

describe('automatic saving: one database game per key', () => {
  it('saves once, then updates in place; follows the chosen database; never revives a deleted game', async () => {
    const { Library } = await import('../src/server/library.ts');
    const { registerApi } = await import('../src/server/api.ts');
    const { GF_DELETED } = await import('../src/server/db/store.ts');
    type AnalysisManager = import('../src/server/analysis.ts').AnalysisManager;
    const lib = new Library();
    lib.ensureMyGames();
    const my = lib.entries.find((e) => e.kind === 'mygames')!;
    expect(my).toBeTruthy();
    const { router, call } = mockRouter();
    registerApi(router, lib, {} as AnalysisManager);
    const count = (id: string) => lib.handle(id).db.count();
    const close = () => opened.push(...[my.id, other.id].map((id) => lib.handle(id).db));
    type Rec = { dbId: string; gameId: number; updated: boolean };

    // finished game: goes to My Games
    const key = 'game:play.ruruchess.com/abcdefgh/0';
    const a = (await call('POST /api/autosave', { body: { key, pgn: PGN('1. e4 e5') } })) as Rec;
    expect(a).toMatchObject({ dbId: my.id, updated: false });
    expect(count(my.id)).toBe(1);

    // Save again (or the next automatic save): same game, new moves, no copy
    const b = (await call('POST /api/autosave', { body: { key, pgn: PGN('1. e4 e5 2. Nf3') } })) as Rec;
    expect(b).toMatchObject({ dbId: my.id, gameId: a.gameId, updated: true });
    expect(count(my.id)).toBe(1);
    expect(lib.handle(my.id).db.rows([a.gameId])[0].plies).toBe(3);
    expect(((await call('GET /api/autosave', { query: `key=${encodeURIComponent(key)}` })) as { saved: Rec }).saved.gameId).toBe(a.gameId);

    // rematch = new key = new game; a database chosen in Settings is used for new games
    const other = lib.create('Club');
    lib.saveSettings({ ui: { ...(lib.settings.ui ?? {}), autoSaveDb: other.id } });
    const c = (await call('POST /api/autosave', { body: { key: 'game:play.ruruchess.com/abcdefgh/1', pgn: PGN('1. d4') } })) as Rec;
    expect(c).toMatchObject({ dbId: other.id, updated: false });
    expect(count(my.id)).toBe(1);

    // the user deleted the saved game: a later save makes a new one instead of reviving it
    lib.handle(other.id).db.setDeleted([c.gameId], true);
    const d = (await call('POST /api/autosave', { body: { key: 'game:play.ruruchess.com/abcdefgh/1', pgn: PGN('1. d4 d5') } })) as Rec;
    expect(d.updated).toBe(false);
    expect(d.gameId).not.toBe(c.gameId);
    expect(lib.handle(other.id).db.rows([c.gameId])[0].flags & GF_DELETED).toBeTruthy();

    // malformed key or empty game: refused
    await expect(async () => call('POST /api/autosave', { body: { key: '../x', pgn: PGN('1. e4') } })).rejects.toThrow();
    await expect(async () => call('POST /api/autosave', { body: { key: 'analysis:play.ruruchess.com/zz22yy33', pgn: '' } })).rejects.toThrow();

    // the map survives a restart (file in APP_DIR)
    const { router: r2, call: call2 } = mockRouter();
    registerApi(r2, lib, {} as AnalysisManager);
    const e = (await call2('POST /api/autosave', { body: { key, pgn: PGN('1. e4 e5 2. Nf3 Nc6') } })) as Rec;
    expect(e).toMatchObject({ gameId: a.gameId, updated: true });
    expect(count(my.id)).toBe(1);
    close();
  });

  it('never updates a game that is no longer ours (ids come back after a permanent delete)', async () => {
    const { Library } = await import('../src/server/library.ts');
    const { registerApi } = await import('../src/server/api.ts');
    type AnalysisManager = import('../src/server/analysis.ts').AnalysisManager;
    const lib = new Library();
    const my = lib.ensureMyGames();
    // back to the default database ("My Games")
    lib.saveSettings({ ui: { ...(lib.settings.ui ?? {}), autoSaveDb: undefined } });
    const { router, call } = mockRouter();
    registerApi(router, lib, {} as AnalysisManager);
    const gdb = lib.handle(my.id).db;
    opened.push(gdb);
    type Rec = { dbId: string; gameId: number; updated: boolean };
    const saved = async (key: string) => ((await call('GET /api/autosave', { query: `key=${encodeURIComponent(key)}` })) as { saved: Rec | null }).saved;

    // a shared analysis saved as game N, then permanently deleted by a path that does not tell autosave
    const key = 'analysis:play.ruruchess.com/zz22yy33';
    const a = (await call('POST /api/autosave', { body: { key, pgn: PGN('1. e4 e5') } })) as Rec;
    expect(a.dbId).toBe(my.id);
    gdb.deleteGames([a.gameId]);
    // the next new game (e.g. from the Lichess sync) gets the same id
    const foreignPgn = '[Event "Rated blitz"]\n[Site "lichess.org"]\n[Date "2026.12.15"]\n[White "Carla"]\n[Black "Dan"]\n[Result "0-1"]\n\n1. d4 Nf6 0-1\n';
    expect(lib.addPgn!(my.id, foreignPgn)).toBe(1);
    // SQLite gave it the deleted game's id
    expect(gdb.getGame(a.gameId)?.headers.White).toBe('Carla');
    // not ours: GET says not saved, and saving again leaves the foreign game alone and adds a new one
    expect(await saved(key)).toBeNull();
    const b = (await call('POST /api/autosave', { body: { key, pgn: PGN('1. e4 e5 2. Nf3') } })) as Rec;
    expect(b.updated).toBe(false);
    expect(b.gameId).not.toBe(a.gameId);
    const foreign = gdb.getGame(a.gameId)!;
    expect([foreign.headers.White, foreign.headers.Black, foreign.headers.Event, foreign.row.plies]).toEqual(['Carla', 'Dan', 'Rated blitz', 2]);
    // from now on the key points to the new game and updates it in place
    expect((await saved(key))?.gameId).toBe(b.gameId);
    const c = (await call('POST /api/autosave', { body: { key, pgn: PGN('1. e4 e5 2. Nf3 Nc6') } })) as Rec;
    expect(c).toMatchObject({ gameId: b.gameId, updated: true });

    // Delete in the list (erase) and emptying the bin (purge) drop the key
    await call('POST /api/db/:id/erase', { params: { id: my.id }, body: { ids: [b.gameId] } });
    expect(await saved(key)).toBeNull();
    const d = (await call('POST /api/autosave', { body: { key, pgn: PGN('1. c4') } })) as Rec;
    gdb.setDeleted([d.gameId], true);
    await call('POST /api/db/:id/purge', { params: { id: my.id } });
    expect(await saved(key)).toBeNull();

    // removing the database drops its keys too (a database created again at the same path gets the same id)
    const club = lib.create('Club2');
    const e = (await call('POST /api/autosave', { body: { key: 'game:play.ruruchess.com/abcdefgh/5', dbId: club.id, pgn: PGN('1. e4') } })) as Rec;
    expect(e.dbId).toBe(club.id);
    lib.remove(club.id, true);
    expect(await saved('game:play.ruruchess.com/abcdefgh/5')).toBeNull();
  });
});
