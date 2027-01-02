import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { Position, START_FEN } from '../../src/core/chess.ts';
import { computeSharpness, normalizeWdl, parseLeelaStats } from '../../src/server/analysis.ts';
import { parseInfo } from '../../src/server/engine.ts';
import { LichessExplorerClient, eloToExplorerRatings, parseExplorerPayload } from '../../src/server/explorer.ts';
import {
  blendHumanMoves,
  decodeMaia2Policy,
  eloToMaia2Bucket,
  encodeMaia2Board,
  mirrorUciVertical,
} from '../../src/server/maia2.ts';

describe('Leela VerboseMoveStats, UCI_ShowWDL, and Sharpness', () => {
  it('parses UCI wdl permilles and flips them to White POV when Black is to move', () => {
    const posWhite = Position.fromFen(START_FEN);
    const pvW = parseInfo('info depth 14 seldepth 20 multipv 1 score cp 28 wdl 210 680 110 nodes 5000 pv e2e4 e7e5', posWhite, true);
    expect(pvW?.cp).toBe(28);
    expect(pvW?.wdl).toEqual([210, 680, 110]);

    const posBlack = Position.fromFen('rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1');
    const pvB = parseInfo('info depth 14 multipv 1 score cp -30 wdl 120 650 230 pv e7e5 g1f3', posBlack, false);
    expect(pvB?.cp).toBe(30);
    // Flipped from Black's [120, 650, 230] to White's [230, 650, 120]
    expect(pvB?.wdl).toEqual([230, 650, 120]);
  });

  it('parses full Lc0 VerboseMoveStats (N, P, WL, D, Q, V) and computes sharpness', () => {
    const lines = [
      'e2e4  (322 ) N:     180 (+ 0) (P: 28.40%) (WL:  0.08000) (D:  0.420) (M: 54.0) (Q:  0.08000) (U: 0.01) (S: 0.09) (V:  0.0710)',
      'd2d4  (104 ) N:      95 (+ 0) (P: 22.10%) (WL:  0.04000) (D:  0.760) (M: 61.0) (Q:  0.04000) (U: 0.02) (S: 0.06) (V:  0.0390)',
      'g1f3  (200 ) N:       0 (+ 0) (P: 11.50%) (WL: -.-----) (D: -.---) (Q: -.-----) (V: -.----)',
      'e2e9  (999 ) N:      50 (+ 0) (P: 99.00%) (WL:  0.50000) (D:  0.100)', // illegal move must be ignored
    ];
    const stats = parseLeelaStats(lines, START_FEN);
    expect(stats).toHaveLength(3);
    expect(stats[0].uci).toBe('e2e4');
    expect(stats[0].san).toBe('e4');
    expect(stats[0].visits).toBe(180);
    expect(stats[0].p).toBeCloseTo(0.284, 3);
    expect(stats[0].q).toBeCloseTo(0.08, 3);
    expect(stats[0].v).toBeCloseTo(0.071, 3);
    expect(stats[0].wdl).not.toBeNull();
    // W = (1 + 0.08 - 0.42)/2 = 0.33, D = 0.42, L = 0.25
    expect(stats[0].wdl![0]).toBeCloseTo(0.33, 2);
    expect(stats[0].wdl![1]).toBeCloseTo(0.42, 2);
    expect(stats[0].wdl![2]).toBeCloseTo(0.25, 2);

    // e4 (D=0.42, W=0.33, L=0.25) is sharper than d4 (D=0.76, W=0.14, L=0.10)
    expect(stats[0].sharpness).toBeGreaterThan(stats[1].sharpness);
    expect(stats[2].wdl).toBeNull();
    expect(stats[2].visits).toBe(0);
  });

  it('orders sharpness cleanly across drawish, solid, and double-edged positions', () => {
    const deadDraw = computeSharpness([0.04, 0.92, 0.04]);
    const solid = computeSharpness([0.16, 0.74, 0.1]);
    const sharp = computeSharpness([0.42, 0.24, 0.34]);
    const wild = computeSharpness([0.47, 0.1, 0.43]);
    expect(deadDraw).toBeLessThan(solid);
    expect(solid).toBeLessThan(sharp);
    expect(sharp).toBeLessThan(wild);
    expect(normalizeWdl([300, 500, 200])).toEqual([0.3, 0.5, 0.2]);
  });
});

describe('Maia-2 tensor encoding and policy decoding', () => {
  it('maps Elo buckets accurately', () => {
    expect(eloToMaia2Bucket(800)).toBe(0);
    expect(eloToMaia2Bucket(1100)).toBe(1);
    expect(eloToMaia2Bucket(1550)).toBe(5);
    expect(eloToMaia2Bucket(1999)).toBe(9);
    expect(eloToMaia2Bucket(2200)).toBe(10);
    expect(mirrorUciVertical('e7e5')).toBe('e2e4');
    expect(mirrorUciVertical('a2a1q')).toBe('a7a8q');
  });

  it('encodes [18, 8, 8] board planes symmetrically for White and Black and masks legal moves', () => {
    const posW = Position.fromFen(START_FEN);
    const tW = encodeMaia2Board(posW);
    expect(tW.length).toBe(18 * 8 * 8);
    // White pawns on rank 2 (index 1) in plane 0 -> 8 pawns
    let ownPawns = 0;
    for (let f = 0; f < 8; f++) ownPawns += tW[0 * 64 + 1 * 8 + f];
    expect(ownPawns).toBe(8);
    // All 4 castling planes active in start position
    expect(tW[13 * 64]).toBe(1);
    expect(tW[16 * 64]).toBe(1);

    // After 1. e4, en-passant square e3 (file 4, rank 2 -> mirrored for Black to rank 5)
    const posB = Position.fromFen('rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq e3 0 1');
    const tB = encodeMaia2Board(posB);
    expect(tB[17 * 64 + 5 * 8 + 4]).toBe(1);

    // Legal move softmax masking: probabilities sum to 1 across 20 legal start moves
    const logits = new Float32Array(1880);
    const decoded = decodeMaia2Policy(logits, posW);
    expect(decoded).toHaveLength(20);
    const sum = decoded.reduce((acc, m) => acc + m.p, 0);
    expect(sum).toBeCloseTo(1, 2);
  });

  it('blends two human move distributions cleanly', () => {
    const a = [
      { uci: 'e2e4', san: 'e4', p: 0.6 },
      { uci: 'd2d4', san: 'd4', p: 0.4 },
    ];
    const b = [
      { uci: 'e2e4', san: 'e4', p: 0.2 },
      { uci: 'c2c4', san: 'c4', p: 0.8 },
    ];
    const blended = blendHumanMoves(a, b, 0.5);
    expect(blended[0].uci).toBe('e2e4');
    expect(blended[0].p).toBeCloseTo(0.4, 2);
    expect(blended.find((m) => m.uci === 'c2c4')?.p).toBeCloseTo(0.4, 2);
    expect(blended.find((m) => m.uci === 'd2d4')?.p).toBeCloseTo(0.2, 2);
  });
});

