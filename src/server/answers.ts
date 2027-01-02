/**
 * Answer sheets of the quizzes and races this user hosted (core/answers.ts), kept only on this computer:
 * APP_DIR/answers/<id>.json, until the user deletes them. "Save files" writes a sheet as PGN and as a table in the visible
 * folder <databases>\Answers.
 */
import fs from 'node:fs';
import path from 'node:path';
import { START_FEN } from '../core/chess.ts';
import { SHEET_ID, cleanSheet, cleanSheetQuestion, sheetPlayers, sheetTime, type AnswerSheet, type SheetListItem } from '../core/answers.ts';
import type { Req, Router } from './http.ts';
import { HttpError } from './library.ts';
import { APP_DIR, defaultDatabasesDir } from './paths.ts';
import { readSafe, writeSafe } from './tournaments.ts';

export class AnswerStore {
  readonly dir: string;
  readonly filesDir: string;

  constructor(dir = path.join(APP_DIR, 'answers'), filesDir = path.join(defaultDatabasesDir(), 'Answers')) {
    this.dir = dir;
    this.filesDir = filesDir;
  }

  private file(id: unknown): string {
    if (typeof id !== 'string' || !SHEET_ID.test(id)) throw new HttpError(400, 'BAD_ID');
    return path.join(this.dir, `${id}.json`);
  }

  list(): SheetListItem[] {
    if (!fs.existsSync(this.dir)) return [];
    const ids = new Set(fs.readdirSync(this.dir).flatMap((f) => /^(.+)\.json(\.bak)?$/.exec(f)?.[1] ?? []));
    const items = [...ids].flatMap((id): SheetListItem[] => {
      const r = SHEET_ID.test(id) ? readSafe(this.file(id), cleanSheet) : 'missing';
      return typeof r === 'string' ? [] : [{ id, kind: r.value.kind, at: r.value.at, players: sheetPlayers(r.value).length, questions: r.value.questions.length }];
    });
    return items.filter((x) => x.players).sort((a, b) => b.at - a.at);
  }

  get(id: unknown): AnswerSheet {
    const r = readSafe(this.file(id), cleanSheet);
    if (r === 'missing') throw new HttpError(404, 'NOT_FOUND');
    if (r === 'broken') throw new HttpError(409, 'BROKEN');
    return r.value;
  }

  /** Adds what is new: `questions` by their place in the sheet. An answer that is already there stays; a note may change. */
  add(id: string, body: { at?: unknown; names?: unknown; questions?: unknown }): void {
    const file = this.file(id);
    const had = readSafe(file, cleanSheet);
    if (had === 'broken') throw new HttpError(409, 'BROKEN');
    const old = had === 'missing' ? null : had.value;
    const questions = [...(old?.questions ?? [])];
    for (const [i, raw] of Object.entries((body.questions ?? {}) as Record<string, unknown>)) {
      const q = cleanSheetQuestion(raw);
      if (!q || !/^\d{1,3}$/.test(i)) throw new HttpError(400, 'BAD_INPUT');
      const was = questions[Number(i)];
      const notes = { ...was?.notes, ...q.notes };
      questions[Number(i)] = was?.fen === q.fen ? { ...q, answers: { ...q.answers, ...was.answers }, ...(Object.keys(notes).length ? { notes } : {}) } : q;
    }
    // (a question that was passed over with no answers was never sent)
    for (let i = 0; i < questions.length; i++) questions[i] ??= { fen: START_FEN, text: '', options: [], right: [], answers: {} };
    const sheet = cleanSheet({ id, at: old?.at ?? body.at, names: { ...old?.names, ...(body.names as object) }, questions });
    if (!sheet) throw new HttpError(400, 'BAD_INPUT');
    fs.mkdirSync(this.dir, { recursive: true });
    writeSafe(file, sheet, had !== 'missing' && !had.fromBak);
  }

  remove(id: unknown): void {
    const file = this.file(id);
    for (const f of [file, `${file}.bak`]) fs.rmSync(f, { force: true });
  }

  /** Writes the sheet as files the user can open and send; the path of the first one. */
  save(id: unknown, body: { pgn?: unknown; csv?: unknown }): string {
    const { kind, at } = this.get(id);
    if (typeof body.pgn !== 'string' || typeof body.csv !== 'string') throw new HttpError(400, 'BAD_INPUT');
    fs.mkdirSync(this.filesDir, { recursive: true });
    const name = path.join(this.filesDir, `${kind === 'quiz' ? 'Wise Owl' : 'Night Flight'} ${sheetTime(at)}`);
    fs.writeFileSync(`${name}.pgn`, body.pgn);
    fs.writeFileSync(`${name}.csv`, body.csv);
    return `${name}.pgn`;
  }
}

export function registerAnswers(r: Router, store = new AnswerStore()): void {
  const id = (req: Req) => req.params.id;
  r.get('/api/answers', () => ({ sheets: store.list() }));
  // Excel separates cells with a semicolon where the decimal mark is a comma
  r.get('/api/answers/:id', (req) => ({ sheet: store.get(id(req)), sep: (1.5).toLocaleString().includes(',') ? ';' : ',' }));
  r.post('/api/answers/:id', (req) => {
    store.add(id(req), req.body ?? {});
    return { ok: true };
  });
  r.post('/api/answers/:id/files', (req) => ({ path: store.save(id(req), req.body ?? {}) }));
  r.del('/api/answers/:id', (req) => {
    store.remove(id(req));
    return { ok: true };
  });
}
