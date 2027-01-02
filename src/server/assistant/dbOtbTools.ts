/**
 * Phase 2 Full-Hands Ruru Assistant tools: Databases, Game Search, Opening Tree,
 * Player Stats, Opponent Prep, My Games Sync, and OTB Tournaments Finder.
 * - Read & safe-UI tools execute automatically.
 * - Write/destructive DB operations (create, rename, delete) ALWAYS emit a 1-click ConfirmationCard.
 */
import crypto from 'node:crypto';
import { BLACK, Position, START_FEN, WHITE } from '../../core/chess.ts';
import { decodeGame } from '../../core/codec.ts';
import {
  DEFAULT_OTB_FILTERS,
  cardPrizeSummary,
  filterOtbTournaments,
  isTournamentPast,
  isTournamentStarted,
  localIsoDate,
  tournamentFeeRangeEur,
  type OtbAgeGroup,
  type OtbFilters,
  type OtbSort,
  type OtbTitle,
} from '../../core/otb.ts';
import { parseGames } from '../../core/pgn.ts';
import { evalToCp, resolveUserNames } from '../../core/repertoire/index.ts';
import type { AssistantUiAction, ConfirmationCard } from '../../core/assistant/types.ts';
import { PositionIndex } from '../db/posindex.ts';
import { SPEED_BLITZ, SPEED_CLASSICAL, SPEED_CORR, SPEED_RAPID } from '../db/speed.ts';
import { GF_DELETED, type GameDatabase, type GameRow, type SearchCriteria } from '../db/store.ts';
import { treeQuery } from '../db/treePool.ts';
import type { Library } from '../library.ts';
import { myGamesOf } from '../mygames.ts';
import { loadOtbCatalog } from '../otb.ts';
import { findStockfishEngine } from '../repertoire.ts';
import { RESULT_TEXT } from '../text.ts';
import type { AssistantServices, RegisteredTool, ToolRunContext } from './registry.ts';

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
  india: 'IN',
  ινδια: 'IN',
  brazil: 'BR',
  βραζιλια: 'BR',
  uae: 'AE',
};

const SPEEDS: Record<string, number> = { classical: SPEED_CLASSICAL, rapid: SPEED_RAPID, blitz: SPEED_BLITZ, correspondence: SPEED_CORR };

const OTB_TITLES = new Set<OtbTitle>(['GM', 'IM', 'FM', 'CM', 'WGM', 'WIM', 'WFM', 'WCM']);

function pushUi(ctx: ToolRunContext, ...actions: AssistantUiAction[]): void {
  if (!ctx.uiActions) ctx.uiActions = [];
  ctx.uiActions.push(...actions);
}

function normStr(s: string): string {
  return s
    .trim()
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');
}

function normalizeCountryCode(raw: string): string {
  const t = raw.trim();
  if (/^[A-Za-z]{2}$/.test(t)) return t.toUpperCase();
  return COUNTRY_NAME_TO_ISO[normStr(t)] ?? '';
}

/** 20250511 -> "2025-05-11", and "2025" when the month is not known. */
function formatGameDate(dateNum: number): string {
  const [y, m, d] = [Math.floor(dateNum / 10000), Math.floor(dateNum / 100) % 100, dateNum % 100];
  return y ? [y, ...(m ? [m, ...(d ? [d] : [])] : [])].map((n) => String(n).padStart(2, '0')).join('-') : '';
}

/** "2025-05-11" -> 20250511; 0 when it is not a date. */
const dateNumber = (iso: unknown): number => Number(/^(\d{4})-(\d\d)-(\d\d)$/.exec(String(iso ?? '').trim())?.slice(1).join('')) || 0;

function formatGameYear(dateNum: number): string {
  if (!dateNum) return '';
  const y = Math.floor(dateNum / 10000);
  return y > 0 ? String(y) : '';
}

type DbRef = { id: string; name: string; file: string; games: number; kind: string; origin?: string; busy?: { kind: string } | null };

/** The names (or ids) of a database that a tool was called with. */
const askedDb = (...names: unknown[]): string[] => names.filter((n): n is string => typeof n === 'string' && n.trim() !== '');

/**
 * The database of this id or name; when the tool was called with neither, the one it usually works on. With a name that
 * no database has the answer is null, never another database in its place. Throws while its games cannot be read yet.
 */
export function resolveDb(
  lib: Library,
  opts: { dbId?: unknown; dbName?: unknown; preferIndexed?: boolean; preferMyGames?: boolean },
): DbRef | null {
  const all: DbRef[] = lib.list().filter((d) => !d.missing);
  const closed = (d: DbRef) => d.busy?.kind === 'import' || d.busy?.kind === 'convert';
  const opened = (d: DbRef) => {
    if (closed(d)) throw new Error(`"${d.name}" is still being ${d.busy!.kind === 'import' ? 'imported' : 'converted'}. Try again when it is finished.`);
    return d;
  };
  const mine = () => all.find((d) => d.kind === 'mygames' || normStr(d.name).includes('οι παρτιδες μου') || normStr(d.name) === 'my games');
  const reference = () => {
    const refId = (lib.settings.ui as Record<string, unknown> | undefined)?.referenceDb;
    return (
      all.find((d) => d.id === refId && d.games > 0) ??
      all.filter((d) => d.games > 0 && !d.busy && PositionIndex.exists(d.file.replace(/\.[^.]+$/, ''))).sort((a, b) => b.games - a.games)[0]
    );
  };
  const asked = askedDb(opts.dbId, opts.dbName);
  for (const name of asked) {
    const q = normStr(name);
    const found =
      all.find((d) => d.id === name) ??
      (/^(my ?games|οι παρτιδες μου)$/.test(q) ? mine() : undefined) ??
      all.find((d) => normStr(d.name) === q) ??
      all.find((d) => normStr(d.name).includes(q)) ??
      (/^(the )?reference( db| database| base)?$|^βαση αναφορας$/.test(q) ? reference() : undefined);
    if (found) return opened(found);
  }
  if (asked.length) return null;
  const usual = (opts.preferMyGames && mine()) || (opts.preferIndexed && reference()) || all.filter((d) => !closed(d)).sort((a, b) => b.games - a.games)[0];
  return usual ? opened(usual) : null;
}

/** After an edit the position index is built again, for a few seconds: until then a position cannot be looked up. */
const indexBusy = (db: DbRef) => ({ ok: false, error: `The position index of "${db.name}" is being updated. Try again in a few seconds.` });

/** What a tool answers when there is no such database: with the names that exist, so the next call can be right. */
export function noDb(lib: Library, ...names: unknown[]) {
  const asked = askedDb(...names);
  return {
    ok: false,
    error: asked.length ? `No database is called "${asked.at(-1)}".` : 'There is no database for this yet.',
    databases: lib
      .list()
      .filter((d) => !d.missing)
      .slice(0, 40)
      .map((d) => d.name),
  };
}

/** The user wrote a part of its name, read it in the last answer, or means the database of the open game. */
function userSpokeOf(db: DbRef, ctx: ToolRunContext): boolean {
  if (ctx.userTranscript === undefined || db.id === ctx.board?.sourceDbId) return true;
  const said = normStr(`${ctx.userTranscript}\n${ctx.lastAnswer ?? ''}`);
  const name = normStr(db.name);
  const words = name.split(/[^\p{L}\p{N}]+/u).filter((w) => w.length > 2);
  return said.includes(name) || words.some((w) => said.includes(w)) || (db.kind === 'mygames' && said.includes('my games'));
}

/** The database to rename or delete: named by the user, and only one can be meant. */
function dbToChange(lib: Library, args: Record<string, unknown>, ctx: ToolRunContext): DbRef | ReturnType<typeof noDb> {
  const asked = askedDb(args.dbId, args.dbName);
  if (!asked.length) return { ...noDb(lib), error: 'Which database? Ask the user, and give its dbId or dbName.' };
  const target = resolveDb(lib, args);
  if (!target) return noDb(lib, ...asked);
  if (!userSpokeOf(target, ctx)) return { ...noDb(lib), error: `The user did not speak of "${target.name}". Do not take another database in place of the one they named: say which ones there are, and ask.` };
  if (asked.some((n) => n === target.id || normStr(n) === normStr(target.name))) return target;
  const all = lib.list().filter((d) => !d.missing);
  const alike = all.filter((d) => asked.some((n) => normStr(d.name).includes(normStr(n)))).map((d) => d.name);
  return alike.length > 1 ? { ok: false, error: 'More than one database has this in its name: ask the user which one.', databases: alike } : target;
}

function parseResultCodes(raw: unknown): number[] | undefined {
  const list = Array.isArray(raw) ? raw : typeof raw === 'string' ? [raw] : [];
  const out: number[] = [];
  for (const item of list) {
    const s = String(item ?? '').trim().toLowerCase();
    if (s === '1-0' || s === 'white' || s === '1') out.push(1);
    else if (s === '1/2-1/2' || s === 'draw' || s === '0.5' || s === '1/2' || s === '2') out.push(2);
    else if (s === '0-1' || s === 'black' || s === '3') out.push(3);
    else if (s === '*' || s === 'ongoing' || s === '0') out.push(0);
  }
  return out.length ? [...new Set(out)] : undefined;
}

