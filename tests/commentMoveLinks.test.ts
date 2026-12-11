import {describe,expect,it} from 'vitest';
import {parseGames} from '../src/core/pgn.ts';
import {commentMoveLinks} from '../src/web/components/commentMoves.ts';

const initial=()=>parseGames('[Event "example"]\n\n1.e4 e5 2.Nf3 Nc6 *')[0].game;
describe('playable numbered moves in comments',()=>{
 it('plays only an immediate legal move, then makes the next move available from the chosen continuation',()=>{
  const game=initial(),anchor=game.mainline().at(-1)!;
  const text='Falls Weiß mit 3. Sxe5erobern will, dann folgt 3...., Sxe5.';
  const first=commentMoveLinks(text,anchor,anchor);
  expect(first).toHaveLength(1);expect(text.slice(first[0].start,first[0].end)).toBe('3. Sxe5');
  const pos=anchor.position();expect(pos.san(first[0].move)).toBe('Nxe5');
  const child=game.addMove(anchor,first[0].move);
  const second=commentMoveLinks(text,anchor,child);
  expect(second).toHaveLength(2);expect(text.slice(second[1].start,second[1].end)).toBe('3...., Sxe5');
  expect(child.position().san(second[1].move)).toBe('Nxe5');
 });
 it('does not guess absent moves, capture signs, piece language or wrong turn',()=>{
  const game=initial(),anchor=game.mainline().at(-1)!;
  expect(commentMoveLinks('After 3...Kb8 and 4...g6',anchor,anchor)).toEqual([]);
  expect(commentMoveLinks('The move 3.Ne5 wins.',anchor,anchor)).toEqual([]);
  expect(commentMoveLinks('Now 3.Sxe5 is a possibility.',anchor,anchor)).toEqual([]);
  expect(commentMoveLinks('The move 4.Bb5 is good.',anchor,anchor)).toEqual([]);
 });
 it('never draws the continuation from an unrelated variation',()=>{
  const game=initial(),anchor=game.mainline().at(-1)!;
  const p=game.root.position(),d4=p.parseSan('d4'),branch=game.addMove(game.root,d4);
  expect(commentMoveLinks('After 1...d5 Black is fine.',anchor,branch)).toEqual([]);
 });
 it('does not fill in a missing white move before a black move reference',()=>{
  const fen='r3k2r/pp2npp1/1q2p3/3nPb1p/5P2/1P3Q1B/P5PP/R1B1NRK1 w kq - 0 23';
  const g=parseGames(`[Event "position"]\n[SetUp "1"]\n[FEN "${fen}"]\n\n23.Rf2 O-O-O 24.Ba3 *`)[0].game;
  const anchor=g.mainline()[1],chosen=g.mainline()[2],comment='Nach 24...Kb8 folgt ein Plan.';
  expect(commentMoveLinks(comment,anchor,anchor)).toEqual([]);
  const links=commentMoveLinks(comment,anchor,chosen);expect(links).toHaveLength(1);
  expect(chosen.position().san(links[0].move)).toBe('Kb8');
 });
});
