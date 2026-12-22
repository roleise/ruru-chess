import {describe,it,expect} from 'vitest';
import {fromLichess,fromChesscom} from '../src/server/mygames.ts';
const pgn='[White "Synthetic A"]\n[Black "Synthetic B"]\n\n1. e4 e5 *';
describe('isolated provider response parsing',()=>{
 it('paginates Lichess and ignores non-standard variants',async()=>{const calls:string[]=[],pages:Array<{pgn:string[];last:number}>=[];const first=Array.from({length:100},(_,i)=>JSON.stringify({createdAt:i+1,variant:i===0?'chess960':'standard',pgn})).join('\n');
  await fromLichess('synthetic',0,(pgn,last)=>pages.push({pgn,last}),()=>false,async url=>{calls.push(url);return calls.length===1?first:JSON.stringify({createdAt:101,variant:'standard',pgn});});
  expect(calls).toHaveLength(2);expect(calls[0]).toContain('since=1');expect(calls[1]).toContain('since=101');expect(pages[0].pgn).toHaveLength(99);expect(pages[1].last).toBe(101);
 });
 it('filters Chess.com archive responses without contacting a service',async()=>{const calls:string[]=[],pages:Array<{pgn:string[];last:number}>=[];const now=Date.now(),since=now-24*3600*1000;const month=new Date(now).toISOString().slice(0,7).replace('-','/');
  const fetcher=async <T>(url:string):Promise<T|null>=>{calls.push(url);return (url.endsWith(month)?{games:[{end_time:Math.floor(now/1000),rules:'chess',pgn},{end_time:Math.floor(now/1000),rules:'bughouse',pgn}]}:{games:[]}) as T;};
  await fromChesscom('SYNTHETIC',since,(pgn,last)=>pages.push({pgn,last}),()=>false,fetcher);expect(calls.some(x=>x.includes('/player/synthetic/games/'))).toBe(true);expect(pages.flatMap(x=>x.pgn)).toEqual([pgn]);
 });
 it('does not advance Lichess checkpoint on a malformed or incomplete page',async()=>{
  for(const payload of ['{"createdAt":1',JSON.stringify({createdAt:1,variant:'standard'})]){
   const pages:unknown[]=[];await expect(fromLichess('synthetic',0,(games,last)=>pages.push({games,last}),()=>false,async()=>payload)).rejects.toThrow();expect(pages).toHaveLength(0);
  }
 });
 it('does not accept failed or incomplete Chess.com responses as successful pages',async()=>{
  const since=Date.now()-1000;
  for(const payload of [null,{games:[{rules:'chess',end_time:1}]}]){
   const pages:unknown[]=[];await expect(fromChesscom('synthetic',since,(games,last)=>pages.push({games,last}),()=>false,async <T>()=>payload as T|null)).rejects.toThrow();expect(pages).toHaveLength(0);
  }
 });
});

it('imports aborted Lichess games and retains a checkpoint before an active game',async()=>{
 const pgn='[Site "https://lichess.org/game/ABCD1234"]\n[Result "*"]\n\n1. e4 *';
 const pages:Array<{games:string[];last:number;pending?:boolean}>=[];
 const games=[{createdAt:10,variant:'standard',status:'aborted',pgn},{createdAt:11,variant:'standard',status:'started'},{createdAt:12,variant:'standard',status:'mate',pgn},{createdAt:13,variant:'fromPosition',status:'mate',pgn},{createdAt:14,variant:'chess960',status:'mate',pgn}];
 await fromLichess('synthetic',0,(games,last,pending)=>pages.push({games,last,pending}),()=>false,async url=>{
  expect(url).toContain('ongoing=true');expect(url).toContain('finished=true');return games.map(g=>JSON.stringify(g)).join('\n');
 });
 expect(pages).toEqual([{games:[pgn,pgn,pgn],last:10,pending:true}]);
});
