import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {expect, it, vi} from 'vitest';
import {GameDatabase} from '../src/server/db/store.ts';
import {registerSyncSources,syncConfig} from '../src/server/sync-sources.ts';
import {parseIccf,iccfRequest,twicIssues,twicIssueDates,twicIssueAtDate,importTwicRange,recentBroadcasts,recentBroadcastIds,broadcastId,fetchSyncResponse,type Provider} from '../src/server/sync-providers.ts';
import type {Router} from '../src/server/http.ts';
import type {Library} from '../src/server/library.ts';

const sample=(moves='1. e4 *', result='*')=>`[Event "Fixture"]\n[Site "Berlin"]\n[Date "2026.01.01"]\n[Round "1"]\n[White "Alice"]\n[Black "Bob"]\n[Result "${result}"]\n[GameURL "https://lichess.org/broadcast/a/a/ABCDEFGH/12345678"]\n\n${moves}\n`;
function fixture(provider:Provider){
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'ruru-extra-sync-'));const file=path.join(dir,'target.kbdb');const db=new GameDatabase(file,{create:true});
 const handlers=new Map<string,(r:any)=>any>();const router={get(p:string,fn:any){handlers.set('GET '+p,fn);},post(p:string,fn:any){handlers.set('POST '+p,fn);},broadcast:vi.fn()} as unknown as Router;
 const lib={entries:[{id:'target',file,kind:'user',name:'Test'}],handle:()=>({db}),busy:()=>undefined,markChanged:vi.fn(),list:()=>({})} as unknown as Library;
 const state=path.join(dir,'sources.json');const runtime=registerSyncSources(router,lib,{pollMs:0,provider,file:state});
 const call=(route:string,body:any={})=>handlers.get((route===''&&Object.keys(body).length===0?'GET ':'POST ')+'/api/sync-sources'+route)!({body});
 return {db,state,call,runtime,lib,close(){db.close();fs.rmSync(dir,{recursive:true,force:true});}};
}
const idle=async(runtime:ReturnType<typeof registerSyncSources>)=>vi.waitFor(()=>expect(runtime.listMcpSources().every(s=>s.state==='idle')).toBe(true));
it('normalizes broadcast IDs and TWIC links and parses a read-only XFCC response',()=>{
 expect(broadcastId('https://lichess.org/broadcast/test/t/AbCd1234')).toBe('AbCd1234');
 expect(()=>broadcastId('https://evil.example/broadcast/test/AbCd1234')).toThrow();
 expect(twicIssues('<a href="/zips/twic1675g.zip">PGN</a><a href="https://theweekinchess.com/zips/twic1674g.zip">PGN</a>')).toEqual([1674,1675]);
 expect(iccfRequest('42','<&>')).toContain('&lt;&amp;&gt;');
 const xml='<soap:Envelope><soap:Body><GetMyGamesResponse><GetMyGamesResult><XfccGame><id>42</id><white>A &amp; B</white><black>C</black><event>Test</event><myTurn>true</myTurn><hasWhite>true</hasWhite><moves>1. e4 e5</moves><result>Ongoing</result></XfccGame></GetMyGamesResult></GetMyGamesResponse></soap:Body></soap:Envelope>';
 const pgn=parseIccf(xml);expect(pgn).toContain('[XfccGameId "42"]');expect(pgn).toContain('[White "A & B"]');expect(pgn).toContain('1. e4 e5 *');expect(()=>parseIccf('<Fault/>')).toThrow();
});
it('adds, deduplicates and updates a broadcast in an explicitly selected user database',async()=>{
 let pgn=sample();const f=fixture(async(_s,_c,_signal,page)=>page({pgn}));
 try{const source=f.call('',{kind:'broadcast',id:'ABCDEFGH',targetDatabaseId:'target'});expect(source.password).toBeUndefined();expect(f.runtime.requestMcpSync(source.key).status).toBe('started');await idle(f.runtime);expect(f.runtime.listMcpSources()[0]).toMatchObject({lastAddedCount:1,lastError:null,targetDatabaseId:'target'});expect(f.db.allIds()).toHaveLength(1);
 f.runtime.requestMcpSync(source.key);await idle(f.runtime);expect(f.runtime.listMcpSources()[0]).toMatchObject({lastAddedCount:0,lastUpdatedCount:0});
 pgn=sample('1. e4 e5 2. Nf3 1-0','1-0');f.runtime.requestMcpSync(source.key);await idle(f.runtime);expect(f.runtime.listMcpSources()[0]).toMatchObject({lastUpdatedCount:1,lastError:null});expect(f.db.allIds()).toHaveLength(1);expect(f.db.getGame(f.db.allIds()[0])?.headers.Result).toBe('1-0');
 f.call('/remove',{key:source.key});expect(f.runtime.listMcpSources()).toEqual([]);expect(f.db.allIds()).toHaveLength(1);const again=f.call('',{kind:'broadcast',id:'ABCDEFGH',targetDatabaseId:'target'});expect(f.runtime.listMcpSources()[0]).toMatchObject({key:again.key,lastCheckedAt:null});f.runtime.requestMcpSync(again.key);await idle(f.runtime);expect(f.runtime.listMcpSources()[0]).toMatchObject({lastAddedCount:0});expect(f.db.allIds()).toHaveLength(1);
 }finally{f.close();}
});
it('marks vanished ICCF games without inventing a result and never exposes the password',async()=>{
 let pgn=sample().replace('[GameURL "https://lichess.org/broadcast/a/a/ABCDEFGH/12345678"]','[XfccGameId "42"]');const f=fixture(async(_s,_c,_sig,page)=>page({pgn}));try{
 const s=f.call('',{kind:'iccf',id:'42',password:'secret',targetDatabaseId:'target'});expect(s.hasPassword).toBe(true);expect(JSON.stringify(f.call(''))).not.toContain('secret');f.runtime.requestMcpSync(s.key);await idle(f.runtime);expect(f.db.allIds()).toHaveLength(1);
 pgn='';f.runtime.requestMcpSync(s.key);await idle(f.runtime);expect(f.runtime.listMcpSources()[0]).toMatchObject({lastMissingCount:1,lastError:null});const game=f.db.getGame(f.db.allIds()[0]);expect(game?.headers.Result).toBe('*');expect(game?.headers.XfccMissingSince).toBeTruthy();
 }finally{f.close();}
});
it('joins duplicate calls, queues a second source, and does not commit after source removal',async()=>{
 let release!:()=>void;const gate=new Promise<void>(r=>release=r);const f=fixture(async(s,_c,signal,page)=>{if(s.kind==='broadcast')await gate;signal.throwIfAborted();page({pgn:sample(),issue:1675});});try{const a=f.call('',{kind:'broadcast',id:'ABCDEFGH',targetDatabaseId:'target'});const b=f.call('',{kind:'twic',id:'1675',targetDatabaseId:'target'});expect(f.runtime.requestMcpSync(a.key).status).toBe('started');expect(f.runtime.requestMcpSync(a.key).status).toBe('joined');expect(f.runtime.requestMcpSync(b.key).status).toBe('queued');f.call('/remove',{key:a.key});release();await idle(f.runtime);expect(f.db.allIds()).toHaveLength(1);expect(f.runtime.listMcpSources()[0]).toMatchObject({kind:'twic',lastAddedCount:1,lastError:null});
 }finally{f.close();}
});
it('validates sync account kinds and requires an explicit target',()=>{expect(()=>syncConfig({kind:'iccf',id:'42',targetDatabaseId:'db'})).toThrow();expect(()=>syncConfig({kind:'twic',id:'1675'})).toThrow();expect(syncConfig({kind:'chesscom',id:'Hikaru',targetDatabaseId:'db'})).toMatchObject({id:'Hikaru',targetDatabaseId:'db'});});

