/** Tests: the questions of a shared analysis (Wise Owl), as the relay handles them. */
import { describe, expect, it } from 'vitest';
import { cleanLine, optionMove } from '../src/core/answers.ts';
import { Position, START_FEN } from '../src/core/chess.ts';
import { parseGames } from '../src/core/pgn.ts';
import { answerMove, answerQuiz, answersFor, askQuiz, cleanQuestion, nextMove, noteQuiz, quizView, showQuiz, standings, type Quiz, type QuizQuestion } from '../src/core/quiz.ts';

const FEN = 'r1bqkbnr/pppp1ppp/2n5/4p2Q/2B1P3/8/PPPP1PPP/RNB1K1NR w KQkq - 4 4';
const choice: QuizQuestion = { fen: FEN, text: '', options: ['Qxf7#', 'd3', 'Nf3', 'Nc3'], right: ['0'], seconds: 20 };
const find: QuizQuestion = { fen: FEN, text: 'Find the best move', options: [], right: ['c4f7'], seconds: 0 };
const players = ['g1', 'g2', 'g3'];
const T = 1_000_000;

const answer = (z: Quiz, pid: string, a: string, at: number) => {
  const next = answerQuiz(z, pid, a, players, at);
  if (!next) throw new Error(`${pid}: η απάντηση δεν μέτρησε`);
  return next;
};

