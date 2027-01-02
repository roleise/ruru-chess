/**
 * Coordinator for `treeWorker.ts`:
 * - Serializes dispatch on the main thread so aborted/superseded requests sitting in the queue
 *   are dropped before touching the worker (no worker kill/respawn churn on rapid moves).
 * - Maintains a bounded LRU cache invalidated automatically on any DB write, reindex, or release.
 * - Provides deterministic async `releaseTreeDb(file)` so Windows file operations (delete,
 *   reindex rename, format conversion, import) never hit EBUSY/EPERM on open handles.
 */
import { Worker } from 'node:worker_threads';
import { Position, START_FEN } from '../../core/chess.ts';
import { scanGames } from './scan.ts';
import type { PositionGamesResult, PositionGamesSort, TreeResult } from './treeWorker.ts';

const WORKER_URL = new URL('./treeWorker.ts', import.meta.url);
const MAX_CACHE = 512;

class LruCache<V> {
  private map = new Map<string, V>();
  private readonly max: number;

  constructor(max: number) {
    this.max = max;
  }

  get(key: string): V | undefined {
    const v = this.map.get(key);
    if (v === undefined) return undefined;
    this.map.delete(key);
    this.map.set(key, v);
    return v;
  }

  set(key: string, val: V): void {
    if (this.map.has(key)) this.map.delete(key);
    else if (this.map.size >= this.max) {
      const oldest = this.map.keys().next().value;
      if (oldest !== undefined) this.map.delete(oldest);
    }
    this.map.set(key, val);
  }

  deleteByPrefix(prefix: string): void {
    for (const k of [...this.map.keys()]) {
      if (k.startsWith(prefix)) this.map.delete(k);
    }
  }

  clear(): void {
    this.map.clear();
  }
}

type JobPayload =
  | { op: 'tree'; file: string; fen: string }
  | {
      op: 'position-games';
      file: string;
      fen: string;
      limit: number;
      candidateIds?: Int32Array;
      candidateTotal?: number;
      sort?: PositionGamesSort;
    };

interface QueuedJob {
  id: number;
  payload: JobPayload;
  signal?: AbortSignal;
  onAbort?: () => void;
  resolve: (res: unknown) => void;
  reject: (err: Error) => void;
}

let worker: Worker | null = null;
let seq = 1;
let active: QueuedJob | null = null;
const queue: QueuedJob[] = [];
const closeWaiters = new Map<number, () => void>();
const cache = new LruCache<TreeResult | PositionGamesResult>(MAX_CACHE);

function abortError(signal?: AbortSignal): Error {
  const reason = signal?.reason;
  if (reason instanceof Error) return reason;
  const err = new Error('Request aborted');
  err.name = 'AbortError';
  return err;
}

function cleanupJob(job: QueuedJob): void {
  if (job.onAbort && job.signal) {
    job.signal.removeEventListener('abort', job.onAbort);
    job.onAbort = undefined;
  }
}

function ensureWorker(): Worker {
  if (worker) return worker;
  const w = new Worker(WORKER_URL);
  w.on('message', (m: { type?: string; reqId?: number; id?: number; result?: unknown; error?: string }) => {
    if (m.type === 'closed' && m.reqId !== undefined) {
      const done = closeWaiters.get(m.reqId);
      if (done) {
        closeWaiters.delete(m.reqId);
        done();
      }
      if (!active && !closeWaiters.size) w.unref();
      return;
    }
    if (active && m.id === active.id) {
      const job = active;
      active = null;
      cleanupJob(job);
      if (job.signal?.aborted) {
        job.reject(abortError(job.signal));
      } else if (m.error) {
        job.reject(new Error(m.error));
      } else {
        job.resolve(m.result);
      }
      pump();
      if (!active && !closeWaiters.size) w.unref();
    }
  });
  w.on('error', (err) => {
    const e = err instanceof Error ? err : new Error(String(err));
    if (active) {
      const job = active;
      active = null;
      cleanupJob(job);
      job.reject(e);
    }
    while (queue.length) {
      const job = queue.shift()!;
      cleanupJob(job);
      job.reject(e);
    }
    for (const done of closeWaiters.values()) done();
    closeWaiters.clear();
    if (worker === w) worker = null;
  });
  w.on('exit', () => {
    if (worker === w) worker = null;
    for (const done of closeWaiters.values()) done();
    closeWaiters.clear();
  });
  w.unref();
  worker = w;
  return w;
}

function pump(): void {
  if (active) return;
  while (queue.length) {
    const next = queue.shift()!;
    if (next.signal?.aborted) {
      cleanupJob(next);
      next.reject(abortError(next.signal));
      continue;
    }
    active = next;
    const w = ensureWorker();
    w.ref();
    w.postMessage({ id: next.id, ...next.payload });
    return;
  }
}

