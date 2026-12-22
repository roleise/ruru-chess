import fs from 'node:fs';
import path from 'node:path';
import type {EngineConfig} from '../src/server/library.ts';

// A server-managed snapshot is copied from the owning Ruru profile before
// engine discovery. Preserve the actual UCI executables, names, aliases and
// options, excluding file-writing options and keeping settings isolated.
export function managedEngineSettings(home:string,file:string|undefined):{engines:EngineConfig[];defaultEngine:string|null}|undefined {
  if(!file)return undefined;
  const real=fs.realpathSync(file);
  if(!real.startsWith(fs.realpathSync(home)+path.sep))throw Error('Engine snapshot outside isolated home');
  const data=JSON.parse(fs.readFileSync(real,'utf8')) as {engines:EngineConfig[];defaultEngine:string|null};
  if(!Array.isArray(data.engines))throw Error('Invalid engine snapshot');
  const ids=new Set<string>();
  const engines=data.engines.map(engine=>{
    if(!engine||typeof engine.id!=='string'||!engine.id||ids.has(engine.id)||typeof engine.name!=='string'||typeof engine.path!=='string'||!path.isAbsolute(engine.path)||!engine.options||typeof engine.options!=='object'||Array.isArray(engine.options)|| (engine.args&&(!Array.isArray(engine.args)||engine.args.some(arg=>typeof arg!=='string'))))throw Error('Invalid configured engine');
    ids.add(engine.id);
    const options=Object.fromEntries(Object.entries(engine.options).filter(([name,value])=>!['__proto__','constructor','prototype'].includes(name)&&(!/file|path/i.test(name)||/^(EvalFile(Small)?|WeightsFile|SyzygyPath)$/i.test(name))&&(['string','number','boolean'].includes(typeof value))));
    return {...engine,options};
  });
  return {engines,defaultEngine:engines.some(e=>e.id===data.defaultEngine)?data.defaultEngine:engines[0]?.id??null};
}
