import { describe, expect, it } from 'vitest';
import { maxSwissRounds } from '../../src/core/tournament/advisor.ts';
import { rng } from '../../src/core/tournament/rng.ts';
import { addLatePlayer, createTournament, nextRound, setAbsent, undoRound, withdrawPlayer } from '../../src/core/tournament/state.ts';
import { pairSwiss, swissHistory } from '../../src/core/tournament/swiss.ts';
import type { Result, TournamentState } from '../../src/core/tournament/types.ts';
import { must, playLastRound, swissViolation, type Scenario } from './helpers.ts';

const names = (n: number, rated = true) => Array.from({ length: n }, (_, i) => ({ name: `P${i + 1}`, ...(rated ? { rating: 2000 - 10 * i } : {}) }));

function swiss(n: number, rounds: number, seed = 1): TournamentState {
  return must(createTournament({ name: 't', format: 'swiss', seed, players: names(n), settings: { rounds } }));
}

/** Sets the last round's results in order of board (test states only). */
function results(s: TournamentState, rs: Result[]): TournamentState {
  s.rounds[s.rounds.length - 1].games.forEach((g, i) => (g.result = rs[i]));
  return s;
}

describe('Swiss pairing', () => {
  it('round 1: top half against bottom half, colours alternating by board', () => {
    const s = must(nextRound(swiss(8, 3)));
    const games = s.rounds[0].games;
    const top = games.map((g) => Math.min(g.white, g.black));
    expect(games.map((g) => [Math.min(g.white, g.black), Math.max(g.white, g.black)])).toEqual([[1, 5], [2, 6], [3, 7], [4, 8]]);
    const topWhite = games.map((g, i) => g.white === top[i]);
    expect(topWhite).toEqual([topWhite[0], !topWhite[0], topWhite[0], !topWhite[0]]);
  });

  it('same state, same pairing, also after a trip through JSON', () => {
    let s = swiss(9, 4, 77);
    const rand = rng(5, 'same');
    for (let r = 0; r < 3; r++) {
      s = must(nextRound(s));
      playLastRound(s, rand, 'random');
    }
    const a = must(nextRound(s));
    const b = must(nextRound(JSON.parse(JSON.stringify(s)) as TournamentState));
    expect(b).toEqual(a);
  });

  it('bye to the lowest-ranked player who may have it, never twice, never after a forfeit win', () => {
    let s = must(nextRound(swiss(5, 4)));
    expect(s.rounds[0].byes).toEqual([{ player: 5, kind: 'pab', points: 1 }]);
    // 1 beats 3; 2 wins by forfeit against 4
    s = results(s, ['1-0', '1-0']);
    s.rounds[0].games[1].result = s.rounds[0].games[1].white === 2 ? '+-' : '-+';
    s = must(nextRound(s));
    // lowest after round 1: 3 and 4 on 0 points, 4 ranks below 3
    expect(s.rounds[1].byes[0].player).toBe(4);
    const h = swissHistory(s, 1);
    expect(h.get(2)!.pabOk).toBe(false);
    // a forfeit is not a game: no colour, no meeting
    expect(h.get(2)!.colors).toEqual([]);
    expect(h.get(4)!.opps.size).toBe(0);
  });

  it('announced absence: absent bye, the player keeps the right to a pairing-allocated bye', () => {
    let s = must(setAbsent(swiss(6, 3), 6, 1, 0.5));
    s = must(nextRound(s));
    expect(s.rounds[0].byes).toEqual([
      { player: 5, kind: 'pab', points: 1 },
      { player: 6, kind: 'absent', points: 0.5 },
    ]);
    expect(swissHistory(s, 1).get(6)!.pabOk).toBe(true);
    expect(setAbsent(s, 1, 1, 0).ok).toBe(false);
    expect(swissViolation(s)).toBeNull();
  });

  it('late entry and withdrawal', () => {
    let s = must(nextRound(swiss(6, 4)));
    s = results(s, ['1-0', '1/2', '0-1']);
    s = must(addLatePlayer(s, { name: 'Late' }));
    s = must(withdrawPlayer(s, 6));
    s = must(nextRound(s));
    const ids = [...s.rounds[1].games.flatMap((g) => [g.white, g.black]), ...s.rounds[1].byes.map((b) => b.player)];
    expect(ids).toContain(7);
    expect(ids).not.toContain(6);
    expect(swissViolation(s)).toBeNull();
  });

  it('undo the last pairing only while it has no results; a player added after it joins the new pairing', () => {
    let s = must(nextRound(swiss(6, 3)));
    s = must(addLatePlayer(s, { name: 'Late' }));
    expect(s.players[6].joined).toBe(2);
    s = must(undoRound(s));
    expect(s.rounds).toHaveLength(0);
    expect(s.players[6].joined).toBe(1);
    s = must(nextRound(s));
    expect(s.rounds[0].byes).toHaveLength(1);
    s.rounds[0].games[0].result = '1-0';
    expect(undoRound(s)).toMatchObject({ ok: false, code: 'ROUND_HAS_RESULTS' });
  });

  it('NO_LEGAL_PAIRING when everyone has met, with the players left out', () => {
    let s = swiss(4, 3);
    for (let r = 0; r < 3; r++) s = results(must(nextRound(s)), ['1/2', '1/2']);
    s.settings.rounds = 4;
    expect(nextRound(s)).toEqual({ ok: false, code: 'NO_LEGAL_PAIRING', data: { round: 4, unpaired: [1, 2, 3, 4] } });
  });

  it('relaxed colours: only when the organizer asks, written in the round', () => {
    // round 3 must be 1-4 and 2-3, but 1 and 4 have had White twice and 2 and 3 Black twice
    const s = swiss(4, 3);
    s.rounds = [
      { n: 1, games: [{ white: 1, black: 2, result: '1/2' }, { white: 4, black: 3, result: '1/2' }], byes: [] },
      { n: 2, games: [{ white: 1, black: 3, result: '1/2' }, { white: 4, black: 2, result: '1/2' }], byes: [] },
    ];
    expect(nextRound(s)).toMatchObject({ ok: false, code: 'NO_LEGAL_PAIRING' });
    const relaxed = nextRound(s, { relaxColors: true });
    expect(relaxed).toMatchObject({ ok: true, warn: ['COLOR_LIMIT_BROKEN'] });
    const round = must(relaxed).rounds[2];
    expect(round.relaxColors).toBe(true);
    expect(round.games.map((g) => [Math.min(g.white, g.black), Math.max(g.white, g.black)]).sort()).toEqual([[1, 4], [2, 3]]);
  });

  it('prefers a pairing that leaves the next round possible', () => {
    const s = must(createTournament({ name: 't', format: 'swiss', seed: 6, players: names(5, false), settings: { rounds: 4, seeding: 'manual' } }));
    s.rounds = [
      { n: 1, games: [{ white: 1, black: 3, result: '1-0' }, { white: 4, black: 2, result: '1/2' }], byes: [{ player: 5, kind: 'pab', points: 1 }] },
      { n: 2, games: [{ white: 2, black: 1, result: '0-1' }, { white: 5, black: 4, result: '1/2' }], byes: [{ player: 3, kind: 'pab', points: 1 }] },
    ];
    const pair = (st: TournamentState) => must(pairSwiss(st)).games.map((g) => [g.white, g.black]);
    // without looking ahead (as if round 3 were the last) the first choice is 1-5, 3-4 ...
    const flat = must(pairSwiss({ ...s, settings: { ...s.settings, rounds: 3 } }));
    expect(flat.games.map((g) => [g.white, g.black])).toEqual([[1, 5], [3, 4]]);
    // ... after which round 4 has no legal pairing
    const dead = structuredClone(s);
    dead.rounds.push({ ...flat, games: flat.games.map((g) => ({ ...g, result: '1/2' as const })) });
    expect(pairSwiss(dead)).toMatchObject({ ok: false, code: 'NO_LEGAL_PAIRING' });
    // looking ahead it picks another pairing, and round 4 can be paired
    expect(pair(s)).toEqual([[1, 4], [3, 5]]);
    let t = must(nextRound(s));
    t = results(t, ['1/2', '1/2']);
    expect(nextRound(t).ok).toBe(true);
  });
});

