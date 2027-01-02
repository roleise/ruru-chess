import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';

const temp = await vi.hoisted(async () => {
  const { mkdtempSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  return mkdtempSync(join(tmpdir(), 'ruru-mygames-lifecycle-'));
});
vi.mock('../src/server/paths.ts', async (getOriginal) => {
  const original = await getOriginal<typeof import('../src/server/paths.ts')>();
  return { ...original, APP_DIR: temp, defaultDatabasesDir: () => path.join(temp, 'db'), migrateAppDir: () => {}, readPreset: () => ({}), relocateLegacy: <T>(value: T) => ({ value, changed: false }) };
});
import { Library } from '../src/server/library.ts';
import { registerApi } from '../src/server/api.ts';
import { encodeGame } from '../src/core/codec.ts';
import { parseGame } from '../src/core/pgn.ts';

beforeEach(() => { fs.rmSync(temp, { recursive: true, force: true }); fs.mkdirSync(temp, { recursive: true }); });
afterAll(() => fs.rmSync(temp, { recursive: true, force: true }));

describe('My Games lifecycle', () => {
  it('unlinks without deleting and restores the same database, even after a language change', () => {
    const lib = new Library();
    const entry = lib.entries.find((e) => e.kind === 'mygames')!;
    const db = lib.handle(entry.id).db;
    const game = parseGame('[White "Alice"]\n[Black "Bob"]\n\n1. e4 e5 *').game;
    const enc = encodeGame(game);
    db.insertGame({ headers: game.headers, tokens: enc.tokens, comments: enc.comments.length ? enc.comments : null, fen: null, flags: enc.flags, plies: game.plyCount() });
    const reset = vi.fn(); lib.resetMyGamesSync = reset;
    lib.remove(entry.id, false);
    expect(fs.existsSync(entry.file)).toBe(true);
    expect(reset).not.toHaveBeenCalled();
    expect(lib.settings).toMatchObject({ myGames: null, myGamesDismissed: true, myGamesLastFile: entry.file });
    const restarted = new Library();
    expect(restarted.entries.some((e) => e.kind === 'mygames')).toBe(false);
    restarted.saveSettings({ language: 'de' });
    const restored = restarted.ensureMyGames();
    expect(restored.file).toBe(entry.file);
    expect(restarted.handle(restored.id).db.count()).toBe(1);
    restarted.remove(restored.id, false);
  });
  it('reconnects the original file when accounts are saved through the settings API', () => {
    const lib = new Library();
    const entry = lib.entries.find((e) => e.kind === 'mygames')!;
    const game = parseGame('[White "Alice"]\n[Black "Bob"]\n\n1. d4 d5 *').game;
    const enc = encodeGame(game);
    lib.handle(entry.id).db.insertGame({ headers: game.headers, tokens: enc.tokens, comments: enc.comments.length ? enc.comments : null, fen: null, flags: enc.flags, plies: game.plyCount() });
    lib.remove(entry.id, false);
    const puts = new Map<string, (req: any) => any>();
    const broadcasts: Array<[string, unknown]> = [];
    const router = { get() {}, post() {}, del() {}, put: (url: string, handler: (req: any) => any) => puts.set(url, handler), broadcast: (type: string, data: unknown) => broadcasts.push([type, data]) };
    registerApi(router as never, lib, {} as never);
    const saved = puts.get('/api/settings')!({ body: { myGames: { lichess: 'exampleuser' } } });
    expect(saved.myGamesDismissed).toBe(false);
    expect(saved.myGames.lichess).toBe('exampleuser');
    expect(lib.entries.find((e) => e.kind === 'mygames')?.file).toBe(entry.file);
    expect(lib.handle(entry.id).db.count()).toBe(1);
    expect(broadcasts.some(([type]) => type === 'library')).toBe(true);
    lib.remove(entry.id, false);
  });

  it('reconnects an existing file when the library entry is missing without a dismissed flag', () => {
    const lib = new Library();
    const entry = lib.entries.find((e) => e.kind === 'mygames')!;
    const game = parseGame('[White "Alice"]\n[Black "Bob"]\n\n1. c4 e5 *').game;
    const enc = encodeGame(game);
    lib.handle(entry.id).db.insertGame({ headers: game.headers, tokens: enc.tokens, comments: enc.comments.length ? enc.comments : null, fen: null, flags: enc.flags, plies: game.plyCount() });
    lib.saveSettings({ myGames: { lichess: 'exampleuser' }, myGamesDismissed: false });
    lib.entries = lib.entries.filter((e) => e.id !== entry.id);
    const puts = new Map<string, (req: any) => any>();
    const router = { get() {}, post() {}, del() {}, put: (url: string, handler: (req: any) => any) => puts.set(url, handler), broadcast() {} };
    registerApi(router as never, lib, {} as never);
    puts.get('/api/settings')!({ body: { myGames: { lichess: 'exampleuser' } } });
    const restored = lib.entries.find((e) => e.kind === 'mygames')!;
    expect(restored.file).toBe(entry.file);
    expect(lib.handle(restored.id).db.count()).toBe(1);
    lib.remove(restored.id, false);
  });

  it('waits for the sync-stop hook before unlinking the database through the API', async () => {
    const lib = new Library();
    const entry = lib.entries.find((e) => e.kind === 'mygames')!;
    let release!: () => void; let started!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const stopping = new Promise<void>((resolve) => { started = resolve; });
    lib.stopMyGamesSync = async () => { started(); await gate; };
    const posts = new Map<string, (req: any) => any>();
    const router = { get() {}, put() {}, del() {}, post: (url: string, handler: (req: any) => any) => posts.set(url, handler), broadcast() {} };
    registerApi(router as never, lib, {} as never);
    const removal = posts.get('/api/library/:id/remove')!({ params: { id: entry.id }, body: { deleteFiles: false } });
    await stopping;
    expect(lib.entries.some((e) => e.id === entry.id)).toBe(true);
    expect(fs.existsSync(entry.file)).toBe(true);
    release(); await removal;
    expect(lib.entries.some((e) => e.id === entry.id)).toBe(false);
    expect(fs.existsSync(entry.file)).toBe(true);
  });

  it('keeps auto-sync disabled if resetting state fails during deletion', () => {
    const lib = new Library();
    const entry = lib.entries.find((e) => e.kind === 'mygames')!;
    lib.saveSettings({ myGames: { lichess: 'exampleuser' } });
    lib.resetMyGamesSync = () => { throw new Error('test reset failure'); };
    expect(() => lib.remove(entry.id, true)).toThrow('test reset failure');
    const restarted = new Library();
    expect(restarted.settings).toMatchObject({ myGames: null, myGamesDismissed: true, myGamesLastFile: entry.file });
    expect(restarted.entries.some((e) => e.kind === 'mygames')).toBe(false);
  });

  it('reuses a manually reopened database and only resets the cursor when files are deleted', () => {
    const lib = new Library();
    const entry = lib.entries.find((e) => e.kind === 'mygames')!;
    lib.remove(entry.id, false);
    expect(lib.openFile(entry.file).entry.kind).toBe('user');
    const restored = lib.ensureMyGames();
    expect(restored.id).toBe(entry.id);
    expect(lib.entries.filter((e) => e.file === entry.file)).toHaveLength(1);
    const reset = vi.fn(); lib.resetMyGamesSync = reset;
    lib.remove(restored.id, true);
    expect(reset).toHaveBeenCalledOnce();
    expect(fs.existsSync(entry.file)).toBe(false);
    expect(new Library().entries.some((e) => e.kind === 'mygames')).toBe(false);
  });
  it('persists edited MCP copies once, retains originals and rejects other databases', () => {
    const lib = new Library();
    const target = lib.entries.find(e => e.kind === 'mygames')!;
    const other = lib.create('Reference');
    const original = '[Event "Bot game"]\n[Date "2026.12.27"]\n[White "Alice"]\n[Black "Bob"]\n[Result "1-0"]\n\n1. e4 e5 1-0';
    const annotated = original.replace('e4 e5', 'e4 {MCP comment} e5 (1... c5)');
    const broadcast = vi.fn();
    const router = { get() {}, post() {}, put() {}, del() {}, broadcast };
    const {saveMcpCopy, saveBotAnalysis} = registerApi(router as never, lib, {} as never);
    lib.addPgn!(target.id, original);
    const db = lib.handle(target.id).db;
    const before = db.getGame(1)!;
    expect(() => saveBotAnalysis(target.id, annotated.replace('e5 (1... c5)', 'd5'), 1)).toThrow('Zugfolge');
    expect(() => saveBotAnalysis(target.id, annotated, 9)).toThrow('Original');
    expect(saveBotAnalysis(target.id, annotated, 1)).toEqual({result:'added', uri:`db://${target.id}/2`,persistent:true});
    expect(saveMcpCopy(target.id, annotated)).toEqual({result:'existing', uri:`db://${target.id}/2`,persistent:true});
    expect(db.count()).toBe(2);
    expect(db.getGame(1)).toEqual(before);
    expect(db.getGame(2)?.comments).toContain('MCP comment');
    expect(() => saveMcpCopy(other.id, annotated)).toThrow('Only My Games');
    expect(() => saveMcpCopy(target.id, original + '\n\n' + annotated)).toThrow('exactly one');
    const reference = lib.handle(other.id).db;
    expect(reference.count()).toBe(0);
    reference.close();
    expect(broadcast).toHaveBeenCalledWith('db', {id:target.id});
    lib.remove(target.id, false);
    const restarted = new Library();
    const restored = restarted.ensureMyGames();
    const second = registerApi(router as never, restarted, {} as never);
    expect(second.saveMcpCopy(restored.id, annotated)).toMatchObject({result:'existing'});
    expect(restarted.handle(restored.id).db.count()).toBe(2);
    restarted.remove(restored.id, false);
    restarted.remove(other.id, false);
  });

});
