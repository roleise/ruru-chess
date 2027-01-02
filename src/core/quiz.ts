/**
 * Wise Owl («Σοφή κουκουβάγια»): in a shared analysis, the host asks everyone about a position. There are answers to pick
 * from, or a move to find on one's own board. The relay keeps the right answer, what each player answered and the clock.
 * The host sees each answer as it comes, with the line that was on the board of who gave it; the others see the right answer
 * when the host shows it, and never who answered what. A right answer earns feathers: the sooner, the more. Each player can
 * also write what they thought, before or after the answer: only the host who asked reads it.
 */
import { NULL_MOVE, Position } from './chess.ts';
import { cleanLine, cleanNote, unnumbered, type SheetQuestion } from './answers.ts';
import type { GameNode } from './game.ts';
import { qualityNag } from './nag.ts';
import { legalUci } from './puzzle.ts';
import type { Pid } from './share.ts';

/** Seconds to choose from (0: no limit). */
export const QUIZ_TIMES = [15, 30, 60, 120, 0];
export const QUIZ_OPTIONS = 4;
export const QUIZ_TEXT_MAX = 160;
export const QUIZ_OPTION_MAX = 60;
/** Feathers of a right answer: from half of them (at the end of the time) to all (at once). */
export const FEATHERS = 10;
/** An answer on its way when the time ends still counts. */
const LATE_MS = 400;

export interface QuizQuestion {
  fen: string;
  /** '': which move is best */
  text: string;
  /** answers to pick from; none: everyone finds a move */
  options: string[];
  /** right answers: numbers of options ("0", "1", …) or moves (UCI) */
  right: string[];
  seconds: number;
}

export interface QuizAnswer {
  a: string;
  ms: number;
  /** moves tried on one's own board, from the position; for a move question the first one is the answer */
  line?: string[];
}

/** A question on the relay, with everything the players must not see yet. */
export interface Quiz {
  /** 1 for the first question, 2 for the next one, … */
  n: number;
  q: QuizQuestion;
  phase: 'open' | 'closed' | 'shown' | 'over';
  started: number;
  /** when the first question was asked */
  since: number;
  /** who asked it: the notes are for them, also when somebody else becomes the host */
  by?: Pid;
  answers: Record<Pid, QuizAnswer>;
  /** what each player thought, in their words; '' when they erased it */
  notes?: Record<Pid, string>;
  /** feathers from the questions whose answer was shown */
  scores: Record<Pid, number>;
}

/** What someone in the room sees. */
export interface QuizView {
  n: number;
  since: number;
  phase: Quiz['phase'];
  fen: string;
  text: string;
  options: string[];
  seconds: number;
  /** time that was left when it was sent (ms) */
  left: number;
  answered: Pid[];
  mine?: string;
  /** what they wrote themselves */
  note?: string;
  scores: Record<Pid, number>;
  // only after the answer was shown
  right?: string[];
  /** how many gave each answer */
  counts?: Record<string, number>;
  /** feathers of this question */
  won?: Record<Pid, number>;
  /** who answered what: only for the host, who has it (and `right`) from the start */
  who?: Record<Pid, QuizAnswer>;
  /** what everyone thought: only for the host who asked */
  notes?: Record<Pid, string>;
}

const clean = (v: unknown, max: number): string => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, max) : '');

/** A question from the network, or `null` when something is missing or wrong. */
export function cleanQuestion(v: unknown): QuizQuestion | null {
  const o = (v ?? {}) as Record<string, unknown>;
  if (typeof o.fen !== 'string' || o.fen.length > 120 || !Array.isArray(o.options) || !Array.isArray(o.right)) return null;
  let pos: Position;
  try {
    pos = Position.fromFen(o.fen);
  } catch {
    return null;
  }
  const options = o.options.map((x) => clean(x, QUIZ_OPTION_MAX));
  if (options.length === 1 || options.length > QUIZ_OPTIONS || options.some((x) => !x)) return null;
  const known = (x: unknown): x is string => typeof x === 'string' && (options.length ? /^\d$/.test(x) && Number(x) < options.length : legalUci(pos, x) !== 0);
  if (!o.right.length || o.right.length > 20 || !o.right.every(known)) return null;
  const seconds = Number(o.seconds);
  if (!Number.isInteger(seconds) || seconds < 0 || seconds > 600) return null;
  return { fen: pos.fen(), text: clean(o.text, QUIZ_TEXT_MAX), options, right: [...new Set(o.right)], seconds };
}

/** The next move of a game, as the right answer in the position of `node`; none when it was marked as a mistake (? ?? ?!). */
export function nextMove(node: GameNode): { uci: string; san: string } | undefined {
  const n = node.children[0];
  if (!n || n.move === NULL_MOVE || [2, 4, 6].includes(qualityNag(n.nags))) return undefined;
  return { uci: Position.fromFen(node.fen).moveToUci(n.move), san: n.san };
}

/** The move that an answer names; 0 when it is words. */
export function answerMove(fen: string, text: string): number {
  try {
    return Position.fromFen(fen).parseSan(unnumbered(text));
  } catch {
    return 0;
  }
}

/** A free place among the answers (-1: none), by chance: the right move goes there, or it would always be the first answer. */
export function freePlace(options: readonly string[]): number {
  const free = options.flatMap((o, i) => (o.trim() ? [] : [i]));
  return free.length ? free[Math.floor(Math.random() * free.length)] : -1;
}

