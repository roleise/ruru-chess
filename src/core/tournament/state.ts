/**
 * Tournament operations. Every function takes a state and returns a new one (the input is never changed),
 * or a code saying why not.
 */
import { maxSwissRounds } from './advisor.ts';
import { bergerTable } from './berger.ts';
import { buildDoubleKo } from './doubleKo.ts';
import { buildKnockout, resolveBracket } from './knockout.ts';
import { rng, shuffle } from './rng.ts';
import { lastEnteredRound } from './standings.ts';
import { pairSwiss } from './swiss.ts';
import {
  autoForfeit,
  fail,
  FORMATS,
  ok,
  RESULTS,
  TOURNAMENT_VERSION,
  type Format,
  type Outcome,
  type Player,
  type Result,
  type Settings,
  type TournamentBot,
  type TournamentState,
} from './types.ts';

export interface NewPlayer {
  name: string;
  rating?: number;
  bot?: TournamentBot;
}

export interface CreateInput {
  name: string;
  format: Format;
  /** uint32 from the caller (the core has no other randomness) */
  seed: number;
  players: NewPlayer[];
  settings?: Partial<Settings>;
}

/** A game: by round and board (round-robin, Swiss) or by match and game (knockouts), all 1-based except the match id. */
export type GameRef = { round: number; board: number } | { match: string; game: number };

/** Seed order (indices into players): by hand, by lot, or by rating with ties (and missing ratings) by lot. */
function seedOrder(players: readonly NewPlayer[], seeding: Settings['seeding'], seed: number): number[] {
  const idx = players.map((_, i) => i);
  if (seeding === 'manual') return idx;
  const lot = shuffle(idx, rng(seed, 'lot'));
  if (seeding === 'lot') return lot;
  const pos = new Map(lot.map((i, k) => [i, k]));
  const r = (i: number) => players[i].rating ?? -Infinity;
  return idx.sort((a, b) => r(b) - r(a) || pos.get(a)! - pos.get(b)!);
}

/** Round-robin: automatic forfeits for absences and withdrawals. */
function applyAutoRR(state: TournamentState): void {
  state.rounds.forEach((round, i) => round.games.forEach((g) => autoForfeit(state, g, i + 1, true)));
}

/** Builds the schedule (round-robin) or the bracket (knockouts) from the players' seed numbers. */
function build(state: TournamentState): void {
  const n = state.players.length;
  const bySeed = [...state.players].sort((a, b) => a.seedNo - b.seedNo).map((p) => p.id);
  if (state.format === 'rr') {
    state.rounds = bergerTable(n, state.settings.double).map((pairs, i) => {
      const round: TournamentState['rounds'][number] = { n: i + 1, games: [], byes: [] };
      for (const [w, b] of pairs) {
        if (w > n || b > n) round.byes.push({ player: bySeed[Math.min(w, b) - 1], kind: 'rest', points: 0 });
        else round.games.push({ white: bySeed[w - 1], black: bySeed[b - 1], result: null });
      }
      return round;
    });
    state.settings.rounds = state.rounds.length;
    applyAutoRR(state);
  } else if (state.format === 'ko' || state.format === 'dko') {
    state.matches = state.format === 'ko' ? buildKnockout(bySeed) : buildDoubleKo(bySeed);
    state.settings.rounds = Math.max(...state.matches.map((m) => m.round));
    resolveBracket(state);
  }
}

