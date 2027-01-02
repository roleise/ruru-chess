import { describe, expect, it } from 'vitest';
import { Position, START_FEN } from '../src/core/chess.ts';
import { parseTypedMove, readTypedMove } from '../src/web/tactics/logic.ts';

const CASTLE = 'r3k2r/pppq1ppp/2n5/8/8/5N2/PPP2PPP/RN2K2R w KQkq - 0 1';
const PROMO = '8/4P2k/8/8/8/8/8/K7 w - - 0 1';

describe('a move typed with the keyboard', () => {
  it('reads letters, squares, small and capital letters, and a move number', () => {
    for (const t of ['Nf3', 'nf3', 'NF3', 'g1f3', 'g1-f3', 'Ng1f3', 'N f3', '1.Nf3', 'Nf3!?', '♘f3']) expect([t, parseTypedMove(START_FEN, t)]).toEqual([t, 'g1f3']);
    for (const t of ['e4', 'E4', 'e2e4', 'E2-E4']) expect([t, parseTypedMove(START_FEN, t)]).toEqual([t, 'e2e4']);
    for (const t of ['', ' ', 'e', 'e5', 'Nd2', 'Ke2', 'hello', '♘']) expect([t, readTypedMove(START_FEN, t)]).toEqual([t, null]);
  });

  it('reads the Greek letters of the pieces, and a Greek or a Cyrillic keyboard by the place of its keys', () => {
    for (const t of ['Ιf3', 'Ιφ3', 'ιφ3', 'Νφ3', 'νφ3', 'Та3']) expect([t, readTypedMove(START_FEN, t)]).toEqual([t, expect.objectContaining({ uci: 'g1f3' })]);
    expect(parseTypedMove(START_FEN, 'ε4')).toBe('e2e4');
    // Ρ is the king in Greek; where no king can go it is the key of the rook
    expect(parseTypedMove('4k3/8/8/8/8/8/4K3/7R w - - 0 1', 'Ρε3')).toBe('e2e3');
    expect(parseTypedMove('4k3/8/8/8/8/8/4K3/7R w - - 0 1', 'Ρη5')).toBe('h1h5');
  });

  it('castles in every way of writing it', () => {
    for (const t of ['O-O', 'o-o', '0-0', 'OO', '00', 'oo', 'Kg1', 'e1g1', 'οο']) expect([t, parseTypedMove(CASTLE, t)]).toEqual([t, 'e1g1']);
    for (const t of ['0-0-0', 'ooo', 'Kc1']) expect([t, parseTypedMove('4k3/8/8/8/8/8/PPP5/R3K3 w Q - 0 1', t)]).toEqual([t, 'e1c1']);
    expect(parseTypedMove(CASTLE, 'ooo')).toBeNull();
  });

  it('promotes to a queen, or to the piece that was asked', () => {
    for (const t of ['e8', 'e8Q', 'e8q', 'e8=Q', 'E8Q', 'e7e8', 'e7e8q']) expect([t, parseTypedMove(PROMO, t)]).toEqual([t, 'e7e8q']);
    for (const t of ['e8N', 'e8=n', 'e7-e8=N']) expect([t, parseTypedMove(PROMO, t)]).toEqual([t, 'e7e8n']);
  });

  it('asks when more pieces of the kind can go there, instead of playing one of them', () => {
    expect(readTypedMove(CASTLE, 'Nd2')).toEqual({ either: ['Nbd2', 'Nfd2'] });
    expect(parseTypedMove(CASTLE, 'Nd2')).toBeNull();
    expect(parseTypedMove(CASTLE, 'Nfd2')).toBe('f3d2');
  });

  it('a small b is the pawn when it can take, otherwise the bishop', () => {
    const fen = 'rnbqkbnr/p1pppppp/8/8/8/2p5/PP1PPPPP/RNBQKBNR w KQkq - 0 1';
    expect(parseTypedMove(fen, 'bc3')).toBe('b2c3');
    expect(parseTypedMove('4k3/8/8/8/8/8/4PP2/4KB2 w - - 0 1', 'bg2')).toBe('f1g2');
  });

  it('never moves a pawn over more than one file', () => {
    const fen = '4k3/8/8/8/4p3/1P6/8/4K3 w - - 0 1';
    for (const t of ['be4', 'bxe4']) expect(Position.fromFen(fen).parseSan(t)).toBe(0);
  });
});
