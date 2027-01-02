/**
 * Human move prediction engine:
 * - Tier 1: Maia-2 (CSSLab/maia2, MIT License), one network for every rating from below 1100 to above 2000, from the pack
 *   of `maia2Pack.ts` (model and ONNX runtime), in a process of its own (`maia2-worker.ts`).
 * - Tier 2: Automatic fallback to installed Maia-1 weights (1100-1900 via Lc0), with smooth interpolation
 *   between adjacent levels and Leela policy blending above 1950 Elo.
 * - Tier 3: Leela policy prior fallback if Leela is installed without Maia weights.
 * - Tier 4: Clean empty fallback (`source: 'none'`) so callers seamlessly use Lichess Explorer / DB / Stockfish.
 */
import { fork, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { BISHOP, BLACK, FILES, KING, KNIGHT, PAWN, Position, QUEEN, ROOK, squareName } from '../core/chess.ts';
import type { AnalysisManager, HumanMove } from './analysis.ts';
import type { EngineConfig } from './library.ts';
import { APP_ROOT } from './paths.ts';
import { appLocalDir } from './rename.ts';

export type HumanMoveSource = 'maia2' | 'maia1' | 'leela-prior' | 'none';

export interface HumanPrediction {
  source: HumanMoveSource;
  elo: number;
  moves: HumanMove[];
  /** optional value estimate in [0, 1] for side to move (from Maia-2 value head) */
  winProb?: number;
}

export interface Maia2Status {
  /** the Maia-2 pack is installed */
  maia2Ready: boolean;
  /** Maia-1 (1100-1900) installed via Lc0 */
  maia1Ready: boolean;
  maia1Levels: number[];
  /** Leela installed via Lc0 */
  leelaReady: boolean;
  activeTier: HumanMoveSource;
}

/**
 * The 1,880 moves of the network, in its own order (`get_all_possible_moves` of CSSLab/maia2, as python-chess lists them):
 * for each square from a1 to h8 the queen moves and then the knight moves, both with the target going from h8 down to a1,
 * and last the promotions. Always from White's side: with Black to move the board and the moves are mirrored.
 */
function maia2Moves(): string[] {
  const out: string[] = [];
  const name = (sq: number) => FILES[sq & 7] + String((sq >> 3) + 1);
  for (let from = 0; from < 64; from++) {
    const queen: string[] = [];
    const knight: string[] = [];
    for (let to = 63; to >= 0; to--) {
      const df = Math.abs((to & 7) - (from & 7));
      const dr = Math.abs((to >> 3) - (from >> 3));
      if (from !== to && (!df || !dr || df === dr)) queen.push(name(from) + name(to));
      else if (df && dr && df + dr === 3) knight.push(name(from) + name(to));
    }
    out.push(...queen, ...knight);
  }
  for (let f = 0; f < 8; f++) {
    for (const to of [f, f - 1, f + 1]) {
      if (FILES[to]) for (const piece of 'qrbn') out.push(`${FILES[f]}7${FILES[to]}8${piece}`);
    }
  }
  return out;
}

export const MAIA2_MOVES = maia2Moves();
const MOVE_INDEX = new Map(MAIA2_MOVES.map((m, i) => [m, i]));

/** Mirror a UCI move vertically (ranks 1..8 <-> 8..1) when encoding Black-to-move for Maia-2. */
export function mirrorUciVertical(uci: string): string {
  if (uci.length < 4) return uci;
  const r1 = String(9 - Number(uci[1]));
  const r2 = String(9 - Number(uci[3]));
  return uci[0] + r1 + uci[2] + r2 + uci.slice(4);
}

/**
 * Map an Elo rating to the 11 Maia-2 skill buckets (0..10):
 * 0: <1100, 1: 1100-1199, ..., 9: 1900-1999, 10: >=2000.
 */
export function eloToMaia2Bucket(elo: number): number {
  if (elo < 1100) return 0;
  if (elo >= 2000) return 10;
  return Math.floor((elo - 1100) / 100) + 1;
}

/**
 * Encode a Position into Maia-2's [18, 8, 8] float32 input tensor (side-to-move POV, mirrored for Black).
 * Planes:
 * - 0..5: own P, N, B, R, Q, K
 * - 6..11: opponent P, N, B, R, Q, K
 * - 12: turn indicator (all 1s after mirroring to White-like perspective)
 * - 13..16: castling rights (own K, own Q, opp K, opp Q)
 * - 17: en-passant target square (if any)
 */
export function encodeMaia2Board(pos: Position): Float32Array {
  const tensor = new Float32Array(18 * 8 * 8);
  const stm = pos.turn;
  const flip = stm === BLACK;
  const piecePlane: Record<number, number> = {
    [PAWN]: 0,
    [KNIGHT]: 1,
    [BISHOP]: 2,
    [ROOK]: 3,
    [QUEEN]: 4,
    [KING]: 5,
  };

  for (let r = 0; r < 8; r++) {
    for (let f = 0; f < 8; f++) {
      const sq = (r << 4) | f;
      const p = pos.board[sq];
      if (!p) continue;
      const type = p & 7;
      const color = p >> 3;
      const basePlane = piecePlane[type];
      if (basePlane === undefined) continue;
      const plane = color === stm ? basePlane : basePlane + 6;
      const rr = flip ? 7 - r : r;
      tensor[plane * 64 + rr * 8 + f] = 1;
    }
  }

  // Plane 12: side-to-move normalized plane
  tensor.fill(1, 12 * 64, 13 * 64);

  // Castling planes (13: own K, 14: own Q, 15: opp K, 16: opp Q)
  const rights = pos.castling;
  const ownK = flip ? Boolean(rights & 4) : Boolean(rights & 1);
  const ownQ = flip ? Boolean(rights & 8) : Boolean(rights & 2);
  const oppK = flip ? Boolean(rights & 1) : Boolean(rights & 4);
  const oppQ = flip ? Boolean(rights & 2) : Boolean(rights & 8);
  if (ownK) tensor.fill(1, 13 * 64, 14 * 64);
  if (ownQ) tensor.fill(1, 14 * 64, 15 * 64);
  if (oppK) tensor.fill(1, 15 * 64, 16 * 64);
  if (oppQ) tensor.fill(1, 16 * 64, 17 * 64);

  // Plane 17: en-passant square
  if (pos.ep >= 0 && !(pos.ep & 0x88)) {
    const r = pos.ep >> 4;
    const f = pos.ep & 7;
    const rr = flip ? 7 - r : r;
    tensor[17 * 64 + rr * 8 + f] = 1;
  }

  return tensor;
}

/** Mask raw policy logits to legal moves in `pos` and apply numerically stable softmax. */
export function decodeMaia2Policy(logits: Float32Array, pos: Position): HumanMove[] {
  const legal = pos.legalMoves();
  if (!legal.length) return [];
  const flip = pos.turn === BLACK;
  const scored: Array<{ uci: string; san: string; logit: number }> = [];
  let maxLogit = -Infinity;

  for (const m of legal) {
    const uci = pos.moveToUci(m);
    const key = flip ? mirrorUciVertical(uci) : uci;
    const logit = logits[MOVE_INDEX.get(key) ?? -1] ?? -20;
    if (logit > maxLogit) maxLogit = logit;
    scored.push({ uci, san: pos.san(m), logit });
  }

  let sumExp = 0;
  const exps = scored.map((s) => {
    const e = Math.exp(Math.max(-40, s.logit - maxLogit));
    sumExp += e;
    return e;
  });

  const out: HumanMove[] = scored.map((s, i) => ({
    uci: s.uci,
    san: s.san,
    p: sumExp > 0 ? Math.round((exps[i] / sumExp) * 10000) / 10000 : Math.round((1 / scored.length) * 10000) / 10000,
  }));
  return out.sort((a, b) => b.p - a.p);
}

/**
 * The first five moves of a game: Maia-2 was trained without them (`first_n_moves: 10`) and answers nonsense there, such as
 * 2.Ke2 after 1.e4 e5. A position set up by hand also starts from move 1, but rarely with this many pieces.
 */
export const inOpening = (pos: Position): boolean => pos.fullmove <= 5 && pos.board.reduce((n, p) => n + (p ? 1 : 0), 0) >= 28;

export interface Maia2Files {
  dir: string;
  model: string;
  /** ONNX runtime (onnxruntime-web: WebAssembly, the same files on every system) */
  runtime: string;
}

/** The pack inside the app. A copy from source has none. */
export const BUNDLED_MAIA2 = path.join(APP_ROOT, 'vendor', 'maia2');

/** Where a downloaded pack goes (`KNIGHTBASE_MAIA2_DIR`: another folder, "off" = as if there were none). */
export const maia2Dir = (): string => process.env.KNIGHTBASE_MAIA2_DIR?.trim() || path.join(appLocalDir(), 'engines', 'maia2');

/** The pack in `dir`; without `dir` the one of the app, or else the downloaded one. */
export function findMaia2(dir?: string): Maia2Files | null {
  if (!dir) return (process.env.KNIGHTBASE_MAIA2_DIR?.trim() ? null : findMaia2(BUNDLED_MAIA2)) ?? findMaia2(maia2Dir());
  const files: Maia2Files = { dir, model: path.join(dir, 'maia2_rapid.onnx'), runtime: path.join(dir, 'node_modules', 'onnxruntime-web', 'dist', 'ort.node.min.js') };
  return dir !== 'off' && fs.existsSync(files.model) && fs.existsSync(files.runtime) ? files : null;
}

/** Inspect available human-move tiers (Maia-2, Maia-1 Lc0 weights, Leela prior). */
export function maia2Status(engines: EngineConfig[]): Maia2Status {
  const maia2Ready = findMaia2() !== null;
  const maia1Levels = engines
    .filter((e) => e.human)
    .map((e) => e.human!.elo)
    .sort((a, b) => a - b);
  const maia1Ready = maia1Levels.length > 0;
  const leelaReady = engines.some((e) => e.leela);
  const activeTier: HumanMoveSource = maia2Ready ? 'maia2' : maia1Ready ? 'maia1' : leelaReady ? 'leela-prior' : 'none';
  return { maia2Ready, maia1Ready, maia1Levels, leelaReady, activeTier };
}

/** Blend two probability distributions over moves with weight `alpha` on `a` and `(1 - alpha)` on `b`. */
export function blendHumanMoves(a: HumanMove[], b: HumanMove[], alpha: number): HumanMove[] {
  const wA = Math.max(0, Math.min(1, alpha));
  const wB = 1 - wA;
  const map = new Map<string, { uci: string; san: string; p: number }>();
  for (const m of a) map.set(m.uci, { uci: m.uci, san: m.san, p: m.p * wA });
  for (const m of b) {
    const prev = map.get(m.uci);
    if (prev) prev.p += m.p * wB;
    else map.set(m.uci, { uci: m.uci, san: m.san, p: m.p * wB });
  }
  const list = [...map.values()];
  const sum = list.reduce((acc, x) => acc + x.p, 0);
  return list
    .map((x) => ({
      uci: x.uci,
      san: x.san,
      p: sum > 0 ? Math.round((x.p / sum) * 10000) / 10000 : 0,
    }))
    .filter((x) => x.p > 0)
    .sort((x, y) => y.p - x.p);
}

type WorkerReply = { id: number; ok?: boolean; error?: string; policy?: Float32Array; value?: number | null };

/** Manages an idle-auto-closing Maia-2 worker + fallback orchestration. */
export class HumanMovePredictor {
  private worker: ChildProcess | null = null;
  private workerReady: Promise<void> | null = null;
  private nextId = 1;
  private waiting = new Map<number, (r: WorkerReply) => void>();
  private idleTimer: NodeJS.Timeout | null = null;
  private cache = new Map<string, HumanPrediction>();
  private configs: () => EngineConfig[];
  private analysis: AnalysisManager;

  constructor(configs: () => EngineConfig[], analysis: AnalysisManager) {
    this.configs = configs;
    this.analysis = analysis;
  }

  status(): Maia2Status {
    return maia2Status(this.configs());
  }

  close(): void {
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.idleTimer = null;
    if (this.worker) {
      try {
        this.worker.kill('SIGKILL');
      } catch {
        // already stopped
      }
      this.worker = null;
      this.workerReady = null;
    }
    for (const w of this.waiting.values()) w({ id: 0, ok: false, error: 'closed' });
    this.waiting.clear();
  }

  private async ensureWorker(files: Maia2Files): Promise<void> {
    if (this.worker && this.workerReady) return this.workerReady;
    const p = fork(fileURLToPath(new URL('./maia2-worker.ts', import.meta.url)), [], {
      serialization: 'advanced',
      execArgv: [],
      stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
      windowsHide: true,
    });
    this.worker = p;
    const onStop = () => {
      if (this.worker === p) {
        this.worker = null;
        this.workerReady = null;
      }
      for (const w of this.waiting.values()) w({ id: 0, ok: false, error: 'worker stopped' });
      this.waiting.clear();
    };
    p.on('message', (r: WorkerReply) => {
      const w = this.waiting.get(r.id);
      this.waiting.delete(r.id);
      w?.(r);
    });
    p.on('error', onStop);
    p.on('exit', onStop);

    this.workerReady = this.sendWorker({ init: { runtime: files.runtime, model: files.model } }).then((r) => {
      if (!r.ok) {
        this.close();
        throw new Error(r.error || 'Maia-2 worker failed to initialize');
      }
    });
    return this.workerReady;
  }

  private sendWorker(payload: Record<string, unknown>): Promise<WorkerReply> {
    const p = this.worker;
    if (!p) return Promise.resolve({ id: 0, ok: false, error: 'worker not running' });
    const id = this.nextId++;
    return new Promise((resolve) => {
      this.waiting.set(id, resolve);
      p.send({ id, ...payload }, (err) => {
        if (err) {
          this.waiting.delete(id);
          resolve({ id, ok: false, error: err.message });
        }
      });
    });
  }

  private bumpIdle(): void {
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.idleTimer = setTimeout(() => this.close(), 60_000);
    this.idleTimer.unref();
  }

  /**
   * What Maia-2 answers at `fen`: its moves and the expected result for the side to move (0 to 1); null when it is not
   * installed, no moves in the first moves of a game (`inOpening`).
   */
  async maia2(fen: string, playerElo: number, opponentElo: number): Promise<{ moves: HumanMove[]; winProb: number } | null> {
    const files = findMaia2();
    if (!files) return null;
    const pos = Position.fromFen(fen);
    if (inOpening(pos)) return { moves: [], winProb: 0.5 };
    await this.ensureWorker(files);
    const reply = await this.sendWorker({ infer: { board: encodeMaia2Board(pos), eloSelf: eloToMaia2Bucket(playerElo), eloOppo: eloToMaia2Bucket(opponentElo) } });
    this.bumpIdle();
    if (!reply.ok || !reply.policy) throw new Error(reply.error || 'Maia-2 gave no answer');
    return { moves: decodeMaia2Policy(reply.policy, pos), winProb: reply.value ?? 0.5 };
  }

  /**
   * Predict human move probabilities at `fen` for `(playerElo, opponentElo)`.
   * Automatically picks Maia-2 -> Maia-1 (interpolated / blended) -> Leela prior -> none.
   */
  async predict(
    fen: string,
    playerElo: number,
    opponentElo: number = playerElo,
    opts: { signal?: AbortSignal } = {},
  ): Promise<HumanPrediction> {
    if (opts.signal?.aborted) {
      const err = new Error('Aborted');
      err.name = 'AbortError';
      throw err;
    }
    const clamped = Math.max(600, Math.min(2800, Math.round(playerElo)));
    const clampedOpp = Math.max(600, Math.min(2800, Math.round(opponentElo)));
    const cacheKey = `${fen.split(/\s+/).slice(0, 4).join(' ')}|${clamped}|${clampedOpp}`;
    const cached = this.cache.get(cacheKey);
    if (cached) return cached;

    const engines = this.configs();

    // Tier 1: Maia-2
    try {
      const res = await this.maia2(fen, clamped, clampedOpp);
      if (res?.moves.length) {
        const out: HumanPrediction = { source: 'maia2', elo: clamped, ...res };
        this.remember(cacheKey, out);
        return out;
      }
    } catch {
      // Fall through cleanly to Maia-1 / Leela
    }

    // Tier 2: Maia-1 (1100-1900 via Lc0), with interpolation & high-Elo Leela blend
    const maias = engines.filter((e) => e.human).sort((a, b) => a.human!.elo - b.human!.elo);
    const leela = engines.find((e) => e.leela) ?? null;

    if (maias.length) {
      let lower = maias[0];
      let upper = maias[maias.length - 1];
      for (const m of maias) {
        if (m.human!.elo <= clamped) lower = m;
        if (m.human!.elo >= clamped && upper.human!.elo >= m.human!.elo) upper = m;
      }
      if (clamped <= maias[0].human!.elo) upper = lower;
      if (clamped >= maias[maias.length - 1].human!.elo) lower = upper;

      try {
        let moves: HumanMove[];
        if (lower.id === upper.id || Math.abs(clamped - lower.human!.elo) <= 20) {
          const res = await this.analysis.humanMoves(lower.id, fen);
          moves = res.moves;
        } else if (Math.abs(upper.human!.elo - clamped) <= 20) {
          const res = await this.analysis.humanMoves(upper.id, fen);
          moves = res.moves;
        } else {
          const rLo = await this.analysis.humanMoves(lower.id, fen);
          if (opts.signal?.aborted) throw Object.assign(new Error('Aborted'), { name: 'AbortError' });
          const rHi = await this.analysis.humanMoves(upper.id, fen);
          const t = (clamped - lower.human!.elo) / Math.max(1, upper.human!.elo - lower.human!.elo);
          moves = blendHumanMoves(rLo.moves, rHi.moves, 1 - t);
        }

        // Above 1950 Elo, smoothly blend Maia-1900 with Leela's policy prior for master-realistic predictions
        if (clamped > 1950 && leela && moves.length) {
          if (opts.signal?.aborted) throw Object.assign(new Error('Aborted'), { name: 'AbortError' });
          const leelaPrior = await this.analysis.humanMoves(leela.id, fen);
          if (leelaPrior.moves.length) {
            const leelaWeight = Math.min(0.75, (clamped - 1900) / 700);
            moves = blendHumanMoves(moves, leelaPrior.moves, 1 - leelaWeight);
          }
        }

        const out: HumanPrediction = { source: 'maia1', elo: clamped, moves };
        this.remember(cacheKey, out);
        return out;
      } catch (err) {
        if ((err as Error)?.name === 'AbortError') throw err;
        // Fall through to Leela prior or none
      }
    }

    // Tier 3: Leela policy prior alone
    if (leela) {
      try {
        const res = await this.analysis.humanMoves(leela.id, fen);
        const out: HumanPrediction = { source: 'leela-prior', elo: clamped, moves: res.moves };
        this.remember(cacheKey, out);
        return out;
      } catch {
        // Fall through to none
      }
    }

    return { source: 'none', elo: clamped, moves: [] };
  }

  private remember(key: string, val: HumanPrediction): void {
    if (this.cache.size >= 1500) {
      const oldest = this.cache.keys().next().value;
      if (oldest !== undefined) this.cache.delete(oldest);
    }
    this.cache.set(key, val);
  }
}

/** Format a square index (0x88) helper re-exported for diagnostics. */
export { squareName };
