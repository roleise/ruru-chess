import { afterAll, describe, expect, it, vi } from 'vitest';
import { rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Position, START_FEN } from '../../src/core/chess.ts';
import { PersonalOpeningBook } from '../../src/server/assistant/personalBook.ts';
import type { AnalysisArchive } from '../../src/server/assistant/analysisArchive.ts';
import type { PersonalTraining } from '../../src/server/assistant/personalTraining.ts';
import type { Library } from '../../src/server/library.ts';

const folder = await vi.hoisted(async () => {
  const { mkdtempSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  return mkdtempSync(join(tmpdir(), 'ruru-personal-book-'));
});
vi.mock('../../src/server/assistant/personalTraining.ts', () => ({
  savedFolder: folder,
  draftFiles: async () => ['one', 'copy', 'two', 'both'].map(name => ({ path: join(folder, name + '.pgn') })),
}));
afterAll(() => rmSync(folder, { recursive: true, force: true }));

const pgn = (white: string, black: string, moves: string) =>
  '[White "' + white + '"]\n[Black "' + black + '"]\n[Result "*"]\n\n' + moves + ' *';

describe('Personal opening book', () => {
  it('counts only assessed moves and excludes disputed clocks from both error rates', async () => {
    const lib = { settings: {}, entries: [] } as unknown as Library;
    const archive = { list: async () => [] } as unknown as AnalysisArchive;
    const training = { playerNames: () => ['Player'] } as unknown as PersonalTraining;
    const book = new PersonalOpeningBook(lib, archive, training);
    const first = '[TimeControl "300+0"]\n' + pgn('Player', 'A',
      '1. e4 {[%clk 0:04:59] [%eval 0.3]} e5 {[%eval 0.4]} 2. Nf3 {[%clk 0:00:20] [%eval 0.3]} Nc6 {[%eval 0.4]} 3. Bc4 {[%clk 0:00:10] [%eval -1.0]}');
    writeFileSync(join(folder, 'one.pgn'), first);
    writeFileSync(join(folder, 'copy.pgn'), first);
    writeFileSync(join(folder, 'two.pgn'), pgn('Player', 'B', '1. d4 d5'));
    writeFileSync(join(folder, 'both.pgn'), pgn('Player', 'C', '1. d4 d5'));
    const report = await book.timeProfile();
    expect(report).toMatchObject({ games: 1, duplicates: 1, conflicts: 0,
      summary: { checkedPressure: 1, errorsPressure: 1, checkedNormal: 1, errorsNormal: 0, unknown: 1 } });
    writeFileSync(join(folder, 'copy.pgn'), first.replace('0:00:20', '0:00:40'));
    const disputed = await book.timeProfile();
    expect(disputed).toMatchObject({ conflicts: 2, summary: { checkedPressure: 0, checkedNormal: 0, errorsUnknown: 1 } });
  });

  it('counts unique games and the first visit to a position for each side, then verifies a saved line', async () => {
    const file = join(folder, 'one.pgn');
    writeFileSync(file, pgn('Player', 'A', '1. Nf3 Nf6 2. Ng1 Ng8 3. e4 e5'));
    writeFileSync(join(folder, 'copy.pgn'), pgn('Player', 'A', '1. Nf3 {note} Nf6 2. Ng1 Ng8 3. e4 e5'));
    writeFileSync(join(folder, 'two.pgn'), pgn('B', 'Player', '1. e4 c5'));
    writeFileSync(join(folder, 'both.pgn'), pgn('Player', 'Alias', '1. d4 d5'));
    const lib = { settings: {}, entries: [] } as unknown as Library;
    const archive = { list: async () => [] } as unknown as AnalysisArchive;
    const training = { playerNames: () => ['Player', 'Alias'] } as unknown as PersonalTraining;
    const book = new PersonalOpeningBook(lib, archive, training);
    const index = await book.build();
    expect(index).toMatchObject({ total: 2, duplicates: 1, skipped: 0 });
    const first = await book.position(index.id, START_FEN, true, []);
    expect(first.moves.map(m => m.san)).toEqual(['Nf3']);
    expect((await book.position(index.id, START_FEN, false, [])).moves).toHaveLength(2);
    const pos = Position.start();
    pos.makeMove(pos.parseSan('e4'));
    const after = await book.position(index.id, pos.fen(), true, []);
    expect(after.moves.map(m => m.san)).toEqual(['c5']);
    expect(after.moves[0].games[0].side).toBe('black');
    const id = first.moves[0].games[0].id;
    expect(await book.game(index.id, id, START_FEN)).toMatchObject({ ply: 1, limit: 3 });
    const lines = await book.save(index.id, id, START_FEN, 3);
    expect(lines[0].moves).toEqual(['Nf3', 'Nf6', 'Ng1']);
    expect((await book.build()).lines).toEqual(lines);
    await expect(book.save(index.id, id, START_FEN, 4)).rejects.toThrow();
    expect(await book.remove(index.id, lines[0].id)).toEqual([]);
    writeFileSync(file, pgn('Player', 'A', '1. d4 d5'));
    await expect(book.game(index.id, id, START_FEN)).rejects.toThrow();
  });
});
