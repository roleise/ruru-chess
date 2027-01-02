/**
 * Server orchestration for the 6-Signal Repertoire Builder, GM Specialist Finder, and Leela strategic analysis.
 * Wires local SQLite reference databases, Lichess Explorer (cached + paced + abortable),
 * Maia-2 / Maia-1 fallback, Leela VerboseMoveStats + WDL + Sharpness, and Stockfish MultiPV Safety Gate.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import { BLACK, Position, START_FEN, WHITE } from '../core/chess.ts';
import { replayMainline, tokenToMove } from '../core/codec.ts';
import {
  buildRepertoire,
  computeSpecialists,
  searchOpeningsTsv,
  type GmSpecialist,
  type RepertoireBuildResult,
  type RepertoireDepthMode,
  type RepertoireProgress,
  type RepertoireSide,
  type RepertoireSignals,
  type RepertoireStyle,
  type SignalDbTree,
  type SignalStockfish,
  type SpecialistGameInput,
} from '../core/repertoire/index.ts';
import type { AnalysisManager } from './analysis.ts';
import { GF_DELETED, type GameDatabase } from './db/store.ts';
import { PositionIndex } from './db/posindex.ts';
import { UciEngine, type AnalysisUpdate } from './engine.ts';
import { LichessExplorerClient } from './explorer.ts';
import type { Router } from './http.ts';
import { HttpError, type EngineConfig, type Library } from './library.ts';
import { TOBY_ID } from '../core/toby.ts';
import { HumanMovePredictor } from './maia2.ts';
import { RESULT_TEXT } from './text.ts';
import { lichessToken } from './watch.ts';

const OPENINGS_TSV = new URL('../data/openings.tsv', import.meta.url);

let cachedOpeningsTsv: string | null = null;
function openingsTsv(): string {
  if (cachedOpeningsTsv === null) cachedOpeningsTsv = fs.readFileSync(OPENINGS_TSV, 'utf8');
  return cachedOpeningsTsv;
}

/** Find a non-Leela / non-Maia alpha-beta analysis engine (Stockfish preferred). */
export function findStockfishEngine(engines: EngineConfig[], defaultId?: string | null): EngineConfig | null {
  const candidates = engines.filter((e) => !e.leela && !e.human && e.id !== TOBY_ID);
  if (!candidates.length) return null;
  if (defaultId) {
    const def = candidates.find((e) => e.id === defaultId);
    if (def) return def;
  }
  return candidates.find((e) => /stockfish/i.test(e.name)) ?? candidates[0];
}

/** Find the Leela engine in settings (if installed). */
export function findLeelaEngine(engines: EngineConfig[]): EngineConfig | null {
  return engines.find((e) => e.leela) ?? null;
}

/**
 * Extract the target side's move at (or immediately after) `targetPos` in a stored game.
 * If it is already `side`'s turn at `targetPos`, returns the move played at `targetPos`.
 * If it is the opponent's turn at `targetPos` (e.g. after 3...Nge7 for Black), returns `side`'s reply 1 ply later.
 */
function specialistMoveAtPosition(
  gdb: GameDatabase,
  gameId: number,
  targetPos: Position,
  side: RepertoireSide,
): { uci: string; san: string } | null {
  const md = gdb.moveData(gameId);
  if (!md) return null;
  const wantColor = side === 'white' ? WHITE : BLACK;
  const p = new Position();
  let matchedPly = -1;
  let result: { uci: string; san: string } | null = null;
  replayMainline(md.tokens, p, md.fen, (pp, ply, nx) => {
    if (matchedPly < 0) {
      if (pp.hashHi === targetPos.hashHi && pp.hashLo === targetPos.hashLo) {
        if (pp.turn === wantColor) {
          if (nx >= 0 && nx !== 0xffff) {
            const mv = tokenToMove(pp, nx);
            if (mv) result = { uci: pp.moveToUci(mv), san: pp.san(mv) };
          }
          return true;
        }
        matchedPly = ply;
      }
      return false;
    }
    if (ply === matchedPly + 1) {
      if (nx >= 0 && nx !== 0xffff) {
        const mv = tokenToMove(pp, nx);
        if (mv) result = { uci: pp.moveToUci(mv), san: pp.san(mv) };
      }
      return true;
    }
    return false;
  });
  return result;
}

