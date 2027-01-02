/**
 * Wave 3 Grandmaster Coach & Planner Superpowers for Ruru Assistant:
 * 1. `scout_opponent_weaknesses` - Deep White/Black opening repertoire + weak-ECO scouting report from local DBs.
 * 2. `build_mistake_puzzle_deck` - Turns the user's own recent blunders from My Games into a verified multi-game PGN drill DB (confirm-tier).
 * 3. `plan_otb_trip` - Smart OTB tournament trip planner with budget, norm/offer matching, and back-to-back combo detection.
 * 4. `compare_moves_deep` - Head-to-head candidate move comparison across Stockfish + Leela + Maia + Reference DB + color-coded board arrows.
 * 5. `audit_game_report` - Instant 3-phase (Opening/Middlegame/Endgame) ACPL diagnostic on the active game + jump & arrows on the #1 turning point.
 */
import crypto from 'node:crypto';
import { BLACK, Position, START_FEN, WHITE, moveFrom, moveTo } from '../../core/chess.ts';
import { decodeGame } from '../../core/codec.ts';
import {
  DEFAULT_OTB_FILTERS,
  cardPrizeSummary,
  filterOtbTournaments,
  isTournamentPast,
  isTournamentStarted,
  localIsoDate,
  tournamentFeeRangeEur,
  type OtbFilters,
  type OtbTitle,
  type OtbTournament,
} from '../../core/otb.ts';
import { parseGames } from '../../core/pgn.ts';
import { evalToCp, resolveUserNames } from '../../core/repertoire/index.ts';
import type { AssistantShapeColor, AssistantUiAction, ConfirmationCard } from '../../core/assistant/types.ts';
import { GF_DELETED, type SearchCriteria } from '../db/store.ts';
import { treeQuery } from '../db/treePool.ts';
import type { Library } from '../library.ts';
import { loadOtbCatalog } from '../otb.ts';
import { findLeelaEngine, findStockfishEngine } from '../repertoire.ts';
import { RESULT_TEXT } from '../text.ts';
import { noDb, resolveDb, sideOfUser } from './dbOtbTools.ts';
import type { AssistantServices, RegisteredTool, ToolRunContext } from './registry.ts';

const OTB_TITLES = new Set<OtbTitle>(['GM', 'IM', 'FM', 'CM', 'WGM', 'WIM', 'WFM', 'WCM']);

const REGION_TO_COUNTRIES: Record<string, string[]> = {
  balkans: ['GR', 'BG', 'RS', 'RO', 'HR', 'SI', 'BA', 'MK', 'AL', 'ME', 'TR'],
  βαλκανια: ['GR', 'BG', 'RS', 'RO', 'HR', 'SI', 'BA', 'MK', 'AL', 'ME', 'TR'],
  mediterranean: ['GR', 'CY', 'IT', 'ES', 'FR', 'HR', 'PT', 'TR', 'MT'],
  μεσογειος: ['GR', 'CY', 'IT', 'ES', 'FR', 'HR', 'PT', 'TR', 'MT'],
  central: ['DE', 'AT', 'CH', 'CZ', 'HU', 'PL', 'SK', 'SI'],
  europe: ['GR', 'CY', 'DE', 'ES', 'FR', 'IT', 'GB', 'AT', 'CH', 'NL', 'PL', 'CZ', 'HU', 'RS', 'BG', 'RO', 'HR', 'PT', 'NO', 'SE', 'DK', 'BE', 'SI', 'SK', 'IE', 'FI'],
  ευρωπη: ['GR', 'CY', 'DE', 'ES', 'FR', 'IT', 'GB', 'AT', 'CH', 'NL', 'PL', 'CZ', 'HU', 'RS', 'BG', 'RO', 'HR', 'PT', 'NO', 'SE', 'DK', 'BE', 'SI', 'SK', 'IE', 'FI'],
};

const COUNTRY_NAME_TO_ISO: Record<string, string> = {
  greece: 'GR',
  hellas: 'GR',
  ελλαδα: 'GR',
  cyprus: 'CY',
  κυπρος: 'CY',
  germany: 'DE',
  γερμανια: 'DE',
  spain: 'ES',
  ισπανια: 'ES',
  france: 'FR',
  γαλλια: 'FR',
  italy: 'IT',
  ιταλια: 'IT',
  england: 'GB',
  uk: 'GB',
  αγγλια: 'GB',
  usa: 'US',
  ηπα: 'US',
  austria: 'AT',
  αυστρια: 'AT',
  switzerland: 'CH',
  ελβετια: 'CH',
  netherlands: 'NL',
  ολλανδια: 'NL',
  poland: 'PL',
  πολωνια: 'PL',
  czechia: 'CZ',
  τσεχια: 'CZ',
  hungary: 'HU',
  ουγγαρια: 'HU',
  serbia: 'RS',
  σερβια: 'RS',
  bulgaria: 'BG',
  βουλγαρια: 'BG',
  romania: 'RO',
  ρουμανια: 'RO',
  turkey: 'TR',
  τουρκια: 'TR',
  croatia: 'HR',
  κροατια: 'HR',
  portugal: 'PT',
  πορτογαλια: 'PT',
  norway: 'NO',
  νορβηγια: 'NO',
  sweden: 'SE',
  σουηδια: 'SE',
};

function normText(s: string): string {
  return s
    .trim()
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');
}

function pushUi(ctx: ToolRunContext, ...actions: AssistantUiAction[]): void {
  if (!ctx.uiActions) ctx.uiActions = [];
  ctx.uiActions.push(...actions);
}

function winProbFromCp(cp: number): number {
  const clamped = Math.max(-2000, Math.min(2000, cp));
  return 1 / (1 + Math.exp(-0.00368208 * clamped));
}

function formatYear(dateNum: number): string {
  const y = Math.floor((dateNum || 0) / 10000);
  return y > 0 ? String(y) : '';
}

export interface BackToBackTripPair {
  first: { id: string; title: string; country: string | null; city: string | null; startDate: string; endDate: string; feeEur: number | null; norms: boolean | null };
  second: { id: string; title: string; country: string | null; city: string | null; startDate: string; endDate: string; feeEur: number | null; norms: boolean | null };
  sameCountry: boolean;
  gapDays: number;
  combinedFeeEur: number | null;
}

function isoDaysDiff(a: string, b: string): number {
  const ta = Date.parse(`${a}T00:00:00Z`);
  const tb = Date.parse(`${b}T00:00:00Z`);
  if (!Number.isFinite(ta) || !Number.isFinite(tb)) return 999;
  return Math.round((tb - ta) / 86_400_000);
}

/**
 * Pure helper: detect back-to-back tournament pairs where the 2nd tournament begins 0..maxGapDays after the 1st ends
 * in the same country (prioritized) or across the filtered trip region.
 */
