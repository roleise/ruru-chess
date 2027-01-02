import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import type { Router } from '../src/server/http.ts';

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'ruru-tournaments-test-'));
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

type Handler = (req: unknown) => unknown;
type Doc = {
  id: string;
  rev: number;
  state: {
    name: string;
    players: Array<{ id: number; name: string }>;
    rounds: Array<{ games: Array<{ result: unknown }> }>;
    matches: Array<{ id: string; round: number; a: unknown; b: unknown; games: Array<{ white: number; black: number; result: unknown; armageddon?: true }> }>;
    settings: { rounds: number };
    ended?: number;
  };
  meta: { dates: Record<string, string> };
  fromBak?: boolean;
};
type Out = { ok: true; doc: Doc; warn: string[] } | { ok: false; code: string; data?: unknown };

/** A store in its own folder and the routes it registers. */
async function setup() {
  const { registerTournaments, TournamentStore } = await import('../src/server/tournaments.ts');
  const dir = fs.mkdtempSync(path.join(home, 't-'));
  const store = new TournamentStore({ dir: path.join(dir, 'tournaments'), classesFile: path.join(dir, 'classes.json'), today: () => '2026-12-18' });
  const routes = new Map<string, Handler>();
  const events: Array<[string, unknown]> = [];
  const add = (m: string) => (p: string, fn: Handler) => routes.set(`${m} ${p}`, fn);
  const router = { get: add('GET'), post: add('POST'), put: add('PUT'), del: add('DELETE'), broadcast: (t: string, d: unknown) => events.push([t, d]) };
  registerTournaments(router as unknown as Router, store);
  const call = async (key: string, params: Record<string, string> = {}, body?: unknown): Promise<any> => {
    const fn = routes.get(key);
    if (!fn) throw new Error(`no route ${key}`);
    return fn({ params, body, query: new URLSearchParams() });
  };
  /** status and code of a refused request */
  const refused = async (p: Promise<unknown>) => {
    try {
      await p;
    } catch (e) {
      return { status: (e as { status?: number }).status, code: (e as Error).message };
    }
    throw new Error('the request was not refused');
  };
  const file = (id: string) => path.join(store.dir, `${id}.json`);
  const create = async (extra: Record<string, unknown> = {}) => {
    const out = (await call('POST /api/tournaments', {}, { name: 'Όμιλος Β2', format: 'swiss', players: KIDS.map((name) => ({ name })), clock: { minutes: 5, increment: 3 }, settings: { rounds: 5 }, ...extra })) as Out;
    if (!out.ok) throw new Error(out.code);
    return out.doc;
  };
  const change = (id: string, body: Record<string, unknown>) => call('POST /api/tournaments/:id', { id }, body) as Promise<Out>;
  return { dir, store, call, refused, file, create, change, events };
}

const KIDS = ['Άννα', 'Νίκος', 'Μαρία', 'Γιώργος', 'Ελένη', 'Κώστας', 'Σοφία', 'Δημήτρης', 'Ζωή', 'Αλέξης'];
const readJson = (f: string) => JSON.parse(fs.readFileSync(f, 'utf8'));

