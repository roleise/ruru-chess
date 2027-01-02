/**
 * What the organizer can do next, worked out before anything is sent: how the next Swiss round pairs and what to offer
 * when it does not, fewer rounds after withdrawals and absences, ending early, and the result the standings wait for.
 * Codes and numbers only; the windows write the text.
 */
import { completedRounds } from './standings.ts';
import { nextRound, setRounds } from './state.ts';
import { canFinish } from './swiss.ts';
import type { ErrCode, TournamentState } from './types.ts';

/**
 * ok: strict colours pair the next round. finish: they pair it, but then the remaining rounds cannot all be played;
 * relaxed colours (the default offer) or `fewer` rounds, the most with which strict colours pair it (null: none).
 * relax: only relaxed colours pair it. end: nothing pairs it. `endAfter`: the round the tournament can end after
 * (null before round 1). error: the core refused for another reason (results missing, finished).
 */
export type PairChoice = { kind: 'finish'; fewer: number | null } | { kind: 'relax'; endAfter: number | null } | { kind: 'end'; endAfter: number | null };
export type PairPlan = { kind: 'ok' } | PairChoice | { kind: 'error'; code: ErrCode };

export function pairPlan(state: TournamentState): PairPlan {
  const strict = nextRound(state);
  if (strict.ok) return { kind: 'ok' };
  if (strict.code !== 'NO_LEGAL_PAIRING') return { kind: 'error', code: strict.code };
  const done = state.rounds.length;
  if (strict.data?.reason === 'finish') {
    for (let k = state.settings.rounds - 1; k > done; k--) {
      const fewer = setRounds(state, k);
      if (fewer.ok && nextRound(fewer.value).ok) return { kind: 'finish', fewer: k };
    }
    return { kind: 'finish', fewer: null };
  }
  const endAfter = done >= 1 ? done : null;
  return nextRound(state, { relaxColors: true }).ok ? { kind: 'relax', endAfter } : { kind: 'end', endAfter };
}

/**
 * After a withdrawal or an absence, when canFinish is not 'yes': the most rounds below the current number with which
 * every round can still be paired, or null.
 */
export function fewerRounds(state: TournamentState): number | null {
  for (let k = state.settings.rounds - 1; k >= Math.max(1, state.rounds.length); k--) {
    const s = setRounds(state, k);
    if (s.ok && canFinish(s.value) === 'yes') return k;
  }
  return null;
}

/**
 * Ending a Swiss tournament now: after the last paired round when it has every result, or after the one before it
 * when the last pairing has no result yet (that pairing is cancelled). null while a round is half played, before
 * round 1 is complete, or when the tournament already ends there.
 */
export function earlyEnd(state: TournamentState): { after: number; undo: boolean } | null {
  if (state.format !== 'swiss') return null;
  const n = state.rounds.length;
  const last = state.rounds[n - 1];
  if (!last) return null;
  if (last.games.every((g) => g.result !== null)) return n < state.settings.rounds ? { after: n, undo: false } : null;
  if (last.games.every((g) => g.result === null) && n >= 2) return { after: n - 1, undo: true };
  return null;
}

/** The first game the current standings wait for (round and board), or null when every paired round is complete. */
export function missingResult(state: TournamentState): { round: number; board: number } | null {
  const k = completedRounds(state);
  const board = state.rounds[k]?.games.findIndex((g) => g.result === null) ?? -1;
  return board < 0 ? null : { round: k + 1, board: board + 1 };
}
