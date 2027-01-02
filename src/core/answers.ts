/**
 * The answer sheet of a minigame: what everyone answered in a quiz (Wise Owl) or a race (Night Flight), with the moves each
 * one played. Only the host has it: their app keeps it on their computer (server/answers.ts), and the relay forgets the
 * answers with the room.
 */
import { Position } from './chess.ts';
import { Game, type GameNode } from './game.ts';
import { writeGame } from './pgn.ts';
import { legalUci, lineSan } from './puzzle.ts';
import type { Pid } from './share.ts';

/** Moves of a line that are sent and kept. */
export const LINE_MAX = 16;
/** Characters of what a player thought. */
export const NOTE_MAX = 500;
export const SHEET_ID = /^(quiz|race)-[a-z2-9]{8}-\d{1,15}$/;

export interface SheetAnswer {
  ok: boolean;
  /** quiz: from the question to the answer; race: from the start of the flight */
  ms: number;
  /** number of the option they picked; none: they found a move */
  pick?: number;
  /** moves (UCI) they played from the position; in a race the last one of a wrong answer is the mistake */
  line: string[];
}

export interface SheetQuestion {
  fen: string;
  /** '': which move is best */
  text: string;
  options: string[];
  /** right answers: numbers of options or moves (UCI) */
  right: string[];
  /** race: the whole solution from the position */
  solution?: string[];
  answers: Record<Pid, SheetAnswer>;
  /** quiz: what they thought, in their words, also without an answer; '' when they erased it */
  notes?: Record<Pid, string>;
}

export interface AnswerSheet {
  id: string;
  kind: 'quiz' | 'race';
  /** when it began */
  at: number;
  names: Record<Pid, string>;
  questions: SheetQuestion[];
}

export interface SheetListItem {
  id: string;
  kind: AnswerSheet['kind'];
  at: number;
  players: number;
  questions: number;
}

/** The legal moves at the start of `line`, up to `LINE_MAX`. */
export function cleanLine(fen: string, line: unknown): string[] {
  const out: string[] = [];
  if (!Array.isArray(line)) return out;
  const pos = Position.fromFen(fen);
  for (const uci of line.slice(0, LINE_MAX)) {
    const m = typeof uci === 'string' ? legalUci(pos, uci) : 0;
    if (!m) break;
    out.push(pos.moveToUci(m));
    pos.makeMove(m);
  }
  return out;
}

/** What a player wrote, on one line. */
export const cleanNote = (v: unknown): string => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, NOTE_MAX) : '');

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const texts = (v: unknown, max: number, count: number): string[] | null =>
  Array.isArray(v) && v.length <= count && v.every((x) => typeof x === 'string' && x.length <= max) ? (v as string[]) : null;

/** A question from a file or a request; `null` when it is not one. */
export function cleanSheetQuestion(v: unknown): SheetQuestion | null {
  if (!isObj(v) || typeof v.fen !== 'string' || v.fen.length > 120 || typeof v.text !== 'string' || !isObj(v.answers)) return null;
  const options = texts(v.options, 200, 10);
  const right = texts(v.right, 10, 40);
  const solution = v.solution === undefined ? undefined : texts(v.solution, 5, 40);
  if (!options || !right || solution === null) return null;
  const answers: Record<Pid, SheetAnswer> = {};
  try {
    for (const [pid, a] of Object.entries(v.answers).slice(0, 200)) {
      if (!isObj(a) || typeof a.ok !== 'boolean' || !Number.isFinite(a.ms)) return null;
      const pick = Number.isInteger(a.pick) && options[a.pick as number] !== undefined ? (a.pick as number) : undefined;
      answers[pid.slice(0, 40)] = { ok: a.ok, ms: Math.max(0, Math.round(a.ms as number)), ...(pick === undefined ? {} : { pick }), line: cleanLine(v.fen, a.line) };
    }
  } catch {
    return null; // the position does not read
  }
  const notes = isObj(v.notes) ? Object.fromEntries(Object.entries(v.notes).slice(0, 200).map(([p, t]) => [p.slice(0, 40), cleanNote(t)])) : null;
  return { fen: v.fen, text: v.text.slice(0, 400), options, right, ...(solution ? { solution } : {}), answers, ...(notes ? { notes } : {}) };
}

export function cleanSheet(v: unknown): AnswerSheet | null {
  if (!isObj(v) || typeof v.id !== 'string' || !SHEET_ID.test(v.id) || !Number.isFinite(v.at) || !isObj(v.names) || !Array.isArray(v.questions) || v.questions.length > 500) return null;
  const questions = v.questions.map(cleanSheetQuestion);
  if (questions.some((q) => !q)) return null;
  const names = Object.fromEntries(Object.entries(v.names).slice(0, 200).map(([p, n]) => [p.slice(0, 40), String(n).slice(0, 60)]));
  return { id: v.id, kind: v.id.startsWith('quiz') ? 'quiz' : 'race', at: v.at as number, names, questions: questions as SheetQuestion[] };
}

/** Everyone who answered or wrote something, from most to fewest right answers, then by name. */
export function sheetPlayers(s: AnswerSheet): Array<{ pid: Pid; name: string; right: number; answered: number }> {
  const pids = [...new Set(s.questions.flatMap((q) => [...Object.keys(q.answers), ...Object.keys(q.notes ?? {}).filter((p) => q.notes![p])]))];
  return pids
    .map((pid) => {
      const all = s.questions.flatMap((q) => q.answers[pid] ?? []);
      return { pid, name: s.names[pid] ?? pid, right: all.filter((a) => a.ok).length, answered: all.length };
    })
    .sort((a, b) => b.right - a.right || a.answered - b.answered || a.name.localeCompare(b.name));
}

