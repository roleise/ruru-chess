/** What the board does with what was heard. */
import { describe, expect, it } from 'vitest';
import type { Scored } from '../../src/core/assistant/spokenMove.ts';
import { squareName } from '../../src/core/chess.ts';
import { answer, moved, newVoiceBoard, played, questionSquares, react, type Rules, type VoiceBoardState } from '../../src/core/assistant/voiceBoard.ts';

const FREE: Rules = { careful: false, handsFree: false, canTakeBack: true };
const CAREFUL: Rules = { ...FREE, careful: true };
const STRICT: Rules = { ...CAREFUL, strict: true };
const move = (san: string, score: number, kind: 'move' | 'fix' = 'move'): Scored => ({ kind, uci: san, san, score });
const command = (c: 'no' | 'yes' | 'undo' | 'stop' | 'sleep' | 'wake' | 'back' | 'cancel' | 'repeat', score = -1): Scored => ({ kind: 'command', command: c, score });
const BG4 = [move('Bb4', -2.5), move('Bg4', -4), move('b6', -8), move('a5', -8.5)];
/** position names stand for FENs here */
function say(s: VoiceBoardState, fen: string, said: Scored[], after: string, rules = FREE) {
  const r = react(s, fen, said, rules);
  return { ...r, state: played(r.state, after) };
}

describe('free board', () => {
  it('never asks: plays the first and tells what "no" would play', () => {
    const { act, state } = say(newVoiceBoard(), 'A', [move('Nbd2', -1), move('Nfd2', -1)], 'B');
    expect(act).toEqual({ do: 'play', move: { uci: 'Nbd2', san: 'Nbd2' }, takeBack: false, next: { uci: 'Nfd2', san: 'Nfd2' } });
    expect(state.question).toBeNull();
  });

  it('"no" takes it back and plays the second, then the third, then only takes back', () => {
    let r = say(newVoiceBoard(), 'A', BG4, 'B');
    r = say(r.state, 'B', [command('no')], 'C');
    expect(r.act).toMatchObject({ do: 'play', move: { san: 'Bg4' }, takeBack: true, next: { san: 'b6' } });
    r = say(r.state, 'C', [command('no')], 'D');
    expect(r.act).toMatchObject({ do: 'play', move: { san: 'b6' }, takeBack: true, next: null });
    r = say(r.state, 'D', [command('no')], 'A');
    expect(r.act).toEqual({ do: 'takeBack' });
    expect(say(r.state, 'A', [command('no')], 'A').act.do).toBe('nothing');
  });

  it('"no, golf five" plays what was said now, never the move just refused', () => {
    const a = say(newVoiceBoard(), 'A', [move('d5', -1), move('b5', -3)], 'B');
    expect(say(a.state, 'B', [move('g5', -1, 'fix'), move('d5', -4, 'fix'), command('no', -7)], 'C').act).toMatchObject({ do: 'play', move: { san: 'g5' }, takeBack: true });
    expect(say(a.state, 'B', [move('d5', -1, 'fix'), move('g5', -2, 'fix')], 'C').act).toMatchObject({ do: 'play', move: { san: 'g5' }, takeBack: true });
  });

  it('"no" does nothing when the position is another one, or something else changed since', () => {
    const { state } = say(newVoiceBoard(), 'A', BG4, 'B');
    expect(react(state, 'X', [command('no')], FREE).act.do).toBe('nothing');
    expect(react(state, 'B', [command('no')], { ...FREE, canTakeBack: false }).act.do).toBe('nothing');
    expect(react(newVoiceBoard(), 'A', [command('no')], FREE).act.do).toBe('nothing');
  });

  it('"no" does not go on to moves that hardly fit, but asks to hear it again', () => {
    const a = say(newVoiceBoard(), 'A', [move('b5', -6), move('f3', -12)], 'B');
    expect(a.act).toMatchObject({ do: 'play', next: null });
    expect(say(a.state, 'B', [command('no')], 'A').act).toEqual({ do: 'takeBack' });
  });

  it('a refused move is not played again in the same position, unless it is very clear', () => {
    const a = say(newVoiceBoard(), 'A', [move('b5', -6)], 'B');
    const b = say(a.state, 'B', [command('no')], 'A');
    expect(react(b.state, 'A', [move('b5', -6), move('Bxg5', -8)], FREE).act).toMatchObject({ do: 'play', move: { san: 'Bxg5' }, next: null });
    expect(react(b.state, 'A', [move('b5', -6)], FREE).act).toEqual({ do: 'again' });
    expect(react(b.state, 'A', [move('b5', -0.5), move('d5', -6)], FREE).act).toMatchObject({ do: 'play', move: { san: 'b5' } });
    expect(react(b.state, 'other', [move('b5', -6), move('Bxg5', -8)], FREE).act).toMatchObject({ do: 'play', move: { san: 'b5' } });
    // what it learns from is what was heard, without the penalty
    expect(react(b.state, 'A', [move('b5', -6), move('Bxg5', -8)], FREE).state.last?.heard).toEqual([move('b5', -6), move('Bxg5', -8)]);
  });

  it('"no, ..." skips everything refused so far', () => {
    const a = say(newVoiceBoard(), 'A', BG4, 'B');
    const b = say(a.state, 'B', [command('no')], 'C');
    expect(say(b.state, 'C', [move('Bb4', -1, 'fix'), move('Bg4', -1.5, 'fix'), move('Bc5', -3, 'fix')], 'D').act).toMatchObject({ do: 'play', move: { san: 'Bc5' }, takeBack: true });
  });

  it('"yes" changes nothing, and what was not understood is asked for again', () => {
    const { state } = say(newVoiceBoard(), 'A', BG4, 'B');
    expect(react(state, 'B', [command('yes')], FREE)).toEqual({ act: { do: 'nothing' }, state });
    expect(react(state, 'B', [], FREE)).toEqual({ act: { do: 'again' }, state });
    expect(react({ ...state, asleep: true }, 'B', [], FREE).act.do).toBe('nothing');
  });

  it('a move the board did not accept cannot be taken back', () => {
    const r = react(newVoiceBoard(), 'A', BG4, FREE);
    expect(played(r.state, null).last).toBeNull();
  });
});