interface SqlSpecialistRow {
  id: number;
  wid: number;
  bid: number;
  white: string;
  black: string;
  welo: number;
  belo: number;
  result: number;
  date: number;
  event: string;
}

/** Fast SQLite lookup of GM Specialists in a local reference database at `fen`. */
export function findDbSpecialists(
  gdb: GameDatabase,
  index: PositionIndex | null,
  fen: string,
  side: RepertoireSide,
  opts: { minElo?: number; minGames?: number; limit?: number } = {},
): { totalGames: number; specialists: GmSpecialist[] } {
  const targetPos = Position.fromFen(fen);
  let ids: number[] = [];
  let totalGames = 0;

  if (index) {
    const res = index.gameIds(targetPos.hashHi, targetPos.hashLo, 50_000);
    ids = Array.from(res.ids);
    totalGames = res.total;
  } else {
    // Fallback for small unindexed databases: scan up to 2,000 games
    const p = new Position();
    let scanned = 0;
    for (const g of gdb.iterateMoves()) {
      if (scanned++ >= 2000) break;
      let hit = false;
      replayMainline(g.tokens, p, g.fen, (pp) => {
        if (pp.hashHi === targetPos.hashHi && pp.hashLo === targetPos.hashLo) {
          hit = true;
          return true;
        }
        return false;
      });
      if (hit) ids.push(g.id);
    }
    totalGames = ids.length;
  }

  if (!ids.length) return { totalGames: 0, specialists: [] };

  // Fetch headers via chunked SQLite join on the normalized players/events tables
  const rawRows: SqlSpecialistRow[] = [];
  for (let i = 0; i < ids.length; i += 500) {
    const chunk = ids.slice(i, i + 500);
    const sql = `SELECT g.id, g.white AS wid, g.black AS bid, pw.name AS white, pb.name AS black,
      g.welo, g.belo, g.result, g.date, ev.name AS event
      FROM games g
      JOIN players pw ON pw.id = g.white
      JOIN players pb ON pb.id = g.black
      JOIN events ev ON ev.id = g.event
      WHERE g.id IN (${chunk.join(',')}) AND (g.flags & ${GF_DELETED}) = 0`;
    const batch = gdb.db.prepare(sql).all() as unknown as SqlSpecialistRow[];
    rawRows.push(...batch);
  }

  // First pass without reading move blobs to identify the top specialists fast
  const initialInputs: SpecialistGameInput[] = rawRows.map((r) => ({
    id: r.id,
    whiteId: r.wid,
    blackId: r.bid,
    white: r.white,
    black: r.black,
    welo: r.welo,
    belo: r.belo,
    resultCode: r.result,
    result: RESULT_TEXT[r.result] ?? '*',
    date: r.date,
    event: r.event,
  }));

  const prelim = computeSpecialists(initialInputs, {
    side,
    minElo: opts.minElo,
    minGames: opts.minGames,
    limit: opts.limit ?? 8,
  });
  if (!prelim.length) return { totalGames, specialists: [] };

  // Second pass: read continuation moves ONLY for games played by those top specialists (max 120 games/player)
  const topIds = new Set(prelim.map((s) => s.playerId));
  const perPlayerCount = new Map<number, number>();
  const enriched: SpecialistGameInput[] = [];
  for (const r of rawRows) {
    const pid = side === 'white' ? r.wid : r.bid;
    if (!topIds.has(pid)) continue;
    const seen = perPlayerCount.get(pid) ?? 0;
    let next: { uci: string; san: string } | null = null;
    if (seen < 120) {
      perPlayerCount.set(pid, seen + 1);
      next = specialistMoveAtPosition(gdb, r.id, targetPos, side);
    }
    enriched.push({
      id: r.id,
      whiteId: r.wid,
      blackId: r.bid,
      white: r.white,
      black: r.black,
      welo: r.welo,
      belo: r.belo,
      resultCode: r.result,
      result: RESULT_TEXT[r.result] ?? '*',
      date: r.date,
      event: r.event,
      ...(next ? { nextUci: next.uci, nextSan: next.san } : {}),
    });
  }

  const specialists = computeSpecialists(enriched, {
    side,
    minElo: opts.minElo,
    minGames: opts.minGames,
    limit: opts.limit ?? 8,
  });
  return { totalGames, specialists };
}

