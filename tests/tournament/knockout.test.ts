import { describe, expect, it } from 'vitest';
import { bracketOrder, matchOutcome } from '../../src/core/tournament/knockout.ts';
import { rng } from '../../src/core/tournament/rng.ts';
import { createTournament, setAbsent, setResult, withdrawPlayer } from '../../src/core/tournament/state.ts';
import { placements } from '../../src/core/tournament/standings.ts';
import type { Match, Result, Settings, TournamentState } from '../../src/core/tournament/types.ts';
import { must } from './helpers.ts';

const rated = (n: number) => Array.from({ length: n }, (_, i) => ({ name: `P${i + 1}`, rating: 2000 - 10 * i }));

function ko(n: number, settings: Partial<Settings> = {}, seed = 3): TournamentState {
  return must(createTournament({ name: 'k', format: 'ko', seed, players: rated(n), settings }));
}

const match = (s: TournamentState, id: string): Match => s.matches.find((m) => m.id === id)!;

/** First match with a game waiting for a result. */
const pending = (s: TournamentState) => s.matches.find((m) => m.games.some((g) => g.result === null));

/** Plays every waiting game with random results until the bracket is finished. */
function playOut(s: TournamentState, rand: () => number): TournamentState {
  for (let m = pending(s); m; m = pending(s)) {
    const i = m.games.findIndex((g) => g.result === null);
    const u = rand();
    const r: Result = u < 0.4 ? '1-0' : u < 0.75 ? '0-1' : u < 0.97 ? '1/2' : '+-';
    s = must(setResult(s, { match: m.id, game: i + 1 }, r));
  }
  return s;
}

