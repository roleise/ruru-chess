import { describe, expect, it } from 'vitest';
import { decodeSheet, sheetPgn, sheetResult, type SheetBox } from '../src/core/scoresheet.ts';
import { parseGames } from '../src/core/pgn.ts';
import { parseSheetReading } from '../src/server/assistant/scoresheet.ts';

const GAME = 'e4 e5 Nf3 Nc6 Bb5 a6 Ba4 Nf6 O-O Be7 Re1 b5 Bb3 d6 c3 O-O h3 Nb8 d4 Nbd7 Nbd2 Bb7 Bc2 Re8';
/** boxes from a line of text: "-" is an empty box, "a|b" two readings */
const boxes = (text: string): SheetBox[] => text.split(' ').map((t) => (t === '-' ? [] : t.split('|')));
const sans = (text: string) => decodeSheet(boxes(text)).moves.map((m) => m.san).join(' ');

describe('a scoresheet', () => {
  it('gives the game, with nothing to look at, when every box is clear', () => {
    const r = decodeSheet(boxes(GAME));
    expect(r.moves.map((m) => m.san).join(' ')).toBe(GAME);
    expect(r.moves.filter((m) => m.doubt)).toEqual([]);
    expect(r.left).toEqual([]);
  });

  it('reads the letters of other languages, captures without x, and long moves', () => {
    expect(sans('e4 e5 Sf3 Sc6 Lb5 a6 La4 Sf6 0-0 Le7 Te1 b5 Lb3 d6')).toBe('e4 e5 Nf3 Nc6 Bb5 a6 Ba4 Nf6 O-O Be7 Re1 b5 Bb3 d6');
    expect(sans('e4 e5 Cf3 Cc6 Ab5 a6 Ac6 dc6 0-0 Df6 d4 ed4 Ag5')).toBe('e4 e5 Nf3 Nc6 Bb5 a6 Bxc6 dxc6 O-O Qf6 d4 exd4 Bg5');
    expect(sans('ε4 ε5 Ιζ3 Ιγ6 Αβ5 α6 Αα4 Ιζ6 Ο-Ο Αε7')).toBe('e4 e5 Nf3 Nc6 Bb5 a6 Ba4 Nf6 O-O Be7');
    expect(sans('е4 е5 Кf3 Кс6 Сb5 а6 Са4 Кf6 0-0 Се7 Ле1')).toBe('e4 e5 Nf3 Nc6 Bb5 a6 Ba4 Nf6 O-O Be7 Re1');
    expect(sans('e2-e4 e7-e5 Ng1-f3 Nb8-c6 Bf1-b5 a7-a6 Bb5xc6 d7xc6')).toBe('e4 e5 Nf3 Nc6 Bb5 a6 Bxc6 dxc6');
  });

  it('puts right what was misread, with the help of the moves after it', () => {
    // 6 for b, 9 for g, an empty box, two readings
    const r = decodeSheet(boxes(GAME.replace('b5 Bb3', '65 B63').replace(' h3 Nb8', ' - Nb8').replace('c3 O-O', 'e3|c3 O-O')));
    expect(r.moves.map((m) => m.san).filter((_, i) => i !== 16).join(' ')).toBe(GAME.split(' ').filter((_, i) => i !== 16).join(' '));
    // (nobody can know what was not written: it is marked)
    expect(r.moves[16].doubt).toBe(true);
  });

  it('notices a move that was left out, or written twice', () => {
    const all = GAME.split(' ');
    const without = decodeSheet(boxes(all.filter((_, i) => i !== 14).join(' ')));
    expect(without.moves).toHaveLength(all.length);
    expect(without.moves[14].doubt).toBe(true);
    expect(without.moves.slice(15).map((m) => m.san)).toEqual(all.slice(15));
    expect(sans(all.flatMap((m, i) => (i === 11 ? [m, m] : [m])).join(' '))).toBe(GAME);
  });

  it('keeps what does not fit for the player, and goes on from a move that the player chose', () => {
    const lost = decodeSheet(boxes(`${GAME} xx yy zz qq ww ee rr tt`));
    expect(lost.moves).toHaveLength(24);
    expect(lost.left).toEqual(['xx', 'yy', 'zz', 'qq', 'ww', 'ee', 'rr', 'tt']);
    const odd = decodeSheet(boxes('e4 e5 Nf3 Nc6 Bb5 zz Ba4 Nf6 O-O'));
    expect([odd.moves[5].doubt, odd.moves[5].written]).toEqual([true, 'zz']);
    const fixed = decodeSheet(odd.boxes, { 5: 'd6' }, odd.letters);
    expect(fixed.moves.map((m) => m.san)).toEqual(['e4', 'e5', 'Nf3', 'Nc6', 'Bb5', 'd6', 'Ba4', 'Nf6', 'O-O']);
    expect(fixed.moves[5].doubt).toBe(false);
  });

  it('stops at the result, and at nothing', () => {
    const mate = decodeSheet(boxes('f3 e5 g4 Qh4# 0-1'));
    expect([mate.moves.length, mate.result]).toEqual([4, '0-1']);
    expect(decodeSheet([])).toMatchObject({ moves: [], left: [], result: null });
    for (const [t, r] of [['1:0', '1-0'], ['½-½', '1/2-1/2'], ['0,5-0,5', '1/2-1/2'], ['0-0', null], ['Nf3', null]]) expect([t, sheetResult(t!)]).toEqual([t, r]);
  });

  it('becomes a PGN that the app reads, without headers that make no sense', () => {
    const r = decodeSheet(boxes('e4 e5 Nf3 Nc6 xx yy zz qq ww ee'));
    const [g] = parseGames(sheetPgn({ White: 'A  "B"', Black: 'C', Date: '14/10', WhiteElo: '1800', BlackElo: 'none', Result: '?', Fen: 'x' }, r, (left) => `left: ${left}`));
    expect(g.error).toBeNull();
    expect(g.game.mainline().map((n) => n.san)).toEqual(['e4', 'e5', 'Nf3', 'Nc6']);
    expect(g.game.mainline()[3].comment).toBe('left: xx yy zz qq ww ee');
    expect(g.game.headers).toMatchObject({ White: 'A "B"', Black: 'C', WhiteElo: '1800', Result: '*' });
    expect(g.game.headers.BlackElo).toBeUndefined();
  });
});

