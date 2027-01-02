import fs from 'node:fs';
import path from 'node:path';
import { Position } from '../core/chess.ts';
import { TOBY_ID, TOBY_STARTUP_MS, openingStockfish, tobyDefaults, tobyPlatforms, type OpeningEvaluation, type TobyPlatform, type TobyPrediction, type TobyProfile } from '../core/toby.ts';
import { addEngine, probeEngine, type AnalysisManager } from './analysis.ts';
import { parseInfo } from './engine.ts';
import { sha256 } from './about.ts';
import { download, extractArchive, makeExecutable } from './downloads.ts';
import type { Router } from './http.ts';
import { HttpError, type Library } from './library.ts';
import { netFetch } from './net.ts';
import { openExternal } from './window.ts';

const site = 'https://toby.tribychess.org/';
const macReleases = 'https://api.github.com/repos/roleise/Toby/releases/latest';
const macDownload = 'https://github.com/roleise/Toby/releases/download/';

/** Re-read the publisher's manifest on every download. Never accept a URL supplied by the UI. */
export async function tobyRelease(platform: TobyPlatform) {
  const res = await netFetch(platform === 'macos' ? macReleases : site + 'toby_manifest.json', {
    headers: { 'User-Agent': 'RuruChess/5.0', 'Cache-Control': 'no-cache' },
    signal: AbortSignal.timeout(12000), redirect: 'error',
  });
  if (!res.ok) throw new HttpError(502, 'Toby HTTP ' + res.status);
  const data = await res.json();
  const invalid = () => new HttpError(502, 'No verified Toby package found.');
  if (platform === 'macos') {
    const tag = data.tag_name;
    if (typeof tag !== 'string' || !/^v\d+(?:\.\d+){1,2}-macos(?:\.\d+)?$/.test(tag) || !Array.isArray(data.assets))
      throw invalid();
    const version = tag.slice(1).split('-')[0];
    const name = 'Toby-' + version + '-macOS-Accurate-arm64.zip';
    const asset = data.assets.find((a: { name: string }) => a.name === name);
    const url = macDownload + tag + '/' + name;
    if (asset?.browser_download_url !== url || !/^sha256:[a-f0-9]{64}$/i.test(asset.digest)) throw invalid();
    return { version: tag.slice(1), url, sha256: asset.digest.slice(7).toLowerCase(), bytes: Number(asset.size) };
  }
  const entry = data[platform]?.light;
  const prefix = platform === 'linux' ? 'Toby-linux-light-' : 'Toby-light-';
  if (typeof data.version !== 'string' || !/^\d+(?:\.\d+){1,2}$/.test(data.version) ||
      typeof data.date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(data.date) ||
      entry?.fichier !== prefix + data.version + '-' + data.date + '.zip' ||
      !/^[a-f0-9]{64}$/i.test(entry.sha256)) throw invalid();
  return { version: data.version, url: site + entry.fichier, sha256: entry.sha256.toLowerCase(), bytes: Number(entry.taille) };
}

export function tobyPlatform(platform = process.platform, arch = process.arch): TobyPlatform | undefined {
  if (platform === 'darwin' && arch === 'arm64') return 'macos';
  if (platform === 'linux' && arch === 'x64') return 'linux';
  if (platform === 'win32' && (arch === 'x64' || arch === 'arm64')) return 'windows';
}

type Release = Awaited<ReturnType<typeof tobyRelease>>;
type InstallState = {
  status: 'downloading' | 'installing' | 'done' | 'error';
  got: number;
  total: number;
  version?: string;
  error?: string;
  upToDate?: boolean;
};

/** Stage the entire package, including its networks and auxiliary engines.
 * The existing version stays usable until the new executable passes a UCI search. */