describe('knockout', () => {
  it('seeding order: 1-16, 8-9, 4-13, ...', () => {
    expect(bracketOrder(16)).toEqual([1, 16, 8, 9, 4, 13, 5, 12, 2, 15, 7, 10, 3, 14, 6, 11]);
    expect(bracketOrder(2)).toEqual([1, 2]);
  });

  for (const n of [5, 6, 12, 13]) {
    it(`${n} players: 2^k - n byes, to the top seeds`, () => {
      const s = ko(n);
      const size = 2 ** Math.ceil(Math.log2(n));
      const byes = s.matches.filter((m) => m.id.startsWith('W1-') && (m.a === 'bye' || m.b === 'bye'));
      expect(byes).toHaveLength(size - n);
      const seedNo = new Map(s.players.map((p) => [p.id, p.seedNo]));
      const getting = byes.map((m) => seedNo.get((m.a === 'bye' ? m.b : m.a) as number)!).sort((a, b) => a - b);
      expect(getting).toEqual(Array.from({ length: size - n }, (_, i) => i + 1));
      // the bye winners already wait in round 2, and bye matches have no games
      expect(byes.every((m) => m.games.length === 0 && matchOutcome(m).loser === 'bye')).toBe(true);
    });
  }

  it('seeding: by rating, or by lot from the seed (same seed, same bracket)', () => {
    expect(ko(8).players.map((p) => p.seedNo)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    const lot = (seed: number) =>
      must(createTournament({ name: 'k', format: 'ko', seed, players: rated(8).map(({ name }) => ({ name })) })).players.map((p) => p.seedNo);
    expect(lot(11)).toEqual(lot(11));
    expect(lot(11)).not.toEqual(lot(12));
  });

  it('two games per match swap colours; a tie brings an Armageddon game, a draw in it sends Black through', () => {
    let s = ko(2, { gamesPerMatch: 2 });
    const [g1, g2] = match(s, 'W1-1').games;
    expect([g2.white, g2.black]).toEqual([g1.black, g1.white]);
    s = must(setResult(s, { match: 'W1-1', game: 1 }, '1-0'));
    s = must(setResult(s, { match: 'W1-1', game: 2 }, '1-0'));
    const arm = match(s, 'W1-1').games[2];
    expect(arm).toMatchObject({ armageddon: true, result: null });
    // the Armageddon colours come from the seed
    expect(match(ko(2, { gamesPerMatch: 2 }), 'W1-1').games).toEqual(match(must(createTournament({ name: 'k', format: 'ko', seed: 3, players: rated(2), settings: { gamesPerMatch: 2 } })), 'W1-1').games);
    s = must(setResult(s, { match: 'W1-1', game: 3 }, '1/2'));
    expect(matchOutcome(match(s, 'W1-1')).winner).toBe(arm.black);
    // correcting game 2 removes the tie and the Armageddon game
    s = must(setResult(s, { match: 'W1-1', game: 2 }, '0-1'));
    expect(match(s, 'W1-1').games).toHaveLength(2);
    expect(matchOutcome(match(s, 'W1-1')).winner).toBe(g1.white);
  });

  it('forfeit decides; a double forfeit is not allowed', () => {
    let s = ko(4);
    const g = match(s, 'W1-1').games[0];
    expect(setResult(s, { match: 'W1-1', game: 1 }, '--')).toMatchObject({ ok: false, code: 'NOT_ALLOWED' });
    s = must(setResult(s, { match: 'W1-1', game: 1 }, '-+'));
    expect(match(s, 'W2-1').a).toBe(g.black);
  });

  it('corrections move players on until the next match has a result, then LOCKED', () => {
    let s = ko(4);
    s = must(setResult(s, { match: 'W1-1', game: 1 }, '1-0'));
    s = must(setResult(s, { match: 'W1-2', game: 1 }, '1-0'));
    const first = match(s, 'W1-1').games[0];
    s = must(setResult(s, { match: 'W1-1', game: 1 }, '0-1'));
    expect(match(s, 'W2-1').a).toBe(first.black);
    s = must(setResult(s, { match: 'W2-1', game: 1 }, '1/2'));
    expect(setResult(s, { match: 'W1-1', game: 1 }, '1-0')).toEqual({ ok: false, code: 'LOCKED', data: { match: 'W2-1' } });
    // a correction that keeps the same winner is fine
    expect(setResult(s, { match: 'W1-1', game: 1 }, '-+').ok).toBe(true);
  });

  it('absence and withdrawal lose the match by forfeit (0 points only)', () => {
    let s = ko(4);
    const g = match(s, 'W1-1').games[0];
    expect(setAbsent(s, g.white, 1, 0.5)).toMatchObject({ ok: false, code: 'NOT_ALLOWED' });
    s = must(setAbsent(s, g.white, 1, 0));
    expect(match(s, 'W1-1').games[0]).toMatchObject({ result: '-+', auto: true });
    s = must(setAbsent(s, g.white, 1, null));
    expect(match(s, 'W1-1').games[0].result).toBeNull();
    s = must(setResult(s, { match: 'W1-2', game: 1 }, '1-0'));
    const finalist = match(s, 'W2-1').b as number;
    s = must(withdrawPlayer(s, finalist));
    s = must(setResult(s, { match: 'W1-1', game: 1 }, '1-0'));
    expect(match(s, 'W2-1').games[0]).toMatchObject({ auto: true });
    expect(matchOutcome(match(s, 'W2-1')).loser).toBe(finalist);
  });

  it('random brackets for 2 to 20 players: n - 1 real matches, everyone but the winner loses once', () => {
    const rand = rng(99, 'ko-random');
    for (let n = 2; n <= 20; n++) {
      for (const gamesPerMatch of [1, 2] as const) {
        const s = playOut(ko(n, { gamesPerMatch }, n), rand);
        const real = s.matches.filter((m) => typeof m.a === 'number' && typeof m.b === 'number');
        expect(real.every((m) => typeof matchOutcome(m).winner === 'number')).toBe(true);
        expect(real, `n=${n}`).toHaveLength(n - 1);
        const places = placements(s);
        expect(places.filter((p) => p.rank === 1)).toHaveLength(1);
        expect(places.filter((p) => p.out !== null)).toHaveLength(n - 1);
      }
    }
  });

  it('places: the losers of the same round share the place', () => {
    let s = ko(8);
    s = playOut(s, rng(1, 'places'));
    const ranks = placements(s).map((p) => p.rank);
    expect(ranks).toEqual([1, 2, 3, 3, 5, 5, 5, 5]);
  });
});
