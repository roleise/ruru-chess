/**
 * Βιβλίο σε βάση: ένα σκακιστικό βιβλίο σε PDF ή EPUB γίνεται νέα βάση της Βιβλιοθήκης, με όλες τις κινήσεις,
 * βαριάντες, υποβαριάντες, σχόλια και (προαιρετικά) βέλη για τα πλάνα και κύκλους για τις αδυναμίες.
 * Ανάγνωση (pdf.ts ή epub.ts) → ανάλυση (core/bookparse.ts) → PGN σε προσωρινό αρχείο → εισαγωγή της Βιβλιοθήκης.
 *
 * Το βιβλίο έρχεται ανεβασμένο από το παράθυρο (`/api/book/upload`: «Διάλεξε βιβλίο…» με το παράθυρο αρχείων του
 * browser, ή σύρσιμο του αρχείου), όχι από διάλογο του PowerShell, που σε μερικούς υπολογιστές κολλούσε και
 * έμενε παγωμένος πάνω από όλα τα παράθυρα. Με διαδρομή στον δίσκο: `/api/book/import`.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { HANDLED, type Req, type Router } from '../http.ts';
import { HttpError, type Library } from '../library.ts';
import { diagramFen, type BookParagraph, type BookStats, type BookWarning } from '../../core/bookparse.ts';
import { bookVerdict, textWarning, type BookVerdict, type TextScan } from '../../core/bookquality.ts';
import { Position } from '../../core/chess.ts';
import { Game } from '../../core/game.ts';
import { writeGame } from '../../core/pgn.ts';
import { validPlacement } from './diagrams.ts';
import { readEpubBook, type EpubBook } from './epub.ts';
import { epubToPdf } from './epub2pdf.ts';
import { decodePng } from './imgdecode.ts';
import { pageDiagrams, warmReader } from './pagediagrams.ts';
import { pdfjsDir, readPdfBook, readPdfClips, type PdfBook, type PdfClip } from './pdf.ts';
import { parseWithBoards } from './pieces.ts';
import { mergeStudyGames, studyStats, representedPositions } from './studymerge.ts';
import { findPpocr } from './ppocr.ts';
import { ocrRuntimeAvailable } from './ocr.ts';
import { resolveStartParse, snipDpi, snipPdf, stoppedEarly, type StartMode } from './snip.ts';
import { readScreenSnips } from './screensnip.ts';

export interface BookImport {
  id: string;
  /** η διαδρομή του βιβλίου (PDF ή EPUB), ή μόνο το όνομά του όταν ανέβηκε από το παράθυρο */
  file: string;
  title: string;
  /** ocr: σελίδες χωρίς κείμενο ή με κείμενο-«σκουπίδια» διαβάζονται με OCR (`page` από `pages`) */
  status: 'reading' | 'ocr' | 'parsing' | 'importing' | 'done' | 'error' | 'cancelled';
  page: number;
  pages: number;
  error?: string;
  /** σφάλμα που το παράθυρο δείχνει στα ελληνικά ή στα αγγλικά (το `error` μένει το ελληνικό κείμενο) */
  errorCode?: BookErrorCode;
  stats?: BookStats;
  /** έγκαιρη ένδειξη από την ανάγνωση (πριν από το OCR και την ανάλυση): σκαναρισμένο ή με χαλασμένο κείμενο */
  early?: 'scanned' | 'garbled';
  /** ετυμηγορία ποιότητας μετά την ανάλυση (Καλή / Μερική / Πειραματική ανάγνωση) */
  verdict?: BookVerdict;
  /** κινήσεις που έμειναν ως κείμενο (σελίδα και απόσπασμα), οι πρώτες 300 */
  warnings?: BookWarning[];
  dbId?: string;
  /** η εργασία εισαγωγής της Βιβλιοθήκης (με τη δική της πρόοδο) */
  jobId?: string;
  started: number;
}

export type BookErrorCode = 'scanned-no-reader' | 'scanned-reader-empty';

/**
 * Σκαναρισμένο PDF που δεν έδωσε κείμενο. Στα Windows όπως πριν· αλλού δεν υπάρχει το OCR των Windows, μόνο ο αναγνώστης
 * σκαναρισμένων (`ppocr.ts`), και το σφάλμα έχει κωδικό (`errorCode`) για το κείμενο του παραθύρου στα ελληνικά ή αγγλικά.
 */
// Επέκταση macOS: το εγγενές OCR υποστηρίζεται πλέον όταν υπάρχει ο βοηθός.
export function scannedNoTextError(platform: NodeJS.Platform, reader: boolean, nativeOcr = false): Error & { errorCode?: BookErrorCode } {
  const head = 'Το PDF δεν έχει κείμενο: οι σελίδες του είναι εικόνες (σκαναρισμένο βιβλίο)';
  if (platform === 'win32') return new Error(`${head} και το OCR των Windows δεν βρήκε κείμενο σε αυτές.`);
  if (platform === 'darwin' && nativeOcr) return new Error(`${head} και το OCR του macOS δεν βρήκε κείμενο σε αυτές.`);
  return reader
    ? Object.assign(new Error(`${head} και ο αναγνώστης σκαναρισμένων δεν βρήκε κείμενο σε αυτές.`), { errorCode: 'scanned-reader-empty' as const })
    : Object.assign(new Error(`${head}. Σε αυτό το λειτουργικό τα σκαναρισμένα βιβλία διαβάζονται μόνο με τον αναγνώστη σκαναρισμένων, που δεν είναι εγκατεστημένος.`), {
        errorCode: 'scanned-no-reader' as const,
      });
}

