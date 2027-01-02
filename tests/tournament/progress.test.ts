import { describe, expect, it } from 'vitest';
import { progress } from '../../src/core/tournament/progress.ts';
import { createTournament, nextRound, setResult, setRounds, type GameRef } from '../../src/core/tournament/state.ts';
import type { Format, Result, TournamentState } from '../../src/core/tournament/types.ts';

const make = (format: Format, n: number, rounds?: number): TournamentState => {
  const out = createTournament({ name: 't', format, seed: 7, players: Array.from({ length: n }, (_, i) => ({ name: `P${i + 1}` })), settings: rounds ? { rounds } : {} });
  if (!out.ok) throw new Error(out.code);
  return out.value;
};
const ok = (o: ReturnType<typeof nextRound>): TournamentState => {
  if (!o.ok) throw new Error(o.code);
  return o.value;
};
/** every game still without a result in round r gets `result` */
const fillRound = (s: TournamentState, r: number, result: Result) => {
  s.rounds[r - 1].games.forEach((g, i) => g.result === null && (s = ok(setResult(s, { round: r, board: i + 1 }, result))));
  return s;
};

describe('progress', () => {
  it('Swiss: the first round missing a result, then the end with the players in first place', () => {
    let s = make('swiss', 4, 2);
    expect(progress(s)).toEqual({ kind: 'round', round: 1, of: 2 });
    s = ok(nextRound(s));
    expect(progress(s)).toEqual({ kind: 'round', round: 1, of: 2 });
    s = fillRound(s, 1, '1-0');
    expect(progress(s)).toEqual({ kind: 'round', round: 2, of: 2 });
    s = fillRound(ok(nextRound(s)), 2, '1-0');
    const p = progress(s);
    expect(p.kind).toBe('done');
    if (p.kind === 'done') expect(p.first).toHaveLength(1);
    // ending early with fewer rounds is an end too
    let e = fillRound(ok(nextRound(make('swiss', 6, 3))), 1, '1/2');
    expect(progress(e)).toEqual({ kind: 'round', round: 2, of: 3 });
    e = ok(setRounds(e, 1));
    const pe = progress(e);
    expect(pe.kind === 'done' && pe.first.length).toBe(6);
  });

  it('round-robin: all rounds exist from the start; the round in play is the first with a missing result', () => {
    let s = make('rr', 4);
    expect(progress(s)).toEqual({ kind: 'round', round: 1, of: 3 });
    s = fillRound(s, 1, '1-0');
    s = ok(setResult(s, { round: 3, board: 1 }, '1/2'));
    expect(progress(s)).toEqual({ kind: 'round', round: 2, of: 3 });
    s = fillRound(fillRound(s, 2, '0-1'), 3, '1-0');
    expect(progress(s).kind).toBe('done');
  });

  it('knockout: the earliest time slot with an undecided match, then the winner', () => {
    let s = make('ko', 6);
    // 8-slot bracket: 2 byes in the first round, so slot 1 has 2 matches to play
    expect(progress(s)).toEqual({ kind: 'round', round: 1, of: 3 });
    const play = (slot: number) => {
      for (const m of s.matches.filter((x) => x.round === slot && typeof x.a === 'number' && typeof x.b === 'number')) {
        const ref: GameRef = { match: m.id, game: 1 };
        s = ok(setResult(s, ref, '1-0'));
      }
    };
    play(1);
    expect(progress(s)).toEqual({ kind: 'round', round: 2, of: 3 });
    play(2);
    play(3);
    const p = progress(s);
    expect(p.kind).toBe('done');
    if (p.kind === 'done') expect(p.first).toHaveLength(1);
  });
});
