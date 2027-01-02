import { spawn } from 'node:child_process';
import fs from 'node:fs';
import type http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { AssistantUiAction, ConfirmationCard, McpInfo } from '../../src/core/assistant/types.ts';
import { START_FEN } from '../../src/core/chess.ts';
import type { AssistantServices } from '../../src/server/assistant/registry.ts';
import type { Library } from '../../src/server/library.ts';

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'ruru-mcp-test-'));
fs.mkdirSync(path.join(home, 'Documents'));
Object.assign(process.env, {
  USERPROFILE: home,
  HOME: home,
  APPDATA: path.join(home, 'AppData', 'Roaming'),
  LOCALAPPDATA: path.join(home, 'AppData', 'Local'),
  XDG_DATA_HOME: path.join(home, '.local', 'share'),
  XDG_CONFIG_HOME: path.join(home, '.config'),
});

const PGN = '[White "Ana"]\n[Black "Bob"]\n[Result "1-0"]\n\n1. e4 e5 (1... c5 {sharp}) 2. Nf3 1-0\n';

let lib: Library;
let server: http.Server;
let base = '';
let key = '';
let games = '';
/** (without "My Games", which is always there) */
const names = () => lib.list().filter((d) => d.kind !== 'mygames').map((d) => d.name);

const post = (where: string, body: unknown, init: RequestInit = {}) =>
  fetch(base + where, { method: 'POST', body: JSON.stringify(body), ...init, headers: { 'Content-Type': 'application/json', ...init.headers } });
const settings = async (body: unknown) => (await (await post('/api/assistant/mcp', body)).json()) as McpInfo;
/** One message of an AI program. */
const rpc = (method: string, params: unknown = {}, headers: Record<string, string> = {}, init: RequestInit = {}) =>
  post('/api/mcp', { jsonrpc: '2.0', id: 7, method, params }, { ...init, headers: { Authorization: `Bearer ${key}`, ...headers } });
async function tool(gateway: string, input: object, init?: RequestInit) {
  const { result } = await (await rpc('tools/call', { name: gateway, arguments: input }, {}, init)).json();
  return { ...JSON.parse(result.content[0].text), failed: result.isError === true };
}
const use = (name: string, args: object = {}) => tool('use_tool', { name, arguments: args });
const change = (name: string, args: object, init?: RequestInit) => tool('request_change', { name, arguments: args }, init);

/** A window of Ruru: it gets the events, answers which board it has, and does what was allowed. */
async function openWindow(board: object | null, at: number) {
  const ws = new WebSocket(`${base.replace('http', 'ws')}/api/events`);
  const asked: Array<ConfirmationCard | null> = [];
  const did: AssistantUiAction[] = [];
  ws.onmessage = ({ data }) => {
    const e = JSON.parse(String(data));
    if (e.type === 'mcpAsk') asked.push(e.data);
    if (e.type === 'mcpBoard') void post('/api/assistant/mcp/board', { id: e.data.id, at, board });
    if (e.type === 'mcpUiActions') void post('/api/assistant/mcp/take', { id: e.data.id }).then(async (res) => did.push(...(await res.json()).actions));
  };
  await new Promise((ok) => (ws.onopen = ok));
  return { asked, did, close: () => ws.close() };
}
const answer = (id: string, allow: boolean) => post('/api/assistant/mcp/answer', { id, allow });

