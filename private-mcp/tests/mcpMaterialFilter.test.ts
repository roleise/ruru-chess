import {expect, it} from 'vitest';
import {compileFilter} from '../mcp/filterset.ts';
import {parseGames} from '../src/core/pgn.ts';
import type {GameRow} from '../src/server/db/store.ts';

function matches(pgn: string, counts: Record<string, number[]>, options: string[] = []) {
  const search = compileFilter({name: '', blocks: [{type: 'material', counts, options}]});
  return search({} as GameRow, parseGames(pgn)[0].game);
}
it('finds a capture in a variation and enforces inclusive ranges', () => {
  const pgn = '1. e4 d5 2. Nc3 (2. exd5) *';
  expect(matches(pgn, {bp: [7], wp: [7, 8]})).toBe(true);
  expect(matches(pgn, {bp: [6]})).toBe(false);
  expect(() => matches(pgn, {bp: [8, 7]})).toThrow();
});
it('matches bishop square colors and pawn wings in the same position', () => {
  const pgn = '[SetUp "1"]\n[FEN "4kb2/8/8/8/8/8/P7/2B1K3 w - - 0 1"]\n\n*';
  expect(matches(pgn, {}, ['sameBishops','oneWing'])).toBe(true);
  expect(matches(pgn, {}, ['oppositeBishops'])).toBe(false);
  expect(matches(pgn, {}, ['bothWings'])).toBe(false);
  expect(matches(pgn.replace('P7','P6P'), {}, ['bothWings'])).toBe(true);
});
