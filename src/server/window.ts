/** Παράθυρα της εφαρμογής: Electron, αλλιώς Edge / Chrome / Chromium σε λειτουργία εφαρμογής. */
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { browserArgs, connectBrowser } from './browser.ts';
import { findChromium, openUrlCommand, spawnDetached } from './desktop.ts';

export interface AppWindowRequest {
  url: string;
  size: { w: number; h: number };
  pos?: { x: number; y: number };
  maximized: boolean;
}

/** Φίλτρο διαλόγου αρχείων, όπως το θέλει το Electron: καταλήξεις χωρίς τελεία, `*` για όλα τα αρχεία. */
export interface FileFilter {
  name: string;
  extensions: string[];
}

/** Διάλογος αρχείων του Electron (open: ένα ή πολλά αρχεία· save: ένα). */
export interface FileDialogRequest {
  type: 'file-dialog';
  id: string;
  mode: 'open' | 'save';
  multi: boolean;
  filters: FileFilter[];
  defaultPath: string;
}

/** Αίτημα παγκόσμιου αποκόμματος οθόνης προς το Electron. */
export interface ScreenSnipRequest {
  type: 'screen-snip';
  id: string;
  lang: 'el' | 'en';
  /** Ανοίγει πρώτα η μικρή αιωρούμενη μπάρα ώστε ο χρήστης να κάνει scroll πριν το απόκομμα. */
  waitFirst?: boolean;
  /** Πόσα αποκόμματα υπάρχουν ήδη στον διάλογο (για τον μετρητή x/8). */
  existingCount?: number;
  /** Μέγιστος συνολικός αριθμός αποκομμάτων. */
  maxSnips?: number;
}

export interface ScreenSnipItem {
  png: string;
  width: number;
  height: number;
  dpi: number;
}

export interface ScreenSnipResult {
  cancelled?: boolean;
  error?: string;
  png?: string;
  width?: number;
  height?: number;
  dpi?: number;
  snips?: ScreenSnipItem[];
}

/**
 * Ό,τι στέλνεται στο Electron: νέο παράθυρο, εξωτερικός σύνδεσμος, ενημέρωση, εκτύπωση HTML σε PDF, διάλογος αρχείων,
 * «Εμφάνιση στον φάκελο», zoom ή απόκομμα οθόνης.
 */
export type HostMessage =
  | AppWindowRequest
  | { type: 'open-link'; url: string }
  | { type: 'run-update'; url: string; args: string[] }
  | { type: 'print-pdf'; id: string; htmlPath: string; pdfPath: string }
  | FileDialogRequest
  | { type: 'show-item'; path: string }
  | { type: 'set-zoom'; factor: number }
  | ScreenSnipRequest
  | { type: 'mcp-window-open'; id: string; url: string }
  | { type: 'mcp-window-close'; id: string };

/**
 * Ό,τι κάνει ο host πέρα από παράθυρα και συνδέσμους, όπως το δηλώνει στο /api/window/host (`X-Ruru-Host-Caps`). Ένα
 * παλιότερο Electron (π.χ. της εγκατεστημένης 3.3.0) συνδεδεμένο σε νεότερο server δεν δηλώνει τίποτα: αγνοεί τα άγνωστα
 * μηνύματα, άρα ένας διάλογος μέσω αυτού θα περίμενε για πάντα. Τότε ανοίγει ο διάλογος του λειτουργικού.
 */
export type HostCap = 'file-dialog' | 'show-item' | 'set-zoom' | 'screen-snip' | 'mcp-window';
export const HOST_CAPS: readonly HostCap[] = ['file-dialog', 'show-item', 'set-zoom', 'screen-snip', 'mcp-window'];

type WindowDelegate = (msg: HostMessage) => boolean;
let windowDelegate: WindowDelegate | null = null;
let delegateCaps = new Set<HostCap>();

/** Αιτήματα προς τον host που περιμένουν απάντηση στο POST /api/window/host/reply (ανά id), και από ποιον host. */
const pendingHost = new Map<string, { via: WindowDelegate; resolve: (paths: string[]) => void }>();
const pendingSnips = new Map<string, { via: WindowDelegate; resolve: (res: ScreenSnipResult) => void }>();

/**
 * Ορίζει εξωτερικό διαχειριστή παραθύρων (π.χ. Electron host) και τι άλλο υποστηρίζει· επιστρέφει συνάρτηση αποσύνδεσης,
 * που λύνει σε [] / cancelled ό,τι περίμενε ακόμη απάντηση από αυτόν (ποτέ κρέμασμα όταν κλείσει το κανάλι).
 */
