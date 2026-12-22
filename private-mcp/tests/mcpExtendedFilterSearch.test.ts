import {describe, expect, it} from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {GameDatabase} from '../src/server/db/store.ts';
import {parseGames} from '../src/core/pgn.ts';
import {encodeGame} from '../src/core/codec.ts';
import {runSearchWorker} from '../mcp/search-runner.ts';

describe('extended filter database search', () => {
  it('searches stored mainlines, sibling variations, and custom starting positions without changing source bytes', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ruru-mcp-extended-'));
    const file = path.join(dir, 'fixture.kbdb');
    try {
      const fixture = [
        '1. e4 e5 2. Nf3 Nc6 *',
        '1. e4 c5 2. Nc3 *',
        '1. e4 e5 (1... c5 2. Nc3) 2. Nf3 *',
        '[SetUp "1"]\n[FEN "4k3/8/8/3n4/5p2/4P3/8/K7 b - - 0 1"]\n\n1... Kd7 *',
      ];
      const db = new GameDatabase(file, {create:true});
      try {
        for (const pgn of fixture) {
          const game = parseGames(pgn)[0].game;
          const encoded = encodeGame(game);
          db.insertGame({headers:game.headers,tokens:encoded.tokens,comments:encoded.comments.length?encoded.comments:null,fen:game.startFen,flags:encoded.flags,plies:game.plyCount()});
        }
      } finally { db.close(); }
      const hash = () => createHash('sha256').update(fs.readFileSync(file)).digest('hex');
      const before = hash();
      const move = (from:string,to:string) => ({type:'move',from,to});
      const cases = [
        {block:{type:'sequence',moves:[move('e2','e4'),move('g1','f3')]},ids:[1,3]},
        {block:{type:'sequence',moves:[move('c7','c5'),move('g1','f3')]},ids:[]},
        {block:{type:'consecutive',color:'w',moves:[move('e2','e4'),move('c7','c5')]},ids:[2,3]},
        {block:{type:'and',blocks:[move('e2','e4'),{type:'move',to:'e4'}]},ids:[1,2,3]},
        {block:{type:'and',blocks:[move('e2','e4'),move('g1','f3')]},ids:[]},
        {block:{type:'attacks',attacks:{targetPiece:'p',targetColor:'w',square:'e3',attackedBy:{p:1,n:1},defendedBy:{},exact:true}},ids:[4]},
      ];
      for (const {block,ids} of cases) {
        const filterSet = {name:'fixture',blocks:[block]};
        const result = await runSearchWorker(file,{filterSet});
        expect(result.ids).toEqual(ids);
        expect(result.filterSet).toEqual(filterSet);
      }
      expect(hash()).toBe(before);
      expect(fs.readdirSync(dir)).toEqual(['fixture.kbdb']);
    } finally { fs.rmSync(dir,{recursive:true,force:true}); }
  });
});
