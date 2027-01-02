/**
 * Personalized Endgames Analyzer (pure core module).
 * Scans a player's own games ("My Games"), locates genuine endgame entry positions, filters out games that
 * were ALREADY lost in the middlegame (e.g. -8 before the endgame!), and identifies the exact endgame
 * categories & concrete positions where the player entered equal or better and dropped the result.
 * Output drills map 1-to-1 onto EndgamePlay (`Playout` / `PlayoutCat`).
 */
import { BISHOP, BLACK, KING, KNIGHT, PAWN, Position, QUEEN, ROOK, WHITE } from '../chess.ts';
import { replayMainline } from '../codec.ts';

export type EndgameCategory = 'pawns' | 'knight' | 'bishop' | 'bn' | 'rook' | 'exchange' | 'queen';

export interface EndgameGameRecord {
  id: number;
  white: string;
  black: string;
  /** 1 = White won, 2 = Draw, 3 = Black won, 0 = unknown */
  resultCode: number;
  result: string;
  date: number;
  event: string;
  tokens: Uint16Array;
  fen: string | null;
}

export interface EndgameCandidate {
  gameId: number;
  userSide: 'white' | 'black';
  outcome: 'win' | 'draw' | 'loss';
  category: EndgameCategory;
  entryPly: number;
  /** FEN at the endgame entry (adjusted to be user's turn so the drill starts immediately with user to move!) */
  entryFen: string;
  /** Material difference (user minus opponent, pawns=1) at entry */
  materialDelta: number;
  white: string;
  black: string;
  opponent: string;
  year: number;
  event: string;
  result: string;
}

export interface EvaluatedEndgameCandidate extends EndgameCandidate {
  /** Stockfish evaluation at `entryFen` from the USER's POV (centipawns; mate = ±10000) */
  entryEvalCp: number;
  /** Best continuation SAN from `entryFen` */
  bestPvSan: string[];
}

export interface EndgameCategoryStat {
  category: EndgameCategory;
  labelEl: string;
  labelEn: string;
  games: number;
  wins: number;
  draws: number;
  losses: number;
  scorePct: number;
  missedWins: number;
  lostDraws: number;
}

export interface PersonalizedEndgameDrill {
  id: string;
  cat: EndgameCategory;
  fen: string;
  goal: 'win' | 'draw';
  level: number;
  title: { el: string; en: string };
  idea: { el: string; en: string };
  source: { kind: 'game'; white: string; black: string; event: string; year: number; result: string };
  /** evaluation from side-to-move (user) POV in centipawns */
  eval: number;
  pv: string[];
}

export interface PersonalizedEndgamesReport {
  playerNames: string[];
  scannedGames: number;
  verifiedEndgames: number;
  excludedMiddlegameLosses: number;
  categories: EndgameCategoryStat[];
  drills: PersonalizedEndgameDrill[];
}

const PIECE_VAL = [0, 1, 3, 3, 5, 9, 0];

export const ENDGAME_CATEGORY_LABELS: Record<EndgameCategory, { el: string; en: string }> = {
  pawns: { el: 'Φινάλε πιονιών', en: 'Pawn endgames' },
  knight: { el: 'Φινάλε ίππων', en: 'Knight endgames' },
  bishop: { el: 'Φινάλε αξιωματικών', en: 'Bishop endgames' },
  bn: { el: 'Αξιωματικός vs Ίππος', en: 'Bishop vs Knight' },
  rook: { el: 'Φινάλε πύργων', en: 'Rook endgames' },
  exchange: { el: 'Πύργος vs ελαφρύ κομμάτι', en: 'Rook vs minor piece' },
  queen: { el: 'Φινάλε βασιλισσών', en: 'Queen endgames' },
};