export function setWindowDelegate(fn: WindowDelegate | null, caps: Iterable<HostCap> = []): () => void {
  windowDelegate = fn;
  delegateCaps = new Set(caps);
  return () => {
    if (windowDelegate === fn) {
      windowDelegate = null;
      delegateCaps = new Set();
    }
    for (const [id, p] of pendingHost) {
      if (p.via !== fn) continue;
      pendingHost.delete(id);
      p.resolve([]);
    }
    for (const [id, p] of pendingSnips) {
      if (p.via !== fn) continue;
      pendingSnips.delete(id);
      p.resolve({ cancelled: true });
    }
  };
}

/** Ο server ξεκίνησε από το Electron και μιλά μαζί του με IPC (ίδια έκδοση, άρα όλα τα μηνύματα υποστηρίζονται). */
const electronIpc = () => process.env.RURU_ELECTRON === '1' && process.connected && typeof process.send === 'function';

const isPaths = (v: unknown): v is string[] => Array.isArray(v) && v.every((s) => typeof s === 'string');

/**
 * Διάλογος αρχείων μέσω του Electron: με IPC όταν το Electron ξεκίνησε τον server, αλλιώς μέσω του /api/window/host (η
 * απάντηση έρχεται στο POST /api/window/host/reply), μόνο αν ο host δήλωσε ότι τον υποστηρίζει. null: δεν υπάρχει τέτοιος
 * host (ο καλών ανοίγει τον διάλογο του λειτουργικού). Αν κοπεί το κανάλι, []· χωρίς χρονικό όριο, γιατί ο χρήστης μπορεί να
 * κρατήσει τον διάλογο ανοιχτό όσο θέλει. (Το printHtmlToPdf έχει το δικό του, με χρονικό όριο.)
 */
export function askHost(msg: Omit<FileDialogRequest, 'id'>): Promise<string[]> | null {
  const req: FileDialogRequest = { ...msg, id: crypto.randomUUID() };
  if (electronIpc()) {
    return new Promise((resolve) => {
      const done = (paths: string[]) => {
        process.off('message', onMsg);
        process.off('disconnect', onGone);
        resolve(paths);
      };
      const onMsg = (m: unknown) => {
        const r = m as { type?: string; id?: string; paths?: unknown } | null;
        if (r?.type === 'host-reply' && r.id === req.id) done(isPaths(r.paths) ? r.paths : []);
      };
      const onGone = () => done([]);
      process.on('message', onMsg);
      process.on('disconnect', onGone);
      process.send!(req);
    });
  }
  const via = windowDelegate;
  if (!via || !delegateCaps.has(req.type)) return null;
  let resolve!: (paths: string[]) => void;
  const answer = new Promise<string[]>((r) => (resolve = r));
  pendingHost.set(req.id, { via, resolve });
  if (via(req)) return answer;
  // η σύνδεση του host έκλεισε μόλις τώρα: ο διάλογος του λειτουργικού
  pendingHost.delete(req.id);
  return null;
}

/** Απάντηση του host (POST /api/window/host/reply)· false αν το id δεν περιμένει απάντηση ή τα paths δεν είναι λίστα κειμένων. */
export function resolveHostReply(id: unknown, paths: unknown): boolean {
  const p = typeof id === 'string' ? pendingHost.get(id) : undefined;
  if (!p || !isPaths(paths)) return false;
  pendingHost.delete(id as string);
  p.resolve(paths);
  return true;
}

function parseSnipItem(v: unknown): ScreenSnipItem | null {
  if (!v || typeof v !== 'object') return null;
  const r = v as Record<string, unknown>;
  if (typeof r.png === 'string' && r.png.length > 0 && Number.isFinite(Number(r.width)) && Number.isFinite(Number(r.height))) {
    const width = Math.round(Number(r.width));
    const height = Math.round(Number(r.height));
    const dpi = Number.isFinite(Number(r.dpi)) ? Math.round(Number(r.dpi)) : 180;
    if (width > 0 && height > 0) return { png: r.png, width, height, dpi };
  }
  return null;
}

function parseSnipResult(v: unknown): ScreenSnipResult | null {
  if (!v || typeof v !== 'object') return null;
  const r = v as Record<string, unknown>;
  if (r.cancelled === true) return { cancelled: true };
  if (typeof r.error === 'string' && r.error) return { error: r.error };
  if (Array.isArray(r.snips)) {
    const items = r.snips.map(parseSnipItem).filter((x): x is ScreenSnipItem => x !== null);
    if (items.length > 0) return { snips: items };
    return null;
  }
  return parseSnipItem(r);
}

