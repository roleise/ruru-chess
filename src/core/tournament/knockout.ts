/**
 * Knockout brackets: seeding order, building the bracket, deciding matches and moving players on.
 * Used by both the knockout and the double knockout (doubleKo.ts builds the bracket, the rest is shared).
 */
import { rng } from './rng.ts';
import { autoForfeit, gamePoints, type Game, type Match, type Slot, type TournamentState } from './types.ts';

/** Smallest power of 2 that holds n players (at least 2). */
export function bracketSize(n: number): number {
  let s = 2;
  while (s < n) s *= 2;
  return s;
}

/** Seeds in slot order, so that 1 meets 16, 8 meets 9 and so on: [1, 16, 8, 9, 4, 13, ...] for 16. */
export function bracketOrder(size: number): number[] {
  let order = [1];
  while (order.length < size) {
    const sum = order.length * 2 + 1;
    order = order.flatMap((s) => [s, sum - s]);
  }
  return order;
}

/** First-round slots: player ids by seed (seeded[0] is seed 1); seeds above n are byes, so the top seeds get them. */
export function firstSlots(seeded: readonly number[]): Slot[] {
  return bracketOrder(bracketSize(seeded.length)).map((s) => (s <= seeded.length ? seeded[s - 1] : 'bye'));
}

export const side = (j: number): 'a' | 'b' => (j % 2 ? 'a' : 'b');

/** Single knockout bracket. `seeded`: player ids in seed order. */
export function buildKnockout(seeded: readonly number[]): Match[] {
  const slots = firstSlots(seeded);
  const S = slots.length;
  const K = Math.log2(S);
  const ms: Match[] = [];
  for (let k = 1; k <= K; k++) {
    for (let j = 1; j <= S >> k; j++) {
      ms.push({
        id: `W${k}-${j}`,
        round: k,
        a: k === 1 ? slots[2 * j - 2] : null,
        b: k === 1 ? slots[2 * j - 1] : null,
        games: [],
        ...(k < K ? { winnerTo: [`W${k + 1}-${Math.ceil(j / 2)}`, side(j)] as [string, 'a' | 'b'] } : {}),
      });
    }
  }
  return ms;
}

export interface MatchOutcome {
  winner: Slot;
  loser: Slot;
  /** the regular games are complete and tied, so an Armageddon game decides */
  armageddon: boolean;
}

function points(games: readonly Game[], player: number): number {
  return games.reduce((a, g) => a + (g.result === null ? 0 : g.white === player ? gamePoints(g.result, true) : gamePoints(g.result, false)), 0);
}

/** Winner and loser of a match, or nulls while undecided. A bye never loses to a player, and nobody is knocked out by a bye. */
export function matchOutcome(m: Match): MatchOutcome {
  const none: MatchOutcome = { winner: null, loser: null, armageddon: false };
  const { a, b } = m;
  if (a === null || b === null) return none;
  if (a === 'bye') return { winner: b, loser: 'bye', armageddon: false };
  if (b === 'bye') return { winner: a, loser: 'bye', armageddon: false };
  const regular = m.games.filter((g) => !g.armageddon);
  if (!regular.length || regular.some((g) => g.result === null)) return none;
  const pa = points(regular, a);
  const pb = points(regular, b);
  if (pa !== pb) return pa > pb ? { winner: a, loser: b, armageddon: false } : { winner: b, loser: a, armageddon: false };
  const arm = m.games.find((g) => g.armageddon);
  if (!arm || arm.result === null) return { ...none, armageddon: true };
  // a draw in the Armageddon game sends Black through
  const winner = arm.result === '1-0' || arm.result === '+-' ? arm.white : arm.black;
  return { winner, loser: winner === a ? b : a, armageddon: true };
}

/** Creates the games of a match whose two players are known, adds or drops the Armageddon game, applies automatic forfeits. */
function fillGames(state: TournamentState, m: Match, a: number, b: number): void {
  const gpm = state.settings.gamesPerMatch;
  let regular = m.games.filter((g) => !g.armageddon);
  if (regular.length !== gpm) {
    const aWhite = rng(state.seed, 'ko', m.id, a, b)() < 0.5;
    regular = Array.from({ length: gpm }, (_, i) => {
      const w = (i % 2 === 0) === aWhite;
      return { white: w ? a : b, black: w ? b : a, result: null };
    });
  }
  for (const g of regular) autoForfeit(state, g, m.round, false);
  const tied = regular.every((g) => g.result !== null) && points(regular, a) === points(regular, b);
  if (!tied) {
    m.games = regular;
    return;
  }
  let arm = m.games.find((g) => g.armageddon);
  if (!arm) {
    const aWhite = rng(state.seed, 'arm', m.id, a, b)() < 0.5;
    arm = { white: aWhite ? a : b, black: aWhite ? b : a, result: null, armageddon: true };
  }
  autoForfeit(state, arm, m.round, false);
  m.games = [...regular, arm];
}

/**
 * Recomputes every slot after the first round from the results, in bracket order (the matches array is
 * topologically ordered). A match whose players change loses its games. Mutates `state`.
 */
export function resolveBracket(state: TournamentState): void {
  const byId = new Map(state.matches.map((m) => [m.id, m]));
  const before = new Map(state.matches.map((m) => [m.id, [m.a, m.b]]));
  for (const m of state.matches) {
    if (m.id.startsWith('W1-')) continue;
    m.a = null;
    m.b = null;
  }
  for (const m of state.matches) {
    const [pa, pb] = before.get(m.id)!;
    if (m.a !== pa || m.b !== pb) m.games = [];
    if (typeof m.a === 'number' && typeof m.b === 'number') fillGames(state, m, m.a, m.b);
    else m.games = [];
    const o = matchOutcome(m);
    if (o.winner !== null && m.winnerTo) byId.get(m.winnerTo[0])![m.winnerTo[1]] = o.winner;
    if (o.loser !== null && m.loserTo) byId.get(m.loserTo[0])![m.loserTo[1]] = o.loser;
    if (m.id === 'GF' && o.winner !== null) {
      // the reset final is played only when the losers-bracket champion wins the first one
      const reset = byId.get('GF2')!;
      const needed = o.winner === m.b;
      reset.a = needed ? m.a : 'bye';
      reset.b = needed ? m.b : 'bye';
    }
  }
}