/** The right moves of a question (UCI), also when they are options written as moves. */
export function rightMoves(q: SheetQuestion): string[] {
  if (q.solution) return q.solution.slice(0, 1);
  if (!q.options.length) return q.right;
  const pos = Position.fromFen(q.fen);
  return q.right.flatMap((a) => {
    const uci = optionMove(pos, q.options[Number(a)] ?? '');
    return uci ? [uci] : [];
  });
}

/** An answer that may be a move, without the number in front of it ("1. Nf3", "2...Nc6"). */
export const unnumbered = (text: string): string => text.trim().replace(/^\d+[\s.…]+/, '');

/** The move an option stands for, if it is written as one. */
export function optionMove(pos: Position, text: string): string | null {
  try {
    const m = pos.parseSan(unnumbered(text));
    return m ? pos.moveToUci(m) : null;
  } catch {
    return null;
  }
}

/** "8.1" */
export const seconds = (ms: number): string => (Math.round(ms / 100) / 10).toFixed(1);

/** Words of the exported files, in the language of the app. */
export interface SheetWords {
  title: string;
  question: (n: number) => string;
  right: string;
  wrong: string;
  player: string;
  /** "3 right of 5" */
  score: (right: number, of: number) => string;
}

const LETTERS = 'ABCDEFGHIJ';
const two = (n: number) => String(n).padStart(2, '0');

/** "2026-12-29 18.30": also fit for a file name. */
export function sheetTime(at: number): string {
  const d = new Date(at);
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}.${two(d.getMinutes())}`;
}

/**
 * One game for each question: the solution is the main line and every answer a variation, with who gave it, in how many
 * seconds and what they thought in a comment at its end. Answers without moves are written before the first move.
 */
export function sheetPgn(s: AnswerSheet, w: SheetWords): string {
  const players = sheetPlayers(s);
  return s.questions
    .map((q, i) => {
      const g = new Game(q.fen);
      const said = Object.values(q.answers);
      g.headers.Event = `${w.title} ${sheetTime(s.at)}`;
      g.headers.Date = sheetTime(s.at).slice(0, 10).replace(/-/g, '.');
      g.headers.Round = String(i + 1);
      g.headers.White = w.question(i + 1);
      g.headers.Black = w.score(said.filter((a) => a.ok).length, said.length);
      const add = (line: readonly string[]): GameNode => {
        let n = g.root;
        for (const uci of line) {
          const m = legalUci(n.position(), uci);
          if (!m) break;
          n = g.addMove(n, m);
        }
        return n;
      };
      for (const line of q.solution ? [q.solution] : rightMoves(q).map((m) => [m])) add(line);
      const note = (n: GameNode, text: string) => (n.comment = n.comment ? `${n.comment} · ${text}` : text);
      if (q.text) note(g.root, q.text);
      q.options.forEach((o, k) => note(g.root, `${LETTERS[k]}: ${o}${q.right.includes(String(k)) ? ` (${w.right})` : ''}`));
      for (const p of players) {
        const a = q.answers[p.pid];
        const thought = q.notes?.[p.pid] ? `: ${q.notes[p.pid]}` : '';
        if (!a) {
          if (thought) note(g.root, `${p.name}${thought}`);
          continue;
        }
        const pick = a.pick === undefined ? '' : `${LETTERS[a.pick]}, `;
        const end = add(a.line);
        note(end, `${p.name} (${pick}${a.ok ? w.right : w.wrong}, ${seconds(a.ms)} s)${thought}`);
        if (!a.ok && s.kind === 'race' && !end.isRoot && !end.nags.length) end.nags = [2];
      }
      return writeGame(g);
    })
    .join('\n');
}

/** What someone answered, as text: "B", "Nf5 exf5 Qxf5", "B Nf5". */
export function answerText(q: SheetQuestion, a: SheetAnswer): string {
  return [...(a.pick === undefined ? [] : [LETTERS[a.pick]]), ...lineSan(q.fen, a.line)].join(' ');
}

/** A table for a spreadsheet: a row for each player, a column for each question. `sep`: the separator Excel expects here. */
export function sheetCsv(s: AnswerSheet, w: SheetWords, sep: string): string {
  const cell = (v: string | number) => {
    // names come from other people: nothing may run as a formula
    const t = /^[=+\-@\t\r]/.test(String(v)) ? `'${v}` : String(v);
    return /["\r\n;,]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t;
  };
  const row = (cells: Array<string | number>) => cells.map(cell).join(sep);
  const rows = sheetPlayers(s).map((p) =>
    row([
      p.name,
      p.right,
      ...s.questions.map((q) => {
        const a = q.answers[p.pid];
        const answer = a ? `${a.ok ? '✓' : '✗'} ${answerText(q, a)} (${seconds(a.ms)} s)`.replace('  ', ' ') : '';
        return [answer, q.notes?.[p.pid]].filter(Boolean).join(': ');
      }),
    ]),
  );
  return `\uFEFF${[row([w.player, w.right, ...s.questions.map((_, i) => i + 1)]), ...rows].join('\r\n')}\r\n`;
}
