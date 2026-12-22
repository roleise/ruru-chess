/**
 * Βιβλίο PDF δίπλα στη σκακιέρα (ψηφιακό ή σκαναρισμένο): προβολή σελίδα-σελίδα με το pdf.js, χωρίς internet (βλ.
 * pdfjs.ts). Επιλογή ή σύρσιμο του αρχείου, μεγέθυνση, και η τελευταία σελίδα κάθε PDF (όνομα + μέγεθος), ώστε να
 * συνεχίζεις από εκεί που έμεινες. Όλα γίνονται τοπικά, στον υπολογιστή.
 *
 * «Διαγράμματα»: η σελίδα (σε ~1600 pixel) πάει στον τοπικό server (POST /api/book/page-diagrams), που βρίσκει τις
 * σκακιέρες και τις θέσεις τους· ένα κλικ στο πλαίσιο ενός διαγράμματος τη στήνει στη σκακιέρα. «Κόψε»: ο χρήστης
 * σέρνει ένα ορθογώνιο γύρω από ένα διάγραμμα που δεν βρέθηκε μόνο του.
 *
 * «Εισαγωγή σελίδων»: οι κινήσεις μίας σελίδας ή λίγων σελίδων (ως 20: ένα κεφάλαιο ή μία παρτίδα) στη σκακιέρα. Το
 * PDF ανεβαίνει στον τοπικό server μία φορά, την πρώτη που ζητείται (POST /api/book/pdf-session), και το αντίγραφό του
 * σβήνεται όταν αλλάζει το PDF ή κλείνει το πάνελ ή το παράθυρο.
 *
 * «Απόκομμα»: ο χρήστης σέρνει ορθογώνια γύρω από ό,τι θέλει (μία παρτίδα από δύο στη σελίδα, μια στήλη, τη συνέχεια
 * στην επόμενη σελίδα), ως 8 με τη σειρά. Τα αποκόμματα (σε ~1600 pixel η σελίδα) διαβάζονται στον server σαν
 * σκαναρισμένες σελίδες (POST /api/book/snip-import) και οι παρτίδες τους πάνε στη σκακιέρα· «Από τη θέση της σκακιέρας»:
 * οι κινήσεις τους ξεκινούν από τη θέση που είναι τώρα στη σκακιέρα (π.χ. ένα διάγραμμα που στήθηκε με κλικ).
 *
 * «Βάση μελέτης» (κάτω μπάρα): η βάση όπου πάνε οι παρτίδες και οι θέσεις του βιβλίου (βλ. studyDb.ts).
 * «Αποθήκευση & Νέα» γράφει την παρτίδα της σκακιέρας εκεί και καθαρίζει τη σκακιέρα· τα ◀ ▶ φέρνουν στη σκακιέρα τις
 * εγγραφές της βάσης (σειρά αποθήκευσης)· «Αποθήκευση όλων» γράφει τα διαγράμματα της σελίδας ως ξεχωριστές θέσεις.
 */
import { useEffect, useRef, useState } from 'react';
import { Bookmark, Check, ChevronLeft, ChevronRight, Crop, Database, FileInput, FileText, FolderOpen, Grid3x3, MoveHorizontal, Pencil, Save, SaveAll, ScanSearch, Scissors, Upload, X, ZoomIn, ZoomOut } from 'lucide-react';
import type { PDFDocumentProxy, RenderTask } from 'pdfjs-dist';
import { ApiError, api, onServerEvent, pickFiles, type DbInfo } from '../api.ts';
import { L } from '../i18n.ts';
import { reportError, useApp } from '../store.ts';
import { openPdf } from './pdfjs.ts';
import { addMark, loadMarks, markLabel, removeMark, renameMark, saveMarks, type PdfMark } from './bookmarks.ts';
import { bookEvent, diagramsPgn, storeStudyDb, storedStudyDb } from './studyDb.ts';
import './pdf-panel.css';

const MIN_ZOOM = 0.25;
const MAX_ZOOM = 4;
/** το πλάτος της εικόνας της σελίδας για την αναγνώριση των διαγραμμάτων (όσο και να είναι η μεγέθυνση) */
const DETECT_W = 1600;
/** του «Αποκόμματος»: ~300–350 DPI (ως 4,5 pixel ανά pt), για τα μικρά γράμματα στο PP-OCR */
const SNIP_W = 2600;

/** Ένα διάγραμμα της σελίδας (server: pagediagrams.ts)· το `box` σε κλάσματα της σελίδας (0–1). */
interface Diagram {
  box: { x: number; y: number; w: number; h: number };
  /** FEN με τα λευκά να παίζουν */
  fen: string;
  valid: boolean;
  source: 'net' | 'shapes';
}
/** η απάντηση του server: το `box` εδώ σε pixel της εικόνας `w` × `h` */
type Found = { w: number; h: number; diagrams: Diagram[] };

/** «Εισαγωγή σελίδων»: το μεγαλύτερο εύρος σε μία ανάγνωση (server: MAX_SESSION_PAGES) */
const MAX_PAGES = 20;
/** Μια παρτίδα από τις σελίδες που διαβάστηκαν (server: books/import.ts)· `moves` 0: η θέση ενός διαγράμματος. */
interface PageGame {
  title: string;
  white: string;
  black: string;
  moves: number;
  pgn: string;
  page?: number;
}
type StartMode = 'auto' | 'board' | 'start';
type PagesResult = { games: PageGame[]; cancelled?: boolean; usedBoard?: boolean; recognition?: {empty: boolean; unplaced: number; readErrors: number; unverifiedDiagrams: number} };
/** η πρόοδος (γεγονός `bookPages` του server)· `upload`: το PDF ανεβαίνει */
type Progress = { status: 'upload' | 'reading' | 'ocr' | 'parsing'; page: number; pages: number };

/** «Απόκομμα»: τα περισσότερα αποκόμματα σε μία εισαγωγή (server: MAX_SNIPS) */
const MAX_SNIPS = 8;
/** Ένα απόκομμα, με τη σειρά που το έκοψε ο χρήστης: `box` σε κλάσματα της σελίδας, `png` σε base64. */
interface Snip {
  page: number;
  box: Diagram['box'];
  png: string;
  /** pixel ανά ίντσα της εικόνας του (για το μέγεθος της σελίδας του στον server) */
  dpi: number;
  /** έχει κείμενο του PDF (ψηφιακό): ο server το διαβάζει από το κείμενο, όχι από την εικόνα */
  text: boolean;
}

/** Κείμενο του PDF μέσα στην περιοχή `area` (κλάσματα από πάνω αριστερά) της σελίδας `n`: η αρχή ή το κέντρο ενός κομματιού. */
async function textIn(doc: PDFDocumentProxy, n: number, area: Diagram['box']): Promise<boolean> {
  const p = await doc.getPage(n);
  const vp = p.getViewport({ scale: 1 });
  const tc = await p.getTextContent();
  const inside = (x: number, y: number) => {
    const [vx, vy] = vp.convertToViewportPoint(x, y);
    return vx >= area.x * vp.width && vx <= (area.x + area.w) * vp.width && vy >= area.y * vp.height && vy <= (area.y + area.h) * vp.height;
  };
  return tc.items.some((it) => 'str' in it && it.str.trim() !== '' && (inside(it.transform[4], it.transform[5]) || inside(it.transform[4] + it.width / 2, it.transform[5] + it.height / 2)));
}

/** Η σελίδα `n` σε ~`targetW` pixel πλάτος (όποια κι αν είναι η μεγέθυνση της προβολής), και πόσα pixel ανά pt. */
async function renderPage(doc: PDFDocumentProxy, n: number, targetW = DETECT_W, maxScale = 4): Promise<{ canvas: HTMLCanvasElement; scale: number }> {
  const p = await doc.getPage(n);
  const scale = Math.min(maxScale, Math.max(1, targetW / p.getViewport({ scale: 1 }).width));
  const vp = p.getViewport({ scale });
  const canvas = document.createElement('canvas');
  canvas.width = Math.floor(vp.width);
  canvas.height = Math.floor(vp.height);
  await p.render({ canvas, viewport: vp }).promise;
  return { canvas, scale };
}

/** Η περιοχή `area` (κλάσματα) της εικόνας σε δικό της canvas. */
function cropTo(full: HTMLCanvasElement, area: Diagram['box']): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(area.w * full.width));
  c.height = Math.max(1, Math.round(area.h * full.height));
  c.getContext('2d')!.drawImage(full, Math.round(area.x * full.width), Math.round(area.y * full.height), c.width, c.height, 0, 0, c.width, c.height);
  return c;
}

/** Ένα canvas σε PNG, σε base64 (για το JSON του server). */
async function pngBase64(c: HTMLCanvasElement): Promise<string> {
  const png = await new Promise<Blob | null>((r) => c.toBlob(r, 'image/png'));
  if (!png) throw new Error(L('Η εικόνα της σελίδας δεν φτιάχτηκε.', 'The page image could not be made.'));
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result).replace(/^data:[^,]*,/, ''));
    r.onerror = () => reject(r.error ?? new Error('FileReader'));
    r.readAsDataURL(png);
  });
}

/** Το PDF (ή το PDF που βγήκε από EPUB) στον τοπικό server, για την «Εισαγωγή σελίδων» / «Απόκομμα». */
async function startSession(blob: Blob, name: string): Promise<string> {
  const res = await fetch(`/api/book/pdf-session?name=${encodeURIComponent(name)}`, { method: 'POST', headers: { 'Content-Type': 'application/pdf' }, body: blob });
  const data = (await res.json().catch(() => null)) as { sid?: string; error?: string } | null;
  if (!res.ok || !data?.sid) throw new Error(data?.error ?? `HTTP ${res.status}`);
  return data.sid;
}

