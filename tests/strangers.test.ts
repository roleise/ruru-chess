/** Files, links and names that somebody else wrote, some of them on purpose to do harm. */
import { afterAll, describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { crc32 } from 'node:zlib';
import { Position } from '../src/core/chess.ts';
import { decodeGame, encodeGame, encodeMovetext } from '../src/core/codec.ts';
import type { Game } from '../src/core/game.ts';
import { MAX_LINE_PLIES, MAX_VARIATION_DEPTH, parseGame, writeGame } from '../src/core/pgn.ts';
import type { Friend, TeamRow } from '../src/core/social.ts';
import { linkAllowed } from '../src/server/about.ts';
import { importArchive, sevenZipPath } from '../src/server/db/importer.ts';
import { GameDatabase } from '../src/server/db/store.ts';
import { findInvited } from '../src/web/share/invited.ts';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'knightbase-test-'));
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

describe('a game made to bring the program down', () => {
  /** Side lines inside side lines: every move has another one in brackets, and that one goes on in the same way. */
  const nested = (depth: number) => {
    const moves = [['Nf3', 'Nc3'], ['Nf6', 'Nc6'], ['a3', 'Nb1'], ['a6', 'Nb8']];
    let text = '';
    for (let i = 0; i < depth; i++) {
      const [main, other] = i < 4 || i % 4 < 2 ? moves[i % 4] : i % 4 === 2 ? ['Rb1', 'Nb1'] : ['Rb8', 'Nb8'];
      text += `${main} (${other} `;
    }
    return `${text}${')'.repeat(depth)} *`;
  };
  const depthOf = (game: Game) => {
    let deepest = 0;
    const todo = [{ node: game.root, depth: 0 }];
    while (todo.length) {
      const { node, depth } = todo.pop()!;
      deepest = Math.max(deepest, depth);
      node.children.forEach((c, i) => todo.push({ node: c, depth: depth + (i ? 1 : 0) }));
    }
    return deepest;
  };

  it('leaves out the side lines that are too deep, and keeps the rest', () => {
    const small = parseGame(nested(20));
    expect([small.error, depthOf(small.game)]).toEqual([null, 20]);
    const { game, error } = parseGame(nested(20_000));
    expect([error, depthOf(game)]).toEqual([null, MAX_VARIATION_DEPTH]);
    // it can be written, kept in a database and copied
    const enc = encodeGame(game);
    const text = writeGame(game);
    expect(writeGame(decodeGame(enc.tokens, enc.comments))).toBe(text);
    expect(writeGame(game.clone())).toBe(text);
    // the fast way of the import leaves out the same
    const body = nested(20_000);
    const fast = encodeMovetext(body, 0, body.length, null, Position.start(), null);
    expect(depthOf(decodeGame(fast.tokens, fast.comments))).toBe(MAX_VARIATION_DEPTH);
  });

  it('stops a line where the longest possible game would be over', () => {
    const { game, error } = parseGame(`${'Nf3 Nf6 Ng1 Ng8 '.repeat(10_000)} *`);
    expect(game.plyCount()).toBe(MAX_LINE_PLIES);
    expect(error).toContain('Nf3');
    expect(game.some((n) => n.ply === MAX_LINE_PLIES)).toBe(true);
    expect(game.allNodes()).toHaveLength(MAX_LINE_PLIES + 1);
  });
});

