/**
 * OCR των Windows 10/11 (Windows.Media.Ocr) και απόδοση σελίδων PDF (Windows.Data.Pdf), χωρίς λήψεις: ένα
 * PowerShell (`ocr.ps1`) που μένει ανοιχτό και παίρνει εντολές μία-μία, άρα πρόοδος ανά σελίδα και ακύρωση με
 * τερματισμό της διεργασίας. Το script περνά ως -EncodedCommand (όπως ο διάλογος αρχείων), ώστε να μην το
 * εμποδίζει η πολιτική εκτέλεσης scripts. Μόνο στα Windows (`winOcrAvailable`): σε Linux / macOS δεν ξεκινά ποτέ
 * PowerShell και οι σκαναρισμένες σελίδες διαβάζονται μόνο με τον αναγνώστη `ppocr.ts`.
 */
// Νέα επέκταση: στο macOS χρησιμοποιείται εγγενές Vision/PDFKit, χωρίς PowerShell.
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { psQuote } from '../psQuote.ts';

export interface OcrWord {
  x: number;
  y: number;
  w: number;
  h: number;
  text: string;
}

export interface OcrPage {
  page: number;
  /** διαστάσεις της εικόνας σε pixel */
  w: number;
  h: number;
  /** γραμμές κειμένου, η καθεμιά με τις λέξεις της (χωρίς OCR: κενό) */
  lines: OcrWord[][];
  error?: string;
}

/** Το OCR των Windows (και η απόδοση σελίδων του) υπάρχει μόνο στα Windows. */
export const winOcrAvailable = (platform: NodeJS.Platform = process.platform): boolean => platform === 'win32';
export const systemOcrAvailable = (platform: NodeJS.Platform = process.platform): boolean => platform === 'win32' || platform === 'darwin';
/** A source checkout needs a built native helper; packaged apps carry one beside this module. */
export const ocrRuntimeAvailable = (platform: NodeJS.Platform = process.platform): boolean =>
  platform === 'win32' || (platform === 'darwin' && (
    fs.existsSync(fileURLToPath(new URL('./macos-ocr', import.meta.url))) ||
    fs.existsSync(fileURLToPath(new URL(`../../../../.tools/macos-ocr-${process.arch}`, import.meta.url)))
  ));

type Raw = { page?: number; w?: number; h?: number; lines?: Array<Array<[number, number, number, number, string]>>; error?: string; pages?: number; lang?: string };

export interface OcrOptions {
  timeoutMs?: number;
  startupTimeoutMs?: number;
}

export class SystemOcr {
  private p!: ChildProcessWithoutNullStreams;
  private buf = '';
  private waiting: Array<{ resolve: (r: Raw) => void; reject: (e: Error) => void; timer: ReturnType<typeof setTimeout> }> = [];
  private dead: Error | null = null;
  private stopped = false;
  private startup: Promise<{ pages: number; lang: string }>;
  private queue: Promise<unknown> = Promise.resolve();
  private pdf: string | null;
  private lang: string;
  private options: OcrOptions;
  /** σελίδες του PDF και γλώσσα του OCR, μόλις ξεκινήσει */
  readonly ready: Promise<{ pages: number; lang: string }>;

  constructor(pdf: string | null, lang = 'en-US', options: OcrOptions = {}) {
    if (!systemOcrAvailable()) throw new Error('System OCR is available only on Windows and macOS');
    this.pdf = pdf;
    this.lang = lang;
    this.options = options;
    this.ready = this.startup = this.start();
    // Callers may go straight to render/ocr instead of awaiting ready separately.
    void this.ready.catch(() => {});
  }

  private fail(p: ChildProcessWithoutNullStreams, error: Error): void {
    if (p !== this.p) return;
    this.dead ??= error;
    for (const w of this.waiting.splice(0)) {
      clearTimeout(w.timer);
      w.reject(this.dead);
    }
    this.buf = '';
    // A timed-out process must never answer a later FIFO request.
    if (p.exitCode === null) p.kill('SIGKILL');
  }