function enqueue<T>(payload: JobPayload, signal?: AbortSignal): Promise<T> {
  if (signal?.aborted) return Promise.reject(abortError(signal));
  const id = seq++;
  return new Promise<T>((resolve, reject) => {
    const job: QueuedJob = {
      id,
      payload,
      signal,
      resolve: resolve as (res: unknown) => void,
      reject,
    };
    if (signal) {
      const onAbort = () => {
        const idx = queue.indexOf(job);
        if (idx >= 0) {
          queue.splice(idx, 1);
          cleanupJob(job);
          job.reject(abortError(signal));
        }
        // If `job === active`, the worker is already executing it; we reject immediately
        // when it finishes (typically a few ms) without killing and respawning the worker.
      };
      job.onAbort = onAbort;
      signal.addEventListener('abort', onAbort, { once: true });
    }
    queue.push(job);
    pump();
  });
}

function positionKey(fen: string): string {
  const p = Position.fromFen(fen || START_FEN);
  return `${p.hashHi >>> 0}:${p.hashLo >>> 0}`;
}

export async function treeQuery(file: string, fen: string, signal?: AbortSignal): Promise<TreeResult> {
  const key = `${file}\0tree\0${positionKey(fen)}`;
  const hit = cache.get(key) as TreeResult | undefined;
  if (hit) return hit;
  const res = await enqueue<TreeResult>({ op: 'tree', file, fen }, signal);
  if (res.indexed && !res.stale) cache.set(key, res);
  return res;
}

export async function positionGamesQuery(
  file: string,
  fen: string,
  limit: number,
  opts: {
    candidateIds?: Int32Array;
    candidateTotal?: number;
    sort?: PositionGamesSort;
    signal?: AbortSignal;
    scanRange?: { minId: number; maxId: number };
  } = {},
): Promise<PositionGamesResult> {
  opts.signal?.throwIfAborted();
  const cacheable = !opts.candidateIds;
  const sortKey = opts.sort ? `${opts.sort.col}:${opts.sort.desc ? 1 : 0}` : '';
  const mode = opts.scanRange ? 'pg-full' : 'pg';
  const key = cacheable ? `${file}\0${mode}\0${positionKey(fen)}\0${limit}\0${sortKey}` : '';
  if (cacheable) {
    const hit = cache.get(key) as PositionGamesResult | undefined;
    if (hit) return hit;
  }
  // Full main-line matches and the opening-index result have separate cache keys.
  // Keep the worker's existing ranking and continuation extraction in both modes.
  const ids = opts.scanRange
    ? await scanGames(file, { kind: 'position', fen }, opts.scanRange, { signal: opts.signal })
    : opts.candidateIds;
  opts.signal?.throwIfAborted();
  const res = await enqueue<PositionGamesResult>(
    {
      op: 'position-games',
      file,
      fen,
      limit,
      candidateIds: ids,
      candidateTotal: opts.scanRange ? ids?.length : opts.candidateTotal,
      sort: opts.sort,
    },
    opts.signal,
  );
  if (cacheable && !res.needsScan) cache.set(key, res);
  return res;
}

/** Drop cached tree/position-games entries for a database after edits or reindex. */
export function invalidateTreeCache(file: string): void {
  cache.deleteByPrefix(`${file}\0`);
}

/**
 * Deterministically closes all SQLite + `.pos`/`.tree` handles held by `treeWorker` for `file`
 * (or `'*'` for all files) and clears cached entries. Awaits worker acknowledgement so
 * Windows file renames/deletes never race against open descriptors.
 */
export async function releaseTreeDb(file: string): Promise<void> {
  if (file === '*') cache.clear();
  else invalidateTreeCache(file);
  // Drop any queued (not yet dispatched) jobs for this file so they cannot reopen handles right after close
  for (let i = queue.length - 1; i >= 0; i--) {
    if (file === '*' || queue[i].payload.file === file) {
      const [job] = queue.splice(i, 1);
      cleanupJob(job);
      job.reject(new Error('Database handle released'));
    }
  }
  if (!worker) return;
  const w = worker;
  const reqId = seq++;
  await new Promise<void>((resolve) => {
    const timer = setTimeout(() => {
      closeWaiters.delete(reqId);
      resolve();
    }, 3000);
    closeWaiters.set(reqId, () => {
      clearTimeout(timer);
      resolve();
    });
    w.ref();
    w.postMessage({ type: 'close', reqId, file });
  });
}

/** Terminate the tree worker cleanly (primarily for tests / process teardown). */
export async function shutdownTreeWorker(): Promise<void> {
  cache.clear();
  const w = worker;
  worker = null;
  if (!w) return;
  await w.terminate();
}
