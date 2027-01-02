/** Test: HIARCS databases (.hce, version 3). Synthetic files built from the description of the format, never real ones. */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { deflateSync } from 'node:zlib';
import { afterAll, describe, expect, it } from 'vitest';
import { GF_ERROR } from '../src/core/codec.ts';
import { writeGame, writeMovetext } from '../src/core/pgn.ts';
import { gameFromPgn, mergeStored } from '../src/server/api.ts';
import { importAny } from '../src/server/db/importer.ts';
import { GameDatabase } from '../src/server/db/store.ts';
import { decodeHceGame, HceDatabase, hceDate } from '../src/server/formats/hce.ts';
import { Library } from '../src/server/library.ts';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ruru-hce-'));
afterAll(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 }));

const u = (n: number, bytes: number) => {
  const b = Buffer.alloc(bytes);
  b.writeUIntBE(n, 0, bytes);
  return b;
};
const text = (s: string) => {
  const b = Buffer.from(s, 'utf16le').swap16();
  return Buffer.concat([u(b.length, 4), b]);
};
const cat = (...parts: Array<Buffer | string>) => Buffer.concat(parts.map((p) => (typeof p === 'string' ? Buffer.from(p, 'latin1') : p)));
const END = u(0xffff, 2);
const E4_E5 = Buffer.from([0x03, 0x1c, 0x0d, 0x24]);
const NOTES = cat(
  ...['V', u(1, 2), u(0x00800ca2, 4), u(0, 4), END], // 1... c5 instead of 1... e5
  ...['P', u(0, 2), text('Introduction'), END],
  ...['C', u(3, 2), text('Grüße ♟'), u(3, 2), text('second [%cal Gc5d4][%csl Rd4][%clk 0:09:58]'), END],
  ...['N', u(3, 2), u(1, 1), END],
  ...['S', u(1, 1), text('Test annotator'), u(47, 1), text('unknown'), u(0, 1)],
  ...['T', text('Custom Tag'), text('kept'), u(0xffffffff, 4)],
);
const PACKED = cat('Z', u(NOTES.length, 4), deflateSync(NOTES));

/** A database with games 1 (annotated), 700 (its annotations are damaged) and 2001 (marked as deleted, from a set-up position). */
function hceFile(name: string, version = '3', wal = false): string {
  const file = path.join(dir, name);
  const db = new DatabaseSync(file);
  if (wal) db.exec('PRAGMA journal_mode=WAL');
  db.exec(`CREATE TABLE games (game_id INTEGER PRIMARY KEY, white INTEGER, black INTEGER, event_id INTEGER, site_id INTEGER, result INTEGER,
      round TEXT, date INTEGER, eventdate INTEGER, white_elo INTEGER, black_elo INTEGER, eco TEXT, length INTEGER, fen TEXT, mainline BLOB, game BLOB);
    CREATE TABLE players (player_id INTEGER PRIMARY KEY, player TEXT);
    CREATE TABLE events (event_id INTEGER PRIMARY KEY, event TEXT);
    CREATE TABLE sites (site_id INTEGER PRIMARY KEY, site TEXT);
    CREATE TABLE deleted (game_id INTEGER PRIMARY KEY);
    CREATE TABLE configuration (key INTEGER PRIMARY KEY, value TEXT);
    INSERT INTO players VALUES (1, 'Άλφα, Α.'), (2, 'Beta, B.');
    INSERT INTO events VALUES (1, 'Club'); INSERT INTO sites VALUES (1, 'Local'); INSERT INTO deleted VALUES (2001);`);
  db.prepare('INSERT INTO configuration VALUES (1, ?)').run(version);
  const add = db.prepare(`INSERT INTO games VALUES (?, 1, 2, 1, 1, 2, '1', 1030010, 0, 2200, 2300, NULL, 2, ?, ?, ?)`);
  add.run(1, null, E4_E5, PACKED);
  add.run(700, null, E4_E5, cat('C', u(9, 2)));
  add.run(2001, '7k/P7/8/8/8/8/8/7K b - - 0 1', u((63 << 6) | 62, 2), null);
  db.close();
  return file;
}
const folder = () => fs.readdirSync(dir).filter((f) => f.includes('.hce')).sort();

async function imported<T>(file: string, look: (db: GameDatabase, res: Awaited<ReturnType<typeof importAny>>) => T): Promise<T> {
  const target = path.join(dir, `${path.basename(file, '.hce')}.kbdb`);
  const db = new GameDatabase(target, { create: true });
  try {
    return look(db, await importAny(file, db, target.slice(0, -5)));
  } finally {
    db.close();
  }
}

