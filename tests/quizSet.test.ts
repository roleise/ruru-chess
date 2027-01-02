import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { encodeGame } from '../src/core/codec.ts';
import { parseGames } from '../src/core/pgn.ts';
import { askQuiz, showQuiz, type Quiz, type QuizQuestion } from '../src/core/quiz.ts';
import { SET_MAX, SET_SECONDS, cleanSet, exerciseOf, placeIn } from '../src/core/quizSet.ts';
import { GameDatabase } from '../src/server/db/store.ts';
import { QuizStore, databaseExercises } from '../src/server/quizzes.ts';

// White mates with Qxf7#
const MATE = 'r1bqkbnr/pppp1ppp/2n5/4p2Q/2B1P3/8/PPPP1PPP/RNB1K1NR w KQkq - 4 4';
const Q: QuizQuestion = { fen: MATE, text: '', options: [], right: ['h5f7'], seconds: 30 };
const WORDS: QuizQuestion = { fen: MATE, text: 'Who is better?', options: ['White', 'Black'], right: ['0'], seconds: 0 };

const pgn = (moves: string, fen = MATE) => `[Event "?"]\n${fen ? `[SetUp "1"]\n[FEN "${fen}"]\n` : ''}\n${moves}\n`;
const game = (moves: string, fen?: string) => parseGames(pgn(moves, fen))[0].game;

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ruru-quizzes-test-'));
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

describe('Έτοιμο κουίζ', () => {
  it('δεν κρατά κουίζ χωρίς όνομα, χωρίς ερωτήσεις, με παραπάνω από όσες χωρούν ή με μια λάθος ερώτηση', () => {
    const ok = { id: 'abcd2345', name: '  Lesson\n 3 ', at: 5, questions: [Q, WORDS] };
    expect(cleanSet(JSON.parse(JSON.stringify(ok)))).toEqual({ ...ok, name: 'Lesson 3' });
    expect(cleanSet({ ...ok, name: 'x'.repeat(200) })?.name).toHaveLength(60);
    for (const bad of [{ name: ' ' }, { name: 5 }, { id: '../../etc' }, { id: '' }, { at: 'x' }, { questions: [] }, { questions: 'x' }, { questions: Array(SET_MAX + 1).fill(Q) }, { questions: [Q, { ...Q, right: ['a1a1'] }] }]) {
      expect(cleanSet({ ...ok, ...bad })).toBeNull();
    }
    expect(cleanSet({ ...ok, questions: Array(SET_MAX).fill(Q) })?.questions).toHaveLength(SET_MAX);
    expect(cleanSet(null)).toBeNull();
  });

  it('άσκηση είναι η παρτίδα που ξεκινά από δική της θέση, με σωστή την πρώτη της κίνηση', () => {
    expect(exerciseOf(game('4. Qxf7# 1-0'))).toEqual({ ...Q, seconds: SET_SECONDS });
    expect(exerciseOf(game('4. Qxf7# (4. Qxe5+ $2) 1-0'), 60)?.right).toEqual(['h5f7']);
    // a whole game, a position without moves, a first move that is marked as a mistake
    expect(exerciseOf(game('1. e4 e5 *', ''))).toBeNull();
    expect(exerciseOf(game('*'))).toBeNull();
    expect(exerciseOf(game('4. Qxe5+ $4 *'))).toBeNull();
  });

  it('ερώτηση γίνεται το σχόλιο πριν από την πρώτη κίνηση, εκτός αν λέει τη λύση ή είναι ολόκληρη ιστορία', () => {
    const text = (comment: string) => exerciseOf(game(`{${comment}} 4. Qxf7# 1-0`))?.text;
    expect(text('White to play\nand mate in one')).toBe('White to play and mate in one');
    expect(text('Qxf7 is mate')).toBe('');
    expect(text('a long story '.repeat(20))).toBe('');
  });

  it('ξέρει ποια είναι η επόμενη και πόσες είναι όλες, και σε δωμάτιο που έχει ήδη ρωτήσει', () => {
    const run = { from: 3, list: [Q, WORDS] };
    expect(placeIn(run, 3)).toEqual({ next: WORDS, total: 4 });
    expect(placeIn(run, 4)).toEqual({ next: undefined, total: 4 });
    // a question from before or after the set, no question, no set
    for (const n of [2, 5, undefined]) expect(placeIn(run, n)).toBeNull();
    expect(placeIn(null, 1)).toBeNull();
  });

  it('οι ερωτήσεις του κουίζ παίρνουν στη σειρά τους αριθμούς που περιμένει', () => {
    let z: Quiz | null = showQuiz(askQuiz(null, WORDS, 0));
    const run = { from: z.n + 1, list: [Q, WORDS, Q] };
    const asked: QuizQuestion[] = [];
    let next: QuizQuestion | undefined = run.list[0];
    while (next) {
      z = showQuiz(askQuiz(z, next, 1000));
      asked.push(z.q);
      const at = placeIn(run, z.n);
      expect(at?.total).toBe(4);
      next = at?.next;
    }
    expect(asked).toEqual(run.list);
  });
});