describe('where a wrong move costs something', () => {
  it('asks only when the first two are closer than 1.5, and uses wider 2.4 margin in Blindfold strict mode', () => {
    expect(react(newVoiceBoard(), 'A', [move('Nf3', -1), move('Nh3', -2.6)], CAREFUL).act.do).toBe('play');
    // Borderline b/d file gap (2.0): plays in normal careful mode, asks aloud in Blindfold strict mode
    expect(react(newVoiceBoard(), 'A', [move('Bb4', -1), move('Bd4', -3.0)], CAREFUL).act.do).toBe('play');
    const strictAsk = react(newVoiceBoard(), 'A', [move('Bb4', -1), move('Bd4', -3.0)], STRICT);
    expect(strictAsk.act).toMatchObject({ do: 'ask', options: [{ san: 'Bb4' }, { san: 'Bd4' }] });
    // Clear move (gap 3.0 >= 2.4) still plays directly in Blindfold strict mode
    expect(react(newVoiceBoard(), 'A', [move('e4', -1), move('d4', -4.0)], STRICT).act.do).toBe('play');
    const { act, state } = react(newVoiceBoard(), 'A', [move('b4', -1), move('d4', -2), move('g4', -2.4), move('e4', -2.45), move('a4', -9)], CAREFUL);
    expect(act).toMatchObject({ do: 'ask', options: [{ san: 'b4' }, { san: 'd4' }, { san: 'g4' }] });
    expect(state.question?.fen).toBe('A');
  });

  it('repeat command preserves an open question and last move', () => {
    const { state } = react(newVoiceBoard(), 'A', [move('Bb4', -1), move('Bd4', -2)], STRICT);
    const rep = react(state, 'A', [command('repeat')], STRICT);
    expect(rep.act).toEqual({ do: 'command', command: 'repeat' });
    expect(rep.state.question).toEqual(state.question);
  });

  it('answered by voice, by key, or closed with cancel', () => {
    const { state } = react(newVoiceBoard(), 'A', BG4.map((t, i) => ({ ...t, score: -i })), CAREFUL);
    const spoken = react(state, 'A', [{ kind: 'answer', index: 1, score: -2 }], CAREFUL);
    expect(spoken.act).toMatchObject({ do: 'play', move: { san: 'Bg4' }, takeBack: false });
    expect(spoken.state.question).toBeNull();
    expect(spoken.learn).toMatchObject({ uci: 'Bg4' });
    expect(answer(state, 1)).toEqual(spoken);
    expect(answer(state, 5).act.do).toBe('nothing');
    const none = react(state, 'A', [command('cancel')], CAREFUL);
    expect(none.act).toEqual({ do: 'command', command: 'cancel' });
    expect(none.state.question).toBeNull();
  });

  it('the question closes when the position changes', () => {
    const { state } = react(newVoiceBoard(), 'A', [move('b4', -1), move('d4', -1)], CAREFUL);
    expect(moved(state, ['0', 'A'])).toBe(state);
    expect(moved(state, ['0', 'A', 'B']).question).toBeNull();
  });
});

