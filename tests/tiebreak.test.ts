import { describe, expect, it } from 'vitest';
import { rankOrder, rankStandings, tiebreaks, tiebreaksByRound, type TbEntry } from '../src/core/tiebreak.ts';

describe('tie-breaks', () => {
  it('Buchholz, Cut-1, Sonneborn-Berger και νίκες', () => {
    // 4-player pool: A 2½, B 2, C 1, D ½
    const g = (opp: string, score: number) => ({ opp, score });
    const tb = tiebreaks([
      { name: 'A', points: 2.5, games: [g('B', 0.5), g('C', 1), g('D', 1)] },
      { name: 'B', points: 2, games: [g('A', 0.5), g('C', 0.5), g('D', 1)] },
      { name: 'C', points: 1, games: [g('A', 0), g('B', 0.5), g('D', 0.5)] },
      { name: 'D', points: 0.5, games: [g('A', 0), g('B', 0), g('C', 0.5)] },
    ]);
    expect(tb.get('A')).toEqual({ bh: 3.5, bhc1: 3, sb: 1 + 1 + 0.5, wins: 2 });
    expect(tb.get('B')).toEqual({ bh: 4, bhc1: 3.5, sb: 1.25 + 0.5 + 0.5, wins: 1 });
    expect(tb.get('C')!.sb).toBe(1 + 0.25);
    expect(tb.get('D')).toEqual({ bh: 5.5, bhc1: 4.5, sb: 0.5, wins: 0 });
  });
});

describe('tie-breaks by round (rounds without a game)', () => {
  const r = (opp: string | null, score: number) => ({ opp, score });

  it('gives the same values as tiebreaks() when every game was played', () => {
    const entries: TbEntry[] = [
      { name: 'A', rounds: [r('B', 0.5), r('C', 1), r('D', 1)] },
      { name: 'B', rounds: [r('A', 0.5), r('C', 0.5), r('D', 1)] },
      { name: 'C', rounds: [r('A', 0), r('B', 0.5), r('D', 0.5)] },
      { name: 'D', rounds: [r('A', 0), r('B', 0), r('C', 0.5)] },
    ];
    const old = tiebreaks(entries.map((e) => ({ name: e.name, points: e.rounds.reduce((a, x) => a + x.score, 0), games: e.rounds.map((x) => ({ opp: x.opp!, score: x.score })) })));
    expect(tiebreaksByRound(entries)).toEqual(old);
  });

  // R1: A beats B, C wins by forfeit against D. R2: A-C draw, B beats D. R3: A beats D, C beats B.
  const swiss: TbEntry[] = [
    { name: 'A', rounds: [r('B', 1), r('C', 0.5), r('D', 1)] },
    { name: 'B', rounds: [r('A', 0), r('D', 1), r('C', 0)] },
    { name: 'C', rounds: [r(null, 1), r('A', 0.5), r('B', 1)] },
    { name: 'D', rounds: [r(null, 0), r('B', 0), r('A', 0)] },
  ];

  it('virtual opponent for own rounds without a game, draws for the opponents ones, wins only over the board', () => {
    const tb = tiebreaksByRound(swiss);
    // opponents' scores with unplayed rounds as draws: A 2.5, B 1, C 0.5+0.5+1 = 2, D 0.5+0+0 = 0.5
    expect(tb.get('A')).toEqual({ bh: 1 + 2 + 0.5, bhc1: 3, sb: 1 + 1 + 0.5, wins: 2 });
    expect(tb.get('B')).toEqual({ bh: 2.5 + 0.5 + 2, bhc1: 4.5, sb: 0.5, wins: 1 });
    // C round 1: virtual opponent 0 + (1 - 1) + 0.5 x 2 = 1
    expect(tb.get('C')).toEqual({ bh: 1 + 2.5 + 1, bhc1: 3.5, sb: 1 + 1.25 + 1, wins: 1 });
    // D round 1: virtual opponent 0 + (1 - 0) + 0.5 x 2 = 2
    expect(tb.get('D')).toEqual({ bh: 2 + 1 + 2.5, bhc1: 4.5, sb: 0, wins: 0 });
  });

  it('virtual opponent counts the points before the round and the rounds after it', () => {
    const tb = tiebreaksByRound([
      { name: 'P', rounds: [r('Q', 1), r('Q', 0.5), r(null, 0), r('Q', 0)] },
      { name: 'Q', rounds: [r('P', 0), r('P', 0.5), r('P', 1)] },
    ]);
    // round 3 of P: 1.5 before + (1 - 0) + 0.5 x 1 = 3
    expect(tb.get('P')!.bh).toBe(1.5 * 3 + 3);
  });

  it('ranks the Swiss example by BH Cut-1 when points are equal', () => {
    const ranked = rankStandings(swiss, rankOrder('swiss'));
    expect(ranked.map((x) => [x.name, x.rank])).toEqual([['C', 1], ['A', 2], ['B', 3], ['D', 4]]);
  });

  it('direct encounter separates two tied players who met', () => {
    const ranked = rankStandings(
      [
        { name: 'P', rounds: [r('Q', 1), r('S', 0)] },
        { name: 'Q', rounds: [r('P', 0), r('S', 1)] },
        { name: 'S', rounds: [r('P', 1), r('Q', 0), r(null, 1)] },
      ],
      ['de'],
    );
    expect(ranked.map((x) => [x.name, x.rank, x.de])).toEqual([['S', 1, null], ['P', 2, 1], ['Q', 3, 0]]);
  });

  it('direct encounter: three tied players who all met share the place when equal', () => {
    const ranked = rankStandings(
      [
        { name: 'P', rounds: [r('Q', 1), r('R', 0)] },
        { name: 'Q', rounds: [r('P', 0), r('R', 1)] },
        { name: 'R', rounds: [r('P', 1), r('Q', 0)] },
      ],
      ['de'],
    );
    expect(ranked.map((x) => [x.name, x.rank, x.de])).toEqual([['P', 1, 1], ['Q', 1, 1], ['R', 1, 1]]);
  });

  it('direct encounter does not apply when not everyone in the group met', () => {
    const ranked = rankStandings(
      [
        { name: 'P', rounds: [r('Q', 1), r(null, 0)] },
        { name: 'Q', rounds: [r('P', 0), r(null, 1)] },
        { name: 'R', rounds: [r(null, 1), r(null, 0)] },
      ],
      ['de'],
    );
    expect(ranked.map((x) => [x.name, x.rank, x.de])).toEqual([['P', 1, null], ['Q', 1, null], ['R', 1, null]]);
  });

  it('orders for round-robin and Swiss', () => {
    expect(rankOrder('rr')).toEqual(['sb', 'de', 'wins']);
    expect(rankOrder('swiss')).toEqual(['bhc1', 'bh', 'sb', 'de']);
  });
});
