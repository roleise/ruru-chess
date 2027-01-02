/**
 * Book to database: a chess book in PDF or EPUB becomes a new Library database, with all moves,
 * variations, sub-variations, comments, and (optionally) arrows for plans and circles for weaknesses.
 * Reading (pdf.ts or epub.ts) → parsing (core/bookparse.ts) → PGN in temp file → Library import.
 *
 * The book is uploaded from the window (`/api/book/upload`: "Choose book..." via the browser file
 * picker, or drag-and-drop), rather than a PowerShell dialog, which hung on some machines and
 * stayed frozen above all windows. With a disk path: `/api/book/import`.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { HANDLED, type Req, type Router } from '../http.ts';
import { HttpError, type Library } from '../library.ts';
import { countTrappedMoves, diagramFen, type BookParagraph, type BookStats, type BookWarning } from '../../core/bookparse.ts';
import {
  extractMetadataFromRootComment,
  findSplitGamePairs,
  sanitizeBookFilenameTitle,
  type BookAiStats,
} from '../../core/assistant/bookAi.ts';
import { translateBookWords } from '../../core/bookWords.ts';
import { isAppLang, type AppLang } from '../../core/lang.ts';
import { ownName } from '../../core/ownNames.ts';
import { enhanceBookWithAi, stitchSplitGamesWithRefDb, type BookAiStage } from '../assistant/bookAi.ts';
import type { AssistantConfigStore } from '../assistant/config.ts';
import { bookVerdict, textWarning, type BookVerdict, type TextScan } from '../../core/bookquality.ts';
import { Position } from '../../core/chess.ts';
import { Game } from '../../core/game.ts';
import { readPdfBook as readPrivatePdf } from '../../../private-mcp/src/server/books/pdf.ts';
import { parseWithBoards as parsePrivateBook } from '../../../private-mcp/src/server/books/pieces.ts';
import { parseGames, writeGame } from '../../core/pgn.ts';
import { validPlacement } from './diagrams.ts';
import { readEpubBook, type EpubBook } from './epub.ts';
import { epubToPdf } from './epub2pdf.ts';
import { headerOcr } from './headerOcr.ts';
import { decodePng } from './imgdecode.ts';
import { ocrRuntimeAvailable } from './ocr.ts';
import { pageDiagrams, warmReader } from './pagediagrams.ts';
import { registerLocalBookToken, resolveLocalBookToken, scanLocalBookFiles } from './localFiles.ts';
import { pdfjsDir, readPdfBook, readPdfClips, type PdfBook, type PdfClip } from './pdf.ts';
import { parseWithBoards } from './pieces.ts';
import { findPpocr } from './ppocr.ts';
import { resolveStartParse, snipDpi, snipPdf, stoppedEarly, type StartMode } from './snip.ts';

export interface BookImport {
  id: string;
  /** path to the book (PDF or EPUB), or just its filename when uploaded from the window */
  file: string;
  title: string;
  /** ocr: pages without text or with garbled text are read via OCR (`page` of `pages`); ai: optional verified AI enhancement */
  status: 'reading' | 'ocr' | 'parsing' | 'ai' | 'importing' | 'done' | 'error' | 'cancelled';
  page: number;
  pages: number;
  aiStage?: BookAiStage;
  aiDone?: number;
  aiTotal?: number;
  aiStats?: BookAiStats;
  error?: string;
  /** error shown by the window in Greek or English (`error` remains the Greek text) */
  errorCode?: BookErrorCode;
  stats?: BookStats;
  /** early hint from reading (before OCR and parsing): scanned or corrupted text */
  early?: 'scanned' | 'garbled';
  /** quality verdict after parsing (Good / Partial / Experimental read) */
  verdict?: BookVerdict;
  /** moves left as plain text (page and excerpt), first 300 */
  warnings?: BookWarning[];
  dbId?: string;
  /** the Library import job (with its own progress) */
  jobId?: string;
  started: number;
}

