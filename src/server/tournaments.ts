/**
 * Private tournaments and classes, kept only on this computer: APP_DIR/tournaments/<id>.json (one file per
 * tournament) and APP_DIR/classes.json. The core (src/core/tournament) makes every change; this file stores it.
 *
 * A write goes to <file>.tmp, which then replaces the file with a rename; before that the current file, when it
 * reads well, is copied to <file>.bak. A file that does not read is opened from its .bak (the next write replaces
 * it, the .bak stays). When neither reads, the list shows the tournament as broken and nothing writes over its
 * files; only the organizer's delete removes them.
 *
 * "Enter the game" puts a game of the tournament in a Library database of its own (made with the first game), linked
 * as the automatic saves link theirs (api.ts gives that part, TournamentGames).
 *
 * Ids are made here (16 hex digits) and every route checks them, so no request reaches a file outside the folder.
 * Every change names the revision it was made on: a change on an older revision is refused (REV), so two windows
 * never undo each other's work. Errors are codes (HttpError message or { ok: false, code }); the windows turn them
 * into text.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { localIsoDate } from '../core/otb.ts';
import { cleanName, duplicateNames } from '../core/tournament/names.ts';
import type { ClassEntry, Clock, TournamentDoc, TournamentListItem, TournamentMode } from '../core/tournament/doc.ts';
import { pgnResult, tourGame, tourGamePgn } from '../core/tournament/games.ts';
import { progress } from '../core/tournament/progress.ts';
import {
  addLatePlayer,
  createTournament,
  endRoundRobin,
  nextRound,
  parseTournament,
  setAbsent,
  setResult,
  setRounds,
  undoRound,
  withdrawPlayer,
  type GameRef,
  type NewPlayer,
} from '../core/tournament/state.ts';
import { FORMATS, isPlayed, RESULTS, type Format, type Outcome, type Result, type Settings, type TournamentState } from '../core/tournament/types.ts';
import type { Req, Router } from './http.ts';
import { HttpError } from './library.ts';
import { APP_DIR } from './paths.ts';

const DOC_VERSION: TournamentDoc['v'] = 1;
const ID = /^[0-9a-f]{16}$/;
const MAX_NAME = 60;
const MAX_TITLE = 80;
const MAX_PLAYERS = 500;
/** a database name ("Tournament: name") */
const MAX_DB_NAME = 120;

interface ClassesDoc {
  v: typeof DOC_VERSION;
  rev: number;
  classes: ClassEntry[];
}

type Read<T> = { value: T; fromBak: boolean } | 'missing' | 'broken';

const bad = (code: string): never => {
  throw new HttpError(400, code);
};

/** The file, or its .bak when the file is missing or does not read; `parse` returns null for a wrong shape. */
export function readSafe<T>(file: string, parse: (x: unknown) => T | null): Read<T> {
  const one = (f: string): T | null | undefined => {
    if (!fs.existsSync(f)) return undefined;
    try {
      return parse(JSON.parse(fs.readFileSync(f, 'utf8')));
    } catch {
      return null;
    }
  };
  const main = one(file);
  if (main) return { value: main, fromBak: false };
  const bak = one(`${file}.bak`);
  if (bak) return { value: bak, fromBak: true };
  return main === undefined && bak === undefined ? 'missing' : 'broken';
}

