import type { PrivateMcp } from './privateMcp.ts';
/**
 * Ruru Assistant Tool Registry & Execution Engine (Phase 2).
 * Two strict tiers:
 * - `read`: safe read-only analysis & lookup tools (execute automatically with live UI badges).
 * - `confirm`: state-changing or UI-launching tools (NEVER auto-execute; always emit a 1-click ConfirmationCard!).
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import { Position, START_FEN } from '../../core/chess.ts';
import { mainlineText, parseGames } from '../../core/pgn.ts';
import { moveNag, winningChances } from '../../core/review.ts';
import type {
  AssistantToolBadge,
  AssistantUiAction,
  ChatBoardContext,
  ConfirmationCard,
} from '../../core/assistant/types.ts';
import { createBoardTools } from './boardTools.ts';
import { lastCapture, materialFacts } from './boardFacts.ts';
import { createCoachTools } from './coachTools.ts';
import { createDbAndOtbTools, noDb, resolveDb } from './dbOtbTools.ts';
import { createTrainingPlayTools } from './trainingPlayTools.ts';
import { createWatchTools } from './watchTools.ts';
import { inferRepertoireSideFromPrompt, namesColour, numberedMove } from '../../core/assistant/verify.ts';
import type { TournamentStore } from '../tournaments.ts';
import { langDisplayName } from '../../core/assistant/bookAi.ts';
import { APP_LANGS, isAppLang, type AppLang } from '../../core/lang.ts';
import {
  buildRepertoire,
  evalToCp,
  extractEndgameCandidate,
  extractPositionFacts,
  looseAndAttacked,
  parseOpeningMoves,
  resolveUserNames,
  searchOpeningsTsv,
  summarizePersonalizedEndgames,
  type EndgameCandidate,
  type EndgameGameRecord,
  type EvaluatedEndgameCandidate,
  type PersonalizedEndgamesReport,
  type RepertoireBuildResult,
  type RepertoireDepthMode,
  type RepertoireSide,
  type RepertoireStyle,
} from '../../core/repertoire/index.ts';
import type { AnalysisManager } from '../analysis.ts';
import { GF_DELETED } from '../db/store.ts';
import { PositionIndex } from '../db/posindex.ts';
import { LichessExplorerClient } from '../explorer.ts';
import type { Library } from '../library.ts';
import { HumanMovePredictor } from '../maia2.ts';
import {
  StockfishPool,
  createServerSignals,
  defaultRepertoireWorkers,
  findDbSpecialists,
  findLeelaEngine,
  findStockfishEngine,
} from '../repertoire.ts';
import { RESULT_TEXT } from '../text.ts';
import type { LlmToolSchema } from './providers.ts';

const OPENINGS_TSV = new URL('../../data/openings.tsv', import.meta.url);
let cachedTsv: string | null = null;
function getOpeningsTsv(): string {
  if (cachedTsv === null) cachedTsv = fs.readFileSync(OPENINGS_TSV, 'utf8');
  return cachedTsv;
}

export interface AssistantServices {
  privateMcp?: PrivateMcp;
  archive?: import('./analysisArchive.ts').AnalysisArchive;
  lib: Library;
  analysis: AnalysisManager;
  explorer: LichessExplorerClient;
  human: HumanMovePredictor;
  /** Short-lived cache of built repertoire previews awaiting user confirmation to save/annotate */
  previews: Map<string, RepertoireBuildResult>;
  /** Local private tournaments & classes store (optional for isolated tests) */
  tournaments?: TournamentStore;
}

export interface ToolRunContext {
  board?: ChatBoardContext;
  sessionId?: string;
  lang: 'el' | 'en';
  signal?: AbortSignal;
  /** Accumulates every board FEN touched by tools so the anti-hallucination verifier checks against all of them */
  seenFens: Set<string>;
  /** Accumulates confirmation cards emitted during the turn (never auto-executed!) */
  confirmations: ConfirmationCard[];
  /** Accumulates UI badges shown in the chat message */
  badges: AssistantToolBadge[];
  /** Accumulates verified client UI actions (moves, annotations, shapes, navigation, tabs) to execute on return */
  uiActions?: AssistantUiAction[];
  /** Running FEN cursor updated by board_play_moves / board_navigate / board_edit_game within the same turn */
  virtualFen?: string;
  /** Distinguish transpositions when the assistant navigates more than once in a turn. */
  virtualPath?: string[];
  /** Illegal SAN tokens rejected by board_play_moves in this turn (allowed in plain-text explanations, still forbidden in ⟨...⟩) */
  rejectedMoveTokens?: Set<string>;
  /** Combined user messages in the conversation (for deterministic missing-Elo / missing-side guards) */
  userTranscript?: string;
  /** The last answer of the Assistant */
  lastAnswer?: string;
  /** The last list that the tools found earlier in this chat, as JSON */
  found?: string;
  /** The last answer of the Assistant asked for the colour or the rating of a repertoire */
  askedForSideOrElo?: boolean;
  /** The user's latest message (missing for programs connected over MCP) */
  userMessage?: string;
  /** Shows how far a slow tool has come, next to its name in the chat */
  progress?: (text: string) => void;
}

interface MoveBefore {
  fen: string;
  san: string;
  played: string;
  ply: number;
}

/** The move of the open game that led to a position, with the position before it. */
function moveBefore(pgn: string | undefined, fen: string): MoveBefore | null {
  const game = pgn ? parseGames(pgn)[0]?.game : undefined;
  const line = game ? [game.root, ...game.mainline()] : [];
  const ply = line.findIndex((n) => n.fen === fen);
  return ply > 0 ? { fen: line[ply - 1].fen, san: line[ply].san, played: numberedMove(fen, line[ply].san), ply } : null;
}

type EvalLine = { cp: number | null; mate: number | null; san: string[] };

