/**
 * Local Offline Whisper Manager (`whisper.cpp` warm `whisper-server` + 1-click optional downloader).
 * - 100% local, zero cloud API keys, zero HTTP 429 quota limits, zero ffmpeg dependency (accepts 16kHz mono WAV).
 * - Stores binary + GGML models inside `<APP_DIR>/whisper/` (`bin/` + `models/`).
 * - Launches `whisper-server` lazily on first voice turn on `127.0.0.1:<ephemeralPort>`, keeps it warm for fast
 *   ~0.3-0.7s transcriptions, and shuts it down cleanly after 10 min idle or on server exit.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { Position } from '../../core/chess.ts';
import { download, extractArchive, makeExecutable } from '../downloads.ts';
import { APP_DIR, ensureDir } from '../paths.ts';
import { sha256 } from '../about.ts';
import { buildMacWhisper, macBuildWarnings } from './whisperMac.ts';

export type WhisperModelId = 'small' | 'turbo';

export interface WhisperModelSpec {
  id: WhisperModelId;
  file: string;
  url: string;
  sizeMb: number;
  bytes: number;
  sha256: string;
  labelEl: string;
  labelEn: string;
  descEl: string;
  descEn: string;
}

export const WHISPER_RELEASE_TAG = 'b5907';

export const WHISPER_MODELS: readonly WhisperModelSpec[] = [
  {
    id: 'small',
    file: 'ggml-small-q5_1.bin',
    url: 'https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-small-q5_1.bin',
    sizeMb: 181,
    bytes: 190_085_487,
    sha256: 'ae85e4a935d7a567bd102fe55afc16bb595bdb618e11b2fc7591bc08120411bb',
    labelEl: 'Whisper Small (~181 MB)',
    labelEn: 'Whisper Small (~181 MB)',
    descEl: 'Μικρότερο μοντέλο για ελληνικά, αγγλικά και γερμανικά.',
    descEn: 'Smaller model for Greek, English and German.',
  },
  {
    id: 'turbo',
    file: 'ggml-large-v3-turbo-q5_0.bin',
    url: 'https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-large-v3-turbo-q5_0.bin',
    sizeMb: 547,
    bytes: 574_041_195,
    sha256: '394221709cd5ad1f40c46e6031ca61bce88931e6e088c188294c6d5a55ffa7e2',
    labelEl: 'Whisper Large v3 Turbo (~547 MB)',
    labelEn: 'Whisper Large v3 Turbo (~547 MB)',
    descEl: 'Μεγαλύτερο μοντέλο για ελληνικά, αγγλικά και γερμανικά.',
    descEn: 'Larger model for Greek, English and German.',
  },
];

const WHISPER_BIN_ASSETS: Record<string, { name: string; url: string; sha256: string }> = {
  'win32-x64': {
    name: 'whisper-bin-x64.zip',
    sha256: 'ecca07b277d943e9b9f4712856a144b857271a6b333104e511e1988e80db582b',
    url: `https://github.com/ggml-org/whisper.cpp/releases/download/${WHISPER_RELEASE_TAG}/whisper-bin-x64.zip`,
  },
  'win32-arm64': {
    name: 'whisper-bin-win-cpu-arm64.zip',
    sha256: '4e522946827dcbc517d3cd7ee8d6cfe760e8143076924ac8513622694aa3ccfd',
    url: `https://github.com/ggml-org/whisper.cpp/releases/download/${WHISPER_RELEASE_TAG}/whisper-bin-win-cpu-arm64.zip`,
  },
  'linux-x64': {
    name: 'whisper-bin-ubuntu-x64.tar.gz',
    sha256: 'a6199027fe5b4239c84171d2bca4c0ff44ec86a515494d5a39b237b212d429bd',
    url: `https://github.com/ggml-org/whisper.cpp/releases/download/${WHISPER_RELEASE_TAG}/whisper-bin-ubuntu-x64.tar.gz`,
  },
  'linux-arm64': {
    name: 'whisper-bin-ubuntu-arm64.tar.gz',
    sha256: 'da2e86ac058e1db0281167355428665b82c0d92e4506d186a3894bec55ceefef',
    url: `https://github.com/ggml-org/whisper.cpp/releases/download/${WHISPER_RELEASE_TAG}/whisper-bin-ubuntu-arm64.tar.gz`,
  },
};

export interface WhisperDownloadState {
  status: 'downloading_bin' | 'extracting' | 'building' | 'downloading_model' | 'done' | 'error' | 'cancelled';
  model: WhisperModelId;
  got: number;
  total: number;
  error?: string;
}

export interface WhisperStatus {
  supported: boolean;
  warnings: string[];
  binaryInstalled: boolean;
  installedModels: WhisperModelId[];
  activeModel: WhisperModelId | null;
  ready: boolean;
  running: boolean;
  download: WhisperDownloadState | null;
  models: Array<{
    id: WhisperModelId;
    labelEl: string;
    labelEn: string;
    descEl: string;
    descEn: string;
    sizeMb: number;
    installed: boolean;
  }>;
}

const IDLE_SHUTDOWN_MS = 10 * 60 * 1000;
const appleSilicon = process.platform === 'darwin' && process.arch === 'arm64';
const STARTUP_TIMEOUT_MS = 30_000;

const WHISPER_HALLUCINATION_RE =
  /\[(?:blank_audio|music|sound|applause|laughter|inaudible|silence|noise|clicking|typing|coughing|sigh|bell|ringing)\]|\((?:music|silence|inaudible|applause|laughter|sighs?|coughs?|noise|background\s+noise|static|clicking|beeping|foreign)\)|♪+/gi;

/** Strip common Whisper silence hallucination markers while keeping real spoken words intact. */
export function cleanWhisperTranscript(raw: string): string {
  const cleaned = raw
    .replace(WHISPER_HALLUCINATION_RE, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned || /^[.\s,!?;:\-\u2013\u2014\u2026]+$/.test(cleaned)) return '';
  // Guard against classic Whisper silence hallucinations on pure room noise
  if (/^(?:thank\s+you\.?|thanks\s+for\s+watching\.?|you\.?|bye\.?|ευχαριστώ\.?)$/i.test(cleaned)) {
    return '';
  }
  return cleaned;
}