export function findBackToBackTrips(tournaments: OtbTournament[], maxGapDays = 4): BackToBackTripPair[] {
  const dated = tournaments
    .filter((t) => Boolean(t.dates.start_date))
    .map((t) => ({
      t,
      start: t.dates.start_date!,
      end: t.dates.end_date || t.dates.start_date!,
    }))
    .sort((a, b) => a.start.localeCompare(b.start));

  const pairs: BackToBackTripPair[] = [];
  for (let i = 0; i < dated.length; i++) {
    const a = dated[i];
    for (let j = i + 1; j < dated.length; j++) {
      const b = dated[j];
      if (a.t.id === b.t.id) continue;
      const gap = isoDaysDiff(a.end, b.start);
      if (gap < 0) continue;
      if (gap > maxGapDays) break;
      const sameCountry = Boolean(a.t.location.country_code && a.t.location.country_code === b.t.location.country_code);
      const feeA = tournamentFeeRangeEur(a.t);
      const feeB = tournamentFeeRangeEur(b.t);
      const fA = feeA.isFree ? 0 : feeA.min;
      const fB = feeB.isFree ? 0 : feeB.min;
      pairs.push({
        first: {
          id: a.t.id,
          title: a.t.title_en || a.t.title,
          country: a.t.location.country_code,
          city: a.t.location.city,
          startDate: a.start,
          endDate: a.end,
          feeEur: fA,
          norms: a.t.rating.norms_possible,
        },
        second: {
          id: b.t.id,
          title: b.t.title_en || b.t.title,
          country: b.t.location.country_code,
          city: b.t.location.city,
          startDate: b.start,
          endDate: b.end,
          feeEur: fB,
          norms: b.t.rating.norms_possible,
        },
        sameCountry,
        gapDays: gap,
        combinedFeeEur: fA !== null && fB !== null ? fA + fB : null,
      });
      if (pairs.length >= 40) break;
    }
    if (pairs.length >= 40) break;
  }

  pairs.sort((x, y) => {
    if (x.sameCountry !== y.sameCountry) return x.sameCountry ? -1 : 1;
    if (x.gapDays !== y.gapDays) return x.gapDays - y.gapDays;
    return x.first.startDate.localeCompare(y.first.startDate);
  });
  return pairs.slice(0, 6);
}

export interface OpponentEcoStat {
  eco: string;
  games: number;
  wins: number;
  draws: number;
  losses: number;
  scorePct: number;
  sampleFirstMoves: string[];
}

export interface OpponentScoutingReport {
  dbId: string;
  dbName: string;
  playerQuery: string;
  canonicalName: string;
  totalGames: number;
  sampledGames: number;
  asWhite: { games: number; wins: number; draws: number; losses: number; scorePct: number; firstMoves: Array<{ move: string; games: number; scorePct: number }>; topEcos: OpponentEcoStat[]; weakestEcos: OpponentEcoStat[] };
  asBlack: { games: number; wins: number; draws: number; losses: number; scorePct: number; vsWhiteFirstMove: Array<{ vsMove: string; games: number; scorePct: number; topReplies: string[] }>; topEcos: OpponentEcoStat[]; weakestEcos: OpponentEcoStat[] };
  recentLosses: Array<{ gameId: number; side: 'white' | 'black'; opponent: string; eco: string; year: string; result: string; event: string }>;
}

