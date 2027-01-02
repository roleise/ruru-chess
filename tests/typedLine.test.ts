import { describe, expect, it } from 'vitest';
import { Position, START_FEN } from '../src/core/chess.ts';
import { commandsFor, readTypedLine } from '../src/web/tactics/typedLine.ts';

const after = (...sans: string[]) => {
  const p = new Position();
  p.setFen(START_FEN);
  for (const s of sans) p.makeMove(p.parseSan(s));
  return p.fen();
};
const read = (text: string, fen = START_FEN, before: string | null = null) => readTypedLine(fen, before, text);
const move = (uci: string, ...nags: number[]) => ({ uci, nags });

describe('a line written in the box of the analysis board', () => {
  it('one move, a sign after it, or moves in a row', () => {
    expect(read('Nf3')).toEqual({ nags: [], moves: [move('g1f3')], command: null });
    expect(read('N f3 !?')).toEqual({ nags: [], moves: [move('g1f3', 5)], command: null });
    expect(read('e2 e4')).toEqual({ nags: [], moves: [move('e2e4')], command: null });
    expect(read('1. e4! e5?! 2.Nf3 +=')).toEqual({ nags: [], moves: [move('e2e4', 1), move('e7e5', 6), move('g1f3', 14)], command: null });
    expect(read('!?', after('e4'))).toEqual({ nags: [5], moves: [], command: null });
  });

  it('a check and a promotion are not signs', () => {
    expect(read('Qh5+', after('e4', 'f6'))).toEqual({ nags: [], moves: [move('d1h5')], command: null });
    expect(read('Qh5+!', after('e4', 'f6'))).toEqual({ nags: [], moves: [move('d1h5', 1)], command: null });
    const promo = '8/4P2k/8/8/8/8/8/K7 w - - 0 1';
    for (const t of ['e8=Q', 'e8Q', 'e8']) expect([t, read(t, promo)]).toEqual([t, { nags: [], moves: [move('e7e8q')], command: null }]);
    expect(read('e8=N +-', promo)).toEqual({ nags: [], moves: [move('e7e8n', 18)], command: null });
  });

  it('a comment keeps its words as they are, also a slash inside them', () => {
    expect(read('Nf3! /c The main move; 1/2 was enough +/- here')).toEqual({ nags: [], moves: [move('g1f3', 1)], command: { id: 'comment', text: 'The main move; 1/2 was enough +/- here', line: null } });
    expect(read('/c')).toEqual({ nags: [], moves: [], command: { id: 'comment', text: '', line: null } });
    expect(read('/COMMENT  Ναι')).toEqual({ nags: [], moves: [], command: { id: 'comment', text: 'Ναι', line: null } });
  });

  it('a variation is read from the position before the move', () => {
    const fen = after('e4', 'e5', 'Nf3');
    const before = after('e4', 'e5');
    expect(read('/v Bc4 Nf6 /c quiet', fen, before)).toEqual({
      nags: [],
      moves: [],
      command: { id: 'variation', text: 'Bc4 Nf6 /c quiet', line: { nags: [], moves: [move('f1c4'), move('g8f6')], command: { id: 'comment', text: 'quiet', line: null } } },
    });
    // the move of the same line counts as the move before
    expect(read('Nc6 /v d6', fen, before)).toMatchObject({ moves: [move('b8c6')], command: { id: 'variation', line: { moves: [move('d7d6')] } } });
    expect(read('/v', fen, before)).toMatchObject({ command: { id: 'variation', line: { moves: [], command: null } } });
    expect(read('/v e4')).toEqual({ wrong: 'start' });
    expect(read('/v Bc5', fen, before)).toEqual({ wrong: 'move' });
  });

  it('one letter calls a command, on any keyboard', () => {
    for (const [t, id] of [['c', 'comment'], ['v', 'variation'], ['m', 'main'], ['p', 'promote'], ['d', 'delete'], ['u', 'undo'], ['f', 'flip'], ['del', 'delete']]) expect([t, commandsFor(t).map((c) => c.id)]).toEqual([t, [id]]);
    expect([...'ψωμπδθφ'].map((c) => commandsFor(c)[0]?.id).join()).toBe('comment,variation,main,promote,delete,undo,flip');
    expect([...'смьзвга'].map((c) => commandsFor(c)[0]?.id).join()).toBe('comment,variation,main,promote,delete,undo,flip');
    expect(commandsFor('').length).toBe(7);
    expect(read('/x')).toEqual({ wrong: 'command' });
    expect(read('/x e4')).toEqual({ wrong: 'command' });
    expect(read('/')).toEqual({ wrong: 'command' });
  });

  it('says what is wrong and plays nothing of a line that is only half right', () => {
    expect(read('e4 e5 Ke3')).toEqual({ wrong: 'move' });
    for (const t of ['hello', 'e4 Ke3', 'Nf3 Nf3', 'N', 'e4 e5 /c a /v Nf3 x', 'e4 e5 e4 /d']) expect([t, 'wrong' in read(t) || 'command' in read(t)]).toEqual([t, true]);
    expect(read('e4 Ke3')).toEqual({ wrong: 'move' });
    expect(read('N')).toEqual({ wrong: 'move' });
    const twoKnights = 'r3k2r/pppq1ppp/2n5/8/8/5N2/PPP2PPP/RN2K2R w KQkq - 0 1';
    expect(read('Nd2', twoKnights)).toEqual({ either: ['Nbd2', 'Nfd2'] });
  });

  it('the "/" opens the box, so moves may follow it as well', () => {
    expect(read('/e4 e5')).toEqual(read('e4 e5'));
    expect(read('/ Nf3! /c a word')).toEqual(read('Nf3! /c a word'));
    expect(read('/d4')).toEqual(read('d4'));
    expect(read('/!', after('e4'))).toEqual(read('!', after('e4')));
    expect(read('/e5')).toEqual({ wrong: 'move' });
  });
});