/** A move as an answer to choose from: without the + or # that would give it away. */
export const answerSan = (san: string): string => san.trim().replace(/[+#]+$/, '');

/** The answers when a question goes to another position: the moves of the old one leave, words stay. `next`: the right move there. */
export function answersFor(from: string, options: readonly string[], right: readonly number[], next?: string): { options: string[]; right: number[] } {
  const out = options.map((o) => (answerMove(from, o) ? '' : o));
  const kept = right.filter((i) => out[i].trim());
  const place = next ? freePlace(out) : -1;
  if (!next || place < 0) return { options: out, right: kept };
  out[place] = answerSan(next);
  return { options: out, right: kept.length ? kept : [place] };
}

/** The next question (after the final standings: a new quiz from the start). */
export function askQuiz(prev: Quiz | null, q: QuizQuestion, now: number, by: Pid = 'h'): Quiz {
  const goesOn = prev && prev.phase !== 'over';
  return { n: goesOn ? prev.n + 1 : 1, q, phase: 'open', started: now, since: goesOn ? prev.since : now, by, answers: {}, scores: goesOn ? prev.scores : {} };
}

const leftOf = (z: Quiz, now: number): number => (z.q.seconds ? Math.max(0, z.q.seconds * 1000 - (now - z.started)) : 0);
const phaseOf = (z: Quiz, now: number): Quiz['phase'] => (z.phase === 'open' && z.q.seconds && now - z.started > z.q.seconds * 1000 ? 'closed' : z.phase);

/** Someone's answer, which is final; `null` when it does not count. The question closes when all the `players` have answered. */
export function answerQuiz(z: Quiz, pid: Pid, a: unknown, players: readonly Pid[], now: number, tried?: unknown): Quiz | null {
  if (z.phase !== 'open' || z.answers[pid] || typeof a !== 'string') return null;
  if (z.q.seconds && now - z.started > z.q.seconds * 1000 + LATE_MS) return null;
  if (z.q.options.length ? !z.q.options.some((_, i) => String(i) === a) : !legalUci(Position.fromFen(z.q.fen), a)) return null;
  const line = cleanLine(z.q.fen, tried);
  const kept = line.length && (z.q.options.length || line[0] === a);
  const answers = { ...z.answers, [pid]: { a, ms: now - z.started, ...(kept ? { line } : {}) } };
  return { ...z, answers, phase: players.every((p) => answers[p]) ? 'closed' : 'open' };
}

/** Someone's note about the question, also after the answer; `null` when nothing changes. */
export function noteQuiz(z: Quiz, pid: Pid, text: unknown): Quiz | null {
  if (z.phase === 'over' || typeof text !== 'string') return null;
  const note = cleanNote(text);
  return note === (z.notes?.[pid] ?? '') ? null : { ...z, notes: { ...z.notes, [pid]: note } };
}

function isRight(q: Pick<QuizQuestion, 'fen' | 'options' | 'right'>, a: string): boolean {
  if (q.right.includes(a)) return true;
  if (q.options.length) return false;
  // checkmate is always a right move
  const pos = Position.fromFen(q.fen);
  const m = legalUci(pos, a);
  if (!m) return false;
  pos.makeMove(m);
  return pos.isCheckmate();
}

function feathers(z: Quiz): Record<Pid, number> {
  const total = z.q.seconds * 1000;
  return Object.fromEntries(
    Object.entries(z.answers).map(([p, { a, ms }]) => [p, isRight(z.q, a) ? Math.round((FEATHERS / 2) * (1 + (total ? Math.max(0, 1 - ms / total) : 1))) : 0]),
  );
}

/** Shows the answer: the feathers of the question are added to the scores. */
export function showQuiz(z: Quiz): Quiz {
  if (z.phase === 'shown' || z.phase === 'over') return z;
  const scores = { ...z.scores };
  for (const [p, n] of Object.entries(feathers(z))) scores[p] = (scores[p] ?? 0) + n;
  return { ...z, phase: 'shown', scores };
}

export function quizView(z: Quiz, pid: Pid, host: Pid, now: number): QuizView {
  const { fen, text, options, seconds } = z.q;
  const phase = phaseOf(z, now);
  const view: QuizView = { n: z.n, since: z.since, phase, fen, text, options, seconds, left: phase === 'open' ? leftOf(z, now) : 0, answered: Object.keys(z.answers), mine: z.answers[pid]?.a, note: z.notes?.[pid], scores: z.scores };
  if (pid === host) Object.assign(view, { right: z.q.right, who: z.answers, ...(z.by === pid ? { notes: z.notes } : {}) });
  if (phase !== 'shown') return view;
  const counts: Record<string, number> = {};
  for (const { a } of Object.values(z.answers)) counts[a] = (counts[a] ?? 0) + 1;
  return {
    ...view,
    right: z.q.right,
    counts,
    won: feathers(z),
  };
}

/** The question for the host's answer sheet; `null` for the others, and until someone answers, writes or the answer is shown. */
export function quizSheetQuestion(v: QuizView): SheetQuestion | null {
  const { fen, text, options, right, who, notes, phase } = v;
  if (!who || !right || (phase === 'open' && !Object.keys(who).length && !notes)) return null;
  const q = { fen, text, options, right };
  const answers = Object.entries(who).map(([pid, { a, ms, line }]) => {
    const ok = isRight(q, a);
    return [pid, options.length ? { ok, ms, pick: Number(a), line: line ?? [] } : { ok, ms, line: line ?? [a] }];
  });
  return { ...q, answers: Object.fromEntries(answers), ...(notes ? { notes } : {}) };
}

/** Players from most to fewest feathers; the same place for the same number. */
export function standings(scores: Record<Pid, number>, players: readonly Pid[]): Array<{ pid: Pid; score: number; place: number }> {
  const rows = [...new Set([...players, ...Object.keys(scores)])].map((pid) => ({ pid, score: scores[pid] ?? 0 })).sort((a, b) => b.score - a.score);
  return rows.map((r) => ({ ...r, place: rows.findIndex((x) => x.score === r.score) + 1 }));
}