describe('a move that was not clear enough', () => {
  const MAYBE = [move('d3', -15.9), move('Bd3', -16.4), move('e3', -17.4), move('f3', -17.9)];
  const ask = (rules = FREE, s = newVoiceBoard()) => react(s, 'A', [], rules, MAYBE);

  it('is asked about on every board; "yes" plays it and learns from it', () => {
    for (const rules of [FREE, CAREFUL, STRICT]) {
      const { act, state } = ask(rules);
      expect(act).toEqual({ do: 'confirm', move: { uci: 'd3', san: 'd3' } });
      const yes = react(state, 'A', [command('yes')], rules);
      expect(yes.act).toEqual({ do: 'play', move: { uci: 'd3', san: 'd3' }, takeBack: false, next: null });
      expect(yes.state.question).toBeNull();
      expect(yes.learn).toEqual({ uci: 'd3', heard: MAYBE });
    }
  });

  it('the same move once more is a yes, clear or not; another one is asked or played instead', () => {
    const { state } = ask();
    expect(react(state, 'A', [], FREE, [move('d3', -12), move('e3', -12.5)]).act).toMatchObject({ do: 'play', move: { san: 'd3' } });
    expect(react(state, 'A', [], FREE, [move('e3', -12)]).act).toEqual({ do: 'confirm', move: { uci: 'e3', san: 'e3' } });
    const clear = react(state, 'A', [move('e4', -0.5)], FREE);
    expect(clear.act).toMatchObject({ do: 'play', move: { san: 'e4' } });
    expect(clear.state.question).toBeNull();
  });

  it('"no" asks the next, three at most, and does not touch the move before', () => {
    const before = say(newVoiceBoard(), 'Z', [move('d4', -1)], 'A');
    let r = ask(FREE, before.state);
    r = react(r.state, 'A', [command('no')], FREE);
    expect(r.act).toEqual({ do: 'confirm', move: { uci: 'Bd3', san: 'Bd3' } });
    r = react(r.state, 'A', [command('no')], FREE);
    expect(r.act).toMatchObject({ do: 'confirm', move: { san: 'e3' } });
    r = react(r.state, 'A', [command('no')], FREE);
    expect(r.act).toEqual({ do: 'again' });
    expect(r.state.question).toBeNull();
    // none of the three is asked again here, and one more "no" is about the move before
    expect(react(r.state, 'A', [], FREE, MAYBE).act).toMatchObject({ do: 'confirm', move: { san: 'f3' } });
    expect(react(r.state, 'A', [command('no')], FREE).act).toEqual({ do: 'takeBack' });
  });

  it('what was refused can be meant after going back there', () => {
    let r = react(ask().state, 'A', [command('no')], FREE);
    r = say(r.state, 'A', [command('yes')], 'B');
    r = react(r.state, 'B', [command('back')], FREE);
    expect(react(r.state, 'A', [], FREE, MAYBE).act).toMatchObject({ do: 'confirm', move: { san: 'd3' } });
  });

  it('noise leaves the question open, cancel and another position close it', () => {
    const { state } = ask();
    expect(react(state, 'A', [], FREE)).toEqual({ act: { do: 'again' }, state });
    expect(react(state, 'A', [command('cancel')], FREE).state.question).toBeNull();
    expect(moved(state, ['A', 'B']).question).toBeNull();
    expect(react({ ...state, asleep: true }, 'A', [], FREE, MAYBE).act.do).toBe('nothing');
  });
});