it('derives recent broadcast tiers and archive dates from public listing shapes',()=>{
 const html='<tr><td>1671</td><td>2026-11-16</td><td><a href="/zips/twic1671g.zip">PGN</a></td></tr><tr><td>1675</td><td>2026-12-14</td><td><a href="/zips/twic1675g.zip">PGN</a></td></tr>';expect(twicIssueDates(html).map(r=>r.issue)).toEqual([1671,1675]);
 const now=Date.parse('2026-12-22'), since=Date.parse('2026-12-21');
 const data=[{tour:{id:'AbCd1234',tier:4,dates:[since,now]},rounds:[{startsAt:since,finished:true}]},{tour:{id:'00000000',tier:5,createdAt:since},rounds:[{startsAt:now+86400000}]},{tour:{id:'11111111',tier:5,createdAt:since},rounds:[{startsAt:since,finished:true}]}].map(x=>JSON.stringify(x)).join('\n');
 expect(recentBroadcasts(data,since,4,now)).toEqual(['AbCd1234','11111111']);expect(recentBroadcasts(data,since,5,now)).toEqual(['11111111']);
 expect(syncConfig({kind:'broadcast',id:'',targetDatabaseId:'db',tier:4,since:'2026-12-21'})).toMatchObject({id:'recent',tier:4,since});
 expect(syncConfig({kind:'twic',id:'',targetDatabaseId:'db',since:'2026-12-14'})).toMatchObject({id:'TWIC',since:Date.parse('2026-12-14')});
});

