import { describe, expect, it } from 'vitest';
import { bergerRound, bergerTable } from '../../src/core/tournament/berger.ts';

// The published Berger tables, white first, board order.
const PUBLISHED: Record<number, string[]> = {
  4: ['1-4 2-3', '4-3 1-2', '2-4 3-1'],
  6: ['1-6 2-5 3-4', '6-4 5-3 1-2', '2-6 3-1 4-5', '6-5 1-4 2-3', '3-6 4-2 5-1'],
  8: [
    '1-8 2-7 3-6 4-5',
    '8-5 6-4 7-3 1-2',
    '2-8 3-1 4-7 5-6',
    '8-6 7-5 1-4 2-3',
    '3-8 4-2 5-1 6-7',
    '8-7 1-6 2-5 3-4',
    '4-8 5-3 6-2 7-1',
  ],
  10: [
    '1-10 2-9 3-8 4-7 5-6',
    '10-6 7-5 8-4 9-3 1-2',
    '2-10 3-1 4-9 5-8 6-7',
    '10-7 8-6 9-5 1-4 2-3',
    '3-10 4-2 5-1 6-9 7-8',
    '10-8 9-7 1-6 2-5 3-4',
    '4-10 5-3 6-2 7-1 8-9',
    '10-9 1-8 2-7 3-6 4-5',
    '5-10 6-4 7-3 8-2 9-1',
  ],
};

const fmt = (pairs: Array<[number, number]>) => pairs.map(([w, b]) => `${w}-${b}`).join(' ');

describe('Berger tables', () => {
  for (const N of [4, 6, 8, 10]) {
    it(`match the published table for ${N} players (and ${N - 1} with a rest)`, () => {
      expect(PUBLISHED[N].map((_, i) => fmt(bergerRound(N, i + 1)))).toEqual(PUBLISHED[N]);
      expect(PUBLISHED[N].map((_, i) => fmt(bergerRound(N - 1, i + 1)))).toEqual(PUBLISHED[N]);
    });
  }

  it('every pair meets exactly once, for 2 to 16 players', () => {
    for (let n = 2; n <= 16; n++) {
      const N = n % 2 ? n + 1 : n;
      const seen = new Map<string, number>();
      for (const round of bergerTable(n)) {
        const inRound = new Set<number>();
        for (const [w, b] of round) {
          expect(inRound.has(w) || inRound.has(b)).toBe(false);
          inRound.add(w);
          inRound.add(b);
          const k = `${Math.min(w, b)}-${Math.max(w, b)}`;
          seen.set(k, (seen.get(k) ?? 0) + 1);
        }
      }
      expect(seen.size).toBe((N * (N - 1)) / 2);
      expect([...seen.values()].every((c) => c === 1)).toBe(true);
    }
  });

  it('double round-robin: colours reversed in the second cycle, never three of a colour in a row', () => {
    for (let n = 2; n <= 16; n++) {
      const table = bergerTable(n, true);
      const N = n % 2 ? n + 1 : n;
      expect(table).toHaveLength(2 * (N - 1));
      const games = new Map<string, number>();
      for (const round of table) for (const [w, b] of round) games.set(`${w}-${b}`, (games.get(`${w}-${b}`) ?? 0) + 1);
      for (const [k, c] of games) {
        const [w, b] = k.split('-');
        expect(c).toBe(1);
        expect(games.get(`${b}-${w}`)).toBe(1);
      }
      for (let p = 1; p <= n; p++) {
        // the rest (player N with an odd number) is not a game
        const colors = table.flatMap((round) => round.filter(([w, b]) => w <= n && b <= n).flatMap(([w, b]) => (w === p ? ['w'] : b === p ? ['b'] : [])));
        expect(colors.join(''), `n=${n} player ${p}`).not.toMatch(/www|bbb/);
      }
    }
  });
});
