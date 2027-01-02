import { describe, expect, it } from 'vitest';
import { matchOutcome } from '../../src/core/tournament/knockout.ts';
import { rng } from '../../src/core/tournament/rng.ts';
import { createTournament, setResult } from '../../src/core/tournament/state.ts';
import { placements } from '../../src/core/tournament/standings.ts';
import type { Result, TournamentState } from '../../src/core/tournament/types.ts';
import { must } from './helpers.ts';

function dko(n: number, seed: number, gamesPerMatch: 1 | 2 = 1): TournamentState {
  const players = Array.from({ length: n }, (_, i) => ({ name: `P${i + 1}`, rating: 2000 - 10 * i }));
  return must(createTournament({ name: 'd', format: 'dko', seed, players, settings: { gamesPerMatch } }));
}

function playOut(s: TournamentState, rand: () => number): TournamentState {
  for (let m = s.matches.find((x) => x.games.some((g) => g.result === null)); m; m = s.matches.find((x) => x.games.some((g) => g.result === null))) {
    const i = m.games.findIndex((g) => g.result === null);
    const u = rand();
    const r: Result = u < 0.4 ? '1-0' : u < 0.75 ? '0-1' : u < 0.97 ? '1/2' : '-+';
    s = must(setResult(s, { match: m.id, game: i + 1 }, r));
  }
  return s;
}

const real = (s: TournamentState) => s.matches.filter((m) => typeof m.a === 'number' && typeof m.b === 'number');

describe('double knockout', () => {
  it('2 to 20 players with random results: 2n-2 or 2n-1 matches, two losses for everyone but the winner', () => {
    const rand = rng(7, 'dko-random');
    for (let n = 2; n <= 20; n++) {
      for (let t = 0; t < 4; t++) {
        const s = playOut(dko(n, n * 100 + t, t % 2 ? 2 : 1), rand);
        const matches = real(s);
        const losses = new Map(s.players.map((p) => [p.id, 0]));
        for (const m of matches) {
          const o = matchOutcome(m);
          expect(typeof o.loser, `n=${n} ${m.id} undecided`).toBe('number');
          losses.set(o.loser as number, losses.get(o.loser as number)! + 1);
        }
        const counts = [...losses.values()].sort((a, b) => a - b);
        const winnerLosses = counts[0];
        expect(counts.slice(1).every((c) => c === 2), `n=${n} t=${t} ${counts}`).toBe(true);
        expect(winnerLosses).toBeLessThanOrEqual(1);
        expect(matches.length).toBe(2 * n - 2 + winnerLosses);
        // the reset final is played exactly when the losers-bracket champion won the grand final
        const gf = s.matches.find((m) => m.id === 'GF')!;
        const reset = s.matches.find((m) => m.id === 'GF2')!;
        expect(typeof reset.a === 'number').toBe(matchOutcome(gf).winner === gf.b);
        expect(placements(s).filter((p) => p.rank === 1)).toHaveLength(1);
      }
    }
  });

  it('byes go through the losers bracket and knock nobody out', () => {
    const s = dko(5, 1);
    const lb1 = s.matches.filter((m) => m.id.startsWith('L1-'));
    expect(lb1.some((m) => m.a === 'bye' || m.b === 'bye')).toBe(true);
    expect(lb1.filter((m) => m.a === 'bye' && m.b === 'bye')).toHaveLength(1);
  });

  for (const n of [8, 16]) {
    it(`${n} players: a player dropping from round 2 does not meet again someone already played`, () => {
      for (let t = 0; t < (n === 8 ? 60 : 30); t++) {
        const s = playOut(dko(n, t), rng(t, 'drop'));
        const met = new Set<string>();
        for (const m of s.matches.filter((x) => x.round <= 2)) if (typeof m.a === 'number' && typeof m.b === 'number') met.add(`${Math.min(m.a, m.b)}-${Math.max(m.a, m.b)}`);
        for (const m of s.matches.filter((x) => x.id.startsWith('L2-'))) {
          expect(met.has(`${Math.min(m.a as number, m.b as number)}-${Math.max(m.a as number, m.b as number)}`), `seed ${t} ${m.id}`).toBe(false);
        }
      }
    });
  }

  it('time slots: winners round k in slot k, losers round m in slot m + 1, finals last', () => {
    const s = dko(8, 1);
    const slot = (id: string) => s.matches.find((m) => m.id === id)!.round;
    expect([slot('W1-1'), slot('W2-1'), slot('L1-1'), slot('L2-1'), slot('W3-1'), slot('L4-1'), slot('GF'), slot('GF2')]).toEqual([1, 2, 2, 3, 3, 5, 6, 7]);
    expect(s.settings.rounds).toBe(7);
  });
});
