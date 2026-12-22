import { afterAll, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { deflateSync } from 'node:zlib';
import { decodeHceGame, HceDatabase, hceDate } from '../src/server/formats/hce.ts';
import { writeGame, writeMovetext } from '../src/core/pgn.ts';
import { gameFromPgn, mergeStored } from '../src/server/api.ts';
import { importAny } from '../src/server/db/importer.ts';
import { GameDatabase } from '../src/server/db/store.ts';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ruru-hce-test-'));
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));
const u = (n: number, bytes: number) => { const b = Buffer.alloc(bytes); b.writeUIntBE(n, 0, bytes); return b; };
const q = (s: string) => { const b = Buffer.from(s, 'utf16le').swap16(); return Buffer.concat([u(b.length, 4), b]); };
const main = Buffer.from([0x03, 0x1c, 0x0d, 0x24]); // e4 e5
const annotations = Buffer.concat([
  Buffer.from('V'), u(1, 2), u(0x00800ca2, 4), u(0, 4), u(0xffff, 2), // 1...c5
  Buffer.from('P'), u(0, 2), q('Introduction'), u(0xffff, 2),
  Buffer.from('C'), u(3, 2), q('Grüße ♟'), u(3, 2), q('second'), u(0xffff, 2),
  Buffer.from('N'), u(3, 2), u(1, 1), u(0xffff, 2),
  Buffer.from('S'), u(1, 1), q('Test annotator'), u(47, 1), q('unknown'), u(0, 1),
  Buffer.from('T'), q('CustomTag'), q('preserved'), u(0xffffffff, 4),
]);
const compressed = Buffer.concat([Buffer.from('Z'), u(annotations.length, 4), deflateSync(annotations)]);

function fixture(file: string, version = '3'): void {
  const db = new DatabaseSync(file);
  db.exec(`CREATE TABLE games (game_id INTEGER PRIMARY KEY, white INTEGER, black INTEGER, event_id INTEGER, site_id INTEGER,
    result INTEGER, round TEXT, date INTEGER, eventdate INTEGER, white_elo INTEGER, black_elo INTEGER, eco TEXT,
    length INTEGER, fen TEXT, mainline BLOB, game BLOB);
    CREATE TABLE players (player_id INTEGER PRIMARY KEY, player TEXT);
    CREATE TABLE events (event_id INTEGER PRIMARY KEY, event TEXT);
    CREATE TABLE sites (site_id INTEGER PRIMARY KEY, site TEXT);
    CREATE TABLE deleted (game_id INTEGER PRIMARY KEY);
    CREATE TABLE configuration (key INTEGER PRIMARY KEY, value TEXT);
    INSERT INTO players VALUES (1,'White'),(2,'Black'); INSERT INTO events VALUES(1,'Test');
    INSERT INTO sites VALUES(1,'Local'); INSERT INTO deleted VALUES(2001);`);
  db.prepare('INSERT INTO configuration VALUES(1,?)').run(version);
  const insert = db.prepare('INSERT INTO games VALUES (?,1,2,1,1,2,\'1\',1030010,0,2200,2300,\'B20\',2,NULL,?,?)');
  insert.run(1, main, compressed);
  insert.run(2001, main, Buffer.from('!')); // A bad row must not discard a whole batch.
  db.close();
}