  private start(): Promise<{ pages: number; lang: string }> {
    this.dead = null;
    this.buf = '';
    const { pdf, lang } = this;
    if (process.platform === 'darwin') {
      // Packaged app first; a source checkout uses the helper produced by build:mac.
      const packaged = fileURLToPath(new URL('./macos-ocr', import.meta.url));
      const built = fileURLToPath(new URL(`../../../../.tools/macos-ocr-${process.arch}`, import.meta.url));
      this.p = spawn(fs.existsSync(packaged) ? packaged : built, [pdf ?? '', lang], { cwd: os.tmpdir() });
    } else {
      const script = fs.readFileSync(fileURLToPath(new URL('./ocr.ps1', import.meta.url)), 'utf8').replace(/^﻿/, '');
      const command = `& {\n${script}\n} -Pdf ${psQuote(pdf ?? '')} -Lang ${psQuote(lang)}`;
    // (στον προσωρινό φάκελο: το PowerShell γράφει μερικές φορές cache στον τρέχοντα φάκελο)
      this.p = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(command, 'utf16le').toString('base64')], { windowsHide: true, cwd: os.tmpdir() });
    }
    const p = this.p;
    p.stdout.setEncoding('utf8');
    p.stdout.on('data', (d: string) => {
      if (p !== this.p || this.dead) return;
      this.buf += d;
      for (let i = this.buf.indexOf('\n'); i >= 0; i = this.buf.indexOf('\n')) {
        const line = this.buf.slice(0, i).trim();
        this.buf = this.buf.slice(i + 1);
        if (!line.startsWith('{')) continue;
        let r: Raw;
        try { r = JSON.parse(line) as Raw; } catch { continue; }
        const w = this.waiting.shift();
        if (w) {
          clearTimeout(w.timer);
          w.resolve(r);
        }
      }
    });
    p.stderr.resume();
    p.on('error', (e) => this.fail(p, new Error(process.platform === 'win32' ? `Το OCR των Windows δεν ξεκίνησε: ${e.message}` : `Το OCR του macOS δεν ξεκίνησε: ${e.message}`)));
    p.on('exit', () => this.fail(p, new Error(process.platform === 'win32' ? 'Το OCR των Windows σταμάτησε' : 'Το OCR του macOS σταμάτησε')));
    p.stdin.on('error', (e) => this.fail(p, e));
    return this.next(this.options.startupTimeoutMs ?? 30_000, 'OCR startup').then((r) => {
      if (r.error) {
        const error = new Error(r.error);
        this.fail(p, error);
        throw error;
      }
      return { pages: r.pages ?? 0, lang: r.lang ?? '' };
    });
  }

  private next(timeout: number, label: string): Promise<Raw> {
    if (this.dead) return Promise.reject(this.dead);
    const p = this.p;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => this.fail(p, new Error(`${label} timed out after ${timeout} ms`)), timeout);
      this.waiting.push({ resolve, reject, timer });
    });
  }

  private send(cmd: string[]): Promise<OcrPage> {
    // Serial requests keep replies unambiguous, including requests queued during a restart.
    const request = this.queue.then(async () => {
      if (this.stopped) throw new Error('The system OCR was closed');
      if (this.dead) this.startup = this.start();
      await this.startup;
      if (this.stopped) throw new Error('The system OCR was closed');
      const p = this.p;
      const reply = this.next(this.options.timeoutMs ?? 180_000, `OCR page ${cmd[1]}`);
      p.stdin.write(`${cmd.join('\t')}\n`, (e) => { if (e) this.fail(p, e); });
      return reply;
    });
    this.queue = request.catch(() => {});
    return request.then((x) => ({
      page: x.page ?? Number(cmd[1]), w: x.w ?? 0, h: x.h ?? 0,
      lines: (x.lines ?? []).map((l) => l.map(([x, y, w, h, text]) => ({ x, y, w, h, text }))),
      ...(x.error ? { error: x.error } : {}),
    }), (e: Error) => ({ page: Number(cmd[1]), w: 0, h: 0, lines: [], error: e.message }));
  }

  /** Σελίδα του PDF σε εικόνα πλάτους `width` (στο `bmp`, αν δοθεί) και, με `ocr`, οι λέξεις της. */
  render(page: number, width: number, bmp: string | null, ocr: boolean): Promise<OcrPage> {
    return this.send(['render', String(page), String(Math.round(width)), bmp ?? '', ocr ? '1' : '0']);
  }

  /** Οι λέξεις μιας εικόνας BMP. */
  ocr(page: number, bmp: string): Promise<OcrPage> {
    return this.send(['ocr', String(page), bmp]);
  }

  close(): void { this.kill(); }

  kill(): void {
    this.stopped = true;
    this.fail(this.p, new Error('The system OCR was closed'));
  }
}

/** Windows-only compatibility API. */
export class WinOcr extends SystemOcr {
  constructor(pdf: string | null, lang = 'en-US', options: OcrOptions = {}) {
    // (εκτός Windows: σφάλμα αμέσως, χωρίς καμία διεργασία· το `pdf.ts` ελέγχει πριν και δεν φτάνει εδώ)
    if (!winOcrAvailable()) throw new Error('Το OCR των Windows υπάρχει μόνο στα Windows');
    super(pdf, lang, options);
  }
}
