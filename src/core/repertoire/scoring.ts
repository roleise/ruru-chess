/**
 * Mathematical 6-Signal scoring engine & Stockfish Safety Gate for Repertoire Builder.
 * Pure core module: blends Lichess Explorer, Maia-2/Maia-1, GM Specialists, Leela WDL/Policy/Sharpness,
 * and Stockfish MultiPV without ever allowing an illegal or tactically unsound move.
 */
import { BISHOP, F_CAPTURE, F_CASTLE, KNIGHT, PAWN, Position, moveFrom, moveTo } from '../chess.ts';
import type {
  EloPreset,
  RepertoireSide,
  RepertoireStyle,
  ScoredCandidate,
  SignalDbTree,
  SignalExplorer,
  SignalHuman,
  SignalLeela,
  SignalStockfish,
} from './types.ts';

export interface OpponentReply {
  uci: string;
  san: string;
  /** combined estimated human probability in [0, 1] */
  prob: number;
  explorerFreq: number;
  explorerGames: number;
  humanProb: number;
  dbFreq: number;
  dbGames: number;
}

/**
 * Blend empirical Lichess Explorer frequencies, Maia human-move probabilities, and local DB frequencies
 * into a single normalized opponent reply distribution calibrated for `elo`.
 */
export function combineOpponentDistribution(
  fen: string,
  explorer: SignalExplorer | null,
  human: SignalHuman | null,
  dbTree: SignalDbTree | null,
  preset: EloPreset,
  opts: { isRoot?: boolean; maxReplies?: number } = {},
): OpponentReply[] {
  const pos = Position.fromFen(fen);
  const legal = pos.legalMoves();
  if (!legal.length) return [];
  const legalMap = new Map<string, string>();
  for (const m of legal) legalMap.set(pos.moveToUci(m), pos.san(m));

  const expTotal = explorer?.total ?? 0;
  const dbTotal = dbTree?.total ?? 0;
  const hasHuman = Boolean(human && human.moves.length > 0 && human.source !== 'none');

  // Reliability weights: Explorer dominates when sample N is large; Maia smoothly takes over out-of-book
  const expRel = expTotal > 0 ? Math.min(1, Math.log10(expTotal + 1) / 3.2) : 0; // ~1.0 at N>=1600
  const dbRel = dbTotal > 0 ? Math.min(1, Math.log10(dbTotal + 1) / 3.0) : 0;

  let wExp = expRel * 0.65;
  let wHuman = hasHuman ? (expTotal < 40 && dbTotal < 40 ? 0.72 : 0.32) : 0;
  let wDb = dbRel * (expTotal < 25 ? 0.65 : 0.18);

  const wSum = wExp + wHuman + wDb;
  if (wSum <= 0) {
    // Pure fallback when no Explorer, no Maia, and no DB: use reasonable developing moves
    return fallbackLegalReplies(pos, opts.maxReplies ?? preset.maxRepliesPerNode);
  }
  wExp /= wSum;
  wHuman /= wSum;
  wDb /= wSum;

  const acc = new Map<
    string,
    { uci: string; san: string; prob: number; explorerFreq: number; explorerGames: number; humanProb: number; dbFreq: number; dbGames: number }
  >();
  const ensure = (uci: string) => {
    const san = legalMap.get(uci);
    if (!san) return null;
    let entry = acc.get(uci);
    if (!entry) {
      entry = { uci, san, prob: 0, explorerFreq: 0, explorerGames: 0, humanProb: 0, dbFreq: 0, dbGames: 0 };
      acc.set(uci, entry);
    }
    return entry;
  };

  if (explorer && wExp > 0) {
    for (const m of explorer.moves) {
      const e = ensure(m.uci);
      if (!e) continue;
      e.explorerFreq = m.freq;
      e.explorerGames = m.total;
      e.prob += wExp * m.freq;
    }
  }
  if (human && wHuman > 0) {
    for (const m of human.moves) {
      const e = ensure(m.uci);
      if (!e) continue;
      e.humanProb = m.p;
      e.prob += wHuman * m.p;
    }
  }
  if (dbTree && dbTotal > 0 && wDb > 0) {
    for (const m of dbTree.moves) {
      const e = ensure(m.uci);
      if (!e) continue;
      const f = m.count / dbTotal;
      e.dbFreq = f;
      e.dbGames = m.count;
      e.prob += wDb * f;
    }
  }

  const all = [...acc.values()].filter((x) => x.prob > 0).sort((a, b) => b.prob - a.prob);
  const totalProb = all.reduce((s, x) => s + x.prob, 0) || 1;
  for (const x of all) x.prob = Math.round((x.prob / totalProb) * 10000) / 10000;

  const maxReplies = opts.maxReplies ?? (opts.isRoot ? Math.min(10, preset.maxRepliesPerNode + 5) : preset.maxRepliesPerNode);
  const minProb = opts.isRoot ? Math.max(0.03, preset.minReplyProb * 0.55) : preset.minReplyProb;
  const targetCoverage = opts.isRoot ? Math.min(0.95, preset.opponentCoverage + 0.05) : preset.opponentCoverage;

  const kept: OpponentReply[] = [];
  let covered = 0;
  for (const r of all) {
    if (kept.length >= maxReplies) break;
    if (kept.length > 0 && (covered >= targetCoverage || r.prob < minProb)) break;
    kept.push(r);
    covered += r.prob;
  }
  if (!kept.length && all.length) kept.push(all[0]);
  return kept;
}

