import { describe, expect, it } from 'vitest';
import { parseGames } from '../../src/core/pgn.ts';
import { deepenVariation } from '../../src/server/assistant/study.ts';

describe('Deepening a variation checkpoint', () => {
  const game = parseGames('1. e4 e5 (1... c5 2. Nf3 d6 3. d4 cxd4 4. Nxd4) 2. Nf3 Nc6 *')[0].game;
  const origin = game.mainline()[0].children[1];
  const line = ['Nf3', 'd6', 'd4', 'cxd4', 'Nxd4'];
  const checkpoint = game.allNodes().find(n => n.san === 'cxd4')!;
  const body = { start: game.startFen, moves: ['e4', 'c5'], fen: origin.fen, line, index: 4, checkpointFen: checkpoint.fen };

  it('rejects a checkpoint from a different branch or beyond the next available move', async () => {
    const signal = new AbortController().signal;
    for (const invalid of [{ index: 3 }, { index: 8 }, { checkpointFen: game.mainlineEnd().fen }, { line: line.slice(0, 4) }]) {
      await expect(deepenVariation({ ...body, ...invalid }, signal)).rejects.toThrow();
    }
  });

  it('validates the full line before searching, including moves after the selected position', async () => {
    const signal = new AbortController().signal;
    await expect(deepenVariation({ ...body, line: [...line, 'e9'] }, signal)).rejects.toThrow('Invalid move.');
    await expect(deepenVariation({ ...body, moves: ['e4', 'e5'] }, signal)).rejects.toThrow('The position has changed.');
  });
});
