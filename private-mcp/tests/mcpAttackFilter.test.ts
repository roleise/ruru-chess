import {describe, expect, it} from 'vitest';
import {compileAttackBlock} from '../mcp/attack-filter.ts';
import {parseGames} from '../src/core/pgn.ts';
import {compileFilter} from '../mcp/filterset.ts';
import type {GameRow} from '../src/server/db/store.ts';

const game = parseGames('[SetUp "1"]\n[FEN "4k3/8/8/3n4/5p2/4P3/8/K7 b - - 0 1"]\n\n*')[0].game;
const block = {type:'attacks', attacks:{targetPiece:'p', targetColor:'w', square:'e3', attackedBy:{n:1,p:1}, defendedBy:{}, exact:true}};
describe('attack and defense counts', () => {
  it('counts opposing attackers of the requested type', () => {
    expect(compileAttackBlock(block)(game)).toBe(true);
    expect(compileAttackBlock({...block,attacks:{...block.attacks,attackedBy:{n:1}}})(game)).toBe(false);
    expect(compileAttackBlock({...block,attacks:{...block.attacks,attackedBy:{n:1},exact:false}})(game)).toBe(true);
    expect(compileAttackBlock({...block,attacks:{...block.attacks,attackedBy:{n:2}}})(game)).toBe(false);
    expect(compileAttackBlock({...block,attacks:{...block.attacks,targetColor:'b'}})(game)).toBe(false);
  });
  it('applies the filter through filter sets and validates attacks', () => {
    expect(compileFilter({name:'attack',blocks:[block]})({} as GameRow,game)).toBe(true);
    expect(() => compileAttackBlock({...block,attacks:{...block.attacks,attackedBy:{n:-1}}})).toThrow();
    expect(() => compileAttackBlock({...block,attacks:{...block.attacks,square:'z9'}})).toThrow();
  });
});
