/** Local stdio adapter for an explicitly configured isolated Ruru MCP test. */
import fs from 'node:fs';
import readline from 'node:readline';
import {pathToFileURL} from 'node:url';
export async function serveStdio(url, tokenFile) {
if(!url||!/^http:\/\/127\.0\.0\.1:\d+\/mcp$/.test(url)||!tokenFile)throw new Error('Isolated Ruru MCP URL and token file are required');
const token=fs.readFileSync(tokenFile,'utf8').trim();
if(!/^[a-f0-9]{64}$/.test(token))throw new Error('Invalid test token');
const lines=readline.createInterface({input:process.stdin,crlfDelay:Infinity});
let queue=Promise.resolve();
lines.on('line',line=>{queue=queue.then(async()=>{
 let message;try{message=JSON.parse(line);}catch{process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:null,error:{code:-32700,message:'Parse error'}})+'\n');return;}
 try{
  const response=await fetch(url,{method:'POST',headers:{'Content-Type':'application/json','Accept':'application/json, text/event-stream','Authorization':'Bearer '+token},body:JSON.stringify(message),signal:AbortSignal.timeout(20000)});
  if(!response.ok)throw new Error(`Ruru MCP HTTP ${response.status}`);
  if(!Object.hasOwn(message,'id'))return;
  const body=await response.text();
  const content=response.headers.get('content-type')?.includes('text/event-stream')?body.split('\n').filter(x=>x.startsWith('data:')).map(x=>x.slice(5).trim()).find(x=>{try{return JSON.parse(x).id===message.id;}catch{return false;}}):body;
  if(!content)throw new Error('Missing MCP response');
  const parsed=JSON.parse(content);process.stdout.write(JSON.stringify(parsed)+'\n');
 }catch(e){if(Object.hasOwn(message,'id'))process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:message.id,error:{code:-32603,message:String(e.message??e)}})+'\n');}
}).catch(e=>console.error('Adapter error:',e.message));});

await new Promise(resolve => lines.once('close', resolve));
await queue;
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
 await serveStdio(process.env.RURU_MCP_URL, process.env.RURU_MCP_TOKEN_FILE);
}