describe('HIARCS HCE v3', () => {
  it('decodes compressed variations, Unicode/repeated comments, NAGs and custom tags', () => {
    const game = decodeHceGame(main, compressed);
    expect(writeMovetext(game)).toBe('{Introduction} 1. e4 e5 (1... c5 $1 {Grüße ♟ second}) *');
    expect(game.headers.Annotator).toBe('Test annotator');
    expect(game.headers.CustomTag).toBe('preserved');
    expect(game.headers.HceTag47).toBe('unknown');
    expect(writeMovetext(decodeHceGame(main, annotations))).toBe(writeMovetext(game));
  });

  it('handles every promotion kind, castling and en passant', () => {
    for (const [kind, san] of [[2, 'Q'], [3, 'N'], [6, 'R'], [7, 'B']] as const) {
      const game = decodeHceGame(u((kind << 12) | (48 << 6) | 56, 2), null, '7k/P7/8/8/8/8/8/7K w - - 0 1');
      expect(game.root.children[0].san).toContain(`a8=${san}`);
    }
    expect(decodeHceGame(u(0x1106, 2), null, '4k3/8/8/8/8/8/8/4K2R w K - 0 1').root.children[0].san).toBe('O-O');
    expect(decodeHceGame(u(0xd92b, 2), null, '7k/8/8/3pP3/8/8/8/7K w - d6 0 1').root.children[0].san).toBe('exd6');
  });

  it('rejects truncation, invalid references and unknown sections', () => {
    expect(() => decodeHceGame(Buffer.from([3]), null)).toThrow('Truncated');
    expect(() => decodeHceGame(main, Buffer.from('X'))).toThrow('Unsupported');
    expect(() => decodeHceGame(main, Buffer.concat([Buffer.from('C'), u(9, 2)]))).toThrow('reference');
    expect(() => decodeHceGame(main, Buffer.from([67, 0, 0, 0, 0, 0, 255]))).toThrow('string length');
    expect(hceDate(1030010)).toBe('2011.11.26');
    expect(hceDate(0)).toBe('????.??.??');
  });

  it('merges imported HCE annotations with another game through the 3.3 API helpers', async () => {
    const file = path.join(dir, 'merge-source.hce'); fixture(file);
    const before = fs.readFileSync(file);
    const target = path.join(dir, 'merge-target.kbdb');
    const db = new GameDatabase(target, { create: true });
    try {
      await importAny(file, db, target.slice(0, -5));
      const original = db.getGame(1);
      const [other] = gameFromPgn('[Event "Other"]\n\n1. d4 d5 *');
      const otherId = db.insertGame(other);
      const merged = mergeStored(db, [1, otherId], 'Combined HCE study');
      const pgn = writeGame(merged);
      expect(pgn).toContain('Combined HCE study');
      expect(pgn).toContain('CustomTag "preserved"');
      expect(pgn).toContain('Grüße ♟ second');
      expect(writeMovetext(merged)).toContain('1... c5 $1');
      expect(merged.root.children.map((n) => n.san)).toEqual(['e4', 'd4']);
      const [record] = gameFromPgn(pgn);
      const mergedId = db.insertGame(record);
      expect(db.getGame(mergedId)?.headers.CustomTag).toBe('preserved');
      expect(db.getGame(1)).toEqual(original);
      expect(db.count()).toBe(4);
    } finally { db.close(); }
    expect(fs.readFileSync(file)).toEqual(before);
  });

  it('imports sparse IDs, preserves deletion flags, marks bad records and never changes the source', async () => {
    const file = path.join(dir, 'source.hce'); fixture(file);
    const before = fs.readFileSync(file);
    const reader = new HceDatabase(file);
    expect(reader.count).toBe(2); expect(reader.maxId).toBe(2001);
    expect([...reader.read(1, 2)][0].headers.Result).toBe('1/2-1/2'); reader.close();
    const target = path.join(dir, 'target.kbdb');
    const db = new GameDatabase(target, { create: true });
    try {
      const result = await importAny(file, db, target.slice(0, -5));
      expect(result.phase).toBe('done'); expect(result.games).toBe(2); expect(result.errors).toBe(1);
      expect(db.count()).toBe(2);
      expect(db.getGame(1)?.headers.CustomTag).toBe('preserved');
      expect(db.getGame(2)!.row.flags & 0x100).toBeTruthy();
      expect(db.getMeta('indexStale')).toBe('0');
    } finally { db.close(); }
    expect(fs.readFileSync(file)).toEqual(before);
    expect(fs.readdirSync(dir).filter((name) => name.startsWith('source.hce'))).toEqual(['source.hce']);
    const unsupported = path.join(dir, 'new-version.hce'); fixture(unsupported, '99');
    expect(() => new HceDatabase(unsupported)).toThrow('Unsupported HCE database version');
  });
});