/** Το μεγαλύτερο βιβλίο (PDF ή EPUB) που δέχεται το ανέβασμα (τα βιβλία με κείμενο είναι συνήθως 5–100 MB). */
export const MAX_PDF = 512 * 1024 * 1024;
/** Η μεγαλύτερη εικόνα σελίδας για τα «Διαγράμματα» (μια σελίδα ~1600 pixel σε PNG είναι συνήθως 1–4 MB). */
export const MAX_PAGE_IMAGE = 32 * 1024 * 1024;
/** «Εισαγωγή σελίδων» από την προβολή PDF: το μεγαλύτερο εύρος σελίδων σε μία ανάγνωση (ένα κεφάλαιο ή μία παρτίδα). */
export const MAX_SESSION_PAGES = 20;
/** Μια συνεδρία PDF χωρίς αίτημα τόση ώρα κλείνει και το αντίγραφο του PDF σβήνεται. */
const SESSION_IDLE = 3600_000;
/** «Απόκομμα»: τα περισσότερα αποκόμματα σε μία εισαγωγή, και το μεγαλύτερο PNG καθενός και όλων μαζί. */
export const MAX_SNIPS = 8;
export const MAX_SNIP_IMAGE = 8 * 1024 * 1024;
export const MAX_SNIPS_TOTAL = 32 * 1024 * 1024;

/** Μια παρτίδα από τις σελίδες που διαβάστηκαν, για τη σκακιέρα. */
export interface PageGame {
  title: string;
  white: string;
  black: string;
  /** οι κινήσεις της κύριας γραμμής (0: μόνο η θέση ενός διαγράμματος) */
  moves: number;
  pgn: string;
  /** η σελίδα του διαγράμματος, στις θέσεις χωρίς κινήσεις */
  page?: number;
}

/**
 * Σελίδες ασκήσεων (διαγράμματα χωρίς κινήσεις): οι θέσεις των διαγραμμάτων, έτοιμες για τη σκακιέρα, με τον αριθμό
 * και τη λεζάντα τους. Μετά το `parseWithBoards`, που έχει γράψει στα `placement` τις τελικές θέσεις (και του πακέτου
 * διαγραμμάτων). Όχι όσες δεν στέκουν (π.χ. χωρίς βασιλιά).
 */
export function diagramPositions(paragraphs: BookParagraph[], title: string): PageGame[] {
  const out: PageGame[] = [];
  for (const p of paragraphs) {
    const d = p.diagram;
    if (!d || !validPlacement(d.placement)) continue;
    let g: Game;
    try {
      g = new Game(diagramFen(d.placement, d.turn ?? 'w'));
    } catch {
      continue;
    }
    const name = [d.label ?? d.displayLabel, d.caption].map((s) => s?.trim()).filter(Boolean).join(' · ');
    g.headers.Event = name || title;
    out.push({ title: name, white: '', black: '', moves: 0, pgn: writeGame(g), page: p.page });
  }
  return out;
}

/**
 * Οι παρτίδες που βρέθηκαν, για τη σκακιέρα (χωρίς τα «?» των κεφαλίδων). `movesOnly`: χωρίς τα σχόλια του βιβλίου
 * (μένουν οι κινήσεις, οι βαριάντες και τα σύμβολα !! ! ? ??).
 */
function pageGames(games: Game[], title: string, movesOnly = false): PageGame[] {
  const tag = (v: string | undefined) => (v && v !== '?' ? v : '');
  if (movesOnly) for (const g of games) g.strip({ comments: true });
  return games.map((g) => ({
    title: tag(g.headers.Event) || title,
    white: tag(g.headers.White),
    black: tag(g.headers.Black),
    moves: Math.ceil(g.plyCount() / 2),
    pgn: writeGame(g),
  }));
}

/** Πρόοδος της «Εισαγωγής σελίδων» (γεγονός `bookPages`): `page` από `pages` του εύρους, ή του OCR. */
export interface PagesProgress {
  sid: string;
  status: 'reading' | 'ocr' | 'parsing';
  page: number;
  pages: number;
}

interface PdfSession {
  sid: string;
  /** ο φάκελος της συνεδρίας με το αντίγραφο του PDF (book.pdf) */
  dir: string;
  name: string;
  last: number;
  /** η ανάγνωση που τρέχει */
  abort?: AbortController;
}

interface Options {
  title: string;
  author: string;
  year?: number;
  shapes: boolean;
}

type Job = BookImport & { abort: AbortController };

/**
 * Τα αρχεία του pdf.js που χρειάζεται η προβολή PDF του παραθύρου (PdfPanel), χωρίς internet: χάρτες χαρακτήρων,
 * βασικές γραμματοσειρές και τα wasm για τις εικόνες των σκαναρισμένων (JBIG2, JPX). Μόνο αυτοί οι φάκελοι και τύποι.
 */
const PDFJS_DIRS = new Set(['cmaps', 'standard_fonts', 'wasm']);
const PDFJS_TYPES: Record<string, string> = {
  '.bcmap': 'application/octet-stream',
  '.pfb': 'application/octet-stream',
  '.ttf': 'font/ttf',
  '.wasm': 'application/wasm',
  '.js': 'text/javascript; charset=utf-8',
};

/** Η αρχή κάθε αρχείου ZIP (και EPUB): «PK» 03 04. */
const ZIP_HEAD = Buffer.from([0x50, 0x4b, 0x03, 0x04]);

/** EPUB (ZIP) από τα πρώτα bytes, όχι από την κατάληξη· αλλιώς PDF. */
function isEpub(file: string): boolean {
  const b = Buffer.alloc(4);
  const fd = fs.openSync(file, 'r');
  try {
    fs.readSync(fd, b, 0, 4, 0);
  } finally {
    fs.closeSync(fd);
  }
  return b.equals(ZIP_HEAD);
}