/** Deterministic fallback opponent replies if all online/DB/Maia signals are unavailable. */
function fallbackLegalReplies(pos: Position, maxCount: number): OpponentReply[] {
  const scored = pos.legalMoves().map((m) => ({
    uci: pos.moveToUci(m),
    san: pos.san(m),
    s: openingHeuristicScore(pos, m),
  }));
  scored.sort((a, b) => b.s - a.s);
  const top = scored.slice(0, Math.max(1, maxCount));
  const sum = top.reduce((acc, x) => acc + Math.max(1, x.s + 10), 0);
  return top.map((x) => ({
    uci: x.uci,
    san: x.san,
    prob: Math.round((Math.max(1, x.s + 10) / sum) * 10000) / 10000,
    explorerFreq: 0,
    explorerGames: 0,
    humanProb: 0,
    dbFreq: 0,
    dbGames: 0,
  }));
}

/** Simple board heuristic (used ONLY as a tie-breaker or when zero engines/data exist). */
export function openingHeuristicScore(pos: Position, move: number): number {
  const from = moveFrom(move);
  const to = moveTo(move);
  const piece = pos.board[from] & 7;
  const fromRank = from >> 4;
  const toRank = to >> 4;
  const toFile = to & 7;
  let score = 0;
  if (move & F_CASTLE) score += 28;
  // Develop minor pieces from home rank toward center
  const home = pos.turn === 0 ? 0 : 7;
  if ((piece === KNIGHT || piece === BISHOP) && fromRank === home) score += 18;
  if (toFile >= 2 && toFile <= 5 && toRank >= 2 && toRank <= 5) score += 10;
  if (piece === PAWN && (toFile === 3 || toFile === 4)) score += 12;
  if (move & F_CAPTURE) score += 6;
  // Penalize moving a knight to the rim early
  if (piece === KNIGHT && (toFile === 0 || toFile === 7)) score -= 8;
  return score;
}

/** Convert centipawns (side-to-move POV) to approximate expected score in [0, 1]. */
export function cpToExpectedScore(cp: number): number {
  return 1 / (1 + Math.pow(10, -cp / 400));
}

/** Normalize evaluation (cp or mate) into comparable centipawns for safety gating. */
export function evalToCp(cp: number | null, mate: number | null): number {
  if (mate !== null) return mate > 0 ? 10000 - mate * 10 : -10000 - mate * 10;
  return cp ?? 0;
}

/** Where a rating stands between a beginner (0) and a master (1). */
const levelOf = (elo: number): number => Math.max(0, Math.min(1, (elo - 900) / 1400));

export interface ScoreContext {
  fen: string;
  elo: number;
  style: RepertoireStyle;
  preset: EloPreset;
  explorer: SignalExplorer | null;
  human: SignalHuman | null;
  leela: SignalLeela | null;
  stockfish: SignalStockfish | null;
  dbTree: SignalDbTree | null;
  specialistBonus?: Map<string, { weight: number; count: number; names: string[] }>;
  /** Opponent's immediately preceding move (used to suppress fake only-move badges on routine recaptures) */
  lastOppUci?: string;
}

/**
 * Score all legal candidate moves for our side at `ctx.fen`, enforcing the Stockfish Safety Gate
 * (or Leela WDL gate if Stockfish is absent) and weighting by Elo, Style, Naturalness, and GM Specialists.
 */
