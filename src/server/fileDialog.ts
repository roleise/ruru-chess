/**
 * Διάλογοι αρχείων (άνοιγμα βάσης, αποθήκευση, «Προσθήκη μηχανής», βιβλία ανοιγμάτων), «Εμφάνιση στον φάκελο» και η
 * λίστα φακέλων του παραθύρου «Άνοιγμα».
 * - Με Electron (κανονική εγκατάσταση, σε κάθε λειτουργικό): ο διάλογος του Electron μέσω του window.ts (askHost / showItem),
 *   πάνω στο παράθυρο της εφαρμογής.
 * - Χωρίς Electron: Windows PowerShell (Windows Forms, όπως πάντα), Linux zenity ή kdialog, macOS osascript. Τα προγράμματα
 *   ξεκινούν πάντα με λίστα ορισμάτων, χωρίς shell, και τα ονόματα αρχείων / φακέλων δεν μπαίνουν ποτέ μέσα σε script.
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { Worker } from 'node:worker_threads';
import { findExecutable } from './desktop.ts';
import { HttpError } from './library.ts';
import { psQuote } from './psQuote.ts';
import { documentsDir } from './rename.ts';
import { askHost, type FileDialogRequest, type FileFilter } from './window.ts';

export type DialogKind = 'open' | 'save' | 'savebook' | 'savedb' | 'exe' | 'book';

const isSave = (kind: DialogKind) => kind === 'save' || kind === 'savebook' || kind === 'savedb';

/** Τα φίλτρα όπως τα θέλει ο διάλογος των Windows («Όνομα|*.a;*.b|…»): η μία πηγή για όλα τα λειτουργικά. */
export function winFilter(kind: DialogKind): string {
  return kind === 'savedb'
    ? 'Βάση Ruru (*.kbdb)|*.kbdb'
    : kind === 'book' || kind === 'savebook'
    ? 'Βιβλία Polyglot (*.bin)|*.bin|Όλα τα αρχεία (*.*)|*.*'
    : kind === 'exe'
    ? 'Μηχανές UCI (*.exe)|*.exe|Όλα τα αρχεία (*.*)|*.*'
    : kind === 'save'
      ? 'PGN (*.pgn)|*.pgn'
      : 'Βάσεις σκακιού (*.pgn;*.cbh;*.cbv;*.si4;*.si5;*.hce;*.kbdb;*.7z;*.zip)|*.pgn;*.cbh;*.cbv;*.si4;*.si5;*.hce;*.kbdb;*.skdb;*.7z;*.zip|PGN (*.pgn)|*.pgn|ChessBase (*.cbh;*.cbv)|*.cbh;*.cbv|Scid (*.si4;*.si5)|*.si4;*.si5|Αρχειοθήκες (*.7z;*.zip)|*.7z;*.zip|Όλα τα αρχεία (*.*)|*.*';
}

/** «Όνομα|*.a;*.b|…» → [{ name, extensions: ['a', 'b'] }]· `*.*` → `*` (όλα τα αρχεία). */
export function parseWinFilter(filter: string): FileFilter[] {
  const parts = filter.split('|');
  const out: FileFilter[] = [];
  for (let i = 0; i + 1 < parts.length; i += 2) {
    const extensions = parts[i + 1]
      .split(';')
      .map((p) => p.trim())
      .map((p) => (p === '*.*' || p === '*' ? '*' : p.replace(/^\*\./, '')))
      .filter(Boolean);
    out.push({ name: parts[i], extensions: [...new Set(extensions)] });
  }
  return out;
}

/**
 * Τα φίλτρα ανά λειτουργικό: εκτός Windows χωρίς φίλτρο για τις μηχανές (δεν έχουν κατάληξη)· στο Linux και με κεφαλαία
 * (`pgn`, `PGN`), γιατί εκεί τα φίλτρα κάνουν διάκριση πεζών-κεφαλαίων.
 */
export function dialogFilters(kind: DialogKind, platform: NodeJS.Platform = process.platform): FileFilter[] {
  if (kind === 'exe' && platform !== 'win32') return [];
  const filters = parseWinFilter(winFilter(kind));
  if (platform === 'win32' || platform === 'darwin') return filters;
  return filters.map((f) => ({ name: f.name, extensions: [...new Set(f.extensions.flatMap((e) => (e === '*' ? [e] : [e.toLowerCase(), e.toUpperCase()])))] }));
}

