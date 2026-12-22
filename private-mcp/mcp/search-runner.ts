import {Worker} from 'node:worker_threads';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type {SearchArgs} from './search.ts';
export type SearchResult={ids:number[];filterSet:unknown;exportable:boolean;requestedPlayer?:string};
export function runSearchWorker(file:string,args:SearchArgs,timeoutMs=30000):Promise<SearchResult>{
 return new Promise((resolve,reject)=>{
  const tempDir=fs.mkdtempSync(path.join(os.tmpdir(),'ruru-mcp-search-'));
  const worker=new Worker(new URL('./search-worker.ts',import.meta.url),{workerData:{file,args,tempDir},resourceLimits:{maxOldGenerationSizeMb:384}});
  let done=false;const finish=(error?:Error,result?:SearchResult)=>{if(done)return;done=true;clearTimeout(timer);void worker.terminate().then(()=>{try{fs.rmSync(tempDir,{recursive:true,force:true});}catch(e){reject(e);return;}if(error)reject(error);else resolve(result!);},e=>{try{fs.rmSync(tempDir,{recursive:true,force:true});}catch{}reject(e);});};
  const timer=setTimeout(()=>finish(new Error('Search exceeded isolated time limit')),timeoutMs);timer.unref();
  worker.once('message',(m:{ok:boolean;result?:SearchResult;error?:string})=>m.ok?finish(undefined,m.result):finish(new Error(m.error??'Search failed')));
  worker.once('error',e=>finish(e instanceof Error?e:new Error(String(e))));worker.once('exit',code=>{if(!done)finish(new Error(`Search worker exited (${code})`));});
 });
}
