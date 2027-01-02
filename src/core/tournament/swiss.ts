/**
 * Swiss pairing for one round. Our own algorithm, close in spirit to the Dutch system but not certified by anyone.
 *
 * Absolute rules, never broken:
 * - two players meet at most once over the board (a forfeit is not a game, so they may meet again);
 * - at most one pairing-allocated bye per player, and none after a forfeit win (an announced absence keeps the right);
 * - nobody gets the same colour three times in a row, and the colour difference (whites - blacks) never moves
 *   beyond +2 or -2. Only these colour limits can be lifted, by the organizer, for one round (stored in the round).
 * Preferences, in this order: same score, colour preferences, top half against bottom half of the score group;
 * the bye goes to the lowest-ranked player who may have it.
 *
 * Before searching, an exact matching test (Edmonds) says whether any legal pairing exists; if not the answer is
 * NO_LEGAL_PAIRING with the players left out. During the search every step keeps a perfect matching possible for
 * the players left, so the search never gets stuck. Colours and opponents of a round are known before its results,
 * so the search looks ahead and prefers, in this order, a pairing that
 *   1. pairs the next round with strict colours and still lets every round to the end be played (as canFinish),
 *   2. still lets every round to the end be played (the next round may need relaxed colours).
 * If its preferred pairings give neither, a direct search for a schedule to the end gives this round's pairing.
 * When no pairing of this round keeps the end possible: with strict colours, if relaxed colours would keep it
 * possible, the answer is NO_LEGAL_PAIRING with reason 'finish' (the organizer may relax colours or play fewer
 * rounds); otherwise the end was already impossible and the search keeps its best legal pairing. Anything below 1
 * comes with the warning NEXT_ROUND_AT_RISK. A check that reaches its node limit counts as possible.
 */
import { isPerfect, maxMatching } from './matching.ts';
import { rng } from './rng.ts';
import { roundEntries } from './standings.ts';
import { fail, isPlayed, ok, type Bye, type Game, type Outcome, type Round, type TournamentState, type WarnCode } from './types.ts';

export type Color = 'w' | 'b';

export interface SwissPlayer {
  id: number;
  seedNo: number;
  points: number;
  /** opponents met over the board */
  opps: Set<number>;
  /** colours of the games played over the board, in order */
  colors: Color[];
  /** may still receive a pairing-allocated bye */
  pabOk: boolean;
}

const NODE_LIMIT = 3000;
/** Node limit of one check that the remaining rounds can be played. */
const FINISH_LIMIT = 20000;
/** Nodes for all those checks within one pairing. */
const FINISH_BUDGET = 60000;
/** Node limit of the first check of a pairing, which only looks for a quick proof that the end is impossible. */
const HOPE_LIMIT = 2000;

const diff = (colors: readonly Color[]) => colors.reduce((a, c) => a + (c === 'w' ? 1 : -1), 0);

/** Giving colour c keeps the player within the limits (no third same colour in a row, difference within +-2 unless it shrinks). */
export function colorAllowed(colors: readonly Color[], c: Color): boolean {
  const n = colors.length;
  if (n >= 2 && colors[n - 1] === c && colors[n - 2] === c) return false;
  const d = diff(colors);
  const d2 = d + (c === 'w' ? 1 : -1);
  return Math.abs(d2) <= 2 || Math.abs(d2) < Math.abs(d);
}

/** Preferred colour and its strength: 3 absolute, 2 strong (difference not 0), 1 mild (alternate), 0 none. */
export function colorPref(colors: readonly Color[]): { c: Color | null; s: number } {
  if (!colors.length) return { c: null, s: 0 };
  if (!colorAllowed(colors, 'w')) return { c: 'b', s: 3 };
  if (!colorAllowed(colors, 'b')) return { c: 'w', s: 3 };
  const d = diff(colors);
  if (d !== 0) return { c: d > 0 ? 'b' : 'w', s: 2 };
  return { c: colors[colors.length - 1] === 'w' ? 'b' : 'w', s: 1 };
}

/** Players who can be paired in round r: joined, not withdrawn, not announced absent. */
export function activePlayers(state: TournamentState, r: number): number[] {
  return state.players
    .filter((p) => p.joined <= r && (p.withdrawn === undefined || r <= p.withdrawn) && !state.absences.some((a) => a.player === p.id && a.round === r))
    .map((p) => p.id);
}

