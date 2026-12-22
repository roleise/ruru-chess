/** Isolated MCP compatibility prototype. Its only game is the synthetic fixture below. */
import { createServer } from 'node:http';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { McpServer, createMcpHandler } from '@modelcontextprotocol/server';
import { toNodeHandler } from '@modelcontextprotocol/node';
import { z } from 'zod';
import { parseGames, writeGame } from '../src/core/pgn.ts';
import { Position } from '../src/core/chess.ts';
import { UciEngine, type AnalysisUpdate } from '../src/server/engine.ts';
import type { GameNode } from '../src/core/game.ts';

const fixture = `[Event "Isolierter MCP-Test"]\n[Site "Test"]\n[Date "2026.01.01"]\n[Round "1"]\n[White "Test Weiss"]\n[Black "Test Schwarz"]\n[Result "*"]\n\n1. e4 {Ελληνικό κείμενο [%diag]} e5 2. Nf3 Nc6 (2... Nf6 {Variante bleibt}) 3. Bb5 a6 *`;
const dir = mkdtempSync(join(tmpdir(), 'ruru-mcp-fixture-'));
const fixtureFile = join(dir, 'fixture.pgn');
writeFileSync(fixtureFile, fixture, { mode: 0o600 });
const parsed = parseGames(fixture)[0];
if (!parsed || parsed.error) throw new Error('Invalid synthetic fixture');
const game = parsed.game;
let node = game.root;
let mode = 'library';
let running = false;
let update: AnalysisUpdate | null = null;
let engine: UciEngine | null = null;
let generation = 0;
const gameUri = 'ruru-test://fixture/1';
const session = 'test-session';
const key = (n: GameNode) => game.pathTo(n).map(x => String(x.parent!.children.indexOf(x))).join('.');
function find(k: string): GameNode {
 if (k === '') return game.root;
 if (!/^(0|[1-9]\d*)(\.(0|[1-9]\d*))*$/.test(k)) throw new Error('Invalid pathKey');
 let n = game.root;
 for (const i of k.split('.').map(Number)) { if (!n.children[i]) throw new Error('Unknown pathKey'); n = n.children[i]; }
 return n;
}
function check(id?: string) { if (id !== undefined && id !== session) throw new Error('Unknown sessionId'); }
function position(args: {allMoves?: boolean; includePgn?: boolean; includeVariations?: boolean}) {
 const p = Position.fromFen(node.fen);
 const main = game.mainline();
 const moves = main.map(n => ({ply:n.ply, san:n.san, pathKey:key(n)}));
 const result: Record<string, unknown> = {fen:node.fen,turn:p.turn===0?'w':'b',ply:node.ply,currentPathKey:key(node),moves,mainlineLength:moves.length,legalMoves:p.legalMoves().map(m=>p.san(m)),isGameOver:p.legalMoves().length===0,gameInfo:{standard:game.headers,extra:{}},lastMove:node.isRoot?null:node.san};
 if (args.includePgn) result.pgn=writeGame(game,{maxLine:0}).replace(/\{[^}]*\}/g, text => text.replace(/\r?\n/g, ' '));
 if (args.includeVariations) result.variations=game.allNodes().filter(n=>!n.isRoot&&!n.isMainline()).map(n=>({ply:n.ply,san:n.san,pathKey:key(n),parentPathKey:key(n.parent!)}));
 return result;
}
async function analyse() {
 if (!running || !engine) return;
 const fen=node.fen, ticket=++generation; update=null;
 void engine.analyse(fen,{infinite:true},1,u=>{if(ticket===generation && u.fen===node.fen) update=u;}).catch(err=>console.error('engine:',err.message));
}
const sid = {sessionId:z.string().optional()};
function server() {
 const s = new McpServer({name:'ruru-mcp-isolated-prototype',version:'0.1.0'});
 function tool(name:string,schema:any,fn:(a:any)=>unknown|Promise<unknown>) {
  s.registerTool(name,{description:'Isolierter Ruru-Test: '+name,inputSchema:schema},async (a:any)=>{
   try { const result=await fn(a); return {content:[{type:'text' as const,text:JSON.stringify(result)}]}; }
   catch(e) {return {isError:true,content:[{type:'text' as const,text:JSON.stringify({error:(e as Error).message})}]};}
  });
 }
 tool('list_sessions',z.object({}),()=>[{id:session,gameMode:mode,white:game.headers.White,black:game.headers.Black,event:game.headers.Event,gameUri,dbId:'test',busy:null,lastImport:null}]);
 tool('get_position',z.object({...sid,allMoves:z.boolean().optional(),includePgn:z.boolean().optional(),includeVariations:z.boolean().optional()}).strict(),a=>{check(a.sessionId);return position(a);});
 tool('go_to_move',z.object({...sid,pathKey:z.string()}).strict(),async a=>{check(a.sessionId);node=find(a.pathKey);await analyse();return {ok:true};});
 tool('set_mode',z.object({...sid,mode:z.enum(['library','annotation'])}).strict(),a=>{check(a.sessionId);mode=a.mode;return {mode};});
 tool('set_comment',z.object({...sid,pathKey:z.string(),comment:z.string()}).strict(),a=>{
  check(a.sessionId); if(mode!=='annotation') throw new Error('Annotation mode required');
  if(/[{}]/.test(a.comment)) throw new Error('PGN braces are not allowed');
  const n=find(a.pathKey); if(n.isRoot) throw new Error('Root comment not supported');
  const other=[...n.comment.matchAll(/\[%[^\]]+\]/g)].map(x=>x[0]).filter(x=>x!=='[%diag]'&&!a.comment.includes(x));
  n.comment=[a.comment,...other].filter(Boolean).join(' ');return {ok:true};
 });
 tool('save_game',z.object({...sid}).strict(),a=>{check(a.sessionId);writeFileSync(fixtureFile,writeGame(game,{maxLine:0}),{mode:0o600});return {result:'updated',uri:gameUri};});
 tool('list_kibitzers',z.object(sid).strict(),a=>{check(a.sessionId);return {kibitzer:running?'running':'stopped',kibitzers:[{engineKey:'test-stockfish',name:'Stockfish',enabled:true,roles:['primary'],state:running?'thinking':'ready',options:{}}]};});
 tool('start_kibitzer',z.object(sid).strict(),async a=>{check(a.sessionId);if(!engine){engine=new UciEngine('/opt/homebrew/bin/stockfish');await engine.start();} if(!running){running=true;await analyse();}return {ok:true};});
 tool('stop_kibitzer',z.object(sid).strict(),async a=>{check(a.sessionId);running=false;generation++;if(engine)await engine.stop();return {ok:true};});
 tool('get_analysis',z.object(sid).strict(),a=>{check(a.sessionId);return {fen:node.fen,searching:running,engines:[{name:'Stockfish',primary:true,enabled:true,lines:(update?.fen===node.fen?update.lines:[]).map(l=>({multipv:l.multipv,depth:l.depth,nodes:l.nodes,scoreWhite:{cp:l.cp,mate:l.mate},moves:l.san}))}]};});
 return s;
}
const mcp=createMcpHandler(server,{legacy:'stateless'});
const handler=toNodeHandler(mcp);
const http=createServer((req,res)=>{
 if(req.url!=='/mcp'||req.headers.origin || !/^127\.0\.0\.1:\d+$/.test(req.headers.host ?? '')){res.writeHead(403);res.end();return;}
 void handler(req,res);
});
http.listen(0,'127.0.0.1',()=>{const addr=http.address();if(addr&&typeof addr!=='string') console.log(JSON.stringify({port:addr.port,fixtureFile}));});
async function shutdown(){running=false;generation++;if(engine)await engine.quit();await mcp.close();http.close();}
process.on('SIGTERM',()=>void shutdown());
