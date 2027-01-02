/**
 * Signal 3: GM Specialist Finder aggregation logic (pure core module).
 * Given games from a local reference database reaching an opening position, identifies GMs/strong players
 * who specialize in that opening, their win/draw/loss scores, their preferred next moves, and winning model games.
 */
import type { GmModelGame, GmSpecialist, GmSpecialistMove, RepertoireSide } from './types.ts';

export interface SpecialistGameInput {
  id: number;
  whiteId: number;
  blackId: number;
  white: string;
  black: string;
  welo: number;
  belo: number;
  /** 1 = White win, 2 = Draw, 3 = Black win, 0 = Unknown */
  resultCode: number;
  result: string;
  /** YYYYMMDD integer (0 if unknown) */
  date: number;
  event: string;
  /** Continuation move played by the target side from the root position (optional) */
  nextUci?: string;
  nextSan?: string;
}

export interface SpecialistQueryOptions {
  side: RepertoireSide;
  /** Minimum Elo for a player to qualify (default 2500, auto-relaxes if DB has fewer elite games) */
  minElo?: number;
  /** Minimum games in this position (default adaptive based on sample size) */
  minGames?: number;
  /** Maximum number of specialists returned (default 8) */
  limit?: number;
  /** Maximum model games per specialist (default 4) */
  maxModelGames?: number;
}

interface PlayerBucket {
  playerId: number;
  name: string;
  maxElo: number;
  games: number;
  wins: number;
  draws: number;
  losses: number;
  lastYear: number;
  moves: Map<string, { uci: string; san: string; count: number; points: number }>;
  winningGames: GmModelGame[];
}

function pointsForSide(resultCode: number, side: RepertoireSide): { pts: number; w: number; d: number; l: number } {
  if (resultCode === 2) return { pts: 0.5, w: 0, d: 1, l: 0 };
  const won = (side === 'white' && resultCode === 1) || (side === 'black' && resultCode === 3);
  const lost = (side === 'white' && resultCode === 3) || (side === 'black' && resultCode === 1);
  if (won) return { pts: 1, w: 1, d: 0, l: 0 };
  if (lost) return { pts: 0, w: 0, d: 0, l: 1 };
  return { pts: 0.5, w: 0, d: 0, l: 0 };
}

/**
 * Aggregate strong specialists for `opts.side` from games reaching the opening position.
 * Uses adaptive thresholds when a database has modest size so users always get helpful model players.
 */
