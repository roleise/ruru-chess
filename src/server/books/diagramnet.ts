// `KNIGHTBASE_CDN_DIR` (δοκιμές). Χωρίς πακέτο δεν αλλάζει τίποτα.
// Πακέτο: φάκελος με `diagram/recognize.js` (και `LICENSE`), στο `%LOCALAPPDATA%\Ruru\diagram\cdn` ή στο
// Προαιρετικό πακέτο αναγνώρισης θέσης διαγραμμάτων (chess-diagram-net, AGPL-3.0): ξεχωριστό πρόγραμμα, αμετάβλητο, με
// την άδειά του, που τρέχει σε δική του διεργασία (`diagramnet-worker.ts`). Ο δικός μας αναγνώστης (vision.ts + pieces.ts)
// βρίσκει τις σκακιέρες σωστά αλλά σε σκαναρισμένα διαγράμματα μπερδεύει τα ονόματα των κομματιών· με το πακέτο οι
// θέσεις των διαγραμμάτων-εικόνων έρχονται από αυτό.
// Πακέτο: ρητή εγκατάσταση στο `%LOCALAPPDATA%\Ruru\diagram\cdn` ή στο `KNIGHTBASE_CDN_DIR` (δοκιμές).
// Αν δεν υπάρχει, το μοντέλο που περιλαμβάνεται στο macOS χρησιμοποιείται μόνο στο macOS.
// Στο macOS υπάρχει πλέον και ενσωματωμένο μοντέλο ως εφεδρεία.
import { fork, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Gray } from './vision.ts';
import { appLocalDir } from '../rename.ts';
import type { SquareCandidates } from './netorient.ts';

/** Το πακέτο, αν είναι εγκατεστημένο: η διαδρομή του `recognize.js`. */
export function findDiagramNet(platform: NodeJS.Platform = process.platform): string | null {
  const dir = process.env.KNIGHTBASE_CDN_DIR || path.join(appLocalDir(), 'diagram', 'cdn');
  const entry = path.join(dir, 'diagram', 'recognize.js');
  if (fs.existsSync(entry)) return entry;
  // An explicit override can disable the recognizer for tests or select a custom installation.
  if (process.env.KNIGHTBASE_CDN_DIR || platform !== 'darwin') return null;
  // The pure JavaScript recognizer needs neither the Windows OCR pack nor a native runtime.
  const bundled = fileURLToPath(new URL('./vendor/chess-diagram-net/diagram/recognize.js', import.meta.url));
  return fs.existsSync(bundled) ? bundled : null;
}

/**
 * Απόκομμα για το πακέτο· `grid`: οι 9 κάθετες και οι 9 οριζόντιες γραμμές του πλέγματος, σε pixel του αποκόμματος.
 * `occ`: (προαιρετικό) ποια από τα 64 τετράγωνα έχουν κομμάτι στη σειρά της εικόνας· όταν δίνεται μαζί με `grid`,
 * δοκιμάζεται και το δοσμένο πλέγμα και επιλέγεται η πιο πιστή θέση.
 */
export type NetCrop = Gray & { grid?: { xs: number[]; ys: number[] }; occ?: boolean[] };

export interface NetBoard {
  /** πρώτο πεδίο του FEN, από την πλευρά των λευκών */
  placement: string;
  confidence: number;
  candidates?: SquareCandidates;
}

type Reply = { id: number; ok?: boolean; error?: string; placement?: string; confidence?: number; candidates?: SquareCandidates };

export interface DiagramNetOptions {
  timeoutMs?: number;
}

export class DiagramNet {
  private p!: ChildProcess;
  private next = 1;
  private waiting = new Map<number, { finish: (r: Reply) => void; timer: ReturnType<typeof setTimeout>; error?: (message: string) => void }>();
  private dead = false;
  private stopped = false;
  private entry: string;
  private options: DiagramNetOptions;

  constructor(entry: string, options: DiagramNetOptions = {}) {
    this.entry = entry;
    this.options = options;
    this.start();
  }

  private fail(p: ChildProcess, message: string): void {
    if (p !== this.p) return;
    this.dead = true;
    const pending = [...this.waiting.values()];
    this.waiting.clear();
    for (const w of pending) {
      clearTimeout(w.timer);
      if (!this.stopped) w.error?.(message);
      w.finish({ id: 0, error: message });
    }
    if (p.exitCode === null) p.kill('SIGKILL');
  }

