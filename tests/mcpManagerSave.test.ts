import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {EventEmitter} from 'node:events';
import {expect, it, vi} from 'vitest';

const fork = vi.hoisted(() => vi.fn());
vi.mock('node:child_process', () => ({fork}));
import {registerMcpManager} from '../src/server/mcp-manager.ts';

it('relays a copy only to the same registered My Games file during a running session', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ruru-mcp-manager-'));
  const file = path.join(dir,'mygames.kbdb');
  fs.writeFileSync(file, 'fixture');
  const other = path.join(dir,'reference.kbdb');
  fs.writeFileSync(other, 'reference');
  const child = Object.assign(new EventEmitter(), {connected:true, send:vi.fn()});
  fork.mockReturnValue(child);
  const handlers = new Map<string,(req:unknown)=>unknown>();
  const router = {get(){},post:(route:string, fn:(req:unknown)=>unknown) => handlers.set(route,fn)};
  const catalogue = [{id:'my',name:'My Games',file,kind:'mygames'}, {id:'ref',name:'Reference',file:other,kind:'user'}];
  const save = vi.fn(() => ({result:'added',uri:'db://my/2',persistent:true}));
  const sync={list:vi.fn(()=>[{key:'lichess:alice',targetDatabaseId:'my',targetAvailable:true}]),start:vi.fn(()=>({key:'lichess:alice',status:'started',lastCheckedAt:null}))};
  registerMcpManager(router as never, dir, () => catalogue, save,sync);
  const send = (dbId:string, requestId:string, pgn='fixture') => child.emit('message',{type:'save-copy',requestId,dbId,pgn});
  try {
    handlers.get('/api/mcp/control/start')!({body:{port:29173}});
    send('my','before');
    expect(save).not.toHaveBeenCalled();
    child.emit('message',{token:'a'.repeat(64)});
    send('ref','reference');
    expect(save).not.toHaveBeenCalled();
    send('my','valid');
    expect(save).toHaveBeenCalledExactlyOnceWith('my','fixture');
    expect(child.send).toHaveBeenLastCalledWith({type:'save-copy-result',requestId:'valid',result:{result:'added',uri:'db://my/2',persistent:true}},expect.any(Function));
    child.emit('message',{type:'list-sync-sources',requestId:'list'});
    expect(child.send).toHaveBeenLastCalledWith({type:'list-sync-sources-result',requestId:'list',result:[{key:'lichess:alice',targetDatabaseId:'my',targetAvailable:true}]},expect.any(Function));
    child.emit('message',{type:'sync-source',requestId:'sync',key:'lichess:alice'});
    expect(sync.start).toHaveBeenCalledExactlyOnceWith('lichess:alice');
    expect(child.send).toHaveBeenLastCalledWith({type:'sync-source-result',requestId:'sync',result:{key:'lichess:alice',status:'started',lastCheckedAt:null}},expect.any(Function));
    fs.renameSync(file,file+'.old');
    fs.writeFileSync(file,'replacement');
    send('my','replaced');
    expect(save).toHaveBeenCalledTimes(1);
    expect(child.send).toHaveBeenLastCalledWith({type:'save-copy-result',requestId:'replaced',error:'My Games changed; restart MCP'},expect.any(Function));
    child.emit('message',{type:'sync-source',requestId:'sync-replaced',source:'lichess'});
    expect(sync.start).toHaveBeenCalledTimes(1);
  } finally {
    child.emit('close');
    fs.rmSync(dir,{recursive:true,force:true});
  }
});