/** Query move frequencies + specialist counts at `fen` from a local reference database. */
function queryDbTree(
  gdb: GameDatabase,
  index: PositionIndex | null,
  fen: string,
  specialistNames: string[],
): SignalDbTree | null {
  if (!index) return null;
  const pos = Position.fromFen(fen);
  const whiteToMove = pos.turn === 0;
  const specSet = new Set(specialistNames.map((n) => n.toLowerCase()));

  // Fast precomputed tree when no specialist filtering is needed and tree exists
  const pre = index.tree(pos.hashHi, pos.hashLo);
  const agg = new Map<string, { uci: string; san: string; count: number; points: number; specCount: number; specPoints: number }>();

  if (pre && specSet.size === 0) {
    let total = 0;
    for (const m of pre.moves) {
      const mv = tokenToMove(pos, m.token);
      if (!mv) continue;
      const uci = pos.moveToUci(mv);
      const pts = whiteToMove ? m.w + 0.5 * m.d : m.l + 0.5 * m.d;
      agg.set(uci, { uci, san: pos.san(mv), count: m.games, points: pts, specCount: 0, specPoints: 0 });
      total += m.games;
    }
    const moves = [...agg.values()]
      .map((x) => ({
        uci: x.uci,
        san: x.san,
        count: x.count,
        score: x.count > 0 ? Math.round((x.points / x.count) * 1000) / 1000 : 0.5,
      }))
      .sort((a, b) => b.count - a.count);
    return { total, moves };
  }

  // Sample up to 1,500 games from index to get both general + specialist continuation counts
  const { ids, total } = index.gameIds(pos.hashHi, pos.hashLo, 1500);
  if (!ids.length) return { total: 0, moves: [] };
  const rows = new Map(gdb.rows(ids).map((r) => [r.id, r]));
  const p = new Position();
  for (const id of ids) {
    const row = rows.get(id);
    const md = gdb.moveData(id);
    if (!row || !md) continue;
    let nextTok = -1;
    replayMainline(md.tokens, p, md.fen, (pp, _ply, nx) => {
      if (pp.hashHi === pos.hashHi && pp.hashLo === pos.hashLo) {
        nextTok = nx;
        return true;
      }
      return false;
    });
    if (nextTok < 0 || nextTok === 0xffff) continue;
    const mv = tokenToMove(pos, nextTok);
    if (!mv) continue;
    const uci = pos.moveToUci(mv);
    const pts = row.result === 2 ? 0.5 : (whiteToMove && row.result === 1) || (!whiteToMove && row.result === 3) ? 1 : 0;
    const player = (whiteToMove ? row.white : row.black).toLowerCase();
    const isSpec = specSet.has(player);
    const cur = agg.get(uci) ?? { uci, san: pos.san(mv), count: 0, points: 0, specCount: 0, specPoints: 0 };
    cur.count++;
    cur.points += pts;
    if (isSpec) {
      cur.specCount++;
      cur.specPoints += pts;
    }
    agg.set(uci, cur);
  }

  const moves = [...agg.values()]
    .map((x) => ({
      uci: x.uci,
      san: x.san,
      count: x.count,
      score: x.count > 0 ? Math.round((x.points / x.count) * 1000) / 1000 : 0.5,
      ...(x.specCount > 0 ? { specialistCount: x.specCount, specialistScore: Math.round((x.specPoints / x.specCount) * 1000) / 1000 } : {}),
    }))
    .sort((a, b) => b.count - a.count);
  return { total: Math.max(total, moves.reduce((s, m) => s + m.count, 0)), moves };
}

/** Default parallel Stockfish worker count for repertoire builds (capped at 3 to stay light on 8 GB RAM). */
export function defaultRepertoireWorkers(cpuCount = os.cpus().length): number {
  return Math.max(1, Math.min(3, Math.floor(cpuCount / 2)));
}

interface PoolJob {
  fen: string;
  limits: { depth?: number; movetime?: number; searchmoves?: string[] };
  multipv: number;
  signal?: AbortSignal;
  resolve: (u: AnalysisUpdate) => void;
  reject: (err: Error) => void;
}