function findFileRecursive(dir: string, match: (name: string) => boolean): string | null {
  if (!fs.existsSync(dir)) return null;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) {
      const found = findFileRecursive(full, match);
      if (found) return found;
    } else if (match(e.name)) {
      return full;
    }
  }
  return null;
}

function findSystemWhisperServer(): string | null {
  const exe = process.platform === 'win32' ? 'whisper-server.exe' : 'whisper-server';
  const extraDirs =
    process.platform === 'darwin'
      ? ['/opt/homebrew/bin', '/usr/local/bin']
      : process.platform === 'linux'
        ? ['/usr/local/bin', '/usr/bin']
        : [];
  const pathDirs = (process.env.PATH ?? '').split(path.delimiter).filter(Boolean);
  for (const dir of [...extraDirs, ...pathDirs]) {
    const candidate = path.join(dir, exe);
    if (fs.existsSync(candidate)) return candidate;
  }
  return null;
}

function pickFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      srv.close(() => {
        if (port > 0) resolve(port);
        else reject(new Error('Could not allocate free localhost port for Whisper'));
      });
    });
  });
}

/**
 * Build a board-aware Whisper decoder prompt biased toward the actual legal moves of the open position
 * so acoustically similar files (`b`, `e`, `p`, `d`, `c`, `g`) decode cleanly to real legal SANs.
 */
export function buildWhisperChessPrompt(langHint?: string, fen?: string): string {
  let legalHint = '';
  if (fen) {
    try {
      const pos = Position.fromFen(fen);
      const sans = pos.legalMoves().map((m) => pos.san(m));
      // Prioritize central pawn moves, castling, captures, and piece moves
      const scored = sans.sort((a, b) => {
        const score = (s: string) =>
          /^[decf][45]$/.test(s)
            ? 4
            : /^O-O/.test(s) || /^[NBRQK]/.test(s)
              ? 3
              : s.includes('x')
                ? 2
                : 1;
        return score(b) - score(a);
      });
      if (scored.length) {
        const moves = scored.slice(0, 26);
        legalHint = langHint === 'de' ? 'Legale Züge: ' + moves.map(san =>
          san.replace(/[KQRBN]/g, piece => ({ K: 'K', Q: 'D', R: 'T', B: 'L', N: 'S' })[piece]!)).join(', ') + '. '
          : `Legal moves: ${moves.join(', ')}. `;
      }
    } catch {
      // ignore invalid FEN
    }
  }
  if (langHint === 'de') {
    return `${legalHint}Schach. Springer, Läufer, Turm, Dame, König und Bauer. Kurze und lange Rochade. Stockfish, Repertoire, Eröffnungsbuch, Datenbank, Endspiel. Die Stellung analysieren. Das Mikrofon ausschalten.`;
  }
  if (langHint === 'el') {
    return `${legalHint}Σκακιστικές κινήσεις και εντολές: e4, d4, c4, b4, e5, c5, Nf3, Nc6, Bc4, Bb5, O-O, O-O-O, άλογο, αξιωματικός, πύργος, βασίλισσα, βασιλιάς, μικρό ροκέ, Stockfish, Leela, Maia, βάση, ρεπερτόριο, ανάλυση, φινάλε, κλείσε το μικρόφωνο.`;
  }
  return `${legalHint}Chess moves and commands: e4, d4, c4, b4, e5, c5, Nf3, Nc6, Bc4, Bb5, Qxd4, O-O, O-O-O, knight, bishop, rook, queen, king, castling, Stockfish, Leela, Maia, repertoire, database, endgame, full analysis, stop listening.`;
}

