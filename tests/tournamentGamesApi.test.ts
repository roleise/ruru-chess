import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Router } from '../src/server/http.ts';

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'ruru-tourgames-test-'));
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

type Lib = import('../src/server/library.ts').Library;
type Handler = (req: unknown) => unknown;
type Doc = { id: string; rev: number; state: { players: Array<{ id: number; name: string }>; rounds: Array<{ games: Array<{ white: number; black: number }> }> }; meta: { db?: { id: string; name: string } } };
type Enter = { ok: true; dbId: string; gameId: number; created: boolean; doc?: Doc } | { ok: false; code: string };

let lib: Lib;
let autosaveFile = '';
const routes = new Map<string, Handler>();
const events: Array<[string, unknown]> = [];
const call = async (key: string, params: Record<string, string> = {}, body?: unknown): Promise<any> => {
  const fn = routes.get(key);
  if (!fn) throw new Error(`no route ${key}`);
  return fn({ params, body, query: new URLSearchParams() });
};
const refused = async (p: Promise<unknown>) => {
  try {
    await p;
  } catch (e) {
    return { status: (e as { status?: number }).status, code: (e as Error).message };
  }
  throw new Error('the request was not refused');
};

const KIDS = ['Άννα', 'Νίκος', 'Μαρία', 'Γιώργος', 'Ελένη'];
/** links in the file of the automatic saves */
const links = (): Record<string, { dbId: string; gameId: number }> => JSON.parse(fs.readFileSync(autosaveFile, 'utf8'));
const headers = (dbId: string, gameId: number) => lib.handle(dbId).db.getGame(gameId)!.headers;
const create = async (name: string, extra: Record<string, unknown> = {}): Promise<Doc> => {
  const out = await call('POST /api/tournaments', {}, { name, format: 'swiss', players: KIDS.map((n, i) => ({ name: n, ...(i < 2 ? { rating: 1500 - i * 100 } : {}) })), clock: { minutes: 10, increment: 5 }, settings: { rounds: 3 }, ...extra });
  return out.doc;
};
const change = (id: string, body: Record<string, unknown>) => call('POST /api/tournaments/:id', { id }, body);
const enter = (id: string, ref: unknown, dbName = 'Τουρνουά: Όμιλος') => call('POST /api/tournaments/:id/game', { id }, { ref, dbName }) as Promise<Enter>;
const get = (id: string) => call('GET /api/tournaments/:id', { id }) as Promise<Doc>;

beforeAll(async () => {
  const { APP_DIR } = await import('../src/server/paths.ts');
  const { Library } = await import('../src/server/library.ts');
  const { registerApi } = await import('../src/server/api.ts');
  const { registerTournaments, TournamentStore } = await import('../src/server/tournaments.ts');
  type AnalysisManager = import('../src/server/analysis.ts').AnalysisManager;
  // 600 links of friend games, all newer than anything the test makes: more than the 500 kept
  fs.mkdirSync(APP_DIR, { recursive: true });
  autosaveFile = path.join(APP_DIR, 'autosave.json');
  const far = Date.now() + 1e9;
  fs.writeFileSync(
    autosaveFile,
    JSON.stringify(Object.fromEntries(Array.from({ length: 600 }, (_, i) => [`game:play.example/abcdefgh/${i}`, { dbId: 'gone', gameId: i + 1, at: far + i, white: 'A', black: 'B', date: '' }]))),
  );
  lib = new Library();
  lib.ensureMyGames();
  const add = (m: string) => (p: string, fn: Handler) => routes.set(`${m} ${p}`, fn);
  const router = new Proxy({} as Record<string, unknown>, {
    get: (_t, m: string) => (m === 'broadcast' ? (t: string, d: unknown) => events.push([t, d]) : add(m === 'del' ? 'DELETE' : m.toUpperCase())),
  });
  const games = registerApi(router as unknown as Router, lib, {} as AnalysisManager);
  const dir = path.join(home, 't');
  registerTournaments(router as unknown as Router, new TournamentStore({ dir: path.join(dir, 'tournaments'), classesFile: path.join(dir, 'classes.json'), today: () => '2026-12-18', games }));
});

