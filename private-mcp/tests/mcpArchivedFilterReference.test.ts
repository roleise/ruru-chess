import {describe,expect,it} from 'vitest';
import {parseGames} from '../src/core/pgn.ts';
import {compileFilter} from '../mcp/filterset.ts';
import type {GameRow} from '../src/server/db/store.ts';
import reference from './fixtures/filter-reference-2026-12-20.json';

// Synthetic fixture and recorded ChessRoller results from the 20 December comparison.
const data = [
 ['A','1. e4 e5 2. Nf3 Nc6 *'],
 ['B','1. e4 c5 2. Nc3 *'],
 ['C','1. d4 d5 2. c4 e6 *'],
 ['D','1. e4 e5 (1... c5 2. Nc3) 2. Nf3 *'],
 ['E','1... Kd7 *','4k3/8/8/3n4/5p2/4P3/8/K7 b - - 0 1'],
 ['F','1... Kd7 *','4k3/8/8/3n4/5p2/4P3/2N5/K7 b - - 0 1'],
 ['G','1... Kd7 *','4k3/8/8/n7/7p/4P3/8/K7 b - - 0 1'],
 ['H','1... Kd7 *','4k3/8/8/3n1n2/5p2/4P3/8/K7 b - - 0 1'],
];
const games=parseGames(data.map(([id,moves,fen])=>`[White "Fixture ${id}"]\n[Black "Synthetic"]\n[Event "MCP Filter Reference"]\n[Result "*"]\n${fen?`[SetUp "1"]\n[FEN "${fen}"]\n`:''}\n${moves}`).join('\n\n'));
const row:GameRow={id:1,white:'',black:'',welo:0,belo:0,event:'',site:'',date:0,round:'',result:0,eco:'',plies:0,annotator:'',flags:0};
describe('recorded filter reference results',()=>{
  it.each(reference)('$name',({filterSet,expected})=>{
    const matches=compileFilter(filterSet);
    expect(games.every(g=>!g.error)).toBe(true);
    expect(games.filter(({game})=>matches(row,game)).map(({game})=>game.headers.White).sort()).toEqual(expected);
  });
});
