import {spawnSync} from 'node:child_process';
import {describe,it,expect} from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {GameDatabase} from '../src/server/db/store.ts';
import {importAny} from '../src/server/db/importer.ts';

describe('MCP Scid compatibility',()=>{
 it('imports all Scid entries as visible games and recalculates standard opening codes',async()=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'mcp-scid-reference-'));
  const old=process.env.RURU_MCP_TEST;
  const db=new GameDatabase(path.join(dir,'target.kbdb'),{create:true});
  try {
   const script=fileURLToPath(new URL('../mcp/scid-fixture.ts',import.meta.url));
   const fixture=spawnSync(process.execPath,[script,dir],{encoding:'utf8'});
   expect(fixture.status,fixture.stderr).toBe(0);
   process.env.RURU_MCP_TEST='1';
   const result=await importAny(path.join(dir,'sample.si5'),db,path.join(dir,'target'),{skipIndex:true});
   expect(result.games).toBe(3);
   expect(db.count(false)).toBe(3);
   const rows=db.rows(db.allIds());
   expect(rows.map(r=>r.eco)).toEqual(['C40','D00','']);
   expect(rows.map(r=>r.result)).toEqual([1,2,3]);
  }finally{
   if(old===undefined)delete process.env.RURU_MCP_TEST;else process.env.RURU_MCP_TEST=old;
   db.close();fs.rmSync(dir,{recursive:true,force:true});
  }
 });
});
