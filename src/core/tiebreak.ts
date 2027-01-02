/**
 * Tournament standings tie-breaks, computed from game results:
 * Buchholz (sum of opponents' scores), Buchholz Cut-1 (excluding the lowest),
 * Sonneborn-Berger (opponent score x result), wins and direct encounter.
 */
export interface TbPlayer {
  name: string;
  points: number;
  /** one entry per played game: opponent and points (1, ½, 0) */
  games: Array<{ opp: string; score: number }>;
}

export interface Tiebreaks {
  bh: number;
  bhc1: number;
  sb: number;
  wins: number;
}

export type TiebreakKey = keyof Tiebreaks;

/** Tie-break order: round-robin uses SB and wins; Swiss uses Buchholz Cut-1, Buchholz, SB. */
export function tiebreakOrder(roundRobin: boolean): TiebreakKey[] {
  return roundRobin ? ['sb', 'wins'] : ['bhc1', 'bh', 'sb'];
}

export function tiebreaks(players: TbPlayer[]): Map<string, Tiebreaks> {
  const pts = new Map(players.map((p) => [p.name, p.points]));
  const out = new Map<string, Tiebreaks>();
  for (const p of players) {
    const opp = p.games.map((g) => pts.get(g.opp) ?? 0);
    const bh = opp.reduce((a, x) => a + x, 0);
    out.set(p.name, {
      bh,
      bhc1: opp.length > 1 ? bh - Math.min(...opp) : bh,
      sb: p.games.reduce((a, g) => a + g.score * (pts.get(g.opp) ?? 0), 0),
      wins: p.games.filter((g) => g.score === 1).length,
    });
  }
  return out;
}

/**
 * One round of a player in a tournament run in the app. `opp` is null when no game was played
 * in that round: pairing-allocated bye, forfeit either way, absence, a round before a late entry,
 * a round after a withdrawal. A round-robin rest (odd number of players) is left out entirely:
 * every player gets it once, it gives no points and plays no part in the tie-breaks.
 *
 * Our own rules for rounds without a game (they are not claimed to follow any regulation):
 * - The player's own round without a game counts as a game against a virtual opponent whose score is
 *   the player's points before that round + (1 - the player's points in that round)
 *   + 0.5 for each later round of the player.
 * - When an opponent's score is used for Buchholz or Sonneborn-Berger, each of that opponent's rounds
 *   without a game counts as a draw (0.5) instead of the points actually given for it.
 * - Wins count only games won over the board.
 */
export interface TbRound {
  opp: string | null;
  score: number;
}

export interface TbEntry {
  name: string;
  /** in round order */
  rounds: TbRound[];
}

export function tiebreaksByRound(entries: TbEntry[]): Map<string, Tiebreaks> {
  const adjusted = new Map(entries.map((e) => [e.name, e.rounds.reduce((a, r) => a + (r.opp === null ? 0.5 : r.score), 0)]));
  const out = new Map<string, Tiebreaks>();
  for (const e of entries) {
    const opp: number[] = [];
    let before = 0;
    let sb = 0;
    let wins = 0;
    e.rounds.forEach((r, i) => {
      const s = r.opp === null ? before + (1 - r.score) + 0.5 * (e.rounds.length - 1 - i) : (adjusted.get(r.opp) ?? 0);
      opp.push(s);
      sb += r.score * s;
      if (r.opp !== null && r.score === 1) wins++;
      before += r.score;
    });
    const bh = opp.reduce((a, x) => a + x, 0);
    out.set(e.name, { bh, bhc1: opp.length > 1 ? bh - Math.min(...opp) : bh, sb, wins });
  }
  return out;
}

/** Tie-break keys for ranking: the computed ones plus direct encounter ('de'). */
export type RankKey = TiebreakKey | 'de';

/** Order for tournaments run in the app. Round-robin: SB, direct encounter, wins. Swiss: BH Cut-1, BH, SB, direct encounter. */
export function rankOrder(format: 'rr' | 'swiss'): RankKey[] {
  return format === 'rr' ? ['sb', 'de', 'wins'] : ['bhc1', 'bh', 'sb', 'de'];
}

export interface Ranked {
  name: string;
  points: number;
  tb: Tiebreaks;
  /** points scored against the others of the tied group, null when direct encounter did not apply */
  de: number | null;
  /** players still tied after every key share the rank */
  rank: number;
}

/**
 * Ranks by points, then by each key in turn. Direct encounter is computed inside each group that is still tied:
 * when every pair of the group played each other over the board, the points scored in those games count;
 * otherwise it separates nobody. Among players still tied the input order is kept.
 */
export function rankStandings(entries: TbEntry[], order: RankKey[]): Ranked[] {
  const tb = tiebreaksByRound(entries);
  const items = entries.map((e, i) => ({
    e,
    i,
    out: { name: e.name, points: e.rounds.reduce((a, r) => a + r.score, 0), tb: tb.get(e.name)!, de: null as number | null, rank: 0 },
  }));
  type Item = (typeof items)[number];
  const split = (list: Item[], val: (x: Item) => number): Item[][] => {
    const sorted = [...list].sort((a, b) => val(b) - val(a) || a.i - b.i);
    const groups: Item[][] = [];
    for (const x of sorted) {
      const last = groups[groups.length - 1];
      if (last && val(last[0]) === val(x)) last.push(x);
      else groups.push([x]);
    }
    return groups;
  };
  let groups = split(items, (x) => x.out.points);
  for (const k of order) {
    groups = groups.flatMap((g) => {
      if (g.length < 2) return [g];
      if (k === 'de') directEncounter(g.map((x) => x.e)).forEach((v, j) => (g[j].out.de = v));
      return split(g, (x) => (k === 'de' ? (x.out.de ?? 0) : x.out.tb[k]));
    });
  }
  const ranked: Ranked[] = [];
  for (const g of groups) for (const x of g) ranked.push({ ...x.out, rank: ranked.length - g.indexOf(x) + 1 });
  return ranked;
}

function directEncounter(group: TbEntry[]): (number | null)[] {
  const names = new Set(group.map((e) => e.name));
  const met = new Set<string>();
  const pts = group.map((e) => {
    let s = 0;
    for (const r of e.rounds) {
      if (r.opp === null || !names.has(r.opp)) continue;
      s += r.score;
      met.add(`${e.name}\n${r.opp}`);
    }
    return s;
  });
  const all = group.every((a) => group.every((b) => a === b || met.has(`${a.name}\n${b.name}`)));
  return all ? pts : pts.map(() => null);
}