export class WhisperManager {
  private readonly rootDir: string;
  private readonly binDir: string;
  private readonly modelsDir: string;
  private readonly cfgPath: string;
  private activeModel: WhisperModelId | null = null;
  private downloadState: WhisperDownloadState | null = null;
  private downloadAbort: AbortController | null = null;
  private proc: ChildProcess | null = null;
  private procPort = 0;
  private procModel: WhisperModelId | null = null;
  private startingPromise: Promise<number> | null = null;
  private idleTimer: ReturnType<typeof setTimeout> | null = null;
  private queue: Promise<unknown> = Promise.resolve();
  private onStatusChange?: (status: WhisperStatus) => void;

  constructor(opts?: { dir?: string; onStatusChange?: (status: WhisperStatus) => void }) {
    this.rootDir = opts?.dir ?? path.join(APP_DIR, 'whisper');
    this.binDir = path.join(this.rootDir, 'bin');
    this.modelsDir = path.join(this.rootDir, 'models');
    this.cfgPath = path.join(this.rootDir, 'config.json');
    this.onStatusChange = opts?.onStatusChange;
    this.activeModel = this.loadActiveModel();
  }

  private loadActiveModel(): WhisperModelId | null {
    try {
      if (fs.existsSync(this.cfgPath)) {
        const raw = JSON.parse(fs.readFileSync(this.cfgPath, 'utf8')) as { activeModel?: string };
        if (raw.activeModel === 'small' || raw.activeModel === 'turbo') {
          if (this.hasModelFile(raw.activeModel)) return raw.activeModel;
        }
      }
    } catch {
      // ignore corrupted config
    }
    const installed = this.installedModels();
    return installed.includes('turbo') ? 'turbo' : installed[0] ?? null;
  }

  private saveActiveModel(model: WhisperModelId | null): void {
    try {
      ensureDir(this.rootDir);
      fs.writeFileSync(this.cfgPath, JSON.stringify({ activeModel: model }, null, 2) + '\n', 'utf8');
    } catch {
      // non-fatal
    }
  }

  private binaryPath(): string | null {
    const exeName = process.platform === 'win32' ? 'whisper-server.exe' : 'whisper-server';
    const local = findFileRecursive(this.binDir, (n) => n.toLowerCase() === exeName.toLowerCase());
    if (local) return local;
    return findSystemWhisperServer();
  }

  private modelSpec(id: WhisperModelId): WhisperModelSpec {
    return WHISPER_MODELS.find((m) => m.id === id) ?? WHISPER_MODELS[0];
  }

  private modelPath(id: WhisperModelId): string {
    return path.join(this.modelsDir, this.modelSpec(id).file);
  }

  private hasModelFile(id: WhisperModelId): boolean {
    const p = this.modelPath(id);
    try {
      return fs.statSync(p).size === this.modelSpec(id).bytes;
    } catch {
      return false;
    }
  }

  installedModels(): WhisperModelId[] {
    return WHISPER_MODELS.filter((m) => this.hasModelFile(m.id)).map((m) => m.id);
  }

  private requirements() {
    if (this.binaryPath()) return [];
    if (appleSilicon) return macBuildWarnings();
    if (WHISPER_BIN_ASSETS[`${process.platform}-${process.arch}`]) return [];
    return ['An executable whisper-server is required for this platform.'];
  }

  isPlatformSupported(): boolean {
    return this.requirements().length === 0;
  }

  isReady(): boolean {
    const bin = this.binaryPath();
    if (!bin) return false;
    const active = this.activeModel && this.hasModelFile(this.activeModel) ? this.activeModel : this.installedModels()[0] ?? null;
    if (active && active !== this.activeModel) this.activeModel = active;
    return Boolean(active);
  }

