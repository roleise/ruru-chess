// Build a standalone Polyglot database from the public Lichess broadcast PGN.
// Usage: zstd -dc source.pgn.zst | node scripts/build-mcp-opening-book.mjs
import fs from 'node:fs';
import readline from 'node:readline';
import {fileURLToPath} from 'node:url';
import {Position} from '../private-mcp/src/core/chess.ts';
import {parseGame} from '../private-mcp/src/core/pgn.ts';
import {polyglotKey,polyglotMove,writeBook} from '../private-mcp/src/server/book.ts';
import {buildBuiltinBook} from '../private-mcp/mcp/opening-books.ts';

const target=fileURLToPath(new URL('../private-mcp/src/data/mcp-opening-book.bin',import.meta.url));
const entries=new Map();
const seed=target+'.seed';
try {
 buildBuiltinBook(fs.readFileSync(new URL('../private-mcp/src/data/openings.tsv',import.meta.url),'utf8'),seed);
 const bytes=fs.readFileSync(seed);
 for(let offset=0;offset<bytes.length;offset+=16){
  const key=bytes.readBigUInt64BE(offset),move=bytes.readUInt16BE(offset+8),weight=bytes.readUInt16BE(offset+10);
  entries.set(`${key}:${move}`,{key,move,weight});
 }
} finally {fs.rmSync(seed,{force:true});}
let total=0,accepted=0,invalid=0;
function consume(pgn){
 if(!pgn.trim())return;
 total++;
 const white=Number(/\[WhiteElo "(\d+)"\]/.exec(pgn)?.[1]),black=Number(/\[BlackElo "(\d+)"\]/.exec(pgn)?.[1]);
 if(!(white>=1800&&black>=1800)||! /\[Result "(?:1-0|0-1|1\/2-1\/2)"\]/.test(pgn))return;
 const {game,error}=parseGame(pgn);
 if(error){invalid++;return;}
 if(!game.isStandardStart||game.headers.Variant&&game.headers.Variant!=='Standard')return;
 const moves=game.mainline().slice(0,32);
 if(!moves.length)return;
 accepted++;
 const position=Position.start();
 for(const node of moves){
  const key=polyglotKey(position),move=polyglotMove(node.move),id=`${key}:${move}`;
  const entry=entries.get(id);
  if(entry)entry.weight++;else entries.set(id,{key,move,weight:1});
  position.makeMove(node.move);
 }
}
let game=[];
for await(const line of readline.createInterface({input:process.stdin,crlfDelay:Infinity})){
 if(line.startsWith('[Event ')&&game.length){consume(game.join('\n'));game=[];}
 game.push(line);
}
if(game.length)consume(game.join('\n'));
if(!accepted)throw Error('No eligible broadcast games');
const count=writeBook(target,[...entries.values()]);
console.log(JSON.stringify({total,accepted,invalid,entries:count}));
