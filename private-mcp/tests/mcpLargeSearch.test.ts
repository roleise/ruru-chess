import {describe,it,expect} from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {GameDatabase} from '../src/server/db/store.ts';
import {parseGames} from '../src/core/pgn.ts';
import {encodeGame} from '../src/core/codec.ts';
import {runSearchWorker} from '../mcp/search-runner.ts';

describe('isolated MCP large search',()=>{
 it('searches 100001 synthetic games off-thread without changing database bytes',async()=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'ruru-mcp-large-')),file=path.join(dir,'synthetic.kbdb');
  try{
   const game=parseGames('[Event "Synthetic"]\n[White "Synthetic White"]\n[Black "Synthetic Black"]\n[Result "*"]\n\n1. e4 e5 *')[0].game;
   const enc=encodeGame(game),row={headers:game.headers,tokens:enc.tokens,comments:enc.comments.length?enc.comments:null,fen:null,flags:enc.flags,plies:game.plyCount()};
   const db=new GameDatabase(file,{create:true});try{db.beginBulk();for(let start=1;start<=100001;start+=1000)db.insertBatch(Array(Math.min(1000,100002-start)).fill(row),start);db.endBulk();}finally{db.close();}
   const hash=()=>createHash('sha256').update(fs.readFileSync(file)).digest('hex'),before=hash(),filesBefore=fs.readdirSync(dir).sort();let ticks=0;const ticker=setInterval(()=>ticks++,5);
   let result;try{result=await runSearchWorker(file,{player:'Synthetic White'},60000);}finally{clearInterval(ticker);}
   expect(result.ids).toHaveLength(100001);expect(result.ids[0]).toBe(1);expect(result.ids.at(-1)).toBe(100001);expect(ticks).toBeGreaterThan(0);
   const tempBefore=fs.readdirSync(os.tmpdir()).filter(x=>x.startsWith('ruru-mcp-search-')).sort();
   await expect(runSearchWorker(file,{player:'Synthetic White'},1)).rejects.toThrow('time limit');
   expect(fs.readdirSync(os.tmpdir()).filter(x=>x.startsWith('ruru-mcp-search-')).sort()).toEqual(tempBefore);
   expect(hash()).toBe(before);expect(fs.readdirSync(dir).sort()).toEqual(filesBefore);
  }finally{fs.rmSync(dir,{recursive:true,force:true});}
 },90000);
 it('reads committed WAL data without changing any source files',async()=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'ruru-mcp-wal-')),file=path.join(dir,'live.kbdb');const db=new GameDatabase(file,{create:true});
  try{
   const game=parseGames('[Event "Synthetic WAL"]\n[White "Synthetic White"]\n[Black "Synthetic Black"]\n[Result "*"]\n\n1. d4 d5 *')[0].game;const enc=encodeGame(game),row={headers:game.headers,tokens:enc.tokens,comments:enc.comments.length?enc.comments:null,fen:null,flags:enc.flags,plies:game.plyCount()};
   db.insertGame(row);db.db.exec('BEGIN');db.insertGame(row);
   const snapshot=()=>Object.fromEntries(fs.readdirSync(dir).sort().map(name=>[name,createHash('sha256').update(fs.readFileSync(path.join(dir,name))).digest('hex')]));
   const before=snapshot(),uncommitted=await runSearchWorker(file,{player:'Synthetic White'},60000);expect(uncommitted.ids).toHaveLength(1);expect(snapshot()).toEqual(before);
   db.db.exec('COMMIT');const committedBefore=snapshot(),committed=await runSearchWorker(file,{player:'Synthetic White'},60000);expect(committed.ids).toHaveLength(2);expect(snapshot()).toEqual(committedBefore);
  }finally{db.close();fs.rmSync(dir,{recursive:true,force:true});}
 },90000);
});
