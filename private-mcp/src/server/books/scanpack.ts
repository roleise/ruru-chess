/**
 * Πακέτο σκαναρισμένων βιβλίων: προαιρετική λήψη για το «Βιβλίο σε βάση», με τον αναγνώστη εικόνας (PP-OCRv6 +
 * onnxruntime, `ppocr.ts`) και το πακέτο διαγραμμάτων (chess-diagram-net, `diagramnet.ts`). Χωρίς αυτό οι σκαναρισμένες
 * σελίδες διαβάζονται στα Windows με το OCR των Windows, πολύ πιο αδύναμο, και αλλού καθόλου. Ένα αρχείο ανά λειτουργικό
 * (`SCAN_PACKS`), φτιαγμένο με το `scripts/make-scan-pack.mjs --target`: σήμερα έχει ανέβει μόνο των Windows x64, στην
 * έκδοση v3.2.0 στο GitHub (και οι επόμενες εκδόσεις το παίρνουν από εκεί). Ελέγχεται εδώ με SHA-256 και ανοίγει με το
 * 7-Zip της εφαρμογής εκεί όπου το βρίσκουν τα `findPpocr` / `findDiagramNet`. Νέο αρχείο = νέο SHA-256, άρα και νέα
 * διεύθυνση εδώ.
 *
 * Στα Windows το onnxruntime.dll θέλει το Visual C++ Redistributable της Microsoft: χωρίς αυτό η λήψη δεν ξεκινά και ο
 * χρήστης βλέπει τι λείπει. Σε Linux / macOS καμία τέτοια απαίτηση· οι βιβλιοθήκες του (.node, .so, .dylib) παίρνουν
 * δικαίωμα εκτέλεσης (το zip δεν το κρατά) και στο macOS φεύγει η σήμανση «quarantine» (`prepareNative`). Μετά την
 * εγκατάσταση ο αναγνώστης ξεκινά μία φορά για έλεγχο· αν δεν ξεκινά, το πακέτο φεύγει ξανά. Ένα πακέτο που υπάρχει ήδη
 * (π.χ. βαλμένο με το χέρι) χρησιμοποιείται σε κάθε λειτουργικό, και χωρίς αρχείο για λήψη.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import type { Router } from '../http.ts';
import { HttpError } from '../library.ts';
import { download } from '../downloads.ts';
import { sevenZipPath } from '../db/importer.ts';
import { appLocalDir } from '../rename.ts';
import { findDiagramNet } from './diagramnet.ts';
import { findPpocr, PpOcr } from './ppocr.ts';

export interface PackSource {
  url: string;
  bytes: number;
  sha256: string;
}

/** Λειτουργικό και αρχιτεκτονική όπως τα λέει το Node (`win32-x64`): έτσι τα έχει και το onnxruntime-node στο `bin/`. */
export type PackTarget = 'win32-x64' | 'linux-x64' | 'linux-arm64' | 'darwin-arm64' | 'darwin-x64';
export const packTarget = (platform: string = process.platform, arch: string = process.arch): string => `${platform}-${arch}`;

/**
 * Τα πακέτα ανά λειτουργικό. `null`: χωρίς αρχείο για λήψη, είτε γιατί δεν έχει ανέβει ακόμη (linux-x64, linux-arm64,
 * darwin-arm64: το onnxruntime-node 1.31.1 έχει τις βιβλιοθήκες τους, το zip φτιάχνεται με το `make-scan-pack.mjs
 * --target`) είτε γιατί δεν γίνεται (darwin-x64: το onnxruntime-node 1.31.1 δεν έχει βιβλιοθήκη για Mac με Intel).
 */
export const SCAN_PACKS: Record<PackTarget, PackSource | null> = {
  'win32-x64': {
    url: 'https://github.com/RuruChess/ruru-chess/releases/download/v3.2.0/Ruru-Chess-Scan-Pack-win-x64.zip',
    bytes: 37_676_101,
    sha256: '6dff300d9eee20119b4e68b692c80a086d0f32b353d09e336a6b0a9e874e283d',
  },
  'linux-x64': null,
  'linux-arm64': null,
  'darwin-arm64': null,
  'darwin-x64': null,
};

/** Το πακέτο ενός λειτουργικού, αν υπάρχει (`KNIGHTBASE_SCANPACK_URL`: το ίδιο αρχείο από άλλη διεύθυνση, για δοκιμές). */
export function scanPackFor(target: string = packTarget(), envUrl = process.env.KNIGHTBASE_SCANPACK_URL): PackSource | null {
  const src = (SCAN_PACKS as Record<string, PackSource | null>)[target] ?? null;
  return src && envUrl ? { ...src, url: envUrl } : src;
}

