// Which names of PDF and EPUB files an AI service may hear: only the ones about chess.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AssistantServices, ToolRunContext } from '../../src/server/assistant/registry.ts';
import { createTrainingPlayTools } from '../../src/server/assistant/trainingPlayTools.ts';
import { isChessName } from '../../src/server/books/localFiles.ts';

describe('isChessName', () => {
  it.each([
    'chess notes', 'MyChessNotes', 'lichess study 12', 'Σκακιστικά μαθήματα', 'ΣΚΑΚΙ', 'skakistikes askiseis', 'Шахматы для детей', 'Шахова школа', 'Aulas de xadrez',
    'Les échecs pas à pas', 'Schachtaktik', 'Schachturnier 2026', 'Clases de ajedrez', 'Satranç dersleri', 'Shaxmat darslari', '国际象棋课', 'my games.pgn', 'Endgame strategy', 'Rook endings',
    'pawn_structures', 'The Sicilian defence', "Notes on the King's Indian", 'Caro-Kann lines', '1.e4 lines for me', 'Φινάλε πύργων', 'middle game plans',
  ])('knows chess: %s', (name) => expect(isChessName(name)).toBe(true));

  it.each([
    'Invoice 2026-12', 'Medical results', 'Curriculum vitae', 'My king and queen', 'Kings and queens of England', 'Opening hours', 'Defense strategy', 'Attack and defense in networks',
    'Marketing strategy and tactics', 'Endgame', 'Pawn shop receipt', 'Violin repertoire', 'French defence policy', 'The duchess', 'Richesse', 'Chessington tickets', 'Schachtel', 'Schacht 3', 'Échec scolaire',
    'Шахта', 'Φορολογική δήλωση', 'Στρατηγική και τακτική πωλήσεων', 'Άμυνα και επίθεση', 'Παραπεμπτικό', 'books', 'Βιβλία', '',
  ])('leaves out: %s', (name) => expect(isChessName(name)).toBe(false));
});

describe('the assistant and the files of the computer', () => {
  const top = fs.mkdtempSync(path.join(os.tmpdir(), 'ruru-names-'));
  const home = path.join(top, 'chess fan'); // the name of the user says nothing about the files
  const saved = { HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE };
  const file = (...names: string[]) => {
    const p = path.join(home, 'Documents', ...names);
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, '%PDF-1.4');
  };
  const tools = createTrainingPlayTools({ lib: { entries: [] } } as unknown as AssistantServices);
  const run = async (name: string, args: Record<string, unknown> = {}) => {
    const ctx = { uiActions: [] } as unknown as ToolRunContext;
    const answer = await tools.find((t) => t.schema.name === name)!.execute(args, ctx);
    return { answer: answer as Record<string, unknown>, opened: (ctx.uiActions as Array<{ pdfName?: string }>)[0]?.pdfName };
  };

  beforeAll(() => {
    process.env.HOME = process.env.USERPROFILE = home;
    file('Payslip.pdf');
    file('Opening hours.pdf');
    file('Private', 'Letter to the bank.pdf');
    file('Private', 'chess lessons.pdf');
    file('Σκάκι', 'By a trainer.epub');
  });
  afterAll(() => {
    for (const [k, v] of Object.entries(saved)) if (v === undefined) delete process.env[k]; else process.env[k] = v;
    fs.rmSync(top, { recursive: true, force: true });
  });

  it('tells the names about chess and nothing else, not even a folder', async () => {
    const { answer } = await run('list_books');
    expect((answer.localPdfFiles as string[]).sort()).toEqual(['By a trainer.epub', 'chess lessons.pdf']);
    expect(JSON.stringify(answer)).not.toMatch(/Payslip|Letter|Opening hours|Private|chess fan/);
  });

  it('opens a file about chess by its words, and says which', async () => {
    const { answer, opened } = await run('open_book_study', { mode: 'pdf', query: 'the chess lessons' });
    expect(opened).toBe('chess lessons.pdf');
    expect(answer.loadedFile).toBe('chess lessons.pdf');
  });

  it('opens any other file by all its words, without a word about it to the AI', async () => {
    const other = await run('open_book_study', { mode: 'pdf', query: 'letter to the bank' });
    expect(other.opened).toBe('Letter to the bank.pdf');
    const none = await run('open_book_study', { mode: 'pdf', query: 'letter to the president' });
    expect(none.opened).toBeUndefined();
    expect(other.answer).toEqual(none.answer);
    expect(other.answer.loadedFile).toBeNull();
    expect((other.answer.availableFiles as string[]).sort()).toEqual(['By a trainer.epub', 'chess lessons.pdf']);
  });

  it('takes only a chess book when no name was said', async () => {
    for (const query of [undefined, 'my chess book', 'an opening book']) {
      const { opened } = await run('open_book_study', { mode: 'pdf', query });
      expect(opened === undefined || ['By a trainer.epub', 'chess lessons.pdf'].includes(opened), String(query)).toBe(true);
    }
    expect((await run('open_book_study', { mode: 'pdf', query: 'an opening book' })).opened).toBeUndefined();
  });
});
