/** The quizzes that the user prepared (server/quizzes.ts) and the exercises that become questions. */
import type { QuizQuestion } from '../../core/quiz.ts';
import { SET_SECONDS, type QuizRun, type QuizSet, type QuizSetItem } from '../../core/quizSet.ts';
import { ApiError, api } from '../api.ts';
import { reportError, useApp } from '../store.ts';
import { tacticsApi } from '../tactics/api.ts';
import { fenAt, firstSolverPly, fromCompact } from '../tactics/logic.ts';
import { errorText } from '../tournament/texts.ts';

export const quizApi = {
  list: () => api.get<{ quizzes: QuizSetItem[] }>('/api/quizzes').then((r) => r.quizzes),
  get: (id: string) => api.get<QuizSet>(`/api/quizzes/${id}`),
  save: (id: string, set: Pick<QuizSet, 'name' | 'questions'>) => api.put<QuizSet>(`/api/quizzes/${id}`, set),
  remove: (id: string) => api.del(`/api/quizzes/${id}`),
  /** every exercise of a database: a game that starts from a position of its own */
  exercises: (dbId: string) => api.get<{ questions: QuizQuestion[]; more: boolean }>(`/api/db/${dbId}/exercises`),
};

/** An error of a prepared quiz, in words (deleted in another window, a file that cannot be read). */
export function quizError(e: unknown): void {
  if (e instanceof ApiError && /^[A-Z_]+$/.test(e.message)) useApp.getState().toast(errorText(e), 'error');
  else reportError(e);
}

/** Puzzles from Tactics, each one as a move to find. */
export async function tacticsQuestions(level: string, count: number, seconds = SET_SECONDS): Promise<QuizQuestion[]> {
  const set = await tacticsApi.race(level, count);
  const all = [...set.puzzles, ...set.spare].flatMap((p): QuizQuestion[] => {
    const lp = fromCompact(p);
    const ply = firstSolverPly(lp);
    const uci = lp.moves[ply];
    return uci ? [{ fen: fenAt(lp, ply), text: '', options: [], right: [uci], seconds }] : [];
  });
  return all.slice(0, count);
}

// The set that a room is going through, for when its window is loaded again in the middle of the lesson.
const RUN_KEY = 'kb.share.quiz';

export function keepRun(room: string, run: QuizRun | null): void {
  try {
    if (run) localStorage.setItem(RUN_KEY, JSON.stringify({ room, ...run }));
    else localStorage.removeItem(RUN_KEY);
  } catch {
    // no storage: only a reload loses the rest of the set
  }
}

export function keptRun(room: string): QuizRun | null {
  try {
    const r = JSON.parse(localStorage.getItem(RUN_KEY) ?? 'null') as (QuizRun & { room: string }) | null;
    return r?.room === room && Array.isArray(r.list) ? { from: r.from, list: r.list } : null;
  } catch {
    return null;
  }
}