function countSidePieces(pos: Position): {
  wMat: number;
  bMat: number;
  wNonPawn: number;
  bNonPawn: number;
  wQ: number;
  bQ: number;
  wR: number;
  bR: number;
  wB: number;
  bB: number;
  wN: number;
  bN: number;
  totalPawns: number;
} {
  let wMat = 0;
  let bMat = 0;
  let wNonPawn = 0;
  let bNonPawn = 0;
  let wQ = 0;
  let bQ = 0;
  let wR = 0;
  let bR = 0;
  let wB = 0;
  let bB = 0;
  let wN = 0;
  let bN = 0;
  let totalPawns = 0;

  for (let sq = 0; sq < 128; sq++) {
    if (sq & 0x88) {
      sq += 7;
      continue;
    }
    const p = pos.board[sq];
    if (!p) continue;
    const t = p & 7;
    if (t === KING) continue;
    const isW = p >> 3 === WHITE;
    const v = PIECE_VAL[t];
    if (isW) wMat += v;
    else bMat += v;
    if (t === PAWN) {
      totalPawns++;
      continue;
    }
    if (isW) wNonPawn += v;
    else bNonPawn += v;
    if (t === QUEEN) {
      if (isW) wQ++;
      else bQ++;
    } else if (t === ROOK) {
      if (isW) wR++;
      else bR++;
    } else if (t === BISHOP) {
      if (isW) wB++;
      else bB++;
    } else if (t === KNIGHT) {
      if (isW) wN++;
      else bN++;
    }
  }
  return { wMat, bMat, wNonPawn, bNonPawn, wQ, bQ, wR, bR, wB, bB, wN, bN, totalPawns };
}

/** Classify a board position into an endgame category matching `EndgamePlay`, or null if still middlegame/opening. */
export function classifyEndgameCategory(pos: Position): { category: EndgameCategory; wMat: number; bMat: number } | null {
  const c = countSidePieces(pos);
  const totalQ = c.wQ + c.bQ;
  const totalR = c.wR + c.bR;
  const totalB = c.wB + c.bB;
  const totalN = c.wN + c.bN;
  const totalMinors = totalB + totalN;
  const totalPieces = totalQ + totalR + totalMinors;

  // Must have pawns or meaningful material (skip dead KvK draws)
  if (c.totalPawns === 0 && totalPieces <= 1) return null;

  // Pure queen endgame (queens + pawns only, no rooks/minors)
  if (totalQ > 0) {
    if (totalQ <= 2 && totalR === 0 && totalMinors === 0 && c.wQ <= 1 && c.bQ <= 1) {
      return { category: 'queen', wMat: c.wMat, bMat: c.bMat };
    }
    return null;
  }

  // Non-queen endgame: each side <= 10 non-pawn material (e.g. R+R, R+minor, B+N, or less)
  if (c.wNonPawn > 10 || c.bNonPawn > 10 || totalPieces > 5) return null;

  if (totalPieces === 0) return { category: 'pawns', wMat: c.wMat, bMat: c.bMat };
  if (totalR > 0 && totalMinors === 0) return { category: 'rook', wMat: c.wMat, bMat: c.bMat };
  if (totalR > 0 && totalMinors > 0) {
    return { category: c.wR !== c.bR ? 'exchange' : 'rook', wMat: c.wMat, bMat: c.bMat };
  }
  if (totalB > 0 && totalN === 0) return { category: 'bishop', wMat: c.wMat, bMat: c.bMat };
  if (totalN > 0 && totalB === 0) return { category: 'knight', wMat: c.wMat, bMat: c.bMat };
  return { category: 'bn', wMat: c.wMat, bMat: c.bMat };
}

/** Detect the user's player names from connected Lichess/Chess.com usernames or dominant player in My Games. */
export function resolveUserNames(games: Array<{ white: string; black: string }>, explicitNames: string[]): string[] {
  const clean = explicitNames.map((n) => n.trim().toLowerCase()).filter(Boolean);
  if (clean.length) return [...new Set(clean)];

  const freq = new Map<string, number>();
  for (const g of games) {
    const w = g.white.trim().toLowerCase();
    const b = g.black.trim().toLowerCase();
    if (w && w !== '?') freq.set(w, (freq.get(w) ?? 0) + 1);
    if (b && b !== '?') freq.set(b, (freq.get(b) ?? 0) + 1);
  }
  const top = [...freq.entries()].sort((a, b) => b[1] - a[1]);
  if (!top.length) return [];
  // Keep dominant player name (and any alias appearing in >= 25% of games)
  const threshold = Math.max(2, Math.floor(games.length * 0.25));
  return top.filter(([, count], idx) => idx === 0 || count >= threshold).slice(0, 3).map(([name]) => name);
}

