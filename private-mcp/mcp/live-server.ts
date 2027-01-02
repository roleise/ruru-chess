/** Test-only MCP bridge. Activated only in an explicitly isolated temporary home. */
import {getGameSegment} from './game-segment.mjs';
import {loadCatalogue} from './catalogue.ts';
import { toolLabel, mcpText, mcpInputError } from './mcp-localization.ts';
import crypto from 'node:crypto';
import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';
import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';
import { McpServer, createMcpHandler } from '@modelcontextprotocol/server';
import { toNodeHandler } from '@modelcontextprotocol/node';
import { z } from 'zod';
import {compatibleToolInput,type ParsedInput} from './tool-input.ts';
import {listOpeningBooks} from './opening-books.ts';
import {managedEngineSettings} from './managed-engines.ts';
import { validFenSyntax } from './fen-syntax.ts';
import { gameRows, type SearchArgs } from './search.ts';
import { runSearchWorker } from './search-runner.ts';
import { openReadSnapshot } from './read-snapshot.ts';
import { importNativeDatabase } from './native-import.ts';
import { TestKibitzers } from './kibitzers.ts';
import { makePlayConfig, setManualSide, isUnplayedStart, type PlayConfig } from './play-config.ts';
import { waitForBackgroundIndex } from './wait-for-index.ts';
import { createBotBoards } from './bot-board.ts';
import { legalMovesFrom } from './position-response.ts';
import type { Router } from '../src/server/http.ts';
import type { AnalysisManager } from '../src/server/analysis.ts';
import type { Library } from '../src/server/library.ts';
import { GameDatabase } from '../src/server/db/store.ts';
import { importAny, listArchive } from '../src/server/db/importer.ts';
import { decodeGame } from '../src/core/codec.ts';
import { START_FEN, Position } from '../src/core/chess.ts';
import { writeGame, parseGames } from '../src/core/pgn.ts';
import { safeFileName } from '../src/server/text.ts';
import { type registerMyGames } from '../src/server/mygames.ts';

