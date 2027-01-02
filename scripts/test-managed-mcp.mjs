/** Local integration test. Optionally pass a macOS .app path to test the packaged server.
 * The owner and MCP worker use temporary, synthetic profiles. */
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import {spawn} from 'node:child_process';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {setTimeout as delay} from 'node:timers/promises';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const appRoot = process.argv[2] ? path.resolve(process.argv[2], 'Contents', 'Resources', 'app') : root;
const nodeBin = process.argv[2] ? path.join(appRoot, 'node', 'bin', 'node') : process.execPath;
await fs.access(nodeBin);
async function freePort() {
  const listener=net.createServer();
  await new Promise((resolve,reject)=>{
    listener.once('error',reject);
    listener.listen(0,'127.0.0.1',resolve);
  });
  const port=listener.address().port;
  await new Promise((resolve,reject)=>listener.close(error=>error?reject(error):resolve()));
  return port;
}
const ownerPort=await freePort();
let mcpPort=await freePort();
while(mcpPort===ownerPort)mcpPort=await freePort();
const temp=await fs.mkdtemp(path.join(os.tmpdir(),'ruru-managed-e2e-'));
const profile=path.join(temp,'owner');
const base=`http://127.0.0.1:${ownerPort}`;
let owner, token, log='', requestId=0;
const passed=[];
async function api(method,route,body) {
  const response=await fetch(base+route,{method,headers:body===undefined?{}:{'content-type':'application/json'},body:body===undefined?undefined:JSON.stringify(body),signal:AbortSignal.timeout(10000)});
  const text=await response.text();
  assert.ok(response.ok,`Owner ${route}: ${response.status} ${text}`);
  return JSON.parse(text);
}
async function waitFor(fn,timeout=45000) {
  const deadline=Date.now()+timeout;
  while(Date.now()<deadline) {
    if(owner?.exitCode!==null)throw new Error(`Owner exited (${owner?.exitCode})`);
    const result=await fn();
    if(result)return result;
    await delay(150);
  }
  throw new Error('Timed out waiting for local test state');
}
async function rpc(method,params) {
  const id=++requestId;
  const response=await fetch(`http://127.0.0.1:${mcpPort}/mcp`,{
    method:'POST',headers:{'content-type':'application/json',accept:'application/json, text/event-stream',authorization:`Bearer ${token}`},
    body:JSON.stringify({jsonrpc:'2.0',id,method,params}),signal:AbortSignal.timeout(30000),
  });
  const text=await response.text();
  assert.ok(response.ok,`${method}: HTTP ${response.status}`);
  const message=response.headers.get('content-type')?.includes('text/event-stream')
    ? text.split('\n').filter(line=>line.startsWith('data:')).map(line=>JSON.parse(line.slice(5))).find(value=>value.id===id)
    : JSON.parse(text);
  assert.ok(message && !message.error,`${method}: ${JSON.stringify(message?.error)}`);
  return message.result;
}
async function call(name,args={},expectError=false) {
  const result=await rpc('tools/call',{name,arguments:args});
  assert.equal(Boolean(result.isError),expectError,`${name}: ${JSON.stringify(result.content)}`);
  return JSON.parse(result.content[0].text);
}
async function startMcp() {
  await api('POST','/api/mcp/control/start',{port:mcpPort});
  await waitFor(async()=>{
    const status=await api('GET','/api/mcp/control');
    if(status.state==='stopped')throw new Error(status.error||'MCP did not start');
    return status.state==='running';
  });
  token=(await api('POST','/api/mcp/control/token',{})).token;
  assert.match(token,/^[0-9a-f]{64}$/);
}
async function stopMcp() {
  await api('POST','/api/mcp/control/stop',{});
  await waitFor(async()=>(await api('GET','/api/mcp/control')).state==='stopped',10000);
  assert.equal((await api('POST','/api/mcp/control/token',{})).token,'');
  token=undefined;
}
const fixture=[
 ['A','1. e4 e5 2. Nf3 Nc6 *'], ['B','1. e4 c5 2. Nc3 *'], ['C','1. d4 d5 2. c4 e6 *'],
 ['D','1. e4 e5 (1... c5 2. Nc3) 2. Nf3 *'],
 ['E','1... Kd7 *','4k3/8/8/3n4/5p2/4P3/8/K7 b - - 0 1'],
 ['F','1... Kd7 *','4k3/8/8/3n4/5p2/4P3/2N5/K7 b - - 0 1'],
 ['G','1... Kd7 *','4k3/8/8/n7/7p/4P3/8/K7 b - - 0 1'],
 ['H','1... Kd7 *','4k3/8/8/3n1n2/5p2/4P3/8/K7 b - - 0 1'],
].map(([id,moves,fen])=>`[White "Fixture ${id}"]\n[Black "Synthetic"]\n[Event "MCP Filter Reference"]\n[Result "*"]\n${fen?`[SetUp "1"]\n[FEN "${fen}"]\n`:''}\n${moves}`).join('\n\n');
try {
  await fs.mkdir(path.join(profile,'Documents'),{recursive:true});
  owner=spawn(nodeBin,['src/server/main.ts'],{
    cwd:appRoot,env:{...process.env,HOME:profile,USERPROFILE:profile,APPDATA:path.join(profile,'AppData','Roaming'),LOCALAPPDATA:path.join(profile,'AppData','Local'),XDG_CONFIG_HOME:path.join(profile,'.config'),XDG_DATA_HOME:path.join(profile,'.local','share'),TMPDIR:temp,KNIGHTBASE_PORT:String(ownerPort),RURU_ELECTRON:'1',RURU_MCP_TEST:'0',RURU_MCP_PUBLIC_SYNC:'0',RURU_MCP_MANAGED_HEADLESS:'1'},
    stdio:['ignore','pipe','pipe'],
  });
  owner.stdout.on('data',chunk=>{log+=chunk;});
  owner.stderr.on('data',chunk=>{log+=chunk;});
  await waitFor(async()=>{try{return await api('GET','/api/version');}catch{return false;}},15000);
  const library=await api('GET','/api/library');
  const my=library.databases.find(db=>db.kind==='mygames');
  assert.ok(my?.id,'Temporary My Games database missing');
  assert.ok(path.resolve(my.file).startsWith(profile+path.sep),'My Games is outside the temporary profile');
  const reference=(await api('POST','/api/library/new',{name:'Reference fixture'})).entry;
  assert.ok(path.resolve(reference.file).startsWith(profile+path.sep));
  const [originalId]=(await api('POST',`/api/db/${my.id}/games`,{pgn:'[White "Original"]\n[Black "Synthetic"]\n[Result "*"]\n\n1. e4 e5 (1... c5) *'})).ids;
  const original=(await api('GET',`/api/db/${my.id}/game/${originalId}`)).pgn;
  assert.equal((await api('POST',`/api/db/${reference.id}/games`,{pgn:fixture})).ids.length,8);
  await startMcp();
  assert.equal((await rpc('tools/list',{})).tools.length,59);
  const segment=await call('get_game_segment',{fromMove:1,toMove:2});
  assert.equal(segment.moves.length,4);
  assert.equal(segment.moves[0].move,1);
  assert.equal(segment.moves[1].side,'Schwarz');
  const catalogue=await call('list_databases');
  assert.equal(catalogue.find(db=>db.id===my.id).canSaveCopy,true);
  assert.equal(catalogue.find(db=>db.id===reference.id).readOnly,true);
  assert.deepEqual(await call('list_sync_sources'),[]);
  await call('sync_source',{key:'ruru:lichess'},true);
  passed.push('58 reference commands plus segment extension, catalogue, unconfigured synchronization');
  await call('set_mode',{mode:'library'});
  await call('switch_database',{dbId:reference.id});
  const cases=JSON.parse(await fs.readFile(path.join(root,'private-mcp/tests/fixtures/filter-reference-2026-12-20.json'),'utf8'));
  for(const test of cases){
    const result=await call('search_games',{filterSet:test.filterSet,limit:100});
    assert.deepEqual(result.rows.map(row=>row.white).sort(),test.expected,test.name);
  }
  passed.push(`${cases.length} recorded ChessRoller filter cases via MCP`);
  const opened=await call('open_game',{uri:`db://${my.id}/${originalId}`});
  assert.equal(opened.workingCopy,true);
  await call('set_mode',{mode:'annotation'});
  await call('next_move');
  const position=await call('get_position');
  await call('set_comment',{pathKey:position.currentPathKey,comment:'Synthetic managed MCP copy'});
  await call('save_game',{dbId:reference.id},true);
  const saved=await call('save_game',{dbId:my.id});
  assert.equal(saved.persistent,true);
  assert.equal(saved.result,'added');
  const again=await call('save_game',{dbId:my.id});
  assert.equal(again.result,'existing');
  assert.equal(again.uri,saved.uri);
  const copyId=saved.uri.split('/').at(-1);
  assert.notEqual(copyId,String(originalId));
  const copy=(await api('GET',`/api/db/${my.id}/game/${copyId}`)).pgn;
  assert.match(copy,/Synthetic managed MCP copy/);
  assert.match(copy,/c5/);
  assert.equal((await api('GET',`/api/db/${my.id}/game/${originalId}`)).pgn,original);
  passed.push('persistent copy, duplicate prevention, original and variation retained');
  // Start a native import from a synthetic source in the isolated worker profile.
  const entries=await fs.readdir(temp,{withFileTypes:true});
  const worker=entries.find(entry=>entry.isDirectory()&&entry.name.startsWith('ruru-mcp-isolated-'));
  assert.ok(worker,'Managed worker profile missing');
  const workerHome=path.join(temp,worker.name);
  const native=path.join(workerHome,'native-fixture.kbdb');
  const {GameDatabase}=await import('../private-mcp/src/server/db/store.ts');
  const {parseGames}=await import('../private-mcp/src/core/pgn.ts');
  const {encodeGame}=await import('../private-mcp/src/core/codec.ts');
  const db=new GameDatabase(native,{create:true});
  try {
    const [parsed]=parseGames('[White "Native"]\n[Black "Synthetic"]\n[Result "*"]\n\n1. d4 {Native comment} d5 *');
    const encoded=encodeGame(parsed.game);
    db.insertGame({headers:parsed.game.headers,tokens:encoded.tokens,comments:encoded.comments,fen:null,flags:encoded.flags,plies:parsed.game.plyCount()});
  } finally {db.close();}
  const bytes=await fs.readFile(native);
  await call('set_mode',{mode:'library'});
  const destination=await call('create_database',{path:path.join(workerHome,'Imported native'),title:'Imported native'});
  assert.ok(destination.dbId);
  await call('import_file',{dbId:destination.dbId,uri:pathToFileURL(native).href});
  const imported=await waitFor(async()=>{
    const [session]=await call('list_sessions');
    return session.lastImport?.status==='complete'||session.lastImport?.status==='error'?session.lastImport:false;
  });
  assert.equal(imported.status,'complete',imported.error);
  assert.equal(imported.added,1);
  assert.deepEqual(await fs.readFile(native),bytes);
  passed.push('native database import through MCP, source unchanged');
  await stopMcp();
  await startMcp();
  const reopened=await call('open_game',{uri:saved.uri});
  assert.equal(reopened.workingCopy,true);
  assert.match((await call('get_position',{includePgn:true})).pgn,/Synthetic managed MCP copy/);
  await stopMcp();
  passed.push('server restart and persistent reopening');
  console.log(JSON.stringify({passed},null,2));
} catch(error) {
  console.error(JSON.stringify({passed,error:String(error)},null,2));
  console.error(log.slice(-4000));
  process.exitCode=1;
} finally {
  if(owner?.exitCode===null){
    try{if(token)await stopMcp();}catch{}
    owner.kill('SIGTERM');
    await Promise.race([new Promise(resolve=>owner.once('exit',resolve)),delay(5000)]);
    if(owner.exitCode===null)owner.kill('SIGKILL');
  }
  await fs.rm(temp,{recursive:true,force:true});
}
