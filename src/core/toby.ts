/** Toby's UCI scores represent human outcomes, not Stockfish centipawns. */
export const TOBY_ID = 'toby';
export const TOBY_STARTUP_MS = 60_000;
export const tobyDefaults = {
  'White Rating': 2000, 'Black Rating': 2000, 'Rating Source': 'FIDE',
  'Time Control': 'Classical', 'Display': 'Standard', 'Stockfish Threads': 1,
};
export const tobyPlatforms = ['windows', 'macos', 'linux'] as const;
export type TobyPlatform = typeof tobyPlatforms[number];

export interface TobyProfile {
  whiteRating: number;
  blackRating: number;
  timeControl: string;
  source: string;
}

export interface TobyPrediction extends TobyProfile {
  fen: string;
  /** Probabilities for the player to move, keyed by legal UCI move. */
  moves: Record<string, number>;
}

export interface OpeningEvaluation {
  fen: string;
  scores: Record<string, { type: 'cp' | 'mate'; value: number; depth: number }>;
}

/** A different default engine must never be labelled Stockfish. */
export function openingStockfish<T extends { id: string; name: string }>(engines: T[], defaultId?: string | null) {
  const candidates = engines.filter(e => e.id !== TOBY_ID && /\bstockfish\b/i.test(e.name));
  return candidates.find(e => e.id === defaultId) ?? candidates[0];
}

export interface TobyMoment {
  ply: number;
  fen: string;
  moves: Array<{
    uci: string;
    san: string;
    probability: number;
    score: { type: 'cp' | 'mate'; value: number; pv: string[]; depth: number };
  }>;
}

export interface TobyAnalysis {
  profile: TobyProfile;
  moments: TobyMoment[];
  /** Failures of the optional predictor must not discard the verified game. */
  unavailable: number[];
}