describe('a HIARCS game', () => {
  it('keeps variations, comments, NAGs, arrows, clocks and tags, packed or not', () => {
    for (const blob of [PACKED, NOTES]) {
      const game = decodeHceGame(E4_E5, blob);
      expect(writeMovetext(game, { comments: false })).toBe('1. e4 e5 (1... c5 $1) *');
      expect(game.root.comment).toBe('Introduction');
      const c5 = game.root.children[0].children[1];
      expect(c5).toMatchObject({ san: 'c5', comment: 'Grüße ♟ second', clock: '0:09:58' });
      expect(c5.shapes.map((s) => s.color)).toEqual(['G', 'R']);
      expect(game.headers).toMatchObject({ Annotator: 'Test annotator', HceTag47: 'unknown', Custom_Tag: 'kept' });
    }
  });

  it('knows every kind of move', () => {
    const only = (word: number, fen: string) => decodeHceGame(u(word, 2), null, fen).root.children[0].san;
    const promote = (kind: number) => only((kind << 12) | (48 << 6) | 56, '7k/P7/8/8/8/8/8/7K w - - 0 1');
    expect([2, 3, 6, 7].map(promote)).toEqual(['a8=Q+', 'a8=N', 'a8=R+', 'a8=B']);
    expect(only(0x1106, '4k3/8/8/8/8/8/8/4K2R w K - 0 1')).toBe('O-O');
    expect(only(0xd92b, '7k/8/8/3pP3/8/8/8/7K w - d6 0 1')).toBe('exd6');
    expect(only(0x4000, '7k/8/8/8/8/8/8/7K w - - 0 1')).toBe('--');
  });

  it('says what is wrong with a damaged one', () => {
    const damaged = 'Κατεστραμμένη εγγραφή κινήσεων';
    expect(() => decodeHceGame(Buffer.from([3]), null)).toThrow(damaged);
    expect(() => decodeHceGame(E4_E5, cat('C', u(9, 2)))).toThrow(damaged); // node 9 does not exist
    expect(() => decodeHceGame(E4_E5, cat('C', u(0, 2), u(255, 4)))).toThrow(damaged); // text longer than the record
    expect(() => decodeHceGame(E4_E5, cat('Z', u(5, 4), deflateSync(NOTES)))).toThrow(damaged); // wrong size
    expect(() => decodeHceGame(E4_E5, cat('Z', u(5, 4), 'not zlib'))).toThrow(damaged);
    expect(() => decodeHceGame(E4_E5, cat('X'))).toThrow('άγνωστη μορφή');
    expect(() => decodeHceGame(u((12 << 6) | 36, 2), null)).toThrow('Άκυρη κίνηση'); // e2-e5
  });

  it('reads whole and partial dates', () => {
    expect([1030010, 2011 << 9, 0].map(hceDate)).toEqual(['2011.11.26', '2011.??.??', '????.??.??']);
  });
});

describe('importing a HIARCS database', () => {
  it('brings every game, marks the damaged and the deleted one, and leaves the file as it was', async () => {
    const file = hceFile('club.hce');
    const before = fs.readFileSync(file);
    await imported(file, (db, res) => {
      expect(res).toMatchObject({ phase: 'done', games: 3, errors: 1 });
      const [a, b, c] = [1, 2, 3].map((id) => db.getGame(id)!);
      expect(a.headers).toMatchObject({ White: 'Άλφα, Α.', Black: 'Beta, B.', Event: 'Club', Site: 'Local', Round: '1', Date: '2011.11.26', Result: '1/2-1/2', WhiteElo: '2200', Custom_Tag: 'kept' });
      expect(a.row).toMatchObject({ plies: 2, eco: 'C20' });
      expect(b.row.flags & GF_ERROR).toBeTruthy();
      expect(b.row.plies).toBe(2);
      expect(c.row.flags & 0x100).toBeTruthy();
      expect(c.row.plies).toBe(1);
      expect(c.headers.FEN).toBe('7k/P7/8/8/8/8/8/7K b - - 0 1');
      expect(db.getMeta('indexStale')).toBe('0');
    });
    expect(fs.readFileSync(file).equals(before)).toBe(true);
    expect(folder()).toEqual(['club.hce']);
  });

  it('leaves no extra files next to a database in WAL mode', async () => {
    const file = hceFile('wal.hce', '3', true);
    const before = folder();
    await imported(file, (_db, res) => expect(res.games).toBe(3));
    expect(folder()).toEqual(before);
  });

  it('its games merge with others, with their comments and tags', async () => {
    await imported(hceFile('merge.hce'), (db) => {
      const [other] = gameFromPgn('[Event "Other"]\n\n1. d4 d5 *');
      const pgn = writeGame(mergeStored(db, [1, db.insertGame(other)], 'Study'));
      expect(pgn).toContain('[Custom_Tag "kept"]');
      expect(pgn).toContain('Grüße ♟ second');
      expect(gameFromPgn(pgn)).toHaveLength(1);
    });
  });
});

describe('opening a .hce file from the library', () => {
  const open = (file: string) => () => Library.prototype.openFile.call({ entries: [] }, file);

  it('refuses at once what is not a HIARCS database of this version', () => {
    const fake = path.join(dir, 'text.hce');
    fs.writeFileSync(fake, 'only some text, long enough for SQLite to look at it as the header of a file, which it is not at all');
    const other = path.join(dir, 'other.hce');
    const db = new DatabaseSync(other);
    db.exec('CREATE TABLE notes (x)');
    db.close();
    expect(open(fake)).toThrow('Δεν είναι βάση HIARCS (.hce)');
    expect(open(other)).toThrow('Δεν είναι βάση HIARCS (.hce)');
    expect(open(hceFile('new.hce', '4'))).toThrow('Άγνωστη έκδοση βάσης HIARCS (4)');
  });

  it('counts games whose numbers have gaps', () => {
    const h = new HceDatabase(hceFile('gaps.hce'));
    expect([h.count, h.maxId, [...h.read(1, 1001)].length]).toEqual([3, 2001, 2]);
    h.close();
  });
});