it('retries transient transport failures without retrying rate limits',async()=>{
 const request=vi.fn().mockRejectedValueOnce(new TypeError('fetch failed')).mockResolvedValueOnce(new Response('ok'));
 expect(await (await fetchSyncResponse('https://theweekinchess.com/twic',new AbortController().signal,{},request)).text()).toBe('ok');expect(request).toHaveBeenCalledTimes(2);
 const rate=vi.fn().mockResolvedValue(new Response('',{status:429}));await expect(fetchSyncResponse('https://theweekinchess.com/twic',new AbortController().signal,{},rate)).rejects.toThrow('429');expect(rate).toHaveBeenCalledOnce();
});


it('discovers elite broadcasts in past pages despite upcoming active tournaments',async()=>{
 const since=Date.parse('2026-12-06'),now=Date.parse('2026-12-22');
 const row=(id:string,tier:number,date:number)=>({tour:{id,tier,dates:[date]},round:{startsAt:date}});
 const fetchPage=vi.fn(async(page:number)=>page===1?{active:[row('FUTURE01',5,now+86400000)],past:{currentPageResults:[row('CURRENT1',4,now)],nextPage:2}}:page===2?{past:{currentPageResults:[row('ELITE001',5,since)],nextPage:3}}:{past:{currentPageResults:[row('OLDGAME1',5,since-86400000)],nextPage:4}});
 const ids:string[]=[];for await(const id of recentBroadcastIds(fetchPage,since,5,now))ids.push(id);
 expect(ids).toEqual(['ELITE001']);
 expect(fetchPage.mock.calls.map(x=>x[0])).toEqual([1,2,3]);
});


it('yields completed eligible broadcasts before a later archive page fails',async()=>{
 const now=Date.parse('2026-12-22'),since=Date.parse('2026-12-01');
 const fetchPage=vi.fn(async(page:number)=>{if(page>1)throw Error('archive unavailable');return {past:{currentPageResults:[{tour:{id:'ELITE001',tier:5,dates:[now]},round:{finished:true}}],nextPage:2}};});
 const ids:string[]=[];
 await expect((async()=>{for await(const id of recentBroadcastIds(fetchPage,since,5,now))ids.push(id);})()).rejects.toThrow('archive unavailable');
 expect(ids).toEqual(['ELITE001']);
});


it('imports omitted TWIC index issues by number and stops before advancing across an unresolved gap',async()=>{
 const issues=twicIssues('<a href="/zips/twic1674g.zip">PGN</a><a href="/zips/twic1676g.zip">PGN</a>');
 expect(issues).toEqual([1674,1676]);
 const signal=new AbortController().signal;const pages:number[]=[];
 const read=vi.fn(async(issue:number)=>sample());
 await importTwicRange(1675,issues.at(-1)!,signal,read,page=>pages.push(page.issue!));
 expect(pages).toEqual([1675,1676]);
 expect(read.mock.calls.map(x=>x[0])).toEqual([1675,1676]);
 const failed=vi.fn(async(issue:number)=>{if(issue===1675)throw new Error('HTTP 404');return sample();});
 const completed:number[]=[];await expect(importTwicRange(1674,1676,signal,failed,page=>completed.push(page.issue!))).rejects.toThrow('TWIC issue 1675: HTTP 404');
 expect(completed).toEqual([1674]);
 expect(failed.mock.calls.map(x=>x[0])).toEqual([1674,1675]);
});


it('includes a missing issue when the date cutoff falls within the archive gap',()=>{
 const dates=[{issue:1674,date:Date.parse('2026-12-07')},{issue:1676,date:Date.parse('2026-12-21')}];
 expect(twicIssueAtDate(dates,Date.parse('2026-12-14'),1676)).toBe(1675);
 expect(twicIssueAtDate(dates,Date.parse('2026-12-07'),1676)).toBe(1674);
 expect(twicIssueAtDate(dates,Date.parse('2026-12-22'),1676)).toBe(1677);
});