type Session = { focusedAt:number; id:string; white:string; black:string; event:string; gameUri:string|null; active:boolean; last:number; mode:string; busy:string|null; playing:boolean; dbId:string|null; viewKey:string|null; bridgeId:string };
type StagedImport = {status:'running'|'done'|'error';dbId:string|null;added:number;skipped:number;error:string|null;abort:AbortController};
type Pending = { resolve:(x:any)=>void; reject:(e:Error)=>void; sid:string; timer:NodeJS.Timeout };
export type NativeMcpOptions = {
 readHelp?:(article:string,part?:number)=>unknown;
 showHelp?:(article:string)=>unknown;
 port:number; token:string; onListening:()=>void; onError:(e:Error)=>void;
 listSync:()=>unknown; sync:(key:string)=>unknown;
 category:(id:string)=>string|null;
 saveBotAnalysis?:(id:string,pgn:string,originalId?:number)=>{result:'added'|'existing';uri:string;persistent:boolean};
 view:(dbId:string,key:string,offset:number,limit:number)=>{total:number;ids:number[];filterSet:unknown}|undefined;
};
export function registerTestMcp(router:Router, analysis:AnalysisManager, defaultEngine:()=>string, lib:Library, invalidateViews:(dbId:string)=>void, myGames:ReturnType<typeof registerMyGames>, native?:NativeMcpOptions) {
 const home=fs.realpathSync(os.homedir());
 const temp=fs.realpathSync(os.tmpdir());
 if (!native && (!home.startsWith(temp + path.sep) || !fs.existsSync(path.join(home,'.ruru-mcp-isolated-test')))) throw new Error('MCP test requires a marked isolated temporary home');
 const token=native?.token??crypto.randomBytes(32).toString('hex');
 const tokenFile=path.join(home,'.ruru-mcp-test-token');
 if(!native)fs.writeFileSync(tokenFile,token,{mode:0o600,flag:'wx'});
 const catalogue=loadCatalogue(home,Boolean(native));
 const managedSave = !native && process.env.RURU_MCP_MANAGED_SAVE === '1' && typeof process.send === 'function';
 function managedRequest(type:string, payload:Record<string,unknown>):Promise<unknown> {
  return new Promise((resolve,reject) => {
   const requestId=crypto.randomUUID();
   const finish=()=>{clearTimeout(timer);process.off('message',receive);};
   const receive=(msg:unknown)=>{
    const reply=msg as {type?:string;requestId?:string;result?:unknown;error?:string};
    if(reply?.type!==type+'-result'||reply.requestId!==requestId)return;
    finish();if(reply.error)reject(new Error(reply.error));else resolve(reply.result);
   };
   const timer=setTimeout(()=>{finish();reject(new Error('Managed Ruru operation confirmation timed out'));},10000);
   process.on('message',receive);
   process.send!({type,requestId,...payload},error=>{if(error){finish();reject(error);}});
  });
 }
 let workingDbId:string|undefined;
 let defaultSessionDbId:string|undefined;
 function unknownDatabase(id:string):Error {
  const local=lib.entries.filter(e=>catalogue.entries.size===0||e.kind!=='mygames').map(e=>`${e.name} (${e.id})`);
  const external=[...catalogue.entries.values()].map(e=>`${e.name} (${e.id})`);
  return new Error(`No database with id ${JSON.stringify(id)}. Databases: ${[...local,...external].join(', ')}.`);
 }
 function databaseFile(id:string):string {
  if(catalogue.entries.has(id))return catalogue.resolve(id);
  if(!lib.entries.some(e=>e.id===id))throw unknownDatabase(id);
  const file=fs.realpathSync(lib.find(id).file);
  if((!native&&!file.startsWith(home+path.sep))||!fs.statSync(file).isFile())throw new Error('Database unavailable');
  return file;
 }
 function nativeWriteAllowed(id:string):boolean {
  const entry=lib.entries.find(e=>e.id===id);
  return Boolean(entry&&(entry.kind==='mygames'||entry.kind==='user'&&!native?.category(id)));
 }
 function guardNativeTarget(id:string) {if(native&&!nativeWriteAllowed(id))throw new Error('Registered read-only source: choose an editable database');}
 const sessions=new Map<string,Session>();
 const bots=createBotBoards();
 if(native)router.post('/api/mcp-board/bot',req=>{bots.update(req.body);return {ok:true};});
 const pending=new Map<string,Pending>();
 const importJobs=new Map<string,string>();
 const stagedImports=new Map<string,StagedImport>();
 const selectedDbs=new Map<string,string>();
 const searchVersions=new Map<string,number>();
 const searchFilters=new Map<string,{dbId:string;ids:number[];filterSet:unknown;exportable:boolean;args:SearchArgs;activeFilterName:string|null}>();
 const playConfigs=new Map<string,PlayConfig>();
 function playHeader(cfg:PlayConfig) {
  const today=new Date();const date=[today.getFullYear(),String(today.getMonth()+1).padStart(2,'0'),String(today.getDate()).padStart(2,'0')].join('.');
  const name=(key:string|undefined)=>key?lib.settings.engines.find(e=>e.id===key)?.name??'Player':'Player';
  const headers:Record<string,string>={Date:date,White:name(cfg.whiteEngine?.engineId),Black:name(cfg.blackEngine?.engineId)};
  if(cfg.clock&&cfg.clock.whiteBase===cfg.clock.blackBase&&cfg.clock.whiteInc===cfg.clock.blackInc)headers.TimeControl=`${cfg.clock.whiteBase}+${cfg.clock.whiteInc}`;
  if(cfg.whiteEngine?.elo!==undefined)headers.WhiteElo=String(cfg.whiteEngine.elo);
  if(cfg.blackEngine?.elo!==undefined)headers.BlackElo=String(cfg.blackEngine.elo);
  return headers;
 }
 function defaultPlayConfig(sid:string):PlayConfig {
  const key=lib.settings.engines.find(e=>e.id===defaultEngine())?.id??lib.settings.engines[0]?.id;
  const cfg=makePlayConfig(lib,{white:'manual',black:key?{engine:key,useBook:false,resigns:false}:'manual'},Boolean(native));
  cfg.scope=crypto.randomUUID();playConfigs.set(sid,cfg);return cfg;
 }
 const ownerEngineIds=new Set(native?[]:managedEngineSettings(home,process.env.RURU_MCP_ENGINE_SETTINGS)?.engines.map(e=>e.id)??[]);
 const kibitzers=new TestKibitzers(lib,analysis,defaultEngine,managedSave?async(id,params)=>{if(ownerEngineIds.has(id))await managedRequest('save-engine-options',{engineId:id,params});}:undefined);
 const previousJob=lib.onJob;
 lib.onJob=(job)=>{previousJob(job);if(job.kind==='import'&&job.status!=='running'&&[...importJobs.values()].includes(job.id))invalidateViews(job.dbId);};
 const previousUpdate=analysis.onUpdate;
 analysis.onUpdate=(sid,u)=>{previousUpdate(sid,u);kibitzers.onUpdate(sid,u);};
 router.get(native?'/api/mcp-board/status':'/api/mcp-test/status',()=>({enabled:true}));
 router.post(native?'/api/mcp-board/heartbeat':'/api/mcp-test/heartbeat',req=>{
  const b=req.body; if(!b || typeof b.id!=='string' || b.id.length>200) throw new Error('Invalid session');
  const old=sessions.get(b.id);const play=playConfigs.get(b.id);
  // A changed source invalidates the search context from the previous board.
  const gameUri=typeof b.gameUri==='string'?b.gameUri:null;
  if(native&&old&&old.gameUri!==gameUri){selectedDbs.delete(b.id);searchFilters.delete(b.id);searchVersions.delete(b.id);}
  const focusedAt=Number.isFinite(b.focusedAt)?Math.min(Date.now(),Math.max(0,Number(b.focusedAt))):0;
  if(!defaultSessionDbId&&typeof b.dbId==='string'&&lib.entries.some(e=>e.id===b.dbId&&['MCP Sitzungsdaten','Private MCP-Testdaten'].includes(e.name)))defaultSessionDbId=b.dbId;
  if(old?.playing&&!b.playing&&play?.status==='running')play.status=b.result&&b.result!=='*'?'over':'paused';
  sessions.set(b.id,{focusedAt,id:b.id,white:String(b.white??'?'),black:String(b.black??'?'),event:String(b.event??'?'),gameUri:typeof b.gameUri==='string'?b.gameUri:null,active:b.active===true,last:Date.now(),mode:old?.mode??'library',busy:typeof b.busy==='string'?b.busy:null,playing:b.playing===true,dbId:selectedDbs.get(b.id)??(typeof b.dbId==='string'?b.dbId:null),viewKey:typeof b.viewKey==='string'?b.viewKey:null,bridgeId:typeof b.bridgeId==='string'?b.bridgeId:''});
  if(b.busy && kibitzers.isRunning(b.id))void kibitzers.stop(b.id);
  return {ok:true};
 });
 router.post(native?'/api/mcp-board/reply':'/api/mcp-test/reply',req=>{const b=req.body;const p=pending.get(b?.id);if(!p||p.sid!==b?.sid)return {ok:false};clearTimeout(p.timer);pending.delete(b.id);if(b.error)p.reject(new Error(String(b.error)));else p.resolve(b.result);return {ok:true};});
 const reap=setInterval(()=>{
  const cutoff=Date.now()-5000;
  bots.reap(cutoff);
  for(const [id,s] of sessions){if(s.last>=cutoff)continue;sessions.delete(id);searchVersions.delete(id);selectedDbs.delete(id);importJobs.delete(id);stagedImports.get(id)?.abort.abort();stagedImports.delete(id);searchFilters.delete(id);const cfg=playConfigs.get(id);if(cfg?.scope)void analysis.closePlayScope(cfg.scope);playConfigs.delete(id);kibitzers.close(id);}
 },2000);reap.unref();
 const dbTitle=(id:string|null)=>id?lib.entries.find(e=>e.id===id)?.name??catalogue.entries.get(id)?.name??null:null;
 const valid=()=>[...sessions.values()].filter(s=>Date.now()-s.last<5000).sort((a,b)=>Number(b.active)-Number(a.active)||b.focusedAt-a.focusedAt);
 const filterSnapshot=(dbId:string)=>{const s=valid().find(s=>s.active&&s.mode==='library'&&s.dbId===dbId);const f=s?searchFilters.get(s.id):undefined;return f?{available:true,ids:f.ids,filterSet:f.filterSet,activeFilterName:f.activeFilterName}:{available:false};};
 function receiveFilterSnapshot(message:unknown){
  const msg=message as {type?:string;requestId?:string;dbId?:string};
  if(msg?.type!=='filter-snapshot'||typeof msg.requestId!=='string'||typeof msg.dbId!=='string'||!process.send)return;
  const matching=valid().filter(s=>s.mode==='library'&&s.dbId===msg.dbId&&searchFilters.get(s.id)?.dbId===msg.dbId);
  const f=matching.length===1&&catalogue.entries.has(msg.dbId)?searchFilters.get(matching[0].id):undefined;
  process.send({type:'filter-snapshot-result',requestId:msg.requestId,result:f?{available:true,ids:f.ids,filterSet:f.filterSet,activeFilterName:f.activeFilterName}:{available:false}},()=>{});
 }
 if(managedSave)process.on('message',receiveFilterSnapshot);

 function select(id?:string) {
  if(id?.startsWith('bot:')||(!id&&bots.list().length))throw new Error('Bot board is read-only. Select a regular board explicitly.');
  const list=valid();const s=id?list.find(x=>x.id===id):(list.find(x=>x.active)??(list.length===1?list[0]:undefined));
  if(!s)throw new Error('Ruru session unavailable; pass a valid sessionId');return s;
 }
 function command(sid:string,method:string,args:unknown={}) {const job=lib.jobs.get(importJobs.get(sid)??'');if((job?.status==='running'||stagedImports.get(sid)?.status==='running')&&method!=='get_position'&&method!=='valid_moves'&&method!=='render_diagram_svg')return Promise.reject(new Error('Ruru window busy: import'));return new Promise<any>((resolve,reject)=>{const id=crypto.randomUUID();const timer=setTimeout(()=>{pending.delete(id);reject(new Error('Ruru window did not respond'));},2500);pending.set(id,{resolve,reject,sid,timer});router.broadcast(native?'mcp-board-command':'mcp-test-command',{id,sid,method,args});});}
 function validateNewLocation(location:string):string {
  if(!path.isAbsolute(location))throw new Error('path must be absolute.');const dir=path.resolve(location),parent=fs.realpathSync(path.dirname(dir));
  if(!native&&parent!==home&&!parent.startsWith(home+path.sep))throw new Error('Path outside isolated home');
  if(fs.existsSync(dir)){const real=fs.realpathSync(dir);if((!native&&!real.startsWith(home+path.sep))||!fs.statSync(real).isDirectory()||real!==dir)throw new Error('Invalid database directory');if(fs.readdirSync(real).length)throw new Error('This folder is not empty. Pick an absent or empty one.');}
  return dir;
 }
 function createIsolatedDatabase(location:string,title:string){const dir=validateNewLocation(location);let created=false;if(!fs.existsSync(dir)){fs.mkdirSync(dir,{mode:0o700});created=true;}
  try{const entry=lib.create(title,path.join(dir,safeFileName(title)+'.kbdb'));return {entry,dir,created};}catch(e){if(created){try{fs.rmdirSync(dir);}catch{}}throw e;}
 }
 async function waitForBridge(id:string,previous:string):Promise<void>{
  const deadline=Date.now()+2200;while(Date.now()<deadline){const current=sessions.get(id);if(current&&current.bridgeId&&current.bridgeId!==previous)return;await new Promise(r=>setTimeout(r,25));}
  throw new Error('Ruru window did not re-register after game change');
 }
 const sid={sessionId:z.string().optional()};
 function unavailable(s:Session,name:string,gameOver:boolean):Error {return new Error(`${name} is not available now (gameMode=${s.mode}, paused=${!s.playing}, gameOver=${Boolean(gameOver)}).`);}
 function nextSearchVersion(id:string):number {const n=(searchVersions.get(id)??0)+1;searchVersions.set(id,n);return n;}
 async function waitPlaying(id:string,wanted:boolean):Promise<void>{const deadline=Date.now()+2200;while(Date.now()<deadline){if(sessions.get(id)?.playing===wanted)return;await new Promise(r=>setTimeout(r,25));}throw new Error('Ruru play state did not update');}
 async function start(s:Session) {await command(s.id,'guard',{operation:'analysis'});const pos=await command(s.id,'get_position',{});await command(s.id,'guard',{operation:'analysis'});await kibitzers.start(s.id,pos.fen);try{await command(s.id,'guard',{operation:'analysis'});}catch(e){await kibitzers.stop(s.id);throw e;}}
 async function engineAction<T>(s:Session,fn:(fen:string)=>Promise<T>|T):Promise<T>{await command(s.id,'guard',{operation:'analysis'});const pos=await command(s.id,'get_position',{});await command(s.id,'guard',{operation:'analysis'});const result=await fn(pos.fen);try{await command(s.id,'guard',{operation:'analysis'});}catch(e){await kibitzers.stop(s.id);throw e;}return result;}

 function formatBoard(fen:string) {
  const lines=String(fen).split(' ')[0].split('/').map((rank,i)=>`${8-i} | ${rank.replace(/[1-8]/g,n=>'.'.repeat(Number(n))).split('').join('  ')} |`);
  const border='  +------------------------+';
  return [border,...lines,border,'    a  b  c  d  e  f  g  h'].join('\n');
 }
 function compatibleResponse(value:unknown):unknown {
  if(value&&typeof value==='object'&&Object.keys(value).length===1&&(value as {ok?:boolean}).ok===true)return {success:true};
  return value;
 }
 function toolResponse(name:string,value:unknown){
  if(!value||typeof value!=='object'||Array.isArray(value))return {content:[{type:'text' as const,text:JSON.stringify(value)}]};
  const result={...(value as Record<string,unknown>)};
  const extension:Record<string,unknown>={};
  const fields:Record<string,string[]>={create_database:['id','path'],import_file:['dbId','jobId'],copy_games:['uris'],get_analysis:['searching']};
  for(const key of fields[name]??[]){if(Object.hasOwn(result,key)){extension[key]=result[key];delete result[key];}}
  return {content:[{type:'text' as const,text:JSON.stringify(result)}],...(Object.keys(extension).length?{_meta:{'ruru/extension':extension}}:{})};
 }
 // The preview is scoped to a single generated PNG, not to the MCP token
 // or any database. It lets chat renderers display a normal Markdown image.
 const previews=new Map<string,{png:Buffer;expires:number}>();
 function diagramPreview(data:string):string {
  const png=Buffer.from(data,'base64');
  if(png.length<24||png.length>8*1024*1024||png.subarray(0,8).toString('hex')!=='89504e470d0a1a0a')throw Error('Invalid diagram PNG');
  for(const [key,preview] of previews)if(preview.expires<=Date.now())previews.delete(key);
  while(previews.size>=16)previews.delete(previews.keys().next().value!);
  const key=crypto.randomBytes(24).toString('hex');previews.set(key,{png,expires:Date.now()+15*60*1000});
  const address=http.address();if(!address||typeof address==='string')throw Error('MCP preview unavailable');
  return `http://127.0.0.1:${address.port}/diagram/${key}.png`;
 }
 // Refresh read-only owner registrations before database operations. The owner
 // supplies the list over the existing authenticated process channel.
 const catalogueTools=new Set(['list_databases','get_database_info','open_game','switch_database','search_games','get_games','search_players','search_tournaments','copy_games','save_game','import_file']);
 function factory(){
  const server=new McpServer({name:native?'ruru-chess':'ruru-chess-test',version:'0.2.0'});
  const language = native ? lib.settings.language : 'de';
  function register(name:string,schema:z.ZodType,fn:(a:any)=>unknown|Promise<unknown>,image=false){
   server.registerTool(name,{description:toolLabel(name,language),inputSchema:compatibleToolInput(name,schema)},async(value)=>{
    const input=value as ParsedInput;
    if(!input.ok)return {isError:true,content:[{type:'text' as const,text:mcpInputError(input.message,language)}]};
    try{if(managedSave&&catalogueTools.has(name))catalogue.replace(await managedRequest('list-catalogue',{}));const result=await fn(input.args);return image?result as any:toolResponse(name,compatibleResponse(result));}
    catch(e){return {isError:true,content:[{type:'text' as const,text:JSON.stringify({error:mcpText((e as Error).message,language)})}]};}
   });
  }
  const tool=(name:string,schema:z.ZodType,fn:(a:any)=>unknown|Promise<unknown>)=>register(name,schema,fn);
  tool('read_help', z.object({article:z.string().min(1),part:z.number().int().positive().optional()}).strict(), a=>{
   if(!native?.readHelp)throw new Error('Ruru help requires the desktop application.');
   return native.readHelp(a.article,a.part);
  });
  tool('show_help', z.object({article:z.string().min(1)}).strict(), a=>{
   if(!native?.showHelp)throw new Error('Ruru help requires the desktop application.');
   return native.showHelp(a.article);
  });
  tool('list_engines',z.object({includeOptions:z.boolean().optional()}).strict(),a=>kibitzers.engineCatalogue(Boolean(a.includeOptions)));
  tool('list_opening_books',z.object({}),()=>listOpeningBooks(lib.settings.bookPath,home,Boolean(native)));
  tool('create_database',z.object({path:z.string(),title:z.string().min(1)}).strict(),a=>{const made=createIsolatedDatabase(a.path,a.title);return {dbId:made.entry.id,id:made.entry.id,title:made.entry.name,path:made.dir};});
  tool('list_sync_sources',z.object({}),()=>{
   if(native)return native.listSync();
   if(managedSave)return managedRequest('list-sync-sources',{});
   const target=lib.entries.find(e=>e.kind==='mygames');let available=false;
   if(target)try{available=fs.realpathSync(target.file).startsWith(home+path.sep);}catch{}
   return myGames.listMcpSources().map(source=>({...source,targetAvailable:available}));
  });
  tool('sync_source',z.object({key:z.string()}).strict(),async a=>{
   try{
    if(native)return native.sync(a.key);
    if(managedSave)return await managedRequest('sync-source',{key:a.key});
    const target=lib.entries.find(e=>e.kind==='mygames');if(!target||!fs.realpathSync(target.file).startsWith(home+path.sep))throw new Error('Target outside isolated home');
    return myGames.requestMcpSync(a.key);
   }catch(error){if((error as Error).message==='Unknown sync source')throw new Error(`Unknown sync source ${JSON.stringify(a.key)}. Call list_sync_sources for the keys.`);throw error;}
  });
  register('render_diagram_svg',z.object({fen:z.string(),flip:z.boolean().optional()}).strict(),async a=>{
   try{if(!validFenSyntax(a.fen))throw new Error('Invalid FEN');const s=select();const image=await command(s.id,'render_diagram_svg',a);const data=String(image.data);const previewUrl=diagramPreview(data);return {content:[{type:'image' as const,mimeType:'image/png',data}],_meta:{'ruru/diagram':{previewUrl}}};}
   catch(e){return {isError:true,content:[{type:'text' as const,text:JSON.stringify({error:mcpText((e as Error).message,language)})}]};}
  },true);
  tool('list_databases',z.object({}),()=>lib.entries.filter(e=>catalogue.entries.size===0||e.kind!=='mygames').map(e=>{
   let available=false;try{const file=fs.realpathSync(e.file);available=(Boolean(native)||file.startsWith(home+path.sep))&&fs.statSync(file).isFile();}catch{}
   return {id:e.id,title:e.name,category:native?.category(e.id)??null,role:e.id===defaultSessionDbId?'default':null,available,...(native?{readOnly:!nativeWriteAllowed(e.id),canSaveCopy:nativeWriteAllowed(e.id)}:{})};
  }).concat([...catalogue.entries.values()].map(e=>({id:e.id,title:e.name,category:e.category??null,role:e.role??null,available:catalogue.available(e.id),readOnly:true, ...(managedSave&&e.kind==='mygames'?{canSaveCopy:true}:{})}))));
  tool('get_database_info',z.object({...sid,dbId:z.string().optional()}).strict(),a=>{
   // A registered database can be inspected without choosing or opening a board.
   const s = native && a.dbId && !a.sessionId ? valid().find(session => session.dbId === a.dbId) : select(a.sessionId);
   const id=a.dbId??s?.dbId;if(!id)throw new Error('No database selected');
   if(catalogue.entries.has(id)){const e=catalogue.entries.get(id)!;const available=catalogue.available(id);return {id:e.id,title:e.name,category:e.category??null,role:e.role??null,available,readOnly:true, ...(managedSave&&e.kind==='mygames'?{canSaveCopy:true}:{}),open:false,gameCount:available?readDb(id,db=>Number((db.db.prepare('SELECT count(*) AS n FROM games WHERE (flags & 256)=0').get() as {n:number}).n)):null};}
   if(!lib.entries.some(e=>e.id===id))throw unknownDatabase(id);const e=lib.find(id);let available=false;try{const file=fs.realpathSync(e.file);available=(Boolean(native)||file.startsWith(home+path.sep))&&fs.statSync(file).isFile();}catch{}
   const status = !available ? {open:false,gameCount:null}
    : native || s?.dbId === id ? {open:s?.dbId === id,gameCount:readDb(id,db=>db.count(false))}
    : lib.inspectOpen(id);
   return {id:e.id,title:e.name,category:native?.category(e.id)??null,role:e.id===defaultSessionDbId?'default':null,available,...status,...(native?{readOnly:!nativeWriteAllowed(e.id),canSaveCopy:nativeWriteAllowed(e.id)}:{})};
  });
  function readDb<T>(id:string,fn:(db:GameDatabase)=>T):T {
   const file=databaseFile(id);
   const snapshot=openReadSnapshot(file);try{const result=fn(snapshot.db);snapshot.verify();return result;}finally{snapshot.close();}
  }
  const enginePlayer=z.object({engine:z.string().min(1),params:z.record(z.string(),z.string()).optional(),useBook:z.boolean().optional(),book:z.string().optional(),useTablebases:z.boolean().optional(),resigns:z.boolean().optional()}).strict();
  tool('setup_game',z.object({...sid,white:z.union([z.literal('manual'),enginePlayer]),black:z.union([z.literal('manual'),enginePlayer]),timeSeconds:z.number().default(300),incrementSeconds:z.number().default(0),whiteTimeSeconds:z.number().optional(),whiteIncrementSeconds:z.number().optional(),blackTimeSeconds:z.number().optional(),blackIncrementSeconds:z.number().optional(),moveTimeSeconds:z.number().positive().max(3600).optional(),variant:z.enum(['standard','chess960']).optional(),startPosition:z.number().int().min(0).max(959).optional(),startMoves:z.array(z.string()).max(200).optional(),randomColor:z.boolean().optional(),otherBook:z.string().min(1).nullable().optional()}).strict(),async a=>{
   const s=select(a.sessionId);await command(s.id,'guard',{operation:'setup_game'});if(s.mode!=='play')throw new Error('setup_game requires play mode');const old=playConfigs.get(s.id);const cfg=makePlayConfig(lib,{...a,otherBook:a.otherBook===undefined?old?.otherBook:a.otherBook},Boolean(native));const pos=await command(s.id,'get_position',{allMoves:true});const atStart=isUnplayedStart(old,pos);if(atStart&&!s.gameUri)await command(s.id,'configure_play_headers',{headers:playHeader(cfg)});if(old?.scope)await analysis.closePlayScope(old.scope);cfg.scope=crypto.randomUUID();cfg.started=old?.started||!atStart;playConfigs.set(s.id,cfg);
   const headers=playHeader(cfg),previous=old?playHeader(old):undefined;
   const keptTags=[];
   if(s.gameUri&&!atStart&&(!previous||['White','Black','WhiteElo','BlackElo'].some(key=>previous[key]!==headers[key]))){
    for(const [side,color] of [['w','White'],['b','Black']])for(const [tag,key,section] of [['name',color,'standard'],['elo',color+'Elo','extra']]){
     const header=pos.gameInfo?.[section]?.[key],player=headers[key]??'';
     if(typeof header==='string'&&header&&header!=='?'&&header!==player)keptTags.push({side,tag,header,player});
    }
   }
   return {atStart,keptTags};
  });
  tool('start_game',z.object(sid).strict(),async a=>{
   const s=select(a.sessionId);if(s.mode!=='play')throw new Error('Game is not ready to start');const cfg=playConfigs.get(s.id)??defaultPlayConfig(s.id);if(cfg.status==='running'||cfg.status==='over')throw new Error('Game is not ready to start');await command(s.id,'guard',{operation:'start_game'});
   const position=await command(s.id,'get_position',{});
   if(position.isGameOver){cfg.status='over';throw new Error('start_game is not available now (gameMode=play, paused=true, gameOver=true).');}
   const resume=cfg.status==='paused';await command(s.id,'start_play',{config:cfg,resume});try{await waitPlaying(s.id,true);}catch(e){try{await command(s.id,'stop_play');}catch{}throw e;}cfg.status='running';cfg.started=true;return {ok:true};
  });
  tool('stop_game',z.object(sid).strict(),async a=>{
   const s=select(a.sessionId),cfg=playConfigs.get(s.id);if(s.mode!=='play')throw new Error('Game is not configured');if(!cfg||cfg.status!=='running')return {success:true};await command(s.id,'stop_play');await waitPlaying(s.id,false);cfg.status='paused';if(cfg.scope)await analysis.closePlayScope(cfg.scope);return {ok:true};
  });
  tool('resign',z.object(sid).strict(),async a=>{
   const s=select(a.sessionId),cfg=playConfigs.get(s.id);if(!cfg||cfg.status!=='running')throw new Error('Game is not running');if(cfg.manual==='none')throw new Error('No manual player can resign');await command(s.id,'resign_play');await waitPlaying(s.id,false);cfg.status='over';if(cfg.scope)await analysis.closePlayScope(cfg.scope);return {ok:true};
  });
  tool('offer_draw',z.object(sid).strict(),async a=>{
   const s=select(a.sessionId),cfg=playConfigs.get(s.id);if(!cfg||cfg.status!=='running')throw new Error('Game is not running');await command(s.id,'play_guard');
   const pos=await command(s.id,'get_position',{});if(pos.ply===0)throw new Error('Draw offer is not available at the start of a game');
   if(cfg.manual==='both'){cfg.drawOffered=true;return false;}
   // The reference keeps playing after an engine-side draw offer, even in a tablebase loss.
   return false;
  });
  tool('accept_draw',z.object(sid).strict(),async a=>{
   const s=select(a.sessionId),cfg=playConfigs.get(s.id);if(!cfg||cfg.status!=='running'||!cfg.drawOffered)throw new Error('No draw offer is available');
   await command(s.id,'draw_play');await waitPlaying(s.id,false);cfg.status='over';cfg.drawOffered=false;if(cfg.scope)await analysis.closePlayScope(cfg.scope);return {ok:true};
  });
  tool('play_moves',z.object({...sid,moves:z.array(z.string()).max(1000),mode:z.literal('sameWindow').default('sameWindow')}).strict(),async a=>{
   const s=select(a.sessionId);await command(s.id,'guard',{operation:'play_moves'});if(kibitzers.isRunning(s.id))throw new Error('Stop kibitzers before starting a game');
   let cfg=playConfigs.get(s.id);if(!cfg){const e=defaultEngine()||lib.settings.engines[0]?.id;if(!e)throw new Error('No default engine');cfg=makePlayConfig(lib,{white:'manual',black:{engine:e,useBook:false,resigns:false},timeSeconds:0,moveTimeSeconds:1},Boolean(native));cfg.scope=crypto.randomUUID();}
   if(cfg.status==='running')throw new Error('Stop the game first');const before=s.bridgeId,changesSource=Boolean(s.gameUri);const dealt=await command(s.id,'deal_line',{moves:a.moves});if(changesSource)await waitForBridge(s.id,before);
   if(cfg.manual==='white'||cfg.manual==='black')setManualSide(cfg,dealt.turn);cfg.status=dealt.status==='ongoing'?'configured':'over';playConfigs.set(s.id,cfg);const current=sessions.get(s.id);if(current){current.mode='play';current.gameUri=null;}
   if(dealt.status!=='ongoing')return {ok:true,gameOver:true};
   await command(s.id,'start_play',{config:cfg,resume:false});try{await waitPlaying(s.id,true);}catch(e){try{await command(s.id,'stop_play');}catch{}throw e;}cfg.status='running';cfg.started=true;return {ok:true};
  });
  tool('update_player',z.object({...sid,side:z.enum(['w','b']),engine:z.string().optional(),params:z.record(z.string(),z.string()).optional()}).strict(),async a=>{
   const s=select(a.sessionId),cfg=playConfigs.get(s.id);if(!cfg||!['paused','over'].includes(cfg.status))throw new Error('Game must be paused or over');await command(s.id,'guard',{operation:'update_player'});
   if(cfg.manual==='both'||(cfg.manual==='white'&&a.side==='w')||(cfg.manual==='black'&&a.side==='b'))throw new Error('The manual player cannot be replaced in this test');
   const oldSide=(a.side==='w'?cfg.whiteEngine:cfg.blackEngine)??{engineId:cfg.engineId,level:cfg.level,elo:cfg.elo};const current=lib.settings.engines.find(e=>e.id===oldSide.engineId);if(!current)throw new Error('Unknown engine');
   const changingEngine=Boolean(a.engine&&a.engine!==current.id&&a.engine!==current.name);
   const params:Record<string,string>=changingEngine?{}:{'Skill Level':String(oldSide.level),...(oldSide.elo!==undefined?{UCI_Elo:String(oldSide.elo)}:{})};Object.assign(params,a.params??{});
   if(params.UCI_LimitStrength==='false')delete params.UCI_Elo;
   const candidate={engine:a.engine??current.id,params,useBook:changingEngine?false:(oldSide as {useBook?:boolean}).useBook??false,book:changingEngine?undefined:(oldSide as {book?:string}).book,useTablebases:changingEngine?false:(oldSide as {useTablebases?:boolean}).useTablebases??false,resigns:changingEngine?false:(oldSide as {resigns?:boolean}).resigns??false};const temp=makePlayConfig(lib,{white:a.side==='w'?candidate:'manual',black:a.side==='b'?candidate:'manual',timeSeconds:0,moveTimeSeconds:1},Boolean(native));const next=a.side==='w'?temp.whiteEngine:temp.blackEngine;
   if(!next)throw new Error('Engine configuration unavailable');if(a.side==='w')cfg.whiteEngine=next;else cfg.blackEngine=next;
   if(cfg.manual!=='none'){cfg.engineId=next.engineId;cfg.level=next.level;cfg.elo=next.elo;}return {keptTags:[]};
  });
  tool('new_game',z.object(sid).strict(),async a=>{
   const s=select(a.sessionId);const before=s.bridgeId;const changesSource=Boolean(s.gameUri);const cfg=playConfigs.get(s.id)??(s.mode==='play'?defaultPlayConfig(s.id):undefined);if(s.mode==='play'&&cfg?.status==='running')throw new Error('Stop the game first');if(s.mode==='play'&&cfg?.randomColor)setManualSide(cfg,Math.random()<0.5?'white':'black');s.mode==='play'&&cfg?await command(s.id,'deal_play',{fen:cfg.startFen,moves:cfg.startMoves,headers:playHeader(cfg)}):await command(s.id,'new_game',{});if(cfg){cfg.status='configured';cfg.started=false;cfg.drawOffered=false;}if(changesSource)await waitForBridge(s.id,before);const current=sessions.get(s.id);if(current)current.gameUri=null;if(kibitzers.isRunning(s.id))await start(s);if(s.mode==='play'&&cfg&&(cfg.manual==='white'||cfg.manual==='black'))return {playing:cfg.manual==='white'?'w':'b'};return {success:true};
  });
  tool('set_fen',z.object({...sid,fen:z.string()}).strict(),async a=>{
   const s=select(a.sessionId);if(!validFenSyntax(a.fen))throw new Error('Invalid FEN');const board=a.fen.split(' ')[0],ranks=board.split('/');
   if((board.match(/K/g)??[]).length!==1||(board.match(/k/g)??[]).length!==1||/[pP]/.test(ranks[0]+ranks[7]))throw new Error('Illegal FEN position');
   const pos=Position.fromFen(a.fen);if(pos.isAttacked(pos.kingSq[pos.turn^1],pos.turn))throw new Error('Side not to move is in check');const currentPosition=await command(s.id,'get_position',{});if(currentPosition.mainlineLength===0&&currentPosition.fen===pos.fen())throw unavailable(s,'set_fen',currentPosition.isGameOver);
   const before=s.bridgeId;const changesSource=Boolean(s.gameUri);const result=await command(s.id,'set_fen',a);if(changesSource)await waitForBridge(s.id,before);const cfg=playConfigs.get(s.id);if(cfg){cfg.status='configured';cfg.started=false;cfg.drawOffered=false;}const current=sessions.get(s.id);if(current)current.gameUri=null;if(kibitzers.isRunning(s.id))await start(s);return result;
  });
  tool('open_game',z.object({...sid,uri:z.string(),reveal:z.boolean().default(true)}).strict(),async a=>{
   const s=select(a.sessionId);await command(s.id,'guard',{operation:'open_game'});
   let sourceUri:string|undefined;
   let pgn:string,source:{dbId:string;gameId:number}|null=null;
   const m=/^db:\/\/([^/]+)\/([1-9]\d*)$/.exec(a.uri);
   if(m){const gameId=Number(m[2]);if(!Number.isSafeInteger(gameId))throw new Error('Invalid game ID');
    if(!catalogue.entries.has(m[1])&&!lib.entries.some(e=>e.id===m[1]))throw new Error('open_game did not apply. Call get_position to see the current state.');
    pgn=readDb(m[1],db=>{const g=db.getGame(gameId);if(!g)throw new Error('Game not found');const game=decodeGame(g.tokens,g.comments,g.fen??START_FEN);game.headers={...game.headers,...g.headers};return writeGame(game,{maxLine:0});});source={dbId:m[1],gameId};
    if(catalogue.entries.has(m[1])) {
     sourceUri=a.uri;
     if(!workingDbId)workingDbId=lib.create('MCP Arbeitskopien').id;
     const local=lib.handle(workingDbId).db;
     const copied=readDb(m[1],db=>{const g=db.getGame(gameId);if(!g)throw new Error('Game not found');return {headers:g.headers,tokens:g.tokens,comments:g.comments,fen:g.fen,flags:g.row.flags&0xff,plies:g.row.plies};});
     const copyId=local.insertGame(copied);lib.markChanged(workingDbId);source={dbId:workingDbId,gameId:copyId};
    }
   }else{
    let file:string;try{const u=new URL(a.uri);if(u.protocol!=='file:'||u.host)throw new Error();file=fs.realpathSync(fileURLToPath(u));}catch{throw new Error('Invalid game URI');}
    if((!native&&!file.startsWith(home+path.sep))||!fs.statSync(file).isFile()||!file.toLowerCase().endsWith('.pgn'))throw new Error('Game file outside isolated home or unsupported');
    if(fs.statSync(file).size>4*1024*1024)throw new Error('PGN file too large');pgn=fs.readFileSync(file,'utf8');const parsed=parseGames(pgn);if(parsed.length!==1||parsed[0].error)throw new Error('File must contain one valid game');
   }
   const before=s.bridgeId,changesSource=(source?a.uri:null)!==s.gameUri;const result=await command(s.id,'open_game',{pgn,source});
   if(native&&typeof result.openedTabId==='string'){
    const deadline=Date.now()+8000;
    while(Date.now()<deadline){const opened=valid().find(x=>x.id.endsWith(':'+result.openedTabId));if(opened){
     if(source&&opened.gameUri!==`db://${source.dbId}/${source.gameId}`)throw new Error('New board registered with an unexpected game');
     return {success:true,sessionId:opened.id,gameUri:opened.gameUri,preservedUnsaved:true};
    }await new Promise(r=>setTimeout(r,50));}
    throw new Error('New board has not registered; the previous unsaved board remains open');
   }
   if(changesSource)await waitForBridge(s.id,before);const current=sessions.get(s.id);if(current){current.dbId=source?.dbId??null;current.gameUri=source?`db://${source.dbId}/${source.gameId}`:null;}if(source)selectedDbs.set(s.id,source.dbId);else selectedDbs.delete(s.id);nextSearchVersion(s.id);searchFilters.delete(s.id);if(kibitzers.isRunning(s.id))await start(s);return sourceUri?{...result,sourceUri,uri:`db://${source!.dbId}/${source!.gameId}`,workingCopy:true}:true;
  });
  tool('import_file',z.object({...sid,uri:z.string(),dbId:z.string().optional(),botOriginalId:z.number().int().positive().optional(),newDatabase:z.object({path:z.string(),title:z.string().min(1)}).strict().optional()}).strict(),async a=>{
   const newCopy = native && a.newDatabase && (a.sessionId===undefined || a.sessionId.startsWith('bot:'));
   if(newCopy || a.sessionId?.startsWith('bot:')||a.botOriginalId!==undefined){
    const fromDatabase=a.botOriginalId!==undefined;
    const board=a.sessionId?.startsWith('bot:')?bots.position(a.sessionId,true):null;
    if(newCopy){
     if(a.dbId||fromDatabase||(!a.sessionId&&(valid().length||bots.list().length)))
      throw new Error('Das Brettfenster oder das Ziel hat sich geändert. Bitte erneut prüfen.');
    }else if(!a.dbId||a.newDatabase||(fromDatabase&&(a.sessionId!==undefined||bots.list().length>0)))
     throw new Error('Nur eine abgeschlossene Botpartie kann als Kopie in eine ausgewählte Datenbank importiert werden.');
    if(!native?.saveBotAnalysis||(a.sessionId!==undefined&&(!board?.isGameOver||!board.ply)))
     throw new Error('Nur eine abgeschlossene Botpartie kann als Kopie importiert werden.');
    if(a.dbId)guardNativeTarget(a.dbId);
    const uri=new URL(a.uri);
    if(uri.protocol!=='file:'||uri.host)throw new Error('Ungültiger lokaler PGN-Pfad.');
    const file=fs.realpathSync(fileURLToPath(uri));
    const stat=fs.statSync(file);
    if(!stat.isFile()||stat.size>8*1024*1024||!file.startsWith(home+path.sep)||!/\.pgn$/i.test(file))
     throw new Error('Bitte eine lokale PGN-Datei mit genau einer Partie auswählen.');
    const pgn=fs.readFileSync(file,'utf8');
    const games=parseGames(pgn);
    if(games.length!==1||games[0].error)throw new Error('Die PGN muss genau eine gültige Partie enthalten.');
    const game=games[0].game;
    const moves=game.mainline();
    const identity=['White','Black','Result','Date'] as const;
    if(!moves.length||((!newCopy||board)&&!game.isStandardStart)|| (board && (moves.length!==board.ply||
       moves.some((move,i)=>move.san!==board.moves[i].san)||moves.at(-1)?.fen!==board.fen||
       identity.some(k=>game.headers[k]!==board.gameInfo.standard[k]))))
     throw new Error('Der Entwurf passt nicht zur abgeschlossenen Botpartie.');
    if(newCopy){
     const {path:dir,title}=a.newDatabase;
     if(safeFileName(title)!==title||title.startsWith('.')||
        lib.entries.some(e=>e.name.normalize('NFC').toLowerCase()===title.normalize('NFC').toLowerCase()))
      throw new Error('Datenbankname ungültig oder bereits vergeben.');
     const made=createIsolatedDatabase(dir,title);
     try{
      const saved=native.saveBotAnalysis(made.entry.id,pgn);
      return {status:'complete',added:1,skipped:0,uri:saved.uri};
     }catch(error){
      lib.remove(made.entry.id,true);
      if(made.created)fs.rmdirSync(made.dir);
      throw error;
     }
    }
    const saved=native.saveBotAnalysis(a.dbId,pgn,a.botOriginalId);
    return {status:'complete',added:saved.result==='added'?1:0,skipped:0,existing:saved.result==='existing',uri:saved.uri};
   }
   const s=select(a.sessionId);await command(s.id,'guard',{operation:'import'});if(Boolean(a.dbId)===Boolean(a.newDatabase))throw new Error('Pass exactly one of dbId or newDatabase.');
   let file:string;try{const u=new URL(a.uri);if(u.protocol!=='file:'||u.host)throw new Error();file=fs.realpathSync(fileURLToPath(u));}catch{throw new Error('Invalid local file URI');}
   if((!native&&!file.startsWith(home+path.sep))||!fs.statSync(file).isFile())throw new Error('Import file unavailable');
   if(!/\.(?:pgn|cbh|cbv|hce|kbdb|skdb|si4|si5|zip|7z)$/i.test(file))throw new Error('Unsupported import format in the isolated test');
   const stem=path.basename(file,path.extname(file)).toLowerCase();let totalSize=0;for(const name of fs.readdirSync(path.dirname(file))){if(!name.toLowerCase().startsWith(stem+'.'))continue;const candidate=fs.realpathSync(path.join(path.dirname(file),name));if(!native&&!candidate.startsWith(home+path.sep))throw new Error('Companion file outside isolated home');const st=fs.statSync(candidate);if(st.isFile())totalSize+=st.size;}if(totalSize>64*1024*1024)throw new Error('Import files exceed isolated test limit');
   if(/\.(?:zip|7z)$/i.test(file)){
    const members=await listArchive(file);if(!members.length||members.length>1000)throw new Error('Archive member count outside isolated test limit');
    let expanded=0;for(const m of members){const normalized=m.name.replace(/\\/g,'/'),parts=normalized.split('/');if(normalized.startsWith('-')||normalized.startsWith('/')||/^[A-Za-z]:/.test(normalized)||parts.some(x=>x==='..')||/[\x00-\x1f]/.test(normalized)||!Number.isSafeInteger(m.size)||m.size<0||(/\.(?:pgn|si4|si5|sn4|sn5|sg4|sg5)$/i.test(normalized)&&m.size===0))throw new Error('Unsafe archive member');expanded+=m.size;if(!Number.isSafeInteger(expanded))throw new Error('Archive exceeds isolated test expansion limit');}
    if(expanded>64*1024*1024)throw new Error('Archive exceeds isolated test expansion limit');
   }
   const nativeFile=/\.(?:kbdb|skdb)$/i.test(file);
   if(a.newDatabase||nativeFile){
    const spec=a.newDatabase;
    const existingId=spec?null:(a.dbId??s.dbId);
    if(spec)validateNewLocation(spec.path);
    else {
     if(!existingId||catalogue.entries.has(existingId)||(!native&&!databaseFile(existingId).startsWith(home+path.sep)))throw new Error('Choose an isolated target database');
     guardNativeTarget(existingId);if(databaseFile(existingId)===file)throw new Error('Source and target must differ');
     await waitForBackgroundIndex(()=>lib.busy(existingId),{timeoutMs:15000});
     await command(s.id,'guard',{operation:'import'});
    }
    const stageDir=fs.mkdtempSync(path.join(home,'.mcp-import-'));const stage:StagedImport={status:'running',dbId:null,added:0,skipped:0,error:null,abort:new AbortController()};
    importJobs.delete(s.id);stagedImports.set(s.id,stage);
    void (async()=>{let stageDb:GameDatabase|null=null;let made:ReturnType<typeof createIsolatedDatabase>|null=null;
     try{
      const stageFile=path.join(stageDir,'staging.kbdb');stageDb=new GameDatabase(stageFile,{create:true});
      const progress=nativeFile?importNativeDatabase(file,stageDb,stage.abort.signal):await importAny(file,stageDb,path.join(stageDir,'staging'),{skipIndex:true,signal:stage.abort.signal});
      if(progress.phase!=='done'||progress.games<1||progress.errors>0||stage.abort.signal.aborted)throw new Error('Import failed or contained no valid games');
      const games=Array.from(stageDb.allIds()).map(id=>{const g=stageDb!.getGame(id);if(!g)throw new Error('Staged game missing');return {headers:g.headers,tokens:g.tokens,comments:g.comments,fen:g.fen,flags:g.row.flags,plies:g.row.plies};});
      stageDb.close();stageDb=null;
      if(spec)made=createIsolatedDatabase(spec.path,spec.title);
      const targetId=made?.entry.id??existingId!;
      if(lib.busy(targetId))throw new Error('Target database is busy');
      databaseFile(targetId);guardNativeTarget(targetId);
      const dst=lib.handle(targetId).db;dst.db.exec('BEGIN');
      try{for(const g of games)dst.insertGame(g);dst.db.exec('COMMIT');}catch(e){dst.rollback();throw e;}
      lib.markChanged(targetId);invalidateViews(targetId);stage.dbId=targetId;stage.added=games.length;stage.skipped=progress.skipped;stage.status='done';
     }catch(e){if(made){try{lib.remove(made.entry.id,true);}catch{}if(made.created){try{fs.rmdirSync(made.dir);}catch{}}}stage.status='error';stage.error=(e as Error).message;}
     finally{try{stageDb?.close();}catch{}try{fs.rmSync(stageDir,{recursive:true,force:true});}catch{}}
    })();
    return {status:'started'};
   }
   const target=a.dbId??s.dbId;if(!target)throw new Error('No target database selected');guardNativeTarget(target);const targetFile=fs.realpathSync(lib.find(target).file);if(!native&&!targetFile.startsWith(home+path.sep))throw new Error('Target outside isolated home');
   const deadline=Date.now()+15000;
   for(;;){await waitForBackgroundIndex(()=>lib.busy(target),{timeoutMs:Math.max(0,deadline-Date.now())});await command(s.id,'guard',{operation:'import'});if(!lib.busy(target))break;if(Date.now()>=deadline)throw new Error('Target database index is still running');}
   stagedImports.delete(s.id);const job=lib.importInto(target,file);importJobs.set(s.id,job.id);return {status:'started',dbId:target,jobId:job.id};
  });
  tool('copy_games',z.object({...sid,dbId:z.string(),uris:z.array(z.string()).max(1000)}).strict(),async a=>{
   const s=select(a.sessionId);await command(s.id,'guard',{operation:'copy'});if(s.mode!=='library')throw new Error('copy_games works only in library mode');
   if(!s.dbId)throw new Error('No source database selected');if(a.dbId===s.dbId)throw new Error('Source and target must differ');
   guardNativeTarget(a.dbId);const targetFile=fs.realpathSync(lib.find(a.dbId).file);if(!native&&!targetFile.startsWith(home+path.sep))throw new Error('Target outside isolated home');
   const ids=a.uris.map((uri:string)=>{const m=/^db:\/\/([^/]+)\/([1-9]\d*)$/.exec(uri);if(!m||m[1]!==s.dbId)throw new Error('Invalid source game URI');const n=Number(m[2]);if(!Number.isSafeInteger(n))throw new Error('Invalid game ID');return n;});
   const games=readDb(s.dbId,db=>ids.map((id:number)=>{const g=db.getGame(id);if(!g)throw new Error('Source game not found');return {headers:g.headers,tokens:g.tokens,comments:g.comments,fen:g.fen,flags:g.row.flags&0xff,plies:g.row.plies};}));
   const dst=lib.handle(a.dbId).db;const copied:number[]=[];dst.db.exec('BEGIN');try{for(const g of games)copied.push(dst.insertGame(g));dst.db.exec('COMMIT');}catch(e){dst.rollback();throw e;}
   if(copied.length){lib.markChanged(a.dbId);invalidateViews(a.dbId);}return {copied:copied.length,uris:copied.map(id=>`db://${a.dbId}/${id}`)};
  });
  async function searchInWorker(id:string,args:SearchArgs){const file=databaseFile(id);return runSearchWorker(file,args);}
  async function verifySearchSession(s:Session,id:string){const current=select(s.id);if(current.dbId!==id||current.mode!=='library')throw new Error('Database or mode changed during search');await command(s.id,'guard',{operation:'search_games'});}
  tool('search_games',z.object({...sid,player:z.string().optional(),color:z.enum(['white','black','any']).optional(),opponent:z.string().optional(),event:z.string().optional(),site:z.string().optional(),dateFrom:z.string().optional(),dateTo:z.string().optional(),eco:z.string().optional(),result:z.enum(['1-0','0-1','1/2-1/2','win','loss','draw']).optional(),minElo:z.number().int().optional(),maxElo:z.number().int().optional(),playerMinElo:z.number().int().optional(),playerMaxElo:z.number().int().optional(),opponentMinElo:z.number().int().optional(),opponentMaxElo:z.number().int().optional(),fen:z.string().optional(),moves:z.array(z.string()).optional(),sort:z.enum(['date','elo','moves']).optional(),sortDirection:z.enum(['asc','desc']).optional(),filterSet:z.record(z.string(),z.unknown()).optional(),savedFilter:z.string().optional(),limit:z.number().int().min(1).max(100).optional()}).strict(),async a=>{
   const s=select(a.sessionId);await command(s.id,'guard',{operation:'search_games'});if(s.mode!=='library')throw new Error('search_games works only in library mode');if(!s.dbId)throw new Error('No database selected');const id=s.dbId;
   let effective=a;let activeFilterName:string|null=null;
   if(a.savedFilter!==undefined){
    if(Object.entries(a).some(([k,v])=>v!==undefined&&!['sessionId','savedFilter','limit'].includes(k)))throw new Error('savedFilter cannot be combined with search fields');
    const ui=(lib.settings.ui??{}) as Record<string,unknown>,saved=Array.isArray(ui.mcpSavedFilters)?ui.mcpSavedFilters:[];
    const selected=saved.find(x=>x&&typeof x==='object'&&(x as {name?:unknown}).name===a.savedFilter);if(!selected)throw new Error('Saved filter not found');
    effective={...a,savedFilter:undefined,filterSet:selected as Record<string,unknown>};activeFilterName=a.savedFilter;
   }
   const version=nextSearchVersion(s.id);const f=await searchInWorker(id,effective);await verifySearchSession(s,id);if(searchVersions.get(s.id)!==version)throw new Error('Search superseded by a newer request');searchFilters.set(s.id,{dbId:id,...f,args:effective,activeFilterName});
   const rows=readDb(id,db=>gameRows(db,id,f.ids.slice(0,a.limit??20)));return {total:f.ids.length,rows,...(f.requestedPlayer&&!f.ids.length?{hint:'Names match exactly. Call search_players to find the spelling in this database.'}:{})};
  });
  tool('get_games',z.object({...sid,offset:z.number().int().min(0).optional(),limit:z.number().int().min(1).max(100).optional()}).strict(),async a=>{
   const s=select(a.sessionId);await command(s.id,'guard',{operation:'get_games'});if(s.mode!=='library')throw new Error('get_games works only in library mode');
   if(!s.dbId)throw new Error('No database selected');if(!native&&s.viewKey&&!selectedDbs.has(s.id))throw new Error('Existing Ruru database view is not yet supported');
   const id=s.dbId,offset=a.offset??0,limit=a.limit??20;
   const f=searchFilters.get(s.id);if(f&&f.dbId===id){const version=searchVersions.get(s.id);const refreshed=await searchInWorker(id,f.args);await verifySearchSession(s,id);if(searchVersions.get(s.id)!==version||searchFilters.get(s.id)!==f)throw new Error('Filter changed during paging');searchFilters.set(s.id,{dbId:id,...refreshed,args:f.args,activeFilterName:f.activeFilterName});return {total:refreshed.ids.length,rows:readDb(id,db=>gameRows(db,id,refreshed.ids.slice(offset,offset+limit)))};}
   const view=native&&s.viewKey&&!selectedDbs.has(s.id)?native.view(id,s.viewKey,offset,limit):undefined;
   if(view)return {total:view.total,rows:readDb(id,db=>gameRows(db,id,view.ids))};
   return readDb(id,db=>{const total=(db.db.prepare('SELECT count(*) AS n FROM games WHERE (flags & 256)=0').get() as {n:number}).n;
    const ids=db.db.prepare('SELECT id FROM games WHERE (flags & 256)=0 ORDER BY id LIMIT ? OFFSET ?').all(limit,offset).map(r=>Number(r.id));return {total,rows:gameRows(db,id,ids)};});
  });
  tool('search_players',z.object({...sid,prefix:z.string(),limit:z.number().int().optional(),side:z.enum(['white','black','both']).optional()}).strict(),async a=>{
   const s=select(a.sessionId);await command(s.id,'guard',{operation:'search'});if(!s.dbId)throw new Error('No database selected');
   const key=a.prefix.toLowerCase();if(!key)return {rows:[]};const limit=Math.max(1,Math.min(100,a.limit??10));
   const side=a.side==='white'?'g.white = p.id':a.side==='black'?'g.black = p.id':'(g.white = p.id OR g.black = p.id)';
   return readDb(s.dbId,db=>{db.db.function('mcp_lower',(value)=>String(value??'').toLowerCase());return {rows:db.db.prepare(`SELECT p.name AS name, count(g.id) AS count FROM players p JOIN games g ON ${side} WHERE p.id > 0 AND (g.flags & 256)=0 AND instr(mcp_lower(p.name),?) > 0 GROUP BY p.id ORDER BY count DESC,p.id DESC LIMIT ?`).all(key,limit)};});
  });
  tool('search_tournaments',z.object({...sid,query:z.string(),limit:z.number().int().optional()}).strict(),async a=>{
   const s=select(a.sessionId);await command(s.id,'guard',{operation:'search'});if(!s.dbId)throw new Error('No database selected');
   const key=a.query.toLowerCase();if(!key)return {rows:[]};const limit=Math.max(1,Math.min(100,a.limit??10));
   return readDb(s.dbId,db=>{db.db.function('mcp_lower',(value)=>String(value??'').toLowerCase());const rows=db.db.prepare(`SELECT e.name AS event, s.name AS site, count(g.id) AS count, min(g.date) AS dateMin, max(g.date) AS dateMax,
    (count(DISTINCT CASE WHEN g.white>0 THEN g.white END)+count(DISTINCT CASE WHEN g.black>0 THEN g.black END)+1)/2 AS players
    FROM events e JOIN games g ON g.event=e.id JOIN sites s ON s.id=g.site WHERE e.id>0 AND (g.flags & 256)=0 AND (instr(mcp_lower(e.name),?)>0 OR instr(mcp_lower(s.name),?)>0) GROUP BY e.id,s.id ORDER BY dateMax DESC,e.key,s.key LIMIT ?`).all(key,key,limit) as Array<{event:string;site:string;count:number;dateMin:number;dateMax:number;players:number}>;
    return {rows:rows.map(r=>({...r,name:r.event,ref:{event:r.event,site:r.site,date:r.dateMin}}))};});
  });
  tool('switch_database',z.object({...sid,dbId:z.string()}).strict(),async a=>{
   const s=select(a.sessionId);await command(s.id,'guard',{operation:'switch_database'});databaseFile(a.dbId);
   const version=nextSearchVersion(s.id);const previous=searchFilters.get(s.id);
   // The library filter and sort belong to the window, not the database. Reapply
   // them against the new database so no old game IDs can leak into paging.
   const refreshed=previous?await searchInWorker(a.dbId,previous.args):undefined;
   await command(s.id,'guard',{operation:'switch_database'});
   if(searchVersions.get(s.id)!==version)throw new Error('Database switch superseded by a newer request');
   const current=select(s.id);selectedDbs.set(s.id,a.dbId);current.dbId=a.dbId;current.viewKey=null;
   if(previous&&refreshed)searchFilters.set(s.id,{dbId:a.dbId,...refreshed,args:previous.args,activeFilterName:previous.activeFilterName});
   else searchFilters.delete(s.id);
   return {success:true};
  });
  tool('get_filter',z.object(sid).strict(),a=>{const s=select(a.sessionId);const f=searchFilters.get(s.id);if(f&&!f.exportable)throw new Error('Export of this filter is not yet supported');if(!f&&s.viewKey&&!selectedDbs.has(s.id)){if(!native)throw new Error('Existing Ruru database view is not yet supported');const view=s.dbId?native.view(s.dbId,s.viewKey,0,0):undefined;return {filterSet:view?.filterSet??null,activeFilterName:null};}return {filterSet:f?.filterSet??null,activeFilterName:f?.activeFilterName??null};});
  tool('list_sessions',z.object({}),()=>{const botList=bots.list().map(bot=>({...bot,canImportCopy:bot.finished&&Boolean(native?.saveBotAnalysis)}));const list=valid();const focused=botList.length?undefined:list.find(s=>s.active)??(list.length===1?list[0]:undefined);return [...botList,...list.map(s=>({id:s.id,gameMode:s.playing?'play':s.mode,white:s.white,black:s.black,event:s.event==='?'?null:s.event,gameUri:s.gameUri,dbId:s.dbId,...(native?{active:s.id===focused?.id,databaseName:dbTitle(s.dbId)}:{}),busy:lib.jobs.get(importJobs.get(s.id)??'')?.status==='running'||stagedImports.get(s.id)?.status==='running'?'import':s.busy,lastImport:(()=>{const staged=stagedImports.get(s.id);if(staged)return staged.status==='running'?null:{status:staged.status==='done'?'complete':staged.status,dbId:staged.dbId,added:staged.added,skipped:staged.skipped,...(staged.error?{error:staged.error}:{})};const j=lib.jobs.get(importJobs.get(s.id)??'');return j&&j.status!=='running'?{status:j.status==='done'?'complete':j.status,dbId:j.dbId,added:j.progress.games,skipped:j.progress.skipped??0,...(j.error?{error:j.error}:{})}:null;})() }))];});
  tool('validate_fen',z.object({...sid,fen:z.string()}).strict(),a=>{select(a.sessionId);return validFenSyntax(a.fen);});
  tool('valid_moves',z.object({...sid,square:z.string()}).strict(),a=>{
   const bot=bots.position(a.sessionId,false);
   if(bot)return bot.isGameOver ? [] : legalMovesFrom(Position.fromFen(bot.fen), a.square);
   return command(select(a.sessionId).id,'valid_moves',a);
  });
  tool('get_game_segment',z.object({...sid,fromMove:z.number().int().min(1),toMove:z.number().int().min(1),unit:z.enum(['fullmove','halfmove']).optional(),analysis:z.boolean().optional()}).strict(),async a=>{
   const pos=bots.position(a.sessionId,true)??await command(select(a.sessionId).id,'get_position',{allMoves:true,includePgn:true});
   return getGameSegment(pos,a);
  });
  tool('get_position',z.object({...sid,allMoves:z.boolean().optional(),includePgn:z.boolean().optional(),includeVariations:z.boolean().optional()}).strict(),async a=>{
   const bot=bots.position(a.sessionId,Boolean(a.includePgn));
   if(bot)return {...bot,board:formatBoard(bot.fen)};
   if(a.sessionId?.startsWith('bot:'))throw new Error('Das Botbrett ist nicht mehr geöffnet.');
   const s=select(a.sessionId),pos=await command(s.id,'get_position',a),cfg=playConfigs.get(s.id);
   const board=formatBoard(pos.fen);
   const players={w:s.mode==='play'&&cfg?.whiteEngine?'engine':'manual',b:s.mode==='play'&&(cfg?.blackEngine||(!cfg&&Boolean(defaultEngine()||lib.settings.engines.length)))?'engine':'manual'};
   return {...pos,board,players,...(native?{sessionId:s.id,dbId:s.dbId,databaseName:dbTitle(s.dbId),gameUri:s.gameUri}: {})};
  });
  tool('go_to_move',z.object({...sid,pathKey:z.string()}).strict(),async a=>{const s=select(a.sessionId);let r;try{r=await command(s.id,'go_to_move',a);}catch(error){if(['Invalid pathKey','Unknown pathKey'].includes((error as Error).message))throw new Error(`No move with pathKey ${JSON.stringify(a.pathKey)}. Call get_position for current keys.`);throw error;}if(kibitzers.isRunning(s.id))await start(s);return r;});
  for(const name of ['previous_move','next_move','go_to_start','go_to_end'] as const){
   tool(name,z.object(sid).strict(),async a=>{const s=select(a.sessionId);let r;try{r=await command(s.id,name,{});}catch(error){if(['Already at beginning','Already at end','At beginning of game','At end of game'].includes((error as Error).message)){const pos=await command(s.id,'get_position',{});throw unavailable(s,name,pos.isGameOver);}throw error;}if(kibitzers.isRunning(s.id))await start(s);return r;});
  }
  tool('set_mode',z.object({...sid,mode:z.enum(['library','annotation','play'])}).strict(),async a=>{const s=select(a.sessionId);await command(s.id,'guard',{operation:'set_mode'});s.mode=a.mode;return true;});
  tool('set_comment',z.object({...sid,pathKey:z.string(),comment:z.string()}).strict(),a=>{const s=select(a.sessionId);if(s.mode!=='annotation')throw new Error('Annotation mode required');return command(s.id,'set_comment',a);});
  tool('make_move',z.object({...sid,san:z.string().optional(),from:z.string().optional(),to:z.string().optional(),promotion:z.string().optional(),variationMode:z.enum(['overwrite','variation']).optional()}).strict(),async a=>{
   const s=select(a.sessionId);if((a.san&& (a.from||a.to||a.promotion)) || (!a.san&&(!a.from||!a.to)))throw new Error('Provide either SAN or from/to');
   if(!a.san&&(!/^[a-h][1-8]$/.test(a.from)||!/^[a-h][1-8]$/.test(a.to)||(a.promotion&&!/^[qrbn]$/.test(a.promotion))))throw new Error('make_move did not apply. Call get_position to see the current state.');
   if(s.mode==='play'){const cfg=playConfigs.get(s.id);if(cfg?.status!=='running')throw new Error('Game is not running');await command(s.id,'play_move',a);return true;}
   if(s.mode==='library'){const before=s.bridgeId,changesSource=Boolean(s.gameUri);await command(s.id,'library_move',a);if(changesSource)await waitForBridge(s.id,before);const current=sessions.get(s.id);if(current)current.gameUri=null;}else if(s.mode==='annotation')await command(s.id,'make_move',a);else throw new Error('Annotation mode required');if(kibitzers.isRunning(s.id))await start(s);return true;
  });
  const boardSquare=z.string().regex(/^[a-h][1-8]$/);
  const color=z.enum(['green','yellow','red','orange','blue','cyan']).optional();
  tool('set_board_markup',z.object({...sid,pathKey:z.string(),
    arrows:z.array(z.object({from:boardSquare,to:boardSquare,color}).strict()).max(256).optional(),
    squares:z.array(z.object({square:boardSquare,color}).strict()).max(64).optional()
  }).strict(),a=>{
   const s=select(a.sessionId);
   if(s.mode!=='annotation')throw new Error('Annotation mode required');
   return command(s.id,'set_board_markup',a);
  });
  tool('set_nags',z.object({...sid,pathKey:z.string(),nags:z.array(z.number().int().min(0).max(255))}).strict(),a=>{const s=select(a.sessionId);if(s.mode!=='annotation')throw new Error('Annotation mode required');return command(s.id,'set_nags',a);});
  for(const name of ['delete_node','promote_variation','demote_variation','promote_transposition'] as const){
   tool(name,z.object({...sid,pathKey:z.string()}).strict(),a=>{const s=select(a.sessionId);if(s.mode!=='annotation')throw new Error('Annotation mode required');return command(s.id,name,a);});
  }
  tool('save_game',z.object({...sid,dbId:z.string().optional()}).strict(),async a=>{
   const s=select(a.sessionId);if(!a.dbId){const result=await command(s.id,'save_game',a);const match=/^db:\/\/([^/]+)\//.exec(result.uri??'');return match?{...result,dbId:match[1]}:result;}
   const registered=catalogue.entries.get(a.dbId);
   if(registered){
    if(!managedSave||registered.kind!=='mygames')throw new Error('External source databases only allow reading');
    await command(s.id,'guard',{operation:'save_game'});
    const saved=await command(s.id,'save_game',{includePgn:true});
    if(typeof saved.pgn!=='string')throw new Error('No saved working copy available');
    return managedRequest('save-copy',{dbId:a.dbId,pgn:saved.pgn});
   }
   guardNativeTarget(a.dbId);const target=fs.realpathSync(lib.find(a.dbId).file);if(!native&&!target.startsWith(home+path.sep))throw new Error('Target outside isolated home');
   const before=s.bridgeId,result=await command(s.id,'save_as',a);await waitForBridge(s.id,before);const current=sessions.get(s.id);if(current){current.dbId=a.dbId;current.gameUri=result.uri;}selectedDbs.set(s.id,a.dbId);nextSearchVersion(s.id);searchFilters.delete(s.id);return {...result,dbId:a.dbId};
  });
  tool('list_kibitzers',z.object(sid).strict(),a=>kibitzers.list(select(a.sessionId).id));
  tool('start_kibitzer',z.object(sid).strict(),async a=>{const s=select(a.sessionId);if(!kibitzers.isRunning(s.id))await start(s);return {ok:true};});
  tool('stop_kibitzer',z.object(sid).strict(),async a=>{const s=select(a.sessionId);await kibitzers.stop(s.id);return {ok:true};});
  tool('get_analysis',z.object(sid).strict(),async a=>{const s=select(a.sessionId);await command(s.id,'guard',{operation:'analysis'});const pos=await command(s.id,'get_position',{});return kibitzers.analysisFor(s.id,pos.fen);});
  tool('add_kibitzer',z.object({...sid,engineKey:z.string()}).strict(),async a=>{const s=select(a.sessionId);await engineAction(s,fen=>kibitzers.add(s.id,a.engineKey,fen));return {ok:true};});
  tool('remove_kibitzer',z.object({...sid,engineKey:z.string()}).strict(),async a=>{const s=select(a.sessionId);await engineAction(s,()=>kibitzers.remove(s.id,a.engineKey));return {ok:true};});
  tool('set_kibitzer_role',z.object({...sid,engineKey:z.string(),role:z.enum(['primary'])}).strict(),async a=>{const s=select(a.sessionId);await engineAction(s,()=>kibitzers.role(s.id,a.engineKey));return {ok:true};});
  tool('set_kibitzer_enabled',z.object({...sid,engineKey:z.string(),enabled:z.boolean()}).strict(),async a=>{const s=select(a.sessionId);await engineAction(s,fen=>kibitzers.enabled(s.id,a.engineKey,a.enabled,fen));return {ok:true};});
  tool('reset_kibitzers',z.object(sid).strict(),async a=>{const s=select(a.sessionId);await engineAction(s,fen=>kibitzers.reset(s.id,fen));return {ok:true};});
  tool('set_kibitzer_options',z.object({...sid,side:z.enum(['kibitzer']).default('kibitzer'),engineKey:z.string().optional(),params:z.record(z.string(),z.string())}).strict(),async a=>{const s=select(a.sessionId);await engineAction(s,fen=>kibitzers.setOptions(s.id,a.engineKey,a.params,fen,()=>command(s.id,'guard',{operation:'analysis'})));return {ok:true};});
  tool('reset_kibitzer_options',z.object({...sid,engineKey:z.string().optional()}).strict(),async a=>{const s=select(a.sessionId);await engineAction(s,fen=>kibitzers.resetOptions(s.id,a.engineKey,fen));return {ok:true};});
  tool('save_kibitzer_options_as_default',z.object({...sid,engineKey:z.string().optional()}).strict(),async a=>{const s=select(a.sessionId);await engineAction(s,fen=>kibitzers.saveOptions(s.id,a.engineKey,fen));return {ok:true};});
  tool('set_search_moves',z.object({...sid,moves:z.array(z.string())}).strict(),async a=>{const s=select(a.sessionId);await engineAction(s,fen=>kibitzers.restrict(s.id,a.moves,fen));return {ok:true};});
  tool('restart_engine',z.object({...sid,side:z.enum(['w','b','kibitzer']),engineKey:z.string().optional()}).strict(),async a=>{const s=select(a.sessionId);if(a.side==='kibitzer'){await engineAction(s,fen=>kibitzers.restart(s.id,a.engineKey,fen));return {ok:true};}
   const cfg=playConfigs.get(s.id);if(!cfg||!cfg.scope)throw new Error('No configured play engine');const side=a.side==='w'?cfg.whiteEngine:cfg.blackEngine;if(!side)throw new Error('Selected side is not an engine');
   if(cfg.status==='running'){await command(s.id,'stop_play');await waitPlaying(s.id,false);cfg.status='paused';}else await command(s.id,'guard',{operation:'restart_engine'});
   await analysis.closePlayScope(cfg.scope);return {ok:true};});

  return server;
 }
 const handler=toNodeHandler(createMcpHandler(factory,{legacy:'stateless',maxRequestBodySize:256*1024}));
 let inflight=0;
 const http=createServer((req,res)=>{
  const match=req.method==='GET'&&req.headers.host===`127.0.0.1:${req.socket.localPort}`&&/^\/diagram\/([a-f0-9]{48})\.png$/.exec(req.url??'');
  if(match){const preview=previews.get(match[1]);if(!preview||preview.expires<=Date.now()){previews.delete(match[1]);res.writeHead(404);res.end();return;}res.writeHead(200,{'Content-Type':'image/png','Content-Length':preview.png.length,'Cache-Control':'no-store','X-Content-Type-Options':'nosniff','Cross-Origin-Resource-Policy':'cross-origin'});res.end(preview.png);return;}
  const authorization=req.headers.authorization??'';
  const expected=Buffer.from('Bearer '+token), actual=Buffer.from(authorization);
  if(req.url!=='/mcp'||req.headers.origin||req.headers.host!==`127.0.0.1:${req.socket.localPort}`){res.writeHead(403);res.end();return;}
  if(actual.length!==expected.length || !crypto.timingSafeEqual(actual,expected)){res.writeHead(401);res.end();return;}
  if(Number(req.headers['content-length']??0)>256*1024){res.writeHead(413);res.end();return;}
  if(inflight>=16){res.writeHead(429);res.end();return;}
  inflight++;res.once('close',()=>{inflight--;});void handler(req,res);
 });
 if(native)http.on('error',native.onError);
 http.listen(native?.port??Number(process.env.RURU_MCP_TEST_PORT??0),'127.0.0.1',()=>{if(native)native.onListening();else{const addr=http.address();if(addr&&typeof addr!=='string')console.log(`RURU_MCP_TEST_PORT=${addr.port}`);}});
 return Object.assign(()=>{if(managedSave)process.off('message',receiveFilterSnapshot);for(const x of stagedImports.values())x.abort.abort();for(const x of pending.values()){clearTimeout(x.timer);x.reject(new Error('MCP server stopped'));}pending.clear();lib.onJob=previousJob;analysis.onUpdate=previousUpdate;clearInterval(reap);previews.clear();http.close();http.closeAllConnections();kibitzers.closeAll();for(const cfg of playConfigs.values())if(cfg.scope)void analysis.closePlayScope(cfg.scope);if(!native)try{fs.unlinkSync(tokenFile);}catch{}},{filterSnapshot});
}