export function createTournament(input: CreateInput): Outcome<TournamentState> {
  const { format, seed, players } = input;
  if (!FORMATS.includes(format) || !Number.isInteger(seed) || seed < 0 || seed > 0xffffffff) return fail('BAD_INPUT');
  if (players.length < 2) return fail('TOO_FEW_PLAYERS');
  const s = input.settings ?? {};
  const settings: Settings = {
    rounds: 0,
    double: s.double ?? false,
    pabPoints: s.pabPoints ?? 1,
    latePoints: s.latePoints ?? 0,
    gamesPerMatch: s.gamesPerMatch ?? 1,
    armageddon: s.armageddon ?? { white: 300, black: 240 },
    seeding: s.seeding ?? (players.some((p) => p.rating !== undefined) ? 'rating' : 'lot'),
  };
  if (
    ![1, 0.5].includes(settings.pabPoints) ||
    ![0, 0.5].includes(settings.latePoints) ||
    ![1, 2].includes(settings.gamesPerMatch) ||
    !['rating', 'lot', 'manual'].includes(settings.seeding)
  ) {
    return fail('BAD_INPUT');
  }
  const n = players.length;
  if (format === 'swiss') {
    const max = maxSwissRounds(n);
    const rounds = s.rounds ?? Math.min(max, Math.ceil(Math.log2(n)) + 1);
    if (!Number.isInteger(rounds) || rounds < 1) return fail('BAD_INPUT');
    if (rounds > max) return fail('SWISS_TOO_MANY_ROUNDS', { max });
    settings.rounds = rounds;
  }
  const list: Player[] = players.map((p, i) => ({
    id: i + 1,
    name: p.name,
    ...(p.rating !== undefined ? { rating: p.rating } : {}),
    ...(p.bot ? { bot: { botId: p.bot.botId, elo: p.bot.elo } } : {}),
    seedNo: 0,
    joined: 1,
  }));
  seedOrder(players, settings.seeding, seed).forEach((i, k) => (list[i].seedNo = k + 1));
  const state: TournamentState = {
    v: TOURNAMENT_VERSION,
    name: input.name,
    format,
    seed,
    settings,
    players: list,
    rounds: [],
    matches: [],
    absences: [],
  };
  build(state);
  return ok(state);
}

/** Pairs the next Swiss round. relaxColors: the organizer allows the colour limits to be broken in this round. */
export function nextRound(state: TournamentState, opts: { relaxColors?: boolean } = {}): Outcome<TournamentState> {
  if (state.format !== 'swiss') return fail('NOT_ALLOWED');
  const done = state.rounds.length;
  if (done >= state.settings.rounds) return fail('FINISHED');
  // every paired round, not only the last: a result cleared in an earlier round holds the next pairing back too
  const gap = state.rounds.findIndex((r) => r.games.some((g) => g.result === null));
  if (gap >= 0) return fail('RESULTS_MISSING', { round: gap + 1 });
  const res = pairSwiss(state, opts.relaxColors === true);
  if (!res.ok) return res;
  const next = structuredClone(state);
  next.rounds.push(res.value);
  return ok(next, res.warn);
}

/** Cancels the last Swiss pairing, only while none of its games has a result. */
export function undoRound(state: TournamentState): Outcome<TournamentState> {
  if (state.format !== 'swiss' || !state.rounds.length) return fail('NOT_ALLOWED');
  const r = state.rounds.length;
  if (state.rounds[r - 1].games.some((g) => g.result !== null)) return fail('ROUND_HAS_RESULTS', { round: r });
  const next = structuredClone(state);
  next.rounds.pop();
  // a player added after this pairing joins the round that will be paired again
  for (const p of next.players) if (p.joined === r + 1) p.joined = r;
  return ok(next);
}

/**
 * Changes the number of Swiss rounds: from the rounds already paired up to maxSwissRounds for the number of players
 * (the same limit as at creation). Ending early is this with the rounds paired so far. Announced absences for rounds
 * that no longer exist are dropped.
 */
export function setRounds(state: TournamentState, rounds: number): Outcome<TournamentState> {
  if (state.format !== 'swiss') return fail('NOT_ALLOWED');
  const min = Math.max(1, state.rounds.length);
  const max = maxSwissRounds(state.players.length);
  if (!Number.isInteger(rounds) || rounds < min) return fail('BAD_INPUT', { min });
  if (rounds > max) return fail('SWISS_TOO_MANY_ROUNDS', { max });
  const next = structuredClone(state);
  next.settings.rounds = rounds;
  next.absences = next.absences.filter((a) => a.round <= rounds);
  return ok(next);
}