/** Every player's points, opponents, colours and bye right after the first `upTo` rounds. */
export function swissHistory(state: TournamentState, upTo = state.rounds.length): Map<number, SwissPlayer> {
  const entries = roundEntries(state, upTo);
  const h = new Map<number, SwissPlayer>();
  for (const p of state.players) {
    const points = entries.get(p.id)!.reduce((a, r) => a + r.score, 0);
    h.set(p.id, { id: p.id, seedNo: p.seedNo, points, opps: new Set(), colors: [], pabOk: true });
  }
  for (const round of state.rounds.slice(0, upTo)) {
    for (const g of round.games) {
      const w = h.get(g.white)!;
      const b = h.get(g.black)!;
      if (g.result !== null && isPlayed(g.result)) {
        w.opps.add(b.id);
        b.opps.add(w.id);
        w.colors.push('w');
        b.colors.push('b');
      } else if (g.result === '+-') w.pabOk = false;
      else if (g.result === '-+') b.pabOk = false;
    }
    for (const y of round.byes) if (y.kind === 'pab') h.get(y.player)!.pabOk = false;
  }
  return h;
}

const strictOk = (x: SwissPlayer, y: SwissPlayer) =>
  !x.opps.has(y.id) &&
  ((colorAllowed(x.colors, 'w') && colorAllowed(y.colors, 'b')) || (colorAllowed(x.colors, 'b') && colorAllowed(y.colors, 'w')));

function lastDifferent(a: readonly Color[], b: readonly Color[]): Color | null {
  for (let i = 1; i <= Math.min(a.length, b.length); i++) {
    if (a[a.length - i] !== b[b.length - i]) return a[a.length - i];
  }
  return null;
}

/** Colours for a pair, hi ranked above lo. Returns [white, black]. */
function allocate(hi: SwissPlayer, lo: SwissPlayer, initial: Color): [SwissPlayer, SwissPlayer] {
  const broken = (w: SwissPlayer, b: SwissPlayer) => (colorAllowed(w.colors, 'w') ? 0 : 1) + (colorAllowed(b.colors, 'b') ? 0 : 1);
  const hiW = broken(hi, lo);
  const loW = broken(lo, hi);
  if (hiW !== loW) return hiW < loW ? [hi, lo] : [lo, hi];
  const ph = colorPref(hi.colors);
  const pl = colorPref(lo.colors);
  let hiWhite: boolean;
  if (ph.c && pl.c && ph.c !== pl.c) hiWhite = ph.c === 'w';
  else if (ph.c && pl.c) {
    if (ph.s !== pl.s) hiWhite = ph.s > pl.s ? ph.c === 'w' : pl.c !== 'w';
    else {
      // alternate from the most recent game in which they had different colours, else the higher-ranked gets it
      const d = lastDifferent(hi.colors, lo.colors);
      hiWhite = d ? d === 'b' : ph.c === 'w';
    }
  } else if (ph.c) hiWhite = ph.c === 'w';
  else if (pl.c) hiWhite = pl.c !== 'w';
  else hiWhite = (hi.seedNo % 2 === 1) === (initial === 'w');
  return hiWhite ? [hi, lo] : [lo, hi];
}

function buildAdj(players: SwissPlayer[], bye: boolean, edge: (x: SwissPlayer, y: SwissPlayer) => boolean): boolean[][] {
  const m = players.length;
  const V = bye ? m + 1 : m;
  const adj = Array.from({ length: V }, () => new Array<boolean>(V).fill(false));
  for (let i = 0; i < m; i++) {
    for (let j = i + 1; j < m; j++) adj[i][j] = adj[j][i] = edge(players[i], players[j]);
    if (bye) adj[i][m] = adj[m][i] = players[i].pabOk;
  }
  return adj;
}

/** Removes x and y and repairs the perfect matching of the rest, or returns null if the rest cannot all be paired. */
function without(adj: boolean[][], alive: boolean[], mate: number[], x: number, y: number): { alive: boolean[]; mate: number[] } | null {
  const a2 = alive.slice();
  a2[x] = false;
  a2[y] = false;
  const m2 = mate.slice();
  const fx = m2[x];
  const fy = m2[y];
  m2[x] = -1;
  m2[y] = -1;
  if (fx === y) return { alive: a2, mate: m2 };
  m2[fx] = -1;
  m2[fy] = -1;
  const res = maxMatching(adj, a2, m2);
  return res[fx] !== -1 && res[fy] !== -1 ? { alive: a2, mate: res } : null;
}

