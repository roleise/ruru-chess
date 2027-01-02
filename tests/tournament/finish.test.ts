import { describe, expect, it } from 'vitest';
import { maxSwissRounds } from '../../src/core/tournament/advisor.ts';
import { rng } from '../../src/core/tournament/rng.ts';
import { addLatePlayer, createTournament, nextRound, setAbsent, setRounds, withdrawPlayer } from '../../src/core/tournament/state.ts';
import { canFinish } from '../../src/core/tournament/swiss.ts';
import type { TournamentState } from '../../src/core/tournament/types.ts';
import { must, playLastRound, swissViolation, type Scenario } from './helpers.ts';

function swiss(n: number, rounds: number, seed = 1, rated = true): TournamentState {
  const players = Array.from({ length: n }, (_, i) => ({ name: `P${i + 1}`, ...(rated ? { rating: 2000 - 10 * i } : {}) }));
  return must(createTournament({ name: 't', format: 'swiss', seed, players, settings: { rounds } }));
}

/** Pairs the next round with strict colours, and with relaxed colours if that fails. */
function pair(s: TournamentState) {
  const strict = nextRound(s);
  return strict.ok ? strict : nextRound(s, { relaxColors: true });
}

describe('canFinish', () => {
  it('a new tournament can finish; other formats always can', () => {
    expect(canFinish(swiss(10, 7))).toBe('yes');
    expect(canFinish(swiss(9, 7))).toBe('yes');
    const rr = must(createTournament({ name: 't', format: 'rr', seed: 1, players: [{ name: 'A' }, { name: 'B' }, { name: 'C' }] }));
    expect(canFinish(rr)).toBe('yes');
  });

  it('no: after two withdrawals, four players cannot play four more rounds without a rematch', () => {
    let s = must(nextRound(swiss(6, 5)));
    s.rounds[0].games.forEach((g) => (g.result = '1/2'));
    s = must(withdrawPlayer(s, 1));
    s = must(withdrawPlayer(s, 2));
    expect(canFinish(s)).toBe('no');
    // ending earlier makes it possible again
    expect(canFinish(must(setRounds(s, 3)))).toBe('yes');
  });

  it('counts the bye: one pairing-allocated bye per player, none after a forfeit win', () => {
    // 3 players and 3 rounds use every pair and every bye exactly once (test state above the round limit)
    let s = swiss(3, 2);
    s.settings.rounds = 3;
    expect(canFinish(s)).toBe('yes');
    s = must(nextRound(s));
    s.rounds[0].games[0].result = '1-0';
    expect(canFinish(s)).toBe('yes');
    // a forfeit is not a game, but its winner may not get the bye: only one of the two remaining rounds is possible
    s.rounds[0].games[0].result = '+-';
    expect(canFinish(s)).toBe('no');
  });

  it('announced absences: only the players of each round count', () => {
    let s = must(nextRound(swiss(4, 3)));
    s.rounds[0].games.forEach((g) => (g.result = '1-0'));
    const [g1, g2] = s.rounds[0].games;
    // round 3 with only the two players of board 1, who already met
    expect(canFinish(must(setAbsent(must(setAbsent(s, g2.white, 3, 0)), g2.black, 3, 0)))).toBe('no');
    // round 3 with two players who have not met: round 2 must leave that pair for round 3
    expect(canFinish(must(setAbsent(must(setAbsent(s, g1.black, 3, 0)), g2.black, 3, 0)))).toBe('yes');
  });

  it('late players count from the round they join', () => {
    let s = must(nextRound(swiss(2, 1)));
    s.rounds[0].games[0].result = '1/2';
    s.settings.rounds = 2;
    expect(canFinish(s)).toBe('no');
    s = must(addLatePlayer(s, { name: 'Late' }));
    expect(canFinish(s)).toBe('yes');
  });

  it('unknown when the node limit is reached', () => {
    // 6 players, 5 rounds: after these two rounds the quick pass finds no schedule and the full search is needed
    const s = swiss(6, 5);
    const g = (white: number, black: number) => ({ white, black, result: '1-0' as const });
    s.rounds = [
      { n: 1, games: [g(1, 4), g(5, 2), g(3, 6)], byes: [] },
      { n: 2, games: [g(2, 3), g(4, 5), g(6, 1)], byes: [] },
    ];
    expect(canFinish(s, 1)).toBe('unknown');
    expect(canFinish(s)).toBe('yes');
  });
});

describe('pairing keeps the end possible', () => {
  it("strict colours that would make the end impossible: NO_LEGAL_PAIRING with reason 'finish'; relaxed colours keep it", () => {
    // 8 players, 7 rounds (above the limit, test state), player 2 withdrew after round 2
    const s = swiss(8, 5, 246, false);
    s.settings.rounds = 7;
    s.players[1].withdrawn = 2;
    const g = (white: number, black: number, result: '1-0' | '0-1' | '1/2') => ({ white, black, result });
    const pab = (player: number) => [{ player, kind: 'pab' as const, points: 1 }];
    s.rounds = [
      { n: 1, games: [g(8, 4, '1-0'), g(3, 7, '0-1'), g(5, 2, '0-1'), g(6, 1, '0-1')], byes: [] },
      { n: 2, games: [g(1, 8, '1-0'), g(7, 2, '1/2'), g(4, 5, '1-0'), g(6, 3, '0-1')], byes: [] },
      { n: 3, games: [g(7, 1, '1/2'), g(3, 4, '1/2'), g(8, 5, '1-0')], byes: pab(6) },
      { n: 4, games: [g(1, 4, '1/2'), g(8, 7, '0-1'), g(5, 6, '1/2')], byes: pab(3) },
      { n: 5, games: [g(7, 6, '0-1'), g(5, 1, '1-0'), g(3, 8, '1-0')], byes: pab(4) },
    ];
    expect(swissViolation(s)).toBeNull();
    expect(canFinish(s)).toBe('yes');
    expect(nextRound(s)).toEqual({ ok: false, code: 'NO_LEGAL_PAIRING', data: { round: 6, unpaired: [], reason: 'finish' } });
    const relaxed = must(nextRound(s, { relaxColors: true }));
    expect(canFinish(relaxed)).toBe('yes');
  });
});