function summarizeRows(rows: GameRow[]) {
  return rows.map((r) => ({
    gameId: r.id,
    white: r.white,
    black: r.black,
    welo: r.welo || null,
    belo: r.belo || null,
    result: RESULT_TEXT[r.result] ?? '*',
    eco: r.eco || '',
    event: r.event || '',
    date: formatGameDate(r.date),
    moves: Math.ceil(r.plies / 2),
  }));
}

/** The names of the user in "My Games". */
function myNames(lib: Library, target: DbRef, db: GameDatabase, ids: ArrayLike<number>): string[] {
  const { lichess, chesscom } = lib.settings.myGames ?? {};
  return target.kind === 'mygames' ? resolveUserNames(db.rows(Array.from(ids).slice(-500)), [lichess ?? '', chesscom ?? '']) : [];
}

/** The names of the user: the accounts of "My Games", or the one who plays in most of its games. */
function namesOfUser(lib: Library): string[] {
  const mine = lib.list().find((d) => d.kind === 'mygames');
  if (!mine) return [];
  const { db } = lib.handle(mine.id);
  return myNames(lib, mine, db, db.search({ deleted: false }));
}

/** The side of the user in a game, "neither" for a game of others, null when nobody knows who the user is. */
export function sideOfUser(lib: Library, white: string | undefined, black: string | undefined): 'white' | 'black' | 'neither' | null {
  const [w, b] = [white, black].map((name) => name?.trim().toLowerCase() ?? '');
  if (!w && !b) return null;
  let names: string[] = [];
  try {
    names = namesOfUser(lib);
  } catch {
    // "My Games" cannot be read right now
  }
  return !names.length ? null : names.includes(w) ? 'white' : names.includes(b) ? 'black' : 'neither';
}

/** Is this one of the players? Words in any order, like the search: "Magnus Carlsen" is "Carlsen, Magnus". */
const isOneOf = (names: string[]) => (name: string) => names.some((n) => normStr(n).split(/[\s,]+/).every((w) => normStr(name).includes(w)));

/** Won, drawn and lost, as the player sees it. */
function scoreOf(rows: GameRow[], isPlayer: (name: string) => boolean) {
  const n = { wins: 0, draws: 0, losses: 0 };
  for (const r of rows) {
    if (r.result === 2) n.draws++;
    else if (r.result === 1 || r.result === 3) n[(r.result === 1) === isPlayer(r.white) ? 'wins' : 'losses']++;
  }
  const games = n.wins + n.draws + n.losses;
  return { ...n, scorePct: games ? Math.round(((n.wins + 0.5 * n.draws) / games) * 1000) / 10 : 0 };
}

/** The newest games first. A huge list stays in the order of its database: sorting it takes too long. */
const newestFirst = (db: GameDatabase, ids: ArrayLike<number>): number[] =>
  ids.length > 50_000 ? Array.from(ids).reverse() : Array.from(db.sortIds(Int32Array.from(ids), 'date', true));

function fen4Key(fen: string): string {
  const parts = fen.split(' ');
  return parts.length >= 4 ? `${parts[0]} ${parts[1]} ${parts[2]} ${parts[3]}` : fen;
}

function winProbFromCp(cp: number): number {
  const clamped = Math.max(-2000, Math.min(2000, cp));
  return 1 / (1 + Math.exp(-0.00368208 * clamped));
}

export interface RepertoireDeviationItem {
  gameId: number;
  white: string;
  black: string;
  result: string;
  year: string;
  event: string;
  eco: string;
  deviationPly: number;
  moveLabel: string;
  deviatedColor: 'white' | 'black';
  whoDeviated: 'us' | 'opponent' | 'unknown';
  playedSan: string;
  expectedSans: string[];
  matchedPlies: number;
  fenBefore: string;
  fenAfter: string;
}

export interface RepertoireDeviationReport {
  repertoireDb: { id: string; name: string; games: number; positionsIndexed: number };
  gamesDb: { id: string; name: string; scanned: number };
  userNames: string[];
  matchedGames: number;
  fullyInBookGames: number;
  userDeviations: number;
  opponentDeviations: number;
  deviations: RepertoireDeviationItem[];
}

/**
 * Pure deterministic comparator: walks every mainline + variation of `repertoireDb` and finds the exact first
 * move where recent games in `gamesDb` deviate from the prepared repertoire.
 */
export function detectRepertoireDeviations(
  lib: Library,
  opts: {
    repertoireDbId: string;
    gamesDbId: string;
    side?: 'white' | 'black' | 'both';
    playerName?: string;
    maxGames?: number;
  },
): RepertoireDeviationReport | null {
  const repEntry = lib.list().find((d) => d.id === opts.repertoireDbId);
  const gamesEntry = lib.list().find((d) => d.id === opts.gamesDbId);
  if (!repEntry || !gamesEntry) return null;

  const repHandle = lib.handle(repEntry.id);
  const gamesHandle = lib.handle(gamesEntry.id);

  // 1. Build complete repertoire transposition map: fen4Key(parent) -> Map<uci, san> across ALL mainlines & variations
  const repMap = new Map<string, Map<string, string>>();
  const repRows = repHandle.db.db
    .prepare(`SELECT id FROM games WHERE (flags & ${GF_DELETED}) = 0 ORDER BY id ASC LIMIT 500`)
    .all() as Array<{ id: number }>;

  let commonPrefix: string[] | null = null;
  for (const rr of repRows) {
    const md = repHandle.db.moveData(rr.id);
    if (!md) continue;
    const game = decodeGame(md.tokens, null, md.fen ?? START_FEN);
    const mainUcis: string[] = [];
    let cur = game.root;
    while (cur.children[0]) {
      const parentPos = cur.position();
      mainUcis.push(parentPos.moveToUci(cur.children[0].move));
      cur = cur.children[0];
    }
    if (mainUcis.length) {
      if (commonPrefix === null) commonPrefix = mainUcis;
      else {
        let k = 0;
        while (k < commonPrefix.length && k < mainUcis.length && commonPrefix[k] === mainUcis[k]) k++;
        commonPrefix = commonPrefix.slice(0, k);
      }
    }
    const walk = (parent: typeof game.root) => {
      if (!parent.children.length) return;
      const pKey = fen4Key(parent.fen);
      let bucket = repMap.get(pKey);
      if (!bucket) {
        bucket = new Map<string, string>();
        repMap.set(pKey, bucket);
      }
      const pPos = parent.position();
      for (const ch of parent.children) {
        const uci = pPos.moveToUci(ch.move);
        if (!bucket.has(uci)) bucket.set(uci, ch.san);
        walk(ch);
      }
    };
    walk(game.root);
  }

  const commonPrefixLen = commonPrefix?.length ?? 0;
  const maxGames = Math.max(10, Math.min(400, opts.maxGames ?? 150));
  const gameRows = gamesHandle.db.db
    .prepare(
      `SELECT g.id, pw.name AS white, pb.name AS black, g.result, g.date, ev.name AS event, g.eco
       FROM games g
       JOIN players pw ON pw.id = g.white
       JOIN players pb ON pb.id = g.black
       JOIN events ev ON ev.id = g.event
       WHERE (g.flags & ${GF_DELETED}) = 0 AND g.plies >= 4
       ORDER BY g.date DESC, g.id DESC
       LIMIT ?`,
    )
    .all(maxGames) as Array<{
    id: number;
    white: string;
    black: string;
    result: number;
    date: number;
    event: string;
    eco: string;
  }>;

  const explicitNames: string[] = [];
  if (opts.playerName?.trim()) explicitNames.push(opts.playerName.trim());
  if (!explicitNames.length && lib.settings.myGames) {
    if (lib.settings.myGames.lichess) explicitNames.push(lib.settings.myGames.lichess);
    if (lib.settings.myGames.chesscom) explicitNames.push(lib.settings.myGames.chesscom);
  }
  const userNames = resolveUserNames(gameRows, explicitNames);
  const userSet = new Set(userNames);

  const sideFilter = opts.side === 'white' || opts.side === 'black' ? opts.side : 'both';
  const minUsPlies = commonPrefixLen >= 2 ? Math.min(2, commonPrefixLen) : 1;
  const minOppPlies = commonPrefixLen >= 4 ? Math.min(4, commonPrefixLen) : 2;

  const deviations: RepertoireDeviationItem[] = [];
  let matchedGames = 0;
  let fullyInBookGames = 0;

  for (const r of gameRows) {
    const wIsUser = userSet.has(r.white.trim().toLowerCase());
    const bIsUser = userSet.has(r.black.trim().toLowerCase());
    if (sideFilter === 'white' && userSet.size > 0 && !wIsUser) continue;
    if (sideFilter === 'black' && userSet.size > 0 && !bIsUser) continue;

    const md = gamesHandle.db.moveData(r.id);
    if (!md) continue;
    const g = decodeGame(md.tokens, null, md.fen ?? START_FEN);
    const main = g.mainline();
    if (!main.length) continue;

    let inBookPlies = 0;
    let foundDev: RepertoireDeviationItem | null = null;
    let parent = g.root;
    for (let i = 0; i < main.length; i++) {
      const node = main[i];
      const pKey = fen4Key(parent.fen);
      const expected = repMap.get(pKey);
      if (!expected || expected.size === 0) {
        if (inBookPlies >= minUsPlies) {
          matchedGames++;
          fullyInBookGames++;
        }
        break;
      }
      const pPos = parent.position();
      const uci = pPos.moveToUci(node.move);
      if (expected.has(uci)) {
        inBookPlies++;
        parent = node;
        continue;
      }

      const deviatedColor: 'white' | 'black' = pPos.turn === WHITE ? 'white' : 'black';
      const whoDeviated: 'us' | 'opponent' | 'unknown' =
        userSet.size === 0
          ? 'unknown'
          : (deviatedColor === 'white' && wIsUser) || (deviatedColor === 'black' && bIsUser)
            ? 'us'
            : (deviatedColor === 'white' && bIsUser) || (deviatedColor === 'black' && wIsUser)
              ? 'opponent'
              : 'unknown';

      const reqPlies = whoDeviated === 'opponent' ? minOppPlies : minUsPlies;
      if (inBookPlies >= reqPlies) {
        matchedGames++;
        const moveNum = Math.ceil(node.ply / 2);
        foundDev = {
          gameId: r.id,
          white: r.white,
          black: r.black,
          result: RESULT_TEXT[r.result] ?? '*',
          year: formatGameYear(r.date),
          event: r.event,
          eco: r.eco || '',
          deviationPly: node.ply,
          moveLabel: `${moveNum}${deviatedColor === 'white' ? '.' : '...'} ${node.san}`,
          deviatedColor,
          whoDeviated,
          playedSan: node.san,
          expectedSans: [...expected.values()].slice(0, 5),
          matchedPlies: inBookPlies,
          fenBefore: parent.fen,
          fenAfter: node.fen,
        };
      }
      break;
    }

    if (foundDev) deviations.push(foundDev);
  }

  // Prioritize OUR deviations first, then deeper opening matches, then newest games
  deviations.sort((a, b) => {
    const rank = (x: RepertoireDeviationItem) => (x.whoDeviated === 'us' ? 0 : x.whoDeviated === 'unknown' ? 1 : 2);
    const rd = rank(a) - rank(b);
    if (rd !== 0) return rd;
    if (b.matchedPlies !== a.matchedPlies) return b.matchedPlies - a.matchedPlies;
    return b.gameId - a.gameId;
  });

  return {
    repertoireDb: { id: repEntry.id, name: repEntry.name, games: repEntry.games, positionsIndexed: repMap.size },
    gamesDb: { id: gamesEntry.id, name: gamesEntry.name, scanned: gameRows.length },
    userNames,
    matchedGames,
    fullyInBookGames,
    userDeviations: deviations.filter((d) => d.whoDeviated === 'us').length,
    opponentDeviations: deviations.filter((d) => d.whoDeviated === 'opponent').length,
    deviations,
  };
}

