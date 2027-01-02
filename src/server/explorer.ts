/**
 * Lichess Opening Explorer API client (optional online signal) with:
 * - Rating-band mapping for Elo-scaled repertoire building
 * - Persistent local JSON cache (bounded, 7-day TTL) + in-memory lookup
 * - Gentle serialized pacing (no 429 bursts) and clean AbortController cancellation
 * - Graceful offline / rate-limit fallback (returns null instead of breaking builds)
 */
import fs from 'node:fs';
import path from 'node:path';
import { Position } from '../core/chess.ts';
import { appLocalDir } from './rename.ts';

export interface ExplorerMoveStat {
  uci: string;
  san: string;
  white: number;
  draws: number;
  black: number;
  total: number;
  /** empirical frequency 0..1 at this position */
  freq: number;
  /** expected score for side to move 0..1 */
  score: number;
  averageRating?: number;
}

export interface ExplorerResponse {
  fen: string;
  band: string;
  total: number;
  white: number;
  draws: number;
  black: number;
  moves: ExplorerMoveStat[];
  opening?: { eco: string; name: string };
  cached?: boolean;
}

interface CacheEntry {
  ts: number;
  data: ExplorerResponse;
}

const CACHE_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const MAX_CACHE_ENTRIES = 2000;
const DEFAULT_MIN_GAP_MS = 350;
const REQUEST_TIMEOUT_MS = 8000;

/** Normalize a FEN to its position identity (board, turn, castling, ep) for cache keys. */
export function normalizeFenKey(fen: string): string {
  return fen.trim().split(/\s+/).slice(0, 4).join(' ');
}

/** Map a target Elo to Lichess Explorer rating buckets (or 'masters' for master-only mode). */
export function eloToExplorerRatings(elo: number, mastersOnly = false): { endpoint: 'lichess' | 'masters'; ratings: string; band: string } {
  if (mastersOnly) return { endpoint: 'masters', ratings: '', band: 'masters' };
  if (elo <= 1050) return { endpoint: 'lichess', ratings: '0,1000', band: '0-1000' };
  if (elo <= 1250) return { endpoint: 'lichess', ratings: '1000,1200', band: '1000-1200' };
  if (elo <= 1450) return { endpoint: 'lichess', ratings: '1200,1400', band: '1200-1400' };
  if (elo <= 1650) return { endpoint: 'lichess', ratings: '1400,1600', band: '1400-1600' };
  if (elo <= 1850) return { endpoint: 'lichess', ratings: '1600,1800', band: '1600-1800' };
  if (elo <= 2050) return { endpoint: 'lichess', ratings: '1800,2000', band: '1800-2000' };
  if (elo <= 2250) return { endpoint: 'lichess', ratings: '2000,2200', band: '2000-2200' };
  return { endpoint: 'lichess', ratings: '2200,2500', band: '2200-2500' };
}

function abortError(): Error {
  const err = new Error('Aborted');
  err.name = 'AbortError';
  return err;
}