describe('Τα κουίζ στον υπολογιστή', () => {
  const store = new QuizStore(path.join(dir, 'quizzes'));

  it('σώζει, αλλάζει και σβήνει με το όνομά του', () => {
    expect(store.list()).toEqual([]);
    store.save('abcd2345', { name: 'Forks', questions: [Q] });
    const saved = store.save('abcd2345', { name: 'Forks 2', questions: [Q, WORDS] });
    expect(store.get('abcd2345')).toEqual(saved);
    expect(saved).toMatchObject({ id: 'abcd2345', name: 'Forks 2', questions: [Q, WORDS] });
    expect(store.list()).toEqual([{ id: 'abcd2345', name: 'Forks 2', at: saved.at, questions: 2 }]);
    // a file that does not read any more: the one before it is still there
    fs.writeFileSync(path.join(store.dir, 'abcd2345.json'), '{"id":');
    expect(store.get('abcd2345').name).toBe('Forks');
    store.remove('abcd2345');
    expect(store.list()).toEqual([]);
    expect(() => store.get('abcd2345')).toThrow('NOT_FOUND');
  });

  it('δεν γράφει αλλού και δεν σώζει λάθος κουίζ πάνω στο σωστό', () => {
    store.save('zzzz9999', { name: 'Pins', questions: [Q] });
    for (const id of ['../../settings', 'a', 'ABCD2345', '', undefined]) expect(() => store.save(id, { name: 'x', questions: [Q] })).toThrow('BAD_ID');
    expect(() => store.save('zzzz9999', { name: 'Pins', questions: [{ ...Q, fen: 'x' }] })).toThrow('BAD_INPUT');
    expect(store.get('zzzz9999').questions).toEqual([Q]);
    fs.writeFileSync(path.join(store.dir, 'broken22.json'), '[]');
    expect(store.list().map((x) => x.id)).toEqual(['zzzz9999']);
    expect(() => store.get('broken22')).toThrow('BROKEN');
  });
});

describe('Ασκήσεις μιας βάσης', () => {
  it('φέρνει με τη σειρά τους όσες παρτίδες ξεκινούν από δική τους θέση, χωρίς τις σβησμένες', async () => {
    const db = new GameDatabase(path.join(dir, 'x.kbdb'), { create: true });
    const add = (text: string) => {
      const { game: g } = parseGames(text)[0];
      const enc = encodeGame(g);
      return db.insertGame({ headers: g.headers, tokens: enc.tokens, comments: enc.comments, fen: g.isStandardStart ? null : g.startFen, flags: enc.flags, plies: g.mainline().length });
    };
    add(pgn('1. e4 e5 2. Nf3 *', ''));
    add(pgn('{Mate in one} 4. Qxf7# 1-0'));
    const gone = add(pgn('4. Qxe5+ *'));
    add(pgn('*'));
    add(pgn('4. Bxf7+ *'));
    db.setDeleted([gone], true);
    const lib = { read: () => ({ db, index: null }) };
    const all = await databaseExercises(lib, 'x');
    expect(all.questions.map((q) => [q.text, q.right[0]])).toEqual([['Mate in one', 'h5f7'], ['', 'c4f7']]);
    expect(all.more).toBe(false);
    expect(await databaseExercises(lib, 'x', 1)).toMatchObject({ questions: [{ right: ['h5f7'] }], more: true });
    db.close();
  });
});