export async function installTobyPackage(lib: Library, platform: TobyPlatform, release: Release, archive: string) {
  if (!Number.isSafeInteger(release.bytes) || release.bytes <= 0 ||
      fs.statSync(archive).size !== release.bytes || await sha256(archive) !== release.sha256)
    throw new Error('Toby archive verification failed.');
  const base = path.join(lib.settings.databasesDir, 'engines', 'Toby');
  fs.mkdirSync(base, { recursive: true });
  const staging = fs.mkdtempSync(path.join(base, '.install-'));
  const target = path.join(base, release.version);
  const filename = platform === 'windows' ? 'toby.exe' : 'toby';
  let promoted = false;
  try {
    await extractArchive(archive, staging);
    const root = path.join(staging, platform === 'macos' ? 'Toby Chess' : 'Toby');
    const exe = path.join(root, filename);
    const stockfish = path.join(root, 'stockfish', platform === 'windows' ? 'stockfish.exe' : 'stockfish');
    if (![exe, stockfish, path.join(root, 'nets', 'toby2_b.pt')].every(file => fs.existsSync(file)))
      throw new Error('Incomplete Toby package.');
    if (platform !== 'windows') {
      makeExecutable(exe);
      makeExecutable(stockfish);
      const lc0 = path.join(root, 'lc0', 'lc0');
      if (fs.existsSync(lc0)) makeExecutable(lc0);
    }
    const identity = await probeEngine(exe, [], { search: true, startupTimeoutMs: TOBY_STARTUP_MS });
    if (!/^Toby\b/i.test(identity.name)) throw new Error('Unexpected UCI engine.');
    if (fs.existsSync(target)) throw new Error('Toby version directory already exists.');
    fs.renameSync(root, target);
    promoted = true;
    await addEngine(lib, path.join(target, filename), { identity, id: TOBY_ID });
  } catch (error) {
    if (promoted) fs.rmSync(target, { recursive: true, force: true });
    throw error;
  } finally {
    fs.rmSync(staging, { recursive: true, force: true });
  }
}

/** A provisional block, a truncated block or a different SAN must never be shown as a prediction. */
export function tobyMoves(fen: string, lines: string[]): Record<string, number> {
  const pos = Position.fromFen(fen);
  let block: { stage: string; count: number; moves: Record<string, number> } | undefined;
  let result: Record<string, number> | undefined;
  for (const line of lines) {
    const begin = /^info string toby begin stage (\d+) final ([01]) moves (\d+)\b/.exec(line);
    if (begin) {
      block = begin[2] === '1' ? { stage: begin[1], count: Number(begin[3]), moves: {} } : undefined;
      continue;
    }
    if (!block) continue;
    const end = /^info string toby end stage (\d+) final 1$/.exec(line);
    if (end) {
      if (end[1] === block.stage && Object.keys(block.moves).length === block.count) result = block.moves;
      block = undefined;
      continue;
    }
    if (!line.startsWith('info string toby move ')) continue;
    const entry = /^info string toby move ([a-h][1-8][a-h][1-8][qrbn]?) san (\S+) prob (\d+(?:\.\d+)?)\b/.exec(line);
    const move = entry && pos.parseUci(entry[1]);
    if (!entry || !move || pos.san(move) !== entry[2] || Number(entry[3]) > 1 || entry[1] in block.moves) {
      block = undefined;
      continue;
    }
    block.moves[entry[1]] = Number(entry[3]);
  }
  if (!result || !Object.keys(result).length) throw new HttpError(502, 'Toby did not return a complete prediction.');
  return result;
}

export function tobyProfile(lib: Library): TobyProfile | undefined {
  const cfg = lib.settings.engines.find(e => e.id === TOBY_ID);
  if (!cfg) return;
  const options = { ...tobyDefaults, ...cfg.options };
  return {
    whiteRating: Number(options['White Rating']), blackRating: Number(options['Black Rating']),
    timeControl: String(options['Time Control']), source: String(options['Rating Source']),
  };
}

export async function predictToby(analysis: AnalysisManager, fen: string, profile: TobyProfile): Promise<TobyPrediction> {
  const pos = Position.fromFen(fen);
  if (pos.chess960 || pos.status() !== 'ongoing') throw new HttpError(400, 'Unsupported position.');
  const lines: string[] = [];
  // A depth-limited analysis delivers per-move data. A clocked search can omit it.
  await analysis.evaluate(TOBY_ID, pos.fen(), { depth: 1 }, {
    'White Rating': profile.whiteRating, 'Black Rating': profile.blackRating,
    'Rating Source': profile.source, 'Time Control': profile.timeControl,
    Display: 'Full', 'Provisional Lines': false, Deepening: false,
  }, false, 500, undefined, line => {
    if (line.startsWith('info string toby ')) lines.push(line);
  }, 'toby-policy');
  return { ...profile, fen: pos.fen(), moves: tobyMoves(pos.fen(), lines) };
}