  private start(): void {
    this.dead = false;
    const p = this.p = fork(fileURLToPath(new URL('./diagramnet-worker.ts', import.meta.url)), [this.entry], { serialization: 'advanced', execArgv: [], stdio: ['ignore', 'ignore', process.env.KNIGHTBASE_CDN_STDERR ? 'inherit' : 'ignore', 'ipc'], windowsHide: true });
    p.on('message', (r: Reply) => {
      if (p !== this.p || this.dead) return;
      const w = this.waiting.get(r.id);
      if (!w) return;
      this.waiting.delete(r.id);
      clearTimeout(w.timer);
      if (r.error) w.error?.(r.error);
      w.finish(r);
    });
    p.on('error', () => this.fail(p, 'Diagram recognizer could not start'));
    p.on('exit', () => this.fail(p, 'Diagram recognizer stopped'));
  }

  /**
   * Η θέση ενός αποκόμματος με τη σκακιέρα (και λίγο περιθώριο γύρω της)· null αν δεν βρέθηκε. `grid`: οι γραμμές του
   * πλέγματος στο απόκομμα, για δεύτερη προσπάθεια όταν το πακέτο δεν βρίσκει μόνο του τη σκακιέρα.
   */
  read(img: NetCrop, onError?: (message: string) => void): Promise<NetBoard | null> {
    if (this.stopped) return Promise.resolve(null);
    if (this.dead) this.start();
    const p = this.p;
    const id = this.next++;
    return new Promise((resolve) => {
      const timeout = this.options.timeoutMs ?? 45_000;
      const timer = setTimeout(() => this.fail(p, `Diagram recognition timed out after ${timeout} ms`), timeout);
      this.waiting.set(id, { timer, error: onError, finish: (r) => resolve(r.ok && r.placement ? { placement: r.placement, confidence: r.confidence ?? 0, ...(r.candidates ? { candidates: r.candidates } : {}) } : null) });
      p.send({ id, w: img.w, h: img.h, px: img.px, grid: img.grid, occ: img.occ }, (e) => {
        if (e) this.fail(p, `Diagram recognizer could not receive the image: ${e.message}`);
      });
    });
  }

  /** η διεργασία σταμάτησε (ή έκλεισε): χρειάζεται νέα */
  // Μετά από σφάλμα γίνεται επανεκκίνηση στην επόμενη ανάγνωση.
  get closed(): boolean { return this.dead || this.stopped; }

  close(): void {
    this.stopped = true;
    this.fail(this.p, 'Diagram recognizer closed');
  }
}

/**
 * Οι θέσεις όλων των αποκομμάτων, σε έως 3 διεργασίες (≈ 1″ ανά διάγραμμα η καθεμιά). `null` στη θέση ενός αποκόμματος:
 * δεν βρέθηκε ή δεν υπάρχει απόκομμα.
 */
export async function readDiagrams(entry: string, crops: Array<Gray | null>, signal?: AbortSignal, onError?: (index: number, message: string) => void): Promise<Array<NetBoard | null>> {
  const todo = crops.filter(Boolean).length;
  if (!todo) return crops.map(() => null);
  const nets = Array.from({ length: netLanes(todo) }, () => new DiagramNet(entry));
  const abort = () => nets.forEach((n) => n.close());
  signal?.addEventListener('abort', abort);
  try {
    return await readWith(nets, crops, signal, onError);
  } finally {
    signal?.removeEventListener('abort', abort);
    abort();
  }
}

/** Πόσες διεργασίες για `n` αποκόμματα (έως 3, ανάλογα με τους πυρήνες). */
export function netLanes(n: number): number {
  return Math.max(1, Math.min(3, Math.floor(os.cpus().length / 4), n));
}

/** Οι θέσεις των αποκομμάτων με διεργασίες που υπάρχουν ήδη (δεν τις κλείνει). */
export async function readWith(nets: DiagramNet[], crops: Array<NetCrop | null>, signal?: AbortSignal, onError?: (index: number, message: string) => void): Promise<Array<NetBoard | null>> {
  const out: Array<NetBoard | null> = crops.map(() => null);
  const todo = crops.flatMap((c, i) => (c ? [i] : []));
  let next = 0;
  await Promise.all(
    nets.map(async (net) => {
      for (let k = next++; k < todo.length; k = next++) {
        if (signal?.aborted) return;
        out[todo[k]] = await net.read(crops[todo[k]]!, (message) => onError?.(todo[k], message));
      }
    }),
  );
  return out;
}
