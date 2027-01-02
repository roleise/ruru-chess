/**
 * HIARCS Chess Explorer databases (.hce, version 3), read only. Reader contributed by R. L., worked out from sample
 * files: there is no official description of the format, and Ruru is not affiliated with HIARCS.
 *
 * The file is SQLite: tables for games, players, events and sites. Each game has
 *   mainline  big-endian 16-bit moves: bits 0-5 to, 6-11 from (a1 = 0, h8 = 63), 12-14 kind, 15 capture
 *   game      everything else, optionally packed ("Z", size, zlib): sections addressed by node number
 *             (0 = starting position, then the main line, then the variations in stored order)
 *               V  parent node, then 32-bit moves up to a 0     S  known tag number and value
 *               C  node and comment                            T  tag name and value
 *               P  node and comment before the move            N  node and NAG
 * Strings are a 32-bit byte length (0xffffffff = none) and UTF-16BE text; node lists end in 0xffff.
 */
import fs from 'node:fs';
import { DatabaseSync, type StatementSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';
import { inflateSync } from 'node:zlib';
import { NULL_MOVE, START_FEN, to88, type Position } from '../../core/chess.ts';
import { encodeGame, GF_ERROR, type EncodedGame } from '../../core/codec.ts';
import { Game, type GameNode } from '../../core/game.ts';
import { applyComment } from '../../core/pgn.ts';

interface HceRow {
  result: number;
  round: string | null;
  date: number;
  eventdate: number;
  white_elo: number;
  black_elo: number;
  eco: string | null;
  fen: string | null;
  mainline: Uint8Array | null;
  game: Uint8Array | null;
  white: string | null;
  black: string | null;
  event: string | null;
  site: string | null;
  deleted: number;
}

export interface HceGame extends EncodedGame {
  headers: Record<string, string>;
  startFen: string | null;
  plies: number;
  error: string | null;
}

// the known numbers of the S section; any other keeps its number as a name (HceTag47), so that nothing is lost
const TAGS: Record<number, string> = {
  1: 'Annotator',
  5: 'BlackTeam',
  6: 'BlackTeamCountry',
  14: 'EventCountry',
  18: 'EventType',
  22: 'Opening',
  29: 'Source',
  32: 'Termination',
  34: 'TimeControl',
  35: 'UTCDate',
  36: 'UTCTime',
  41: 'WhiteTeam',
  42: 'WhiteTeamCountry',
};
const NULL_KIND = 4;
const PROMOTION: Record<number, number> = { 2: 5, 3: 2, 6: 4, 7: 3 };
const RESULTS = ['*', '1-0', '1/2-1/2', '0-1'];
const END = 0xffff;
const MAX_UNPACKED = 32 * 1024 * 1024;
const DAMAGED = 'Κατεστραμμένη εγγραφή κινήσεων';

export function hceDate(v: number): string {
  const part = (x: number, n: number) => (x ? String(x).padStart(n, '0') : '?'.repeat(n));
  return `${part(v >>> 9, 4)}.${part((v >>> 5) & 15, 2)}.${part(v & 31, 2)}`;
}

class Reader {
  at = 0;
  readonly data: Buffer;
  constructor(data: Buffer) {
    this.data = data;
  }
  get more(): boolean {
    return this.at < this.data.length;
  }
  uint(n: number): number {
    if (this.at + n > this.data.length) throw new Error(DAMAGED);
    const v = this.data.readUIntBE(this.at, n);
    this.at += n;
    return v;
  }
  string(): string | null {
    const n = this.uint(4);
    if (n === 0xffffffff) return null;
    if (n % 2 || this.at + n > this.data.length) throw new Error(DAMAGED);
    const text = Buffer.from(this.data.subarray(this.at, this.at + n));
    this.at += n;
    return text.swap16().toString('utf16le');
  }
}

function unpack(blob: Uint8Array | null): Buffer {
  const b = Buffer.from(blob ?? []);
  if (b[0] !== 0x5a) return b;
  try {
    const out = inflateSync(b.subarray(5), { maxOutputLength: MAX_UNPACKED });
    if (out.length === b.readUInt32BE(1)) return out;
  } catch {
    // not zlib, or too large
  }
  throw new Error(DAMAGED);
}

/** Main line plus everything in the `game` column (variations, comments, NAGs, extra tags). */
export function decodeHceGame(mainline: Uint8Array | null, blob: Uint8Array | null, fen: string | null = null): Game {
  const game = new Game(fen || START_FEN);
  const nodes: GameNode[] = [game.root];
  const nodeAt = (id: number): GameNode => {
    if (!nodes[id]) throw new Error(DAMAGED);
    return nodes[id];
  };
  const append = (parent: GameNode, word: number, pos: Position): GameNode => {
    const kind = (word >>> 12) & 7;
    const move = kind === NULL_KIND ? NULL_MOVE : pos.findMove(to88((word >>> 6) & 63), to88(word & 63), PROMOTION[kind] ?? 0);
    if (!move) throw new Error('Άκυρη κίνηση');
    const node = game.addMove(parent, move, pos);
    pos.makeMove(move);
    nodes.push(node);
    return node;
  };

  const moves = new Reader(Buffer.from(mainline ?? []));
  let parent = game.root;
  let pos = parent.position();
  while (moves.more) parent = append(parent, moves.uint(2), pos);

  const r = new Reader(unpack(blob));
  while (r.more) {
    const section = String.fromCharCode(r.uint(1));
    if (section === 'V') {
      for (let id = r.uint(2); id !== END; id = r.uint(2)) {
        parent = nodeAt(id);
        pos = parent.position();
        for (let word = r.uint(4); word; word = r.uint(4)) parent = append(parent, word, pos);
      }
    } else if (section === 'C' || section === 'P') {
      for (let id = r.uint(2); id !== END; id = r.uint(2)) {
        const node = nodeAt(id);
        applyComment(node, r.string() ?? '', section === 'P' && !node.isRoot);
      }
    } else if (section === 'N') {
      for (let id = r.uint(2); id !== END; id = r.uint(2)) nodeAt(id).nags.push(r.uint(1));
    } else if (section === 'S') {
      for (let id = r.uint(1); id; id = r.uint(1)) game.headers[TAGS[id] ?? `HceTag${id}`] = r.string() ?? '';
    } else if (section === 'T') {
      // PGN allows only letters, digits and _ in a tag name
      for (let name = r.string(); name !== null; name = r.string()) game.headers[name.replace(/\W+/g, '_')] = r.string() ?? '';
    } else {
      throw new Error('Σχόλια ή βαριάντες σε άγνωστη μορφή');
    }
  }
  return game;
}

/** A closed database in WAL mode is read as immutable: opened normally, SQLite would leave its -wal and -shm files next to it. */
function openReadOnly(file: string): DatabaseSync {
  const head = Buffer.alloc(20);
  const fd = fs.openSync(file, 'r');
  try {
    fs.readSync(fd, head, 0, head.length, 0);
  } finally {
    fs.closeSync(fd);
  }
  if (head[18] !== 2 || fs.existsSync(`${file}-wal`)) return new DatabaseSync(file, { readOnly: true });
  const url = pathToFileURL(file);
  url.searchParams.set('immutable', '1');
  return new DatabaseSync(url, { readOnly: true });
}

export class HceDatabase {
  readonly count: number;
  /** Game ids can have gaps. */
  readonly maxId: number;
  private readonly db: DatabaseSync;
  private readonly rows: StatementSync;

  constructor(file: string) {
    this.db = openReadOnly(file);
    try {
      this.db.exec('PRAGMA trusted_schema=OFF; PRAGMA cache_size=-8192');
      const version = this.db.prepare('SELECT value FROM configuration WHERE key = 1').get()?.value;
      if (String(version) !== '3') throw new Error(`Άγνωστη έκδοση βάσης HIARCS (${version})`);
      const all = this.db.prepare('SELECT count(*) AS n, coalesce(max(game_id), 0) AS top FROM games').get()!;
      this.count = Number(all.n);
      this.maxId = Number(all.top);
      this.rows = this.db.prepare(
        `SELECT g.result, g.round, g.date, g.eventdate, g.white_elo, g.black_elo, g.eco, g.fen, g.mainline, g.game,
          w.player AS white, b.player AS black, e.event, s.site, g.game_id IN (SELECT game_id FROM deleted) AS deleted
        FROM games g LEFT JOIN players w ON w.player_id = g.white LEFT JOIN players b ON b.player_id = g.black
          LEFT JOIN events e ON e.event_id = g.event_id LEFT JOIN sites s ON s.site_id = g.site_id
        WHERE g.game_id >= ? AND g.game_id < ? ORDER BY g.game_id`,
      );
    } catch (e) {
      this.db.close();
      // SQLite says 26 for a file that is not a database and 1 for one without these tables
      const code = (e as { errcode?: number }).errcode;
      throw code === 1 || code === 26 ? new Error('Δεν είναι βάση HIARCS (.hce)') : e;
    }
  }

  close(): void {
    this.db.close();
  }

  *read(from: number, to: number): Generator<HceGame> {
    for (const raw of this.rows.iterate(from, to)) {
      const row = raw as unknown as HceRow;
      let game: Game;
      let error: string | null = null;
      try {
        game = decodeHceGame(row.mainline, row.game, row.fen);
      } catch (e) {
        error = (e as Error).message;
        // the main line alone may still be readable
        try {
          game = decodeHceGame(row.mainline, null, row.fen);
        } catch {
          game = new Game();
        }
      }
      const headers = Object.assign(game.headers, {
        Event: row.event || '?',
        Site: row.site || '?',
        Date: hceDate(row.date),
        Round: String(row.round || '?'),
        White: row.white || '?',
        Black: row.black || '?',
        Result: RESULTS[row.result] ?? '*',
      });
      if (row.eventdate) headers.EventDate = hceDate(row.eventdate);
      if (row.white_elo) headers.WhiteElo = String(row.white_elo);
      if (row.black_elo) headers.BlackElo = String(row.black_elo);
      if (row.eco) headers.ECO = row.eco;
      const encoded = encodeGame(game);
      yield {
        ...encoded,
        headers,
        startFen: game.isStandardStart ? null : game.startFen,
        plies: game.mainline().length,
        flags: encoded.flags | (row.deleted ? 0x100 : 0) | (error ? GF_ERROR : 0),
        error,
      };
    }
  }
}
