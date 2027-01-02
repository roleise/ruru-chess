import { afterEach, describe, expect, it } from 'vitest';
import { createTournament, nextRound, setResult } from '../../src/core/tournament/state.ts';
import type { Format, TournamentState } from '../../src/core/tournament/types.ts';
import { setLanguage } from '../../src/web/i18n.ts';
import { partsOf, sheetsOf } from '../../src/web/tournament/sheets.ts';
import type { OpenDoc } from '../../src/web/tournament/store.ts';
import { must } from './helpers.ts';

function make(format: Format, names: string[], settings: Record<string, unknown> = {}): TournamentState {
  const players = names.map((name, i) => ({ name, rating: 2000 - 10 * i }));
  return must(createTournament({ name: 'Club <Cup>', format, seed: 5, players, settings }));
}

const doc = (state: TournamentState, dates: Record<string, string> = {}): OpenDoc => ({
  v: 1,
  rev: 1,
  state,
  meta: { created: '2026-12-01T10:00:00Z', updated: '2026-12-01T10:00:00Z', clock: { minutes: 5, increment: 3 }, dates },
  id: 't1',
  fromBak: false,
});

const keys = (d: OpenDoc) => partsOf(d).map((p) => p.key);
const count = (html: string, part: string) => html.split(part).length - 1;
const NAMES = ['Anna', 'Bob', 'Chris', 'Dora', 'Eve', 'Fay', 'Gus'];

afterEach(() => setLanguage('en'));

describe('printed sheets', () => {
  it('Swiss: the pairings of the last round with an empty box for each result, the byes, the standings and every round', () => {
    let s = make('swiss', NAMES, { rounds: 3 });
    s = must(nextRound(s));
    let d = doc(s, { '1': '2026-12-17' });
    expect(keys(d)).toEqual(['pairs']);
    let [one] = sheetsOf(d, { pairs: true });
    expect(one).toContain('Club &lt;Cup&gt;');
    expect(one).toContain('Pairings of round 1');
    expect(one).toContain('Thursday, 12/17/2026');
    expect(one).toContain('5+3');
    expect(count(one, '<span class=box></span>')).toBe(3);
    expect(one).toContain('Bye · 1 point');
    expect(one).toContain('Page 1');

    for (let b = 1; b <= 3; b++) s = must(setResult(s, { round: 1, board: b }, b === 2 ? '1/2' : '1-0'));
    s = must(nextRound(s));
    d = doc(s, { '1': '2026-12-17', '2': '2026-12-18' });
    expect(keys(d)).toEqual(['pairs', 'table', 'all']);
    expect(partsOf(d).map((p) => p.def)).toEqual([true, true, false]);
    const sheets = sheetsOf(d, { pairs: true, table: true, all: true });
    expect(sheets).toHaveLength(3);
    expect(sheets[0]).toContain('Pairings of round 1');
    // the round already played shows its results
    expect(count(sheets[0], '<span class=box></span>')).toBe(0);
    expect(sheets[1]).toContain('Pairings of round 2');
    expect(count(sheets[1], '<span class=box></span>')).toBe(3);
    expect(sheets[2]).toContain('Standings after round 1 · Thursday, 12/17/2026 · Swiss · 5+3');
    expect(sheets[2]).toContain('BH-1');
    expect(sheets[2]).toContain('Tie-breaks');
    expect(sheets.map((h) => h.match(/Page (\d)/)?.[1])).toEqual(['1', '2', '3']);
    // only what is ticked
    expect(sheetsOf(d, { pairs: false, table: true, all: false })).toHaveLength(1);
  });

  it('nothing to print before the first round; a round-robin prints its crosstable from the start', () => {
    expect(keys(doc(make('swiss', NAMES, { rounds: 3 })))).toEqual([]);
    const d = doc(make('rr', NAMES.slice(0, 4)));
    expect(keys(d)).toEqual(['pairs', 'table', 'all']);
    const [pairs, table] = sheetsOf(d, { pairs: true, table: true });
    expect(pairs).toContain('Pairings of round 1');
    expect(count(pairs, '<span class=box></span>')).toBe(2);
    expect(table).toContain('Crosstable');
    expect(count(table, '<td class=diag></td>')).toBe(4);
  });

  it('double knockout: the matches of the round, numbered among the drawn ones only', () => {
    let s = make('dko', NAMES.slice(0, 6));
    const d = doc(s);
    expect(keys(d)).toEqual(['pairs']);
    const [m] = sheetsOf(d, { pairs: true });
    expect(m).toContain('W1.1');
    expect(m).toContain('W1.2');
    expect(m).not.toContain('W1.3');
    expect(count(m, '<span class=box></span>')).toBe(2);
    expect(m).toContain('Armageddon');
    // no header over the names of the matches
    expect(m).toContain('<thead><tr><th></th><th>White</th>');
    // the two players with a bye are on the sheet too
    const byes = s.matches
      .filter((x) => x.round === 1 && (x.a === 'bye' || x.b === 'bye'))
      .flatMap((x) => [x.a, x.b])
      .filter((x): x is number => typeof x === 'number')
      .map((id) => s.players.find((p) => p.id === id)!.name);
    expect(byes).toHaveLength(2);
    expect(m).toContain(`No match: ${byes.join(', ')}`);

    const first = s.matches.find((x) => x.round === 1 && typeof x.a === 'number' && typeof x.b === 'number')!;
    s = must(setResult(s, { match: first.id, game: 1 }, '1-0'));
    const d2 = doc(s);
    expect(keys(d2)).toEqual(['pairs', 'table']);
    const [, res] = sheetsOf(d2, { pairs: true, table: true });
    expect(res).toContain('W1.1');
    expect(res).toMatch(/<b>[A-Za-z]+<\/b> - [A-Za-z]+/);
  });

  it('knockout with two games: the line of each game, the byes, and nothing about byes when there are none', () => {
    const s = make('ko', NAMES.slice(0, 5), { gamesPerMatch: 2 });
    const [m] = sheetsOf(doc(s), { pairs: true });
    expect(m).toContain('<thead><tr><th></th><th></th><th>White</th>');
    expect(m).toContain('Game 2');
    expect(count(m, '<span class=box></span>')).toBe(2);
    expect(m).toMatch(/No match: [A-Za-z]+, [A-Za-z]+, [A-Za-z]+</);
    const [m8] = sheetsOf(doc(make('ko', [...NAMES, 'Hal'])), { pairs: true });
    expect(m8).not.toContain('No match');
  });

  it('a long table gets tighter lines, a short one keeps them', () => {
    let s = make('swiss', Array.from({ length: 30 }, (_, i) => `P${i + 1}`), { rounds: 5 });
    s = must(nextRound(s));
    for (let b = 1; b <= 15; b++) s = must(setResult(s, { round: 1, board: b }, '1-0'));
    s = must(nextRound(s));
    const [pairs, table] = sheetsOf(doc(s), { pairs: true, table: true });
    expect(pairs).not.toContain('data-dense');
    expect(table).toContain('<table data-dense>');
    const [small] = sheetsOf(doc(make('rr', NAMES)), { table: true });
    expect(small).not.toContain('data-dense');
  });

  it('the day of the round in the language of the app', () => {
    setLanguage('el');
    let s = make('swiss', NAMES, { rounds: 3 });
    s = must(nextRound(s));
    const [one] = sheetsOf(doc(s, { '1': '2026-12-17' }), { pairs: true });
    expect(one).toContain('Ζευγάρια γύρου 1');
    expect(one).toContain('Πέμπτη');
    expect(one).toContain('17/12/2026');
  });
});