afterAll(() => {
  for (const e of lib?.entries ?? []) {
    try {
      lib.handle(e.id).db.close();
    } catch {
      // already closed
    }
  }
  for (const [k, v] of Object.entries(prevEnv)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  fs.rmSync(home, { recursive: true, force: true, maxRetries: 3 });
});

describe('private tournaments: "Enter the game"', () => {
  let t: Doc;
  let dbId = '';
  let g11 = 0;

  it('the first game makes the database "Tournament: name"; the game has the headers of the tournament; again: the same game', async () => {
    t = await create('Όμιλος');
    await change(t.id, { rev: 1, op: 'nextRound' });
    const a = await enter(t.id, { round: 1, board: 1 });
    expect(a).toMatchObject({ ok: true, created: true });
    if (!a.ok) return;
    dbId = a.dbId;
    g11 = a.gameId;
    expect(a.doc?.rev).toBe(3);
    expect(a.doc?.meta.db).toEqual({ id: dbId, name: 'Τουρνουά: Όμιλος' });
    expect((await get(t.id)).meta.db).toEqual({ id: dbId, name: 'Τουρνουά: Όμιλος' });
    // the Library shows the name as it is (the file gets a safe name)
    expect(lib.entries.find((e) => e.id === dbId)?.name).toBe('Τουρνουά: Όμιλος');
    expect(events).toContainEqual(['tournaments', { id: t.id, rev: 3 }]);
    expect(events.some(([k]) => k === 'library')).toBe(true);
    const doc = await get(t.id);
    const g = doc.state.rounds[0].games[0];
    const name = (id: number) => doc.state.players.find((p) => p.id === id)!.name;
    expect(headers(dbId, g11)).toMatchObject({ Event: 'Όμιλος', Date: '2026.12.18', Round: '1.1', White: name(g.white), Black: name(g.black), Result: '*', TimeControl: '600+5' });

    const again = await enter(t.id, { round: 1, board: 1 });
    expect(again).toEqual({ ok: true, dbId, gameId: g11, created: false });
    // board 2: a new game in the same database, the tournament unchanged
    const b = await enter(t.id, { round: 1, board: 2 });
    expect(b).toMatchObject({ ok: true, dbId, created: true });
    expect(b.ok && b.doc).toBeFalsy();
    expect((await get(t.id)).rev).toBe(3);
    expect(lib.handle(dbId).db.count()).toBe(2);
    expect(links()[`tour:${t.id}/1.2`]).toMatchObject({ dbId });
  });

  it('no game for a forfeit, a board that is not there or a key from a request', async () => {
    const out = await change(t.id, { rev: 3, op: 'setResult', ref: { round: 1, board: 2 }, result: '+-' });
    expect(out.ok).toBe(true);
    expect(await enter(t.id, { round: 1, board: 2 })).toEqual({ ok: false, code: 'NOT_ALLOWED' });
    expect(await enter(t.id, { round: 2, board: 1 })).toEqual({ ok: false, code: 'NOT_FOUND' });
    expect(await refused(enter(t.id, { round: 'x' }))).toEqual({ status: 400, code: 'BAD_INPUT' });
    expect(await refused(enter('../x', { round: 1, board: 1 }))).toEqual({ status: 400, code: 'BAD_ID' });
    // only the server makes a tournament key
    expect(await refused(call('POST /api/autosave', {}, { key: `tour:${t.id}/1.1`, pgn: '[White "A"]\n[Black "B"]\n\n*\n' }))).toMatchObject({ status: 400 });
    await change(t.id, { rev: 4, op: 'setResult', ref: { round: 1, board: 2 }, result: null });
  });

  it('a different result: the list says what the Library has; Keep writes the result of the tournament in the game', async () => {
    // the game saved on its board with 0-1 (same players and day)
    const h = headers(dbId, g11);
    const pgn = `[Event "${h.Event}"]\n[Date "${h.Date}"]\n[Round "1.1"]\n[White "${h.White}"]\n[Black "${h.Black}"]\n[Result "0-1"]\n\n1. e4 e5 0-1\n`;
    await call('PUT /api/db/:id/game/:gid', { id: dbId, gid: String(g11) }, { pgn });
    let list = (await call('GET /api/tournaments/:id/games', { id: t.id })) as { games: Array<{ ref: unknown; result: string }> };
    expect(list.games.find((x) => JSON.stringify(x.ref) === JSON.stringify({ round: 1, board: 1 }))?.result).toBe('0-1');
    const rev = (await get(t.id)).rev;
    await change(t.id, { rev, op: 'setResult', ref: { round: 1, board: 1 }, result: '1-0' });
    expect(await call('POST /api/tournaments/:id/game/keep', { id: t.id }, { ref: { round: 1, board: 1 } })).toEqual({ ok: true });
    expect(headers(dbId, g11).Result).toBe('1-0');
    // the moves stay
    expect(lib.handle(dbId).db.rows([g11])[0].plies).toBe(2);
    list = await call('GET /api/tournaments/:id/games', { id: t.id });
    expect(list.games.find((x) => JSON.stringify(x.ref) === JSON.stringify({ round: 1, board: 1 }))?.result).toBe('1-0');
    // a board without a result has nothing to keep
    expect(await call('POST /api/tournaments/:id/game/keep', { id: t.id }, { ref: { round: 1, board: 2 } })).toEqual({ ok: false, code: 'NOT_ALLOWED' });
  });

  it('a game in the trash, or with other players or day, is no longer ours: a new game', async () => {
    await call('POST /api/db/:id/delete', { id: dbId }, { ids: [g11] });
    const a = await enter(t.id, { round: 1, board: 1 });
    expect(a).toMatchObject({ ok: true, dbId, created: true });
    expect(a.ok && a.gameId).not.toBe(g11);
    if (!a.ok) return;
    // the game changed on its board to other players: not this board's game any more
    const h = headers(dbId, a.gameId);
    await call('PUT /api/db/:id/game/:gid', { id: dbId, gid: String(a.gameId) }, { pgn: `[White "${h.White}"]\n[Black "Κάποιος άλλος"]\n[Date "${h.Date}"]\n[Result "*"]\n\n*\n` });
    const b = await enter(t.id, { round: 1, board: 1 });
    expect(b).toMatchObject({ ok: true, created: true });
    expect(b.ok && b.gameId).not.toBe(a.gameId);
    g11 = b.ok ? b.gameId : 0;
  });

  it('more than 500 links of friend games do not drop the links of a tournament', async () => {
    // one more friend game: the file keeps the 500 newest of those, and every tournament link
    await call('POST /api/autosave', {}, { key: 'game:play.example/zzzzzzzz/0', pgn: '[White "Ana"]\n[Black "Bob"]\n[Result "*"]\n\n1. d4 *\n' });
    const keys = Object.keys(links());
    expect(keys.filter((k) => k.startsWith('game:'))).toHaveLength(500);
    expect(keys.filter((k) => k.startsWith(`tour:${t.id}/`)).sort()).toEqual([`tour:${t.id}/1.1`, `tour:${t.id}/1.2`]);
    expect(links()[`tour:${t.id}/1.1`].gameId).toBe(g11);
  });

  it('renamed with the tournament only while it has the name it was given', async () => {
    let rev = (await get(t.id)).rev;
    let out = await change(t.id, { rev, op: 'rename', name: 'Όμιλος Γ', dbName: 'Τουρνουά: Όμιλος Γ' });
    expect(out.ok && out.doc.meta.db).toEqual({ id: dbId, name: 'Τουρνουά: Όμιλος Γ' });
    expect(lib.entries.find((e) => e.id === dbId)?.name).toBe('Τουρνουά: Όμιλος Γ');
    // the organizer gives it another name in the Library: it stays
    events.length = 0;
    await call('POST /api/library/:id/rename', { id: dbId }, { name: 'Σχολείο 2026' });
    expect(events.some(([k]) => k === 'library')).toBe(true);
    rev = out.ok ? out.doc.rev : 0;
    out = await change(t.id, { rev, op: 'rename', name: 'Όμιλος Δ', dbName: 'Τουρνουά: Όμιλος Δ' });
    expect(out.ok && out.doc.state).toMatchObject({ name: 'Όμιλος Δ' });
    expect(out.ok && out.doc.meta.db).toEqual({ id: dbId, name: 'Τουρνουά: Όμιλος Γ' });
    expect(lib.entries.find((e) => e.id === dbId)?.name).toBe('Σχολείο 2026');
  });

  it('the database removed from the Library: the next game makes a new one, with a new id', async () => {
    await call('POST /api/library/:id/remove', { id: dbId }, { deleteFiles: false });
    expect(lib.entries.some((e) => e.id === dbId)).toBe(false);
    // its links went with it
    expect(Object.values(links()).some((r) => r.dbId === dbId)).toBe(false);
    expect((await call('GET /api/tournaments/:id/games', { id: t.id })).games).toEqual([]);
    const a = await enter(t.id, { round: 1, board: 1 }, 'Τουρνουά: Όμιλος Δ');
    expect(a).toMatchObject({ ok: true, created: true });
    if (!a.ok) return;
    expect(a.dbId).not.toBe(dbId);
    expect(a.doc?.meta.db).toEqual({ id: a.dbId, name: 'Τουρνουά: Όμιλος Δ' });
    expect(lib.entries.find((e) => e.id === a.dbId)?.name).toBe('Τουρνουά: Όμιλος Δ');
    dbId = a.dbId;
  });

  it('knockout: the key names the match, the Round is "round.match.game"', async () => {
    const k = await create('Κύπελλο', { format: 'ko', players: KIDS.slice(0, 4).map((name) => ({ name })), settings: { gamesPerMatch: 1 } });
    const a = await enter(k.id, { match: 'W1-2', game: 1 }, 'Τουρνουά: Κύπελλο');
    expect(a).toMatchObject({ ok: true, created: true });
    if (!a.ok) return;
    expect(headers(a.dbId, a.gameId).Round).toBe('1.2.1');
    expect(links()[`tour:${k.id}/W1-2.1`]).toMatchObject({ dbId: a.dbId });
    // a match of a later round has no players yet
    expect(await enter(k.id, { match: 'W2-1', game: 1 }, 'Τουρνουά: Κύπελλο')).toEqual({ ok: false, code: 'NOT_FOUND' });
  });

  it('deleting the tournament forgets its links; the database and the links of another tournament stay', async () => {
    await call('DELETE /api/tournaments/:id', { id: t.id });
    const keys = Object.keys(links());
    expect(keys.some((x) => x.startsWith(`tour:${t.id}/`))).toBe(false);
    expect(keys.some((x) => x.startsWith('tour:') && !x.startsWith(`tour:${t.id}/`))).toBe(true);
    expect(lib.entries.some((e) => e.id === dbId)).toBe(true);
    expect(lib.handle(dbId).db.count()).toBe(1);
  });
});