/** What the full analysis of a game would say about one move. */
function judgeMove(move: MoveBefore, before: EvalLine, after: EvalLine): Record<string, unknown> {
  const mover = move.fen.split(' ')[1] === 'b' ? -1 : 1;
  const lost = (worth: (l: EvalLine) => number) => mover * (worth(before) - worth(after));
  const nag = moveNag(lost((l) => winningChances(l.cp, l.mate)), lost((l) => Math.max(-1000, Math.min(1000, evalToCp(l.cp, l.mate)))), move.ply);
  const isBest = before.san[0] === move.san;
  return {
    played: move.played,
    verdict: isBest ? 'the best move' : nag === 4 ? 'blunder' : nag === 2 ? 'mistake' : nag === 6 ? 'inaccuracy' : 'a good move',
    ...(isBest ? {} : { bestWas: before.san[0], evalWhiteCpWithBest: before.cp, mateWhiteWithBest: before.mate }),
  };
}

/** Deterministic piece-square summary from a FEN so LLMs never misread FEN strings or hallucinate phantom pieces. */
function describeBoardPieces(fen: string): { whitePieces: string[]; blackPieces: string[] } {
  const boardPart = fen.split(' ')[0] ?? '';
  const ranks = boardPart.split('/');
  const order: Record<string, number> = { K: 0, Q: 1, R: 2, B: 3, N: 4, P: 5 };
  const white: Array<{ o: number; s: string }> = [];
  const black: Array<{ o: number; s: string }> = [];
  for (let rIdx = 0; rIdx < Math.min(8, ranks.length); rIdx++) {
    const rankNum = 8 - rIdx;
    let file = 0;
    for (const ch of ranks[rIdx]) {
      if (ch >= '1' && ch <= '8') {
        file += Number(ch);
      } else {
        const sq = `${String.fromCharCode(97 + file)}${rankNum}`;
        const upper = ch.toUpperCase();
        const item = { o: order[upper] ?? 6, s: upper === 'P' ? sq : `${upper}${sq}` };
        if (ch === upper) white.push(item);
        else black.push(item);
        file++;
      }
    }
  }
  white.sort((a, b) => a.o - b.o || a.s.localeCompare(b.s));
  black.sort((a, b) => a.o - b.o || a.s.localeCompare(b.s));
  return { whitePieces: white.map((x) => x.s), blackPieces: black.map((x) => x.s) };
}

export interface RegisteredTool {
  schema: LlmToolSchema;
  tier: 'read' | 'confirm';
  labelEl: string;
  labelEn: string;
  execute: (args: Record<string, unknown>, ctx: ToolRunContext) => Promise<Record<string, unknown>>;
}

/** A position that a model wrote, checked: an engine must not get one that cannot be on a board. */
function checkedFen(raw: string): string {
  if (/^start(pos|ing position)?$/i.test(raw)) return START_FEN;
  let why = '';
  try {
    const p = Position.fromFen(raw);
    const rows = raw.split(' ')[0].split('/');
    if (p.isAttacked(p.kingSq[p.turn ^ 1], p.turn)) why = 'the side that is not to move is in check';
    else if (/[pP]/.test(`${rows[0]}${rows[7]}`)) why = 'a pawn is on the first or the last rank';
    else return raw;
  } catch {
    why = 'it needs 8 ranks of 8 squares and one king of each colour';
  }
  throw new Error(`Invalid FEN "${raw}": ${why}`);
}

/** A PGN that a model wrote, checked: a move that cannot be played would end its game there in silence. */
function checkedPgn(raw: string): string {
  const games = parseGames(raw);
  const bad = games.findIndex((g) => g.error);
  if (bad < 0) return raw;
  const why = games[bad].error!.replace('Άκυρη κίνηση', 'cannot play').replace('μετά το', 'after').replace(/Άκυρο FEN.*/, 'its FEN is wrong');
  throw new Error(`Invalid PGN${games.length > 1 ? `, game ${bad + 1}` : ''}: ${why}`);
}

interface Field {
  type?: string;
  enum?: string[];
  items?: Field;
  properties?: Record<string, Field | undefined>;
}

/** Fields whose tool understands more words than the list in its schema. */
const OWN_WORDS = new Set(['boardTheme', 'blindfold', 'level', 'quizLevel']);

const plainWord = (word: string) => word.toLowerCase().replace(/[\s_-]+/g, '');

/** "White", "Round Robin" or "new board" the way the schema writes it, at any depth. */
function fitWords(field: Field | undefined, value: unknown): unknown {
  // ⟨⟩ are marks for the chat: without this they go into the comments of a game
  if (typeof value === 'string') return field?.enum?.find((word) => plainWord(word) === plainWord(value)) ?? value.replace(/[⟨⟩]/g, '');
  if (Array.isArray(value)) return value.map((v) => fitWords(field?.items, v));
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, fitWords(field?.properties?.[k], v)]));
  return value;
}

/**
 * The arguments of a tool as its schema has them: some models write numbers, yes/no and lists as text, and "Black" for
 * "black". Without this a filter such as `yearFrom: "2025"` would be left out in silence, and "Black" would give the
 * answer for White. Throws for a word that is not in the list, and for a position or a PGN that cannot be.
 */
export function fitArguments(schema: LlmToolSchema, args: Record<string, unknown>): Record<string, unknown> {
  const properties = (schema.parameters.properties ?? {}) as Record<string, Field | undefined>;
  const out = fitWords(schema.parameters as Field, args) as Record<string, unknown>;
  for (const [key, value] of Object.entries(out)) {
    const words = properties[key]?.enum;
    if (!words || words.includes(value as string) || OWN_WORDS.has(key)) continue;
    // an empty value is no value: the tool decides, or asks
    if (value === null || value === undefined || value === '') delete out[key];
    else throw new Error(`${key} must be one of: ${words.join(', ')}`);
  }
  for (const [key, value] of Object.entries(out)) {
    const type = properties[key]?.type;
    if (typeof value === 'number' && type === 'string') out[key] = String(value);
    if (typeof value !== 'string') continue;
    const text = value.trim();
    if (type === 'number' && text && Number.isFinite(Number(text))) out[key] = Number(text);
    else if (type === 'boolean' && /^(true|false)$/i.test(text)) out[key] = text.toLowerCase() === 'true';
    else if (type === 'array') {
      try {
        const list: unknown = JSON.parse(text);
        out[key] = Array.isArray(list) ? list : [list];
      } catch {
        out[key] = text.split(',').map((s) => s.trim()).filter(Boolean);
      }
    } else if (key === 'fen' && text) out[key] = checkedFen(text);
    else if ((key === 'pgn' || key === 'loadPgn') && text) out[key] = checkedPgn(text);
  }
  return out;
}

