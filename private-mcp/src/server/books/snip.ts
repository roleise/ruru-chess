/**
 * «Απόκομμα» της προβολής PDF (PdfPanel → POST /api/book/snip-import): οι περιοχές που έκοψε ο χρήστης, μία ή
 * περισσότερες και σε διαδοχικές σελίδες, διαβάζονται σαν σελίδες ενός σκαναρισμένου βιβλίου. Κάθε απόκομμα γίνεται μία
 * σελίδα ενός μικρού προσωρινού PDF που έχει μόνο την εικόνα του, και το `readPdfBook` το διαβάζει όπως κάθε
 * σκαναρισμένη σελίδα (αναγνώστης εικόνας ή OCR των Windows, σύμβολα κομματιών, διαγράμματα μέσα στο απόκομμα, παρτίδα
 * που συνεχίζει στο επόμενο απόκομμα), χωρίς καμία αλλαγή στην ανάγνωση των βιβλίων.
 */
import zlib from 'node:zlib';
import type { BookOptions, BookParagraph, BookResult } from '../../core/bookparse.ts';
import { moveTokens } from '../../core/bookquality.ts';
import { START_FEN } from '../../core/chess.ts';
import type { Game, GameNode } from '../../core/game.ts';
import { validPlacement } from './diagrams.ts';
import { parseWithBoards, type BookBoards } from './pieces.ts';
import type { Gray } from './vision.ts';

/** Η ανάλυση ενός αποκόμματος (pixel ανά ίντσα) για το μέγεθος της σελίδας του στο PDF: μέσα σε λογικά όρια. */
export const snipDpi = (dpi: unknown): number => Math.min(400, Math.max(100, Number(dpi) || 200));

/**
 * Τα αποκόμματα σε PDF, ένα ανά σελίδα με τη σειρά τους: η γκρι εικόνα σε όλη τη σελίδα (FlateDecode), με μέγεθος
 * σελίδας σε pt από την ανάλυσή της (`dpi`).
 */
export function snipPdf(snips: Array<{ img: Gray; dpi: number }>): Buffer {
  const objs: Array<Array<string | Buffer>> = [
    ['<< /Type /Catalog /Pages 2 0 R >>'],
    [`<< /Type /Pages /Kids [${snips.map((_, i) => `${3 + i * 3} 0 R`).join(' ')}] /Count ${snips.length} >>`],
  ];
  snips.forEach(({ img, dpi }, i) => {
    const o = 3 + i * 3;
    const w = ((img.w * 72) / dpi).toFixed(2);
    const h = ((img.h * 72) / dpi).toFixed(2);
    const ops = `q ${w} 0 0 ${h} 0 0 cm /Im0 Do Q`;
    const data = zlib.deflateSync(img.px);
    objs.push(
      [`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${w} ${h}] /Resources << /XObject << /Im0 ${o + 2} 0 R >> >> /Contents ${o + 1} 0 R >>`],
      [`<< /Length ${ops.length} >>\nstream\n${ops}\nendstream`],
      [`<< /Type /XObject /Subtype /Image /Width ${img.w} /Height ${img.h} /ColorSpace /DeviceGray /BitsPerComponent 8 /Filter /FlateDecode /Length ${data.length} >>\nstream\n`, data, '\nendstream'],
    );
  });
  const chunks: Buffer[] = [];
  let size = 0;
  const put = (p: string | Buffer) => {
    const b = typeof p === 'string' ? Buffer.from(p, 'latin1') : p;
    chunks.push(b);
    size += b.length;
  };
  put('%PDF-1.4\n');
  const offsets = objs.map((parts, i) => {
    const at = size;
    put(`${i + 1} 0 obj\n`);
    parts.forEach(put);
    put('\nendobj\n');
    return at;
  });
  const xref = size;
  put(`xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offsets.map((n) => `${String(n).padStart(10, '0')} 00000 n \n`).join('')}`);
  put(`trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`);
  return Buffer.concat(chunks);
}

/**
 * «Από τη θέση της σκακιέρας»: πριν από τις παραγράφους των αποκομμάτων, ένα διάγραμμα με τη θέση του `startFen`, ώστε
 * οι κινήσεις τους να αναλύονται από αυτή. Χωρίς `id` (δεν είναι διάγραμμα-εικόνα: ο αναλυτής το εμπιστεύεται όπως τα
 * διαγράμματα των ψηφιακών βιβλίων), με τον παίκτη που παίζει από το FEN και το ίδιο το FEN (`fen`: τα ροκέ, το en
 * passant και ο αριθμός κίνησης της σκακιέρας, όταν το κείμενο δεν αριθμεί την πρώτη κίνηση).
 */
export function fromPosition(paragraphs: BookParagraph[], startFen: string): BookParagraph[] {
  const fen = startFen.trim().split(/\s+/).join(' ');
  const [placement, turn] = fen.split(' ');
  const start: BookParagraph = {
    page: paragraphs[0]?.page ?? 1,
    indent: 0,
    heading: false,
    caption: false,
    runs: [],
    text: '',
    diagram: { placement, turn: turn === 'b' ? 'b' : 'w', label: null, caption: '', fen },
  };
  return [start, ...paragraphs];
}

/**
 * Πόσο καλά διαβάστηκαν οι κινήσεις ενός αποκόμματος: οι ημικινήσεις των παρτίδων (και των βαριαντών τους) και οι λέξεις
 * με τετράγωνο που έμειναν στα σχόλια (κινήσεις που δεν μπήκαν στο δέντρο).
 */