/** Το αίτημα προς το Electron (χωρίς id): φάκελος και όνομα γίνονται μία προεπιλεγμένη διαδρομή. */
export function hostDialogRequest(kind: DialogKind, initialDir: string, name: string, platform: NodeJS.Platform = process.platform): Omit<FileDialogRequest, 'id'> {
  return {
    type: 'file-dialog',
    mode: isSave(kind) ? 'save' : 'open',
    multi: kind === 'open',
    filters: dialogFilters(kind, platform),
    defaultPath: initialDir && name ? path.join(initialDir, name) : initialDir || name,
  };
}

const SAVE_EXT: Partial<Record<DialogKind, string>> = { save: '.pgn', savebook: '.bin', savedb: '.kbdb' };

/** Η κατάληξη της αποθήκευσης, αν λείπει (το GTK, το zenity και το osascript δεν την προσθέτουν όπως τα Windows). */
export function ensureExt(kind: DialogKind, file: string): string {
  const ext = SAVE_EXT[kind];
  return ext && !file.toLowerCase().endsWith(ext) ? file + ext : file;
}

// ---------------------------------------------------------------------------
// Windows: PowerShell (Windows Forms), αυτούσιο από την παλιά εκδοχή του api.ts (golden test στο fileDialog.test.ts)

/** Το script του PowerShell για τον διάλογο αρχείων των Windows. */
export function powershellScript(kind: DialogKind, initialDir: string, name: string): string {
  const filter = winFilter(kind);
  const script = [
    '[Console]::OutputEncoding = [System.Text.Encoding]::UTF8',
    'Add-Type -AssemblyName System.Windows.Forms',
    '$owner = New-Object System.Windows.Forms.Form',
    '$owner.TopMost = $true',
    '$owner.ShowInTaskbar = $false',
    '$owner.StartPosition = "CenterScreen"',
    '$owner.Size = New-Object System.Drawing.Size(1,1)',
    '$owner.Show()',
    '$owner.Activate()',
    kind === 'save' || kind === 'savebook' || kind === 'savedb' ? '$d = New-Object System.Windows.Forms.SaveFileDialog' : '$d = New-Object System.Windows.Forms.OpenFileDialog',
    `$d.Filter = ${psQuote(filter)}`,
    kind === 'open' ? '$d.Multiselect = $true' : '',
    initialDir ? `$d.InitialDirectory = ${psQuote(initialDir)}` : '',
    name ? `$d.FileName = ${psQuote(name)}` : '',
    '$r = $d.ShowDialog($owner)',
    '$owner.Close()',
    'if ($r -eq [System.Windows.Forms.DialogResult]::OK) { if ($d.FileNames) { $d.FileNames -join "`n" } else { $d.FileName } }',
  ]
    .filter(Boolean)
    .join('\n');
  return script;
}

/** Διάλογος αρχείων των Windows (μέσω PowerShell). */
function powershellDialog(kind: DialogKind, initialDir: string, name: string): Promise<string[]> {
  const encoded = Buffer.from(powershellScript(kind, initialDir, name), 'utf16le').toString('base64');
  return new Promise((resolve, reject) => {
    const p = spawn('powershell.exe', ['-NoProfile', '-STA', '-NonInteractive', '-EncodedCommand', encoded], { windowsHide: true });
    let out = '';
    p.stdout.on('data', (d: Buffer) => (out += d.toString('utf8')));
    p.on('error', reject);
    p.on('close', () => resolve(out.split(/\r?\n/).map((s) => s.trim()).filter(Boolean)));
  });
}

// ---------------------------------------------------------------------------
// Linux (zenity / kdialog) και macOS (osascript)

/** Ο φάκελος από όπου ξεκινά ο διάλογος εκτός Windows: ο απόλυτος `initialDir` αν υπάρχει, αλλιώς τα Έγγραφα. */
export function startDir(initialDir: string, fallback = documentsDir(), exists: (p: string) => boolean = fs.existsSync): string {
  return initialDir && path.posix.isAbsolute(initialDir) && exists(initialDir) ? initialDir : fallback;
}

/**
 * Η αρχική διαδρομή για zenity / kdialog: ο φάκελος με το όνομα (μόνο το τελευταίο κομμάτι του) ή, χωρίς όνομα, ο φάκελος
 * με «/» στο τέλος (αλλιώς το zenity ανοίγει τον γονικό του). Πάντα απόλυτη, άρα ποτέ δεν διαβάζεται ως διακόπτης (π.χ. «-rf»).
 */
