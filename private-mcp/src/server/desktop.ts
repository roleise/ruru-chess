/**
 * Ενσωμάτωση με το λειτουργικό όταν δεν υπάρχει Electron (dev / φορητή): ποιος browser τύπου Chromium υπάρχει (για τα
 * παράθυρα `--app` και την εκτύπωση EPUB σε PDF), με ποια εντολή ανοίγει ένας σύνδεσμος στον browser του χρήστη, και
 * εκκίνηση προγράμματος στο παρασκήνιο χωρίς να πέφτει ο server όταν το πρόγραμμα λείπει.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, type ChildProcess, type SpawnOptions } from 'node:child_process';

/** Εκτελέσιμα του Chromium στο Linux, με τη σειρά προτίμησης (όπως στα Windows: πρώτα Edge, μετά Chrome). */
const LINUX_NAMES = ['microsoft-edge', 'microsoft-edge-stable', 'google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser'];
/** Εφαρμογές του macOS: φάκελος .app και το εκτελέσιμο μέσα στο Contents/MacOS. */
const MAC_APPS = ['Microsoft Edge', 'Google Chrome', 'Chromium'];

/**
 * Οι υποψήφιοι browsers τύπου Chromium, με τη σειρά προτίμησης (υπάρχοντες ή όχι). Windows: Edge (x86, x64), Chrome
 * (x64, x86, ανά χρήστη)· macOS: `/Applications` και `~/Applications`· Linux: τα ονόματα του LINUX_NAMES σε κάθε
 * απόλυτο φάκελο του PATH. Οι διαδρομές γράφονται με τον τρόπο του λειτουργικού-στόχου (και στα τεστ).
 */
export function chromiumCandidates(platform: NodeJS.Platform = process.platform, env: NodeJS.ProcessEnv = process.env, home = os.homedir()): string[] {
  if (platform === 'win32') {
    const pf86 = env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)';
    const pf = env.ProgramFiles || 'C:\\Program Files';
    const local = env.LOCALAPPDATA || '';
    return [
      path.win32.join(pf86, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
      path.win32.join(pf, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
      path.win32.join(pf, 'Google', 'Chrome', 'Application', 'chrome.exe'),
      path.win32.join(pf86, 'Google', 'Chrome', 'Application', 'chrome.exe'),
      ...(local ? [path.win32.join(local, 'Google', 'Chrome', 'Application', 'chrome.exe')] : []),
    ];
  }
  if (platform === 'darwin') {
    const roots = ['/Applications', path.posix.join(home, 'Applications')];
    return MAC_APPS.flatMap((app) => roots.map((root) => path.posix.join(root, `${app}.app`, 'Contents', 'MacOS', app)));
  }
  const dirs = pathDirs(env);
  const all = LINUX_NAMES.flatMap((name) => dirs.map((d) => path.posix.join(d, name)));
  // τα snap στο τέλος: δεν γράφουν σε κρυφούς φακέλους του home (προφίλ στο ~/.local/share) ούτε βλέπουν το /tmp του server
  const snap = (p: string) => p.startsWith('/snap/');
  return [...all.filter((p) => !snap(p)), ...all.filter(snap)];
}

/** Οι φάκελοι του PATH σε Linux / macOS: μόνο απόλυτοι (ένα «.» θα έτρεχε ό,τι βρεθεί στον τρέχοντα φάκελο), χωρίς διπλά. */
const pathDirs = (env: NodeJS.ProcessEnv) => [...new Set((env.PATH ?? '').split(':').filter((d) => path.posix.isAbsolute(d)))];

/** Πρόγραμμα στο PATH σε Linux / macOS (π.χ. zenity): η πλήρης διαδρομή του, αν υπάρχει και εκτελείται, αλλιώς null. */
export function findExecutable(name: string, env: NodeJS.ProcessEnv = process.env): string | null {
  return pathDirs(env).map((d) => path.posix.join(d, name)).find((p) => usableFile(p, 'linux')) ?? null;
}

/** Υπάρχει ως αρχείο· εκτός Windows και με δικαίωμα εκτέλεσης (και μέσω συνδέσμου). */
function usableFile(file: string, platform: NodeJS.Platform): boolean {
  if (platform === 'win32') return fs.existsSync(file);
  try {
    if (!fs.statSync(file).isFile()) return false;
    fs.accessSync(file, fs.constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

export interface ChromiumOptions {
  env?: NodeJS.ProcessEnv;
  home?: string;
  /** υπάρχει και εκτελείται; (για τα τεστ, χωρίς πραγματικό δίσκο) */
  usable?: (file: string) => boolean;
}

/** Ο πρώτος διαθέσιμος browser τύπου Chromium (Edge / Chrome / Chromium), ή null. */
export function findChromium(platform: NodeJS.Platform = process.platform, opts: ChromiumOptions = {}): string | null {
  const usable = opts.usable ?? ((f: string) => usableFile(f, platform));
  return chromiumCandidates(platform, opts.env ?? process.env, opts.home ?? os.homedir()).find(usable) ?? null;
}

/**
 * Η εντολή που ανοίγει έναν σύνδεσμο στον προεπιλεγμένο browser: Windows `rundll32 url.dll,FileProtocolHandler` (το
 * explorer.exe κόβει σιωπηλά URLs με '&' ή ανοίγει φάκελο), macOS `open`, Linux `xdg-open`. Μόνο `http:` / `https:`:
 * στο Linux το `xdg-open` θα άνοιγε (ή θα έτρεχε) και αρχεία, π.χ. `file:` ή `.desktop`. null για κάθε άλλο κείμενο,
 * και για ό,τι αρχίζει με «-» ή έχει χαρακτήρες ελέγχου (θα διαβαζόταν ως διακόπτης / θα το καθάριζε σιωπηλά το URL).
 */
export function openUrlCommand(url: string, platform: NodeJS.Platform = process.platform): { cmd: string; args: string[] } | null {
  if (typeof url !== 'string' || !/^https?:\/\//i.test(url) || /[\x00-\x1f\x7f]/.test(url)) return null;
  try {
    const u = new URL(url);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
  } catch {
    return null;
  }
  if (platform === 'win32') return { cmd: 'rundll32.exe', args: ['url.dll,FileProtocolHandler', url] };
  return { cmd: platform === 'darwin' ? 'open' : 'xdg-open', args: [url] };
}

/**
 * Ξεκινά πρόγραμμα στο παρασκήνιο, ανεξάρτητο από τον server. Αν το πρόγραμμα λείπει (π.χ. `xdg-open` σε Linux χωρίς
 * γραφικό περιβάλλον) το σφάλμα γράφεται στο log: χωρίς τον χειριστή του 'error' το ENOENT θα έριχνε τον server.
 */
export function spawnDetached(cmd: string, args: string[], opts: SpawnOptions = {}): ChildProcess | null {
  try {
    const child = spawn(cmd, args, { detached: true, stdio: 'ignore', ...opts });
    child.on('error', (e) => console.error(`Δεν ξεκίνησε το ${cmd}: ${e.message}`));
    child.unref();
    return child;
  } catch (e) {
    console.error(`Δεν ξεκίνησε το ${cmd}: ${(e as Error).message}`);
    return null;
  }
}