/** Sleep that rejects immediately with AbortError if `signal` aborts. */
function sleepAbortable(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) return signal?.aborted ? Promise.reject(abortError()) : Promise.resolve();
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(abortError());
    const onAbort = () => {
      clearTimeout(timer);
      reject(abortError());
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    timer.unref();
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

/** Validate and normalize raw Lichess Explorer JSON against the real board Position. */
export function parseExplorerPayload(
  raw: {
    white?: number;
    draws?: number;
    black?: number;
    moves?: Array<{ uci?: string; san?: string; white?: number; draws?: number; black?: number; averageRating?: number }>;
    opening?: { eco?: string; name?: string } | null;
  },
  fen: string,
  band: string,
): ExplorerResponse {
  const pos = Position.fromFen(fen);
  const whiteToMove = pos.turn === 0;
  const totalWhite = Number(raw.white) || 0;
  const totalDraws = Number(raw.draws) || 0;
  const totalBlack = Number(raw.black) || 0;
  const seen = new Set<string>();
  const moves: ExplorerMoveStat[] = [];

  for (const item of raw.moves ?? []) {
    const w = Math.max(0, Number(item.white) || 0);
    const d = Math.max(0, Number(item.draws) || 0);
    const b = Math.max(0, Number(item.black) || 0);
    const t = w + d + b;
    if (t <= 0) continue;
    let m = typeof item.uci === 'string' ? pos.parseUci(item.uci) : 0;
    if (!m && typeof item.san === 'string') m = pos.parseSan(item.san);
    if (!m) continue;
    const uci = pos.moveToUci(m);
    if (seen.has(uci)) continue;
    seen.add(uci);
    const score = whiteToMove ? (w + 0.5 * d) / t : (b + 0.5 * d) / t;
    moves.push({
      uci,
      san: pos.san(m),
      white: w,
      draws: d,
      black: b,
      total: t,
      freq: 0,
      score: Math.round(score * 10000) / 10000,
      ...(typeof item.averageRating === 'number' ? { averageRating: item.averageRating } : {}),
    });
  }

  const moveSum = moves.reduce((acc, x) => acc + x.total, 0);
  const total = Math.max(totalWhite + totalDraws + totalBlack, moveSum);
  for (const m of moves) {
    m.freq = total > 0 ? Math.round((m.total / total) * 10000) / 10000 : 0;
  }
  moves.sort((a, b) => b.total - a.total);

  return {
    fen,
    band,
    total,
    white: totalWhite,
    draws: totalDraws,
    black: totalBlack,
    moves,
    ...(raw.opening?.eco && raw.opening?.name ? { opening: { eco: raw.opening.eco, name: raw.opening.name } } : {}),
  };
}

export interface ExplorerClientOptions {
  cacheFile?: string | null;
  minGapMs?: number;
  fetchImpl?: typeof fetch;
  baseUrl?: string;
  /** Optional Lichess OAuth bearer token provider (needed when explorer.lichess.ovh requires auth) */
  getToken?: () => string | null;
}

export class LichessExplorerClient {
  private cache = new Map<string, CacheEntry>();
  private cacheFile: string | null;
  private minGapMs: number;
  private fetchImpl: typeof fetch;
  private baseUrl: string;
  private getToken: () => string | null;
  private lastRequestAt = 0;
  private paceChain: Promise<void> = Promise.resolve();
  private dirty = false;
  private saveTimer: NodeJS.Timeout | null = null;
  /** Cooldown timestamp after a 429 response so we stop hammering Lichess. */
  private backoffUntil = 0;
  /** Remember token state that got 401 on /lichess so we fall back cleanly to public /masters instead of retrying 401s. */
  private lichessAuthRejectedFor: string | null | undefined = undefined;
  /** Remember token state that got 401 on /masters so we short-circuit cleanly if masters ever requires auth too. */
  private mastersAuthRejectedFor: string | null | undefined = undefined;

  constructor(opts: ExplorerClientOptions = {}) {
    this.cacheFile = opts.cacheFile === undefined ? path.join(appLocalDir(), 'cache', 'explorer-v1.json') : opts.cacheFile;
    this.minGapMs = Math.max(0, opts.minGapMs ?? DEFAULT_MIN_GAP_MS);
    this.fetchImpl = opts.fetchImpl ?? globalThis.fetch;
    this.baseUrl = (opts.baseUrl ?? 'https://explorer.lichess.ovh').replace(/\/+$/, '');
    this.getToken = opts.getToken ?? (() => null);
    this.loadDiskCache();
  }

  private loadDiskCache(): void {
    if (!this.cacheFile) return;
    try {
      if (!fs.existsSync(this.cacheFile)) return;
      const raw = JSON.parse(fs.readFileSync(this.cacheFile, 'utf8')) as Record<string, CacheEntry>;
      const now = Date.now();
      for (const [k, v] of Object.entries(raw)) {
        if (v && typeof v.ts === 'number' && now - v.ts < CACHE_TTL_MS && v.data) {
          this.cache.set(k, v);
        }
      }
    } catch {
      // Corrupt or unreadable cache file: start fresh silently
    }
  }

  private scheduleSave(): void {
    if (!this.cacheFile || this.saveTimer) return;
    this.dirty = true;
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null;
      this.flush();
    }, 1500);
    this.saveTimer.unref();
  }

  flush(): void {
    if (!this.cacheFile || !this.dirty) return;
    this.dirty = false;
    try {
      fs.mkdirSync(path.dirname(this.cacheFile), { recursive: true });
      const obj: Record<string, CacheEntry> = {};
      for (const [k, v] of this.cache) obj[k] = v;
      fs.writeFileSync(this.cacheFile, JSON.stringify(obj), 'utf8');
    } catch {
      // Ignore disk write issues for optional cache
    }
  }

  private setCache(key: string, data: ExplorerResponse): void {
    if (this.cache.has(key)) this.cache.delete(key);
    this.cache.set(key, { ts: Date.now(), data });
    while (this.cache.size > MAX_CACHE_ENTRIES) {
      const oldest = this.cache.keys().next().value;
      if (oldest === undefined) break;
      this.cache.delete(oldest);
    }
    this.scheduleSave();
  }

  /** Serialized rate-limit gate with AbortSignal support. */
  private async waitTurn(signal?: AbortSignal): Promise<void> {
    if (signal?.aborted) throw abortError();
    const prev = this.paceChain;
    let release!: () => void;
    this.paceChain = new Promise<void>((r) => {
      release = r;
    });
    try {
      await prev;
      if (signal?.aborted) throw abortError();
      const now = Date.now();
      const target = Math.max(this.lastRequestAt + this.minGapMs, this.backoffUntil);
      const waitMs = target - now;
      if (waitMs > 0) await sleepAbortable(waitMs, signal);
      this.lastRequestAt = Date.now();
    } finally {
      release();
    }
  }

  /**
   * Query Lichess Explorer for a FEN and Elo band.
   * Returns null if offline, timed out, or rate-limited; throws AbortError if `signal` aborts.
   */
  async query(
    fen: string,
    elo: number,
    opts: { masters?: boolean; speeds?: string; signal?: AbortSignal } = {},
  ): Promise<ExplorerResponse | null> {
    if (opts.signal?.aborted) throw abortError();
    const token = this.getToken();
    const forceMasters =
      Boolean(opts.masters) ||
      (this.lichessAuthRejectedFor !== undefined && this.lichessAuthRejectedFor === token);
    const { endpoint, ratings, band } = eloToExplorerRatings(elo, forceMasters);
    const speeds = opts.speeds ?? 'blitz,rapid,classical';
    const key = `${band}|${endpoint === 'lichess' ? speeds : 'otb'}|${normalizeFenKey(fen)}`;
    const hit = this.cache.get(key);
    if (hit && Date.now() - hit.ts < CACHE_TTL_MS) {
      return { ...hit.data, cached: true };
    }

    // If /masters itself rejected this exact auth state, skip live HTTP cleanly
    if (endpoint === 'masters' && this.mastersAuthRejectedFor !== undefined && this.mastersAuthRejectedFor === token) {
      return null;
    }
    // If currently in 429 cooldown, skip immediately so builds never stall waiting on rate limits
    if (Date.now() < this.backoffUntil) {
      return null;
    }

    const params = new URLSearchParams({
      fen,
      moves: '12',
      topGames: '0',
      recentGames: '0',
    });
    if (endpoint === 'lichess') {
      params.set('variant', 'standard');
      params.set('speeds', speeds);
      params.set('ratings', ratings);
    }

    const url = `${this.baseUrl}/${endpoint}?${params.toString()}`;
    const headers: Record<string, string> = {
      Accept: 'application/json',
      'User-Agent': 'RuruChess/5.0 (+https://ruruchess.com)',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    };

    let fallbackToMasters = false;
    for (let attempt = 0; attempt < 2; attempt++) {
      await this.waitTurn(opts.signal);
      const ac = new AbortController();
      const onOuterAbort = () => ac.abort();
      opts.signal?.addEventListener('abort', onOuterAbort, { once: true });
      const timer = setTimeout(() => ac.abort(), REQUEST_TIMEOUT_MS);
      timer.unref();
      try {
        const res = await this.fetchImpl(url, {
          headers,
          signal: ac.signal,
        });
        if (res.status === 401 || res.status === 403) {
          if (endpoint === 'lichess') {
            this.lichessAuthRejectedFor = token;
            fallbackToMasters = true;
            break;
          }
          this.mastersAuthRejectedFor = token;
          return null;
        }
        if (res.status === 429) {
          const retrySec = Number(res.headers?.get?.('retry-after') ?? 0);
          // Back off cleanly for 45s so remaining positions in a build fall back immediately to Maia + RefDB
          const cooldownMs = Math.min(90_000, Math.max(45_000, (Number.isFinite(retrySec) && retrySec > 0 ? retrySec : 45) * 1000));
          this.backoffUntil = Date.now() + cooldownMs;
          return null;
        }
        if (!res.ok) return null;
        const json = (await res.json()) as Parameters<typeof parseExplorerPayload>[0];
        const parsed = parseExplorerPayload(json, fen, band);
        this.setCache(key, parsed);
        return parsed;
      } catch (err) {
        if (opts.signal?.aborted || (err as Error)?.name === 'AbortError') {
          if (opts.signal?.aborted) throw abortError();
          return null; // request timeout -> graceful fallback
        }
        return null; // offline / DNS / network error -> graceful fallback
      } finally {
        clearTimeout(timer);
        opts.signal?.removeEventListener('abort', onOuterAbort);
      }
    }
    if (fallbackToMasters) {
      return this.query(fen, elo, { ...opts, masters: true });
    }
    return null;
  }
}