export function startPath(dir: string, name: string): string {
  return name ? path.posix.join(dir, path.posix.basename(name)) : dir.replace(/\/*$/, '/');
}

const patterns = (f: FileFilter) => f.extensions.map((e) => (e === '*' ? '*' : `*.${e}`)).join(' ');

/** Ορίσματα του zenity: η αρχική διαδρομή ως ένα όρισμα `--filename=…`, πολλά αρχεία χωρισμένα με αλλαγή γραμμής (όχι «|»). */
export function zenityArgs(kind: DialogKind, start: string): string[] {
  const args = ['--file-selection', `--filename=${start}`];
  if (isSave(kind)) args.push('--save', '--confirm-overwrite');
  if (kind === 'open') args.push('--multiple', '--separator=\n');
  for (const f of dialogFilters(kind, 'linux')) args.push(`--file-filter=${f.name} | ${patterns(f)}`);
  return args;
}

/** Ορίσματα του kdialog: η αρχική διαδρομή (απόλυτη) και τα φίλτρα («*.a *.b|Όνομα», ένα ανά γραμμή), ένα αρχείο ανά γραμμή. */
export function kdialogArgs(kind: DialogKind, start: string): string[] {
  const filter = dialogFilters(kind, 'linux')
    .map((f) => `${patterns(f)}|${f.name}`)
    .join('\n');
  const args = [isSave(kind) ? '--getsavefilename' : '--getopenfilename', start];
  if (filter) args.push(filter);
  if (kind === 'open') args.push('--multiple', '--separate-output');
  return args;
}

/** zenity ή kdialog (στο KDE πρώτα το kdialog)· null αν δεν υπάρχει κανένα. */
export function linuxDialogTool(env: NodeJS.ProcessEnv = process.env, has: (name: string) => boolean = (n) => findExecutable(n, env) !== null): 'zenity' | 'kdialog' | null {
  const order = /kde/i.test(env.XDG_CURRENT_DESKTOP ?? '') ? (['kdialog', 'zenity'] as const) : (['zenity', 'kdialog'] as const);
  return order.find((t) => has(t)) ?? null;
}

/**
 * Το AppleScript του διαλόγου στο macOS: σταθερό κείμενο, χωρίς δεδομένα του χρήστη. Οι τιμές έρχονται ως ορίσματα (argv)
 * μετά το σταθερό «ruru» (από εκεί και πέρα τίποτα δεν διαβάζεται ως διακόπτης του osascript): τρόπος, φάκελος, όνομα.
 */
export const OSASCRIPT = [
  'on run argv',
  'set mode to item 2 of argv',
  'set startDir to POSIX file (item 3 of argv)',
  'activate',
  'if mode is "save" then',
  'return POSIX path of (choose file name default name (item 4 of argv) default location startDir)',
  'else if mode is "multi" then',
  'set out to ""',
  'repeat with f in (choose file default location startDir with multiple selections allowed)',
  'set out to out & POSIX path of f & linefeed',
  'end repeat',
  'return out',
  'else',
  'return POSIX path of (choose file default location startDir)',
  'end if',
  'end run',
];

/** Ορίσματα του osascript: το σταθερό script και, μετά το «ruru», τρόπος, φάκελος και όνομα αυτούσια. */
export function osascriptArgs(kind: DialogKind, dir: string, name: string): string[] {
  const mode = isSave(kind) ? 'save' : kind === 'open' ? 'multi' : 'one';
  return [...OSASCRIPT.flatMap((line) => ['-e', line]), 'ruru', mode, dir, path.posix.basename(name)];
}

/** Τρέχει τον διάλογο και διαβάζει μία διαδρομή ανά γραμμή· Άκυρο (exit 1, και το -128 του osascript): []. */
function runDialog(cmd: string, args: string[]): Promise<string[]> {
  return new Promise((resolve, reject) => {
    const p = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'ignore'] });
    const out: Buffer[] = [];
    p.stdout!.on('data', (d: Buffer) => out.push(d));
    p.on('error', reject);
    p.on('close', (code) =>
      resolve(
        code === 0
          ? Buffer.concat(out)
              .toString('utf8')
              .split('\n')
              .map((s) => s.replace(/\r$/, ''))
              .filter(Boolean)
          : [],
      ),
    );
  });
}

const withExt = (kind: DialogKind, paths: string[]) => (isSave(kind) ? paths.map((p) => ensureExt(kind, p)) : paths);

/** Διάλογος αρχείων: του Electron αν υπάρχει (σε κάθε λειτουργικό), αλλιώς του λειτουργικού. Άκυρο: []. */
export async function fileDialog(kind: DialogKind, initialDir: string, name: string): Promise<string[]> {
  const viaHost = askHost(hostDialogRequest(kind, initialDir, name));
  if (viaHost) return withExt(kind, await viaHost);
  if (process.platform === 'win32') return powershellDialog(kind, initialDir, name);
  const dir = startDir(initialDir);
  if (process.platform === 'darwin') return withExt(kind, await runDialog('osascript', osascriptArgs(kind, dir, name)));
  const tool = linuxDialogTool();
  if (!tool) throw new HttpError(501, 'Δεν βρέθηκε διάλογος αρχείων: εγκατέστησε το zenity (ή το kdialog). / No file dialog found: install zenity (or kdialog).');
  const start = startPath(dir, name);
  return withExt(kind, await runDialog(tool, tool === 'zenity' ? zenityArgs(kind, start) : kdialogArgs(kind, start)));
}

