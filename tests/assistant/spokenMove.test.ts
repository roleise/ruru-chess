/** What can be said, and how ready scores are read. No sound and no model here. */
import { describe, expect, it } from 'vitest';
import { NO_LETTERS, isVoiceLetters, learnLetters, readScores, sayable, sayableMoves, sentencesOf, type Meaning, type Situation, type VoiceLetters } from '../../src/core/assistant/spokenMove.ts';
import { START_FEN } from '../../src/core/chess.ts';

const say = (fen: string, san: string) => sayableMoves(fen).find((m) => m.san === san)!.say;
const nameOf = (t: Meaning) => (t.kind === 'move' ? t.san : t.kind === 'fix' ? `no, ${t.san}` : t.kind === 'answer' ? `answer ${t.index + 1}` : t.kind === 'command' ? t.command : t.kind);
/** reads scores as if the model gave these, and dropped every other sentence */
function hear(situation: Situation, scores: Record<string, number>, letters?: VoiceLetters) {
  const things = sayable(situation);
  const sentences = sentencesOf(things);
  for (const s of Object.keys(scores)) expect(sentences, s).toContain(s);
  const heard = readScores(things, sentences, sentences.map((s) => scores[s] ?? -Infinity), letters);
  return { half: heard.half, said: heard.said.map(nameOf), scores: heard.said.map((t) => t.score), maybe: heard.maybe.map(nameOf) };
}
const TWO_KNIGHTS = 'r1bqk2r/pppp1ppp/2n2n2/2b1p3/2B1P3/3P1N2/PPP2PPP/RNBQK2R w KQkq - 0 6';
const PROMOTION = '8/2P5/8/8/5k2/8/1K6/8 w - - 0 1';

describe('ways to say a move', () => {
  it('piece and square, with and without a link, letters also as alpha, bravo', () => {
    expect(say(START_FEN, 'Nf3')).toEqual(expect.arrayContaining(['knight f3', 'knight to f3', 'knight goes to f3', 'knight foxtrot 3', 'knight foxtrot three', 'knight g f3', 'g1 f3', 'knight from g1 to f3']));
    expect(say(START_FEN, 'e4')).toEqual(expect.arrayContaining(['e4', 'pawn e4', 'pawn to e4', 'echo 4', 'echo four', 'e2 e4']));
  });

  it('captures: with takes, by the pawn’s file; "takes" only where there is one', () => {
    const fen = 'rnbqkbnr/ppp1pppp/8/3p4/4P3/8/PPPP1PPP/RNBQKBNR w KQkq d6 0 2';
    expect(say(fen, 'exd5')).toEqual(expect.arrayContaining(['e takes d5', 'echo takes delta 5', 'takes d5', 'pawn takes d5', 'e d5']));
    expect(say(fen, 'e5').some((s) => /take|capture/.test(s))).toBe(false);
  });

  it('castling, long and short', () => {
    const fen = 'r3k2r/pppppppp/8/8/8/8/PPPPPPPP/R3K2R w KQkq - 0 1';
    expect(say(fen, 'O-O')).toEqual(expect.arrayContaining(['castle', 'short castle', 'castle king side']));
    expect(say(fen, 'O-O-O')).toEqual(expect.arrayContaining(['castle', 'long castle', 'castle queen side']));
  });

  it('promotion: the square alone is only the queen', () => {
    expect(say(PROMOTION, 'c8=Q')).toEqual(expect.arrayContaining(['c8', 'c8 queen', 'c8 equals queen']));
    expect(say(PROMOTION, 'c8=N')).toEqual(expect.arrayContaining(['c8 knight']));
    expect(say(PROMOTION, 'c8=N')).not.toContain('c8');
  });

  it('two knights to one square: the same words for both, and one can be told apart', () => {
    expect(say(TWO_KNIGHTS, 'Nbd2')).toEqual(expect.arrayContaining(['knight d2', 'knight b d2', 'knight bravo d2']));
    expect(say(TWO_KNIGHTS, 'Nfd2')).toContain('knight d2');
    expect(say(TWO_KNIGHTS, 'Nfd2')).not.toContain('knight b d2');
  });
});