export type BookErrorCode = 'scanned-no-reader' | 'scanned-reader-empty' | 'scanned-macos-empty';

/**
 * Scanned PDF that yielded no text. On Windows as before; on macOS with native OCR, its own message;
 * otherwise an error with `errorCode` for the window message in Greek or English.
 */
export function scannedNoTextError(platform: NodeJS.Platform, reader: boolean, nativeOcr = false): Error & { errorCode?: BookErrorCode } {
  const head = 'Το PDF δεν έχει κείμενο: οι σελίδες του είναι εικόνες (σκαναρισμένο βιβλίο)';
  if (platform === 'win32') return new Error(`${head} και το OCR των Windows δεν βρήκε κείμενο σε αυτές.`);
  if (reader) {
    return Object.assign(new Error(`${head} και ο αναγνώστης σκαναρισμένων δεν βρήκε κείμενο σε αυτές.`), { errorCode: 'scanned-reader-empty' as const });
  }
  if (platform === 'darwin' && nativeOcr) {
    return Object.assign(new Error(`${head} και το OCR του macOS δεν βρήκε κείμενο σε αυτές.`), { errorCode: 'scanned-macos-empty' as const });
  }
  return Object.assign(new Error(`${head}. Σε αυτό το λειτουργικό τα σκαναρισμένα βιβλία διαβάζονται μόνο με τον αναγνώστη σκαναρισμένων, που δεν είναι εγκατεστημένος.`), {
    errorCode: 'scanned-no-reader' as const,
  });
}

/** Maximum book size (PDF or EPUB) accepted for upload (text-based books are typically 5-100 MB). */
export const MAX_PDF = 512 * 1024 * 1024;
/** Maximum page image size for "Diagrams" (a ~1600px PNG page is typically 1-4 MB). */
export const MAX_PAGE_IMAGE = 32 * 1024 * 1024;
/** "Import pages" from the PDF viewer: maximum page range in a single read (one chapter or one game). */
export const MAX_SESSION_PAGES = 20;
/** A PDF session idle for this duration is closed and its PDF copy is deleted. */
const SESSION_IDLE = 3600_000;
/** "Snip": maximum snips in a single import, and maximum PNG size per snip and total. */
export const MAX_SNIPS = 8;
export const MAX_SNIP_IMAGE = 8 * 1024 * 1024;
export const MAX_SNIPS_TOTAL = 32 * 1024 * 1024;

/** A game from the read pages, for the board. */
export interface PageGame {
  title: string;
  white: string;
  black: string;
  /** main-line moves (0: diagram position only) */
  moves: number;
  pgn: string;
  /** page number of the diagram, for positions without moves */
  page?: number;
}

/**
 * Puzzle pages (diagrams without moves): diagram positions ready for the board, with their number
 * and caption. Runs after `parseWithBoards`, which has written the final placements (including from the
 * diagram detector) into `placement`. Excludes invalid ones (e.g., missing a king).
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
    const name = [d.label, d.caption].map((s) => s?.trim()).filter(Boolean).join(' · ');
    g.headers.Event = name || title;
    out.push({ title: name, white: '', black: '', moves: 0, pgn: writeGame(g), page: p.page });
  }
  return out;
}

/**
 * Games found, for the board (without "?" header placeholders). `movesOnly`: strips book prose comments
 * (keeps moves, variations, and !! ! ? ?? symbols). `lang`: for the words that Ruru itself adds.
 */
function pageGames(games: Game[], title: string, movesOnly: boolean, lang: AppLang): PageGame[] {
  const tag = (v: string | undefined) => (v && v !== '?' ? v : '');
  if (movesOnly) for (const g of games) g.strip({ comments: true });
  translateBookWords(games, lang);
  return games.map((g) => ({
    title: tag(g.headers.Event) || title,
    white: tag(g.headers.White),
    black: tag(g.headers.Black),
    moves: Math.ceil(g.plyCount() / 2),
    pgn: writeGame(g),
  }));
}