describe('sleep', () => {
  it('hears only "wake up"', () => {
    const asleep = react(newVoiceBoard(), 'A', [command('sleep')], FREE).state;
    for (const t of [move('e4', -0.1), command('undo'), command('stop')]) expect(react(asleep, 'A', [t], FREE).act.do).toBe('nothing');
    const up = react(asleep, 'A', [command('wake')], FREE);
    expect(up.act).toEqual({ do: 'command', command: 'wake' });
    expect(up.state.asleep).toBe(false);
  });

  it('hands-free, "stop listening" only sleeps', () => {
    expect(react(newVoiceBoard(), 'A', [command('stop')], FREE).act).toEqual({ do: 'command', command: 'stop' });
    const r = react(newVoiceBoard(), 'A', [command('stop')], { ...FREE, handsFree: true });
    expect(r.act).toEqual({ do: 'command', command: 'sleep' });
    expect(r.state.asleep).toBe(true);
  });
});

describe('learning', () => {
  it('a move that stayed is learned when the next one comes', () => {
    const a = say(newVoiceBoard(), 'A', BG4, 'B');
    expect(a.learn).toBeUndefined();
    expect(say(moved(a.state, ['A', 'B', 'reply']), 'reply', [move('e4', -1)], 'C').learn).toMatchObject({ uci: 'Bb4', heard: BG4 });
  });

  it('after "no" or "no, <move>" it learns immediately from the correction without double-learning later', () => {
    let r = say(newVoiceBoard(), 'A', BG4, 'B');
    r = say(r.state, 'B', [command('no')], 'C');
    expect(r.learn).toMatchObject({ uci: 'Bg4', heard: BG4 });
    expect(say(r.state, 'C', [move('e4', -1)], 'D').learn).toBeUndefined();
  });

  it('after undo in Blindfold followed by speaking the intended move, it learns immediately from the original misheard phrase', () => {
    const a = say(newVoiceBoard(), 'A', BG4, 'B');
    const undone = react(a.state, 'B', [command('undo')], CAREFUL).state;
    const backAtA = moved(undone, ['A']);
    const corrected = react(backAtA, 'A', [move('Bg4', -1)], CAREFUL);
    expect(corrected.learn).toMatchObject({ uci: 'Bg4', heard: BG4 });
  });

  it('a move that was undone, or is no longer there, teaches nothing', () => {
    const a = say(newVoiceBoard(), 'A', BG4, 'B');
    const undone = react(a.state, 'B', [command('undo')], FREE).state;
    expect(react(undone, 'A', [move('e4', -1)], FREE).learn).toBeUndefined();
    expect(react(moved(a.state, ['A', 'other']), 'other', [move('e4', -1)], FREE).learn).toBeUndefined();
  });
});

it('a list the board has open is answered by number', () => {
  expect(react(newVoiceBoard(), 'A', [{ kind: 'answer', index: 2, score: -1 }], FREE).act).toEqual({ do: 'pick', index: 2 });
});

it('the numbers stand on the targets, or on the pieces when they go to the same square, and not at all for a promotion', () => {
  const at = (fen: string, ...ucis: string[]) => questionSquares(fen, ucis.map((uci) => ({ uci, san: uci })))?.map(squareName);
  const fen = 'r1bqk2r/pppp1ppp/2n2n2/2b1p3/2B1P3/3P1N2/PPP2PPP/RNBQK2R w KQkq - 0 6';
  expect(at(fen, 'c4b3', 'c1g5')).toEqual(['b3', 'g5']);
  expect(at(fen, 'b1d2', 'f3d2', 'c1d2')).toEqual(['b1', 'f3', 'c1']);
  expect(at('8/2P5/8/8/5k2/8/1K6/8 w - - 0 1', 'c7c8q', 'c7c8n')).toBeUndefined();
});
