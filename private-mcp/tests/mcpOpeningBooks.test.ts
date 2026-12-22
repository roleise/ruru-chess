import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {describe,it,expect} from 'vitest';
import {buildBuiltinBook,openingBookMoves,listOpeningBooks,openingBookKey} from '../mcp/opening-books.ts';
import {bookMoves,polyglotKey,polyglotMove,writeBook} from '../src/server/book.ts';
import {Position,START_FEN} from '../src/core/chess.ts';

describe('MCP opening books',()=>{
  it('builds a legal Polyglot repertoire from the bundled CC0 opening format',()=>{
    const home=fs.mkdtempSync(path.join(os.tmpdir(),'mcp-book-test-'));
    try{
      const file=path.join(home,'test.bin');
      expect(buildBuiltinBook('eco\tname\tpgn\nA00\tOne\t1. e4 e5\nA00\tTwo\t1. e4 c5\nA00\tInvalid\t1. d4 e4',file)).toBe(3);
      expect(bookMoves(file,START_FEN).map(move=>[move.san,move.weight])).toEqual([['e4',2]]);
    }finally{fs.rmSync(home,{recursive:true,force:true});}
  });
  it('offers an independent built-in book and actually selects a configured custom book',()=>{
    const home=fs.mkdtempSync(path.join(os.tmpdir(),'mcp-book-test-'));
    try{
      const file=path.join(home,'custom.bin'),pos=Position.fromFen(START_FEN);
      writeBook(file,[{key:polyglotKey(pos),move:polyglotMove(pos.parseSan('a3')),weight:1}]);
      const books=listOpeningBooks(file,home);
      expect(books[0]).toMatchObject({key:'builtin',available:true,isDefault:false});expect(books[0].entries).toBe(296861);
      expect(books[1]).toMatchObject({key:'ruru-default-book',name:'custom',entries:1,isDefault:true});
      expect(openingBookMoves(file,'custom',START_FEN,home).map(move=>move.san)).toEqual(['a3']);
      expect(openingBookMoves(file,'builtin',START_FEN,home).map(move=>move.san)).toContain('e4');
      expect(()=>openingBookKey(file,'unknown')).toThrow('Unknown opening book');
    }finally{fs.rmSync(home,{recursive:true,force:true});}
  });
});