/** Writes through <file>.tmp and a rename. `keepCopy`: the current file reads well, so it becomes the .bak first. */
export function writeSafe(file: string, value: unknown, keepCopy: boolean): void {
  const tmp = `${file}.tmp`;
  const fd = fs.openSync(tmp, 'w');
  try {
    fs.writeSync(fd, JSON.stringify(value));
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  if (keepCopy) fs.copyFileSync(file, `${file}.bak`);
  fs.renameSync(tmp, file);
}

const isObj = (x: unknown): x is Record<string, unknown> => !!x && typeof x === 'object' && !Array.isArray(x);
const isInt = (x: unknown, min: number, max: number): x is number => Number.isInteger(x) && (x as number) >= min && (x as number) <= max;
const isDay = (x: unknown): x is string => {
  if (typeof x !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(x)) return false;
  const d = new Date(`${x}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === x;
};
const isClock = (x: unknown): x is Clock =>
  isObj(x) && typeof x.minutes === 'number' && x.minutes > 0 && x.minutes <= 600 && isInt(x.increment, 0, 600);

function parseDoc(x: unknown): TournamentDoc | null {
  if (!isObj(x) || x.v !== DOC_VERSION || !isInt(x.rev, 1, Number.MAX_SAFE_INTEGER) || !parseTournament(x.state).ok) return null;
  const m = x.meta;
  if (!isObj(m) || typeof m.created !== 'string' || typeof m.updated !== 'string' || !isClock(m.clock) || !isObj(m.dates)) return null;
  if (!Object.values(m.dates).every(isDay)) return null;
  if (m.mode !== undefined && m.mode !== 'app' && m.mode !== 'otb') return null;
  if (m.classId !== undefined && (typeof m.classId !== 'string' || !ID.test(m.classId))) return null;
  if (m.db !== undefined && !(isObj(m.db) && typeof m.db.id === 'string' && /^[\w-]{1,64}$/.test(m.db.id) && typeof m.db.name === 'string')) return null;
  return x as unknown as TournamentDoc;
}

function parseClasses(x: unknown): ClassesDoc | null {
  if (!isObj(x) || x.v !== DOC_VERSION || !isInt(x.rev, 0, Number.MAX_SAFE_INTEGER) || !Array.isArray(x.classes)) return null;
  const okClass = (c: unknown) =>
    isObj(c) && typeof c.id === 'string' && ID.test(c.id) && typeof c.name === 'string' && Array.isArray(c.kids) && c.kids.every((k) => typeof k === 'string');
  return x.classes.every(okClass) ? (x as unknown as ClassesDoc) : null;
}

/** A name from a request: a string, cleaned, not empty, not too long. */
function takeName(x: unknown, max = MAX_NAME): string {
  const n = typeof x === 'string' ? cleanName(x) : '';
  if (!n) bad('EMPTY_NAME');
  if (n.length > max) bad('BAD_INPUT');
  return n;
}

/** Player names from a request: cleaned, none empty, no two the same (spaces, case and accents ignored). */
function takeNames(list: unknown, max: number): string[] {
  if (!Array.isArray(list) || list.length > max) bad('BAD_INPUT');
  const names = (list as unknown[]).map((x) => takeName(x));
  if (duplicateNames(names).length) bad('DUPLICATE_NAME');
  return names;
}

function takePlayer(x: unknown): NewPlayer {
  if (!isObj(x)) return bad('BAD_INPUT');
  const name = takeName(x.name);
  let bot: NewPlayer['bot'];
  if (x.bot !== undefined && x.bot !== null) {
    if (!isObj(x.bot)) bad('BAD_INPUT');
    const rawBot = x.bot as Record<string, unknown>;
    if (typeof rawBot.botId !== 'string' || !/^[a-z0-9_-]{1,32}$/i.test(rawBot.botId) || !isInt(rawBot.elo, 400, 4000)) {
      bad('BAD_INPUT');
    }
    bot = { botId: rawBot.botId as string, elo: rawBot.elo as number };
  }
  if (x.rating === undefined || x.rating === null) {
    return bot ? { name, rating: bot.elo, bot } : { name };
  }
  if (!isInt(x.rating, 0, 4000)) bad('BAD_INPUT');
  return bot ? { name, rating: x.rating as number, bot } : { name, rating: x.rating as number };
}

/** Settings from a request: only the known fields, checked (the core checks the rest). */
function takeSettings(x: unknown): Partial<Settings> {
  if (x === undefined) return {};
  if (!isObj(x)) return bad('BAD_INPUT');
  const s: Partial<Settings> = {};
  if (x.rounds !== undefined) s.rounds = isInt(x.rounds, 1, 100) ? x.rounds : bad('BAD_INPUT');
  if (x.double !== undefined) s.double = typeof x.double === 'boolean' ? x.double : bad('BAD_INPUT');
  if (x.pabPoints !== undefined) s.pabPoints = x.pabPoints === 1 || x.pabPoints === 0.5 ? x.pabPoints : bad('BAD_INPUT');
  if (x.latePoints !== undefined) s.latePoints = x.latePoints === 0 || x.latePoints === 0.5 ? x.latePoints : bad('BAD_INPUT');
  if (x.gamesPerMatch !== undefined) s.gamesPerMatch = x.gamesPerMatch === 1 || x.gamesPerMatch === 2 ? x.gamesPerMatch : bad('BAD_INPUT');
  if (x.seeding !== undefined) s.seeding = x.seeding === 'rating' || x.seeding === 'lot' || x.seeding === 'manual' ? x.seeding : bad('BAD_INPUT');
  if (x.armageddon !== undefined) {
    const a = x.armageddon;
    s.armageddon = isObj(a) && isInt(a.white, 10, 3600) && isInt(a.black, 10, 3600) ? { white: a.white, black: a.black } : bad('BAD_INPUT');
  }
  return s;
}

function takeRef(x: unknown): GameRef {
  if (isObj(x) && isInt(x.round, 1, 1000) && isInt(x.board, 1, 1000)) return { round: x.round, board: x.board };
  if (isObj(x) && typeof x.match === 'string' && /^(W|L)\d{1,2}-\d{1,3}$|^GF2?$/.test(x.match) && isInt(x.game, 1, 3)) return { match: x.match, game: x.game };
  return bad('BAD_INPUT');
}

/** The round (knockouts: time slot) a game belongs to, for its date. */
function roundOf(state: TournamentState, ref: GameRef): number {
  return 'round' in ref ? ref.round : (state.matches.find((m) => m.id === ref.match)?.round ?? 0);
}

/** What the games of a tournament need from the Library and the links of the automatic saves (api.ts). */
export interface TournamentGames {
  /** the name of database `id` in the Library, null when it is not there */
  dbName(id: string): string | null;
  /** a new database with this name; its id */
  createDb(name: string): string;
  renameDb(id: string, name: string): void;
  /** the database game `key` points to, while it is certainly still that game, with the Result it has now */
  linked(key: string): { dbId: string; gameId: number; white: string; black: string; result: string } | null;
  /** adds the game (PGN) to database `dbId`, and `key` points to it from now on */
  add(key: string, dbId: string, pgn: string): { dbId: string; gameId: number };
  /** sets the Result of the database game `key` points to; false when it is no longer that game */
  setResult(key: string, result: string): boolean;
  /** the keys that start with `prefix` */
  keys(prefix: string): string[];
  /** forgets the keys that start with `prefix` */
  forget(prefix: string): void;
}

export interface TournamentStoreOptions {
  dir?: string;
  classesFile?: string;
  /** today's date, for the round dates (tests) */
  today?: () => string;
  /** the Library side of "Enter the game"; without it the games cannot be entered */
  games?: TournamentGames;
}

export class TournamentStore {
  readonly dir: string;
  readonly classesFile: string;
  private readonly today: () => string;
  private readonly games: TournamentGames | null;

  constructor(opts: TournamentStoreOptions = {}) {
    this.dir = opts.dir ?? path.join(APP_DIR, 'tournaments');
    this.classesFile = opts.classesFile ?? path.join(APP_DIR, 'classes.json');
    this.today = opts.today ?? (() => localIsoDate());
    this.games = opts.games ?? null;
  }

  private file(id: unknown): string {
    if (typeof id !== 'string' || !ID.test(id)) bad('BAD_ID');
    return path.join(this.dir, `${id}.json`);
  }

  private read(id: unknown): { file: string; doc: TournamentDoc; fromBak: boolean } {
    const file = this.file(id);
    const r = readSafe(file, parseDoc);
    if (r === 'missing') throw new HttpError(404, 'NOT_FOUND');
    if (r === 'broken') throw new HttpError(409, 'BROKEN');
    return { file, doc: r.value, fromBak: r.fromBak };
  }

  list(): TournamentListItem[] {
    if (!fs.existsSync(this.dir)) return [];
    const ids = new Set<string>();
    for (const f of fs.readdirSync(this.dir)) {
      const m = /^([0-9a-f]{16})\.json(\.bak)?$/.exec(f);
      if (m) ids.add(m[1]);
    }
    const items = [...ids].map((id): TournamentListItem => {
      const r = readSafe(path.join(this.dir, `${id}.json`), parseDoc);
      if (typeof r === 'string') return { id, broken: true };
      const { state: s, meta } = r.value;
      const p = progress(s);
      const names = new Map(s.players.map((x) => [x.id, x.name]));
      return {
        id,
        broken: false,
        name: s.name,
        format: s.format,
        players: s.players.length,
        rounds: s.settings.rounds,
        clock: meta.clock,
        ...(meta.mode ? { mode: meta.mode } : {}),
        updated: meta.updated,
        ...(meta.classId ? { classId: meta.classId } : {}),
        progress: p.kind === 'done' ? { kind: 'done', first: p.first.map((x) => names.get(x) ?? '') } : p,
      };
    });
    const when = (x: TournamentListItem) => (x.broken ? '' : x.updated);
    return items.sort((a, b) => when(b).localeCompare(when(a)));
  }

  get(id: unknown): TournamentDoc & { id: string; fromBak: boolean } {
    const { doc, fromBak } = this.read(id);
    return { id: id as string, ...doc, fromBak };
  }

  /**
   * A new tournament; the seed of its lot comes from here. `date`: the day of round 1 (else set when it starts),
   * `classId`: the class the players came from. A refused input (core code) answers { ok: false, code, data }.
   */
  create(body: unknown): { ok: true; doc: TournamentDoc & { id: string } } | { ok: false; code: string; data?: unknown } {
    if (!isObj(body)) return bad('BAD_INPUT');
    const name = takeName(body.name, MAX_TITLE);
    if (!FORMATS.includes(body.format as Format)) bad('BAD_INPUT');
    if (!Array.isArray(body.players) || body.players.length > MAX_PLAYERS) bad('BAD_INPUT');
    const players = (body.players as unknown[]).map(takePlayer);
    if (duplicateNames(players.map((p) => p.name)).length) bad('DUPLICATE_NAME');
    if (!isClock(body.clock)) bad('BAD_INPUT');
    if (body.date !== undefined && !isDay(body.date)) bad('BAD_INPUT');
    if (body.mode !== undefined && body.mode !== 'app' && body.mode !== 'otb') bad('BAD_INPUT');
    if (body.classId !== undefined && (typeof body.classId !== 'string' || !ID.test(body.classId))) bad('BAD_INPUT');
    const mode = body.mode as TournamentMode | undefined;
    if (mode === 'otb' && players.some((p) => Boolean(p.bot))) bad('BAD_INPUT');
    const res = createTournament({
      name,
      format: body.format as Format,
      seed: crypto.randomInt(0, 0x100000000),
      players,
      settings: takeSettings(body.settings),
    });
    if (!res.ok) return { ok: false, code: res.code, ...(res.data !== undefined ? { data: res.data } : {}) };
    const now = new Date().toISOString();
    const clock = body.clock as Clock;
    const doc: TournamentDoc = {
      v: DOC_VERSION,
      rev: 1,
      state: res.value,
      meta: {
        created: now,
        updated: now,
        clock: { minutes: clock.minutes, increment: clock.increment },
        ...(mode ? { mode } : {}),
        dates: body.date === undefined ? {} : { 1: body.date as string },
        ...(body.classId !== undefined ? { classId: body.classId as string } : {}),
      },
    };
    fs.mkdirSync(this.dir, { recursive: true });
    let id = crypto.randomBytes(8).toString('hex');
    while (fs.existsSync(path.join(this.dir, `${id}.json`)) || fs.existsSync(path.join(this.dir, `${id}.json.bak`))) id = crypto.randomBytes(8).toString('hex');
    writeSafe(path.join(this.dir, `${id}.json`), doc, false);
    return { ok: true, doc: { id, ...doc } };
  }

  /**
   * One change on revision `rev`. A refused change (core code) leaves the file as it is and answers
   * { ok: false, code, data }; a change on an older revision is refused with REV.
   */
  change(id: unknown, body: unknown): { ok: true; doc: TournamentDoc & { id: string }; warn: string[] } | { ok: false; code: string; data?: unknown } {
    if (!isObj(body)) return bad('BAD_INPUT');
    const { file, doc, fromBak } = this.read(id);
    if (body.rev !== doc.rev) throw new HttpError(409, 'REV');
    const s = doc.state;
    const meta = structuredClone(doc.meta);
    let out: Outcome<TournamentState>;
    switch (body.op) {
      case 'nextRound':
        out = nextRound(s, { relaxColors: body.relaxColors === true });
        if (out.ok) meta.dates[out.value.rounds.length] ??= this.today();
        break;
      case 'undoRound': {
        out = undoRound(s);
        // a later day was set by the organizer ahead of time and stays; today or an earlier day goes with the round
        const day = meta.dates[s.rounds.length];
        if (out.ok && day !== undefined && day <= this.today()) delete meta.dates[s.rounds.length];
        break;
      }
      case 'setResult': {
        const ref = takeRef(body.ref);
        const result = body.result === null ? null : RESULTS.includes(body.result as Result) ? (body.result as Result) : bad('BAD_INPUT');
        out = setResult(s, ref, result);
        const r = roundOf(s, ref);
        if (out.ok && result !== null && r && !meta.dates[r]) meta.dates[r] = this.today();
        break;
      }
      case 'withdraw': {
        if (!isInt(body.player, 1, 100000)) bad('BAD_INPUT');
        const last = body.lastRound === undefined || body.lastRound === null ? body.lastRound : isInt(body.lastRound, 0, 1000) ? body.lastRound : bad('BAD_INPUT');
        out = withdrawPlayer(s, body.player as number, last as number | null | undefined);
        break;
      }
      case 'absent': {
        if (!isInt(body.player, 1, 100000) || !isInt(body.round, 1, 1000)) bad('BAD_INPUT');
        const points = body.points === null || body.points === 0 || body.points === 0.5 ? body.points : bad('BAD_INPUT');
        out = setAbsent(s, body.player as number, body.round as number, points as 0 | 0.5 | null);
        break;
      }
      case 'addPlayer': {
        const p = takePlayer(body.player);
        if (duplicateNames([...s.players.map((x) => x.name), p.name]).length) bad('DUPLICATE_NAME');
        out = addLatePlayer(s, p);
        break;
      }
      case 'setRounds':
        out = isInt(body.rounds, 1, 1000) ? setRounds(s, body.rounds) : bad('BAD_INPUT');
        break;
      case 'end':
        out = typeof body.on === 'boolean' ? endRoundRobin(s, body.on) : bad('BAD_INPUT');
        break;
      case 'setRating': {
        if (!isInt(body.player, 1, 100000)) bad('BAD_INPUT');
        const r = body.rating;
        if (r !== null && !isInt(r, 0, 4000)) bad('BAD_INPUT');
        const next = structuredClone(s);
        const pl = next.players.find((x) => x.id === body.player);
        if (!pl) bad('BAD_INPUT');
        if (r === null) delete pl!.rating;
        else pl!.rating = r as number;
        out = { ok: true, value: next, warn: [] };
        break;
      }
      case 'setMode': {
        if (body.mode !== 'app' && body.mode !== 'otb') bad('BAD_INPUT');
        if (body.mode === 'otb' && s.players.some((p) => Boolean(p.bot))) bad('BAD_INPUT');
        meta.mode = body.mode as TournamentMode;
        out = { ok: true, value: structuredClone(s), warn: [] };
        break;
      }
      case 'rename': {
        const next = structuredClone(s);
        next.name = takeName(body.name, MAX_TITLE);
        // the database of its games follows while it still has the name it was given ("Tournament: <old name>"):
        // a name the organizer gave it in the Library stays
        if (meta.db && this.games && body.dbName !== undefined) {
          const dbName = takeName(body.dbName, MAX_DB_NAME);
          if (this.games.dbName(meta.db.id) === meta.db.name) {
            this.games.renameDb(meta.db.id, dbName);
            meta.db = { id: meta.db.id, name: dbName };
          }
        }
        out = { ok: true, value: next, warn: [] };
        break;
      }
      case 'setDate': {
        if (!isInt(body.round, 1, s.settings.rounds) || !isDay(body.date)) bad('BAD_INPUT');
        meta.dates[body.round as number] = body.date as string;
        out = { ok: true, value: s, warn: [] };
        break;
      }
      default:
        return bad('BAD_INPUT');
    }
    if (!out.ok) return { ok: false, code: out.code, ...(out.data !== undefined ? { data: out.data } : {}) };
    meta.updated = new Date().toISOString();
    const next: TournamentDoc = { v: DOC_VERSION, rev: doc.rev + 1, state: out.value, meta };
    writeSafe(file, next, !fromBak);
    return { ok: true, doc: { id: id as string, ...next }, warn: out.warn };
  }

  /**
   * The organizer's delete: the tournament file, its .bak and a leftover .tmp (also for a broken tournament), and the
   * links of its games. The database of its games stays in the Library.
   */
  remove(id: unknown): void {
    const file = this.file(id);
    const all = [file, `${file}.bak`, `${file}.tmp`];
    if (!all.some((f) => fs.existsSync(f))) throw new HttpError(404, 'NOT_FOUND');
    for (const f of all) fs.rmSync(f, { force: true });
    this.games?.forget(`tour:${id as string}/`);
  }

  /**
   * "Enter the game": the database game of a board (knockouts: of a game of a match), to open on a board. The first
   * time a new game with the headers of the tournament, in the database of the tournament (made with the first game,
   * and again when it was removed from the Library: `dbName` names it); then that same game, while it is certainly
   * still it (as the automatic saves) and the same two players are on that board. Not for a forfeit.
   */
  enterGame(id: unknown, body: unknown): { ok: true; dbId: string; gameId: number; created: boolean; doc?: TournamentDoc & { id: string } } | { ok: false; code: string } {
    if (!this.games) return bad('NOT_ALLOWED');
    if (!isObj(body)) return bad('BAD_INPUT');
    const games = this.games;
    const { file, doc, fromBak } = this.read(id);
    const g = tourGame(id as string, doc.state, takeRef(body.ref));
    if (!g) return { ok: false, code: 'NOT_FOUND' };
    if (g.result !== null && !isPlayed(g.result)) return { ok: false, code: 'NOT_ALLOWED' };
    const name = (p: number) => doc.state.players.find((x) => x.id === p)?.name ?? '';
    const had = games.linked(g.key);
    if (had && had.white === name(g.white) && had.black === name(g.black)) return { ok: true, dbId: had.dbId, gameId: had.gameId, created: false };
    let next: TournamentDoc | null = null;
    let db = doc.meta.db;
    if (!db || games.dbName(db.id) === null) {
      const dbName = takeName(body.dbName, MAX_DB_NAME);
      db = { id: games.createDb(dbName), name: dbName };
      next = { v: DOC_VERSION, rev: doc.rev + 1, state: doc.state, meta: { ...doc.meta, db, updated: new Date().toISOString() } };
      writeSafe(file, next, !fromBak);
    }
    const added = games.add(g.key, db.id, tourGamePgn(next ?? doc, g));
    return { ok: true, dbId: added.dbId, gameId: added.gameId, created: true, ...(next ? { doc: { id: id as string, ...next } } : {}) };
  }

  /**
   * Records a played tournament game (Human vs Bot or Bot vs Bot): atomically sets the official result
   * AND saves the full played PGN into the tournament's Library database so it can be opened/analyzed anytime.
   */
  recordPlayedGame(
    id: unknown,
    body: unknown,
  ): { ok: true; doc: TournamentDoc & { id: string }; dbId?: string; gameId?: number } | { ok: false; code: string; data?: unknown } {
    if (!isObj(body)) return bad('BAD_INPUT');
    const { file, doc, fromBak } = this.read(id);
    if (body.rev !== doc.rev) throw new HttpError(409, 'REV');
    const ref = takeRef(body.ref);
    if (body.result !== '1-0' && body.result !== '0-1' && body.result !== '1/2') bad('BAD_INPUT');
    const result = body.result as Result;
    const out = setResult(doc.state, ref, result);
    if (!out.ok) return { ok: false, code: out.code, ...(out.data !== undefined ? { data: out.data } : {}) };

    const meta: TournamentDoc['meta'] = { ...doc.meta, dates: { ...doc.meta.dates }, updated: new Date().toISOString() };
    const rn = roundOf(out.value, ref);
    if (rn && !meta.dates[rn]) meta.dates[rn] = this.today();

    let savedRef: { dbId: string; gameId: number } | undefined;
    const pgn = typeof body.pgn === 'string' && body.pgn.trim() ? body.pgn.trim() : '';
    if (this.games && pgn) {
      const g = tourGame(id as string, out.value, ref);
      if (g) {
        let db = meta.db;
        if (!db || this.games.dbName(db.id) === null) {
          const dbName = takeName(body.dbName || `Tournament: ${out.value.name}`, MAX_DB_NAME);
          db = { id: this.games.createDb(dbName), name: dbName };
          meta.db = db;
        }
        savedRef = this.games.add(g.key, db.id, pgn);
      }
    }

    const next: TournamentDoc = { v: DOC_VERSION, rev: doc.rev + 1, state: out.value, meta };
    writeSafe(file, next, !fromBak);
    return { ok: true, doc: { id: id as string, ...next }, ...(savedRef ? savedRef : {}) };
  }

  /** The games entered so far that are certainly still theirs, each with the Result its database game has now. */
  gameResults(id: unknown): { ref: GameRef; dbId: string; gameId: number; result: string }[] {
    const { doc } = this.read(id);
    const s = doc.state;
    if (!this.games) return [];
    const keys = new Set(this.games.keys(`tour:${id as string}/`));
    const refs: GameRef[] =
      s.format === 'ko' || s.format === 'dko'
        ? s.matches.flatMap((m) => m.games.map((_, j) => ({ match: m.id, game: j + 1 })))
        : s.rounds.flatMap((r, i) => r.games.map((_, b) => ({ round: i + 1, board: b + 1 })));
    const name = (p: number) => s.players.find((x) => x.id === p)?.name ?? '';
    const out: { ref: GameRef; dbId: string; gameId: number; result: string }[] = [];
    for (const ref of refs) {
      const g = tourGame(id as string, s, ref);
      if (!g || !keys.has(g.key)) continue;
      const l = this.games.linked(g.key);
      if (l && l.white === name(g.white) && l.black === name(g.black)) out.push({ ref, dbId: l.dbId, gameId: l.gameId, result: l.result });
    }
    return out;
  }

  /** "Keep the round's result": the database game of a board gets the result the tournament has. */
  keepResult(id: unknown, body: unknown): { ok: true } | { ok: false; code: string } {
    if (!isObj(body)) return bad('BAD_INPUT');
    const { doc } = this.read(id);
    const g = tourGame(id as string, doc.state, takeRef(body.ref));
    if (!g || !this.games) return { ok: false, code: 'NOT_FOUND' };
    if (g.result === null || !isPlayed(g.result)) return { ok: false, code: 'NOT_ALLOWED' };
    return this.games.setResult(g.key, pgnResult(g.result)) ? { ok: true } : { ok: false, code: 'NOT_FOUND' };
  }

  private readClasses(): { doc: ClassesDoc; fromBak: boolean; exists: boolean } {
    const r = readSafe(this.classesFile, parseClasses);
    if (r === 'broken') throw new HttpError(409, 'BROKEN');
    if (r === 'missing') return { doc: { v: DOC_VERSION, rev: 0, classes: [] }, fromBak: false, exists: false };
    return { doc: r.value, fromBak: r.fromBak, exists: true };
  }

  /** Deletes the classes file, its .bak and a leftover .tmp; only when neither reads (BROKEN), from the organizer's confirmation. */
  removeClasses(): void {
    if (readSafe(this.classesFile, parseClasses) !== 'broken') throw new HttpError(409, 'NOT_BROKEN');
    for (const f of [this.classesFile, `${this.classesFile}.bak`, `${this.classesFile}.tmp`]) fs.rmSync(f, { force: true });
  }

  classes(): { rev: number; classes: ClassEntry[] } {
    const { doc } = this.readClasses();
    return { rev: doc.rev, classes: doc.classes };
  }

  /** Adds (id undefined), changes or deletes (body.delete) one class, on revision body.rev. */
  changeClass(id: unknown, body: unknown): { rev: number; classes: ClassEntry[] } {
    if (!isObj(body)) return bad('BAD_INPUT');
    const { doc, fromBak, exists } = this.readClasses();
    if (body.rev !== doc.rev) throw new HttpError(409, 'REV');
    let classes = doc.classes;
    if (id !== undefined && (typeof id !== 'string' || !ID.test(id))) bad('BAD_ID');
    if (id !== undefined && !classes.some((c) => c.id === id)) throw new HttpError(404, 'NOT_FOUND');
    if (body.delete === true) classes = classes.filter((c) => c.id !== id);
    else {
      const entry: ClassEntry = { id: (id as string | undefined) ?? crypto.randomBytes(8).toString('hex'), name: takeName(body.name), kids: takeNames(body.kids, MAX_PLAYERS) };
      classes = id === undefined ? [...classes, entry] : classes.map((c) => (c.id === id ? entry : c));
    }
    const next: ClassesDoc = { v: DOC_VERSION, rev: doc.rev + 1, classes };
    fs.mkdirSync(path.dirname(this.classesFile), { recursive: true });
    writeSafe(this.classesFile, next, exists && !fromBak);
    return { rev: next.rev, classes: next.classes };
  }
}

/** Routes. Every change is announced to the windows ('tournaments': { id, rev }; 'classes': { rev }). */
export function registerTournaments(r: Router, store = new TournamentStore()): TournamentStore {
  const id = (req: Req) => req.params.id;
  r.get('/api/tournaments', () => ({ tournaments: store.list() }));
  r.post('/api/tournaments', (req) => {
    const out = store.create(req.body);
    if (out.ok) r.broadcast('tournaments', { id: out.doc.id, rev: out.doc.rev });
    return out;
  });
  r.get('/api/tournaments/:id', (req) => store.get(id(req)));
  r.post('/api/tournaments/:id', (req) => {
    const out = store.change(id(req), req.body);
    if (out.ok) r.broadcast('tournaments', { id: out.doc.id, rev: out.doc.rev });
    return out;
  });
  r.post('/api/tournaments/:id/game', (req) => {
    const out = store.enterGame(id(req), req.body);
    if (out.ok && out.doc) r.broadcast('tournaments', { id: out.doc.id, rev: out.doc.rev });
    return out;
  });
  r.post('/api/tournaments/:id/record', (req) => {
    const out = store.recordPlayedGame(id(req), req.body);
    if (out.ok) r.broadcast('tournaments', { id: out.doc.id, rev: out.doc.rev });
    return out;
  });
  r.get('/api/tournaments/:id/games', (req) => ({ games: store.gameResults(id(req)) }));
  r.post('/api/tournaments/:id/game/keep', (req) => store.keepResult(id(req), req.body));
  r.del('/api/tournaments/:id', (req) => {
    store.remove(id(req));
    r.broadcast('tournaments', { id: id(req), rev: null });
    return { ok: true };
  });
  const changed = (out: { rev: number; classes: ClassEntry[] }) => {
    r.broadcast('classes', { rev: out.rev });
    return out;
  };
  r.get('/api/classes', () => store.classes());
  r.del('/api/classes', () => {
    store.removeClasses();
    return changed({ rev: 0, classes: [] });
  });
  r.post('/api/classes', (req) => changed(store.changeClass(undefined, req.body)));
  r.put('/api/classes/:id', (req) => changed(store.changeClass(id(req), req.body)));
  r.del('/api/classes/:id', (req) => changed(store.changeClass(id(req), { ...(isObj(req.body) ? req.body : {}), delete: true })));
  return store;
}
