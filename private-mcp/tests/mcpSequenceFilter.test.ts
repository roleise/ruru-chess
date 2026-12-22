import {describe, expect, it} from 'vitest';
import {parseGames} from '../src/core/pgn.ts';
import {compileSequenceBlock} from '../mcp/sequence-filter.ts';

const game = parseGames('1. e4 e5 (1... c5 2. Nc3) 2. Nf3 Nc6 *')[0].game;
const move = (from:string,to:string) => ({type:'move',from,to});
describe('move sequences on one variation line',()=>{
  it('finds ordered moves with a gap',()=>{
    expect(compileSequenceBlock({type:'sequence',moves:[move('e2','e4'),move('g1','f3')]})(game)).toBe(true);
    expect(compileSequenceBlock({type:'sequence',moves:[move('c7','c5'),move('g1','f3')]})(game)).toBe(false);
  });
  it('accepts an alternative at a step without mixing sibling variations',()=>{
    const either={type:'anyOf',moves:[move('e7','e5'),move('c7','c5')]};
    expect(compileSequenceBlock({type:'consecutive',moves:[move('e2','e4'),either,move('b1','c3')]})(game)).toBe(true);
    expect(compileSequenceBlock({type:'consecutive',moves:[move('e2','e4'),move('e7','e5'),move('b1','c3')]})(game)).toBe(false);
  });
  it('matches consecutive steps and consecutive moves starting with the specified side',()=>{
    expect(compileSequenceBlock({type:'consecutive',moves:[move('e2','e4'),move('e7','e5')]})(game)).toBe(true);
    expect(compileSequenceBlock({type:'consecutive',moves:[move('e2','e4'),move('g1','f3')]})(game)).toBe(false);
    expect(compileSequenceBlock({type:'consecutive',color:'w',moves:[move('e2','e4'),move('g1','f3')]})(game)).toBe(false);
    expect(compileSequenceBlock({type:'consecutive',color:'w',moves:[move('e2','e4'),move('e7','e5')]})(game)).toBe(true);
    expect(compileSequenceBlock({type:'consecutive',color:'b',moves:[move('e7','e5'),move('g1','f3')]})(game)).toBe(true);
  });
});

it('rejects negated sequence blocks according to the ChessRoller filter schema', async () => {
  const {compileFilter} = await import('../mcp/filterset.ts');
  expect(() => compileFilter({name:'',blocks:[{type:'not',block:{type:'sequence',moves:[move('e2','e4')]}}]})).toThrow('Sequences cannot be negated');
});