it('opens and closes the managed working board through the native host', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ruru-mcp-native-'));
  const child = Object.assign(new EventEmitter(), {connected:true, send:vi.fn()});
  fork.mockReturnValue(child);
  const handlers = new Map<string,(req:unknown)=>unknown>();
  const router = {get:(route:string, fn:(req:unknown)=>unknown) => handlers.set(route,fn),post:(route:string, fn:(req:unknown)=>unknown) => handlers.set(route,fn)};
  const host = {available:()=>true,send:vi.fn(()=>true)};
  registerMcpManager(router as never, dir, () => [], vi.fn(), undefined, host);
  try {
    handlers.get('/api/mcp/control/start')!({body:{port:29173}});
    expect(fork.mock.lastCall?.[2].env.RURU_MCP_NATIVE_WINDOW).toBe('1');
    const url = 'http://127.0.0.1:49123/#open=fixture';
    child.emit('message',{type:'open-mcp-window',url});
    expect(host.send).toHaveBeenLastCalledWith({type:'mcp-window-open',id:expect.any(String),url});
    const id = (host.send.mock.lastCall as unknown as [{id:string}])[0].id;
    child.emit('message',{token:'a'.repeat(64)});
    expect(handlers.get('/api/mcp/control')!({})).toMatchObject({state:'running',port:29173});
    handlers.get('/api/mcp/control/stop')!({});
    expect(host.send).toHaveBeenLastCalledWith({type:'mcp-window-close',id});
    expect(handlers.get('/api/mcp/control/token')!({})).toEqual({token:''});
  } finally { child.emit('close'); fs.rmSync(dir,{recursive:true,force:true}); }
});

it('passes the configured local Syzygy directory to the managed worker and reports the active path', () => {
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'ruru-mcp-tablebase-'));
  const child=Object.assign(new EventEmitter(),{connected:true,send:vi.fn()});
  fork.mockReturnValue(child);
  const handlers=new Map<string,(req:unknown)=>unknown>();
  const router={get:(route:string,fn:(req:unknown)=>unknown)=>handlers.set(route,fn),post:(route:string,fn:(req:unknown)=>unknown)=>handlers.set(route,fn)};
  const configured=path.join(dir,'Syzygy files');
  const host={available:()=>true,send:vi.fn(()=>true)};
  registerMcpManager(router as never,dir,()=>[],vi.fn(),undefined,host,()=>configured);
  try {
    expect(handlers.get('/api/mcp/control')!({})).toMatchObject({tablebasePath:configured,state:'stopped'});
    handlers.get('/api/mcp/control/start')!({body:{port:29173}});
    expect(fork.mock.lastCall?.[2].env.RURU_MCP_TABLEBASE_DIR).toBe(configured);
    child.emit('message',{token:'a'.repeat(64)});
    expect(handlers.get('/api/mcp/control')!({})).toMatchObject({tablebasePath:configured,state:'running'});
  } finally {child.emit('close');fs.rmSync(dir,{recursive:true,force:true});}
});

it('returns a requested MCP filter snapshot only for a registered source database in the running session',async()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'ruru-filter-snapshot-'));
 const child=Object.assign(new EventEmitter(),{connected:true,send:vi.fn()});fork.mockReturnValue(child);
 const handlers=new Map<string,(r:unknown)=>unknown>();const router={get:(r:string,f:(r:unknown)=>unknown)=>handlers.set(r,f),post:(r:string,f:(r:unknown)=>unknown)=>handlers.set(r,f)};
 registerMcpManager(router as never,dir,()=>[{id:'source',name:'Source',file:path.join(dir,'source.kbdb'),kind:'user'}],vi.fn());
 try{
  const route=handlers.get('/api/mcp/control/filter/:dbId')!;
  expect(route({params:{dbId:'source'}})).toEqual({available:false});
  handlers.get('/api/mcp/control/start')!({body:{port:29173}});child.emit('message',{token:'a'.repeat(64)});
  expect(route({params:{dbId:'other'}})).toEqual({available:false});
  const promise=route({params:{dbId:'source'}});
  const sent=child.send.mock.lastCall![0];expect(sent).toMatchObject({type:'filter-snapshot',dbId:'source'});
  child.emit('message',{type:'filter-snapshot-result',requestId:'wrong',result:{available:true,ids:[999]}});
  const result={available:true,ids:[3,7],filterSet:{name:'',blocks:[]},activeFilterName:null};
  child.emit('message',{type:'filter-snapshot-result',requestId:sent.requestId,result});
  await expect(promise).resolves.toEqual(result);
 }finally{child.emit('close');fs.rmSync(dir,{recursive:true,force:true});}
});