  getStatus(): WhisperStatus {
    const installed = this.installedModels();
    const active = this.activeModel && installed.includes(this.activeModel) ? this.activeModel : installed[0] ?? null;
    const binaryInstalled = Boolean(this.binaryPath());
    const warnings = this.requirements();
    return {
      supported: !warnings.length,
      warnings,
      binaryInstalled,
      installedModels: installed,
      activeModel: active,
      ready: binaryInstalled && Boolean(active),
      running: Boolean(this.proc && !this.proc.killed && this.procPort > 0),
      download: this.downloadState ? { ...this.downloadState } : null,
      models: WHISPER_MODELS.map((m) => ({
        id: m.id,
        labelEl: m.labelEl,
        labelEn: m.labelEn,
        descEl: m.descEl,
        descEn: m.descEn,
        sizeMb: m.sizeMb,
        installed: installed.includes(m.id),
      })),
    };
  }

  private emitStatus(): void {
    this.onStatusChange?.(this.getStatus());
  }

  selectModel(model: WhisperModelId): WhisperStatus {
    if (!this.hasModelFile(model)) {
      throw new Error(`Το μοντέλο Whisper "${model}" δεν είναι εγκατεστημένο.`);
    }
    if (this.activeModel !== model) {
      this.activeModel = model;
      this.saveActiveModel(model);
      this.stopServer();
    }
    const status = this.getStatus();
    this.emitStatus();
    return status;
  }