export function scoreCandidateMoves(ctx: ScoreContext): ScoredCandidate[] {
  const pos = Position.fromFen(ctx.fen);
  const legal = pos.legalMoves();
  if (!legal.length) return [];

  const legalByUci = new Map<string, { move: number; san: string }>();
  for (const m of legal) legalByUci.set(pos.moveToUci(m), { move: m, san: pos.san(m) });

  const sfMap = new Map<string, { cp: number | null; mate: number | null; wdl?: [number, number, number]; pvUci: string[] }>();
  let bestSfCp = -Infinity;
  let secondSfCp = -Infinity;
  let bestSfUci = '';
  let secondSfLine: { uci: string; san: string; cp: number | null; mate: number | null; pvUci: string[] } | null = null;
  if (ctx.stockfish?.lines.length) {
    const sorted = [...ctx.stockfish.lines].sort((a, b) => evalToCp(b.cp, b.mate) - evalToCp(a.cp, a.mate));
    for (const line of sorted) {
      const legalInfo = legalByUci.get(line.uci);
      if (!legalInfo || sfMap.has(line.uci)) continue;
      sfMap.set(line.uci, { cp: line.cp, mate: line.mate, wdl: line.wdl, pvUci: line.pvUci });
      const val = evalToCp(line.cp, line.mate);
      if (val > bestSfCp) {
        if (bestSfUci) {
          const prevBest = sfMap.get(bestSfUci);
          const prevLegal = legalByUci.get(bestSfUci);
          if (prevBest && prevLegal) {
            secondSfCp = bestSfCp;
            secondSfLine = { uci: bestSfUci, san: prevLegal.san, cp: prevBest.cp, mate: prevBest.mate, pvUci: prevBest.pvUci };
          }
        }
        bestSfCp = val;
        bestSfUci = line.uci;
      } else if (val > secondSfCp) {
        secondSfCp = val;
        secondSfLine = { uci: line.uci, san: legalInfo.san, cp: line.cp, mate: line.mate, pvUci: line.pvUci };
      }
    }
  }

  const leelaPvMap = new Map<string, string[]>();
  if (ctx.leela?.lines?.length) {
    for (const l of ctx.leela.lines) {
      if (l.uci[0] && legalByUci.has(l.uci[0]) && !leelaPvMap.has(l.uci[0])) leelaPvMap.set(l.uci[0], l.uci);
    }
  }

  const leelaMap = new Map<string, NonNullable<SignalLeela['moves'][number]>>();
  let bestLeelaScore = -Infinity;
  if (ctx.leela?.moves.length) {
    for (const m of ctx.leela.moves) {
      if (!legalByUci.has(m.uci)) continue;
      leelaMap.set(m.uci, m);
      const sc = m.wdl ? m.wdl[0] + 0.5 * m.wdl[1] : m.q !== null ? (m.q + 1) / 2 : 0.5;
      if (sc > bestLeelaScore) bestLeelaScore = sc;
    }
  }

  const expMap = new Map<string, NonNullable<SignalExplorer['moves'][number]>>();
  if (ctx.explorer?.moves.length) {
    for (const m of ctx.explorer.moves) if (legalByUci.has(m.uci)) expMap.set(m.uci, m);
  }

  const humanMap = new Map<string, number>();
  if (ctx.human?.moves.length) {
    for (const m of ctx.human.moves) if (legalByUci.has(m.uci)) humanMap.set(m.uci, m.p);
  }

  const dbMap = new Map<string, NonNullable<SignalDbTree['moves'][number]>>();
  if (ctx.dbTree?.moves.length) {
    for (const m of ctx.dbTree.moves) if (legalByUci.has(m.uci)) dbMap.set(m.uci, m);
  }

  // Candidate pool: union of all moves mentioned by any signal (or all legal if zero signals exist)
  const pool = new Set<string>([
    ...sfMap.keys(),
    ...leelaMap.keys(),
    ...expMap.keys(),
    ...dbMap.keys(),
    ...[...humanMap.entries()].slice(0, 6).map(([u]) => u),
  ]);
  if (pool.size === 0) {
    for (const uci of legalByUci.keys()) pool.add(uci);
  }

  const expTotal = ctx.explorer?.total ?? 0;
  const dbTotal = ctx.dbTree?.total ?? 0;
  const hasRichBook = expTotal >= 80 || dbTotal >= 40;
  const pieceVal = [0, 1, 3, 3, 5, 9, 100];

  const hasSf = sfMap.size > 0;
  const maxLoss = ctx.style === 'aggressive' ? ctx.preset.safetyLossCp + 10 : ctx.preset.safetyLossCp;
  const out: ScoredCandidate[] = [];

  for (const uci of pool) {
    const info = legalByUci.get(uci);
    if (!info) continue;
    const sf = sfMap.get(uci);
    const leela = leelaMap.get(uci);
    const exp = expMap.get(uci);
    const db = dbMap.get(uci);
    const humanP = humanMap.get(uci) ?? 0;
    const specRoot = ctx.specialistBonus?.get(uci);

    // 1. Stockfish Safety Gate (Signal 5)
    let safetyCpLoss = 0;
    let rejected: string | undefined;
    let evalCp: number | null = sf?.cp ?? null;
    let evalMate: number | null = sf?.mate ?? null;

    if (hasSf) {
      if (!sf) {
        // Strictly reject moves outside Stockfish's verified candidate set (builder runs targeted searchmoves
        // on popular Explorer/DB/Leela/Specialist moves so valid theory is evaluated before scoring!)
        safetyCpLoss = maxLoss + 120;
        rejected = 'outside_multipv';
      } else {
        const myVal = evalToCp(sf.cp, sf.mate);
        safetyCpLoss = Math.max(0, bestSfCp - myVal);
        if (sf.mate !== null && sf.mate < 0) rejected = 'allows_mate';
        else if (safetyCpLoss > maxLoss) rejected = 'tactical_loss';
      }
    } else if (leela && bestLeelaScore > -Infinity) {
      // Fallback safety gate using Leela expected score when Stockfish is not installed
      const mySc = leela.wdl ? leela.wdl[0] + 0.5 * leela.wdl[1] : leela.q !== null ? (leela.q + 1) / 2 : 0.5;
      const drop = bestLeelaScore - mySc;
      safetyCpLoss = Math.round(Math.max(0, drop * 450));
      if (drop > 0.14) rejected = 'leela_drop';
      if (evalCp === null && leela.q !== null) evalCp = Math.round(leela.q * 250);
    }

    // 2. WDL & Sharpness (Signal 4)
    const wdl: [number, number, number] | null =
      leela?.wdl ??
      (sf?.wdl
        ? [sf.wdl[0] / 1000, sf.wdl[1] / 1000, sf.wdl[2] / 1000]
        : null);
    const sharpness = leela?.sharpness ?? (wdl ? Math.max(0, 1 - wdl[1]) * 0.8 : 0.4);

    // 3. Practical Score (combines Leela WDL, Explorer Elo win rate, Stockfish eval, and DB score)
    const parts: Array<[number, number]> = [];
    if (wdl) parts.push([wdl[0] + 0.5 * wdl[1], 0.4]);
    if (exp && exp.total >= 20) {
      const expTrust = Math.min(0.45, 0.18 + Math.log10(exp.total) * 0.08);
      parts.push([exp.score, expTrust]);
    }
    if (sf) parts.push([cpToExpectedScore(evalToCp(sf.cp, sf.mate)), 0.34]);
    if (db && db.count >= 5) parts.push([db.score, 0.24]);
    const practicalScore =
      parts.length > 0
        ? parts.reduce((acc, [v, w]) => acc + v * w, 0) / parts.reduce((acc, [, w]) => acc + w, 0)
        : 0.5 + openingHeuristicScore(pos, info.move) * 0.004;

    // 4. Real Human & Theoretical Prior (Explorer + Reference DB + Leela policy P% + Maia)
    const leelaP = leela?.p ?? 0;
    const expFreq = exp?.freq ?? 0;
    const dbFreq = db && dbTotal > 0 ? db.count / dbTotal : 0;
    const natParts: Array<[number, number]> = [];
    if (expTotal >= 15) {
      const expTrust = Math.min(1, Math.log10(expTotal + 1) / 2.6);
      natParts.push([Math.sqrt(expFreq), 0.38 * expTrust]);
    }
    if (dbTotal >= 10) {
      const dbTrust = Math.min(1, Math.log10(dbTotal + 1) / 2.4);
      natParts.push([Math.sqrt(dbFreq), 0.36 * dbTrust]);
    }
    if (leela) natParts.push([Math.sqrt(leelaP), 0.42]);
    if (humanMap.size > 0) natParts.push([Math.sqrt(humanP), 0.26]);

    const naturalness =
      natParts.length > 0
        ? Math.min(1, natParts.reduce((acc, [v, w]) => acc + v * w, 0) / natParts.reduce((acc, [, w]) => acc + w, 0))
        : Math.max(0, Math.min(1, 0.4 + openingHeuristicScore(pos, info.move) * 0.015));

    // Dampen 0-game engine novelties when rich real theory exists so healthy played lines win
    const totalEmpGames = (exp?.total ?? 0) + (db?.count ?? 0);
    const zeroGameNoveltyPenalty =
      hasRichBook && totalEmpGames === 0 ? 0.12 : hasRichBook && totalEmpGames < 5 ? 0.05 : 0;

    // 5. GM Specialist preference (Signal 3)
    const dbSpecCount = db?.specialistCount ?? 0;
    const specCount = Math.max(dbSpecCount, specRoot?.count ?? 0);
    const specialistScore = Math.min(
      1,
      Math.max(
        specRoot?.weight ?? 0,
        dbSpecCount > 0 ? Math.min(1, Math.log2(dbSpecCount + 1) / 4) * (0.6 + (db?.specialistScore ?? 0.5) * 0.6) : 0,
      ),
    );

    // 6. Style Fit (bounded sharpness in Aggressive + strong empirical prior prevents 0-game chaos)
    let styleScore = 0.5;
    if (ctx.style === 'aggressive') {
      const winRate = wdl ? wdl[0] : practicalScore;
      styleScore = 0.45 * sharpness + 0.55 * winRate;
    } else if (ctx.style === 'solid') {
      const lossRate = wdl ? wdl[2] : Math.max(0, 1 - practicalScore - 0.2);
      styleScore = 0.44 * (1 - lossRate) + 0.24 * (1 - sharpness) + 0.32 * naturalness;
    } else if (ctx.style === 'simple') {
      const lowRisk = wdl ? 1 - wdl[2] : practicalScore;
      styleScore = 0.6 * naturalness + 0.2 * (1 - sharpness) + 0.2 * lowRisk;
    } else if (ctx.style === 'gm') {
      styleScore = specialistScore > 0 ? 0.62 * specialistScore + 0.23 * practicalScore + 0.15 * naturalness : 0.55 * practicalScore + 0.45 * naturalness;
    }

    // Elo-calibrated weights with strong theoretical/human prior across all styles
    const eloNorm = levelOf(ctx.elo);
    // The worse a move leaves us, the less its popularity makes up for what it gives away: small losses in a slightly worse
    // opening add up to lines that are no fun to play. In a sharp position both sides still have their chances
    const worse = Math.max(0, Math.min(1, (-10 - (evalCp ?? 0)) / 50)) * (1 - sharpness);
    const safetyPenalty = (safetyCpLoss / 100) * (0.24 + 0.26 * eloNorm + worse);
    const wPractical = 0.34;
    const wStyle = ctx.style === 'aggressive' || ctx.style === 'gm' ? 0.38 : 0.28;
    const wNatural = ctx.style === 'simple' ? 0.36 : ctx.style === 'aggressive' ? 0.2 : 0.32;
    const wSpec = ctx.style === 'gm' ? 0.2 : 0.08 * eloNorm;

    const totalScore =
      (rejected ? -10 : 0) +
      wPractical * practicalScore +
      wStyle * styleScore +
      wNatural * naturalness +
      wSpec * specialistScore -
      safetyPenalty -
      zeroGameNoveltyPenalty;

    const lastOppTo =
      ctx.lastOppUci && ctx.lastOppUci.length >= 4
        ? ((Number(ctx.lastOppUci[3]) - 1) << 4) | (ctx.lastOppUci.charCodeAt(2) - 97)
        : -1;
    const isCapture = Boolean(info.move & F_CAPTURE);
    const isRecapture = isCapture && moveTo(info.move) === lastOppTo;
    const movedVal = pieceVal[pos.board[moveFrom(info.move)] & 7] ?? 0;
    const capturedVal = pieceVal[pos.board[moveTo(info.move)] & 7] ?? 0;
    // Obvious captures/trades (same-square recaptures, pawn captures, or equal/winning-material trades) never earn □
    const isObviousCapture = isCapture && (isRecapture || movedVal <= 1 || capturedVal >= movedVal);

    const humanPriors: number[] = [];
    if (exp && expTotal >= 20) humanPriors.push(expFreq);
    if (humanMap.size > 0) humanPriors.push(humanP);
    if (leela) humanPriors.push(leelaP);
    const hasHumanPrior = humanPriors.length > 0;
    const maxHumanPrior = hasHumanPrior ? Math.max(...humanPriors) : 1;

    // Strict □ (only-move): >=120cp gap, NOT an obvious capture/trade, and genuinely non-obvious to humans (<35% prior)
    const isOnlyMove =
      !isObviousCapture &&
      hasSf &&
      sf !== undefined &&
      safetyCpLoss === 0 &&
      secondSfCp > -Infinity &&
      bestSfCp - secondSfCp >= 120 &&
      (hasHumanPrior ? maxHumanPrior < 0.35 : !isCapture && bestSfCp - secondSfCp >= 180);
    const pvUci = leelaPvMap.get(uci) ?? sf?.pvUci;
    const sfGap = secondSfCp > -Infinity ? bestSfCp - secondSfCp : 0;
    const refutation =
      !isObviousCapture &&
      hasSf &&
      sf !== undefined &&
      safetyCpLoss === 0 &&
      secondSfLine &&
      secondSfLine.uci !== uci &&
      sfGap >= 110 &&
      secondSfLine.pvUci.length >= 2 &&
      secondSfLine.pvUci[0] === secondSfLine.uci
        ? {
            altSan: secondSfLine.san,
            altUci: secondSfLine.uci,
            pvUci: secondSfLine.pvUci.slice(0, 4),
            lossCp: Math.round(sfGap),
            ...(secondSfLine.mate !== null && secondSfLine.mate < 0 ? { allowsMate: true } : {}),
          }
        : undefined;

    out.push({
      uci,
      san: info.san,
      totalScore: Math.round(totalScore * 10000) / 10000,
      ...(rejected ? { rejected } : {}),
      safetyCpLoss,
      evalCp,
      evalMate,
      practicalScore: Math.round(practicalScore * 1000) / 1000,
      naturalness: Math.round(naturalness * 1000) / 1000,
      sharpness: Math.round(sharpness * 1000) / 1000,
      styleScore: Math.round(styleScore * 1000) / 1000,
      specialistScore: Math.round(specialistScore * 1000) / 1000,
      wdl,
      explorerFreq: expFreq,
      explorerScore: exp ? exp.score : null,
      humanProb: humanP,
      dbCount: db?.count ?? 0,
      specialistCount: specCount,
      isOnlyMove,
      ...(isRecapture ? { isRecapture: true } : {}),
      ...(pvUci?.length ? { pvUci } : {}),
      ...(refutation ? { refutation } : {}),
    });
  }

  out.sort((a, b) => {
    const aRej = a.rejected ? 1 : 0;
    const bRej = b.rejected ? 1 : 0;
    if (aRej !== bRej) return aRej - bRej;
    return b.totalScore - a.totalScore;
  });

  return out;
}