describe('the answer of the AI about a scoresheet', () => {
  it('is read with its headers, readings and empty boxes', () => {
    const raw = '```json\n{"headers":{"Event":"Cup \\"A\\"","Date":"2026.10.14","White":"M. R","WhiteElo":1800,"Black":""},"moves":[[1,"e4","e5"],[2,"Nf3|Nf5",""],[3,null,"a6"],[4,"Ba4"]]}\n```';
    expect(parseSheetReading(raw)).toEqual({ headers: { Event: 'Cup "A"', Date: '2026.10.14', White: 'M. R', WhiteElo: '1800' }, boxes: [['e4'], ['e5'], ['Nf3', 'Nf5'], [], [], ['a6'], ['Ba4']] });
  });

  it('is read when it was cut short, when a row is missing, and when the numbers are wrong', () => {
    expect(parseSheetReading('{"moves":[[1,"e4","e5"],[2,"Nf3","Nc6"],[3,"Bb').boxes).toEqual([['e4'], ['e5'], ['Nf3'], ['Nc6']]);
    expect(parseSheetReading('{"moves":[[1,"e4","e5"],[3,"Bb5","a6"]]}').boxes).toEqual([['e4'], ['e5'], [], [], ['Bb5'], ['a6']]);
    expect(parseSheetReading('{"moves":[[1,"e4","e5"],[2,"Nf3","Nc6"],[2,"Bb5","a6"]]}').boxes).toHaveLength(6);
    expect(parseSheetReading('I cannot read this.')).toEqual({ headers: {}, boxes: [] });
  });
});