describe('archives', () => {
  /** A .zip with these names, as they are. */
  const zip = (files: Array<[name: string, text: string]>) => {
    const parts: Buffer[] = [];
    const list: Buffer[] = [];
    let at = 0;
    for (const [name, text] of files) {
      const n = Buffer.from(name);
      const d = Buffer.from(text);
      const h = Buffer.alloc(30);
      h.writeUInt32LE(0x04034b50, 0);
      h.writeUInt16LE(20, 4);
      h.writeUInt16LE(0x800, 6);
      h.writeUInt32LE(crc32(d), 14);
      h.writeUInt32LE(d.length, 18);
      h.writeUInt32LE(d.length, 22);
      h.writeUInt16LE(n.length, 26);
      const c = Buffer.alloc(46);
      c.writeUInt32LE(0x02014b50, 0);
      c.writeUInt16LE(20, 4);
      h.copy(c, 6, 4, 30);
      c.writeUInt32LE(at, 42);
      parts.push(h, n, d);
      list.push(c, n);
      at += h.length + n.length + d.length;
    }
    const end = Buffer.alloc(22);
    end.writeUInt32LE(0x06054b50, 0);
    end.writeUInt16LE(files.length, 8);
    end.writeUInt16LE(files.length, 10);
    end.writeUInt32LE(Buffer.concat(list).length, 12);
    end.writeUInt32LE(at, 16);
    return Buffer.concat([...parts, ...list, end]);
  };
  const pgn = (white: string) => `[White "${white}"]\n[Black "B"]\n[Result "*"]\n\n1. e4 e5 *\n`;
  let k = 0;
  const whites = async (...names: string[]) => {
    const file = path.join(dir, `a${++k}.zip`);
    const base = path.join(dir, `a${k}.kbdb`);
    fs.writeFileSync(file, zip(names.map((n, i) => [n, pgn(`W${i}`) + pgn(`X${i}`)])));
    const db = new GameDatabase(base, { create: true });
    try {
      await importArchive(file, db, base);
      return [...Array(db.count())].map((_, i) => db.getGame(i + 1)!.headers.White).sort();
    } finally {
      db.close();
    }
  };

  it('reads the games of every file in them', async () => {
    expect(await whites('one.pgn', 'two.pgn', 'more/three.pgn')).toEqual(['W0', 'W1', 'W2', 'X0', 'X1', 'X2']);
  });

  it('reads files with names in any alphabet', async () => {
    expect(await whites('Παρτίδες.pgn')).toEqual(['W0', 'X0']);
    expect(await whites('партии/棋.pgn', 'naïve.pgn')).toEqual(['W0', 'W1', 'X0', 'X1']);
  });

  it('never reads a name as an order to 7-Zip', async () => {
    const evil = path.join(dir, 'evil');
    expect(await whites(`-o${evil}.pgn`, '-so.pgn', '@list.pgn', '--.pgn', '-r.pgn')).toEqual(['W0', 'W1', 'W2', 'W3', 'W4', 'X0', 'X1', 'X2', 'X3', 'X4']);
    expect(fs.readdirSync(dir).filter((f) => f.startsWith('evil'))).toEqual([]);
  });

  it('goes by what a file is, and opens only the kinds that Ruru knows', async () => {
    const game = path.join(dir, 'game.pgn');
    fs.writeFileSync(game, pgn('W0'));
    const open = async (kind: string) => {
      const file = path.join(dir, `really-${kind}.zip`);
      const base = path.join(dir, `really-${kind}.kbdb`);
      expect(spawnSync(sevenZipPath(), ['a', `-t${kind}`, file, game], { windowsHide: true }).status).toBe(0);
      const db = new GameDatabase(base, { create: true });
      try {
        return (await importArchive(file, db, base)).games;
      } finally {
        db.close();
      }
    };
    expect(await open('7z')).toBe(1);
    await expect(open('tar')).rejects.toThrow('7-Zip');
  });
});

describe('links', () => {
  it('opens the pages of friends on Lichess and Chess.com, and nothing else', () => {
    for (const url of [
      'https://lichess.org/@/some_name',
      'https://www.chess.com/member/some-name',
      'https://www.chess.com/game/live/123456789',
      'https://www.chess.com/game/daily/123456789',
    ])
      expect([url, linkAllowed(url)]).toEqual([url, true]);
    for (const url of [
      'https://lichess.org.evil.example/@/x',
      'https://evil.example/https://lichess.org/@/x',
      'https://lichess.org/@/../account/close',
      'https://lichess.org/@/x?next=https://evil.example',
      'https://lichess.org/login',
      'https://www.chess.com/login',
      'http://www.chess.com/member/x',
      'https://www.chess.com/member/x\nfile:///c:/windows',
      'file:///c:/windows/system32/calc.exe',
      'javascript:alert(1)',
      '',
    ])
      expect([url, linkAllowed(url)]).toEqual([url, false]);
  });
});

describe('who the Assistant wants to invite', () => {
  const friend = (name: string, tag: string, state = 'friend') => ({ id: `${name}-${tag}`, name, tag, state }) as Friend;
  const team = (name: string, state = 'member') => ({ id: `t-${name}`, name, state }) as TeamRow;

  it('finds the friends and the teams, with their full names for the user', () => {
    const r = findInvited(['νίκος', 'Club', 'Ann', 'Nobody'], [friend('Joanna', '1111'), friend('Anna', '2222'), friend('Ann', '3333'), friend('Νικος Π', '4444')], [team('Chess Club')]);
    expect(r.found.map((x) => x.name)).toEqual(['Νικος Π#4444', 'Chess Club', 'Ann#3333']);
    expect(r.unknown).toEqual(['Nobody']);
  });

  it('never takes an empty name, a request that is still open or a team that only invited the user', () => {
    const r = findInvited(['', ' ', 'Ann', 'Club'], [friend('Ann', '1111', 'in')], [team('Club', 'invited')]);
    expect(r.found).toEqual([]);
    expect(r.unknown).toEqual(['', ' ', 'Ann', 'Club']);
  });

  it('asks once for a friend who was named twice', () => {
    expect(findInvited(['Ann', 'ann'], [friend('Ann', '1111')], []).found).toHaveLength(1);
  });
});
