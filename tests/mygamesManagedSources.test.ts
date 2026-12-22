import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {expect, it, vi} from 'vitest';
import {registerMyGames} from '../src/server/mygames.ts';
import type {Library} from '../src/server/library.ts';
import type {Router} from '../src/server/http.ts';

it('syncs one configured provider at a time and reports source-specific results without network access', async () => {
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'ruru-managed-sync-'));
  const router={get(){},post(){},broadcast(){}} as unknown as Router;
  const addPgn=vi.fn(()=>1);
  const lib={settings:{myGames:{lichess:'alice',chesscom:'bob'}},entries:[{id:'my',kind:'mygames',name:'My Games'}],addPgn} as unknown as Library;
  const lichess=vi.fn(async (_user:string,since:number,page:(pgn:string[],last:number)=>void)=>page(['[White "Alice"]\n\n1. e4 *'],since+10));
  const chesscom=vi.fn(async (_user:string,since:number,page:(pgn:string[],last:number)=>void)=>page(['[White "Bob"]\n\n1. d4 *'],since+20));
  const now=Date.now();
  const clock=vi.spyOn(Date,'now').mockReturnValue(now);
  try {
    const runtime=registerMyGames(router,lib,{pollMs:0,stateFile:path.join(dir,'state.json'),fetchLichessPages:lichess,fetchChesscomPages:chesscom});
    expect(runtime.listMcpSources()).toHaveLength(2);
    runtime.startSource('lichess');
    await vi.waitFor(()=>expect(runtime.status().running).toBe(false));
    expect(lichess).toHaveBeenCalledOnce();
    expect(chesscom).not.toHaveBeenCalled();
    expect(runtime.listMcpSources().find(x=>x.kind==='lichess')).toMatchObject({key:'lichess:alice',id:'alice',lastAddedCount:1,lastError:null});
    expect(()=>runtime.startSource('chesscom')).toThrow('cooling down');
    clock.mockReturnValue(now+61_000);
    runtime.startSource('chesscom');
    await vi.waitFor(()=>expect(runtime.status().running).toBe(false));
    expect(chesscom).toHaveBeenCalledOnce();
    expect(runtime.listMcpSources().find(x=>x.kind==='chesscom')).toMatchObject({key:'chesscom:bob',id:'bob',lastAddedCount:1,lastError:null});
    expect(addPgn).toHaveBeenCalledTimes(2);
    lib.settings.myGames={lichess:'different'};
    expect(runtime.listMcpSources()).toMatchObject([{id:'different',lastAddedCount:null,lastCheckedAt:null}]);
    expect(()=>runtime.startSource('chesscom')).toThrow('Unknown sync source');
  } finally {clock.mockRestore();fs.rmSync(dir,{recursive:true,force:true});}
});

it('joins duplicate MCP requests, queues another provider and preserves the cooldown',async()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'ruru-mcp-queue-'));
 const router={get(){},post(){},broadcast(){}} as unknown as Router;
 const lib={settings:{myGames:{lichess:'Alice',chesscom:'Bob'}},entries:[{id:'my',kind:'mygames',name:'My Games'}],addPgn:vi.fn(()=>1)} as unknown as Library;
 let release!:()=>void;const gate=new Promise<void>(r=>{release=r;});
 const lichess=vi.fn(async(_user:string,since:number,page:(pgn:string[],last:number)=>void)=>{await gate;page(['1. e4 *'],since+10);});
 const chesscom=vi.fn(async(_user:string,since:number,page:(pgn:string[],last:number)=>void)=>page(['1. d4 *'],since+20));
 vi.useFakeTimers();
 try{
  const runtime=registerMyGames(router,lib,{pollMs:0,stateFile:path.join(dir,'state.json'),fetchLichessPages:lichess,fetchChesscomPages:chesscom});
  expect(runtime.listMcpSources().find(s=>s.key==='lichess:alice')).toMatchObject({lastAddedCount:null,state:'idle'});
  expect(runtime.requestMcpSync('lichess:alice')).toEqual({key:'lichess:alice',status:'started',lastCheckedAt:null});
  expect(runtime.requestMcpSync('ruru:lichess').status).toBe('joined');
  expect(runtime.requestMcpSync('chesscom:bob').status).toBe('queued');
  expect(runtime.requestMcpSync('chesscom:bob').status).toBe('joined');
  expect(runtime.listMcpSources().find(s=>s.key==='chesscom:bob')?.state).toBe('queued');
  expect(chesscom).not.toHaveBeenCalled();
  release();await vi.advanceTimersByTimeAsync(1);
  expect(runtime.listMcpSources().find(s=>s.key==='lichess:alice')).toMatchObject({state:'idle',lastAddedCount:1});
  await vi.advanceTimersByTimeAsync(61_000);
  expect(chesscom).toHaveBeenCalledOnce();
  expect(runtime.listMcpSources().find(s=>s.key==='chesscom:bob')).toMatchObject({state:'idle',lastAddedCount:1});
  expect(()=>runtime.requestMcpSync('lichess:other')).toThrow('Unknown sync source');
 }finally{vi.useRealTimers();fs.rmSync(dir,{recursive:true,force:true});}
});

it('deduplicates replayed games when a provider checkpoint was held for an ongoing game',async()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'ruru-mcp-pending-sync-'));
 const router={get(){},post(){},broadcast(){}} as unknown as Router;
 const user='alice',known='https://lichess.org/game/12345678',fresh='https://lichess.org/game/abcdefgh';
 const stateFile=path.join(dir,'state.json');fs.writeFileSync(stateFile,JSON.stringify({lichess:{user,last:10,pending:true}}));
 const addPgn=vi.fn(()=>1);
 const lib={settings:{myGames:{lichess:user}},entries:[{id:'my',kind:'mygames',name:'My Games'}],handle:()=>({db:{gameUrls:()=>new Set([known])}}),addPgn} as unknown as Library;
 const pgn=(url:string)=>`[Site "${url}"]\n\n1. e4 *`;
 try{
  const runtime=registerMyGames(router,lib,{pollMs:0,stateFile,fetchLichessPages:async(_u,_since,page)=>page([pgn(known),pgn(fresh)],20,false)});
  expect(runtime.requestMcpSync('lichess:alice').status).toBe('started');
  await vi.waitFor(()=>expect(runtime.status().running).toBe(false));
  expect(addPgn).toHaveBeenCalledExactlyOnceWith('my',pgn(fresh));
  expect(JSON.parse(fs.readFileSync(stateFile,'utf8')).lichess).toEqual({user,last:20});
 }finally{fs.rmSync(dir,{recursive:true,force:true});}
});
