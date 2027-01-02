/** Pure tactics trainer logic: line positions, keyboard move input, move numbering, day streak, Storm bonus. */
import { F_CASTLE, Position, moveFrom, moveTo, squareName } from '../../core/chess.ts';
import { legalUci, positionAt, standardUci } from '../../core/puzzle.ts';
import type { Color, CompactPuzzle } from './api.ts';

/** Everything the solver needs from a puzzle (full or compact). */
export interface LinePuzzle {
  id: string;
  fen: string;
  moves: string[];
  pre: boolean;
  color: Color;
  rating: number;
}

export const sideToMove = (fen: string): Color => (fen.split(' ')[1] === 'b' ? 'black' : 'white');

/** Compact puzzle from fast modes -> solver puzzle (`pre`: opponent moves first). */
export function fromCompact(c: CompactPuzzle): LinePuzzle {
  return { id: c.id, fen: c.fen, moves: c.moves, pre: sideToMove(c.fen) !== c.color, color: c.color, rating: c.rating };
}

/** The solver's first ply in the line. */
export const firstSolverPly = (p: Pick<LinePuzzle, 'pre'>): number => (p.pre ? 1 : 0);

/** FEN after `ply` moves of the line. */
export function fenAt(p: Pick<LinePuzzle, 'fen' | 'moves'>, ply: number): string {
  return positionAt(p.fen, p.moves, ply).fen();
}

/** Move code for `uci` in `fen` (0 if illegal); also accepts castling as "king captures rook". */
export function moveCode(fen: string, uci: string): number {
  try {
    return legalUci(Position.fromFen(fen), uci);
  } catch {
    return 0;
  }
}

/** Position after a move (null if the move is illegal). */
export function playUci(fen: string, uci: string): { fen: string; move: number; san: string } | null {
  const pos = Position.fromFen(fen);
  const m = legalUci(pos, uci);
  if (!m) return null;
  const san = pos.san(m);
  pos.makeMove(m);
  return { fen: pos.fen(), move: m, san };
}

/** Board move (from, to, promotion) in standard UCI. */
export function boardUci(fen: string, from: number, to: number, promo: number): string | null {
  const pos = Position.fromFen(fen);
  const m = pos.findMove(from, to, promo);
  return m ? standardUci(m) : null;
}

/** Greek piece letters (Ρ king, Β queen, Π rook, Α bishop, Ι knight) -> English SAN letters. */
const GREEK_PIECES: Record<string, string> = { Ρ: 'K', Β: 'Q', Π: 'R', Α: 'B', Ι: 'N' };

/** Letters of a Greek or a Cyrillic keyboard by their place: a move is written without changing the language. */
const BY_PLACE = new Map<string, string>([...'αβψδεφγηχνκροфисвуапрчтлкйщ'].map((c, i) => [c, 'abcdefghxnkroabcdefghxnkrqo'[i]]));
export const byPlace = (t: string): string =>
  [...t]
    .map((c) => {
      const low = c.toLowerCase();
      const latin = BY_PLACE.get(low);
      return latin === undefined ? c : c === low ? latin : latin.toUpperCase();
    })
    .join('');

/** What a typed text plays: one move, or the moves it could mean when more pieces of the kind can go there. */
export type TypedMove = { uci: string; from: number; to: number; san: string } | { either: string[] };

/**
 * Reads a move written with the keyboard: SAN (Nf3, exd5, e8Q, O-O, 0-0, also with Greek piece letters, in small or
 * capital letters, or on a Greek / Cyrillic keyboard) or from-to squares (g1f3, e2-e4, e7e8q). null: no legal move.
 */
