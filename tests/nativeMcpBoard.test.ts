import { createServer } from 'node:net';
import fs from 'node:fs';
import os from 'node:os';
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
  const lib = { settings: { engines: [], ui: {} }, entries: [{ id: 'my', name: 'My Games', kind: 'mygames' }, {id:'ref',name:'Reference',kind:'user'}], jobs: new Map(), onJob: () => {} };
  const analysis = { onUpdate: () => {} };
  const probe = createServer();
  await new Promise<void>(resolve => probe.listen(0, '127.0.0.1', resolve));
  const port = (probe.address() as { port: number }).port;
  await new Promise<void>(resolve => probe.close(() => resolve()));
  const stop = registerNativeMcpManager(router as never, lib as never, analysis as never, () => {}, {} as never, { listSync: () => [], sync: () => null, category: id => id==='ref'?'Reference':null, view: () => undefined });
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
  const fixtureDir=fs.mkdtempSync(path.join(os.tmpdir(),'mcp-open-'));
  try {
    await start();
    expect(await tool('list_sessions')).toEqual([]);
    const now = Date.now(); hb('older:board', now - 1000); hb('current:board', now);
    const sessions = await tool('list_sessions');
    expect(sessions.map((s: { id: string; active:boolean }) => [s.id,s.active])).toEqual([['current:board',true],['older:board',false]]);
    const pos = await tool('get_position');
    expect(pos).toMatchObject({ ply: 19, databaseName: 'My Games', gameUri: 'db://my/1', sessionId: 'current:board' });
    expect(commands.at(-1)?.sid).toBe('current:board');
    await tool('get_position', { sessionId: 'older:board' });
    expect(commands.at(-1)?.sid).toBe('older:board');
    const protectedCopy = await tool('copy_games', {dbId:'ref',uris:['db://my/1']});
    expect(protectedCopy.error).toMatch(/read-only/);
    const pgn=path.join(fixtureDir,'game.pgn');fs.writeFileSync(pgn,'[Event "Synthetic game"]\n[Result "*"]\n\n1. e4 e5 *');
    const opened=await tool('open_game',{sessionId:'current:board',uri:pathToFileURL(pgn).href});
    expect(opened).toMatchObject({success:true,sessionId:'new-window:mcp-folder',preservedUnsaved:true});
    expect((await tool('list_sessions')).map((s:{id:string})=>s.id)).toContain('current:board');
    callRoute('/api/mcp/control/stop');
    expect(callRoute('/api/mcp/control').state).toBe('stopped');
    await start();
    expect(await tool('list_sessions')).toEqual([]);
  } finally { stop();fs.rmSync(fixtureDir,{recursive:true,force:true}); }
});
