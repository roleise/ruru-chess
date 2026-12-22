import {fork, type ChildProcess} from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {randomUUID} from 'node:crypto';
import type {Router} from './http.ts';
import type {EngineConfig} from './library.ts';

type EngineSettings = {engines:EngineConfig[];defaultEngine:string|null};
type OwnerEngines = {read:()=>EngineSettings;save:(id:string,params:Record<string,string>)=>unknown};
type NativeHost = {available:()=>boolean;send:(message:{type:'mcp-window-open';id:string;url:string}|{type:'mcp-window-close';id:string})=>boolean};

export function registerMcpManager(router: Router, root: string, catalogue: () => Array<{id:string;name:string;file:string;kind:string;category?:string|null;role?:string|null}>, saveCopy: (id:string, pgn:string) => unknown, sync?: {list:()=>Array<{key?:string;targetDatabaseId:string|null;targetAvailable:boolean}>;start:(key:string)=>unknown;isAdditionalSource?:(key:string)=>boolean}, nativeHost?: NativeHost, tablebasePath?:()=>string|undefined, bookPath?:()=>string|undefined, appearance?:()=>{boardTheme?:string;pieceSet?:string}, ownerEngines?:OwnerEngines) {
  let child: ChildProcess | undefined;
  let state = 'stopped', port = 29173, token = '', error = '';
  let timer: NodeJS.Timeout | undefined;
  let stopTimer: NodeJS.Timeout | undefined;
  let manifestDir: string | undefined;
  let nativeWindowId: string | undefined;
  let configuredTablebasePath = '';
  let renderer: 'electron'|'chrome'|null = null;
  function closeNativeWindow() {
    if (!nativeWindowId) return;
    nativeHost?.send({type:'mcp-window-close',id:nativeWindowId});
    nativeWindowId = undefined;
  }
  function stop() {
    clearTimeout(timer);
    closeNativeWindow();
    if (child?.pid) {
      state = 'stopping';
      try { process.kill(-child.pid, 'SIGTERM'); } catch { child.kill(); }
      const stopping = child;
      clearTimeout(stopTimer);
      stopTimer = setTimeout(() => { if (child === stopping && stopping.pid) {
        try { process.kill(-stopping.pid, 'SIGKILL'); } catch { stopping.kill('SIGKILL'); }
      } }, 5000);
    } else {
      state = 'stopped';
    }
    token = '';
  }
  const status = () => ({state, port, error, renderer, tablebasePath:state==='stopped'?(tablebasePath?.()??''):configuredTablebasePath, endpoint: state === 'running' ? `http://127.0.0.1:${port}/mcp` : ''});
  router.get('/api/mcp/control', status);
  router.get('/api/mcp/control/filter/:dbId', req=>{
    const dbId=req.params.dbId,worker=child;
    if(state!=='running'||!worker?.connected||!catalogue().some(entry=>entry.id===dbId))return {available:false};
    const requestId=randomUUID();
    return new Promise(resolve=>{
      const finish=(result:unknown)=>{clearTimeout(timeout);worker.off('message',receive);worker.off('close',closed);resolve(result);};
      const receive=(data:unknown)=>{
        const msg=data as {type?:string;requestId?:string;result?:{available:boolean;ids?:number[];filterSet?:unknown;activeFilterName?:string|null}};
        if(msg?.type!=='filter-snapshot-result'||msg.requestId!==requestId)return;
        const result=msg.result;
        finish(state==='running'&&child===worker&&result?.available&&Array.isArray(result.ids)&&result.ids.every(id=>Number.isSafeInteger(id)&&id>0)?result:{available:false});
      };
      const closed=()=>finish({available:false});
      const timeout=setTimeout(closed,5000);
      worker.on('message',receive);worker.once('close',closed);
      worker.send({type:'filter-snapshot',requestId,dbId},err=>{if(err)closed();});
    });
  });

  router.post('/api/mcp/control/token', () => ({token}));
  router.post('/api/mcp/control/stop', () => { stop(); return status(); });
  router.post('/api/mcp/control/start', req => {
    if (child) return status();
    const requested = req.body?.port;
    if (!Number.isInteger(requested) || requested < 1024 || requested > 65535) throw new Error('Invalid TCP port');
    const packaged = path.join(root, 'private-mcp');
    const directory = fs.existsSync(packaged) ? packaged : root;
    port = requested;
    configuredTablebasePath=tablebasePath?.()??'';
    error = ''; state = 'starting';
    manifestDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ruru-mcp-catalogue-'));
    const manifest = path.join(manifestDir, 'catalogue.json');
    const entries = catalogue();
    const targets = new Map<string, {file:string; dev:number; ino:number}>();
    for (const entry of entries.filter(e => e.kind === 'mygames')) {
      try {
        const file = fs.realpathSync(entry.file);
        const stat = fs.statSync(file);
        if (stat.isFile()) targets.set(entry.id, {file, dev:stat.dev, ino:stat.ino});
      } catch { /* Missing database remains unavailable. */ }
    }
    fs.writeFileSync(manifest, JSON.stringify(entries), {mode:0o600});
    const engineSnapshot=ownerEngines?.read(), engineManifest=engineSnapshot?path.join(manifestDir,'engines.json'):'';
    if(engineSnapshot)fs.writeFileSync(engineManifest,JSON.stringify(engineSnapshot),{mode:0o600});
    const native = nativeHost?.available() === true;
    renderer = native ? 'electron' : 'chrome';
    if (native) nativeWindowId = randomUUID();
    const worker = fork(path.join(directory, 'mcp/start-session.mjs'), [], {
      cwd: directory, detached: true, execArgv: [], stdio: ['ignore','ignore','ignore','ipc'],
      env: {...process.env, RURU_MANAGED_PORT:String(port), RURU_MCP_CATALOGUE:manifest,RURU_MCP_NATIVE_WINDOW:native?'1':'0', RURU_MCP_TABLEBASE_DIR:configuredTablebasePath,RURU_MCP_BOOK_PATH:bookPath?.()??'',RURU_MCP_APPEARANCE:JSON.stringify(appearance?.()??{}),RURU_MCP_ENGINE_SETTINGS:engineManifest}
    });
    child = worker;
    timer = setTimeout(() => { error = 'Server startup timed out. Check the port and MCP working board.'; stop(); },45000);
    function checkTarget(id:string) {
      const target = targets.get(id);
      const entry = catalogue().find(e => e.id === id && e.kind === 'mygames');
      if (!target || !entry || fs.realpathSync(entry.file) !== target.file) throw new Error('My Games is no longer available; restart MCP');
      const stat = fs.statSync(target.file);
      if (stat.dev !== target.dev || stat.ino !== target.ino || !stat.isFile()) throw new Error('My Games changed; restart MCP');
    }
    worker.on('message', data => {
      const msg = data as {token?: string; error?: string; type?:string; requestId?:string; dbId?:string; pgn?:string; source?:string;key?:string;url?:string;engineId?:string;params?:unknown};
      if (msg.type === 'open-mcp-window') {
        if (state !== 'starting' || !nativeWindowId || typeof msg.url !== 'string' || !nativeHost?.send({type:'mcp-window-open',id:nativeWindowId,url:msg.url})) {
          error = 'Could not open the native MCP working board'; stop();
        }
        return;
      }
      if (['list-catalogue','save-copy','list-sync-sources','sync-source','save-engine-options'].includes(msg.type??'') && typeof msg.requestId === 'string') {
        const reply: {type:string; requestId:string; result?:unknown; error?:string} = {type:msg.type+'-result', requestId:msg.requestId};
        try {
          if (state !== 'running') throw new Error('MCP is not running');
          if (msg.type === 'list-catalogue') {
            reply.result = catalogue();
          } else if (msg.type === 'save-copy') {
            if (typeof msg.dbId !== 'string' || typeof msg.pgn !== 'string' || Buffer.byteLength(msg.pgn) > 4*1024*1024) throw new Error('Invalid persistent copy request');
            checkTarget(msg.dbId);
            reply.result = saveCopy(msg.dbId, msg.pgn);
          } else if (msg.type==='save-engine-options') {
            const previous=engineSnapshot?.engines.find(e=>e.id===msg.engineId), current=ownerEngines?.read().engines.find(e=>e.id===msg.engineId);
            if(!ownerEngines||!previous||!current||previous.path!==current.path||JSON.stringify(previous.args??[])!==JSON.stringify(current.args??[]))throw new Error('Configured engine changed; restart MCP');
            if(!msg.params||typeof msg.params!=='object'||Array.isArray(msg.params))throw new Error('Invalid engine options');
            const params=Object.entries(msg.params);
            if(params.some(([key,value])=>!key||/file|path/i.test(key)||['__proto__','constructor','prototype'].includes(key)||typeof value!=='string'||value.length>256||/[\r\n\x00]/.test(value)))throw new Error('Invalid engine options');
            reply.result=ownerEngines.save(current.id,Object.fromEntries(params) as Record<string,string>);
          } else if (msg.type === 'list-sync-sources') {
            reply.result = (sync?.list() ?? []).map(source => {
              if(source.key&&sync?.isAdditionalSource?.(source.key))return source;
              let available = false;
              try { if (source.targetDatabaseId) { checkTarget(source.targetDatabaseId); available = true; } } catch { /* Catalogue changed */ }
              return {...source,targetAvailable:available};
            });
          } else {
            const key=typeof msg.key==='string'?msg.key:msg.source==='lichess'||msg.source==='chesscom'?`ruru:${msg.source}`:null;
            if(!sync||!key)throw new Error('Unknown sync source');
            if(!sync.isAdditionalSource?.(key)){
              const entry = catalogue().find(e => e.kind === 'mygames');
              if (!entry) throw new Error('My Games is no longer available; restart MCP');
              checkTarget(entry.id);
            }
            reply.result=sync.start(key);
          }
        } catch (e) { reply.error = (e as Error).message; }
        if (worker.connected) worker.send(reply, () => {});
        return;
      }
      if (msg.error) error = msg.error;
      if (state === 'starting' && msg.token && /^[0-9a-f]{64}$/.test(msg.token)) {
        clearTimeout(timer); token = msg.token; state = 'running';
      }
    });
    worker.once('error', e => { error = e.message; });
    worker.once('close', () => {
      if (child !== worker) return;
      clearTimeout(timer); clearTimeout(stopTimer);
      closeNativeWindow();
      if (manifestDir) { fs.rmSync(manifestDir, {recursive:true,force:true}); manifestDir=undefined; }
      if (state === 'starting' && !error) error = 'Could not start MCP server. Check the port and MCP working board.';
      child = undefined; token = ''; renderer = null; state = 'stopped';
    });
    return status();
  });
  return stop;
}