/** A position as our side sees it. */
export interface Outlook {
  /** the engine's centipawns, our view */
  cp: number | null;
  sharpness: number;
}

/**
 * Our side stands worse, and the one who plays it will feel it: people of this level score under 45% from there. In 1,500 real
 * games of club players (1300 to 1900) that took more than half a pawn; strong players make more of a small minus.
 */
export function endsWorse({ cp }: Outlook, elo: number): boolean {
  return cp !== null && cp <= -Math.round(75 - 28 * levelOf(elo));
}

/**
 * The sign at the end of a line (10 =, 13 ∞, 14 ⩲, 15 ⩱, 16 ±, 17 ∓), written for the one who plays our side. The engine's
 * number alone would call many a sound opening worse from the first move to the last. While people of this level hold their own
 * from there, both sides have their chances: "=", or "∞" when it is sharp or half a pawn is missing.
 */
export function lineEndNag(end: Outlook, side: RepertoireSide, elo: number): number | null {
  const { cp, sharpness } = end;
  if (cp === null) return null;
  const white = side === 'white';
  if (cp >= 110) return white ? 16 : 17;
  if (cp >= 45) return white ? 14 : 15;
  if (cp <= -110) return white ? 17 : 16;
  if (endsWorse(end, elo)) return white ? 15 : 14;
  return cp <= -45 || sharpness >= 0.62 ? 13 : 10;
}
