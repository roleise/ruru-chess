import {describe,it,expect} from 'vitest';
import {parseGames} from '../src/core/pgn.ts';
import {compileMoveBlock} from '../mcp/move-filter.ts';
import {compileFilter} from '../mcp/filterset.ts';
import type {GameRow} from '../src/server/db/store.ts';
const game=parseGames('1. e4 d5 2. exd5 Qxd5 3. Nc3 (3. Bb5+ c6) *')[0].game;
describe('isolated MCP move filters',()=>{
 it('matches moves and capture restrictions including side and move number',()=>{
  expect(compileMoveBlock({type:'move',from:'e4',to:['d5'],pieces:['p'],capture:{match:'yes'},sideToMove:'w',moveNumber:{min:2,max:2}})(game)).toBe(true);
  expect(compileMoveBlock({type:'move',from:'e4',to:'d5',capture:{match:'no'}})(game)).toBe(false);
  expect(compileMoveBlock({type:'move',from:'e4',to:'d5',sideToMove:'b'})(game)).toBe(false);
 });
 it('finds check in variations and rejects unsupported tactics',()=>{
  expect(compileMoveBlock({type:'move',to:'b5',check:true})(game)).toBe(true);
  expect(compileMoveBlock({type:'move',to:'c3',check:true})(game)).toBe(false);
  expect(()=>compileMoveBlock({type:'move',pin:{mode:'creates',side:'invalid'}})).toThrow('Unsupported');
  expect(()=>compileMoveBlock({type:'move',capture:{match:'no',material:'wins'}})).toThrow('Invalid');
 });
 it('matches captured piece types, en passant and checkmate',()=>{
  expect(compileMoveBlock({type:'move',from:'d8',to:'d5',capture:{match:'yes',pieces:['p']}})(game)).toBe(true);
  expect(compileMoveBlock({type:'move',from:'e4',capture:{match:'yes',pieces:['n']}})(game)).toBe(false);
  const ep=parseGames('1. e4 a6 2. e5 d5 3. exd6 *')[0].game;
  expect(compileMoveBlock({type:'move',to:'d6',capture:{match:'yes',pieces:['p']}})(ep)).toBe(true);
  const mate=parseGames('1. f3 e5 2. g4 Qh4# 0-1')[0].game;
  expect(compileMoveBlock({type:'move',gameEnd:'checkmate'})(mate)).toBe(true);
  expect(compileMoveBlock({type:'move',gameEnd:'stalemate'})(mate)).toBe(false);
 });
 it('distinguishes direct, discovered and double checks',()=>{
  const prefix='[SetUp "1"]\n[FEN "4k3/8/8/8/8/8/4B3/K3R3 w - - 0 1"]\n\n';
  const discovered=parseGames(prefix+'1. Bd3+ *')[0].game;
  const double=parseGames(prefix+'1. Bb5+ *')[0].game;
  expect(compileMoveBlock({type:'move',check:'discovered'})(discovered)).toBe(true);
  expect(compileMoveBlock({type:'move',check:'direct'})(discovered)).toBe(false);
  expect(compileMoveBlock({type:'move',check:'double'})(discovered)).toBe(false);
  expect(compileMoveBlock({type:'move',check:'direct'})(double)).toBe(true);
  expect(compileMoveBlock({type:'move',check:'discovered'})(double)).toBe(true);
  expect(compileMoveBlock({type:'move',check:'double'})(double)).toBe(true);
 });
 it('distinguishes existing king forks from newly created non-king forks',()=>{
  const fork=parseGames('[SetUp "1"]\n[FEN "8/8/3q1k2/8/8/2N5/8/K7 w - - 0 1"]\n\n1. Ne4+ *')[0].game;
  expect(compileMoveBlock({type:'move',fork:{mode:'creates',targets:['q','k']}})(fork)).toBe(false);
  expect(compileMoveBlock({type:'move',fork:{mode:'has',targets:['q','k']}})(fork)).toBe(true);
  expect(compileFilter({name:'fork',blocks:[{type:'move',fork:{mode:'has',targets:['q','k']}}]})({id:1} as GameRow,fork)).toBe(true);
  expect(compileMoveBlock({type:'move',fork:{mode:'has',targets:['q']}})(fork)).toBe(false);
  expect(()=>compileMoveBlock({type:'move',fork:{mode:'creates',minTargets:1}})).toThrow();
 });
 it('detects opponent line pins and skewers with target restrictions',()=>{
  const pin=parseGames('[SetUp "1"]\n[FEN "4k3/8/2n5/8/8/8/8/K4B2 w - - 0 1"]\n\n1. Bb5 *')[0].game;
  expect(compileMoveBlock({type:'move',pin:{mode:'creates',front:['n'],rear:['k']}})(pin)).toBe(true);
  expect(compileMoveBlock({type:'move',skewer:{mode:'has'}})(pin)).toBe(false);
  const skewer=parseGames('[SetUp "1"]\n[FEN "q7/k7/8/8/8/8/7K/1R6 w - - 0 1"]\n\n1. Ra1+ *')[0].game;
  expect(compileMoveBlock({type:'move',skewer:{mode:'creates',front:['k'],rear:['q']}})(skewer)).toBe(true);
  expect(compileMoveBlock({type:'move',pin:{mode:'has'}})(skewer)).toBe(false);
 });
});