/** Το πακέτο των Windows x64 (όπως πριν). */
export const SCAN_PACK: PackSource = scanPackFor('win32-x64')!;

/** Οι φάκελοι του πακέτου, μέσα στον φάκελο της εφαρμογής (`appLocalDir`). */
const PARTS = ['ocr/ppocr', 'diagram/cdn'];

/** Η σελίδα της Microsoft με το Visual C++ Redistributable. */
export const VC_REDIST_URL = 'https://learn.microsoft.com/cpp/windows/latest-supported-vc-redist';
const VC_DLLS = ['msvcp140.dll', 'msvcp140_1.dll', 'msvcp140_atomic_wait.dll', 'vcruntime140.dll', 'vcruntime140_1.dll'];

/** Τα αρχεία του Visual C++ Redistributable (x64) που θέλει το onnxruntime.dll και λείπουν (μόνο στα Windows). */
export function vcRuntimeMissing(system32 = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32'), platform: NodeJS.Platform = process.platform): string[] {
  if (platform !== 'win32') return [];
  return VC_DLLS.filter((f) => !fs.existsSync(path.join(system32, f)));
}

/** βιβλιοθήκες Linux / macOS: `.node`, `.dylib`, `.so`, `.so.1`, `.so.1.31.1` */
const NATIVE_RE = /\.(?:node|dylib)$|\.so(?:\.\d+)*$/i;

/** Οι βιβλιοθήκες κάτω από τον `dir`, μόνο κανονικά αρχεία (όχι σύνδεσμοι, ούτε όσα δείχνουν). */
export function nativeFiles(dir: string): string[] {
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir, { withFileTypes: true, recursive: true })
    .filter((e) => e.isFile() && NATIVE_RE.test(e.name))
    .map((e) => path.join(e.parentPath, e.name))
    .sort();
}

/**
 * Linux / macOS: δικαίωμα εκτέλεσης στις βιβλιοθήκες του πακέτου (το 7-Zip τις βγάζει από το zip χωρίς αυτό) και, στο
 * macOS, χωρίς τη σήμανση «quarantine», μία φορά για όλο τον φάκελο (best-effort). Στα Windows τίποτα.
 */
export function prepareNative(dir: string, platform: NodeJS.Platform = process.platform): void {
  if (platform === 'win32') return;
  for (const f of nativeFiles(dir)) fs.chmodSync(f, 0o755);
  if (platform === 'darwin') {
    try {
      execFileSync('xattr', ['-dr', 'com.apple.quarantine', dir], { stdio: 'ignore' });
    } catch {
      // χωρίς σήμανση ή χωρίς xattr: τίποτα να γίνει
    }
  }
}

export const scanPackInstalled = (): boolean => Boolean(findPpocr() && findDiagramNet());

function sha256(file: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const h = crypto.createHash('sha256');
    fs.createReadStream(file)
      .on('error', reject)
      .on('data', (c) => h.update(c))
      .on('end', () => resolve(h.digest('hex')));
  });
}

/** Λήψη στο `<dir>\_downloads` (με συνέχεια, όπως οι βάσεις) και έλεγχος SHA-256. Επιστρέφει το αρχείο. */
export async function fetchScanPack(src: PackSource, dir: string, progress: (got: number, total: number) => void, signal: AbortSignal): Promise<string> {
  const zip = path.join(dir, '_downloads', path.basename(new URL(src.url).pathname));
  fs.mkdirSync(path.dirname(zip), { recursive: true });
  await download(src.url, zip, signal, progress);
  if ((await sha256(zip)) !== src.sha256) {
    fs.rmSync(zip, { force: true });
    throw new Error('Το αρχείο που κατέβηκε δεν είναι το σωστό (έλεγχος SHA-256) — δοκίμασε ξανά');
  }
  return zip;
}

/**
 * Άνοιγμα στο `dir`: οι φάκελοι του πακέτου αντικαθιστούν όποιους υπάρχουν (και σε Linux / macOS οι βιβλιοθήκες του
 * αναγνώστη ετοιμάζονται, `prepareNative`). Το αρχείο σβήνεται πάντα.
 */