/** Progress of "Import pages" (`bookPages` event): `page` of `pages` in the range, or of OCR. */
export interface PagesProgress {
  sid: string;
  status: 'reading' | 'ocr' | 'parsing';
  page: number;
  pages: number;
}

interface PdfSession {
  sid: string;
  /** session directory containing the PDF copy (book.pdf) */
  dir: string;
  name: string;
  last: number;
  /** active read in progress */
  abort?: AbortController;
}

interface Options {
  title: string;
  author: string;
  year?: number;
  shapes: boolean;
  privateReader: boolean;
  aiEnhance: boolean;
  aiTranslate: AppLang | '';
}

type Job = BookImport & { abort: AbortController };

/**
 * pdf.js assets needed by the window's PDF viewer (PdfPanel) offline: cmaps,
 * standard fonts, and wasm decoders for scanned images (JBIG2, JPX). Only these directories and types.
 */
const PDFJS_DIRS = new Set(['cmaps', 'standard_fonts', 'wasm']);
const PDFJS_TYPES: Record<string, string> = {
  '.bcmap': 'application/octet-stream',
  '.pfb': 'application/octet-stream',
  '.ttf': 'font/ttf',
  '.wasm': 'application/wasm',
  '.js': 'text/javascript; charset=utf-8',
};

/** Magic bytes at the start of every ZIP (and EPUB) file: "PK" 03 04. */
const ZIP_HEAD = Buffer.from([0x50, 0x4b, 0x03, 0x04]);

/** Detect EPUB (ZIP) from its leading bytes rather than file extension; otherwise PDF. */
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

/** A book without a name. */
const noName = (lang: AppLang) => ownName(lang, 'Βιβλίο', 'Book', 'Livro');

