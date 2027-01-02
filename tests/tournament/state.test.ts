import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { rng } from '../../src/core/tournament/rng.ts';
import {
  addLatePlayer,
  createTournament,
  endRoundRobin,
  nextRound,
  parseTournament,
  setAbsent,
  setResult,
  undoRound,
  withdrawPlayer,
} from '../../src/core/tournament/state.ts';
import { progress } from '../../src/core/tournament/progress.ts';
import { completedRounds, lastEnteredRound, placements, standings, standingsRound } from '../../src/core/tournament/standings.ts';
import type { Format, TournamentState } from '../../src/core/tournament/types.ts';
import { deepFreeze, must, playLastRound } from './helpers.ts';

const names = (n: number) => Array.from({ length: n }, (_, i) => ({ name: `P${i + 1}` }));
const make = (format: Format, n: number, rounds?: number) =>
  must(createTournament({ name: 'x', format, seed: 42, players: names(n), ...(rounds ? { settings: { rounds } } : {}) }));

describe('tournament state', () => {
  it('round-robin from start to finish', () => {
    let s = make('rr', 6);
    expect(s.rounds).toHaveLength(5);
    s.rounds.forEach((r, i) => r.games.forEach((_, b) => (s = must(setResult(s, { round: i + 1, board: b + 1 }, b % 2 ? '1-0' : '1/2')))));
    const st = standings(s);
    expect(st.reduce((a, x) => a + x.points, 0)).toBe(15);
    expect(nextRound(s)).toEqual({ ok: false, code: 'NOT_ALLOWED' });
  });

  it('Swiss from start to finish, then FINISHED', () => {
    let s = make('swiss', 7, 3);
    const rand = rng(1, 'flow');
    for (let r = 0; r < 3; r++) {
      expect(nextRound(s).ok).toBe(true);
      s = must(nextRound(s));
      expect(nextRound(s)).toEqual(r < 2 ? { ok: false, code: 'RESULTS_MISSING', data: { round: r + 1 } } : { ok: false, code: 'FINISHED' });
      playLastRound(s, rand, 'random');
    }
    expect(nextRound(s)).toEqual({ ok: false, code: 'FINISHED' });
    expect(standings(s)).toHaveLength(7);
  });

  it('Swiss: a result cleared in an earlier round holds the next pairing back (the first round with a gap)', () => {
    const fill = (x: TournamentState, r: number) => {
      x.rounds[r - 1].games.forEach((_, b) => (x = must(setResult(x, { round: r, board: b + 1 }, '1/2'))));
      return x;
    };
    let s = fill(must(nextRound(make('swiss', 6, 4))), 1);
    s = fill(must(nextRound(s)), 2);
    s = must(setResult(s, { round: 1, board: 2 }, null));
    expect(nextRound(s)).toEqual({ ok: false, code: 'RESULTS_MISSING', data: { round: 1 } });
    s = must(setResult(s, { round: 2, board: 3 }, null));
    expect(nextRound(s)).toEqual({ ok: false, code: 'RESULTS_MISSING', data: { round: 1 } });
    s = must(setResult(s, { round: 1, board: 2 }, '1-0'));
    expect(nextRound(s)).toEqual({ ok: false, code: 'RESULTS_MISSING', data: { round: 2 } });
    expect(nextRound(must(setResult(s, { round: 2, board: 3 }, '0-1'))).ok).toBe(true);
  });

  it('round-robin ended early: after the last round with an entered result, then no changes until it goes on again', () => {
    let s = make('rr', 4);
    expect(endRoundRobin(s, true)).toEqual({ ok: false, code: 'RESULTS_MISSING', data: { round: 1 } });
    expect(endRoundRobin(make('swiss', 4, 2), true)).toEqual({ ok: false, code: 'NOT_ALLOWED' });
    s = must(setResult(s, { round: 1, board: 1 }, '1-0'));
    s = must(setResult(s, { round: 1, board: 2 }, '1/2'));
    s = must(setResult(s, { round: 2, board: 1 }, '0-1'));
    // an absence in round 3: its forfeit comes on its own and is not a result the organizer entered
    s = must(setAbsent(s, s.rounds[2].games[0].white, 3, 0));
    expect(s.rounds[2].games[0]).toMatchObject({ result: '-+', auto: true });
    expect(lastEnteredRound(s)).toBe(2);
    expect(completedRounds(s)).toBe(1);

    const e = must(endRoundRobin(s, true));
    expect(e.ended).toBe(2);
    expect(standingsRound(e)).toBe(2);
    // round 1 (2 points) and the one game of round 2 (1 point); round 2 board 2 and round 3 do not count
    expect(standings(e, standingsRound(e)).reduce((a, x) => a + x.points, 0)).toBe(3);
    expect(progress(e).kind).toBe('done');
    const refused = [
      (x: TournamentState) => setResult(x, { round: 2, board: 2 }, '1-0'),
      (x: TournamentState) => setAbsent(x, 1, 3, 0),
      (x: TournamentState) => withdrawPlayer(x, 1),
      (x: TournamentState) => addLatePlayer(x, { name: 'L' }),
      (x: TournamentState) => endRoundRobin(x, true),
    ];
    for (const op of refused) expect(op(e)).toEqual({ ok: false, code: 'FINISHED' });
    expect(must(parseTournament(JSON.parse(JSON.stringify(e))))).toEqual(e);
    expect(parseTournament({ ...e, ended: 0 })).toEqual({ ok: false, code: 'BAD_STATE' });
    expect(parseTournament({ ...must(nextRound(make('swiss', 4, 2))), ended: 1 })).toEqual({ ok: false, code: 'BAD_STATE' });

    const back = must(endRoundRobin(e, false));
    expect(back.ended).toBeUndefined();
    expect(progress(back)).toEqual({ kind: 'round', round: 2, of: 3 });
    expect(must(setResult(back, { round: 2, board: 2 }, '1-0')).rounds[1].games[1].result).toBe('1-0');
    // every result in: nothing to end early
    let full = make('rr', 4);
    full.rounds.forEach((r, i) => r.games.forEach((_, b) => (full = must(setResult(full, { round: i + 1, board: b + 1 }, '1-0')))));
    expect(endRoundRobin(full, true)).toEqual({ ok: false, code: 'FINISHED' });
  });

  it('knockouts from start to finish', () => {
    for (const format of ['ko', 'dko'] as const) {
      let s = make(format, 6);
      for (let m = s.matches.find((x) => x.games.some((g) => g.result === null)); m; m = s.matches.find((x) => x.games.some((g) => g.result === null))) {
        s = must(setResult(s, { match: m.id, game: m.games.findIndex((g) => g.result === null) + 1 }, '1-0'));
      }
      expect(placements(s)[0].rank).toBe(1);
      expect(placements(s).filter((p) => p.out === null)).toHaveLength(1);
    }
  });

  it('error codes', () => {
    expect(createTournament({ name: 'x', format: 'swiss', seed: 1, players: names(1) })).toEqual({ ok: false, code: 'TOO_FEW_PLAYERS' });
    expect(createTournament({ name: 'x', format: 'swiss', seed: -1, players: names(4) })).toEqual({ ok: false, code: 'BAD_INPUT' });
    expect(createTournament({ name: 'x', format: 'xx' as Format, seed: 1, players: names(4) })).toEqual({ ok: false, code: 'BAD_INPUT' });
    expect(createTournament({ name: 'x', format: 'ko', seed: 1, players: names(4), settings: { gamesPerMatch: 3 as 1 } })).toEqual({ ok: false, code: 'BAD_INPUT' });
    expect(createTournament({ name: 'x', format: 'swiss', seed: 1, players: names(10), settings: { rounds: 8 } })).toEqual({
      ok: false,
      code: 'SWISS_TOO_MANY_ROUNDS',
      data: { max: 7 },
    });
    const rr = make('rr', 4);
    expect(setResult(rr, { round: 9, board: 1 }, '1-0')).toEqual({ ok: false, code: 'UNKNOWN_GAME' });
    expect(setResult(rr, { match: 'W1-1', game: 1 }, '1-0')).toEqual({ ok: false, code: 'NOT_ALLOWED' });
    expect(setResult(rr, { round: 1, board: 1 }, 'x' as '1-0')).toEqual({ ok: false, code: 'BAD_INPUT' });
    expect(withdrawPlayer(rr, 99)).toEqual({ ok: false, code: 'UNKNOWN_PLAYER' });
    expect(setAbsent(rr, 1, 99, 0)).toEqual({ ok: false, code: 'BAD_INPUT' });
    expect(undoRound(rr)).toEqual({ ok: false, code: 'NOT_ALLOWED' });
    const sw = must(nextRound(make('swiss', 6, 3)));
    expect(withdrawPlayer(sw, 1, 0)).toEqual({ ok: false, code: 'ROUND_PAIRED', data: { round: 1 } });
    expect(setAbsent(sw, 1, 1, 0)).toEqual({ ok: false, code: 'ROUND_PAIRED', data: { round: 1 } });
  });

  it('late entry in round-robin and knockouts only before any result', () => {
    const rr = must(addLatePlayer(make('rr', 4), { name: 'P5' }));
    expect(rr.players).toHaveLength(5);
    expect(rr.rounds).toHaveLength(5);
    const played = must(setResult(make('ko', 4), { match: 'W1-1', game: 1 }, '1-0'));
    expect(addLatePlayer(played, { name: 'P5' })).toEqual({ ok: false, code: 'NOT_ALLOWED' });
  });

  it('plain JSON: survives a round trip, the version is checked', () => {
    let s = must(nextRound(make('swiss', 5, 2)));
    s = must(setAbsent(s, 2, 2, 0.5));
    expect(JSON.parse(JSON.stringify(s))).toEqual(s);
    expect(must(parseTournament(JSON.parse(JSON.stringify(s))))).toEqual(s);
    expect(parseTournament({ ...s, v: 2 })).toEqual({ ok: false, code: 'BAD_VERSION', data: { v: 2 } });
    expect(parseTournament(null)).toEqual({ ok: false, code: 'BAD_STATE' });
    expect(parseTournament({ ...s, rounds: undefined })).toEqual({ ok: false, code: 'BAD_STATE' });
  });

  it('never changes the state it is given', () => {
    const run = (s: TournamentState, ops: Array<(x: TournamentState) => unknown>) => {
      deepFreeze(s);
      for (const op of ops) op(s);
    };
    const sw = must(nextRound(make('swiss', 6, 3)));
    run(sw, [
      (x) => setResult(x, { round: 1, board: 1 }, '1-0'),
      (x) => undoRound(x),
      (x) => addLatePlayer(x, { name: 'L' }),
      (x) => withdrawPlayer(x, 1),
      (x) => setAbsent(x, 1, 2, 0),
    ]);
    const done = structuredClone(sw);
    done.rounds[0].games.forEach((g) => (g.result = '1/2'));
    run(done, [(x) => nextRound(x), (x) => standings(x)]);
    run(make('rr', 5), [(x) => setResult(x, { round: 1, board: 1 }, '1-0'), (x) => withdrawPlayer(x, 1), (x) => setAbsent(x, 2, 1, 0), (x) => addLatePlayer(x, { name: 'L' })]);
    run(make('dko', 5), [(x) => setResult(x, { match: 'W1-2', game: 1 }, '0-1'), (x) => withdrawPlayer(x, 1), (x) => setAbsent(x, 2, 1, 0), (x) => placements(x)]);
  });

  it('the core has no randomness or clock of its own', () => {
    const dir = join(import.meta.dirname, '../../src/core/tournament');
    for (const f of readdirSync(dir)) {
      const src = readFileSync(join(dir, f), 'utf8');
      expect(src, f).not.toMatch(/Math\.random|Date\.now|new Date|performance\.now/);
    }
  });
});