/** Knockouts: recompute the bracket; a change must not move players of a match that already has results. */
function settle(before: TournamentState, next: TournamentState): Outcome<TournamentState> {
  resolveBracket(next);
  const byId = new Map(next.matches.map((m) => [m.id, m]));
  for (const m of before.matches) {
    const now = byId.get(m.id)!;
    if ((now.a !== m.a || now.b !== m.b) && m.games.some((g) => g.result !== null && !g.auto)) return fail('LOCKED', { match: m.id });
  }
  return ok(next);
}

/** Sets, corrects or clears (null) a result. */
export function setResult(state: TournamentState, ref: GameRef, result: Result | null): Outcome<TournamentState> {
  if (result !== null && !RESULTS.includes(result)) return fail('BAD_INPUT');
  if (state.ended !== undefined) return fail('FINISHED');
  const ko = state.format === 'ko' || state.format === 'dko';
  if (('round' in ref) === ko) return fail('NOT_ALLOWED');
  const next = structuredClone(state);
  if ('round' in ref) {
    const g = next.rounds[ref.round - 1]?.games[ref.board - 1];
    if (!g) return fail('UNKNOWN_GAME');
    g.result = result;
    delete g.auto;
    if (next.format === 'rr') applyAutoRR(next);
    return ok(next);
  }
  const g = next.matches.find((m) => m.id === ref.match)?.games[ref.game - 1];
  if (!g) return fail('UNKNOWN_GAME');
  if (result === '--') return fail('NOT_ALLOWED');
  g.result = result;
  delete g.auto;
  return settle(state, next);
}

/** Last round in which the player has a result entered by the organizer (0 if none). */
function lastPlayed(state: TournamentState, id: number): number {
  let last = 0;
  const has = (gs: TournamentState['rounds'][number]['games']) => gs.some((g) => (g.white === id || g.black === id) && g.result !== null && !g.auto);
  state.rounds.forEach((r, i) => has(r.games) && (last = i + 1));
  for (const m of state.matches) if (has(m.games)) last = Math.max(last, m.round);
  return last;
}

/**
 * Withdrawal after `lastRound` (default: Swiss, the last paired round; otherwise the last round the player has a
 * result in). Round-robin and knockouts: the player's later games are lost by forfeit. null cancels a withdrawal.
 */
export function withdrawPlayer(state: TournamentState, player: number, lastRound?: number | null): Outcome<TournamentState> {
  if (state.ended !== undefined) return fail('FINISHED');
  const next = structuredClone(state);
  const p = next.players.find((x) => x.id === player);
  if (!p) return fail('UNKNOWN_PLAYER');
  if (lastRound === null) delete p.withdrawn;
  else {
    const last = lastRound ?? (state.format === 'swiss' ? state.rounds.length : lastPlayed(state, player));
    if (!Number.isInteger(last) || last < 0) return fail('BAD_INPUT');
    if (state.format === 'swiss' && last < state.rounds.length) return fail('ROUND_PAIRED', { round: last + 1 });
    p.withdrawn = last;
  }
  if (next.format === 'rr') applyAutoRR(next);
  if (next.format === 'ko' || next.format === 'dko') return settle(state, next);
  return ok(next);
}

/**
 * Announced absence for one round (null removes it). Swiss: a bye of kind 'absent' with 0 or 0.5 points, given when
 * that round is paired; the player keeps the right to a pairing-allocated bye. Round-robin and knockouts: the game
 * is lost by forfeit (points must be 0).
 */
export function setAbsent(state: TournamentState, player: number, round: number, points: 0 | 0.5 | null): Outcome<TournamentState> {
  const p = state.players.find((x) => x.id === player);
  if (!p) return fail('UNKNOWN_PLAYER');
  if ((points !== null && points !== 0 && points !== 0.5) || !Number.isInteger(round) || round < 1 || round > state.settings.rounds) {
    return fail('BAD_INPUT');
  }
  if (state.format !== 'swiss' && points === 0.5) return fail('NOT_ALLOWED');
  if (state.ended !== undefined) return fail('FINISHED');
  if (state.format === 'swiss') {
    if (round <= state.rounds.length) return fail('ROUND_PAIRED', { round });
    if (round < p.joined) return fail('BAD_INPUT');
  }
  const next = structuredClone(state);
  next.absences = next.absences.filter((a) => !(a.player === player && a.round === round));
  if (points !== null) next.absences.push({ player, round, points });
  next.absences.sort((a, b) => a.round - b.round || a.player - b.player);
  if (next.format === 'rr') applyAutoRR(next);
  if (next.format === 'ko' || next.format === 'dko') return settle(state, next);
  return ok(next);
}