it('passes only the owner-configured opening book path to the isolated worker', () => {
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'ruru-mcp-book-'));
  const child=Object.assign(new EventEmitter(),{connected:true,send:vi.fn()});fork.mockReturnValue(child);
  const handlers=new Map<string,(r:unknown)=>unknown>();const router={get(){},post:(r:string,f:(r:unknown)=>unknown)=>handlers.set(r,f)};
  const configured=path.join(dir,'owner-book.bin');
  registerMcpManager(router as never,dir,()=>[],vi.fn(),undefined,undefined,undefined,()=>configured);
  try {handlers.get('/api/mcp/control/start')!({body:{port:29173,bookPath:'/unexpected.bin'}});expect(fork.mock.lastCall?.[2].env.RURU_MCP_BOOK_PATH).toBe(configured);}
  finally {child.emit('close');fs.rmSync(dir,{recursive:true,force:true});}
});

it('seeds the owned engine inventory and persists validated engine defaults only for the unchanged registered engine',()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'ruru-mcp-owner-engines-'));
 const child=Object.assign(new EventEmitter(),{connected:true,send:vi.fn()});fork.mockReturnValue(child);
 const handlers=new Map<string,(r:unknown)=>unknown>();const router={get(){},post:(r:string,f:(r:unknown)=>unknown)=>handlers.set(r,f)};
 const engine={id:'one',name:'Stockfish Alias',path:'/test/stockfish',options:{Threads:2}};
 let engines=[engine];const save=vi.fn(()=>({success:true}));
 registerMcpManager(router as never,dir,()=>[],vi.fn(),undefined,undefined,undefined,undefined,undefined,{read:()=>({engines,defaultEngine:'one'}),save});
 try{
  handlers.get('/api/mcp/control/start')!({body:{port:29173}});
  const manifest=fork.mock.lastCall?.[2].env.RURU_MCP_ENGINE_SETTINGS;
  expect(JSON.parse(fs.readFileSync(manifest,'utf8'))).toEqual({engines:[engine],defaultEngine:'one'});
  child.emit('message',{token:'a'.repeat(64)});
  child.emit('message',{type:'save-engine-options',requestId:'valid',engineId:'one',params:{Threads:'1',Hash:'64'}});
  expect(save).toHaveBeenCalledExactlyOnceWith('one',{Threads:'1',Hash:'64'});
  child.emit('message',{type:'save-engine-options',requestId:'bad',engineId:'one',params:{'Debug Log File':'/tmp/log'}});
  expect(save).toHaveBeenCalledTimes(1);
  engines=[{...engine,path:'/test/replacement'}];
  child.emit('message',{type:'save-engine-options',requestId:'changed',engineId:'one',params:{Threads:'2'}});
  expect(save).toHaveBeenCalledTimes(1);
  expect(child.send).toHaveBeenLastCalledWith({type:'save-engine-options-result',requestId:'changed',error:'Configured engine changed; restart MCP'},expect.any(Function));
 }finally{child.emit('close');fs.rmSync(dir,{recursive:true,force:true});}
});

it('returns the current owner catalogue to the connected worker', () => {
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'ruru-mcp-catalogue-update-'));
 const child=Object.assign(new EventEmitter(),{connected:true,send:vi.fn()});fork.mockReturnValue(child);
 const handlers=new Map<string,(r:unknown)=>unknown>();
 const router={get(){},post:(r:string,f:(r:unknown)=>unknown)=>handlers.set(r,f)};
 const catalogue=[{id:'one',name:'One',file:path.join(dir,'one.kbdb'),kind:'user'}];
 registerMcpManager(router as never,dir,()=>catalogue,vi.fn());
 try {
  handlers.get('/api/mcp/control/start')!({body:{port:29173}});
  child.emit('message',{token:'a'.repeat(64)});
  catalogue.push({id:'two',name:'Two',file:path.join(dir,'two.kbdb'),kind:'user'});
  child.emit('message',{type:'list-catalogue',requestId:'refresh'});
  expect(child.send).toHaveBeenLastCalledWith({type:'list-catalogue-result',requestId:'refresh',result:catalogue},expect.any(Function));
 } finally {child.emit('close');fs.rmSync(dir,{recursive:true,force:true});}
});