/** Filename (and database name) derived from the book title. */
function safeName(s: string, lang: AppLang): string {
  return s.replace(/[<>:"/\\|?*]|\p{Cc}/gu, ' ').replace(/\s+/g, ' ').trim().replace(/[. ]+$/, '').slice(0, 120) || noName(lang);
}

/** Basename of the uploaded file (`?name=`), stripped of directory paths. */
const uploadName = (req: Req, ext: string, lang: AppLang) => path.basename(String(req.query.get('name') ?? '').replace(/[\\/]/g, path.sep)).trim() || `${noName(lang)}.${ext}`;

/** Temp directory for a job: the uploaded book (deleted once read) and the PGN for the Library. */
const jobDir = (id: string) => path.join(os.tmpdir(), 'knightbase-book', id);

/**
 * Leftover temp job directories: empty after import, or holding a PDF from a server that shut down mid-read
 * (or with an open "Import pages" session). Skip recent ones, as another concurrent server may be using them.
 */
function removeStale(): void {
  const root = path.join(os.tmpdir(), 'knightbase-book');
  let dirs: string[] = [];
  try {
    dirs = fs.readdirSync(root);
  } catch {
    return; // folder does not exist yet
  }
  for (const d of dirs) {
    try {
      const dir = path.join(root, d);
      if (Date.now() - fs.statSync(dir).mtimeMs > 3600_000) fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      /* in use: clean up next time */
    }
  }
}

/**
 * Streams the book bytes from the window to `src` (inside `dir`), up to `MAX_PDF`, validating the header:
 * "%PDF-" within the first 1024 bytes, or "PK" 03 04 for EPUB (ZIP). Deletes `dir` on error.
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

export function registerBooks(r: Router, lib: Library, assistantConfig?: AssistantConfigStore): void {
  const jobs = new Map<string, Job>();
  const pub = (j: BookImport & { abort?: AbortController }): BookImport => {
    const { abort: _abort, ...rest } = j;
    return rest;
  };
  const emit = (j: BookImport) => r.broadcast('bookImport', pub(j));
  const newId = () => crypto.randomUUID().slice(0, 8);
  const options = (get: (k: string) => unknown): Options => {
    const rawTr = String(get('aiTranslate') ?? '').trim().toLowerCase();
    return {
      title: String(get('title') ?? '').trim(),
      author: String(get('author') ?? '').trim(),
      year: Number(get('year')) || undefined,
      shapes: get('shapes') === true || get('shapes') === '1',
      privateReader: get('privateReader') === true || get('privateReader') === '1',
      aiEnhance: get('aiEnhance') === true || get('aiEnhance') === '1',
      aiTranslate: isAppLang(rawTr) ? rawTr : '',
    };
  };
  removeStale();

  /** Background job. `temp`: the book is an uploaded copy and is deleted once read. */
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
        const read = { signal: j.abort.signal, onPage: progress('reading'), onOcr: progress('ocr'), onText, keepBoardPngs: Boolean(o.aiEnhance) };
        const usePrivate = !epub && o.privateReader && !o.aiEnhance && !o.aiTranslate;
        const privateBook = usePrivate ? await readPrivatePdf(src, read).finally(() => temp && fs.rmSync(src, { force: true })) : undefined;
        const book: EpubBook = privateBook
          ? { ...privateBook, boards: null }
          : await (epub ? readEpubBook(src, read) : readPdfBook(src, read)).finally(() => temp && fs.rmSync(src, { force: true }));
        j.status = 'parsing';
        const userTypedTitle = Boolean(o.title);
        const embeddedTitle = book.title && !/\.(?:pdf|epub)$/i.test(book.title.trim()) ? book.title.trim() : '';
        const initialTitle = o.title || embeddedTitle || sanitizeBookFilenameTitle(file);
        j.title = initialTitle;
        emit(j);
        // diagram images: refine recognition using text context, in two to three passes (fullBook preserves text chapters + BookOrder/BookChapter/BookKind)
        const options = { title: j.title, author: o.author || book.author, year: o.year ?? book.year, shapes: o.shapes };
        const parse = () => {
          if (!privateBook) return parseWithBoards(book.paragraphs, book.boards, { ...options, fullBook: true });
          const result = parsePrivateBook(privateBook.paragraphs, privateBook.boards, options);
          if (privateBook.warnings) result.warnings.push(...privateBook.warnings);
          // The two readers share PGN, but use different Game implementations.
          const parsed = parseGames(result.pgn);
          if (parsed.length !== result.games.length || parsed.some((row) => row.error))
            throw new Error('The private reader returned an invalid PGN.');
          return { ...result, games: parsed.map((row) => row.game) };
        };
        const res: ReturnType<typeof parseWithBoards> = parse();
        if (res.diagrams) Object.assign(res.stats, { diagrams: res.diagrams, verified: res.verified });
        if (book.ocrPages) res.stats.ocrPages = book.ocrPages;
        if (!res.games.length) {
          // scanned book (image-only pages with no text) or text without recognizable moves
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

        // Optional verified AI Book Enhancer + 0-token Ref DB split-game stitching & root Site/Date cleanup
        try {
          let pgnDirty = false;
          if ((o.aiEnhance || o.aiTranslate) && assistantConfig?.isReady()) {
            j.status = 'ai';
            j.aiStage = o.aiEnhance ? 'exercises' : 'translating';
            j.aiDone = 0;
            j.aiTotal = 1;
            emit(j);

            const aiStats = await enhanceBookWithAi(assistantConfig, {
              games: res.games,
              paragraphs: book.paragraphs,
              warnings: res.warnings,
              consumedIndices: res.consumedIndices,
              boardPngs: book.boardPngs,
              gamePages: res.gamePages,
              unlinkedEndnotes: res.unlinkedEndnotes,
              lib,
              extractTitle: o.aiEnhance && !userTypedTitle,
              enhance: o.aiEnhance,
              translateTo: o.aiTranslate,
              signal: j.abort.signal,
              onProgress: (p) => {
                j.status = 'ai';
                j.aiStage = p.stage;
                j.aiDone = p.done;
                j.aiTotal = p.total;
                emit(j);
              },
            });
            j.aiStats = aiStats;
            if (!userTypedTitle && aiStats.detectedTitle) {
              const oldTitleLow = j.title.trim().toLowerCase();
              j.title = aiStats.detectedTitle;
              for (const g of res.games) {
                if (!g.headers.Event || g.headers.Event === '?' || g.headers.Event.trim().toLowerCase() === oldTitleLow) {
                  g.headers.Event = aiStats.detectedTitle;
                }
              }
            }
            if (aiStats.aiSolvedExercises > 0) {
              res.stats.solved = res.games.filter((g) => (g.headers.Exercise || g.headers.BookKind === 'exercise') && g.root.children.length > 0).length;
              res.stats.aiSolvedExercises = aiStats.aiSolvedExercises;
            }
            if (aiStats.aiVisionDiagrams > 0) {
              res.stats.aiVisionDiagrams = aiStats.aiVisionDiagrams;
              if (res.stats.diagrams) {
                res.stats.verified = Math.min(res.stats.diagrams, (res.stats.verified ?? 0) + aiStats.aiVisionDiagrams);
              }
              res.stats.solved = res.games.filter((g) => (g.headers.Exercise || g.headers.BookKind === 'exercise') && g.root.children.length > 0).length;
            }
            if (aiStats.aiRepairedMoves > 0) {
              res.stats.moves += aiStats.aiRepairedMoves;
              res.stats.unplaced = Math.max(0, res.stats.unplaced - aiStats.aiRepairedMoves);
              res.stats.aiRepairedMoves = aiStats.aiRepairedMoves;
            }
            if (aiStats.mergedParts > 0) {
              res.stats.mergedParts = (res.stats.mergedParts ?? 0) + aiStats.mergedParts;
              res.stats.games = res.games.length;
            }
            if (aiStats.aiTranslatedComments > 0) {
              res.stats.aiTranslatedComments = aiStats.aiTranslatedComments;
            }
            pgnDirty = true;
          } else {
            // Even without AI enabled: run 0-token Site/Date root extraction & Layer 2 local Reference DB stitching
            for (const g of res.games) {
              if (extractMetadataFromRootComment(g).updated) pgnDirty = true;
            }
            const refMerged = stitchSplitGamesWithRefDb(res.games, lib);
            if (refMerged > 0) {
              res.stats.mergedParts = (res.stats.mergedParts ?? 0) + refMerged;
              res.stats.games = res.games.length;
              pgnDirty = true;
            }
          }
          if (pgnDirty) {
            res.pgn = res.games.map((g) => writeGame(g)).join('\n\n') + '\n';
          }
        } finally {
          // Always free temporary cropped board PNGs immediately after import finishes (0 lingering RAM)
          book.boardPngs?.clear();
        }
        if (j.abort.signal.aborted) throw new Error('cancelled');
        res.stats.splitParts = findSplitGamePairs(res.games).length;
        res.stats.trappedMoves = countTrappedMoves(res.games);
        // last: until here the parser's own words are recognized in Greek
        if (lib.settings.language !== 'el') {
          translateBookWords(res.games, lib.settings.language);
          res.pgn = res.games.map((g) => writeGame(g)).join('\n\n') + '\n';
        }
        j.stats = res.stats;
        j.warnings = res.warnings.slice(0, 300);
        j.verdict = bookVerdict(res.stats, book.pages, res.warnings, scan);
        // the database takes the filename: PGN named after the book inside the job directory
        const dir = jobDir(j.id);
        fs.mkdirSync(dir, { recursive: true });
        const pgn = path.join(dir, `${safeName(j.title, lib.settings.language)}.pgn`);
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

  // ?name=&title=&author=&year=&shapes=0|1, body: PDF or EPUB bytes (Content-Type: application/pdf or application/epub+zip)
  r.post(
    '/api/book/upload',
    async (req) => {
      // only application/pdf or application/epub+zip: a cross-origin request with text/plain is rejected (would require
      // CORS preflight)
      const type = String(req.raw.headers['content-type'] ?? '');
      const epub = /^application\/epub\+zip\b/i.test(type);
      if (!epub && !/^application\/pdf\b/i.test(type)) throw new HttpError(415, 'Χρειάζεται αρχείο PDF ή EPUB');
      const name = uploadName(req, epub ? 'epub' : 'pdf', lib.settings.language);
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
    if ([...jobs.values()].some((j) => j.file.toLowerCase() === file.toLowerCase() && ['reading', 'ocr', 'parsing', 'ai', 'importing'].includes(j.status))) {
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

  // "Import pages" from the PDF viewer: the PDF is uploaded once (session) and only the requested pages are
  // read for the board (not a new database); progress via `bookPages`, not Library's `bookImport`
  const sessions = new Map<string, PdfSession>();
  const closeSession = (s: PdfSession) => {
    s.abort?.abort();
    sessions.delete(s.sid);
    try {
      fs.rmSync(s.dir, { recursive: true, force: true });
    } catch {
      /* in use: `removeStale` will clean it up on next startup */
    }
  };
  const session = (sid: string): PdfSession => {
    const s = sessions.get(sid);
    if (!s) throw new HttpError(404, 'Η συνεδρία του PDF έκλεισε');
    s.last = Date.now();
    try {
      // keep directory fresh so `removeStale` from another starting server won't delete it
      fs.utimesSync(s.dir, new Date(), new Date());
    } catch {
      /* ignore */
    }
    return s;
  };
  // idle sessions (e.g., window closed without notifying): expire after one hour
  setInterval(() => {
    for (const s of sessions.values()) if (!s.abort && Date.now() - s.last > SESSION_IDLE) closeSession(s);
  }, 600_000).unref();

  // ?name=, body: PDF bytes (Content-Type: application/pdf)
  r.post(
    '/api/book/pdf-session',
    async (req) => {
      if (!/^application\/pdf\b/i.test(String(req.raw.headers['content-type'] ?? ''))) throw new HttpError(415, 'Χρειάζεται αρχείο PDF');
      const sid = crypto.randomUUID();
      const dir = jobDir(`pdf-${sid}`);
      await receive(req, dir, path.join(dir, 'book.pdf'), false);
      sessions.set(sid, { sid, dir, name: uploadName(req, 'pdf', lib.settings.language), last: Date.now() });
      return { sid };
    },
    { stream: true },
  );

  // body: { from, to, movesOnly? } (1-based PDF page numbers; `movesOnly`: strip comments)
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
        signal: abort.signal,
        onPage,
        onOcr: (done, total) => emit('ocr', done, total),
        onText: (t) => (scan = t),
      });
      if (abort.signal.aborted) return { cancelled: true, games: [] };
      emit('parsing', n, n);
      const title = book.title || path.basename(s.name, path.extname(s.name));
      let res = parseWithBoards(book.paragraphs, book.boards, { title, author: book.author, shapes: false });
      if (res.diagrams) Object.assign(res.stats, { diagrams: res.diagrams, verified: res.verified });
      if (book.ocrPages) res.stats.ocrPages = book.ocrPages;
      let games = pageGames(res.games, title, movesOnly, lib.settings.language);
      // pages actually read ("To" may exceed the end of the PDF)
      const read = Math.max(0, Math.min(to, book.pages) - from + 1);
      let verdict = games.length ? bookVerdict(res.stats, read, res.warnings, scan) : undefined;
      // no moves on pass 1 (e.g., diagram-image example or puzzle pages): run pass 2 with
      // `pictures: true` (so normal games from move 1 with inline diagrams don't split on pass 1).
      // If pass 2 yields games with moves, keep those; otherwise keep the diagram positions.
      if (!games.some((g) => g.moves > 0)) {
        let positions = diagramPositions(book.paragraphs, title);
        if (!positions.length && !book.ocrPages) {
          const again = await readPdfBook(pdf, { range: [from, to], signal: abort.signal, onPage, pictures: true });
          if (abort.signal.aborted) return { cancelled: true, games: [] };
          const againRes = parseWithBoards(again.paragraphs, again.boards, { title, author: book.author, shapes: false });
          if (againRes.diagrams) Object.assign(againRes.stats, { diagrams: againRes.diagrams, verified: againRes.verified });
          const againGames = pageGames(againRes.games, title, movesOnly, lib.settings.language);
          if (againGames.some((g) => g.moves > 0)) {
            res = againRes;
            games = againGames;
            verdict = bookVerdict(res.stats, read, res.warnings, scan);
          } else {
            positions = diagramPositions(again.paragraphs, title);
            if (positions.length) games = positions;
          }
        } else if (positions.length) {
          games = positions;
        }
      }
      return { games, pages: read, stats: res.stats, verdict };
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

  // also called with `keepalive` on window close: an already-closed session is not an error
  r.post('/api/book/pdf-session/:sid/close', (req) => {
    const s = sessions.get(req.params.sid);
    if (s) closeSession(s);
    return { ok: true };
  });

  // Convert DRM-free EPUB to a paginated digital PDF with disk cache, for viewing in the same PdfPanel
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

  // "Snip" from the PDF viewer: user-cropped regions (in order, across consecutive pages)
  // are read from PDF text (digital: `readPdfClips`) or as scanned pages (`snip.ts`), and their
  // games are sent to the board. Progress via `bookSnip`.
  // body (JSON): { id, name, snips: [{ png: base64, page, dpi, box? }], startFen?, sid?, movesOnly? }; up to 8 × 8 MB,
  // up to 32 MB total (in base64 ~43 MB: below `readBody`'s 64 MB limit). `sid`: the PDF session from "Import
  // pages"; `box`: page fractions, 0-1 from top-left; `movesOnly`: strip comments.
  const snipping = new Map<string, AbortController>();
  // "Header" on a scanned page: the snip (PNG, base64) becomes lines of text with OCR (headerOcr.ts)
  r.post('/api/book/header-ocr', async (req) => {
    const b64 = typeof req.body?.png === 'string' ? req.body.png : '';
    if (!b64) throw new HttpError(400, 'Λείπει η εικόνα');
    if (Math.floor((b64.length * 3) / 4) > MAX_SNIP_IMAGE) throw new HttpError(413, `Η εικόνα είναι πολύ μεγάλη (το όριο είναι ${MAX_SNIP_IMAGE / 1024 / 1024} MB)`);
    const img = decodePng(Buffer.from(b64, 'base64'));
    if (!img) throw new HttpError(400, 'Η εικόνα δεν διαβάζεται');
    try {
      return await headerOcr(img);
    } catch (e) {
      throw new HttpError(400, (e as Error).message);
    }
  });

  r.post('/api/book/snip-import', async (req) => {
    const id = String(req.body?.id ?? '');
    if (!/^[\w-]{1,64}$/.test(id)) throw new HttpError(400, 'Λείπει η ταυτότητα της εισαγωγής');
    const list: unknown = req.body?.snips;
    if (!Array.isArray(list) || !list.length) throw new HttpError(400, 'Δεν υπάρχουν αποκόμματα');
    if (list.length > MAX_SNIPS) throw new HttpError(400, `Ως ${MAX_SNIPS} αποκόμματα κάθε φορά`);
    const b64 = list.map((s: { png?: unknown }) => (typeof s?.png === 'string' ? s.png : ''));
    // (sizes checked from base64, all before decoding)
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
    // digital PDF: its copy from "Import pages" (`sid`) and the bounding boxes of all snips
    const pdfSession = typeof req.body?.sid === 'string' ? sessions.get(req.body.sid) : undefined;
    // (session expired after 1h idle or restart: the window re-uploads the PDF)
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
    const gamesOf = (book: PdfBook) => {
      const parsed = resolveStartParse(book.paragraphs, book.boards, { title, author: '', shapes: false, startFen, startMode });
      // (before "Moves only", which strips comments)
      return { games: pageGames(parsed.res.games, title, movesOnly, lib.settings.language), ...parsed.score, usedBoard: parsed.usedBoard };
    };
    try {
      // first try the PDF's own text inside the boxes (instant, preserving PDF figurines and bold); fall back to
      // their images (image reader or OCR) when there is no valid text, no moves were found, or
      // moves stopped early with the rest left in comments (unreadable piece glyphs, too little text
      // to learn the font): in that case, keep the read with the most moves
      let book: PdfBook | null = null;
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
        // (second pass after text moves: if the image is unreadable, keep those)
        const image = await readPdfBook(pdf, { signal: abort.signal, onPage: (p, n) => emit('reading', p, n), onOcr: (done, n) => emit('ocr', done, n) }).catch((e: unknown) => {
          if (textMoves) return null;
          throw e;
        });
        if (abort.signal.aborted) return { cancelled: true, games: [] };
        const again = image && gamesOf(image);
        if (image && again && (!textMoves || again.plies > read.plies)) {
          book = image;
          read = again;
        }
      }
      emit('parsing', snips.length, snips.length);
      let games = read.games;
      // no moves (e.g. a snip with a single diagram): its diagram positions (not the standalone board position)
      if (book && !games.some((g) => g.moves > 0)) {
        const positions = diagramPositions(book.paragraphs, title);
        games = positions.length ? positions : read.usedBoard ? [] : games;
      }
      return { games, usedBoard: read.usedBoard };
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

  // body: page image as PNG (from PDF view); ?single=1: single diagram region cropped by the user
  r.post(
    '/api/book/page-diagrams',
    async (req) => {
      // image/png only: a cross-origin request with text/plain is rejected (would otherwise require a CORS check)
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

  // "Go on reading": a book that was open before, by name and size, if it is still in the folders of the user
  r.post('/api/book/find', (req) => {
    const hit = scanLocalBookFiles(lib).find((f) => f.name === req.body?.name && f.size === req.body?.size);
    return { url: hit ? `/api/book/local-file/${registerLocalBookToken(hit)}` : null };
  });

  r.get('/api/book/local-file/:token', (req) => {
    const entry = resolveLocalBookToken(req.params.token);
    if (!entry) throw new HttpError(404, 'Δεν βρέθηκε');
    const contentType = entry.ext === '.epub' ? 'application/epub+zip' : 'application/pdf';
    req.res.writeHead(200, {
      'Content-Type': contentType,
      'Cache-Control': 'no-store',
    });
    fs.createReadStream(entry.path).pipe(req.res);
    return HANDLED;
  });

  r.get('/api/pdfjs/:dir/:file', (req) => {
    const { dir, file } = req.params;
    const type = PDFJS_TYPES[path.extname(file).toLowerCase()];
    // plain filename only (no "..", "/", "\\", or encoded variants: params arrive already decoded)
    if (!PDFJS_DIRS.has(dir) || !type || !/^[\w-][\w.-]*$/.test(file)) throw new HttpError(404, 'Δεν βρέθηκε');
    const base = path.join(pdfjsDir(), dir);
    const full = path.join(base, file);
    if (path.dirname(full) !== base || !fs.existsSync(full) || !fs.statSync(full).isFile()) throw new HttpError(404, 'Δεν βρέθηκε');
    req.res.writeHead(200, { 'Content-Type': type, 'Cache-Control': 'public, max-age=86400' });
    fs.createReadStream(full).pipe(req.res);
    return HANDLED;
  });
}
