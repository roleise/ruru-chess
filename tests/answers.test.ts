import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { answerText, cleanLine, cleanSheet, sheetCsv, sheetPgn, sheetPlayers, LINE_MAX, type AnswerSheet, type SheetWords } from '../src/core/answers.ts';
import { parseGames } from '../src/core/pgn.ts';
import { answerQuiz, askQuiz, noteQuiz, quizSheetQuestion, quizView, showQuiz } from '../src/core/quiz.ts';
import { createRaceState, joinRace, raceAnswer, raceSheet, recordRaceMiss, startRace, type RacePuzzle } from '../src/core/race.ts';
import { AnswerStore } from '../src/server/answers.ts';

// White mates with Qxf7#
const MATE = 'r1bqkbnr/pppp1ppp/2n5/4p2Q/2B1P3/8/PPPP1PPP/RNB1K1NR w KQkq - 4 4';
const W: SheetWords = { title: 'Wise Owl', question: (n) => `Question ${n}`, right: 'right', wrong: 'wrong', player: 'Player', score: (r, n) => `${r} right of ${n}` };

const sheet = (): AnswerSheet => ({
  id: 'quiz-abcdefgh-1',
  kind: 'quiz',
  at: new Date(2026, 11, 29, 18, 30).getTime(),
  names: { g1: 'Anna', g2: '=HYPERLINK("x")', g3: 'Chloe; B' },
  questions: [
    {
      fen: MATE,
      text: '',
      options: [],
      right: ['h5f7'],
      answers: { g1: { ok: true, ms: 8120, line: ['h5f7'] }, g2: { ok: false, ms: 12_400, line: ['h5e5', 'c6e5', 'c4f7'] }, g3: { ok: false, ms: 20_000, line: ['h5e5', 'c6e5', 'd2d4'] } },
    },
    { fen: MATE, text: 'Who is better?', options: ['White', 'Black'], right: ['0'], answers: { g1: { ok: true, ms: 3000, pick: 0, line: [] }, g2: { ok: false, ms: 4000, pick: 1, line: ['b1c3'] } } },
  ],
});

