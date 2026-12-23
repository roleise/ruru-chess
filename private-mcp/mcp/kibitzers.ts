/** Multi-engine kibitzers for the isolated MCP test profile only. */
import type {Library,EngineConfig} from '../src/server/library.ts';
import {probeEngine,type AnalysisManager} from '../src/server/analysis.ts';
import type {AnalysisUpdate,EngineIdentity} from '../src/server/engine.ts';
import {Position} from '../src/core/chess.ts';

type Slot={key:string;enabled:boolean;primary:boolean;overrides:Record<string,string>;latest:(AnalysisUpdate & {engine?:string})|null};
type Group={slots:Slot[];running:boolean;generation:number;searchFen:string|null;searchMoves:string[]};
type Saved={key:string;primary:boolean;overrides:Record<string,string>};
export class TestKibitzers {
 private groups=new Map<string,Group>();private owners=new Map<string,{sid:string;key:string}>();private identities=new Map<string,{signature:string;identity:EngineIdentity}>();private probing=new Map<string,Promise<EngineIdentity>>();
 private lib:Library;private analysis:AnalysisManager;private defaultEngine:()=>string;private saveOwnerOptions?:(id:string,params:Record<string,string>)=>Promise<unknown>;
 constructor(lib:Library,analysis:AnalysisManager,defaultEngine:()=>string,saveOwnerOptions?:(id:string,params:Record<string,string>)=>Promise<unknown>){this.lib=lib;this.analysis=analysis;this.defaultEngine=defaultEngine;this.saveOwnerOptions=saveOwnerOptions;}
 private engine(key:string):EngineConfig {const e=this.lib.settings.engines.find(x=>x.id===key||x.name===key);if(!e)throw new Error('Unknown engine');return e;}
 private group(sid:string):Group {
  let g=this.groups.get(sid);if(g)return g;
  const ui=(this.lib.settings.ui??{}) as Record<string,unknown>;const raw=Array.isArray(ui.mcpTestKibitzers)?ui.mcpTestKibitzers:[];
  let saved=raw.filter((v):v is Saved=>!!v&&typeof v==='object'&&typeof (v as Saved).key==='string'&&this.lib.settings.engines.some(e=>e.id===(v as Saved).key)).slice(0,4);
  if(!saved.length){const key=this.defaultEngine()||this.lib.settings.engines[0]?.id;if(!key)throw new Error('No default engine');saved=[{key,primary:true,overrides:{}}];}
  g={slots:saved.map(x=>({key:x.key,primary:Boolean(x.primary),enabled:true,overrides:{...(x.overrides??{})},latest:null})),running:false,generation:0,searchFen:null,searchMoves:[]};
  if(!g.slots.some(x=>x.primary))g.slots[0].primary=true;this.groups.set(sid,g);return g;
 }
 private persist(g:Group):void {const ui=(this.lib.settings.ui??{}) as Record<string,unknown>;this.lib.saveSettings({ui:{...ui,mcpTestKibitzers:g.slots.map(s=>({key:s.key,primary:s.primary,overrides:s.overrides}))}});}
 private id(sid:string,key:string){return `mcp-engine:${sid}:${key}`;}
 private slot(g:Group,key?:string){const s=key?g.slots.find(x=>x.key===key||this.engine(x.key).name===key):g.slots.find(x=>x.primary);if(!s)throw new Error('Kibitzer not found');return s;}
 onUpdate(id:string,u:AnalysisUpdate & {engine?:string}){const owner=this.owners.get(id);if(!owner)return;const slot=this.groups.get(owner.sid)?.slots.find(s=>s.key===owner.key);if(slot)slot.latest=u;}
 list(sid:string){const g=this.group(sid);return {kibitzer:g.running?'running':'stopped',kibitzers:g.slots.map(s=>{const e=this.engine(s.key);return {engineKey:s.key,name:e.name,enabled:s.enabled,roles:s.primary?['primary']:[],state:g.running&&s.enabled?'thinking':'ready',options:Object.fromEntries(Object.entries({...e.options,...s.overrides}).map(([k,v])=>[k,String(v)]))};})};}
 async start(sid:string,fen:string){const g=this.group(sid);if(g.searchFen!==fen){g.searchFen=null;g.searchMoves=[];}g.running=true;const generation=++g.generation;try{for(const s of g.slots){if(!g.running||g.generation!==generation)break;if(!s.enabled)continue;const id=this.id(sid,s.key);this.owners.set(id,{sid,key:s.key});s.latest=null;const defaults=this.engine(s.key).options??{};const options=Object.fromEntries(Object.entries({...defaults,...s.overrides}).map(([key,value])=>[key,String(value)]));const multi=Math.max(1,Math.min(5,Number(options.MultiPV??1)||1));delete options.MultiPV;await this.analysis.start(id,s.key,fen,multi,options,g.searchMoves);if(!g.running)await this.analysis.stop(id);}}catch(e){if(g.generation===generation)await this.stop(sid);throw e;}}
 async stop(sid:string){const g=this.groups.get(sid);if(!g)return;g.running=false;g.generation++;await Promise.all(g.slots.map(s=>this.analysis.stop(this.id(sid,s.key))));}
 close(sid:string){const g=this.groups.get(sid);if(!g)return;g.running=false;g.generation++;for(const s of g.slots){const id=this.id(sid,s.key);this.analysis.close(id);this.owners.delete(id);}this.groups.delete(sid);}
 closeAll(){for(const sid of [...this.groups.keys()])this.close(sid);}
 analysisFor(sid:string,fen:string){const g=this.group(sid);return {fen,kibitzer:g.running?'running':'stopped',searching:g.running,engines:g.slots.map(s=>({engineKey:s.key,name:this.engine(s.key).name,primary:s.primary,enabled:s.enabled,searching:g.running&&s.enabled,lines:(s.latest?.fen===fen?s.latest.lines:[]).map(l=>({multipv:l.multipv,depth:l.depth,nodes:l.nodes,scoreWhite:{...(l.cp===null?{}:{cp:l.cp}),...(l.mate===null?{}:{mate:l.mate})},...(l.wdlWhite?{wdlWhite:l.wdlWhite}:{}),moves:l.san}))}))};}
 async add(sid:string,key:string,fen:string){const g=this.group(sid),e=this.engine(key);if(g.slots.some(s=>s.key===e.id))throw new Error('Engine already added');if(g.slots.length>=4)throw new Error('At most four kibitzers');g.slots.push({key:e.id,primary:false,enabled:true,overrides:{},latest:null});this.persist(g);if(g.running)await this.start(sid,fen);}
 async remove(sid:string,key:string){const g=this.group(sid),s=this.slot(g,key);if(s.primary)throw new Error('Cannot remove primary');const id=this.id(sid,s.key);this.analysis.close(id);this.owners.delete(id);g.slots=g.slots.filter(x=>x!==s);this.persist(g);}
 role(sid:string,key:string){const g=this.group(sid),s=this.slot(g,key);if(!s.enabled)throw new Error('Cannot make a paused engine primary');for(const x of g.slots)x.primary=x===s;this.persist(g);}
 async enabled(sid:string,key:string,enabled:boolean,fen:string){const g=this.group(sid),s=this.slot(g,key);if(s.primary&&!enabled)throw new Error('Cannot pause primary');s.enabled=enabled;if(!enabled){const id=this.id(sid,s.key);this.analysis.close(id);this.owners.delete(id);s.latest=null;}else if(g.running)await this.start(sid,fen);}
 async reset(sid:string,fen:string){const g=this.group(sid),wasRunning=g.running;for(const s of g.slots){const id=this.id(sid,s.key);this.analysis.close(id);this.owners.delete(id);}const key=this.defaultEngine()||this.lib.settings.engines[0]?.id;if(!key)throw new Error('No default engine');g.slots=[{key,primary:true,enabled:true,overrides:{},latest:null}];g.searchFen=null;g.searchMoves=[];this.persist(g);if(wasRunning)await this.start(sid,fen);}
 private signature(e:EngineConfig){return JSON.stringify([e.path,e.args??[]]);}
 cachedIdentity(key:string):EngineIdentity|undefined {const e=this.engine(key),cached=this.identities.get(e.id);return cached?.signature===this.signature(e)?cached.identity:undefined;}
 async identity(key:string,catalogueTimeout?:number){
  const e=this.engine(key),signature=this.signature(e),cached=this.cachedIdentity(e.id);if(cached)return cached;
  const probeKey=e.id+':'+signature;let pending=this.probing.get(probeKey);
  if(!pending){pending=probeEngine(e.path,e.args??[],catalogueTimeout!==undefined?{identifyOnly:true,startupTimeoutMs:catalogueTimeout}:{}).then(identity=>{this.identities.set(e.id,{signature,identity});return identity;}).finally(()=>this.probing.delete(probeKey));this.probing.set(probeKey,pending);}
  return pending;
 }
 async engineCatalogue(includeOptions=false){
  const engines=[...this.lib.settings.engines];
  if(includeOptions){
   // Bound total duration and running child processes. Incomplete probes are explicitly marked, not invented.
   const deadline=Date.now()+16000;
   const pass=async(limit:number)=>{
    const pending=engines.filter(e=>!this.cachedIdentity(e.id)&&!this.probing.has(e.id+':'+this.signature(e)));let index=0;
    const probe=async()=>{while(index<pending.length){const remaining=deadline-Date.now()-1800;if(remaining<300)return;const e=pending[index++];try{await this.identity(e.id,Math.min(limit,remaining));}catch{ /* configured engine remains in inventory */ }}};
    await Promise.all(Array.from({length:Math.min(4,pending.length)},()=>probe()));
   };
   await pass(2500);
   // Slow-starting engines get one longer attempt with the remaining shared budget.
   await pass(8000);
  }
  return engines.map(e=>{const identity=this.cachedIdentity(e.id);const base={key:e.id,name:e.name,uciName:identity?.name??e.name,defaultParams:Object.fromEntries(Object.entries(e.options??{}).map(([k,v])=>[k,String(v)]))};
   if(!includeOptions)return base;
   return {...base,options:(identity?.options??[]).map(o=>({name:o.name,type:o.type,default:o.default==='<empty>'?'':o.default??null,min:o.min===undefined?null:String(o.min),max:o.max===undefined?null:String(o.max),vars:o.vars??null})),...(!identity?{optionsAvailable:false}:{})};});
 }
 async setOptions(sid:string,key:string|undefined,params:Record<string,string>,fen:string,guard:()=>Promise<unknown>){const g=this.group(sid),s=this.slot(g,key),i=await this.identity(s.key),next={...s.overrides};await guard();
  for(const [name,value] of Object.entries(params)){const option=i.options.find(o=>o.name.toLowerCase()===name.toLowerCase());if(!option||option.type==='button'||/file|path/i.test(name)||/[\r\n\x00]/.test(value)||value.length>256)throw new Error('Unsupported engine option');
   if(option.type==='spin'){const n=Number(value);if(!Number.isInteger(n)||(option.min!==undefined&&n<option.min)||(option.max!==undefined&&n>option.max)||(/threads/i.test(name)&&n>4)||(/hash/i.test(name)&&n>256)||(/multipv/i.test(name)&&n>5))throw new Error('Invalid or unsafe engine option');}
   if(option.type==='check'&&!['true','false'].includes(value.toLowerCase()))throw new Error('Invalid engine option');if(option.type==='combo'&&option.vars?.length&&!option.vars.includes(value))throw new Error('Invalid engine option');next[option.name]=value;
  }
  s.overrides=next;this.persist(g);if(g.running)await this.start(sid,fen);
 }
 async resetOptions(sid:string,key:string|undefined,fen:string){const g=this.group(sid),s=this.slot(g,key);s.overrides={};const id=this.id(sid,s.key);this.analysis.close(id);this.owners.delete(id);this.persist(g);if(g.running)await this.start(sid,fen);}
 async saveOptions(sid:string,key:string|undefined,fen:string){const g=this.group(sid),s=this.slot(g,key);if(Object.keys(s.overrides).length&&this.saveOwnerOptions)await this.saveOwnerOptions(s.key,{...s.overrides});const engines=this.lib.settings.engines.map(e=>e.id===s.key?{...e,options:{...e.options,...s.overrides}}:e);this.lib.saveSettings({engines});s.overrides={};this.persist(g);if(g.running)await this.start(sid,fen);}
 async restrict(sid:string,moves:string[],fen:string){const g=this.group(sid),p=Position.fromFen(fen),legal=p.legalMoves();const selected=moves.map(x=>{let m=0;try{m=/^[a-h][1-8][a-h][1-8][qrbn]?$/.test(x)?p.parseUci(x):p.parseSan(x);}catch{}if(!m||!legal.includes(m))throw new Error('Illegal search move');return p.moveToUci(m);});g.searchFen=selected.length&&new Set(selected).size<legal.length?fen:null;g.searchMoves=g.searchFen?[...new Set(selected)]:[];if(g.running)await this.start(sid,fen);}
 async restart(sid:string,key:string|undefined,fen:string){const g=this.group(sid),s=this.slot(g,key),id=this.id(sid,s.key);this.analysis.close(id);this.owners.delete(id);s.latest=null;if(g.running)await this.start(sid,fen);}
 isRunning(sid:string){return this.groups.get(sid)?.running??false;}
}