/**
 * Lightweight parallel UCI worker pool for Repertoire Builder Stockfish queries.
 * Spawns up to `maxWorkers` single-thread (`Threads=1, Hash=32`) instances lazily on demand
 * and tears down every worker cleanly in `close()`.
 */
export class StockfishPool {
  readonly exe: string;
  readonly args: string[];
  readonly maxWorkers: number;
  private readonly hashMb: number;
  private readonly workers: UciEngine[] = [];
  private readonly idle: UciEngine[] = [];
  private readonly queue: PoolJob[] = [];
  private starting = 0;
  /** how many to run: fewer when the computer could not start them all */
  private size: number;
  private closed = false;

  constructor(exe: string, maxWorkers = defaultRepertoireWorkers(), opts: { hashMb?: number; args?: string[] } = {}) {
    this.exe = exe;
    this.args = opts.args ?? [];
    this.maxWorkers = Math.max(1, Math.min(4, Math.round(maxWorkers)));
    this.size = this.maxWorkers;
    this.hashMb = Math.max(16, Math.min(64, opts.hashMb ?? 32));
  }

  evaluate(
    fen: string,
    limits: { depth?: number; movetime?: number; searchmoves?: string[] },
    multipv: number,
    signal?: AbortSignal,
  ): Promise<AnalysisUpdate> {
    if (this.closed) return Promise.reject(new Error('StockfishPool closed'));
    if (signal?.aborted) return Promise.reject(Object.assign(new Error('Aborted'), { name: 'AbortError' }));

    let onAbort = () => {};
    return new Promise<AnalysisUpdate>((resolve, reject) => {
      const job: PoolJob = { fen, limits, multipv, signal, resolve, reject };
      onAbort = () => {
        const idx = this.queue.indexOf(job);
        if (idx >= 0) {
          this.queue.splice(idx, 1);
          reject(Object.assign(new Error('Aborted'), { name: 'AbortError' }));
        }
      };
      signal?.addEventListener('abort', onAbort, { once: true });
      this.queue.push(job);
      this.pump();
    }).finally(() => signal?.removeEventListener('abort', onAbort)); // (one build asks thousands of times)
  }

  private pump(): void {
    if (this.closed) return;
    while (this.queue.length > 0 && this.idle.length > 0) {
      const worker = this.idle.pop()!;
      const job = this.queue.shift()!;
      void this.runJob(worker, job);
    }
    if (this.queue.length > 0 && this.workers.length + this.starting < this.size) {
      this.starting++;
      void this.spawnWorker();
    }
  }

  private async spawnWorker(): Promise<void> {
    const eng = new UciEngine(this.exe, this.args);
    try {
      await eng.start();
      if (this.closed) {
        await eng.quit();
        return;
      }
      eng.setOption('Threads', 1);
      eng.setOption('Hash', this.hashMb);
      eng.setOption('UCI_ShowWDL', true);
      await eng.ready();
      if (this.closed) {
        await eng.quit();
        return;
      }
      this.workers.push(eng);
      this.idle.push(eng);
    } catch (err) {
      // (not again and again: go on with those that did start)
      this.size = Math.max(1, this.workers.length + this.starting - 1);
      if (this.workers.length === 0 && this.starting <= 1) {
        // Every worker failed to start; reject waiting jobs so caller can fall back cleanly
        while (this.queue.length > 0) {
          this.queue.shift()!.reject(err as Error);
        }
      }
    } finally {
      this.starting--;
      this.pump();
    }
  }

