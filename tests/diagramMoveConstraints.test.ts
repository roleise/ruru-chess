import { describe, expect, it, vi } from 'vitest';
import { strictSolutionPrefix, validateDiagramMoves, solutionMainLine, solutionTurn } from '../src/server/books/moveconstraints.ts';
import { netCandidates, type SquareCandidates } from '../src/server/books/netorient.ts';
import { START_FEN } from '../src/core/chess.ts';
import { readBoards, parseWithBoards } from '../src/server/books/pieces.ts';
import type { BookParagraph } from '../src/core/bookparse.ts';

function probabilities(placement: string): SquareCandidates {
  const cells = [...placement.replace(/\//g, '')].flatMap((c) => /\d/.test(c) ? Array<string>(Number(c)).fill('.') : [c]);
  return Array.from({ length: 8 }, (_, r) => cells.slice(r * 8, r * 8 + 8).map((piece) => [
    { piece, probability: 0.99 }, ...['.', 'P', 'N', 'B'].filter((p) => p !== piece).slice(0, 2).map((piece) => ({ piece, probability: 0.005 })),
  ]));
}

describe('strict printed SAN constraints', () => {
  it('rejects wrong captures, check and mate claims while preserving a valid prefix', () => {
    expect(strictSolutionPrefix(START_FEN, ['e4', 'd5', 'exd5'])).toBe(3);
    expect(strictSolutionPrefix(START_FEN, ['e4', 'e5', 'Nxf3'])).toBe(2);
    expect(strictSolutionPrefix(START_FEN, ['e4', 'e5', 'Nf3+'])).toBe(2);
    expect(strictSolutionPrefix(START_FEN, ['f3', 'e5', 'g4', 'Qh4#'])).toBe(4);
    expect(strictSolutionPrefix('7k/8/8/8/8/8/8/KR6 w - - 0 1', ['Rb8+'])).toBe(1);
    expect(strictSolutionPrefix('7k/8/8/8/8/8/8/KR6 w - - 0 1', ['Rb8#'])).toBe(0);
  });
  it('requires meaningful source disambiguation among legal, unpinned pieces', () => {
    expect(strictSolutionPrefix('1n3n1k/8/8/8/8/8/8/K7 b - - 0 1', ['Sbd7'])).toBe(1);
    expect(strictSolutionPrefix('1n5k/8/8/8/8/8/8/K7 b - - 0 1', ['Sbd7'])).toBe(0);
    const pinned = 'k3r3/8/8/8/8/8/4N3/1N2K3 w - - 0 1';
    expect(strictSolutionPrefix(pinned, ['Nc3'])).toBe(1);
    expect(strictSolutionPrefix(pinned, ['Nbc3'])).toBe(0);
    expect(strictSolutionPrefix(pinned, ['Nec3'])).toBe(0);
  });
  it('retains printed markers and skips nested alternatives in the solution main line', () => {
    expect(solutionMainLine('1.Qb8#! (1.Rb8+ Kh7)')).toEqual(['Qb8#']);
    expect(solutionTurn('1...Qh4#')).toBe('b');
  });
});

describe('bounded board hypotheses', () => {
  const original = '6rk/8/6K1/8/8/8/8/1R6';
  const expected = '7k/8/6K1/8/8/8/8/1Q6';
  it('uses a third-ranked class and a joint second-field correction to satisfy mate', () => {
    const p = probabilities(original);
    p[7][1] = [{ piece: 'R', probability: 0.5 }, { piece: 'B', probability: 0.3 }, { piece: 'Q', probability: 0.2 }];
    p[0][6] = [{ piece: 'r', probability: 0.5 }, { piece: '.', probability: 0.4 }, { piece: 'n', probability: 0.1 }];
    const result = validateDiagramMoves(original, p, ['Qb8#'], 'w');
    expect(result?.placement).toBe(expected);
    expect(result?.originalLegalMoves).toBe(0);
    expect(result?.legalMoves).toBe(1);
    expect(result?.changes.map((c) => c.square).sort()).toEqual(['b1', 'g8']);
    expect(result!.tested).toBeLessThanOrEqual(10);
  });
  it('never changes high-confidence fields or guesses when no hypothesis fits', () => {
    expect(validateDiagramMoves(original, probabilities(original), ['Qb8#'], 'w')).toBeNull();
    const p = probabilities(original);
    p[7][1] = [{ piece: 'R', probability: 0.5 }, { piece: 'B', probability: 0.3 }, { piece: 'Q', probability: 0.2 }];
    expect(validateDiagramMoves(original, p, ['Qb8#'], 'w')).toBeNull();
    expect(validateDiagramMoves(original, p, [], 'w')).toBeNull();
    p[7][1][0].probability = 0.90;
    expect(validateDiagramMoves('7k/8/6K1/8/8/8/8/1R6', p, ['Qb8#'], 'w')).toBeNull();
  });
  it('can repair a missing king using a low-confidence field candidate', () => {
    const incomplete = '7k/8/6B1/8/8/8/8/1Q6';
    const p = probabilities(incomplete);
    p[2][6] = [{ piece: 'B', probability: 0.5 }, { piece: 'K', probability: 0.4 }, { piece: 'N', probability: 0.1 }];
    expect(validateDiagramMoves(incomplete, p, ['Qb8#'], 'w')?.placement).toBe('7k/8/6K1/8/8/8/8/1Q6');
  });
  it('limits corrections to the five least confident fields', () => {
    const p = probabilities('7k/8/6K1/8/8/8/8/1R6');
    p[7][1] = [{ piece: 'R', probability: 0.89 }, { piece: 'Q', probability: 0.1 }, { piece: 'B', probability: 0.01 }];
    for (let c = 0; c < 5; c++) p[4][c] = [{ piece: '.', probability: 0.5 }, { piece: 'P', probability: 0.3 }, { piece: 'p', probability: 0.2 }];
    expect(validateDiagramMoves('7k/8/6K1/8/8/8/8/1R6', p, ['Qb8#'], 'w')).toBeNull();
  });
});

it('exports 8×8×3 genuine softmax probabilities in the placement orientation', () => {
  const entries = Array.from({ length: 64 }, (_, i) => ({ r: i >> 3, c: i % 8, net: Array.from({ length: 13 }, (_, j) => j === (i === 0 ? 5 : 0) ? 4 : -2) }));
  const white = netCandidates({ state: { entries } })!;
  expect(white).toHaveLength(8);
  expect(white.flat().every((c) => c.length === 3)).toBe(true);
  expect(white[0][0][0].piece).toBe('Q');
  expect(white[0][0][0].probability).toBeCloseTo(1 / (1 + 12 * Math.exp(-6)));
  const black = netCandidates({ state: { entries }, orientation: 'black', orientationSource: 'coordinates' })!;
  expect(black[7][7][0].piece).toBe('Q');
  expect(netCandidates({ state: { entries: [] } })).toBeUndefined();
});

it('corrects an image diagram using its numbered solution before ordinary legality linking', () => {
  const original = '7k/8/6K1/8/8/8/8/1R6';
  const p = probabilities(original);
  p[7][1] = [{ piece: 'R', probability: 0.5 }, { piece: 'B', probability: 0.3 }, { piece: 'Q', probability: 0.2 }];
  const boards = readBoards([]);
  // The classifier data is irrelevant here; fixed positions supply the placement.
  boards.boards = [[]]; boards.fixed = new Map([[0, original]]); boards.candidates = new Map([[0, p]]);
  const para = (text: string): BookParagraph => ({ page: 2, indent: 0, heading: false, caption: false, text, runs: [{ text, main: false }] });
  vi.stubEnv('KNIGHTBASE_CDN_DEBUG', '1');
  const debug = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
  let result: ReturnType<typeof parseWithBoards>;
  try { result = parseWithBoards([
    { ...para(''), page: 1, diagram: { id: 0, placement: original, label: '1', turn: 'w', caption: '' } },
    { ...para(''), page: 1, diagram: { placement: '6k1/5ppp/8/8/8/8/8/R5K1', label: '2', turn: 'w', caption: '' } },
    para('1 1.Qb8#'),
  ], boards, { title: 'Constraints', author: '' });
    expect(debug.mock.calls.some(([s]) => String(s).includes('diagram-move-correction') && String(s).includes('b1'))).toBe(true);
  } finally { debug.mockRestore(); vi.unstubAllEnvs(); }
  expect(boards.corrections?.get(0)?.changes).toEqual([{ square: 'b1', from: 'R', to: 'Q' }]);
  expect(result.stats.solved).toBe(1);
  expect(result.warnings).toHaveLength(0);
  expect(result.pgn).toContain('Qb8#');
});

it('rejects tied legal hypotheses instead of guessing unrelated low-confidence fields', () => {
  const original = '7k/8/6K1/8/8/8/8/1R6';
  const p = probabilities(original);
  p[7][1] = [{piece:'R',probability:0.5},{piece:'Q',probability:0.4},{piece:'B',probability:0.1}];
  p[7][0] = [{piece:'.',probability:0.5},{piece:'N',probability:0.3},{piece:'B',probability:0.2}];
  expect(validateDiagramMoves(original,p,['Qb8#'],'w')).toBeNull();
});
