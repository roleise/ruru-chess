import { createServer } from 'node:net';
import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import { expect, it } from 'vitest';
import { registerNativeMcpManager } from '../src/server/native-mcp-manager.ts';

it('registers only real owner board sessions and follows their focus, never a fixture', async () => {
  const handlers = new Map<string, (req: any) => any>();
  const commands: Array<{ sid: string; method: string }> = [];
  const callRoute = (path: string, body: unknown = {}) => handlers.get(path)!({ path, body });
  const router = {
    get: (path: string, handler: (req: any) => any) => handlers.set(path, handler),
    post: (path: string, handler: (req: any) => any) => handlers.set(path, handler),
    broadcast: (_event: string, data: { id: string; sid: string; method: string }) => {
      commands.push(data);
      if(data.method==='open_game'){
        callRoute('/api/mcp-board/heartbeat',{id:'new-window:mcp-folder',bridgeId:'new',active:true,focusedAt:Date.now(),white:'Loaded White',black:'Loaded Black',gameUri:null,dbId:null});
        callRoute('/api/mcp-board/reply',{id:data.id,sid:data.sid,result:{openedTabId:'mcp-folder',preservedUnsaved:true}});return;
      }
      callRoute('/api/mcp-board/reply', { id: data.id, sid: data.sid, result: { fen: '7k/8/8/8/8/8/8/K7 b - - 0 10', ply: 19, turn: 'b', mainlineLength: 21, gameInfo: { standard: { White: 'Synthetic White', Black: 'Synthetic Black', Result: '1-0' } } } });
    },
  };
  const lib = {
    settings: { engines: [], ui: {} as Record<string, unknown> },
    saveSettings(patch: { ui: Record<string, unknown> }) { this.settings.ui = patch.ui; },
    entries: [{ id: 'my', name: 'My Games', kind: 'mygames' }, {id:'ref',name:'Reference',kind:'user'}], jobs: new Map(), onJob: () => {} };
  const analysis = { onUpdate: () => {} };
  const probe = createServer();
  await new Promise<void>(resolve => probe.listen(0, '127.0.0.1', resolve));
  const port = (probe.address() as { port: number }).port;
  await new Promise<void>(resolve => probe.close(() => resolve()));
  const copies: string[] = [];
  const stop = registerNativeMcpManager(router as never, lib as never, analysis as never, () => {}, {} as never, {
    listSync: () => [], sync: () => null, category: id => id==='ref'?'Reference':null, view: () => undefined,
    saveBotAnalysis: (id, pgn, originalId) => {
      if (originalId === 1) return { result: 'existing', uri: 'db://' + id + '/2', persistent: true };
      copies.push(pgn);
      return { result: 'added', uri: 'db://' + id + '/2', persistent: true };
    },
  });
  let seq = 0;
  async function tool(name: string, args: Record<string, unknown> = {}) {
    const token = callRoute('/api/mcp/control/token').token;
    const response = await fetch(`http://127.0.0.1:${port}/mcp`, { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' }, body: JSON.stringify({ jsonrpc: '2.0', id: ++seq, method: 'tools/call', params: { name, arguments: args } }) });
    const raw = await response.text();
    const data = raw.startsWith('event:') ? raw.split('\n').find(line => line.startsWith('data:'))!.slice(5) : raw;
    return JSON.parse(JSON.parse(data).result.content[0].text);
  }
  async function start() {
    callRoute('/api/mcp/control/start', { port });
    await expect.poll(() => callRoute('/api/mcp/control').state).toBe('running');
  }
  const hb = (id: string, focus: number) => callRoute('/api/mcp-board/heartbeat', { id, bridgeId: id, active: true, focusedAt: focus, gameUri: 'db://my/1', dbId: 'my', white: 'Synthetic White', black: 'Synthetic Black', event: 'Bot game' });
  const fixtureDir=fs.mkdtempSync(path.join(os.homedir(),'mcp-open-'));
  try {
    await start();
    expect(await tool('list_sessions')).toEqual([]);
    const now = Date.now(); hb('older:board', now - 1000); hb('current:board', now);
    expect(lib.settings.ui.privateMcpPort).toBe(port);
    const sessions = await tool('list_sessions');
    expect(sessions.map((s: { id: string; active:boolean }) => [s.id,s.active])).toEqual([['current:board',true],['older:board',false]]);
    const pos = await tool('get_position');
    expect(pos).toMatchObject({ ply: 19, databaseName: 'My Games', gameUri: 'db://my/1', sessionId: 'current:board' });
    expect(commands.at(-1)?.sid).toBe('current:board');
    await tool('get_position', { sessionId: 'older:board' });
    expect(commands.at(-1)?.sid).toBe('older:board');
    const protectedCopy = await tool('copy_games', {dbId:'ref',uris:['db://my/1']});
    expect(protectedCopy.error).toMatch(/read-only/);
    const botId = 'bot:00000000-0000-4000-8000-000000000001';
    const initial = { player: 'w', opponent: 'Lily', moves: [], fen: 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1' };
    const publish = (revision: number, board: unknown) => callRoute('/api/mcp-board/bot', { id: botId, revision, board });
    publish(1, initial);
    const copyFile = path.join(fixtureDir, 'copy.pgn');
    const copy = { sessionId: botId, dbId: 'my', uri: pathToFileURL(copyFile).href };
    expect((await tool('import_file', copy)).error).toMatch(/abgeschlossene/);
    expect(await tool('list_sessions')).toContainEqual(expect.objectContaining({ id: botId, kind: 'bot', active: true, readOnly: true }));
    expect(await tool('get_position', { sessionId: botId, includePgn: true })).toMatchObject({
      players: { w: 'manual', b: 'bot' }, fen: initial.fen, ply: 0, revision: 1,
    });
    const before = commands.length;
    expect((await tool('set_mode', { sessionId: botId, mode: 'play' })).error).toMatch(/read-only/);
    expect((await tool('make_move', { sessionId: botId, san: 'e4' })).error).toMatch(/read-only/);
    expect(commands).toHaveLength(before);
    publish(2, { ...initial, moves: ['e2e4'], fen: 'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1' });
    expect(await tool('get_position', { sessionId: botId, includePgn: true })).toMatchObject({ ply: 1, turn: 'b', lastMove: 'e4' });
    expect(await tool('valid_moves', { sessionId: botId, square: 'e7' })).toContainEqual(expect.objectContaining({ san: 'e5' }));
    publish(3, initial);
    expect(await tool('get_position', { sessionId: botId })).toMatchObject({ ply: 0, revision: 3 });
    publish(4, { ...initial, moves: ['f2f3', 'e7e5', 'g2g4', 'd8h4'],
      fen: 'rnb1kbnr/pppp1ppp/8/4p3/6Pq/5P2/PPPPP2P/RNBQKBNR w KQkq - 1 3', result: '0-1', date: '2026.12.27' });
    expect(await tool('list_sessions')).toContainEqual(expect.objectContaining({ id: botId, busy: null, finished: true, readOnly: true }));
    expect(await tool('get_position', { sessionId: botId, includePgn: true })).toMatchObject({
      isGameOver: true, ply: 4, gameInfo: { standard: { Result: '0-1', Date: '2026.12.27' } },
      pgn: expect.stringContaining('Qh4# 0-1'),
    });
    expect(await tool('get_game_segment', { sessionId: botId, fromMove: 1, toMove: 4, unit: 'halfmove' }))
      .toMatchObject({ moves: [{ san: 'f3' }, { san: 'e5' }, { san: 'g4' }, { san: 'Qh4#' }] });
    expect((await tool('set_mode', { sessionId: botId, mode: 'play' })).error).toMatch(/read-only/);
    const commentary = '[Event "Bot game"]\n[Date "2026.12.27"]\n[White "Player"]\n[Black "Lily"]\n[Result "0-1"]\n\n1. f3 {Weakens the king} e5 2. g4 Qh4# 0-1';
    fs.writeFileSync(copyFile, commentary.replace('Lily', 'Other'));
    expect((await tool('import_file', copy)).error).toMatch(/passt nicht/);
    fs.writeFileSync(copyFile, commentary);
    expect((await tool('import_file', { ...copy, dbId: 'ref' })).error).toMatch(/read-only/);
    expect(await tool('import_file', copy)).toMatchObject({ status: 'complete', added: 1, uri: 'db://my/2' });
    expect(copies).toEqual([commentary]);
    expect(await tool('get_position', { sessionId: botId })).toMatchObject({ ply: 4, revision: 4 });
    publish(5, null);
    expect(await tool('import_file', { uri: copy.uri, dbId: 'my', botOriginalId: 1 }))
      .toMatchObject({ status: 'complete', added: 0, existing: true, uri: 'db://my/2' });
    publish(3, initial);
    expect((await tool('list_sessions')).map((s: { id: string }) => s.id)).not.toContain(botId);
    const pgn=path.join(fixtureDir,'game.pgn');fs.writeFileSync(pgn,'[Event "Synthetic game"]\n[Result "*"]\n\n1. e4 e5 *');
    const opened=await tool('open_game',{sessionId:'current:board',uri:pathToFileURL(pgn).href});
    expect(opened).toMatchObject({success:true,sessionId:'new-window:mcp-folder',preservedUnsaved:true});
    expect((await tool('list_sessions')).map((s:{id:string})=>s.id)).toContain('current:board');
    callRoute('/api/mcp/control/stop');
    expect(lib.settings.ui.privateMcpPort).toBeUndefined();
    expect(callRoute('/api/mcp/control').state).toBe('stopped');
    await start();
    expect(await tool('list_sessions')).toEqual([]);
  } finally { stop();fs.rmSync(fixtureDir,{recursive:true,force:true}); }
});