describe('what can be said in a situation', () => {
  it('cancel only in an open question, "no, move" only after a said move', () => {
    const commands = (s: Situation) => sayable(s).flatMap((t) => (t.kind === 'command' ? [t.command] : []));
    expect(commands({ fen: START_FEN })).toEqual(['no', 'yes', 'undo', 'back', 'forward', 'flip', 'repeat', 'stop', 'sleep', 'wake']);
    expect(commands({ fen: START_FEN, question: [{ uci: 'g1f3', san: 'Nf3' }] })).toEqual(['cancel', 'repeat', 'stop', 'sleep']);
    expect(sentencesOf(sayable({ fen: START_FEN })).some((s) => s.startsWith('no '))).toBe(false);
    expect(sentencesOf(sayable({ fen: START_FEN, before: START_FEN }))).toEqual(expect.arrayContaining(['no golf 4', 'no, golf four']));
    expect(sentencesOf(sayable({ fen: START_FEN }))).toEqual(expect.arrayContaining(['repeat', 'say again', 'take back']));
  });

  it('a question: by number, by the letter only one option has, or by saying it again', () => {
    const question = [{ uci: 'b1d2', san: 'Nbd2' }, { uci: 'f3d2', san: 'Nfd2' }];
    const [first, second] = sayable({ fen: TWO_KNIGHTS, question });
    expect(first.say).toEqual(expect.arrayContaining(['one', 'number one', 'first', 'b', 'bravo', 'knight b d2']));
    expect(second.say).toEqual(expect.arrayContaining(['two', 'f', 'foxtrot']));
    // both go to d: the letter would say nothing
    expect(first.say).not.toContain('d');
    const queens = sayable({ fen: PROMOTION, question: [{ uci: 'c7c8q', san: 'c8=Q' }, { uci: 'c7c8n', san: 'c8=N' }] });
    expect(queens[0].say).toContain('queen');
    expect(queens[1].say).toContain('knight');
  });

  it('asleep: no moves at all', () => {
    expect(sayable({ fen: START_FEN, asleep: true }).some((t) => t.kind === 'move')).toBe(false);
  });
});

