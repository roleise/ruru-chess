/** Connect Msty or another stdio MCP client to the Ruru desktop session. */
import {serveStdio} from './stdio.mjs';
import {groupTools} from './chat-groups.mjs';

import {fileURLToPath} from 'node:url';
import {serveUnified} from './unified-stdio.mjs';

if(process.argv.includes('--unified')){
 await serveUnified(fileURLToPath(import.meta.url),['--compact','--preview-text']);
}else{
const group=process.argv.find(arg=>arg.startsWith('--group='))?.slice(8);
const allowedTools=group===undefined?undefined:groupTools(group);
const compact=process.argv.includes('--compact');
const control = 'http://127.0.0.1:4747/api/mcp/control';
async function request(url, options = {}) {
  const response = await fetch(url, {redirect:'error',signal:AbortSignal.timeout(5000),...options});
  if (!response.ok) throw new Error('Ruru control returned HTTP '+response.status);
  return response.json();
}
await serveStdio(undefined, undefined, async () => {
  const {state,port} = await request(control);
  if (state !== 'running' || !Number.isInteger(port) || port < 1024 || port > 65535) {
    throw new Error('Start the MCP server in Ruru Chess Settings first.');
  }
  const {token} = await request(control+'/token',{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'});
  return {url:'http://127.0.0.1:'+port+'/mcp',token};
},{previewText:compact||process.argv.includes('--preview-text'),compact,allowedTools});

}
