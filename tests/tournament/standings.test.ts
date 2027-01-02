import { describe, expect, it } from 'vitest';
import { createTournament, nextRound, setAbsent, setResult, withdrawPlayer } from '../../src/core/tournament/state.ts';
import { completedRounds, roundEntries, standings, type Standing } from '../../src/core/tournament/standings.ts';
import type { Format, Result, Settings, TournamentState } from '../../src/core/tournament/types.ts';
import { must } from './helpers.ts';

function make(format: Format, n: number, settings: Partial<Settings> = {}): TournamentState {
  const players = Array.from({ length: n }, (_, i) => ({ name: `P${i + 1}` }));
  return must(createTournament({ name: 's', format, seed: 1, players, settings: { seeding: 'manual', ...settings } }));
}

/** Enters `result` in every game of the round that has none yet. */
function fill(s: TournamentState, round: number, result: Result): TournamentState {
  s.rounds[round - 1].games.forEach((g, b) => {
    if (g.result === null) s = must(setResult(s, { round, board: b + 1 }, result));
  });
  return s;
}

const pts = (st: Standing[], id: number) => st.find((x) => x.player === id)!.points;
const total = (st: Standing[]) => st.reduce((a, x) => a + x.points, 0);

describe('standings', () => {
  it('Swiss: forfeit and tie-breaks from the rounds (same example as the tie-break test)', () => {
    const s = make('swiss', 4, { rounds: 3 });
    s.rounds = [
      { n: 1, games: [{ white: 1, black: 2, result: '1-0' }, { white: 3, black: 4, result: '+-' }], byes: [] },
      { n: 2, games: [{ white: 1, black: 3, result: '1/2' }, { white: 2, black: 4, result: '1-0' }], byes: [] },
      { n: 3, games: [{ white: 1, black: 4, result: '1-0' }, { white: 3, black: 2, result: '1-0' }], byes: [] },
    ];
    const st = standings(s);
    expect(st.map((x) => [x.player, x.rank, x.points])).toEqual([[3, 1, 2.5], [1, 2, 2.5], [2, 3, 1], [4, 4, 0]]);
    expect(st[0].tb).toEqual({ bh: 4.5, bhc1: 3.5, sb: 3.25, wins: 1 });
  });

  it('Swiss: late entry points, pairing-allocated and absent byes, rounds after a withdrawal', () => {
    const s = make('swiss', 5, { rounds: 3, latePoints: 0.5, pabPoints: 0.5 });
    s.players.push({ id: 6, name: 'Late', seedNo: 6, joined: 3 });
    s.players[4].withdrawn = 1;
    s.rounds = [
      { n: 1, games: [{ white: 1, black: 2, result: '1-0' }, { white: 3, black: 4, result: '0-1' }], byes: [{ player: 5, kind: 'pab', points: 0.5 }] },
      { n: 2, games: [{ white: 4, black: 1, result: '1/2' }], byes: [{ player: 2, kind: 'absent', points: 0.5 }, { player: 3, kind: 'pab', points: 0.5 }] },
    ];
    const e = roundEntries(s);
    expect(e.get(6)).toEqual([{ opp: null, score: 0.5 }, { opp: null, score: 0.5 }]);
    expect(e.get(5)).toEqual([{ opp: null, score: 0.5 }, { opp: null, score: 0 }]);
    expect(e.get(2)).toEqual([{ opp: '1', score: 0 }, { opp: null, score: 0.5 }]);
    expect(standings(s).find((x) => x.player === 1)!.points).toBe(1.5);
  });

  it('round-robin with an odd number: the rest gives 0 and is left out of the tie-breaks', () => {
    let s = make('rr', 5);
    expect(s.rounds.every((r) => r.byes.length === 1 && r.byes[0].kind === 'rest' && r.byes[0].points === 0)).toBe(true);
    s.rounds.forEach((r, i) => r.games.forEach((_, b) => (s = must(setResult(s, { round: i + 1, board: b + 1 }, '1/2')))));
    const e = roundEntries(s);
    expect([...e.values()].every((rounds) => rounds.length === 4 && rounds.every((x) => x.opp !== null))).toBe(true);
    expect(standings(s).every((x) => x.points === 2 && x.tb.sb === 4 && x.rank === 1)).toBe(true);
  });

  it('round-robin withdrawal: the later games are lost by forfeit, and cancelling it clears them', () => {
    let s = make('rr', 4);
    s = must(setResult(s, { round: 1, board: 1 }, '1-0'));
    s = must(withdrawPlayer(s, 2));
    const later = s.rounds.slice(1).flatMap((r) => r.games.filter((g) => g.white === 2 || g.black === 2));
    expect(later.map((g) => [g.result, g.auto])).toEqual(later.map((g) => [g.white === 2 ? '-+' : '+-', true]));
    // round 1 of player 2 (board 2: 2-3) had no result: it is lost too, the player plays no more
    expect(s.players[1].withdrawn).toBe(0);
    s = must(withdrawPlayer(s, 2, null));
    expect(s.rounds.flatMap((r) => r.games).filter((g) => g.auto)).toHaveLength(0);
  });

  it('round-robin absence: that game is lost by forfeit, 0 points only', () => {
    let s = make('rr', 4);
    expect(setAbsent(s, 1, 2, 0.5)).toMatchObject({ ok: false, code: 'NOT_ALLOWED' });
    s = must(setAbsent(s, 1, 2, 0));
    const g = s.rounds[1].games.find((x) => x.white === 1 || x.black === 1)!;
    expect(g).toMatchObject({ result: g.white === 1 ? '-+' : '+-', auto: true });
    s = must(setAbsent(s, g.white === 1 ? g.black : g.white, 2, 0));
    expect(s.rounds[1].games.find((x) => x.white === 1 || x.black === 1)!.result).toBe('--');
  });
});