export function readTypedMove(fen: string, text: string): TypedMove | null {
  const raw = text.replace(/\s+/g, '').replace(/^\d+\.+/, '').replace(/[!?+#]+$/, '');
  if (!raw) return null;
  let pos: Position;
  try {
    pos = Position.fromFen(fen);
  } catch {
    return null;
  }
  const one = (m: number): TypedMove => ({ uci: standardUci(m), from: moveFrom(m), to: moveTo(m), san: pos.san(m) });
  const greek = GREEK_PIECES[raw[0]] ?? GREEK_PIECES[raw[0].toUpperCase()];
  for (const t of new Set([greek ? greek + byPlace(raw.slice(1)) : byPlace(raw), byPlace(raw)])) {
    const castle = /^[o0]-?[o0](-?[o0])?$/i.exec(t);
    if (castle) {
      const m = pos.parseSan(castle[1] ? 'O-O-O' : 'O-O');
      if (m) return one(m);
      continue;
    }
    const squares = /^([a-h][1-8])[-x:]?([a-h][1-8])=?([qrbn]?)$/i.exec(t);
    if (squares) {
      const m = legalUci(pos, (squares[1] + squares[2] + squares[3]).toLowerCase());
      if (m) return one(m);
    }
    // (as written; a small piece letter, after the pawn: "bxc3" is the b-pawn when it can take; with Caps Lock on)
    const low = t.toLowerCase();
    for (const v of new Set([t, t[0].toUpperCase() + t.slice(1), t[0] + low.slice(1), low, low[0].toUpperCase() + low.slice(1)])) {
      const m = pos.parseSan(v);
      if (!m) continue;
      const piece = /^([KQRBN])([a-h]?)([1-8]?)[-x:]?([a-h][1-8])$/.exec(v);
      if (!piece || m & F_CASTLE) return one(m);
      const same = pos.legalMoves().filter((x) => {
        const from = squareName(moveFrom(x));
        return !(x & F_CASTLE) && moveTo(x) === moveTo(m) && pos.san(x)[0] === piece[1] && (!piece[2] || from[0] === piece[2]) && (!piece[3] || from[1] === piece[3]);
      });
      return same.length > 1 ? { either: same.map((x) => pos.san(x)) } : one(m);
    }
  }
  return null;
}

/** The typed move in standard UCI, or null if it is illegal or could be more than one move. */
export function parseTypedMove(fen: string, text: string): string | null {
  const m = readTypedMove(fen, text);
  return m && 'uci' in m ? m.uci : null;
}

export interface MoveLabel {
  /** "9." for White, "9..." for Black's first move, empty for Black's subsequent moves */
  num: string;
  san: string;
}

/** Numbering of SAN moves from a position (FEN). */
export function moveLabels(fen: string, sans: readonly string[]): MoveLabel[] {
  const parts = fen.split(' ');
  let white = parts[1] !== 'b';
  let num = Number(parts[5]) || 1;
  return sans.map((san, i) => {
    const label: MoveLabel = { num: white ? `${num}.` : i === 0 ? `${num}…` : '', san };
    if (!white) num++;
    white = !white;
    return label;
  });
}

/** "8...O-O" or "9.Bxh7+": a single move with its move number. */
export function moveText(fen: string, san: string): string {
  const [l] = moveLabels(fen, [san]);
  return `${l.num}${l.san}`;
}

/** YYYY-MM-DD (local time), matching the server's `localDay`. */
export function localDay(ts: number): string {
  const d = new Date(ts);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/**
 * Consecutive days with puzzles up to today. If none have been solved today yet, the streak counts up to
 * yesterday (not "lost" before the day ends).
 */
export function dayStreak(days: Iterable<string>, now: number): number {
  const set = new Set(days);
  const d = new Date(now);
  d.setHours(12, 0, 0, 0);
  if (!set.has(localDay(d.getTime()))) d.setDate(d.getDate() - 1);
  let n = 0;
  while (set.has(localDay(d.getTime()))) {
    n++;
    d.setDate(d.getDate() - 1);
  }
  return n;
}

/**
 * Bonus seconds earned in Storm when the correct streak reaches `combo` (Lichess:
 * 5 -> 3s, 12 -> 5s, 20 -> 7s, 30 -> 10s, then 10s more every 10 correct).
 */
export function stormBonus(combo: number, levels: ReadonlyArray<readonly [number, number]>): number {
  if (!levels.length || combo <= 0) return 0;
  for (const [at, s] of levels) if (combo === at) return s;
  const [lastAt, lastS] = levels[levels.length - 1];
  return combo > lastAt && (combo - lastAt) % 10 === 0 ? lastS : 0;
}

/** Progress of the correct streak toward the next bonus (0..1) and how many seconds it awards. */
export function comboProgress(combo: number, levels: ReadonlyArray<readonly [number, number]>): { value: number; next: number; bonus: number } {
  if (!levels.length) return { value: 0, next: 0, bonus: 0 };
  let prev = 0;
  for (const [at, s] of levels) {
    if (combo < at) return { value: (combo - prev) / (at - prev), next: at, bonus: s };
    prev = at;
  }
  const [lastAt, lastS] = levels[levels.length - 1];
  const step = (combo - lastAt) % 10;
  return { value: step / 10, next: combo - step + 10, bonus: lastS };
}

/** «2:05» / «0:09». */
export function clock(ms: number): string {
  const s = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

/** Solve time for display: "12s" / "1:05". */
export function duration(ms: number, el: boolean): string {
  const s = Math.round(ms / 1000);
  if (s < 60) return el ? `${s} δευτ.` : `${s} s`;
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}
