/**
 * Where a tournament stands, for the list of tournaments: the round being played (Swiss and round-robin: the first
 * round still missing a result; knockouts: the earliest time slot with a match not decided yet), or the end with the
 * players in first place (also a round-robin the organizer ended early). Codes and ids only; the windows write the text.
 */
import { matchOutcome } from './knockout.ts';
import { placements, standings, standingsRound } from './standings.ts';
import type { TournamentState } from './types.ts';

export type Progress = { kind: 'round'; round: number; of: number } | { kind: 'done'; first: number[] };

export function progress(state: TournamentState): Progress {
  const of = state.settings.rounds;
  if (state.format === 'swiss' || state.format === 'rr') {
    const k = standingsRound(state);
    if (state.ended !== undefined || (of > 0 && k >= of)) return { kind: 'done', first: standings(state, k).filter((s) => s.rank === 1).map((s) => s.player) };
    return { kind: 'round', round: Math.min(k + 1, Math.max(of, 1)), of };
  }
  const top = placements(state).filter((p) => p.rank === 1);
  if (top.length === 1) return { kind: 'done', first: [top[0].player] };
  const open = state.matches.filter((m) => matchOutcome(m).winner === null).map((m) => m.round);
  return { kind: 'round', round: open.length ? Math.min(...open) : of, of };
}