describe('reading the scores', () => {
  it('the best sum wins, and the rest follow in order', () => {
    const r = hear({ fen: START_FEN }, { 'knight f3': -1.5, 'knight to f3': -1.6, 'knight c3': -1.2, g3: -4 });
    expect(r.said).toEqual(['Nf3', 'Nc3', 'g3']);
    expect(r.scores[0]).toBeCloseTo(Math.log(Math.exp(-1.5) + Math.exp(-1.6)));
  });

  it('commands stand next to the moves', () => {
    expect(hear({ fen: START_FEN }, { back: -4, b4: -11.4 }).said[0]).toBe('back');
    expect(hear({ fen: START_FEN, before: START_FEN }, { 'no, golf four': -2, no: -7 }).said[0]).toBe('no, g4');
  });

  it('talk and breaths: nothing', () => {
    // measured: the breath after "king f1", "one" with no question, and "nai"
    expect(hear({ fen: START_FEN }, { f3: -6.9, no: -6.6, '.': -4.8, you: -5, and: -5 }).said).toEqual([]);
    expect(hear({ fen: START_FEN }, { no: -12, h3: -13 }).said).toEqual([]);
    expect(hear({ fen: START_FEN }, { h3: -5.7, three: -1 }).said).toEqual([]);
    // a number is an answer when there is a question
    expect(hear({ fen: START_FEN, question: [{ uci: 'g1f3', san: 'Nf3' }, { uci: 'b1c3', san: 'Nc3' }, { uci: 'g2g3', san: 'g3' }] }, { three: -2.7 }).said).toEqual(['answer 3']);
  });

  it('tells a breath from a phrase that was not understood, and knows "yes"', () => {
    const noise = (scores: Record<string, number>) => {
      const things = sayable({ fen: START_FEN });
      const all = sentencesOf(things);
      return readScores(things, all, all.map((t) => scores[t] ?? -Infinity)).noise;
    };
    expect(noise({ '.': -4, you: -4.7, and: -4.7 })).toBe(true);
    expect(noise({ '': -6.8, and: -7.5, '.': -7.5 })).toBe(false);
    expect(noise({ e4: -1 })).toBe(false);
    expect(hear({ fen: START_FEN }, { yes: -1.2, '': -7, yeah: -7.4 }).said).toEqual(['yes']);
  });

  it('a move that was not said well is still a move', () => {
    // measured: "c takes d4"
    expect(hear({ fen: START_FEN }, { d4: -7.7, '': -7.2 }).said).toEqual(['d4']);
  });

  it('a move that is not clear enough to play is one to ask about, unless "nothing" is far ahead or a command fits better', () => {
    // measured: "d3" and "pawn takes on f6"
    expect(hear({ fen: START_FEN }, { d3: -15.9, e3: -17.4, '': -19.9 })).toMatchObject({ said: [], maybe: ['d3', 'e3'] });
    expect(hear({ fen: START_FEN }, { f3: -8.6, '': -5.3 })).toMatchObject({ said: [], maybe: ['f3'] });
    expect(hear({ fen: START_FEN }, { f3: -8.6, '': -4.9 }).maybe).toEqual([]);
    expect(hear({ fen: START_FEN }, { f3: -18.5 }).maybe).toEqual([]);
    expect(hear({ fen: START_FEN }, { undo: -12, h3: -13 }).maybe).toEqual([]);
    expect(hear({ fen: START_FEN }, { d3: -1 }).maybe).toEqual([]);
    expect(hear({ fen: START_FEN, asleep: true }, { undo: -12 }).maybe).toEqual([]);
  });

  it('while it asks "d3?", "no, golf four" is a move of the same position', () => {
    const situation = { fen: START_FEN, before: START_FEN, confirming: true };
    expect(hear(situation, { 'no, golf four': -2, no: -7 }).said).toEqual(['g4', 'no']);
    expect(hear(situation, { yes: -1 }).said).toEqual(['yes']);
    expect(hear(situation, { d3: -1 }).said).toEqual(['d3']);
  });

  it('half a move waits, and alone it is nothing', () => {
    expect(hear({ fen: START_FEN }, { knight: -0.5, 'knight f3': -4.9 })).toMatchObject({ half: true, said: [] });
    expect(hear({ fen: START_FEN }, { knight: -4.4, 'knight f3': -5.8 })).toMatchObject({ half: true, said: ['Nf3'] });
    expect(hear({ fen: START_FEN }, { 'knight f3': -1, knight: -3 }).half).toBe(false);
  });
});

describe('the eight numbers of a voice', () => {
  const heard = (c: number, g: number) => readScores(sayable({ fen: START_FEN }), ['c3', 'g3'], [c, g]).said;

  it('move the letter that was meant up and the one it was taken for down', () => {
    const one = learnLetters(NO_LETTERS, heard(-1.1, -1.9), 'g2g3');
    expect(one[6]).toBeGreaterThan(0);
    expect(one[2]).toBeLessThan(0);
    expect([0, 1, 3, 4, 5, 7].every((i) => one[i] === 0)).toBe(true);
    expect(isVoiceLetters(one)).toBe(true);
    // and then g3 is heard
    expect(hear({ fen: START_FEN }, { c3: -1.1, g3: -1.9 }, one).said[0]).toBe('g3');
  });

  it('a clear move changes almost nothing, and they never run away', () => {
    expect(Math.max(...learnLetters(NO_LETTERS, heard(-9, -1), 'g2g3').map(Math.abs))).toBeLessThan(0.02);
    let v: VoiceLetters = NO_LETTERS;
    for (let i = 0; i < 500; i++) v = learnLetters(v, heard(-1, -8), 'g2g3');
    expect(isVoiceLetters(v)).toBe(true);
  });

  it('castling has no letter, and rubbish in the file is not accepted', () => {
    const fen = 'r1bqk1nr/pppp1ppp/2n5/2b1p3/2B1P3/5N2/PPPP1PPP/RNBQK2R w KQkq - 4 4';
    const things = sayable({ fen });
    expect(learnLetters(NO_LETTERS, readScores(things, ['castle', 'c3'], [-1, -2]).said, 'e1g1')).toEqual(NO_LETTERS);
    for (const bad of [null, [1, 2], [0, 0, 0, 0, 0, 0, 0, 99], ['a', 0, 0, 0, 0, 0, 0, 0]]) expect(isVoiceLetters(bad)).toBe(false);
  });
});
