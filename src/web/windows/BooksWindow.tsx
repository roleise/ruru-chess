/**
 * "Books" opens on a page of cards (components/Hub.tsx) with the books read last and a shelf of the books already in
 * Databases (or, before the first one, the place to drop a book), and has two parts:
 * - "Study with PDF": board alongside the PDF book (PdfPanel), for any digital or scanned PDF.
 * - "Book to Database": converts a PDF or EPUB chess book into a new database in Databases, with all moves,
 *   variations, sub-variations, comments, plan arrows, and weakness circles (server: books/import.ts).
 *   The book is selected via the browser file picker (or dropped onto the window) and uploaded to the local
 *   server. Design: mockups/book-screen.html (first screen using .kb-* classes from styles.css).
 */
import { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { BookOpen, Bot, Check, ChevronRight, Crop, Database, FileInput, FileText, FolderOpen, GitBranch, Info, Lock, MousePointerClick, ScanLine, ScanSearch, Search, Upload, X } from 'lucide-react';
import { ApiError, api, onServerEvent, type DbInfo } from '../api.ts';
import { L, Ls, Lv, fmtBytes, fmtNum, localizeServer } from '../i18n.ts';
import { newTabId, reportError, useApp } from '../store.ts';
import { START_FEN } from '../../core/chess.ts';
import { APP_LANGS, type AppLang } from '../../core/lang.ts';
import type { BookIssue, BookLevel, BookVerdict } from '../../core/bookquality.ts';
import { useAssistantStore } from '../assistant/store.ts';
import { bookName } from '../books/bookName.ts';
import { forgetBook, recentBooks, type RecentBook } from '../books/recentBooks.ts';
import { ScanPack } from '../books/ScanPack.tsx';
import { BoardCorner, Hub, HubNav, type HubItem } from '../components/Hub.tsx';
import { triggerScreenSnip, useCanScreenSnip } from '../components/ScreenSnip.tsx';
import { setUiLater } from '../tactics/store.ts';
import type { BooksView } from '../uiPrefs.ts';
import '../tactics/tactics.css';
import '../books/books.css';

interface BookStats {
  games: number;
  moves: number;
  variations: number;
  comments: number;
  nags: number;
  arrows: number;
  circles: number;
  unplaced: number;
  exercises?: number;
  solved?: number;
  diagrams?: number;
  verified?: number;
  ocrPages?: number;
  textSections?: number;
  aiSolvedExercises?: number;
  aiVisionDiagrams?: number;
  aiRepairedMoves?: number;
  aiTranslatedComments?: number;
  mergedParts?: number;
  splitParts?: number;
  trappedMoves?: number;
}

interface BookImport {
  id: string;
  file: string;
  title: string;
  status: 'reading' | 'ocr' | 'parsing' | 'ai' | 'importing' | 'done' | 'error' | 'cancelled';
  page: number;
  pages: number;
  aiStage?: 'exercises' | 'vision' | 'repairs' | 'translating';
  aiDone?: number;
  aiTotal?: number;
  aiStats?: {
    aiSolvedExercises: number;
    aiVisionDiagrams: number;
    aiRepairedMoves: number;
    aiTranslatedComments: number;
    mergedParts?: number;
  };
  error?: string;
  errorCode?: string;
  stats?: BookStats;
  warnings?: Array<{ page: number; text: string }>;
  early?: 'scanned' | 'garbled';
  verdict?: BookVerdict;
  dbId?: string;
  jobId?: string;
  started: number;
}

/** Coded import errors (`BookErrorCode` in server/books/import.ts): scanned PDF outside Windows. */
const ERROR_TEXT: Record<string, () => string> = {
  'scanned-no-reader': () =>
    L(
      'Το PDF δεν έχει κείμενο: οι σελίδες του είναι εικόνες (σκαναρισμένο βιβλίο). Σε αυτό το λειτουργικό τα σκαναρισμένα βιβλία διαβάζονται μόνο με τον αναγνώστη σκαναρισμένων, που δεν είναι εγκατεστημένος.',
      'This PDF has no text: its pages are images (a scanned book). On this system scanned books can only be read with the scanned-book reader, which is not installed.',
    ),
  'scanned-reader-empty': () =>
    L(
      'Το PDF δεν έχει κείμενο: οι σελίδες του είναι εικόνες (σκαναρισμένο βιβλίο) και ο αναγνώστης σκαναρισμένων δεν βρήκε κείμενο σε αυτές.',
      'This PDF has no text: its pages are images (a scanned book) and the scanned-book reader found no text in them.',
    ),
  'scanned-macos-empty': () =>
    L(
      'Το PDF δεν έχει κείμενο: οι σελίδες του είναι εικόνες (σκαναρισμένο βιβλίο) και το OCR του macOS δεν βρήκε κείμενο σε αυτές.',
      'This PDF has no text: its pages are images (a scanned book) and macOS OCR found no text in them.',
    ),
};

/** Maximum book size (PDF or EPUB) accepted by the server (`MAX_PDF` in server/books/import.ts). */
const MAX_PDF = 512 * 1024 * 1024;

const baseName = (p: string) => p.split(/[\\/]/).pop() ?? p;
const isPdf = (f: File) => f.type === 'application/pdf' || /\.pdf$/i.test(f.name);
const isEpub = (f: File) => f.type === 'application/epub+zip' || /\.epub$/i.test(f.name);
const isBook = (f: File) => isPdf(f) || isEpub(f);
/** "PDF" or "EPUB", inferred from the filename */
const kindOf = (name: string) => (/\.epub$/i.test(name) ? 'EPUB' : 'PDF');
const isReading = (j: BookImport) => j.status === 'reading' || j.status === 'ocr' || j.status === 'parsing' || j.status === 'ai';

/** The file picked or dropped by the user: PDF or EPUB and within the server size limit. */
function acceptPdf(f: File | undefined, set: (f: File) => void): void {
  if (!f) return;
  if (!isBook(f)) reportError(new Error(L(`Το «${f.name}» δεν είναι PDF ή EPUB.`, `“${f.name}” is not a PDF or EPUB.`)));
  else if (f.size > MAX_PDF) reportError(new Error(L(`Το ${kindOf(f.name)} είναι πολύ μεγάλο (${fmtBytes(f.size)}· το όριο είναι 512 MB).`, `The ${kindOf(f.name)} is too large (${fmtBytes(f.size)}; the limit is 512 MB).`)));
  else set(f);
}

/** Upload the book (PDF or EPUB) to the local server with progress (fetch does not expose upload progress). */
function uploadPdf(url: string, pdf: File, onProgress: (sent: number) => void, ref: { current: XMLHttpRequest | null }): Promise<{ job: BookImport }> {
  return new Promise((resolve, reject) => {
    const x = new XMLHttpRequest();
    ref.current = x;
    x.open('POST', url);
    x.setRequestHeader('Content-Type', isEpub(pdf) ? 'application/epub+zip' : 'application/pdf');
    x.upload.onprogress = (e) => onProgress(e.loaded);
    x.onload = () => {
      let data: { job?: BookImport; error?: string } | null = null;
      try {
        data = localizeServer(JSON.parse(x.responseText));
      } catch {
        /* non-JSON */
      }
      if (x.status >= 200 && x.status < 300 && data?.job) resolve({ job: data.job });
      else reject(new ApiError(x.status, data?.error ?? L(`Σφάλμα ${x.status}`, `Error ${x.status}`)));
    };
    x.onerror = () =>
      reject(new Error(L('Το βιβλίο δεν έφτασε στο Ruru. Έλεγξε ότι το αρχείο υπάρχει ακόμη και δοκίμασε ξανά.', 'The book did not reach Ruru. Check that the file still exists and try again.')));
    x.onabort = () => reject(new DOMException('cancelled', 'AbortError'));
    x.send(pdf);
  });
}

const STEPS = [
  { Icon: ScanLine, t: () => L('Διαβάζει τις σελίδες', 'Reads the pages'), d: () => L('Κείμενο, ή OCR στις σκαναρισμένες', 'Text, or OCR on scanned pages') },
  { Icon: GitBranch, t: () => L('Βρίσκει τις κινήσεις', 'Finds the moves'), d: () => L('Βαριάντες, σχόλια, διαγράμματα', 'Variations, comments, diagrams') },
  { Icon: Database, t: () => L('Φτιάχνει τη βάση', 'Builds the database'), d: () => L('Μία παρτίδα ανά κεφάλαιο', 'One game per chapter') },
];

const STUDY = [
  { Icon: FileText, t: () => L('Το βιβλίο δίπλα στη σκακιέρα', 'The book next to the board'), d: () => L('PDF ή EPUB σελίδα-σελίδα, με τη ροδέλα ή τα ◀ ▶', 'PDF or EPUB page by page, with the wheel or ◀ ▶') },
  { Icon: ScanSearch, t: () => L('Διαγράμματα με 1 κλικ', 'Diagrams in 1 click'), d: () => L('Κλικ στο διάγραμμα: η θέση στη σκακιέρα', 'Click a diagram: the position on the board') },
  { Icon: FileInput, t: () => L('Εισαγωγή σελίδων & Απόκομμα', 'Import pages & Snip'), d: () => L('Οι κινήσεις ή οι θέσεις λίγων σελίδων', 'The moves or positions of a few pages') },
];

/** "Go on reading": the books that were open last, at the page where each was left. */
function Reading({ onOpen }: { onOpen: (b: RecentBook) => void }) {
  const [books, setBooks] = useState(recentBooks);
  if (!books.length) return null;
  return (
    <section className="hub-shelf">
      <h2>{L('Συνέχισε το διάβασμα', 'Go on reading')}</h2>
      <div className="hub-books">
        {books.slice(0, 4).map((b) => {
          const file = b.name.replace(/\.(pdf|epub)$/i, '');
          const title = bookName(file);
          return (
            <div key={`${b.name}:${b.size}`} className="hub-book">
              <button type="button" onClick={() => onOpen(b)} title={file}>
                <i className="books-cover" style={{ '--c': coverColor(title) } as CSSProperties} aria-hidden>
                  {initials(title)}
                </i>
                <span>
                  <b>{title}</b>
                  <small className="tnum">{Lv('σελίδα {n} από {total}', 'page {n} of {total}', { n: b.page, total: b.pages })}</small>
                  <em style={{ ['--at' as string]: `${(100 * b.page) / b.pages}%` }} />
                </span>
              </button>
              <button type="button" className="hub-book-x" title={L('Αφαίρεση από τη λίστα', 'Remove from list')} aria-label={L('Αφαίρεση από τη λίστα', 'Remove from list')} onClick={() => setBooks(forgetBook(b))}>
                <X size={14} aria-hidden />
              </button>
            </div>
          );
        })}
      </div>
    </section>
  );
}

/** A page of a book with a diagram: the same corner of the board as beside it. */
const BookPage = () => (
  <span className="book-page">
    <i />
    <i />
    <i />
    <BoardCorner {...DIAGRAM} />
    <i />
    <i />
  </span>
);
const DIAGRAM = { rows: ['..k.', 'p..p', '.pN.', '..P.'], file: 0, rank: 8, marks: [] };

/** What is written in a database made from a book. */
const LINES = ['1. e4 e5 2. Nf3 Nc6 3. Bb5', '1. d4 d5 2. c4 e6 3. Nc3', '1. e4 c5 2. Nf3 d6 3. d4', '1. c4 e5 2. Nc3 Nf6 3. g3', '1. d4 Nf6 2. c4 g6 3. Nc3'];

/** Where a book is dropped or picked. */
function DropBook({ over, onPick }: { over: boolean; onPick: () => void }) {
  return (
    <div className={over ? 'kb-drop over' : 'kb-drop'}>
      <span className="kb-drop-ic">
        <Upload size={30} aria-hidden />
      </span>
      <h2>{over ? L('Άφησε το βιβλίο εδώ', 'Drop the book here') : L('Σύρε ένα PDF ή EPUB εδώ', 'Drag a PDF or EPUB here')}</h2>
      <p>{L('ή', 'or')}</p>
      <button type="button" className="kb-btn primary lg" onClick={onPick}>
        <FolderOpen aria-hidden />
        {L('Διάλεξε PDF ή EPUB…', 'Choose PDF or EPUB…')}
      </button>
      <p className="kb-drop-hint">{L('Καλύτερα ψηφιακά PDF και EPUB · τα σκαναρισμένα είναι πειραματικά', 'Digital PDFs and EPUBs work best · scanned books are experimental')}</p>
    </div>
  );
}

export function BooksWindow({ active }: { active: boolean }) {
  const openTab = useApp((st) => st.openTab);
  const canScreenSnip = useCanScreenSnip();
  const toast = useApp((st) => st.toast);
  const books = useBooks();
  const view = useApp((s) => s.booksView);
  const show = (v: BooksView | null) => useApp.setState({ booksView: v });
  const dropOn = active && view !== 'study';
  const [pdf, setPdf] = useState<File | null>(null);
  const [title, setTitle] = useState('');
  const [author, setAuthor] = useState('');
  const [year, setYear] = useState('');
  const [privateReader, setPrivateReader] = useState(false);
  const [shapes, setShapes] = useState(false);
  const [aiEnhance, setAiEnhance] = useState(false);
  const [aiTranslate, setAiTranslate] = useState<AppLang | ''>('');
  const [aiReady, setAiReady] = useState(false);
  const configVersion = useAssistantStore((s) => s.configVersion);
  const assistantOn = useAssistantStore((s) => s.enabled);
  const [jobs, setJobs] = useState<BookImport[]>([]);
  /** how many PDF bytes have reached the server (null: no upload in progress) */
  const [sent, setSent] = useState<number | null>(null);
  const [dragging, setDragging] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const xhr = useRef<XMLHttpRequest | null>(null);

  useEffect(() => {
    void api
      .get<{ ready: boolean }>('/api/assistant/config')
      .then((r) => setAiReady(Boolean(r.ready)))
      .catch(() => setAiReady(false));
  }, [configVersion]);

  useEffect(() => {
    return onServerEvent('assistantConfig', (p: { ready?: boolean }) => {
      if (typeof p?.ready === 'boolean') setAiReady(p.ready);
    });
  }, []);

  useEffect(() => {
    let alive = true;
    api
      .get<{ jobs: BookImport[] }>('/api/book/imports')
      .then((r) => alive && setJobs(r.jobs))
      .catch(() => {});
    const off = onServerEvent('bookImport', (j: BookImport) => setJobs((all) => [...all.filter((x) => x.id !== j.id), j]));
    return () => {
      alive = false;
      off();
    };
  }, []);

  // Drag-and-drop a PDF or EPUB anywhere on the window, except beside the board. Elsewhere the file is
  // ignored: without preventDefault the browser would navigate to the dropped file.
  useEffect(() => {
    let depth = 0;
    const files = (e: DragEvent) => e.dataTransfer?.types.includes('Files') ?? false;
    const enter = (e: DragEvent) => {
      if (!dropOn || !files(e)) return;
      depth++;
      setDragging(true);
    };
    const leave = (e: DragEvent) => {
      if (!dropOn || !files(e)) return;
      depth = Math.max(0, depth - 1);
      if (!depth) setDragging(false);
    };
    // (another page may have its own place for a file: what it has taken stays with it)
    const over = (e: DragEvent) => {
      if (!files(e) || (!dropOn && e.defaultPrevented)) return;
      e.preventDefault();
      if (e.dataTransfer) e.dataTransfer.dropEffect = dropOn ? 'copy' : 'none';
    };
    const drop = (e: DragEvent) => {
      if (!files(e) || (!dropOn && e.defaultPrevented)) return;
      e.preventDefault();
      depth = 0;
      setDragging(false);
      const list = [...(e.dataTransfer?.files ?? [])];
      if (dropOn) acceptPdf(list.find(isBook) ?? list[0], take);
    };
    window.addEventListener('dragenter', enter);
    window.addEventListener('dragleave', leave);
    window.addEventListener('dragover', over);
    window.addEventListener('drop', drop);
    return () => {
      window.removeEventListener('dragenter', enter);
      window.removeEventListener('dragleave', leave);
      window.removeEventListener('dragover', over);
      window.removeEventListener('drop', drop);
      setDragging(false);
    };
  }, [dropOn]);

  /** a book for the database: its form is in "Book to database" */
  function take(f: File) {
    setPdf(f);
    show('db');
  }

  const start = async () => {
    if (!pdf) return;
    const file = pdf;
    setSent(0);
    try {
      const q = new URLSearchParams({
        name: file.name,
        title,
        author,
        year,
        ...(privateReader && !isEpub(file) && !aiEnhance && !aiTranslate ? { privateReader: '1' } : {}),
        shapes: shapes ? '1' : '0',
        ...(aiReady && aiEnhance ? { aiEnhance: '1' } : {}),
        ...(aiReady && aiTranslate ? { aiTranslate } : {}),
      });
      const r = await uploadPdf(`/api/book/upload?${q}`, file, setSent, xhr);
      setJobs((all) => [...all.filter((x) => x.id !== r.job.id), r.job]);
      // book import started: close the form and show the active import card
      setPdf((p) => (p === file ? null : p));
      setTitle('');
      setAuthor('');
      setYear('');
    } catch (e) {
      if ((e as Error).name !== 'AbortError') reportError(e);
    } finally {
      xhr.current = null;
      setSent(null);
    }
  };

  const recent = useMemo(() => [...jobs].sort((a, b) => b.started - a.started), [jobs]);
  const running = recent.some((j) => isReading(j) || j.status === 'importing');
  // (and scanned book outside Windows with `errorCode`: its card error already explains what is missing, omit the note)
  const hasOffer = recent.some((j) => Boolean(j.early || j.stats?.ocrPages || j.errorCode) && j.status !== 'cancelled');
  const uploading = sent !== null;
  const pick = () => input.current?.click();
  const showDrop = !uploading && (dragging || (!pdf && !recent.length));
  const fresh = useMemo(() => new Set(jobs.filter((j) => j.status === 'done' && j.dbId).map((j) => j.dbId!)), [jobs]);

  // the three steps show progress for the latest book: 0-2 active step, 3 finished
  const newest = recent[0];
  const newestLib = useApp((s) => (newest?.jobId ? s.jobs.find((x) => x.id === newest.jobId) : undefined));
  const stage =
    pdf || !newest
      ? null
      : newest.status === 'reading' || newest.status === 'ocr'
        ? 0
        : newest.status === 'parsing' || newest.status === 'ai'
          ? 1
          : newest.status === 'importing' || (newest.status === 'done' && newestLib?.status === 'running')
            ? 2
            : newest.status === 'done' && newestLib?.status !== 'error'
              ? 3
              : null;

  const openBoard = (pdfFile?: { url: string; name: string }) =>
    openTab({ id: newTabId('game'), kind: 'game', title: L('Νέα παρτίδα', 'New game'), fen: START_FEN, pdf: true, ...(pdfFile ? { pdfFile } : {}) });
  const resume = async (b: RecentBook) => {
    const { url } = await api.post<{ url: string | null }>('/api/book/find', { name: b.name, size: b.size }).catch(() => ({ url: null }));
    openBoard(url ? { url, name: b.name } : undefined);
    if (!url) toast(Lv('Το «{name}» δεν βρέθηκε στους φακέλους σου. Διάλεξέ το ξανά: ανοίγει στη σελίδα {n}.', '“{name}” was not found in your folders. Choose it again: it opens on page {n}.', { name: b.name, n: b.page }));
  };
  const cards: HubItem<BooksView>[] = [
    {
      id: 'study',
      icon: FileText,
      name: L('Μελέτη με βιβλίο', 'Study a book'),
      text: L('PDF ή EPUB δίπλα στη σκακιέρα: θέσεις με ένα κλικ, κινήσεις με «Απόκομμα» ή «Εισαγωγή σελίδων»', 'PDF or EPUB beside the board: positions with a click, moves with “Snip” or “Import pages”'),
      progress: (
        <>
          <span>PDF</span>
          <span>EPUB</span>
          <span>{L('και σκαναρισμένα', 'scanned books too')}</span>
        </>
      ),
      art: (
        <span className="hub-art is-reading" aria-hidden>
          <BookPage />
          <MousePointerClick className="book-click" size={30} />
          <BoardCorner {...DIAGRAM} />
        </span>
      ),
    },
    {
      id: 'db',
      icon: Database,
      name: L('Βιβλίο σε βάση', 'Book to database'),
      text: L('Κινήσεις, βαριάντες, σχόλια και διαγράμματα, μία παρτίδα ανά κεφάλαιο', 'Moves, variations, comments and diagrams, one game per chapter'),
      progress: running && newest.pages > 0 ? (
        <>
          <span>{newest.title || newest.file}</span>
          <span>{Lv('σελίδα {n} από {total}', 'page {n} of {total}', { n: newest.page, total: newest.pages })}</span>
        </>
      ) : (
        books.length > 0 && (
          <span>
            {L('Τα βιβλία σου', 'Your books')} {fmtNum(books.length)}
          </span>
        )
      ),
      art: (
        <span className="hub-art is-rows" aria-hidden>
          <BookPage />
          <span className="book-rows">
            {LINES.map((line, i) => (
              <span key={line}>
                <b>{i + 1}</b>
                {line}
              </span>
            ))}
          </span>
        </span>
      ),
    },
  ];

  return (
    <div className="books" aria-hidden={!active}>
      {view ? (
        <HubNav title={L('Βιβλία', 'Books')} items={cards} value={view} onOpen={show} guide="books" />
      ) : (
        <Hub
          title={L('Βιβλία', 'Books')}
          note={L('Διάβασε ένα σκακιστικό βιβλίο δίπλα στη σκακιέρα, ή κάνε το βάση', 'Read a chess book beside the board, or turn it into a database')}
          items={cards}
          onOpen={show}
          guide="books"
        >
          <Reading onOpen={(b) => void resume(b)} />
          {!dragging && books.length > 0 ? <Covers books={books} fresh={fresh} /> : <DropBook over={dragging} onPick={pick} />}
        </Hub>
      )}

      <div className="books-page" role="tabpanel" hidden={view !== 'study'}>
        <header className="books-head">
          <div className="kb-head with-ic">
            <span className="kb-head-ic" aria-hidden>
              <FileText size={28} />
            </span>
            <div>
              <h1 className="kb-title">{L('Μελέτη με βιβλίο', 'Study a book')}</h1>
              <p className="kb-sub">
                {L(
                  'Διάβασε ένα σκακιστικό βιβλίο σε PDF ή EPUB (χωρίς DRM) δίπλα στη σκακιέρα, χωρίς να το κάνεις βάση. Δουλεύει σε ψηφιακά και σκαναρισμένα PDF καθώς και σε EPUB: τα διαγράμματα στήνονται στη σκακιέρα με ένα κλικ και οι κινήσεις έρχονται με «Απόκομμα» ή «Εισαγωγή σελίδων».',
                  'Read a chess book in PDF or DRM-free EPUB next to the board, without turning it into a database. Works with digital and scanned PDFs as well as EPUBs: diagrams are set up on the board with one click, and moves come in with “Snip” or “Import pages”.',
                )}
              </p>
            </div>
          </div>
        </header>
        <section className="kb-card books-study">
          <ol className="kb-steps">
            {STUDY.map(({ Icon, t, d }, k) => (
              <li key={k} className="kb-step">
                <span className="kb-step-ic">
                  <Icon size={18} aria-hidden />
                </span>
                <div>
                  <b>{t()}</b>
                  <span>{d()}</span>
                </div>
              </li>
            ))}
          </ol>
          <div className="row gap wrap">
            <button
              type="button"
              className="kb-btn primary lg"
              onClick={() => openBoard()}
            >
              <BookOpen aria-hidden />
              {L('Άνοιγμα σκακιέρας με βιβλίο', 'Open the board with a book')}
            </button>
            {canScreenSnip && (
              <button type="button" className="kb-btn lg" onClick={triggerScreenSnip}>
                <Crop aria-hidden />
                {L('Απόκομμα από όλη την οθόνη', 'Snip from anywhere on screen')}
              </button>
            )}
          </div>
          <ScanPack variant="hint" />
          <p className="books-priv">
            <Lock aria-hidden />
            {L('Το βιβλίο (PDF ή EPUB) ανοίγει τοπικά, χωρίς internet, και μένει στον υπολογιστή σου.', 'The book (PDF or EPUB) opens locally, without internet, and stays on your computer.')}
          </p>
        </section>
      </div>

      <div className="books-page" role="tabpanel" hidden={view !== 'db'}>
        <header className="books-head">
          <div className="kb-head with-ic">
            <span className="kb-head-ic" aria-hidden>
              <BookOpen size={28} />
            </span>
            <div>
              <h1 className="kb-title">
                {L('Βιβλίο σε βάση', 'Book to database')} <span className="kb-pill">BETA</span>
              </h1>
              <p className="kb-sub">
                {L(
                  'Ένα σκακιστικό βιβλίο σε PDF ή EPUB γίνεται βάση στις Βάσεις: κινήσεις, βαριάντες, υποβαριάντες, σχόλια και διαγράμματα, μία παρτίδα ανά κεφάλαιο ή ενότητα.',
                  'A chess book in PDF or EPUB becomes a database under Databases: moves, variations, sub-variations, comments and diagrams, one game per chapter or section.',
                )}
              </p>
            </div>
          </div>
          <details className="books-how">
            <summary>
              <Info aria-hidden />
              {L('Πώς δουλεύει;', 'How does it work?')}
            </summary>
            <div className="books-pop">
              <ul>
                <li>
                  <b>{L('Ψηφιακά PDF', 'Digital PDFs')}</b> {L('(με κανονικό κείμενο): υποστηρίζονται κυρίως αυτά και δίνουν το καλύτερο αποτέλεσμα.', '(with real text): these are mainly supported and give the best result.')}
                </li>
                <li>
                  <b>EPUB</b>{' '}
                  {L(
                    '(ψηφιακά ebooks χωρίς DRM): διαβάζονται όπως τα ψηφιακά PDF, με τα διαγράμματα-εικόνες τους. Τα κλειδωμένα με DRM δεν ανοίγουν.',
                    '(DRM-free digital ebooks): read like digital PDFs, with their picture diagrams. Books locked with DRM cannot be opened.',
                  )}
                </li>
                <li>
                  <b>{L('Σκαναρισμένα', 'Scanned books')}</b>{' '}
                  {L(
                    'είναι πειραματικά: οι σελίδες διαβάζονται με OCR (πιο αργά, με περισσότερα λάθη) και τα διαγράμματα-εικόνες γίνονται θέσεις. Το αποτέλεσμα θα έχει κενά.',
                    'are experimental: the pages are read with OCR (slower, with more errors) and picture diagrams become positions. The result will have gaps.',
                  )}
                </li>
                <li>
                  <b>{L('Βιβλία ασκήσεων', 'Exercise books')}</b>
                  {L(
                    ': κάθε άσκηση γίνεται παρτίδα από τη θέση του διαγράμματος, με τη λύση από το τέλος του βιβλίου, και ανοίγει σε εκπαίδευση ώστε να μη βλέπεις τη λύση.',
                    ': every exercise becomes a game from the diagram position, with the solution from the back of the book, and opens in training so that the solution stays hidden.',
                  )}
                </li>
              </ul>
            </div>
          </details>
        </header>

        <div className="books-grid">
          <div className="books-main">
            <input
              ref={input}
              type="file"
              accept=".pdf,.epub,application/pdf,application/epub+zip"
              hidden
              onChange={(e) => {
                acceptPdf(e.target.files?.[0], take);
                e.target.value = '';
              }}
            />

            {showDrop && <DropBook over={dragging} onPick={pick} />}

            {!hasOffer && <ScanPack variant="hint" />}

            {pdf && !showDrop && (
              <section className="kb-card">
                <div className="books-row">
                  <span className="books-pdf">{kindOf(pdf.name)}</span>
                  <div className="books-bt">
                    <b title={pdf.name}>{pdf.name}</b>
                    <span>{fmtBytes(pdf.size)}</span>
                  </div>
                  <button type="button" className="kb-btn ghost" disabled={uploading} onClick={pick}>
                    {L('Αλλαγή', 'Change')}
                  </button>
                </div>
                <div className="books-form">
                  <div className="books-fields">
                    <label className="kb-field">
                      {L('Τίτλος', 'Title')}
                      <input className="kb-input" value={title} placeholder={L('από το βιβλίο', 'from the book')} onChange={(e) => setTitle(e.target.value)} />
                    </label>
                    <label className="kb-field">
                      {L('Συγγραφέας', 'Author')}
                      <input className="kb-input" value={author} placeholder={L('από το βιβλίο', 'from the book')} onChange={(e) => setAuthor(e.target.value)} />
                    </label>
                    <label className="kb-field">
                      {L('Έτος', 'Year')}
                      <input className="kb-input" inputMode="numeric" maxLength={4} value={year} placeholder="—" onChange={(e) => setYear(e.target.value.replace(/\D/g, ''))} />
                    </label>
                  </div>
                  <p className="books-note">{L('Όσα αφήσεις κενά συμπληρώνονται από το βιβλίο.', 'Whatever you leave empty is taken from the book.')}</p>
                   {!isEpub(pdf) && (
                    <label className="check">
                      <input type="checkbox" checked={privateReader && !aiEnhance && !aiTranslate}
                        disabled={Boolean(aiEnhance || aiTranslate)} onChange={(e) => setPrivateReader(e.target.checked)} />
                      {L('Ιδιωτική ανάγνωση PDF', 'Private PDF reader')}
                    </label>
                  )}
                  <label className="kb-check books-opt">
                    <input type="checkbox" checked={shapes} onChange={(e) => setShapes(e.target.checked)} />
                    {L('Λίγα βέλη και κύκλοι, μόνο όπου το κείμενο λέει ρητά πλάνο ή αδυναμία', 'A few arrows and circles, only where the text names a plan or a weakness')}
                  </label>
                  {assistantOn && (
                    <div className="books-ai-box">
                      <div className="books-ai-head">
                        <span className="books-ai-head-left">
                          <Bot size={15} aria-hidden />
                          {L('Προαιρετική βελτίωση με AI (0 hallucinations)', 'Optional AI enhancement (0 hallucinations)')}
                        </span>
                        {!aiReady && (
                          <button
                            type="button"
                            className="kb-link"
                            onClick={() => openTab({ id: 'settings', kind: 'settings', title: L('Ρυθμίσεις', 'Settings') })}
                          >
                            {L('Ρύθμιση API key / Ollama', 'Configure API key / Ollama')}
                          </button>
                        )}
                      </div>
                      <label className="kb-check">
                        <input
                          type="checkbox"
                          disabled={!aiReady}
                          checked={aiReady && aiEnhance}
                          onChange={(e) => setAiEnhance(e.target.checked)}
                        />
                        {L('Βελτίωση ασκήσεων & κινήσεων με AI', 'Enhance exercises & moves with AI')}
                      </label>
                      <div className="books-ai-row">
                        <label htmlFor="books-ai-tr">{L('Μετάφραση σε:', 'Translate into:')}</label>
                        <select
                          id="books-ai-tr"
                          disabled={!aiReady}
                          value={aiReady ? aiTranslate : ''}
                          onChange={(e) => setAiTranslate(e.target.value as AppLang | '')}
                        >
                          <option value="">{L('Διατήρηση πρωτότυπης γλώσσας', 'Keep original language')}</option>
                          {APP_LANGS.map((l) => (
                            <option key={l.code} value={l.code}>
                              {l.name}
                            </option>
                          ))}
                        </select>
                      </div>
                    </div>
                  )}
                </div>
                {uploading ? (
                  <div className="books-foot">
                    <div className="books-prog">
                      <Bar value={pdf.size ? sent / pdf.size : 0} />
                      <div className="books-status">
                        <span>{L(`Φόρτωση του ${kindOf(pdf.name)}: ${fmtBytes(sent)} από ${fmtBytes(pdf.size)}`, `Loading the ${kindOf(pdf.name)}: ${fmtBytes(sent)} of ${fmtBytes(pdf.size)}`)}</span>
                      </div>
                    </div>
                    <button type="button" className="kb-btn ghost" onClick={() => xhr.current?.abort()}>
                      {L('Ακύρωση', 'Cancel')}
                    </button>
                  </div>
                ) : (
                  <div className="books-foot">
                    <button type="button" className="kb-btn primary lg" disabled={running} onClick={() => void start()}>
                      <Database aria-hidden />
                      {L('Δημιουργία βάσης', 'Create database')}
                    </button>
                    <button type="button" className="kb-btn ghost" onClick={() => setPdf(null)}>
                      {L('Ακύρωση', 'Cancel')}
                    </button>
                    {running && <span className="books-wait">{L('Πρώτα πρέπει να τελειώσει το βιβλίο που διαβάζεται τώρα.', 'The book being read now has to finish first.')}</span>}
                  </div>
                )}
              </section>
            )}

            {recent.map((j, i) => (
              <ImportCard
                key={j.id}
                j={j}
                onNew={i === 0 && !pdf ? pick : undefined}
                onForget={() => {
                  void api.post(`/api/book/${j.id}/forget`, {}).catch(() => {});
                  setJobs((all) => all.filter((x) => x.id !== j.id));
                }}
              />
            ))}

            <ol className="kb-steps">
              {STEPS.map(({ Icon, t, d }, k) => (
                <li key={k} className={stage === null ? 'kb-step' : `kb-step ${k < stage ? 'done' : k === stage ? 'active' : 'wait'}`}>
                  <span className="kb-step-ic">
                    <Icon size={18} aria-hidden />
                  </span>
                  <div>
                    <b>{t()}</b>
                    <span>{d()}</span>
                  </div>
                </li>
              ))}
            </ol>
            <p className="books-priv">
              <Lock aria-hidden />
              {L('Για βιβλία που έχεις ήδη: η βάση μένει μόνο στον υπολογιστή σου.', 'For books you already own: the database stays on your computer only.')}
            </p>
          </div>

          <Shelf fresh={fresh} />
        </div>
      </div>
    </div>
  );
}

/** Progress bar; `null`: indeterminate / in progress without percentage. */
function Bar({ value, ok }: { value: number | null; ok?: boolean }) {
  const v = value === null ? null : Math.max(0, Math.min(1, value));
  return (
    <div
      className={`kb-bar${ok ? ' ok' : ''}${v === null ? ' busy' : ''}`}
      role="progressbar"
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={v === null ? undefined : Math.round(v * 100)}
    >
      <i style={{ width: v === null ? '100%' : `${v * 100}%` }} />
    </div>
  );
}

function ImportCard({ j, onForget, onNew }: { j: BookImport; onForget: () => void; onNew?: () => void }) {
  const libJob = useApp((s) => (j.jobId ? s.jobs.find((x) => x.id === j.jobId) : undefined));
  const db = useApp((s) => (j.dbId ? s.library.find((d) => d.id === j.dbId) : undefined));
  const openTab = useApp((s) => s.openTab);
  const reading = isReading(j);
  const importing = j.status === 'importing' || (j.status === 'done' && libJob?.status === 'running');
  const ready = j.status === 'done' && !importing && libJob?.status !== 'error';
  const failed = j.status === 'error' || libJob?.status === 'error';
  const st = j.stats;
  const name = j.title || baseName(j.file);

  // progress of the active phase (null: no percentage)
  let value: number | null = null;
  let label = '';
  if (j.status === 'reading') {
    value = j.pages ? j.page / j.pages : 0;
    // (EPUB: no page numbers; progress tracks diagram images being recognized)
    const epub = kindOf(j.file) === 'EPUB';
    label = j.pages
      ? epub
        ? L(`Αναγνώριση διαγραμμάτων: ${j.page} από ${j.pages}`, `Recognising diagrams: ${j.page} of ${j.pages}`)
        : L(`Ανάγνωση σελίδας ${j.page} από ${j.pages}`, `Reading page ${j.page} of ${j.pages}`)
      : L(`Άνοιγμα του ${kindOf(j.file)}…`, `Opening the ${kindOf(j.file)}…`);
  } else if (j.status === 'ocr') {
    value = j.pages ? j.page / j.pages : 0;
    label = L(`Αναγνώριση κειμένου (OCR): σελίδα ${j.page} από ${j.pages} χωρίς κανονικό κείμενο`, `Text recognition (OCR): page ${j.page} of ${j.pages} without proper text`);
  } else if (j.status === 'parsing') {
    label = L('Ανάλυση του κειμένου: κινήσεις, βαριάντες, σχόλια, διαγράμματα…', 'Analysing the text: moves, variations, comments, diagrams…');
  } else if (j.status === 'ai') {
    value = j.aiTotal ? (j.aiDone ?? 0) / Math.max(1, j.aiTotal) : null;
    label =
      j.aiStage === 'exercises'
        ? L('Βελτίωση με AI: ζευγάρωμα ασκήσεων και λύσεων…', 'AI enhancement: pairing exercises and solutions…')
        : j.aiStage === 'vision'
          ? L('Βελτίωση με AI: επαλήθευση διαγραμμάτων εικόνας (Vision)…', 'AI enhancement: Vision image diagram recovery…')
          : j.aiStage === 'repairs'
            ? L('Βελτίωση με AI: επαληθευμένη επισκευή κινήσεων OCR…', 'AI enhancement: verified OCR move repairs…')
            : L('Βελτίωση με AI: μετάφραση σχολίων και τίτλων…', 'AI enhancement: translating comments and titles…');
  } else if (importing) {
    value = libJob && st ? libJob.progress.games / Math.max(1, st.games) : 0;
    label = L(`Αποθήκευση στη βάση: ${fmtNum(libJob?.progress.games ?? 0)} από ${fmtNum(st?.games ?? 0)} παρτίδες`, `Saving to the database: ${fmtNum(libJob?.progress.games ?? 0)} of ${fmtNum(st?.games ?? 0)} games`);
  }
  const sub = ready
    ? name
    : label || (failed ? L('Η βάση δεν φτιάχτηκε.', 'The database was not created.') : j.status === 'cancelled' ? L('Ακυρώθηκε.', 'Cancelled.') : '');

  const stats: Array<[number, string]> = st
    ? [
        [st.games, L('παρτίδες (κεφάλαια, ενότητες)', 'games (chapters, sections)')],
        ...(st.exercises
          ? ([[st.exercises, L(`ασκήσεις σε εκπαίδευση · ${fmtNum(st.solved ?? 0)} με τη λύση του βιβλίου`, `exercises in training · ${fmtNum(st.solved ?? 0)} with the book’s solution`)]] as Array<[number, string]>)
          : []),
        [st.moves, L('κινήσεις', 'moves')],
        [st.variations, L('βαριάντες', 'variations')],
        [st.comments, L('σχόλια', 'comments')],
        [st.nags, L('σύμβολα αξιολόγησης', 'evaluation symbols')],
        ...(st.diagrams
          ? ([[st.diagrams, L(`διαγράμματα-εικόνες · ${fmtNum(st.verified ?? 0)} επιβεβαιωμένα`, `picture diagrams · ${fmtNum(st.verified ?? 0)} confirmed`)]] as Array<[number, string]>)
          : []),
        ...(st.ocrPages ? ([[st.ocrPages, L('σελίδες με OCR', 'pages read with OCR')]] as Array<[number, string]>) : []),
        ...(st.textSections ? ([[st.textSections, L('ενότητες κειμένου', 'text sections')]] as Array<[number, string]>) : []),
        ...(st.aiSolvedExercises ? ([[st.aiSolvedExercises, L('ασκήσεις λύθηκαν με AI', 'exercises solved with AI')]] as Array<[number, string]>) : []),
        ...(st.mergedParts ? ([[st.mergedParts, L('κομμένες παρτίδες ενώθηκαν', 'split games merged')]] as Array<[number, string]>) : []),
        ...(st.aiVisionDiagrams ? ([[st.aiVisionDiagrams, L('διαγράμματα ανακτήθηκαν με Vision AI', 'diagrams recovered with Vision AI')]] as Array<[number, string]>) : []),
        ...(st.aiRepairedMoves ? ([[st.aiRepairedMoves, L('κινήσεις διορθώθηκαν με AI', 'moves repaired with AI')]] as Array<[number, string]>) : []),
        ...(st.aiTranslatedComments ? ([[st.aiTranslatedComments, L('μεταφρασμένα σχόλια AI', 'AI translated comments')]] as Array<[number, string]>) : []),
        ...(st.arrows + st.circles > 0
          ? ([
              [st.arrows, L('βέλη πλάνων', 'plan arrows')],
              [st.circles, L('κύκλοι αδυναμιών', 'weakness circles')],
            ] as Array<[number, string]>)
          : []),
      ]
    : [];
  const showStats = st && (j.status === 'importing' || j.status === 'done');
  const early = j.early && !j.verdict && j.status !== 'cancelled';
  // book read (or being read) via OCR: prompt to install the enhanced reader if missing
  const offer = Boolean(j.early || st?.ocrPages) && j.status !== 'cancelled';
  const errors = [j.status === 'error' ? (ERROR_TEXT[j.errorCode ?? '']?.() ?? j.error) : undefined, libJob?.status === 'error' ? libJob.error : undefined].filter(Boolean);

  return (
    <section className="kb-card">
      <div className="books-row">
        {ready ? (
          <span className="books-okc">
            <Check size={22} aria-hidden />
          </span>
        ) : (
          <span className="books-pdf">{kindOf(j.file)}</span>
        )}
        <div className="books-bt">
          <b className={ready ? 'h2' : undefined} title={j.file}>
            {ready ? L('Η βάση είναι έτοιμη', 'The database is ready') : name}
          </b>
          {sub && <span>{sub}</span>}
        </div>
        {showStats && j.verdict && <span className={`kb-pill ${PILL[j.verdict.level]}`}>{LEVEL[j.verdict.level]()}</span>}
        {reading && (
          <button type="button" className="kb-btn" onClick={() => void api.post(`/api/book/${j.id}/cancel`, {}).catch(reportError)}>
            {L('Ακύρωση', 'Cancel')}
          </button>
        )}
        {!(reading || importing) && (
          <button type="button" className="kb-btn ghost icon" aria-label={L('Απόκρυψη', 'Dismiss')} title={L('Απόκρυψη', 'Dismiss')} onClick={onForget}>
            <X aria-hidden />
          </button>
        )}
      </div>

      {(reading || importing) && (
        <div className="books-prog">
          <Bar value={value} />
          <div className="books-status">
            <span>{value === null ? '' : `${Math.round(Math.min(1, value) * 100)}%`}</span>
            <span>{L('Μπορείς να δουλεύεις σε άλλη καρτέλα· η ανάγνωση συνεχίζει.', 'You can work in another tab; reading continues.')}</span>
          </div>
        </div>
      )}

      {(early || offer || errors.length > 0 || showStats) && (
        <div className="books-body">
          {early && (
            <p className="kb-callout warn" role="status">
              {j.early === 'scanned'
                ? L('Σκαναρισμένο βιβλίο: πειραματική ανάγνωση με OCR, το αποτέλεσμα θα έχει κενά.', 'Scanned book: experimental reading with OCR, the result will have gaps.')
                : L('Κακό κείμενο στο PDF (χαλασμένες κινήσεις): πειραματική ανάγνωση, το αποτέλεσμα θα έχει κενά.', 'Poor text in the PDF (garbled moves): experimental reading, the result will have gaps.')}
            </p>
          )}
          {offer && <ScanPack variant="offer" />}
          {errors.map((e, i) => (
            <p key={i} className="kb-callout danger" role="alert">
              {e}
            </p>
          ))}
          {showStats && st && (
            <>
              <div className="kb-stats" role="list">
                {stats.map(([n, l]) => (
                  <div key={l} className="kb-stat" role="listitem">
                    <b>{fmtNum(n)}</b>
                    <span>{l}</span>
                  </div>
                ))}
              </div>
              {j.verdict && <Verdict v={j.verdict} />}
              {st.unplaced > 0 && (
                <details className="books-warn">
                  <summary>
                    {L(
                      `${fmtNum(st.unplaced)} κινήσεις δεν βρήκαν θέση στο δέντρο και έμειναν ως κείμενο μέσα στα σχόλια`,
                      `${fmtNum(st.unplaced)} moves did not fit in the tree and stayed as text in the comments`,
                    )}
                  </summary>
                  <p>
                    {L(
                      'Συνήθως πρόκειται για ασκήσεις με θέση που υπάρχει μόνο ως εικόνα στο βιβλίο ή για αναφορές σε άλλες γραμμές. Τίποτε δεν χάνεται: το κείμενο είναι στο σχόλιο της αντίστοιχης κίνησης.',
                      'Usually exercises whose position exists only as a picture in the book, or references to other lines. Nothing is lost: the text is in the comment of the corresponding move.',
                    )}
                  </p>
                  <ul>
                    {(j.warnings ?? []).map((w, i) => (
                      <li key={i}>
                        <span className="books-page-no">{L(`σ. ${w.page}`, `p. ${w.page}`)}</span> {Ls(w.text)}
                      </li>
                    ))}
                  </ul>
                </details>
              )}
            </>
          )}
        </div>
      )}

      {((ready && j.dbId) || (onNew && !reading && !importing)) && (
        <div className="books-foot">
          {ready && j.dbId && (
            <button type="button" className="kb-btn primary lg" onClick={() => openTab({ id: `db-${j.dbId}`, kind: 'db', dbId: j.dbId!, title: db?.name ?? j.title })}>
              <Database aria-hidden />
              {L('Άνοιξε τη βάση', 'Open the database')}
            </button>
          )}
          {onNew && !reading && !importing && (
            <button type="button" className="kb-btn ghost" onClick={onNew}>
              {L('Νέο βιβλίο', 'New book')}
            </button>
          )}
        </div>
      )}
    </section>
  );
}

const LEVEL: Record<BookLevel, () => string> = {
  good: () => L('Καλή ανάγνωση', 'Good reading'),
  partial: () => L('Μερική ανάγνωση', 'Partial reading'),
  experimental: () => L('Πειραματική ανάγνωση', 'Experimental reading'),
};
const PILL: Record<BookLevel, string> = { good: 'ok', partial: 'warn', experimental: 'danger' };
const ISSUE: Record<BookIssue, () => string> = {
  moves: () => L('αρκετές κινήσεις έμειναν εκτός δέντρου', 'many moves stayed out of the tree'),
  ocr: () => L('σελίδες διαβάστηκαν με OCR', 'pages were read with OCR'),
  diagrams: () => L('λίγα διαγράμματα-εικόνες επιβεβαιώθηκαν', 'few picture diagrams were confirmed'),
  text: () => L('χαλασμένο κείμενο κινήσεων στο PDF', 'garbled move text in the PDF'),
  splits: () => L('ορισμένες παρτίδες έμειναν κομμένες σε μέρη', 'some games remained split into parts'),
  trapped: () => L('αρκετές κινήσεις έμειναν μέσα σε σχόλια', 'many moves remained inside comments'),
};
const pct = (x: number) => `${Math.round(x * 100)}%`;

/** Quality details below the stats (the grade badge is at the top of the card): 4-metric fidelity, causes, problematic pages. */
function Verdict({ v }: { v: BookVerdict }) {
  const score = typeof v.fidelity === 'number' ? v.fidelity : v.placed;
  const metrics = [
    `${L('Κινήσεις στο δέντρο', 'Moves in the tree')} ${pct(v.placed)}`,
    v.intact !== undefined ? `${L('Αδιάσπαστες παρτίδες', 'Intact games')} ${pct(v.intact)}` : '',
    v.confirmed !== undefined ? `${L('Επιβεβαιωμένα διαγράμματα', 'Confirmed diagrams')} ${pct(v.confirmed)}` : '',
    v.exercisesSolved !== undefined ? `${L('Λυμένες ασκήσεις', 'Solved exercises')} ${pct(v.exercisesSolved)}` : '',
    v.trappedMoves ? `${L('Παγιδευμένες σε σχόλια', 'Trapped in comments')} ${fmtNum(v.trappedMoves)}` : '',
    v.ocr >= 0.005 ? `${L('Σελίδες με OCR', 'Pages with OCR')} ${pct(v.ocr)}` : '',
  ].filter(Boolean);
  const issueNotes = v.issues.map((i) => ISSUE[i]()).filter(Boolean);
  return (
    <div className="books-meter" role="status">
      <div className="books-status">
        <span>{L('Πιστότητα ανάγνωσης', 'Reading fidelity')}</span>
        <b>{pct(score)}</b>
      </div>
      <Bar value={score} ok={v.level === 'good'} />
      {metrics.length > 0 && <p className="books-quality">{metrics.join(' · ')}</p>}
      {issueNotes.length > 0 && <p className="books-quality">{issueNotes.join(' · ')}</p>}
      {v.level !== 'good' && v.worst.length > 0 && (
        <p className="books-quality">
          {L('Σελίδες με τα περισσότερα προβλήματα: ', 'Pages with the most problems: ')}
          {v.worst.map((w) => L(`σ. ${w.page} (${w.count})`, `p. ${w.page} (${w.count})`)).join(', ')}
        </p>
      )}
    </div>
  );
}

const COVERS = ['#2b4c7e', '#8a4a24', '#7a2e3a', '#2f6b4f', '#94661d', '#1f6f78', '#5a4080', '#3f4a5c'];
const SKIP = new Set(['the', 'a', 'an', 'of', 'on', 'and', 'with', 'for', 'to', 'in', 'pdf']);

/** Two initials for the book "cover" (skipping leading articles). */
function initials(name: string): string {
  const words = name.match(/\p{L}+/gu) ?? [];
  const keep = words.filter((w) => !SKIP.has(w.toLowerCase()));
  return (keep.length ? keep : words)
    .slice(0, 2)
    .map((w) => w[0].toUpperCase())
    .join('');
}

function hash(name: string): number {
  let h = 0;
  for (const c of name) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return h;
}

const coverColor = (name: string) => COVERS[hash(name) % COVERS.length];

/** The databases made from books, the one used last first. */
function useBooks(): DbInfo[] {
  const library = useApp((s) => s.library);
  const used = (d: DbInfo) => Math.max(d.created, d.lastOpened ?? 0);
  return useMemo(() => library.filter((d) => d.origin === 'book').sort((a, b) => used(b) - used(a)), [library]);
}

const openBook = (d: DbInfo) => useApp.getState().openTab({ id: `db-${d.id}`, kind: 'db', dbId: d.id, title: d.name });
const gamesOf = (d: DbInfo) => (d.games === 1 ? L(`${fmtNum(d.games)} παρτίδα`, `${fmtNum(d.games)} game`) : L(`${fmtNum(d.games)} παρτίδες`, `${fmtNum(d.games)} games`));

/** "All in Databases" */
function AllBooks() {
  const all = () => {
    const ui = (useApp.getState().settings?.ui ?? {}) as Record<string, unknown>;
    setUiLater({ library: { ...((ui.library ?? {}) as Record<string, unknown>), filter: 'books' } });
    useApp.getState().openTab({ id: 'library', kind: 'library', title: 'Βάσεις' });
  };
  return (
    <button type="button" className="kb-link" onClick={all}>
      {L('Όλα στις Βάσεις', 'All in Databases')}
      <ChevronRight aria-hidden />
    </button>
  );
}

/** How many covers the shelf has before "Show all". */
const ON_SHELF = 14;
const PIECES = '♞♝♜♛♚';

/** The shelf on the first page: the books of the user with their covers. */
function Covers({ books, fresh }: { books: DbInfo[]; fresh: Set<string> }) {
  const [find, setFind] = useState('');
  const [all, setAll] = useState(false);
  const words = find.toLocaleLowerCase().split(/\s+/).filter(Boolean);
  const found = words.length ? books.filter((d) => words.every((w) => `${bookName(d.name)} ${d.name}`.toLocaleLowerCase().includes(w))) : books;
  const shown = all || words.length ? found : found.slice(0, ON_SHELF);
  return (
    <section className="hub-shelf">
      <header>
        <h2>
          {L('Τα βιβλία σου', 'Your books')} <span className="tnum">{fmtNum(books.length)}</span>
        </h2>
        {books.length > ON_SHELF && (
          <label className="hub-find">
            <Search size={15} aria-hidden />
            <input className="kb-input" value={find} placeholder={L('Βρες βιβλίο…', 'Find a book…')} aria-label={L('Βρες βιβλίο…', 'Find a book…')} onChange={(e) => setFind(e.target.value)} />
          </label>
        )}
        <AllBooks />
      </header>
      {shown.length > 0 ? (
        <div className="hub-covers">
          {shown.map((d) => (
            <button key={d.id} type="button" className="hub-cover" title={d.name} onClick={() => openBook(d)}>
              <span className="hub-cover-face" style={{ '--c': coverColor(d.name) } as CSSProperties}>
                <b>{bookName(d.name)}</b>
                <i aria-hidden>{PIECES[hash(d.name) % PIECES.length]}</i>
              </span>
              <small className="tnum">
                {gamesOf(d)} {fresh.has(d.id) && <span className="kb-pill ok">{L('Νέο', 'New')}</span>}
              </small>
            </button>
          ))}
        </div>
      ) : (
        <p className="muted">{L('Κανένα βιβλίο δεν ταιριάζει.', 'No book matches.')}</p>
      )}
      {found.length > shown.length && (
        <button type="button" className="kb-btn ghost hub-more" onClick={() => setAll(true)}>
          {Lv('Δείξε και τα {n}', 'Show all {n}', { n: found.length })}
        </button>
      )}
    </section>
  );
}

/** "Your books" beside "Book to database". */
function Shelf({ fresh }: { fresh: Set<string> }) {
  const books = useBooks();
  return (
    <aside className="kb-card books-shelf" aria-label={L('Τα βιβλία σου', 'Your books')}>
      <div className="books-shelf-h">
        <h2>{L('Τα βιβλία σου', 'Your books')}</h2>
        {books.length > 0 && <AllBooks />}
      </div>
      {books.length ? (
        <ul>
          {books.map((d) => (
            <li key={d.id}>
              <button type="button" className="books-item" onClick={() => openBook(d)}>
                <span className="books-cover" style={{ '--c': coverColor(d.name) } as CSSProperties} aria-hidden>
                  {initials(bookName(d.name))}
                </span>
                <span className="books-bt">
                  <b title={d.name}>{bookName(d.name)}</b>
                  <span>{gamesOf(d)}</span>
                </span>
                {fresh.has(d.id) ? <span className="kb-pill ok">{L('Νέο', 'New')}</span> : <ChevronRight className="books-chev" aria-hidden />}
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <p className="books-empty">{L('Οι βάσεις που φτιάχνεις από βιβλία θα εμφανίζονται εδώ.', 'The databases you make from books will appear here.')}</p>
      )}
    </aside>
  );
}