describe('private tournaments: storage and routes', () => {
  it('create, read, list and change: the id comes from the server, the revision goes up, a paired round gets its date', async () => {
    const t = await setup();
    const doc = await t.create({ id: '../evil' });
    expect(doc.id).toMatch(/^[0-9a-f]{16}$/);
    expect(doc.rev).toBe(1);
    expect(fs.existsSync(t.file(doc.id))).toBe(true);
    expect(fs.existsSync(`${t.file(doc.id)}.bak`)).toBe(false);
    expect(fs.existsSync(path.join(t.store.dir, '..', 'evil.json'))).toBe(false);
    expect(await t.call('GET /api/tournaments')).toEqual({
      tournaments: [
        {
          id: doc.id,
          broken: false,
          name: 'Όμιλος Β2',
          format: 'swiss',
          players: 10,
          rounds: 5,
          clock: { minutes: 5, increment: 3 },
          updated: expect.any(String),
          progress: { kind: 'round', round: 1, of: 5 },
        },
      ],
    });

    const out = await t.change(doc.id, { rev: 1, op: 'nextRound' });
    expect(out.ok).toBe(true);
    if (!out.ok) return;
    expect(out.doc.rev).toBe(2);
    expect(out.doc.state.rounds).toHaveLength(1);
    expect(out.doc.meta.dates).toEqual({ 1: '2026-12-18' });
    expect(readJson(`${t.file(doc.id)}.bak`).rev).toBe(1);
    expect(((await t.call('GET /api/tournaments/:id', { id: doc.id })) as Doc).rev).toBe(2);
    expect(t.events).toContainEqual(['tournaments', { id: doc.id, rev: 2 }]);

    // a refused change (core code) leaves the file as it is
    const no = await t.change(doc.id, { rev: 2, op: 'setResult', ref: { round: 3, board: 1 }, result: '1-0' });
    expect(no).toEqual({ ok: false, code: 'UNKNOWN_GAME' });
    expect(readJson(t.file(doc.id)).rev).toBe(2);
  });

  it('two changes on the same revision: the second is refused (REV) and changes nothing', async () => {
    const t = await setup();
    const doc = await t.create();
    await t.change(doc.id, { rev: 1, op: 'nextRound' });
    const first = await t.change(doc.id, { rev: 2, op: 'setResult', ref: { round: 1, board: 1 }, result: '1-0' });
    expect(first.ok).toBe(true);
    // the other window still has revision 2
    expect(await t.refused(t.change(doc.id, { rev: 2, op: 'setResult', ref: { round: 1, board: 1 }, result: '0-1' }))).toEqual({ status: 409, code: 'REV' });
    expect(await t.refused(t.change(doc.id, { op: 'undoRound' }))).toEqual({ status: 409, code: 'REV' });
    const now = (await t.call('GET /api/tournaments/:id', { id: doc.id })) as Doc;
    expect(now.rev).toBe(3);
    expect(now.state.rounds[0].games[0].result).toBe('1-0');
  });

  it('.bak: a file that does not read opens from its copy, and the copy is never replaced by the broken file', async () => {
    const t = await setup();
    const doc = await t.create();
    await t.change(doc.id, { rev: 1, op: 'nextRound' });
    const text = fs.readFileSync(t.file(doc.id), 'utf8');
    fs.writeFileSync(t.file(doc.id), text.slice(0, text.length / 2));

    const got = (await t.call('GET /api/tournaments/:id', { id: doc.id })) as Doc;
    expect([got.rev, got.fromBak, got.state.rounds.length]).toEqual([1, true, 0]);
    expect((await t.call('GET /api/tournaments')).tournaments[0]).toMatchObject({ id: doc.id, broken: false });

    const out = await t.change(doc.id, { rev: 1, op: 'nextRound' });
    expect(out.ok && out.doc.rev).toBe(2);
    expect(readJson(t.file(doc.id)).rev).toBe(2);
    expect(readJson(`${t.file(doc.id)}.bak`).rev).toBe(1);
    expect(((await t.call('GET /api/tournaments/:id', { id: doc.id })) as Doc).fromBak).toBe(false);
  });

  it('a write cut in the middle: the file stays as it was and the half-written .tmp is ignored, then replaced', async () => {
    const t = await setup();
    const doc = await t.create();
    fs.writeFileSync(`${t.file(doc.id)}.tmp`, '{"v":1,"rev":');
    const got = (await t.call('GET /api/tournaments/:id', { id: doc.id })) as Doc;
    expect([got.rev, got.fromBak]).toEqual([1, false]);
    expect(await t.call('GET /api/tournaments')).toMatchObject({ tournaments: [{ id: doc.id, broken: false }] });
    const out = await t.change(doc.id, { rev: 1, op: 'rename', name: '  Όμιλος   Β3 ' });
    expect(out.ok && [out.doc.rev, out.doc.state.name]).toEqual([2, 'Όμιλος Β3']);
    expect(fs.existsSync(`${t.file(doc.id)}.tmp`)).toBe(false);
    expect(readJson(t.file(doc.id)).state.name).toBe('Όμιλος Β3');
  });

  it('file and .bak both broken: listed as broken, never written over; only the delete removes them', async () => {
    const t = await setup();
    const doc = await t.create();
    await t.change(doc.id, { rev: 1, op: 'nextRound' });
    fs.writeFileSync(t.file(doc.id), '{"v":1,');
    fs.writeFileSync(`${t.file(doc.id)}.bak`, 'not json');
    const other = await t.create({ name: 'Κύπελλο' });

    expect((await t.call('GET /api/tournaments')).tournaments).toEqual([expect.objectContaining({ id: other.id, broken: false }), { id: doc.id, broken: true }]);
    expect(await t.refused(t.call('GET /api/tournaments/:id', { id: doc.id }))).toEqual({ status: 409, code: 'BROKEN' });
    expect(await t.refused(t.change(doc.id, { rev: 2, op: 'undoRound' }))).toEqual({ status: 409, code: 'BROKEN' });
    expect(fs.readFileSync(t.file(doc.id), 'utf8')).toBe('{"v":1,');
    expect(fs.readFileSync(`${t.file(doc.id)}.bak`, 'utf8')).toBe('not json');

    expect(await t.call('DELETE /api/tournaments/:id', { id: doc.id })).toEqual({ ok: true });
    expect([fs.existsSync(t.file(doc.id)), fs.existsSync(`${t.file(doc.id)}.bak`)]).toEqual([false, false]);
    expect(await t.call('GET /api/tournaments')).toMatchObject({ tournaments: [{ id: other.id }] });
  });

  it('delete removes the file, its .bak and a leftover .tmp', async () => {
    const t = await setup();
    const doc = await t.create();
    await t.change(doc.id, { rev: 1, op: 'nextRound' });
    fs.writeFileSync(`${t.file(doc.id)}.tmp`, 'x');
    await t.call('DELETE /api/tournaments/:id', { id: doc.id });
    expect(fs.readdirSync(t.store.dir)).toEqual([]);
    expect(await t.refused(t.call('GET /api/tournaments/:id', { id: doc.id }))).toEqual({ status: 404, code: 'NOT_FOUND' });
    expect(await t.refused(t.call('DELETE /api/tournaments/:id', { id: doc.id }))).toEqual({ status: 404, code: 'NOT_FOUND' });
  });

  it('ids: no request reaches a file outside the folder', async () => {
    const t = await setup();
    await t.create();
    // a tournament-shaped file just outside the folder
    const outside = path.join(t.store.dir, '..', 'outside.json');
    fs.copyFileSync(path.join(t.store.dir, fs.readdirSync(t.store.dir)[0]), outside);
    const ids = ['../outside', '..\\outside', '..%2Foutside', 'ABCDEF0123456789', '0123456789abcde', '0123456789abcdef0', '0123456789abcdef.json', ''];
    for (const id of ids) {
      expect(await t.refused(t.call('GET /api/tournaments/:id', { id }))).toEqual({ status: 400, code: 'BAD_ID' });
      expect(await t.refused(t.change(id, { rev: 1, op: 'rename', name: 'x' }))).toEqual({ status: 400, code: 'BAD_ID' });
      expect(await t.refused(t.call('DELETE /api/tournaments/:id', { id }))).toEqual({ status: 400, code: 'BAD_ID' });
    }
    expect(fs.existsSync(outside)).toBe(true);
    await t.call('POST /api/classes', {}, { rev: 0, name: 'Β2', kids: [] });
    expect(await t.refused(t.call('PUT /api/classes/:id', { id: '../outside' }, { rev: 1, name: 'x', kids: [] }))).toEqual({ status: 400, code: 'BAD_ID' });
  });

  it('names: an empty name or the same name twice is refused (spaces, case and accents ignored)', async () => {
    const t = await setup();
    const players = (names: string[]) => names.map((name) => ({ name }));
    expect(await t.refused(t.create({ players: players(['Νίκος', 'Άννα', ' ΝΙΚΟΣ ']) }))).toEqual({ status: 400, code: 'DUPLICATE_NAME' });
    expect(await t.refused(t.create({ players: players(['Νίκος', '   ']) }))).toEqual({ status: 400, code: 'EMPTY_NAME' });
    expect(await t.refused(t.create({ name: ' ' }))).toEqual({ status: 400, code: 'EMPTY_NAME' });
    expect(fs.existsSync(t.store.dir) ? fs.readdirSync(t.store.dir) : []).toEqual([]);
    // the core's own refusals come back as codes
    expect(await t.call('POST /api/tournaments', {}, { name: 'x', format: 'swiss', players: players(['Άννα']), clock: { minutes: 5, increment: 3 } })).toEqual({ ok: false, code: 'TOO_FEW_PLAYERS' });

    const doc = await t.create({ players: players([' Νίκος  Κ. ', 'Άννα', 'Ζωή']), settings: { rounds: 2 } });
    expect(doc.state.players.map((p) => p.name)).toEqual(['Νίκος Κ.', 'Άννα', 'Ζωή']);
    expect(await t.refused(t.change(doc.id, { rev: 1, op: 'addPlayer', player: { name: 'αννα' } }))).toEqual({ status: 400, code: 'DUPLICATE_NAME' });
    const out = await t.change(doc.id, { rev: 1, op: 'addPlayer', player: { name: 'Νίκος', rating: 1200 } });
    expect(out.ok && out.doc.state.players.map((p) => p.name)).toEqual(['Νίκος Κ.', 'Άννα', 'Ζωή', 'Νίκος']);
  });

  it('round dates: the first result of a round-robin round sets its day; the organizer can change it', async () => {
    const t = await setup();
    const doc = await t.create({ format: 'rr', players: KIDS.slice(0, 4).map((name) => ({ name })), settings: undefined });
    expect(doc.meta.dates).toEqual({});
    let out = await t.change(doc.id, { rev: 1, op: 'setResult', ref: { round: 2, board: 1 }, result: '1/2' });
    expect(out.ok && out.doc.meta.dates).toEqual({ 2: '2026-12-18' });
    out = await t.change(doc.id, { rev: 2, op: 'setDate', round: 2, date: '2026-12-11' });
    expect(out.ok && out.doc.meta.dates).toEqual({ 2: '2026-12-11' });
    out = await t.change(doc.id, { rev: 3, op: 'setResult', ref: { round: 2, board: 2 }, result: '1-0' });
    expect(out.ok && out.doc.meta.dates).toEqual({ 2: '2026-12-11' });
    expect(await t.refused(t.change(doc.id, { rev: 4, op: 'setDate', round: 2, date: '2026-02-30' }))).toEqual({ status: 400, code: 'BAD_INPUT' });
    expect(await t.refused(t.change(doc.id, { rev: 4, op: 'setDate', round: 9, date: '2026-12-11' }))).toEqual({ status: 400, code: 'BAD_INPUT' });
  });
});

