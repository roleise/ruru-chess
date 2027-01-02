/**
 * Standings: points and tie-breaks for round-robin and Swiss, places for the knockouts.
 * Tie-break rules for rounds without a game are in src/core/tiebreak.ts.
 */
import { rankOrder, rankStandings, type TbRound, type Tiebreaks } from '../tiebreak.ts';
import { matchOutcome } from './knockout.ts';
import { gamePoints, isPlayed, type TournamentState } from './types.ts';

/**
 * Each player's rounds 1..upTo for the tie-breaks: games with a result, byes, rounds before a late entry
 * (Swiss late points) and rounds after a withdrawal (0). Games still waiting for a result are left out,
 * and so is the round-robin rest.
 */
export function roundEntries(state: TournamentState, upTo = state.rounds.length): Map<number, TbRound[]> {
  const out = new Map(state.players.map((p) => [p.id, [] as TbRound[]]));
  const late = state.format === 'swiss' ? state.settings.latePoints : 0;
  state.rounds.slice(0, upTo).forEach((round, i) => {
    const seen = new Set<number>();
    for (const g of round.games) {
      seen.add(g.white);
      seen.add(g.black);
      if (g.result === null) continue;
      const played = isPlayed(g.result);
      out.get(g.white)!.push({ opp: played ? String(g.black) : null, score: gamePoints(g.result, true) });
      out.get(g.black)!.push({ opp: played ? String(g.white) : null, score: gamePoints(g.result, false) });
    }
    for (const b of round.byes) {
      seen.add(b.player);
      if (b.kind !== 'rest') out.get(b.player)!.push({ opp: null, score: b.points });
    }
    for (const p of state.players) if (!seen.has(p.id)) out.get(p.id)!.push({ opp: null, score: i + 1 < p.joined ? late : 0 });
  });
  return out;
}

export interface Standing {
  player: number;
  /** shared by players still tied after every tie-break */
  rank: number;
  points: number;
  tb: Tiebreaks;
  /** direct encounter points, null when it did not apply */
  de: number | null;
}

/**
 * Rounds 1..k in which every game has a result (an automatic forfeit counts): the rounds the current standings
 * cover. A round-robin has every round from the start, and an announced absence or a withdrawal gives forfeits in
 * rounds not played yet; those rounds count only once their other games have results too.
 */
export function completedRounds(state: TournamentState): number {
  const k = state.rounds.findIndex((r) => r.games.some((g) => g.result === null));
  return k < 0 ? state.rounds.length : k;
}

/** Last round with a result the organizer entered (automatic forfeits do not count), 0 when there is none. */
export function lastEnteredRound(state: TournamentState): number {
  let last = 0;
  state.rounds.forEach((r, i) => r.games.some((g) => g.result !== null && !g.auto) && (last = i + 1));
  return last;
}

/**
 * The round the current standings are after: the complete rounds, or for a round-robin ended early the round it
 * ended after (a round with only some results then counts, and the games left were not played).
 */
export function standingsRound(state: TournamentState): number {
  return state.ended ?? completedRounds(state);
}

/**
 * Round-robin and Swiss standings after round `upTo` (default: every round; the current standings use
 * completedRounds). Empty for the knockouts, see placements.
 */
export function standings(state: TournamentState, upTo = state.rounds.length): Standing[] {
  if (state.format !== 'rr' && state.format !== 'swiss') return [];
  const entries = roundEntries(state, Math.max(0, Math.min(upTo, state.rounds.length)));
  const bySeed = [...state.players].sort((a, b) => a.seedNo - b.seedNo);
  return rankStandings(
    bySeed.map((p) => ({ name: String(p.id), rounds: entries.get(p.id)! })),
    rankOrder(state.format),
  ).map((x) => ({ player: Number(x.name), rank: x.rank, points: x.points, tb: x.tb, de: x.de }));
}

export interface Placement {
  player: number;
  /** players knocked out in the same round share the place; players still in share the top places */
  rank: number;
  /** time slot of the match that knocked the player out, null while still in (or the winner) */
  out: number | null;
}

/** Knockout and double knockout places (empty for the other formats). */
export function placements(state: TournamentState): Placement[] {
  if (state.format !== 'ko' && state.format !== 'dko') return [];
  const limit = state.format === 'dko' ? 2 : 1;
  const losses = new Map<number, number>();
  const out = new Map<number, number>();
  for (const m of state.matches) {
    const o = matchOutcome(m);
    if (typeof o.winner !== 'number' || typeof o.loser !== 'number') continue;
    const l = (losses.get(o.loser) ?? 0) + 1;
    losses.set(o.loser, l);
    if (l === limit) out.set(o.loser, m.round);
  }
  const when = (id: number) => out.get(id) ?? Infinity;
  const seedNo = new Map(state.players.map((p) => [p.id, p.seedNo]));
  return state.players
    .map((p) => ({ player: p.id, rank: 1 + state.players.filter((q) => when(q.id) > when(p.id)).length, out: out.get(p.id) ?? null }))
    .sort((a, b) => a.rank - b.rank || seedNo.get(a.player)! - seedNo.get(b.player)!);
}