describe('standings after a round', () => {
  it('round-robin absence: the forfeit of a round not played yet counts only from that round', () => {
    let s = fill(make('rr', 4), 1, '1/2');
    s = must(setAbsent(s, 1, 3, 0));
    const g = s.rounds[2].games.find((x) => x.white === 1 || x.black === 1)!;
    const opp = g.white === 1 ? g.black : g.white;
    // every round exists from the start: round 3 already holds the forfeit, but round 2 has no result yet
    expect(completedRounds(s)).toBe(1);
    expect(pts(standings(s), opp)).toBe(1.5);
    expect(pts(standings(s, completedRounds(s)), opp)).toBe(0.5);
    s = fill(s, 2, '1/2');
    expect(completedRounds(s)).toBe(2);
    expect(pts(standings(s, completedRounds(s)), opp)).toBe(1);
    s = fill(s, 3, '1/2');
    expect(completedRounds(s)).toBe(3);
    expect([pts(standings(s, 3), opp), pts(standings(s, 3), 1)]).toEqual([2, 1]);
  });

  it('round-robin withdrawal: the forfeits of the later rounds count only as those rounds are played', () => {
    let s = fill(make('rr', 6), 1, '1-0');
    const after1 = standings(s);
    s = must(withdrawPlayer(s, 2));
    expect(s.players[1].withdrawn).toBe(1);
    // rounds 2 to 5 each hold one forfeit of player 2
    expect(total(standings(s))).toBe(3 + 4);
    expect(completedRounds(s)).toBe(1);
    expect(standings(s, completedRounds(s))).toEqual(after1);
    s = fill(s, 2, '1/2');
    expect(completedRounds(s)).toBe(2);
    expect(total(standings(s, completedRounds(s)))).toBe(3 + 3);
  });

  it('Swiss: a paired round without every result is left out; upTo outside the rounds is clamped', () => {
    let s = make('swiss', 6, { rounds: 3 });
    s = fill(must(nextRound(s)), 1, '1-0');
    const after1 = standings(s);
    s = must(nextRound(s));
    s = must(setResult(s, { round: 2, board: 1 }, '0-1'));
    expect(completedRounds(s)).toBe(1);
    expect(standings(s, completedRounds(s))).toEqual(after1);
    expect(standings(s)).not.toEqual(after1);
    expect(standings(s, 99)).toEqual(standings(s));
    expect(standings(s, -1).every((x) => x.points === 0 && x.rank === 1)).toBe(true);
    expect(completedRounds(make('swiss', 6, { rounds: 3 }))).toBe(0);
  });
});
