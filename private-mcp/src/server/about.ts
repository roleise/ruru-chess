/**
 * Έκδοση, σύνδεσμοι του έργου και έλεγχος για νέα έκδοση.
 * Οι σύνδεσμοι έρχονται από το package.json: `homepage` (ιστοσελίδα), `repository`
 * (π.χ. "github:όνομα/knightbase", για τις εκδόσεις) και `funding` (σελίδα δωρεών, π.χ. Ko-fi).
 * Όσα λείπουν δεν εμφανίζονται στην εφαρμογή. Ο έλεγχος ρωτά μόνο το GitHub API
 * (`releases/latest`) και κρατά την απάντηση 6 ώρες.
 *
 * Ενημέρωση με ένα κουμπί (από την 3.2.1): η εγκατεστημένη εφαρμογή κατεβάζει το `Ruru-Chess-Setup.exe` της νέας
 * έκδοσης (μόνη της στο παρασκήνιο, εκτός αν ο χρήστης το έκλεισε στις Ρυθμίσεις), το ελέγχει με το SHA-256 που δίνει
 * το GitHub και, με το «Εγκατάσταση τώρα», το τρέχει σιωπηλά (`/SILENT`)· η εφαρμογή κλείνει και ο εγκαταστάτης την
 * ανοίγει ξανά στο τέλος. Η φορητή κατεβάζει κατευθείαν το `Ruru-Chess-Portable.zip` στον browser. Στο macOS / Linux δεν
 * υπάρχει εγκαταστάτης: το «Λήψη» δίνει το πακέτο της πλατφόρμας (`Ruru-Chess-macOS-<arch>.dmg`, `Ruru-Chess-Linux-<arch>.AppImage`),
 * ποτέ το zip των Windows.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { Router } from './http.ts';
import { HttpError } from './library.ts';
import { APP_ROOT } from './paths.ts';
import { appLocalDir } from './rename.ts';
import type { PackSource } from './books/scanpack.ts';
import { openExternal, runInstaller } from './window.ts';

interface PackageJson {
  version: string;
  homepage?: string;
  repository?: string | { url?: string };
  funding?: string | { url?: string } | Array<string | { url?: string }>;
}

const pkg = JSON.parse(fs.readFileSync(path.join(APP_ROOT, 'package.json'), 'utf8')) as PackageJson;
export const VERSION = pkg.version;
const STARTED = Date.now();

const https = (u: unknown): string | null => (typeof u === 'string' && /^https:\/\/\S+$/.test(u) ? u : null);
const urlOf = (x: unknown): unknown => (typeof x === 'string' ? x : (x as { url?: string } | undefined)?.url);

/** "όνομα/repo" από "github:όνομα/repo", "όνομα/repo" ή https://github.com/όνομα/repo(.git) */
function githubRepo(r: unknown): string | null {
  const s = String(urlOf(r) ?? '').trim();
  const m = /^(?:github:|(?:git\+)?https:\/\/github\.com\/)?([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?$/.exec(s);
  return m ? `${m[1]}/${m[2]}` : null;
}

const REPO = githubRepo(pkg.repository);

export const LINKS = {
  site: https(pkg.homepage),
  support: https(urlOf(Array.isArray(pkg.funding) ? pkg.funding[0] : pkg.funding)),
  repo: REPO ? `https://github.com/${REPO}` : null,
  releases: REPO ? `https://github.com/${REPO}/releases/latest` : null,
  /** το κανάλι με τα βίντεο-οδηγούς (σημείωμα στις Εκδόσεις) */
  youtube: 'https://www.youtube.com/@RuruChess',
};

export interface UpdateInfo {
  current: string;
  latest: string | null;
  newer: boolean;
  url: string | null;
  checkedAt: number;
  /** ο εγκαταστάτης της έκδοσης (για το κουμπί «Ενημέρωση» της εγκατεστημένης εφαρμογής) */
  setup?: PackSource | null;
  /** το πακέτο χωρίς εγκαταστάτη της πλατφόρμας: zip (Windows), .dmg (macOS), AppImage (Linux)· λήψη κατευθείαν στον browser */
  portable?: string | null;
  /** εγκατεστημένη με τον εγκαταστάτη (υπάρχει ο απεγκαταστάτης δίπλα στο Ruru.exe), όχι φορητή */
  installed?: boolean;
}

/** Εγκατεστημένη (ο απεγκαταστάτης δίπλα στο Ruru.exe, στον ίδιο φάκελο με τα src/ και electron/) ή φορητή. */
const INSTALLED = fs.existsSync(path.join(APP_ROOT, 'unins000.exe'));
export const supportsAutomaticInstaller = (platform: NodeJS.Platform, installed: boolean): boolean => platform === 'win32' && installed;
const SETUP_NAME = 'Ruru-Chess-Setup.exe';
/** Για δοκιμές: άλλη διεύθυνση στη θέση του `releases/latest` (τότε δεκτά και αρχεία από άλλη διεύθυνση). */
const UPDATE_API = process.env.KNIGHTBASE_UPDATE_API;

interface ReleaseAsset {
  name?: string;
  size?: number;
  digest?: string;
  browser_download_url?: string;
}

/** Το πακέτο χωρίς εγκαταστάτη ανά λειτουργικό (ίδια ονόματα με τα scripts/make-release*.mjs), ή null αν δεν υπάρχει. */
function portableName(platform: string, arch: string): string | null {
  if (platform === 'win32') return 'Ruru-Chess-Portable.zip';
  if (arch !== 'arm64' && arch !== 'x64') return null;
  if (platform === 'darwin') return `Ruru-Chess-macOS-${arch}.dmg`;
  if (platform === 'linux') return `Ruru-Chess-Linux-${arch}.AppImage`;
  return null;
}

/**
 * Ο εγκαταστάτης (με μέγεθος και SHA-256, μόνο στα Windows) και το πακέτο χωρίς εγκαταστάτη της πλατφόρμας, μόνο αν η
 * διεύθυνσή τους αρχίζει από `prefix`. Ο εγκαταστάτης μόνο για εκδόσεις «X.Y.Z» (ετικέτα vX.Y.Z): από αυτές βγαίνει το
 * όνομα του αρχείου που τρέχει το Electron.
 */
export function releaseFiles(
  assets: unknown,
  prefix: string,
  version: string | null,
  platform: string = process.platform,
  arch: string = process.arch,
): { setup: PackSource | null; portable: string | null } {
  const list = (Array.isArray(assets) ? assets : []) as ReleaseAsset[];
  const find = (name: string) => list.find((a) => a.name === name && typeof a.browser_download_url === 'string' && a.browser_download_url.startsWith(prefix));
  const s = platform === 'win32' && /^\d+\.\d+\.\d+$/.test(version ?? '') ? find(SETUP_NAME) : undefined;
  const sha = /^sha256:([a-f0-9]{64})$/i.exec(s?.digest ?? '')?.[1];
  const portable = portableName(platform, arch);
  return {
    setup: s && sha && s.size ? { url: s.browser_download_url!, bytes: s.size, sha256: sha.toLowerCase() } : null,
    portable: portable ? (find(portable)?.browser_download_url ?? null) : null,
  };
}

/** 0.10.0 > 0.9.3 (μόνο οι τρεις αριθμοί) */
export function newer(a: string, b: string): boolean {
  const pa = a.split(/[.-]/).map((x) => parseInt(x, 10) || 0);
  const pb = b.split(/[.-]/).map((x) => parseInt(x, 10) || 0);
  for (let i = 0; i < 3; i++) if ((pa[i] ?? 0) !== (pb[i] ?? 0)) return (pa[i] ?? 0) > (pb[i] ?? 0);
  return false;
}

let cached: UpdateInfo | null = null;

export async function checkUpdate(force = false): Promise<UpdateInfo> {
  const none: UpdateInfo = { current: VERSION, latest: null, newer: false, url: null, checkedAt: Date.now() };
  if (!REPO) return none;
  if (!force && cached && Date.now() - cached.checkedAt < 6 * 3600_000) return cached;
  const r = await fetch(UPDATE_API || `https://api.github.com/repos/${REPO}/releases/latest`, {
    headers: { Accept: 'application/vnd.github+json', 'User-Agent': `RuruChess/${VERSION}` },
    signal: AbortSignal.timeout(10_000),
  });
  // 404: δεν υπάρχει ακόμη καμία έκδοση
  if (r.status === 404) return (cached = none);
  if (!r.ok) throw new HttpError(502, `GitHub: ${r.status}`);
  const rel = (await r.json()) as { tag_name?: string; html_url?: string; assets?: unknown };
  const latest = String(rel.tag_name ?? '').replace(/^v/i, '') || null;
  // The in-app installer is currently Windows-specific. macOS builds still announce a new version and open
  // its release page, but never download or execute a Windows installer/portable archive.
  const files = process.platform === 'win32'
    ? releaseFiles(rel.assets, UPDATE_API ? '' : `https://github.com/${REPO}/releases/download/`, latest)
    : { setup: null, portable: null };
  cached = { current: VERSION, latest, newer: !!latest && newer(latest, VERSION), url: https(rel.html_url) ?? LINKS.releases, checkedAt: Date.now(), ...files, installed: INSTALLED };
  return cached;
}

/** Ανοίγει στον κανονικό browser μόνο συνδέσμους του έργου (όχι αυθαίρετες διευθύνσεις). */
function openLink(url: string): void {
  const ok =
    Object.values(LINKS).includes(url) ||
    (REPO !== null && url.startsWith(`https://github.com/${REPO}/`)) ||
    // οι πηγές των μαθημάτων και η άδειά τους
    /^https:\/\/en\.wikipedia\.org\/w\/index\.php\?title=[\w%().,'-]+&oldid=\d+$/.test(url) ||
    url === 'https://creativecommons.org/licenses/by-sa/4.0/' ||
    // η σελίδα λήψης της βάσης αναφοράς (Lumbra's Gigabase)
    url === 'https://lumbrasgigabase.com/en/download-area-en/#pgn';
  if (!ok || !https(url)) throw new HttpError(400, 'Μη αποδεκτός σύνδεσμος');
  openExternal(url);
}

interface UpdateState {
  /** downloading → ready (κατέβηκε, ελέγχθηκε) → starting (τρέχει ο εγκαταστάτης) */
  status: 'downloading' | 'ready' | 'starting' | 'error';
  version: string;
  got: number;
  total: number;
  error?: string;
}

function sha256(file: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const h = crypto.createHash('sha256');
    fs.createReadStream(file)
      .on('error', reject)
      .on('data', (c) => h.update(c))
      .on('end', () => resolve(h.digest('hex')));
  });
}

/** `busy`: τρέχει εργασία (π.χ. εισαγωγή)· τότε η εγκατάσταση περιμένει, γιατί ο server δεν κλείνει στη μέση της. */
export function registerAbout(r: Router, busy: () => boolean = () => false): void {
  const downloads = path.join(appLocalDir(), '_downloads');
  const setupFile = (version: string) => path.join(downloads, `Ruru-Chess-Setup-${version}.exe`);
  // εγκαταστάτες που δεν χρειάζονται πια (της έκδοσης που μόλις εγκαταστάθηκε ή παλιότερης)· μιας νεότερης μένουν, και η μισή λήψη συνεχίζει
  try {
    for (const f of fs.readdirSync(downloads)) {
      const m = /^Ruru-Chess-Setup(?:-(\d+\.\d+\.\d+))?\.exe(?:\.part)?$/.exec(f);
      if (m && (!m[1] || !newer(m[1], VERSION))) fs.rmSync(path.join(downloads, f), { force: true });
    }
  } catch {
    // δεν υπάρχει ακόμη ο φάκελος
  }
  let state: UpdateState | null = null;
  /** ο χρήστης πάτησε «Ενημέρωση»: η εγκατάσταση ξεκινά μόλις τελειώσει η λήψη */
  let installAfter = false;
  const emit = () => r.broadcast('update', state);

  const launch = (st: UpdateState) => {
    if (busy()) {
      // ο εγκαταστάτης μένει στον δίσκο: το επόμενο «Ενημέρωση» τον βρίσκει αμέσως
      st.status = 'error';
      st.error = 'Τρέχει μια εργασία (π.χ. εισαγωγή). Πάτα «Ενημέρωση» όταν τελειώσει.';
    } else {
      st.status = 'starting';
      runInstaller(setupFile(st.version), ['/SILENT', '/CLOSEAPPLICATIONS']);
    }
    emit();
  };

  /** Λήψη και έλεγχος του εγκαταστάτη της νέας έκδοσης (μία φορά· αν υπάρχει ήδη σωστός, έτοιμος αμέσως). */
  const download = (): UpdateState => {
    const setup = INSTALLED && cached?.newer && cached.latest ? cached.setup : null;
    const version = cached?.latest;
    if (!setup || !version) throw new HttpError(409, 'Δεν υπάρχει ενημέρωση για εγκατάσταση');
    if (state && state.version === version && state.status !== 'error') return state;
    const st: UpdateState = { status: 'downloading', version, got: 0, total: setup.bytes };
    state = st;
    let last = 0;
    void (async () => {
      const file = setupFile(version);
      try {
        if (!(fs.existsSync(file) && (await sha256(file)) === setup.sha256)) {
          // εδώ και όχι στην αρχή: το downloads.ts παίρνει το VERSION από αυτό το αρχείο
          const { download: get } = await import('./downloads.ts');
          fs.mkdirSync(downloads, { recursive: true });
          await get(setup.url, file, new AbortController().signal, (got, total) => {
            st.got = got;
            st.total = total || setup.bytes;
            if (Date.now() - last > 400) {
              last = Date.now();
              emit();
            }
          });
          if ((await sha256(file)) !== setup.sha256) {
            fs.rmSync(file, { force: true });
            throw new Error('Το αρχείο που κατέβηκε δεν είναι το σωστό (έλεγχος SHA-256). Πάτα ξανά «Ενημέρωση».');
          }
        }
        st.status = 'ready';
        st.got = st.total;
        if (installAfter) {
          installAfter = false;
          launch(st);
        } else emit();
      } catch (e) {
        const msg = (e as Error).message;
        installAfter = false;
        st.status = 'error';
        st.error = msg === 'fetch failed' ? 'Δεν έγινε η λήψη: έλεγξε τη σύνδεση στο internet και πάτα ξανά «Ενημέρωση».' : msg;
        emit();
      }
    })();
    emit();
    return st;
  };

  r.get('/api/update/state', () => state);
  // αυτόματη λήψη (από την ειδοποίηση, όταν δεν την έκλεισε ο χρήστης στις Ρυθμίσεις)
  r.post('/api/update/download', () => download());
  // «Ενημέρωση» / «Εγκατάσταση τώρα»: τώρα αν κατέβηκε, αλλιώς μόλις κατέβει
  r.post('/api/update/install', () => {
    if (state?.status === 'ready' && state.version === cached?.latest) {
      launch(state);
      return state;
    }
    if (state?.status === 'starting') return state;
    installAfter = true;
    return download();
  });
  // root / started: για το scripts/open-dev.mjs (τρέχει ο κώδικας αυτού του φακέλου, ξεκίνησε μετά την τελευταία αλλαγή;)
  r.get('/api/version', () => ({ name: 'KnightBase', version: VERSION, node: process.versions.node, pid: process.pid, root: APP_ROOT, started: STARTED, links: LINKS, autoUpdateAvailable: supportsAutomaticInstaller(process.platform, INSTALLED) }));
  r.get('/api/update', (req) => checkUpdate(req.query.get('force') === '1'));
  r.post('/api/open-link', (req) => {
    openLink(String(req.body?.url ?? ''));
    return { ok: true };
  });
}
