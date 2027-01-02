/**
 * Shared types and Elo presets for the 6-Signal Repertoire Builder & GM Specialist Finder.
 * Pure core module (zero Node/browser dependencies).
 */
import type { Shape } from '../game.ts';

export type RepertoireSide = 'white' | 'black';

export type RepertoireStyle = 'solid' | 'aggressive' | 'simple' | 'gm';

export type RepertoireDepthMode = 'quick' | 'standard' | 'deep' | 'tournament';

export interface EloPreset {
  id: 'club_beginner' | 'developing' | 'intermediate' | 'advanced' | 'master';
  minElo: number;
  maxElo: number;
  /** Extra full moves to explore along the main line beyond the opening root */
  extraFullMoves: number;
  /** Target cumulative coverage of opponent's replies at each opponent node (0..1) */
  opponentCoverage: number;
  /** Maximum replies kept per opponent node inside a chapter */
  maxRepliesPerNode: number;
  /** Maximum chapters split at root */
  maxChapters: number;
  /** Minimum single-reply probability to keep */
  minReplyProb: number;
  /** Minimum plies to extend each opened sub-variation so ideas are clearly shown */
  minSidelinePlies: number;
  /** Our-turn positions budget PER CHAPTER (prevents later chapters from being starved) */
  positionsPerChapter: number;
  /** Approximate total our-turn positions budget across chapters */
  maxPositions: number;
  /** Maximum centipawn loss allowed by Stockfish Safety Gate vs best move */
  safetyLossCp: number;
  focusEl: string;
  focusEn: string;
}

export const ELO_PRESETS: readonly EloPreset[] = [
  {
    id: 'club_beginner',
    minElo: 0,
    maxElo: 1100,
    extraFullMoves: 6,
    opponentCoverage: 0.78,
    maxRepliesPerNode: 2,
    maxChapters: 4,
    minReplyProb: 0.11,
    minSidelinePlies: 4,
    positionsPerChapter: 14,
    maxPositions: 56,
    safetyLossCp: 65,
    focusEl: 'Βασικές αρχές, καθαρή ανάπτυξη, ασφάλεια βασιλιά και απλά σχέδια.',
    focusEn: 'Core principles, clean development, king safety, and simple plans.',
  },
  {
    id: 'developing',
    minElo: 1101,
    maxElo: 1500,
    extraFullMoves: 9,
    opponentCoverage: 0.84,
    maxRepliesPerNode: 3,
    maxChapters: 4,
    minReplyProb: 0.085,
    minSidelinePlies: 6,
    positionsPerChapter: 24,
    maxPositions: 96,
    safetyLossCp: 50,
    focusEl: 'Κεντρικές ιδέες, αρμονία κομματιών και τυπικά σπασίματα πιονιών.',
    focusEn: 'Central ideas, piece harmony, and typical pawn breaks.',
  },
  {
    id: 'intermediate',
    minElo: 1501,
    maxElo: 1900,
    extraFullMoves: 12,
    opponentCoverage: 0.87,
    maxRepliesPerNode: 3,
    maxChapters: 5,
    minReplyProb: 0.07,
    minSidelinePlies: 8,
    positionsPerChapter: 28,
    maxPositions: 140,
    safetyLossCp: 40,
    focusEl: 'Πλήρεις κύριες γραμμές, υποβαριάντες με ιδέες, δομές πιονιών και μετάβαση στο μέσον.',
    focusEn: 'Full main lines, meaningful sub-variations, pawn structures, and middlegame plans.',
  },
  {
    id: 'advanced',
    minElo: 1901,
    maxElo: 2200,
    extraFullMoves: 14,
    opponentCoverage: 0.9,
    maxRepliesPerNode: 4,
    maxChapters: 5,
    minReplyProb: 0.055,
    minSidelinePlies: 8,
    positionsPerChapter: 36,
    maxPositions: 180,
    safetyLossCp: 35,
    focusEl: 'Βαθιές ακριβείς γραμμές, κρίσιμες υποβαριάντες και στρατηγικά πλάνα GM.',
    focusEn: 'Deep accurate lines, critical sub-variations, and GM strategic plans.',
  },
  {
    id: 'master',
    minElo: 2201,
    maxElo: 3500,
    extraFullMoves: 16,
    opponentCoverage: 0.93,
    maxRepliesPerNode: 4,
    maxChapters: 6,
    minReplyProb: 0.04,
    minSidelinePlies: 10,
    positionsPerChapter: 44,
    maxPositions: 264,
    safetyLossCp: 25,
    focusEl: 'Τουρνουά προετοιμασία, βαθιά θεωρία και λεπτές στρατηγικές αποχρώσεις.',
    focusEn: 'Tournament preparation, deep theory, and subtle strategic nuances.',
  },
];