export function registerToby(router: Router, lib: Library, analysis: AnalysisManager) {
  const local = tobyPlatform();
  let state: InstallState | null = null;
  const installed = () => lib.settings.engines.find(e => e.id === TOBY_ID);
  router.get('/api/toby', () => ({ state, platform: local, installed: Boolean(installed()) }));
  router.post('/api/toby/install', () => {
    if (!local) throw new HttpError(400, 'No Toby package for this platform.');
    if (state?.status === 'downloading' || state?.status === 'installing') return state;
    const job: InstallState = { status: 'downloading', got: 0, total: 0 };
    state = job;
    const emit = () => router.broadcast('tobyDownload', job);
    void (async () => {
      try {
        const release = await tobyRelease(local);
        job.version = release.version;
        const current = installed();
        const target = path.join(lib.settings.databasesDir, 'engines', 'Toby', release.version);
        if (current && path.dirname(current.path) === target && fs.existsSync(current.path)) {
          job.upToDate = true;
        } else {
          const dir = path.join(lib.settings.databasesDir, '_downloads');
          fs.mkdirSync(dir, { recursive: true });
          const file = path.join(dir, 'Toby-' + local + '-' + release.version + '.zip');
          let last = 0;
          await download(release.url, file, new AbortController().signal, (got, total) => {
            job.got = got;
            job.total = total || release.bytes;
            if (Date.now() - last >= 400) { last = Date.now(); emit(); }
          });
          job.status = 'installing';
          emit();
          try {
            await installTobyPackage(lib, local, release, file);
            await analysis.closePlayScope('toby-policy', TOBY_ID, false);
          } finally {
            fs.rmSync(file, { force: true });
          }
        }
        job.status = 'done';
      } catch (err) {
        job.status = 'error';
        job.error = (err as Error).message;
      }
      emit();
    })();
    return job;
  });
  router.post('/api/toby/download/:platform', async req => {
    const platform = tobyPlatforms.find(p => p === req.params.platform);
    if (!platform) throw new HttpError(400, 'Unknown platform.');
    const release = await tobyRelease(platform);
    openExternal(release.url);
    return { version: release.version };
  });
  // Keep the search independent of Elo. All displayed moves share one MultiPV
  // search, and the engine already reports scores from White's perspective.
  router.post('/api/opening/stockfish', async (req): Promise<OpeningEvaluation> => {
    const { fen, moves } = req.body ?? {};
    if (typeof fen !== 'string' || fen.length > 120 || !Array.isArray(moves) || !moves.length || moves.length > 218)
      throw new HttpError(400, 'Invalid opening request.');
    const pos = Position.fromFen(fen);
    const legal = new Set(pos.legalMoves().map(move => pos.moveToUci(move)));
    if (pos.chess960 || pos.status() !== 'ongoing' || new Set(moves).size !== moves.length ||
        moves.some(move => !legal.has(move))) throw new HttpError(400, 'Invalid opening moves.');
    const stockfish = openingStockfish(lib.settings.engines, lib.settings.defaultEngine);
    if (!stockfish) throw new HttpError(404, 'Stockfish is not installed.');
    // A timed search can end halfway through an iteration. Keep the last
    // complete set at one depth instead of mixing partial or bounded scores.
    let scores: OpeningEvaluation['scores'] = {};
    let batch: OpeningEvaluation['scores'] = {};
    let depth = 0;
    await analysis.evaluate(stockfish.id, pos.fen(), { movetime: 650, searchmoves: moves },
      { UCI_LimitStrength: false, 'Skill Level': 20 }, false, moves.length, undefined, raw => {
      if (!raw.startsWith('info ') || !raw.includes(' pv ')) return;
      const line = parseInfo(raw, pos, pos.turn === 0);
      if (!line || line.bound || line.depth < 1) return;
      const uci = line.uci[0];
      const value = line.mate ?? line.cp;
      if (!moves.includes(uci) || value === null || !Number.isSafeInteger(value)) return;
      if (line.depth !== depth) {
        depth = line.depth;
        batch = {};
      }
      batch[uci] = { type: line.mate === null ? 'cp' : 'mate', value, depth };
      if (Object.keys(batch).length === moves.length) scores = batch;
    }, 'opening');
    return { fen: pos.fen(), scores };
  });
  router.post('/api/toby/position', async (req): Promise<TobyPrediction> => {
    const profile = tobyProfile(lib);
    if (!profile) throw new HttpError(404, 'Toby is not installed.');
    const pos = Position.fromFen(String(req.body?.fen ?? ''));
    const rating = req.body?.replyRating;
    if (rating !== undefined) {
      if (!Number.isInteger(rating) || rating < 1 || rating > 3600) throw new HttpError(400, 'Invalid rating.');
      // Only the player who is about to reply changes strength. The saved
      // profile and the other player's rating stay independent of this request.
      profile[pos.turn === 0 ? 'whiteRating' : 'blackRating'] = rating;
    }
    return predictToby(analysis, pos.fen(), profile);
  });
}