describe('list and creation details', () => {
  it('the day of round 1 and the class come with the creation; the list says where each tournament stands', async () => {
    const t = await setup();
    const cls = '0123456789abcdef';
    const doc = await t.create({ date: '2026-12-20', classId: cls, players: KIDS.slice(0, 4).map((name) => ({ name })), settings: { rounds: 2 } });
    expect(doc.meta).toMatchObject({ dates: { 1: '2026-12-20' }, classId: cls });
    // pairing round 1 keeps the day the organizer chose; round 2 gets today
    let out = await t.change(doc.id, { rev: 1, op: 'nextRound' });
    expect(out.ok && out.doc.meta.dates).toEqual({ 1: '2026-12-20' });
    for (let b = 1; b <= 2; b++) out = await t.change(doc.id, { rev: 1 + b, op: 'setResult', ref: { round: 1, board: b }, result: '1-0' });
    out = await t.change(doc.id, { rev: 4, op: 'nextRound' });
    expect(out.ok && out.doc.meta.dates).toEqual({ 1: '2026-12-20', 2: '2026-12-18' });
    expect((await t.call('GET /api/tournaments')).tournaments[0]).toMatchObject({ classId: cls, progress: { kind: 'round', round: 2, of: 2 } });
    for (let b = 1; b <= 2; b++) out = await t.change(doc.id, { rev: 4 + b, op: 'setResult', ref: { round: 2, board: b }, result: '1/2' });
    const done = (await t.call('GET /api/tournaments')).tournaments[0].progress;
    expect(done.kind).toBe('done');
    expect(done.first.length).toBeGreaterThan(0);
    expect(done.first.every((n: string) => KIDS.includes(n))).toBe(true);

    expect(await t.refused(t.create({ date: '20/12/2026' }))).toEqual({ status: 400, code: 'BAD_INPUT' });
    expect(await t.refused(t.create({ classId: '../x' }))).toEqual({ status: 400, code: 'BAD_INPUT' });
  });

  it('a round-robin ends early after the last round with a result, refuses changes, and goes on again', async () => {
    const t = await setup();
    const doc = await t.create({ format: 'rr', players: KIDS.slice(0, 4).map((name) => ({ name })), settings: undefined });
    expect(await t.change(doc.id, { rev: 1, op: 'end', on: true })).toEqual({ ok: false, code: 'RESULTS_MISSING', data: { round: 1 } });
    await t.change(doc.id, { rev: 1, op: 'setResult', ref: { round: 1, board: 1 }, result: '1-0' });
    let out = await t.change(doc.id, { rev: 2, op: 'end', on: true });
    expect(out.ok && out.doc.state.ended).toBe(1);
    expect((await t.call('GET /api/tournaments')).tournaments[0].progress.kind).toBe('done');
    expect(await t.change(doc.id, { rev: 3, op: 'setResult', ref: { round: 1, board: 2 }, result: '1-0' })).toEqual({ ok: false, code: 'FINISHED' });
    out = await t.change(doc.id, { rev: 3, op: 'end', on: false });
    expect(out.ok && out.doc.state.ended).toBeUndefined();
    expect((await t.call('GET /api/tournaments')).tournaments[0].progress).toEqual({ kind: 'round', round: 1, of: 3 });
    expect(await t.refused(t.change(doc.id, { rev: 4, op: 'end', on: 'yes' }))).toEqual({ status: 400, code: 'BAD_INPUT' });
    const swiss = await t.create();
    expect(await t.change(swiss.id, { rev: 1, op: 'end', on: true })).toEqual({ ok: false, code: 'NOT_ALLOWED' });
  });

  it('Swiss: the server refuses the next round while an earlier round has a result cleared', async () => {
    const t = await setup();
    const doc = await t.create({ players: KIDS.slice(0, 4).map((name) => ({ name })), settings: { rounds: 3 } });
    let rev = 1;
    const step = async (body: Record<string, unknown>) => {
      const out = await t.change(doc.id, { rev, ...body });
      if (!out.ok) throw new Error(out.code);
      rev = out.doc.rev;
    };
    for (const r of [1, 2]) {
      await step({ op: 'nextRound' });
      for (const board of [1, 2]) await step({ op: 'setResult', ref: { round: r, board }, result: '1/2' });
    }
    await step({ op: 'setResult', ref: { round: 1, board: 2 }, result: null });
    expect(await t.change(doc.id, { rev, op: 'nextRound' })).toEqual({ ok: false, code: 'RESULTS_MISSING', data: { round: 1 } });
  });

  it('knockouts: a result by match and game, the Armageddon game after a tie, a locked match, and the day of the last round', async () => {
    const t = await setup();
    const doc = await t.create({ format: 'ko', players: KIDS.slice(0, 4).map((name) => ({ name })), settings: { gamesPerMatch: 1 } });
    // 4 players: two semi-finals (round 1) and the final (round 2)
    expect(doc.state.settings.rounds).toBe(2);
    expect(doc.state.matches.map((m) => m.id)).toEqual(['W1-1', 'W1-2', 'W2-1']);
    let rev = doc.rev;
    const step = async (body: Record<string, unknown>) => {
      const out = await t.change(doc.id, { rev, ...body });
      if (!out.ok) throw new Error(out.code);
      rev = out.doc.rev;
      return out.doc;
    };
    const match = (d: Doc, id: string) => d.state.matches.find((m) => m.id === id)!;
    // a draw: the Armageddon game comes as game 2, and the first result sets the day of round 1
    let d = await step({ op: 'setResult', ref: { match: 'W1-1', game: 1 }, result: '1/2' });
    expect(match(d, 'W1-1').games.map((g) => [g.result, g.armageddon ?? false])).toEqual([['1/2', false], [null, true]]);
    expect(d.meta.dates).toEqual({ 1: '2026-12-18' });
    // a knockout game is named by match and game; no -/-, no game 3 here, no round and board
    expect(await t.change(doc.id, { rev, op: 'setResult', ref: { match: 'W1-1', game: 1 }, result: '--' })).toEqual({ ok: false, code: 'NOT_ALLOWED' });
    expect(await t.change(doc.id, { rev, op: 'setResult', ref: { match: 'W1-1', game: 3 }, result: '1-0' })).toEqual({ ok: false, code: 'UNKNOWN_GAME' });
    expect(await t.change(doc.id, { rev, op: 'setResult', ref: { round: 1, board: 1 }, result: '1-0' })).toEqual({ ok: false, code: 'NOT_ALLOWED' });
    expect(await t.refused(t.change(doc.id, { rev, op: 'setResult', ref: { match: 'X1-1', game: 1 }, result: '1-0' }))).toEqual({ status: 400, code: 'BAD_INPUT' });
    expect(await t.refused(t.change(doc.id, { rev, op: 'setResult', ref: { match: 'W1-1', game: 4 }, result: '1-0' }))).toEqual({ status: 400, code: 'BAD_INPUT' });
    // a draw in the Armageddon game sends Black through
    d = await step({ op: 'setResult', ref: { match: 'W1-1', game: 2 }, result: '1/2' });
    expect(match(d, 'W2-1').a).toBe(match(d, 'W1-1').games[1].black);
    d = await step({ op: 'setResult', ref: { match: 'W1-2', game: 1 }, result: '1-0' });
    const final = match(d, 'W2-1');
    expect([final.a, final.b]).toEqual([match(d, 'W1-1').games[1].black, match(d, 'W1-2').games[0].white]);
    d = await step({ op: 'setResult', ref: { match: 'W2-1', game: 1 }, result: '0-1' });
    expect(d.meta.dates).toEqual({ 1: '2026-12-18', 2: '2026-12-18' });
    const champion = d.state.players.find((p) => p.id === match(d, 'W2-1').games[0].black)!.name;
    expect(t.store.list()[0]).toMatchObject({ progress: { kind: 'done', first: [champion] } });
    // clearing the Armageddon result would move a player of the final, which has a result: refused, nothing written
    expect(await t.change(doc.id, { rev, op: 'setResult', ref: { match: 'W1-1', game: 2 }, result: null })).toEqual({ ok: false, code: 'LOCKED', data: { match: 'W2-1' } });
    expect(readJson(t.file(doc.id)).rev).toBe(rev);
    // the day of the last round (the final) can be set; there is no round after it
    d = await step({ op: 'setDate', round: 2, date: '2026-12-20' });
    expect(d.meta.dates[2]).toBe('2026-12-20');
    expect(await t.refused(t.change(doc.id, { rev, op: 'setDate', round: 3, date: '2026-12-20' }))).toEqual({ status: 400, code: 'BAD_INPUT' });
    // double knockout of 4 players: 2 rounds of the winners bracket, the final in round 4 and the reset final in round 5
    const dk = await t.create({ format: 'dko', players: KIDS.slice(0, 4).map((name) => ({ name })) });
    expect(dk.state.settings.rounds).toBe(5);
    const set5 = await t.change(dk.id, { rev: dk.rev, op: 'setDate', round: 5, date: '2026-12-22' });
    expect(set5.ok && set5.doc.meta.dates).toEqual({ 5: '2026-12-22' });
    expect(await t.refused(t.change(dk.id, { rev: dk.rev + 1, op: 'setDate', round: 6, date: '2026-12-22' }))).toEqual({ status: 400, code: 'BAD_INPUT' });
  });

  it('undoing a round keeps a later day the organizer chose; today or an earlier day goes with the round', async () => {
    const t = await setup();
    const players = KIDS.slice(0, 4).map((name) => ({ name }));
    // set up ahead of time (21/12, today is 18/12), then the list is corrected
    const ahead = await t.create({ date: '2026-12-21', players, settings: { rounds: 2 } });
    let out = await t.change(ahead.id, { rev: 1, op: 'nextRound' });
    expect(out.ok && out.doc.meta.dates).toEqual({ 1: '2026-12-21' });
    await t.change(ahead.id, { rev: 2, op: 'addPlayer', player: { name: KIDS[4] } });
    out = await t.change(ahead.id, { rev: 3, op: 'undoRound' });
    expect(out.ok && out.doc.meta.dates).toEqual({ 1: '2026-12-21' });
    out = await t.change(ahead.id, { rev: 4, op: 'nextRound' });
    expect(out.ok && out.doc.meta.dates).toEqual({ 1: '2026-12-21' });
    // an earlier day goes, and pairing again writes today
    const past = await t.create({ date: '2026-12-15', players, settings: { rounds: 2 } });
    await t.change(past.id, { rev: 1, op: 'nextRound' });
    out = await t.change(past.id, { rev: 2, op: 'undoRound' });
    expect(out.ok && out.doc.meta.dates).toEqual({});
    out = await t.change(past.id, { rev: 3, op: 'nextRound' });
    expect(out.ok && out.doc.meta.dates).toEqual({ 1: '2026-12-18' });
    // today goes too
    out = await t.change(past.id, { rev: 4, op: 'undoRound' });
    expect(out.ok && out.doc.meta.dates).toEqual({});
  });
});