describe('Φύλλο απαντήσεων', () => {
  it('κρατά μόνο τις νόμιμες κινήσεις της βαριάντας', () => {
    expect(cleanLine(MATE, ['h5e5', 'c6e5', 'e1e8', 'd2d4'])).toEqual(['h5e5', 'c6e5']);
    expect(cleanLine(MATE, 'h5e5')).toEqual([]);
    expect(cleanLine(MATE, [5])).toEqual([]);
    const shuffle = Array.from({ length: 40 }, (_, i) => ['g1f3', 'g8f6', 'f3g1', 'f6g8'][i % 4]);
    expect(cleanLine(MATE, shuffle)).toHaveLength(LINE_MAX);
  });

  it('κουίζ: ο οικοδεσπότης έχει κάθε απάντηση με τη βαριάντα της μόλις δοθεί, οι άλλοι τίποτα', () => {
    let z = askQuiz(null, { fen: MATE, text: '', options: [], right: ['h5f7'], seconds: 30 }, 1000);
    expect(quizSheetQuestion(quizView(z, 'h', 'h', 1000))).toBeNull();
    z = answerQuiz(z, 'g1', 'h5e5', ['g1', 'g2', 'g3'], 5000, ['h5e5', 'c6e5', 'd2d4'])!;
    // a line that does not begin with the answer is not kept
    z = answerQuiz(z, 'g2', 'h5f7', ['g1', 'g2', 'g3'], 6000, ['g1f3'])!;
    expect(quizSheetQuestion(quizView(z, 'g1', 'h', 6000))).toBeNull();
    expect(quizSheetQuestion(quizView(z, 'h', 'h', 6000))).toEqual({
      fen: MATE,
      text: '',
      options: [],
      right: ['h5f7'],
      answers: { g1: { ok: false, ms: 4000, line: ['h5e5', 'c6e5', 'd2d4'] }, g2: { ok: true, ms: 5000, line: ['h5f7'] } },
    });
    // the next question belongs to the same quiz, also when nobody answers it
    const next = showQuiz(askQuiz(showQuiz(z), { fen: MATE, text: 'x', options: ['a', 'b'], right: ['1'], seconds: 0 }, 9000));
    const v = quizView(next, 'h', 'h', 9000);
    expect([v.n, v.since, quizSheetQuestion(v)?.answers]).toEqual([2, 1000, {}]);
  });

  it('ό,τι έγραψε ο καθένας μένει στο φύλλο, στο PGN και στον πίνακα, και χωρίς απάντηση', () => {
    const z = noteQuiz(askQuiz(null, { fen: MATE, text: '', options: [], right: ['h5f7'], seconds: 30 }, 1000), 'g2', 'I did not see it')!;
    // the host reads it before anybody answers
    expect(quizSheetQuestion(quizView(z, 'h', 'h', 1000))).toMatchObject({ answers: {}, notes: { g2: 'I did not see it' } });
    const s = sheet();
    s.questions[0].notes = { g1: 'Bishop and queen on f7 } 1. e4', g3: '' };
    s.questions[1].notes = { g3: '=1+1', g2: 'Black; more pieces' };
    expect(cleanSheet(JSON.parse(JSON.stringify(s)))).toEqual(s);
    expect(cleanSheet({ ...s, questions: [{ ...s.questions[0], notes: { g1: 5, g2: ' a \n b ' } }] })?.questions[0].notes).toEqual({ g1: '', g2: 'a b' });
    const [one, two] = parseGames(sheetPgn(s, W)).map((r) => r.game);
    expect(one.mainline().map((n) => `${n.san} ${n.comment}`)).toEqual(['Qxf7# Anna (right, 8.1 s): Bishop and queen on f7 ) 1. e4']);
    expect(two.root.comment).toBe('Who is better? · A: White (right) · B: Black · Anna (A, right, 3.0 s) · Chloe; B: =1+1');
    expect(two.mainline()[0].comment).toBe('=HYPERLINK("x") (B, wrong, 4.0 s): Black; more pieces');
    const lines = sheetCsv(s, W, ';').split('\r\n');
    expect(lines[1]).toBe('Anna;2;✓ Qxf7# (8.1 s): Bishop and queen on f7 } 1. e4;✓ A (3.0 s)');
    expect(lines.find((l) => l.includes('Chloe'))).toMatch(/;'=1\+1$/);
    expect(lines.find((l) => l.includes('HYPERLINK'))).toMatch(/;"✗ B Nc3 \(4\.0 s\): Black; more pieces"$/);
    // someone who only wrote is in the sheet too, someone who erased it is not
    s.questions = [{ ...s.questions[0], answers: {}, notes: { g1: '', g2: 'x' } }];
    expect(sheetPlayers(s)).toEqual([{ pid: 'g2', name: '=HYPERLINK("x")', right: 0, answered: 0 }]);
  });

  it('Νυχτερινή πτήση: το λάθος με τις κινήσεις του, η πρώτη προσπάθεια μετράει, μαζί οι εφεδρικές που χρειάστηκαν', () => {
    // Black moves first, then White has to find Qxf7#
    const p = (id: string): RacePuzzle => ({ id, fen: 'r1bqkbnr/pppp1ppp/8/4p2Q/1nB1P3/8/PPPP1PPP/RNB1K1NR b KQkq - 3 3', moves: ['b4c6', 'h5f7'], rating: 900, color: 'white' });
    let s = createRaceState('abcdefgh', 'Teacher', 'easy', [p('a'), p('b'), p('c')], [p('x'), p('y')]);
    s = startRace(joinRace(joinRace(s, 'h', 'Teacher'), 'g1', 'Anna'), 0)!;
    const t = s.startedAt;
    const miss = raceAnswer(s, 'g1', { t: 'miss', id: 'a', line: ['h5e5'] }, t + 3000)!;
    expect(miss).toEqual({ pid: 'g1', id: 'a', ok: false, ms: 3000, line: ['h5e5'] });
    expect(raceAnswer(s, 'g1', { t: 'solve', id: 'nope', line: [] }, t)).toBeNull();
    s = recordRaceMiss(s, 'g1', 1, 0, t + 3000)!;
    const log = [miss, raceAnswer(s, 'g1', { t: 'solve', id: 'x', line: ['h5f7'] }, t + 9000)!, raceAnswer(s, 'g1', { t: 'solve', id: 'a', line: ['h5f7'] }, t + 12_000)!];
    const sheet = raceSheet(s, log);
    expect(cleanSheet(JSON.parse(JSON.stringify(sheet)))).toEqual(sheet);
    expect(sheet.questions).toHaveLength(4); // three of the race and one spare
    expect(sheet.questions[0]).toMatchObject({ right: ['h5f7'], solution: ['h5f7'], answers: { g1: { ok: false, line: ['h5e5'] } } });
    expect(sheet.questions[0].fen.split(' ')[1]).toBe('w');
    expect(sheetPlayers(sheet)).toEqual([{ pid: 'g1', name: 'Anna', right: 1, answered: 2 }]);
  });

  it('PGN: μία παρτίδα ανά ερώτηση, η λύση στην κύρια γραμμή και κάθε απάντηση βαριάντα με όνομα', () => {
    const [one, two] = parseGames(sheetPgn(sheet(), W)).map((r) => r.game);
    expect([one.headers.White, one.headers.Black, one.headers.Round, one.headers.Date]).toEqual(['Question 1', '1 right of 3', '1', '2026.12.29']);
    expect(one.mainline().map((n) => n.san)).toEqual(['Qxf7#']);
    expect(one.mainline()[0].comment).toBe('Anna (right, 8.1 s)');
    // two players began the same way: one variation that divides where they differ
    expect(one.root.children.map((c) => c.san)).toEqual(['Qxf7#', 'Qxe5+']);
    expect(one.root.children[1].children[0].children.map((c) => `${c.san} ${c.comment}`)).toEqual(['d4 Chloe; B (wrong, 20.0 s)', 'Bxf7+ =HYPERLINK("x") (wrong, 12.4 s)']);
    // answers without moves are in the comment at the start
    expect(two.root.comment).toBe('Who is better? · A: White (right) · B: Black · Anna (A, right, 3.0 s)');
    expect(two.mainline().map((n) => `${n.san} ${n.comment}`)).toEqual(['Nc3 =HYPERLINK("x") (B, wrong, 4.0 s)']);
  });

  it('πίνακας για το Excel: τίποτα από ξένα ονόματα δεν τρέχει ως τύπος', () => {
    const lines = sheetCsv(sheet(), W, ';').split('\r\n');
    expect(lines[0].charCodeAt(0)).toBe(0xfeff);
    expect(lines[0].slice(1)).toBe('Player;right;1;2');
    expect(lines[1]).toBe('Anna;2;✓ Qxf7# (8.1 s);✓ A (3.0 s)');
    expect(lines.find((l) => l.includes('HYPERLINK'))).toBe(`"'=HYPERLINK(""x"")";0;✗ Qxe5+ Nxe5 Bxf7+ (12.4 s);✗ B Nc3 (4.0 s)`);
    expect(lines.find((l) => l.includes('Chloe'))).toContain('"Chloe; B";0;');
    expect(answerText(sheet().questions[1], { ok: true, ms: 1, pick: 0, line: ['h5f7'] })).toBe('A Qxf7#');
  });
});

describe('Φύλλα απαντήσεων στον υπολογιστή', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ruru-answers-test-'));
  const store = new AnswerStore(path.join(dir, 'answers'), path.join(dir, 'visible', 'Answers'));
  afterEach(() => fs.rmSync(path.join(dir, 'answers'), { recursive: true, force: true }));
  const { id, at, names, questions } = sheet();

  it('μαζεύει τις απαντήσεις μία μία και καμία δεν χάνεται αν έρθουν ανάποδα', () => {
    const [q, q2] = questions;
    const { g1, g2, g3 } = q.answers;
    store.add(id, { at, names: { g1: 'Anna' }, questions: { 0: { ...q, answers: { g1, g2 } } } });
    store.add(id, { at: at + 5, names: { g3: 'Chloe' }, questions: { 0: { ...q, answers: { g3 } } } });
    store.add(id, { at, names, questions: { 2: q2 } }); // the second question was passed over
    const s = store.get(id);
    expect(s.at).toBe(at);
    expect(s.questions.map((x) => Object.keys(x.answers).sort())).toEqual([['g1', 'g2', 'g3'], [], ['g1', 'g2']]);
    expect(s.names).toEqual(names);
    expect(store.list()).toEqual([{ id, kind: 'quiz', at, players: 3, questions: 3 }]);
    // an answer is final, what they thought may change
    store.add(id, { at, names, questions: { 0: { ...q, answers: {}, notes: { g1: 'first', g2: 'b' } } } });
    store.add(id, { at, names, questions: { 0: { ...q, answers: { g1: { ...g1, ok: false } }, notes: { g1: 'second' } } } });
    store.add(id, { at, names, questions: { 0: { ...q, answers: {}, notes: { g2: '' } } } });
    expect(store.get(id).questions[0]).toMatchObject({ answers: { g1: { ok: true } }, notes: { g1: 'second', g2: '' } });
    expect(store.get(id).questions[2].notes).toBeUndefined();
    store.remove(id);
    expect(store.list()).toEqual([]);
    expect(() => store.get(id)).toThrow('NOT_FOUND');
  });

  it('δεν δέχεται άλλο όνομα αρχείου ή λάθος ερώτηση, και τα αρχεία πάνε στον φανερό φάκελο', () => {
    expect(() => store.add('../../x', { at, names, questions: {} })).toThrow('BAD_ID');
    expect(() => store.add(id, { at, names, questions: { 0: { fen: 'x' } } })).toThrow('BAD_INPUT');
    expect(() => store.add(id, { at, names, questions: { 1000: questions[0] } })).toThrow('BAD_INPUT');
    store.add(id, { at, names, questions: { 0: questions[0] } });
    const file = store.save(id, { pgn: 'P', csv: 'C' });
    expect(path.basename(file)).toBe('Wise Owl 2026-12-29 18.30.pgn');
    expect(fs.readdirSync(path.join(dir, 'visible', 'Answers')).sort()).toEqual(['Wise Owl 2026-12-29 18.30.csv', 'Wise Owl 2026-12-29 18.30.pgn']);
    fs.rmSync(dir, { recursive: true, force: true });
  });
});
