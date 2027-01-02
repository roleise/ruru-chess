import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';

const temp = await vi.hoisted(async () => {
  const { mkdtempSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  return mkdtempSync(join(tmpdir(), 'ruru-library-readonly-'));
});
vi.mock('../src/server/paths.ts', async (getOriginal) => {
  const original = await getOriginal<typeof import('../src/server/paths.ts')>();
  return { ...original, APP_DIR: temp, defaultDatabasesDir: () => path.join(temp, 'db'), migrateAppDir: () => {}, readPreset: () => ({}), relocateLegacy: <T>(value: T) => ({ value, changed: false }) };
});
import { Library, type DbEntry } from '../src/server/library.ts';
import { GameDatabase } from '../src/server/db/store.ts';
import { registerApi } from '../src/server/api.ts';
import { parseGame } from '../src/core/pgn.ts';
import { encodeGame } from '../src/core/codec.ts';

const file = () => path.join(temp, 'fixture.kbdb');
const digest = (f: string) => createHash('sha256').update(fs.readFileSync(f)).digest('hex');
const entry = (f: string): DbEntry => ({ id: 'fixture', name: 'Test', file: f, kind: 'user', created: 1 });

beforeEach(() => {
  fs.rmSync(temp, { recursive: true, force: true });
  fs.mkdirSync(temp, { recursive: true });
  fs.writeFileSync(path.join(temp, 'settings.json'), JSON.stringify({ myGamesDismissed: true }));
});
afterAll(() => fs.rmSync(temp, { recursive: true, force: true }));

describe('library overview read-only access', () => {
  it('lists an older database without writing, migrating indexes or persisting a count', () => {
    const f = file();
    const db = new GameDatabase(f, { create: true });
    db.insertGame({ headers: { White: 'Alice', Black: 'Bob', Result: '*' }, tokens: new Uint16Array(), comments: null, fen: null, flags: 0, plies: 0 });
    db.db.exec("DELETE FROM meta WHERE key = 'count'; DROP INDEX annotators_key;");
    db.close();
    const before = digest(f), mtime = fs.statSync(f).mtimeMs;
    const lib = new Library(); lib.entries = [entry(f)];
    for (let i = 0; i < 2; i++) expect(lib.list()[0]).toMatchObject({ id: 'fixture', games: 1, format: 2 });
    expect(digest(f)).toBe(before);
    expect(fs.statSync(f).mtimeMs).toBe(mtime);
    const check = new DatabaseSync(f, { readOnly: true });
    expect(check.prepare("SELECT name FROM sqlite_master WHERE type='index' AND name='annotators_key'").get()).toBeUndefined();
    expect(check.prepare("SELECT value FROM meta WHERE key='count'").get()).toBeUndefined();
    check.close();
  });

  it('does not save a missing count through a database already open for editing', () => {
    const f = file(); new GameDatabase(f, { create: true }).close();
    const lib = new Library(); lib.entries = [entry(f)];
    const db = lib.handle('fixture').db;
    db.db.exec("DELETE FROM meta WHERE key = 'count'");
    expect(lib.list()[0].games).toBe(0);
    expect(db.getMeta('count')).toBeNull();
    db.close();
  });

  it('reads committed WAL data while another connection remains open', () => {
    const f = file(); const writer = new GameDatabase(f, { create: true });
    writer.insertGame({ headers: { White: 'Alice', Black: 'Bob', Result: '*' }, tokens: new Uint16Array(), comments: null, fen: null, flags: 0, plies: 0 });
    const before = digest(f), wal = digest(f + '-wal');
    const lib = new Library(); lib.entries = [entry(f)];
    expect(lib.list()[0]).toMatchObject({ games: 1, format: 2 });
    expect(digest(f)).toBe(before);
    expect(digest(f + '-wal')).toBe(wal);
    writer.close();
  });

  it('renders sorted library preview rows and a game without writing or updating the catalogue', async () => {
    const f = file(); const db = new GameDatabase(f, { create: true });
    const game = parseGame('[White "Alice"]\n[Black "Bob"]\n\n1. e4 e5 *').game;
    const enc = encodeGame(game);
    db.insertGame({ headers: game.headers, tokens: enc.tokens, comments: enc.comments.length ? enc.comments : null, fen: null, flags: enc.flags, plies: game.plyCount() });
    db.db.exec("DELETE FROM meta WHERE key = 'count'; DROP INDEX annotators_key;"); db.close();
    const lib = new Library(); lib.entries = [entry(f)]; lib.save();
    const fileBefore = digest(f), catalogBefore = digest(path.join(temp, 'library.json'));
    const gets = new Map<string, (req: any) => any>(); const posts = new Map<string, (req: any) => any>();
    const router = { get: (url: string, handler: any) => gets.set(url, handler), post: (url: string, handler: any) => posts.set(url, handler), put() {}, del() {}, broadcast() {} };
    registerApi(router as never, lib, {} as never);
    const req = { params: { id: 'fixture' }, body: { preview: true, sort: { col: 'white', desc: false } }, query: new URLSearchParams() };
    const view = await posts.get('/api/db/:id/view')!(req);
    expect(view.count).toBe(1);
    const rows = gets.get('/api/db/:id/rows')!({ ...req, query: new URLSearchParams({ key: view.key, preview: '1' }) });
    expect(rows.rows[0].white).toBe('Alice');
    const displayed = gets.get('/api/db/:id/game/:gid')!({ ...req, params: { id: 'fixture', gid: '1' }, query: new URLSearchParams({ preview: '1' }) });
    expect(displayed.pgn).toContain('e4 e5');
    expect(digest(f)).toBe(fileBefore);
    expect(digest(path.join(temp, 'library.json'))).toBe(catalogBefore);
    expect(lib.entries[0].lastOpened).toBeUndefined();
  });

  it('uses a read-only worker for a large sorted preview', async () => {
    const f = file(); const db = new GameDatabase(f, { create: true });
    db.db.exec(`WITH RECURSIVE nums(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM nums WHERE n<200001)
      INSERT INTO games(id, white, black, event, site) SELECT n, 0, 0, 0, 0 FROM nums`);
    db.setMeta('count', '200001'); db.db.exec('DROP INDEX annotators_key'); db.close();
    const lib = new Library(); lib.entries = [entry(f)]; lib.save();
    const before = digest(f), catalog = digest(path.join(temp, 'library.json'));
    const posts = new Map<string, (req: any) => any>();
    const router = { get() {}, post: (url: string, handler: any) => posts.set(url, handler), put() {}, del() {}, broadcast() {} };
    registerApi(router as never, lib, {} as never);
    const view = await posts.get('/api/db/:id/view')!({ params: { id: 'fixture' }, body: { preview: true, sort: { col: 'white', desc: false } }, query: new URLSearchParams() });
    expect(view.count).toBe(200001);
    expect(digest(f)).toBe(before);
    expect(digest(path.join(temp, 'library.json'))).toBe(catalog);
  }, 30000);

  it('opens reader connections at SQLite level as read-only even if query_only is turned off', () => {
    const f = file(); new GameDatabase(f, { create: true }).close();
    const reader = new GameDatabase(f, { reader: true });
    reader.db.exec('PRAGMA query_only=0');
    expect(() => reader.db.exec("INSERT INTO meta(key,value) VALUES ('write-test','x')")).toThrow();
    reader.close();
  });
});
