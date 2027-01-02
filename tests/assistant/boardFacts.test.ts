import { describe, expect, it } from 'vitest';
import { parseGames } from '../../src/core/pgn.ts';
import { boardFactRequest, exchangeText, lastCapture } from '../../src/server/assistant/boardFacts.ts';
import type { ChatBoardContext } from '../../src/core/assistant/types.ts';

const pgn = '1. e4 e5 2. Nf3 Nf6 3. Nxe5 Nxe4 4. Qe2 Nf6 5. Nc6+ Qe7 6. Nxe7 Bxe7 7. d4 O-O 8. Qxe7 Re8 *';
const line = parseGames(pgn)[0].game.mainline();
const at = (ply: number) => ({ pgn, ply, fen: line[ply - 1].fen, lastMoveSan: line[ply - 1].san });
const question = (board: ChatBoardContext, message: string) => boardFactRequest({ board, message, history: [], lang: 'en' });

describe('Computed chess facts', () => {
  it('uses the parent position for the captured piece and checks legal recaptures', () => {
    expect(lastCapture(at(11))).toMatchObject({ captured: 'queen', from: 'c6', to: 'e7', recaptures: ['Bxe7'] });
    expect(lastCapture({ ...at(11), ply: 12 })).toBeUndefined();
    expect(lastCapture({ fen: at(11).fen })).toBeUndefined();
    expect(question(at(11), 'Was wurde mit 6.Sxe7 geschlagen?')).toMatchObject({ kind: 'facts', text: expect.stringContaining('die Dame') });
    expect(question(at(11), 'Was wurde mit 5.Sxe7 geschlagen?')).toBeUndefined();
  });
  it('reads the captured pawn in an en passant move from the game', () => {
    const pgn = '1. e4 a6 2. e5 d5 3. exd6 *';
    const node = parseGames(pgn)[0].game.mainline().at(-1)!;
    expect(lastCapture({ pgn, fen: node.fen })).toMatchObject({ captured: 'pawn', from: 'e5', to: 'd6' });
  });
  it('checks the proposed German move and Stockfish reply without changing the game', () => {
    const request = question(at(16), 'Was passiert nach 9.Dxe8+?');
    if (request?.kind !== 'exchange') throw Error('Expected a capture');
    const { pos, played, lang } = request;
    const result = { move: 'Qxe8+', pv: 'Qxe8+ Nxe8', evalWhiteCp: 819, mateWhite: null };
    expect(exchangeText(pos, played, lang, [result])).toContain('Sxe8');
    expect(exchangeText(pos, played, lang, [result])).toContain('+8,19');
    expect(exchangeText(pos, played, lang, [{ ...result, pv: 'Qxe8+ Rxe8' }])).toBeUndefined();
    expect(pos.fen()).toBe(at(16).fen);
  });
  it('counts both white rooks and finds the defender on c3', () => {
    const board = { fen: '4r1k1/pp1b1ppp/3B1n2/2pP4/P7/R1NB4/1P3PPP/5RK1 w - - 1 21' };
    const answer = question(board, 'Zähle das Material und erkläre, welchen Bauern der Springer f6 angreift.');
    expect(answer).toMatchObject({ kind: 'facts', text: expect.stringContaining('2 Türme, 2 Läufer') });
    expect(answer).toMatchObject({ text: expect.stringContaining('d5 an, gedeckt durch Springer c3') });
    expect(question(board, 'What is the material balance?')).toMatchObject({ text: expect.stringContaining('2 rooks') });
    expect(question(board, 'Ποιο είναι το υλικό;')).toMatchObject({ text: expect.stringContaining('2 πύργοι') });
    expect(question(board, 'Spiele den Zug und zähle das Material.')).toBeUndefined();
  });
});