  private async runJob(worker: UciEngine, job: PoolJob): Promise<void> {
    if (job.signal?.aborted) {
      job.reject(Object.assign(new Error('Aborted'), { name: 'AbortError' }));
      if (!this.closed && !worker.exited) {
        this.idle.push(worker);
        this.pump();
      }
      return;
    }
    const onAbort = () => {
      void worker.stop();
    };
    job.signal?.addEventListener('abort', onAbort, { once: true });
    try {
      const res = await worker.analyse(job.fen, job.limits, job.multipv, () => {}, 250);
      if (job.signal?.aborted) job.reject(Object.assign(new Error('Aborted'), { name: 'AbortError' }));
      else job.resolve(res);
    } catch (err) {
      job.reject(err as Error);
    } finally {
      job.signal?.removeEventListener('abort', onAbort);
      if (!this.closed && !worker.exited) {
        this.idle.push(worker);
        this.pump();
      } else {
        const idx = this.workers.indexOf(worker);
        if (idx >= 0) this.workers.splice(idx, 1);
        this.pump();
      }
    }
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    while (this.queue.length > 0) {
      this.queue.shift()!.reject(Object.assign(new Error('Aborted'), { name: 'AbortError' }));
    }
    const closing = [...this.workers];
    this.workers.length = 0;
    this.idle.length = 0;
    await Promise.all(closing.map((w) => w.quit().catch(() => {})));
  }
}

export interface ServerSignalOptions {
  useExplorer?: boolean;
  useHuman?: boolean;
  useLeela?: boolean;
  useStockfish?: boolean;
  refDbId?: string | null;
  stockfishDepth?: number;
  leelaNodes?: number;
  /** Optional parallel Stockfish pool owned by the caller (caller closes it in `finally`) */
  stockfishPool?: StockfishPool;
}

/** Build a live 6-Signal provider object wired to local engines, Maia-2/Maia-1, Explorer, and SQLite DB. */
export function createServerSignals(
  lib: Library,
  analysis: AnalysisManager,
  explorer: LichessExplorerClient,
  humanPredictor: HumanMovePredictor,
  opts: ServerSignalOptions = {},
): RepertoireSignals {
  const engines = lib.settings.engines;
  const sfCfg = opts.useStockfish !== false ? findStockfishEngine(engines, lib.settings.defaultEngine) : null;
  const leelaCfg = opts.useLeela !== false ? findLeelaEngine(engines) : null;
  const sfDepth = Math.max(8, Math.min(20, opts.stockfishDepth ?? 12));
  const leelaNodes = Math.max(40, Math.min(1200, opts.leelaNodes ?? 80));

  const sfCache = new Map<string, SignalStockfish>();
  const leelaCache = new Map<string, Awaited<ReturnType<NonNullable<RepertoireSignals['leela']>>>>();
  const dbTreeCache = new Map<string, SignalDbTree | null>();

  const refHandle = (() => {
    if (!opts.refDbId) return null;
    try {
      return lib.handle(opts.refDbId);
    } catch {
      return null;
    }
  })();

  return {
    explorer:
      opts.useExplorer !== false
        ? async (fen, elo, signal) => {
            const res = await explorer.query(fen, elo, { signal });
            if (!res) return null;
            return {
              total: res.total,
              moves: res.moves.map((m) => ({ uci: m.uci, san: m.san, total: m.total, freq: m.freq, score: m.score })),
            };
          }
        : undefined,

    human:
      opts.useHuman !== false
        ? async (fen, playerElo, opponentElo, signal) => {
            const res = await humanPredictor.predict(fen, playerElo, opponentElo, { signal });
            return { source: res.source, moves: res.moves };
          }
        : undefined,

    leela: leelaCfg
      ? async (fen, signal) => {
          if (signal?.aborted) throw Object.assign(new Error('Aborted'), { name: 'AbortError' });
          const key = fen.split(/\s+/).slice(0, 4).join(' ');
          const cached = leelaCache.get(key);
          if (cached) return cached;
          const res = await analysis.leelaAnalysis(leelaCfg.id, fen, { nodes: leelaNodes, multipv: 3 });
          const out = {
            moves: res.moves,
            wdl: res.wdl,
            sharpness: res.sharpness,
            lines: res.lines.map((l) => ({ uci: l.uci, san: l.san })),
          };
          leelaCache.set(key, out);
          return out;
        }
      : undefined,

    stockfish: sfCfg
      ? async (fen, multipv, signal, searchmoves, longer) => {
          if (signal?.aborted) throw Object.assign(new Error('Aborted'), { name: 'AbortError' });
          const cleanMoves = searchmoves?.length ? [...new Set(searchmoves)].sort() : undefined;
          const effMultiPv = cleanMoves ? Math.max(1, Math.min(multipv, cleanMoves.length)) : multipv;
          const key = `${fen.split(/\s+/).slice(0, 4).join(' ')}|${effMultiPv}|${cleanMoves ? cleanMoves.join(',') : ''}${longer ? '|longer' : ''}`;
          const cached = sfCache.get(key);
          if (cached) return cached;
          const pos = Position.fromFen(fen);
          const whiteToMove = pos.turn === 0;
          // Depth + movetime cap: targeted searchmoves checks finish in ~40-100ms; full positions cap at 260ms
          const limits = {
            depth: longer ? 18 : sfDepth,
            movetime: longer ? 400 : cleanMoves ? 190 : 260,
            ...(cleanMoves ? { searchmoves: cleanMoves } : {}),
          };
          let u: AnalysisUpdate;
          if (opts.stockfishPool) {
            try {
              u = await opts.stockfishPool.evaluate(fen, limits, effMultiPv, signal);
            } catch (err) {
              if (signal?.aborted || (err as Error)?.name === 'AbortError') throw err;
              u = await analysis.evaluate(sfCfg.id, fen, limits, { UCI_ShowWDL: true }, false, effMultiPv);
            }
          } else {
            u = await analysis.evaluate(sfCfg.id, fen, limits, { UCI_ShowWDL: true }, false, effMultiPv);
          }
          const lines: SignalStockfish['lines'] = [];
          for (const line of u.lines) {
            if (!line.uci[0] || !line.san[0]) continue;
            // Convert from White's POV (engine.ts) to side-to-move POV (scoring.ts)
            const cp = line.cp !== null ? (whiteToMove ? line.cp : -line.cp) : null;
            const mate = line.mate !== null ? (whiteToMove ? line.mate : -line.mate) : null;
            const wdl: [number, number, number] | undefined = line.wdl
              ? whiteToMove
                ? line.wdl
                : [line.wdl[2], line.wdl[1], line.wdl[0]]
              : undefined;
            lines.push({ uci: line.uci[0], san: line.san[0], cp, mate, pvSan: line.san, pvUci: line.uci, ...(wdl ? { wdl } : {}) });
          }
          const out = { lines };
          sfCache.set(key, out);
          return out;
        }
      : undefined,

    refTree: refHandle
      ? async (fen, specialistNames, signal) => {
          if (signal?.aborted) throw Object.assign(new Error('Aborted'), { name: 'AbortError' });
          const specKey = specialistNames.length ? [...specialistNames].map((n) => n.toLowerCase()).sort().join(',') : '';
          const key = `${fen.split(/\s+/).slice(0, 4).join(' ')}|${specKey}`;
          if (dbTreeCache.has(key)) return dbTreeCache.get(key) ?? null;
          const res = queryDbTree(refHandle.db, refHandle.index, fen, specialistNames);
          dbTreeCache.set(key, res);
          return res;
        }
      : undefined,
  };
}