/**
 * Παγκόσμιο απόκομμα οθόνης μέσω του Electron: null αν ο host δεν το υποστηρίζει (π.χ. απλός browser ή παλιό Electron).
 */
export function askHostScreenSnip(
  lang: 'el' | 'en' = 'en',
  opts?: { waitFirst?: boolean; existingCount?: number; maxSnips?: number },
): Promise<ScreenSnipResult> | null {
  const req: ScreenSnipRequest = {
    type: 'screen-snip',
    id: crypto.randomUUID(),
    lang,
    ...(opts?.waitFirst ? { waitFirst: true } : {}),
    ...(typeof opts?.existingCount === 'number' && opts.existingCount > 0 ? { existingCount: opts.existingCount } : {}),
    ...(typeof opts?.maxSnips === 'number' && opts.maxSnips > 0 ? { maxSnips: opts.maxSnips } : {}),
  };
  if (electronIpc()) {
    return new Promise((resolve) => {
      const done = (res: ScreenSnipResult) => {
        process.off('message', onMsg);
        process.off('disconnect', onGone);
        resolve(res);
      };
      const onMsg = (m: unknown) => {
        const r = m as { type?: string; id?: string; snip?: unknown } | null;
        if (r?.type === 'host-reply' && r.id === req.id) done(parseSnipResult(r.snip) ?? { cancelled: true });
      };
      const onGone = () => done({ cancelled: true });
      process.on('message', onMsg);
      process.on('disconnect', onGone);
      process.send!(req);
    });
  }
  const via = windowDelegate;
  if (!via || !delegateCaps.has('screen-snip')) return null;
  let resolve!: (res: ScreenSnipResult) => void;
  const answer = new Promise<ScreenSnipResult>((r) => (resolve = r));
  pendingSnips.set(req.id, { via, resolve });
  if (via(req)) return answer;
  pendingSnips.delete(req.id);
  return null;
}

/** Απάντηση του host για απόκομμα οθόνης (POST /api/window/host/reply με `snip`). */
export function resolveHostSnipReply(id: unknown, snip: unknown): boolean {
  const p = typeof id === 'string' ? pendingSnips.get(id) : undefined;
  const parsed = parseSnipResult(snip);
  if (!p || !parsed) return false;
  pendingSnips.delete(id as string);
  p.resolve(parsed);
  return true;
}

/** «Εμφάνιση στον φάκελο» μέσω του Electron· false αν δεν υπάρχει host που το υποστηρίζει (τότε το λειτουργικό). */
export function showItem(p: string): boolean {
  const msg: HostMessage = { type: 'show-item', path: p };
  if (electronIpc()) {
    process.send!(msg);
    return true;
  }
  return delegateCaps.has('show-item') && Boolean(windowDelegate?.(msg));
}

/** Συντελεστής zoom από το ποσοστό των ρυθμίσεων (`ui.uiZoom`: 80..160 -> 0.8..1.6). */
export function normalizeZoomFactor(percent: unknown): number {
  const n = Number(percent);
  if (!Number.isFinite(n) || n <= 0) return 1;
  return Math.round(Math.min(160, Math.max(80, n))) / 100;
}

/** Ενημερώνει το zoom όλων των παραθύρων στον Electron host· false αν δεν υποστηρίζεται. */
export function setHostZoom(factor: number): boolean {
  const clamped = Number.isFinite(factor) ? Math.round(Math.min(1.6, Math.max(0.8, factor)) * 100) / 100 : 1;
  const msg: HostMessage = { type: 'set-zoom', factor: clamped };
  if (electronIpc()) {
    process.send!(msg);
    return true;
  }
  return delegateCaps.has('set-zoom') && Boolean(windowDelegate?.(msg));
}

/** Ελέγχει αν ο συνδεδεμένος Electron host υποστηρίζει τη δυνατότητα `cap`. */
export function hasHostCap(cap: HostCap): boolean {
  return electronIpc() || (windowDelegate !== null && delegateCaps.has(cap));
}

/** Dedicated MCP renderer in the owning Electron process. Never falls back to an external browser. */
export function sendMcpWindow(msg: Extract<HostMessage, {type:'mcp-window-open'|'mcp-window-close'}>): boolean {
  if (electronIpc()) {
    process.send!(msg);
    return true;
  }
  return Boolean(delegateCaps.has('mcp-window') && windowDelegate?.(msg));
}