function bestIndexedRefDbId(lib: Library): string | null {
  const candidates = lib
    .list()
    .filter((d) => d.games > 0 && PositionIndex.exists(d.file.replace(/\.[^.]+$/, '')))
    .sort((a, b) => b.games - a.games);
  return candidates[0]?.id ?? null;
}

/**
 * Scan "My Games" (or a chosen DB) and run 2-stage accuracy filtering (material pre-filter + fast Stockfish
 * entry verification) so already-lost middlegames (`entryEvalCp < -120`) are strictly excluded!
 */
export async function analyzePersonalizedEndgamesServer(
  services: AssistantServices,
  opts: { dbId?: string; playerName?: string; maxGames?: number; maxDrills?: number; signal?: AbortSignal } = {},
): Promise<PersonalizedEndgamesReport> {
  const { lib, analysis } = services;
  const entry = opts.dbId
    ? lib.list().find((d) => d.id === opts.dbId)
    : lib.list().find((d) => d.kind === 'mygames') ?? lib.list().find((d) => /my games|οι παρτίδες μου/i.test(d.name));

  if (!entry) {
    return {
      playerNames: [],
      scannedGames: 0,
      verifiedEndgames: 0,
      excludedMiddlegameLosses: 0,
      categories: [],
      drills: [],
    };
  }

  const h = lib.handle(entry.id);
  const limit = Math.max(20, Math.min(400, opts.maxGames ?? 200));
  const rows = h.db.db
    .prepare(
      `SELECT g.id, pw.name AS white, pb.name AS black, g.result, g.date, ev.name AS event
       FROM games g
       JOIN players pw ON pw.id = g.white
       JOIN players pb ON pb.id = g.black
       JOIN events ev ON ev.id = g.event
       WHERE (g.flags & ${GF_DELETED}) = 0 AND g.result IN (1, 2, 3) AND g.plies >= 34
       ORDER BY g.date DESC, g.id DESC
       LIMIT ?`,
    )
    .all(limit) as unknown as Array<{
    id: number;
    white: string;
    black: string;
    result: number;
    date: number;
    event: string;
  }>;

  if (!rows.length) {
    return {
      playerNames: [],
      scannedGames: 0,
      verifiedEndgames: 0,
      excludedMiddlegameLosses: 0,
      categories: [],
      drills: [],
    };
  }

  const explicitNames: string[] = [];
  if (opts.playerName?.trim()) explicitNames.push(opts.playerName.trim());
  if (!explicitNames.length && lib.settings.myGames) {
    if (lib.settings.myGames.lichess) explicitNames.push(lib.settings.myGames.lichess);
    if (lib.settings.myGames.chesscom) explicitNames.push(lib.settings.myGames.chesscom);
  }
  const userNames = resolveUserNames(rows, explicitNames);
  const userSet = new Set(userNames);

  const candidates: EndgameCandidate[] = [];
  for (const r of rows) {
    if (opts.signal?.aborted) break;
    const md = h.db.moveData(r.id);
    if (!md) continue;
    const rec: EndgameGameRecord = {
      id: r.id,
      white: r.white,
      black: r.black,
      resultCode: r.result,
      result: RESULT_TEXT[r.result] ?? '*',
      date: r.date,
      event: r.event,
      tokens: md.tokens,
      fen: md.fen,
    };
    const cand = extractEndgameCandidate(rec, userSet);
    if (cand) candidates.push(cand);
  }

  // Stage 2: Fast Stockfish entry verification on candidates (prioritize losses & draws to catch mistakes accurately!)
  const sf = findStockfishEngine(lib.settings.engines, lib.settings.defaultEngine);
  const toVerify = [
    ...candidates.filter((c) => c.outcome === 'loss'),
    ...candidates.filter((c) => c.outcome === 'draw' && c.materialDelta >= 1),
    ...candidates.filter((c) => c.outcome === 'draw' && c.materialDelta < 1),
    ...candidates.filter((c) => c.outcome === 'win'),
  ].slice(0, 30);

  const evaluated: EvaluatedEndgameCandidate[] = [];
  for (const c of toVerify) {
    if (opts.signal?.aborted) break;
    if (sf && (c.outcome === 'loss' || (c.outcome === 'draw' && c.materialDelta >= 0))) {
      try {
        const u = await analysis.evaluate(sf.id, c.entryFen, { depth: 9, movetime: 65 }, {}, false, 1);
        const top = u.lines[0];
        if (top) {
          // `engine.ts` cp/mate is White POV -> convert to user POV
          const whiteCp = evalToCp(top.cp, top.mate);
          const userCp = c.userSide === 'white' ? whiteCp : -whiteCp;
          evaluated.push({ ...c, entryEvalCp: userCp, bestPvSan: top.san.slice(0, 8) });
          continue;
        }
      } catch {
        // Fallback to material approximation if Stockfish transiently fails
      }
    }
    // Fallback for wins or when no Stockfish is installed: conservative material proxy
    evaluated.push({ ...c, entryEvalCp: c.materialDelta * 100, bestPvSan: [] });
  }

  return summarizePersonalizedEndgames(userNames, rows.length, evaluated, opts.maxDrills ?? 8);
}

/** Build the complete tool registry bound to local Ruru services. */
/** The open game for the model: without clocks, evaluations and drawings, and only the main line when it is long. */
function readableGame(pgn: string): string {
  const text = pgn
    .replace(/\[%[^\]]*\]/g, '')
    .replace(/\{\s*\}/g, '')
    .replace(/\s+/g, ' ')
    .replace(/(\d+)\. (\S+) \1\.\.\. /g, '$1. $2 ')
    .trim();
  if (text.length <= 6000) return text;
  const game = parseGames(pgn)[0]?.game;
  return (game ? mainlineText(game) : text).slice(0, 6000);
}