  startInstall(model: WhisperModelId = 'small'): WhisperStatus {
    if (
      this.downloadState &&
      (this.downloadState.status === 'downloading_bin' ||
        this.downloadState.status === 'extracting' ||
        this.downloadState.status === 'building' ||
        this.downloadState.status === 'downloading_model')
    ) {
      return this.getStatus();
    }

    const binAsset = WHISPER_BIN_ASSETS[`${process.platform}-${process.arch}`];
    const warnings = this.requirements();
    if (warnings.length) {
      this.downloadState = { status: 'error', model, got: 0, total: 0, error: warnings.join(' ') };
      this.emitStatus();
      return this.getStatus();
    }

    const ac = new AbortController();
    this.downloadAbort = ac;
    this.downloadState = { status: this.binaryPath() ? 'downloading_model' : 'downloading_bin', model, got: 0, total: 0 };
    this.emitStatus();

    const spec = this.modelSpec(model);
    let lastEmit = 0;
    const emitThrottled = () => {
      const now = Date.now();
      if (now - lastEmit > 350) {
        lastEmit = now;
        this.emitStatus();
      }
    };

    void (async () => {
      const tmpDir = path.join(this.rootDir, '_tmp');
      try {
        ensureDir(this.rootDir);
        ensureDir(this.modelsDir);
        const disk = fs.statfsSync(this.rootDir);
        const required = (this.hasModelFile(model) ? 0 : spec.bytes) + (this.binaryPath() ? 0 : 256 * 1024 * 1024);
        if (disk.bavail * disk.bsize < required) throw Error('Not enough free space for Whisper.');

        // Apple Silicon builds the server locally. Other supported platforms
        // use their existing binary packages.
        if (!this.binaryPath() && appleSilicon) {
          ensureDir(tmpDir);
          const executable = await buildMacWhisper(tmpDir, ac.signal, (got, total) => {
            if (this.downloadState) {
              this.downloadState.got = got;
              this.downloadState.total = total;
            }
            emitThrottled();
          }, () => {
            this.downloadState = { status: 'building', model, got: 0, total: 0 };
            this.emitStatus();
          });
          ac.signal.throwIfAborted();
          ensureDir(this.binDir);
          fs.renameSync(executable, path.join(this.binDir, 'whisper-server'));
        } else if (!this.binaryPath() && binAsset) {
          this.downloadState = { status: 'downloading_bin', model, got: 0, total: 0 };
          this.emitStatus();
          const archive = path.join(this.rootDir, binAsset.name);
          await download(binAsset.url, archive, ac.signal, (got, total) => {
            if (this.downloadState) {
              this.downloadState.got = got;
              this.downloadState.total = total;
            }
            emitThrottled();
          });

          if (await sha256(archive) !== binAsset.sha256) {
            fs.rmSync(archive, { force: true });
            throw Error('Whisper server package verification failed.');
          }
          ac.signal.throwIfAborted();
          this.downloadState = { status: 'extracting', model, got: 0, total: 0 };
          this.emitStatus();
          fs.rmSync(tmpDir, { recursive: true, force: true });
          await extractArchive(archive, tmpDir);
          fs.rmSync(archive, { force: true });

          const exeName = process.platform === 'win32' ? 'whisper-server.exe' : 'whisper-server';
          const extractedExe = findFileRecursive(tmpDir, (n) => n.toLowerCase() === exeName.toLowerCase());
          if (!extractedExe) {
            throw new Error('Δεν βρέθηκε το whisper-server μέσα στο αρχείο λήψης.');
          }
          ac.signal.throwIfAborted();
          this.stopServer();
          fs.rmSync(this.binDir, { recursive: true, force: true, maxRetries: 3 });
          await fs.promises.cp(path.dirname(extractedExe), this.binDir, { recursive: true });
          const installedExe = findFileRecursive(this.binDir, (n) => n.toLowerCase() === exeName.toLowerCase());
          if (installedExe) makeExecutable(installedExe);
          fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 3 });
        }

        // Step 2: Download selected GGML model if missing
        const targetModel = this.modelPath(model);
        if (!this.hasModelFile(model)) {
          this.downloadState = { status: 'downloading_model', model, got: 0, total: spec.bytes };
          this.emitStatus();
          const staged = targetModel + '.download';
          await download(spec.url, staged, ac.signal, (got, total) => {
            if (this.downloadState) {
              this.downloadState.got = got;
              this.downloadState.total = total || spec.bytes;
            }
            emitThrottled();
          });
          if (fs.statSync(staged).size !== spec.bytes || await sha256(staged) !== spec.sha256) {
            fs.rmSync(staged, { force: true });
            throw Error('Whisper model verification failed.');
          }
          ac.signal.throwIfAborted();
          fs.renameSync(staged, targetModel);
        }

        ac.signal.throwIfAborted();
        this.activeModel = model;
        this.saveActiveModel(model);
        this.stopServer();
        this.downloadState = { status: 'done', model, got: spec.bytes, total: spec.bytes };
      } catch (err) {
        if (this.downloadAbort !== ac) return;
        this.downloadState = {
          status: ac.signal.aborted ? 'cancelled' : 'error',
          model,
          got: 0,
          total: 0,
          error: ac.signal.aborted ? undefined : (err as Error).message,
        };
      } finally {
        if (this.downloadAbort === ac) this.downloadAbort = null;
        try {
          fs.rmSync(tmpDir, { recursive: true, force: true });
        } catch {
          // ignore
        }
        this.emitStatus();
      }
    })();

    return this.getStatus();
  }

  cancelInstall(): WhisperStatus {
    if (this.downloadAbort) {
      this.downloadAbort.abort();
    }
    return this.getStatus();
  }

  uninstall(): WhisperStatus {
    this.cancelInstall();
    this.downloadAbort = null;
    this.stopServer();
    try {
      fs.rmSync(this.rootDir, { recursive: true, force: true, maxRetries: 3 });
    } catch {
      // ignore if a file is briefly locked
    }
    this.activeModel = null;
    this.downloadState = null;
    const st = this.getStatus();
    this.emitStatus();
    return st;
  }

  private resetIdleTimer(): void {
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.idleTimer = setTimeout(() => {
      this.stopServer();
      this.emitStatus();
    }, IDLE_SHUTDOWN_MS);
    this.idleTimer.unref?.();
  }

  stopServer(): void {
    if (this.idleTimer) {
      clearTimeout(this.idleTimer);
      this.idleTimer = null;
    }
    if (this.proc) {
      try {
        this.proc.kill();
      } catch {
        // ignore
      }
      this.proc = null;
    }
    this.procPort = 0;
    this.procModel = null;
    this.startingPromise = null;
  }

  close(): void {
    this.cancelInstall();
    this.stopServer();
  }

  private async ensureServerRunning(): Promise<number> {
    const bin = this.binaryPath();
    if (!bin) throw new Error('Το τοπικό Whisper δεν είναι εγκατεστημένο.');
    const model = this.activeModel && this.hasModelFile(this.activeModel) ? this.activeModel : this.installedModels()[0] ?? null;
    if (!model) throw new Error('Δεν υπάρχει εγκατεστημένο μοντέλο Whisper.');
    this.activeModel = model;

    if (this.proc && !this.proc.killed && this.procPort > 0 && this.procModel === model) {
      this.resetIdleTimer();
      return this.procPort;
    }

    if (this.startingPromise && this.procModel === model) {
      return this.startingPromise;
    }

    this.stopServer();
    this.procModel = model;
    this.startingPromise = (async () => {
      const port = await pickFreePort();
      const threads = Math.min(8, Math.max(2, os.cpus().length - 1));
      const modelFile = this.modelPath(model);
      const cwd = path.dirname(bin);
      const env = { ...process.env };
      if (process.platform === 'linux') {
        env.LD_LIBRARY_PATH = [cwd, path.join(cwd, '..', 'lib'), env.LD_LIBRARY_PATH].filter(Boolean).join(':');
      }

      const child = spawn(
        bin,
        ['-m', modelFile, '--host', '127.0.0.1', '--port', String(port), '-t', String(threads), '--no-timestamps'],
        {
          cwd,
          env,
          stdio: ['ignore', 'pipe', 'pipe'],
          windowsHide: true,
        },
      );
      this.proc = child;
      this.procPort = port;

      let stderrTail = '';
      child.stderr?.on('data', (chunk: Buffer) => {
        stderrTail = (stderrTail + chunk.toString('utf8')).slice(-800);
      });

      let exited = false;
      let exitCode: number | null = null;
      child.once('exit', (code) => {
        exited = true;
        exitCode = code;
        if (this.proc === child) {
          this.proc = null;
          this.procPort = 0;
          this.procModel = null;
        }
      });

      const deadline = Date.now() + STARTUP_TIMEOUT_MS;
      while (Date.now() < deadline) {
        if (exited) {
          throw new Error(`Το whisper-server τερμάτισε πρόωρα (code ${exitCode ?? '?'}): ${stderrTail.trim() || 'άγνωστο σφάλμα'}`);
        }
        try {
          const res = await fetch(`http://127.0.0.1:${port}/health`, { signal: AbortSignal.timeout(1000) });
          if (res.ok || res.status === 404) {
            this.resetIdleTimer();
            this.emitStatus();
            return port;
          }
        } catch {
          // still loading model into RAM
        }
        await new Promise((r) => setTimeout(r, 200));
      }

      this.stopServer();
      throw new Error('Το τοπικό Whisper άργησε να ξεκινήσει (timeout).');
    })();

    try {
      return await this.startingPromise;
    } finally {
      this.startingPromise = null;
    }
  }

  /**
   * Transcribe a 16kHz mono PCM WAV buffer via the warm local `whisper-server` process.
   * Serialized via an internal queue so overlapping voice chunks never race or stall.
   */
  transcribeWav(wavBytes: Uint8Array, langHint?: string, fen?: string): Promise<{ text: string; rawText: string; engine: string }> {
    const run = async () => {
      const port = await this.ensureServerRunning();
      const form = new FormData();
      const copy = new Uint8Array(wavBytes.byteLength);
      copy.set(wavBytes);
      form.append('file', new Blob([copy.buffer], { type: 'audio/wav' }), 'speech.wav');
      form.append('response_format', 'json');
      form.append('temperature', '0.0');
      form.append('language', langHint === 'el' || langHint === 'en' || langHint === 'de' ? langHint : 'auto');
      form.append('prompt', buildWhisperChessPrompt(langHint, fen));

      const res = await fetch(`http://127.0.0.1:${port}/inference`, {
        method: 'POST',
        body: form,
        signal: AbortSignal.timeout(45_000),
      });
      if (!res.ok) {
        const errText = await res.text().catch(() => '');
        throw new Error(`Whisper server HTTP ${res.status}: ${errText.slice(0, 200)}`);
      }
      const data = (await res.json()) as { text?: string };
      this.resetIdleTimer();
      const rawText = String(data.text ?? '').trim();
      const text = cleanWhisperTranscript(rawText);
      return {
        text,
        rawText,
        engine: `whisper-local (${this.activeModel ?? 'small'})`,
      };
    };

    const next = this.queue.then(run, run);
    this.queue = next.catch(() => {});
    return next;
  }

  transcribeBase64(audioBase64: string, langHint?: string, fen?: string): Promise<{ text: string; rawText: string; engine: string }> {
    const cleanB64 = audioBase64.replace(/^data:[^;]+;base64,/, '').trim();
    const buf = Buffer.from(cleanB64, 'base64');
    if (buf.byteLength < 64) {
      return Promise.resolve({ text: '', rawText: '', engine: `whisper-local (${this.activeModel ?? 'small'})` });
    }
    return this.transcribeWav(new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength), langHint, fen);
  }
}