export function snipScore(games: Game[]): { plies: number; stray: number } {
  let plies = 0;
  let stray = 0;
  const walk = (n: GameNode) => {
    stray += moveTokens(n.comment).squares + moveTokens(n.preComment).squares;
    for (const c of n.children) {
      plies++;
      walk(c);
    }
  };
  for (const g of games) walk(g.root);
  return { plies, stray };
}

/**
 * Η ανάγνωση σταμάτησε νωρίς: στα σχόλια έμειναν περισσότερες λέξεις-κινήσεις (τουλάχιστον 4) από τις κινήσεις του
 * δέντρου («1.e4 e5» και μετά όλη η συνέχεια σχόλιο, από σύμβολα κομματιών που δεν διαβάστηκαν).
 */
export const stoppedEarly = (s: { plies: number; stray: number }): boolean => s.stray >= 4 && s.stray > s.plies;

export type StartMode = 'auto' | 'board' | 'start';

const MOVE_TEXT_RE = /(?:^|[\s(.…])(?:[KQRBNΡΒΠΑΙ♔-♟\uF100-\uF1FF]?[a-h]?[1-8]?x?[a-h][1-8]|O-O|0-0)(?![a-z\d])/;
const FIRST_NUM_MOVE_RE = /(?:^|[\s(])(\d+)(\.{1,3})\s*(?:[KQRBNΡΒΠΑΙ♔-♟\uF100-\uF1FF]?[a-h]?[1-8]?x?[a-h][1-8]|O-O|0-0)(?![a-z\d])/;

/** Το `fen` είναι η αρχική θέση (ίδια τοποθέτηση κομματιών και παίκτης που παίζει). */
export function isStartFen(fen: string): boolean {
  const parts = fen.trim().split(/\s+/);
  const sp = START_FEN.split(' ');
  return parts[0] === sp[0] && (parts[1] || 'w') === sp[1];
}

function hasLeadingDiagram(paragraphs: BookParagraph[]): boolean {
  for (const p of paragraphs) {
    if (p.diagram && validPlacement(p.diagram.placement)) return true;
    if (p.text && MOVE_TEXT_RE.test(p.text)) return false;
  }
  return false;
}

function startsCleanlyFromOne(paragraphs: BookParagraph[], games: Game[], plies: number): boolean {
  if (plies <= 0 || !games.length) return false;
  const g0 = games[0];
  if (g0.startFen && !isStartFen(g0.startFen)) return false;
  const m = FIRST_NUM_MOVE_RE.exec(paragraphs.map((p) => p.text).join(' '));
  return Boolean(m && m[1] === '1' && m[2] === '.');
}

const cloneParagraphs = (ps: BookParagraph[]): BookParagraph[] => ps.map((p) => (p.diagram ? { ...p, diagram: { ...p.diagram } } : p));
const cloneBoards = (r: BookBoards | null): BookBoards | null => (r ? { ...r, clusters: r.clusters.map((c) => ({ ...c })) } : null);

export interface StartParseResult {
  res: BookResult & { diagrams: number; verified: number };
  score: { plies: number; stray: number };
  usedBoard: boolean;
}

/**
 * Έξυπνη επιλογή αρχικής θέσης στο Snip (`startMode`: `'auto'` [προεπιλογή] | `'board'` | `'start'`).
 * - `'start'` ή κενό/αρχικό `startFen`: κανονικό parse (`usedBoard: false`).
 * - `'board'`: αναγκαστικά `fromPosition(paragraphs, startFen)` (`usedBoard: true`).
 * - `'auto'`: αν τα αποκόμματα έχουν δικό τους διάγραμμα πριν τις κινήσεις ή ξεκινούν καθαρά από `1.` στο `START_FEN`,
 *   κρατά το κανονικό parse· αλλιώς δοκιμάζει και από `startFen` και το επιλέγει όταν τοποθετεί καθαρά περισσότερες
 *   νόμιμες κινήσεις (`>= 1`).
 */
export function resolveStartParse(
  paragraphs: BookParagraph[],
  boards: BookBoards | null,
  opts: BookOptions & { startFen?: string; startMode?: StartMode },
): StartParseResult {
  const { startFen: rawFen, startMode = 'auto', ...bookOpts } = opts;
  const fen = rawFen?.trim() ?? '';
  if (startMode === 'start' || !fen || isStartFen(fen)) {
    const res = parseWithBoards(paragraphs, boards, bookOpts);
    return { res, score: snipScore(res.games), usedBoard: false };
  }
  if (startMode === 'board') {
    const res = parseWithBoards(fromPosition(paragraphs, fen), boards, bookOpts);
    return { res, score: snipScore(res.games), usedBoard: true };
  }
  const baseP = cloneParagraphs(paragraphs);
  const base = parseWithBoards(baseP, cloneBoards(boards), bookOpts);
  const baseScore = snipScore(base.games);
  const sync = (src: BookParagraph[]) => {
    for (let i = 0; i < paragraphs.length; i++) {
      if (paragraphs[i].diagram && src[i]?.diagram) paragraphs[i].diagram!.placement = src[i].diagram!.placement;
    }
  };
  if (baseScore.plies > 0 && (hasLeadingDiagram(baseP) || startsCleanlyFromOne(baseP, base.games, baseScore.plies))) {
    sync(baseP);
    return { res: base, score: baseScore, usedBoard: false };
  }
  const boardP = cloneParagraphs(paragraphs);
  const fromBoard = parseWithBoards(fromPosition(boardP, fen), cloneBoards(boards), bookOpts);
  const boardScore = snipScore(fromBoard.games);
  if (boardScore.plies > 0 && (baseScore.plies === 0 || boardScore.plies > baseScore.plies)) {
    sync(boardP);
    return { res: fromBoard, score: boardScore, usedBoard: true };
  }
  sync(baseP);
  return { res: base, score: baseScore, usedBoard: false };
}