export function computeSpecialists(games: SpecialistGameInput[], opts: SpecialistQueryOptions): GmSpecialist[] {
  const limit = Math.max(1, Math.min(20, opts.limit ?? 8));
  const maxModels = Math.max(1, Math.min(10, opts.maxModelGames ?? 4));
  const requestedMinElo = opts.minElo ?? 2500;
  const requestedMinGames = opts.minGames;

  const runPass = (minElo: number, minGames: number): GmSpecialist[] => {
    const map = new Map<number, PlayerBucket>();
    for (const g of games) {
      const isWhite = opts.side === 'white';
      const playerId = isWhite ? g.whiteId : g.blackId;
      const name = (isWhite ? g.white : g.black).trim();
      const elo = isWhite ? g.welo : g.belo;
      if (!name || name === '?' || name.toLowerCase() === 'unknown') continue;
      if (minElo > 0 && elo < minElo) continue;

      let b = map.get(playerId);
      if (!b) {
        b = {
          playerId,
          name,
          maxElo: elo,
          games: 0,
          wins: 0,
          draws: 0,
          losses: 0,
          lastYear: 0,
          moves: new Map(),
          winningGames: [],
        };
        map.set(playerId, b);
      }
      if (elo > b.maxElo) b.maxElo = elo;
      b.games++;
      const { pts, w, d, l } = pointsForSide(g.resultCode, opts.side);
      b.wins += w;
      b.draws += d;
      b.losses += l;
      const year = g.date > 0 ? Math.floor(g.date / 10000) : 0;
      if (year > b.lastYear) b.lastYear = year;

      if (g.nextUci && g.nextSan) {
        const mv = b.moves.get(g.nextUci) ?? { uci: g.nextUci, san: g.nextSan, count: 0, points: 0 };
        mv.count++;
        mv.points += pts;
        b.moves.set(g.nextUci, mv);
      }

      if (w === 1) {
        b.winningGames.push({
          id: g.id,
          white: g.white,
          black: g.black,
          welo: g.welo,
          belo: g.belo,
          result: g.result,
          year,
          event: g.event,
        });
      }
    }

    const out: GmSpecialist[] = [];
    for (const b of map.values()) {
      if (b.games < minGames) continue;
      const decided = b.wins + b.draws + b.losses;
      const scorePct = decided > 0 ? Math.round(((b.wins + 0.5 * b.draws) / decided) * 1000) / 10 : 50;
      const topMoves: GmSpecialistMove[] = [...b.moves.values()]
        .sort((a, x) => x.count - a.count)
        .slice(0, 5)
        .map((m) => ({
          uci: m.uci,
          san: m.san,
          count: m.count,
          scorePct: Math.round((m.points / Math.max(1, m.count)) * 1000) / 10,
        }));
      b.winningGames.sort((a, x) => {
        const oppA = opts.side === 'white' ? a.belo : a.welo;
        const oppX = opts.side === 'white' ? x.belo : x.welo;
        return x.year !== a.year ? x.year - a.year : oppX - oppA;
      });
      out.push({
        playerId: b.playerId,
        name: b.name,
        maxElo: b.maxElo,
        games: b.games,
        wins: b.wins,
        draws: b.draws,
        losses: b.losses,
        scorePct,
        lastYear: b.lastYear,
        topMoves,
        modelGames: b.winningGames.slice(0, maxModels),
      });
    }

    // Rank specialists by volume * score quality * Elo relevance
    out.sort((a, b) => {
      const rankA = Math.log2(a.games + 1) * (0.65 + a.scorePct / 200) * (1 + Math.max(0, a.maxElo - 2200) / 2500);
      const rankB = Math.log2(b.games + 1) * (0.65 + b.scorePct / 200) * (1 + Math.max(0, b.maxElo - 2200) / 2500);
      return rankB - rankA;
    });
    return out.slice(0, limit);
  };

  if (requestedMinGames !== undefined) {
    return runPass(requestedMinElo, Math.max(1, requestedMinGames));
  }

  // Adaptive default ladder: prefer 2500+ GMs with high game count, relaxing gracefully on smaller DBs
  const defaultMinGames = games.length >= 2000 ? 25 : games.length >= 400 ? 10 : games.length >= 80 ? 4 : 2;
  const ladders: Array<[number, number]> = [
    [requestedMinElo, defaultMinGames],
    [requestedMinElo, Math.max(2, Math.floor(defaultMinGames / 2))],
    [Math.max(2200, requestedMinElo - 250), Math.max(2, Math.floor(defaultMinGames / 2))],
    [0, 2],
  ];
  for (const [elo, minG] of ladders) {
    const res = runPass(elo, minG);
    if (res.length >= 2 || (elo === 0 && res.length > 0)) return res;
  }
  return [];
}

/**
 * Convert chosen specialists' move preferences into a normalized bonus map (`uci` -> 0..1) for scoring.
 */
export function specialistMoveBonus(specialists: GmSpecialist[], selectedNames?: string[]): Map<string, { weight: number; count: number; names: string[] }> {
  const chosen =
    selectedNames && selectedNames.length
      ? specialists.filter((s) => selectedNames.some((n) => n.toLowerCase() === s.name.toLowerCase()))
      : specialists;
  const raw = new Map<string, { sum: number; count: number; names: string[] }>();
  for (const s of chosen) {
    const totalMoves = s.topMoves.reduce((acc, m) => acc + m.count, 0) || 1;
    for (const m of s.topMoves) {
      const share = m.count / totalMoves;
      const quality = Math.max(0.3, Math.min(1.2, m.scorePct / 60));
      const cur = raw.get(m.uci) ?? { sum: 0, count: 0, names: [] };
      cur.sum += share * quality;
      cur.count += m.count;
      if (!cur.names.includes(s.name)) cur.names.push(s.name);
      raw.set(m.uci, cur);
    }
  }
  let maxSum = 0;
  for (const v of raw.values()) if (v.sum > maxSum) maxSum = v.sum;
  const out = new Map<string, { weight: number; count: number; names: string[] }>();
  if (maxSum <= 0) return out;
  for (const [uci, v] of raw) {
    out.set(uci, { weight: Math.round((v.sum / maxSum) * 1000) / 1000, count: v.count, names: v.names });
  }
  return out;
}