beforeAll(async () => {
  const { Library } = await import('../../src/server/library.ts');
  const { registerApi } = await import('../../src/server/api.ts');
  const { registerAssistant } = await import('../../src/server/assistant/routes.ts');
  const { Router } = await import('../../src/server/http.ts');
  type AnalysisManager = import('../../src/server/analysis.ts').AnalysisManager;
  lib = new Library();
  const r = new Router();
  registerApi(r, lib, {} as AnalysisManager);
  registerAssistant(r, lib, {} as AnalysisManager);
  games = lib.create('Club').id;
  lib.addPgn!(games, PGN);
  server = await r.listen(0, '127.0.0.1');
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => {
  server.closeAllConnections();
  server.close();
  for (const d of lib.list()) lib.handle(d.id).db.close();
  fs.rmSync(home, { recursive: true, force: true, maxRetries: 3 });
});

describe('AI programs on this computer (MCP)', () => {
  it('is off until it is turned on, and then opens only with its key', async () => {
    expect((await rpc('ping')).status).toBe(403);
    const info = await settings({ enabled: true });
    expect(info).toMatchObject({ enabled: true, url: `${base}/api/mcp`, asking: null });
    const wrong = await rpc('ping');
    expect(wrong.status).toBe(401);
    expect(wrong.headers.get('www-authenticate')).toBe('Bearer');
    // (what a program looks for next is not our page)
    expect((await fetch(`${base}/.well-known/oauth-protected-resource`)).status).toBe(404);

    key = info.key;
    expect(await (await rpc('ping')).json()).toEqual({ jsonrpc: '2.0', id: 7, result: {} });
    expect((await rpc('ping', {}, { Origin: 'https://example.com' })).status).toBe(403);
    expect((await fetch(info.url)).status).toBe(405);

    key = (await settings({ newKey: true })).key;
    expect(key).not.toBe(info.key);
    expect((await rpc('ping', {}, { Authorization: `Bearer ${info.key}` })).status).toBe(401);
    expect((await rpc('ping')).status).toBe(200);
    expect(await settings({ enabled: false })).toMatchObject({ enabled: false, key });
    expect((await rpc('ping')).status).toBe(403);
    await settings({ enabled: true });
  });

  it('serves the programs that open with "initialize"', async () => {
    const open = async (protocolVersion: string) => (await (await rpc('initialize', { protocolVersion, capabilities: {}, clientInfo: { name: 'x', version: '1' } })).json()).result;
    expect(await open('2025-06-18')).toMatchObject({ protocolVersion: '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'ruru-chess' } });
    expect((await open('2099-01-01')).protocolVersion).toBe('2025-11-25');
    const note = await post('/api/mcp', { jsonrpc: '2.0', method: 'notifications/initialized' }, { headers: { Authorization: `Bearer ${key}` } });
    expect([note.status, await note.text()]).toEqual([202, '']);

    const { result } = await (await rpc('tools/list', {}, { 'MCP-Protocol-Version': '2025-06-18' })).json();
    expect(result.tools.map((t: { name: string }) => t.name)).toEqual(['find_tool', 'use_tool', 'request_change']);
    expect(result).not.toHaveProperty('resultType');
    expect((await (await rpc('resources/list')).json()).error.code).toBe(-32601);
    expect((await (await rpc('tools/call', { name: 'nothing' })).json()).error.code).toBe(-32602);
  });

  it('serves the programs since 2026-07-28, that open with nothing', async () => {
    const VERSION = '2026-07-28';
    const _meta = { 'io.modelcontextprotocol/protocolVersion': VERSION, 'io.modelcontextprotocol/clientCapabilities': {} };
    const send = async (method: string, params: object = {}, headers: Record<string, string> = {}) => {
      const res = await rpc(method, { _meta, ...params }, { 'MCP-Protocol-Version': VERSION, 'Mcp-Method': method, ...headers });
      return { status: res.status, ...(await res.json()) };
    };
    expect(await send('server/discover')).toMatchObject({
      status: 200,
      result: { resultType: 'complete', supportedVersions: expect.arrayContaining([VERSION, '2025-11-25']), capabilities: { tools: {} }, _meta: { 'io.modelcontextprotocol/serverInfo': { name: 'ruru-chess' } } },
    });
    expect((await send('tools/list')).result).toMatchObject({ resultType: 'complete', ttlMs: expect.any(Number), cacheScope: 'private' });
    const call = { name: 'use_tool', arguments: { name: 'list_databases' } };
    expect((await send('tools/call', call, { 'Mcp-Name': 'use_tool' })).result.content[0].text).toContain('Club');

    // the headers must say the same as the message
    expect(await send('tools/call', call, { 'Mcp-Name': 'find_tool' })).toMatchObject({ status: 400, error: { code: -32020 } });
    expect(await send('tools/list', {}, { 'Mcp-Method': 'ping' })).toMatchObject({ status: 400, error: { code: -32020 } });
    expect(await send('tools/list', {}, { 'MCP-Protocol-Version': '2099-01-01' })).toMatchObject({ status: 400, error: { code: -32022, data: { supported: expect.arrayContaining([VERSION]) } } });
    expect(await send('tools/list', { _meta: { ..._meta, 'io.modelcontextprotocol/clientCapabilities': undefined } })).toMatchObject({ status: 400, error: { code: -32602 } });
    expect(await send('prompts/list')).toMatchObject({ status: 404, error: { code: -32601 } });
  });

  it('finds the tools by a few words, keeping destructive and raw board tools out', async () => {
    const all = (await tool('find_tool', {})).tools as Array<{ name: string; call: string; arguments: { properties: object } }>;
    expect(all.filter((t) => t.call === 'request_change').map((t) => t.name)).toEqual([
      'create_database',
      'save_repertoire_to_db',
      'rename_database',
      'open_book_study',
      'start_shared_analysis',
      'start_wise_owl_quiz',
      'start_night_flight',
      'start_bot_game',
    ]);
    expect(all.map((t) => t.name).filter((n) => /delete|translate|board_|sync|private/.test(n))).toEqual([]);
    expect(JSON.stringify(all)).not.toMatch(/openInDbTab|openOtbTab|withAiComments/);
    expect((await tool('find_tool', { query: 'opening tree' })).tools[0].name).toBe('query_opening_tree');
    // five at most, and the rest by name: nothing stays hidden from the program
    const some = await tool('find_tool', { query: 'evaluate a position' });
    expect([...some.tools.map((t: { name: string }) => t.name), ...some.others].sort()).toEqual(all.map((t) => t.name).sort());
    expect(some.tools.length).toBeLessThanOrEqual(5);
  });

  it('reads databases and whole games', async () => {
    expect((await use('list_databases', { query: 'club' })).databases).toMatchObject([{ id: games, name: 'Club', games: 1 }]);
    const found = await use('search_games', { dbName: 'club', player: 'Ana' });
    expect(found.games).toMatchObject([{ white: 'Ana', black: 'Bob', result: '1-0' }]);
    // (some models write the arguments as text)
    const { pgn } = await tool('use_tool', { name: 'get_game', arguments: JSON.stringify({ dbId: games, gameId: found.games[0].gameId }) });
    expect(pgn).toContain('1. e4 e5 (1... c5 {sharp}) 2. Nf3 1-0');

    expect(await use('get_game', { dbId: games })).toMatchObject({ failed: true, error: 'Missing arguments: gameId', tool: { name: 'get_game' } });
    expect(await use('get_game', { dbId: 'none', gameId: 1 })).toMatchObject({ failed: true });
    // a name that no database has, an argument that no tool has, a position that cannot be: said, not passed over
    expect(await use('search_games', { dbName: 'Clubs of Athens' })).toMatchObject({ failed: true, error: 'No database is called "Clubs of Athens".', databases: expect.arrayContaining(['Club']) });
    expect(await use('search_games', { dbName: 'club', opponent: 'Bob' })).toMatchObject({ failed: true, error: 'Unknown arguments: opponent', tool: { name: 'search_games' } });
    expect(await use('get_position_facts', { fen: '4k3/4R3/8/8/8/8/8/4K3 w - - 0 1' })).toMatchObject({ failed: true, error: expect.stringContaining('in check') });
    // numbers as text
    expect((await use('search_games', { dbName: 'club', yearFrom: '2090' })).totalMatches).toBe(0);
    expect(await use('delete_database_or_games', { dbId: games, deleteDatabase: true })).toMatchObject({ failed: true, tools: expect.arrayContaining(['get_game']) });
    expect(await change('delete_database_or_games', { dbId: games, deleteDatabase: true })).toMatchObject({ failed: true });
    expect(names()).toContain('Club');
  });

  it('sees the board of the window that was used last', async () => {
    expect(await use('get_current_position')).toMatchObject({ failed: true, error: 'No board is open in Ruru Chess.' });
    const board = (white: string) => ({ fen: START_FEN, white, pgn: `[White "${white}"]\n\n*`, sourceDbId: games, sourceGameId: 1 });
    const windows = await Promise.all([openWindow(board('Older'), 100), openWindow(board('Latest'), 300), openWindow(null, 500)]);
    const seen = await use('get_current_position');
    expect(seen).toMatchObject({ failed: false, white: 'Latest', sideToMove: 'white', dbId: games, gameId: 1 });
    expect(seen.pgn).toContain('Latest');
    expect(await use('get_position_facts')).toMatchObject({ fen: START_FEN });
    windows.forEach((w) => w.close());
  });

  it('changes something only after the user allows it in the window', async () => {
    const window = await openWindow(null, 0);
    const question = async (n: number) => {
      await expect.poll(() => window.asked.length).toBe(n);
      return window.asked.at(-1)!;
    };
    const no = change('create_database', { name: 'Unwanted' });
    await answer((await question(1)).id, false);
    expect(await no).toMatchObject({ allowed: false });
    expect(await question(2)).toBeNull();

    const yes = change('create_database', { name: 'From the AI', pgn: PGN });
    const card = await question(3);
    expect(card).toMatchObject({ kind: 'create_database', summaryEn: 'From the AI (games: 1)', payload: {} });
    expect((await settings({})).asking?.id).toBe(card.id);
    expect(names()).toEqual(['Club']);
    // one question at a time
    expect(await change('rename_database', { dbId: games, newName: 'Mine' })).toMatchObject({ failed: true });
    await answer(card.id, true);
    expect(await yes).toEqual({ failed: false, allowed: true, database: { id: expect.any(String), name: 'From the AI', games: 1 } });
    // answered in two windows: done once
    await answer(card.id, true);
    expect(names().sort()).toEqual(['Club', 'From the AI']);
    expect(await question(4)).toBeNull();

    // the program gave up: the question closes
    const stop = new AbortController();
    const gone = change('rename_database', { dbId: games, newName: 'Mine' }, { signal: stop.signal }).catch(() => 'stopped');
    await question(5);
    stop.abort();
    expect(await gone).toBe('stopped');
    expect(await question(6)).toBeNull();
    // the same from an older one: it says so in a message
    const older = change('rename_database', { dbId: games, newName: 'Mine' });
    await question(7);
    await post('/api/mcp', { jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: 7 } }, { headers: { Authorization: `Bearer ${key}` } });
    expect(await question(8)).toBeNull();
    await older;
    expect(await change('create_database', {})).toMatchObject({ failed: true, error: 'Missing arguments: name' });
    expect(names()).toContain('Club');
    window.close();
  });

  it('does what was allowed once, however many windows are open, and begins from the open board', async () => {
    const after = '4k3/8/8/8/8/8/4P3/4K3 w - - 0 1';
    const allow = async (reply: Promise<object>) => {
      await expect.poll(async () => (await settings({})).asking).not.toBeNull();
      await answer((await settings({})).asking!.id, true);
      return reply;
    };
    expect(await change('start_bot_game', { bot: 'club', fromCurrentPosition: true })).toMatchObject({ failed: true, error: 'No board is open in Ruru Chess.' });
    const windows = await Promise.all([openWindow({ fen: after }, 1), openWindow(null, 2)]);
    /** (all of them together: one action, not one for each window) */
    const did = async () => {
      await expect.poll(() => windows.flatMap((w) => w.did).length).toBeGreaterThan(0);
      return windows.flatMap((w) => w.did.splice(0));
    };

    expect(await allow(change('start_bot_game', { bot: 'club', fromCurrentPosition: true }))).toMatchObject({ allowed: true, fromCustomFen: true });
    expect(await did()).toMatchObject([{ kind: 'start_bot_game', botId: 'club', fen: after }]);
    expect(await allow(change('start_shared_analysis', { title: 'Friday' }))).toMatchObject({ allowed: true });
    expect(await did()).toMatchObject([{ kind: 'start_shared_analysis', fen: after, title: 'Friday' }]);
    windows.forEach((w) => w.close());
  });

  it('does not keep the program waiting for long: the same call again brings the answer', async () => {
    const { registerMcp } = await import('../../src/server/assistant/mcp.ts');
    const { Router } = await import('../../src/server/http.ts');
    const r = new Router();
    const done: unknown[] = [];
    const confirm = async (kind: string, payload: object) => {
      done.push({ kind, payload });
      return { entry: { id: 'x', name: 'x', games: 0 } };
    };
    registerMcp(r, { lib, previews: new Map() } as unknown as AssistantServices, confirm, { file: path.join(home, 'other.json'), waitMs: 30 });
    const other = await r.listen(0, '127.0.0.1');
    const [oldBase, oldKey] = [base, key];
    base = `http://127.0.0.1:${(other.address() as AddressInfo).port}`;
    try {
      key = (await settings({ enabled: true })).key;
      const late = () => change('create_database', { name: 'Late' });
      expect(await late()).toMatchObject({ waiting: true, failed: false });
      const { asking } = await settings({});
      // the same call again: the same question
      expect(await late()).toMatchObject({ waiting: true });
      expect((await settings({})).asking).toEqual(asking);
      expect(done).toEqual([]);
      await answer(asking!.id, true);
      expect(done).toEqual([{ kind: 'create_database', payload: { name: 'Late' } }]);
      expect(await late()).toMatchObject({ allowed: true, database: { id: 'x' } });
      expect((await settings({})).asking).toBeNull();
      // allowed, but no window is there to do it
      const race = () => change('start_night_flight', { mode: 'solo' });
      expect(await race()).toMatchObject({ waiting: true });
      await answer((await settings({})).asking!.id, true);
      expect(await race()).toMatchObject({ failed: true, error: expect.stringContaining('nothing happened') });
    } finally {
      other.closeAllConnections();
      other.close();
      [base, key] = [oldBase, oldKey];
    }
  });

  it('also works for programs that start a command, even before Ruru opens', async () => {
    const { command } = await settings({});
    const file = command!.args[1];
    const run = async (messages: object[]) => {
      const child = spawn(command!.command, [command!.args[0], file], { stdio: ['pipe', 'pipe', 'inherit'] });
      const lines = readline.createInterface({ input: child.stdout })[Symbol.asyncIterator]();
      const replies: Array<Record<string, any>> = [];
      for (const m of messages) {
        child.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...m }) + '\n');
        if ('id' in m) replies.push(JSON.parse((await lines.next()).value!));
      }
      const closed = new Promise((ok) => child.on('exit', ok));
      child.stdin.end();
      return { replies, code: await closed };
    };
    const list = { id: 3, method: 'tools/call', params: { name: 'use_tool', arguments: { name: 'list_databases' } } };
    const open = await run([
      { id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18' } },
      { method: 'notifications/initialized' },
      { id: 'two', method: 'tools/list' },
      list,
    ]);
    expect(open.code).toBe(0);
    expect(open.replies.map((r) => r.id)).toEqual([1, 'two', 3]);
    expect(open.replies[0].result.serverInfo.name).toBe('ruru-chess');
    expect(open.replies[2].result.content[0].text).toContain('Club');

    // (a port where nothing listens)
    const stored = fs.readFileSync(file, 'utf8');
    fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(stored), port: 1 }));
    const closed = await run([{ id: 1, method: 'initialize', params: {} }, list]);
    fs.writeFileSync(file, stored);
    expect(closed.replies[0].result.capabilities).toEqual({ tools: {} });
    expect(closed.replies[1].result).toMatchObject({ isError: true, content: [{ text: expect.stringContaining('not open') }] });
  });
});
