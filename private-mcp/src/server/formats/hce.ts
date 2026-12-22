/** Read-only HIARCS HCE version 3 reader, derived from sample databases. */
import { DatabaseSync, type StatementSync } from 'node:sqlite';
import { inflateSync } from 'node:zlib';
import { Game, type GameNode } from '../../core/game.ts';
import { Position, START_FEN, NULL_MOVE, to88 } from '../../core/chess.ts';
import { encodeGame, GF_ERROR } from '../../core/codec.ts';

interface HceRow {
  game_id: number; white: string; black: string; event: string; site: string;
  result: number; round: string | null; date: number; eventdate: number;
  white_elo: number; black_elo: number; eco: string | null; length: number;
  fen: string | null; mainline: Uint8Array | null; game: Uint8Array | null; deleted: number;
}

// Unidentified standard tags retain their numeric identity instead of being discarded.
const TAGS: Record<number, string> = {
  1: 'Annotator', 5: 'BlackTeam', 6: 'BlackTeamCountry', 14: 'EventCountry',
  18: 'EventType', 22: 'Opening', 29: 'Source',
  32: 'Termination', 34: 'TimeControl', 35: 'UTCDate', 36: 'UTCTime',
  41: 'WhiteTeam', 42: 'WhiteTeamCountry',
};

export function hceDate(value: number): string {
  const part = (v: number, n: number) => v ? String(v).padStart(n, '0') : '?'.repeat(n);
  return `${part(value >>> 9, 4)}.${part((value >>> 5) & 15, 2)}.${part(value & 31, 2)}`;
}

class Reader {
  offset = 0;
  readonly data: Buffer;
  constructor(data: Buffer) { this.data = data; }
  uint(n: number): number {
    if (this.offset + n > this.data.length) throw new Error('Truncated HCE game data');
    const value = this.data.readUIntBE(this.offset, n);
    this.offset += n;
    return value;
  }
  string(): string | null {
    const n = this.uint(4);
    if (n === 0xffffffff) return null;
    if (n % 2 || n > this.data.length - this.offset) throw new Error('Invalid HCE string length');
    const data = Buffer.from(this.data.subarray(this.offset, this.offset + n));
    this.offset += n;
    return data.swap16().toString('utf16le');
  }
}

/** Decode mainline moves plus the node-addressed annotation/variation stream. */
export function decodeHceGame(mainline: Uint8Array | null, blob: Uint8Array | null, fen: string | null = null): Game {
  const game = new Game(fen || START_FEN);
  const nodes: GameNode[] = [game.root];
  const append = (parent: GameNode, word: number, pos: Position): GameNode => {
    const kind = (word >>> 12) & 7;
    const promo = ({ 2: 5, 3: 2, 6: 4, 7: 3 } as Record<number, number>)[kind] ?? 0;
    const move = kind === 4 ? NULL_MOVE : pos.buildMove(to88((word >>> 6) & 63), to88(word & 63), promo);
    if (kind !== 4 && !pos.isLegalPseudo(move)) throw new Error(`Illegal HCE move at node ${nodes.length}`);
    const node = game.addMove(parent, move, pos);
    pos.makeMove(move);
    nodes.push(node);
    return node;
  };
  const moves = new Reader(Buffer.from(mainline ?? []));
  let parent = game.root;
  let pos = parent.position();
  while (moves.offset < moves.data.length) parent = append(parent, moves.uint(2), pos);
  let bytes = Buffer.from(blob ?? []);
  if (bytes[0] === 90) {
    if (bytes.length < 5) throw new Error('Truncated compressed HCE game');
    const size = bytes.readUInt32BE(1);
    bytes = inflateSync(bytes.subarray(5), { maxOutputLength: 32 * 1024 * 1024 });
    if (bytes.length !== size) throw new Error('HCE decompressed size mismatch');
  }
  const r = new Reader(bytes);
  const nodeAt = (id: number) => {
    const node = nodes[id];
    if (!node) throw new Error(`Invalid HCE node reference ${id}`);
    return node;
  };
  while (r.offset < bytes.length) {
    const section = String.fromCharCode(r.uint(1));
    if (section === 'V') {
      for (let id = r.uint(2); id !== 0xffff; id = r.uint(2)) {
        parent = nodeAt(id);
        pos = parent.position();
        for (let word = r.uint(4); word !== 0; word = r.uint(4)) parent = append(parent, word, pos);
      }
    } else if (section === 'C' || section === 'P') {
      for (let id = r.uint(2); id !== 0xffff; id = r.uint(2)) {
        const node = nodeAt(id);
        const text = r.string() ?? '';
        if (section === 'P' && !node.isRoot) node.preComment = [node.preComment, text].filter(Boolean).join(' ');
        else node.comment = [node.comment, text].filter(Boolean).join(' ');
      }
    } else if (section === 'N') {
      for (let id = r.uint(2); id !== 0xffff; id = r.uint(2)) nodeAt(id).nags.push(r.uint(1));
    } else if (section === 'S') {
      for (let id = r.uint(1); id !== 0; id = r.uint(1)) game.headers[TAGS[id] ?? `HceTag${id}`] = r.string() ?? '';
    } else if (section === 'T') {
      for (let key = r.string(); key !== null; key = r.string()) game.headers[key] = r.string() ?? '';
    } else {
      throw new Error(`Unsupported HCE annotation section ${JSON.stringify(section)}`);
    }
  }
  return game;
}