describe('classes', () => {
  it('add, change and delete on the current revision; the same name twice is refused', async () => {
    const t = await setup();
    expect(await t.call('GET /api/classes')).toEqual({ rev: 0, classes: [] });
    const a = await t.call('POST /api/classes', {}, { rev: 0, name: ' Β2  Δευτέρα ', kids: ['Άννα', ' Νίκος '] });
    expect(a).toEqual({ rev: 1, classes: [{ id: expect.stringMatching(/^[0-9a-f]{16}$/), name: 'Β2 Δευτέρα', kids: ['Άννα', 'Νίκος'] }] });
    const id = a.classes[0].id;
    expect(await t.refused(t.call('PUT /api/classes/:id', { id }, { rev: 0, name: 'Β2', kids: [] }))).toEqual({ status: 409, code: 'REV' });
    expect(await t.refused(t.call('PUT /api/classes/:id', { id }, { rev: 1, name: 'Β2', kids: ['Νίκος', 'ΝΙΚΟΣ'] }))).toEqual({ status: 400, code: 'DUPLICATE_NAME' });
    expect(await t.refused(t.call('PUT /api/classes/:id', { id: '0123456789abcdef' }, { rev: 1, name: 'Β2', kids: [] }))).toEqual({ status: 404, code: 'NOT_FOUND' });
    const b = await t.call('PUT /api/classes/:id', { id }, { rev: 1, name: 'Β2', kids: ['Νίκος', 'Νίκος Κ.'] });
    expect(b).toEqual({ rev: 2, classes: [{ id, name: 'Β2', kids: ['Νίκος', 'Νίκος Κ.'] }] });
    expect(readJson(`${t.store.classesFile}.bak`).rev).toBe(1);
    expect(await t.call('DELETE /api/classes/:id', { id }, { rev: 2 })).toEqual({ rev: 3, classes: [] });
    expect(t.events.filter(([type]) => type === 'classes')).toHaveLength(3);
  });

  it('classes file and .bak both broken: refused, never written over', async () => {
    const t = await setup();
    await t.call('POST /api/classes', {}, { rev: 0, name: 'Β2', kids: [] });
    await t.call('POST /api/classes', {}, { rev: 1, name: 'Γ1', kids: [] });
    fs.writeFileSync(t.store.classesFile, '[');
    // the copy still reads
    expect((await t.call('GET /api/classes')).rev).toBe(1);
    fs.writeFileSync(`${t.store.classesFile}.bak`, '[');
    expect(await t.refused(t.call('GET /api/classes'))).toEqual({ status: 409, code: 'BROKEN' });
    expect(await t.refused(t.call('POST /api/classes', {}, { rev: 2, name: 'Δ', kids: [] }))).toEqual({ status: 409, code: 'BROKEN' });
    expect([fs.readFileSync(t.store.classesFile, 'utf8'), fs.readFileSync(`${t.store.classesFile}.bak`, 'utf8')]).toEqual(['[', '[']);

    // only the organizer's confirmation removes them, and only while they do not read
    expect(await t.call('DELETE /api/classes')).toEqual({ rev: 0, classes: [] });
    expect([fs.existsSync(t.store.classesFile), fs.existsSync(`${t.store.classesFile}.bak`)]).toEqual([false, false]);
    expect(await t.call('GET /api/classes')).toEqual({ rev: 0, classes: [] });
    await t.call('POST /api/classes', {}, { rev: 0, name: 'Β2', kids: [] });
    expect(await t.refused(t.call('DELETE /api/classes'))).toEqual({ status: 409, code: 'NOT_BROKEN' });
    expect((await t.call('GET /api/classes')).classes).toHaveLength(1);
  });
});
