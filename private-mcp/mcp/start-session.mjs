/** Start a private Ruru board and attach the client over stdio. */
import {spawn} from 'node:child_process';
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path'; import net from 'node:net';
import {fileURLToPath} from 'node:url';
import {serveStdio} from './stdio.mjs';
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const profile=fs.mkdtempSync(path.join(os.tmpdir(),'ruru-mcp-isolated-'));
fs.mkdirSync(path.join(profile,'Documents'));fs.writeFileSync(path.join(profile,'.ruru-mcp-isolated-test'),'synthetic test');
const port=await new Promise((resolve,reject)=>{const s=net.createServer();s.once('error',reject);s.listen(0,'127.0.0.1',()=>{const p=s.address().port;s.close(()=>resolve(p));});});
const base=`http://127.0.0.1:${port}`;
if (process.env.RURU_MCP_CATALOGUE) {
 const entries=JSON.parse(fs.readFileSync(process.env.RURU_MCP_CATALOGUE,'utf8'));
 fs.writeFileSync(path.join(profile,'.ruru-mcp-catalogue.json'),JSON.stringify(entries),{mode:0o600});
}
// Copy the owner's configured opening book into the isolated session. MCP
// clients cannot supply the source path, and the original is never modified.
let copiedBook;
if (process.send && process.env.RURU_MCP_BOOK_PATH) {
 try {
  const configured=process.env.RURU_MCP_BOOK_PATH, source=fs.realpathSync(configured);
  const stat=fs.statSync(source);
  if (!stat.isFile() || !stat.size || stat.size>64*1024*1024 || stat.size%16) throw Error('Invalid configured Polyglot book');
  const dir=path.join(profile,'opening-book');fs.mkdirSync(dir,{mode:0o700});
  const dest=path.join(dir,path.basename(configured));fs.copyFileSync(source,dest,fs.constants.COPYFILE_EXCL);
  const copied=fs.statSync(dest);if(copied.size!==stat.size)throw Error('Opening book changed during copy');
  fs.chmodSync(dest,0o600);copiedBook=dest;
 } catch { console.warn('Configured opening book is unavailable for this MCP session.'); }
}
let copiedEngineSettings='';
if(process.send&&process.env.RURU_MCP_ENGINE_SETTINGS){
 copiedEngineSettings=path.join(profile,'.ruru-mcp-engine-settings.json');fs.copyFileSync(process.env.RURU_MCP_ENGINE_SETTINGS,copiedEngineSettings,fs.constants.COPYFILE_EXCL);fs.chmodSync(copiedEngineSettings,0o600);
}
const env={...process.env,RURU_MCP_ENGINE_SETTINGS:copiedEngineSettings,HOME:profile,USERPROFILE:profile,APPDATA:path.join(profile,'AppData','Roaming'),LOCALAPPDATA:path.join(profile,'AppData','Local'),XDG_DATA_HOME:path.join(profile,'.local','share'),XDG_CONFIG_HOME:path.join(profile,'.config'),KNIGHTBASE_PORT:String(port),RURU_MCP_TEST:'1',RURU_MCP_MANAGED_SAVE:process.send && process.env.RURU_MCP_CATALOGUE ? '1' : '0',RURU_MCP_TEST_PORT:process.send ? process.env.RURU_MANAGED_PORT ?? '0' : '0'};
const server=spawn(process.execPath,['src/server/main.ts'],{cwd:root,env,stdio:['ignore','pipe','pipe',...(process.send ? ['ipc'] : [])]});let log='';server.stdout.on('data',d=>log+=d);server.stderr.on('data',d=>log+=d);
if (process.send) {
 server.on('message', msg => {
  if (['list-catalogue','save-copy','list-sync-sources','sync-source','save-engine-options','filter-snapshot-result'].includes(msg?.type) && process.connected) process.send(msg, () => {});
 });
 process.on('message', msg => {
  if (['list-catalogue-result','save-copy-result','list-sync-sources-result','sync-source-result','save-engine-options-result','filter-snapshot'].includes(msg?.type) && server.connected) server.send(msg, () => {});
 });
}
let browser;let cleaning;const delay=ms=>new Promise(r=>setTimeout(r,ms));
async function api(method,route,body){const r=await fetch(base+route,{method,headers:body?{'Content-Type':'application/json'}:{},body:body?JSON.stringify(body):undefined});const text=await r.text();if(!r.ok)throw Error(`${method} ${route}: ${r.status}`);return JSON.parse(text);}
async function cleanup(){if(cleaning)return cleaning;cleaning=(async()=>{if(browser)await browser.close();if(server.exitCode===null){server.kill('SIGTERM');await Promise.race([new Promise(r=>server.once('exit',r)),delay(3000)]);if(server.exitCode===null)server.kill('SIGKILL');}fs.rmSync(profile,{recursive:true,force:true});})();return cleaning;}
process.once('SIGTERM',()=>{void cleanup().finally(()=>process.exit(0));});
process.once('SIGINT',()=>{void cleanup().finally(()=>process.exit(0));});
try{
 let mcpPort;for(let i=0;i<300;i++){if(server.exitCode!==null)throw Error('Ruru test server stopped');const m=/RURU_MCP_TEST_PORT=(\d+)/.exec(log);if(m)mcpPort=m[1];try{if(mcpPort&&(await fetch(base+'/api/version')).ok)break;}catch{}await delay(100);}if(!mcpPort)throw Error('MCP test server unavailable');
 if(copiedBook)await api('PUT','/api/settings',{bookPath:copiedBook});
 if(process.send&&process.env.RURU_MCP_APPEARANCE){const values=JSON.parse(process.env.RURU_MCP_APPEARANCE);const appearance=Object.fromEntries(['boardTheme','pieceSet'].filter(key=>typeof values[key]==='string').map(key=>[key,values[key]]));if(Object.keys(appearance).length)await api('PUT','/api/settings',appearance);}
 const db=(await api('POST','/api/library/new',{name:process.env.RURU_MCP_CATALOGUE?'MCP Sitzungsdaten':'Private MCP-Testdaten'})).entry.id;
 const fixture='[Event "Ruru MCP Test"]\n[White "Test Weiss"]\n[Black "Test Schwarz"]\n[Result "*"]\n\n1. e4 {Ελληνικό κείμενο} e5 2. Nf3 Nc6 3. Bb5 a6 *';
 const gid=(await api('POST',`/api/db/${db}/games`,{pgn:fixture})).ids[0];
 const win=await api('POST','/api/window',{open:false,origin:base,tab:{id:'mcp-board',kind:'game',title:process.env.RURU_MCP_CATALOGUE?'MCP Arbeitsbrett':'Private MCP-Testpartie',source:{dbId:db,gameId:gid}}});
 const boardUrl=base+`/#open=${win.key}`;
 if (process.send && process.env.RURU_MCP_NATIVE_WINDOW === '1') {
   process.send({type:'open-mcp-window',url:boardUrl});
 } else {
   const {chromium}=await import('playwright-core');
   browser=await chromium.launch({executablePath:'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',headless:process.argv.includes('--headless')||process.env.RURU_MCP_MANAGED_HEADLESS==='1'});
   const page=await browser.newPage();
   await page.goto(boardUrl);
   await page.locator('svg.board').first().waitFor({timeout:15000});
 }
 const url = `http://127.0.0.1:${mcpPort}/mcp`;
 const tokenFile = path.join(profile,'.ruru-mcp-test-token');
 const token = fs.readFileSync(tokenFile,'utf8').trim();
  const end = Date.now() + 15000;
  for (;;) {
   const reply = await fetch(url, {
    method: 'POST',
    headers: {'Content-Type':'application/json', Accept:'application/json, text/event-stream', Authorization:'Bearer '+token},
    body: JSON.stringify({jsonrpc:'2.0', id:1, method:'tools/call', params:{name:'list_sessions', arguments:{}}}),
    signal: AbortSignal.timeout(3000)
   });
   const raw = await reply.text();
   const payload = raw.startsWith('event:') ? raw.split('\n').find(line=>line.startsWith('data:'))?.slice(5) : raw;
   if (!reply.ok || !payload) throw Error('Ruru session registration failed');
   const sessions = JSON.parse(JSON.parse(payload).result.content[0].text);
   if (sessions.length === 1) break;
   if (Date.now() >= end) throw Error('Ruru board registration timed out');
   await delay(50);
  }
 if (process.send) {
   process.send({token});
   await new Promise(resolve => {
     process.once('disconnect', resolve);
     browser?.once('disconnected', resolve);
   });
 } else {
   await serveStdio(url, tokenFile);
 }
} catch (error) {
 if (process.send && process.connected) process.send({error:String(error?.message??error)},()=>{});
 throw error;
} finally {await cleanup();}