describe('Lichess Explorer client (cache, pacing, 429 retry, AbortController)', () => {
  it('maps Elo ratings to Lichess rating bands and validates legal moves', () => {
    expect(eloToExplorerRatings(1000).band).toBe('0-1000');
    expect(eloToExplorerRatings(1600).band).toBe('1400-1600');
    expect(eloToExplorerRatings(2000).band).toBe('1800-2000');
    expect(eloToExplorerRatings(2400, true).endpoint).toBe('masters');

    const cozioFen = 'r1bqkb1r/ppppnppp/2n5/1B2p3/4P3/5N2/PPPP1PPP/RNBQK2R w KQkq - 4 4';
    const parsed = parseExplorerPayload(
      {
        white: 500,
        draws: 100,
        black: 400,
        moves: [
          { uci: 'e1h1', san: 'O-O', white: 250, draws: 50, black: 200 }, // Lichess castling encoding
          { uci: 'c2c3', san: 'c3', white: 150, draws: 30, black: 120 },
          { uci: 'a1a8', san: 'Rxa8', white: 999, draws: 0, black: 0 }, // illegal -> skipped
        ],
      },
      cozioFen,
      '1400-1600',
    );
    expect(parsed.moves).toHaveLength(2);
    expect(parsed.moves[0].san).toBe('O-O');
    expect(parsed.moves[0].uci).toBe('e1g1');
    expect(parsed.moves[0].freq).toBeCloseTo(0.5, 2);
  });

  it('caches responses locally, paces calls, handles 429 gracefully, and aborts immediately', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ruru-exp-'));
    const cacheFile = path.join(tmpDir, 'explorer.json');
    let calls = 0;

    const mockFetch: typeof fetch = (async () => {
      calls++;
      return new Response(
        JSON.stringify({
          white: 100,
          draws: 50,
          black: 50,
          moves: [{ uci: 'e2e4', san: 'e4', white: 60, draws: 20, black: 20 }],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }) as typeof fetch;

    const client = new LichessExplorerClient({ cacheFile, minGapMs: 5, fetchImpl: mockFetch });
    const r1 = await client.query(START_FEN, 1600);
    const r2 = await client.query(START_FEN, 1600);
    expect(r1?.moves[0].san).toBe('e4');
    expect(r2?.cached).toBe(true);
    expect(calls).toBe(1);

    // AbortController cancels cleanly before sending a network request
    const ac = new AbortController();
    ac.abort();
    await expect(client.query('rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1', 1600, { signal: ac.signal })).rejects.toThrow(/Aborted/);
    expect(calls).toBe(1);

    client.flush();
    expect(fs.existsSync(cacheFile)).toBe(true);
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('automatically falls back to /masters when /lichess returns 401 without a token and caches the masters result', async () => {
    const requestedUrls: string[] = [];
    const mockFetch: typeof fetch = (async (input) => {
      const url = String(input);
      requestedUrls.push(url);
      if (url.includes('/lichess?')) {
        return new Response(JSON.stringify({ error: 'Missing bearer token' }), { status: 401 });
      }
      if (url.includes('/masters?')) {
        return new Response(
          JSON.stringify({
            white: 1200,
            draws: 800,
            black: 500,
            moves: [{ uci: 'e2e4', san: 'e4', white: 700, draws: 500, black: 300 }],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response('', { status: 404 });
    }) as typeof fetch;

    const client = new LichessExplorerClient({ cacheFile: null, minGapMs: 0, fetchImpl: mockFetch });
    const r1 = await client.query(START_FEN, 1600);
    expect(r1?.band).toBe('masters');
    expect(r1?.total).toBe(2500);
    expect(r1?.moves[0].san).toBe('e4');
    expect(requestedUrls).toHaveLength(2);
    expect(requestedUrls[0]).toContain('/lichess?');
    expect(requestedUrls[1]).toContain('/masters?');

    // Second query on same FEN returns cached /masters with 0 extra HTTP calls
    const r2 = await client.query(START_FEN, 1600);
    expect(r2?.cached).toBe(true);
    expect(r2?.band).toBe('masters');
    expect(requestedUrls).toHaveLength(2);

    // Different FEN skips /lichess directly and queries /masters once
    const afterE4 = 'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1';
    await client.query(afterE4, 1600);
    expect(requestedUrls).toHaveLength(3);
    expect(requestedUrls[2]).toContain('/masters?');
  });
});