export class HceDatabase {
  private db: DatabaseSync;
  private rows: StatementSync;
  readonly count: number;
  readonly maxId: number;
  constructor(file: string) {
    this.db = new DatabaseSync(file, { readOnly: true });
    try {
      this.db.exec('PRAGMA query_only=ON; PRAGMA trusted_schema=OFF; PRAGMA cache_size=-8192');
      const version = this.db.prepare('SELECT value FROM configuration WHERE key=1').get()?.value;
      if (version !== '3') throw new Error(`Unsupported HCE database version: ${String(version)}`);
      const stats = this.db.prepare('SELECT count(*) AS count, coalesce(max(game_id),0) AS maxId FROM games').get()!;
      this.count = Number(stats.count);
      this.maxId = Number(stats.maxId);
      this.rows = this.db.prepare(`SELECT g.*, w.player AS white, b.player AS black, e.event, s.site,
        EXISTS(SELECT 1 FROM deleted d WHERE d.game_id=g.game_id) AS deleted
        FROM games g LEFT JOIN players w ON w.player_id=g.white LEFT JOIN players b ON b.player_id=g.black
        LEFT JOIN events e ON e.event_id=g.event_id LEFT JOIN sites s ON s.site_id=g.site_id
        WHERE g.game_id>=? AND g.game_id<? ORDER BY g.game_id`);
    } catch (error) {
      this.db.close();
      throw error;
    }
  }
  *read(from: number, to: number) {
    for (const raw of this.rows.iterate(from, to)) {
      const row = raw as unknown as HceRow;
      let game: Game;
      let error: string | null = null;
      try {
        game = decodeHceGame(row.mainline, row.game, row.fen);
      } catch (e) {
        error = `HCE game ${row.game_id}: ${(e as Error).message}`;
        // Keep a recoverable mainline, but explicitly mark incomplete records.
        try { game = decodeHceGame(row.mainline, null, row.fen); }
        catch { game = new Game(); }
      }
      Object.assign(game.headers, {
        White: row.white || '?', Black: row.black || '?', Event: row.event || '?', Site: row.site || '?',
        Date: hceDate(row.date), Round: row.round || '?', Result: ['*', '1-0', '1/2-1/2', '0-1'][row.result] ?? '*',
      });
      if (row.eventdate) game.headers.EventDate = hceDate(row.eventdate);
      if (row.white_elo) game.headers.WhiteElo = String(row.white_elo);
      if (row.black_elo) game.headers.BlackElo = String(row.black_elo);
      if (row.eco) game.headers.ECO = row.eco;
      const encoded = encodeGame(game);
      yield { id: row.game_id, headers: game.headers, startFen: row.fen, plies: row.length,
        ...encoded, flags: encoded.flags | (row.deleted ? 0x100 : 0) | (error ? GF_ERROR : 0), error };
    }
  }
  close(): void { this.db.close(); }
}
