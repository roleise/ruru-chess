import { randomBytes } from 'node:crypto';
import type { Router, Req } from './http.ts';
import type { Library } from './library.ts';
import type { AnalysisManager } from './analysis.ts';
import { registerTestMcp, type NativeMcpOptions } from '../../private-mcp/mcp/live-server.ts';

type BridgeHandler = (req: Req) => unknown | Promise<unknown>;
type Runtime = ReturnType<typeof registerTestMcp>;

/** Serve the desktop's real tabs. The isolated test worker remains a separate entry point. */
export function registerNativeMcpManager(router:Router,lib:Library,analysis:AnalysisManager, invalidateViews:(id:string)=>void, myGames:Parameters<typeof registerTestMcp>[5], options:Pick<NativeMcpOptions,'listSync'|'sync'|'category'|'view'>) {
 let state:'stopped'|'starting'|'running'|'stopping'='stopped',port=29173,token='',error='';
 let runtime:Runtime|undefined;
 const bridge=new Map<string,BridgeHandler>();
 const tablebasePath=()=>{const v=(lib.settings.ui as Record<string,unknown>|undefined)?.mcpTablebasePath;return typeof v==='string'?v:'';};
 const status=()=>({state,port,error,renderer:'electron',tablebasePath:tablebasePath(),endpoint:state==='running'?`http://127.0.0.1:${port}/mcp`:''});
 const stop=()=>{const current=runtime;runtime=undefined;bridge.clear();token='';state='stopped';current?.();};
 // The board hook can register while the HTTP MCP endpoint is stopped and will
 // heartbeat again when it starts. Only the authenticated HTTP endpoint issues commands.
 router.get('/api/mcp-board/status',()=>({enabled:true}));
 for(const name of ['heartbeat','reply'])router.post('/api/mcp-board/'+name,req=>bridge.get(req.path)?.(req)??{ok:false});
 router.get('/api/mcp/control',status);
 router.post('/api/mcp/control/token',()=>({token}));
 router.get('/api/mcp/control/filter/:dbId',req=>runtime?.filterSnapshot(req.params.dbId)??{available:false});
 router.post('/api/mcp/control/stop',()=>{stop();return status();});
 router.post('/api/mcp/control/start',req=>{
  if(runtime)return status();
  const requested=req.body?.port;if(!Number.isInteger(requested)||requested<1024||requested>65535)throw new Error('Invalid TCP port');
  port=requested;error='';token=randomBytes(32).toString('hex');state='starting';
  // Runtime bridge only needs these three Router methods. The type assertion
  // bridges the identical shared types compiled in the private worker tree.
  const localRouter={get:(path:string,fn:BridgeHandler)=>bridge.set(path,fn),post:(path:string,fn:BridgeHandler)=>bridge.set(path,fn),broadcast:(type:string,data:unknown)=>router.broadcast(type,data)} as unknown as Parameters<typeof registerTestMcp>[0];
  try {runtime=registerTestMcp(localRouter,analysis as unknown as Parameters<typeof registerTestMcp>[1],()=>lib.settings.defaultEngine??'',lib as unknown as Parameters<typeof registerTestMcp>[3],invalidateViews,myGames,{...options,port,token,onListening:()=>{if(runtime)state='running';},onError:e=>{error=e.message;stop();}});}
  catch(e){error=(e as Error).message;stop();}
  return status();
 });
 return stop;
}