// ---------------------------------------------------------------------------
// «Εμφάνιση στον φάκελο» και η λίστα φακέλων του «Άνοιγμα»

/**
 * Η εντολή που δείχνει ένα αρχείο ή φάκελο στη διαχείριση αρχείων, χωρίς ποτέ να το ανοίξει / εκτελέσει: Windows `explorer`
 * (φάκελος, ή `/select,` για αρχείο)· macOS `open` (φάκελος) ή `open -R` (αρχείο, και φάκελος-πακέτο με κατάληξη, π.χ.
 * `.app`, που με σκέτο `open` θα ξεκινούσε)· Linux `xdg-open` μόνο σε φάκελο (για αρχείο ο φάκελός του).
 */
export function revealCommand(p: string, isDir: boolean, platform: NodeJS.Platform = process.platform): { cmd: string; args: string[] } {
  if (platform === 'win32') return { cmd: 'explorer.exe', args: [isDir ? p : `/select,${p}`] };
  if (platform === 'darwin') return { cmd: 'open', args: isDir && !path.posix.extname(p.replace(/\/+$/, '')) ? [p] : ['-R', p] };
  return { cmd: 'xdg-open', args: [isDir ? p : path.posix.dirname(p)] };
}

/** Αρχείο του παραθύρου «Άνοιγμα» (μόνο φάκελοι και βάσεις σκακιού). */
export interface FsEntry {
  name: string;
  path: string;
  dir: boolean;
  size: number;
}

/**
 * Τα περιεχόμενα ενός φακέλου για το παράθυρο «Άνοιγμα». Χωρίς φάκελο: στα Windows οι δίσκοι, αλλού η ρίζα `/`. `parent`:
 * ο γονικός φάκελος, '' για τους δίσκους (Windows), null όταν δεν υπάρχει «Πάνω» (δίσκοι, ρίζα `/`).
 */
export function listFolder(dir: string, platform: NodeJS.Platform = process.platform): { dir: string; parent: string | null; entries: FsEntry[] } {
  if (!dir && platform === 'win32') {
    // δίσκοι
    const drives = 'CDEFGHIJKLMNOPQRSTUVWXYZ'.split('').map((d) => `${d}:\\`).filter((d) => fs.existsSync(d));
    return { dir: '', parent: null, entries: drives.map((d) => ({ name: d, path: d, dir: true, size: 0 })) };
  }
  if (!dir) dir = '/';
  const entries = fs
    .readdirSync(dir, { withFileTypes: true })
    .filter((e) => !e.name.startsWith('$') && !e.name.startsWith('.'))
    .map((e) => {
      const p = path.join(dir, e.name);
      let size = 0;
      let isDir = e.isDirectory();
      try {
        const st = fs.statSync(p);
        size = st.size;
        isDir = st.isDirectory();
      } catch {
        // χωρίς πρόσβαση
      }
      return { name: e.name, path: p, dir: isDir, size };
    })
    .filter((e) => e.dir || /\.(pgn|cbh|cbv|cbz|si4|si5|hce|kbdb|skdb|7z|zip)$/i.test(e.name))
    .sort((a, b) => (a.dir === b.dir ? a.name.localeCompare(b.name, 'el') : a.dir ? -1 : 1));
  const parent = path.dirname(dir) === dir ? (platform === 'win32' ? '' : null) : path.dirname(dir);
  return { dir, parent, entries };
}


const folderScans = new Map<string, Promise<ReturnType<typeof listFolder>>>();
export async function listFolderAsync(dir: string): Promise<ReturnType<typeof listFolder>> {
  let scan = folderScans.get(dir);
  if (!scan) {
    const worker = new Worker(new URL('./folderListWorker.ts', import.meta.url), {workerData:dir});
    worker.unref();
    scan = new Promise<ReturnType<typeof listFolder>>((resolve, reject) => {
      worker.once('message', data => data.error ? reject(new Error(data.error)) : resolve(data.result));
      worker.once('error', reject);
      worker.once('exit', code => reject(new Error('Folder scan exited: '+code)));
    }).finally(() => { folderScans.delete(dir); });
    folderScans.set(dir, scan);
  }
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      scan,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new HttpError(504, 'Folder listing timed out. Choose another folder or try again.')), 5000);
      }),
    ]);
  } finally { clearTimeout(timer); }
}
