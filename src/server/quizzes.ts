/**
 * The quizzes of Wise Owl that the user prepared (core/quizSet.ts), kept only on this computer: APP_DIR/quizzes/<id>.json.
 * Also the exercises of a database, for a quiz that is being written.
 */
import fs from 'node:fs';
import path from 'node:path';
import { decodeGame } from '../core/codec.ts';
import type { QuizQuestion } from '../core/quiz.ts';
import { SET_ID, cleanSet, exerciseOf, type QuizSet, type QuizSetItem } from '../core/quizSet.ts';
import type { Req, Router } from './http.ts';
import { HttpError, type Library } from './library.ts';
import { APP_DIR } from './paths.ts';
import { readSafe, writeSafe } from './tournaments.ts';

export class QuizStore {
  readonly dir: string;

  constructor(dir = path.join(APP_DIR, 'quizzes')) {
    this.dir = dir;
  }

  private file(id: unknown): string {
    if (typeof id !== 'string' || !SET_ID.test(id)) throw new HttpError(400, 'BAD_ID');
    return path.join(this.dir, `${id}.json`);
  }

  /** The one that was saved last comes first. */
  list(): QuizSetItem[] {
    if (!fs.existsSync(this.dir)) return [];
    const ids = new Set(fs.readdirSync(this.dir).flatMap((f) => /^(.+)\.json(\.bak)?$/.exec(f)?.[1] ?? []));
    const sets = [...ids].flatMap((id) => {
      const r = SET_ID.test(id) ? readSafe(this.file(id), cleanSet) : 'missing';
      return typeof r === 'string' ? [] : [r.value];
    });
    return sets.map((s) => ({ ...s, questions: s.questions.length })).sort((a, b) => b.at - a.at);
  }

  get(id: unknown): QuizSet {
    const r = readSafe(this.file(id), cleanSet);
    if (r === 'missing') throw new HttpError(404, 'NOT_FOUND');
    if (r === 'broken') throw new HttpError(409, 'BROKEN');
    return r.value;
  }

  /** The whole quiz, as its window has it. */
  save(id: unknown, body: { name?: unknown; questions?: unknown }): QuizSet {
    const file = this.file(id);
    const set = cleanSet({ id, name: body.name, questions: body.questions, at: Date.now() });
    if (!set) throw new HttpError(400, 'BAD_INPUT');
    const had = readSafe(file, cleanSet);
    fs.mkdirSync(this.dir, { recursive: true });
    writeSafe(file, set, typeof had === 'object' && !had.fromBak);
    return set;
  }

  remove(id: unknown): void {
    const file = this.file(id);
    for (const f of [file, `${file}.bak`]) fs.rmSync(f, { force: true });
  }
}

/** Enough for a whole book of exercises. */
export const EXERCISES_MAX = 1000;

/** The exercises of a database by their order in it; `more`: there are others after the first `max`. */
export async function databaseExercises(lib: Pick<Library, 'read'>, id: string, max = EXERCISES_MAX): Promise<{ questions: QuizQuestion[]; more: boolean }> {
  const questions: QuizQuestion[] = [];
  const last = lib.read(id).db.maxId();
  const PART = 20_000;
  // in small parts, so that every window keeps getting its answers in between; the database is asked for again in each one
  // (an import in the meantime opens it anew)
  for (let from = 1; from <= last && questions.length <= max; from += PART) {
    const ids = lib.read(id).db.ownStarts(from, from + PART - 1);
    for (let i = 0; i < ids.length && questions.length <= max; i += 50) {
      const { db } = lib.read(id);
      for (const gid of ids.slice(i, i + 50)) {
        const g = db.getGame(gid);
        const q = g?.fen ? exerciseOf(decodeGame(g.tokens, g.comments, g.fen)) : null;
        if (q) questions.push(q);
      }
      await new Promise((next) => setImmediate(next));
    }
    await new Promise((next) => setImmediate(next));
  }
  return { questions: questions.slice(0, max), more: questions.length > max };
}

export function registerQuizzes(r: Router, lib: Pick<Library, 'read'>, store = new QuizStore()): void {
  const id = (req: Req) => req.params.id;
  r.get('/api/quizzes', () => ({ quizzes: store.list() }));
  r.get('/api/quizzes/:id', (req) => store.get(id(req)));
  r.put('/api/quizzes/:id', (req) => store.save(id(req), req.body ?? {}));
  r.del('/api/quizzes/:id', (req) => {
    store.remove(id(req));
    return { ok: true };
  });
  r.get('/api/db/:id/exercises', (req) => databaseExercises(lib, id(req)));
}