/** yes: every remaining round can be played; no: impossible; unknown: the search reached its node limit. */
export type Finish = 'yes' | 'no' | 'unknown';

/**
 * Whether rounds `from` to the last can all be played with no rematch (colours ignored), with the players known to
 * take part in each round (joined, not withdrawn, not announced absent). Games already paired count as met unless
 * they were forfeited. With an odd number of players the bye is one more vertex; every pair, the bye's included, is
 * used at most once over all rounds, which also keeps one pairing-allocated bye per player (and none after a forfeit
 * win). `extra` and `extraPab`: a pairing being considered for the round before `from`. `first`: which pairs are allowed
 * in round `from` (player ids, null for the bye), for a pairing that must also keep its colour limits.
 * Exact search with a node limit; returns the answer, the nodes used and, when the answer is yes, the pairing found
 * for round `from` (player ids; the bye as null).
 */
function finishFrom(
  state: TournamentState,
  from: number,
  extra: ReadonlyArray<[number, number]>,
  extraPab: number | null,
  limit: number,
  first?: (a: number, b: number | null) => boolean,
): [Finish, number, Array<[number, number | null]>] {
  const R = state.settings.rounds;
  if (from > R) return ['yes', 0, []];
  const idx = new Map(state.players.map((p, i) => [p.id, i]));
  const B = state.players.length;
  const V = B + 1;
  const blocked = Array.from({ length: V }, () => new Array<boolean>(V).fill(false));
  const block = (a: number, b: number, on = true) => {
    blocked[a][b] = on;
    blocked[b][a] = on;
  };
  for (const round of state.rounds) {
    for (const g of round.games) {
      if (g.result === null || isPlayed(g.result)) block(idx.get(g.white)!, idx.get(g.black)!);
      else if (g.result === '+-') block(idx.get(g.white)!, B);
      else if (g.result === '-+') block(idx.get(g.black)!, B);
    }
    for (const y of round.byes) if (y.kind === 'pab') block(idx.get(y.player)!, B);
  }
  for (const [a, b] of extra) block(idx.get(a)!, idx.get(b)!);
  if (extraPab !== null) block(idx.get(extraPab)!, B);
  const rounds: number[][] = [];
  for (let r = from; r <= R; r++) {
    const vs = activePlayers(state, r).map((id) => idx.get(id)!);
    if (vs.length < 2) return ['no', 0, []];
    if (vs.length % 2) vs.push(B);
    rounds.push(vs);
  }

  /** The pairs still allowed in round k (and in round 0 only those `first` allows), in a buffer kept for round k. */
  const buffers: Array<[boolean[][], boolean[]]> = [];
  const roundGraph = (k: number): [boolean[][], boolean[]] => {
    const [adj, alive] = (buffers[k] ??= [Array.from({ length: V }, () => new Array<boolean>(V)), new Array<boolean>(V)]);
    for (let v = 0; v < V; v++) adj[v].fill(false);
    alive.fill(false);
    for (const v of rounds[k]) alive[v] = true;
    for (const v of rounds[k]) for (const u of rounds[k]) if (u !== v) adj[v][u] = !blocked[v][u];
    if (k === 0 && first) {
      const id = (v: number) => (v === B ? null : state.players[v].id);
      for (const v of rounds[0]) for (const u of rounds[0]) if (adj[v][u] && v !== B) adj[v][u] = adj[u][v] = first(id(v)!, id(u));
    }
    return [adj, alive];
  };
  const toIds = (pairs: Array<[number, number]>) =>
    pairs.map(([a, b]): [number, number | null] => {
      const [x, y] = b === B ? [a, b] : a === B ? [b, a] : [a, b];
      return [state.players[x].id, y === B ? null : state.players[y].id];
    });

  // fast path: every round takes any pairing of what is left; this settles most tournaments at once
  const greedy: Array<[number, number]> = [];
  for (let k = 0; k <= rounds.length; k++) {
    if (k === rounds.length) {
      const pairs = toIds(greedy.slice(0, rounds[0].length / 2));
      for (const [a, b] of greedy) block(a, b, false);
      return ['yes', 0, pairs];
    }
    const [adj, alive] = roundGraph(k);
    const mate = maxMatching(adj, alive);
    if (!isPerfect(mate, alive)) break;
    for (const v of rounds[k]) {
      if (mate[v] > v) {
        block(v, mate[v]);
        greedy.push([v, mate[v]]);
      }
    }
  }
  for (const [a, b] of greedy) block(a, b, false);
  // each round on its own must still have a pairing (cheap, and it settles most impossible cases at once)
  for (let k = 0; k < rounds.length; k++) {
    const [adj, alive] = roundGraph(k);
    if (!isPerfect(maxMatching(adj, alive), alive)) return ['no', 0, []];
  }

  let nodes = 0;
  let exhausted = false;
  const witness: Array<[number, number]> = [];
  // for each round k: how many rounds from k on each vertex plays, and with whom it could still be paired in them
  const need: number[][] = [];
  const together: boolean[][][] = [];
  for (let k = rounds.length - 1; k >= 0; k--) {
    const nk = need[k + 1]?.slice() ?? new Array<number>(V).fill(0);
    const tk = together[k + 1]?.map((row) => row.slice()) ?? Array.from({ length: V }, () => new Array<boolean>(V).fill(false));
    for (const v of rounds[k]) {
      nk[v]++;
      for (const u of rounds[k]) tk[v][u] = u !== v;
    }
    need[k] = nk;
    together[k] = tk;
  }
  /** Every vertex still has enough unused partners for the rounds it plays from round k on. */
  const enough = (k: number): boolean => {
    for (let v = 0; v < V; v++) {
      if (!need[k][v]) continue;
      let free = 0;
      for (let u = 0; u < V; u++) if (together[k][v][u] && !blocked[v][u]) free++;
      if (free < need[k][v]) return false;
    }
    return true;
  };
  const matchRound = (k: number, adj: boolean[][], alive: boolean[], mate: number[]): boolean => {
    if (++nodes > limit) {
      exhausted = true;
      return false;
    }
    // the vertex with the fewest partners left goes first, and tries the partners with the fewest partners first
    const deg = new Array<number>(V).fill(0);
    let x = -1;
    for (let v = 0; v < V; v++) {
      if (!alive[v]) continue;
      for (let u = 0; u < V; u++) if (alive[u] && adj[v][u]) deg[v]++;
      if (x < 0 || deg[v] < deg[x]) x = v;
    }
    if (x < 0) return solve(k + 1);
    const ys: number[] = [];
    for (let u = 0; u < V; u++) if (alive[u] && adj[x][u]) ys.push(u);
    ys.sort((a, b) => deg[a] - deg[b]);
    for (const y of ys) {
      const next = without(adj, alive, mate, x, y);
      if (!next) continue;
      block(x, y);
      if (k === 0) witness.push([x, y]);
      const done = matchRound(k, adj, next.alive, next.mate);
      if (done) return true;
      if (k === 0) witness.pop();
      block(x, y, false);
      if (exhausted) return false;
    }
    return false;
  };
  const solve = (k: number): boolean => {
    if (k === rounds.length) return true;
    if (exhausted || !enough(k)) return false;
    const [adj, alive] = roundGraph(k);
    const mate = maxMatching(adj, alive);
    return isPerfect(mate, alive) && matchRound(k, adj, alive, mate);
  };
  const found = solve(0);
  return [found ? 'yes' : exhausted ? 'unknown' : 'no', nodes, found ? toIds(witness) : []];
}