export function createToolRegistry(services: AssistantServices): Map<string, RegisteredTool> {
  const { lib, analysis, explorer, human, previews } = services;
  const tools: RegisteredTool[] = [
    {
      tier: 'read',
      labelEl: 'Τρέχουσα θέση',
      labelEn: 'Current position',
      schema: {
        name: 'get_current_position',
        description: 'Reads the currently open chess board FEN, side to move, opening info, legal moves, and board-verified strategic facts.',
        parameters: { type: 'object', properties: {}, required: [] },
      },
      execute: async (_args, ctx) => {
        const fen = ctx.virtualFen || ctx.board?.fen || START_FEN;
        const pos = Position.fromFen(fen);
        ctx.seenFens.add(pos.fen());
        const side: RepertoireSide = pos.turn === 0 ? 'white' : 'black';
        const facts = extractPositionFacts(pos.fen(), side);
        const material = materialFacts(pos);
        const capture = ctx.board?.fen === pos.fen() ? lastCapture(ctx.board) : undefined;
        return {
          fen: pos.fen(),
          material: { order: ['queen', 'rook', 'bishop', 'knight', 'pawn'], ...material },
          ...(capture ? { lastCapture: capture } : {}),
          sideToMove: side,
          fullmove: pos.fullmove,
          eco: ctx.board?.eco ?? '',
          openingName: ctx.board?.openingName ?? '',
          ...(ctx.board?.ply !== undefined ? { ply: ctx.board.ply, totalPlies: ctx.board.totalPlies ?? ctx.board.ply } : {}),
          ...(ctx.board?.lastMoveSan ? { lastMoveSan: ctx.board.lastMoveSan } : {}),
          ...(ctx.board?.currentComment ? { currentComment: ctx.board.currentComment } : {}),
          ...(ctx.board?.currentNags?.length ? { currentNags: ctx.board.currentNags } : {}),
          ...(ctx.board?.white || ctx.board?.black ? { white: ctx.board.white ?? '', black: ctx.board.black ?? '', event: ctx.board.event ?? '', result: ctx.board.result ?? '*' } : {}),
          ...(ctx.board?.orientation ? { orientation: ctx.board.orientation } : {}),
          ...(ctx.board?.panes ? { panes: ctx.board.panes } : {}),
          ...(ctx.board?.pgn ? { pgn: readableGame(ctx.board.pgn) } : {}),
          ...describeBoardPieces(pos.fen()),
          legalMoves: pos.legalMoves().slice(0, 35).map((m) => pos.san(m)),
          structures: facts.structures,
          openFiles: facts.openFiles,
          pawnBreaks: facts.pawnBreaks.map((b) => `${b.side}:${b.san}`),
          outposts: facts.outposts.map((o) => `${o.side}:${o.name}`),
        };
      },
    },
    {
      tier: 'read',
      labelEl: 'Άνοιγμα',
      labelEn: 'Opening lookup',
      schema: {
        name: 'lookup_opening',
        description: 'Searches the built-in ECO openings catalog by opening name, ECO code, or SAN moves (e.g. "Cozio", "Najdorf", "C60").',
        parameters: {
          type: 'object',
          properties: {
            query: { type: 'string', description: 'Opening name, ECO code, or SAN move sequence' },
          },
          required: ['query'],
        },
      },
      execute: async (args, ctx) => {
        const q = String(args.query ?? '').trim();
        const hits = q ? searchOpeningsTsv(getOpeningsTsv(), q, 5) : [];
        if (!hits.length) return { ok: false, error: `No opening is called "${q}" in the catalogue. Try its usual English name, its ECO code or its moves.` };
        for (const h of hits) ctx.seenFens.add(h.fen);
        return {
          matches: hits.map((h) => ({ eco: h.eco, name: h.name, pgn: h.pgn, fen: h.fen })),
          note: 'Nothing is on the board yet. To show an opening there: board_play_moves with fromStart: true and its moves. These are only the moves that give it its name: play on with its main line when the user wants more.',
        };
      },
    },
    {
      tier: 'read',
      labelEl: 'GM Specialists',
      labelEn: 'GM Specialists',
      schema: {
        name: 'find_gm_specialists',
        description: 'Finds Grandmaster specialists with many games in the local reference database for a given FEN and side.',
        parameters: {
          type: 'object',
          properties: {
            fen: { type: 'string', description: 'Board FEN (defaults to active board)' },
            side: { type: 'string', enum: ['white', 'black'], description: 'Side to find GM specialists for' },
            minElo: { type: 'number', description: 'Minimum GM Elo (default 2500)' },
          },
          required: ['side'],
        },
      },
      execute: async (args, ctx) => {
        const refId = bestIndexedRefDbId(lib);
        if (!refId) return { available: false, reason: 'No indexed local reference database installed.' };
        const fen = typeof args.fen === 'string' && args.fen.trim() ? args.fen.trim() : (ctx.virtualFen || ctx.board?.fen || START_FEN);
        const side: RepertoireSide = args.side === 'black' ? 'black' : 'white';
        const minElo = typeof args.minElo === 'number' && Number.isFinite(args.minElo) ? args.minElo : 2500;
        ctx.seenFens.add(fen);
        const h = lib.handle(refId);
        const found = findDbSpecialists(h.db, h.index, fen, side, { minElo, limit: 6 });
        return {
          totalGames: found.totalGames,
          specialists: found.specialists.map((s) => ({
            name: s.name,
            maxElo: s.maxElo,
            games: s.games,
            scorePct: s.scorePct,
            topMoves: s.topMoves.slice(0, 3).map((m) => `${m.san} (${m.count}, ${m.scorePct}%)`),
          })),
        };
      },
    },
    {
      tier: 'read',
      labelEl: 'Leela',
      labelEn: 'Leela',
      schema: {
        name: 'ask_leela_analysis',
        description: 'Runs Leela Chess Zero on a FEN to get strategic intuition (policy P%), WDL win/draw/loss chances, sharpness, and top PV lines.',
        parameters: {
          type: 'object',
          properties: {
            fen: { type: 'string', description: 'Position FEN (defaults to current board)' },
            nodes: { type: 'number', description: 'Search nodes (default 150, max 400)' },
          },
          required: [],
        },
      },
      execute: async (args, ctx) => {
        const leela = findLeelaEngine(lib.settings.engines);
        if (!leela) return { available: false, reason: 'Leela is not installed locally.' };
        const fen = typeof args.fen === 'string' && args.fen.trim() ? args.fen.trim() : (ctx.virtualFen || ctx.board?.fen || START_FEN);
        ctx.seenFens.add(fen);
        const nodes = typeof args.nodes === 'number' ? Math.max(40, Math.min(400, Math.round(args.nodes))) : 150;
        const res = await analysis.leelaAnalysis(leela.id, fen, { nodes, multipv: 3 });
        return {
          wdl: res.wdl,
          sharpness: res.sharpness,
          topMoves: res.moves.slice(0, 5).map((m) => ({
            san: m.san,
            policyPct: Math.round(m.p * 1000) / 10,
            visits: m.visits,
            wdl: m.wdl,
            sharpness: m.sharpness,
          })),
          lines: res.lines.slice(0, 3).map((l) => l.san.slice(0, 8).join(' ')),
        };
      },
    },
    {
      tier: 'read',
      labelEl: 'Maia',
      labelEn: 'Maia',
      schema: {
        name: 'ask_maia_prediction',
        description: 'Predicts the most likely human moves at a target Elo using Maia-2 or Maia-1.',
        parameters: {
          type: 'object',
          properties: {
            fen: { type: 'string', description: 'Position FEN (defaults to current board)' },
            elo: { type: 'number', description: 'Target human Elo (600-2600, default 1600)' },
          },
          required: [],
        },
      },
      execute: async (args, ctx) => {
        const fen = typeof args.fen === 'string' && args.fen.trim() ? args.fen.trim() : (ctx.virtualFen || ctx.board?.fen || START_FEN);
        const elo = typeof args.elo === 'number' ? Math.max(600, Math.min(2600, Math.round(args.elo))) : (ctx.board?.targetElo ?? 1600);
        ctx.seenFens.add(fen);
        const res = await human.predict(fen, elo, elo, { signal: ctx.signal });
        return {
          source: res.source,
          elo,
          moves: res.moves.slice(0, 6).map((m) => ({ san: m.san, probPct: Math.round(m.p * 1000) / 10 })),
        };
      },
    },
    {
      tier: 'read',
      labelEl: 'Stockfish',
      labelEn: 'Stockfish',
      schema: {
        name: 'verify_with_stockfish',
        description:
          'Verifies top moves and exact tactical evaluations (centipawns/mate + PV) using local Stockfish MultiPV. For a position of the open game it also judges the move that led to it (`lastMove`): "what was wrong with that move?".',
        parameters: {
          type: 'object',
          properties: {
            fen: { type: 'string', description: 'Position FEN (defaults to current board)' },
            multipv: { type: 'number', description: 'Number of lines (1-5, default 3)' },
            searchmoves: { type: 'array', items: { type: 'string' }, description: 'Optional specific SAN or UCI moves to verify' },
          },
          required: [],
        },
      },
      execute: async (args, ctx) => {
        const sf = findStockfishEngine(lib.settings.engines, lib.settings.defaultEngine);
        if (!sf) return { available: false, reason: 'Stockfish is not installed locally.' };
        const fen = typeof args.fen === 'string' && args.fen.trim() ? args.fen.trim() : (ctx.virtualFen || ctx.board?.fen || START_FEN);
        const pos = Position.fromFen(fen);
        ctx.seenFens.add(pos.fen());
        const multipv = typeof args.multipv === 'number' ? Math.max(1, Math.min(5, Math.round(args.multipv))) : 3;

        let uciMoves: string[] | undefined;
        if (Array.isArray(args.searchmoves) && args.searchmoves.length) {
          uciMoves = [];
          for (const raw of args.searchmoves.slice(0, 5)) {
            if (typeof raw !== 'string') continue;
            const mv = pos.parseSan(raw.trim()) || pos.parseUci(raw.trim());
            if (mv) uciMoves.push(pos.moveToUci(mv));
          }
          if (!uciMoves.length) uciMoves = undefined;
        }

        const u = await analysis.evaluate(
          sf.id,
          pos.fen(),
          { depth: 13, movetime: 350, ...(uciMoves ? { searchmoves: uciMoves } : {}) },
          { UCI_ShowWDL: true },
          false,
          uciMoves ? Math.min(multipv, uciMoves.length) : multipv,
        );
        const over = pos.isCheckmate() ? 'checkmate' : pos.isStalemate() ? 'stalemate' : null;
        const last = over || uciMoves || !u.lines.length ? null : moveBefore(ctx.board?.pgn, pos.fen());
        const [before] = last ? (await analysis.evaluate(sf.id, last.fen, { depth: 13, movetime: 350 }, { UCI_ShowWDL: true }, false, 1)).lines : [];
        return {
          fen: pos.fen(),
          sideToMove: pos.turn === 0 ? 'white' : 'black',
          ...(over ? { gameOver: over } : {}),
          ...(last && before ? { lastMove: judgeMove(last, before, u.lines[0]) } : {}),
          ...describeBoardPieces(pos.fen()),
          lines: u.lines.map((l) => ({
            move: l.san[0] ?? '',
            evalWhiteCp: l.cp,
            mateWhite: l.mate,
            pv: l.san.slice(0, 8).join(' '),
          })),
        };
      },
    },
    {
      tier: 'read',
      labelEl: 'Δομή σκακιέρας',
      labelEn: 'Board facts',
      schema: {
        name: 'get_position_facts',
        description: 'Board-verified facts of a position: undefended and attacked pieces of each side, pawn structures, open/half-open files, legal pawn breaks, outposts, and bishop pair.',
        parameters: {
          type: 'object',
          properties: {
            fen: { type: 'string', description: 'Position FEN (defaults to current board)' },
            side: { type: 'string', enum: ['white', 'black'], description: 'Perspective side' },
          },
          required: [],
        },
      },
      execute: async (args, ctx) => {
        const fen = typeof args.fen === 'string' && args.fen.trim() ? args.fen.trim() : (ctx.virtualFen || ctx.board?.fen || START_FEN);
        const pos = Position.fromFen(fen);
        ctx.seenFens.add(pos.fen());
        const side: RepertoireSide = args.side === 'white' || args.side === 'black' ? args.side : pos.turn === 0 ? 'white' : 'black';
        const f = extractPositionFacts(pos.fen(), side);
        return {
          fen: pos.fen(),
          pieces: looseAndAttacked(pos.fen()),
          structures: f.structures,
          openFiles: f.openFiles,
          halfOpenWhite: f.halfOpenWhite,
          halfOpenBlack: f.halfOpenBlack,
          pawnBreaks: f.pawnBreaks.map((b) => `${b.side}:${b.san}`),
          outposts: f.outposts.map((o) => `${o.side}:${o.name}`),
          bishopPairWhite: f.bishopPairWhite,
          bishopPairBlack: f.bishopPairBlack,
          whiteCastled: f.whiteCastled,
          blackCastled: f.blackCastled,
        };
      },
    },
    {
      tier: 'read',
      labelEl: 'Χτίστης Ρεπερτορίου',
      labelEn: 'Repertoire Builder',
      schema: {
        name: 'build_repertoire_preview',
        description:
          'Builds a clean 6-signal Elo-scaled opening repertoire preview using Stockfish, Leela, Maia, Explorer, and GM Specialists. Returns a previewId that can be passed to save_repertoire_to_db. IMPORTANT: ONLY call this tool AFTER the user has told you their target Elo (or explicitly said "any Elo" / "default"). If the user has NOT mentioned an Elo yet, do NOT call this tool; ask briefly in one short sentence for their Elo and preferred style (Solid / Aggressive / Simple) first.',
        parameters: {
          type: 'object',
          properties: {
            openingQuery: { type: 'string', description: 'Opening name (e.g. "Cozio", "Sicilian Najdorf") or SAN moves' },
            side: { type: 'string', enum: ['white', 'black'], description: 'Side we are building the repertoire for' },
            elo: { type: 'number', description: 'User target Elo (600-2600). MUST come from the user message or conversation history.' },
            style: { type: 'string', enum: ['solid', 'aggressive', 'simple', 'gm'], description: 'Repertoire style (default solid)' },
            depthMode: {
              type: 'string',
              enum: ['quick', 'standard', 'deep', 'tournament'],
              description: 'Depth preset (default standard for full Elo-scaled depth; tournament for deepest preparation)',
            },
          },
          required: ['openingQuery', 'side', 'elo'],
        },
      },
      execute: async (args, ctx) => {
        // The colour and the rating come from the user, never from a guess. After the Assistant has asked, any answer counts
        if (ctx.userTranscript && !ctx.askedForSideOrElo) {
          const t = ctx.userTranscript;
          const hasElo =
            /\b(?:[6-9]\d{2}|1\d{3}|2[0-6]\d{2})\b/.test(t) ||
            /\b(?:any\s*elo|default|beginner|intermediate|advanced|club)\b|τυχα[ιί]ο|προεπιλογ/i.test(t);
          const inferredSide = inferRepertoireSideFromPrompt(t);
          const missing: string[] = [];
          if (!inferredSide && !namesColour(t)) missing.push('side');
          if (!hasElo) missing.push('elo');
          if (missing.length > 0) {
            return {
              ok: false,
              needsClarification: true,
              missing,
              instruction:
                missing.includes('side') && missing.includes('elo')
                  ? 'Do NOT build yet. Ask the user briefly in ONE short sentence which color (White or Black), what target Elo, and what style (Solid / Aggressive / Simple) they prefer.'
                  : missing.includes('elo')
                    ? `Side is already known (${inferredSide ?? args.side ?? 'the user named it'}). Ask the user briefly in ONE short sentence ONLY for their target Elo and preferred style (Solid / Aggressive / Simple).`
                    : 'Ask the user briefly in ONE short sentence which color (White or Black) they want the repertoire for.',
            };
          }
        }

        const q = String(args.openingQuery ?? '').trim();
        const side: RepertoireSide =
          args.side === 'black' || args.side === 'white' ? args.side : (inferRepertoireSideFromPrompt(ctx.userTranscript ?? '') ?? 'white');
        const elo = typeof args.elo === 'number' ? Math.max(600, Math.min(2600, Math.round(args.elo))) : 1600;
        const style: RepertoireStyle =
          args.style === 'aggressive' || args.style === 'simple' || args.style === 'gm' ? args.style : 'solid';
        const depthMode: RepertoireDepthMode =
          args.depthMode === 'quick' || args.depthMode === 'deep' || args.depthMode === 'tournament'
            ? args.depthMode
            : 'standard';

        if (!q && !ctx.board) return { ok: false, error: 'Which opening? Give its name, its ECO code or its moves.' };
        const hits = q ? searchOpeningsTsv(getOpeningsTsv(), q, 1) : [];
        const direct = parseOpeningMoves(q);
        const here = !q || /\b(?:this|current|board|position|here)\b/i.test(q);
        // Never another opening than the one asked for
        if (!hits[0] && !direct.movesSan.length && !here) {
          return { ok: false, error: `No opening is called "${q}". Use its usual English name, its ECO code or its moves ("1. e4 c5 2. Nf3 d6"), or "current position" for the board.` };
        }
        const { eco, name } = hits[0] ?? { eco: '', name: direct.movesSan.length ? q : ctx.board?.openingName || 'Opening' };
        // More moves than the catalogue has a name for: the repertoire starts where they end
        const chosen = {
          eco,
          name,
          ...(direct.movesSan.length > (hits[0]?.movesSan.length ?? 0) ? direct : hits[0] ? { movesSan: hits[0].movesSan, fen: hits[0].fen } : { movesSan: [], fen: ctx.board?.fen || START_FEN }),
        };

        ctx.seenFens.add(chosen.fen);
        const refDbId = bestIndexedRefDbId(lib);
        const specialists = refDbId
          ? findDbSpecialists(lib.handle(refDbId).db, lib.handle(refDbId).index, chosen.fen, side).specialists
          : [];
        const sfCfg = findStockfishEngine(lib.settings.engines, lib.settings.defaultEngine);
        const workers = sfCfg && fs.existsSync(sfCfg.path) ? defaultRepertoireWorkers() : 1;
        const sfPool = workers > 1 && sfCfg ? new StockfishPool(sfCfg.path, workers, { args: sfCfg.args }) : undefined;
        const signals = createServerSignals(lib, analysis, explorer, human, {
          useExplorer: true,
          useHuman: true,
          useLeela: true,
          useStockfish: true,
          refDbId,
          ...(sfPool ? { stockfishPool: sfPool } : {}),
        });

        let built: RepertoireBuildResult;
        try {
          built = await buildRepertoire({
            openingName: chosen.name,
            eco: chosen.eco,
            rootMovesSan: chosen.movesSan.length ? chosen.movesSan : undefined,
            rootFen: chosen.movesSan.length ? undefined : chosen.fen,
            side,
            elo,
            style,
            depthMode,
            lang: ctx.lang,
            concurrency: sfPool ? workers : 1,
            specialists,
            selectedSpecialists: specialists.slice(0, 3).map((s) => s.name),
            signals,
            signal: ctx.signal,
            onProgress: (p) => ctx.progress?.(`${Math.floor((100 * p.done) / p.total)}%`),
          });
        } finally {
          await sfPool?.close();
        }

        const previewId = crypto.randomUUID().slice(0, 10);
        previews.set(previewId, built);
        while (previews.size > 8) {
          const oldest = previews.keys().next().value;
          if (oldest) previews.delete(oldest);
        }

        return {
          previewId,
          title: built.title,
          eco: built.eco,
          side: built.side,
          elo: built.elo,
          stats: built.stats,
          chapters: built.chapters.map((c) => ({
            title: c.title,
            lines: c.lineCount,
            maxMove: c.maxFullMove,
            samplePgn: c.pgn.split('\n\n').slice(1).join(' ').slice(0, 260),
          })),
        };
      },
    },
    {
      tier: 'read',
      labelEl: 'Ανάλυση Φινάλε',
      labelEn: 'Endgame analysis',
      schema: {
        name: 'analyze_my_endgames',
        description: 'Scans the user\'s "My Games" database, filters out already-lost middlegames using Stockfish, and identifies genuine weak endgame categories and concrete FEN drills.',
        parameters: {
          type: 'object',
          properties: {
            playerName: { type: 'string', description: 'Optional player username/name (auto-detected from My Games if omitted)' },
            maxGames: { type: 'number', description: 'Recent games to scan (default 180)' },
          },
          required: [],
        },
      },
      execute: async (args, ctx) => {
        const playerName = typeof args.playerName === 'string' ? args.playerName.trim() : undefined;
        const maxGames = typeof args.maxGames === 'number' ? args.maxGames : 180;
        const report = await analyzePersonalizedEndgamesServer(services, {
          playerName,
          maxGames,
          signal: ctx.signal,
        });
        for (const d of report.drills) ctx.seenFens.add(d.fen);

        // Automatically emit up to 3 verified 1-click practice cards so small/local models never have to echo raw FENs
        const topDrills = report.drills.slice(0, 3);
        let emittedDrillCards = 0;
        for (const d of topDrills) {
          const already = ctx.confirmations.some(
            (c) => c.kind === 'open_endgame_drill' && String(c.payload.fen ?? '') === d.fen,
          );
          if (already) continue;
          ctx.confirmations.push({
            id: crypto.randomUUID().slice(0, 10),
            kind: 'open_endgame_drill',
            titleEl: 'Άνοιγμα φινάλε για εξάσκηση',
            titleEn: 'Open endgame drill',
            summaryEl: `${d.title.el} (${d.goal === 'win' ? 'Στόχος: Νίκη' : 'Στόχος: Ισοπαλία'})`,
            summaryEn: `${d.title.en} (${d.goal === 'win' ? 'Goal: Win' : 'Goal: Draw'})`,
            payload: {
              fen: d.fen,
              goal: d.goal,
              cat: d.cat,
              title: ctx.lang === 'el' ? d.title.el : d.title.en,
              titleEl: d.title.el,
              titleEn: d.title.en,
              ideaEl: d.idea.el,
              ideaEn: d.idea.en,
              source: d.source,
              eval: d.eval,
              pv: d.pv,
            },
            status: 'pending',
          });
          emittedDrillCards++;
        }

        return {
          playerNames: report.playerNames,
          scannedGames: report.scannedGames,
          verifiedEndgames: report.verifiedEndgames,
          excludedMiddlegameLosses: report.excludedMiddlegameLosses,
          emittedDrillCards,
          note: 'Interactive 1-click drill cards are already shown below your reply. Do NOT print FEN strings, tool names, markdown links, or default_api syntax.',
          categories: report.categories,
          drills: topDrills.map((d) => ({
            cat: d.cat,
            goal: d.goal,
            evalCp: d.eval,
            title: ctx.lang === 'el' ? d.title.el : d.title.en,
            opponent: d.source.white === d.source.black ? '' : `${d.source.white} vs ${d.source.black}`,
            result: d.source.result,
          })),
        };
      },
    },

    // -----------------------------------------------------------------------
    // CONFIRM-TIER TOOLS (NEVER auto-executed -> emit 1-click ConfirmationCard!)
    // -----------------------------------------------------------------------
    {
      tier: 'confirm',
      labelEl: 'Αποθήκευση ρεπερτορίου',
      labelEn: 'Save repertoire',
      schema: {
        name: 'save_repertoire_to_db',
        description: 'Proposes saving a built repertoire preview (by previewId) into a new local .kbdb database, optionally adding verified AI coach comments. Never saves without user confirmation.',
        parameters: {
          type: 'object',
          properties: {
            previewId: { type: 'string', description: 'Preview ID returned by build_repertoire_preview' },
            name: { type: 'string', description: 'Database name' },
            withAiComments: { type: 'boolean', description: 'Whether to enrich chapters with verified structured JSON AI coach notes before saving' },
          },
          required: ['previewId'],
        },
      },
      execute: async (args, ctx) => {
        const previewId = String(args.previewId ?? '').trim();
        const built = previews.get(previewId);
        if (!built) return { ok: false, error: 'Preview not found. Call build_repertoire_preview first.' };
        const name = (typeof args.name === 'string' && args.name.trim()) || built.title;
        const withAiComments = Boolean(args.withAiComments);
        const card: ConfirmationCard = {
          id: crypto.randomUUID().slice(0, 10),
          kind: 'save_repertoire_to_db',
          titleEl: 'Αποθήκευση Ρεπερτορίου',
          titleEn: 'Save Repertoire',
          summaryEl: `${name} (${built.stats.chapters} κεφάλαια, ${built.stats.positions} θέσεις, έως κίνηση ${built.stats.maxFullMove})`,
          summaryEn: `${name} (${built.stats.chapters} chapters, ${built.stats.positions} positions, depth up to move ${built.stats.maxFullMove})`,
          payload: { previewId, name, side: built.side, elo: built.elo, withAiComments, lang: ctx.lang },
          status: 'pending',
        };
        ctx.confirmations.push(card);
        return { queuedForConfirmation: true, cardId: card.id, name };
      },
    },
    {
      tier: 'confirm',
      labelEl: 'Εξάσκηση φινάλε',
      labelEn: 'Open endgame drill',
      schema: {
        name: 'open_endgame_drill',
        description: 'Proposes opening a personalized weak-endgame position directly in EndgamePlay for the user to practice.',
        parameters: {
          type: 'object',
          properties: {
            fen: { type: 'string', description: 'Verified endgame FEN from analyze_my_endgames' },
            goal: { type: 'string', enum: ['win', 'draw'], description: 'Training goal (win or draw)' },
            cat: { type: 'string', enum: ['pawns', 'knight', 'bishop', 'bn', 'rook', 'exchange', 'queen'], description: 'Endgame category' },
            title: { type: 'string', description: 'Short descriptive title' },
          },
          required: ['fen', 'goal'],
        },
      },
      execute: async (args, ctx) => {
        const fen = String(args.fen ?? '').trim();
        try {
          Position.fromFen(fen);
        } catch {
          return { ok: false, error: 'Invalid FEN for endgame drill.' };
        }
        const existing = ctx.confirmations.find(
          (c) => c.kind === 'open_endgame_drill' && String(c.payload.fen ?? '') === fen,
        );
        if (existing) {
          return { queuedForConfirmation: true, alreadyQueued: true, cardId: existing.id };
        }
        const goal = args.goal === 'win' ? 'win' : 'draw';
        const cat = typeof args.cat === 'string' ? args.cat : 'rook';
        const title = (typeof args.title === 'string' && args.title.trim()) || (ctx.lang === 'el' ? 'Εξατομικευμένο φινάλε' : 'Personalized endgame');
        const card: ConfirmationCard = {
          id: crypto.randomUUID().slice(0, 10),
          kind: 'open_endgame_drill',
          titleEl: 'Άνοιγμα φινάλε για εξάσκηση',
          titleEn: 'Open endgame drill',
          summaryEl: `${title} (${goal === 'win' ? 'Στόχος: Νίκη' : 'Στόχος: Ισοπαλία'})`,
          summaryEn: `${title} (${goal === 'win' ? 'Goal: Win' : 'Goal: Draw'})`,
          payload: { fen, goal, cat, title },
          status: 'pending',
        };
        ctx.confirmations.push(card);
        return { queuedForConfirmation: true, cardId: card.id };
      },
    },
    {
      tier: 'confirm',
      labelEl: 'Μετάφραση βάσης',
      labelEn: 'Translate database',
      schema: {
        name: 'translate_database_comments',
        description:
          'Proposes translating all prose comments and chapter titles inside an existing local database or imported book into a target language while mathematically guaranteeing 100% identical chess moves, variations, NAGs, and arrows. Never modifies the database without user confirmation.',
        parameters: {
          type: 'object',
          properties: {
            dbName: { type: 'string', description: 'Database or book name (partial match allowed)' },
            dbId: { type: 'string', description: 'Exact database ID if known' },
            targetLang: {
              type: 'string',
              enum: APP_LANGS.map((l) => l.code),
              description: 'Target language code (e.g. el for Greek, en for English)',
            },
          },
          required: ['targetLang'],
        },
      },
      execute: async (args, ctx) => {
        const rawLang = String(args.targetLang ?? ctx.lang).trim().toLowerCase();
        const targetLang: AppLang = isAppLang(rawLang) ? rawLang : ctx.lang;
        const named = [args.dbId, args.dbName].some((name) => typeof name === 'string' && name.trim());
        const books = lib.list().filter((d) => d.origin === 'book' && !d.missing);
        const target = resolveDb(lib, named ? { dbId: args.dbId, dbName: args.dbName } : { dbId: books.sort((a, b) => b.created - a.created)[0]?.id ?? '-' });
        if (!target) return named ? noDb(lib, args.dbId, args.dbName) : { ...noDb(lib), error: 'Which database? Ask the user, and give its dbId or dbName.' };
        const langName = langDisplayName(targetLang);
        const card: ConfirmationCard = {
          id: crypto.randomUUID().slice(0, 10),
          kind: 'translate_database_comments',
          titleEl: 'Μετάφραση σχολίων βάσης',
          titleEn: 'Translate database comments',
          summaryEl: `${target.name} (${target.games} εγγραφές) -> ${langName} (οι κινήσεις μένουν 100% άθικτες)`,
          summaryEn: `${target.name} (${target.games} entries) -> ${langName} (all moves stay 100% untouched)`,
          payload: { dbId: target.id, dbName: target.name, targetLang },
          status: 'pending',
        };
        ctx.confirmations.push(card);
        return { queuedForConfirmation: true, cardId: card.id, dbId: target.id, dbName: target.name, targetLang };
      },
    },
    ...createBoardTools(lib),
    ...createCoachTools(services),
    ...createDbAndOtbTools(services),
    ...createTrainingPlayTools(services),
    ...createWatchTools(services),
  ];

  return new Map(tools.map((t) => [t.schema.name, t]));
}
