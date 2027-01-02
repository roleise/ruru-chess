import { describe, expect, it } from 'vitest';
import { earlyEnd, fewerRounds, missingResult, pairPlan } from '../../src/core/tournament/assist.ts';
import { createTournament, nextRound, setAbsent, setResult, setRounds, undoRound, withdrawPlayer } from '../../src/core/tournament/state.ts';
import { canFinish } from '../../src/core/tournament/swiss.ts';
import type { Result, TournamentState } from '../../src/core/tournament/types.ts';
import { must } from './helpers.ts';

type Step = ['pair', boolean] | ['res', number, number, Result] | ['absent', number, number] | ['withdraw', number];

/** A Swiss tournament of P0..P(n-1) replayed step by step (pairing with relaxed colours when the step says so). */
function replay(n: number, rounds: number, seed: number, steps: Step[]): TournamentState {
  let s = must(createTournament({ name: 't', format: 'swiss', seed, players: Array.from({ length: n }, (_, i) => ({ name: `P${i}` })), settings: { rounds } }));
  for (const st of steps) {
    if (st[0] === 'pair') s = must(nextRound(s, { relaxColors: st[1] }));
    else if (st[0] === 'res') s = must(setResult(s, { round: st[1], board: st[2] }, st[3]));
    else if (st[0] === 'absent') s = must(setAbsent(s, st[1], st[2], 0));
    else s = must(withdrawPlayer(s, st[1]));
  }
  return s;
}

/** Pairs round r and enters its results, board by board. */
const round = (r: number, results: Result[]): Step[] => [['pair', false], ...results.map((x, i): Step => ['res', r, i + 1, x])];

// found by searching small random tournaments with the core (see the assist.ts cases)
const ENDS = (): TournamentState =>
  replay(5, 4, 793908357, [...round(1, ['1/2', '1-0']), ...round(2, ['1-0', '0-1']), ...round(3, ['1-0', '1-0']), ['absent', 2, 4], ['withdraw', 1]]);
const RELAXES = (): TournamentState =>
  replay(7, 5, 223154783, [
    ...round(1, ['1-0', '1-0', '1-0']),
    ...round(2, ['1/2', '1-0', '1/2']),
    ['absent', 7, 3],
    ['withdraw', 2],
    ...round(3, ['0-1', '0-1']),
    ...round(4, ['0-1', '0-1', '0-1']),
  ]);
const FINISH = (): TournamentState =>
  replay(9, 7, 79320430, [
    ...round(1, ['0-1', '1/2', '0-1', '0-1']),
    ['withdraw', 7],
    ...round(2, ['0-1', '0-1', '0-1', '1/2']),
    ...round(3, ['1/2', '1-0', '0-1', '1/2']),
    ['absent', 6, 4],
    ...round(4, ['0-1', '1/2', '1/2']),
    ['absent', 4, 5],
    ...round(5, ['1/2', '1/2', '0-1']),
  ]);

describe('pairPlan: what to offer before pairing the next Swiss round', () => {
  it('ok while strict colours pair it; another refusal is passed on', () => {
    const s = replay(6, 3, 1, []);
    expect(pairPlan(s)).toEqual({ kind: 'ok' });
    expect(pairPlan(must(nextRound(s)))).toEqual({ kind: 'error', code: 'RESULTS_MISSING' });
  });

  it('relax: only relaxed colours pair it, and the tournament can also end after the last round', () => {
    const s = RELAXES();
    expect(nextRound(s)).toMatchObject({ ok: false, code: 'NO_LEGAL_PAIRING' });
    expect(pairPlan(s)).toEqual({ kind: 'relax', endAfter: 4 });
    expect(nextRound(s, { relaxColors: true }).ok).toBe(true);
    expect(must(setRounds(s, 4)).settings.rounds).toBe(4);
  });

  it('end: not even relaxed colours pair it; ending after the last round is what is left', () => {
    const s = ENDS();
    expect(pairPlan(s)).toEqual({ kind: 'end', endAfter: 3 });
    expect(nextRound(s, { relaxColors: true }).ok).toBe(false);
    expect(nextRound(must(setRounds(s, 3)))).toMatchObject({ ok: false, code: 'FINISHED' });
  });

  it("finish: strict colours would cut the end; relaxed colours, or the most rounds with which strict colours pair it", () => {
    const s = FINISH();
    expect(nextRound(s)).toMatchObject({ ok: false, code: 'NO_LEGAL_PAIRING', data: { reason: 'finish' } });
    expect(pairPlan(s)).toEqual({ kind: 'finish', fewer: 6 });
    expect(nextRound(s, { relaxColors: true }).ok).toBe(true);
    expect(nextRound(must(setRounds(s, 6))).ok).toBe(true);
  });
});

describe('fewerRounds: after withdrawals and absences', () => {
  it('the most rounds below the current number with which every round can still be paired', () => {
    const s = ENDS();
    expect(canFinish(s)).not.toBe('yes');
    const k = fewerRounds(s);
    expect(k).toBe(3);
    expect(canFinish(must(setRounds(s, k!)))).toBe('yes');
    expect(fewerRounds(replay(6, 3, 1, []))).toBe(2);
  });
});

describe('earlyEnd: ending a Swiss tournament now', () => {
  it('after a complete round; cancelling a pairing without results; never in a half-played round', () => {
    let s = must(nextRound(replay(6, 4, 1, [])));
    expect(earlyEnd(s)).toBeNull();
    for (let b = 1; b <= 3; b++) s = must(setResult(s, { round: 1, board: b }, '1-0'));
    expect(earlyEnd(s)).toEqual({ after: 1, undo: false });
    s = must(nextRound(s));
    expect(earlyEnd(s)).toEqual({ after: 1, undo: true });
    expect(must(setRounds(must(undoRound(s)), 1)).settings.rounds).toBe(1);
    s = must(setResult(s, { round: 2, board: 1 }, '1/2'));
    expect(earlyEnd(s)).toBeNull();
    s = must(setResult(s, { round: 2, board: 2 }, '1/2'));
    s = must(setResult(s, { round: 2, board: 3 }, '0-1'));
    expect(earlyEnd(s)).toEqual({ after: 2, undo: false });
    expect(earlyEnd(must(setRounds(s, 2)))).toBeNull();
    const rr = must(createTournament({ name: 't', format: 'rr', seed: 1, players: [{ name: 'A' }, { name: 'B' }, { name: 'C' }] }));
    expect(earlyEnd(rr)).toBeNull();
  });
});

describe('missingResult: the game the current standings wait for', () => {
  it('the first game without a result after the complete rounds, also in an earlier round', () => {
    let s = replay(6, 3, 1, round(1, ['1-0', '1-0', '1-0']));
    expect(missingResult(s)).toBeNull();
    s = must(nextRound(s));
    s = must(setResult(s, { round: 2, board: 1 }, '1/2'));
    expect(missingResult(s)).toEqual({ round: 2, board: 2 });
    s = must(setResult(s, { round: 1, board: 3 }, null));
    expect(missingResult(s)).toEqual({ round: 1, board: 3 });
  });
});
