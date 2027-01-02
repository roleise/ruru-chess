import { mcpText } from '../../private-mcp/mcp/mcp-localization.ts';
import { randomBytes } from 'node:crypto';
import type { Router, Req } from './http.ts';
import type { Library } from './library.ts';
import type { AnalysisManager } from './analysis.ts';
import { readGuide } from './mcp-guide.ts';
import { registerTestMcp, type NativeMcpOptions } from '../../private-mcp/mcp/live-server.ts';

type BridgeHandler = (req: Req) => unknown | Promise<unknown>;
type Runtime = ReturnType<typeof registerTestMcp>;

/** Serve the desktop's real tabs. The isolated test worker remains a separate entry point. */
export function registerNativeMcpManager(router:Router,lib:Library,analysis:AnalysisManager, invalidateViews:(id:string)=>void, myGames:Parameters<typeof registerTestMcp>[5], options:Pick<NativeMcpOptions,'listSync'|'sync'|'category'|'view'|'saveBotAnalysis'>) {
 const preferences = () => (lib.settings.ui ?? {}) as Record<string, unknown>;
 const savedPort = preferences().privateMcpPort;
 const validPort = (value: unknown): value is number =>
   typeof value === 'number' && Number.isInteger(value) && value >= 1024 && value <= 65535;
 let state:'stopped'|'starting'|'running'|'stopping'='stopped',port=validPort(savedPort) ? savedPort : 29176,token='',error='';
 let runtime:Runtime|undefined;
 const bridge=new Map<string,BridgeHandler>();
 const tablebasePath=()=>{const v=(lib.settings.ui as Record<string,unknown>|undefined)?.mcpTablebasePath;return typeof v==='string'?v:'';};
 const status=()=>({state,port,error,renderer:'electron',tablebasePath:tablebasePath(),endpoint:state==='running'?`http://127.0.0.1:${port}/mcp`:''});
 const stop=()=>{const current=runtime;runtime=undefined;bridge.clear();token='';state='stopped';current?.();};
 // The board hook can register while the HTTP MCP endpoint is stopped and will
 // heartbeat again when it starts. Only the authenticated HTTP endpoint issues commands.
 router.get('/api/mcp-board/status',()=>({enabled:true}));
 for(const name of ['heartbeat','reply','bot'])router.post('/api/mcp-board/'+name,req=>bridge.get(req.path)?.(req)??{ok:false});
 router.get('/api/mcp/control',status);
 router.post('/api/mcp/control/token',()=>({token}));
 router.get('/api/mcp/control/filter/:dbId',req=>runtime?.filterSnapshot(req.params.dbId)??{available:false});
 router.post('/api/mcp/control/stop', () => {
  stop();
  if (preferences().privateMcpPort !== undefined) lib.saveSettings({ ui: { ...preferences(), privateMcpPort: undefined } });
  return status();
 });
 const start = (requested: unknown, remember: boolean) => {
  if(runtime)return status();
  if (!validPort(requested))throw new Error(mcpText('Invalid TCP port', lib.settings.language));
  port=requested;error='';token=randomBytes(32).toString('hex');state='starting';
  // Runtime bridge only needs these three Router methods. The type assertion
  // bridges the identical shared types compiled in the private worker tree.
  const localRouter={get:(path:string,fn:BridgeHandler)=>bridge.set(path,fn),post:(path:string,fn:BridgeHandler)=>bridge.set(path,fn),broadcast:(type:string,data:unknown)=>router.broadcast(type,data)} as unknown as Parameters<typeof registerTestMcp>[0];
  try {runtime=registerTestMcp(localRouter,analysis as unknown as Parameters<typeof registerTestMcp>[1],()=>lib.settings.defaultEngine??'',lib as unknown as Parameters<typeof registerTestMcp>[3],invalidateViews,myGames,{...options,port,token,
   readHelp: (article, part) => readGuide(lib.settings.language, article, part),
   showHelp: article => {
    const page = readGuide(lib.settings.language, article);
    let text = page.text;
    for (let part = page.nextPart; part;) {
      const next = readGuide(lib.settings.language, article, part);
      text += '\n\n' + next.text;
      part = next.nextPart;
    }
    router.broadcast('mcp-help', { title: page.title, text });
    return { article, title: page.title, shown: true };
   },
   onListening: () => {
    if (!runtime) return;
    state = 'running';
    if (remember) lib.saveSettings({ ui: { ...preferences(), privateMcpPort: port } });
  },onError:e=>{error=e.message;stop();}});}
  catch(e){error=(e as Error).message;stop();}
  return status();
 };
 router.post('/api/mcp/control/start', req => start(req.body?.port, true));
 // Reconnect only a port previously enabled for this private desktop profile.
 if (validPort(savedPort) && process.env.RURU_ELECTRON === '1') start(savedPort, false);
 return Object.assign(stop, {
  assistantConnection: () => runtime && state === 'running' ? { port, token } : undefined,
 });
}