/** Όνομα αρχείου (και βάσης) από τον τίτλο του βιβλίου. */
function safeName(s: string): string {
  return s.replace(/[<>:"/\\|?*]|\p{Cc}/gu, ' ').replace(/\s+/g, ' ').trim().replace(/[. ]+$/, '').slice(0, 120) || 'Βιβλίο';
}

/** Το όνομα του αρχείου που ανέβηκε (`?name=`), χωρίς φακέλους. */
const uploadName = (req: Req, ext: string) => path.basename(String(req.query.get('name') ?? '').replace(/[\\/]/g, path.sep)).trim() || `Βιβλίο.${ext}`;

/** Ο προσωρινός φάκελος μιας εργασίας: το βιβλίο που ανέβηκε (σβήνεται μόλις διαβαστεί) και το PGN για τη Βιβλιοθήκη. */
const jobDir = (id: string) => path.join(os.tmpdir(), 'knightbase-book', id);

/**
 * Προσωρινοί φάκελοι εργασιών που έμειναν: άδειοι μετά την εισαγωγή, ή με PDF από server που έκλεισε στη μέση της
 * ανάγνωσης (ή με τη συνεδρία της «Εισαγωγής σελίδων» ανοιχτή). Όχι οι πρόσφατοι: μπορεί να τους χρησιμοποιεί άλλος
 * server που τρέχει ταυτόχρονα.
 */
function removeStale(): void {
  const root = path.join(os.tmpdir(), 'knightbase-book');
  let dirs: string[] = [];
  try {
    dirs = fs.readdirSync(root);
  } catch {
    return; // δεν υπάρχει ακόμη ο φάκελος
  }
  for (const d of dirs) {
    try {
      const dir = path.join(root, d);
      if (Date.now() - fs.statSync(dir).mtimeMs > 3600_000) fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      /* σε χρήση: την επόμενη φορά */
    }
  }
}

/**
 * Τα bytes του βιβλίου από το παράθυρο στο αρχείο `src` (μέσα στον φάκελο `dir`), ως `MAX_PDF`, με έλεγχο της αρχής του:
 * η κεφαλίδα «%PDF-» στα πρώτα 1024 bytes, ή «PK» 03 04 για το EPUB (ZIP). Σε σφάλμα ο φάκελος σβήνεται.
 */
async function receive(req: Req, dir: string, src: string, epub: boolean): Promise<void> {
  const kind = epub ? 'EPUB' : 'PDF';
  const tooBig = () => new HttpError(413, `Το ${kind} είναι πολύ μεγάλο (το όριο είναι ${MAX_PDF / 1024 / 1024} MB)`);
  if (Number(req.raw.headers['content-length'] ?? 0) > MAX_PDF) throw tooBig();
  fs.mkdirSync(dir, { recursive: true });
  let size = 0;
  let head = Buffer.alloc(0);
  try {
    await pipeline(
      req.raw,
      new Transform({
        transform(chunk: Buffer, _enc, done) {
          size += chunk.length;
          if (size > MAX_PDF) return done(tooBig());
          if (head.length < 1024) head = Buffer.concat([head, chunk.subarray(0, 1024 - head.length)]);
          done(null, chunk);
        },
      }),
      fs.createWriteStream(src),
    );
    if (epub ? !head.subarray(0, 4).equals(ZIP_HEAD) : !head.includes('%PDF-')) throw new HttpError(400, `Το αρχείο δεν είναι ${kind}`);
  } catch (e) {
    fs.rmSync(dir, { recursive: true, force: true });
    if (e instanceof HttpError) throw e;
    throw new HttpError(400, `Το ανέβασμα του ${kind} διακόπηκε`);
  }
}

export function registerBooks(r: Router, lib: Library): void {
  const jobs = new Map<string, Job>();
  const pub = (j: BookImport & { abort?: AbortController }): BookImport => {
    const { abort: _abort, ...rest } = j;
    return rest;
  };
  const emit = (j: BookImport) => r.broadcast('bookImport', pub(j));
  const newId = () => crypto.randomUUID().slice(0, 8);
  const options = (get: (k: string) => unknown): Options => ({
    title: String(get('title') ?? '').trim(),
    author: String(get('author') ?? '').trim(),
    year: Number(get('year')) || undefined,
    shapes: get('shapes') === true || get('shapes') === '1',
  });
  removeStale();

  /** Η εργασία στο παρασκήνιο. `temp`: το βιβλίο είναι αντίγραφο που ανέβηκε και σβήνεται μόλις διαβαστεί. */
  const start = (id: string, file: string, src: string, o: Options, temp: boolean): Job => {
    const j: Job = { id, file, title: o.title, status: 'reading', page: 0, pages: 0, started: Date.now(), abort: new AbortController() };
    jobs.set(j.id, j);
    void (async () => {
      try {
        let last = 0;
        const progress = (status: 'reading' | 'ocr') => (page: number, pages: number) => {
          j.status = status;
          j.page = page;
          j.pages = pages;
          if (Date.now() - last > 250) {
            last = Date.now();
            emit(j);
          }
        };
        let scan: TextScan | undefined;
        const onText = (s: TextScan) => {
          scan = s;
          const w = textWarning(s) ?? undefined;
          if (w !== j.early) {
            j.early = w;
            emit(j);
          }
        };
        const epub = isEpub(src);
        const read = { signal: j.abort.signal, onPage: progress('reading'), onOcr: progress('ocr'), onText };
        const book: EpubBook = await (epub ? readEpubBook(src, read) : readPdfBook(src, read)).finally(() => temp && fs.rmSync(src, { force: true }));
        j.status = 'parsing';
        j.title ||= book.title || path.basename(file, path.extname(file));
        emit(j);
        // διαγράμματα-εικόνες: διόρθωση της αναγνώρισης από το κείμενο, σε δύο-τρία περάσματα
        const res = parseWithBoards(book.paragraphs, book.boards, { title: j.title, author: o.author || book.author, year: o.year ?? book.year, shapes: o.shapes });
        if ('warnings' in book && Array.isArray(book.warnings)) res.warnings.push(...(book.warnings ?? []));
        if (res.diagrams) Object.assign(res.stats, { diagrams: res.diagrams, verified: res.verified });
        if (book.ocrPages) res.stats.ocrPages = book.ocrPages;
        if (!res.games.length) {
          // σκαναρισμένο βιβλίο (σελίδες-εικόνες χωρίς κείμενο) ή κείμενο χωρίς κινήσεις σε μορφή που αναγνωρίζεται
          const chars = book.paragraphs.reduce((n, p) => n + p.text.length, 0);
          if (!epub && chars < book.pages * 20) throw scannedNoTextError(process.platform, Boolean(findPpocr()), ocrRuntimeAvailable());
          throw new Error(
            epub
              ? chars < 2000
                ? 'Το EPUB δεν έχει κείμενο: οι σελίδες του είναι εικόνες.'
                : 'Το EPUB έχει κείμενο, αλλά δεν βρέθηκαν κινήσεις σκακιού σε μορφή που αναγνωρίζει το Ruru.'
              : 'Το PDF έχει κείμενο, αλλά δεν βρέθηκαν κινήσεις σκακιού σε μορφή που αναγνωρίζει το Ruru.',
          );
        }
        if (j.abort.signal.aborted) throw new Error('cancelled');
        j.stats = res.stats;
        j.warnings = res.warnings.slice(0, 300);
        j.verdict = bookVerdict(res.stats, book.pages, res.warnings, scan);
        // η βάση παίρνει το όνομα του αρχείου: PGN με το όνομα του βιβλίου στον φάκελο της εργασίας
        const dir = jobDir(j.id);
        fs.mkdirSync(dir, { recursive: true });
        const pgn = path.join(dir, `${safeName(j.title)}.pgn`);
        fs.writeFileSync(pgn, res.pgn, 'utf8');
        j.status = 'importing';
        const { entry, job } = lib.openFile(pgn, { removeSource: true, origin: 'book' });
        j.dbId = entry.id;
        j.jobId = job?.id;
        j.status = 'done';
        emit(j);
      } catch (e) {
        const msg = (e as Error).message;
        j.status = j.abort.signal.aborted || msg === 'cancelled' ? 'cancelled' : 'error';
        if (j.status === 'error') {
          j.error = msg;
          const code = (e as { errorCode?: BookErrorCode }).errorCode;
          if (code) j.errorCode = code;
        }
        fs.rmSync(jobDir(j.id), { recursive: true, force: true });
        emit(j);
      }
    })();
    return j;
  };

  r.get('/api/book/imports', () => ({ jobs: [...jobs.values()].map(pub) }));

  // ?name=&title=&author=&year=&shapes=0|1, σώμα: τα bytes του PDF ή του EPUB (Content-Type: application/pdf ή application/epub+zip)
  r.post(
    '/api/book/upload',
    async (req) => {
      // μόνο application/pdf ή application/epub+zip: ένα αίτημα από ξένη ιστοσελίδα με text/plain δεν περνά (θα ήθελε
      // έλεγχο CORS)
      const type = String(req.raw.headers['content-type'] ?? '');
      const epub = /^application\/epub\+zip\b/i.test(type);
      if (!epub && !/^application\/pdf\b/i.test(type)) throw new HttpError(415, 'Χρειάζεται αρχείο PDF ή EPUB');
      const name = uploadName(req, epub ? 'epub' : 'pdf');
      const id = newId();
      const dir = jobDir(id);
      const src = path.join(dir, epub ? 'book.epub' : 'book.pdf');
      await receive(req, dir, src, epub);
      return { job: pub(start(id, name, src, options((k) => req.query.get(k) ?? undefined), true)) };
    },
    { stream: true },
  );

  r.post('/api/book/import', (req) => {
    const file = path.resolve(String(req.body?.file ?? ''));
    if (!req.body?.file || !fs.existsSync(file)) throw new HttpError(404, 'Δεν βρέθηκε το αρχείο');
    if (!['.pdf', '.epub'].includes(path.extname(file).toLowerCase())) throw new HttpError(400, 'Χρειάζεται αρχείο PDF ή EPUB');
    if ([...jobs.values()].some((j) => j.file.toLowerCase() === file.toLowerCase() && ['reading', 'ocr', 'parsing', 'importing'].includes(j.status))) {
      throw new HttpError(409, 'Το βιβλίο αυτό διαβάζεται ήδη');
    }
    return { job: pub(start(newId(), file, file, options((k) => req.body?.[k]), false)) };
  });

  r.post('/api/book/:id/cancel', (req) => {
    const j = jobs.get(req.params.id);
    if (!j) throw new HttpError(404, 'Δεν βρέθηκε η εργασία');
    j.abort.abort();
    return { ok: true };
  });

  r.post('/api/book/:id/forget', (req) => {
    jobs.delete(req.params.id);
    return { ok: true };
  });

  // «Εισαγωγή σελίδων» από την προβολή PDF: το PDF ανεβαίνει μία φορά (συνεδρία) και διαβάζονται μόνο οι σελίδες που
  // ζητά ο χρήστης, για τη σκακιέρα (όχι νέα βάση)· πρόοδος με το `bookPages`, όχι με το `bookImport` της Βιβλιοθήκης
  const sessions = new Map<string, PdfSession>();
  const closeSession = (s: PdfSession) => {
    s.abort?.abort();
    sessions.delete(s.sid);
    try {
      fs.rmSync(s.dir, { recursive: true, force: true });
    } catch {
      /* σε χρήση: το `removeStale` στην επόμενη εκκίνηση */
    }
  };
  const session = (sid: string): PdfSession => {
    const s = sessions.get(sid);
    if (!s) throw new HttpError(404, 'Η συνεδρία του PDF έκλεισε');
    s.last = Date.now();
    try {
      // ο φάκελος «νέος»: το `removeStale` ενός άλλου server που ξεκινά τώρα δεν τον σβήνει
      fs.utimesSync(s.dir, new Date(), new Date());
    } catch {
      /* χωρίς σημασία */
    }
    return s;
  };
  // αδρανείς συνεδρίες (π.χ. παράθυρο που έκλεισε χωρίς να το πει): κλείνουν μετά από μία ώρα
  setInterval(() => {
    for (const s of sessions.values()) if (!s.abort && Date.now() - s.last > SESSION_IDLE) closeSession(s);
  }, 600_000).unref();

  // ?name=, σώμα: τα bytes του PDF (Content-Type: application/pdf)
  r.post(
    '/api/book/pdf-session',
    async (req) => {
      if (!/^application\/pdf\b/i.test(String(req.raw.headers['content-type'] ?? ''))) throw new HttpError(415, 'Χρειάζεται αρχείο PDF');
      const sid = crypto.randomUUID();
      const dir = jobDir(`pdf-${sid}`);
      await receive(req, dir, path.join(dir, 'book.pdf'), false);
      sessions.set(sid, { sid, dir, name: uploadName(req, 'pdf'), last: Date.now() });
      return { sid };
    },
    { stream: true },
  );

  // σώμα: { from, to, movesOnly? } (σελίδες του PDF, από 1· `movesOnly`: χωρίς τα σχόλια)
  r.post('/api/book/pdf-session/:sid/pages', async (req) => {
    const s = session(req.params.sid);
    const from = Number(req.body?.from);
    const to = Number(req.body?.to);
    const movesOnly = req.body?.movesOnly === true;
    if (!Number.isInteger(from) || !Number.isInteger(to) || from < 1 || to < from) throw new HttpError(400, 'Λάθος σελίδες: χρειάζεται 1 ≤ «Από» ≤ «Έως»');
    if (to - from + 1 > MAX_SESSION_PAGES) throw new HttpError(400, `Ως ${MAX_SESSION_PAGES} σελίδες κάθε φορά`);
    if (s.abort) throw new HttpError(409, 'Διαβάζονται ήδη σελίδες από αυτό το PDF');
    const abort = (s.abort = new AbortController());
    const n = to - from + 1;
    let last = 0;
    const emit = (status: PagesProgress['status'], page: number, pages: number) => {
      if (status !== 'parsing' && Date.now() - last < 250) return;
      last = Date.now();
      r.broadcast('bookPages', { sid: s.sid, status, page, pages } satisfies PagesProgress);
    };
    let scan: TextScan | undefined;
    try {
      const pdf = path.join(s.dir, 'book.pdf');
      const onPage = (p: number) => emit('reading', p - from + 1, n);
      const book = await readPdfBook(pdf, {
        range: [from, to],
        // Preserve the digital reading independently of image classification.
        images: false,
        signal: abort.signal,
        onPage,
        onOcr: (done, total) => emit('ocr', done, total),
        onText: (t) => (scan = t),
      });
      if (abort.signal.aborted) return { cancelled: true, games: [] };
      emit('parsing', n, n);
      const title = book.title || path.basename(s.name, path.extname(s.name));
      let res = parseWithBoards(book.paragraphs, book.boards, { title, author: book.author, shapes: false });
      res.warnings.push(...(book.warnings ?? []));
      if (res.diagrams) Object.assign(res.stats, { diagrams: res.diagrams, verified: res.verified });
      if (book.ocrPages) res.stats.ocrPages = book.ocrPages;
      const read = Math.max(0, Math.min(to, book.pages) - from + 1);
      // Η αρχική εφεδρεία ενεργοποιούνταν όταν δεν έμπαιναν κινήσεις:
      // καμία κίνηση στο 1ο πέρασμα (π.χ. παράδειγμα από διάγραμμα-εικόνα ή σελίδες ασκήσεων): 2ο πέρασμα με
      // `pictures: true` (ώστε κανονικές παρτίδες από κίνηση 1 με ενδιάμεσα διαγράμματα να μη σπάνε στο 1ο πέρασμα).
      // Αν το 2ο πέρασμα βγάλει παρτίδες με κινήσεις, κρατάμε εκείνες· αλλιώς τις θέσεις των διαγραμμάτων.
      // Πλέον ο έλεγχος γίνεται πάντα και τα ανεξάρτητα αποσπάσματα συγχωνεύονται χωρίς να χάνεται η ψηφιακή παρτίδα.
      let again = await readPdfBook(pdf, { range:[from,to],signal:abort.signal,onPage,pictures:true,captionOcr:true,onOcr:(done,total)=>emit('ocr',done,total) });
      if(abort.signal.aborted)return {cancelled:true,games:[]};
      let recovered = parseWithBoards(again.paragraphs,again.boards,{title,author:book.author,shapes:false});
      let ocrReader:'native'|'paddle'|'paddle-en'='native';
      if(again.ocrPages&&(recovered.stats.unplaced>1||(recovered.stats.unplaced>0&&recovered.stats.moves<4))&&findPpocr()){
        const words=again.paragraphs.map(p=>p.text).join(' ');
        const en=(words.match(/\b(?:the|white|black|with|this|that|was|were|would)\b/gi)??[]).length;
        const de=(words.match(/\b(?:der|die|das|weiß|schwarz|ist|und|auch|den|mit)\b/gi)??[]).length;
        const readers=[{pack:findPpocr()!,name:'paddle' as const},...(en>=5&&en>de*2&&findPpocr('english')?[{pack:findPpocr('english')!,name:'paddle-en' as const}]:[])];
        for(const reader of readers){
          const fallback=await readPdfBook(pdf,{range:[from,to],signal:abort.signal,onPage,pictures:true,captionOcr:true,ocrEngine:'paddle',ppocr:reader.pack,onOcr:(done,total)=>emit('ocr',done,total)});
          if(abort.signal.aborted)return {cancelled:true,games:[]};
          const candidate=parseWithBoards(fallback.paragraphs,fallback.boards,{title,author:book.author,shapes:false});
          const ratio=(r:typeof recovered)=>r.stats.moves/Math.max(1,r.stats.moves+r.stats.unplaced);
          if((ratio(candidate)>ratio(recovered)+.05&&candidate.stats.moves>=recovered.stats.moves*.7)||(candidate.stats.moves>recovered.stats.moves*1.1&&ratio(candidate)>=ratio(recovered)-.02)||(candidate.verified>recovered.verified&&candidate.stats.moves>=3&&ratio(candidate)>=ratio(recovered)-.15)){
            again=fallback;recovered=candidate;ocrReader=reader.name;
          }
        }
      }
      const merged = mergeStudyGames(res.games,recovered.games);
      const uniqueWarnings = new Map([...res.warnings,...recovered.warnings,...(again.warnings??[])].map(w=>[w.page+'\0'+w.text,w]));
      res = {...recovered,games:merged.games,warnings:[...uniqueWarnings.values()],stats:studyStats(merged.games,recovered.stats)};
      if(recovered.diagrams)Object.assign(res.stats,{diagrams:recovered.diagrams,verified:recovered.verified});
      if(again.ocrPages)res.stats.ocrPages=again.ocrPages;
      let games=pageGames(res.games,title,movesOnly);
      const represented=representedPositions(res.games);
      const knownPlacements=new Set([...represented].map(k=>k.split(' ')[0]));
      for(const position of diagramPositions(again.paragraphs,title)){
        const fen=/\[FEN "([^"]+)"\]/.exec(position.pgn)?.[1];const placement=fen?.split(' ')[0];const positionKey=fen?.split(' ').slice(0,2).join(' ');
        const sourceDiagram=again.paragraphs.find(p=>p.page===position.page&&p.diagram?.placement===placement)?.diagram;
        const already=sourceDiagram?.turn ? represented.has(positionKey??'') : knownPlacements.has(placement??'');
        if(placement&&positionKey&&!already&&!merged.coveredPlacements.has(placement)){games.push(position);represented.add(positionKey);knownPlacements.add(placement);}
      }
      let verdict: BookVerdict | undefined;
      res.stats.games = games.length;
      res.stats.unplaced = res.warnings.length;
      verdict = bookVerdict(res.stats, read, res.warnings, scan);
      const recognition = {
        ocrReader,
        empty: games.length === 0,
        unplaced: res.warnings.length,
        readErrors: (book.warnings?.length ?? 0) + (again.warnings?.length ?? 0),
        unverifiedDiagrams: Math.max(0, (res.diagrams ?? 0) - (res.verified ?? 0)),
      };
      return { games, pages: read, stats: res.stats, verdict, recognition };
    } catch (e) {
      if (abort.signal.aborted) return { cancelled: true, games: [] };
      throw new HttpError(400, (e as Error).message);
    } finally {
      if (s.abort === abort) s.abort = undefined;
      s.last = Date.now();
    }
  });

  r.post('/api/book/pdf-session/:sid/cancel', (req) => {
    session(req.params.sid).abort?.abort();
    return { ok: true };
  });

  // και με `keepalive` όταν κλείνει το παράθυρο: μια συνεδρία που έκλεισε ήδη δεν είναι σφάλμα
  r.post('/api/book/pdf-session/:sid/close', (req) => {
    const s = sessions.get(req.params.sid);
    if (s) closeSession(s);
    return { ok: true };
  });

  // Μετατροπή EPUB (χωρίς DRM) σε σελιδοποιημένο ψηφιακό PDF με disk cache, για προβολή στο ίδιο PdfPanel
  r.post(
    '/api/book/epub-to-pdf',
    async (req) => {
      if (!/^application\/epub\+zip\b/i.test(String(req.raw.headers['content-type'] ?? ''))) throw new HttpError(415, 'Χρειάζεται αρχείο EPUB');
      const dir = jobDir(`epub2pdf-${newId()}`);
      const src = path.join(dir, 'book.epub');
      await receive(req, dir, src, true);
      try {
        const { pdfPath, cached } = await epubToPdf(src);
        const stat = fs.statSync(pdfPath);
        req.res.writeHead(200, {
          'Content-Type': 'application/pdf',
          'Content-Length': String(stat.size),
          'Cache-Control': 'no-store',
          'X-Epub-Cache': cached ? 'hit' : 'miss',
        });
        await pipeline(fs.createReadStream(pdfPath), req.res);
        return HANDLED;
      } catch (e) {
        if (e instanceof HttpError) throw e;
        throw new HttpError(400, (e as Error).message);
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    },
    { stream: true },
  );

  // «Απόκομμα» από την προβολή PDF: οι περιοχές που έκοψε ο χρήστης (με τη σειρά τους, και από διαδοχικές σελίδες)
  // διαβάζονται από το κείμενο του PDF (ψηφιακό: `readPdfClips`) ή σαν σκαναρισμένες σελίδες (`snip.ts`), και οι
  // παρτίδες τους πάνε στη σκακιέρα. Πρόοδος με το `bookSnip`.
  // σώμα (JSON): { id, name, snips: [{ png: base64, page, dpi, box? }], startFen?, sid?, movesOnly? }· ως 8 × 8 MB, όλα
  // μαζί ως 32 MB (σε base64 ~43 MB: κάτω από το όριο των 64 MB του `readBody`). `sid`: η συνεδρία του PDF της «Εισαγωγής
  // σελίδων»· `box`: κλάσματα της σελίδας, 0–1 από πάνω αριστερά· `movesOnly`: χωρίς τα σχόλια.
  const snipping = new Map<string, AbortController>();
  r.post('/api/book/snip-import', async (req) => {
    const screenSnip = req.body?.source === 'screen';
    const id = String(req.body?.id ?? '');
    if (!/^[\w-]{1,64}$/.test(id)) throw new HttpError(400, 'Λείπει η ταυτότητα της εισαγωγής');
    const list: unknown = req.body?.snips;
    if (!Array.isArray(list) || !list.length) throw new HttpError(400, 'Δεν υπάρχουν αποκόμματα');
    if (list.length > MAX_SNIPS) throw new HttpError(400, `Ως ${MAX_SNIPS} αποκόμματα κάθε φορά`);
    const b64 = list.map((s: { png?: unknown }) => (typeof s?.png === 'string' ? s.png : ''));
    // (τα μεγέθη από το base64, όλα πριν από την αποκωδικοποίηση)
    const sizes = b64.map((s) => Math.floor((s.length * 3) / 4));
    const big = sizes.findIndex((n) => n > MAX_SNIP_IMAGE);
    if (big >= 0) throw new HttpError(413, `Το απόκομμα #${big + 1} είναι πολύ μεγάλο (το όριο είναι ${MAX_SNIP_IMAGE / 1024 / 1024} MB)`);
    if (sizes.reduce((a, b) => a + b, 0) > MAX_SNIPS_TOTAL) throw new HttpError(413, `Τα αποκόμματα είναι πολύ μεγάλα (το όριο είναι ${MAX_SNIPS_TOTAL / 1024 / 1024} MB όλα μαζί)`);
    const snips = list.map((s: { dpi?: unknown }, i) => {
      const img = b64[i] ? decodePng(Buffer.from(b64[i], 'base64')) : null;
      if (!img) throw new HttpError(400, `Το απόκομμα #${i + 1} δεν διαβάζεται`);
      return { img, dpi: snipDpi(s?.dpi) };
    });
    const startFen = typeof req.body?.startFen === 'string' && req.body.startFen.trim() ? String(req.body.startFen).trim() : '';
    const startMode: StartMode = req.body?.startMode === 'board' || req.body?.startMode === 'start' ? req.body.startMode : 'auto';
    if (startFen) {
      try {
        Position.fromFen(startFen);
      } catch {
        throw new HttpError(400, 'Η θέση της σκακιέρας δεν είναι έγκυρη');
      }
    }
    const movesOnly = req.body?.movesOnly === true;
    // ψηφιακό PDF: το αντίγραφό του από την «Εισαγωγή σελίδων» (`sid`) και τα ορθογώνια όλων των αποκομμάτων
    const pdfSession = typeof req.body?.sid === 'string' ? sessions.get(req.body.sid) : undefined;
    // (η συνεδρία έκλεισε, μία ώρα χωρίς χρήση ή επανεκκίνηση: το παράθυρο ανεβάζει ξανά το PDF)
    if (typeof req.body?.sid === 'string' && !pdfSession) throw new HttpError(404, 'Η συνεδρία του PDF έκλεισε');
    const clips = list.map((s: { page?: unknown; box?: unknown }) => {
      const b = s?.box as Record<string, unknown> | undefined;
      const [x, y, w, h] = [b?.x, b?.y, b?.w, b?.h].map(Number);
      const ok = Number.isInteger(s?.page) && [x, y, w, h].every((v) => v >= 0 && v <= 1) && w > 0 && h > 0;
      return ok ? { page: s.page as number, box: { x, y, w, h } } : null;
    });
    if (snipping.has(id)) throw new HttpError(409, 'Η εισαγωγή αυτή τρέχει ήδη');
    const abort = new AbortController();
    snipping.set(id, abort);
    const dir = jobDir(`snip-${newId()}`);
    let last = 0;
    const emit = (status: PagesProgress['status'], page: number, pages: number) => {
      if (status !== 'parsing' && Date.now() - last < 250) return;
      last = Date.now();
      r.broadcast('bookSnip', { id, status, page, pages });
    };
    const name = String(req.body?.name ?? '');
    const title = path.basename(name, path.extname(name)).trim();
    const gamesOf = (book: PdfBook, parsed = resolveStartParse(book.paragraphs, book.boards, { title, author: '', shapes: false, startFen, startMode })) => {
      // (πριν από το «Μόνο κινήσεις», που σβήνει τα σχόλια)
      return { games: pageGames(parsed.res.games, title, movesOnly), ...parsed.score, usedBoard: parsed.usedBoard };
    };
    try {
      // πρώτα το κείμενο του ίδιου του PDF μέσα στα ορθογώνια (αστραπιαίο, με τα figurines και τα έντονα του PDF)· από
      // την εικόνα τους (αναγνώστης εικόνας ή OCR) όταν δεν έχουν κανονικό κείμενο, όταν δεν βρέθηκαν κινήσεις, ή όταν οι
      // κινήσεις σταμάτησαν νωρίς και η συνέχεια έμεινε στα σχόλια (σύμβολα κομματιών που δεν διαβάζονται, λίγο κείμενο
      // για να μάθει τη γραμματοσειρά): τότε μένει η ανάγνωση με τις περισσότερες κινήσεις
      let book: PdfBook | null = null;
      let screenRead: Awaited<ReturnType<typeof readScreenSnips>> | undefined;
      let read: ReturnType<typeof gamesOf> = { games: [], plies: 0, stray: 0, usedBoard: false };
      if (pdfSession && clips.every(Boolean)) {
        pdfSession.last = Date.now();
        emit('reading', 1, snips.length);
        book = await readPdfClips(path.join(pdfSession.dir, 'book.pdf'), clips as PdfClip[], { signal: abort.signal }).catch(() => null);
        if (abort.signal.aborted) return { cancelled: true, games: [] };
        if (book) read = gamesOf(book);
      }
      const textMoves = book !== null && read.games.some((g) => g.moves > 0);
      if (!textMoves || stoppedEarly(read)) {
        fs.mkdirSync(dir, { recursive: true });
        const pdf = path.join(dir, 'snips.pdf');
        fs.writeFileSync(pdf, snipPdf(snips));
        // (δεύτερη δοκιμή μετά από κινήσεις του κειμένου: αν η εικόνα δεν διαβάζεται, μένουν εκείνες)
        const progress = { signal: abort.signal, onPage: (p:number, n:number) => emit('reading', p, n), onOcr: (done:number, n:number) => emit('ocr', done, n) };
        const image = await (screenSnip
          ? readScreenSnips(pdf, snips, { ...progress, title, startFen, startMode }).then(result => { screenRead=result; return result.book; })
          : readPdfBook(pdf, progress)).catch((e: unknown) => {
          if (textMoves) return null;
          throw e;
        });
        if (abort.signal.aborted) return { cancelled: true, games: [] };
        const again = image && gamesOf(image, screenRead?.parsed);
        if (image && again && (!textMoves || again.plies > read.plies)) {
          book = image;
          read = again;
        }
      }
      emit('parsing', snips.length, snips.length);
      let games = read.games;
      // καμία κίνηση (π.χ. απόκομμα με ένα διάγραμμα): οι θέσεις των διαγραμμάτων του (όχι η θέση της σκακιέρας μόνη της)
      if (book && !games.some((g) => g.moves > 0)) {
        const positions = diagramPositions(book.paragraphs, title);
        games = positions.length ? positions : read.usedBoard ? [] : games;
      }
      return { games, usedBoard: read.usedBoard, ...(screenRead ? { recognition: screenRead.recognition } : {}) };
    } catch (e) {
      if (abort.signal.aborted) return { cancelled: true, games: [] };
      throw new HttpError(400, (e as Error).message);
    } finally {
      snipping.delete(id);
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  r.post('/api/book/snip-import/:id/cancel', (req) => {
    snipping.get(req.params.id)?.abort();
    return { ok: true };
  });

  // σώμα: η εικόνα της σελίδας σε PNG (από την προβολή PDF)· ?single=1: η περιοχή ενός διαγράμματος που έκοψε ο χρήστης
  r.post(
    '/api/book/page-diagrams',
    async (req) => {
      // μόνο image/png: ένα αίτημα από ξένη ιστοσελίδα με text/plain δεν περνά (θα ήθελε έλεγχο CORS)
      if (!/^image\/png\b/i.test(String(req.raw.headers['content-type'] ?? ''))) throw new HttpError(415, 'Χρειάζεται εικόνα PNG');
      const tooBig = () => new HttpError(413, `Η εικόνα είναι πολύ μεγάλη (το όριο είναι ${MAX_PAGE_IMAGE / 1024 / 1024} MB)`);
      if (Number(req.raw.headers['content-length'] ?? 0) > MAX_PAGE_IMAGE) throw tooBig();
      const chunks: Buffer[] = [];
      let size = 0;
      for await (const c of req.raw as AsyncIterable<Buffer>) {
        size += c.length;
        if (size > MAX_PAGE_IMAGE) throw tooBig();
        chunks.push(c);
      }
      const img = decodePng(Buffer.concat(chunks));
      if (!img) throw new HttpError(400, 'Η εικόνα δεν διαβάζεται');
      return { w: img.w, h: img.h, diagrams: await pageDiagrams(img, { single: req.query.get('single') === '1', read: warmReader() }) };
    },
    { stream: true },
  );

  r.get('/api/pdfjs/:dir/:file', (req) => {
    const { dir, file } = req.params;
    const type = PDFJS_TYPES[path.extname(file).toLowerCase()];
    // μόνο σκέτο όνομα αρχείου (όχι «..», «/», «\», ούτε κωδικοποιημένα: τα params έρχονται ήδη αποκωδικοποιημένα)
    if (!PDFJS_DIRS.has(dir) || !type || !/^[\w-][\w.-]*$/.test(file)) throw new HttpError(404, 'Δεν βρέθηκε');
    const base = path.join(pdfjsDir(), dir);
    const full = path.join(base, file);
    if (path.dirname(full) !== base || !fs.existsSync(full) || !fs.statSync(full).isFile()) throw new HttpError(404, 'Δεν βρέθηκε');
    req.res.writeHead(200, { 'Content-Type': type, 'Cache-Control': 'public, max-age=86400' });
    fs.createReadStream(full).pipe(req.res);
    return HANDLED;
  });
}
