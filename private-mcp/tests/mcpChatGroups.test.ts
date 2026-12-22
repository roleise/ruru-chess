import {describe,expect,it} from 'vitest';
import {chatGroups,groupTools} from '../mcp/chat-groups.mjs';
import {compactTable,compactChatResult} from '../mcp/chat-compact.mjs';
import {positionFacts} from '../mcp/stdio.mjs';
import {descriptions} from '../mcp/tool-descriptions.ts';

describe('Model chat groups',()=>{
 it('covers exactly the original catalogue with no duplicate tools in a group',()=>{
  const union=new Set(Object.values(chatGroups).flat());
  expect([...union].sort()).toEqual(Object.keys(descriptions).sort());
  for(const [name,tools] of Object.entries(chatGroups)){expect(groupTools(name).size).toBe(tools.length);expect(tools.length).toBeLessThan(58);}
  expect(groupTools('analysis').has('get_analysis')).toBe(true);
  expect(groupTools('analysis').has('sync_source')).toBe(false);
  expect(groupTools('sync').has('search_players')).toBe(true);
  expect(()=>groupTools('unexpected')).toThrow('Unknown MCP chat group');
 });
});
describe('Lossless compact tables',()=>{
 const rows=[{uri:'db://source/1',white:'Alice',black:'Bob',date:null,result:'1-0'}, {uri:'db://source/2',white:'Bob',black:'Alice',date:'2025.01.01',result:'1/2-1/2'}];
 const result=(value:unknown)=>({content:[{type:'text',text:JSON.stringify(value)}]});
 const parsed=(value:ReturnType<typeof result>)=>JSON.parse(value.content[0].text);
 it('preserves ordered rows, identifiers, nulls and all result fields',()=>{
  const original={total:10,rows,hint:'Example'};
  const value=parsed(compactChatResult('get_games',result(original)));
  expect(value.total).toBe(10);expect(value.hint).toBe('Example');
  expect(value.rows.map((row:unknown[])=>Object.fromEntries(value.columns.map((column:string,index:number)=>[column,row[index]])))).toEqual(rows);
  expect(JSON.stringify(value).length).toBeLessThan(JSON.stringify(original).length);
 });
 it('keeps heterogeneous row shapes and errors unchanged',()=>{
  const mixed=[{id:'one',available:true},{id:'two'}];expect(compactTable(mixed)).toBe(mixed);
  const error={isError:true,content:[{type:'text',text:'failed'}]};expect(compactChatResult('get_games',error)).toBe(error);
 });
 it('keeps chess facts, moves, FEN and PGN, removing only derived redundant representations',()=>{
  const fen='7k/5Q2/6K1/8/8/8/8/8 w - - 0 1';const facts=positionFacts(fen)!;
  const original={fen,positionFacts:facts,board:'ASCII board',legalMoves:['Qf8#','Qg8+'],pgn:'1. Qf8# 1-0',variations:[]};
  const value=parsed(compactChatResult('get_position',result(original)));
  expect(value).toMatchObject({fen,legalMoves:original.legalMoves,pgn:original.pgn,variations:[],positionFacts:{pieceSquaresDe:facts.pieceSquaresDe,summaryDe:facts.summaryDe,mateInOneMoves:facts.mateInOneMoves}});
  expect(value.board).toBeUndefined();expect(value.positionFacts.pieceSquares).toBeUndefined();expect(value.positionFacts.summaryEn).toBeUndefined();expect(value.positionFacts.fen).toBeUndefined();
  const diagram=parsed(compactChatResult('render_diagram_svg',result({positionFacts:facts,markdown:'![board](http://127.0.0.1/image.png)'})));
  expect(diagram.positionFacts.fen).toBe(fen);expect(diagram.markdown).toContain('image.png');
 });
});