/** Pure deterministic opponent scouting report over a local GameDatabase. */
export function buildOpponentScoutingReport(
  lib: Library,
  opts: { playerName: string; dbId?: string; dbName?: string; minYear?: number; maxSample?: number },
): OpponentScoutingReport | null {
  const target = resolveDb(lib, { dbId: opts.dbId, dbName: opts.dbName, preferIndexed: true });
  if (!target) return null;
  const h = lib.handle(target.id);

  // Chess databases store names as "Last, First" (e.g. "Sarana, Alexey").
  // Automatically try "First Last" -> "Last, First" -> "Last" so natural prompts always hit on the first call!
  const rawName = opts.playerName.trim();
  const candidates: string[] = [rawName];
  if (!rawName.includes(',')) {
    const parts = rawName.split(/\s+/).filter(Boolean);
    if (parts.length >= 2) {
      const last = parts[parts.length - 1];
      const first = parts.slice(0, -1).join(' ');
      candidates.push(`${last}, ${first}`);
      candidates.push(last);
    }
  }

  let matchedQuery = rawName;
  let ids: Int32Array = new Int32Array(0);
  for (const cand of candidates) {
    const criteria: SearchCriteria = {
      deleted: false,
      player: cand,
      ...(opts.minYear ? { yearFrom: opts.minYear } : {}),
    };
    const found = h.db.search(criteria);
    if (found.length > ids.length) {
      ids = found;
      matchedQuery = cand;
      if (ids.length >= 10) break;
    }
  }
  if (!ids.length) return null;

  const sampleCap = Math.max(20, Math.min(400, opts.maxSample ?? 250));
  const recentIds = Array.from(ids).reverse().slice(0, sampleCap);
  const rows = h.db.rows(recentIds).filter((r) => !(r.flags & GF_DELETED));
  const qTokens = normText(matchedQuery)
    .split(/[^a-z0-9\u0370-\u03ff\u0400-\u04ff]+/i)
    .filter((t) => t.length >= 2);
  const matchesPlayerName = (name: string): boolean => {
    const n = normText(name);
    return qTokens.length > 0 ? qTokens.every((tok) => n.includes(tok)) : n.includes(normText(matchedQuery));
  };

  const nameCounts = new Map<string, number>();
  const wTot = { games: 0, wins: 0, draws: 0, losses: 0 };
  const bTot = { games: 0, wins: 0, draws: 0, losses: 0 };

  type EcoAcc = { eco: string; games: number; wins: number; draws: number; losses: number; moves: Map<string, number> };
  const wEcos = new Map<string, EcoAcc>();
  const bEcos = new Map<string, EcoAcc>();
  const wFirst = new Map<string, { games: number; score: number }>();
  const bVsFirst = new Map<string, { games: number; score: number; replies: Map<string, number> }>();
  const recentLosses: OpponentScoutingReport['recentLosses'] = [];

  for (let idx = 0; idx < rows.length; idx++) {
    const r = rows[idx];
    const isW = matchesPlayerName(r.white);
    const isB = matchesPlayerName(r.black);
    if (!isW && !isB) continue;
    const matchedName = isW ? r.white : r.black;
    nameCounts.set(matchedName, (nameCounts.get(matchedName) ?? 0) + 1);

    // Inspect first 2 plies on up to 120 most recent games so White 1st move & Black replies are exact
    let firstWhiteSan = '';
    let firstBlackSan = '';
    if (idx < 120) {
      const md = h.db.moveData(r.id);
      if (md && md.tokens.length >= 1) {
        const g = decodeGame(md.tokens.slice(0, 6), null, md.fen ?? START_FEN);
        const main = g.mainline();
        if (main[0]) firstWhiteSan = main[0].san;
        if (main[1]) firstBlackSan = main[1].san;
      }
    }

    const eco = (r.eco || '?').trim() || '?';
    const addSide = (side: 'white' | 'black') => {
      const tot = side === 'white' ? wTot : bTot;
      const ecoMap = side === 'white' ? wEcos : bEcos;
      tot.games++;
      let score = 0.5;
      if ((side === 'white' && r.result === 1) || (side === 'black' && r.result === 3)) {
        tot.wins++;
        score = 1;
      } else if (r.result === 2) {
        tot.draws++;
        score = 0.5;
      } else if ((side === 'white' && r.result === 3) || (side === 'black' && r.result === 1)) {
        tot.losses++;
        score = 0;
        if (recentLosses.length < 5) {
          recentLosses.push({
            gameId: r.id,
            side,
            opponent: side === 'white' ? r.black : r.white,
            eco,
            year: formatYear(r.date),
            result: RESULT_TEXT[r.result] ?? '*',
            event: r.event || '',
          });
        }
      } else {
        tot.games--;
        return;
      }

      const acc = ecoMap.get(eco) ?? { eco, games: 0, wins: 0, draws: 0, losses: 0, moves: new Map<string, number>() };
      acc.games++;
      if (score === 1) acc.wins++;
      else if (score === 0.5) acc.draws++;
      else acc.losses++;
      if (firstWhiteSan) {
        const pair = firstBlackSan ? `1.${firstWhiteSan} ${firstBlackSan}` : `1.${firstWhiteSan}`;
        acc.moves.set(pair, (acc.moves.get(pair) ?? 0) + 1);
      }
      ecoMap.set(eco, acc);

      if (side === 'white' && firstWhiteSan) {
        const f = wFirst.get(firstWhiteSan) ?? { games: 0, score: 0 };
        f.games++;
        f.score += score;
        wFirst.set(firstWhiteSan, f);
      } else if (side === 'black' && firstWhiteSan && firstBlackSan) {
        const f = bVsFirst.get(firstWhiteSan) ?? { games: 0, score: 0, replies: new Map<string, number>() };
        f.games++;
        f.score += score;
        f.replies.set(firstBlackSan, (f.replies.get(firstBlackSan) ?? 0) + 1);
        bVsFirst.set(firstWhiteSan, f);
      }
    };

    if (isW) addSide('white');
    if (isB) addSide('black');
  }

  const canonicalName = [...nameCounts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? opts.playerName;
  const pct = (w: number, d: number, n: number) => (n ? Math.round(((w + 0.5 * d) / n) * 1000) / 10 : 0);
  const finalizeEcos = (map: Map<string, EcoAcc>) => {
    const all: OpponentEcoStat[] = [...map.values()].map((a) => ({
      eco: a.eco,
      games: a.games,
      wins: a.wins,
      draws: a.draws,
      losses: a.losses,
      scorePct: pct(a.wins, a.draws, a.games),
      sampleFirstMoves: [...a.moves.entries()]
        .sort((x, y) => y[1] - x[1])
        .slice(0, 2)
        .map(([m]) => m),
    }));
    const topEcos = [...all].sort((a, b) => b.games - a.games).slice(0, 6);
    const minWeak = all.some((e) => e.games >= 4) ? 4 : all.some((e) => e.games >= 2) ? 2 : 1;
    const weakestEcos = all
      .filter((e) => e.games >= minWeak && e.eco !== '?')
      .sort((a, b) => a.scorePct - b.scorePct || b.games - a.games)
      .slice(0, 5);
    return { topEcos, weakestEcos };
  };

  const wFin = finalizeEcos(wEcos);
  const bFin = finalizeEcos(bEcos);

  return {
    dbId: target.id,
    dbName: target.name,
    playerQuery: opts.playerName,
    canonicalName,
    totalGames: ids.length,
    sampledGames: wTot.games + bTot.games,
    asWhite: {
      ...wTot,
      scorePct: pct(wTot.wins, wTot.draws, wTot.games),
      firstMoves: [...wFirst.entries()]
        .sort((a, b) => b[1].games - a[1].games)
        .slice(0, 5)
        .map(([move, s]) => ({ move: `1.${move}`, games: s.games, scorePct: Math.round((s.score / s.games) * 1000) / 10 })),
      ...wFin,
    },
    asBlack: {
      ...bTot,
      scorePct: pct(bTot.wins, bTot.draws, bTot.games),
      vsWhiteFirstMove: [...bVsFirst.entries()]
        .sort((a, b) => b[1].games - a[1].games)
        .slice(0, 4)
        .map(([vsMove, s]) => ({
          vsMove: `1.${vsMove}`,
          games: s.games,
          scorePct: Math.round((s.score / s.games) * 1000) / 10,
          topReplies: [...s.replies.entries()]
            .sort((x, y) => y[1] - x[1])
            .slice(0, 3)
            .map(([rep, cnt]) => `${rep} (${cnt})`),
        })),
      ...bFin,
    },
    recentLosses,
  };
}

function pgnFromFenPv(
  fen: string,
  pvSans: string[],
  headers: Record<string, string>,
  comment: string,
): string {
  const pos = Position.fromFen(fen);
  const parts: string[] = [];
  for (let i = 0; i < pvSans.length; i++) {
    const mv = pos.parseSan(pvSans[i]);
    if (!mv) break;
    const san = pos.san(mv);
    if (pos.turn === WHITE) {
      parts.push(`${pos.fullmove}. ${san}`);
    } else if (i === 0) {
      parts.push(`${pos.fullmove}... ${san}`);
    } else {
      parts.push(san);
    }
    if (i === 0 && comment) {
      parts.push(`{${comment.replace(/[{}]/g, '')}}`);
    }
    pos.makeMove(mv);
  }
  const hdrLines = Object.entries({ ...headers, SetUp: '1', FEN: fen, Result: '*' }).map(([k, v]) => `[${k} "${v.replace(/"/g, "'")}"]`);
  return `${hdrLines.join('\n')}\n\n${parts.join(' ')} *`;
}

export function createCoachTools(services: AssistantServices): RegisteredTool[] {
  const { lib, analysis, human } = services;

  return [
    {
      tier: 'read',
      labelEl: 'Scouting αντιπάλου',
      labelEn: 'Scout opponent',
      schema: {
        name: 'scout_opponent_weaknesses',
        description:
          'Builds a concrete opponent scouting report from the local reference database: their favorite White first moves, Black replies vs 1.e4 and 1.d4, exact ECO winrates, lowest-scoring vulnerable openings, and recent losses. Optionally opens Prepare for Opponent or opens their latest loss directly on the board.',
        parameters: {
          type: 'object',
          properties: {
            playerName: { type: 'string', description: 'Opponent name (e.g. "Sarana", "Carlsen", "Papadopoulos")' },
            dbName: { type: 'string', description: 'Optional database name (defaults to indexed reference database)' },
            dbId: { type: 'string', description: 'Optional exact database ID' },
            minYear: { type: 'number', description: 'Optional minimum year for recent repertoire focus (e.g. 2022)' },
            openPrepTab: { type: 'boolean', description: 'If true, also launches the Prepare for Opponent screen for this player' },
            openRecentLoss: { type: 'boolean', description: 'If true, opens one of their recent losses on the board' },
            lossSide: { type: 'string', enum: ['white', 'black', 'any'], description: 'Optional side filter when opening a recent loss (default "any")' },
          },
          required: ['playerName'],
        },
      },
      execute: async (args, ctx) => {
        const playerName = String(args.playerName ?? '').trim();
        if (!playerName) return { ok: false, error: 'playerName is required.' };
        const minYear = typeof args.minYear === 'number' && Number.isFinite(args.minYear) ? Math.round(args.minYear) : undefined;
        const report = buildOpponentScoutingReport(lib, {
          playerName,
          dbId: typeof args.dbId === 'string' ? args.dbId : undefined,
          dbName: typeof args.dbName === 'string' ? args.dbName : undefined,
          minYear,
        });
        if (!report) {
          if (!resolveDb(lib, { dbId: args.dbId, dbName: args.dbName, preferIndexed: true })) return noDb(lib, args.dbId, args.dbName);
          return { ok: false, error: `No games found for "${playerName}" in the local database.` };
        }
        if (args.openPrepTab === true) {
          pushUi(ctx, { kind: 'start_prep', name: report.canonicalName });
        }
        const lossSide = args.lossSide === 'white' || args.lossSide === 'black' ? args.lossSide : 'any';
        const chosenLoss =
          (lossSide !== 'any' ? report.recentLosses.find((l) => l.side === lossSide) : undefined) ?? report.recentLosses[0];
        if (args.openRecentLoss === true && chosenLoss) {
          const title = chosenLoss.side === 'white' ? `${report.canonicalName} - ${chosenLoss.opponent}` : `${chosenLoss.opponent} - ${report.canonicalName}`;
          pushUi(ctx, { kind: 'open_db_game', dbId: report.dbId, gameId: chosenLoss.gameId, title });
        }
        return {
          ok: true,
          ...report,
          openedPrepTab: args.openPrepTab === true,
          openedRecentLoss: args.openRecentLoss === true && Boolean(chosenLoss),
          ...(args.openRecentLoss === true && chosenLoss ? { openedLossGame: chosenLoss } : {}),
        };
      },
    },
    {
      tier: 'confirm',
      labelEl: 'Πακέτο ασκήσεων λαθών',
      labelEn: 'Personal blunder deck',
      schema: {
        name: 'build_mistake_puzzle_deck',
        description:
          'The user wants to solve or retry their own mistakes ("puzzles from my mistakes", "let me retry my blunders"). Scans the user\'s recent games in My Games with Stockfish, extracts their biggest concrete tactical turning-point blunders, builds a valid multi-game PGN training/Woodpecker puzzle deck with verified solutions, and emits a 1-click Confirmation Card to save it as a new local puzzle database (never writes without user approval).',
        parameters: {
          type: 'object',
          properties: {
            count: { type: 'number', description: 'Number of puzzles to extract (2-8, default 5)' },
            dbName: { type: 'string', description: 'Optional games database name (defaults to My Games)' },
            deckName: { type: 'string', description: 'Optional custom name for the new puzzle database' },
            playerName: { type: 'string', description: 'Optional player username (auto-detected if omitted)' },
            openFirstOnBoard: { type: 'boolean', description: 'If true, also loads the #1 hardest puzzle onto the board right now' },
          },
          required: [],
        },
      },
      execute: async (args, ctx) => {
        const target = resolveDb(lib, { dbName: args.dbName, preferMyGames: true });
        if (!target) return noDb(lib, args.dbName);
        const sf = findStockfishEngine(lib.settings.engines, lib.settings.defaultEngine);
        if (!sf || !analysis?.evaluate) {
          return { ok: false, error: 'Stockfish is not installed locally to generate tactical drills.' };
        }

        const count = Math.max(2, Math.min(8, Math.round(Number(args.count) || 5)));
        const h = lib.handle(target.id);
        const rows = h.db.db
          .prepare(
            `SELECT g.id, pw.name AS white, pb.name AS black, g.result, g.date, ev.name AS event
             FROM games g
             JOIN players pw ON pw.id = g.white
             JOIN players pb ON pb.id = g.black
             JOIN events ev ON ev.id = g.event
             WHERE (g.flags & ${GF_DELETED}) = 0 AND g.plies >= 12 AND g.result IN (1, 2, 3)
             ORDER BY g.date DESC, g.id DESC
             LIMIT 30`,
          )
          .all() as Array<{ id: number; white: string; black: string; result: number; date: number; event: string }>;

        if (!rows.length) return { ok: false, error: `No completed games found in "${target.name}".` };

        const explicitNames: string[] = [];
        if (typeof args.playerName === 'string' && args.playerName.trim()) explicitNames.push(args.playerName.trim());
        if (!explicitNames.length && lib.settings.myGames) {
          if (lib.settings.myGames.lichess) explicitNames.push(lib.settings.myGames.lichess);
          if (lib.settings.myGames.chesscom) explicitNames.push(lib.settings.myGames.chesscom);
        }
        const userNames = resolveUserNames(rows, explicitNames);
        const userSet = new Set(userNames);

        // Prioritize losses and draws first
        const prioritized = rows
          .map((r) => {
            const wIs = userSet.has(r.white.trim().toLowerCase());
            const bIs = userSet.has(r.black.trim().toLowerCase());
            const side: 'white' | 'black' = wIs ? 'white' : bIs ? 'black' : 'white';
            const isLoss = (r.result === 3 && side === 'white') || (r.result === 1 && side === 'black');
            const isDraw = r.result === 2;
            return { r, side, rank: isLoss ? 0 : isDraw ? 1 : 2 };
          })
          .sort((a, b) => a.rank - b.rank)
          .slice(0, 12);

        interface ExtractedDrill {
          gameId: number;
          white: string;
          black: string;
          side: 'white' | 'black';
          ply: number;
          moveLabel: string;
          playedSan: string;
          bestMoveSan: string;
          pvSans: string[];
          dropCp: number;
          dropProb: number;
          fenBefore: string;
        }

        const drills: ExtractedDrill[] = [];
        let evalBudget = 44;

        for (const item of prioritized) {
          if (ctx.signal?.aborted || evalBudget <= 2 || drills.length >= count + 2) break;
          const md = h.db.moveData(item.r.id);
          if (!md) continue;
          const game = decodeGame(md.tokens, null, md.fen ?? START_FEN);
          const main = game.mainline();
          const userColor = item.side === 'white' ? WHITE : BLACK;
          let bestSpot: ExtractedDrill | null = null;

          // Sample key user turns (plies 6..44, step 2 plies per user turn) to stay super fast (~3-4s total)
          let parent = game.root;
          for (let i = 0; i < Math.min(main.length, 46); i++) {
            const node = main[i];
            if (evalBudget <= 1 || ctx.signal?.aborted) break;
            const posBefore = parent.position();
            if (node.ply >= 6 && posBefore.turn === userColor && posBefore.legalMoves().length > 1) {
              try {
                evalBudget--;
                const evBefore = await analysis.evaluate(sf.id, parent.fen, { depth: 9, movetime: 60 }, {}, false, 1);
                const topB = evBefore.lines[0];
                if (topB && topB.san[0] && topB.san[0] !== node.san) {
                  const wBefore = evalToCp(topB.cp, topB.mate);
                  const uBefore = item.side === 'white' ? wBefore : -wBefore;
                  if (uBefore >= -220) {
                    evalBudget--;
                    const evAfter = await analysis.evaluate(sf.id, node.fen, { depth: 9, movetime: 60 }, {}, false, 1);
                    const topA = evAfter.lines[0];
                    if (topA) {
                      const wAfter = evalToCp(topA.cp, topA.mate);
                      const uAfter = item.side === 'white' ? wAfter : -wAfter;
                      const dropCp = uBefore - uAfter;
                      const dropProb = winProbFromCp(uBefore) - winProbFromCp(uAfter);
                      if (dropCp >= 160 && (!bestSpot || dropProb > bestSpot.dropProb)) {
                        const mn = Math.ceil(node.ply / 2);
                        bestSpot = {
                          gameId: item.r.id,
                          white: item.r.white,
                          black: item.r.black,
                          side: item.side,
                          ply: node.ply,
                          moveLabel: `${mn}${item.side === 'white' ? '.' : '...'} ${node.san}`,
                          playedSan: node.san,
                          bestMoveSan: topB.san[0],
                          pvSans: topB.san.slice(0, 6),
                          dropCp,
                          dropProb,
                          fenBefore: parent.fen,
                        };
                      }
                    }
                  }
                }
              } catch {
                // continue scanning
              }
            }
            parent = node;
          }

          if (bestSpot) drills.push(bestSpot);
        }

        if (!drills.length) {
          return { ok: false, error: 'No major tactical blunders (>= 1.6 pawns) were found in the scanned recent games.' };
        }

        drills.sort((a, b) => b.dropProb - a.dropProb || b.dropCp - a.dropCp);
        const picked = drills.slice(0, count);
        for (const d of picked) ctx.seenFens.add(d.fenBefore);

        const pgnChunks = picked.map((d, idx) =>
          pgnFromFenPv(
            d.fenBefore,
            d.pvSans,
            {
              Event: `Personal Tactics Drill #${idx + 1}`,
              White: d.white,
              Black: d.black,
              Date: localIsoDate().replace(/-/g, '.'),
              Round: String(idx + 1),
            },
            `Game move: ${d.moveLabel} (cost ${(d.dropCp / 100).toFixed(1)} pawns). Best: ${d.bestMoveSan}.`,
          ),
        );
        const combinedPgn = pgnChunks.join('\n\n') + '\n';
        const deckName =
          typeof args.deckName === 'string' && args.deckName.trim()
            ? args.deckName.trim().slice(0, 80)
            : ctx.lang === 'el'
              ? `Ασκήσεις από τα λάθη μου (${localIsoDate()})`
              : `My Blunder Drills (${localIsoDate()})`;

        const card: ConfirmationCard = {
          id: crypto.randomUUID().slice(0, 10),
          kind: 'create_database',
          titleEl: 'Αποθήκευση πακέτου ασκήσεων',
          titleEn: 'Save personal puzzle deck',
          summaryEl: `${deckName} (${picked.length} ασκήσεις από τα δικά σου λάθη με λύσεις Stockfish)`,
          summaryEn: `${deckName} (${picked.length} puzzles from your own mistakes with Stockfish solutions)`,
          payload: { name: deckName, pgn: combinedPgn },
          status: 'pending',
        };
        ctx.confirmations.push(card);

        if (args.openFirstOnBoard === true && picked[0]) {
          ctx.virtualFen = picked[0].fenBefore;
          pushUi(ctx, {
            kind: 'load_game',
            fen: picked[0].fenBefore,
            orientation: picked[0].side,
            newTab: true,
            title: ctx.lang === 'el' ? 'Άσκηση #1 από τα λάθη μου' : 'Personal Drill #1',
          });
        }

        return {
          ok: true,
          queuedForConfirmation: true,
          cardId: card.id,
          deckName,
          puzzleCount: picked.length,
          ...(picked.length < count ? { note: `Only ${picked.length} of the ${count} asked for: no more clear mistakes were found.` } : {}),
          scannedGames: prioritized.length,
          puzzles: picked.map((d, i) => ({
            index: i + 1,
            game: `${d.white} vs ${d.black}`,
            side: d.side,
            playedMove: d.moveLabel,
            bestMove: d.bestMoveSan,
            dropPawns: Math.round(d.dropCp / 10) / 10,
          })),
        };
      },
    },
    {
      tier: 'read',
      labelEl: 'Πλάνο ταξιδιού OTB',
      labelEn: 'OTB trip planner',
      schema: {
        name: 'plan_otb_trip',
        description:
          'Smart OTB chess trip planner: matches upcoming tournaments by country or region ("Europe", "Balkans", "Mediterranean", or ISO/country names), budget (maxFeeEur), dates, IM/GM norms, personal Elo/title offers, and automatically discovers back-to-back tournament pairs (0-4 days apart) so the player can play 2 events in one trip. Applies filters in the OTB tab and always reminds to verify the official brochure.',
        parameters: {
          type: 'object',
          properties: {
            countries: {
              type: 'array',
              items: { type: 'string' },
              description: 'Country names, ISO-2 codes, or region names like ["Greece", "Serbia"] or ["Balkans"] or ["Europe"]',
            },
            region: { type: 'string', description: 'Optional region shorthand: "Europe", "Balkans", "Mediterranean", "Central"' },
            dateFrom: { type: 'string', description: 'Earliest start date YYYY-MM-DD' },
            dateTo: { type: 'string', description: 'Latest start date YYYY-MM-DD' },
            maxFeeEur: { type: 'number', description: 'Maximum standard entry fee in EUR' },
            timeControl: { type: 'string', enum: ['all', 'classical', 'rapid', 'blitz', 'mixed'], description: 'Time control (default "all")' },
            normsOnly: { type: 'boolean', description: 'Only norm tournaments (GM/IM norms)' },
            myElo: { type: 'number', description: 'Player Elo for personal offers' },
            myTitle: { type: 'string', description: 'Player FIDE title (GM, IM, FM, CM, WGM, WIM, WFM, WCM)' },
            myAge: { type: 'number', description: 'Player age for youth/senior discounts' },
            offersForMe: { type: 'boolean', description: 'Only tournaments with free entry, accommodation, or discounts for this player' },
            freeAccommodationForMe: { type: 'boolean', description: 'Only tournaments with free accommodation for this player' },
            backToBack: { type: 'boolean', description: 'Find back-to-back tournament pairs 0-4 days apart (default true)' },
            openOtbTab: { type: 'boolean', description: 'Apply filters in OTB Tournaments UI (default true)' },
          },
          required: [],
        },
      },
      execute: async (args, ctx) => {
        const catalog = await loadOtbCatalog();
        const expanded = new Set<string>();
        const addRaw = (raw: string) => {
          const n = normText(raw);
          if (!n) return;
          if (REGION_TO_COUNTRIES[n]) {
            for (const c of REGION_TO_COUNTRIES[n]) expanded.add(c);
            return;
          }
          if (/^[a-z]{2}$/.test(n)) {
            expanded.add(n.toUpperCase());
            return;
          }
          if (COUNTRY_NAME_TO_ISO[n]) expanded.add(COUNTRY_NAME_TO_ISO[n]);
        };
        if (typeof args.region === 'string') addRaw(args.region);
        if (Array.isArray(args.countries)) {
          for (const c of args.countries) addRaw(String(c ?? ''));
        }
        const countries = [...expanded];
        const rawTitle = typeof args.myTitle === 'string' ? args.myTitle.trim().toUpperCase() : '';
        const myTitle: OtbTitle | null = OTB_TITLES.has(rawTitle as OtbTitle) ? (rawTitle as OtbTitle) : null;
        const tc: OtbFilters['timeControl'] =
          args.timeControl === 'classical' || args.timeControl === 'rapid' || args.timeControl === 'blitz' || args.timeControl === 'mixed'
            ? args.timeControl
            : 'all';

        const filters: OtbFilters = {
          ...DEFAULT_OTB_FILTERS,
          countries,
          timeControl: tc,
          normsOnly: args.normsOnly === true,
          maxFeeEur: typeof args.maxFeeEur === 'number' && Number.isFinite(args.maxFeeEur) ? args.maxFeeEur : null,
          dateFrom: typeof args.dateFrom === 'string' ? args.dateFrom.trim() : '',
          dateTo: typeof args.dateTo === 'string' ? args.dateTo.trim() : '',
          myElo: typeof args.myElo === 'number' && Number.isFinite(args.myElo) ? Math.round(args.myElo) : null,
          myTitle,
          myAge: typeof args.myAge === 'number' && Number.isFinite(args.myAge) ? Math.round(args.myAge) : null,
          isWoman: Boolean(myTitle?.startsWith('W')),
          offersForMe: args.offersForMe === true,
          freeAccommodationForMe: args.freeAccommodationForMe === true,
          sort: 'soonest',
        };

        const today = localIsoDate();
        const upcoming = catalog.tournaments.filter((t) => Boolean(t.dates.start_date) && !isTournamentPast(t, today) && !isTournamentStarted(t, today));
        const matches = filterOtbTournaments(upcoming, filters, new Set(), today);
        const combos = args.backToBack !== false ? findBackToBackTrips(matches, 4) : [];

        if (args.openOtbTab !== false) {
          const uiFilters: Record<string, unknown> = { ...filters };
          if (args.myElo === undefined) delete uiFilters.myElo;
          if (args.myAge === undefined) delete uiFilters.myAge;
          if (args.myTitle === undefined) delete uiFilters.myTitle;
          pushUi(ctx, {
            kind: 'apply_otb_filters',
            filters: uiFilters,
            ...(matches[0] ? { selectedId: matches[0].id } : {}),
            showOngoing: false,
            resetFirst: true,
          });
        }

        return {
          ok: true,
          appliedInUi: args.openOtbTab !== false,
          totalMatches: matches.length,
          countriesFilter: countries,
          backToBackPairs: combos,
          topTournaments: matches.slice(0, 8).map((t) => {
            const fee = tournamentFeeRangeEur(t);
            const prize = cardPrizeSummary(t);
            return {
              id: t.id,
              title: t.title_en || t.title,
              country: t.location.country_code,
              city: t.location.city,
              startDate: t.dates.start_date,
              endDate: t.dates.end_date,
              rounds: t.dates.rounds,
              timeControl: t.dates.time_control_category,
              normsPossible: t.rating.norms_possible,
              feeEur: fee.isFree ? 0 : fee.min,
              prizeTotalEur: prize?.totalEur ?? null,
              hasAccommodationOffers: t.offers.has_accommodation_offers,
            };
          }),
          note: 'Always remind the user to double-check final dates, fees, and norm/hotel rules in the official tournament announcement.',
        };
      },
    },
    {
      tier: 'read',
      labelEl: 'Σύγκριση κινήσεων',
      labelEn: 'Compare moves',
      schema: {
        name: 'compare_moves_deep',
        description:
          'Compares 2 to 5 candidate moves head-to-head on the active board using Stockfish (exact eval + PV), Leela (policy P% & WDL if installed), Maia (human playability % at target Elo), and the local Reference DB opening tree (master games & winrate), and draws color-coded comparison arrows directly on the board!',
        parameters: {
          type: 'object',
          properties: {
            moves: {
              type: 'array',
              items: { type: 'string' },
              description: '2 to 5 candidate moves in SAN or UCI (e.g. ["Bc4", "Bb5", "d4"])',
            },
            fen: { type: 'string', description: 'Optional FEN (defaults to active board)' },
            elo: { type: 'number', description: 'Target human Elo for Maia prediction (default 1600)' },
            drawArrows: { type: 'boolean', description: 'Draw color-coded candidate arrows on the board (default true)' },
          },
          required: ['moves'],
        },
      },
      execute: async (args, ctx) => {
        const fenRaw = typeof args.fen === 'string' && args.fen.trim() ? args.fen.trim() : (ctx.virtualFen || ctx.board?.fen || START_FEN);
        let pos: Position;
        try {
          pos = Position.fromFen(fenRaw);
        } catch {
          return { ok: false, error: `Invalid FEN: ${fenRaw}` };
        }
        const normFen = pos.fen();
        ctx.seenFens.add(normFen);

        const rawMoves = Array.isArray(args.moves) ? args.moves.map((x) => String(x ?? '').trim()).filter(Boolean) : [];
        if (rawMoves.length < 2) {
          return { ok: false, error: 'Provide at least 2 candidate moves to compare.' };
        }

        const parsed: Array<{ san: string; uci: string; from: number; to: number }> = [];
        const illegal: string[] = [];
        for (const tok of rawMoves.slice(0, 5)) {
          const mv = pos.parseSan(tok) || pos.parseUci(tok);
          if (!mv) {
            illegal.push(tok);
            ctx.rejectedMoveTokens?.add(tok.replace(/[+#!?]+$/, ''));
            continue;
          }
          const uci = pos.moveToUci(mv);
          if (!parsed.some((p) => p.uci === uci)) {
            parsed.push({ san: pos.san(mv), uci, from: moveFrom(mv), to: moveTo(mv) });
          }
        }
        if (parsed.length < 2) {
          return { ok: false, error: 'Need at least 2 legal candidate moves on this board.', illegal };
        }

        const elo = typeof args.elo === 'number' && Number.isFinite(args.elo) ? Math.max(600, Math.min(2600, Math.round(args.elo))) : (ctx.board?.targetElo ?? 1600);
        const sf = findStockfishEngine(lib.settings.engines, lib.settings.defaultEngine);
        const leela = findLeelaEngine(lib.settings.engines);
        const refDb = resolveDb(lib, { preferIndexed: true });
        const sideIsWhite = pos.turn === WHITE;

        const [sfRes, leelaRes, maiaRes, treeRes] = await Promise.all([
          sf && analysis?.evaluate
            ? analysis
                .evaluate(
                  sf.id,
                  normFen,
                  { depth: 13, movetime: 400, searchmoves: parsed.map((p) => p.uci) },
                  {},
                  false,
                  parsed.length,
                )
                .catch(() => null)
            : Promise.resolve(null),
          leela && analysis?.leelaAnalysis
            ? analysis.leelaAnalysis(leela.id, normFen, { nodes: 120, multipv: 3 }).catch(() => null)
            : Promise.resolve(null),
          human?.predict ? human.predict(normFen, elo, elo, { signal: ctx.signal }).catch(() => null) : Promise.resolve(null),
          refDb && refDb.busy?.kind !== 'index' ? treeQuery(refDb.file, normFen, ctx.signal).catch(() => null) : Promise.resolve(null),
        ]);

        const rows = parsed.map((cand) => {
          const sfLine = sfRes?.lines.find((l) => l.san[0] === cand.san || l.uci[0] === cand.uci);
          const whiteCp = sfLine ? evalToCp(sfLine.cp, sfLine.mate) : null;
          const moverCp = whiteCp !== null ? (sideIsWhite ? whiteCp : -whiteCp) : null;
          const leelaMv = leelaRes?.moves.find((m) => m.san === cand.san || m.uci === cand.uci);
          const maiaMv = maiaRes?.moves.find((m) => m.san === cand.san || m.uci === cand.uci);
          const treeMv = treeRes?.moves.find((m) => m.san === cand.san);
          const treeScorePct = treeMv && treeMv.games
            ? Math.round((((sideIsWhite ? treeMv.w : treeMv.l) + 0.5 * treeMv.d) / treeMv.games) * 1000) / 10
            : null;
          return {
            san: cand.san,
            uci: cand.uci,
            from: cand.from,
            to: cand.to,
            stockfishEvalWhiteCp: sfLine?.cp ?? null,
            stockfishMateWhite: sfLine?.mate ?? null,
            stockfishMoverCp: moverCp,
            stockfishPv: sfLine ? sfLine.san.slice(0, 6).join(' ') : null,
            leelaPolicyPct: leelaMv ? Math.round(leelaMv.p * 1000) / 10 : null,
            maiaHumanPct: maiaMv ? Math.round(maiaMv.p * 1000) / 10 : null,
            masterGames: treeMv?.games ?? 0,
            masterScoreForMoverPct: treeScorePct,
          };
        });

        rows.sort((a, b) => (b.stockfishMoverCp ?? -99999) - (a.stockfishMoverCp ?? -99999));
        const bestMoverCp = rows[0]?.stockfishMoverCp ?? null;

        if (args.drawArrows !== false) {
          const colors: AssistantShapeColor[] = ['G', 'B', 'Y', 'Y', 'Y'];
          const shapes = rows.map((r, i) => {
            const isDrop = bestMoverCp !== null && r.stockfishMoverCp !== null && bestMoverCp - r.stockfishMoverCp >= 150;
            return { color: (isDrop ? 'R' : colors[i] ?? 'Y') as AssistantShapeColor, from: r.from, to: r.to };
          });
          pushUi(ctx, { kind: 'draw_shapes', shapes, clearFirst: true });
        }

        return {
          ok: true,
          fen: normFen,
          sideToMove: sideIsWhite ? 'white' : 'black',
          targetElo: elo,
          ...(illegal.length ? { illegalIgnored: illegal } : {}),
          rankedCandidates: rows.map(({ from: _f, to: _t, ...rest }) => rest),
          arrowsDrawn: args.drawArrows !== false,
        };
      },
    },
    {
      tier: 'read',
      labelEl: 'Διάγνωση παρτίδας',
      labelEn: 'Game diagnostic',
      schema: {
        name: 'audit_game_report',
        description:
          'Runs a fast 3-phase (Opening, Middlegame, Endgame) diagnostic on the open board game using Stockfish: computes White & Black average centipawn loss (ACPL) per phase, pinpoints the top 3 turning-point mistakes, jumps straight to the #1 critical position, and draws green (best move) + red (played mistake) arrows on the board.',
        parameters: {
          type: 'object',
          properties: {
            pgn: { type: 'string', description: 'Only for a PGN that the user has pasted: the open game is taken on its own' },
            side: { type: 'string', enum: ['white', 'black'], description: 'Only the mistakes of this side. "Where did I go wrong" takes the side of the user on its own' },
            jumpToCritical: { type: 'boolean', description: 'Navigate to the #1 critical turning point and draw best/mistake arrows (default true)' },
          },
          required: [],
        },
      },
      execute: async (args, ctx) => {
        // The open game itself, not the copy of it that a small model writes. `pgn` counts when the user has pasted one
        const open = ctx.userMessage === undefined || /\b1\.\s*\S/.test(ctx.userMessage) ? '' : ctx.board?.pgn;
        const rawPgn = open || (typeof args.pgn === 'string' && args.pgn.trim()) || ctx.board?.pgn || '';
        if (!rawPgn) return { ok: false, error: 'No open game PGN found on the active board.' };
        const parsed = parseGames(rawPgn);
        const game = parsed[0]?.game;
        if (!game) return { ok: false, error: 'Could not parse active game PGN.' };
        const main = game.mainline();
        if (main.length < 4) return { ok: false, error: 'Game needs at least 4 half-moves for a phase diagnostic.' };

        const sf = findStockfishEngine(lib.settings.engines, lib.settings.defaultEngine);
        if (!sf || !analysis?.evaluate) {
          return { ok: false, error: 'Stockfish is not installed locally.' };
        }

        const cap = Math.min(main.length, 54);
        const evalsWhiteCp: number[] = [];
        const bestMoveAtPly: Array<{ san: string; uci: string; pv: string[] }> = [];

        // Evaluate root + each ply up to cap (1 Stockfish eval per ply: total <= 55 fast evals!)
        const nodes = [game.root, ...main.slice(0, cap)];
        for (let i = 0; i < nodes.length; i++) {
          if (ctx.signal?.aborted) break;
          const ev = await analysis.evaluate(sf.id, nodes[i].fen, { depth: 9, movetime: 55 }, {}, false, 1);
          const top = ev.lines[0];
          evalsWhiteCp.push(top ? evalToCp(top.cp, top.mate) : 0);
          bestMoveAtPly.push({
            san: top?.san[0] ?? '',
            uci: top?.uci[0] ?? '',
            pv: top ? top.san.slice(0, 5) : [],
          });
        }

        const phases = {
          opening: { wSum: 0, wCnt: 0, bSum: 0, bCnt: 0 },
          middlegame: { wSum: 0, wCnt: 0, bSum: 0, bCnt: 0 },
          endgame: { wSum: 0, wCnt: 0, bSum: 0, bCnt: 0 },
        };

        interface TurningPoint {
          ply: number;
          side: 'white' | 'black';
          moveLabel: string;
          playedSan: string;
          playedUci: string;
          bestSan: string;
          bestUci: string;
          bestPv: string;
          dropCp: number;
          dropProb: number;
          phase: 'opening' | 'middlegame' | 'endgame';
          fenBefore: string;
        }

        const turningPoints: TurningPoint[] = [];
        let fallbackWorst: TurningPoint | null = null;
        for (let i = 1; i < evalsWhiteCp.length; i++) {
          const node = nodes[i];
          const prev = nodes[i - 1];
          const prevPos = prev.position();
          const isWhite = prevPos.turn === WHITE;
          const beforeMover = isWhite ? evalsWhiteCp[i - 1] : -evalsWhiteCp[i - 1];
          const afterMover = isWhite ? evalsWhiteCp[i] : -evalsWhiteCp[i];
          const rawLoss = Math.max(0, beforeMover - afterMover);
          const cappedLoss = Math.min(rawLoss, 1000);
          const phase: 'opening' | 'middlegame' | 'endgame' = i <= 20 ? 'opening' : i <= 44 ? 'middlegame' : 'endgame';

          if (isWhite) {
            phases[phase].wSum += cappedLoss;
            phases[phase].wCnt++;
          } else {
            phases[phase].bSum += cappedLoss;
            phases[phase].bCnt++;
          }

          const best = bestMoveAtPly[i - 1];
          const dropProb = winProbFromCp(beforeMover) - winProbFromCp(afterMover);
          if (best.san && best.san !== node.san && rawLoss >= 15) {
            const mn = Math.ceil(i / 2);
            const tp: TurningPoint = {
              ply: i,
              side: isWhite ? 'white' : 'black',
              moveLabel: `${mn}${isWhite ? '.' : '...'} ${node.san}`,
              playedSan: node.san,
              playedUci: prevPos.moveToUci(node.move),
              bestSan: best.san,
              bestUci: best.uci,
              bestPv: best.pv.join(' '),
              dropCp: rawLoss,
              dropProb,
              phase,
              fenBefore: prev.fen,
            };
            if (!fallbackWorst || tp.dropProb > fallbackWorst.dropProb || (tp.dropProb === fallbackWorst.dropProb && tp.dropCp > fallbackWorst.dropCp)) {
              fallbackWorst = tp;
            }
            if (rawLoss >= 65) turningPoints.push(tp);
          }
        }

        if (!turningPoints.length && fallbackWorst) turningPoints.push(fallbackWorst);
        turningPoints.sort((a, b) => b.dropProb - a.dropProb || b.dropCp - a.dropCp);
        // "Where did I go wrong?" is not about the mistakes of the opponent
        const aboutUser = /\b(?:i|my|me)\b|(?<!\p{L})(?:μου|έπαιξα|έκανα|έχασα|πήγα)(?!\p{L})/iu.test(ctx.userMessage ?? '');
        const user = !aboutUser ? null : (open && ctx.board?.playing) || sideOfUser(lib, game.headers.White, game.headers.Black);
        const side = args.side === 'white' || args.side === 'black' ? args.side : user === 'neither' ? null : user;
        const top3 = turningPoints.filter((t) => !side || t.side === side).slice(0, 3);
        const top = top3[0] ?? null;

        if (top && args.jumpToCritical !== false) {
          ctx.seenFens.add(top.fenBefore);
          ctx.virtualFen = top.fenBefore;
          const posBefore = Position.fromFen(top.fenBefore);
          const shapes: Array<{ color: AssistantShapeColor; from: number; to: number }> = [];
          const bestMv = posBefore.parseUci(top.bestUci) || posBefore.parseSan(top.bestSan);
          const playedMv = posBefore.parseUci(top.playedUci) || posBefore.parseSan(top.playedSan);
          if (bestMv) shapes.push({ color: 'G', from: moveFrom(bestMv), to: moveTo(bestMv) });
          if (playedMv) shapes.push({ color: 'R', from: moveFrom(playedMv), to: moveTo(playedMv) });

          pushUi(ctx, { kind: 'navigate', target: 'ply', ply: Math.max(0, top.ply - 1) });
          if (shapes.length) pushUi(ctx, { kind: 'draw_shapes', shapes, clearFirst: true });
        }

        const avg = (sum: number, cnt: number) => (cnt ? Math.round(sum / cnt) : null);
        return {
          ok: true,
          analyzedMoves: Math.ceil((evalsWhiteCp.length - 1) / 2),
          totalMoves: Math.ceil(main.length / 2),
          phaseAcpl: {
            opening: { whiteAcpl: avg(phases.opening.wSum, phases.opening.wCnt), blackAcpl: avg(phases.opening.bSum, phases.opening.bCnt) },
            middlegame: { whiteAcpl: avg(phases.middlegame.wSum, phases.middlegame.wCnt), blackAcpl: avg(phases.middlegame.bSum, phases.middlegame.bCnt) },
            endgame: { whiteAcpl: avg(phases.endgame.wSum, phases.endgame.wCnt), blackAcpl: avg(phases.endgame.bSum, phases.endgame.bCnt) },
          },
          ...(top && args.jumpToCritical !== false ? { boardShows: `the position before ${top.moveLabel}` } : {}),
          ...(side ? { mistakesOf: side === user ? `the user, who had ${side}` : side, ...(top ? {} : { note: `No mistake of ${side} worth naming.` }) } : {}),
          criticalMoments: top3.map((t) => ({
            side: t.side,
            phase: t.phase,
            movePlayed: t.moveLabel,
            bestMove: t.bestSan,
            bestPv: t.bestPv,
            dropPawns: Math.round(t.dropCp / 10) / 10,
          })),
        };
      },
    },
  ];
}
