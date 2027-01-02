/**
 * Pure non-destructive move-line navigation state for Database window -> Openings tab.
 * Keeps forward history intact when stepping back with Back / Start / ArrowLeft / Home,
 * advances through matching moves when re-entered, and truncates forward history only
 * when a diverging move is played.
 */

export interface OpeningStep {
  uci: string;
  san: string;
  fen: string;
  /** Packed 0x88 move integer for Board last-move highlight. */
  move?: number;
  hashHi?: number;
  hashLo?: number;
}

export type OpeningLine = OpeningStep[];

export interface OpeningState {
  line: OpeningLine;
  /** Current ply cursor in `[0, line.length]`: 0 = starting position, `k` = after `line[k - 1]`. */
  ply: number;
}

export const EMPTY_OPENING_STATE: OpeningState = { line: [], ply: 0 };

export function clampOpeningPly(ply: number, len: number): number {
  return Math.max(0, Math.min(len, ply));
}

export function stepOpeningPly(state: OpeningState, delta: number): OpeningState {
  const ply = clampOpeningPly(state.ply + delta, state.line.length);
  return ply === state.ply ? state : { line: state.line, ply };
}

export function jumpOpeningPly(state: OpeningState, target: number): OpeningState {
  const ply = clampOpeningPly(target, state.line.length);
  return ply === state.ply ? state : { line: state.line, ply };
}

export function pushOpeningMoves(state: OpeningState, added: OpeningLine): OpeningState {
  if (!added.length) return state;
  const ply = clampOpeningPly(state.ply, state.line.length);
  if (added.length === 1 && state.line[ply]?.uci === added[0].uci) {
    return { line: state.line, ply: ply + 1 };
  }
  const next = [...state.line.slice(0, ply), ...added];
  return { line: next, ply: next.length };
}