/** Ανοίγει το `url` σε δικό του παράθυρο (χωρίς γραμμή διεύθυνσης), προαιρετικά σε θέση `pos` ή μεγιστοποιημένο. */
export function openAppWindow(url: string, size: { w: number; h: number } = { w: 1500, h: 950 }, pos?: { x: number; y: number }, opts: { maximized?: boolean } = {}): void {
  const req: AppWindowRequest = { url, size, pos, maximized: Boolean(opts.maximized) };
  if (process.env.RURU_ELECTRON === '1' && process.connected && typeof process.send === 'function') {
    process.send({ type: 'open-window', ...req });
    return;
  }
  if (windowDelegate?.(req)) return;
  const exe = findChromium();
  const place = opts.maximized ? ['--start-maximized'] : [`--window-size=${size.w},${size.h}`, ...(pos ? [`--window-position=${pos.x},${pos.y}`] : [])];
  const args = [...browserArgs(), `--app=${url}`, ...place];
  if (exe) {
    spawnDetached(exe, args);
    connectBrowser();
    return;
  }
  // χωρίς Edge / Chrome / Chromium: στον προεπιλεγμένο browser
  if (process.platform === 'win32') spawnDetached('cmd', ['/c', 'start', '', url], { windowsHide: true });
  else {
    const open = openUrlCommand(url);
    if (open) spawnDetached(open.cmd, open.args);
  }
}

/**
 * Εξωτερικός σύνδεσμος (ήδη ελεγμένος) στον browser του χρήστη. Στο Electron τον ανοίγει το ίδιο το Electron
 * (`shell.openExternal`): το παράθυρό του είναι μπροστά, άρα και ο browser έρχεται μπροστά. Από τον server, που τρέχει
 * στο παρασκήνιο, τα Windows δεν αφήνουν το νέο παράθυρο να έρθει μπροστά και η σελίδα άνοιγε πίσω από την εφαρμογή.
 */
export function openExternal(url: string): void {
  const msg: HostMessage = { type: 'open-link', url };
  if (process.env.RURU_ELECTRON === '1' && process.connected && typeof process.send === 'function') {
    process.send(msg);
    return;
  }
  if (windowDelegate?.(msg)) return;
  // Windows: rundll32 url.dll,FileProtocolHandler (το explorer.exe κόβει σιωπηλά URLs με '&')· macOS open· Linux xdg-open.
  // Μόνο http / https (βλ. openUrlCommand).
  const open = openUrlCommand(url);
  if (open) spawnDetached(open.cmd, open.args);
}

/**
 * Ο εγκαταστάτης μιας νέας έκδοσης (ήδη ελεγμένος με SHA-256). Στο Electron τον ξεκινά το Electron, που μετά κλείνει
 * την εφαρμογή για να αντικατασταθούν τα αρχεία της. Χωρίς Electron ξεκινά από εδώ και κλείνει ό,τι τρέχει ο ίδιος.
 */
export function runInstaller(file: string, args: string[]): void {
  const msg: HostMessage = { type: 'run-update', url: file, args };
  if (process.env.RURU_ELECTRON === '1' && process.connected && typeof process.send === 'function') {
    process.send(msg);
    return;
  }
  if (windowDelegate?.(msg)) return;
  spawn(file, args, { detached: true, stdio: 'ignore' }).unref();
}

/**
 * Εκτύπωση τοπικού HTML σε PDF μέσω κρυφού BrowserWindow του Electron (με `javascript: false`, 100% offline).
 * Επιστρέφει `false` όταν ο server δεν τρέχει μέσα από Electron (ώστε ο καλών να πάει στο fallback Edge/Chrome).
 */
export function printHtmlToPdf(htmlPath: string, pdfPath: string, timeoutMs = 90_000): Promise<boolean> {
  if (!(process.env.RURU_ELECTRON === '1' && process.connected && typeof process.send === 'function')) {
    return Promise.resolve(false);
  }
  const id = crypto.randomUUID();
  return new Promise<boolean>((resolve, reject) => {
    const done = (fn: () => void) => {
      clearTimeout(timer);
      process.off('message', onMsg);
      fn();
    };
    const onMsg = (msg: unknown) => {
      const m = msg as { type?: string; id?: string; ok?: boolean; error?: string } | null;
      if (!m || m.type !== 'print-pdf-done' || m.id !== id) return;
      done(() => (m.ok ? resolve(true) : reject(new Error(m.error || 'Η μετατροπή EPUB σε PDF απέτυχε.'))));
    };
    const timer = setTimeout(() => {
      done(() => reject(new Error('Η μετατροπή του EPUB σε PDF άργησε υπερβολικά (timeout).')));
    }, timeoutMs);
    timer.unref?.();
    process.on('message', onMsg);
    process.send!({ type: 'print-pdf', id, htmlPath, pdfPath });
  });
}
