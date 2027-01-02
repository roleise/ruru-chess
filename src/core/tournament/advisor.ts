/**
 * Format advisor: from the number of players, the clock and the time available, how long each format takes and
 * which one fits. Times are for the worst case (every game uses its whole clock, an Armageddon game in every
 * knockout round); `typical` is about 75% of that.
 */
import type { Format } from './types.ts';

/**
 * Most Swiss rounds that the pairing finished without NO_LEGAL_PAIRING in every simulated tournament
 * (random results, and results where the higher seed almost always wins). Index = number of players.
 * Measured with scripts/tournament-swiss-limit.mjs; above 40 players the value for 40 is used.
 */
const SWISS_LIMIT = [
  0, 0, 1, 2, 3, 4, 5, 6, 5, 7, 7, 9, 9, 11, 11, 13, 13, 15, 15, 17, 17, 19, 19, 20, 20, 20, 20, 20, 20, 20, 20, 20, 20, 20, 20, 20, 20, 20, 20,
  20, 20,
];

/** Most Swiss rounds allowed for n players (never undefined; above 40 players the value for 40). */
export function maxSwissRounds(n: number): number {
  if (n < 2) return 0;
  return SWISS_LIMIT[Math.min(n, SWISS_LIMIT.length - 1)];
}

export interface AdvisorInput {
  players: number;
  /** minutes per player and increment in seconds */
  clock: { minutes: number; increment: number };
  /** one or more sessions of the same length */
  sessions: { minutes: number; count: number };
  /** minutes between rounds, default 3 */
  changeover?: number;
  /** knockout games per match before Armageddon, default 1 */
  gamesPerMatch?: 1 | 2;
  /** Armageddon clock in seconds, default 300 / 240 */
  armageddon?: { white: number; black: number };
  /** Swiss rounds the organizer asks for */
  swissRounds?: number;
}

export interface Estimate {
  rounds: number;
  /** minutes per round, including the change of round (and Armageddon in the knockouts) */
  perRound: number;
  /** worst case */
  minutes: number;
  /** about 75% of the worst case */
  typical: number;
  fits: boolean;
}

export type AdviceCode = 'SWISS_TOO_MANY_ROUNDS' | 'FASTER_CLOCK';

export interface Advice {
  /** minutes for one regular round */
  roundMinutes: number;
  /** regular rounds that fit in one session */
  roundsPerSession: number;
  maxSwiss: number;
  rr: Estimate;
  rr2: Estimate;
  swiss: Estimate;
  ko: Estimate;
  dko: Estimate;
  recommended: { format: Format; rounds: number; double?: true } | null;
  codes: AdviceCode[];
}

/** One round: 2 x (minutes + 40 moves x increment) + change of round, rounded up to whole minutes. */
export function roundMinutes(clock: { minutes: number; increment: number }, changeover = 3): number {
  return Math.ceil(2 * (clock.minutes + (40 * clock.increment) / 60) + changeover - 1e-9);
}

export function advise(input: AdvisorInput): Advice {
  const n = input.players;
  const change = input.changeover ?? 3;
  const gpm = input.gamesPerMatch ?? 1;
  const arm = input.armageddon ?? { white: 300, black: 240 };
  const { minutes: session, count } = input.sessions;
  const round = roundMinutes(input.clock, change);
  const armMinutes = Math.ceil((arm.white + arm.black) / 60 + change - 1e-9);
  const K = Math.ceil(Math.log2(Math.max(2, n)));
  const capacity = (perRound: number) => Math.floor(session / perRound) * count;
  const estimate = (rounds: number, perRound: number, limit = Infinity): Estimate => ({
    rounds,
    perRound,
    minutes: rounds * perRound,
    typical: Math.round(0.75 * rounds * perRound),
    fits: rounds >= 1 && rounds <= capacity(perRound) && rounds <= limit,
  });
  const rrRounds = n % 2 ? n : n - 1;
  const maxSwiss = maxSwissRounds(n);
  const swissFit = Math.min(maxSwiss, capacity(round));
  const ko = gpm * round + armMinutes;
  const advice: Advice = {
    roundMinutes: round,
    roundsPerSession: Math.floor(session / round),
    maxSwiss,
    rr: estimate(rrRounds, round),
    rr2: estimate(2 * rrRounds, round),
    swiss: estimate(input.swissRounds ?? Math.max(1, swissFit), round, maxSwiss),
    ko: estimate(K, ko),
    dko: estimate(2 * K + 1, ko),
    recommended: null,
    codes: [],
  };
  if (input.swissRounds !== undefined && input.swissRounds > maxSwiss) advice.codes.push('SWISS_TOO_MANY_ROUNDS');
  if (advice.rr.fits) advice.recommended = { format: 'rr', rounds: rrRounds };
  else if (swissFit >= K + 1) advice.recommended = { format: 'swiss', rounds: swissFit };
  else if (advice.ko.fits) advice.recommended = { format: 'ko', rounds: K };
  else if (swissFit >= 1) advice.recommended = { format: 'swiss', rounds: swissFit };
  if (!advice.recommended || (advice.recommended.format === 'swiss' && swissFit < K + 1)) advice.codes.push('FASTER_CLOCK');
  return advice;
}
