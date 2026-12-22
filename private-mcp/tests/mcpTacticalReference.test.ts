import {describe,expect,it} from 'vitest';
import {parseGames} from '../src/core/pgn.ts';
import {compileFilter} from '../mcp/filterset.ts';
import type {GameRow} from '../src/server/db/store.ts';
import groups from './fixtures/tactical-reference-2026-12-21.json';
import contexts from './fixtures/context-reference-2026-12-21.json';

type ReferenceCase = {name:string; filterSet:unknown; expected?:string[]; error?:boolean};
const row = {id:1,white:'',black:'',plies:0} as GameRow;
for (const group of [...groups,...contexts]) {
 const games=parseGames(group.pgn);
 describe('ChessRoller tactical reference: '+group.name,()=>{
  it.each(group.cases as ReferenceCase[])('$name', test=>{
   if (test.error) {
    expect(()=>compileFilter(test.filterSet)).toThrow();
    return;
   }
   const matches=compileFilter(test.filterSet);
   expect(games.every(game=>!game.error)).toBe(true);
   expect(games.filter(({game})=>matches(row,game)).map(({game})=>game.headers.White).sort()).toEqual(test.expected);
  });
 });
}
