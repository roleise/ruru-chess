import {describe, expect, it} from 'vitest';
import {Position, START_FEN} from '../src/core/chess.ts';
import {orderedLegalMoves, terminalPositionResult} from '../mcp/position-response.ts';

describe('MCP position presentation', () => {
  it('enumerates the opening moves in the observed reference order', () => {
    const position=Position.fromFen(START_FEN);
    expect(orderedLegalMoves(position).map(move=>position.san(move))).toEqual(['a3','a4','b3','b4','c3','c4','d3','d4','e3','e4','f3','f4','g3','g4','h3','h4','Na3','Nc3','Nf3','Nh3']);
    position.makeMove(position.parseSan('e4'));
    expect(orderedLegalMoves(position).map(move=>position.san(move))).toEqual(['Nc6','Na6','Nh6','Nf6','a6','a5','b6','b5','c6','c5','d6','d5','e6','e5','f6','f5','g6','g5','h6','h5']);
  });
  it('detects dead positions, stalemate, mate and fifty-move draws before play', () => {
    for (const fen of ['8/8/8/8/8/4k3/8/4K3 w - - 0 1','7k/5Q2/6K1/8/8/8/8/8 b - - 0 1','8/8/8/8/8/4k3/R7/4K3 w - - 100 1']) expect(terminalPositionResult(Position.fromFen(fen))).toBe('1/2-1/2');
    expect(terminalPositionResult(Position.fromFen('7k/6Q1/6K1/8/8/8/8/8 b - - 0 1'))).toBe('1-0');
    expect(terminalPositionResult(Position.fromFen(START_FEN))).toBeUndefined();
  });
});