export function presetForElo(elo: number, depthMode: RepertoireDepthMode = 'standard'): EloPreset {
  const clamped = Math.max(400, Math.min(3200, Math.round(elo)));
  let base = ELO_PRESETS[2];
  for (const p of ELO_PRESETS) {
    if (clamped >= p.minElo && clamped <= p.maxElo) {
      base = p;
      break;
    }
  }
  if (depthMode === 'standard') return base;
  if (depthMode === 'tournament') {
    const extraFullMoves = Math.max(16, Math.min(26, Math.round(base.extraFullMoves * 1.55)));
    const maxChapters = Math.max(12, Math.min(16, base.maxChapters + 7));
    const positionsPerChapter = Math.max(95, Math.round(base.positionsPerChapter * 3.0));
    const minSidelinePlies = Math.max(8, Math.round(base.minSidelinePlies * 1.35));
    return {
      ...base,
      extraFullMoves,
      opponentCoverage: Math.min(0.97, Math.round((base.opponentCoverage + 0.06) * 100) / 100),
      maxRepliesPerNode: Math.min(5, base.maxRepliesPerNode + 1),
      maxChapters,
      minReplyProb: Math.max(0.02, Math.round(base.minReplyProb * 0.55 * 1000) / 1000),
      minSidelinePlies,
      positionsPerChapter,
      maxPositions: positionsPerChapter * maxChapters,
    };
  }
  const depthScale = depthMode === 'quick' ? 0.72 : 1.25;
  const budgetScale = depthMode === 'quick' ? 0.65 : 1.45;
  const extraFullMoves = Math.max(4, Math.min(20, Math.round(base.extraFullMoves * depthScale)));
  const positionsPerChapter = Math.max(10, Math.min(95, Math.round(base.positionsPerChapter * budgetScale)));
  const minSidelinePlies = Math.max(4, Math.round(base.minSidelinePlies * depthScale));
  return {
    ...base,
    extraFullMoves,
    positionsPerChapter,
    minSidelinePlies,
    maxPositions: positionsPerChapter * base.maxChapters,
  };
}

export interface GmSpecialistMove {
  uci: string;
  san: string;
  count: number;
  scorePct: number;
}

export interface GmModelGame {
  id: number;
  white: string;
  black: string;
  welo: number;
  belo: number;
  result: string;
  year: number;
  event: string;
}

export interface GmSpecialist {
  playerId: number;
  name: string;
  maxElo: number;
  games: number;
  wins: number;
  draws: number;
  losses: number;
  scorePct: number;
  lastYear: number;
  topMoves: GmSpecialistMove[];
  modelGames: GmModelGame[];
}

export interface PawnBreakFact {
  side: RepertoireSide;
  uci: string;
  san: string;
  from: number;
  to: number;
}

export interface OutpostFact {
  side: RepertoireSide;
  sq: number;
  name: string;
}

export interface PositionFacts {
  structures: string[];
  openFiles: string[];
  halfOpenWhite: string[];
  halfOpenBlack: string[];
  pawnBreaks: PawnBreakFact[];
  outposts: OutpostFact[];
  bishopPairWhite: boolean;
  bishopPairBlack: boolean;
  badBishopWhite: boolean;
  badBishopBlack: boolean;
  whiteCastled: 'K' | 'Q' | 'none';
  blackCastled: 'K' | 'Q' | 'none';
  oppositeCastling: boolean;
  developedWhite: number;
  developedBlack: number;
  planEl: string;
  planEn: string;
  shapes: Shape[];
}

// ---------------------------------------------------------------------------
// 6-Signal abstraction (dependency-injected into builder.ts)

export interface SignalExplorerMove {
  uci: string;
  san: string;
  total: number;
  freq: number;
  /** expected score for side to move in [0, 1] */
  score: number;
}

export interface SignalExplorer {
  total: number;
  moves: SignalExplorerMove[];
}

export interface SignalHumanMove {
  uci: string;
  san: string;
  p: number;
}

export interface SignalHuman {
  source: 'maia2' | 'maia1' | 'leela-prior' | 'none';
  moves: SignalHumanMove[];
}

export interface SignalLeelaMove {
  uci: string;
  san: string;
  p: number;
  visits: number;
  q: number | null;
  v: number | null;
  /** [win, draw, loss] probabilities (0..1) from side-to-move POV */
  wdl: [number, number, number] | null;
  sharpness: number;
}

export interface SignalLeela {
  moves: SignalLeelaMove[];
  wdl: [number, number, number] | null;
  sharpness: number;
  /** Leela MultiPV continuation lines starting from this position (verified strategic plans) */
  lines?: Array<{ uci: string[]; san: string[] }>;
}