// Prefer exact names. Only try a spelling variant if the original query had no hits.
function alternateSurname(db: GameDatabase, player: string): string | undefined {
  if (!/^\p{L}{5,}$/u.test(player)) return;
  const normalized = player.toLowerCase();
  const variants = new Set([
    normalized.replace(/ch/g, 'tsch').replace(/oi$/, 'oj'),
    normalized.replace(/tsch/g, 'ch').replace(/oj$/, 'oi'),
  ]);
  variants.delete(normalized);
  for (const variant of variants) {
    const matches = db.players(variant, 30).filter(row => row.name.split(',')[0].trim().toLowerCase() === variant);
    if (matches.length) return matches[0].name.split(',')[0].trim();
  }
}

export function createDbAndOtbTools(services: AssistantServices): RegisteredTool[] {
  const { lib } = services;

  return [
    {
      tier: 'read',
      labelEl: 'Λίστα βάσεων',
      labelEn: 'List databases',
      schema: {
        name: 'list_databases',
        description: 'Lists available local chess databases (id, name, game count, origin, indexed status), optionally filtered by a text query.',
        parameters: {
          type: 'object',
          properties: {
            query: { type: 'string', description: 'Optional partial name filter' },
            origin: { type: 'string', description: 'Optional origin filter (e.g. "book", "mygames", "prep")' },
          },
          required: [],
        },
      },
      execute: async (args) => {
        const q = typeof args.query === 'string' ? normStr(args.query) : '';
        const orig = typeof args.origin === 'string' ? args.origin.trim().toLowerCase() : '';
        const list = lib
          .list()
          .filter((d) => !d.missing)
          .filter((d) => (!q || normStr(d.name).includes(q)) && (!orig || (d.origin ?? '').toLowerCase() === orig || d.kind.toLowerCase() === orig))
          .sort((a, b) => b.games - a.games);
        const access = new Map<string, { available: boolean; canSaveCopy?: boolean; readOnly?: boolean }>();
        if (services.privateMcp) {
          try {
            const { client } = await services.privateMcp.catalogue();
            const rows = await client.call('list_databases', {});
            if (Array.isArray(rows)) for (const db of rows) access.set(db.id, {
              available: db.available, canSaveCopy: db.canSaveCopy, readOnly: db.readOnly,
            });
          } catch {
            // The local library remains readable when the separate bridge is offline.
          }
        }
        return {
          total: list.length,
          databases: list.slice(0, 30).map((d) => ({
            ...access.get(d.id),
            id: d.id,
            name: d.name,
            games: d.games,
            kind: d.kind,
            origin: d.origin ?? null,
            indexed: PositionIndex.exists(d.file.replace(/\.[^.]+$/, '')),
          })),
        };
      },
    },
    {
      tier: 'read',
      labelEl: 'Αναζήτηση παρτίδων',
      labelEn: 'Search games',
      schema: {
        name: 'search_games',
        description:
          'Searches games inside a local database by player, White/Black, event, ECO code, dates, Elo, result, length, speed, annotated flag, or board position FEN. Without a database it searches "My Games", and for a player that is not there also the reference database. Can also open the filtered database tab in the UI.',
        parameters: {
          type: 'object',
          properties: {
            dbId: { type: 'string', description: 'Exact database ID (from list_databases)' },
            dbName: { type: 'string', description: 'Database name (partial match, or "My Games")' },
            player: { type: 'string', description: 'Player name (either color). Leave it out for the games of the user' },
            color: { type: 'string', enum: ['white', 'black'], description: 'Only when the user names a color ("with black"): the color of `player`, or of the user without one' },
            white: { type: 'string', description: 'White player name' },
            black: { type: 'string', description: 'Black player name' },
            event: { type: 'string', description: 'Event / tournament name' },
            ecoFrom: { type: 'string', description: 'Start ECO code (e.g. "B10")' },
            ecoTo: { type: 'string', description: 'End ECO code (e.g. "B19")' },
            yearFrom: { type: 'number', description: 'Minimum year' },
            yearTo: { type: 'number', description: 'Maximum year' },
            dateFrom: { type: 'string', description: 'First day, "YYYY-MM-DD"' },
            dateTo: { type: 'string', description: 'Last day' },
            eloFrom: { type: 'number', description: 'Minimum Elo of either player' },
            opponentEloFrom: { type: 'number', description: 'Minimum Elo of the opponent of `player` (or of the user)' },
            opponentEloTo: { type: 'number', description: 'Maximum Elo of the opponent' },
            minMoves: { type: 'number', description: 'Minimum length in moves' },
            maxMoves: { type: 'number', description: 'Maximum length in moves' },
            speed: { type: 'string', enum: ['classical', 'rapid', 'blitz', 'correspondence'] },
            result: {
              type: 'string',
              description: 'Result filter: "1-0", "0-1", "1/2-1/2" or "*"; or "win" / "loss" as seen by `player` (in "My Games", by the user)',
            },
            annotated: { type: 'boolean', description: 'Only annotated games if true' },
            fen: { type: 'string', description: 'Optional FEN: only games that reach this exact position (requires indexed DB). For an opening by name, `lookup_opening` gives its FEN' },
            limit: { type: 'number', description: 'Max games to return (1-25, default 12)' },
            openInDbTab: { type: 'boolean', description: 'If true, opens the database tab pre-filtered with these search criteria' },
          },
          required: [],
        },
      },
      execute: async function searchGames(args, ctx) {
        const hasFen = typeof args.fen === 'string' && args.fen.trim().length > 0;
        const target = resolveDb(lib, {
          dbId: args.dbId,
          dbName: args.dbName,
          preferIndexed: hasFen,
          preferMyGames: !hasFen && !args.dbId && !args.dbName,
        });
        if (!target) return noDb(lib, args.dbId, args.dbName);
        const h = lib.handle(target.id);
        const criteria: SearchCriteria = { deleted: false };
        if (typeof args.player === 'string' && args.player.trim()) criteria.player = args.player.trim();
        if (typeof args.white === 'string' && args.white.trim()) criteria.white = args.white.trim();
        if (typeof args.black === 'string' && args.black.trim()) criteria.black = args.black.trim();
        if (typeof args.event === 'string' && args.event.trim()) criteria.event = args.event.trim();
        if (typeof args.ecoFrom === 'string' && args.ecoFrom.trim()) criteria.ecoFrom = args.ecoFrom.trim().toUpperCase();
        if (typeof args.ecoTo === 'string' && args.ecoTo.trim()) criteria.ecoTo = args.ecoTo.trim().toUpperCase();
        if (typeof args.yearFrom === 'number' && Number.isFinite(args.yearFrom)) criteria.yearFrom = Math.round(args.yearFrom);
        if (typeof args.yearTo === 'number' && Number.isFinite(args.yearTo)) criteria.yearTo = Math.round(args.yearTo);
        if (typeof args.eloFrom === 'number' && Number.isFinite(args.eloFrom)) criteria.eloFrom = Math.round(args.eloFrom);
        criteria.dateFrom = dateNumber(args.dateFrom) || undefined;
        criteria.dateTo = dateNumber(args.dateTo) || undefined;
        if (typeof args.minMoves === 'number' && args.minMoves > 0) criteria.minPlies = Math.round(args.minMoves) * 2 - 1;
        if (typeof args.maxMoves === 'number' && args.maxMoves > 0) criteria.maxPlies = Math.round(args.maxMoves) * 2;
        if (typeof args.speed === 'string' && args.speed) criteria.speeds = SPEEDS[args.speed];
        const results = parseResultCodes(args.result);
        const outcome = typeof args.result === 'string' ? /^(win|won|loss|lost|lose)s?$/i.exec(args.result.trim())?.[1][0].toLowerCase() : undefined;
        if (results) criteria.results = results;
        else if (!outcome && typeof args.result === 'string' && args.result.trim()) {
          return { ok: false, error: `Unknown result "${args.result}": use "1-0", "0-1", "1/2-1/2", "*", "win" or "loss".` };
        }
        if (args.annotated === true) criteria.annotated = true;

        let normFen: string | undefined;
        if (hasFen) {
          if (target.busy?.kind === 'index') return indexBusy(target);
          if (!h.index) {
            return { ok: false, error: `Database "${target.name}" does not have a position index yet. Build its index first or choose an indexed database.` };
          }
          try {
            const p = Position.fromFen(String(args.fen).trim());
            normFen = p.fen();
            ctx.seenFens.add(normFen);
            const posHits = h.index.gameIds(p.hashHi, p.hashLo, 200_000).ids;
            if (!posHits.length) {
              return { ok: true, dbId: target.id, dbName: target.name, totalMatches: 0, games: [] };
            }
            criteria.ids = Array.from(posHits);
          } catch {
            return { ok: false, error: `Invalid FEN: ${args.fen}` };
          }
        }

        let matchedIds = h.db.search(criteria);
        const originalPlayer = criteria.player;
        if (!matchedIds.length && originalPlayer) {
          const alternate = alternateSurname(h.db, originalPlayer);
          if (alternate) {
            criteria.player = alternate;
            matchedIds = h.db.search(criteria);
          }
        }
        const who = criteria.player ? [criteria.player] : myNames(lib, target, h.db, matchedIds);
        const rival = [Number(args.opponentEloFrom) || 1, Number(args.opponentEloTo) || 9999];
        const byRival = rival[0] > 1 || rival[1] < 9999;
        const color = args.color === 'white' || args.color === 'black' ? args.color : null;
        if (outcome || byRival || color) {
          // won or lost: with White one result, with Black the other
          if (!who.length) return { ok: false, error: '`color`, "win", "loss" and the Elo of the opponent need the player: give `player`.' };
          const [asWhite, asBlack] = outcome === 'w' ? [[1], [3]] : outcome ? [[3], [1]] : [criteria.results, criteria.results];
          const withRival = (ids: Int32Array, elo: 'welo' | 'belo') =>
            byRival ? h.db.rows(Array.from(ids)).filter((r) => r[elo] >= rival[0] && r[elo] <= rival[1]).map((r) => r.id) : Array.from(ids);
          const ids = who.flatMap((name) => [
            ...(color === 'black' ? [] : withRival(h.db.search({ ...criteria, white: name, results: asWhite }), 'belo')),
            ...(color === 'white' ? [] : withRival(h.db.search({ ...criteria, black: name, results: asBlack }), 'welo')),
          ]);
          matchedIds = Int32Array.from(new Set(ids)).sort();
        }
        if (!matchedIds.length) {
          const reference = !hasFen && !askedDb(args.dbId, args.dbName).length && (criteria.player || criteria.white || criteria.black || criteria.event) ? resolveDb(lib, { preferIndexed: true }) : null;
          if (reference && reference.id !== target.id) return searchGames({ ...args, dbId: reference.id }, ctx);
          return { ok: true, dbId: target.id, dbName: target.name, totalMatches: 0, games: [], note: `There is no such game in "${target.name}", which has ${target.games} games. Tell the user, and do not repeat the search.` };
        }
        const limit = typeof args.limit === 'number' ? Math.max(1, Math.min(25, Math.round(args.limit))) : 12;
        const recentFirst = newestFirst(h.db, matchedIds);
        const topIds = recentFirst.slice(0, limit);
        const rows = topIds.length ? h.db.rows(topIds).filter((r) => !(r.flags & GF_DELETED)) : [];

        // Summary W/D/L over up to 500 matches
        const statIds = recentFirst.slice(0, 500);
        const statRows = statIds.length ? h.db.rows(statIds) : [];
        let wWins = 0;
        let bWins = 0;
        let draws = 0;
        for (const r of statRows) {
          if (r.result === 1) wWins++;
          else if (r.result === 2) draws++;
          else if (r.result === 3) bWins++;
        }

        if (args.openInDbTab === true) {
          const uiFilter: Record<string, unknown> = { ...criteria };
          delete uiFilter.ids;
          // (the list of games has no filter for won and lost, the color of a player, days, and the Elo of the opponent)
          if (outcome || byRival || color || criteria.dateFrom || criteria.dateTo) uiFilter.ids = Array.from(matchedIds).slice(-5000);
          pushUi(ctx, {
            kind: 'open_db_tab',
            dbId: target.id,
            title: target.name,
            ...(normFen ? { fen: normFen } : {}),
            ...(Object.keys(uiFilter).length ? { filter: uiFilter } : {}),
          });
        }

        return {
          ok: true,
          dbId: target.id,
          dbName: target.name,
          totalMatches: matchedIds.length,
          ...(originalPlayer && criteria.player !== originalPlayer ? { matchedPlayer: criteria.player } : {}),
          summarySampled: { whiteWins: wWins, draws, blackWins: bWins, sampled: statRows.length },
          // the wins of White are not the wins of the player
          ...(who.length ? { scoreOfPlayer: { player: who.join(', '), ...scoreOf(statRows, isOneOf(who)) } } : {}),
          ...(rows.length > 1 ? { newestGameId: rows[0].id } : {}),
          games: summarizeRows(rows),
        };
      },
    },
    {
      tier: 'read',
      labelEl: 'Άνοιγμα παρτίδας',
      labelEn: 'Open game',
      schema: {
        name: 'open_game_from_db',
        description: 'Opens a game from a local database directly in a Board tab so the user can view or analyze it: by its gameId from a result that you have already seen, or the newest one, or any one.',
        parameters: {
          type: 'object',
          properties: {
            dbId: { type: 'string', description: 'Database ID' },
            dbName: { type: 'string', description: 'Database name (if dbId omitted)' },
            gameId: { type: 'number', description: 'Numeric game ID that search_games gave. Never a guess: the third game of a list is not game 3' },
            pick: { type: 'string', enum: ['latest', 'random'], description: 'In place of gameId: "latest" for "my last game", "random" for any game' },
            ply: { type: 'number', description: 'Optional starting ply to jump to on open' },
          },
          required: [],
        },
      },
      execute: async (args, ctx) => {
        const target = resolveDb(lib, { dbId: args.dbId, dbName: args.dbName, preferMyGames: !args.dbId && !args.dbName });
        if (!target) return noDb(lib, args.dbId, args.dbName);
        const h = lib.handle(target.id);
        let gameId = typeof args.gameId === 'number' ? Math.round(args.gameId) : parseInt(String(args.gameId ?? ''), 10);
        if (args.pick === 'latest' || args.pick === 'random') {
          const ids = h.db.search({ deleted: false });
          if (!ids.length) return { ok: false, error: `"${target.name}" has no games.` };
          gameId = args.pick === 'latest' ? newestFirst(h.db, ids)[0] : ids[crypto.randomInt(ids.length)];
        }
        // "Open the last one", after a list of games: the newest of them. Small models take the last of the list, which is the oldest
        const newest = Number(/"newestGameId":(\d+)/.exec(ctx.found ?? '')?.[1]);
        if (newest && (args.pick === 'latest' || ctx.found!.includes(`"gameId":${gameId},`)) && /\blast one\b|(?<!\p{L})την τελευταία\s*$/iu.test(ctx.userMessage ?? '')) gameId = newest;
        if (!Number.isFinite(gameId) || gameId <= 0) return { ok: false, error: 'Give the gameId from search_games, or pick.' };
        const stored = h.db.getGame(gameId);
        if (!stored) return { ok: false, error: `Game #${gameId} not found in ${target.name}.` };
        const w = stored.headers.White || '?';
        const b = stored.headers.Black || '?';
        const title = `${w} - ${b}`;
        const ply = typeof args.ply === 'number' && Number.isFinite(args.ply) ? Math.max(0, Math.round(args.ply)) : undefined;
        pushUi(ctx, { kind: 'open_db_game', dbId: target.id, gameId, title, ...(ply !== undefined ? { ply } : {}) });
        return {
          ok: true,
          dbId: target.id,
          dbName: target.name,
          gameId,
          title,
          result: stored.headers.Result || '*',
          eco: stored.headers.ECO || '',
          event: stored.headers.Event || '',
          date: stored.headers.Date || '',
        };
      },
    },
    {
      tier: 'read',
      labelEl: 'Δέντρο ανοιγμάτων',
      labelEn: 'Opening tree',
      schema: {
        name: 'query_opening_tree',
        description: 'Queries the local indexed database opening tree for a position FEN (defaults to active board), returning top played moves, counts, scores, and average Elo.',
        parameters: {
          type: 'object',
          properties: {
            fen: { type: 'string', description: 'Position FEN (defaults to active board)' },
            dbId: { type: 'string', description: 'Optional database ID' },
            dbName: { type: 'string', description: 'Optional database name (defaults to reference DB or largest indexed DB)' },
          },
          required: [],
        },
      },
      execute: async (args, ctx) => {
        const fenRaw = typeof args.fen === 'string' && args.fen.trim() ? args.fen.trim() : (ctx.virtualFen || ctx.board?.fen || START_FEN);
        let normFen: string;
        try {
          normFen = Position.fromFen(fenRaw).fen();
        } catch {
          return { ok: false, error: `Invalid FEN: ${fenRaw}` };
        }
        ctx.seenFens.add(normFen);
        const target = resolveDb(lib, { dbId: args.dbId, dbName: args.dbName, preferIndexed: true });
        if (!target) return noDb(lib, args.dbId, args.dbName);
        if (target.busy?.kind === 'index') return indexBusy(target);
        const res = await treeQuery(target.file, normFen, ctx.signal);
        return {
          ok: true,
          dbId: target.id,
          dbName: target.name,
          indexed: res.indexed,
          fen: normFen,
          totalGames: res.total,
          moves: res.moves.slice(0, 10).map((m) => ({
            san: m.san,
            games: m.games,
            whiteWins: m.w,
            draws: m.d,
            blackWins: m.l,
            scorePct: m.w + m.d + m.l ? Math.round(((m.w + 0.5 * m.d) / (m.w + m.d + m.l)) * 1000) / 10 : 0,
            avgElo: m.elo ? Math.round(m.elo) : null,
            lastYear: m.year || null,
          })),
        };
      },
    },
    {
      tier: 'read',
      labelEl: 'Στατιστικά παίκτη',
      labelEn: 'Player stats',
      schema: {
        name: 'get_player_stats',
        description: 'Computes performance statistics for a player inside a local database (White/Black win rates, top, best and weakest openings), also against a rating or in a period. Defaults to the user in "My Games".',
        parameters: {
          type: 'object',
          properties: {
            player: { type: 'string', description: 'Player name or username. Leave it out for the user' },
            opponentEloFrom: { type: 'number', description: 'Minimum Elo of the opponents (1800 for "1800s")' },
            opponentEloTo: { type: 'number', description: 'Maximum Elo of the opponents (1899 for "1800s")' },
            dateFrom: { type: 'string', description: 'First day, "YYYY-MM-DD"' },
            dateTo: { type: 'string', description: 'Last day' },
            dbId: { type: 'string', description: 'Optional database ID' },
            dbName: { type: 'string', description: 'Optional database name (defaults to My Games)' },
          },
          required: [],
        },
      },
      execute: async (args) => {
        const target = resolveDb(lib, { dbId: args.dbId, dbName: args.dbName, preferMyGames: !args.dbId && !args.dbName });
        if (!target) return noDb(lib, args.dbId, args.dbName);
        const h = lib.handle(target.id);
        const asked = String(args.player ?? '').trim();
        const names = asked ? [asked] : myNames(lib, target, h.db, h.db.search({ deleted: false }));
        if (!names.length) return { ok: false, error: 'Whose statistics? Give `player`.' };
        const player = names.join(', ');
        const isMatch = isOneOf(names);
        const period = { dateFrom: dateNumber(args.dateFrom) || undefined, dateTo: dateNumber(args.dateTo) || undefined };
        const rival = [Number(args.opponentEloFrom) || 0, Number(args.opponentEloTo) || 9999];
        const ids = newestFirst(h.db, [...new Set(names.flatMap((name) => Array.from(h.db.search({ player: name, deleted: false, ...period }))))]);
        const rows = h.db.rows(ids.slice(0, 5000)).filter((r) => {
          const elo = isMatch(r.white) ? r.belo : r.welo;
          return elo >= rival[0] && elo <= rival[1];
        }).slice(0, 1200);
        if (!rows.length) return { ok: true, dbName: target.name, player, totalGames: 0 };

        const white = { games: 0, wins: 0, draws: 0, losses: 0 };
        const black = { games: 0, wins: 0, draws: 0, losses: 0 };
        const byEco = new Map<string, { eco: string; side: 'white' | 'black'; games: number; score: number }>();

        for (const r of rows) {
          const asWhite = isMatch(r.white);
          const asBlack = !asWhite && isMatch(r.black);
          if (!asWhite && !asBlack) continue;
          const side: 'white' | 'black' = asWhite ? 'white' : 'black';
          const bucket = asWhite ? white : black;
          bucket.games++;
          let sc = 0.5;
          if (r.result === 1) {
            if (asWhite) { bucket.wins++; sc = 1; } else { bucket.losses++; sc = 0; }
          } else if (r.result === 2) {
            bucket.draws++;
            sc = 0.5;
          } else if (r.result === 3) {
            if (asBlack) { bucket.wins++; sc = 1; } else { bucket.losses++; sc = 0; }
          } else {
            continue;
          }
          if (r.eco) {
            const k = `${side}:${r.eco}`;
            const cur = byEco.get(k) ?? { eco: r.eco, side, games: 0, score: 0 };
            cur.games++;
            cur.score += sc;
            byEco.set(k, cur);
          }
        }

        const pct = (b: typeof white) => (b.games ? Math.round(((b.wins + 0.5 * b.draws) / b.games) * 1000) / 10 : 0);
        const ecos = [...byEco.values()].map((e) => ({
          eco: e.eco,
          side: e.side,
          games: e.games,
          scorePct: Math.round((e.score / e.games) * 1000) / 10,
        }));
        const topPlayed = [...ecos].sort((a, b) => b.games - a.games).slice(0, 8);
        const weakest = ecos.filter((e) => e.games >= 3).sort((a, b) => a.scorePct - b.scorePct).slice(0, 5);
        const strongest = ecos.filter((e) => e.games >= 3).sort((a, b) => b.scorePct - a.scorePct).slice(0, 5);

        return {
          ok: true,
          dbId: target.id,
          dbName: target.name,
          player,
          totalGames: ids.length,
          sampledGames: white.games + black.games,
          score: scoreOf(rows, isMatch),
          asWhite: { ...white, scorePct: pct(white) },
          asBlack: { ...black, scorePct: pct(black) },
          topOpenings: topPlayed,
          weakestOpenings: weakest,
          strongestOpenings: strongest,
        };
      },
    },
    {
      tier: 'read',
      labelEl: 'Τουρνουά OTB',
      labelEn: 'OTB Tournaments',
      schema: {
        name: 'search_otb_tournaments',
        description:
          'Searches the OTB Tournaments directory AND applies the requested filters directly inside the OTB Tournaments screen (by default openOtbTab is true). Supports country, city/query, dates, time control, FIDE rating, max entry fee, min prize, norms, age group, personal Elo/title/age/female offers, hotel discounts, women prizes, short weekend events, and sorting. Always remind the user to verify final details in the official tournament brochure.',
        parameters: {
          type: 'object',
          properties: {
            query: { type: 'string', description: 'City, tournament title, or keyword' },
            countries: {
              type: 'array',
              items: { type: 'string' },
              description: 'ISO-2 codes or country names (e.g. ["GR"], ["Greece", "Cyprus"])',
            },
            timeControl: { type: 'string', enum: ['all', 'classical', 'rapid', 'blitz', 'mixed'], description: 'Time control filter' },
            openOnly: { type: 'boolean', description: 'Only open-to-public tournaments (default true; pass false to include closed/youth events)' },
            fideOnly: { type: 'boolean', description: 'Only FIDE-rated tournaments' },
            normsOnly: { type: 'boolean', description: 'Only tournaments offering IM/GM norms' },
            maxFeeEur: { type: 'number', description: 'Maximum standard entry fee in EUR' },
            minPrizeEur: { type: 'number', description: 'Minimum total prize fund in EUR' },
            dateFrom: { type: 'string', description: 'Earliest start date (YYYY-MM-DD)' },
            dateTo: { type: 'string', description: 'Latest start date (YYYY-MM-DD)' },
            myElo: { type: 'number', description: 'Player Elo for personal fee/offer matching' },
            myTitle: { type: 'string', description: 'FIDE title (GM, IM, FM, CM, WGM, WIM, WFM, WCM)' },
            myAge: { type: 'number', description: 'Player age for youth/senior fee discounts' },
            isWoman: { type: 'boolean', description: 'Whether the player is a woman (for women prizes/offers)' },
            ageGroup: { type: 'string', enum: ['all', 'adult', 'u12', 'u16', 'u18', 'u20', 's50', 's65'], description: 'Age category filter' },
            freeForMe: { type: 'boolean', description: 'Only tournaments with free entry for my profile' },
            freeAccommodationForMe: { type: 'boolean', description: 'Only tournaments with free accommodation for my profile' },
            offersForMe: { type: 'boolean', description: 'Only tournaments with free entry, free accommodation, or discounts for my profile' },
            hotelDiscountsForAll: { type: 'boolean', description: 'Only tournaments with hotel discounts for all players' },
            feeDiscounts: { type: 'boolean', description: 'Only tournaments offering entry fee discounts' },
            womenPrizes: { type: 'boolean', description: 'Only tournaments with women prizes' },
            eloCategoryPrizes: { type: 'boolean', description: 'Only tournaments with Elo rating-category prizes' },
            shortOnly: { type: 'boolean', description: 'Only short tournaments (1-3 days / weekend)' },
            sort: { type: 'string', enum: ['soonest', 'prizes', 'firstPrize', 'womenPrizes', 'fee', 'bestOffers'], description: 'Sort order for results' },
            showOngoing: { type: 'boolean', description: 'Include tournaments that have already started and are currently ongoing (default false)' },
            openOtbTab: { type: 'boolean', description: 'Apply filters live in the OTB Tournaments tab and switch to it (default true)' },
          },
          required: [],
        },
      },
      execute: async (args, ctx) => {
        const catalog = await loadOtbCatalog();
        const countries = Array.isArray(args.countries)
          ? args.countries.map((c) => normalizeCountryCode(String(c ?? ''))).filter(Boolean)
          : [];
        const rawTitle = typeof args.myTitle === 'string' ? args.myTitle.trim().toUpperCase() : '';
        const myTitle: OtbTitle | null = OTB_TITLES.has(rawTitle as OtbTitle) ? (rawTitle as OtbTitle) : null;
        const tc: OtbFilters['timeControl'] =
          args.timeControl === 'classical' || args.timeControl === 'rapid' || args.timeControl === 'blitz' || args.timeControl === 'mixed'
            ? args.timeControl
            : 'all';
        const validAgeGroups = new Set<OtbAgeGroup>(['all', 'adult', 'u12', 'u16', 'u18', 'u20', 's50', 's65']);
        const ageGroup: OtbAgeGroup =
          typeof args.ageGroup === 'string' && validAgeGroups.has(args.ageGroup as OtbAgeGroup) ? (args.ageGroup as OtbAgeGroup) : 'all';
        const validSorts = new Set<OtbSort>(['soonest', 'prizes', 'firstPrize', 'womenPrizes', 'fee', 'bestOffers']);
        const sort: OtbSort = typeof args.sort === 'string' && validSorts.has(args.sort as OtbSort) ? (args.sort as OtbSort) : 'soonest';
        const showOngoing = args.showOngoing === true;

        const filters: OtbFilters = {
          ...DEFAULT_OTB_FILTERS,
          query: typeof args.query === 'string' ? args.query.trim() : '',
          countries,
          timeControl: tc,
          openOnly: typeof args.openOnly === 'boolean' ? args.openOnly : DEFAULT_OTB_FILTERS.openOnly,
          fideOnly: args.fideOnly === true,
          normsOnly: args.normsOnly === true,
          maxFeeEur: typeof args.maxFeeEur === 'number' && Number.isFinite(args.maxFeeEur) ? args.maxFeeEur : null,
          minPrizeEur: typeof args.minPrizeEur === 'number' && Number.isFinite(args.minPrizeEur) ? args.minPrizeEur : null,
          dateFrom: typeof args.dateFrom === 'string' ? args.dateFrom.trim() : '',
          dateTo: typeof args.dateTo === 'string' ? args.dateTo.trim() : '',
          myElo: typeof args.myElo === 'number' && Number.isFinite(args.myElo) ? Math.round(args.myElo) : null,
          myTitle,
          myAge: typeof args.myAge === 'number' && Number.isFinite(args.myAge) ? Math.round(args.myAge) : null,
          isWoman: args.isWoman === true || Boolean(myTitle?.startsWith('W')),
          ageGroup,
          freeForMe: args.freeForMe === true,
          freeAccommodationForMe: args.freeAccommodationForMe === true,
          offersForMe: args.offersForMe === true,
          hotelDiscountsForAll: args.hotelDiscountsForAll === true,
          feeDiscounts: args.feeDiscounts === true,
          womenPrizes: args.womenPrizes === true,
          eloCategoryPrizes: args.eloCategoryPrizes === true,
          shortOnly: args.shortOnly === true,
          sort,
        };

        // Match the exact active/upcoming filtering shown by OtbWindow so counts match 1:1
        const today = localIsoDate();
        const visible = catalog.tournaments.filter((t) => {
          if (!t.dates.start_date || isTournamentPast(t, today)) return false;
          if (!showOngoing && isTournamentStarted(t, today)) return false;
          return true;
        });
        const matches = filterOtbTournaments(visible, filters, new Set(), today);

        if (args.openOtbTab !== false) {
          const uiFilters: Record<string, unknown> = { ...filters };
          // Keep the user's saved OTB profile (Elo/age/title/female) untouched unless explicitly passed in this query
          if (args.myElo === undefined) delete uiFilters.myElo;
          if (args.myAge === undefined) delete uiFilters.myAge;
          if (args.myTitle === undefined) delete uiFilters.myTitle;
          if (args.isWoman === undefined && !myTitle?.startsWith('W')) delete uiFilters.isWoman;
          pushUi(ctx, {
            kind: 'apply_otb_filters',
            filters: uiFilters,
            ...(matches[0] ? { selectedId: matches[0].id } : {}),
            showOngoing,
            resetFirst: true,
          });
        }
        return {
          ok: true,
          appliedInUi: args.openOtbTab !== false,
          totalMatches: matches.length,
          note: 'Always remind the user to verify final dates, fees, and rules in the official tournament announcement.',
          tournaments: matches.slice(0, 10).map((t) => {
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
              fideRated: t.rating.fide_rated,
              normsPossible: t.rating.norms_possible,
              feeEur: fee.isFree ? 0 : fee.min,
              prizeTotalEur: prize?.totalEur ?? null,
              url: t.links.official_source_url || t.links.brochure_url || null,
            };
          }),
        };
      },
    },
    {
      tier: 'read',
      labelEl: 'Προετοιμασία αντιπάλου',
      labelEn: 'Opponent Prep',
      schema: {
        name: 'start_opponent_prep',
        description: 'Opens the Opponent Prep tab pre-filled with the requested opponent name/username so the user can fetch and inspect their Lichess, Chess.com, and OTB games.',
        parameters: {
          type: 'object',
          properties: {
            opponent: { type: 'string', description: 'Opponent name or username (e.g. "Carlsen, Magnus" or "lazarosprime")' },
          },
          required: ['opponent'],
        },
      },
      execute: async (args, ctx) => {
        const name = String(args.opponent ?? '').trim();
        if (!name) return { ok: false, error: 'Opponent name is required.' };
        pushUi(ctx, { kind: 'start_prep', name });
        return { ok: true, openedPrepFor: name };
      },
    },
    {
      tier: 'read',
      labelEl: 'Συγχρονισμός παρτίδων',
      labelEn: 'Sync My Games',
      schema: {
        name: 'sync_my_games',
        description: 'Triggers a manual sync of the user\'s "My Games" database from their configured Lichess / Chess.com accounts (respects the 1-minute cooldown).',
        parameters: { type: 'object', properties: {}, required: [] },
      },
      execute: async (_args, ctx) => {
        if (!myGamesOf(lib.settings.myGames)) {
          return { ok: false, error: 'No Lichess or Chess.com account is connected yet. The user adds the username once, in Settings, "My Games".' };
        }
        pushUi(ctx, { kind: 'sync_my_games' });
        return { ok: true, triggered: true };
      },
    },

    // -----------------------------------------------------------------------
    // CONFIRM-TIER DB TOOLS (NEVER auto-execute -> always 1-click ConfirmationCard!)
    // -----------------------------------------------------------------------
    {
      tier: 'confirm',
      labelEl: 'Δημιουργία βάσης',
      labelEn: 'Create database',
      schema: {
        name: 'create_database',
        description: 'Proposes creating a new local database, optionally populated with PGN games. Never writes to disk without user confirmation.',
        parameters: {
          type: 'object',
          properties: {
            name: { type: 'string', description: 'Name of the new database' },
            pgn: { type: 'string', description: 'Optional games to put in it, as PGN. Every game needs its own headers, at least [White] and [Black]: without them the moves are read as one game' },
          },
          required: ['name'],
        },
      },
      execute: async (args, ctx) => {
        const name = String(args.name ?? '').trim();
        if (!name) return { ok: false, error: 'Database name is required.' };
        const pgn = typeof args.pgn === 'string' && args.pgn.trim() ? args.pgn.trim() : '';
        let gameCount = 0;
        if (pgn) {
          gameCount = parseGames(pgn).length;
          if (!gameCount) return { ok: false, error: 'Provided PGN could not be parsed.' };
        }
        const card: ConfirmationCard = {
          id: crypto.randomUUID().slice(0, 10),
          kind: 'create_database',
          titleEl: 'Δημιουργία νέας βάσης',
          titleEn: 'Create new database',
          summaryEl: gameCount ? `${name} (παρτίδες: ${gameCount})` : name,
          summaryEn: gameCount ? `${name} (games: ${gameCount})` : name,
          payload: { name, ...(pgn ? { pgn } : {}) },
          status: 'pending',
        };
        ctx.confirmations.push(card);
        return { queuedForConfirmation: true, cardId: card.id, name, gameCount };
      },
    },
    {
      tier: 'confirm',
      labelEl: 'Μετονομασία βάσης',
      labelEn: 'Rename database',
      schema: {
        name: 'rename_database',
        description: 'Proposes renaming an existing local database. Never modifies database metadata without user confirmation.',
        parameters: {
          type: 'object',
          properties: {
            dbId: { type: 'string', description: 'Exact database ID' },
            dbName: { type: 'string', description: 'Current database name' },
            newName: { type: 'string', description: 'Desired new database name' },
          },
          required: ['newName'],
        },
      },
      execute: async (args, ctx) => {
        const newName = String(args.newName ?? '').trim();
        if (!newName) return { ok: false, error: 'newName is required.' };
        const target = dbToChange(lib, args, ctx);
        if (!('id' in target)) return target;
        const card: ConfirmationCard = {
          id: crypto.randomUUID().slice(0, 10),
          kind: 'rename_database',
          titleEl: 'Μετονομασία βάσης',
          titleEn: 'Rename database',
          summaryEl: `${target.name} -> ${newName}`,
          summaryEn: `${target.name} -> ${newName}`,
          payload: { dbId: target.id, oldName: target.name, newName },
          status: 'pending',
        };
        ctx.confirmations.push(card);
        return { queuedForConfirmation: true, cardId: card.id, dbId: target.id, newName };
      },
    },
    {
      tier: 'confirm',
      labelEl: 'Διαγραφή από βάση',
      labelEn: 'Delete games/DB',
      schema: {
        name: 'delete_database_or_games',
        description:
          'Proposes deleting specific game IDs from a database, or deleting an entire database. STRICTLY requires explicit 1-click user confirmation; never auto-executes.',
        parameters: {
          type: 'object',
          properties: {
            dbId: { type: 'string', description: 'Target database ID' },
            dbName: { type: 'string', description: 'Target database name' },
            gameIds: {
              type: 'array',
              items: { type: 'number' },
              description: 'Specific numeric game IDs to delete (omit to delete the entire database)',
            },
            deleteDatabase: {
              type: 'boolean',
              description: 'Set true ONLY if the user explicitly asked to delete the entire database',
            },
          },
          required: [],
        },
      },
      execute: async (args, ctx) => {
        const target = dbToChange(lib, args, ctx);
        if (!('id' in target)) return target;
        const gameIds = Array.isArray(args.gameIds)
          ? args.gameIds.map((x) => Math.round(Number(x))).filter((n) => Number.isFinite(n) && n > 0)
          : [];
        const deleteDb = args.deleteDatabase === true && gameIds.length === 0;
        if (!gameIds.length && !deleteDb) {
          return { ok: false, error: 'Specify gameIds to delete or set deleteDatabase=true.' };
        }
        const card: ConfirmationCard = {
          id: crypto.randomUUID().slice(0, 10),
          kind: 'delete_database_or_games',
          titleEl: deleteDb ? 'Διαγραφή βάσης' : 'Διαγραφή παρτίδων',
          titleEn: deleteDb ? 'Delete database' : 'Delete games',
          summaryEl: deleteDb
            ? `Οριστική διαγραφή της βάσης «${target.name}» (παρτίδες: ${target.games})`
            : `Οριστική διαγραφή από τη βάση «${target.name}» (παρτίδες: ${gameIds.length})`,
          summaryEn: deleteDb
            ? `Permanently delete database "${target.name}" (games: ${target.games})`
            : `Permanently delete from "${target.name}" (games: ${gameIds.length})`,
          payload: { dbId: target.id, dbName: target.name, gameIds, deleteDatabase: deleteDb },
          status: 'pending',
        };
        ctx.confirmations.push(card);
        return { queuedForConfirmation: true, cardId: card.id, dbId: target.id, deleteDatabase: deleteDb, count: gameIds.length };
      },
    },
    {
      tier: 'read',
      labelEl: 'Ανάλυση τελευταίου λάθους',
      labelEn: 'Last game blunder',
      schema: {
        name: 'analyze_last_game_blunder',
        description:
          'Opens the last game of the user (or the last one they lost, won or drew) from My Games (or a specified DB), scans the user\'s moves with local Stockfish to find the single biggest turning-point blunder + exact best move and PV, and jumps straight to the critical position right before the blunder on the board!',
        parameters: {
          type: 'object',
          properties: {
            dbName: { type: 'string', description: 'Optional database name (defaults to My Games)' },
            dbId: { type: 'string', description: 'Optional exact database ID' },
            outcome: {
              type: 'string',
              enum: ['loss', 'win', 'draw', 'any'],
              description: '"any" (default): the last game, whatever its result. "loss", "win" or "draw" only when the user speaks of a lost, won or drawn game',
            },
            playerName: { type: 'string', description: 'Optional player username (auto-detected from My Games if omitted)' },
            gameIndex: { type: 'number', description: '1-based index among matching recent games (default 1 = latest)' },
            openOnBoard: { type: 'boolean', description: 'If true (default), opens the game straight at the critical position before the blunder' },
          },
          required: [],
        },
      },
      execute: async (args, ctx) => {
        const target = resolveDb(lib, { dbId: args.dbId, dbName: args.dbName, preferMyGames: true });
        if (!target) return noDb(lib, args.dbId, args.dbName);
        const h = lib.handle(target.id);
        const rows = h.db.db
          .prepare(
            `SELECT g.id, pw.name AS white, pb.name AS black, g.result, g.date, ev.name AS event, g.eco
             FROM games g
             JOIN players pw ON pw.id = g.white
             JOIN players pb ON pb.id = g.black
             JOIN events ev ON ev.id = g.event
             WHERE (g.flags & ${GF_DELETED}) = 0 AND g.plies >= 10
             ORDER BY g.date DESC, g.id DESC
             LIMIT 80`,
          )
          .all() as Array<{
          id: number;
          white: string;
          black: string;
          result: number;
          date: number;
          event: string;
          eco: string;
        }>;
        if (!rows.length) return { ok: false, error: `No completed games found in "${target.name}".` };

        const explicitNames: string[] = [];
        if (typeof args.playerName === 'string' && args.playerName.trim()) explicitNames.push(args.playerName.trim());
        if (!explicitNames.length && lib.settings.myGames) {
          if (lib.settings.myGames.lichess) explicitNames.push(lib.settings.myGames.lichess);
          if (lib.settings.myGames.chesscom) explicitNames.push(lib.settings.myGames.chesscom);
        }
        const userNames = resolveUserNames(rows, explicitNames);
        const userSet = new Set(userNames);
        const outcome =
          args.outcome === 'win' || args.outcome === 'draw' || args.outcome === 'loss' ? args.outcome : 'any';

        const matching = rows
          .map((r) => {
            const wIsUser = userSet.has(r.white.trim().toLowerCase());
            const bIsUser = userSet.has(r.black.trim().toLowerCase());
            const userSide: 'white' | 'black' = wIsUser ? 'white' : bIsUser ? 'black' : 'white';
            const resOutcome: 'win' | 'draw' | 'loss' | 'other' =
              r.result === 2
                ? 'draw'
                : (r.result === 1 && userSide === 'white') || (r.result === 3 && userSide === 'black')
                  ? 'win'
                  : (r.result === 3 && userSide === 'white') || (r.result === 1 && userSide === 'black')
                    ? 'loss'
                    : 'other';
            return { row: r, userSide, resOutcome };
          })
          .filter((x) => (outcome === 'any' ? true : x.resOutcome === outcome));

        if (!matching.length) {
          return {
            ok: false,
            error: `No recent ${outcome} games found in "${target.name}" for ${userNames.join(', ') || 'player'}.`,
          };
        }

        const idx = Math.max(1, Math.min(matching.length, Math.round(Number(args.gameIndex) || 1))) - 1;
        const chosen = matching[idx];
        const md = h.db.moveData(chosen.row.id);
        if (!md) return { ok: false, error: 'Could not read moves for the selected game.' };
        const game = decodeGame(md.tokens, null, md.fen ?? START_FEN);
        const main = game.mainline();
        if (!main.length) return { ok: false, error: 'Selected game has no moves.' };

        const sf = findStockfishEngine(lib.settings.engines, lib.settings.defaultEngine);
        if (!sf || !services.analysis?.evaluate) {
          return { ok: false, error: 'Stockfish is not installed locally to evaluate blunders.' };
        }

        interface BlunderSpot {
          ply: number;
          moveLabel: string;
          playedSan: string;
          bestMoveSan: string;
          bestPvSan: string[];
          evalBeforeUserCp: number;
          evalAfterUserCp: number;
          dropCp: number;
          dropProb: number;
          fenBefore: string;
          fenAfter: string;
        }

        const spots: BlunderSpot[] = [];
        const userColor = chosen.userSide === 'white' ? WHITE : BLACK;
        const maxPlies = Math.min(main.length, 160);

        let parent = game.root;
        for (let i = 0; i < maxPlies; i++) {
          if (ctx.signal?.aborted) break;
          const node = main[i];
          const posBefore = parent.position();
          if (node.ply >= 4 && posBefore.turn === userColor && posBefore.legalMoves().length > 1) {
            try {
              const evBefore = await services.analysis.evaluate(sf.id, parent.fen, { depth: 9, movetime: 65 }, {}, false, 1);
              const topBefore = evBefore.lines[0];
              if (topBefore) {
                const bestSan = topBefore.san[0] ?? '';
                const whiteBefore = evalToCp(topBefore.cp, topBefore.mate);
                const userBefore = chosen.userSide === 'white' ? whiteBefore : -whiteBefore;
                if (bestSan && bestSan !== node.san) {
                  const evAfter = await services.analysis.evaluate(sf.id, node.fen, { depth: 9, movetime: 65 }, {}, false, 1);
                  const topAfter = evAfter.lines[0];
                  if (topAfter) {
                    const whiteAfter = evalToCp(topAfter.cp, topAfter.mate);
                    const userAfter = chosen.userSide === 'white' ? whiteAfter : -whiteAfter;
                    const dropCp = userBefore - userAfter;
                    const dropProb = winProbFromCp(userBefore) - winProbFromCp(userAfter);
                    if (dropCp > 40) {
                      const mn = Math.ceil(node.ply / 2);
                      spots.push({
                        ply: node.ply,
                        moveLabel: `${mn}${chosen.userSide === 'white' ? '.' : '...'} ${node.san}`,
                        playedSan: node.san,
                        bestMoveSan: bestSan,
                        bestPvSan: topBefore.san.slice(0, 6),
                        evalBeforeUserCp: userBefore,
                        evalAfterUserCp: userAfter,
                        dropCp,
                        dropProb,
                        fenBefore: parent.fen,
                        fenAfter: node.fen,
                      });
                    }
                  }
                }
              }
            } catch {
              // continue scanning remaining moves if a single evaluation fails
            }
          }
          parent = node;
        }

        spots.sort((a, b) => b.dropProb - a.dropProb || b.dropCp - a.dropCp);
        const worst = spots[0] ?? null;
        const title = `${chosen.row.white} - ${chosen.row.black}`;

        if (worst) {
          ctx.seenFens.add(worst.fenBefore);
          ctx.seenFens.add(worst.fenAfter);
          ctx.virtualFen = worst.fenBefore;
        } else {
          ctx.seenFens.add(main[main.length - 1].fen);
        }

        const openOnBoard = args.openOnBoard !== false;
        if (openOnBoard) {
          pushUi(ctx, {
            kind: 'open_db_game',
            dbId: target.id,
            gameId: chosen.row.id,
            title,
            ...(worst ? { ply: Math.max(0, worst.ply - 1) } : {}),
          });
        }

        return {
          ok: true,
          dbId: target.id,
          dbName: target.name,
          game: {
            gameId: chosen.row.id,
            white: chosen.row.white,
            black: chosen.row.black,
            result: RESULT_TEXT[chosen.row.result] ?? '*',
            year: formatGameYear(chosen.row.date),
            event: chosen.row.event,
            eco: chosen.row.eco || '',
            userSide: chosen.userSide,
            outcome: chosen.resOutcome,
            scannedMoves: Math.ceil(maxPlies / 2),
            totalMoves: Math.ceil(main.length / 2),
          },
          openedOnBoard: openOnBoard,
          ...(openOnBoard ? { boardShows: worst ? `the position before ${worst.moveLabel}` : 'the start of the game' } : {}),
          biggestBlunder: worst
            ? {
                moveLabel: worst.moveLabel,
                playedSan: worst.playedSan,
                bestMoveSan: worst.bestMoveSan,
                bestPvSan: worst.bestPvSan.join(' '),
                evalBeforeUserCp: worst.evalBeforeUserCp,
                evalAfterUserCp: worst.evalAfterUserCp,
                dropCp: worst.dropCp,
              }
            : null,
          secondMistake: spots[1]
            ? {
                moveLabel: spots[1].moveLabel,
                playedSan: spots[1].playedSan,
                bestMoveSan: spots[1].bestMoveSan,
                dropCp: spots[1].dropCp,
              }
            : null,
        };
      },
    },
    {
      tier: 'read',
      labelEl: 'Αποκλίσεις ρεπερτορίου',
      labelEn: 'Repertoire deviations',
      schema: {
        name: 'find_repertoire_deviations',
        description:
          'Compares the user\'s played games (default "My Games") against EVERY mainline and variation in a chosen opening repertoire database. Finds the exact move where each game first deviated, who deviated (us vs opponent), the actual move played vs the prepared repertoire continuations, and opens the top deviation directly at that position on the board. Answers "where did I leave my repertoire" and "when do I go out of book".',
        parameters: {
          type: 'object',
          properties: {
            repertoireDbName: {
              type: 'string',
              description: 'Name (or partial match) of the repertoire database to compare against (e.g. "Ruy Lopez", "Cozio", "London"). Leave it out when the user names none: the tool finds it',
            },
            repertoireDbId: { type: 'string', description: 'Exact ID of the repertoire database if known' },
            gamesDbName: { type: 'string', description: 'Optional games database name (defaults to My Games)' },
            gamesDbId: { type: 'string', description: 'Optional exact games database ID' },
            side: {
              type: 'string',
              enum: ['white', 'black', 'both'],
              description: 'Which color the user played (default auto-inferred or "both")',
            },
            playerName: { type: 'string', description: 'Optional player username (auto-detected from My Games if omitted)' },
            maxGames: { type: 'number', description: 'Max recent games to scan (default 150)' },
            openTopDeviation: {
              type: 'boolean',
              description: 'If true (default), opens the top deviation game directly at the deviation position on the board',
            },
          },
          required: [],
        },
      },
      execute: async (args, ctx) => {
        const all = lib.list().filter((d) => !d.missing && d.games > 0 && d.busy?.kind !== 'import' && d.busy?.kind !== 'convert');
        const named = askedDb(args.repertoireDbId, args.repertoireDbName).length > 0;
        let repDb = named ? resolveDb(lib, { dbId: args.repertoireDbId, dbName: args.repertoireDbName }) : null;
        if (!repDb && !named) {
          // Pick the most recent likely repertoire DB (non-mygames, non-book, <= 120 games)
          const candidates = all.filter(
            (d) =>
              d.kind !== 'mygames' &&
              d.origin !== 'book' &&
              d.games <= 120 &&
              !/gigabase|lumbras|greekbase|twic/i.test(d.name),
          );
          repDb =
            candidates.find((d) => /repertoire|ρεπερτορ|defense|opening|gambit|lopez|cozio|london|sicilian|caro|french|berlin/i.test(d.name)) ??
            candidates[0] ??
            null;
        }
        if (!repDb) {
          return {
            ok: false,
            error: 'No repertoire database found. Specify repertoireDbName from your library.',
            availableDatabases: all.slice(0, 15).map((d) => ({ id: d.id, name: d.name, games: d.games })),
          };
        }

        const gamesDb = resolveDb(lib, { dbId: args.gamesDbId, dbName: args.gamesDbName, preferMyGames: true });
        if (!gamesDb) return noDb(lib, args.gamesDbId, args.gamesDbName);
        if (gamesDb.id === repDb.id) {
          return { ok: false, error: 'Repertoire database and games database cannot be the same database.' };
        }

        const rawSide = typeof args.side === 'string' ? args.side.trim().toLowerCase() : '';
        const inferredSide: 'white' | 'black' | 'both' =
          rawSide === 'white' || rawSide === 'black'
            ? rawSide
            : /\bwhite|λευκ/i.test(repDb.name)
              ? 'white'
              : /\bblack|μα[υύ]ρ/i.test(repDb.name)
                ? 'black'
                : 'both';

        const report = detectRepertoireDeviations(lib, {
          repertoireDbId: repDb.id,
          gamesDbId: gamesDb.id,
          side: inferredSide,
          playerName: typeof args.playerName === 'string' ? args.playerName : undefined,
          maxGames: typeof args.maxGames === 'number' ? args.maxGames : 150,
        });
        if (!report) return { ok: false, error: 'Could not compare the selected databases.' };

        const top = report.deviations[0] ?? null;
        if (top) {
          ctx.seenFens.add(top.fenBefore);
          ctx.seenFens.add(top.fenAfter);
          ctx.virtualFen = top.fenBefore;
        }

        const openTop = args.openTopDeviation !== false && Boolean(top);
        if (openTop && top) {
          pushUi(ctx, {
            kind: 'open_db_game',
            dbId: gamesDb.id,
            gameId: top.gameId,
            title: `${top.white} - ${top.black}`,
            ply: Math.max(0, top.deviationPly - 1),
          });
        }

        return {
          ok: true,
          repertoireDb: report.repertoireDb,
          gamesDb: report.gamesDb,
          userNames: report.userNames,
          matchedGames: report.matchedGames,
          fullyInBookGames: report.fullyInBookGames,
          userDeviations: report.userDeviations,
          opponentDeviations: report.opponentDeviations,
          openedTopDeviation: openTop,
          deviations: report.deviations.slice(0, 10).map((d) => ({
            gameId: d.gameId,
            white: d.white,
            black: d.black,
            result: d.result,
            year: d.year,
            eco: d.eco,
            moveLabel: d.moveLabel,
            deviatedColor: d.deviatedColor,
            whoDeviated: d.whoDeviated,
            playedSan: d.playedSan,
            expectedRepertoireMoves: d.expectedSans,
            movesInBook: Math.ceil(d.matchedPlies / 2),
          })),
        };
      },
    },
  ];
}
