import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {Position,START_FEN} from '../src/core/chess.ts';
import {bookMoves,polyglotKey,polyglotMove,writeBook} from '../src/server/book.ts';

// Derive a standalone Polyglot repertoire from Ruru's bundled CC0 ECO lines.
// A weight represents the number of opening lines containing that move.
export function buildBuiltinBook(tsv:string,file:string):number {
  const entries=new Map<string,{key:bigint;move:number;weight:number}>();
  for(const line of tsv.split(/\r?\n/).slice(1)){
    const pgn=line.split('\t')[2];if(!pgn)continue;
    const position=Position.fromFen(START_FEN), moves=[];
    let valid=true;
    for(const san of pgn.split(/\s+/)){
      if(!san||/^\d+\.+$/.test(san))continue;
      const move=position.parseSan(san);if(!move){valid=false;break;}
      moves.push({key:polyglotKey(position),move:polyglotMove(move)});position.makeMove(move);
    }
    if(!valid)continue;
    for(const move of moves){const key=`${move.key}:${move.move}`;const entry=entries.get(key);if(entry)entry.weight++;else entries.set(key,{...move,weight:1});}
  }
  return writeBook(file,[...entries.values()]);
}
function availableBook(home:string,file:string|undefined,native=false){
  if(!file)return undefined;
  try{const real=fs.realpathSync(file);if(!native&&!real.startsWith(fs.realpathSync(home)+path.sep))return undefined;const stat=fs.statSync(real);if(!stat.isFile()||!stat.size||stat.size>64*1024*1024||stat.size%16)return undefined;return {file:real,entries:stat.size/16};}catch{return undefined;}
}
function builtinBook(home:string){
  const file=path.join(home,'.ruru-mcp-builtin-book-v2.bin');
  let book=availableBook(home,file);
  if(!book){
    const temporary=path.join(home,`.ruru-mcp-builtin-${process.pid}.tmp`);
    try{
      const bundled=new URL('../src/data/mcp-opening-book.bin',import.meta.url);
      if(fs.existsSync(bundled))fs.copyFileSync(bundled,temporary);
      else buildBuiltinBook(fs.readFileSync(new URL('../src/data/openings.tsv',import.meta.url),'utf8'),temporary);
      fs.renameSync(temporary,file);
    }finally{fs.rmSync(temporary,{force:true});}
    book=availableBook(home,file);
  }
  if(!book)throw Error('Built-in opening book unavailable');return book;
}
export function openingBookKey(configured:string|undefined,requested?:string):string|undefined {
  if(requested===undefined||requested==='builtin')return requested;
  if(configured&&[ 'ruru-default-book',path.basename(configured),path.parse(configured).name ].includes(requested))return 'ruru-default-book';
  throw Error('Unknown opening book');
}
export function listOpeningBooks(configured:string|undefined,home=fs.realpathSync(os.homedir()),native=false) {
  const custom=availableBook(home,configured,native),builtin=builtinBook(home);
  return [{key:'builtin',name:'Built-in',format:'polyglot',isDefault:!custom,available:true,entries:builtin.entries},...(configured?[{key:'ruru-default-book',name:path.parse(configured).name,format:'polyglot',isDefault:Boolean(custom),available:Boolean(custom),entries:custom?.entries??null}]:[])];
}
export function openingBookMoves(configured:string|undefined,requested:string|undefined,fen:string,home=fs.realpathSync(os.homedir()),native=false) {
  const key=openingBookKey(configured,requested),custom=availableBook(home,configured,native);
  if(key==='ruru-default-book'&&!custom)throw Error('Configured opening book unavailable');
  const selected=key==='builtin'||!custom?builtinBook(home):custom;
  return bookMoves(selected.file,fen);
}
