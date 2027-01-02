import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { afterAll, describe, expect, it } from 'vitest';
import type { AssistantUiAction, ConfirmationCard } from '../src/core/assistant/types.ts';
import { encodeGame } from '../src/core/codec.ts';
import { parseGames } from '../src/core/pgn.ts';
import type { AssistantServices } from '../src/server/assistant/registry.ts';

const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'ruru-mcp-e2e-'));
fs.mkdirSync(path.join(tmpHome, 'Documents'), { recursive: true });
Object.assign(process.env, {
  USERPROFILE: tmpHome,
  HOME: tmpHome,
  APPDATA: path.join(tmpHome, 'AppData', 'Roaming'),
  LOCALAPPDATA: path.join(tmpHome, 'AppData', 'Local'),
  XDG_DATA_HOME: path.join(tmpHome, '.local', 'share'),
  XDG_CONFIG_HOME: path.join(tmpHome, '.config'),
});

const cleanups: Array<() => Promise<void> | void> = [];

afterAll(async () => {
  while (cleanups.length) {
    const fn = cleanups.pop()!;
    await fn();
  }
  fs.rmSync(tmpHome, { recursive: true, force: true, maxRetries: 3 });
});

describe('MCP Server End-to-End (real HTTP JSON-RPC client, read-only + approval gate)', () => {
  it('handles auth, discovery, read-only tools, and explicit approval gate (deny & allow)', async () => {
    const { Library } = await import('../src/server/library.ts');
    const { AnalysisManager } = await import('../src/server/analysis.ts');
    const { LichessExplorerClient } = await import('../src/server/explorer.ts');
    const { Router } = await import('../src/server/http.ts');
    const { HumanMovePredictor } = await import('../src/server/maia2.ts');
    const { registerMcp } = await import('../src/server/assistant/mcp.ts');

    const lib = new Library();
    lib.addPgn = (id, pgn) => {
      const games = parseGames(pgn);
      const gdb = lib.handle(id).db;
      for (const { game } of games) {
        const enc = encodeGame(game);
        gdb.insertGame({
          headers: game.headers,
          tokens: enc.tokens,
          comments: enc.comments,
          fen: game.isStandardStart ? null : game.startFen,
          flags: enc.flags,
          plies: game.mainline().length,
        });
      }
      lib.markChanged(id);
      return games.length;
    };

    // Seed a real chess book database in the library
    const bookEntry = lib.create('Endgame Manual');
    bookEntry.origin = 'book';
    lib.addPgn(bookEntry.id, '[Event "Chapter 1"]\n[White "Study"]\n[Black "White to win"]\n[Result "1-0"]\n\n1. e4 e5 2. Nf3 1-0\n');

    const analysis = new AnalysisManager(() => []);
    const explorer = new LichessExplorerClient();
    const human = new HumanMovePredictor(() => [], analysis);
    const services: AssistantServices = { lib, analysis, explorer, human, previews: new Map() };

    const router = new Router();
    const broadcasts: Array<{ event: string; data: unknown }> = [];
    const origBroadcast = router.broadcast.bind(router);
    router.broadcast = (event, data) => {
      broadcasts.push({ event, data });
      origBroadcast(event, data);
    };

    const mcpFile = path.join(tmpHome, 'mcp.json');
    const mcp = registerMcp(
      router,
      services,
      async (kind, payload) => {
        if (kind === 'create_database') {
          const entry = lib.create(String(payload.name || 'Untitled'));
          return { entry: { id: entry.id, name: entry.name, games: 0 } };
        }
        throw new Error(`Unexpected confirm kind: ${kind}`);
      },
      { file: mcpFile, waitMs: 5000 },
    );

    const server = await router.listen(0, '127.0.0.1');
    const port = (server.address() as AddressInfo).port;
    mcp.listening(port);
    cleanups.push(() => {
      server.closeAllConnections();
      return new Promise<void>((res) => server.close(() => res()));
    });
    cleanups.push(() => {
      analysis.closeAll();
      for (const d of lib.list()) lib.handle(d.id).db.close();
    });

    const base = `http://127.0.0.1:${port}`;
    const rpc = async (body: object, authHeader?: string) => {
      const r = await fetch(`${base}/api/mcp`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...(authHeader ? { Authorization: authHeader } : {}) },
        body: JSON.stringify(body),
      });
      return { status: r.status, json: (await r.json()) as Record<string, any> };
    };

    // 1. Disabled by default -> 403
    const offRes = await rpc({ jsonrpc: '2.0', id: 1, method: 'ping' });
    expect(offRes.status).toBe(403);

    // Enable MCP and retrieve Bearer key
    const cfgRes = await fetch(`${base}/api/assistant/mcp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled: true }),
    });
    const info = (await cfgRes.json()) as { enabled: boolean; key: string; url: string };
    expect(info.enabled).toBe(true);
    expect(info.key.length).toBeGreaterThan(10);
    const auth = `Bearer ${info.key}`;

    // 2. Wrong Bearer key -> 401
    const badAuth = await rpc({ jsonrpc: '2.0', id: 2, method: 'ping' }, 'Bearer wrong-token');
    expect(badAuth.status).toBe(401);

    // 3. Real MCP JSON-RPC initialize + tools/list
    const init = await rpc({ jsonrpc: '2.0', id: 3, method: 'initialize', params: { protocolVersion: '2025-11-25' } }, auth);
    expect(init.status).toBe(200);
    expect(init.json.result.serverInfo.name).toBe('ruru-chess');

    const listed = await rpc({ jsonrpc: '2.0', id: 4, method: 'tools/list' }, auth);
    expect(listed.status).toBe(200);
    expect(listed.json.result.tools.map((t: { name: string }) => t.name)).toEqual(['find_tool', 'use_tool', 'request_change']);

    // 4. find_tool discovers new book/quiz/race/bot tools
    const found = await rpc(
      { jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: 'find_tool', arguments: { query: 'book study quiz flight' } } },
      auth,
    );
    const foundData = JSON.parse(found.json.result.content[0].text) as { tools: Array<{ name: string; call: string }> };
    expect(foundData.tools.some((t) => t.name === 'open_book_study' && t.call === 'request_change')).toBe(true);

    // 5. Read-only use_tool: list_books returns real library book immediately (no approval needed)
    const booksCall = await rpc(
      { jsonrpc: '2.0', id: 6, method: 'tools/call', params: { name: 'use_tool', arguments: { name: 'list_books', arguments: {} } } },
      auth,
    );
    expect(booksCall.status).toBe(200);
    const booksPayload = JSON.parse(booksCall.json.result.content[0].text) as { ok: boolean; books: Array<{ name: string; games: number }> };
    expect(booksPayload.ok).toBe(true);
    expect(booksPayload.books[0].name).toBe('Endgame Manual');
    expect(booksPayload.books[0].games).toBe(1);

    // Helper to wait for the latest mcpAsk broadcast card
    const waitForAsk = async (minCount: number): Promise<ConfirmationCard> => {
      for (let i = 0; i < 60; i++) {
        const asks = broadcasts.filter((b) => b.event === 'mcpAsk' && b.data);
        if (asks.length >= minCount) return asks[asks.length - 1].data as ConfirmationCard;
        await new Promise((r) => setTimeout(r, 15));
      }
      throw new Error('Timed out waiting for mcpAsk');
    };

    // 6. Approval gate DENY test: request_change(create_database) -> user clicks No -> DB is NOT created
    const denyPromise = rpc(
      {
        jsonrpc: '2.0',
        id: 7,
        method: 'tools/call',
        params: { name: 'request_change', arguments: { name: 'create_database', arguments: { name: 'Denied DB' } } },
      },
      auth,
    );
    const ask1 = await waitForAsk(1);
    expect(ask1.kind).toBe('create_database');
    await fetch(`${base}/api/assistant/mcp/answer`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: ask1.id, allow: false }),
    });
    const denyReply = await denyPromise;
    expect(JSON.parse(denyReply.json.result.content[0].text)).toEqual({ allowed: false, note: 'The user said no.' });
    expect(lib.entries.some((d) => d.name === 'Denied DB')).toBe(false);

    // 7. Approval gate ALLOW test (write): request_change(create_database) -> user clicks Allow -> DB IS created
    const allowDbPromise = rpc(
      {
        jsonrpc: '2.0',
        id: 8,
        method: 'tools/call',
        params: { name: 'request_change', arguments: { name: 'create_database', arguments: { name: 'Approved Prep' } } },
      },
      auth,
    );
    const ask2 = await waitForAsk(2);
    await fetch(`${base}/api/assistant/mcp/answer`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: ask2.id, allow: true }),
    });
    const allowDbReply = await allowDbPromise;
    const allowDbData = JSON.parse(allowDbReply.json.result.content[0].text) as { allowed: boolean; database: { name: string } };
    expect(allowDbData.allowed).toBe(true);
    expect(allowDbData.database.name).toBe('Approved Prep');
    expect(lib.entries.some((d) => d.name === 'Approved Prep')).toBe(true);

    // 8. Approval gate ALLOW test (UI + social invite action): request_change(start_night_flight)
    const racePromise = rpc(
      {
        jsonrpc: '2.0',
        id: 9,
        method: 'tools/call',
        params: {
          name: 'request_change',
          arguments: {
            name: 'start_night_flight',
            arguments: { mode: 'friends', count: 30, level: 'hard', inviteFriends: ['Nikos'] },
          },
        },
      },
      auth,
    );
    const ask3 = await waitForAsk(3);
    expect(ask3.kind).toBe('mcp_ui_action');
    const post = (where: string, body: object) =>
      fetch(`${base}/api/assistant/mcp/${where}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    void post('answer', { id: ask3.id, allow: true });
    // every main window hears about it: the first one that takes it does it, the next one finds nothing
    await expect.poll(() => broadcasts.some((b) => b.event === 'mcpUiActions')).toBe(true);
    const id = (broadcasts.find((b) => b.event === 'mcpUiActions')!.data as { id: string }).id;
    const taken = async () => ((await (await post('take', { id })).json()) as { actions: AssistantUiAction[] }).actions;
    expect(await taken()).toEqual([{ kind: 'start_night_flight', mode: 'friends', count: 30, level: 'hard', inviteFriends: ['Nikos'] }]);
    expect(await taken()).toEqual([]);
    const raceReply = await racePromise;
    const raceData = JSON.parse(raceReply.json.result.content[0].text) as { allowed: boolean; count: number; mode: string; note: string };
    expect(raceData.allowed).toBe(true);
    expect(raceData.count).toBe(30);
    expect(raceData.mode).toBe('friends');
    // nobody got a message, and the model is told so
    expect(raceData.note).toMatch(/Nobody got a message/);
  });
});
