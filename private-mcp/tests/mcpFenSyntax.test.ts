import {describe,it,expect} from 'vitest';
import {readFileSync} from 'node:fs';
import {validFenSyntax} from '../mcp/fen-syntax.ts';
const cases=JSON.parse(readFileSync(new URL('../mcp/fen-extended-oracle.json',import.meta.url),'utf8')) as Array<{fen:string;valid:boolean}>;
describe('ChessRoller FEN syntax reference',()=>{it('matches 216 synthetic reference cases',()=>{expect(cases).toHaveLength(216);for(const c of cases)expect(validFenSyntax(c.fen),c.fen).toBe(c.valid);});});

it('matches ChessRoller for field separators and large move numbers', () => {
  for (const [separator, expected] of [[' ', true], ['  ', true], ['\t', false], ['\n', false], ['\u00a0', false]] as const) {
    for (const fullmove of ['1', '2147483648', '9999999999999999999999999']) {
      const fen = ['4k3/8/8/8/8/8/8/4K3', 'w', '-', '-', '0', fullmove].join(separator);
      expect(validFenSyntax(fen)).toBe(expected);
    }
  }
});

it('matches observed castling and move-counter edge cases', () => {
  const cases = JSON.parse(readFileSync(new URL('../mcp/fen-publication-oracle.json', import.meta.url), 'utf8'));
  for (const {fen, valid} of cases) expect(validFenSyntax(fen), fen).toBe(valid);
});
