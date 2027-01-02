import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import { Position, START_FEN } from '../src/core/chess.ts';
import type { AnalysisManager } from '../src/server/analysis.ts';
import { Router } from '../src/server/http.ts';
import { BUNDLED_MAIA2, HumanMovePredictor, MAIA2_MOVES, decodeMaia2Policy, findMaia2, inOpening, maia2Dir, maia2Status } from '../src/server/maia2.ts';
import { registerMaia2, type Maia2PackStatus } from '../src/server/maia2Pack.ts';

/** answers of the official code (maia2/inference.py with the rapid checkpoint) in 12 positions */
interface Official {
  fen: string;
  self: number;
  oppo: number;
  /** its three most likely moves */
  top: Record<string, number>;
  legal: number;
  /** expected result of White */
  win: number;
}
const official = JSON.parse(fs.readFileSync(new URL('./fixtures/maia2-official.json', import.meta.url), 'utf8')) as Official[];
const human = new HumanMovePredictor(() => [], {} as AnalysisManager);
afterAll(() => human.close());

describe('Maia-2', () => {
  it('lists the 1880 moves in the order of the network', () => {
    // hash of get_all_possible_moves() of CSSLab/maia2: any other order gives a random move
    expect(MAIA2_MOVES).toHaveLength(1880);
    expect(crypto.createHash('sha256').update(MAIA2_MOVES.join(' ')).digest('hex')).toBe('7b9fa7388765eb6999fb0f9507d8a881aae27adea7ed6e62f2add3e749950147');
  });

  it('reads the move of Black mirrored', () => {
    const logits = new Float32Array(1880).fill(-5);
    logits[MAIA2_MOVES.indexOf('e2e4')] = 5;
    expect(decodeMaia2Policy(logits, Position.fromFen('rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1'))[0]).toMatchObject({ uci: 'e7e5', san: 'e5' });
  });

  it('is not asked in the first five moves, which it never saw', () => {
    expect(inOpening(Position.fromFen(START_FEN))).toBe(true);
    expect(inOpening(Position.fromFen('r1bqk2r/pppp1ppp/2n2n2/2b1p3/2B1P3/2PP1N2/PP3PPP/RNBQ1RK1 b kq - 0 5'))).toBe(true);
    expect(inOpening(Position.fromFen('r1bqk2r/pppp1ppp/2n2n2/2b1p3/2B1P3/2PP1N2/PP3PPP/RNBQ1RK1 b kq - 0 6'))).toBe(false);
    // an endgame from a diagram also starts from move 1
    expect(inOpening(Position.fromFen('8/2k5/3p4/p2P1p2/P2P1P2/8/3K4/8 w - - 0 1'))).toBe(false);
  });

  // with the pack on this computer only
  it.skipIf(!findMaia2())('answers like the official code', async () => {
    let asked = 0;
    for (const c of official) {
      if (inOpening(Position.fromFen(c.fen))) continue;
      const r = await human.maia2(c.fen, c.self, c.oppo);
      asked++;
      expect(r!.moves).toHaveLength(c.legal);
      for (const [uci, p] of Object.entries(c.top)) expect(Math.abs(r!.moves.find((m) => m.uci === uci)!.p - p)).toBeLessThan(0.002);
      expect(Math.abs((c.fen.split(' ')[1] === 'w' ? r!.winProb : 1 - r!.winProb) - c.win)).toBeLessThan(0.002);
    }
    expect(asked).toBe(15);
  }, 30_000);
});

describe('"Human play" pack', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ruru-maia2-'));
  afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));
  afterEach(() => vi.unstubAllEnvs());

  it('is not installed: no moves, and the predictions come from the other sources', async () => {
    vi.stubEnv('KNIGHTBASE_MAIA2_DIR', 'off');
    expect(findMaia2()).toBeNull();
    expect(maia2Status([])).toMatchObject({ maia2Ready: false, activeTier: 'none' });
    expect(await human.maia2(START_FEN, 1500, 1500)).toBeNull();
    expect((await human.predict(START_FEN, 1500)).source).toBe('none');
  });

  it('is inside every package of the app, and is found there before a downloaded one', () => {
    for (const f of ['make-release.mjs', 'make-release-linux.mjs', 'make-release-mac.mjs']) {
      expect(fs.readFileSync(path.join('scripts', f), 'utf8'), f).toMatch(/await bundleMaia2\(path\.join\(\w+, 'vendor', 'maia2'\), root\)/);
    }
    expect(BUNDLED_MAIA2).toBe(path.resolve('vendor', 'maia2'));
    const there = (...dirs: string[]) => vi.spyOn(fs, 'existsSync').mockImplementation((f) => dirs.some((d) => String(f).startsWith(d)));
    const downloaded = path.join(tmp, 'downloaded');
    try {
      vi.stubEnv('KNIGHTBASE_MAIA2_DIR', '');
      there(BUNDLED_MAIA2, maia2Dir());
      expect(findMaia2()?.dir).toBe(BUNDLED_MAIA2);
      there(maia2Dir());
      expect(findMaia2()?.dir).toBe(maia2Dir());
      // a folder given from outside goes before both
      vi.stubEnv('KNIGHTBASE_MAIA2_DIR', downloaded);
      there(BUNDLED_MAIA2, downloaded);
      expect(findMaia2()?.dir).toBe(downloaded);
    } finally {
      vi.restoreAllMocks();
    }
  });

  it('refuses a file that is not the right one, and leaves nothing behind', async () => {
    const dir = path.join(tmp, 'engines', 'maia2');
    vi.stubEnv('KNIGHTBASE_MAIA2_DIR', dir);
    const files = http.createServer((_q, res) => res.end('something else'));
    await new Promise<void>((r) => files.listen(0, '127.0.0.1', r));
    const r = new Router();
    const seen: Maia2PackStatus[] = [];
    r.broadcast = (_t: string, s: unknown) => void seen.push(structuredClone(s as Maia2PackStatus));
    registerMaia2(r, human, { url: `http://127.0.0.1:${(files.address() as AddressInfo).port}/pack.zip`, bytes: 14, sha256: '0'.repeat(64) });
    const server = http.createServer((q, res) => void r.handle(q, res));
    await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const get = async () => (await (await fetch(`${base}/api/maia2`)).json()) as Maia2PackStatus;
    expect(await get()).toEqual({ installed: false, bundled: false, bytes: 14, state: null });
    await fetch(`${base}/api/maia2/install`, { method: 'POST' });
    await vi.waitFor(async () => expect((await get()).state?.status).toBe('error'), { timeout: 5000 });
    expect((await get()).state?.error).toContain('SHA-256');
    expect((await get()).installed).toBe(false);
    expect(fs.existsSync(dir)).toBe(false);
    expect(fs.readdirSync(path.join(tmp, 'engines', '_downloads'))).toEqual([]);
    expect(seen.at(-1)?.state?.status).toBe('error');
    server.close();
    files.close();
  });
});
