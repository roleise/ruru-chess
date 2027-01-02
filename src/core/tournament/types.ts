/**
 * Tournament core: types and small shared helpers.
 *
 * The state is plain JSON (no classes) with a version number, so it can be written to a file and sent over the
 * network as it is. Only what the organizer enters is stored; points, colours and standings are always computed
 * from the rounds and matches. All randomness comes from `seed`, so the same state always gives the same pairings.
 * The core returns codes only, never text for the user.
 */
export const TOURNAMENT_VERSION = 1;

/** rr: round-robin, swiss, ko: knockout, dko: double knockout */
export type Format = 'rr' | 'swiss' | 'ko' | 'dko';
export const FORMATS: readonly Format[] = ['rr', 'swiss', 'ko', 'dko'];

/** '+-', '-+' and '--' are forfeits: the game was not played. */
export type Result = '1-0' | '0-1' | '1/2' | '+-' | '-+' | '--';
export const RESULTS: readonly Result[] = ['1-0', '0-1', '1/2', '+-', '-+', '--'];

export interface TournamentBot {
  /** Preset bot id ('beginner'..'full', 'leela', 'maia-1500') or 'custom' */
  botId: string;
  /** Playing strength (Elo) for bot moves and default seeding */
  elo: number;
}

export interface Player {
  /** stable, 1..n in order of entry */
  id: number;
  name: string;
  rating?: number;
  /** present when this participant is an AI/engine bot */
  bot?: TournamentBot;
  /** pairing / seeding number, 1 = first */
  seedNo: number;
  /** first round the player can be paired in (1 = from the start) */
  joined: number;
  /** last round the player takes part in */
  withdrawn?: number;
}

export interface Game {
  white: number;
  black: number;
  result: Result | null;
  armageddon?: true;
  /** the result was set by the core (absence or withdrawal), not by the organizer */
  auto?: true;
}

/** pab: pairing-allocated bye (Swiss). absent: announced absence (Swiss). rest: round-robin rest with an odd number of players. */
export type ByeKind = 'pab' | 'absent' | 'rest';

export interface Bye {
  player: number;
  kind: ByeKind;
  points: number;
}

export interface Round {
  n: number;
  games: Game[];
  byes: Bye[];
  /** Swiss: the organizer allowed the colour limits to be broken in this round */
  relaxColors?: true;
}

/** A bracket slot: a player id, an explicit bye (no player will come), or null (waiting for a player). */
export type Slot = number | 'bye' | null;

export interface Match {
  /** 'W2-3': winners bracket, round 2, match 3. 'L4-1': losers bracket. 'GF', 'GF2': grand final and its reset. */
  id: string;
  /** time slot: matches with the same round can be played at the same time */
  round: number;
  a: Slot;
  b: Slot;
  /** 1 or 2 games, plus an Armageddon game when tied */
  games: Game[];
  winnerTo?: [string, 'a' | 'b'];
  loserTo?: [string, 'a' | 'b'];
}

export interface Absence {
  player: number;
  round: number;
  points: 0 | 0.5;
}

export interface Settings {
  /** number of rounds: chosen for Swiss, computed for the other formats */
  rounds: number;
  /** round-robin: two cycles, colours reversed in the second */
  double: boolean;
  /** Swiss: points for a pairing-allocated bye */
  pabPoints: 1 | 0.5;
  /** Swiss: points for each round missed by a late entry */
  latePoints: 0 | 0.5;
  /** knockout: games per match before an Armageddon game */
  gamesPerMatch: 1 | 2;
  /** Armageddon clock in seconds; a draw sends Black through */
  armageddon: { white: number; black: number };
  seeding: 'rating' | 'lot' | 'manual';
}

export interface TournamentState {
  v: typeof TOURNAMENT_VERSION;
  name: string;
  format: Format;
  /** uint32, the only source of randomness */
  seed: number;
  settings: Settings;
  players: Player[];
  /** rr: the whole schedule from the start. swiss: one per paired round. */
  rounds: Round[];
  /** ko, dko: the whole bracket from the start */
  matches: Match[];
  /** announced absences (rounds not played yet) */
  absences: Absence[];
  /**
   * rr: ended early by the organizer. The standings count the rounds up to this one (the last with a result the
   * organizer entered); the games left keep no result. Absent while the tournament goes on.
   */
  ended?: number;
}

/**
 * NO_LEGAL_PAIRING data: round and unpaired (players left out when the round itself has no pairing); with reason
 * 'finish', the round has a pairing with strict colours, but none that lets the remaining rounds be played, while
 * relaxed colours would.
 */
export type ErrCode =
  | 'BAD_INPUT'
  | 'BAD_STATE'
  | 'BAD_VERSION'
  | 'TOO_FEW_PLAYERS'
  | 'SWISS_TOO_MANY_ROUNDS'
  | 'NO_LEGAL_PAIRING'
  | 'RESULTS_MISSING'
  | 'FINISHED'
  | 'ROUND_PAIRED'
  | 'ROUND_HAS_RESULTS'
  | 'UNKNOWN_PLAYER'
  | 'UNKNOWN_GAME'
  | 'NOT_ALLOWED'
  | 'LOCKED';

/**
 * NEXT_ROUND_AT_RISK: the next round may need relaxed colours, or the remaining rounds may not all be playable.
 * COLOR_LIMIT_BROKEN: relaxed colours were needed.
 */
export type WarnCode = 'NEXT_ROUND_AT_RISK' | 'COLOR_LIMIT_BROKEN';

export type Outcome<T> =
  | { ok: true; value: T; warn: WarnCode[] }
  | { ok: false; code: ErrCode; data?: Record<string, number | string | number[]> };

export const ok = <T>(value: T, warn: WarnCode[] = []): Outcome<T> => ({ ok: true, value, warn });

export const fail = (code: ErrCode, data?: Record<string, number | string | number[]>): Outcome<never> =>
  data ? { ok: false, code, data } : { ok: false, code };

/** True when the game was played over the board (not a forfeit). */
export const isPlayed = (r: Result): boolean => r === '1-0' || r === '0-1' || r === '1/2';

/** Points of White (white = true) or Black for a result. */
export function gamePoints(r: Result, white: boolean): number {
  if (r === '1/2') return 0.5;
  if (r === '--') return 0;
  const whiteWins = r === '1-0' || r === '+-';
  return whiteWins === white ? 1 : 0;
}

/** The player will not be at the board in this round: announced absence, or after a withdrawal. */
export function isOut(state: TournamentState, player: number, round: number): boolean {
  const p = state.players.find((x) => x.id === player);
  if (p?.withdrawn !== undefined && round > p.withdrawn) return true;
  return state.absences.some((a) => a.player === player && a.round === round);
}

/**
 * Sets or clears an automatic forfeit on a game that has no result from the organizer.
 * Both players out: '--' when allowed (round-robin), otherwise the game waits for the organizer.
 */
export function autoForfeit(state: TournamentState, g: Game, round: number, allowDouble: boolean): void {
  if (g.result !== null && !g.auto) return;
  const w = isOut(state, g.white, round);
  const b = isOut(state, g.black, round);
  const r: Result | null = w && b ? (allowDouble ? '--' : null) : w ? '-+' : b ? '+-' : null;
  if (r) {
    g.result = r;
    g.auto = true;
  } else if (g.auto) {
    g.result = null;
    delete g.auto;
  }
}