export interface SignalStockfishLine {
  uci: string;
  san: string;
  /** evaluation from side-to-move POV in centipawns (null if mate) */
  cp: number | null;
  /** mate in N from side-to-move POV (positive = side to move mates) */
  mate: number | null;
  pvSan: string[];
  pvUci: string[];
  wdl?: [number, number, number];
}

export interface SignalStockfish {
  lines: SignalStockfishLine[];
}

export interface SignalDbMove {
  uci: string;
  san: string;
  count: number;
  /** expected score for side to move in [0, 1] */
  score: number;
  specialistCount?: number;
  specialistScore?: number;
}

export interface SignalDbTree {
  total: number;
  moves: SignalDbMove[];
}

export interface RepertoireSignals {
  explorer?: (fen: string, elo: number, signal?: AbortSignal) => Promise<SignalExplorer | null>;
  human?: (fen: string, playerElo: number, opponentElo: number, signal?: AbortSignal) => Promise<SignalHuman | null>;
  leela?: (fen: string, signal?: AbortSignal) => Promise<SignalLeela | null>;
  /** `longer`: a search to rely on, for the ends of the lines */
  stockfish?: (fen: string, multipv: number, signal?: AbortSignal, searchmoves?: string[], longer?: boolean) => Promise<SignalStockfish | null>;
  refTree?: (fen: string, specialistNames: string[], signal?: AbortSignal) => Promise<SignalDbTree | null>;
}

export interface ScoredCandidate {
  uci: string;
  san: string;
  totalScore: number;
  rejected?: string;
  /** centipawns lost vs Stockfish best move (>= 0) */
  safetyCpLoss: number;
  /** centipawn eval from side-to-move POV */
  evalCp: number | null;
  /** mate from side-to-move POV */
  evalMate: number | null;
  practicalScore: number;
  naturalness: number;
  sharpness: number;
  styleScore: number;
  specialistScore: number;
  wdl: [number, number, number] | null;
  explorerFreq: number;
  explorerScore: number | null;
  humanProb: number;
  dbCount: number;
  specialistCount: number;
  /** whether the 2nd best Stockfish move drops sharply (>= 90cp) AND this is not a trivial recapture */
  isOnlyMove: boolean;
  /** true when this move simply recaptures on the square the opponent just captured on */
  isRecapture?: boolean;
  /** verified engine continuation starting with this move (Leela PV preferred, Stockfish PV fallback) */
  pvUci?: string[];
  /** concrete verified refutation of the best alternative when the gap is sharp (>= 110cp) */
  refutation?: {
    altSan: string;
    altUci: string;
    pvUci: string[];
    lossCp: number;
    allowsMate?: boolean;
  };
  /** detected practical trap against opponent at target Elo */
  trap?: {
    replySan: string;
    replyUci: string;
    replyProb: number;
    punishCp: number;
    punishPvUci?: string[];
    punishMate?: number | null;
  };
}

export interface RepertoireProgress {
  done: number;
  total: number;
  stage: 'specialists' | 'building' | 'formatting' | 'done';
  currentLine?: string;
}

export interface RepertoireChapter {
  index: number;
  title: string;
  replySan: string;
  replyFreq: number;
  kind?: 'main' | 'split' | 'sidelines';
  pathLabel?: string;
  budgetPositions?: number;
  lineCount: number;
  positionCount: number;
  maxFullMove: number;
  pgn: string;
}

export interface RepertoireBuildRequest {
  openingName: string;
  eco?: string;
  /** SAN moves from START_FEN reaching the opening root (preferred for full PGN chapters) */
  rootMovesSan?: string[];
  /** Custom starting FEN if not starting from START_FEN */
  rootFen?: string;
  side: RepertoireSide;
  elo: number;
  style: RepertoireStyle;
  depthMode?: RepertoireDepthMode;
  lang?: 'el' | 'en';
  maxExtraFullMoves?: number;
  maxPositions?: number;
  /** Maximum chapters expanded concurrently when backed by a parallel Stockfish pool (default 1) */
  concurrency?: number;
  selectedSpecialists?: string[];
  specialists?: GmSpecialist[];
  signals: RepertoireSignals;
  signal?: AbortSignal;
  onProgress?: (p: RepertoireProgress) => void;
}

export interface RepertoireBuildResult {
  title: string;
  eco: string;
  side: RepertoireSide;
  elo: number;
  style: RepertoireStyle;
  rootFen: string;
  rootMovesSan: string[];
  chapters: RepertoireChapter[];
  pgns: string[];
  combinedPgn: string;
  specialists: GmSpecialist[];
  stats: {
    chapters: number;
    positions: number;
    totalLines: number;
    maxFullMove: number;
    signalsUsed: string[];
    specialistsUsed: string[];
    /** Number of unverified comments/shapes stripped by the runtime board auditor (must be 0 in clean builds) */
    auditStripped: number;
  };
}