const hasResults = (s: TournamentState) =>
  [...s.rounds.flatMap((r) => r.games), ...s.matches.flatMap((m) => m.games)].some((g) => g.result !== null && !g.auto);

/**
 * Late entry. Swiss: joins from the next round to be paired, with the next seed number. Round-robin and knockouts:
 * only before any result, and the schedule or bracket is built again.
 */
export function addLatePlayer(state: TournamentState, player: NewPlayer): Outcome<TournamentState> {
  if (state.format === 'swiss') {
    if (state.rounds.length >= state.settings.rounds) return fail('FINISHED');
    const next = structuredClone(state);
    next.players.push({
      id: Math.max(...next.players.map((p) => p.id)) + 1,
      name: player.name,
      ...(player.rating !== undefined ? { rating: player.rating } : {}),
      ...(player.bot ? { bot: { botId: player.bot.botId, elo: player.bot.elo } } : {}),
      seedNo: Math.max(...next.players.map((p) => p.seedNo)) + 1,
      joined: next.rounds.length + 1,
    });
    return ok(next);
  }
  if (state.ended !== undefined) return fail('FINISHED');
  if (hasResults(state)) return fail('NOT_ALLOWED');
  const old = [...state.players].sort((a, b) => a.id - b.id);
  const res = createTournament({
    name: state.name,
    format: state.format,
    seed: state.seed,
    players: [
      ...old.map((p) => ({
        name: p.name,
        ...(p.rating !== undefined ? { rating: p.rating } : {}),
        ...(p.bot ? { bot: p.bot } : {}),
      })),
      player,
    ],
    settings: state.settings,
  });
  if (!res.ok) return res;
  const next = res.value;
  old.forEach((p, i) => p.withdrawn !== undefined && (next.players[i].withdrawn = p.withdrawn));
  next.absences = structuredClone(state.absences);
  if (next.format === 'rr') applyAutoRR(next);
  else resolveBracket(next);
  return ok(next);
}

/**
 * Round-robin: ends the tournament now (on) or lets it go on again (off). It ends after the last round with a result
 * the organizer entered, also when that round has only some results; the games left keep no result and do not count.
 * While it is ended, results, absences, withdrawals and new players are refused (FINISHED).
 */
export function endRoundRobin(state: TournamentState, on: boolean): Outcome<TournamentState> {
  if (state.format !== 'rr') return fail('NOT_ALLOWED');
  const next = structuredClone(state);
  if (!on) {
    delete next.ended;
    return ok(next);
  }
  if (state.ended !== undefined || state.rounds.every((r) => r.games.every((g) => g.result !== null))) return fail('FINISHED');
  const last = lastEnteredRound(state);
  if (last === 0) return fail('RESULTS_MISSING', { round: 1 });
  next.ended = last;
  return ok(next);
}

/** Checks a state read from a file or received over the network: version and overall shape. */
export function parseTournament(x: unknown): Outcome<TournamentState> {
  if (!x || typeof x !== 'object') return fail('BAD_STATE');
  const s = x as Record<string, unknown>;
  if (s.v !== TOURNAMENT_VERSION) return fail('BAD_VERSION', { v: typeof s.v === 'number' ? s.v : -1 });
  const shapeOk =
    typeof s.name === 'string' &&
    FORMATS.includes(s.format as Format) &&
    typeof s.seed === 'number' &&
    !!s.settings &&
    typeof s.settings === 'object' &&
    Array.isArray(s.players) &&
    Array.isArray(s.rounds) &&
    Array.isArray(s.matches) &&
    Array.isArray(s.absences) &&
    (s.ended === undefined || (s.format === 'rr' && Number.isInteger(s.ended) && (s.ended as number) >= 1));
  return shapeOk ? ok(x as TournamentState) : fail('BAD_STATE');
}
