import {describe,it,expect} from 'vitest';
import {parseGames} from '../src/core/pgn.ts';
import {Position} from '../src/core/chess.ts';
import {compileFilter} from '../mcp/filterset.ts';
import type {GameRow} from '../src/server/db/store.ts';
const pieces=['wp','wn','wb','wr','wq','wk','bp','bn','bb','br','bq','bk'];
const game=parseGames('[White "Synthetic"]\n[Black "Opponent"]\n\n1. e4 e5 (1... c5) 2. Nf3 *')[0].game;
const row:GameRow={id:1,white:'Synthetic',black:'Opponent',welo:0,belo:0,event:'',site:'',date:0,round:'',result:0,eco:'',plies:3,annotator:'',flags:0};
describe('isolated MCP exact position filters',()=>{
 it('finds an exact position in the main line and enforces side to move',()=>{const p=Position.start();p.makeMove(p.parseSan('e4'));const block={type:'board',mode:'exact',position:p.fen(),pieces,sideToMove:'b'};expect(compileFilter({name:'',blocks:[block]})(row,game)).toBe(true);expect(compileFilter({name:'',blocks:[{...block,sideToMove:'w'}]})(row,game)).toBe(false);});
 it('finds positions in variations',()=>{const p=Position.start();p.makeMove(p.parseSan('e4'));p.makeMove(p.parseSan('c5'));const block={type:'board',mode:'exact',position:p.fen(),pieces,moveNumber:{min:2,max:2}};expect(compileFilter({name:'',blocks:[block]})(row,game)).toBe(true);});
 it('supports selected piece types, partial FEN patterns and exclusion at the same node',()=>{
  const position='8/8/8/8/4P3/8/8/8';
  const block={type:'board',mode:'contains',position,pieces:['wp'],sideToMove:'b'};
  const matches=(b:unknown)=>compileFilter({name:'',blocks:[b]})(row,game);
  expect(matches(block)).toBe(true);
  expect(matches({...block,mode:'exact'})).toBe(false); // other white pawns are still present
  expect(matches({...block,mode:'excludes'})).toBe(false); // every black-to-move node has the pawn on e4
  expect(matches({...block,mode:'excludes',sideToMove:'w'})).toBe(true); // the initial position
  expect(matches({...block,castling:{white:'both',black:'both'}})).toBe(true);
  expect(matches({...block,castling:{white:'none',black:'both'}})).toBe(false);
  expect(matches({...block,position:'8/8/8/8/8/8/8/4K3',pieces:['wk'],mode:'exact'})).toBe(true);
 });
 it('rejects invalid board patterns and unknown options',()=>{
  const base={type:'board',mode:'contains',position:Position.start().fen(),pieces};
  for(const block of [{...base,pieces:['xx']},{...base,position:'8/8/8'},{...base,castling:{white:'king'}},{...base,unknown:true},{type:'attacks'}]) {
   expect(()=>compileFilter({name:'',blocks:[block]})).toThrow();
  }
 });
});