/** Plays a whole Swiss tournament with random results; returns the first problem, or null. */
function playSwiss(n: number, seed: number, scenario: Scenario, events: boolean): string | null {
  const rounds = maxSwissRounds(n);
  const players = Array.from({ length: n }, (_, i) => (scenario === 'top' ? { name: `P${i}`, rating: 2400 - 10 * i } : { name: `P${i}` }));
  let s = must(createTournament({ name: 't', format: 'swiss', seed, players, settings: { rounds } }));
  const rand = rng(seed, 'results', scenario);
  for (let r = 1; r <= rounds; r++) {
    if (events) {
      // a withdrawal, a late entry or an absence now and then
      const u = rand();
      const active = s.players.filter((p) => p.withdrawn === undefined);
      const p = active[Math.floor(rand() * active.length)];
      if (u < 0.08 && active.length > 3) s = must(withdrawPlayer(s, p.id));
      else if (u < 0.14) s = must(addLatePlayer(s, { name: `L${r}` }));
      else if (u < 0.22 && p.joined <= r) s = must(setAbsent(s, p.id, r, rand() < 0.5 ? 0 : 0.5));
    }
    let res = nextRound(s);
    if (!res.ok && events && res.code === 'NO_LEGAL_PAIRING') res = nextRound(s, { relaxColors: true });
    if (!res.ok) {
      // with withdrawals and absences a round may have no pairing at all: that must be a clean answer
      if (events && (res.code === 'NO_LEGAL_PAIRING' || res.code === 'TOO_FEW_PLAYERS')) return null;
      return `round ${r}: ${res.code}`;
    }
    s = res.value;
    const v = swissViolation(s);
    if (v) return v;
    playLastRound(s, rand, scenario);
    if (events && rand() < 0.05 && s.rounds[r - 1].games.length) s.rounds[r - 1].games[0].result = rand() < 0.5 ? '+-' : '-+';
  }
  return null;
}

describe('random Swiss tournaments (fixed seeds)', () => {
  // about 2 s alone; the timeout leaves room for a busy machine running the whole suite in parallel
  it('1000 tournaments at the round limit: every round paired, every rule kept', { timeout: 30_000 }, () => {
    const rand = rng(20261216, 'swiss-1000');
    for (let t = 0; t < 1000; t++) {
      const n = 2 + Math.floor(rand() * 19);
      const seed = Math.floor(rand() * 2 ** 32);
      const scenario: Scenario = t % 2 ? 'top' : 'random';
      const problem = playSwiss(n, seed, scenario, false);
      expect(problem, `n=${n} seed=${seed} scenario=${scenario}`).toBeNull();
    }
  });

  it('200 tournaments with withdrawals, late entries, absences and forfeits: legal pairing or a clean NO_LEGAL_PAIRING', { timeout: 30_000 }, () => {
    const rand = rng(20261216, 'swiss-events');
    for (let t = 0; t < 200; t++) {
      const n = 3 + Math.floor(rand() * 14);
      const seed = Math.floor(rand() * 2 ** 32);
      const scenario: Scenario = t % 2 ? 'top' : 'random';
      expect(playSwiss(n, seed, scenario, true), `n=${n} seed=${seed} scenario=${scenario}`).toBeNull();
    }
  });
});
