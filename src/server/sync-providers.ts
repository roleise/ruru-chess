import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { setTimeout as wait } from 'node:timers/promises';
import { escapePgn } from '../core/pgn.ts';
import { fromLichess, fromChesscom } from './mygames.ts';
import { lichessSyncPgn, lichessSyncJson } from './watch.ts';
import { listArchive, sevenZipPath } from './db/importer.ts';

export const SOURCE_KINDS = ['lichess','chesscom','broadcast','twic','iccf'] as const;
export type SyncKind = typeof SOURCE_KINDS[number];
export type SyncConfig = {key:string;kind:SyncKind;id:string;targetDatabaseId:string;autoSync:boolean;password?:string;firstIssue?:number;since?:number;tier?:number;timeControls?:string[]};
export type ProviderPage = {pgn:string;cursor?:number;issue?:number};
export type Provider = (source:SyncConfig,cursor:number,signal:AbortSignal,page:(value:ProviderPage)=>void)=>Promise<void>;
const exec = promisify(execFile);
const MAX_BYTES = 64*1024*1024;
const TWIC = 'https://theweekinchess.com';
const ICCF = 'https://www.iccf.com/xfccbasic.asmx';
const SOAP_NS = 'http://www.bennedik.com/webservices/XfccBasic';

export async function fetchSyncResponse(url:string,signal:AbortSignal,init:RequestInit={},request:typeof fetch=fetch):Promise<Response> {
  for(let attempt=0;;attempt++){
    signal.throwIfAborted();let response:Response;
    try{response=await request(url,{...init,redirect:'error',signal:AbortSignal.any([signal,AbortSignal.timeout(90000)])});}
    catch(error){if(attempt||signal.aborted)throw error;await wait(1000,undefined,{signal});continue;}
    if(attempt===0&&[502,503,504].includes(response.status)){await response.body?.cancel();await wait(1000,undefined,{signal});continue;}
    if(!response.ok)throw new Error(`Provider HTTP ${response.status}`);return response;
  }
}
const get=fetchSyncResponse;
async function bounded(response:Response,limit=MAX_BYTES):Promise<Buffer> {
  const reader=response.body?.getReader();if(!reader)throw new Error('Empty provider response');
  const chunks:Buffer[]=[];let size=0;
  try {while(true){const {done,value}=await reader.read();if(done)break;size+=value.byteLength;if(size>limit)throw new Error('Provider response too large');chunks.push(Buffer.from(value));}}
  finally {await reader.cancel().catch(()=>{});}
  return Buffer.concat(chunks,size);
}
export function broadcastId(input:string):string {
  const raw=input.trim();if(/^[A-Za-z0-9]{8}$/.test(raw))return raw;
  const url=new URL(raw);if(url.protocol!=='https:'||url.hostname!=='lichess.org'||!url.pathname.startsWith('/broadcast/'))throw new Error('Lichess broadcast ID or HTTPS broadcast URL required');
  const part=url.pathname.split('/').filter(Boolean).at(-1)?.replace(/\.pgn$/,'')??'';
  if(!/^[A-Za-z0-9]{8}$/.test(part))throw new Error('Invalid broadcast ID');return part;
}
export function twicIssues(html:string):number[] {
  const found=Array.from(html.matchAll(/(?:https:\/\/theweekinchess\.com)?\/?zips\/twic(\d{1,5})g\.zip\b/gi),m=>Number(m[1]));
  return [...new Set(found)].sort((a,b)=>a-b);
}
export function twicIssueDates(html:string):Array<{issue:number;date:number}> {
  const rows:Array<{issue:number;date:number}>=[];
  for(const match of html.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)){
    const issue=twicIssues(match[1])[0], date=/\b(\d{4}-\d{2}-\d{2})\b/.exec(match[1])?.[1];
    if(issue&&date&&Number.isFinite(Date.parse(date)))rows.push({issue,date:Date.parse(date)});
  }
  return rows.sort((a,b)=>a.issue-b.issue);
}
export function recentBroadcasts(ndjson:string,since:number,tier:number,now=Date.now()):string[] {
  const ids=new Set<string>();
  for(const line of ndjson.split('\n').filter(l=>l.trim())){
    const data=JSON.parse(line);const tour=data.tour;
    if(!tour||!Array.isArray(data.rounds)||!(/^[A-Za-z0-9]{8}$/).test(tour.id))throw new Error('Invalid Lichess broadcast listing');
    const dates=(Array.isArray(tour.dates)?tour.dates:[]).concat(data.rounds.map((r:{startsAt?:number})=>r.startsAt)).filter((d:unknown):d is number=>typeof d==='number'&&Number.isFinite(d));
    if(!dates.length&&typeof tour.createdAt==='number')dates.push(tour.createdAt);
    if(!dates.length||Number(tour.tier??0)<tier||Math.max(...dates)<since||Math.min(...dates)>now)continue;
    if(data.rounds.some((r:{startsAt?:number;finished?:boolean;ongoing?:boolean})=>r.finished||r.ongoing||typeof r.startsAt==='number'&&r.startsAt<=now))ids.add(tour.id);
  }
  return [...ids];
}
type TopBroadcast = {tour:{id:string;tier?:number;dates?:number[];createdAt?:number};round?:{startsAt?:number;finished?:boolean;ongoing?:boolean;finishedAt?:number}};
type TopBroadcastPage = {active?:TopBroadcast[];upcoming?:TopBroadcast[];past:{currentPageResults:TopBroadcast[];nextPage?:number|null}};
export async function* recentBroadcastIds(fetchPage:(page:number)=>Promise<TopBroadcastPage>,since:number,tier:number,now=Date.now()):AsyncGenerator<string> {
  const ids=new Set<string>();
  function dates(item:TopBroadcast):number[] {
    if(!item.tour||!(/^[A-Za-z0-9]{8}$/).test(item.tour.id))throw Error('Invalid Lichess broadcast preview');
    const values=[...(item.tour.dates??[]),item.round?.startsAt,item.round?.finishedAt].filter((d):d is number=>typeof d==='number'&&Number.isFinite(d));
    return values.length?values:typeof item.tour.createdAt==='number'?[item.tour.createdAt]:[];
  }
  let page=1;
  for(;;){
    const result=await fetchPage(page);
    if(!Array.isArray(result?.past?.currentPageResults))throw Error('Invalid Lichess broadcast page');
    const past=result.past.currentPageResults;
    const candidates=page===1?[...(result.active??[]),...past]:past;
    for(const item of candidates){
      const range=dates(item),id=item.tour.id;
      if(!ids.has(id)&&range.length&&Math.min(...range)<=now&&Math.max(...range)>=since&&Number(item.tour.tier??0)>=tier){
        ids.add(id);yield id;
      }
    }
    // The past feed is ordered by recency. Ignore future-only events and stop
    // once the complete preceding page lies before the requested date.
    if(!past.length||past.every(item=>{const range=dates(item);return range.length>0&&Math.max(...range)<since;}))return;
    const next=result.past.nextPage;
    if(next===null||next===undefined)return;
    if(!Number.isInteger(next)||next<=page)throw Error('Invalid Lichess broadcast pagination');
    if(next>20)throw Error('Lichess broadcast archive page limit reached before the requested date');
    page=next;
  }
}
async function twicPgn(issue:number,signal:AbortSignal):Promise<string> {
  const bytes=await bounded(await get(`${TWIC}/zips/twic${issue}g.zip`,signal));
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'ruru-twic-'));
  try {
    const zip=path.join(dir,'twic.zip');await fs.writeFile(zip,bytes);
    const members=(await listArchive(zip)).filter(m=>/\.pgn$/i.test(m.name));
    if(!members.length||members.some(m=>m.size<=0)||members.reduce((n,m)=>n+m.size,0)>MAX_BYTES)throw new Error('Invalid TWIC PGN archive');
    const pgn:string[]=[];
    for(const member of members){signal.throwIfAborted();const result=await exec(sevenZipPath(),['e','-so','-bd','-spd',zip,member.name],{encoding:'buffer',maxBuffer:MAX_BYTES,signal,timeout:90000});try{pgn.push(new TextDecoder('utf-8',{fatal:true}).decode(result.stdout));}catch{pgn.push(new TextDecoder('windows-1252').decode(result.stdout));}}
    return pgn.join('\n\n');
  } finally {await fs.rm(dir,{recursive:true,force:true});}
}
function xmlEscape(s:string){return s.replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;').replace(/'/g,'&apos;');}
function xmlText(s:string):string {return s.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g,'$1').replace(/&(?:#x([\da-f]+)|#(\d+)|(amp|lt|gt|quot|apos));/gi,(_,hex,dec,named)=>{if(hex||dec){const cp=Number.parseInt(hex||dec,hex?16:10);return cp>=0&&cp<=0x10ffff?String.fromCodePoint(cp):'';}return ({amp:'&',lt:'<',gt:'>',quot:'"',apos:"'"} as Record<string,string>)[named.toLowerCase()]??'';});}
function field(xml:string,name:string){const m=new RegExp(`<(?:(?:[\\w.-]+):)?${name}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/(?:(?:[\\w.-]+):)?${name}\\s*>`,'i').exec(xml);return m?xmlText(m[1]).trim():'';}
export function iccfRequest(username:string,password:string):string {return `<?xml version="1.0" encoding="utf-8"?><soap:Envelope xmlns:soap="http://schemas.xmlsoap.org/soap/envelope/"><soap:Body><GetMyGames xmlns="${SOAP_NS}"><username>${xmlEscape(username)}</username><password>${xmlEscape(password)}</password></GetMyGames></soap:Body></soap:Envelope>`;}
export function parseIccf(xml:string):string {
  if(/<!DOCTYPE|<!ENTITY/i.test(xml)||/<(?:\w+:)?Fault\b/i.test(xml)||/<(?:\w+:)?GetMyGamesResult[^>]*\bnil=['"]true['"]/i.test(xml)||!/<(?:\w+:)?GetMyGamesResult(?:\s[^>]*)?\s*(?:\/?>)/i.test(xml))throw new Error('Invalid or rejected ICCF response');
  const blocks=Array.from(xml.matchAll(/<(?:[\w.-]+:)?XfccGame\b[^>]*>([\s\S]*?)<\/(?:[\w.-]+:)?XfccGame\s*>/gi),m=>m[1]);
  return blocks.map(block=>{
    const id=field(block,'id');if(!/^\d+$/.test(id))throw new Error('Invalid ICCF game ID');
    const result=field(block,'result');const score=/^White(Wins|WinAdjudicated)$|^BlackDefaulted$/.test(result)?'1-0':/^Black(Wins|WinAdjudicated)$|^WhiteDefaulted$/.test(result)?'0-1':/^Draw(?:Adjudicated)?$|^BothDefaulted$/.test(result)?'1/2-1/2':'*';
    const headers:Record<string,string>={Event:field(block,'event')||'ICCF',Site:field(block,'site')||'ICCF',Date:field(block,'eventDate').replaceAll('-','.')||'????.??.??',Round:field(block,'board')||'?',White:field(block,'white')||'?',Black:field(block,'black')||'?',Result:score,XfccGameId:id,XfccMyTurn:field(block,'myTurn'),XfccHasWhite:field(block,'hasWhite'),XfccDrawOffered:field(block,'drawOffered'),XfccStatus:result};
    for(const [tag,name] of [['WhiteElo','whiteElo'],['BlackElo','blackElo'],['WhiteTitle','whiteTitle'],['BlackTitle','blackTitle'],['TimeControl','timeControl'],['Link','gameLink']] as const){const value=field(block,name);if(value)headers[tag]=value;}
    const fen=field(block,'fen');if(fen&&field(block,'setup')==='true'){headers.SetUp='1';headers.FEN=fen;}
    const moves=field(block,'moves').replace(/\s*(?:1-0|0-1|1\/2-1\/2|\*)\s*$/,'');
    return Object.entries(headers).map(([k,v])=>`[${k} "${escapePgn(v.replace(/[\r\n]/g,' '))}"]`).join('\n')+`\n\n${moves} ${score}\n`;
  }).join('\n');
}
export function twicIssueAtDate(dates:Array<{issue:number;date:number}>,cutoff:number,latest:number):number {
  const index=dates.findIndex(row=>row.date>=cutoff);
  if(index<0)return latest+1;
  const chosen=dates[index],previous=dates[index-1];
  // A date cutoff may fall inside a gap in the listing. Include those issue
  // numbers conservatively; the normal TWIC date overlap already applies.
  return previous?Math.min(chosen.issue,previous.issue+1):chosen.issue;
}
// The archive index can omit an otherwise available numbered issue. Fetch
// the sequential PGN URLs through the newest advertised issue and never
// advance past an unresolved gap, so the next run can resume there.
export async function importTwicRange(start:number,latest:number,signal:AbortSignal,read:(issue:number,signal:AbortSignal)=>Promise<string>,page:(value:ProviderPage)=>void):Promise<void>{
  for(let issue=start;issue<=latest;issue++){
    signal.throwIfAborted();
    let pgn:string;
    try{pgn=await read(issue,signal);}catch(error){throw new Error(`TWIC issue ${issue}: ${(error as Error).message}`);}
    signal.throwIfAborted();
    page({pgn,issue});
  }
}
export const fetchSyncSource:Provider = async(source,cursor,signal,page)=>{
  const stop=()=>signal.aborted;
  if(source.kind==='lichess'||source.kind==='chesscom'){
    const since=cursor||source.since||0;const consume=(games:string[],last:number)=>{signal.throwIfAborted();page({pgn:games.join('\n\n'),cursor:last});};
    if(source.kind==='lichess')await fromLichess(source.id,since,consume,stop,undefined,source.timeControls);
    else await fromChesscom(source.id,since,consume,stop,undefined,source.timeControls?.map(c=>c==='correspondence'?'daily':c==='ultraBullet'?'bullet':c==='classical'?'rapid':c));
    return;
  }
  if(source.kind==='broadcast'){
    const ids=source.id==='recent'?recentBroadcastIds(async number=>{signal.throwIfAborted();return lichessSyncJson<TopBroadcastPage>(`/api/broadcast/top?page=${number}`);},source.since??Date.now()-30*86400000,source.tier??0):[source.id];
    for await(const id of ids){signal.throwIfAborted();let pgn:string;try{pgn=await lichessSyncPgn(`/api/broadcast/${encodeURIComponent(id)}.pgn`);}catch(error){if(source.id==='recent'||(error as Error).message!=='notfound')throw error;pgn=await lichessSyncPgn(`/api/broadcast/round/${encodeURIComponent(id)}.pgn`);}signal.throwIfAborted();page({pgn});}return;
  }
  if(source.kind==='twic'){
    const html=(await bounded(await get(`${TWIC}/twic`,signal),4*1024*1024)).toString('utf8');const issues=twicIssues(html);if(!issues.length)throw new Error('No TWIC archive issues found');
    let start=cursor?cursor+1:source.firstIssue===-1?issues.at(-1):source.firstIssue;let listed=issues;
    if(start===undefined){const tenYears=new Date();tenYears.setUTCFullYear(tenYears.getUTCFullYear()-10);const cutoff=(source.since??tenYears.getTime())-28*86400000;let dates=twicIssueDates(html);if(!dates.length)throw new Error('No dated TWIC archive issues found');if(cutoff<dates[0].date){const earlier=(await bounded(await get(`${TWIC}/twic-archive-2`,signal),8*1024*1024)).toString('utf8');dates=[...twicIssueDates(earlier),...dates];listed=[...new Set([...twicIssues(earlier),...issues])].sort((a,b)=>a-b);}start=twicIssueAtDate(dates,cutoff,issues.at(-1)!);}
    if(start<listed[0]){const earlier=(await bounded(await get(`${TWIC}/twic-archive-2`,signal),8*1024*1024)).toString('utf8');listed=[...new Set([...twicIssues(earlier),...listed])].sort((a,b)=>a-b);}
    await importTwicRange(start,listed.at(-1)!,signal,twicPgn,page);return;
  }
  const response=await get(ICCF,signal,{method:'POST',headers:{'Content-Type':'text/xml; charset=utf-8','SOAPAction':`"${SOAP_NS}/GetMyGames"`},body:iccfRequest(source.id,source.password??'')});
  page({pgn:parseIccf((await bounded(response)).toString('utf8'))});
};