describe('Σοφή κουκουβάγια', () => {
  it('δέχεται μόνο σωστά φτιαγμένες ερωτήσεις', () => {
    expect(cleanQuestion(choice)).toEqual(choice);
    expect(cleanQuestion(find)).toEqual(find);
    expect(cleanQuestion({ ...choice, text: `  ${'a '.repeat(200)}` })!.text).toHaveLength(160);
    const bad: unknown[] = [
      null,
      'x',
      { ...choice, fen: 'nonsense' },
      { ...choice, options: ['Qxf7#'] },
      { ...choice, options: ['a', 'b', 'c', 'd', 'e'] },
      { ...choice, options: ['a', ' '] },
      { ...choice, right: [] },
      { ...choice, right: ['4'] },
      { ...choice, right: ['h5f7'] },
      { ...choice, right: [0] },
      { ...choice, seconds: -1 },
      { ...choice, seconds: 9999 },
      { ...choice, seconds: 'x' },
      { ...find, right: ['e1e8'] },
      { ...find, right: ['0'] },
    ];
    for (const q of bad) expect(cleanQuestion(q), JSON.stringify(q)).toBeNull();
  });

  it('κανείς εκτός από τον οικοδεσπότη δεν βλέπει τη σωστή απάντηση ή τι έπαιξαν οι άλλοι πριν τη δείξει', () => {
    let z = askQuiz(null, choice, T);
    z = answer(z, 'g1', '1', T + 2000);
    for (const pid of ['h', 'g1', 'g2']) {
      const v = quizView(z, pid, 'h', T + 3000);
      expect(v).toMatchObject({ n: 1, phase: 'open', left: 17_000, answered: ['g1'], options: choice.options });
      expect([v.right, v.counts, v.won, v.who]).toEqual(pid === 'h' ? [['0'], undefined, undefined, { g1: { a: '1', ms: 2000 } }] : [undefined, undefined, undefined, undefined]);
      if (pid !== 'h') expect(Object.keys(v)).not.toContain('right');
      expect(v.mine).toBe(pid === 'g1' ? '1' : undefined);
    }
    z = showQuiz(z);
    expect(quizView(z, 'g2', 'h', T + 9000)).toMatchObject({ phase: 'shown', right: ['0'], counts: { 1: 1 }, left: 0 });
    // what each one answered goes only to the host
    expect(quizView(z, 'g2', 'h', T + 9000).who).toBeUndefined();
    expect(quizView(z, 'h', 'h', T + 9000).who).toEqual({ g1: { a: '1', ms: 2000 } });
  });

  it('η πρώτη απάντηση είναι τελική, ο χρόνος κλείνει την ερώτηση και κλείνει νωρίτερα όταν απαντήσουν όλοι', () => {
    let z = askQuiz(null, choice, T);
    expect(answerQuiz(z, 'g1', '9', players, T)).toBeNull();
    expect(answerQuiz(z, 'g1', 0, players, T)).toBeNull();
    z = answer(z, 'g1', '0', T + 1000);
    expect(answerQuiz(z, 'g1', '1', players, T + 1500)).toBeNull();
    // an answer that was on its way when the time ended
    expect(answerQuiz(z, 'g2', '1', players, T + 20_200)).not.toBeNull();
    expect(answerQuiz(z, 'g2', '1', players, T + 21_000)).toBeNull();
    expect(quizView(z, 'g2', 'h', T + 20_500)).toMatchObject({ phase: 'closed', left: 0 });
    z = answer(answer(z, 'g2', '1', T + 2000), 'g3', '0', T + 3000);
    expect(z.phase).toBe('closed');
  });

  it('φτερά: περισσότερα όσο πιο γρήγορα, μόνο για σωστή απάντηση, και αθροίζονται', () => {
    let z = askQuiz(null, choice, T);
    z = answer(answer(answer(z, 'g1', '0', T), 'g2', '0', T + 20_000), 'g3', '2', T + 100);
    z = showQuiz(z);
    expect(z.scores).toEqual({ g1: 10, g2: 5, g3: 0 });
    // shown twice: counted once
    expect(showQuiz(z).scores).toEqual(z.scores);
    z = askQuiz(z, find, T + 60_000);
    expect(z).toMatchObject({ n: 2, phase: 'open', scores: { g1: 10, g2: 5, g3: 0 } });
    // the right move, checkmate (always right) and another legal move
    z = showQuiz(answer(answer(answer(z, 'g1', 'b1c3', T + 61_000), 'g2', 'c4f7', T + 99_000), 'g3', 'h5f7', T + 999_000));
    expect(quizView(z, 'g2', 'h', T).won).toEqual({ g1: 0, g2: 10, g3: 10 });
    expect(z.scores).toEqual({ g1: 10, g2: 15, g3: 10 });
    expect(standings(z.scores, [...players, 'g4'])).toEqual([
      { pid: 'g2', score: 15, place: 1 },
      { pid: 'g1', score: 10, place: 2 },
      { pid: 'g3', score: 10, place: 2 },
      { pid: 'g4', score: 0, place: 4 },
    ]);
    // after the final standings, a new quiz
    expect(askQuiz({ ...z, phase: 'over' }, choice, T)).toMatchObject({ n: 1, scores: {} });
  });

  it('ερώτηση που αντικαταστάθηκε πριν δειχτεί η απάντηση δεν δίνει φτερά', () => {
    const z = answer(askQuiz(null, choice, T), 'g1', '0', T);
    expect(askQuiz(z, find, T + 5).scores).toEqual({});
  });

  it('ό,τι σκέφτηκε ο παίκτης το διαβάζει μόνο ο οικοδεσπότης που ρώτησε, και γράφεται ως την τελική κατάταξη', () => {
    let z = noteQuiz(askQuiz(null, choice, T), 'g1', '  The f7 pawn\n is weak ')!;
    expect(noteQuiz(z, 'g1', 'The f7  pawn is weak')).toBeNull(); // nothing new
    expect(quizView(z, 'h', 'h', T)).toMatchObject({ notes: { g1: 'The f7 pawn is weak' }, note: undefined, answered: [] });
    expect(quizView(z, 'g1', 'h', T)).toMatchObject({ note: 'The f7 pawn is weak' });
    for (const pid of ['g1', 'g2']) expect(quizView(z, pid, 'h', T).notes).toBeUndefined();
    expect(JSON.stringify(quizView(z, 'g2', 'h', T))).not.toContain('pawn');
    // the teacher left and a player became the host: the notes were not for them
    expect(quizView(z, 'g2', 'g2', T).who).toEqual({});
    expect(JSON.stringify(quizView(z, 'g2', 'g2', T))).not.toContain('pawn');
    // after the answer, after the time and after the solution
    z = noteQuiz(answer(z, 'g1', '0', T + 1000), 'g1', 'x'.repeat(900))!;
    expect(z.notes!.g1).toHaveLength(500);
    z = noteQuiz(showQuiz(z), 'g2', 'No time')!;
    expect(Object.keys(z.answers)).toEqual(['g1']);
    expect(z.scores).toEqual({ g1: 10 });
    expect(noteQuiz(z, 'g2', '')?.notes?.g2).toBe('');
    expect(noteQuiz(z, 'g3', ' ')).toBeNull();
    for (const bad of [5, null, undefined, { a: 1 }]) expect(noteQuiz(z, 'g2', bad)).toBeNull();
    expect(noteQuiz({ ...z, phase: 'over' }, 'g2', 'late')).toBeNull();
    // the next question starts with none
    expect(askQuiz(z, find, T).notes).toBeUndefined();
  });

  it('σε άλλη θέση φεύγουν οι κινήσεις της παλιάς, μένουν τα λόγια, και η σωστή κίνηση δεν είναι πάντα πρώτη', () => {
    // «Bxf7+» is a move only in the old position
    const old = ['Bxf7+', 'Τα λευκά είναι καλύτερα', '', 'Qxf7#'];
    expect(answersFor(FEN, old, [3])).toEqual({ options: ['', 'Τα λευκά είναι καλύτερα', '', ''], right: [] });
    // the sign of the mate would give the answer away
    expect(answersFor(FEN, ['', '', '', ''], [], 'Qxf7#').options.filter(Boolean)).toEqual(['Qxf7']);
    // an answer in words that was the right one stays the right one
    const kept = answersFor(FEN, old, [1], 'e4');
    expect(kept.right).toEqual([1]);
    expect(kept.options.filter(Boolean).sort()).toEqual(['e4', 'Τα λευκά είναι καλύτερα']);
    expect(answersFor(FEN, ['α', 'β', 'γ', 'δ'], [2], 'e4')).toEqual({ options: ['α', 'β', 'γ', 'δ'], right: [2] });
    const places = new Set<number>();
    for (let i = 0; i < 200; i++) {
      const { options, right } = answersFor(START_FEN, ['', '', '', ''], [], 'e4');
      expect(options[right[0]]).toBe('e4');
      places.add(right[0]);
    }
    expect([...places].sort()).toEqual([0, 1, 2, 3]);
  });

  it('απάντηση γραμμένη με τον αριθμό της κίνησης διαβάζεται σαν την ίδια κίνηση', () => {
    const black = 'rnbqkbnr/pppp1ppp/8/4p3/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 2';
    expect(answerMove(START_FEN, 'Nf3')).toBeGreaterThan(0);
    for (const text of ['1. Nf3', '1.Nf3', ' 1 Nf3 ', '12. Nf3']) expect(answerMove(START_FEN, text)).toBe(answerMove(START_FEN, 'Nf3'));
    for (const text of ['2...Nc6', '2... Nc6', '2. ... Nc6', '2… Nc6']) expect(answerMove(black, text)).toBe(answerMove(black, 'Nc6'));
    for (const text of ['1.5 pawns', '64 squares', '3', 'White is better']) expect(answerMove(START_FEN, text)).toBe(0);
    const castle = 'r3k2r/8/8/8/8/8/8/R3K2R w KQkq - 0 1';
    expect(answerMove(castle, '0-0')).toBe(answerMove(castle, 'O-O'));
  });

  it('η επόμενη κίνηση της παρτίδας είναι η σωστή απάντηση, εκτός αν έχει σημάδι λάθους', () => {
    const { root } = parseGames('1. e4 e5 2. Ke2 $4 Nf6 $1 3. -- O-O-O *')[0].game;
    const at = (n: number) => {
      let x = root;
      while (n--) x = x.children[0];
      return nextMove(x);
    };
    expect(at(0)).toEqual({ uci: 'e2e4', san: 'e4' });
    expect(at(2)).toBeUndefined();
    expect(at(3)).toEqual({ uci: 'g8f6', san: 'Nf6' });
    expect(at(4)).toBeUndefined();
  });

  it('ροκέ σε Chess960: γράφεται όπως το στέλνει η σκακιέρα (ο βασιλιάς πάνω στον πύργο)', () => {
    const fen = 'rk5r/pppppppp/8/8/8/8/PPPPPPPP/RK5R w HAha - 0 1';
    for (const [san, uci] of [
      ['O-O', 'b1h1'],
      ['O-O-O', 'b1a1'],
    ]) {
      expect(optionMove(Position.fromFen(fen), san)).toBe(uci);
      expect(cleanLine(fen, [uci])).toEqual([uci]);
      const { root } = parseGames(`[Variant "Chess960"]\n[SetUp "1"]\n[FEN "${fen}"]\n\n1. ${san} *`)[0].game;
      expect(nextMove(root)).toEqual({ uci, san });
      const q = cleanQuestion({ ...find, fen, right: [nextMove(root)!.uci] })!;
      expect(quizView(showQuiz(answer(askQuiz(null, q, T), 'g1', uci, T + 1000)), 'g1', 'h', T + 2000).won?.g1).toBeGreaterThan(0);
    }
    const normal = 'r3k2r/8/8/8/8/8/8/R3K2R w KQkq - 0 1';
    expect(optionMove(Position.fromFen(normal), 'O-O')).toBe('e1g1');
    expect(cleanLine(normal, ['e1g1', 'e8c8'])).toEqual(['e1g1', 'e8c8']);
  });
});