describe('setRounds', () => {
  it('from the rounds already paired up to the limit; ending early is the same call', () => {
    let s = swiss(10, 5);
    expect(setRounds(s, 0)).toMatchObject({ ok: false, code: 'BAD_INPUT', data: { min: 1 } });
    expect(setRounds(s, maxSwissRounds(10) + 1)).toMatchObject({ ok: false, code: 'SWISS_TOO_MANY_ROUNDS', data: { max: maxSwissRounds(10) } });
    expect(must(setRounds(s, maxSwissRounds(10))).settings.rounds).toBe(maxSwissRounds(10));
    s = must(nextRound(s));
    s.rounds[0].games.forEach((g) => (g.result = '1-0'));
    s = must(nextRound(s));
    s.rounds[1].games.forEach((g) => (g.result = '1/2'));
    s = must(setAbsent(s, 3, 4, 0.5));
    expect(setRounds(s, 1)).toMatchObject({ ok: false, code: 'BAD_INPUT', data: { min: 2 } });
    const early = must(setRounds(s, 2));
    expect(early.settings.rounds).toBe(2);
    expect(early.absences).toEqual([]);
    expect(nextRound(early)).toMatchObject({ ok: false, code: 'FINISHED' });
    expect(s.settings.rounds).toBe(5);
    const rr = must(createTournament({ name: 't', format: 'rr', seed: 1, players: [{ name: 'A' }, { name: 'B' }] }));
    expect(setRounds(rr, 1)).toMatchObject({ ok: false, code: 'NOT_ALLOWED' });
  });
});

/**
 * Plays a tournament with withdrawals or absences, strict colours first and relaxed if needed. Checks: every round
 * follows the rules, and whenever the end was possible before a pairing, it is still possible after it; a round that
 * cannot be paired even with relaxed colours comes only when the end was already impossible.
 */
function playWithNews(n: number, rounds: number, seed: number, scenario: Scenario, news: (s: TournamentState, r: number, rand: () => number) => TournamentState): string | null {
  let s = swiss(n, rounds, seed, scenario === 'top');
  const rand = rng(seed, 'news', scenario);
  for (let r = 1; r <= rounds; r++) {
    s = news(s, r, rand);
    const before = canFinish(s);
    const res = pair(s);
    if (!res.ok) return before === 'no' ? null : `round ${r}: ${res.code} although canFinish was ${before}`;
    const after = canFinish(res.value);
    if (before === 'yes' && after === 'no') return `round ${r}: the pairing made the end impossible`;
    s = res.value;
    const v = swissViolation(s);
    if (v) return v;
    playLastRound(s, rand, scenario);
  }
  return null;
}

const withdraw = (count: number, afterRound: number) => (s: TournamentState, r: number, rand: () => number) => {
  if (r !== afterRound + 1) return s;
  const ids = s.players.filter((p) => p.withdrawn === undefined).map((p) => p.id);
  for (let d = 0; d < count; d++) s = must(withdrawPlayer(s, ids.splice(Math.floor(rand() * ids.length), 1)[0]));
  return s;
};

const absent = (p: number) => (s: TournamentState, r: number, rand: () => number) => {
  for (const pl of s.players) if (rand() < p) s = must(setAbsent(s, pl.id, r, 0));
  return s;
};

describe('Swiss with withdrawals and absences (fixed seeds)', () => {
  const cases: Array<[string, number, number, (s: TournamentState, r: number, rand: () => number) => TournamentState]> = [
    ['10 players, 7 rounds, 2 withdraw after round 3', 10, 7, withdraw(2, 3)],
    ['10 players, 7 rounds, 3 withdraw after round 3', 10, 7, withdraw(3, 3)],
    ['10 players, 7 rounds, 2 withdraw after round 5', 10, 7, withdraw(2, 5)],
    ['12 players, 9 rounds, 2 withdraw after round 4', 12, 9, withdraw(2, 4)],
    ['10 players, 7 rounds, each absent with 10% chance per round', 10, 7, absent(0.1)],
  ];
  for (const [title, n, rounds, news] of cases) {
    it(title, { timeout: 30_000 }, () => {
      for (let t = 0; t < 200; t++) {
        const seed = (n * 7777 + t * 131 + rounds) >>> 0;
        const scenario: Scenario = t % 2 ? 'top' : 'random';
        expect(playWithNews(n, rounds, seed, scenario, news), `seed=${seed} scenario=${scenario}`).toBeNull();
      }
    });
  }
});
