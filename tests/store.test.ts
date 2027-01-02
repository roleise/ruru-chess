import { afterAll, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { GameDatabase } from '../src/server/db/store.ts';
import { packJson, unpackJson } from '../src/server/db/pack.ts';
import { parseGame } from '../src/core/pgn.ts';
import { GF_COMMENTS, encodeGame, decodeGame } from '../src/core/codec.ts';
import { searchKey, parsePgnDate } from '../src/server/text.ts';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'knightbase-test-'));
const db = new GameDatabase(path.join(dir, 'test.skdb'), { create: true });
afterAll(() => {
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

function toNew(pgn: string) {
  const { game } = parseGame(pgn);
  const enc = encodeGame(game);
  return { headers: game.headers, tokens: enc.tokens, comments: enc.comments.length ? enc.comments : null, fen: null, flags: enc.flags, plies: game.plyCount() };
}

describe('pack', () => {
  it('συμπιέζει και αποσυμπιέζει', () => {
    const big = Array.from({ length: 200 }, (_, i) => `[%clk 0:${String(i % 60).padStart(2, '0')}:00]`);
    const p = packJson(big);
    expect(p[0]).toBe(1);
    expect(p.length).toBeLessThan(JSON.stringify(big).length / 3);
    expect(unpackJson(p)).toEqual(big);
    expect(unpackJson(packJson({ a: 'β' }))).toEqual({ a: 'β' });
    expect(unpackJson('["παλιό"]')).toEqual(['παλιό']);
  });
});

describe('store', () => {
  const g1 = toNew('[Event "Πρωτάθλημα"]\n[White "Παπαδόπουλος, Γιώργος"]\n[Black "Smith, John"]\n[Result "1-0"]\n[Date "2023.05.01"]\n[WhiteFideId "4200000"]\n\n1. e4 {[%clk 1:00:00]} e5 2. Nf3 {καλή} Nc6 1-0');
  const g2 = toNew('[Event "Open"]\n[White "Smith, John"]\n[Black "Νικολάου, Άννα"]\n[Result "0-1"]\n[WhiteElo "2100"]\n\n1. d4 d5 0-1');

  it('μαζική εισαγωγή και ανάγνωση', () => {
    db.beginBulk();
    db.insertBatch([g1, g2], 1);
    db.endBulk();
    expect(db.count()).toBe(2);
    const a = db.getGame(1)!;
    expect(a.headers.White).toBe('Παπαδόπουλος, Γιώργος');
    expect(a.headers.WhiteFideId).toBe('4200000');
    expect(a.headers.Date).toBe('2023.05.01');
    const game = decodeGame(a.tokens, a.comments);
    expect(game.mainline()[0].clock).toBe('1:00:00');
    expect(game.mainline()[2].comment).toBe('καλή');
    expect(db.getGame(2)!.row.welo).toBe(2100);
  });

  it('αναζήτηση χωρίς τόνους και με αντίστροφα χρώματα', () => {
    expect(Array.from(db.search({ white: 'παπαδοπουλος' }))).toEqual([1]);
    expect(Array.from(db.search({ white: 'Νικολαου', ignoreColors: true }))).toEqual([2]);
    expect(Array.from(db.search({ player: 'smith' }))).toEqual([1, 2]);
    expect(Array.from(db.search({ results: [3] }))).toEqual([2]);
    // name in "First Last" order, or "Last First" without a comma, or with an initial
    expect(Array.from(db.search({ white: 'John Smith' }))).toEqual([2]);
    expect(Array.from(db.search({ white: 'Γιώργος Παπαδόπουλος' }))).toEqual([1]);
    expect(Array.from(db.search({ player: 'smith john' }))).toEqual([1, 2]);
    expect(Array.from(db.search({ player: 'J Smith' }))).toEqual([1, 2]);
    expect(Array.from(db.search({ player: 'Mary Smith' }))).toEqual([]);
    expect(db.players('John Smith').map((p) => p.name)).toEqual(['Smith, John']);
    expect(Array.from(db.sortIds(Int32Array.from([1, 2]), 'white', false))).toEqual([2, 1]);
  });

  it('όρια Elo, χρονιάς και ECO, και όνομα διαλεγμένο από λίστα', () => {
    const d = new GameDatabase(path.join(dir, 'limits.skdb'), { create: true });
    const game = (white: string, black: string, tags: string) => toNew(`[White "${white}"]\n[Black "${black}"]\n[Result "1-0"]\n${tags}\n\n1. e4 1-0`);
    d.beginBulk();
    d.insertBatch(
      [
        game('Li', 'Kim', '[Date "2020.01.01"]\n[WhiteElo "2500"]\n[BlackElo "1500"]\n[ECO "B20"]'),
        game('Liang', 'Kimura', '[Date "2021.05.05"]\n[WhiteElo "2100"]\n[BlackElo "2600"]\n[ECO "B99"]'),
        game('Kim', 'Li', '[ECO "C20"]'),
      ],
      1,
    );
    d.endBulk();
    const ids = (c: Parameters<GameDatabase['search']>[0]) => Array.from(d.search(c));
    // the same player within both limits, and an unknown Elo is not "up to" anything
    expect(ids({ eloFrom: 2000, eloTo: 2200 })).toEqual([2]);
    expect(ids({ eloTo: 1600 })).toEqual([1]);
    expect(ids({ eloFrom: 1400, eloTo: 2700, eloBoth: true })).toEqual([1, 2]);
    expect(ids({ eloFrom: 2000, eloBoth: true })).toEqual([2]);
    // a game without a date is not "up to 2020"
    expect(ids({ yearTo: 2020 })).toEqual([1]);
    expect(ids({ ecoFrom: 'B', ecoTo: 'B' })).toEqual([1, 2]);
    expect(ids({ ecoFrom: 'B20', ecoTo: 'B20' })).toEqual([1]);
    // typed: the beginning of a name. Picked from a list: that player only
    expect(ids({ player: 'li' })).toEqual([1, 2, 3]);
    expect(ids({ player: 'Li', exact: true })).toEqual([1, 3]);
    expect(ids({ white: 'Li', exact: true })).toEqual([1]);
    expect(ids({ white: 'Li', black: 'Kim', ignoreColors: true, exact: true })).toEqual([1, 3]);
    expect(ids({ player: 'Lia', exact: true })).toEqual([]);
    d.close();
  });

  it('διπλές παρτίδες', () => {
    const dup = db.insertGame(g1);
    // same key (players, result, plies, year) but different moves
    db.insertGame(toNew('[White "Παπαδόπουλος, Γιώργος"]\n[Black "Smith, John"]\n[Result "1-0"]\n[Date "2023.09.09"]\n\n1. e4 e5 2. Nf3 Nf6 1-0'));
    expect(Array.from(db.doubleIds())).toEqual([dup]);
    // progress percentage: from 0 to completion, monotonically increasing, with the same result
    const steps: Array<[number, number]> = [];
    expect(Array.from(db.doubleIds((done, total) => steps.push([done, total])))).toEqual([dup]);
    expect(steps[0][0]).toBe(0);
    expect(steps.at(-1)![0]).toBe(steps.at(-1)![1]);
    expect(steps.every(([d, t], i) => t === steps[0][1] && (i === 0 || d >= steps[i - 1][0]))).toBe(true);
    // deleted game does not count: the duplicate remains on its own
    db.setDeleted([1], true);
    expect(Array.from(db.doubleIds())).toEqual([]);
    db.setDeleted([1], false);
  });

  it('από δύο ίδιες παρτίδες μένει όποια έχει σχόλια, και κανένα σχόλιο δεν χάνεται', () => {
    const d = new GameDatabase(path.join(dir, 'commented.skdb'), { create: true });
    const game = (moves: string) => toNew(`[White "A"]\n[Black "B"]\n[Date "2024.01.01"]\n[Result "1-0"]\n\n${moves} 1-0`);
    d.beginBulk();
    d.insertBatch(
      [
        game('1. e4 e5 2. Nf3 Nc6'), // 1 goes: 2 has the clocks too
        game('1. e4 {[%clk 0:10:00]} e5 {[%clk 0:09:58]} 2. Nf3 Nc6'),
        game('1. e4 e5 2. Nf3 {good} Nc6'), // 3 and 4: each has its own words
        game('1. e4 e5 2. Nf3 {bad} Nc6'),
        game('1. e4 e5 2. Nf3 {good} Nc6'), // 5 goes: the same as 3
        game('1. e4 e5 2. Nf3 Nc6'), // 6 goes: no comments
        game('1. e4 {[%eval 0.3]} e5 2. Nf3 Nc6'), // 7 goes: only numbers of a site, as 2
        game('1. e4 e5 2. Nf3 {[%cal Gf3e5]} Nc6'), // 8: an arrow is somebody's own work
        game('1. e4 e5 2. Nf3 $1 Nc6'), // 9: another symbol
      ],
      1,
    );
    d.endBulk();
    expect(Array.from(d.doubleIds())).toEqual([1, 5, 6, 7]);
    d.close();
  });

  it('δύο ασκήσεις με άλλη θέση ή άλλο κείμενο δεν είναι διπλές', () => {
    const d = new GameDatabase(path.join(dir, 'positions.skdb'), { create: true });
    const at = (fen: string, rest = '*') => ({ ...toNew(`[White "?"]\n[Black "?"]\n[Result "*"]\n[SetUp "1"]\n[FEN "${fen}"]\n\n${rest}`), fen });
    const [a, b] = ['7k/5Q2/8/8/8/8/8/K7 w - - 0 1', '7k/8/8/8/8/8/5q2/K7 b - - 0 1'];
    d.beginBulk();
    d.insertBatch([at(a), at(b), at(a), at(a, '{first} *'), at(a, '{second} *'), at(a, '{second} *')], 1);
    d.endBulk();
    // the same position without a text (1 and 3: 4 has one too), and the same text (6 of 5)
    expect(Array.from(d.doubleIds())).toEqual([1, 3, 6]);
    d.close();
  });

  it('τουρνουά: οι διαγραμμένες δεν μετρούν, και όσο περνά την Πρωτοχρονιά είναι ένα', () => {
    const d = new GameDatabase(path.join(dir, 'events.skdb'), { create: true });
    const game = (event: string, date: string, white = 'A', black = 'B') => toNew(`[Event "${event}"]\n[Site "Hall"]\n[White "${white}"]\n[Black "${black}"]\n[Result "1-0"]\n[Date "${date}"]\n\n1. e4 1-0`);
    d.beginBulk();
    d.insertBatch(
      [
        game('Christmas Open', '2026.12.29'),
        game('Christmas Open', '2027.01.02', 'B', 'C'),
        game('Christmas Open', '2027.01.03', 'C', 'A'),
        // every year in January and in December: two editions stay apart, by year as before
        game('Every winter', '2026.01.02'),
        game('Every winter', '2026.12.30'),
        game('Every winter', '2027.01.02'),
      ],
      1,
    );
    d.endBulk();
    const list = () => d.tournaments('').map((t) => [t.event, t.year, t.games]);
    expect(list()).toEqual([
      ['Every winter', 2027, 1],
      ['Christmas Open', 2026, 3],
      ['Every winter', 2026, 2],
    ]);
    const open = d.tournaments('christ')[0];
    expect(Object.keys(open).sort()).toEqual(['event', 'eventId', 'games', 'site', 'siteId', 'year']);
    expect(Array.from(d.tournamentGames(open.eventId, open.siteId, open.year))).toEqual([1, 2, 3]);
    d.setDeleted([2], true);
    expect(d.tournaments('christ')[0].games).toBe(2);
    expect(Array.from(d.tournamentGames(open.eventId, open.siteId, open.year))).toEqual([1, 3]);
    expect(d.players('B')[0]).toMatchObject({ name: 'B', games: 4 });
    d.close();
  });

  it('αφαίρεση σχολιασμού (UnAnnotateDB)', () => {
    expect(Array.from(db.idsWithFlags(GF_COMMENTS))).toContain(1);
    db.stripGames([1], { comments: true });
    const g = db.getGame(1)!;
    const game = decodeGame(g.tokens, g.comments);
    expect(game.plyCount()).toBe(4);
    expect(game.mainline()[2].comment).toBe('');
    expect(game.mainline()[0].clock).toBe('');
    expect(Array.from(db.idsWithFlags(GF_COMMENTS))).not.toContain(1);
  });

  it('οριστική διαγραφή επιλεγμένων (Delete)', () => {
    const a = db.insertGame(g2);
    const b = db.insertGame(g2);
    const before = db.count();
    // non-existent game: does not count
    expect(db.deleteGames([a, 999999])).toBe(1);
    expect(db.count()).toBe(before - 1);
    expect(db.getGame(a)).toBeNull();
    expect(db.getGame(b)).not.toBeNull();
  });

  it('βοηθητικά', () => {
    expect(searchKey('Παπαδόπουλος')).toBe('παπαδοπουλοσ');
    expect(parsePgnDate('2004.??.??')).toBe(20040000);
    expect(parsePgnDate('????.??.??')).toBe(0);
    // as people type it: the day first, without a day, without dots
    for (const d of ['26/12/2026', '26.12.2026', '26-12-2026', '2026-12-26', '2026/12/26', '20261226', '12/26/2026']) expect([d, parsePgnDate(d)]).toEqual([d, 20261226]);
    expect(parsePgnDate('1/2/2026')).toBe(20260201);
    expect(parsePgnDate('2026.12')).toBe(20261200);
    expect(parsePgnDate('??.??.2026')).toBe(20260000);
    expect(parsePgnDate('2026.13.45')).toBe(20260000);
  });
});
