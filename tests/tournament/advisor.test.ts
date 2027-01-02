import { describe, expect, it } from 'vitest';
import { advise, maxSwissRounds, roundMinutes } from '../../src/core/tournament/advisor.ts';

describe('format advisor', () => {
  it('round time: 2 x (minutes + 40 x increment) + 3 minutes change, rounded up', () => {
    expect(roundMinutes({ minutes: 3, increment: 2 })).toBe(12);
    expect(roundMinutes({ minutes: 5, increment: 3 })).toBe(17);
    expect(roundMinutes({ minutes: 10, increment: 5 })).toBe(30);
    expect(roundMinutes({ minutes: 15, increment: 10 })).toBe(47);
  });

  // 10 players, one lesson of 90 minutes
  const lesson = (minutes: number, increment: number) => advise({ players: 10, clock: { minutes, increment }, sessions: { minutes: 90, count: 1 } });

  it('3+2: round-robin does not fit, Swiss 7, knockout worst case with Armageddon every round', () => {
    const a = lesson(3, 2);
    expect(a.rr).toMatchObject({ rounds: 9, minutes: 108, fits: false });
    expect(a.swiss).toMatchObject({ rounds: 7, minutes: 84, fits: true });
    expect(a.ko).toMatchObject({ rounds: 4, perRound: 24, minutes: 96, typical: 72, fits: false });
    expect(a.recommended).toEqual({ format: 'swiss', rounds: 7 });
    expect(a.codes).toEqual([]);
  });

  it('5+3: Swiss 5', () => {
    const a = lesson(5, 3);
    expect(a.swiss).toMatchObject({ rounds: 5, minutes: 85 });
    expect(a.ko).toMatchObject({ minutes: 116, fits: false });
    expect(a.recommended).toEqual({ format: 'swiss', rounds: 5 });
  });

  it('10+5: only 3 Swiss rounds fit, so a faster clock is suggested', () => {
    const a = lesson(10, 5);
    expect(a.swiss).toMatchObject({ rounds: 3, minutes: 90 });
    expect(a.ko.fits).toBe(false);
    expect(a.recommended).toEqual({ format: 'swiss', rounds: 3 });
    expect(a.codes).toEqual(['FASTER_CLOCK']);
  });

  it('three Saturdays of 3 hours with 15+10: round-robin for 10 players', () => {
    const a = advise({ players: 10, clock: { minutes: 15, increment: 10 }, sessions: { minutes: 180, count: 3 } });
    expect(a.roundsPerSession).toBe(3);
    expect(a.recommended).toEqual({ format: 'rr', rounds: 9 });
  });

  it('more Swiss rounds than the limit: SWISS_TOO_MANY_ROUNDS, round-robin if it fits, else fewer rounds', () => {
    const fits = advise({ players: 10, clock: { minutes: 3, increment: 2 }, sessions: { minutes: 180, count: 1 }, swissRounds: 8 });
    expect(fits.codes).toContain('SWISS_TOO_MANY_ROUNDS');
    expect(fits.swiss.fits).toBe(false);
    expect(fits.recommended).toEqual({ format: 'rr', rounds: 9 });
    const tight = advise({ players: 10, clock: { minutes: 3, increment: 2 }, sessions: { minutes: 90, count: 1 }, swissRounds: 8 });
    expect(tight.recommended).toEqual({ format: 'swiss', rounds: 7 });
  });

  it('double knockout: 2K + 1 rounds in the worst case (reset final)', () => {
    expect(lesson(3, 2).dko).toMatchObject({ rounds: 9, minutes: 9 * 24 });
  });

  it('Swiss limit is always defined; above 40 players the value for 40', () => {
    expect(maxSwissRounds(0)).toBe(0);
    expect(maxSwissRounds(1)).toBe(0);
    expect(maxSwissRounds(10)).toBe(7);
    expect(maxSwissRounds(41)).toBe(maxSwissRounds(40));
    expect(maxSwissRounds(1000)).toBe(maxSwissRounds(40));
    for (let n = 2; n <= 60; n++) {
      expect(maxSwissRounds(n)).toBeGreaterThan(0);
      expect(maxSwissRounds(n)).toBeLessThanOrEqual(n - 1);
    }
  });
});