interface BuildJob {
  id: string;
  status: 'running' | 'done' | 'cancelled' | 'error';
  progress: RepertoireProgress;
  result?: RepertoireBuildResult;
  error?: string;
  abort: AbortController;
}

const VALID_STYLES = new Set<RepertoireStyle>(['solid', 'aggressive', 'simple', 'gm']);

export function registerRepertoire(r: Router, lib: Library, analysis: AnalysisManager, humanPredictor = new HumanMovePredictor(() => lib.settings.engines, analysis)): { close: () => void } {
  const explorer = new LichessExplorerClient({ getToken: lichessToken });
  const jobs = new Map<string, BuildJob>();

  const publicJob = (j: BuildJob) => ({
    id: j.id,
    status: j.status,
    progress: j.progress,
    ...(j.result ? { result: j.result } : {}),
    ...(j.error ? { error: j.error } : {}),
  });

  const emitJob = (j: BuildJob) => r.broadcast('repertoireBuild', publicJob(j));

  r.get('/api/repertoire/capabilities', () => {
    const engines = lib.settings.engines;
    const sf = findStockfishEngine(engines, lib.settings.defaultEngine);
    const leela = findLeelaEngine(engines);
    const human = humanPredictor.status();
    const referenceDbs = lib
      .list()
      .filter((d) => d.games > 0)
      .map((d) => ({
        id: d.id,
        name: d.name,
        games: d.games,
        indexed: PositionIndex.exists(d.file.replace(/\.[^.]+$/, '')),
      }));
    return {
      stockfish: { ready: Boolean(sf), engineId: sf?.id ?? null, name: sf?.name ?? null },
      leela: { ready: Boolean(leela), engineId: leela?.id ?? null, name: leela?.name ?? null },
      human,
      referenceDbs,
    };
  });

  r.get('/api/repertoire/openings', (req) => {
    const q = req.query.get('q') ?? '';
    const limit = Math.min(30, Math.max(1, Number(req.query.get('limit')) || 12));
    return { openings: searchOpeningsTsv(openingsTsv(), q, limit) };
  });

  r.post('/api/repertoire/specialists', (req) => {
    const dbId = String(req.body?.dbId ?? '');
    if (!dbId) throw new HttpError(400, 'Δεν επιλέχθηκε βάση αναφοράς');
    const fen = String(req.body?.fen ?? START_FEN);
    const side: RepertoireSide = req.body?.side === 'black' ? 'black' : 'white';
    const minElo = req.body?.minElo !== undefined ? Number(req.body.minElo) : 2500;
    const minGames = req.body?.minGames !== undefined ? Number(req.body.minGames) : undefined;
    const h = lib.handle(dbId);
    return findDbSpecialists(h.db, h.index, fen, side, {
      minElo: Number.isFinite(minElo) ? minElo : 2500,
      ...(minGames !== undefined && Number.isFinite(minGames) ? { minGames } : {}),
    });
  });

  r.post('/api/engine/leela', async (req) => {
    const fen = String(req.body?.fen ?? START_FEN);
    const leela = findLeelaEngine(lib.settings.engines);
    if (!leela) throw new HttpError(404, 'Δεν έχει εγκατασταθεί η Leela');
    const nodes = req.body?.nodes !== undefined ? Math.max(1, Math.min(2000, Number(req.body.nodes) || 250)) : 250;
    return analysis.leelaAnalysis(leela.id, fen, { nodes, multipv: 3 });
  });

  r.post('/api/repertoire/build', (req) => {
    const openingName = String(req.body?.openingName ?? '').trim() || 'Custom Opening';
    const eco = typeof req.body?.eco === 'string' ? req.body.eco.trim() : '';
    const side: RepertoireSide = req.body?.side === 'black' ? 'black' : 'white';
    const elo = Math.max(600, Math.min(2800, Math.round(Number(req.body?.elo) || 1500)));
    const rawStyle = String(req.body?.style ?? 'solid') as RepertoireStyle;
    const style: RepertoireStyle = VALID_STYLES.has(rawStyle) ? rawStyle : 'solid';
    const rawDepth = String(req.body?.depthMode ?? 'standard') as RepertoireDepthMode;
    const depthMode: RepertoireDepthMode =
      rawDepth === 'quick' || rawDepth === 'deep' || rawDepth === 'tournament' ? rawDepth : 'standard';
    const lang: 'el' | 'en' = req.body?.lang === 'en' ? 'en' : 'el';
    const rootMovesSan: string[] | undefined = Array.isArray(req.body?.rootMovesSan)
      ? req.body.rootMovesSan.filter((x: unknown): x is string => typeof x === 'string' && x.trim().length > 0)
      : undefined;
    const rootFen = typeof req.body?.rootFen === 'string' && req.body.rootFen.trim() ? req.body.rootFen.trim() : undefined;
    const refDbId = typeof req.body?.refDbId === 'string' && req.body.refDbId.trim() ? req.body.refDbId.trim() : null;
    const selectedSpecialists: string[] | undefined = Array.isArray(req.body?.selectedSpecialists)
      ? req.body.selectedSpecialists.filter((x: unknown): x is string => typeof x === 'string' && x.trim().length > 0)
      : undefined;

    const id = crypto.randomUUID().slice(0, 12);
    const abort = new AbortController();
    const job: BuildJob = {
      id,
      status: 'running',
      progress: { done: 0, total: 1, stage: 'specialists', currentLine: openingName },
      abort,
    };
    jobs.set(id, job);
    // Keep at most 10 recent finished jobs in memory
    for (const [jid, j] of jobs) {
      if (jobs.size <= 10) break;
      if (j.status !== 'running') jobs.delete(jid);
    }

    const sfCfg = req.body?.useStockfish !== false ? findStockfishEngine(lib.settings.engines, lib.settings.defaultEngine) : null;
    const workers = sfCfg && fs.existsSync(sfCfg.path) ? defaultRepertoireWorkers() : 1;
    const sfPool = workers > 1 && sfCfg ? new StockfishPool(sfCfg.path, workers, { args: sfCfg.args }) : undefined;

    const signals = createServerSignals(lib, analysis, explorer, humanPredictor, {
      useExplorer: req.body?.useExplorer !== false,
      useHuman: req.body?.useHuman !== false,
      useLeela: req.body?.useLeela !== false,
      useStockfish: req.body?.useStockfish !== false,
      refDbId,
      ...(sfPool ? { stockfishPool: sfPool } : {}),
    });

    void (async () => {
      try {
        // Resolve root FEN to fetch specialists if a reference DB is selected
        let resolvedFen = rootFen ?? START_FEN;
        if (rootMovesSan?.length) {
          const p = Position.fromFen(START_FEN);
          for (const s of rootMovesSan) {
            const m = p.parseSan(s) || p.parseUci(s);
            if (!m) break;
            p.makeMove(m);
          }
          resolvedFen = p.fen();
        }

        let specialists: GmSpecialist[] = [];
        if (refDbId && !abort.signal.aborted) {
          try {
            const h = lib.handle(refDbId);
            specialists = findDbSpecialists(h.db, h.index, resolvedFen, side).specialists;
          } catch {
            specialists = [];
          }
        }

        const result = await buildRepertoire({
          openingName,
          eco,
          rootMovesSan,
          rootFen: resolvedFen,
          side,
          elo,
          style,
          depthMode,
          lang,
          concurrency: sfPool ? workers : 1,
          selectedSpecialists,
          specialists,
          signals,
          signal: abort.signal,
          onProgress: (p) => {
            job.progress = p;
            emitJob(job);
          },
        });
        job.result = result;
        job.status = 'done';
        job.progress = { done: result.stats.positions, total: result.stats.positions, stage: 'done' };
      } catch (err) {
        if (abort.signal.aborted || (err as Error)?.name === 'AbortError') {
          job.status = 'cancelled';
        } else {
          job.status = 'error';
          job.error = (err as Error).message;
        }
      } finally {
        await sfPool?.close();
      }
      emitJob(job);
    })();

    emitJob(job);
    return publicJob(job);
  });

  r.get('/api/repertoire/build/:id', (req) => {
    const j = jobs.get(req.params.id);
    if (!j) throw new HttpError(404, 'Δεν βρέθηκε η εργασία');
    return publicJob(j);
  });

  r.post('/api/repertoire/build/:id/cancel', (req) => {
    const j = jobs.get(req.params.id);
    if (!j) return { ok: false };
    if (j.status === 'running') {
      j.abort.abort();
      j.status = 'cancelled';
      emitJob(j);
    }
    return { ok: true };
  });

  r.post('/api/repertoire/save', (req) => {
    const jobId = typeof req.body?.jobId === 'string' ? req.body.jobId : '';
    const job = jobId ? jobs.get(jobId) : undefined;
    const pgn = (typeof req.body?.pgn === 'string' && req.body.pgn.trim() ? req.body.pgn : job?.result?.combinedPgn) ?? '';
    if (!pgn.trim()) throw new HttpError(400, 'Δεν υπάρχουν γραμμές για αποθήκευση');
    const name = String(req.body?.name ?? job?.result?.title ?? 'Repertoire').trim() || 'Repertoire';
    if (!lib.addPgn) throw new HttpError(500, 'Δεν είναι έτοιμη η αποθήκευση PGN');
    const entry = lib.create(name);
    const games = lib.addPgn(entry.id, pgn);
    const updated = lib.list().find((d) => d.id === entry.id) ?? { ...entry, games };
    r.broadcast('library', lib.list());
    return { entry: updated, games };
  });

  return {
    close: () => {
      for (const j of jobs.values()) if (j.status === 'running') j.abort.abort();
      humanPredictor.close();
      explorer.flush();
    },
  };
}