/**
 * Scan one game and extract a clean endgame entry candidate (with user to move!).
 * Stage 1 filter: skips games already down >= 3 pawns of material on entry if the user lost.
 */
export function extractEndgameCandidate(g: EndgameGameRecord, userNamesLower: Set<string>): EndgameCandidate | null {
  if (g.resultCode !== 1 && g.resultCode !== 2 && g.resultCode !== 3) return null;
  const wLower = g.white.trim().toLowerCase();
  const bLower = g.black.trim().toLowerCase();
  const isWhite = userNamesLower.has(wLower);
  const isBlack = userNamesLower.has(bLower);
  if (isWhite === isBlack) return null; // ambiguous or neither

  const userSide: 'white' | 'black' = isWhite ? 'white' : 'black';
  const userColor = isWhite ? WHITE : BLACK;
  const outcome: 'win' | 'draw' | 'loss' =
    g.resultCode === 2 ? 'draw' : (isWhite && g.resultCode === 1) || (isBlack && g.resultCode === 3) ? 'win' : 'loss';

  const pos = new Position();
  let firstEndgamePly = -1;
  let picked: { category: EndgameCategory; entryPly: number; entryFen: string; materialDelta: number } | null = null;
  let totalPlies = 0;

  const minPly = g.fen ? 0 : 24;
  replayMainline(g.tokens, pos, g.fen, (pp, ply) => {
    totalPlies = ply;
    if (ply < minPly || picked) return false;
    const cls = classifyEndgameCategory(pp);
    if (!cls) {
      firstEndgamePly = -1;
      return false;
    }
    if (firstEndgamePly < 0) firstEndgamePly = ply;
    // Wait at least 2 plies after entering endgame (lets queen recapture finish!) AND pick user's turn!
    if (ply >= firstEndgamePly + 2 && pp.turn === userColor && !pp.inCheck() && pp.legalMoves().length >= 2) {
      const materialDelta = isWhite ? cls.wMat - cls.bMat : cls.bMat - cls.wMat;
      picked = {
        category: cls.category,
        entryPly: ply,
        entryFen: pp.fen(),
        materialDelta,
      };
    }
    return false;
  });

  // Require at least 8 plies played AFTER endgame entry so it's a real endgame struggle, not an instant resignation
  if (!picked || totalPlies - (picked as { entryPly: number }).entryPly < 8) return null;
  const p = picked as { category: EndgameCategory; entryPly: number; entryFen: string; materialDelta: number };

  // Stage 1 fast material filter: exclude games already lost by >= 3 pawns before reaching the endgame
  if (outcome === 'loss' && p.materialDelta <= -3) return null;

  return {
    gameId: g.id,
    userSide,
    outcome,
    category: p.category,
    entryPly: p.entryPly,
    entryFen: p.entryFen,
    materialDelta: p.materialDelta,
    white: g.white,
    black: g.black,
    opponent: isWhite ? g.black : g.white,
    year: g.date > 0 ? Math.floor(g.date / 10000) : new Date().getFullYear(),
    event: g.event || 'My Games',
    result: g.result,
  };
}

/**
 * Aggregate Stockfish-verified endgame candidates into category weakness stats + concrete `EndgamePlay` drills.
 * Strictly excludes games where the player entered already losing (`entryEvalCp < -120`).
 */