/** Μετατροπή EPUB σε ψηφιακό PDF στον τοπικό server (με disk cache). */
async function convertEpub(f: File): Promise<ArrayBuffer> {
  const res = await fetch(`/api/book/epub-to-pdf?name=${encodeURIComponent(f.name)}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/epub+zip' },
    body: f,
  });
  if (!res.ok) {
    const data = (await res.json().catch(() => null)) as { error?: string } | null;
    throw new Error(data?.error ?? `HTTP ${res.status}`);
  }
  return res.arrayBuffer();
}

/** Το αντίγραφο του PDF σβήνεται στον server (`keepalive`: φτάνει και όταν κλείνει το παράθυρο). */
const closeSession = (sid: string) => void fetch(`/api/book/pdf-session/${sid}/close`, { method: 'POST', keepalive: true }).catch(() => {});

const gameName = (g: PageGame) => [g.white, g.black].filter(Boolean).join(' – ') || g.title;
/** «12 κιν.», ή για θέση διαγράμματος «θέση · σ. 45» */
const gameSize = (g: PageGame) =>
  g.moves ? L(`${g.moves} κιν.`, `${g.moves} mv.`) : g.page ? L(`θέση · σ. ${g.page}`, `position · p. ${g.page}`) : L('θέση', 'position');

/** Η θέση με την πλευρά που παίζει. */
const withTurn = (fen: string, turn: 'w' | 'b') => fen.split(' ').map((p, i) => (i === 1 ? turn : p)).join(' ');

/** Η εικόνα (ή ένα κομμάτι της σελίδας) στον server· τα διαγράμματα με το `box` σε pixel της εικόνας. */
async function detect(c: HTMLCanvasElement, single: boolean): Promise<Found> {
  const png = await new Promise<Blob | null>((r) => c.toBlob(r, 'image/png'));
  if (!png) throw new Error(L('Η εικόνα της σελίδας δεν φτιάχτηκε.', 'The page image could not be made.'));
  const res = await fetch(`/api/book/page-diagrams${single ? '?single=1' : ''}`, { method: 'POST', headers: { 'Content-Type': 'image/png' }, body: png });
  const data = (await res.json().catch(() => null)) as (Found & { error?: string }) | null;
  if (!res.ok || !data) throw new Error(data?.error ?? `HTTP ${res.status}`);
  return data;
}

const isPdf = (f: File) => f.type === 'application/pdf' || /\.pdf$/i.test(f.name);
const isEpub = (f: File) => f.type === 'application/epub+zip' || /\.epub$/i.test(f.name);
const pageKey = (f: File) => `kb.pdfPage:${f.name}:${f.size}`;

function storedPage(f: File): number {
  try {
    return Number(localStorage.getItem(pageKey(f))) || 1;
  } catch {
    return 1;
  }
}

/** Τα σφάλματα του pdf.js, με λόγια για τον χρήστη. */
function pdfError(e: unknown): string {
  const name = (e as { name?: string } | null)?.name;
  if (name === 'PasswordException') return L('Το PDF έχει κωδικό. Άνοιξέ το, αποθήκευσέ το χωρίς κωδικό και δοκίμασε ξανά.', 'The PDF is password-protected. Open it, save it without a password and try again.');
  if (name === 'InvalidPDFException') return L('Το αρχείο δεν είναι έγκυρο PDF ή είναι κατεστραμμένο.', 'The file is not a valid PDF or it is damaged.');
  const msg = (e as Error | null)?.message ?? String(e);
  return L(`Το PDF δεν άνοιξε: ${msg}`, `The PDF did not open: ${msg}`);
}

/** «Βάση μελέτης»: τι δείχνει η σκακιέρα και οι ενέργειές της. */
export interface StudyLink {
  /** η παρτίδα της σκακιέρας, όταν είναι από βάση */
  board?: { dbId: string; gameId: number };
  /** η σκακιέρα έχει κάτι για αποθήκευση (όχι η αρχική θέση χωρίς κινήσεις) */
  canSave: boolean;
  /** η παρτίδα της σκακιέρας στη βάση (`event` όταν δεν έχει) και καθαρή σκακιέρα· false: δεν έγινε */
  save: (dbId: string, event: string) => Promise<boolean>;
  /** η παρτίδα `gameId` της βάσης στη σκακιέρα· false: δεν φορτώθηκε (π.χ. ο χρήστης κράτησε τις αλλαγές του) */
  open: (dbId: string, gameId: number, viewKey: string) => Promise<boolean>;
}

/** η επιλογή «+ Νέα βάση…» της λίστας */
const NEW_DB = '__new__';

/**
 * `onPosition`: θέση διαγράμματος για τη σκακιέρα· `edit`: πρώτα στο «Στήσε θέση». `onGame`: παρτίδα από την «Εισαγωγή
 * σελίδων» (PGN) για τη σκακιέρα· false όταν δεν φορτώθηκε (π.χ. ο χρήστης κράτησε τις αλλαγές του). `study`: η «Βάση
 * μελέτης».
 */
export function PdfPanel({
  onClose,
  onPosition,
  onGame,
  boardFen,
  study,
}: {
  onClose: () => void;
  onPosition: (fen: string, edit: boolean) => void;
  onGame: (pgn: string) => boolean;
  /** η θέση που είναι τώρα στη σκακιέρα («Απόκομμα» με «Από τη θέση της σκακιέρας») */
  boardFen: () => string;
  study: StudyLink;
}) {
  const [file, setFile] = useState<File | null>(null);
  const [doc, setDoc] = useState<PDFDocumentProxy | null>(null);
  const [page, setPage] = useState(1);
  const [pageText, setPageText] = useState('1');
  /** οι σελιδοδείκτες του PDF (bookmarks.ts), το μικρό παράθυρό τους, και η σελίδα πριν από το τελευταίο άλμα σε σελιδοδείκτη */
  const [marks, setMarks] = useState<PdfMark[]>([]);
  const [marksOpen, setMarksOpen] = useState(false);
  const [markName, setMarkName] = useState('');
  const [renaming, setRenaming] = useState<PdfMark | null>(null);
  const [back, setBack] = useState<number | null>(null);
  const marksRef = useRef<HTMLSpanElement>(null);
  /** null: προσαρμογή στο πλάτος */
  const [zoom, setZoom] = useState<number | null>(null);
  /** η κλίμακα που φαίνεται (για το % και τα −/+ από την προσαρμογή στο πλάτος) */
  const [shown, setShown] = useState(1);
  const [width, setWidth] = useState(0);
  const [busy, setBusy] = useState(false);
  const [busyMsg, setBusyMsg] = useState('');
  const [error, setError] = useState('');
  const [dragging, setDragging] = useState(false);
  /** τα διαγράμματα κάθε σελίδας που ζητήθηκαν (για το ανοιχτό PDF)· `hidden`: σελίδες με κρυμμένα πλαίσια */
  const [found, setFound] = useState<Record<number, Diagram[]>>({});
  const [hidden, setHidden] = useState<ReadonlySet<number>>(new Set());
  const [scanning, setScanning] = useState(false);
  /** «Κόψε»: σύρσιμο ορθογωνίου πάνω στη σελίδα· `rect` το ορθογώνιο όσο σέρνεται (κλάσματα της σελίδας) */
  const [cropping, setCropping] = useState(false);
  const [rect, setRect] = useState<{ x0: number; y0: number; x1: number; y1: number } | null>(null);
  /** το διάγραμμα που πατήθηκε: μενού δίπλα του */
  const [pick, setPick] = useState<Diagram | null>(null);
  const [note, setNote] = useState('');
  /** «Εισαγωγή σελίδων»: η μπάρα «Από – Έως», η πρόοδος, οι παρτίδες που βρέθηκαν και αυτή που φορτώθηκε */
  const [imp, setImp] = useState<{ from: string; to: string } | null>(null);
  const [reading, setReading] = useState<Progress | null>(null);
  const [games, setGames] = useState<PageGame[]>([]);
  /** από πού είναι η λίστα `games`: «Εισαγωγή σελίδων» ή «Απόκομμα» (φαίνεται στη μπάρα του) */
  const [gamesFrom, setGamesFrom] = useState<'pages' | 'snip'>('pages');
  const [current, setCurrent] = useState(-1);
  const [impNote, setImpNote] = useState('');
  /** «Απόκομμα»: η μπάρα του ανοιχτή (και το σύρσιμο ορθογωνίων), η ουρά, η εικόνα που ετοιμάζεται, η εισαγωγή που τρέχει */
  const [snipping, setSnipping] = useState(false);
  const [snips, setSnips] = useState<Snip[]>([]);
  const [snipBusy, setSnipBusy] = useState(false);
  const [snipRun, setSnipRun] = useState<Progress | null>(null);
  const [snipNote, setSnipNote] = useState('');
  const [snipUsedBoard, setSnipUsedBoard] = useState(false);
  const [startMode, setStartMode] = useState<StartMode>('auto');
  /** «Μόνο κινήσεις (χωρίς σχόλια)», της «Εισαγωγής σελίδων» και του «Αποκόμματος» */
  const [movesOnly, setMovesOnly] = useState(false);
  /** η ταυτότητα της εισαγωγής αποκομμάτων που τρέχει (για την πρόοδο και την «Ακύρωση») */
  const snipId = useRef<string | null>(null);
  /** «Βάση μελέτης»: η βάση του PDF, η λίστα της (σειρά αποθήκευσης· `index` 1…: η παρτίδα της σκακιέρας εκεί) */
  const library = useApp((s) => s.library);
  const toast = useApp((s) => s.toast);
  const [studyDb, setStudyDb] = useState<string | null>(null);
  const [list, setList] = useState<{ key: string; count: number; index: number | null } | null>(null);
  const [listRev, setListRev] = useState(0);
  const [studyBusy, setStudyBusy] = useState(false);
  /** «Αποθήκευση όλων»: οι σελίδες που γράφτηκαν, ανά βάση («dbId:σελίδα») */
  const [savedAll, setSavedAll] = useState<ReadonlySet<string>>(new Set());
  /** η συνεδρία στον server για το ανοιχτό PDF (από την πρώτη «Εισαγωγή»)· `stop`: «Ακύρωση» όσο ανεβαίνει */
  const sid = useRef<string | null>(null);
  const stop = useRef(false);
  const input = useRef<HTMLInputElement>(null);
  const view = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const docRef = useRef<PDFDocumentProxy | null>(null);
  /** το PDF Blob για ανέβασμα στον server (ίδιο με το αρχείο για PDF, ή το μετατρεμμένο PDF για EPUB) */
  const pdfBlobRef = useRef<Blob | null>(null);
  const closed = useRef(false);
  /** ροδέλα: η τελευταία κίνησή της και αν η συνέχειά της αγνοείται· `toBottom`: η νέα σελίδα ανοίγει στο κάτω μέρος */
  const wheel = useRef({ last: -Infinity, hold: false });
  const toBottom = useRef(false);
  const pages = doc?.numPages ?? 0;

  // το έγγραφο (και ο worker του) κλείνει μαζί με το πάνελ· και η συνεδρία της «Εισαγωγής σελίδων», και όταν κλείνει
  // το παράθυρο
  useEffect(() => {
    closed.current = false;
    const unload = () => {
      if (sid.current) closeSession(sid.current);
      sid.current = null;
      cancelSnips();
    };
    window.addEventListener('beforeunload', unload);
    return () => {
      closed.current = true;
      window.removeEventListener('beforeunload', unload);
      unload();
      void docRef.current?.loadingTask.destroy();
      docRef.current = null;
    };
  }, []);

  useEffect(
    () =>
      onServerEvent('bookPages', (p: Progress & { sid: string }) => {
        if (p.sid === sid.current) setReading((r) => r && { status: p.status, page: p.page, pages: p.pages });
      }),
    [],
  );
  useEffect(
    () =>
      onServerEvent('bookSnip', (p: Progress & { id: string }) => {
        if (p.id === snipId.current) setSnipRun((r) => r && { status: p.status, page: p.page, pages: p.pages });
      }),
    [],
  );

  const open = async (f: File | undefined) => {
    if (!f) return;
    const epub = isEpub(f);
    if (!isPdf(f) && !epub) {
      setError(L('Χρειάζεται αρχείο PDF ή EPUB.', 'A PDF or EPUB file is needed.'));
      return;
    }
    setBusy(true);
    setBusyMsg(epub ? L('Ετοιμάζεται το EPUB…', 'Preparing EPUB…') : L('Άνοιγμα…', 'Opening…'));
    setError('');
    try {
      const buf = epub ? await convertEpub(f) : await f.arrayBuffer();
      const blob = epub ? new Blob([buf], { type: 'application/pdf' }) : f;
      const d = await openPdf(new Uint8Array(buf));
      if (closed.current) {
        void d.loadingTask.destroy();
        return;
      }
      void docRef.current?.loadingTask.destroy();
      docRef.current = d;
      pdfBlobRef.current = blob;
      // άλλο βιβλίο: η συνεδρία του προηγούμενου κλείνει (και η ανάγνωσή του σταματά)
      if (sid.current) closeSession(sid.current);
      sid.current = null;
      setImp(null);
      setReading(null);
      setGames([]);
      setImpNote('');
      setDoc(d);
      setFile(f);
      setFound({});
      setHidden(new Set());
      setCropping(false);
      // (τα αποκόμματα είναι του προηγούμενου βιβλίου: η ουρά αδειάζει και η εισαγωγή τους σταματά)
      cancelSnips();
      snipId.current = null;
      setSnipRun(null);
      setSnips([]);
      setSnipping(false);
      setSnipNote('');
      setSnipUsedBoard(false);
      setStudyDb(storedStudyDb(f));
      setSavedAll(new Set());
      setMarks(loadMarks(f));
      setMarksOpen(false);
      setRenaming(null);
      setBack(null);
      setPage(Math.min(Math.max(1, storedPage(f)), d.numPages));
    } catch (e) {
      setError(epub ? (e as Error).message : pdfError(e));
    } finally {
      setBusy(false);
      setBusyMsg('');
    }
  };

  // η σελίδα: στο πεδίο, στην αρχή της, και αποθηκευμένη για το επόμενο άνοιγμα του ίδιου PDF
  useEffect(() => {
    setPageText(String(page));
    view.current?.scrollTo(0, 0);
    setPick(null);
    setRect(null);
    setNote('');
    if (!file) return;
    try {
      localStorage.setItem(pageKey(file), String(page));
    } catch {
      /* χωρίς αποθήκευση: την επόμενη φορά ανοίγει στην πρώτη σελίδα */
    }
  }, [file, page]);

  // το πλάτος για την προσαρμογή (με μικρή καθυστέρηση όσο σύρεται το διαχωριστικό)
  useEffect(() => {
    const el = view.current;
    if (!el) return;
    let t = 0;
    let first = true;
    const ro = new ResizeObserver(([e]) => {
      const w = Math.floor(e.contentRect.width);
      clearTimeout(t);
      if (first) setWidth(w);
      else t = window.setTimeout(() => setWidth(w), 120);
      first = false;
    });
    ro.observe(el);
    return () => {
      clearTimeout(t);
      ro.disconnect();
    };
  }, [doc]);

  useEffect(() => {
    const c = canvas.current;
    if (!doc || !c || (zoom === null && width <= 0)) return;
    let task: RenderTask | null = null;
    let alive = true;
    void (async () => {
      try {
        const p = await doc.getPage(page);
        if (!alive) return;
        const natural = p.getViewport({ scale: 1 });
        const scale = zoom ?? Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, width / natural.width));
        // καθαρή εικόνα και με τη μεγέθυνση των Windows (125 %, 150 %), ως ~16 εκατ. pixel
        const dpr = Math.min(window.devicePixelRatio || 1, Math.sqrt(16e6 / (natural.width * natural.height * scale * scale)));
        const vp = p.getViewport({ scale: scale * dpr });
        c.width = Math.floor(vp.width);
        c.height = Math.floor(vp.height);
        c.style.width = `${Math.floor(vp.width / dpr)}px`;
        c.style.height = `${Math.floor(vp.height / dpr)}px`;
        setShown(scale);
        // η προηγούμενη σελίδα με τη ροδέλα: στο κάτω μέρος της
        if (toBottom.current && view.current) view.current.scrollTop = view.current.scrollHeight;
        toBottom.current = false;
        task = p.render({ canvas: c, viewport: vp });
        await task.promise;
      } catch (e) {
        if (alive && (e as { name?: string } | null)?.name !== 'RenderingCancelledException') setError(pdfError(e));
      }
    })();
    return () => {
      alive = false;
      task?.cancel();
    };
  }, [doc, page, zoom, width]);

  // η βάση μελέτης, αν υπάρχει ακόμα στη βιβλιοθήκη
  const linkedInfo = library.find((d) => d.id === studyDb);
  const linked = linkedInfo ? linkedInfo.id : null;
  const boardDb = study.board?.dbId;
  const boardGame = study.board?.gameId;

  // η λίστα της βάσης μελέτης: πλήθος και η θέση της παρτίδας της σκακιέρας· ξανά μετά από κάθε αλλαγή της βάσης
  useEffect(() => {
    if (!linked) return setList(null);
    let alive = true;
    void (async () => {
      try {
        const v = await api.post<{ key: string; count: number }>(`/api/db/${linked}/view`, { filter: {}, sort: { col: 'id', desc: false } });
        let index: number | null = null;
        if (boardDb === linked && boardGame && v.count) {
          const n = await api.get<{ index: number }>(`/api/db/${linked}/neighbors?key=${encodeURIComponent(v.key)}&game=${boardGame}`);
          if (n.index >= 0) index = n.index + 1;
        }
        if (alive) setList({ key: v.key, count: v.count, index });
      } catch {
        if (alive) setList(null);
      }
    })();
    return () => {
      alive = false;
    };
  }, [linked, boardDb, boardGame, listRev]);
  useEffect(() => {
    if (!linked) return;
    const fn = (e: Event) => {
      if ((e as CustomEvent<string>).detail === linked) setListRev((r) => r + 1);
    };
    window.addEventListener('knightbase:db-changed', fn);
    return () => window.removeEventListener('knightbase:db-changed', fn);
  }, [linked]);

  const go = (n: number) => {
    if (!pages) return;
    const p = Math.min(pages, Math.max(1, Math.round(n) || 1));
    setPage(p);
    setPageText(String(p));
  };

  /** Οι σελιδοδείκτες αλλάζουν και μένουν για το επόμενο άνοιγμα του ίδιου PDF. */
  const updateMarks = (next: PdfMark[]) => {
    setMarks(next);
    if (file) saveMarks(file, next);
  };
  /** Άλμα σε σελιδοδείκτη (χωρίς να αλλάζει)· το «← σ. X» γυρίζει εκεί από όπου ήρθες. */
  const jumpTo = (n: number) => {
    if (n !== page) setBack(page);
    go(n);
    setMarksOpen(false);
  };
  const commitRename = () => {
    if (renaming) updateMarks(renameMark(marks, renaming.page, renaming.name));
    setRenaming(null);
  };
  // το παράθυρο των σελιδοδεικτών κλείνει με κλικ έξω από αυτό (κρατώντας μια μετονομασία που γράφεται)
  useEffect(() => {
    if (!marksOpen) return;
    const fn = (e: PointerEvent) => {
      if (marksRef.current?.contains(e.target as Node)) return;
      commitRename();
      setMarksOpen(false);
    };
    document.addEventListener('pointerdown', fn);
    return () => document.removeEventListener('pointerdown', fn);
  });

  const zoomBy =(k: number) => setZoom(Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, Math.round(shown * k * 100) / 100)));

  /** Τα πλαίσια των διαγραμμάτων της σελίδας `n` φαίνονται (`on`) ή κρύβονται. */
  const showOn = (n: number, on: boolean) =>
    setHidden((h) => {
      if (h.has(n) !== on) return h;
      const s = new Set(h);
      if (on) s.delete(n);
      else s.add(n);
      return s;
    });
  const noDiagram = () =>
    setNote(L('Δεν βρέθηκε διάγραμμα σε αυτή τη σελίδα. Με το «Κόψε» σέρνεις ένα ορθογώνιο γύρω από το διάγραμμα.', 'No diagram found on this page. With “Crop” you drag a rectangle around the diagram.'));

  /**
   * «Διαγράμματα»: η πρώτη φορά σε μια σελίδα τα ζητά από τον server· μετά το κουμπί (ή το Esc) κρύβει και ξαναδείχνει
   * τα πλαίσια από τη μνήμη, χωρίς νέο αίτημα.
   */
  const toggleDiagrams = () => {
    setCropping(false);
    setPick(null);
    const list = found[page];
    if (!list) return void scan();
    const on = hidden.has(page);
    showOn(page, on);
    if (on && !list.length) noDiagram();
    else setNote('');
  };

  /**
   * Ροδέλα στα όρια της σελίδας: στον πάτο προς τα κάτω η επόμενη, στην κορυφή προς τα πάνω η προηγούμενη (που ανοίγει
   * στο κάτω μέρος της). Μόνο μια κίνηση της ροδέλας που ξεκινά στο όριο, μετά από ~250 ms ησυχίας: όχι η συνέχεια μιας
   * κύλισης μέσα στη σελίδα, ούτε πολλές σελίδες μαζί.
   */
  const onWheel = (e: React.WheelEvent<HTMLDivElement>) => {
    if (e.ctrlKey || !e.deltaY) return;
    const w = wheel.current;
    const quiet = e.timeStamp - w.last > 250;
    w.last = e.timeStamp;
    if (w.hold && !quiet) return;
    w.hold = true;
    const el = e.currentTarget;
    const down = e.deltaY > 0;
    if (down ? page >= pages || el.scrollTop + el.clientHeight < el.scrollHeight - 2 : page <= 1 || el.scrollTop > 1) return;
    toBottom.current = !down;
    go(page + (down ? 1 : -1));
  };

  /**
   * Αναγνώριση στη σελίδα που φαίνεται: όλη («Διαγράμματα»), ή η περιοχή `area` που έκοψε ο χρήστης (κλάσματα της
   * σελίδας). Η σελίδα ζωγραφίζεται ξανά σε ~1600 pixel, όποια κι αν είναι η μεγέθυνση της προβολής.
   */
  const scan = async (area?: { x: number; y: number; w: number; h: number }) => {
    if (!doc || scanning) return;
    const n = page;
    setScanning(true);
    setNote('');
    setPick(null);
    try {
      const { canvas: full } = await renderPage(doc, n);
      const ox = area ? Math.round(area.x * full.width) : 0;
      const oy = area ? Math.round(area.y * full.height) : 0;
      const r = await detect(area ? cropTo(full, area) : full, Boolean(area));
      // από pixel της εικόνας που στάλθηκε σε κλάσματα της σελίδας
      const list = r.diagrams.map((d) => ({ ...d, box: { x: (ox + d.box.x) / full.width, y: (oy + d.box.y) / full.height, w: d.box.w / full.width, h: d.box.h / full.height } }));
      setFound((f) => ({ ...f, [n]: area ? [...(f[n] ?? []), ...list] : list }));
      showOn(n, true);
      if (area) {
        setCropping(false);
        setPick(list[0] ?? null);
      } else if (!list.length) noDiagram();
    } catch (e) {
      setNote(L(`Η αναγνώριση απέτυχε: ${(e as Error).message}`, `Recognition failed: ${(e as Error).message}`));
    } finally {
      setScanning(false);
    }
  };

  /** Η παρτίδα `i` της λίστας στη σκακιέρα. */
  const load = (i: number) => {
    if (games[i] && onGame(games[i].pgn)) setCurrent(i);
  };

  /**
   * Οι παρτίδες της «Εισαγωγής σελίδων» ή του «Αποκόμματος»: μία ανοίγει στη σκακιέρα, περισσότερες μένουν σε λίστα. Το
   * μήνυμα για τον χρήστη (`none`: όταν δεν βρέθηκε τίποτα).
   */
  const showGamesBase = (res: PagesResult | null, from: 'pages' | 'snip', none: string): string => {
    if (!res || res.cancelled) return L('Η ανάγνωση ακυρώθηκε.', 'Reading cancelled.');
    if (!res.games.length) return none;
    if (res.games.length === 1) {
      const g = res.games[0];
      return onGame(g.pgn) ? L(`Στη σκακιέρα: ${gameName(g) || L('η θέση', 'the position')} (${gameSize(g)})`, `On the board: ${gameName(g) || 'the position'} (${gameSize(g)})`) : '';
    }
    setGames(res.games);
    setGamesFrom(from);
    const n = res.games.length;
    return res.games.some((g) => g.moves)
      ? L(`Βρέθηκαν ${n} παρτίδες: διάλεξε ποια θα ανοίξει στη σκακιέρα.`, `${n} games found: choose which one opens on the board.`)
      : L(`Χωρίς κινήσεις· βρέθηκαν ${n} θέσεις διαγραμμάτων: διάλεξε ποια θα ανοίξει στη σκακιέρα.`, `No moves; ${n} diagram positions found: choose which one opens on the board.`);
  };

  const showGames = (res: PagesResult | null, from: 'pages' | 'snip', none: string): string => {
    const message = showGamesBase(res, from, none);
    const quality = res?.recognition;
    if (!quality || res?.cancelled) return message;
    const notes: string[] = [];
    if (quality.empty) notes.push(L('Η αναγνώριση δεν έδωσε θέσεις ή κινήσεις· έλεγξε τις αρχικές σελίδες.', 'Recognition returned no positions or moves; check the original pages.'));
    if (quality.unplaced) notes.push(L(`${quality.unplaced} σημεία δεν τοποθετήθηκαν με βεβαιότητα.`, `${quality.unplaced} passages could not be placed confidently.`));
    if (quality.readErrors) notes.push(L(`${quality.readErrors} σφάλματα ανάγνωσης.`, `${quality.readErrors} reading errors.`));
    if (quality.unverifiedDiagrams) notes.push(L(`${quality.unverifiedDiagrams} διαγράμματα δεν επιβεβαιώθηκαν από κινήσεις· έλεγξε τα κομμάτια.`, `${quality.unverifiedDiagrams} diagrams were not corroborated by moves; check the pieces.`));
    return [message, ...notes].filter(Boolean).join(' ');
  };

  /** «Εισαγωγή σελίδων»: οι σελίδες «Από» – «Έως» διαβάζονται στον server και οι παρτίδες τους πάνε στη σκακιέρα. */
  const importPages = async () => {
    if (!file || !imp || reading) return;
    const num = (s: string) => Math.min(pages, Math.max(1, Math.round(Number(s)) || page));
    const [from, to] = [num(imp.from), num(imp.to)].sort((a, b) => a - b);
    setImp({ from: String(from), to: String(to) });
    if (to - from + 1 > MAX_PAGES) {
      setImpNote(L(`Ως ${MAX_PAGES} σελίδες κάθε φορά (ένα κεφάλαιο ή μία παρτίδα).`, `Up to ${MAX_PAGES} pages at a time (a chapter or a game).`));
      return;
    }
    const d = docRef.current;
    stop.current = false;
    setImpNote('');
    setGames([]);
    setCurrent(-1);
    setReading({ status: 'upload', page: 0, pages: to - from + 1 });
    try {
      let res: PagesResult | null = null;
      for (let tries = 0; !res; tries++) {
        if (!sid.current) {
          const s = await startSession(pdfBlobRef.current ?? file, file.name);
          // άλλο βιβλίο ή κλειστό πάνελ στο μεταξύ
          if (docRef.current !== d) return closeSession(s);
          sid.current = s;
        }
        if (stop.current) break;
        try {
          res = await api.post<PagesResult>(`/api/book/pdf-session/${sid.current}/pages`, { from, to, ...(movesOnly ? { movesOnly: true } : {}) });
        } catch (e) {
          // η συνεδρία έκλεισε στον server (μία ώρα χωρίς χρήση ή επανεκκίνηση): το PDF ανεβαίνει ξανά, μία φορά
          if (!(e instanceof ApiError && e.status === 404 && !tries)) throw e;
          sid.current = null;
        }
      }
      if (docRef.current !== d) return;
      setImpNote(showGames(res, 'pages', L('Δεν βρέθηκαν κινήσεις σε αυτές τις σελίδες.', 'No moves were found on these pages.')));
    } catch (e) {
      if (docRef.current === d) setImpNote(L(`Η εισαγωγή απέτυχε: ${(e as Error).message}`, `Import failed: ${(e as Error).message}`));
    } finally {
      if (docRef.current === d) setReading(null);
    }
  };

  const cancelPages = () => {
    stop.current = true;
    if (sid.current) void api.post(`/api/book/pdf-session/${sid.current}/cancel`).catch(() => {});
  };

  /** «Απόκομμα»: η περιοχή `area` της σελίδας που φαίνεται στο τέλος της ουράς (εικόνα σε ~1600 pixel η σελίδα). */
  const addSnip = async (area: Diagram['box']) => {
    if (!doc || snipBusy || snips.length >= MAX_SNIPS) return;
    const d = doc;
    const n = page;
    setSnipBusy(true);
    setSnipNote('');
    try {
      const { canvas: full, scale } = await renderPage(d, n, SNIP_W, 4.5);
      const png = await pngBase64(cropTo(full, area));
      const text = await textIn(d, n, area).catch(() => false);
      if (docRef.current !== d) return;
      setSnips((s) => (s.length >= MAX_SNIPS ? s : [...s, { page: n, box: area, png, dpi: Math.round(scale * 72), text }]));
    } catch (e) {
      setSnipNote(L(`Το απόκομμα δεν φτιάχτηκε: ${(e as Error).message}`, `The snip could not be made: ${(e as Error).message}`));
    } finally {
      setSnipBusy(false);
    }
  };

  /**
   * «Εισαγωγή» των αποκομμάτων: διαβάζονται στον server με τη σειρά τους και οι παρτίδες τους πάνε στη σκακιέρα. Με
   * κείμενο του PDF μέσα τους (ψηφιακό), ο server τα διαβάζει από το κείμενο: το PDF ανεβαίνει μία φορά, στη συνεδρία της
   * «Εισαγωγής σελίδων» (και ξανά, μία φορά, αν έκλεισε στο μεταξύ).
   */
  const importSnips = async () => {
    if (!snips.length || snipRun) return;
    const d = docRef.current;
    const id = crypto.randomUUID();
    snipId.current = id;
    setSnipNote('');
    setSnipUsedBoard(false);
    setGames([]);
    setCurrent(-1);
    setSnipRun({ status: 'upload', page: 0, pages: snips.length });
    const body = {
      id,
      name: file?.name ?? '',
      snips: snips.map(({ page: p, png, dpi, box }) => ({ page: p, png, dpi, box })),
      startMode,
      ...(startMode !== 'start' ? { startFen: boardFen() } : {}),
      ...(movesOnly ? { movesOnly: true } : {}),
    };
    const digital = file && snips.some((s) => s.text) ? file : null;
    try {
      let res: PagesResult | null = null;
      for (let tries = 0; !res; tries++) {
        if (digital && !sid.current) {
          const s = await startSession(pdfBlobRef.current ?? digital, digital.name);
          if (docRef.current !== d) return closeSession(s);
          sid.current = s;
        }
        try {
          res = await api.post<PagesResult>('/api/book/snip-import', { ...body, ...(digital ? { sid: sid.current } : {}) });
        } catch (e) {
          if (!(digital && e instanceof ApiError && e.status === 404 && !tries)) throw e;
          sid.current = null;
        }
      }
      if (docRef.current === d) {
        setSnipUsedBoard(Boolean(res?.usedBoard && res.games.length > 0));
        setSnipNote(showGames(res, 'snip', L('Δεν βρέθηκαν κινήσεις στα αποκόμματα.', 'No moves were found in the snips.')));
      }
    } catch (e) {
      if (docRef.current === d) setSnipNote(L(`Η εισαγωγή απέτυχε: ${(e as Error).message}`, `Import failed: ${(e as Error).message}`));
    } finally {
      if (snipId.current === id) {
        snipId.current = null;
        setSnipRun(null);
      }
    }
  };

  /** «Ακύρωση» της εισαγωγής αποκομμάτων (και όταν αλλάζει το PDF ή κλείνει το πάνελ). */
  const cancelSnips = () => {
    if (snipId.current) void api.post(`/api/book/snip-import/${snipId.current}/cancel`).catch(() => {});
  };

  /** «Μόνο κινήσεις (χωρίς σχόλια)»: το ίδιο στη μπάρα της «Εισαγωγής σελίδων» και του «Αποκόμματος» */
  const movesOnlyBox = (disabled: boolean) => (
    <label
      title={L(
        'Χωρίς τα σχόλια του βιβλίου: μένουν οι κινήσεις, οι βαριάντες και τα σύμβολα !! ! ? ??',
        'Without the comments of the book: the moves, variations and the !! ! ? ?? symbols stay',
      )}
    >
      <input type="checkbox" checked={movesOnly} disabled={disabled} onChange={(e) => setMovesOnly(e.target.checked)} />
      {L('Μόνο κινήσεις (χωρίς σχόλια)', 'Moves only (no comments)')}
    </label>
  );

  const progressText = (r: Progress, snip = false) =>
    r.status === 'upload'
      ? L('Προετοιμασία…', 'Preparing…')
      : r.status === 'reading'
      ? snip
        ? L(`Ανάγνωση αποκόμματος ${r.page}/${r.pages}…`, `Reading snip ${r.page}/${r.pages}…`)
        : L(`Ανάγνωση σελίδας ${r.page}/${r.pages}…`, `Reading page ${r.page}/${r.pages}…`)
      : r.status === 'ocr'
      ? L(`Αναγνώριση κειμένου ${r.page}/${r.pages}…`, `Text recognition ${r.page}/${r.pages}…`)
      : L('Ανάλυση των κινήσεων…', 'Analysing the moves…');

  /** Η βάση μελέτης του PDF· «+ Νέα βάση…»: όνομα και φάκελος από το παράθυρο των Windows (προτείνεται το όνομα του PDF). */
  const linkDb = async (v: string) => {
    if (!file) return;
    let id: string | null = v || null;
    if (v === NEW_DB) {
      try {
        const path = (await pickFiles('savedb', { name: `${file.name.replace(/\.(pdf|epub)$/i, '')}.kbdb` }))[0];
        if (!path) return;
        const name = path.split(/[\\/]/).pop()!.replace(/\.(kbdb|skdb)$/i, '');
        const r = await api.post<{ entry: DbInfo }>('/api/library/new', { name, file: path });
        await useApp.getState().refreshLibrary();
        id = r.entry.id;
      } catch (e) {
        return reportError(e);
      }
    }
    setStudyDb(id);
    storeStudyDb(file, id);
  };

  /** «Αποθήκευση & Νέα»: η παρτίδα ή η θέση της σκακιέρας στη βάση μελέτης, και καθαρή σκακιέρα για την επόμενη. */
  const saveAndNew = async () => {
    if (!linked || !file || studyBusy) return;
    setStudyBusy(true);
    try {
      if (await study.save(linked, bookEvent(file.name, page))) setListRev((r) => r + 1);
    } finally {
      setStudyBusy(false);
    }
  };

  /** ◀ ▶: η προηγούμενη / επόμενη εγγραφή της βάσης στη σκακιέρα (από άλλη παρτίδα: ▶ η πρώτη, ◀ η τελευταία). */
  const step = async (dir: 1 | -1) => {
    if (!linked || !list?.count || studyBusy) return;
    const i = list.index === null ? (dir > 0 ? 1 : list.count) : list.index + dir;
    if (i < 1 || i > list.count) return;
    setStudyBusy(true);
    try {
      const r = await api.get<{ rows: { id: number }[] }>(`/api/db/${linked}/rows?key=${encodeURIComponent(list.key)}&offset=${i - 1}&limit=1`);
      const id = r.rows[0]?.id;
      if (id && (await study.open(linked, id, list.key))) setList((l) => l && { ...l, index: i });
    } catch (e) {
      // η λίστα έληξε στον server: φτιάχνεται ξανά
      if (e instanceof ApiError && e.status === 410) setListRev((r) => r + 1);
      else reportError(e);
    } finally {
      setStudyBusy(false);
    }
  };

  /** «Αποθήκευση όλων στη βάση»: τα έγκυρα διαγράμματα της σελίδας, ένα αίτημα, μία εγγραφή το καθένα. */
  const saveAll = async () => {
    if (!linked || !file || studyBusy) return;
    const { pgn, count } = diagramsPgn(
      diagrams.filter((d) => d.valid).map((d) => d.fen),
      bookEvent(file.name, page),
    );
    if (!count) return;
    setStudyBusy(true);
    try {
      await api.post(`/api/db/${linked}/games`, { pgn });
      setSavedAll((s) => new Set(s).add(`${linked}:${page}`));
      setListRev((r) => r + 1);
      toast(L(`${count} θέσεις αποθηκεύτηκαν στη βάση «${linkedInfo?.name ?? ''}»`, `${count} positions saved to “${linkedInfo?.name ?? ''}”`), 'ok');
      void useApp.getState().refreshLibrary();
    } catch (e) {
      reportError(e);
    } finally {
      setStudyBusy(false);
    }
  };

  /** Θέση πάνω στη σελίδα (κλάσματα) από το σημείο του δείκτη. */
  const at = (e: React.PointerEvent<HTMLElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    return { x: Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)), y: Math.min(1, Math.max(0, (e.clientY - r.top) / r.height)) };
  };
  const pct = (b: Diagram['box']): React.CSSProperties => ({ left: `${b.x * 100}%`, top: `${b.y * 100}%`, width: `${b.w * 100}%`, height: `${b.h * 100}%` });
  const choose = (turn: 'w' | 'b' | null) => {
    if (!pick) return;
    onPosition(withTurn(pick.fen, turn ?? 'w'), turn === null);
    setPick(null);
  };
  /** Οι παρτίδες που βρέθηκαν (όταν είναι περισσότερες από μία): κλικ σε μία την ανοίγει στη σκακιέρα. */
  const gameList = (label: string) =>
    games.length > 1 && (
      <ul className="pdf-games" aria-label={label}>
        {games.map((g, i) => (
          <li key={i}>
            <button type="button" className={i === current ? 'on' : undefined} aria-current={i === current || undefined} title={g.title} onClick={() => load(i)}>
              <span className="pdf-game-name">{gameName(g) || L(`Θέση ${i + 1}`, `Position ${i + 1}`)}</span>
              <span className="pdf-game-moves">{gameSize(g)}</span>
            </button>
          </li>
        ))}
      </ul>
    );
  const diagrams = (!hidden.has(page) && found[page]) || [];
  const shownPick = pick && diagrams.includes(pick) ? pick : null;
  const validDiagrams = diagrams.filter((d) => d.valid).length;
  const pageSaved = savedAll.has(`${linked}:${page}`);
  const studyOff = studyBusy || Boolean(linkedInfo?.busy);

  return (
    <div
      className={`pdf-panel${dragging ? ' over' : ''}${doc ? ' has-doc' : ''}`}
      onDragOver={(e) => {
        if (!e.dataTransfer.types.includes('Files')) return;
        e.preventDefault();
        setDragging(true);
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDragging(false);
      }}
      onDrop={(e) => {
        if (!e.dataTransfer.files.length) return;
        e.preventDefault();
        setDragging(false);
        void open(e.dataTransfer.files[0]);
      }}
    >
      <input
        ref={input}
        type="file"
        accept=".pdf,.epub,application/pdf,application/epub+zip"
        hidden
        onChange={(e) => {
          void open(e.target.files?.[0]);
          e.target.value = '';
        }}
      />
      <div className="pdf-head">
        <FileText size={16} aria-hidden />
        <b className="pdf-name" title={file?.name}>
          {file?.name ?? L('Βιβλίο (PDF / EPUB)', 'Book (PDF / EPUB)')}
        </b>
        <button type="button" className="bw-tb ic" title={L('Άνοιγμα PDF ή EPUB…', 'Open PDF or EPUB…')} disabled={busy} onClick={() => input.current?.click()}>
          <FolderOpen size={16} />
        </button>
        <button type="button" className="bw-tb ic" title={L('Κλείσιμο του βιβλίου', 'Close the book')} onClick={onClose}>
          <X size={16} />
        </button>
      </div>
      {doc && busy && busyMsg && (
        <p className="pdf-note" role="status">
          <span className="spinner" /> {busyMsg}
        </p>
      )}

      {doc ? (
        <>
          <div className="pdf-bar" role="toolbar" aria-label={L('Σελίδες και μεγέθυνση', 'Pages and zoom')}>
            <button type="button" className="bw-tb ic" title={L('Προηγούμενη σελίδα (Page Up)', 'Previous page (Page Up)')} disabled={page <= 1} onClick={() => go(page - 1)}>
              <ChevronLeft size={16} />
            </button>
            <input
              className="kb-input pdf-page"
              inputMode="numeric"
              aria-label={L('Σελίδα', 'Page')}
              value={pageText}
              onChange={(e) => setPageText(e.target.value.replace(/\D/g, ''))}
              onKeyDown={(e) => e.key === 'Enter' && go(Number(pageText))}
              onBlur={() => go(Number(pageText))}
            />
            <span className="pdf-of">/ {pages}</span>
            <button type="button" className="bw-tb ic" title={L('Επόμενη σελίδα (Page Down)', 'Next page (Page Down)')} disabled={page >= pages} onClick={() => go(page + 1)}>
              <ChevronRight size={16} />
            </button>
            {/* σελιδοδείκτες: με όνομα, ένα κλικ πάει στη σελίδα τους χωρίς να τους αλλάζει */}
            <span className="pdf-marks" ref={marksRef}>
              <button
                type="button"
                className={`bw-tb${marksOpen ? ' on' : ''}`}
                aria-expanded={marksOpen}
                aria-label={L('Σελιδοδείκτες', 'Bookmarks')}
                title={L('Σελιδοδείκτες του PDF (π.χ. ασκήσεις, λύσεις, κεφάλαια)', 'PDF bookmarks (e.g. exercises, solutions, chapters)')}
                onClick={() => {
                  if (marksOpen) commitRename();
                  setMarksOpen(!marksOpen);
                }}
              >
                <Bookmark size={16} />
                {marks.length > 0 && <span className="pdf-marks-count">{marks.length}</span>}
              </button>
              {marksOpen && (
                <div
                  className="pdf-marks-pop"
                  role="dialog"
                  aria-label={L('Σελιδοδείκτες', 'Bookmarks')}
                  onKeyDown={(e) => {
                    if (e.key !== 'Escape') return;
                    e.stopPropagation();
                    if (renaming) setRenaming(null);
                    else setMarksOpen(false);
                  }}
                >
                  <div className="pdf-marks-add">
                    <input
                      className="kb-input"
                      autoFocus
                      maxLength={60}
                      aria-label={L('Όνομα σελιδοδείκτη', 'Bookmark name')}
                      placeholder={L('Όνομα (π.χ. Ασκήσεις)', 'Name (e.g. Exercises)')}
                      value={markName}
                      onChange={(e) => setMarkName(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key !== 'Enter') return;
                        updateMarks(addMark(marks, page, markName));
                        setMarkName('');
                      }}
                    />
                    <button
                      type="button"
                      className="kb-btn sm primary"
                      onClick={() => {
                        updateMarks(addMark(marks, page, markName));
                        setMarkName('');
                      }}
                    >
                      + {L(`Προσθήκη σ. ${page}`, `Add p. ${page}`)}
                    </button>
                  </div>
                  {marks.length ? (
                    <ul className="pdf-marks-list">
                      {marks.map((m) => (
                        <li key={m.page} className={m.page === page ? 'on' : undefined}>
                          {renaming?.page === m.page ? (
                            <input
                              className="kb-input"
                              autoFocus
                              maxLength={60}
                              aria-label={L(`Νέο όνομα για τη σ. ${m.page}`, `New name for p. ${m.page}`)}
                              placeholder={L(`Σελίδα ${m.page}`, `Page ${m.page}`)}
                              value={renaming.name}
                              onChange={(e) => setRenaming({ page: m.page, name: e.target.value })}
                              onKeyDown={(e) => e.key === 'Enter' && commitRename()}
                              onBlur={commitRename}
                            />
                          ) : (
                            <button type="button" className="pdf-marks-go" title={L(`Πήγαινε στη σ. ${m.page}`, `Go to p. ${m.page}`)} onClick={() => jumpTo(m.page)}>
                              <span className="pdf-marks-name">{markLabel(m)}</span>
                              <span className="pdf-marks-page">
                                {L('σ.', 'p.')} {m.page}
                              </span>
                            </button>
                          )}
                          <button
                            type="button"
                            className="bw-tb ic"
                            title={L('Μετονομασία', 'Rename')}
                            aria-label={L(`Μετονομασία: ${markLabel(m)}`, `Rename: ${markLabel(m)}`)}
                            onClick={() => setRenaming(m)}
                          >
                            <Pencil size={13} />
                          </button>
                          <button
                            type="button"
                            className="bw-tb ic"
                            title={L('Διαγραφή', 'Delete')}
                            aria-label={L(`Διαγραφή: ${markLabel(m)}`, `Delete: ${markLabel(m)}`)}
                            onClick={() => updateMarks(removeMark(marks, m.page))}
                          >
                            <X size={13} />
                          </button>
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <p className="pdf-imp-hint">{L('Κανένας σελιδοδείκτης ακόμα: δώσε ένα όνομα (ή άφησέ το κενό) και πάτα «Προσθήκη».', 'No bookmarks yet: give a name (or leave it empty) and press «Add».')}</p>
                  )}
                </div>
              )}
            </span>
            {back !== null && back !== page && (
              <button
                type="button"
                className="bw-tb pdf-back"
                title={L(`Πίσω στη σ. ${back}, από όπου ήρθες`, `Back to p. ${back}, where you came from`)}
                onClick={() => {
                  setBack(null);
                  go(back);
                }}
              >
                ← {L('σ.', 'p.')} {back}
              </button>
            )}
            <span className="bw-sep" />
            <button type="button" className="bw-tb ic" title={L('Σμίκρυνση', 'Zoom out')} disabled={shown <= MIN_ZOOM} onClick={() => zoomBy(1 / 1.2)}>
              <ZoomOut size={16} />
            </button>
            <span className="pdf-zoom">{Math.round(shown * 100)}%</span>
            <button type="button" className="bw-tb ic" title={L('Μεγέθυνση', 'Zoom in')} disabled={shown >= MAX_ZOOM} onClick={() => zoomBy(1.2)}>
              <ZoomIn size={16} />
            </button>
            <button type="button" className={`bw-tb ic${zoom === null ? ' on' : ''}`} title={L('Προσαρμογή στο πλάτος', 'Fit width')} onClick={() => setZoom(null)}>
              <MoveHorizontal size={16} />
            </button>
            <span className="bw-sep" />
            <button
              type="button"
              className={`bw-tb${diagrams.length ? ' on' : ''}`}
              aria-pressed={diagrams.length > 0}
              title={L(
                'Βρες τα διαγράμματα της σελίδας· κλικ σε ένα το στήνει στη σκακιέρα (ξανά κλικ ή Esc: απόκρυψη)',
                'Find the diagrams of the page; a click on one sets it up on the board (click again or Esc: hide)',
              )}
              disabled={scanning}
              onClick={toggleDiagrams}
            >
              {scanning && !cropping ? <span className="spinner" /> : <ScanSearch size={16} />}
              <span>{L('Διαγράμματα', 'Diagrams')}</span>
            </button>
            <button
              type="button"
              className={`bw-tb ic${cropping ? ' on' : ''}`}
              title={L('Κόψε: σύρε ένα ορθογώνιο γύρω από διάγραμμα που δεν βρέθηκε (Esc: ακύρωση)', 'Crop: drag a rectangle around a diagram that was not found (Esc: cancel)')}
              disabled={scanning}
              onClick={() => {
                setCropping((c) => !c);
                setSnipping(false);
                setPick(null);
              }}
            >
              {scanning && cropping ? <span className="spinner" /> : <Crop size={16} />}
            </button>
            <span className="bw-sep" />
            <button
              type="button"
              className={`bw-tb${snipping ? ' on' : ''}`}
              aria-pressed={snipping}
              title={L(
                'Απόκομμα: σύρε ορθογώνια γύρω από το κείμενο που θέλεις (και στις επόμενες σελίδες) και εισήγαγέ το στη σκακιέρα',
                'Snip: drag rectangles around the text you want (also on the next pages) and import it to the board',
              )}
              onClick={() => {
                setSnipping((s) => !s);
                setCropping(false);
                setPick(null);
              }}
            >
              <Scissors size={16} />
              <span>{L('Απόκομμα', 'Snip')}</span>
            </button>
            <button
              type="button"
              className={`bw-tb${imp ? ' on' : ''}`}
              title={L('Εισαγωγή σελίδων: οι κινήσεις μίας ή λίγων σελίδων στη σκακιέρα', 'Import pages: the moves of one or a few pages on the board')}
              disabled={Boolean(reading)}
              onClick={() => {
                setImpNote('');
                setImp(imp ? null : { from: String(page), to: String(page) });
              }}
            >
              <FileInput size={16} />
              <span>{L('Εισαγωγή σελίδων', 'Import pages')}</span>
            </button>
          </div>
          {imp && (
            <div
              className="pdf-imp"
              onKeyDown={(e) => {
                if (e.key !== 'Escape' || reading) return;
                e.stopPropagation();
                setImp(null);
              }}
            >
              <div className="pdf-imp-row">
                {(['from', 'to'] as const).map((k) => (
                  <label key={k}>
                    {k === 'from' ? L('Από', 'From') : L('Έως', 'To')}
                    <input
                      className="kb-input pdf-page"
                      inputMode="numeric"
                      value={imp[k]}
                      disabled={Boolean(reading)}
                      onChange={(e) => setImp({ ...imp, [k]: e.target.value.replace(/\D/g, '') })}
                      onKeyDown={(e) => e.key === 'Enter' && void importPages()}
                    />
                  </label>
                ))}
                {movesOnlyBox(Boolean(reading))}
                {reading ? (
                  <>
                    <span className="pdf-imp-progress" role="status">
                      <span className="spinner" />
                      {progressText(reading)}
                    </span>
                    <button type="button" className="kb-btn sm" onClick={cancelPages}>
                      {L('Ακύρωση', 'Cancel')}
                    </button>
                  </>
                ) : (
                  <button type="button" className="kb-btn sm primary" onClick={() => void importPages()}>
                    <FileInput aria-hidden />
                    {L('Εισαγωγή', 'Import')}
                  </button>
                )}
                <button type="button" className="bw-tb ic pdf-imp-close" title={L('Κλείσιμο (Esc)', 'Close (Esc)')} disabled={Boolean(reading)} onClick={() => setImp(null)}>
                  <X size={16} />
                </button>
              </div>
              <p className="pdf-imp-hint">
                {impNote || L(`Ξεκίνα από τη σελίδα όπου αρχίζει η παρτίδα · ως ${MAX_PAGES} σελίδες`, `Start from the page where the game begins · up to ${MAX_PAGES} pages`)}
              </p>
              {gamesFrom === 'pages' && gameList(L('Παρτίδες από τις σελίδες', 'Games from the pages'))}
            </div>
          )}
          {snipping && (
            <div
              className="pdf-imp pdf-snips"
              onKeyDown={(e) => {
                if (e.key !== 'Escape') return;
                e.stopPropagation();
                setSnipping(false);
              }}
            >
              <div className="pdf-imp-row">
                {snips.length ? (
                  <ol className="pdf-snip-list" aria-label={L('Αποκόμματα', 'Snips')}>
                    {snips.map((s, i) => (
                      <li key={i}>
                        <button type="button" className="pdf-snip-chip" title={L(`Πήγαινε στη σελίδα ${s.page}`, `Go to page ${s.page}`)} onClick={() => go(s.page)}>
                          #{i + 1} {L('σ.', 'p.')} {s.page}
                        </button>
                        <button
                          type="button"
                          className="pdf-snip-del"
                          title={L(`Αφαίρεση του #${i + 1}`, `Remove #${i + 1}`)}
                          aria-label={L(`Αφαίρεση του #${i + 1}`, `Remove #${i + 1}`)}
                          disabled={Boolean(snipRun)}
                          onClick={() => setSnips((list) => list.filter((_, k) => k !== i))}
                        >
                          <X size={12} />
                        </button>
                      </li>
                    ))}
                  </ol>
                ) : (
                  <span className="pdf-imp-hint">{L('Σύρε ένα ορθογώνιο γύρω από το κείμενο που θέλεις.', 'Drag a rectangle around the text you want.')}</span>
                )}
                {snipBusy && <span className="spinner" role="status" aria-label={L('Ετοιμάζεται το απόκομμα…', 'Preparing the snip…')} />}
                <button type="button" className="bw-tb ic pdf-imp-close" title={L('Κλείσιμο (Esc)', 'Close (Esc)')} onClick={() => setSnipping(false)}>
                  <X size={16} />
                </button>
              </div>
              <div className="pdf-imp-row">
                <div
                  className="pdf-start-mode"
                  role="radiogroup"
                  aria-label={L('Αρχική θέση', 'Starting position')}
                  title={L(
                    'Αυτόματα: αν υπάρχει θέση στη σκακιέρα και οι κινήσεις δεν αρχίζουν από 1., ξεκινά από τη θέση της σκακιέρας',
                    'Auto: if there is a position on the board and the moves do not start from 1., starts from the board position',
                  )}
                >
                  {(
                    [
                      ['auto', L('Αυτόματο', 'Auto')],
                      ['board', L('Από σκακιέρα', 'From board')],
                      ['start', L('Από αρχή', 'From start')],
                    ] as const
                  ).map(([mode, label]) => (
                    <button
                      key={mode}
                      type="button"
                      role="radio"
                      aria-checked={startMode === mode}
                      className={startMode === mode ? 'on' : undefined}
                      disabled={Boolean(snipRun)}
                      onClick={() => setStartMode(mode)}
                    >
                      {label}
                    </button>
                  ))}
                </div>
                {movesOnlyBox(Boolean(snipRun))}
                {snipRun ? (
                  <>
                    <span className="pdf-imp-progress" role="status">
                      <span className="spinner" />
                      {progressText(snipRun, true)}
                    </span>
                    <button type="button" className="kb-btn sm" onClick={cancelSnips}>
                      {L('Ακύρωση', 'Cancel')}
                    </button>
                  </>
                ) : (
                  <>
                    <button type="button" className="kb-btn sm primary" disabled={!snips.length || snipBusy} onClick={() => void importSnips()}>
                      <FileInput aria-hidden />
                      {L('Εισαγωγή', 'Import')}
                    </button>
                    <button type="button" className="kb-btn sm" disabled={!snips.length} onClick={() => setSnips([])}>
                      {L('Καθαρισμός', 'Clear')}
                    </button>
                  </>
                )}
              </div>
              <p className="pdf-imp-hint">
                {snipNote ? (
                  <>
                    {snipNote}
                    {snipUsedBoard && <span className="pdf-used-board"> · ✓ {L('Από τη θέση της σκακιέρας', 'From board position')}</span>}
                  </>
                ) : snips.length >= MAX_SNIPS ? (
                  L(`Ως ${MAX_SNIPS} αποκόμματα κάθε φορά.`, `Up to ${MAX_SNIPS} snips at a time.`)
                ) : (
                  L(`Με τη σειρά της παρτίδας · και η συνέχεια στην επόμενη σελίδα · ως ${MAX_SNIPS}`, `In the order of the game · also the continuation on the next page · up to ${MAX_SNIPS}`)
                )}
              </p>
              {gamesFrom === 'snip' && gameList(L('Παρτίδες από τα αποκόμματα', 'Games from the snips'))}
            </div>
          )}
          {(note || cropping) &&<p className="pdf-note">{note || L('Σύρε ένα ορθογώνιο γύρω από το διάγραμμα (Esc: ακύρωση).', 'Drag a rectangle around the diagram (Esc: cancel).')}</p>}
          <div
            className="pdf-view"
            ref={view}
            tabIndex={-1}
            onWheel={onWheel}
            onKeyDown={(e) => {
              if (e.key === 'Escape' && (pick || cropping || snipping)) {
                e.stopPropagation();
                setPick(null);
                setCropping(false);
                setSnipping(false);
                setRect(null);
                return;
              }
              if (e.key === 'Escape' && diagrams.length) {
                e.stopPropagation();
                showOn(page, false);
                return;
              }
              const step = e.key === 'PageDown' ? 1 : e.key === 'PageUp' ? -1 : 0;
              if (!step) return;
              e.preventDefault();
              e.stopPropagation();
              go(page + step);
            }}
          >
            <div className="pdf-sheet">
              <canvas ref={canvas} aria-label={L(`Σελίδα ${page} από ${pages}`, `Page ${page} of ${pages}`)} />
              <div
                className={`pdf-layer${cropping ? ' crop cropping' : snipping ? ' crop' : ''}`}
                onPointerDown={(e) => {
                  if (!cropping && !snipping) {
                    if (e.target === e.currentTarget) setPick(null);
                    return;
                  }
                  if (cropping ? scanning : snipBusy || snips.length >= MAX_SNIPS) return;
                  e.preventDefault();
                  e.currentTarget.setPointerCapture(e.pointerId);
                  const p = at(e);
                  setRect({ x0: p.x, y0: p.y, x1: p.x, y1: p.y });
                }}
                onPointerMove={(e) => {
                  if (!rect) return;
                  const p = at(e);
                  setRect({ ...rect, x1: p.x, y1: p.y });
                }}
                onPointerUp={(e) => {
                  if (!rect) return;
                  const a = { x: Math.min(rect.x0, rect.x1), y: Math.min(rect.y0, rect.y1), w: Math.abs(rect.x1 - rect.x0), h: Math.abs(rect.y1 - rect.y0) };
                  setRect(null);
                  // (όχι ένα απλό κλικ: τουλάχιστον ~24 pixel σε κάθε πλευρά)
                  const r = e.currentTarget.getBoundingClientRect();
                  if (a.w * r.width >= 24 && a.h * r.height >= 24) void (snipping ? addSnip(a) : scan(a));
                }}
              >
                {snipping &&
                  snips.map(
                    (s, i) =>
                      s.page === page && (
                        <div key={`s${i}`} className="pdf-snip" style={pct(s.box)}>
                          <span>#{i + 1}</span>
                        </div>
                      ),
                  )}
                {diagrams.map((d, i) => (
                  <button
                    key={i}
                    type="button"
                    className={`pdf-diagram${shownPick === d ? ' on' : ''}${d.valid ? '' : ' bad'}`}
                    style={pct(d.box)}
                    title={L('Στήσε αυτή τη θέση στη σκακιέρα', 'Set up this position on the board')}
                    onPointerDown={(e) => e.stopPropagation()}
                    onClick={() => setPick(shownPick === d ? null : d)}
                  />
                ))}
                {rect && <div className="pdf-rect" style={pct({ x: Math.min(rect.x0, rect.x1), y: Math.min(rect.y0, rect.y1), w: Math.abs(rect.x1 - rect.x0), h: Math.abs(rect.y1 - rect.y0) })} />}
                {shownPick && (
                  <div
                    className="pdf-pick"
                    role="menu"
                    style={{
                      ...(shownPick.box.x + shownPick.box.w / 2 > 0.5 ? { right: `${(1 - shownPick.box.x - shownPick.box.w) * 100}%` } : { left: `${shownPick.box.x * 100}%` }),
                      ...(shownPick.box.y + shownPick.box.h < 0.75 ? { top: `calc(${(shownPick.box.y + shownPick.box.h) * 100}% + 6px)` } : { bottom: `calc(${(1 - shownPick.box.y) * 100}% + 6px)` }),
                    }}
                    onPointerDown={(e) => e.stopPropagation()}
                  >
                    {!shownPick.valid ? (
                      <p className="pdf-pick-msg bad">{L('Η θέση δεν διαβάστηκε ολόκληρη (π.χ. λείπει βασιλιάς): διόρθωσέ τη.', 'The position was not read completely (e.g. a king is missing): correct it.')}</p>
                    ) : (
                      shownPick.source === 'shapes' && (
                        <p className="pdf-pick-msg">
                          {L('Χωρίς τη «Βελτιωμένη ανάγνωση σκαναρισμένων» η θέση διαβάζεται από τα σχήματα: έλεγξέ τη.', 'Without “Improved reading of scanned books” the position is read from the piece shapes: check it.')}
                        </p>
                      )
                    )}
                    <button type="button" role="menuitem" disabled={!shownPick.valid} onClick={() => choose('w')}>
                      <span className="pdf-dot w" aria-hidden />
                      {L('Παίζουν Λευκά', 'White to move')}
                    </button>
                    <button type="button" role="menuitem" disabled={!shownPick.valid} onClick={() => choose('b')}>
                      <span className="pdf-dot b" aria-hidden />
                      {L('Παίζουν Μαύρα', 'Black to move')}
                    </button>
                    <button type="button" role="menuitem" onClick={() => choose(null)}>
                      <Grid3x3 size={14} aria-hidden />
                      {L('Επεξεργασία θέσης', 'Edit position')}
                    </button>
                  </div>
                )}
              </div>
            </div>
          </div>
          <div className="pdf-study" role="toolbar" aria-label={L('Βάση μελέτης', 'Study database')}>
            <label className="pdf-study-db">
              <Database size={14} aria-hidden />
              <span>{L('Βάση μελέτης:', 'Study database:')}</span>
              <select
                className="kb-input"
                value={linked ?? ''}
                disabled={studyBusy}
                title={L('Η βάση όπου πάνε οι παρτίδες και οι θέσεις αυτού του βιβλίου', 'The database for the games and positions of this book')}
                onChange={(e) => void linkDb(e.target.value)}
              >
                <option value="">{L('Επιλογή βάσης…', 'Choose database…')}</option>
                {library
                  .filter((d) => !d.busy || d.id === linked)
                  .map((d) => (
                    <option key={d.id} value={d.id}>
                      {d.name}
                    </option>
                  ))}
                <option value={NEW_DB}>{L('+ Νέα βάση…', '+ New database…')}</option>
              </select>
            </label>
            {linked && (
              <>
                <span className="pdf-study-nav">
                  <button
                    type="button"
                    className="bw-tb ic"
                    title={L('Προηγούμενη εγγραφή της βάσης στη σκακιέρα', 'Previous record of the database on the board')}
                    disabled={studyOff || !list?.count || (list.index !== null && list.index <= 1)}
                    onClick={() => void step(-1)}
                  >
                    <ChevronLeft size={16} />
                  </button>
                  <span className="pdf-study-pos" aria-live="polite">
                    {list?.index ?? '—'} / {list?.count ?? 0}
                  </span>
                  <button
                    type="button"
                    className="bw-tb ic"
                    title={L('Επόμενη εγγραφή της βάσης στη σκακιέρα', 'Next record of the database on the board')}
                    disabled={studyOff || !list?.count || (list.index !== null && list.index >= list.count)}
                    onClick={() => void step(1)}
                  >
                    <ChevronRight size={16} />
                  </button>
                </span>
                <button
                  type="button"
                  className="kb-btn sm primary"
                  title={L('Η παρτίδα ή η θέση της σκακιέρας στη βάση μελέτης, και καθαρή σκακιέρα για την επόμενη', 'The game or position on the board to the study database, then a clean board for the next one')}
                  disabled={studyOff || !study.canSave}
                  onClick={() => void saveAndNew()}
                >
                  <Save aria-hidden />
                  {L('Αποθήκευση & Νέα', 'Save & New')}
                </button>
                {validDiagrams >= 2 && (
                  <button
                    type="button"
                    className="kb-btn sm"
                    title={L('Τα διαγράμματα της σελίδας ως ξεχωριστές θέσεις (παίζουν Λευκά)', 'The diagrams of the page as separate positions (White to move)')}
                    disabled={studyOff || pageSaved}
                    onClick={() => void saveAll()}
                  >
                    {pageSaved ? <Check aria-hidden /> : <SaveAll aria-hidden />}
                    {pageSaved ? L('Αποθηκεύτηκαν', 'Saved') : L(`Αποθήκευση όλων στη βάση (${validDiagrams})`, `Save all to database (${validDiagrams})`)}
                  </button>
                )}
              </>
            )}
          </div>
        </>
      ) : (
        <div className="pdf-empty">
          <div className={dragging ? 'kb-drop over' : 'kb-drop'}>
            <span className="kb-drop-ic">
              <Upload size={30} aria-hidden />
            </span>
            <h2>{dragging ? L('Άφησε το βιβλίο εδώ', 'Drop the book here') : L('Σύρε ένα PDF ή EPUB εδώ', 'Drag a PDF or EPUB here')}</h2>
            <p>{L('ή', 'or')}</p>
            <button type="button" className="kb-btn primary" disabled={busy} onClick={() => input.current?.click()}>
              <FolderOpen aria-hidden />
              {busy ? busyMsg || L('Άνοιγμα…', 'Opening…') : L('Διάλεξε PDF ή EPUB…', 'Choose PDF or EPUB…')}
            </button>
            <p className="kb-drop-hint">{L('Ψηφιακό ή σκαναρισμένο PDF, ή EPUB χωρίς DRM · ανοίγει τοπικά, χωρίς internet', 'Digital or scanned PDF, or DRM-free EPUB · opens locally, no internet needed')}</p>
          </div>
        </div>
      )}
      {error && (
        <p className="pdf-error" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}
