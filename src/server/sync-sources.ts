import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { APP_DIR } from './paths.ts';
import { HttpError, type Library } from './library.ts';
import type { Router } from './http.ts';
import { parseGames, writeGame } from '../core/pgn.ts';
import { START_FEN } from '../core/chess.ts';
import { decodeGame } from '../core/codec.ts';
import { mergeLive } from '../core/live.ts';
import { gameFromPgn } from './api.ts';
import { gameUrl } from './mygames.ts';
import { SOURCE_KINDS, broadcastId, fetchSyncSource, type SyncConfig, type SyncKind, type Provider, type ProviderPage } from './sync-providers.ts';

type Result = {at?:number;added:number;updated:number;missing:number;error:string|null;cursor:number};
type Store = {sources:SyncConfig[];records:Record<string,Result>};
type Job = {key:string;controller:AbortController;progress:{games:number;written:number}};
const hash=(value:string)=>createHash('sha256').update(value).digest('hex');
export function syncConfig(input:unknown):SyncConfig {
  if(!input||typeof input!=='object')throw new HttpError(400,'Invalid sync source');
  const a=input as Record<string,unknown>;const kind=a.kind as SyncKind;
  if(!SOURCE_KINDS.includes(kind)||typeof a.targetDatabaseId!=='string'||!a.targetDatabaseId)throw new HttpError(400,'Invalid sync source or target database');
  let id=typeof a.id==='string'?a.id.trim():'';let firstIssue:number|undefined;let since:number|undefined;
  if(a.since!==undefined&&a.since!==''){if(typeof a.since!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(a.since))throw new HttpError(400,'Invalid start date');since=Date.parse(a.since+'T00:00:00Z');if(!Number.isFinite(since)||new Date(since).toISOString().slice(0,10)!==a.since)throw new HttpError(400,'Invalid start date');}
  const tier=a.tier===undefined||a.tier===''?0:Number(a.tier);if(![0,4,5].includes(tier))throw new HttpError(400,'Invalid broadcast tier');
  const allowed=['ultraBullet','bullet','blitz','rapid','classical','correspondence'];const timeControls=Array.isArray(a.timeControls)?a.timeControls.map(String):undefined;if(timeControls?.some(c=>!allowed.includes(c)))throw new HttpError(400,'Invalid time control');
  try {if(kind==='broadcast')id=id===''||id==='recent'?'recent':broadcastId(id);}catch{throw new HttpError(400,'Invalid Lichess broadcast ID or URL');}
  if(kind==='twic'){
    const issue=Number(id);if(id!==''&&id!=='latest'&&(!Number.isSafeInteger(issue)||issue<1||issue>99999))throw new HttpError(400,'Invalid TWIC issue');
    firstIssue=Number.isSafeInteger(issue)&&issue>0?issue:id==='latest'?-1:undefined;id='TWIC';
  }
  if((kind==='lichess'||kind==='chesscom')&&!/^[A-Za-z0-9][A-Za-z0-9_-]{1,29}$/.test(id))throw new HttpError(400,'Invalid online account');
  if(kind==='iccf'&&(!/^\d{1,15}$/.test(id)||typeof a.password!=='string'||!a.password||a.password.length>1024))throw new HttpError(400,'ICCF account ID and password required');
  const identity=kind==='broadcast'?id:id.toLowerCase();
  return {key:`${kind}:${identity}:${a.targetDatabaseId}`,kind,id,targetDatabaseId:a.targetDatabaseId,autoSync:a.autoSync===true,...(kind==='iccf'?{password:a.password as string}:{}),...(firstIssue===undefined?{}:{firstIssue}),...(since===undefined?{}:{since}),...(kind==='broadcast'?{tier}:{}),...(timeControls?.length?{timeControls}:{})};
}
const publicConfig=(source:SyncConfig)=>{const {password,...data}=source;return {...data,hasPassword:Boolean(password)};};
export function registerSyncSources(router:Router,lib:Library,opts:{file?:string;provider?:Provider;pollMs?:number}={}) {
  const file=opts.file??path.join(APP_DIR,'sync-sources.json');const provider=opts.provider??fetchSyncSource;
  let store:Store={sources:[],records:{}};try{const data=JSON.parse(fs.readFileSync(file,'utf8'));if(Array.isArray(data.sources)&&data.records)store=data;}catch{/* No source configured yet. */}
  const poll=opts.pollMs??15000;let active:Job|null=null;const queued=new Set<string>();
  function save(){const temp=file+'.'+randomUUID()+'.tmp';fs.mkdirSync(path.dirname(file),{recursive:true});try{fs.writeFileSync(temp,JSON.stringify(store),{mode:0o600});fs.renameSync(temp,file);}finally{fs.rmSync(temp,{force:true});}}
  function target(source:SyncConfig){const entry=lib.entries.find(e=>e.id===source.targetDatabaseId);if(!entry||entry.kind==='clipboard')return null;try{const resolved=fs.realpathSync(entry.file);const stat=fs.statSync(resolved);return stat.isFile()?{file:resolved,dev:stat.dev,ino:stat.ino}:null;}catch{return null;}}
  function status(source:SyncConfig){const record=store.records[source.key];const running=active?.key===source.key;return {key:source.key,kind:source.kind,id:source.id,targetDatabaseId:source.targetDatabaseId,targetAvailable:!!target(source),autoSync:source.autoSync,state:running?'running':queued.has(source.key)?'queued':'idle',lastCheckedAt:record?.at?new Date(record.at).toISOString():null,lastAddedCount:record?.at?record.added:null,lastUpdatedCount:record?.at?record.updated:null,lastMissingCount:record?.at?record.missing:null,lastError:record?.error??null,...(running?{progress:active!.progress}:{})};}
  const listMcpSources=()=>store.sources.map(status);
  const listConfig=()=>store.sources.map(source=>({...publicConfig(source),status:status(source)}));
  function checkTarget(source:SyncConfig,identity:NonNullable<ReturnType<typeof target>>,job:Job){job.controller.signal.throwIfAborted();if(store.sources.find(s=>s.key===source.key)!==source)throw new Error('Sync source changed');const current=target(source);if(!current||current.file!==identity.file||current.ino!==identity.ino||current.dev!==identity.dev)throw new Error('Target database changed');if(lib.busy(source.targetDatabaseId))throw new Error('Target database is busy');}
  function applyPage(source:SyncConfig,value:ProviderPage,job:Job,record:Result,seen:Set<string>){
    const db=lib.handle(source.targetDatabaseId).db;
    const existing=db.syncGameTags(source.key);
    // Respect already-imported account games even if they precede this sync feature.
    const urls=source.kind==='lichess'||source.kind==='chesscom'?db.gameUrls():null;
    const inserted:ReturnType<typeof gameFromPgn>=[];
    for(const parsed of parseGames(value.pgn)){
      if(parsed.error)throw new Error('Provider returned an invalid PGN game');
      const game=parsed.game;const pgn=writeGame(game,{maxLine:0});
      const gameId=source.kind==='twic'?hash(pgn):source.kind==='iccf'?game.headers.XfccGameId:source.kind==='broadcast'?game.headers.GameURL||hash(JSON.stringify([game.headers.Event,game.headers.Round,game.headers.White,game.headers.Black,game.headers.Site])):gameUrl(pgn)??hash(pgn);
      if(!gameId)throw new Error('Missing provider game ID');
      if(seen.has(gameId))continue;seen.add(gameId);job.progress.games++;
      const fingerprint=hash(pgn);const old=existing.get(gameId);
      if(!old&&urls?.has(gameId))continue;
      if(old&&old.fingerprint===fingerprint&&!old.missing)continue;
      game.headers.RuruSyncSource=source.key;game.headers.RuruSyncId=gameId;game.headers.RuruSyncFingerprint=fingerprint;
      if(old){
        const stored=db.getGame(old.id);if(!stored)continue;
        const current=decodeGame(stored.tokens,stored.comments,stored.fen??START_FEN);current.headers={...stored.headers};
        // Refresh the provider's main line without deleting user annotations and side variations.
        if(current.startFen!==game.startFen)throw new Error('Provider changed the starting position of a stored game');
        mergeLive(current,game);delete current.headers.XfccMissingSince;
        const [encoded]=gameFromPgn(writeGame(current,{maxLine:0}),true);db.replaceGame(old.id,encoded);record.updated++;job.progress.written++;
      }else inserted.push(gameFromPgn(writeGame(game,{maxLine:0}),true)[0]);
    }
    if(inserted.length){db.db.exec('BEGIN');try{for(const g of inserted)db.insertGame(g);db.db.exec('COMMIT');}catch(e){db.rollback();throw e;}record.added+=inserted.length;job.progress.written+=inserted.length;}
    if(value.cursor!==undefined)record.cursor=value.cursor;
    if(value.issue!==undefined)record.cursor=value.issue;
    if(inserted.length||record.updated)lib.markChanged(source.targetDatabaseId);
  }
  async function run(source:SyncConfig){
    const identity=target(source);if(!identity)return;
    const job:Job={key:source.key,controller:new AbortController(),progress:{games:0,written:0}};active=job;
    const old=store.records[source.key];const record:Result={added:0,updated:0,missing:0,error:null,cursor:old?.cursor??0};const seen=new Set<string>();
    try{
      await provider(source,record.cursor,job.controller.signal,value=>{checkTarget(source,identity,job);const previous=record.cursor;applyPage(source,value,job,record,seen);if(record.cursor!==previous){store.records[source.key]={...(store.records[source.key]??{added:0,updated:0,missing:0,error:null}),cursor:record.cursor};save();}});
      checkTarget(source,identity,job);
      if(source.kind==='iccf'){
        const db=lib.handle(source.targetDatabaseId).db;const now=new Date().toISOString();
        for(const [id,item] of db.syncGameTags(source.key)){
          if(seen.has(id)||item.missing)continue;
          const stored=db.getGame(item.id);if(!stored||stored.headers.Result!=='*')continue;
          const game=decodeGame(stored.tokens,stored.comments,stored.fen??START_FEN);game.headers={...stored.headers,XfccMissingSince:now};
          db.replaceGame(item.id,gameFromPgn(writeGame(game,{maxLine:0}))[0]);record.missing++;
        }
        if(record.missing)lib.markChanged(source.targetDatabaseId);
      }
    }catch(error){if(!job.controller.signal.aborted)record.error=(error as Error).message;}
    finally{
      if(store.sources.includes(source)){
        if(!job.controller.signal.aborted){record.at=Date.now();store.records[source.key]=record;}
        else if(record.cursor!==old?.cursor){store.records[source.key]={...(old??{added:0,updated:0,missing:0,error:null}),cursor:record.cursor};}
        try{save();}catch(e){console.error('Sync state could not be saved:',(e as Error).message);}
      }
      if(record.added||record.updated||record.missing){try{if(target(source))lib.markChanged(source.targetDatabaseId);router.broadcast('library',lib.list());}catch{/* Target was removed during synchronization. */}}active=null;drain();
    }
  }
  function drain(){if(active)return;for(const key of queued){const source=store.sources.find(s=>s.key===key);if(!source||!target(source)){queued.delete(key);continue;}if(lib.busy(source.targetDatabaseId))continue;queued.delete(key);void run(source);break;}}
  function requestMcpSync(key:string){const source=store.sources.find(s=>s.key===key);if(!source)throw new Error('Unknown sync source');if(!target(source))throw new Error('Target database unavailable');const reply={key:source.key,lastCheckedAt:status(source).lastCheckedAt};if(active?.key===key||queued.has(key))return {...reply,status:'joined'};if(active||lib.busy(source.targetDatabaseId)){queued.add(key);return {...reply,status:'queued'};}void run(source);return {...reply,status:'started'};}
  router.get('/api/sync-sources',listConfig);
  router.post('/api/sync-sources',req=>{const source=syncConfig(req.body);if(!target(source))throw new HttpError(400,'Target database unavailable');if(store.sources.some(s=>s.key===source.key))throw new HttpError(409,'Sync source already exists');store.sources.push(source);try{save();}catch(e){store.sources.pop();throw e;}return publicConfig(source);});
  router.post('/api/sync-sources/check',req=>requestMcpSync(String(req.body?.key??'')));
  router.post('/api/sync-sources/remove',req=>{const key=String(req.body?.key??'');const source=store.sources.find(s=>s.key===key);if(!source)throw new HttpError(404,'Unknown sync source');const previous=store.sources,record=store.records[key];store.sources=previous.filter(s=>s!==source);delete store.records[key];try{save();}catch(e){store.sources=previous;if(record)store.records[key]=record;throw e;}queued.delete(key);if(active?.key===key)active.controller.abort();return listConfig();});
  if(poll>0)setInterval(()=>{for(const source of store.sources){const interval=source.kind==='twic'?3600000:600000;if(source.autoSync&&target(source)&&Date.now()-(store.records[source.key]?.at??0)>=interval&&active?.key!==source.key)queued.add(source.key);}drain();},poll).unref();
  return {listMcpSources,requestMcpSync};
}