export function summarizePersonalizedEndgames(
  playerNames: string[],
  scannedGames: number,
  evaluated: EvaluatedEndgameCandidate[],
  maxDrills = 8,
): PersonalizedEndgamesReport {
  let excludedMiddlegameLosses = 0;
  let verifiedEndgames = 0;

  const byCat = new Map<EndgameCategory, EndgameCategoryStat>();
  const ensureCat = (cat: EndgameCategory): EndgameCategoryStat => {
    let st = byCat.get(cat);
    if (!st) {
      const lbl = ENDGAME_CATEGORY_LABELS[cat];
      st = {
        category: cat,
        labelEl: lbl.el,
        labelEn: lbl.en,
        games: 0,
        wins: 0,
        draws: 0,
        losses: 0,
        scorePct: 0,
        missedWins: 0,
        lostDraws: 0,
      };
      byCat.set(cat, st);
    }
    return st;
  };

  const drillCandidates: Array<{ priority: number; drill: PersonalizedEndgameDrill }> = [];

  for (const item of evaluated) {
    // CRITICAL ACCURACY GATE: if user was ALREADY clearly losing entering the endgame (<= -120cp),
    // that was a middlegame loss, NOT an endgame weakness -> exclude!
    if (item.outcome === 'loss' && item.entryEvalCp < -120) {
      excludedMiddlegameLosses++;
      continue;
    }

    verifiedEndgames++;
    const st = ensureCat(item.category);
    st.games++;
    if (item.outcome === 'win') st.wins++;
    else if (item.outcome === 'draw') st.draws++;
    else st.losses++;

    const isMissedWin = (item.outcome === 'draw' || item.outcome === 'loss') && item.entryEvalCp >= 140;
    const isLostPlayable = item.outcome === 'loss' && item.entryEvalCp >= -75 && item.entryEvalCp < 140;

    if (isMissedWin) st.missedWins++;
    if (isLostPlayable) st.lostDraws++;

    if (isMissedWin || isLostPlayable) {
      const goal: 'win' | 'draw' = isMissedWin ? 'win' : 'draw';
      const lbl = ENDGAME_CATEGORY_LABELS[item.category];
      const priority = isMissedWin ? 200 + Math.min(400, item.entryEvalCp) : 150 + item.entryEvalCp;
      const drill: PersonalizedEndgameDrill = {
        id: `myeg-${item.gameId}-${item.entryPly}`,
        cat: item.category,
        fen: item.entryFen,
        goal,
        level: goal === 'win' && item.entryEvalCp >= 250 ? 1 : 2,
        title: {
          el: `${lbl.el} (vs ${item.opponent})`,
          en: `${lbl.en} (vs ${item.opponent})`,
        },
        idea: {
          el:
            goal === 'win'
              ? `Μπήκες στο φινάλε με κερδισμένη θέση (αποτέλεσμα παρτίδας: ${item.result}). Βρες τον καθαρό δρόμο προς τη νίκη.`
              : `Μπήκες στο φινάλε με ίση θέση (αποτέλεσμα παρτίδας: ${item.result}). Κράτα την ισοπαλία με ακρίβεια.`,
          en:
            goal === 'win'
              ? `You entered this endgame winning (game result: ${item.result}). Convert the advantage cleanly.`
              : `You entered this endgame equal (game result: ${item.result}). Hold the draw accurately.`,
        },
        source: {
          kind: 'game',
          white: item.white,
          black: item.black,
          event: item.event,
          year: item.year,
          result: item.result,
        },
        eval: item.entryEvalCp,
        pv: item.bestPvSan,
      };
      drillCandidates.push({ priority, drill });
    }
  }

  const categories = [...byCat.values()].map((st) => ({
    ...st,
    scorePct: st.games > 0 ? Math.round(((st.wins + 0.5 * st.draws) / st.games) * 1000) / 10 : 0,
  }));

  // Rank weakest categories first (most mistakes / lowest scorePct)
  categories.sort((a, b) => {
    const aErr = a.missedWins + a.lostDraws;
    const bErr = b.missedWins + b.lostDraws;
    if (aErr !== bErr) return bErr - aErr;
    return a.scorePct - b.scorePct;
  });

  drillCandidates.sort((a, b) => b.priority - a.priority);

  return {
    playerNames,
    scannedGames,
    verifiedEndgames,
    excludedMiddlegameLosses,
    categories,
    drills: drillCandidates.slice(0, maxDrills).map((d) => d.drill),
  };
}
