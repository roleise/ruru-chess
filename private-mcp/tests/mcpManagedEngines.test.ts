import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {describe,expect,it} from 'vitest';
import {managedEngineSettings} from '../mcp/managed-engines.ts';

describe('owner engine snapshot',()=>{
 it('retains engine keys, names, options and selected default without copying file-writing options',()=>{
  const home=fs.mkdtempSync(path.join(os.tmpdir(),'mcp-engines-test-'));
  try{
   const file=path.join(home,'engines.json');fs.writeFileSync(file,JSON.stringify({engines:[{id:'one',name:'Configured Stockfish',path:'/test/stockfish',options:{Threads:2,Hash:128,'Debug Log File':'/tmp/owner.log',EvalFile:'network.nnue'}}],defaultEngine:'one'}));
   expect(managedEngineSettings(home,file)).toEqual({engines:[{id:'one',name:'Configured Stockfish',path:'/test/stockfish',options:{Threads:2,Hash:128,EvalFile:'network.nnue'}}],defaultEngine:'one'});
  }finally{fs.rmSync(home,{recursive:true,force:true});}
 });
});
