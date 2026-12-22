/** Starts a synthetic Ruru board and writes a local Msty tool configuration. */
import {spawn} from 'node:child_process';
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path'; import net from 'node:net';
import {fileURLToPath} from 'node:url';
import {serveStdio} from './msty-stdio.mjs';
import {chromium} from 'playwright-core';
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const profile=fs.mkdtempSync(path.join(os.tmpdir(),'ruru-msty-isolated-'));
fs.mkdirSync(path.join(profile,'Documents'));fs.writeFileSync(path.join(profile,'.ruru-mcp-isolated-test'),'synthetic test');
const port=await new Promise((resolve,reject)=>{const s=net.createServer();s.once('error',reject);s.listen(0,'127.0.0.1',()=>{const p=s.address().port;s.close(()=>resolve(p));});});
const base=`http://127.0.0.1:${port}`;
const env={...process.env,HOME:profile,USERPROFILE:profile,APPDATA:path.join(profile,'AppData','Roaming'),LOCALAPPDATA:path.join(profile,'AppData','Local'),XDG_DATA_HOME:path.join(profile,'.local','share'),XDG_CONFIG_HOME:path.join(profile,'.config'),KNIGHTBASE_PORT:String(port),RURU_MCP_TEST:'1',RURU_MCP_TEST_PORT:'0'};
const server=spawn(process.execPath,['src/server/main.ts'],{cwd:root,env,stdio:['ignore','pipe','pipe']});let log='';server.stdout.on('data',d=>log+=d);server.stderr.on('data',d=>log+=d);
let browser;const delay=ms=>new Promise(r=>setTimeout(r,ms));
async function api(method,route,body){const r=await fetch(base+route,{method,headers:body?{'Content-Type':'application/json'}:{},body:body?JSON.stringify(body):undefined});const text=await r.text();if(!r.ok)throw Error(`${method} ${route}: ${r.status}`);return JSON.parse(text);}
async function cleanup(){if(browser)await browser.close();if(server.exitCode===null){server.kill('SIGTERM');await Promise.race([new Promise(r=>server.once('exit',r)),delay(3000)]);if(server.exitCode===null)server.kill('SIGKILL');}}
try{
 let mcpPort;for(let i=0;i<300;i++){if(server.exitCode!==null)throw Error('Ruru test server stopped');const m=/RURU_MCP_TEST_PORT=(\d+)/.exec(log);if(m)mcpPort=m[1];try{if(mcpPort&&(await fetch(base+'/api/version')).ok)break;}catch{}await delay(100);}if(!mcpPort)throw Error('MCP test server unavailable');
 const db=(await api('POST','/api/library/new',{name:'Private MCP-Testdaten'})).entry.id;
 const fixture='[Event "Ruru MCP Test"]\n[White "Test Weiss"]\n[Black "Test Schwarz"]\n[Result "*"]\n\n1. e4 {Ελληνικό κείμενο} e5 2. Nf3 Nc6 3. Bb5 a6 *';
 const gid=(await api('POST',`/api/db/${db}/games`,{pgn:fixture})).ids[0];
 const win=await api('POST','/api/window',{open:false,origin:base,tab:{id:'msty-fixture',kind:'game',title:'Private MCP-Testpartie',source:{dbId:db,gameId:gid}}});
 browser=await chromium.launch({executablePath:'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',headless:process.argv.includes('--headless')});const page=await browser.newPage();await page.goto(base+`/#open=${win.key}`);await page.locator('svg.board').first().waitFor({timeout:15000});
 const config={name:'Ruru Chess – isolierter Test',config:{command:process.execPath,args:[path.join(root,'mcp','msty-stdio.mjs')],env:{RURU_MCP_URL:`http://127.0.0.1:${mcpPort}/mcp`,RURU_MCP_TOKEN_FILE:path.join(profile,'.ruru-mcp-test-token')}}};
 const configFile=path.join(profile,'msty-tool-config.json');fs.writeFileSync(configFile,JSON.stringify(config,null,2),{mode:0o600});
 if (process.argv.includes('--stdio')) {
  const token = fs.readFileSync(config.config.env.RURU_MCP_TOKEN_FILE, 'utf8').trim();
  const end = Date.now() + 15000;
  for (;;) {
   const reply = await fetch(config.config.env.RURU_MCP_URL, {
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
  await serveStdio(config.config.env.RURU_MCP_URL, config.config.env.RURU_MCP_TOKEN_FILE);
 } else {
 console.log(JSON.stringify({profile,configFile,ruruUrl:base,status:'ready'}));
 if(!process.argv.includes('--verify'))await new Promise(resolve=>{process.once('SIGINT',resolve);process.once('SIGTERM',resolve);browser.once('disconnected',resolve);});
 }
} finally {await cleanup();}