export function unpackScanPack(zip: string, dir: string, platform: NodeJS.Platform = process.platform): void {
  const tmp = path.join(dir, '_scanpack');
  try {
    fs.rmSync(tmp, { recursive: true, force: true });
    execFileSync(sevenZipPath(), ['x', '-y', `-o${tmp}`, zip], { stdio: 'ignore', windowsHide: true });
    for (const p of PARTS) if (!fs.existsSync(path.join(tmp, p))) throw new Error(`Το πακέτο δεν έχει τον φάκελο ${p}`);
    for (const p of PARTS) {
      const dest = path.join(dir, p);
      fs.rmSync(dest, { recursive: true, force: true });
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.renameSync(path.join(tmp, p), dest);
    }
    prepareNative(path.join(dir, 'ocr', 'ppocr'), platform);
  } finally {
    fs.rmSync(zip, { force: true });
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

/** Ξεκινά ο αναγνώστης σε αυτόν τον υπολογιστή; (φορτώνει τα μοντέλα και κλείνει· `null` = ναι, αλλιώς το σφάλμα) */
async function readerError(): Promise<string | null> {
  const pack = findPpocr();
  if (!pack) return 'δεν βρέθηκε μετά την εγκατάσταση';
  const pp = new PpOcr(pack, 1);
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error('δεν απάντησε σε 2 λεπτά')), 120_000);
  });
  try {
    await Promise.race([pp.ready, late]);
    return null;
  } catch (e) {
    return (e as Error).message;
  } finally {
    clearTimeout(timer);
    pp.close();
  }
}

interface PackState {
  status: 'downloading' | 'installing' | 'done' | 'error';
  got: number;
  total: number;
  error?: string;
  /** λείπει το Visual C++ Redistributable: ο χρήστης βλέπει τον σύνδεσμο της Microsoft */
  vcRedist?: boolean;
}

/** `platform` / `arch`: του υπολογιστή (άλλα μόνο στις δοκιμές) */
export function registerScanPack(r: Router, platform: NodeJS.Platform = process.platform, arch: string = process.arch): void {
  let state: PackState | null = null;
  const emit = () => r.broadcast('scanPack', state);
  const win = platform === 'win32';
  const target = packTarget(platform, arch);
  // (χωρίς αρχείο για αυτό το λειτουργικό: χωρίς λήψη· ένα πακέτο που υπάρχει ήδη χρησιμοποιείται κανονικά)
  const pack = scanPackFor(target);
  const supported = pack !== null;

  // (ramGB: η μνήμη του υπολογιστή, για την προειδοποίηση στο κουμπί· ο αναγνώστης θέλει ~1 GB)
  r.get('/api/book/scanpack', () => ({
    supported,
    installed: scanPackInstalled(),
    target,
    bytes: pack?.bytes ?? 0,
    vcRedistUrl: win ? VC_REDIST_URL : null,
    ramGB: Math.round(os.totalmem() / 2 ** 30),
    state,
  }));

  r.post('/api/book/scanpack/install', () => {
    if (!pack) throw new HttpError(409, `Ο αναγνώστης σκαναρισμένων δεν διατίθεται για αυτό το λειτουργικό (${target})`);
    if (state?.status === 'downloading' || state?.status === 'installing') throw new HttpError(409, 'Γίνεται ήδη η λήψη');
    const missing = vcRuntimeMissing(undefined, platform);
    if (missing.length) {
      state = {
        status: 'error',
        got: 0,
        total: 0,
        vcRedist: true,
        error: `Ο αναγνώστης χρειάζεται το δωρεάν «Microsoft Visual C++ Redistributable» (x64), που λείπει (${missing.join(', ')}). Εγκατέστησέ το από τη Microsoft και πάτα ξανά τη λήψη.`,
      };
      emit();
      return state;
    }
    const st: PackState = { status: 'downloading', got: 0, total: pack.bytes };
    state = st;
    let last = 0;
    void (async () => {
      const dir = appLocalDir();
      try {
        const zip = await fetchScanPack(pack, dir, (got, total) => {
          st.got = got;
          st.total = total || pack.bytes;
          if (Date.now() - last > 400) {
            last = Date.now();
            emit();
          }
        }, new AbortController().signal);
        st.status = 'installing';
        emit();
        unpackScanPack(zip, dir, platform);
        const err = await readerError();
        if (err) {
          for (const p of PARTS) fs.rmSync(path.join(dir, p), { recursive: true, force: true });
          throw new Error(`Ο αναγνώστης δεν ξεκινά σε αυτόν τον υπολογιστή (${err}).${win ? ' Τα σκαναρισμένα συνεχίζουν με το OCR των Windows.' : ''}`);
        }
        st.status = 'done';
      } catch (e) {
        st.status = 'error';
        st.error = (e as Error).message;
      }
      emit();
    })();
    emit();
    return st;
  });
}
