import { swissHistory, type Color } from '../../src/core/tournament/swiss.ts';
import { isPlayed, type Outcome, type Result, type TournamentState } from '../../src/core/tournament/types.ts';

/** Value of a successful outcome; throws with the code otherwise. */
export function must<T>(o: Outcome<T>): T {
  if (!o.ok) throw new Error(`${o.code} ${JSON.stringify(o.data ?? {})}`);
  return o.value;
}

export function deepFreeze<T>(x: T): T {
  if (x && typeof x === 'object' && !Object.isFrozen(x)) {
    Object.freeze(x);
    for (const v of Object.values(x)) deepFreeze(v);
  }
  return x;
}

export type Scenario = 'random' | 'top';

/** A result: random (40% White, 35% Black, 25% draw) or the higher seed almost always wins (90%, 5% draw, 5% upset). */
export function randomResult(rand: () => number, scenario: Scenario, whiteHigher: boolean): Result {
  const u = rand();
  if (scenario === 'top') return u < 0.9 ? (whiteHigher ? '1-0' : '0-1') : u < 0.95 ? '1/2' : whiteHigher ? '0-1' : '1-0';
  return u < 0.4 ? '1-0' : u < 0.75 ? '0-1' : '1/2';
}

/** Fills every game of the last round in place (test states only). */
export function playLastRound(state: TournamentState, rand: () => number, scenario: Scenario): void {
  const seedNo = new Map(state.players.map((p) => [p.id, p.seedNo]));
  for (const g of state.rounds[state.rounds.length - 1].games) {
    g.result = randomResult(rand, scenario, seedNo.get(g.white)! < seedNo.get(g.black)!);
  }
}

/**
 * Checks every absolute Swiss rule over all rounds. Returns a description of the first violation, or null.
 * Rounds with relaxColors are allowed to break the colour limits.
 */
export function swissViolation(state: TournamentState): string | null {
  const met = new Set<string>();
  const colors = new Map<number, Color[]>(state.players.map((p) => [p.id, []]));
  const pab = new Set<number>();
  const forfeitWin = new Set<number>();
  for (const [ri, round] of state.rounds.entries()) {
    const r = ri + 1;
    const seen = new Set<number>();
    const add = (id: number) => {
      if (seen.has(id)) throw new Error(`round ${r}: player ${id} twice`);
      seen.add(id);
    };
    for (const g of round.games) {
      add(g.white);
      add(g.black);
      const key = `${Math.min(g.white, g.black)}-${Math.max(g.white, g.black)}`;
      if (met.has(key)) return `round ${r}: ${key} met before`;
      if (g.result && isPlayed(g.result)) {
        met.add(key);
        colors.get(g.white)!.push('w');
        colors.get(g.black)!.push('b');
      }
      if (g.result === '+-') forfeitWin.add(g.white);
      if (g.result === '-+') forfeitWin.add(g.black);
    }
    for (const y of round.byes) {
      add(y.player);
      if (y.kind !== 'pab') continue;
      if (pab.has(y.player)) return `round ${r}: second pab for ${y.player}`;
      if (forfeitWin.has(y.player)) return `round ${r}: pab after a forfeit win for ${y.player}`;
      pab.add(y.player);
    }
    for (const p of state.players) {
      const active = p.joined <= r && (p.withdrawn === undefined || r <= p.withdrawn);
      if (active !== seen.has(p.id)) return `round ${r}: player ${p.id} ${active ? 'missing' : 'should not be there'}`;
    }
    if (state.rounds.slice(0, r).some((x) => x.relaxColors)) continue;
    for (const [id, cs] of colors) {
      const n = cs.length;
      if (n >= 3 && cs[n - 1] === cs[n - 2] && cs[n - 2] === cs[n - 3]) return `round ${r}: player ${id} three ${cs[n - 1]} in a row`;
      const d = cs.reduce((a, c) => a + (c === 'w' ? 1 : -1), 0);
      if (Math.abs(d) > 2) return `round ${r}: player ${id} colour difference ${d}`;
    }
  }
  // the history used by the pairing must agree
  swissHistory(state);
  return null;
}