/**
 * Whether every remaining round of a Swiss tournament can still be played with no rematch (colours ignored), with
 * the players known to take part. For the organizer after a withdrawal or an absence: when the answer is not 'yes',
 * fewer rounds may be needed. Other formats always finish.
 */
export function canFinish(state: TournamentState, limit = FINISH_LIMIT): Finish {
  if (state.format !== 'swiss') return 'yes';
  return finishFrom(state, state.rounds.length + 1, [], null, limit)[0];
}

/** Pairs the next round of a Swiss tournament (earlier rounds must be complete; the caller checks that). */
export function pairSwiss(state: TournamentState, relaxColors = false): Outcome<Round> {
  const r = state.rounds.length + 1;
  const hist = swissHistory(state);
  const players = activePlayers(state, r)
    .map((id) => hist.get(id)!)
    .sort((a, b) => b.points - a.points || a.seedNo - b.seedNo);
  const m = players.length;
  if (m < 2) return fail('TOO_FEW_PLAYERS', { round: r });
  const odd = m % 2 === 1;
  const B = m;
  const adj = buildAdj(players, odd, relaxColors ? (x, y) => !x.opps.has(y.id) : strictOk);
  const all = new Array<boolean>(adj.length).fill(true);
  const start = maxMatching(adj, all);
  if (!isPerfect(start, all)) {
    return fail('NO_LEGAL_PAIRING', { round: r, unpaired: players.filter((_, i) => start[i] === -1).map((p) => p.id) });
  }

  const initial: Color = rng(state.seed, 'initial')() < 0.5 ? 'w' : 'b';
  const lastRound = r >= state.settings.rounds;
  // Whether some pairing of this round (colours relaxed) may still let every round to the end be played; asked only
  // once a pairing fails that check. If it is impossible, no pairing changes it and only the next round is looked at.
  let hope: Finish | null = lastRound ? 'no' : null;
  const hopeless = () => (hope ??= finishFrom(state, r, [], null, HOPE_LIMIT)[0]) === 'no';
  const nextIds = lastRound ? [] : activePlayers(state, r + 1);

  /** Whether round r + 1 would still have a legal pairing after this one (strict colours). */
  const nextOk = (pairs: Array<[number, number]>): boolean => {
    const after = new Map<number, SwissPlayer>();
    for (const id of nextIds) {
      const p = hist.get(id)!;
      after.set(id, { ...p, opps: new Set(p.opps), colors: [...p.colors] });
    }
    for (const [x, y] of pairs) {
      if (x === B) {
        const p = after.get(players[y].id);
        if (p) p.pabOk = false;
        continue;
      }
      const [w, b] = allocate(players[x], players[y], initial);
      const pw = after.get(w.id);
      const pb = after.get(b.id);
      pw?.opps.add(b.id);
      pb?.opps.add(w.id);
      pw?.colors.push('w');
      pb?.colors.push('b');
    }
    const list = [...after.values()];
    return isPerfect(maxMatching(buildAdj(list, list.length % 2 === 1, strictOk)));
  };

  const pref = players.map((p) => colorPref(p.colors));
  const conflict = (x: number, y: number) => (pref[x].c && pref[x].c === pref[y].c ? Math.min(pref[x].s, pref[y].s) : 0);

  /** Partners for x in order of preference. The bye vertex takes players from the bottom up. */
  const candidates = (x: number, alive: boolean[]): number[] => {
    if (x === B) {
      const c: number[] = [];
      for (let i = m - 1; i >= 0; i--) if (alive[i] && adj[B][i]) c.push(i);
      return c;
    }
    const px = players[x];
    const group: number[] = [];
    for (let i = 0; i < m; i++) if (alive[i] && players[i].points === px.points) group.push(i);
    const h = Math.floor(group.length / 2);
    const keyed: Array<{ i: number; k: number[] }> = [];
    for (let i = 0; i < m; i++) {
      if (i === x || !alive[i] || !adj[x][i]) continue;
      const j = group.indexOf(i);
      const pos = j < 0 ? i : j >= h ? j - h : group.length - h + (h - j);
      const relaxed = relaxColors && !strictOk(px, players[i]) ? 1 : 0;
      keyed.push({ i, k: [relaxed, px.points - players[i].points, conflict(x, i), pos] });
    }
    keyed.sort((a, b) => {
      for (let t = 0; t < a.k.length; t++) if (a.k[t] !== b.k[t]) return a.k[t] - b.k[t];
      return 0;
    });
    return keyed.map((c) => c.i);
  };

  /** Whether every round after this one can still be played (a check that reaches its limit counts as yes). */
  let budget = FINISH_BUDGET;
  const finishOk = (leaf: Array<[number, number]>): boolean => {
    const extra: Array<[number, number]> = [];
    let pab: number | null = null;
    for (const [x, y] of leaf) {
      if (x === B) pab = players[y].id;
      else extra.push([players[x].id, players[y].id]);
    }
    const [res, used] = finishFrom(state, r + 1, extra, pab, FINISH_LIMIT);
    budget -= used;
    return res !== 'no';
  };

  let nodes = 0;
  let first: Array<[number, number]> | null = null;
  let best: Array<[number, number]> | null = null;
  let finishFirst: Array<[number, number]> | null = null;
  let nextFirst: Array<[number, number]> | null = null;
  const pairs: Array<[number, number]> = [];
  const dfs = (alive: boolean[], mate: number[]): boolean => {
    if (++nodes > NODE_LIMIT + m || budget <= 0) return true;
    const x = odd && alive[B] ? B : alive.findIndex((a, i) => a && i < m);
    if (x < 0) {
      const leaf = pairs.map(([p, q]): [number, number] => [p, q]);
      first ??= leaf;
      if (lastRound) {
        best = leaf;
        return true;
      }
      const next = nextOk(leaf);
      if (hope === 'no') {
        if (next) best = leaf;
        return next;
      }
      if (!next && finishFirst) return false;
      const fin = finishOk(leaf);
      if (next && fin) {
        best = leaf;
        return true;
      }
      if (!fin && hopeless()) {
        if (next) best = leaf;
        return next;
      }
      if (fin) finishFirst ??= leaf;
      else if (next) nextFirst ??= leaf;
      return false;
    }
    for (const y of candidates(x, alive)) {
      const next = without(adj, alive, mate, x, y);
      if (!next) continue;
      pairs.push([x, y]);
      if (dfs(next.alive, next.mate)) return true;
      pairs.pop();
    }
    return false;
  };
  dfs(all, start);

  // No preferred pairing keeps the end possible: look for a schedule to the end directly, with this round's rules
  let chosen: Array<[number, number]> = best ?? finishFirst ?? nextFirst ?? first!;
  let safe = best !== null && hope !== 'no';
  if (!best && !finishFirst && !lastRound && !hopeless()) {
    const at = new Map(players.map((p, i) => [p.id, i]));
    const allowed = (a: number, b: number | null) => (b === null ? adj[B][at.get(a)!] : adj[at.get(a)!][at.get(b)!]);
    const [res, , found] = finishFrom(state, r, [], null, FINISH_LIMIT, allowed);
    if (res === 'yes') {
      chosen = found.map(([a, b]): [number, number] => {
        const i = at.get(a)!;
        if (b === null) return [B, i];
        const j = at.get(b)!;
        return i < j ? [i, j] : [j, i];
      });
      safe = nextOk(chosen);
    } else if (res === 'no' && !relaxColors) {
      return fail('NO_LEGAL_PAIRING', { round: r, unpaired: [], reason: 'finish' });
    }
  }
  const warn: WarnCode[] = [];
  if (!safe && !lastRound) warn.push('NEXT_ROUND_AT_RISK');

  const games: Array<Game & { key: number[] }> = [];
  const byes: Bye[] = [];
  for (const [x, y] of chosen) {
    if (x === B) {
      byes.push({ player: players[y].id, kind: 'pab', points: state.settings.pabPoints });
      continue;
    }
    const [w, b] = allocate(players[x], players[y], initial);
    if ((!colorAllowed(w.colors, 'w') || !colorAllowed(b.colors, 'b')) && !warn.includes('COLOR_LIMIT_BROKEN')) warn.push('COLOR_LIMIT_BROKEN');
    const px = players[x].points;
    const py = players[y].points;
    games.push({ white: w.id, black: b.id, result: null, key: [-Math.max(px, py), -(px + py), Math.min(x, y)] });
  }
  games.sort((a, b) => a.key[0] - b.key[0] || a.key[1] - b.key[1] || a.key[2] - b.key[2]);
  for (const a of state.absences) {
    const p = state.players.find((q) => q.id === a.player);
    if (a.round === r && p && p.joined <= r && (p.withdrawn === undefined || r <= p.withdrawn)) {
      byes.push({ player: a.player, kind: 'absent', points: a.points });
    }
  }
  return ok(
    { n: r, games: games.map(({ white, black, result }) => ({ white, black, result })), byes, ...(relaxColors ? { relaxColors: true as const } : {}) },
    warn,
  );
}
