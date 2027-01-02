/**
 * A quiz of Wise Owl that is ready before the lesson: questions one after the other, under a name (server/quizzes.ts keeps
 * it on this computer). In the room the host only asks for the next one.
 */
import type { Game } from './game.ts';
import { cleanQuestion, nextMove, QUIZ_TEXT_MAX, type QuizQuestion } from './quiz.ts';

export const SET_MAX = 100;
export const SET_NAME_MAX = 60;
/** (also the name of its file) */
export const SET_ID = /^[a-z0-9]{8,32}$/;
/** Seconds of a question that nobody chose a time for. */
export const SET_SECONDS = 30;

export interface QuizSet {
  id: string;
  name: string;
  /** when it was saved */
  at: number;
  questions: QuizQuestion[];
}

/** A line in the list of the prepared quizzes: how many questions, not which. */
export type QuizSetItem = Omit<QuizSet, 'questions'> & { questions: number };

/** A quiz from a file or from the window that writes it; `null` when something is missing or wrong. */
export function cleanSet(v: unknown): QuizSet | null {
  const o = (v ?? {}) as Record<string, unknown>;
  if (typeof o.id !== 'string' || !SET_ID.test(o.id) || typeof o.name !== 'string' || !Number.isFinite(o.at)) return null;
  const name = o.name.replace(/\s+/g, ' ').trim().slice(0, SET_NAME_MAX);
  if (!name || !Array.isArray(o.questions) || !o.questions.length || o.questions.length > SET_MAX) return null;
  const questions = o.questions.flatMap((q) => cleanQuestion(q) ?? []);
  return questions.length === o.questions.length ? { id: o.id, name, at: Number(o.at), questions } : null;
}

/**
 * An exercise of a PGN file or a database, as a question: a game that starts from a position of its own, with its first move
 * as the right answer. The comment before that move is the text of the question, unless it tells the answer.
 */
export function exerciseOf(game: Game, seconds = SET_SECONDS): QuizQuestion | null {
  const next = game.isStandardStart ? undefined : nextMove(game.root);
  if (!next) return null;
  const about = game.root.comment.replace(/\s+/g, ' ').trim();
  const text = about.length > QUIZ_TEXT_MAX || about.includes(next.san.replace(/[+#]$/, '')) ? '' : about;
  return cleanQuestion({ fen: game.startFen, text, options: [], right: [next.uci], seconds });
}

/** The questions that are asked one after the other in a room; `from`: the number that the first one got there. */
export interface QuizRun {
  from: number;
  list: QuizQuestion[];
}

/** Where a room is in its set, by the number of the question it is at; `null` when that question is not of the set. */
export function placeIn(run: QuizRun | null, n: number | undefined): { next?: QuizQuestion; total: number } | null {
  const i = run && n !== undefined ? n - run.from : -1;
  return run && i >= 0 && i < run.list.length ? { next: run.list[i + 1], total: run.from + run.list.length - 1 } : null;
}
