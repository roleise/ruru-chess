/**
 * Chess book to PGN games: book paragraphs (from PDF or text) become games, one per
 * chapter section, with the main line, variations and subvariations, comments, evaluation symbols, and,
 * parsed from comments, arrows for plans (e.g. "0-0, a4 and Rc1") and circles for weaknesses and key squares.
 *
 * Move placement: the move number ("13...h6") gives the ply; the move attaches to the first node
 * at that ply where it is legal, searching in order: active line, main line,
 * whole tree (most recent first). Main-line moves (bold in the book) always go on the
 * main line. Unnumbered moves count only if they continue a move sequence; otherwise they are prose
 * references (plans). Brackets [ ] and parenthesized moves become subvariations.
 *
 * Bare move-number format (auto-detected from the book: "10 h4", "10 ... Nh4"): one
 * game per chapter ("Chapter One"), sections ("1.41 6 Be2") and "(a)" labels become variations inside it,
 * large main-line moves and subheadings ("Others:") are not treated as headers.
 */
import { BLACK, F_CAPTURE, F_NULL, NULL_MOVE, Position, START_FEN, parseSquare } from './chess.ts';
import { DESC_SRC, descriptiveMove, longMove, squeezeDescriptive } from './descriptive.ts';
import { Game, GameNode, type Shape } from './game.ts';
import { writeGame } from './pgn.ts';

export interface BookRun {
  text: string;
  /** styled with the main-line font (usually bold) */
  main: boolean;
  /** chapter main line when the book also uses a secondary font for sections; always also main */
  top?: boolean;
}

/** Book diagram: the position and its surrounding text. */
export interface BookDiagram {
  /** piece placement (first FEN field), from White's perspective */
  placement: string;
  /** side to move, when indicated by the diagram */
  turn: 'w' | 'b' | null;
  /** exercise number next to the diagram */
  label: string | null;
  /** header above the diagram (e.g. "Capablanca - Mieses, Bad Kissingen 1928") */
  caption: string;
  /** page coordinates (left, top), for reading order */
  x?: number;
  y?: number;
  /** image diagram: its index in the book (position came from image recognition, so it may contain errors) */
  id?: number;
  /**
   * exact position when known (the Snip board): castling, en passant, and move number from here if the
   * side to move matches; the text's move number takes precedence
   */
  fen?: string;
}
export interface BookParagraph {
  page: number;
  indent: number;
  heading: boolean;
  caption: boolean;
  runs: BookRun[];
  text: string;
  diagram?: BookDiagram;
  /** centered line on the page (section title, quote): ends a solution */
  centered?: boolean;
  /** start offset of each book line after the first (indices in `text`) */
  lineStarts?: number[];
}

export interface BookOptions {
  title: string;
  author: string;
  year?: number;
  /** sparse arrows and circles from comments (explicit plans, routes, and weak squares only); default: off */
  shapes?: boolean;
  /**
   * Image diagrams (with `id`): what the text says about their position, for correcting recognition.
   */
  probe?: (id: number, e: DiagramEvidence) => void;
  /** image diagrams confirmed by the text: only these start a fragment or game from their position */
  trusted?: (id: number) => boolean;
  /** image diagrams whose position came from the diagram classifier (`diagramnet.ts`): start a fragment like digital diagrams */
  fixed?: (id: number) => boolean;
  /** minimum count of dotless moves ("1 d4") to enable bareNumbering (default 20; 3 for snips) */
  bareMin?: number;
  /** preserve full book structure including text-only chapters (Preface, Intro, Theory, Conclusions) with BookOrder/BookChapter/BookKind headers */
  fullBook?: boolean;
}

/** Text move following a diagram (for validating its position). */
export interface ProbeMove {
  san: string;
  num: number | null;
  black: boolean;
}

/** What the text reveals about an image diagram. */
export interface DiagramEvidence {
  /** game positions at that point (first FEN field): active line and main line */
  positions?: string[];
  /** leading moves that follow (exercise solution or fragment from the diagram) */
  moves?: ProbeMove[];
  turn?: 'w' | 'b' | null;
}

export interface BookStats {
  games: number;
  moves: number;
  variations: number;
  comments: number;
  nags: number;
  arrows: number;
  circles: number;
  /** numbered moves that fit nowhere (kept as plain text) */
  unplaced: number;
  /** exercises (numbered diagrams) and how many have move solutions */
  exercises?: number;
  solved?: number;
  /** image diagrams converted to positions, and how many of them were confirmed by the text */
  diagrams?: number;
  verified?: number;
  /** pages read with OCR */
  ocrPages?: number;
  /** moveless text chapters/sections preserved when `fullBook` is enabled */
  textSections?: number;
  /** AI Book Enhancer optional counters */
  aiSolvedExercises?: number;
  aiVisionDiagrams?: number;
  aiRepairedMoves?: number;
  aiTranslatedComments?: number;
  mergedParts?: number;
  /** remaining genuine split annotated-game parts (used by honest Book Fidelity score) */
  splitParts?: number;
  /** numbered moves trapped in chains (>= 2) inside comments/preComments */
  trappedMoves?: number;
}

export interface BookWarning {
  page: number;
  text: string;
}

export interface UnlinkedEndnote {
  noteNum: number;
  page: number;
  text: string;
  /** indices into `BookResult.games` belonging to the same chapter */
  chapterGameIndices: number[];
}

export interface BookResult {
  games: Game[];
  stats: BookStats;
  warnings: BookWarning[];
  pgn: string;
  /** paragraph indices already consumed by exercise-solution matching (used by optional AI matcher) */
  consumedIndices?: Set<number>;
  /** internal page span per parsed Game (used by full-range AI Bridge; never emitted as PGN headers) */
  gamePages?: WeakMap<Game, { startPage: number; endPage: number }>;
  /** chapter endnotes that remained ambiguous after deterministic offline linking (optional AI fallback) */
  unlinkedEndnotes?: UnlinkedEndnote[];
}

// ---------------------------------------------------------------------------
// text into tokens

/** Piece figurine symbols mapped to letters. */
const FIGURINES: Record<string, string> = { '♔': 'K', '♚': 'K', '♕': 'Q', '♛': 'Q', '♖': 'R', '♜': 'R', '♗': 'B', '♝': 'B', '♘': 'N', '♞': 'N', '♙': '', '♟': '' };
/** FigurineCB font symbols: "¤f6†" = Nf6+. */
const FIGURINES_CB: Record<string, string> = { '¢': 'K', '£': 'Q', '¤': 'N', '¥': 'B', '¦': 'R', '§': '' };

/** Number of squares where two positions differ (the first FEN field). */
function squaresApart(a: string, b: string): number {
  const expand = (pl: string) => pl.replace(/\d/g, (n) => '.'.repeat(Number(n))).replace(/\//g, '');
  const x = expand(a);
  const y = expand(b);
  let k = 0;
  for (let i = 0; i < 64; i++) if (x[i] !== y[i]) k++;
  return k;
}

/** FEN from a diagram position; castling rights enabled when king and rook are on their starting squares. */
export function diagramFen(placement: string, turn: 'w' | 'b', fullmove = 1): string {
  const rows = placement.split('/').map((r) => r.replace(/\d/g, (d) => '1'.repeat(Number(d))));
  const at = (sq: string) => rows[8 - Number(sq[1])]?.[sq.charCodeAt(0) - 97];
  let c = '';
  if (at('e1') === 'K') c += (at('h1') === 'R' ? 'K' : '') + (at('a1') === 'R' ? 'Q' : '');
  if (at('e8') === 'k') c += (at('h8') === 'r' ? 'k' : '') + (at('a8') === 'r' ? 'q' : '');
  return `${placement} ${turn} ${c || '-'} - 0 ${Math.max(1, fullmove)}`;
}

/**
 * Fallback FEN with an en passant square for the first move of a diagram (which does not show the previous move):
 * only when normal `sanIn` fails, the target square (3rd/6th rank) is empty, an enemy pawn is on
 * the 4th/5th rank of the same file, the square behind it (2nd/7th rank) is empty (valid double push), and the move is legal.
 */
function epDiagramFen(placement: string, turn: 'w' | 'b', fullmove: number, san: string): string | null {
  const m = /^([a-h])x([a-h])([36])[+#†‡!?]*$/.exec(san);
  if (!m || !adjacentFiles(m[1], m[2])) return null;
  const rank = Number(m[3]);
  if ((turn === 'w' && rank !== 6) || (turn === 'b' && rank !== 3)) return null;
  const rows = placement.split('/').map((r) => r.replace(/\d/g, (d) => '1'.repeat(Number(d))));
  if (rows.length !== 8) return null;
  const at = (file: string, r: number) => rows[8 - r]?.[file.charCodeAt(0) - 97];
  const [fromFile, toFile] = [m[1], m[2]];
  const pawnRank = turn === 'w' ? 5 : 4;
  const startRank = turn === 'w' ? 7 : 2;
  if (at(toFile, rank) !== '1') return null;
  if (at(toFile, pawnRank) !== (turn === 'w' ? 'p' : 'P')) return null;
  if (at(toFile, startRank) !== '1') return null;
  if (at(fromFile, pawnRank) !== (turn === 'w' ? 'P' : 'p')) return null;
  const base = diagramFen(placement, turn, fullmove);
  const parts = base.split(' ');
  parts[3] = `${toFile}${rank}`;
  const epFen = parts.join(' ');
  try {
    return sanIn(Position.fromFen(epFen), san) !== 0 ? epFen : null;
  } catch {
    return null;
  }
}

/**
 * Piece symbols that the PDF does not map to letters (figurine fonts without valid ToUnicode): they come out as
 * garbage text such as "liJ" (knight), "'ii'" (queen), "i.." (bishop), or "". Before a square,
 * each form becomes a private-use character; the piece is resolved via move legality
 * (`sanIn`), using the glyph form as a hint when two pieces can reach the square.
 */
const GLYPH_RE = /(^|[\s([.…,;])([iIlLtJD:.'’*r1�@%>W]{1,5})(?=[a-h]?[1-8]?x?[a-h][1-8])/g;
/** a garbage glyph always contains a letter or symbol (not just dots, apostrophes, or digits: "1.e4", "'e4'") */
const GLYPH_MARK_RE = /[iIlLtJDrW�:*@%>]/;
const PUA_RE = /[\uE100-\uF8FF]/;
/**
 * \u03A3\u03CD\u03BC\u03B2\u03BF\u03BB\u03B1 \u03BA\u03BF\u03BC\u03BC\u03B1\u03C4\u03B9\u03CE\u03BD \u03B1\u03C0\u03CC \u03C4\u03BF\u03BD \u03B1\u03BD\u03B1\u03B3\u03BD\u03CE\u03C3\u03C4\u03B7 \u03B5\u03B9\u03BA\u03CC\u03BD\u03B1\u03C2 (`server/books/figurines.ts`): \u03AD\u03BD\u03B1\u03C2 \u03C7\u03B1\u03C1\u03B1\u03BA\u03C4\u03AE\u03C1\u03B1\u03C2 U+E000\u2013U+E0FF \u03B1\u03BD\u03AC \u03BF\u03BC\u03AC\u03B4\u03B1
 * \u03C3\u03C7\u03AE\u03BC\u03B1\u03C4\u03BF\u03C2 \u03C4\u03BF\u03C5 \u03B2\u03B9\u03B2\u03BB\u03AF\u03BF\u03C5 (U+E0FF: \u03C3\u03CD\u03BC\u03B2\u03BF\u03BB\u03BF \u03C7\u03C9\u03C1\u03AF\u03C2 \u03BF\u03BC\u03AC\u03B4\u03B1). \u0395\u03AF\u03BD\u03B1\u03B9 \u00AB\u03C3\u03BA\u03BF\u03C5\u03C0\u03AF\u03B4\u03B9\u03B1\u00BB \u03BC\u03B5 \u03C3\u03C4\u03B1\u03B8\u03B5\u03C1\u03AE \u03BC\u03BF\u03C1\u03C6\u03AE: \u03C4\u03BF \u03BA\u03BF\u03BC\u03BC\u03AC\u03C4\u03B9 \u03BA\u03AC\u03B8\u03B5 \u03BF\u03BC\u03AC\u03B4\u03B1\u03C2 \u03C4\u03BF
 * \u03BC\u03B1\u03B8\u03B1\u03AF\u03BD\u03B5\u03B9 \u03C4\u03BF \u03B2\u03B9\u03B2\u03BB\u03AF\u03BF \u03B1\u03C0\u03CC \u03C4\u03B9\u03C2 \u03BA\u03B9\u03BD\u03AE\u03C3\u03B5\u03B9\u03C2 \u03CC\u03C0\u03BF\u03C5 \u03BC\u03CC\u03BD\u03BF \u03AD\u03BD\u03B1 \u03BA\u03BF\u03BC\u03BC\u03AC\u03C4\u03B9 \u03B5\u03AF\u03BD\u03B1\u03B9 \u03BD\u03CC\u03BC\u03B9\u03BC\u03BF.
 */
const IMG_FIG_RE = /[\uE000-\uE0FF]/g;
/**
 * Image-based piece symbols from digital books (EPUB, `server/books/epub.ts`): one U+F100-U+F1FF character per image.
 * Learned from moves just like garbage glyphs, but without the image-text (`imageText`) rules.
 */
export const DIGITAL_FIG_BASE = 0xf100;
const DIGITAL_FIG_RE = /[\uF100-\uF1FF]/g;
const PUA_RANK_RE = new RegExp(String.raw`(${PUA_RE.source}[a-h]?[1-8]?x?[a-h])[lI](?![a-z\d])`, 'g');
/** scanned books (OCR): the square rank digit was read as a letter in a move immediately after a move number */
const OCR_RANK_RE = /((?:^|\s)\d{1,3}\s?(?:…|\.)?\s?)([^\s\d]{0,6}?[a-h]?x?[a-h])([lIS])(?=[+#!?]*(?:\s|$|[,;:)]))/g;
const OCR_DIGIT: Record<string, string> = { l: '1', I: '1', S: '5', '?': '7' };
const glyphCode = new Map<string, string>();
const glyphText = new Map<string, string>();
const PIECES = ['N', 'B', 'R', 'Q', 'K'];
/** Book has OCR text (scanned PDF with a text layer): apply extra fixes (`ocrRepair`). Set by `parseBook`. */
let ocrText = false;
/**
 * OCR misread piece figurines as other letters (Windows OCR: ♗ = "A", ♕ = "V", ♘ = "Q"): every piece letter,
 * including K/Q/R/B/N, is treated as a garbage glyph learned across the book. Set by `parseBook` (`isLetterCipher`).
 */
let letterCipher = false;
/**
 * Text read from the page image with shape-clustered piece symbols (U+E000-U+E0FF characters): a symbol
 * may be missing completely ("19 e2" = 19.♕e2) and a shape cluster may contain more than one piece type.
 */
let imageText = false;
/**
 * Book writes pawn captures without "x" ("3.d4 cd4 4.♘d4", "13.cd5 ed5"). Set by `parseBook`
 * (`hasShortCaptures`); then "cd4" = cxd4.
 */
let shortCaptures = false;
/**
 * The book writes its moves in long algebraic notation ("1.d2–d4 d7–d5 2.♘g1–f3"). Set by `parseBook`
 * (`isLongNotation`); in other books a "♘h5–f6" inside the text is a plan (an arrow), not a move.
 */
let longNotation = false;
const SHORT_CAPTURE_RE = /(^|[\s(.…,;:[])([a-h])([a-h][1-8])(?![a-z\d])/g;
/** For counting `hasShortCaptures`: ranks 2-7 only (or `=` promotion), so `Rbc8→bc8` / `Rbc1→bc1` are never counted. */
const SHORT_CAPTURE_COUNT_RE = /(^|[\s(.…,;:[])([a-h])([a-h](?:[2-7]|[18]=[QRBN-]))(?![a-z\d])/g;
const adjacentFiles = (f: string, to: string): boolean => Math.abs(f.charCodeAt(0) - to.charCodeAt(0)) === 1;

/**
 * Pawn captures without "x": across a full book, at least 20 and 3x as many as those written with "x";
 * in excerpts of a few distinct pages (e.g. Snip / page import), a lower threshold with a strict `full` check.
 */
/** moves in short notation, to compare against in `isLongNotation` */
const SHORT_COUNT_RE = /(?:^|[\s(.…])(?:[KQRBN♔-♟]?[a-h]?[1-8]?x?[a-h][1-8]|O-O)(?![\w–—−-])/g;
/** Moves in long algebraic (`LONG_RE`) are at least two, and no fewer than the short ones. */
function isLongNotation(paragraphs: BookParagraph[]): boolean {
  let long = 0;
  let short = 0;
  for (const p of paragraphs) {
    const n = p.text.match(LONG_RE)?.length ?? 0;
    long += n;
    short += (n ? p.text.replace(LONG_RE, ' ') : p.text).match(SHORT_COUNT_RE)?.length ?? 0;
  }
  return long >= 2 && long >= short;
}

/** one word at the start of a line of moves in long algebraic: a number, a move ("3.♘b1–c3", "d2", "0–0"), symbols */
const LONG_WORD_RE = /^(?:\d{1,3}(?:\.{1,4}|…)|\.{1,4}|…)?(?:[^\s\d.…,;:()[\]¹²³⁴⁵⁶⁷⁸]{0,2}[a-h][1-8lI¹²³⁴⁵⁶⁷⁸](?:[-–—−x×:=←]?[a-h][1-8lI¹²³⁴⁵⁶⁷⁸](?:=?[QRBN]|(?<=[18])[^\s\d.…,;:!?！？+#()[\]=-])?\d{0,3})?|[0O][-–—−][0O](?:[-–—−][0O])?)?[+#†‡!?！？]*(?:(?<=[!?！？])\d{1,3})?$/;
const LONG_ONE_RE = /[a-h][1-8lI¹²³⁴⁵⁶⁷⁸][-–—−x×:=←][a-h][1-8lI¹²³⁴⁵⁶⁷⁸]/;

/**
 * The parts of a text that are moves in long algebraic: `LONG_WORD_RE` words in a row, with at least one move from
 * square to square. At the start of the paragraph, or after the end of a sentence when they start with a move
 * number: OCR joins the line of moves with the comment before or after it ("…in later tournaments.
 * 5.f3xe5 c6-d4", "32.c1-c2 By covering the second rank… 32.... g8-f7", and after a footnote: "…(Tarrasch).35
 * 8. e2–e3"). Not "Better was 15.f3-f4": that is a variation.
 */
function longSpans(text: string): Array<[number, number]> {
  const spans: Array<[number, number]> = [];
  const words = [...text.matchAll(/\S+/g)];
  for (let i = 0; i < words.length; ) {
    if (i > 0 && !(/[.!?"”»)]\d{0,3}$/.test(words[i - 1][0]) && /^\d{1,3}(?:\.|…)/.test(words[i][0]))) {
      i++;
      continue;
    }
    let j = i;
    let end = 0;
    let long = false;
    let castles = false;
    while (j < words.length) {
      const w = words[j++];
      // (a comma or full stop at the end of a move: the end of the line of moves)
      const whole = LONG_WORD_RE.test(w[0]);
      const word = whole ? w[0] : w[0].replace(/[,;.]$/, '');
      if (!word || !LONG_WORD_RE.test(word)) {
        j--;
        break;
      }
      if (LONG_ONE_RE.test(word)) long = true;
      if (/[0O][-–—−][0O]/.test(word)) castles = true;
      end = w.index + w[0].length;
      if (!whole) break;
    }
    // (and castling alone, when the paragraph is only moves: "10.... 0-0")
    if (castles && i === 0 && end === text.trimEnd().length) long = true;
    if (long) spans.push([words[i].index, end]);
    i = Math.max(j, i + 1);
  }
  return spans;
}

/**
 * A book in long algebraic without bold (OCR): the game's moves are in long algebraic and the comments in short
 * notation ("modern theory prefers 7...c5", "16...♘xg5"). The parts of each paragraph that are moves in long
 * algebraic (`longSpans`) become the main line (`main`), like the bold of other books; otherwise the comment's
 * "7...c5" took the place of the book's move. A route inside the text ("plan ♘f3–h4–f5") stays a comment. Also
 * when OCR found bold only on a few lines or words: when at least half of such paragraphs do not have all of
 * their moves in bold (in a digital book with bold, the paragraphs without bold are a few variations); then OCR
 * bold elsewhere does not count.
 * A heading with a numbered move, or one that starts with a lowercase letter, is a text line that OCR saw in larger
 * letters ("15.... d4xe2", "35.g3-h4! Black resigned.", "play. 23.xg7+ xg7 24.hxg7 is even worse…"): it becomes a
 * paragraph; otherwise it closed the game halfway.
 */
/**
 * A table of moves that OCR read column by column: first White's moves with their numbers, then Black's without
 * numbers ("26.. 27.b7xb8 28.b8-b7 29.c5-c6 30.e8xf7+ d8xa5 f8-d6 a5-b6 d6-b4 Black resigned."): the moves are put
 * back in order ("26...d8xa5 27.b7xb8 f8-d6 …"). Also without Black's start, with one Black move fewer or as many
 * ("26. d4xe5 27.f3–e3?! d5xe5" = "26.d4xe5 d5xe5 27.f3-e3?!"). The numbers must be consecutive and Black's moves
 * must follow right after, so that "1.d2-d4 2.c2-c4 and then e2-e3 f1-d3" stays as it is.
 */
function longColumns(text: string): string {
  const w = String.raw`[^\s\d.…]{0,2}[a-h][1-8][-–—−x×:][a-h][1-8][+#†‡!?]*`;
  const m = new RegExp(String.raw`(^|\s)(?:(\d{1,3})\s?(?:\.{2,4}|…)\s+)?((?:\d{1,3}\.\s?${w}\s+){2,})((?:${w}(?:\s+|$))+)`, 'u').exec(text);
  if (!m) return text;
  const whites = [...m[3].matchAll(new RegExp(String.raw`(\d{1,3})\.\s?(${w})`, 'gu'))];
  const blacks = m[4].trim().split(/\s+/);
  const first = Number(whites[0][1]);
  const lead = m[2] ? 1 : 0;
  if ((lead && Number(m[2]) !== first - 1) || whites.some((x, k) => Number(x[1]) !== first + k)) return text;
  if (blacks.length !== whites.length + lead && blacks.length !== whites.length + lead - 1) return text;
  const out = lead ? [`${m[2]}...${blacks[0]}`] : [];
  whites.forEach((x, k) => {
    out.push(`${x[1]}.${x[2]}`);
    if (blacks[k + lead]) out.push(blacks[k + lead]);
  });
  const rest = text.slice(m.index + m[0].length);
  return `${text.slice(0, m.index)}${m[1]}${out.join(' ')}${rest ? ` ${rest}` : ''}`;
}

function longMainRuns(paragraphs: BookParagraph[]): void {
  const all: Array<{ p: BookParagraph; spans: Array<[number, number]> }> = [];
  let marks = 0;
  let bold = 0;
  for (const p of paragraphs) {
    if (p.diagram) continue;
    if (!p.heading && p.runs.map((r) => r.text).join('') === p.text) {
      const text = longColumns(p.text);
      if (text !== p.text) Object.assign(p, { text, runs: [{ text, main: false }], lineStarts: undefined });
    }
    if (p.heading && (/\d{1,3}\s?(?:\.{1,4}|…)\s?\S{0,2}[a-h][1-8]/.test(p.text) || /^[\uE000-\uF8FF]?\p{Ll}/u.test(p.text.trimStart()))) p.heading = false;
    if (p.heading || p.runs.map((r) => r.text).join('') !== p.text) continue;
    const spans = longSpans(p.text);
    all.push({ p, spans });
    if (!spans.length) continue;
    // (all moves bold: as in digital books; only part of them bold, "1. d2-d4", is OCR)
    let at = 0;
    let whole = true;
    for (const r of p.runs) {
      if (!r.main && spans.some(([a, b]) => at < b && at + r.text.length > a)) whole = false;
      at += r.text.length;
    }
    if (whole) bold++;
    else marks++;
  }
  if (marks < bold) return;
  // (and OCR bold outside them goes too: "…would have been met by 7...c4!" is not the game's move)
  for (const { p, spans } of all) {
    const runs: BookRun[] = [];
    let at = 0;
    for (const [a, b] of spans) {
      if (a > at) runs.push({ text: p.text.slice(at, a), main: false });
      runs.push({ text: p.text.slice(a, b), main: true });
      at = b;
    }
    if (at < p.text.length) runs.push({ text: p.text.slice(at), main: false });
    p.runs = runs;
  }
}

function hasShortCaptures(paragraphs: BookParagraph[], image = false): boolean {
  let short = 0;
  let full = 0;
  for (const p of paragraphs) {
    const t = image ? imageRepair(p.text) : p.text;
    for (const m of t.matchAll(SHORT_CAPTURE_COUNT_RE)) if (adjacentFiles(m[2], m[3])) short++;
    full += t.match(/(?:^|[\s(.…,;:[])[a-h]x[a-h][1-8]/g)?.length ?? 0;
  }
  const pages = new Set(paragraphs.map((p) => p.page)).size;
  return (short >= 10 && short >= full) || (pages <= 10 && short >= 3 && short >= full) || (pages <= 3 && short >= 2 && full === 0);
}
/** image-extracted piece symbol not belonging to a shape cluster (matching `FIG_LONE` from the image reader) */
const IMG_LONE = '';
/** lone image symbols (with visual hint U+E0FA-U+E0FE or without U+E0FF): do not vote as a shared cluster */
const isImgLone = (g: string): boolean => g.length === 1 && g.charCodeAt(0) >= 0xe0fa && g.charCodeAt(0) <= 0xe0ff;
const IMG_SAN_SRC = String.raw`(?:(?:[-]|[KQRBN])?[a-h]?[1-8]?x?[a-h][1-8]|[0O]-[0O](?:-[0O])?)[+#†‡]{0,2}[!?]{0,2}`;
/** two moves concatenated without a space between them ("21.g5hg5", "24.h5♗f6", "1.e4c52.♘f3", and without a dot "1 e4e5") */
const IDEO_DOTS_RE = new RegExp(String.raw`(^|[\s(])(\d{1,3}) ?[㐀-鿿]{2,3} ?(?=${IMG_SAN_SRC})`, 'g');
const GLUED_RE = new RegExp(String.raw`((?:^|[\s(])\d{1,3}(?:\.\s?|\s)${IMG_SAN_SRC})(?=${IMG_SAN_SRC}(?:\d{1,3}\.|[\s,;:.()∞±∓=²³⩲⩱□→↑⇄⇆]|$))`, 'g');
/** bare capture (its piece symbol lost) stuck to the next move ("4.xc6dxc6", "25.xe6fxe626.") */
const BARE_GLUED_RE = new RegExp(String.raw`(^|[\s(.…])(x[a-h][1-8][+#†‡]{0,2}[!?]{0,2})(?=${IMG_SAN_SRC}(?:\d{1,3}\.|[\s,;:.)…]|$))`, 'g');

/**
 * Text from the page image (image reader): moves concatenated without spaces, and foreign-script characters
 * where the model did not recognize the symbol ("9.盒c4" = piece symbol, "d5!干" = ∓, "土" = ±).
 */
function imageRepair(s: string): string {
  // "15_ad8?", "19._.xe3+", "38._g8", "18_ f6": Black's "..." ellipsis merged into "_" at low resolution
  if (s.includes('_')) {
    s = s.replace(/(^|[\s(])(\d{1,3})[._]*_[._]*\s?(?=(?:[-KQRBN㐀-鿿]?[a-h]?[1-8]?x?[a-h][1-8S$]|[0O][-–][0O])(?![a-z\d]))/g, '$1$2...');
  }
  // "2.gS", "fxgS", "18.xdS", "29.eS!", "b$": "5" read as "S" (strictly with a move prefix, never in plain prose "aS"/"cS") or "$"
  if (/[S$]/.test(s)) {
    s = s
      .replace(/(\d{1,3}\.{1,3}\s?x?|[-KQRBN㐀-鿿][a-h1-8]?x?|[a-h]x|-)([a-h])S(?![a-zA-Z\d])/g, '$1$25')
      .replace(/(^|[\s(.…\--KQRBN㐀-鿿a-h1-8x])([a-h])\$(?![a-zA-Z\d])/g, '$1$25');
  }
  if (/[㐀-鿿！？]/.test(s)) {
    s = s
      // Black's ellipsis was read as ideographs between the move number and the move ("4 香香 ♘fd7", "50 串串串
      // ♔c5"): it stayed as text and a move from the comment got picked up in its place
      .replace(IDEO_DOTS_RE, '$1$2 … ')
      .replace(/！/g, '!')
      .replace(/？/g, '?')
      // double "symbol+ideograph" before a square ("1 盒xg1") -> single unknown piece symbol
      .replace(/(?:[-][㐀-鿿]|[㐀-鿿][-])(?=[a-h]?[1-8]?x?[a-h][1-8](?![a-z\d]))/g, IMG_LONE)
      .replace(/[㐀-鿿](?=[a-h]?[1-8]?x?[a-h][1-8](?![a-z\d]))/g, IMG_LONE)
      .replace(/([a-h][1-8]|[!?+#]|0-0)\s?([㐀-鿿])/g, (_m, pre: string, c: string) => pre + (/[土士王主]/.test(c) ? '±' : /[干年平千汗元午牛]/.test(c) ? '∓' : ''));
  }
  s = s
    // "22..♘xe4": one of the three dots in Black's move number was lost
    .replace(/(^|[\s(])(\d{1,3})\.\.(?=[a-hKQRBN-0O])/g, '$1$2...')
    // check "†" read as "t" at the end of a move ("41.♕xg5t", "31.♘xh6t!"): only at a word or annotation boundary
    .replace(/(^|[\s(.…])((?:[-]|[KQRBN])?[a-h]?[1-8]?x?[a-h][1-8](?:=[QRBN-])?)t(?=(?:\s|$|[!?,.;:)\]\u2026±∓+\-–—=∞²³⩲⩱□→↑⇄⇆]|(?:\d{1,3}\.)))/g, '$1$2+')
    // "23...♖f52 White is still better", "14.cd4? f57 15.e5": annotation symbol read as a digit attached to the
    // move (not the next move number: followed by a word, a dotted number, or bold text ends there)
    .replace(/((?:[-]|[KQRBN])?[a-h]?[1-8]?x?[a-h][1-8][+#†‡]?[!?]{0,2})[2-9](?=\s+(?:\p{Lu}\p{Ll}|\d{1,3}\.)|\s*$)/gu, '$1')
    // "24.0-O", "17...0-O-0": castling with zeros and letters mixed (the model reads each character separately); the
    // parser handles "O-O" and "0-0", not a mix of both, so the line would break there
    .replace(/(^|[\s(.…])([0O])-([0O])(?:-([0O]))?(?![\w-])/g, (m, pre: string, a: string, b: string, c?: string) => (new Set([a, b, c ?? a]).size > 1 ? `${pre}O-O${c ? '-O' : ''}` : m))
    // "9.♔h4ʘ 9...e4", "2.g4 g5ʘ 3.♔f6": the zugzwang symbol was read as "0" attached to the move, causing
    // the move and its variation to be lost; "0" right after a square is never part of a move (castling "♗g20-0" has a hyphen)
    .replace(/((?:[-]|[KQRBN])?[a-h]?[1-8]?x?[a-h][1-8](?:=(?:[-]|[QRBN]))?[+#†‡]?[!?]{0,2})0(?=[\s,;:.)\]]|$)/g, '$1⨀')
    // "4.cxd5xd5", "5.e4xc3", "4.xc6dxc6", "25 gxh4b6+": a move that lost its piece symbol (only a capture or a
    // square is left) stuck to the move before or after it, and the line stopped there: split them (the bare move
    // becomes a piece move by legality). Not a long-notation pawn capture ("e4xd5": next file and rank), nor in
    // long-notation books, where "e4xc3" is a piece move from e4
    .replace(/(^|[\s(.…])([a-h]x[a-h][1-8])(?=x?[a-h][1-8][+#†‡]?[!?]{0,2}(?:\d{1,3}\.|[\s,;:.)…]|$))/g, '$1$2 ')
    .replace(/(^|[\s(.…])([a-h])([1-8])(?=x([a-h])([1-8])(?![a-z\d]))/g, (m, pre: string, f: string, r: string, tf: string, tr: string) =>
      longNotation || (Math.abs(f.charCodeAt(0) - tf.charCodeAt(0)) === 1 && Math.abs(Number(r) - Number(tr)) === 1) ? m : `${pre}${f}${r} `,
    )
    .replace(BARE_GLUED_RE, '$1$2 ')
    // "18.xh7†!!": the piece symbol was lost completely; piece capture with an unknown symbol (piece inferred from
    // legality), otherwise the puzzle solution was lost from the very first move
    .replace(/(^|[\s(.…])(?=x[a-h][1-8](?![a-z\d]))/g, '$1' + IMG_LONE)
    // piece symbol touching the square in ink and read as "E" ("43.Eh6†", "29.Exd5!"): unknown symbol
    .replace(/(^|[\s(.…])E(?=[a-h1-8]?x?[a-h][1-8](?![a-z\d]))/g, '$1' + IMG_LONE)
    // "22f3", "23♕xd1" (books with dotless move numbers): the move number stuck to the move
    .replace(/(^|[\s(])(\d{1,3})(?=(?:[a-h]x?[a-h]?[1-8]|[-][a-h1-8]?x?[a-h][1-8])(?![a-z\d]))/g, '$1$2 ')
    // "because of4.♔d6!", "If4.♗f2", "then77...f6": the word of the text stuck to the move number, and the move (with
    // the whole variation it opens) was not read; not a word that looks like a move ("exf4.", "Nf4.", "Kxf3.")
    .replace(/(^|[\s(])([A-Za-z]{2,})(?=\d{1,3}\.(?:\.\.)?\s?(?:[a-h]x?[a-h]?[1-8]|[-][a-h1-8]?x?[a-h][1-8]|O-O|0-0))/g, (m, pre: string, w: string) => (/^[KQRBN]?[a-h]?x?[a-h]?$/.test(w) ? m : `${pre}${w} `));
  // "6...♔c57 ♘f6! ♔d48 ♘e8!", "7 ♗e2 0-080-0" (dotless numbers): the move stuck to the next move number; only
  // when it is the next sequential move number after the latest one (one fix at a time: the next pass sees the split number)
  for (let k = 0; k < 12; k++) {
    let done = false;
    const next = s.replace(/([a-h][1-8][+#†‡]?[!?]{0,2}|[0O][-–][0O](?:[-–][0O])?[+#†‡]?[!?]{0,2})(\d{1,3})(?=\s?(?:[-KQRBN]|[a-h]x?[a-h]?[1-8]|[0O][-–][0O]))/g, (m, sq: string, num: string, off: number) => {
      if (done) return m;
      const nums = [...s.slice(Math.max(0, off - 80), off + sq.length).matchAll(/(?:^|[\s(])(\d{1,3})(?=\s?(?:\.{2,3})?\s?[-KQRBNa-hO0])/g)];
      if (!nums.length || Number(num) !== Number(nums[nums.length - 1][1]) + 1) return m;
      done = true;
      return `${sq} ${num}`;
    });
    if (next === s) break;
    s = next;
  }
  // (first a square or ")" stuck to the next move number: "c52.♘f3", ")42...♔g8", "g6†17.♘h2")
  // (and castling stuck to a square, "4.♗g20-0 5.0-0": the move sequence stopped there; not
  // "♗a70-019.f", where a digit follows; and promotion stuck to the move number, "a1=♕4.♔c2#")
  return s.replace(/([a-h][1-8](?:=[-QRBN])?[+#†‡]?[!?]{0,2}[∞±∓=²³⩲⩱□→↑⇄⇆]{0,2}|[0O][-–][0O](?:[-–][0O])?[+#†‡]?[!?]{0,2}[∞±∓=²³⩲⩱□→↑⇄⇆]{0,2})(?=\d{1,3}\.(?:\.\.)?\s?(?:[-KQRBNa-h]|[0O][-–][0O]))/g, '$1 ')
    .replace(/\)(?=\d{1,3}\.(?:\.\.)?\s?(?:[-KQRBNa-h]|[0O][-–][0O]))/g, ') ')
    .replace(/([a-h][1-8][+#†‡]?[!?]{0,2})(?=[0O][-–][0O](?:\s|$))/g, '$1 ')
    // game result stuck to the last move ("36.♖c50-1", "41.♕g71-0")
    .replace(/([a-h][1-8][+#†‡]?[!?]{0,2})(?=(?:1-0|0-1|½-½)(?![\d-]))/g, '$1 ')
    // "17.h8=♕b1=♕ 18.♕a8+", "7.b8=♕c2": the reader omitted the space after the promotion piece, so the reply
    // stuck to it and the line stopped at the promotion; a square never follows a promotion piece
    .replace(/((?:^|[\s(.…])(?:[a-h]x)?[a-h][18]=[-QRBN])(?=[-KQRBN]?[a-h]?[1-8]?x?[a-h][1-8]|[0O]-[0O])/g, '$1 ')
    .replace(GLUED_RE, '$1 ');
}

/** Book has no main-line bold/font distinction (e.g. Windows OCR): set by `parseBook`. */
let boldless = false;
const LETTER_RE = /(^|[\s([.…,;])([A-Z#*ÄÉÖÜovmz]\)?)(?=[a-h]?[1-8]?x?[a-h](?:[1-8]|[lI])(?![a-z\d]))/g;
/** Per book: candidate pieces for each garbage glyph (by raw text), ordered by first-pass votes. */
let glyphPieces: Map<string, string[]> | null = null;
/** First-pass votes: garbage glyph -> piece -> moves where it was the only legal piece. */
let glyphVotes: Map<string, Map<string, number>> | null = null;

/**
 * OCR: piece figurines come out in many forms ("lLl", "ttl", "ti:l", "c\Ll" = ♘; "i.", ".i", "!" = ♗;
 * "l\"!:", "E:" = ♖; "W", "Wl'" = ♕; "'it>", "<;t>" = ♔) and square digits as letters ("el", "b 1", "d?").
 * Each form becomes a private-use character; `parseBook` learns the piece across the whole book.
 */
const OCR_GLYPH_RE = /(^|[\s([.…,;])([^\s\d()[\]{}\-–—…][^\s([{\-–—…]{0,4}?)([a-h]?[1-8]?x?[a-h])( ?)([1-8]|[lIS?])(?![a-z\d])/g;
/** garbage glyph, space, square ("ltl f6", "tLl 8h7") */
const OCR_GAP_RE = /(^|[\s([.…,;])([^\s\d()[\]{}\-–—…][^\s\d([{\-–—…]{0,4}) (?=[a-h]?[1-8]?x?[a-h] ?(?:[1-8]|[lIS?])(?![a-z\d]))/g;
/** move number with spaces or letters ("1 0.", "l l .", "IO.", "2 l .", "l?.", "1S.") before an algebraic or descriptive move */
const OCR_NUM_RE = /(^|[\s(\[{])([1-9lIS](?: ?[\dlIOoS?]){0,2}) ?(?=\.(?: ?\.){0,9} ?(?:\S{0,6}?[a-h] ?(?:[1-8]|[lIS?](?![a-z\d]))|O-O|0-0|(?:[KQRBP]|K ?t)[ \t]{0,2}[-—–−xX×]|Castles))/g;

/**
 * Non-word glyph form: contains a symbol, mid-word uppercase ("lLl"), no vowel ("ttl"), "W", or a form already
 * learned by the book ("i" = ♗ in "ifl").
 */
const ocrStrong = (g: string): boolean =>
  /[^A-Za-z]/.test(g.replace(/^[.…]+/, '')) || /[a-z][A-Z]/.test(g) || (g.length >= 2 && !/[aeiouyAEIOUY]/.test(g)) || g === 'W' || Boolean(glyphPieces?.has(g));

function ocrGlyph(all: string, pre: string, g: string, body: string, sp: string, d: string): string {
  const real = /\d/.test(d);
  const digit = OCR_DIGIT[d] ?? d;
  // normal piece letter, or pawn move ("exd5"): fix the rank digit only
  if (/^[KQRBN]$/.test(g)) return pre + g + body + digit;
  // "hd5" = ♗xd5: non-adjacent file and target file cannot be a pawn capture, so it is a piece symbol
  const far = /^[a-h]$/.test(g) && /^[a-h]$/.test(body) && Math.abs(g.charCodeAt(0) - body.charCodeAt(0)) !== 1;
  if (/^[a-h]+$/.test(g) && !far) return !sp && (real || /[S?]/.test(d)) ? pre + g + body + digit : all;
  // digits only inside piece symbols ("\1;!l", ":1!"), not a move or number ("e4.", "12")
  if (/\d/.test(g) && (/\./.test(g) || !/[:;!\\'"<>@%*]/.test(g))) return all;
  // word ("and 6", "the e4"): skip
  if (!ocrStrong(g) && (!real || sp || g.length > 3)) return all;
  const c = glyphChar(g);
  return c === g ? all : pre + c + body + digit;
}

/** Fixes for OCR text: bullets ("•"), spaced move numbers and years, squares, and annotations. */
function ocrRepair(s: string): string {
  // previous move number: "S" stands for 5 or 8 ("1S." after 17 = 18)
  let last = 0;
  return s
    .replace(/[•·]/g, '.')
    // "18Jacl" = 18.♖ac1: the dot became "J" (which stays part of the symbol form)
    .replace(/(^|[\s(])(\d{1,3})J(?=\S)/g, '$1$2.J')
    .replace(/£(?=\s?(?:[1-8]|[lIS?](?![a-z\d])))/g, 'f')
    .replace(OCR_NUM_RE, (m, pre: string, n: string) => {
      // and without the leading digits, which may be the rank of the previous move ("e 1 18.gxf4")
      const parts = n.split(' ');
      const alts: Array<{ num: number; skip: number }> = [];
      for (let k = 0; k < parts.length; k++) {
        const d = parts.slice(k).join('').replace(/[lI]/g, '1').replace(/[Oo]/g, '0').replace(/\?/g, '7');
        for (const x of [d.replace(/S/g, '5'), d.replace(/S/g, '8')]) if (/^[1-9]\d{0,2}$/.test(x)) alts.push({ num: Number(x), skip: k });
      }
      if (!alts.length) return m;
      const fits = (x: { num: number }) => x.num === last || x.num === last + 1;
      const a = alts.find((x) => !x.skip && fits(x)) ?? (last ? alts.find((x) => x.skip && fits(x)) : undefined) ?? alts[0];
      last = a.num;
      return pre + (a.skip ? parts.slice(0, a.skip).join(' ') + ' ' : '') + a.num;
    })
    .replace(/\.(?: ?\.){2}/g, '...')
    // "8.. J'le8": two dots and a space = Black's move ("14..if4" without space is White's with ".i" = ♗)
    .replace(/(\d) ?\.\. (?=[^\s.])/g, '$1...')
    .replace(/(^|[\s(,])(1 ?[89]|2 ?0) ?(\d) ?(\d)(?=[\s.,;)]|$)/g, (m, pre: string, a: string, b: string, c: string) => (/ /.test(m.slice(pre.length)) ? pre + a.replace(' ', '') + b + c : m))
    // evaluations stuck to the move: "00"/"oo" = ∞, ";!;" = ±, "t" = ⩱, "0" = ⨀ (zugzwang, as in text read from
    // images: "d50" is not a move, and it was lost along with its line); "�" is removed
    .replace(/([a-h](?:[1-8]|[S?])[+#]?[!?]{0,2})(00|oo|;!;|t|0|�)(?=$|[\s,;.)\]])/g, (_m, mv: string, e: string) => mv + ({ '00': '∞', oo: '∞', ';!;': '±', t: '⩱', '0': '⨀' }[e] ?? ''))
    // pawn: "eS" = e5, "b?" = b7
    .replace(/(^|[\s(.…])([a-h](?:x[a-h])?)([S?])(?=$|[\s,;:.!?)\]=+±∓⩱⩲∞⨀#])/g, (_m, pre: string, sq: string, d: string) => pre + sq + OCR_DIGIT[d])
    .replace(OCR_GAP_RE, (m, pre: string, g: string) => (ocrStrong(g) && !/^[KQRBN]$/.test(g) ? pre + g : m));
}
/**
 * Descriptive notation ("P-K4", see descriptive.ts): each move becomes a Private Use Area char (U+E800…)
 * with a dummy square ("a1") so it parses like a move; `sanIn` resolves it in the position.
 */
/** descriptive move whose dash OCR lost ("KtK B 3", "KtQ 3" = Kt-KB3, Kt-Q3): a plain square never starts like that */
const DESC_NODASH_RE = /(^|[\s(.…,;:])(Kt|[KQRBP])([KQ]\s?(?:Kt|R|B)?\s?[1-8])(?![\w])/g;
/** Black's move number with its dots spread by OCR ("12. ....PxP", "14. . PxP", "6. ... .. B-R4", "6. ····· B-R4") */
const DESC_DOTS_RE = new RegExp(
  String.raw`(^|[\s(\[;,])(\d{1,3})\s*(?:(?:[.\u2022\u00B7]\s*){2,10}|[.\u2022\u00B7]?\s*…(?:\s*[.\u2022\u00B7…])*\s*)(?=${DESC_SRC}|[0O][-–—−][0O])`,
  'g',
);
/** OCR "I." / "l." as move 1 before a descriptive move ("I. P-K4", "I. ....P-K4") */
const DESC_ONE_RE = new RegExp(String.raw`(^|[\s(\[;,])[Il](?=\s*(?:[.\u2022\u00B7]\s*){1,10}(?:${DESC_SRC}))`, 'g');
/** Descriptive move glued to the next move number ("14.K-Q215.P-KR3", "Castles15.P-K4") */
const DESC_GLUED_RE = new RegExp(String.raw`(${DESC_SRC}(?:\s?ch|\+)?[!?]{0,2})(?=(?:[1-9]\d?|1\d\d)\s?(?:\.|…))`, 'g');
const DESC_RE = new RegExp(String.raw`(^|[\s(\[.…,;:])(${DESC_SRC})(\s?(?:dis\.?\s?|dbl\.?\s?)?ch\.?(?![a-z])|\+)?(?=$|[\s,;:.!?)\]\u2013\u2014\u2212\u2026†‡=±∓])`, 'g');
const descCode = new Map<string, string>();
const descText = new Map<string, string>();
/**
 * Long algebraic notation ("d2–d4", "♘g1–f3", "c4xd5", "e4:d5", "e7–e8Q"), written the same way ("@g1-f3" in
 * `descText`, which `sanIn` resolves with `longMove`). Whatever comes before the start square (the piece symbol, or one
 * or two marks where OCR misread it: "Acl—g5", "hg1—f3") does not count: the start square tells the piece (the letter
 * K/Q/R/B/N stays only for the comment text). An "l"/"I" in the rank is 1 ("cl", "bI"), a "=" between the squares is
 * a dash (PP-OCR: "c5=c4"), a superscript is a digit ("f1-g²"); a footnote number stuck to the target ("d4xb528") is
 * dropped. Not "the a1–h8 diagonal". Only in books in long algebraic (`longNotation`).
 */
const LONG_SRC = String.raw`(^|[\s(\[.…,;:])((?:[^\s\d.…,;:()[\]¹²³⁴⁵⁶⁷⁸]{1,2})?)([a-h])([1-8lI¹²³⁴⁵⁶⁷⁸])(SEP)([a-h])([1-8lI¹²³⁴⁵⁶⁷⁸])(?:=?([QRBN])|(?<=[18])[^\s\d.…,;:!?！？+#()[\]=-](?=[\s,;.!?！？+#)]|$))?(?:\d{1,3}(?=[\s,;.!?)]|$))?(?!\w)(?!\s*(?:diagonal|Diagonale|diagonale|diagonaal))`;
const LONG_RE = new RegExp(LONG_SRC.replace('SEP', String.raw`\s?[-–—−x×:=]\s?`), 'g');
/**
 * In a text that already has at least three such moves, also with a space or nothing instead of the dash (OCR
 * sometimes loses it: "1. d2 d4 d7–d5", "40.c4c2"); in other text "e4 e5" is two moves.
 */
const LONG_SPACE_RE = new RegExp(LONG_SRC.replace('SEP', String.raw`\s?[-–—−x×:=]\s?|\s|`), 'g');
const longDigit = (d: string) => (/[lI]/.test(d) ? '1' : '¹²³⁴⁵⁶⁷⁸'.includes(d) ? String('¹²³⁴⁵⁶⁷⁸'.indexOf(d) + 1) : d);

function descChar(t: string): string | null {
  let c = descCode.get(t);
  if (!c) {
    if (descCode.size >= 0x800) return null;
    c = String.fromCharCode(0xe800 + descCode.size);
    descCode.set(t, c);
    descText.set(c, t);
  }
  return c;
}

function glyphChar(g: string): string {
  let c = glyphCode.get(g);
  if (!c) {
    // (up to U+E7FF; from U+E800 onward is descriptive notation)
    if (glyphCode.size >= 0x700) return g;
    c = String.fromCharCode(0xe100 + glyphCode.size);
    glyphCode.set(g, c);
    glyphText.set(c, g);
  }
  return c;
}

/** Piece from an image visual hint (U+E0A0-U+E0EF, U+E0FA-U+E0FE) or from legacy-font "garbage" glyphs. */
function glyphHint(g: string): string | null {
  if (g.length === 1) {
    const code = g.charCodeAt(0);
    if (code >= 0xe0a0 && code <= 0xe0ef) return PIECES[(code - 0xe0a0) >> 4];
    if (code >= 0xe0fa && code <= 0xe0fe) return PIECES[code - 0xe0fa];
  }
  if (/^[KQRBN]\)?$/.test(g)) return g[0];
  if (/'i[i*r]|i\*'|^W/.test(g)) return 'Q';
  if (/'it|@/.test(g)) return 'K';
  if (/[:%]/.test(g) && !/J/.test(g)) return 'R';
  if (/\./.test(g)) return 'B';
  if (/[JDL]/.test(g)) return 'N';
  return null;
}

/** Piece of a "garbage" glyph for text: what the book learned (if unambiguous), otherwise based on its shape. */
function glyphLetter(g: string): string | null {
  return learnedOf(g)?.[0] ?? glyphHint(g);
}

/** What the book learned for a glyph shape; for a lowercase OCR letter ("v") with no votes of its own, fall back to uppercase ("V"). */
function learnedOf(g: string): string[] | undefined {
  return glyphPieces?.get(g) ?? (g.length === 1 && g !== g.toUpperCase() ? glyphPieces?.get(g.toUpperCase()) : undefined);
}

const SHOWN_RE = new RegExp(PUA_RE.source + '(?:a1)?', 'g');
/** For text (comments): convert the symbol back to a piece letter, or keep it as-is. */
const glyphShown = (s: string): string =>
  s.replace(SHOWN_RE, (m) => {
    const desc = descText.get(m[0]);
    if (desc) return desc.replace(/^@/, '');
    const g = glyphText.get(m[0]) ?? '';
    // (image symbol the book did not learn: "?", not the internal placeholder character)
    return (glyphLetter(g) ?? (/^[-\uF100-\uF1FF]$/.test(g) ? '?' : g)) + m.slice(1);
  });

/** The move gives the text's check (`+`) or mate (`#`). */
function givesCheck(pos: Position, m: number, check: '+' | '#'): boolean {
  const s = pos.san(m);
  return check === '#' ? s.endsWith('#') : s.endsWith('+') || s.endsWith('#');
}

/**
 * A promotion that lost its piece ("2...g1†" = 2...g1=♘†, "3.axb8†" = 3.axb8=♘†): `parseSan` promotes to a queen,
 * but a check the queen does not give is not given by a rook or a bishop either, so when the knight gives it, it is
 * the knight (otherwise 0).
 */
function knightPromotion(pos: Position, san: string, check: '+' | '#'): number {
  try {
    const q = pos.parseSan(san);
    if (!q || givesCheck(pos, q, check)) return 0;
    const n = pos.parseSan(`${san.replace(/[+#]$/, '')}=N`);
    return n && givesCheck(pos, n, check) ? n : 0;
  } catch {
    return 0;
  }
}

/**
 * `parseSan`, and for a piece with an unknown symbol: try pieces the book learned for its shape,
 * otherwise the shape's default piece and then whichever piece makes the move legal.
 */
/** how many extra moves must remain legal for an unlearned piece to beat a piece the book learned for the symbol */
const PICK_MARGIN = 3;
function sanIn(pos: Position, san: string, ahead: string[] = [], far?: () => string[], check?: '+' | '#'): number {
  san = san.replace(/\+\+$/, '+');
  const ph = PUA_RE.exec(san)?.[0];
  // among multiple candidates: pick the one keeping the most subsequent moves legal (first wins on ties)
  // (`known`: pieces the book learned for this symbol. Another piece wins only if it allows
  // clearly more legal moves: otherwise an unrelated error further down the line would turn a bishop into a queen)
  const pick = (cands: number[], known?: string[]): number => {
    if (cands.length < 2) return cands[0] ?? 0;
    const seq = far ? far() : ahead;
    if (!seq.length) return cands[0];
    let best = cands[0];
    let most = -1;
    let bestKnown = 0;
    let mostKnown = -1;
    for (const c of cands) {
      const q = pos.clone();
      q.makeMove(c);
      const k = playable(q, seq);
      if (k > most) {
        best = c;
        most = k;
      }
      if (known?.includes(pos.san(c)[0]) && k > mostKnown) {
        bestKnown = c;
        mostKnown = k;
      }
    }
    return bestKnown && most < mostKnown + PICK_MARGIN ? bestKnown : best;
  };
  const bareCap = /^x[a-h][1-8][+#]?$/.test(san);
  const rank18 = /^[a-h][18][+#]?$/.test(san);
  if (!ph && (ocrText || imageText) && (bareCap || /^[a-h]?[1-8]?[a-h][1-8][+#]?$/.test(san))) {
    // OCR: a piece symbol lost entirely ("6 e2" = 6.♗e2, "13 b1" = 13.♖b1, "30.f1" = 30.♔f1, "xd4+" = ♗xd4+):
    // the pawn move is illegal (only in OCR/image text), so some piece goes there. Or it is legal, but does not give
    // the text's check, which a piece gives ("14.f3†" = 14.♘f3†): then only the pieces that give it compete,
    // and if none wins, the pawn stays
    let pawn = 0;
    if (!bareCap) {
      try {
        const m = pos.parseSan(san);
        if (m && (!check || givesCheck(pos, m, check))) return m;
        const n = m && check && rank18 ? knightPromotion(pos, san, check) : 0;
        if (n) return n;
        pawn = m;
      } catch {
        // not a pawn
      }
    }
    let cands: number[] = [];
    for (const p of PIECES) {
      try {
        const m = pos.parseSan(p + san);
        if (m && (!bareCap || Boolean(m & F_CAPTURE)) && !cands.includes(m)) cands.push(m);
      } catch {
        // not this piece
      }
    }
    if (bareCap && !cands.length) cands = pawnCaptures(pos, san);
    if (pawn && check) cands = cands.filter((m) => givesCheck(pos, m, check));
    if (cands.length > 1 && check) {
      const chks = cands.filter((m) => givesCheck(pos, m, check));
      if (chks.length) cands = chks;
    }
    if (!cands.length) return pawn || (bareCap ? 0 : pos.parseSan(san));
    const mv = pick(cands);
    // text from image (non-OCR): symbols are almost never dropped there, and a square in a comment or a pawn
    // move after a slight divergence became a piece move ("10.d5" -> ♗d5) that derailed the line: only allow it when
    // both subsequent moves are also legal after it. Exception: impossible pawn move on the 1st/8th rank without "="
    // ("30.f1" = ♔f1) or bare capture ("xd4+"), where a unique legal piece or ≥ 1 subsequent move suffices.
    if (!ocrText) {
      const q = pos.clone();
      q.makeMove(mv);
      const cont = playable(q, far ? far() : ahead);
      if (bareCap) {
        if (cands.length > 1 && cont < 1) return 0;
      } else if (rank18) {
        if (cands.length > 1 && cont < 2) return pawn;
      } else if (cont < 2) return pawn;
    }
    return mv;
  }
  // OCR/image: a capture that promotes also lost its piece at times ("3.axb8†" = 3.axb8=♘†)
  if (!ph && (ocrText || imageText) && check && /^[a-h]x[a-h][18][+#]?$/.test(san)) {
    const n = knightPromotion(pos, san, check);
    if (n) return n;
  }
  if (!ph) {
    // OCR "W" misread for Queen ("Wa5", "Wxd5"): accept strictly when legal as a Queen move
    if (san[0] === 'W') {
      const qSan = `Q${san.slice(1)}`;
      return imageText && far ? pick(sameSan(pos, qSan)) : pos.parseSan(qSan);
    }
    // Adjacent-file pawn capture written without "x" ("bc3", "de5", "hg6", "ab5"): accept strictly when a unique legal pawn capture exists
    if (/^[a-h][a-h][1-8]/.test(san) && adjacentFiles(san[0], san[1])) {
      const cap = pos.parseSan(`${san[0]}x${san.slice(1)}`);
      return cap && (cap & F_CAPTURE) ? cap : 0;
    }
    const m = imageText && far ? pick(sameSan(pos, san)) : pos.parseSan(san);
    if (m) return m;
    // Piece capture written without "x" ("Be7" for "Bxe7", "Nc3" for "Nxc3"): fallback if unique legal capture exists
    if (/^[KQRBN][a-h]?[1-8]?[a-h][1-8]/.test(san) && !san.includes('x')) {
      const toSq = san.slice(-2);
      const cm = pos.parseSan(`${san.slice(0, -2)}x${toSq}`);
      if (cm && (cm & F_CAPTURE)) return cm;
    }
    return 0;
  }
  const desc = descText.get(ph);
  if (desc) {
    if (desc[0] === '@') return longMove(pos, desc.slice(1));
    const mv = descriptiveMove(pos, desc);
    if (mv) return mv;
    // In classical descriptive books, bare "Castles" means kingside (O-O) even when both O-O and O-O-O are legal;
    // try lookahead first in case the book omitted "(Q)", otherwise default to kingside.
    if (/^Castles$/i.test(desc)) {
      const k = descriptiveMove(pos, 'Castles(K)');
      const q = descriptiveMove(pos, 'Castles(Q)');
      if (k && q) return (far ? pick([k, q]) : 0) || k;
    }
    return 0;
  }
  const g = glyphText.get(ph) ?? '';
  const hint = glyphHint(g);
  const learned = learnedOf(g);
  // (in OCR text, symbols are sometimes confused: after the book's learned pieces, try the remaining ones)
  const order = learned
    ? ocrText || letterCipher || imageText
      ? [...learned, ...PIECES.filter((p) => !learned.includes(p))]
      : learned
    : hint
      ? [hint, ...PIECES.filter((p) => p !== hint)]
      : PIECES;
  const all = (s: string) => {
    const out: number[] = [];
    for (const p of order) {
      try {
        for (const m of imageText && far ? sameSan(pos, s.replace(ph, p)) : [pos.parseSan(s.replace(ph, p))]) if (m && !out.includes(m)) out.push(m);
      } catch {
        // another piece
      }
    }
    return out;
  };
  let cands = all(san);
  // "35.xg5" (from image: an unknown symbol before a bare capture) with no piece able to capture there: the lost
  // letter was the pawn's file ("fxg5" or "hxg5")
  if (!cands.length && g === IMG_LONE && /^.x[a-h][1-8]/.test(san)) cands = pawnCaptures(pos, san.slice(1));
  // OCR: symbol letter misread as a file ("Wfd1" = ♕d1)
  if (!cands.length && ocrText && /^.[a-h1-8]x?[a-h][1-8]/.test(san)) cands = all(ph + san.slice(2));
  // "x": prefer pieces that actually capture something
  if (cands.length > 1 && san.includes('x')) {
    const caps = cands.filter((m) => pos.san(m).includes('x'));
    if (caps.length) cands = caps;
  }
  // "+"/"#" (in image text): prefer pieces that actually deliver check or checkmate
  if (imageText && cands.length > 1 && check) {
    const chks = cands.filter((m) => {
      const s = pos.san(m);
      return check === '#' ? s.endsWith('#') : s.endsWith('+') || s.endsWith('#');
    });
    if (chks.length) cands = chks;
  }
  // multiple pieces fit (e.g. "" for ♘ and ♕): pick the one keeping the following moves legal
  // `learned` (book legality) always takes precedence over the visual `hint`; when `learned` is absent, `hint` sets priority (overridden by legality).
  return pick(cands, imageText ? (learned ?? (hint ? [hint] : undefined)) : undefined);
}

/**
 * All legal moves matching `san` when the book omits disambiguation ("♘b1" with knights on a3 and
 * c3: image text sometimes drops the file letter); `parseSan` keeps the first match.
 */
function sameSan(pos: Position, san: string): number[] {
  const first = pos.parseSan(san);
  if (!first || !/^[KQRBN]x?[a-h][1-8]/.test(san)) return first ? [first] : [];
  const out = [first];
  for (const c of 'abcdefgh12345678') {
    try {
      const m = pos.parseSan(san[0] + c + san.slice(1));
      if (m && !out.includes(m)) out.push(m);
    } catch {
      // no such piece there
    }
  }
  return out;
}

/**
 * How many moves in `seq` can be played consecutively from `pos` (mutated in place); with `strict`, a move with "x"
 * must be a capture (`parseSan` also accepts "♗xc3" for "♗c3", which would otherwise score non-capture moves equally
 * when picking a missing piece, e.g. 2.g3 vs 2.♘c3 before "7…♗xc3").
 */
function playable(pos: Position, seq: string[], strict = false): number {
  let n = 0;
  for (const s of seq) {
    let m = 0;
    try {
      m = sanIn(pos, s);
      if (strict && m && s.includes('x') && !pos.san(m).includes('x')) m = 0;
    } catch {
      m = 0;
    }
    if (!m) break;
    pos.makeMove(m);
    n++;
  }
  return n;
}

/** "xg5": the legal pawn captures on that square ("fxg5", "hxg5"), for a capture that lost its first letter */
function pawnCaptures(pos: Position, san: string): number[] {
  const out: number[] = [];
  for (const f of 'abcdefgh') {
    if (Math.abs(f.charCodeAt(0) - san.charCodeAt(1)) !== 1) continue;
    try {
      const m = pos.parseSan(f + san);
      if (m && !out.includes(m)) out.push(m);
    } catch {
      // not this file
    }
  }
  return out;
}

/** First pass: cast a vote for a "garbage" glyph's piece when only one piece makes the move legal there. */
function voteGlyph(fen: string, san: string, check?: '+' | '#'): void {
  const ph = PUA_RE.exec(san)?.[0];
  if (!glyphVotes || !ph || descText.has(ph)) return;
  const g = glyphText.get(ph);
  if (!g || isImgLone(g)) return;
  const pos = Position.fromFen(fen);
  let ok = PIECES.flatMap((p) => {
    try {
      const m = pos.parseSan(san.replace(ph, p));
      return m ? [{ p, m }] : [];
    } catch {
      return [];
    }
  });
  if (imageText && ok.length > 1 && san.includes('x')) {
    const caps = ok.filter(({ m }) => pos.san(m).includes('x'));
    if (caps.length) ok = caps;
  }
  if (imageText && ok.length > 1 && check) {
    const chks = ok.filter(({ m }) => {
      const s = pos.san(m);
      return check === '#' ? s.endsWith('#') : s.endsWith('+') || s.endsWith('#');
    });
    if (chks.length) ok = chks;
  }
  if (ok.length !== 1) return;
  const v = glyphVotes.get(g) ?? new Map<string, number>();
  v.set(ok[0].p, (v.get(ok[0].p) ?? 0) + 1);
  glyphVotes.set(g, v);
}

/** From votes: for each shape, pieces with ≥ 10% of votes, most frequent first (requires ≥ 2 votes, or 1 unanimous for a grouped image symbol). */
function learnGlyphs(votes: Map<string, Map<string, number>>): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const [g, v] of votes) {
    if (isImgLone(g)) continue;
    const total = [...v.values()].reduce((a, b) => a + b, 0);
    const min = imageText && /^[\uE000-\uE0EF]$/.test(g) ? 1 : 2;
    if (total < min) continue;
    out.set(g, [...v].filter(([, n]) => n >= total * 0.1).sort((a, b) => b[1] - a[1]).map(([p]) => p));
  }
  return out;
}

/** Non-K/Q/R/B/N piece letters before a square ("Ac4", "Vh5"): ≥ 30 occurrences and ≥ 15% of all piece moves. */
function isLetterCipher(paragraphs: BookParagraph[]): boolean {
  let foreign = 0;
  let real = 0;
  for (const p of paragraphs) for (const m of p.text.matchAll(LETTER_RE)) if (/^[KQRBN]$/.test(m[2])) real++;
  else foreign++;
  return foreign >= 30 && foreign >= (foreign + real) * 0.15;
}

/** OCR text: frequent move numbers with spaces or letters ("1 0.", "l l .", "IO."). */
function isOcrText(paragraphs: BookParagraph[]): boolean {
  let n = 0;
  for (const p of paragraphs) n += p.text.match(/(?:^|[\s(])(?:1 \d|[lI] ?[lI\d]|\d ?[lIO]) ?\.\s?\S/g)?.length ?? 0;
  return n >= 20;
}

/**
 * How many moves following a diagram can be played consecutively from its position (up to 6; stops at a
 * non-continuing move number, i.e. a variation). Used to fix image-based diagram recognition.
 */
export function movesFit(placement: string, turn: 'w' | 'b' | null, moves: ProbeMove[]): number {
  const first = moves[0];
  if (!first) return 0;
  const plyOf = (m: ProbeMove) => (m.num === null ? null : (m.num - 1) * 2 + (m.black ? 1 : 0));
  const sides: Array<'w' | 'b'> = first.num !== null ? [first.black ? 'b' : 'w'] : turn ? [turn] : ['w', 'b'];
  let best = 0;
  for (const side of sides) {
    let pos: Position;
    try {
      pos = Position.fromFen(diagramFen(placement, side, first.num ?? 1));
    } catch {
      continue;
    }
    let n = 0;
    let ply = plyOf(first);
    for (const m of moves.slice(0, 6)) {
      const at = plyOf(m);
      if (n > 0 && at !== null && ply !== null && at !== ply) break;
      let mv = 0;
      try {
        mv = sanIn(pos, m.san);
      } catch {
        mv = 0;
      }
      if (!mv) break;
      pos.makeMove(mv);
      n++;
      ply = (at ?? ply ?? 0) + 1;
    }
    best = Math.max(best, n);
  }
  return best;
}

/**
 * How many distinct alternatives for the first move (same move number: "8.♕d2! Much stronger than 8.♘xf6+", "18…♘g6,
 * 18…♖g8 or 18…♗d7") are legal in the diagram position; `movesFit` stops at the second since it does not continue the line.
 */
export function altsFit(placement: string, moves: ProbeMove[]): number {
  const first = moves[0];
  if (!first || first.num === null) return 0;
  let pos: Position;
  try {
    pos = Position.fromFen(diagramFen(placement, first.black ? 'b' : 'w', first.num));
  } catch {
    return 0;
  }
  const seen = new Set<number>();
  for (const m of moves.slice(0, 6)) {
    if (m.num !== first.num || m.black !== first.black) continue;
    // (exclude unrecognized piece symbols from OCR: some piece almost always matches there, so it does not prove the position)
    if (PUA_RE.test(m.san)) return 0;
    try {
      const mv = sanIn(pos.clone(), m.san);
      if (mv) seen.add(mv);
    } catch {
      // not legal
    }
  }
  return seen.size;
}

/** Number of squares where two positions differ (first FEN field). */
export function placementDiff(a: string, b: string): number {
  const cells = (p: string) => p.split('/').map((r) => r.replace(/\d/g, (d) => '.'.repeat(Number(d)))).join('');
  const x = cells(a);
  const y = cells(b);
  let d = 0;
  for (let i = 0; i < 64; i++) if (x[i] !== y[i]) d++;
  return d;
}

const GREEK_PIECES: Record<string, string> = { Ρ: 'K', Β: 'Q', Π: 'R', Α: 'B', Ι: 'N' };
const GREEK_PIECE_RE = /(^|[\s([.…,;])([ΡΒΠΑΙ])(?=[a-h]?[1-8]?[x:×-]?[a-h][1-8](?![a-z\d]))/g;
const GREEK_PROMO_RE = /([a-h][18])=([ΒΠΑΙ])/g;

/**
 * Normalization: figurines (and piece "garbage" glyphs, see GLYPH_RE), ellipses (including "•••"), "×", special spaces,
 * and move numbers split by the PDF on narrow "1" ("1 2 Nf3" -> "12 Nf3").
 */
/** Safe OCR fix: "l"/"I" instead of "1" in moves with a piece letter, capture, or rank ("6.Rel", "3.Kgl", "5.Rxgl", "38.xcl", "22.al=Q"); never in "Tal"/"Cal"/"al"/"el". */
const RANK_ONE_OCR_RE = /(^|[\s([.…,;:])([KQRBN][a-h]?[1-8]?x?[a-h]|[a-h]?x[a-h]|\d{1,3}(?:\.{1,3}|…)[a-h])[lI](?=(?:\s|$|[+#†‡!?,.;:)\]\u2026±∓=—–−]))/g;

export function normalizeBookText(s: string): string {
  // Greek piece letters ("2.Ιf3 Αc5 3.Πe1", "e8=Β"), matching the app's Greek notation
  s = s.replace(GREEK_PIECE_RE, (_m, pre: string, g: string) => pre + GREEK_PIECES[g]).replace(GREEK_PROMO_RE, (_m, sq: string, g: string) => `${sq}=${GREEK_PIECES[g]}`);
  s = s.replace(RANK_ONE_OCR_RE, '$1$21');
  if (imageText) s = imageRepair(s);
  if (/[KQRBNPt][ \t]{0,2}[—–−xX×-]|Castles|[KQRBP][KQ][ \t]{0,2}(?:Kt|R|B)?[ \t]{0,2}[1-8]/.test(s)) {
    s = squeezeDescriptive(s.replace(DESC_NODASH_RE, '$1$2-$3').replace(/[！？]/g, (c) => (c === '！' ? '!' : '?')))
      .replace(DESC_ONE_RE, '$11')
      .replace(DESC_GLUED_RE, '$1 ')
      .replace(DESC_DOTS_RE, '$1$2... ');
  }
  if (ocrText) s = ocrRepair(s);
  if (letterCipher) {
    s = s
      // square glued to the next move number ("♘g412" = ♘g4 12)
      .replace(/([a-h][1-8])(\d{1,3})(?=[\s,;.)]|$)/g, '$1 $2')
      .replace(LETTER_RE, (_m, pre: string, g: string) => pre + glyphChar(g))
      // "l"/"I" for 1 in the target square's rank after a symbol ("Xde l" -> "Xdel" = ♖de1)
      .replace(PUA_RANK_RE, (_m, mv: string) => `${mv}1`)
      // capture missing the piece symbol ("21…xc6"): unknown piece, resolved by legality
      .replace(/(^|[\s([.…,;])(?=x[a-h][1-8](?![a-z\d]))/g, (_m, pre: string) => pre + glyphChar(''))
      // piece symbol misread as a file ("ae7", "axc3"): not a pawn move unless the files are adjacent
      .replace(/(^|[\s([.…,;])([a-h])(?=x?([a-h])[1-8](?![a-z\d]))/g, (m, pre: string, f: string, to: string) => (Math.abs(f.charCodeAt(0) - to.charCodeAt(0)) !== 1 ? pre + glyphChar(f) : m));
  }
  if (shortCaptures) s = s.replace(SHORT_CAPTURE_RE, (m, pre: string, f: string, to: string) => (adjacentFiles(f, to) ? `${pre}${f}x${to}` : m));
  return s
    .replace(/[♔♚♕♛♖♜♗♝♘♞♙♟]/g, (c) => FIGURINES[c])
    // promotion in parentheses ("56 b8(♕) f1(♕)", "bxa8(Q)"): not a variation, which never holds a lone piece
    .replace(/((?:^|[\s(.…])(?:[a-h]x)?[a-h][18])\(([QRBN\uE000-\uE0FF\uF100-\uF1FF])\)/g, '$1=$2')
    // symbols from the image recognizer: promotion ("e8=♕", almost always a queen if the book did not learn the shape),
    // otherwise a "garbage" glyph preserving its own shape
    .replace(/([a-h][18])=([-\uF100-\uF1FF])/g, (_m, sq: string, c: string) => `${sq}=${glyphLetter(c) ?? 'Q'}`)
    .replace(IMG_FIG_RE, (c) => glyphChar(c))
    .replace(DIGITAL_FIG_RE, (c) => glyphChar(c))
    // "symbol" font glyphs (U+F0xx) that are not a piece before a square: space or punctuation mark
    .replace(/[-](?![a-h1-8]?x?[a-h][1-8])/g, ' ')
    .replace(/([!?†‡+#]|[a-h][1-8])(?=[¢£¤¥¦][a-h1-8]?x?[a-h][1-8])/g, '$1 ')
    .replace(/([¢£¤¥¦§])\s?(?=[a-h1-8]?x?[a-h][1-8])/g, (_m, c: string) => FIGURINES_CB[c])
    // promotion ("31.g8=£†" = g8=Q+)
    .replace(/([a-h][18])=([£¤¥¦])/g, (_m, sq: string, c: string) => `${sq}=${FIGURINES_CB[c]}`)
    // "+—", "—+", "+/—", "—/+": minus written as an em-dash (as read by PP-OCR, which lacks "−"); exclude the dash
    // introducing a clause right after check ("Rxh7+—a typical sacrifice")
    .replace(/(\+\/?)—(?![A-Za-z])|—(?=\/?\+)/g, (_m, p: string | undefined) => `${p ?? ''}−`)
    // evaluation symbol separated by a space from the move ("22.Bxf8 ±"): belongs to the move
    .replace(REGLUE_RE, '$1')
    // pre-move symbol glued to the move ("⌓15.Nf3", "∆Ng5"): split them apart as expected by `tokenize`
    .replace(PREFIX_GLUED_RE, '$1$2 ')
    // "Nxd511.Bxd5", "f632...Ne5", "3.Kgl4.Nf3", "O-O11.Bxd5", ")11.Bxd5", "11.Bxd5exd5", "If4.Bf2": glued moves & numbers
    .replace(
      /([a-h][1-8](?:=[-QRBN])?[+#†‡]{0,2}[!?]{0,2}[∞±∓=²³⩲⩱□→↑⇄⇆]{0,2}|[KQRBN][a-h]?[1-8]?x?[a-h][lI][+#†‡]{0,2}[!?]{0,2}|[0O][-\u2013\u2014\u2212][0O](?:[-\u2013\u2014\u2212][0O])?[+#†‡]{0,2}[!?]{0,2}[∞±∓=²³⩲⩱□→↑⇄⇆]{0,2})(?=\d{1,3}\s?(?:\.|…))/g,
      '$1 ',
    )
    .replace(/\)(?=\d{1,3}\s?(?:\.(?:\.\.)?|…)\s?(?:[-KQRBNa-h]|[0O][-\u2013\u2014\u2212][0O]))/g, ') ')
    .replace(/([a-h][1-8][+#†‡]{0,2}[!?]{0,2})(?=[0O][-\u2013\u2014\u2212][0O](?:\s|$|[+#†‡!?.,;)]))/g, '$1 ')
    // OCR mixed draw results ("1/2-½", "½-1/2", "1½-½", "½-1½", "1/2-½2", "½2-½/2")
    .replace(
      /(^|[\s([,;:])(?:1\/2\s*[-\u2013\u2014\u2212]\s*½(?:\/2|2)?|½(?:\/2|2)?\s*[-\u2013\u2014\u2212]\s*1\/2|1½\s*[-\u2013\u2014\u2212]\s*½|½\s*[-\u2013\u2014\u2212]\s*1½|½2\s*[-\u2013\u2014\u2212]\s*½(?:\/2|2)?|½\s*[-\u2013\u2014\u2212]\s*½(?:\/2|2))(?=$|[\s.,;:)\]])/g,
      '$11/2-1/2',
    )
    .replace(/([a-h][1-8][+#†‡]{0,2}[!?]{0,2})(?=(?:1-0|0-1|½-½|1\/2-1\/2)(?![\d-]))/g, '$1 ')
    .replace(/((?:^|[\s(.…])(?:[a-h]x)?[a-h][18]=[-QRBN])(?=[-KQRBN]?[a-h]?[1-8]?x?[a-h][1-8]|[0O][-\u2013\u2014\u2212][0O])/g, '$1 ')
    .replace(/(^|[\s(])([A-Za-z]{2,})(?=\d{1,3}\.(?:\.\.)?\s?(?:[a-h]x?[a-h]?[1-8]|[-KQRBN][a-h1-8]?x?[a-h][1-8]|[0O][-\u2013\u2014\u2212][0O]))/g, (m, pre: string, w: string) =>
      /^[KQRBN]?[a-h]?x?[a-h]?$/.test(w) ? m : `${pre}${w} `,
    )
    // OCR: game result glued onto the final move ("32 Rxe61-0", "32 Rxe661-0" with doubled rank digit), before GLUED_RE splits the trailing digit
    .replace(/([a-h]([1-8]))\2(1-0|0-1|1\/2-1\/2)(?=[\s.,;)]|$)/g, '$1 $3')
    .replace(/([a-h][1-8][+#!?]*|O-O(?:-O)?[+#!?]*)(1-0|0-1|1\/2-1\/2)(?=[\s.,;)]|$)/g, '$1 $2')
    .replace(GLUED_RE, '$1 ')
    // 2nd safe pass for "l"/"I" -> "1" after figurines & glued-move splits ("3.♔gl" -> "3.Kg1", "3.Kgl4.Nf3" -> "3.Kg1 4.Nf3", "5.♖xgl" -> "5.Rxg1")
    .replace(RANK_ONE_OCR_RE, '$1$21')
    .replace(/[   ]/g, ' ')
    .replace(/×/g, 'x')
    // castling whose hyphen the font maps to a control character ("4.♗g2 0\x100"), or a space after the move
    // number ("7.0 0"): never "0 0" alone (score tables)
    .replace(/(^|[\s(\[.…;,])([0O])[\x00-\x08\x0e-\x1f]([0O])(?:[\x00-\x08\x0e-\x1f]([0O]))?(?![\w-])/g, (_m, pre: string, a: string, b: string, c?: string) => `${pre}${a}-${b}${c ? `-${c}` : ''}`)
    .replace(/((?:^|[\s(])\d{1,3}(?:\.(?:\.\.)?|…)\s?)([0O]) ([0O])(?: ([0O]))?(?=[\s,;!?+#)]|$)/g, (_m, pre: string, a: string, b: string, c?: string) => `${pre}${a}-${b}${c ? `-${c}` : ''}`)
    // castling with en-dashes, em-dashes, double hyphens, spaced Unicode dashes, or mixed zeros/letters
    // ("10.0\u20140\u20140?!", "10.0 \u2014 0 \u2014 0", "5.0-O", "17...0--0--0")
    .replace(
      /(^|[\s(\[.…;,])([0O])(?:\s?[\u2013\u2014\u2212]\s?|[-\u2013\u2014\u2212]{1,2})([0O])(?:(?:\s?[\u2013\u2014\u2212]\s?|[-\u2013\u2014\u2212]{1,2})([0O]))?(?![\w\u2013\u2014\u2212-])/g,
      (m, pre: string, a: string, b: string, c: string | undefined) => {
        const body = m.slice(pre.length);
        if (!/[\u2013\u2014\u2212\s]/.test(body) && !/--/.test(body) && new Set([a, b, c ?? a]).size === 1) return m;
        return `${pre}O-O${c ? '-O' : ''}`;
      },
    )
    // from image: move number glued to castling ("80-0" = 8 0-0, "200-0"); not before move 4 (castling is impossible)
    .replace(/(^|[\s(])(\d{1,2})(0-0(?:-0)?)(?=[\s,;.!?)]|$)/g, (m, pre: string, n: string, c: string) => (Number(n) >= 4 ? `${pre}${n} ${c}` : m))
    // from image, algebraic letter books: "O" instead of "Q" ("19 Of4", "27 Og3+")
    .replace(/(^|[\s(.…])O(x?[a-h][1-8])(?![a-z\d])/g, '$1Q$2')
    // from image: space between piece letter and square after a move number ("5 N b5 d6")
    .replace(/((?:^|[\s(])\d{1,3}(?:\s?\.{1,3}|\s?…)?\s?[KQRBN]) (?=x?[a-h][1-8](?![a-z\d]))/g, '$1')
    .replace(/•••|···|\.\.\./g, '…')
    // Black's ellipsis with two dots, from image ("7.. h6", "13..♗d6?!": otherwise the next move attached to the wrong spot)
    .replace(/(^|[\s(\[;,])(\d{1,3})\.\.(?![.…])\s?(?=[KQRBNa-h-¢£¤¥¦]|O-O|0-0)/g, '$1$2…')
    .replace(OCR_RANK_RE, (m, num: string, body: string, d: string) => (/[:.'*@%>�IJDLW]/.test(body) ? num + body + OCR_DIGIT[d] : m))
    // OCR: move number 1 misread as "I" or "l" ("I.Qa4+", "as I ...bxa5")
    .replace(/(^|[\s([])[Il](?=\s?\.(?:\s?\.\.)?\s?(?:[KQRBN][a-h1-8x]|[a-h][1-8x]|O-O))/g, '$11')
    .replace(ocrText ? OCR_GLYPH_RE : GLYPH_RE, ocrText ? ocrGlyph : (all: string, pre: string, g: string) => (GLYPH_MARK_RE.test(g) ? pre + glyphChar(g) : all))
    // descriptive notation: character + "a1" (+ "+" for "ch")
    // (a move number "0." is a number that lost its first digit in OCR, "0.0-0 c8-e6" = "10.0-0": the move follows
    // the main line without a number)
    .replace(!longNotation ? /(?!)/g : /(^|\s)0\s?\.\s?(?=[0O][-–—−][0O]|\S{0,2}[a-h][1-8]\s?[-–—−x×:=]\s?[a-h][1-8])/g, '$1')
    // (also: "22. . . . e5xd3" and "23.. f4xh3" = "22...", OCR's "！" = "!", a footnote after "!"/"?" is dropped,
    // "b3-d5!79" = "b3-d5!")
    .replace(!longNotation ? /(?!)/g : /(\d{1,3})\s?\.(?:\s?\.){2,3}(?=\s?[^\s.])|(\d{1,3})\.\.(?=\s?[^\s.])/g, (_, a: string | undefined, b: string | undefined) => `${a ?? b}...`)
    .replace(!longNotation ? /(?!)/g : /[！？]/g, (c) => (c === '！' ? '!' : '?'))
    // (OCR sometimes reads the dash as an arrow: "f4←g4")
    .replace(!longNotation ? /(?!)/g : /([a-h][1-8])←(?=[a-h][1-8])/g, '$1-')
    .replace(!longNotation ? /(?!)/g : /([a-h][1-8](?:=?[QRBN])?[+#]?[!?]{1,2})\d{1,3}(?=[\s,;.)]|$)/g, '$1')
    .replace(!longNotation ? /(?!)/g : (s.match(LONG_RE)?.length ?? 0) >= 3 ? LONG_SPACE_RE : LONG_RE, (all, pre: string, pc: string, f1: string, r1: string, sep: string, f2: string, r2: string, promo: string | undefined) => {
      // (the piece letter stays only for the comment text: the start square finds the move)
      const c = descChar(`@${/^[KQRBN]$/.test(pc) ? pc : ''}${f1}${longDigit(r1)}${/[x×:]/.test(sep) ? 'x' : '-'}${f2}${longDigit(r2)}${promo ?? ''}`);
      return c ? `${pre}${c}a1` : all;
    })
    .replace(DESC_RE, (all, pre: string, mv: string, ch: string | undefined) => {
      const c = descChar(mv.replace(/\s+/g, ''));
      return c ? `${pre}${c}a1${ch ? '+' : ''}` : all;
    })
    .replace(/…/g, '...')
    .replace(/(^|[\s(])1 (\d)(?=\s?\.\.\.|\s+(?:[a-h]x?[a-h]?[1-8]|[KQRBN\uE100-\uF8FF]|O-O))/g, (_m, pre: string, d: string) => `${pre}1${d}`);
}

const ADJ_PAWN_CAP_SRC = String.raw`(?:ab|ba|bc|cb|cd|dc|de|ed|ef|fe|fg|gf|gh|hg)(?:[18]=?[QRBN]|[1-8])`;
const SAN_SRC = String.raw`(?:O-O-O|O-O|0-0-0|0-0|[KQRBNW\uE100-\uF8FF][a-h]?[1-8]?x?[a-h][1-8]|[a-h]x[a-h](?:[18]=?[QRBN]|[1-8])|${ADJ_PAWN_CAP_SRC}|[a-h](?:[18]=?[QRBN]|[1-8]))`;
/**
 * Evaluation symbols after a move (recognized by `nagsOf`): in Unicode characters, ChessBase font
 * characters ("²" = ⩲, "÷" = ∞…), and ASCII ("+/=", "+=", "=/∞", "~").
 */
const EVAL_SRC = String.raw`\+\/[-–−=]|[-–−=]\/\+|=\/[∞~]|\+=|=\+|\+[-–−]|[-–−]\+|[²³±μµ∞÷™„‚ƒ‰©⩲⩱∓□=→↑⇄⇆⊡⨀⊙ʘ⟳↻⊕⨁⯹~]|N(?![a-h1-8x])`;
// "+" before "/" or "=" is an evaluation ("+/=", "+=", as e-books write ⩲), not check; when the
// move delivers check, "+=" is check plus "=" (only the position knows: `Builder.after`); "++" is double check
const SUFFIX_SRC = String.raw`((?:[#†‡]|\+\+(?!\/|=|[-\u2013\u2212](?!\+))|\+(?!\/|=|[-\u2013\u2212](?!\+)))?)((?:!!|\?\?|!\?|\?!|!|\?)?)((?:${EVAL_SRC})*)`;
/**
 * Evaluation symbol separated by a space from the move ("22.Bxf8 ±", "15.♕xa7" / "⩲" on another line): belongs to the move.
 * Excludes arrows and standalone "=", which also appear inside prose ("Nb1→d2", "1.e4 = 1.d4").
 */
const DETACHED_EVAL_SRC = String.raw`[²³±μµ∞÷∓⩲⩱⨀⊙ʘ⟳↻‰⊕⨁⯹]|=\/[∞~]|\+\/[-–−=]|[-–−=]\/\+|\+=|=\+|\+[-–−]|[-–−]\+`;
/** Prefix symbols before a move: "⌓ 15.Nf3" (better is), "≤" (worse is), "RR" (editorial comment). */
const PREFIX_NAGS: Record<string, number> = { '⌓': 142, '≤': 143, RR: 145 };
/** "∆ Ng5" (with the idea), "∇ Ng4" (against): the move represents a plan, not a continuation of the line. */
const IDEA_RE = /^[∆Δ∇]$/;
const REGLUE_RE = new RegExp(String.raw`([a-h][1-8](?:=?[QRBN])?[+#†‡]{0,2}[!?]{0,2}|O-O(?:-O)?[+#†‡]{0,2}[!?]{0,2})\s+(?=(?:${DETACHED_EVAL_SRC})+(?:\s|$|[.,;)]))`, 'g');
/** token after a move and a space that consists solely of an evaluation symbol (plus punctuation) */
const DETACHED_RE = new RegExp(String.raw`^((?:${DETACHED_EVAL_SRC})+)([.,;:)]*)$`);
/** move at the end of a span with its symbols (group 1), before normalization (including figurines) */
const RUN_MOVE_END_RE = new RegExp(String.raw`(?:O-O|0-0|[a-h][1-8](?:=?[QRBN♕♖♗♘♛♜♝♞])?)(${SUFFIX_SRC})$`);
const RUN_SUFFIX_RE = new RegExp(String.raw`^${SUFFIX_SRC}`);
const PREFIX_GLUED_RE = new RegExp(String.raw`(^|[\s(\[])([∆Δ∇⌓≤])(?=(?:\d{1,3}\s?\.(?:\s?\.\.)?\s?)?${SAN_SRC})`, 'g');
const SAN_RE = new RegExp(SAN_SRC + SUFFIX_SRC, 'y');
const NUM_RE = /(\d{1,3})\s?\.(\s?(?:\.\.\.|\.\.))?\s?/y;
const DOTS_RE = /\.\.\.\s?/y;
/** a move number split in two by the image reader ("2 0.♘c2" = 20.♘c2) */
const SPLIT_NUM_RE = /(\d{1,2}) (\d{1,2})\s?\.(\s?(?:\.\.\.|\.\.))?\s?/y;
/** dotless move numbers: number before a White move ("10 h4") */
const NUM_BARE_RE = /(\d{1,3})\s/y;
/** dotless move numbers: section number before a move ("1.2 4 Qg4"), a book structure marker rather than prose */
const SECTION_NUM_RE = /\d{1,2}\.\d{1,3}\s(?=\d{1,3}\s)/y;
/** dotless move numbers: inline variation label ("... (b) 4 f4 ...", "(a2) 5 ... Nc6") */
const PAREN_LABEL_TOKEN_RE = /\(([A-Za-z]{1,2}(?:\d{1,2}[a-z]?)?)\)\s+(?=\d{1,3}\s)/y;
/** "a) 27...hxg6", "B2) 12.Nf3", "A1a) 10.O-O-O", "C11) 13.♘g5" inline in a paragraph (before a dotted move number) */
const INLINE_LABEL_RE = /([a-hA-H](?:\d{1,3}[a-z]?\d?)?)\)\s+(?=\d{1,3}\s?\.)/y;

export type Token =
  /**
   * `pre`: symbol before the move (`PREFIX_NAGS`); `plus`: "+=" attached to the move without a preceding check (check
   * plus "=" if the move gives check, otherwise ⩲)
   */
  | { k: 'move'; num: number | null; black: boolean; dots: boolean; san: string; check?: '+' | '#'; nags: string; raw: string; main: boolean; top?: boolean; pre?: string; plus?: true }
  | { k: 'open'; ch: string; raw: string; main: boolean }
  | { k: 'close'; ch: string; raw: string; main: boolean }
  | { k: 'label'; name: string; raw: string; main: boolean }
  | { k: 'text'; raw: string; main: boolean };

const isBoundaryBefore = (s: string, i: number) => i === 0 || /[\s([{"'“‘,;:]/.test(s[i - 1]);
const isBoundaryAfter = (s: string, j: number) => j >= s.length || !(/[A-Za-z0-9]/.test(s[j]) || (s[j] === '-' && /[A-Za-z0-9]/.test(s[j + 1] ?? '')));

/**
 * Tokens of a paragraph: moves (numbered, with "...", or bare), brackets, and prose.
 * `bare`: the book writes move numbers without a dot ("10 h4").
 */
export function tokenize(runs: BookRun[], bare = false): Token[] {
  const out: Token[] = [];
  // move number split by a font change ("reaction 1" regular + "2.d4!" bold = 12.d4!): merge
  // the digits with their continuation
  runs = runs.map((r) => ({ ...r }));
  for (let i = 1; i < runs.length; i++) {
    const m = /(?:^|[\s(\[;,])(\d{1,2})( ?)$/.exec(runs[i - 1].text);
    // (dotless number, "...exd4 4" + " Nxd4", when OCR stroke weight changes mid-way,
    // and "...b5 9 " + "Nd5" in the same bold run)
    const glued = !m?.[2] && /^\d{0,2}\s?(?:\.|…)/.test(runs[i].text);
    if (!m || !(glued || (bare && /^\s?(?:(?:[KQRBN-]|O(?=[a-h1-8x]))[a-h1-8]?x?[a-h][1-8]|[a-h]x?[a-h]?[1-8]|O-O|0-0)/.test(runs[i].text) && (m[2] ? runs[i].main === runs[i - 1].main && !/^\s/.test(runs[i].text) : /^\s/.test(runs[i].text))))) continue;
    runs[i - 1].text = runs[i - 1].text.slice(0, runs[i - 1].text.length - m[1].length - m[2].length);
    runs[i].text = m[1] + m[2] + runs[i].text;
  }
  // dotted move number alone at the end of a span and the move at the start of the next ("[[14...]][[Rc8 15 h4!]]",
  // OCR text where stroke weight changes mid-way, or with a space "[[9...]][[ Bd7 10]]"): merge them,
  // otherwise the move would lose its number and the game would be lost
  for (let i = 1; i < runs.length; i++) {
    const m = /(?:^|[\s(\[;,])(\d{1,3}\s?(?:\.\.\.|…|\.))\s?$/.exec(runs[i - 1].text);
    if (!m || !/^\s?(?:(?:[KQRBN-♔-♟]|O(?=[a-h1-8x]))[a-h1-8]?x?[a-h][1-8]|[a-h]x?[a-h]?[1-8]|O-O|0-0)/.test(runs[i].text) || (/^\s/.test(runs[i].text) && !/…|\.\.\./.test(m[1]))) continue;
    runs[i - 1].text = runs[i - 1].text.slice(0, m.index + m[0].length - m[0].trimStart().length);
    runs[i].text = m[1] + runs[i].text;
  }
  // label at the end of one span and its move in the next ("and now: C11)" + "13.♘g5" bold): merge them so
  // the label is recognized just as when both are in the same span
  for (let i = 1; i < runs.length; i++) {
    const m = /(?:^|\s)([a-hA-H]\d{0,3}\))\s*$/.exec(runs[i - 1].text);
    if (!m || !/^\s*\d{1,3}\s?[.…]/.test(runs[i].text)) continue;
    runs[i - 1].text = runs[i - 1].text.slice(0, runs[i - 1].text.length - m[0].length + (m[0].length - m[0].trimStart().length));
    runs[i].text = `${m[1]} ${runs[i].text.trimStart()}`;
  }
  // Black's ellipsis rendered as ideographs in its own span between move number and move ("16" bold,
  // " 电电申", " ♕f8" bold): merge the number and ellipsis with the move
  for (let i = 1; i + 1 < runs.length; i++) {
    const m = /(?:^|\s)(\d{1,3})\s*$/.exec(runs[i - 1].text);
    if (!m || !/^\s*[㐀-鿿]{2,3}\s*$/.test(runs[i].text) || !new RegExp(String.raw`^\s*${IMG_SAN_SRC}`).test(runs[i + 1].text)) continue;
    runs[i - 1].text = runs[i - 1].text.slice(0, m.index + (m[0].length - m[0].trimStart().length));
    runs[i].text = '';
    runs[i + 1].text = `${m[1]} … ${runs[i + 1].text.trimStart()}`;
  }
  // evaluation symbols in a different font attached directly to a move ("7.Kf7" bold + "ʘ" + " 7...Kh7", "3.a5+" +
  // "-, as..."): keep with the move as if in the same span (else it became a comment and "+" of "+-" a check); not part of a word
  // («Nb1» + «→d2»)
  for (let i = 1; i < runs.length; i++) {
    const end = RUN_MOVE_END_RE.exec(runs[i - 1].text);
    if (!end) continue;
    const both = end[1] + runs[i].text;
    const m = RUN_SUFFIX_RE.exec(both)!;
    const n = m[0].length - end[1].length;
    const after = both[m[0].length] ?? runs[i + 1]?.text[0] ?? '';
    if (n <= 0 || (after && !/[\s.,;:)\]]/.test(after))) continue;
    runs[i - 1].text += runs[i].text.slice(0, n);
    runs[i].text = runs[i].text.slice(n);
  }
  for (const run of runs) {
    const s = normalizeBookText(run.text);
    const move = (sm: RegExpExecArray, num: number | null, black: boolean, dots: boolean, from: number) => {
      const check = sm[1] ? (/[#‡]/.test(sm[1]) ? ('#' as const) : ('+' as const)) : undefined;
      out.push({
        k: 'move',
        num,
        black,
        dots,
        san: sm[0].slice(0, sm[0].length - (sm[1] + sm[2] + sm[3]).length),
        ...(check ? { check } : {}),
        nags: sm[2] + sm[3],
        raw: s.slice(from, SAN_RE.lastIndex),
        main: run.main,
        ...(run.top ? { top: true } : {}),
        ...(!sm[1] && !sm[2] && sm[3].startsWith('+=') ? { plus: true as const } : {}),
      });
    };
    let i = 0;
    while (i < s.length) {
      const ch = s[i];
      if (/\s/.test(ch)) {
        let j = i;
        while (j < s.length && /\s/.test(s[j])) j++;
        out.push({ k: 'text', raw: ' ', main: run.main });
        i = j;
        continue;
      }
      if (bare && ch === '(') {
        PAREN_LABEL_TOKEN_RE.lastIndex = i;
        const lm = PAREN_LABEL_TOKEN_RE.exec(s);
        if (lm) {
          out.push({ k: 'label', name: lm[1], raw: lm[0], main: run.main });
          i = PAREN_LABEL_TOKEN_RE.lastIndex;
          continue;
        }
      }
      if ('[('.includes(ch)) {
        out.push({ k: 'open', ch, raw: ch, main: run.main });
        i++;
        continue;
      }
      if ('])'.includes(ch)) {
        out.push({ k: 'close', ch, raw: ch, main: run.main });
        i++;
        continue;
      }
      if (isBoundaryBefore(s, i)) {
        if (bare) {
          SECTION_NUM_RE.lastIndex = i;
          if (SECTION_NUM_RE.exec(s)) {
            i = SECTION_NUM_RE.lastIndex;
            continue;
          }
        }
        // a move number split in two ("19.♘c3 ♘f6 2 0.♘c2": the image reader saw a space inside "20."): the digits are
        // joined, only right after a move and when they give the number of the last numbered move or the next one
        SPLIT_NUM_RE.lastIndex = i;
        const split = SPLIT_NUM_RE.exec(s);
        if (split) {
          const n = Number(split[1] + split[2]);
          let k = out.length - 1;
          while (k >= 0 && out[k].k === 'text' && out[k].raw === ' ') k--;
          let last: number | null = null;
          for (let q = k; q >= 0 && last === null; q--) {
            const t = out[q];
            if (t.k === 'move' && t.num !== null) last = t.num;
          }
          if (k >= 0 && out[k].k === 'move' && last !== null && (n === last || n === last + 1)) {
            SAN_RE.lastIndex = SPLIT_NUM_RE.lastIndex;
            const sm = SAN_RE.exec(s);
            if (sm && isBoundaryAfter(s, SAN_RE.lastIndex)) {
              move(sm, n, Boolean(split[3]), Boolean(split[3]), i);
              i = SAN_RE.lastIndex;
              continue;
            }
          }
        }
        // "13.Nf3", "13...Nf6", "13. Nf3" (and dotless "13 ... Nf6")
        NUM_RE.lastIndex = i;
        const nm = NUM_RE.exec(s);
        if (nm) {
          SAN_RE.lastIndex = NUM_RE.lastIndex;
          const sm = SAN_RE.exec(s);
          if (sm && isBoundaryAfter(s, SAN_RE.lastIndex)) {
            move(sm, Number(nm[1]), Boolean(nm[2]), Boolean(nm[2]), i);
            i = SAN_RE.lastIndex;
            continue;
          }
        }
        // "13 Nf3" (dotless move numbers)
        if (bare) {
          NUM_BARE_RE.lastIndex = i;
          const nb = NUM_BARE_RE.exec(s);
          if (nb) {
            SAN_RE.lastIndex = NUM_BARE_RE.lastIndex;
            const sm = SAN_RE.exec(s);
            if (sm && isBoundaryAfter(s, SAN_RE.lastIndex)) {
              move(sm, Number(nb[1]), false, false, i);
              i = SAN_RE.lastIndex;
              continue;
            }
          }
        }
        // "...Nf6" (unnumbered Black move)
        DOTS_RE.lastIndex = i;
        if (DOTS_RE.exec(s)) {
          SAN_RE.lastIndex = DOTS_RE.lastIndex;
          const sm = SAN_RE.exec(s);
          if (sm && isBoundaryAfter(s, SAN_RE.lastIndex)) {
            move(sm, null, true, true, i);
            i = SAN_RE.lastIndex;
            continue;
          }
        }
        SAN_RE.lastIndex = i;
        const sm = SAN_RE.exec(s);
        if (sm && isBoundaryAfter(s, SAN_RE.lastIndex)) {
          move(sm, null, false, false, i);
          i = SAN_RE.lastIndex;
          continue;
        }
        // inline label ("White has three options: a) 18.♗h6? ... b) 18.♗e5!"); excludes "(a)", which is a bracket
        if (!bare && (i === 0 || /\s/.test(s[i - 1]))) {
          INLINE_LABEL_RE.lastIndex = i;
          const lm = INLINE_LABEL_RE.exec(s);
          if (lm) {
            out.push({ k: 'label', name: lm[1], raw: lm[0], main: run.main });
            i = INLINE_LABEL_RE.lastIndex;
            continue;
          }
        }
      }
      // prose up to the next whitespace or bracket
      let j = i + 1;
      while (j < s.length && !/[\s[\]()]/.test(s[j])) j++;
      out.push({ k: 'text', raw: s.slice(i, j), main: run.main });
      i = j;
    }
  }
  // text (comments, unmatched moves) with letters instead of figurine symbols; `san` keeps them
  // evaluation symbol separated from the move (space or newline: "15.♕xa7" / "±"): attach to the move, not prose
  for (let i = 0; i + 2 < out.length; i++) {
    const t = out[i];
    const sp = out[i + 1];
    const ev = out[i + 2];
    if (t.k !== 'move' || sp.k !== 'text' || sp.raw !== ' ' || ev.k !== 'text') continue;
    // (standalone "=" only at the end of a sentence or variation: "15.Nf3 =.", "(15.Nf3 =)", not "1.e4 = 1.d4")
    const lone = /^(=)([.,;:]*)$/.exec(ev.raw);
    const end = !out[i + 3] || out[i + 3].k === 'close';
    const m = DETACHED_RE.exec(ev.raw) ?? (lone && (lone[2] || end) ? lone : null);
    if (!m) continue;
    t.nags += m[1];
    t.raw += ` ${m[1]}`;
    out.splice(i + 1, 2, ...(m[2] ? [{ k: 'text' as const, raw: m[2], main: ev.main }] : []));
  }
  // prefix symbol before a move ("⌓ 15.Nf3", "(⌓ 15.Nf3)"): attach to the move (its text keeps it if omitted from the tree);
  // "∆ Ng5" (idea of the played move) stays prose, otherwise Ng5 would be parsed as the opponent's reply. A symbol
  // attached to the end of the previous move ("d5≤ 3.Nc3") is not a prefix: there "≤" is usually a misread arrow (⇄)
  // from OCR. Keep it in that move's text without a NAG so the move order does not break
  for (let i = 0; i + 2 < out.length; i++) {
    const t = out[i];
    const sp = out[i + 1];
    const mv = out[i + 2];
    if (t.k !== 'text' || sp.k !== 'text' || sp.raw !== ' ' || mv.k !== 'move') continue;
    const prev = out[i - 1];
    if (Object.hasOwn(PREFIX_NAGS, t.raw) && prev?.k === 'move') {
      prev.raw += t.raw;
      out.splice(i, 1);
    } else if (Object.hasOwn(PREFIX_NAGS, t.raw)) {
      mv.pre = t.raw;
      mv.raw = `${t.raw} ${mv.raw}`;
      out.splice(i, 2);
    } else if (IDEA_RE.test(t.raw)) out.splice(i, 3, { k: 'text', raw: `${t.raw} ${mv.raw}`, main: t.main });
  }
  for (const t of out) if (PUA_RE.test(t.raw)) t.raw = glyphShown(t.raw);
  return out;
}

const upcomingCache = new WeakMap<BookParagraph, Token[]>();
/** Tokens of an upcoming paragraph (cached once per paragraph, checked by each main-line move). */
function upcomingTokens(p: BookParagraph, bare: boolean): Token[] {
  let t = upcomingCache.get(p);
  if (!t) upcomingCache.set(p, (t = tokenize(p.runs, bare)));
  return t;
}

/** Post-move symbols mapped to NAGs; side-specific ones (initiative, attack, etc.) depend on who played the move. */
export function nagsOf(s: string, white: boolean): number[] {
  const out: number[] = [];
  let rest = s;
  const take = (re: RegExp, n: number | ((w: boolean) => number)) => {
    const m = re.exec(rest);
    if (m && m.index === 0) {
      out.push(typeof n === 'number' ? n : n(white));
      rest = rest.slice(m[0].length);
      return true;
    }
    return false;
  };
  for (let guard = 0; rest && guard < 12; guard++) {
    if (
      take(/^!!/, 3) ||
      take(/^\?\?/, 4) ||
      take(/^!\?/, 5) ||
      take(/^\?!/, 6) ||
      take(/^!/, 1) ||
      take(/^\?/, 2) ||
      take(/^\+\/=/, 14) ||
      take(/^=\/\+/, 15) ||
      take(/^\+\/[-–−]/, 16) ||
      take(/^[-–−]\/\+/, 17) ||
      take(/^\+[-–−]/, 18) ||
      take(/^[-–−]\+/, 19) ||
      take(/^\+=/, 14) ||
      take(/^=\+/, 15) ||
      // "=/∞" (also "=∞", "=/~"): compensation; "⯹" is the same symbol, which no Windows font renders
      take(/^(?:=(?:\/[∞~]|∞)|[©⯹])/, (w) => (w ? 44 : 45)) ||
      take(/^[²⩲]/, 14) ||
      take(/^[³⩱]/, 15) ||
      take(/^±/, 16) ||
      take(/^[μµ∓]/, 17) ||
      take(/^[∞÷~]/, 13) ||
      take(/^[™□]/, 7) ||
      take(/^=/, 10) ||
      // ChessBase SemFig font codepoints as rendered: "‚" →, "ƒ" ↑, "„" ⇄, "‰" ⟳
      take(/^[ƒ↑]/, (w) => (w ? 36 : 37)) ||
      take(/^[‚→]/, (w) => (w ? 40 : 41)) ||
      take(/^[„⇄⇆]/, (w) => (w ? 132 : 133)) ||
      // zugzwang: applies to the side to move next (after a White move, Black: $23)
      take(/^[⊡⨀⊙ʘ]/, (w) => (w ? 23 : 22)) ||
      take(/^[⟳↻‰]/, (w) => (w ? 32 : 33)) ||
      take(/^[⊕⨁]/, (w) => (w ? 138 : 139)) ||
      take(/^N/, 146)
    )
      continue;
    rest = rest.slice(1);
  }
  return [...new Set(out)];
}

// ---------------------------------------------------------------------------
// game tree

const CAPTION_RE = /^\s*(position after|(?:analysis )?diagram|θέση μετά|stellung nach)\b:?/i;
/**
 * a diagram label at the start of the paragraph ("Diagram 4-3", "Diagram Ex. 3-10"): a caption only when the
 * paragraph's first numbered move is already on the line, or when it has none, `Builder.isCaption`
 */
const DIAGRAM_LABEL_RE = /^\s*(?:analysis\s+)?diagram\s+(?:ex\.?\s*)?\d/i;
/** the first numbered move of a caption paragraph */
const captionMove = (p: BookParagraph, bare: boolean) => tokenize(p.runs, bare).find((t): t is Extract<Token, { k: 'move' }> => t.k === 'move' && t.num !== null);
const LABEL_RE = /^\s*([A-Za-z]{1,2}(?:\d{1,3}[a-z]?\d?)?(?:\.\d{1,2}){0,3})\)\s+/;
/** dotless move numbers: parenthesized label ("(a) 4 b4") and section number at paragraph start ("1.41 6 Be2") */
const PAREN_LABEL_RE = /^\s*\(([A-Za-z]{1,2}(?:\d{1,2}[a-z]?)?)\)\s+/;
/** dotted label before a numbered move ("A. 8.a3", "B1. 11.f4"); OCR text only */
const DOT_LABEL_RE = /^\s*([A-Z]\d{0,2}[a-z]?)\.\s*(?=\d{1,3}\s?\.)/;
const SECTION_RE = /^\s*(\d{1,2}\.\d{1,3})\s+(?=\d{1,3}\s)/;
/** section heading: its number and first move ("1.41 6 Be2", "2.1 6 ... Bd7") */
const SECTION_TITLE_RE = /^\s*(\d{1,2}\.\d{1,3})\s+(\d{1,3}\s*(?:\.\.\.\s*)?[^\s,;:]+)/;
/** section index ("1.1 4 dxc5 1.2 4 Qg4 1.3 4 Nf3"): at least two section numbers paired with a move */
const SECTION_GUIDE_RE = /\d{1,2}\.\d{1,3}\s+\d{1,3}\s.*\s\d{1,2}\.\d{1,3}\s+\d{1,3}\s/;

class Builder {
  game: Game;
  mainTip: GameNode;
  /** end of the chapter's main line ('top' moves): the next section continues from here, not from the last section */
  topTip: GameNode;
  cursor: GameNode;
  /** nodes created or traversed by the main line */
  private mainNodes = new Set<GameNode>();
  /** non-bold commentary/refutation variations that must never steal or be promoted over the mainline */
  private proseSidelines = new WeakSet<GameNode>();

  /**
   * Section with no real moves: just one or two moves mentioned in prose (not main-line, no
   * variations: "...that will be a Sicilian if you start with 1.e4."); revert them to prose and clear the tree.
   */
  foldMentions(): void {
    const line: GameNode[] = [];
    for (let n = this.game.root; n.children.length; n = n.children[0]) {
      if (n.children.length > 1) return;
      line.push(n.children[0]);
    }
    if (!line.length || line.length > 2 || line.some((n) => this.mainNodes.has(n)) || this.exercise || this.fromImage) return;
    if (!this.game.root.fen.startsWith('rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR ') || !this.game.root.comment.trim()) return;
    const parts = [this.game.root.comment];
    for (const n of line) parts.push(n.preComment, `${Math.ceil(n.ply / 2)}${n.ply % 2 ? '.' : '…'}${n.san}`, n.comment);
    this.game.root.comment = parts.filter((t) => t.trim()).join(' ');
    this.game.root.children = [];
  }
  /** all nodes in creation order (for full-tree search) */
  private order: GameNode[] = [];
  /** lines from which the paragraph's side variations branched (reading returns there) */
  private contexts: GameNode[] = [];
  /** game labels ("A)", "A1)"): their first move and current reading position */
  labels = new Map<string, { first: GameNode; end: GameNode }>();
  /** non-main variation nodes whose text immediately carries an inline "(Game N)" reference */
  private gameRefNodes = new WeakSet<GameNode>();
  private activeLabel: string | null = null;
  /** candidate positions tried first for the opening move of a labeled paragraph */
  private hints: GameNode[] = [];
  unplaced: BookWarning[] = [];
  /** moves following the one being placed in sequence (for disambiguating a move when multiple pieces qualify) */
  private ahead: string[] = [];
  /** OCR text: main line further ahead (past comments), used by `sanIn` to choose among candidates */
  private far: (() => string[]) | undefined;
  /** OCR text: cross-paragraph continuation and probes for multi-candidate scoring in `where` */
  private crossSeq: string[] = [];
  private paraProbes: Array<{ ply: number; san: string; next?: string }> = [];
  private useUpcomingDiag = false;
  /** previous paragraph ended with a variation intro phrase ("because of:", "for example:") */
  private prevVarIntro = false;
  /** previous paragraph ended with moves (dotless books / OCR: the next paragraph may continue them) */
  private tail = false;
  /** upcoming paragraphs in the same section (for `lineAhead`); set by `parseBook` */
  upcoming: BookParagraph[] = [];
  /**
   * In digital text lacking `upcoming`: up to 4 following paragraphs until the next heading, diagram, or game,
   * used only for the first numbered move after a diagram (`settle`). Set by `parseBook`
   */
  nextParas: BookParagraph[] = [];
  /** diagram positions on the current and next page (for recovering a missing move with tied candidates) */
  pageBoards: string[] = [];
  /** dotless move numbers */
  private readonly bare: boolean;
  /**
   * dotless numbers: the alternative where a main-line paragraph's note left off, and whether the paragraph
   * ended with ":". The next paragraph continues from there if it starts lowercase or follows ":".
   */
  private resume: { at: GameNode; colon: boolean; diagram?: boolean } | null = null;
  /** dotless numbers: chapter sections ("1.41 6 Be2") and their first move, in book order */
  sections: Array<{ title: string; node: GameNode }> = [];
  /** paragraph-start labels ("A", "A21", "B1": sections, not inline prose references like "A) 6.♘f3 and B) 6.♗g5") */
  labelNames = new Set<string>();
  /** earlier games in the book, most recent first (for mid-game section starts, `seedLine`) */
  seeds: Game[] = [];
  /** starting position ply (game from diagram): move numbers in the text count from here */
  private base = 0;
  get basePly(): number {
    return this.base;
  }
  /** game from diagram: side to move and move number are inferred from the first move in the text */
  private lazy: { placement: string; turn: 'w' | 'b' | null; fen?: string } | null = null;
  get hasLazyFen(): boolean {
    return this.lazy !== null;
  }
  /** named player game (`withPlayers`): never insert null moves ("--") */
  isPlayerGame = false;
  /** set once a named player game has received an explicit standalone result paragraph ("1-0", "0-1", "1/2-1/2") */
  private gameEnded = false;
  /** nodes created or touched while parsing a cited foreign miniature inside a player game's commentary */
  citedMiniatureNodes = new Set<GameNode>();
  /** exercise: included in games even without a solution */
  exercise = false;
  /** image diagram at the start: following text moves (to verify its position) */
  probe: { id: number; turn: 'w' | 'b' | null; moves: ProbeMove[] } | null = null;
  /** starting position is an image diagram (recognized, not certain) */
  fromImage = false;
  /** last ply of a bold alternative demoted to a variation at the end of the previous paragraph (`demoteAlternatives`) */
  private altRun: number | null = null;
  /** chapter intro or heading section: with no moves, becomes a comment on the next game (not an unread game) */
  section = false;
  /** fullBook mode: preserve paragraph breaks (`\n\n`) inside text-only root comments */
  fullBook = false;
  /** page span seen by this builder (internal metadata for `BookResult.gamePages`) */
  startPage = 0;
  endPage = 0;
  /** moves sequentially following the move being placed (so `where` can pick a position) */
  seq: string[] = [];

  constructor(headers: Record<string, string>, bare = false) {
    this.bare = bare;
    this.game = new Game();
    Object.assign(this.game.headers, headers);
    this.mainTip = this.game.root;
    this.topTip = this.game.root;
    this.cursor = this.game.root;
    this.mainNodes.add(this.game.root);
  }

  /** Recent nodes in the tree at relative half-move `ply` (up to `limit` most recent additions). */
  recentNodesAt(ply: number, limit = 250): GameNode[] {
    const out: GameNode[] = [];
    const minIdx = Math.max(0, this.order.length - limit);
    if (ply === 0) out.push(this.game.root);
    for (let i = this.order.length - 1; i >= minIdx; i--) {
      const n = this.order[i];
      if (n.ply === ply) out.push(n);
    }
    return out;
  }

  /** Anchor this builder directly at an exact known FEN (used by endnote subtree parsing). */
  anchorAt(fen: string): boolean {
    try {
      const pos = Position.fromFen(fen);
      this.lazy = null;
      this.reset(pos.fen());
      return true;
    } catch {
      return false;
    }
  }

  /** The game starts from a diagram position (while it has no moves). */
  startFrom(placement: string, turn: 'w' | 'b' | null, fen?: string): boolean {
    // reject non-chess / decorative diagrams (> 1 K, > 1 k, > 32 pieces, pawn on 1st/8th rank)
    // and corrupted OCR diagrams where BOTH kings are simultaneously in check (`!hasLegalTurn`)
    if (!isValidDiagramPlacement(placement) || !hasLegalTurn(placement)) return false;
    let initSide: 'w' | 'b' = turn ?? 'w';
    let initFen: string;
    try {
      const f = fen?.split(' ');
      const initNum = f && f.length >= 6 ? Math.max(1, Number(f[5]) || 1) : 1;
      initFen = f && f.length >= 4 && f[0] === placement && f[1] === initSide ? `${placement} ${initSide} ${f[2]} ${f[3]} 0 ${initNum}` : diagramFen(placement, initSide, initNum);
      Position.fromFen(initFen);
      // Auto-flip w <-> b if opponent's king is illegally in check while the opposite turn is legal
      if (oppKingInCheck(initFen)) {
        const altSide: 'w' | 'b' = initSide === 'w' ? 'b' : 'w';
        const altFen = diagramFen(placement, altSide, initNum);
        if (!oppKingInCheck(altFen)) {
          initSide = altSide;
          initFen = altFen;
        } else {
          return false;
        }
      }
    } catch {
      return false;
    }
    this.lazy = { placement, turn: turn === null || initSide !== turn ? initSide : turn, fen };
    this.reset(initFen);
    return true;
  }

  /**
   * FEN of the diagram position for this side to move: castling, en passant, and move number from the exact position
   * (`BookDiagram.fen`) when it matches, otherwise from the pieces; the text move number (`num`) takes precedence.
   */
  private lazyFen(placement: string, side: 'w' | 'b', num: number | null): string {
    const f = this.lazy?.fen?.split(' ');
    if (f && f.length >= 4 && f[0] === placement && f[1] === side) return `${placement} ${side} ${f[2]} ${f[3]} 0 ${num ?? Math.max(1, Number(f[5]) || 1)}`;
    return diagramFen(placement, side, num ?? 1);
  }

  get empty(): boolean {
    return !this.game.root.children.length;
  }

  /**
   * In-game diagram showing a position from one of its variations ("...60.♘g3† ♔xf4 61.h5! ♔xg3",
   * diagram, "62.♔c2! ..."): the most recent node with this position (within the last 400). The next paragraph
   * continues from there if its first move allows it (`resume`). Without a node: null (new excerpt).
   */
  /**
   * Diagram 1-2 plies after the end of the main line (moves missed during parsing, e.g. "23...O-O"
   * not in bold, with the position below): missing moves are added to the main line if unique and the
   * next numbered move in the text (`next`) continues from there. Otherwise the game split into an excerpt from the
   * diagram (the rest of the game as a second "game").
   */
  bridge(placement: string, turn: 'w' | 'b' | null, next: { num: number; black: boolean } | null): boolean {
    if (!next || this.lazy) return false;
    const tip = this.mainTip;
    const found: number[][] = [];
    const walk = (fen: string, path: number[], depth: number) => {
      const [place, side] = fen.split(' ');
      if (path.length && place === placement && (!turn || side === turn)) {
        found.push(path);
        return;
      }
      if (!depth || found.length > 1) return;
      const pos = Position.fromFen(fen);
      for (const m of pos.legalMoves()) {
        const p2 = Position.fromFen(fen);
        p2.makeMove(m);
        walk(p2.fen(), [...path, m], depth - 1);
      }
    };
    try {
      walk(tip.fen, [], 2);
    } catch {
      return false;
    }
    if (found.length !== 1) return false;
    const path = found[0];
    if ((next.num - 1) * 2 + (next.black ? 2 : 1) - this.base !== tip.ply + path.length + 1) return false;
    let n = tip;
    for (const m of path) n = this.play(n, m, true);
    this.cursor = n;
    return true;
  }

  atPlacement(placement: string, turn: 'w' | 'b' | null): GameNode | null {
    for (let i = this.order.length - 1; i >= Math.max(0, this.order.length - 400); i--) {
      const n = this.order[i];
      const [board, side] = n.fen.split(' ');
      if (board !== placement || (turn && side !== turn)) continue;
      if (!this.mainNodes.has(n)) this.resume = { at: n, colon: false, diagram: true };
      return n;
    }
    return null;
  }

  /** Most recent node in the active tree within `maxDiff` squares of `placement` (preferring exact 0 diff). */
  nearPlacement(placement: string, turn: 'w' | 'b' | null, maxDiff = 1): GameNode | null {
    let best: GameNode | null = null;
    let bestD = maxDiff + 1;
    for (let i = this.order.length - 1; i >= Math.max(0, this.order.length - 400); i--) {
      const n = this.order[i];
      const [board, side] = n.fen.split(' ');
      if (turn && side !== turn) continue;
      const d = squaresApart(board, placement);
      if (d < bestD) {
        best = n;
        bestD = d;
        if (d === 0) break;
      }
    }
    if (best && !this.mainNodes.has(best)) this.resume = { at: best, colon: false, diagram: true };
    return best;
  }

  /**
   * A mark in the text naming the exercise's board ("Diagram 18-4"), in a game played from move 1: the game is there,
   * so the text goes on from that node, also on the main line after a paragraph that ended in a variation
   * ("7...♕xf6? (7...gxf6)", "Diagram 18-4", "8.♗g5!").
   */
  markAt(placement: string, turn: 'w' | 'b' | null): boolean {
    const n = this.atPlacement(placement, turn);
    if (!n) return false;
    if (this.mainNodes.has(n)) this.resume = { at: n, colon: false, diagram: true };
    return true;
  }

  private reset(fen: string): void {
    const headers = this.game.headers;
    // (the text before the diagram, e.g. a section intro, is kept: all of it used to be lost)
    const lead = this.game.root.children.length ? '' : this.game.root.comment;
    this.game = new Game(fen);
    Object.assign(this.game.headers, headers);
    this.game.root.comment = lead;
    this.mainTip = this.topTip = this.cursor = this.game.root;
    this.mainNodes = new Set([this.game.root]);
    this.order = [];
    this.contexts = [this.game.root];
    const f = fen.split(' ');
    this.base = (Math.max(1, Number(f[5]) || 1) - 1) * 2 + (f[1] === 'b' ? 1 : 0);
  }

  /** The first move after a diagram sets the FEN (side to move, move number) if legal there. */
  private settle(t: Extract<Token, { k: 'move' }>, next?: Extract<Token, { k: 'move' }>, adjacent = true): boolean | 'text' {
    const lazy = this.lazy;
    if (!lazy || !this.empty) return false;
    // unnumbered move before the first numbered one: usually a prose move ("Black threatens ...♔c5, so the first
    // move is forced: 1 ♘c7+!" or a name misparsed as a move). The position is set from the first numbered
    // move and this one stays text; unless it is the move right before it ("...♔c5 2 ♔b7", with no prose in between)
    if (t.num === null && next && next.num !== null) {
      try {
        const before = next.black ? next.num : next.num - 1;
        if ((adjacent || !this.fromImage) && before >= 1) {
          const fen = this.lazyFen(lazy.placement, next.black ? 'w' : 'b', before);
          const pos = Position.fromFen(fen);
          const m = sanIn(pos, t.san);
          if (m) {
            pos.makeMove(m);
            if (sanIn(pos, next.san)) {
              this.reset(fen);
              this.lazy = null;
              return true;
            }
          }
        }
        const fen = this.lazyFen(lazy.placement, next.black ? 'b' : 'w', next.num);
        if (sanIn(Position.fromFen(fen), next.san)) {
          this.reset(fen);
          this.lazy = null;
          return 'text';
        }
      } catch {
        // invalid position: same as before
      }
    }
    const sides: Array<'w' | 'b'> = t.num !== null ? [t.black ? 'b' : 'w'] : lazy.turn ? [lazy.turn, lazy.turn === 'w' ? 'b' : 'w'] : ['w', 'b'];
    for (const side of sides) {
      const pl = swapColors(lazy.placement, side);
      const num = t.num ?? 1;
      let fen = this.lazyFen(pl, side, t.num);
      let ok = false;
      try {
        ok = sanIn(Position.fromFen(fen), t.san) !== 0;
      } catch {
        ok = false;
      }
      if (!ok) {
        const ep = epDiagramFen(pl, side, num, t.san);
        if (!ep) continue;
        fen = ep;
      }
      this.reset(fen);
      this.lazy = null;
      return true;
    }
    return false;
  }

  /** Move `san` at ply `ply` is played on the chapter line (main line or sections line). */
  fitsLine(ply: number, san: string): boolean {
    for (const tip of [this.topTip, this.mainTip]) {
      const n = this.ancestorAt(tip, ply - 1);
      if (n && this.legal(n, san)) return true;
    }
    return false;
  }

  /**
   * Does the text after a diagram continue this game, or start from the diagram position? Counts how many of the
   * following moves (up to the heading or next diagram) play sequentially, with continuous numbering,
   * from the end of the main line (or cursor), vs. from the diagram position.
   */
  runsAfter(ps: BookParagraph[], placement: string, turn: 'w' | 'b' | null): { tip: number; diagram: number } {
    const toks: Array<Extract<Token, { k: 'move' }>> = [];
    // the caption below the diagram ("Position after: 19...h5!?") gives the move leading to its position, not a move
    // that follows: both sequences count from the text after it. Otherwise neither played (the caption move
    // does not play in the diagram position nor after itself), and a diagram with a single misread square
    // used to start an excerpt from its wrong position, taking the whole following variation with it.
    let cap: Extract<Token, { k: 'move' }> | null = null;
    // (unnumbered moves of a prose paragraph before the first numbered move do not count when a numbered one follows:
    // "White's next move is ♕f4 and he will be fine." under an exercise diagram names a move, it does not play it.
    // When the prose move was played at the end of the previous game instead of in the diagram's position, the
    // exercise with its solution, "35...♗c2!", stayed a comment of the previous one)
    const told: Array<Extract<Token, { k: 'move' }>> = [];
    const words = (s: string) => s.match(/(?<![\p{L}\d])\p{L}{3,}(?![\p{L}\d])/gu)?.length ?? 0;
    const rawParas = ps.map((p) => (p.heading || p.diagram || this.isCaption(p) ? null : upcomingTokens(p, this.bare)));
    const hasNumberedAfter = (piIdx: number, tokIdx: number): boolean => {
      const curRaw = rawParas[piIdx];
      if (curRaw) {
        for (let k = tokIdx + 1; k < curRaw.length; k++) {
          const q = curRaw[k];
          if (q.k === 'move' && q.num !== null) return true;
        }
      }
      for (let pi2 = piIdx + 1; pi2 < rawParas.length; pi2++) {
        const r2 = rawParas[pi2];
        if (!r2) break;
        if (r2.some((q) => q.k === 'move' && q.num !== null)) return true;
      }
      return false;
    };
    for (let piIdx = 0; piIdx < ps.length; piIdx++) {
      const p = ps[piIdx];
      if (p.heading || p.diagram || toks.length >= 40) break;
      if (this.isCaption(p)) {
        if (!toks.length && !told.length) cap ??= upcomingTokens(p, this.bare).find((t): t is Extract<Token, { k: 'move' }> => t.k === 'move' && t.num !== null) ?? null;
        continue;
      }
      const allToks = rawParas[piIdx] ?? [];
      const mv: Array<Extract<Token, { k: 'move' }>> = [];
      let beforeText = '';
      for (let ti = 0; ti < allToks.length; ti++) {
        const q = allToks[ti];
        if (q.k === 'text') {
          beforeText += q.raw;
          continue;
        }
        if (q.k === 'move') {
          if (!toks.length && !mv.length && isDiagramThreatMove(beforeText) && hasNumberedAfter(piIdx, ti)) {
            beforeText += q.raw;
            continue;
          }
          mv.push(q);
          beforeText += q.raw;
        }
      }
      if (!toks.length && mv.length && mv.every((t) => t.num === null) && words(p.text) >= 2) {
        told.push(...mv);
        continue;
      }
      for (const t of mv) if (toks.length < 40) toks.push(t);
    }
    if (told.length && !toks.some((t) => t.num !== null)) toks.splice(0, toks.length, ...[...told, ...toks].slice(0, 40));
    // (not bare unnumbered squares at the start: "a weakness on d5 and pressure on f7" look like pawn moves)
    while (toks.length && toks[0].num === null && /^[a-h][1-8]$/.test(toks[0].san)) toks.shift();
    const abs = (t: Extract<Token, { k: 'move' }>) => (t.num === null ? null : (t.num - 1) * 2 + (t.black ? 2 : 1));
    const run = (fen: string, ply: number | null, lead: Extract<Token, { k: 'move' }> | null = null): number => {
      let pos: Position;
      try {
        pos = Position.fromFen(fen);
      } catch {
        return 0;
      }
      let n = 0;
      let skippingAlt = false;
      for (const t of lead ? [lead, ...toks] : toks) {
        const at = abs(t);
        if (skippingAlt) {
          if (at !== null && ply !== null && at === ply + 1) {
            skippingAlt = false;
          } else {
            continue;
          }
        }
        if (at !== null && ply !== null && at !== ply + 1) {
          if (n >= 1 && at === ply) {
            // Immediate inline alternative after the move just played (e.g. "7.Be3 7.Bg5?! Qxg5 ... 7...a6"):
            // skip the alternative moves until the mainline resumes at `ply + 1`.
            skippingAlt = true;
            continue;
          }
          break;
        }
        const m = sanIn(pos, t.san);
        if (!m) break;
        pos.makeMove(m);
        ply = at ?? (ply === null ? null : ply + 1);
        if (++n >= 16) break;
      }
      return n;
    };
    // (from the main line and from the cursor: from the caption node when it is on their path, as in
    // `caption`; otherwise with the caption move first, for text that wrote the diagram move only there)
    const from = (start: GameNode): number => {
      if (!cap) return run(start.fen, start.ply + this.base);
      const ply = abs(cap)! - this.base;
      let n: GameNode | null = start;
      while (n && n.ply > ply) n = n.parent;
      if (n && n.ply === ply && sanKey(n.san) === sanKey(cap.san)) return run(n.fen, n.ply + this.base);
      return run(start.fen, start.ply + this.base, cap);
    };
    const tip = Math.max(from(this.mainTip), from(this.cursor));
    const side = turn ?? (toks.find((t) => t.num !== null)?.black ? 'b' : 'w');
    return { tip, diagram: run(diagramFen(placement, side), null) };
  }

  /**
   * A game that started from a diagram and has no moves yet: the moves that follow (up to the heading or the next
   * diagram) play from the diagram's position, and at least as many as from the start position? (a tie goes to the
   * diagram: a piece symbol that was not read also accepts another piece, "1.?c3" is ♗c3 in the diagram and ♘c3 in
   * the start position)
   */
  playsFromDiagram(ps: BookParagraph[]): boolean {
    if (!this.empty || !this.lazy) return false;
    const { tip, diagram } = new Builder({}, this.bare).runsAfter(ps, this.lazy.placement, this.lazy.turn);
    return diagram > 0 && diagram >= tip;
  }

  /**
   * Does the main line continue further down from its end (or in a labeled ancestor branch, e.g. "A) 6.Bf4")?
   * Diagram in a subvariation position not yet in the tree: the variation goes into an excerpt and the game
   * waits for its main line ("8.c3 d5 ... 10.cxd5 ♗f5", diagram, "11.♕b5 ...", and then "9.e3").
   * With `diagram`, not when more of the following main line plays from the diagram position.
   */
  mainResumes(ps: BookParagraph[], diagram?: { placement: string; turn: 'w' | 'b' | null }): boolean {
    // (only when there are other moves before it, i.e. the diagram's variation; otherwise it is the first move of a
    // new example starting from the diagram position)
    let before = 0;
    let boldSkipped = 0;
    const tipBoard = this.mainTip.fen.split(' ')[0];
    const curBoard = this.cursor.fen.split(' ')[0];
    for (const [k, p] of ps.entries()) {
      if (p.heading) return false;
      if (p.diagram) {
        if (before > 0 && (p.diagram.placement === tipBoard || p.diagram.placement === curBoard)) return true;
        continue;
      }
      const txt = p.text.replace(/\s+/g, ' ').trim();
      if (PLAYERS_RE.test(txt) || /^game\s+\d{1,3}\b/i.test(txt)) return false;
      const all = upcomingTokens(p, this.bare);
      const first = all.find((q) => q.k !== 'text' || q.raw.trim());
      const toks = all.filter((q): q is Extract<Token, { k: 'move' }> => q.k === 'move');
      const t = toks.find((q) => q.main && q.num !== null);
      if (!t) {
        before += toks.length;
        continue;
      }
      if (t.num === 1 && !t.black) return false;
      if (before + toks.indexOf(t) > 0 && this.continuesMain(p, true)) return !diagram || !this.mainFitsDiagram(ps.slice(k), diagram.placement, diagram.turn);
      // new labeled section ("A1)", "C1)") that does not attach to the tree: the text entered another branch, not a detour
      if (first?.k === 'label') return false;
      // only in an active tree from the start (`!fromImage`), at most 1 bold paragraph of the same subvariation before returning
      if (this.fromImage || ++boldSkipped > 1) return false;
      before += toks.length;
    }
    return false;
  }

  /**
   * Do more of the bold moves in `ps`, starting from the first numbered one, play from the diagram position than
   * from the end of the main line? Then it is the diagram's line and the game does not wait: image OCR text
   * where columns get mixed up, the start of a study with only "7.g4?" of a variation, the diagram after
   * "6...♔a3" and below it "7.g3!! ... 7...♔a4!?" (7.g3 also plays at the start of the study, 7...♔a4 only in the
   * diagram). Only when their first move continues the end, not a labeled ancestor.
   */
  private mainFitsDiagram(ps: BookParagraph[], placement: string, turn: 'w' | 'b' | null): boolean {
    const toks: Array<Extract<Token, { k: 'move' }>> = [];
    for (const p of ps) {
      if (p.heading || p.diagram || toks.length >= 8) break;
      for (const t of upcomingTokens(p, this.bare)) if (t.k === 'move' && t.main && (toks.length || t.num !== null) && toks.length < 8) toks.push(t);
    }
    const abs = (t: Extract<Token, { k: 'move' }>) => (t.num === null ? null : (t.num - 1) * 2 + (t.black ? 2 : 1));
    const end = this.mainTip.ply + this.base;
    if (!toks.length || abs(toks[0]) !== end + 1) return false;
    const run = (fen: string, ply: number | null): number => {
      let pos: Position;
      try {
        pos = Position.fromFen(fen);
      } catch {
        return 0;
      }
      let n = 0;
      for (const t of toks) {
        const at = abs(t);
        if (at !== null && ply !== null && at !== ply + 1) break;
        const m = sanIn(pos, t.san);
        if (!m) break;
        pos.makeMove(m);
        ply = at ?? (ply === null ? null : ply + 1);
        n++;
      }
      return n;
    };
    return run(diagramFen(placement, turn ?? (toks[0].black ? 'b' : 'w')), null) > run(this.mainTip.fen, end);
  }

  /** The first numbered main-line move (bold) in paragraph `p` continues the end of the main line (or a labeled ancestor of it). */
  continuesMain(p: BookParagraph, allowAncestor = false): boolean {
    const toks = upcomingTokens(p, this.bare);
    const t = toks.find((q): q is Extract<Token, { k: 'move' }> => q.k === 'move' && q.main && q.num !== null);
    if (!t || (t.num === 1 && !t.black)) return false;
    const ply = (t.num! - 1) * 2 + (t.black ? 2 : 1) - this.base;
    if (ply === this.mainTip.ply + 1 && this.legal(this.mainTip, t.san) > 0) return true;
    if (!allowAncestor || this.base > 0 || ply < 3 || ply > this.mainTip.ply) return false;
    const first = toks.find((q) => q.k !== 'text' || q.raw.trim());
    return first?.k === 'label' && this.fitsLine(ply, t.san);
  }

  /** Does the paragraph return to a sibling branch of the tree (its first move is earlier than the detour base, so it cannot play in the excerpt)? */
  returnsFromDetour(p: BookParagraph, detourBase: number): boolean {
    if (detourBase <= this.base + 1) return false;
    const toks = upcomingTokens(p, this.bare);
    const first = toks.find((q) => q.k !== 'text' || q.raw.trim());
    if (!first || first.k !== 'move' || first.num === null || first.num < 2) return false;
    const rel = (first.num - 1) * 2 + (first.black ? 2 : 1) - this.base;
    return rel >= (this.base ? 1 : 3) && rel <= detourBase - this.base && rel <= this.mainTip.ply + 1 && this.fitsLine(rel, first.san);
  }

  /** Is White's move `san` playable in the game's start position, as "1."? (as the parser would read it there) */
  playsFirst(san: string): boolean {
    const fen = this.game.root.fen;
    if (fen.split(' ')[1] !== 'w') return false;
    try {
      return sanIn(Position.fromFen(fen), san) !== 0;
    } catch {
      return false;
    }
  }

  /** Does the first numbered move of `p` play in a diagram position not yet finalized (`lazy`)? */
  acceptsLazy(p: BookParagraph): boolean {
    const lazy = this.lazy;
    if (!lazy || !this.empty) return false;
    const t = upcomingTokens(p, this.bare).find((q): q is Extract<Token, { k: 'move' }> => q.k === 'move' && q.num !== null);
    if (!t) return false;
    const side: 'w' | 'b' = t.black ? 'b' : 'w';
    try {
      return sanIn(Position.fromFen(diagramFen(swapColors(lazy.placement, side), side, t.num!)), t.san) > 0;
    } catch {
      return false;
    }
  }

  private legal(node: GameNode, san: string, check?: '+' | '#'): number {
    try {
      return sanIn(Position.fromFen(node.fen), san, this.ahead, this.far, check);
    } catch {
      return 0;
    }
  }

  /**
   * Section starting mid-game without the opening moves (e.g. "...after 2 Nf3, which is 2...d5"): the main line
   * of a previous game up to the ply before it, where
   * the move and the most following moves play (ties broken by the most recent game).
   */
  private seedLine(ply: number, san: string, seq: string[], minFollow = 0): GameNode[] | null {
    let best: GameNode[] | null = null;
    let most = -1;
    for (const g of this.seeds) {
      if (g.root.fen !== this.game.root.fen) continue;
      let n = g.root;
      const path: GameNode[] = [];
      while (n.children[0] && n.ply < ply - 1) path.push((n = n.children[0]));
      if (n.ply !== ply - 1) continue;
      const m = this.legal(n, san);
      if (!m) continue;
      let k = 0;
      try {
        const pos = Position.fromFen(n.fen);
        pos.makeMove(m);
        k = playable(pos, seq, !ocrText && !letterCipher);
      } catch {
        continue;
      }
      if (k < minFollow) continue;
      if (k > most) [best, most] = [path, k];
    }
    return best;
  }

  /** Is `san` legal after move `move` from node `parent`? */
  /** The unique legal move from `node` after which `san` is legal (otherwise 0). */
  /**
   * Missing move (bad text or OCR that skipped a word): the legal move after which the
   * most subsequent moves in the sequence (`san` and `ahead`) play; only if unique and at least `min` play.
   */
  private gapMove(node: GameNode, san: string, ahead: string[] = [], min = 1): number {
    if (1 + ahead.length < min) return 0;
    let root: Position;
    try {
      root = Position.fromFen(node.fen);
    } catch {
      return 0;
    }
    const seq = [san, ...ahead];
    const scored = root.legalMoves().map((m) => {
      const q = root.clone();
      q.makeMove(m);
      return { m, n: playable(q, seq, true) };
    });
    const most = Math.max(0, ...scored.map((s) => s.n));
    if (most < min) return 0;
    const tops = scored.filter((s) => s.n === most);
    if (tops.length === 1) return tops[0].m;
    // multiple ties (e.g. any ♘f3 move before "9...♘d6 10.♗xb7"): the one reaching a position of a diagram on the
    // page ("2b: after 11 ♕f3", ♘ on e5), if it matches clearly better than the others
    if (!this.pageBoards.length) return 0;
    // (for each diagram, the closest position in the sequence; diagrams ordered by relevance, closest matches to the line
    // first: when candidates tie, the next one decides; unrelated diagrams and recognition errors do not count)
    const near = tops.map(({ m }) => {
      const q = root.clone();
      q.makeMove(m);
      const at = [q.fen().split(' ')[0]];
      for (const s of seq.slice(0, most)) {
        try {
          q.makeMove(sanIn(q, s));
        } catch {
          break;
        }
        at.push(q.fen().split(' ')[0]);
      }
      return { m, per: this.pageBoards.map((b) => Math.min(...at.map((pl) => placementDiff(pl, b)))) };
    });
    const boards = this.pageBoards.map((_, k) => k).sort((a, b) => Math.min(...near.map((x) => x.per[a])) - Math.min(...near.map((x) => x.per[b])));
    for (const k of boards) {
      const by = [...near].sort((a, b) => a.per[k] - b.per[k]);
      // (diagram too far from every position in the line: belongs to another game)
      if (by[0].per[k] > 16) break;
      // a one-square difference can be a recognition error (♕ for ♘): require two
      if (by[1].per[k] - by[0].per[k] >= 2) return by[0].m;
    }
    return 0;
  }

  /**
   * Unplaced move sequence: the most recent tree node (within the last 400, at the ply
   * before it) where at least 3 of them play in sequence; attaches there as a variation so it can be played on the
   * board rather than remaining plain text.
   */
  private anchor(ply: number, seq: string[]): { parent: GameNode; move: number } | null {
    if (seq.length < 3) return null;
    for (let i = this.order.length - 1; i >= Math.max(-1, this.order.length - 400); i--) {
      const n = i < 0 ? this.game.root : this.order[i];
      if (n.ply !== ply - 1) continue;
      let pos: Position;
      try {
        pos = Position.fromFen(n.fen);
      } catch {
        // (illegal diagram position, e.g. missing a king)
        continue;
      }
      let first = 0;
      try {
        first = sanIn(pos.clone(), seq[0]);
      } catch {
        first = 0;
      }
      if (first && playable(pos, seq) >= 3) return { parent: n, move: first };
    }
    return null;
  }

  /** After White's move `node` (not check), White's move `san` plays if Black "passes". */
  private nullFits(node: GameNode, san: string): boolean {
    try {
      const pos = Position.fromFen(node.fen);
      if (pos.turn !== BLACK || node.isRoot || node.move & F_NULL) return false;
      const m = pos.parseSan('--');
      if (!m) return false;
      pos.makeMove(m);
      return sanIn(pos, san) !== 0;
    } catch {
      return false;
    }
  }

  private legalAfter(parent: GameNode, move: number, san: string): boolean {
    try {
      const pos = Position.fromFen(parent.fen);
      pos.makeMove(move);
      return sanIn(pos, san) !== 0;
    } catch {
      return false;
    }
  }

  /** Further down the main line (book's main-line moves), at ply `ply`. */
  private mainAt(node: GameNode, ply: number): GameNode | null {
    let n: GameNode | undefined = node;
    while (n && n.ply < ply) n = n.children.find((c) => this.mainNodes.has(c));
    return n && n.ply === ply ? n : null;
  }

  private ancestorAt(node: GameNode, ply: number): GameNode | null {
    let n: GameNode | null = node;
    while (n && n.ply > ply) n = n.parent;
    return n && n.ply === ply ? n : null;
  }

  /** The chapter main-line move at its position along that line (null: does not fit there). */
  private topSpot(ply: number, san: string, check?: '+' | '#'): { parent: GameNode; move: number } | null {
    const n = this.ancestorAt(this.topTip, ply - 1);
    const m = n ? this.legal(n, san, check) : 0;
    return n && m ? { parent: n, move: m } : null;
  }

  /** The node where a numbered move goes (its parent) and the move; null if it fits nowhere. */
  private where(ply: number, san: string, main: boolean, global = false, back = false, free = false, check?: '+' | '#'): { parent: GameNode; move: number } | null {
    const tries: GameNode[] = [];
    const add = (n: GameNode | null) => {
      if (n && !tries.includes(n)) tries.push(n);
    };
    // image OCR text: when a digression spans multiple paragraphs/diagrams (`contexts` was reset),
    // the immediately preceding sibling move still awaiting a reply (0 children, while the current one is already analyzed) takes priority
    const addWaiting = (anc: GameNode | null) => {
      if (!imageText || !anc?.parent || !anc.children.length) return;
      const sibs = anc.parent.children;
      const idx = sibs.indexOf(anc);
      if (idx > 0 && !sibs[idx - 1].children.length) add(sibs[idx - 1]);
      // if an older main-line sibling is still pending (0 children, e.g. 14.f4 before 14.g3 and 14.h3), include it too
      for (let j = idx - 2; j >= 0; j--) if (!sibs[j].children.length && (sibs[j] === this.mainTip || this.mainNodes.has(sibs[j]))) add(sibs[j]);
    };
    if (main) {
      for (const h of this.hints) add(this.ancestorAt(h, ply - 1));
      // (or further down in the main line, when reading returned to an earlier move of it: "1.e4 Normal. … 2.♘c3" after
      // the "1.e4 c5" at the start of the chapter)
      const mainAnc = this.ancestorAt(this.mainTip, ply - 1) ?? this.mainAt(this.mainTip, ply - 1);
      add(mainAnc);
      if (back) addWaiting(mainAnc);
      const isGameRefNode = (n: GameNode | null) =>
        Boolean(n && !this.mainNodes.has(n) && (this.gameRefNodes.has(n) || INLINE_GAME_REF_RE.test(n.comment)));
      // (the main-line move before it lost its bold styling: its end continuations in the
      // order they were written, before the line currently being read; the first is usually the game move, the others
      // alternatives ("7...g6 … 7...♗g4 is the main line…", then "8.h3": not 7...♗g4 8.h3))
      if (this.mainTip.ply === ply - 2) {
        const plainKids = this.mainTip.children.filter((c) => !isGameRefNode(c));
        const refKids = this.mainTip.children.filter((c) => isGameRefNode(c));
        for (const c of plainKids) add(c);
        if (imageText) for (const c of refKids) add(c);
      }
      // (and where we are reading, if the following sequence is only played there: "9.♘xc4⩲ 9.dxc4 is also possible … 9…♖e8
      // 10.♘f1" = the bold continuation of the alternative 9.dxc4). Never let an inline "(Game N)" prose alternative
      // steal a bold continuation that is already legal on `mainAnc` (e.g. "and 5...e6 (Game 20). 6 Bc4" -> prefers 5...d6).
      const mainReady = Boolean(mainAnc && this.legal(mainAnc, san, check));
      // In a named player game, when a bold main-line move is already legal directly at `mainTip`
      // (and its immediate continuation also plays there), never let a non-bold sideline at `cursor` steal it.
      const mainTipLocked = Boolean(
        this.isPlayerGame &&
          mainReady &&
          mainAnc === this.mainTip &&
          (!this.seq.length || (() => {
            const m = this.legal(this.mainTip, san, check);
            return Boolean(m && this.legalAfter(this.mainTip, m, this.seq[0]));
          })()),
      );
      if (this.seq.length && !mainTipLocked) {
        const curIsRef = isGameRefNode(this.cursor);
        if (this.cursor.ply === ply - 1 && !(mainReady && curIsRef)) add(this.cursor);
        const anc = this.ancestorAt(this.cursor, ply - 1);
        if (!(mainReady && (curIsRef || isGameRefNode(anc)))) {
          if (back) addWaiting(anc);
          add(anc);
        }
      }
    } else {
      for (const h of this.hints) add(this.ancestorAt(h, ply - 1));
      // continuation of the line being read; otherwise returning from a sideline ("…after 6...Nxc3 7.bxc3!? … 7.Bxc3")
      if (this.cursor.ply === ply - 1) add(this.cursor);
      // (not inside brackets: there the first move is an alternative to the line being read)
      if (back) for (let i = this.contexts.length - 1; i >= 0; i--) if (this.contexts[i].ply === ply - 1) add(this.contexts[i]);
      // the line being read, the lines where sidelines started, the main line
      const anc = this.ancestorAt(this.cursor, ply - 1);
      if (back) addWaiting(anc);
      add(anc);
      for (let i = this.contexts.length - 1; i >= 0; i--) add(this.ancestorAt(this.contexts[i], ply - 1));
      add(this.ancestorAt(this.mainTip, ply - 1));
    }
    // `parseSan` also accepts "♘xh4" for "♘h4": where "x" does not match, only if it fits nowhere else (the variation
    // "21.♘xh4" goes where there is a piece on h4, not to the most recent line where h4 is empty)
    // (the "x" of a non-capture move: not in a plain-text book, "♗xe6" is not "♗e6"; except for
    // an image-diagram position, where the captured piece might be missing)
    const strict = !ocrText && !letterCipher && !this.fromImage;
    // (a move in long algebraic: the "x" is in its text, behind the symbol; "f4xe5" is a capture; "bc3"/"de5" is a short pawn capture)
    const long = descText.get(PUA_RE.exec(san)?.[0] ?? '');
    const takes = long?.[0] === '@' ? long.includes('x') : san.includes('x') || (/^[a-h][a-h][1-8]/.test(san) && adjacentFiles(san[0], san[1]));
    // how many of the immediately following moves are playable after this one
    const fit = (n: GameNode, m: number): number => {
      if (!this.seq.length) return 0;
      try {
        const pos = Position.fromFen(n.fen);
        pos.makeMove(m);
        return playable(pos, this.seq, strict);
      } catch {
        return 0;
      }
    };
    // among candidate spots (in priority order), the one where the most following moves are playable
    //; first on a tie. `need`: at least this many (for tree-wide search)
    const search = (nodes: Iterable<GameNode>, need = 0, max = Infinity, inTries = true) => {
      if (!imageText) {
        let loose: { parent: GameNode; move: number } | null = null;
        let looseMost = -1;
        let best: { parent: GameNode; move: number } | null = null;
        let most = -1;
        let seen = 0;
        for (const n of nodes) {
          if (++seen > max) break;
          const m = this.legal(n, san, check);
          if (!m) continue;
          // (a book that omits "x" altogether, "17…♖a8" = ♖xa8: capture without "x" is its normal notation)
          if (Boolean(m & F_CAPTURE) === takes || (shortCaptures && !takes)) {
            const k = fit(n, m);
            if (k >= need && k > most) [best, most] = [{ parent: n, move: m }, k];
            if (best && most >= this.seq.length) break;
            continue;
          }
          if (takes && strict) continue;
          const k = fit(n, m);
          if (k >= need && k > looseMost) [loose, looseMost] = [{ parent: n, move: m }, k];
        }
        return best ?? loose;
      }
      // image text: keep all (up to 8) parents achieving the maximum `kLocal` (≥ `need`),
      // never short-circuiting the search before a better `kLocal` is found; on a tie of ≥ 2 candidates,
      // run `scoreImageCands` (cross-paragraph + probes + diagram + waiting mainTip + exact check).
      let loose: { parent: GameNode; move: number } | null = null;
      let topCands: Array<{ parent: GameNode; move: number }> = [];
      let maxK = -1;
      let seen = 0;
      for (const n of nodes) {
        if (++seen > max) break;
        const m = this.legal(n, san, check);
        if (!m) continue;
        if (Boolean(m & F_CAPTURE) === takes || (shortCaptures && !takes)) {
          const k = fit(n, m);
          if (k >= need) {
            if (k > maxK) {
              maxK = k;
              topCands = [{ parent: n, move: m }];
            } else if (k === maxK && topCands.length < 8) {
              topCands.push({ parent: n, move: m });
            }
            if (maxK >= this.seq.length && topCands.length >= 8) break;
          }
          continue;
        }
        if (takes && strict) continue;
        if (fit(n, m) >= need) loose ??= { parent: n, move: m };
      }
      if (!topCands.length) return loose;
      if (topCands.length === 1) return topCands[0];
      return this.scoreImageCands(topCands, ply, maxK, strict, check, inTries, san) ?? topCands[0];
    };
    // (otherwise across the whole tree, most recent node first, e.g. "A1)" inside another variation): a move sequence only
    // where its continuation is also playable (up to 2 moves); otherwise it got stuck in whichever unrelated variation happened to have
    // its first move legal
    const need = Math.min(2, this.seq.length);
    const recentPool = () => {
      const skipMateBranch = main && this.isPlayerGame && this.mainNodes.size >= 4;
      if (!skipMateBranch) return this.recent(ply - 1, tries);
      const filtered: GameNode[] = [];
      for (const n of this.recent(ply - 1, tries)) {
        if (!this.mainNodes.has(n) && (n.san.endsWith('#') || n.children.some((c) => c.san.endsWith('#')))) continue;
        filtered.push(n);
      }
      return filtered;
    };
    const hit = search(tries, 0, Infinity, true) ?? (global ? search(recentPool(), free ? 0 : need, free ? Infinity : 600, false) : null);
    if (hit) voteGlyph(hit.parent.fen, san, check);
    return hit;
  }

  /**
   * Multi-criteria scoring of candidate parents in image text (`imageText`), when ≥ 2 nodes accept the same
   * numbered move (e.g. returning to `14.f4` awaiting `14...` vs an already analyzed variation `14.h3`).
   * Local lookahead (`kLocal`) always dominates; the remaining criteria only break ties at the maximum `kLocal`.
   */
  private scoreImageCands(
    cands: Array<{ parent: GameNode; move: number }>,
    ply: number,
    need: number,
    strict: boolean,
    check?: '+' | '#',
    inTries = true,
    san = '',
  ): { parent: GameNode; move: number } | null {
    const expectedPiece = (s: string): string | null => {
      const ph = PUA_RE.exec(s)?.[0];
      if (!ph || descText.has(ph)) return null;
      const g = glyphText.get(ph) ?? '';
      const learned = learnedOf(g);
      const hint = glyphHint(g);
      return learned?.length === 1 ? learned[0] : !learned && hint ? hint : null;
    };
    const nextDiags: string[] = [];
    if (this.useUpcomingDiag) {
      for (let u = 0; u < Math.min(4, this.upcoming.length); u++) {
        const pl = this.upcoming[u].diagram?.placement;
        if (pl && pl !== '8/8/8/8/8/8/8/8') nextDiags.push(pl);
      }
    }
    const evals: Array<{ c: { parent: GameNode; move: number }; kLocal: number; tie: number; diagDiff: number; chkOk: boolean }> = [];
    let maxLocal = -1;
    const rootExp = san ? expectedPiece(san) : null;
    for (const c of cands) {
      let pos: Position;
      let chkOk = false;
      let pieceMismatch = 0;
      try {
        pos = Position.fromFen(c.parent.fen);
        const rootSan = pos.san(c.move);
        if (rootExp && rootSan[0] !== rootExp) pieceMismatch++;
        if (check) {
          chkOk = check === '#' ? rootSan.endsWith('#') : rootSan.endsWith('+') || rootSan.endsWith('#');
        }
        pos.makeMove(c.move);
      } catch {
        continue;
      }
      const pathPos = new Map<number, Position>();
      pathPos.set(ply, pos.clone());
      const pathFens = [pos.fen().split(' ')[0]];
      let kLocal = 0;
      for (const s of this.seq) {
        let m = 0;
        try {
          m = sanIn(pos, s);
          if (strict && m && s.includes('x') && !pos.san(m).includes('x')) m = 0;
        } catch {
          m = 0;
        }
        if (!m) break;
        const exp = expectedPiece(s);
        if (exp && pos.san(m)[0] !== exp) pieceMismatch++;
        pos.makeMove(m);
        kLocal++;
        pathPos.set(ply + kLocal, pos.clone());
        pathFens.push(pos.fen().split(' ')[0]);
      }
      if (kLocal < need) continue;
      if (kLocal > maxLocal) maxLocal = kLocal;
      let kCross = 0;
      if (this.crossSeq.length > kLocal) {
        for (const s of this.crossSeq.slice(kLocal, 8)) {
          let m = 0;
          try {
            m = sanIn(pos, s);
            if (strict && m && s.includes('x') && !pos.san(m).includes('x')) m = 0;
          } catch {
            m = 0;
          }
          if (!m) break;
          pos.makeMove(m);
          kCross++;
          pathPos.set(ply + kLocal + kCross, pos.clone());
          pathFens.push(pos.fen().split(' ')[0]);
        }
      }
      let probeHits = 0;
      if (inTries) {
        for (const pr of this.paraProbes) {
          const at = pathPos.get(pr.ply - 1);
          if (!at) continue;
          try {
            const q = at.clone();
            const pm = sanIn(q, pr.san);
            if (pm) {
              const exp = expectedPiece(pr.san);
              const matched = !exp || q.san(pm)[0] === exp;
              if (matched) {
                probeHits += exp && pr.ply === ply + 1 ? 2 : 1;
                if (pr.next) {
                  q.makeMove(pm);
                  const nm = sanIn(q, pr.next);
                  const nExp = expectedPiece(pr.next);
                  if (nm && (!nExp || q.san(nm)[0] === nExp)) probeHits += 1;
                }
              }
            }
          } catch {
            // not legal
          }
        }
      }
      let diagDiff = Infinity;
      for (const d of nextDiags) for (const pf of pathFens) diagDiff = Math.min(diagDiff, placementDiff(pf, d));
      const chkBonus = chkOk ? 2 : 0;
      // returning at the start of a new paragraph to the main-line sibling node (`mainTip === children[0]`, 0 children)
      // when `cands[0]` is an already analyzed sibling variation (not the current `cursor`), e.g. `14.f4` vs `14.h3`
      const waitMainSibling =
        this.useUpcomingDiag &&
        inTries &&
        cands[0].parent !== this.cursor &&
        cands[0].parent.children.length > 0 &&
        (c.parent === this.mainTip || this.mainNodes.has(c.parent)) &&
        !c.parent.children.length &&
        c.parent === c.parent.parent?.children[0] &&
        cands[0].parent.parent === c.parent.parent;
      const waitBonus = waitMainSibling ? 2.5 : 0;
      evals.push({ c, kLocal, tie: kCross * 1.5 + probeHits + chkBonus + waitBonus - pieceMismatch * 2.5, diagDiff, chkOk });
    }
    const tied = evals.filter((e) => e.kLocal === maxLocal);
    if (!tied.length) return null;
    if (tied.length === 1) return tied[0].c;
    const minDiag = Math.min(...tied.map((e) => e.diagDiff));
    const diagSplits = minDiag <= 6 && tied.some((e) => e.diagDiff >= minDiag + 3);
    const score = (e: (typeof tied)[number]) => e.tie + (diagSplits && e.diagDiff <= minDiag + 1 ? 3 : 0);
    const s0 = score(tied[0]);
    let best = tied[0];
    let bestScore = s0;
    for (let k = 1; k < tied.length; k++) {
      const s = score(tied[k]);
      // requires a clear lead (≥ +2) to override the priority of `tied[0]`
      if (s >= s0 + 2 && s > bestScore) (bestScore = s), (best = tied[k]);
    }
    return best.c;
  }

  /** Nodes at half-move `ply` excluding `skip`, most recent first. */
  private *recent(ply: number, skip: GameNode[]): Generator<GameNode> {
    for (let i = this.order.length - 1; i >= -1; i--) {
      const n = i < 0 ? this.game.root : this.order[i];
      if (n.ply === ply && !skip.includes(n)) yield n;
    }
  }

  /** Is sequence `seq` more playable after move `m0` than at `spot` (or equally playable, with `tie`)? */
  private fitsAfter(m0: { parent: GameNode; move: number }, spot: { parent: GameNode; move: number }, seq: string[], tie: boolean): boolean {
    try {
      const pos = Position.fromFen(m0.parent.fen);
      pos.makeMove(m0.move);
      const here = playable(pos, seq, true);
      const there = playable(Position.fromFen(spot.parent.fen), seq, true);
      return here > there || (here === there && tie);
    } catch {
      return false;
    }
  }



  private play(parent: GameNode, move: number, main: boolean, proseSideline = false): GameNode {
    const existed = parent.children.find((c) => c.move === move);
    const node = existed ?? this.game.addMove(parent, move);
    if (!existed) {
      this.order.push(node);
      if (proseSideline) this.proseSidelines.add(node);
    } else if (!proseSideline) {
      this.proseSidelines.delete(node);
    }
    if (main) {
      let inAltBranch = false;
      for (let anc: GameNode | null = parent; anc && !anc.isRoot && !this.mainNodes.has(anc); anc = anc.parent) {
        if (anc.parent && anc.parent.children.some((sib) => sib !== anc && this.mainNodes.has(sib))) {
          inAltBranch = true;
          break;
        }
      }
      // main line first, unless another main-line move is already there
      const first = parent.children[0];
      if (first !== node && !this.mainNodes.has(first)) {
        parent.children.splice(parent.children.indexOf(node), 1);
        parent.children.unshift(node);
      }
      if (!inAltBranch) {
        this.mainNodes.add(node);
        this.mainTip = node;
      }
    } else if (!proseSideline) {
      const first = parent.children[0];
      if (first && first !== node && !this.mainNodes.has(first) && this.proseSidelines.has(first)) {
        parent.children.splice(parent.children.indexOf(node), 1);
        parent.children.unshift(node);
      }
    }
    return node;
  }

  private addComment(node: GameNode, text: string, before = false): void {
    const t = cleanComment(text);
    if (!t || /^[\s.,;:!?–-]*$/.test(t)) return;
    const sep = this.fullBook && node.isRoot && !this.game.root.children.length ? '\n\n' : ' ';
    if (before && !node.isRoot) node.preComment = node.preComment ? `${node.preComment} ${t}` : t;
    else node.comment = node.comment ? `${node.comment}${sep}${t}` : t;
  }

  /**
   * Image text: bold styling comes from stroke thickness, and a short move ("13.♗f3", "17.♘ab1") sometimes
   * loses its own. Non-bold moves (outside brackets) that exactly fill the gap between two main-line moves
   * ("[11...f6] … 12.♖e1 ♗d7 13.♖b1 (13.ef6 ♗f6) [13...♖ac8]") also belong to the main line: otherwise
   * the main line would have a gap.
   */
  private bridgeMain(toks: Token[]): void {
    type Move = Extract<Token, { k: 'move' }>;
    // the ply of the last main-line move, and the candidates continuing it
    let lastMain = this.mainTip.ply + this.base;
    let run: Move[] = [];
    let first = 0;
    let end = 0;
    let depth = 0;
    // only whitespace from the previous move (an unnumbered move belongs to its sequence)
    let glued = false;
    for (const t of toks) {
      if (t.k === 'open') depth++;
      else if (t.k === 'close') depth = Math.max(0, depth - 1);
      if (depth || t.k === 'open' || t.k === 'close') continue;
      if (t.k === 'text') {
        if (t.raw !== ' ' && !/^[,;]$/.test(t.raw)) glued = false;
        continue;
      }
      if (t.k !== 'move') {
        glued = false;
        continue;
      }
      const at = t.num === null ? null : (t.num - 1) * 2 + (t.black ? 2 : 1);
      if (t.main) {
        const ply = at ?? (run.length && glued ? end + 1 : lastMain + 1);
        if (run.length && first === lastMain + 1 && ply === end + 1) for (const r of run) r.main = true;
        lastMain = ply;
        run = [];
      } else if (at === null) {
        if (run.length && glued) {
          run.push(t);
          end++;
        } else run = [];
      } else if (run.length && at === end + 1) {
        run.push(t);
        end = at;
      } else if (at === lastMain + 1) {
        run = [t];
        first = end = at;
      } else run = [];
      glued = true;
    }
  }

  /**
   * Image text: a bold move inside commentary that replays the ply of the last main-line move
   * (or the previous one) is an alternative, not the main line ("6...a6 This move is more flexible than the
   * alternative 6...d6 which allows 7.♘db5": some books print those in bold too, and a single word's stroke
   * thickness sometimes comes out bold by mistake). This move and the bold ones following it until the end of the
   * paragraph (or next label) become a variation; the main line continues in the next paragraph.
   */
  private demoteAlternatives(toks: Token[]): void {
    let last = this.mainTip.ply + this.base;
    // prose from the start of the paragraph or from the last main-line move
    let prose = false;
    let off = false;
    // the position at the end of the main line as it advances through the paragraph, and before its last move
    let pos: Position | null = null;
    let prev: Position | null = null;
    try {
      pos = Position.fromFen(this.mainTip.fen);
    } catch {
      pos = null;
    }
    // the last ply of the alternative that became a variation: in the next paragraph (after a diagram), bold moves
    // continuing its numbering still belong to it (an illustrative game inside commentary up to "28...h3+ 0-1": otherwise
    // it would enter as the main line and its result would terminate the game)
    // (only when the main line appears in bold again later in the paragraph; otherwise the "alternative" was the branch
    // continuing the book: "8...♘d4!? 9.♘d4 ♗d7" + "More testing is: 10.♖d1")
    const resumes = toks.some((t) => t.k === 'move' && t.main && t.num !== null && (t.num - 1) * 2 + (t.black ? 2 : 1) === last + 1);
    let altLast = resumes ? this.altRun : null;
    let offLast: number | null = null;
    let anyMain = false;
    for (const t of toks) {
      if (t.k === 'label') {
        off = false;
        prose = false;
        altLast = null;
        continue;
      }
      if (t.k === 'text') {
        if (/\p{L}{2}/u.test(t.raw)) prose = true;
        continue;
      }
      if (t.k !== 'move' || !t.main) continue;
      anyMain = true;
      let at = t.num === null ? null : (t.num - 1) * 2 + (t.black ? 2 : 1);
      if (altLast !== null && !off) {
        if ((at ?? altLast + 1) === altLast + 1 && altLast >= last + 2) {
          altLast++;
          t.main = false;
          continue;
        }
        altLast = null;
      }
      if (off) {
        offLast = at ?? (offLast === null ? null : offLast + 1);
        t.main = false;
        continue;
      }
      if (at !== null && prose && at <= last && last - at <= 1) {
        // (Black move that lost its ellipsis in OCR, "2 ♘f3 For comments… 2 e6 In earlier games": not
        // playable as a White alternative, playable as a reply; otherwise the continuation stayed as variations)
        if (!t.black && !t.dots && at === last && pos && prev && !sanIn(prev, t.san) && sanIn(pos, t.san)) {
          t.black = true;
          at++;
        } else {
          off = true;
          offLast = at;
          t.main = false;
          continue;
        }
      }
      const ply = at ?? last + 1;
      const m = pos && ply === last + 1 ? sanIn(pos, t.san) : 0;
      if (pos && m) {
        prev = pos.clone();
        pos.makeMove(m);
      } else pos = null;
      last = ply;
      prose = false;
    }
    if (anyMain) this.altRun = off ? offLast : altLast;
  }

  /**
   * Black's move whose dots OCR lost ("14. Kt—R 3", a comment, then "14. K—Q 2" = 14...K—Q 2): a paragraph that
   * starts with the number of White's last main-line move. It is Black's reply when it plays there and the next
   * numbered main-line move (in this paragraph or the next ones) is White's following one; otherwise it stays an
   * alternative for White (in descriptive notation the same text usually plays for both sides).
   */
  private blackWithoutDots(toks: Token[]): void {
    const first = (ts: Token[]) => ts.find((q) => q.k !== 'text' || q.raw.trim());
    const t = first(toks);
    // (in books without bold, the end of the main line is the last move placed)
    const tip = boldless ? this.cursor : this.mainTip;
    if (!t || t.k !== 'move' || !(t.main || boldless) || t.num === null || t.black || (t.num - 1) * 2 + 1 !== tip.ply + this.base) return;
    if (boldless && (tip.children.length || !tip.isMainline())) return;
    // the next main-line move comes right after it (an alternative for White has Black's unnumbered reply first); in
    // books without bold, only paragraphs that start with a move are main-line ones
    const mainMove = (q: Token | undefined): q is Extract<Token, { k: 'move' }> => q?.k === 'move' && (q.main || boldless);
    let next = toks.slice(toks.indexOf(t) + 1).find(mainMove);
    for (const u of [...this.upcoming, ...this.nextParas]) {
      if (next) break;
      const ts = upcomingTokens(u, this.bare);
      next = boldless ? (mainMove(first(ts)) ? (first(ts) as Extract<Token, { k: 'move' }>) : undefined) : ts.find(mainMove);
    }
    if (!next || next.num !== t.num + 1 || next.black) return;
    try {
      if (sanIn(Position.fromFen(tip.fen), t.san)) t.black = true;
    } catch {
      // no position
    }
  }

  /** A single paragraph of the book. */
  paragraph(p: BookParagraph): void {
    // Protect active named player games from bold cited miniatures ("PlayerX-PlayerY, City 1893: 1 e4 c5 ... 6 Nd6# (1-0)"):
    // strip `main` styling and mark touched nodes so the miniature never steals `mainTip` or closes the outer `Result`.
    if (this.isPlayerGame && p.text) {
      const spans = findCitedMiniatureSpans(p.text);
      if (spans.length) {
        let off = 0;
        const subPara = (start: number, end: number, demote: boolean): BookParagraph => {
          const r = sliceRuns(runsUpTo(p.runs, end), start);
          const runs = demote ? r.map((x) => ({ ...x, main: false })) : r;
          return { ...p, runs, text: runs.map((x) => x.text).join(''), lineStarts: undefined };
        };
        for (const sp of spans) {
          if (sp.start > off) this.paragraphInner(subPara(off, sp.start, false), false);
          const savedCursor = this.cursor;
          const savedMainTip = this.mainTip;
          this.paragraphInner(subPara(sp.start, sp.end, true), true);
          this.cursor = savedCursor;
          this.mainTip = savedMainTip;
          off = sp.end;
        }
        if (off < p.text.length) this.paragraphInner(subPara(off, p.text.length, false), false);
        return;
      }
    }
    this.paragraphInner(p, false);
  }

  private paragraphInner(p: BookParagraph, citedMiniature: boolean): void {
    if (p.page) {
      if (!this.startPage) this.startPage = p.page;
      if (p.page > this.endPage) this.endPage = p.page;
    }
    const text = p.text.trim();
    if (!text || turnMarks.has(p)) return;
    const normResText = text.replace(
      /^(1\/2\s*[-\u2013\u2014\u2212]\s*½(?:\/2|2)?|½(?:\/2|2)?\s*[-\u2013\u2014\u2212]\s*1\/2|1½\s*[-\u2013\u2014\u2212]\s*½|½\s*[-\u2013\u2014\u2212]\s*1½|½2\s*[-\u2013\u2014\u2212]\s*½(?:\/2|2)?|½\s*[-\u2013\u2014\u2212]\s*½(?:\/2|2))(\.?)$/,
      '1/2-1/2$2',
    );
    if (
      !citedMiniature &&
      this.isPlayerGame &&
      this.mainNodes.size >= 4 &&
      !this.mainTip.isRoot &&
      (this.cursor === this.mainTip || p.runs.some((r) => r.main)) &&
      /^(?:\((1[\u2013-]0|0[\u2013-]1|½[\u2013-]½|1\/2[\u2013-]1\/2)\)|(1[\u2013-]0|0[\u2013-]1|½[\u2013-]½|1\/2[\u2013-]1\/2))\.?$/.test(normResText) &&
      ![...this.upcoming, ...this.nextParas]
        .slice(0, 12)
        .some((up) => !up.diagram && upcomingTokens(up, this.bare).some((tk) => tk.k === 'move' && tk.main && tk.num !== null))
    ) {
      this.gameEnded = true;
      if (this.game.headers.Result === '*') {
        this.game.headers.Result = normResText.replace(/[().]/g, '').replace(/\u2013/g, '-').replace('½-½', '1/2-1/2');
      }
      return;
    }
    if (this.isCaption(p)) return this.caption(p);
    const section = this.bare ? SECTION_RE.exec(text) : null;
    const label = LABEL_RE.exec(text) ?? (this.bare ? PAREN_LABEL_RE.exec(text) : null) ?? (imageText ? DOT_LABEL_RE.exec(text) : null) ?? section;
    let runs = p.runs;
    if (label) {
      // the label ("A)", "b)") is not added to the comment; the variation starts from the main line
      let cut = label[0].length;
      runs = runs.map((r) => ({ ...r }));
      for (const r of runs) {
        const n = Math.min(cut, r.text.length);
        r.text = r.text.slice(n);
        cut -= n;
        if (!cut) break;
      }
      this.hints = this.labelHints(label[1]);
    }
    const toks = tokenize(runs, this.bare);
    // Guard against fake 1-move custom-FEN games from plain prose (e.g. "...in order to have Nd5."):
    // when an empty non-exercise custom-FEN builder gets a paragraph with 0 numbered moves and >= 4 prose words
    // and no legal chain of >= 2 consecutive moves (nor a direct checkmate), keep it 100% as prose comment.
    if (!this.game.isStandardStart && this.empty && !this.exercise && !toks.some((t) => t.k === 'move' && t.num !== null)) {
      const moveToks = toks.filter((t): t is Extract<Token, { k: 'move' }> => t.k === 'move');
      if (moveToks.length >= 1) {
        const proseWords =
          toks
            .filter((t) => t.k === 'text')
            .map((t) => t.raw)
            .join(' ')
            .match(/\p{L}{2,}/gu)?.length ?? 0;
        if (proseWords >= 4) {
          const shortExplicitPlay =
            proseWords === 4 &&
            moveToks.length === 1 &&
            /\bplay\s+[^\s]{2,7}[.!?]?$/i.test(text);
          let hasLegalChain2 = false;
          let hasDirectMate = false;
          const turnsToTry: Array<'w' | 'b'> = this.lazy ? ['w', 'b'] : [this.game.startTurn === 0 ? 'w' : 'b'];
          const rootPl = this.game.startFen.split(' ')[0];
          for (const turn of turnsToTry) {
            let basePos: Position;
            try {
              basePos = Position.fromFen(this.lazy ? diagramFen(rootPl, turn) : this.game.startFen);
            } catch {
              continue;
            }
            for (let ti = 0; ti < toks.length && !hasLegalChain2 && !hasDirectMate; ti++) {
              const t1 = toks[ti];
              if (t1.k !== 'move') continue;
              const m1 = sanIn(basePos, t1.san);
              if (!m1) continue;
              const pAfter = basePos.clone();
              pAfter.makeMove(m1);
              if (t1.san.endsWith('#') && pAfter.isCheckmate()) {
                hasDirectMate = true;
                break;
              }
              let tj = ti + 1;
              while (tj < toks.length && toks[tj].k === 'text' && /^[\s.,;!?]*$/.test(toks[tj].raw)) tj++;
              const t2 = toks[tj];
              if (t2?.k === 'move' && sanIn(pAfter, t2.san)) hasLegalChain2 = true;
            }
            if (hasLegalChain2 || hasDirectMate) break;
          }
          if (!hasLegalChain2 && !hasDirectMate && !shortExplicitPlay) {
            this.addComment(this.cursor, toks.map((t) => t.raw).join(''));
            return;
          }
        }
      }
    }
    this.blackWithoutDots(toks);
    if (imageText) {
      this.demoteAlternatives(toks);
      this.bridgeMain(toks);
    }
    if (this.probe) for (const t of toks) if (t.k === 'move' && this.probe.moves.length < 12) this.probe.moves.push({ san: t.san, num: t.num, black: t.black });
    const isMainPara = toks.some((t) => t.k === 'move' && t.main);
    let keepResume = false;
    let resumedProse = false;
    let diagramAt: GameNode | null = null;
    if (this.resume && this.bare && (this.resume.colon || /^[a-z]/.test(text))) this.cursor = this.resume.at;
    else if (this.resume && !this.bare && !label) {
      // the paragraph continues the line where the previous one ended ("E311) 10…♖ab8 … 13.b4 a6.", diagram, "Here I
      // should not have rushed with 14.b5…"), when its first move continues it and is not playable on the main line
      const first = toks.find((t) => t.k === 'move' && t.num !== null);
      const at = this.resume.at;
      if (imageText && this.resume.diagram && !toks.some((t) => t.k === 'move')) {
        // pure prose below a diagram that matched a tree node: keeps the position for the next paragraph
        keepResume = true;
      } else if (!this.resume.diagram && /^[a-z]/.test(text) && at.comment.trim() && !/[.!?)\]]\s*$/.test(at.comment.trim())) {
        // lowercase sentence continuation across a page break ("...refrains from" | "a6 and follows...")
        this.cursor = at;
        resumedProse = true;
      } else if (first?.k === 'move' && first.num !== null) {
        const ply = (first.num - 1) * 2 + (first.black ? 2 : 1) - this.base;
        const onMain = this.ancestorAt(this.mainTip, ply - 1) ?? this.mainAt(this.mainTip, ply - 1);
        if (imageText && this.resume.diagram && ply === at.ply + 1 && this.legal(at, first.san, first.check)) {
          // exact diagram of a variation node: takes precedence in search even if the first move got false bold styling
          this.cursor = at;
          diagramAt = at;
        } else if (!first.main && ply === at.ply + 1 && this.legal(at, first.san) && !(onMain && this.legal(onMain, first.san))) {
          this.cursor = at;
        }
      }
    }
    if (!keepResume) this.resume = null;
    if (diagramAt) this.hints = [diagramAt, ...this.hints];
    this.contexts = [this.cursor];
    const stack: GameNode[] = [];
    const bracketIsVar: boolean[] = [];
    const bracketSawMove: boolean[] = [];
    let last: GameNode | null = null;
    let pending = '';
    // (move sequence continuing from the previous paragraph: line split by OCR, "4 Bc4" / "Be7?? 5 Qh5!")
    let seq = this.tail;
    const flush = (before: GameNode | null) => {
      if (!pending.trim()) {
        pending = '';
        return;
      }
      if (last) this.addComment(last, pending);
      else if (before) this.addComment(before, pending, true);
      else this.addComment(this.cursor, pending);
      pending = '';
      mention = null;
    };
    // another move follows with no text in between (move sequence, not an isolated reference)
    const plyOf = (t: Extract<Token, { k: 'move' }>) => (t.num === null ? null : (t.num - 1) * 2 + (t.black ? 2 : 1));
    const nextIsSeq = (i: number) => {
      const cur = toks[i];
      for (let j = i + 1; j < toks.length; j++) {
        const t = toks[j];
        if (t.k === 'text' && (t.raw === ' ' || /^\.?[,;]+$/.test(t.raw))) continue;
        if (t.k !== 'move') return false;
        // numbers without a dot: "in 4 a3, 5 ... Ne7" is not a sequence; the next numbered move must continue it
        if (this.bare && cur.k === 'move' && cur.num !== null && t.num !== null && plyOf(t) !== plyOf(cur)! + 1) return false;
        return true;
      }
      return false;
    };
    // the moves continuing the sequence after i (up to 4; stops at text, bracket, or non-continuing number)
    const aheadOf = (i: number, from?: number | null, max = 4): string[] => {
      const out: string[] = [];
      const cur = toks[i];
      let next = from !== undefined ? from : cur.k === 'move' ? plyOf(cur) : null;
      for (let j = i + 1; j < toks.length && out.length < max; j++) {
        const t = toks[j];
        if (t.k === 'text' && (t.raw === ' ' || /^\.?[,;]+$/.test(t.raw))) continue;
        if (t.k !== 'move') break;
        const at = plyOf(t);
        if (at !== null && next !== null && at !== next + 1) break;
        next = at ?? (next === null ? null : next + 1);
        out.push(t.san);
      }
      return out;
    };
    // the line continuing after ply `from`, skipping comments, brackets, and variations (numbered moves that
    // do not continue it, and any unnumbered ones following them), across subsequent paragraphs; stops at a further-ahead move
    // (something is missing) or at 16: for filling in a missing move ("2 ♗b7 … 6 a3? Natural… 6 d3 is correct. 6…♘c5 7 ♕c2 …
    // 7…♗xc3» = 2.♘c3)
    const lineAhead = (i: number, from: number): string[] => {
      const out: string[] = [];
      let next = from + 1;
      let skipping = false;
      let depth = 0;
      const take = (t: Token): boolean => {
        if (t.k === 'open') depth++;
        else if (t.k === 'close') depth = Math.max(0, depth - 1);
        else if (t.k === 'move' && !depth) {
          const at = plyOf(t);
          if (at === null) {
            if (!skipping) {
              out.push(t.san);
              next++;
            }
          } else if (at === next) {
            out.push(t.san);
            next++;
            skipping = false;
          } else if (at > next) return false;
          else skipping = true;
        }
        return out.length < 16;
      };
      for (let j = i + 1; j < toks.length; j++) if (!take(toks[j])) return out;
      for (const q of this.upcoming) for (const t of upcomingTokens(q, this.bare)) if (!take(t)) return out;
      return out;
    };
    // image text: the main line after move `i`, i.e. the next numbered bold moves that
    // continue it (and those immediately following them), skipping comments and variations, across subsequent paragraphs (up to 30):
    // an unlearned symbol in the book, or "17.♘b1" with two knights, is judged by whether the game continuation is playable
    const mainAhead = (i: number): string[] => {
      const out: string[] = [];
      const cur = toks[i];
      let next = cur.k === 'move' ? plyOf(cur) : null;
      let direct = true;
      const take = (t: Token): boolean => {
        if (t.k === 'text') {
          if (t.raw !== ' ' && !/^\.?[,;]+$/.test(t.raw)) direct = false;
          return true;
        }
        if (t.k !== 'move' || !(t.main || direct)) {
          direct = false;
          return true;
        }
        const at = plyOf(t);
        if (at === null) {
          if (direct) {
            out.push(t.san);
            if (next !== null) next++;
          }
        } else if (next === null || at === next + 1) {
          out.push(t.san);
          next = at;
          direct = true;
        } else if (t.main) return false;
        else direct = false;
        return out.length < 30;
      };
      for (let j = i + 1; j < toks.length; j++) if (!take(toks[j])) return out;
      for (const q of this.upcoming) {
        direct = false;
        for (const t of upcomingTokens(q, this.bare)) if (!take(t)) return out;
      }
      return out;
    };
    // bracket with moves inside (up to the matching closing one): subvariation, even if it starts with a word
    // ("[After 10.Qxd5+? …]") or unnumbered descriptive/algebraic moves ("(if instead PxKt, RxKt ch)")
    const bracketHasMove = (i: number) => {
      let depth = 0;
      let lead = '';
      let firstUnnum: Extract<Token, { k: 'move' }> | null = null;
      let unnumCount = 0;
      for (let j = i + 1; j < toks.length; j++) {
        const t = toks[j];
        if (t.k === 'open') depth++;
        else if (t.k === 'close') {
          if (depth === 0) break;
          depth--;
        } else if (t.k === 'move' && t.num !== null) return true;
        else if (depth === 0 && t.k === 'text' && !firstUnnum) lead += t.raw;
        else if (depth === 0 && t.k === 'move' && t.num === null) {
          if (!firstUnnum) firstUnnum = t;
          unnumCount++;
        }
      }
      if (!firstUnnum) return false;
      const trimmedLead = lead.trim();
      const leadWords = trimmedLead ? trimmedLead.split(/\s+/).length : 0;
      if (leadWords > 5 || /[.!?]/.test(trimmedLead)) return false;
      if (/^[a-h][1-8]$/.test(firstUnnum.san) && /\b(?:to|on|at|onto|into|from|towards|squares?)\s*$/i.test(lead)) return false;
      const hasIntro = !trimmedLead || /\b(?:if|instead|or|better|not|rather|after|for|e\.g\.|black|white)\b/i.test(trimmedLead);
      if (!hasIntro && unnumCount < 2) return false;
      return Boolean(this.legal(this.cursor, firstUnnum.san, firstUnnum.check) || (this.cursor.parent && this.legal(this.cursor.parent, firstUnnum.san, firstUnnum.check)));
    };
    // a move from the paragraph was already inserted (the "B1)" label only applies to the first one)
    let placed = false;
    let firstPlaced: GameNode | null = null;
    // where (inside the pending text) the last move reference ended, for "6...d6 or 6...Nf6" lists
    let mentionAt = -1;
    // the last reference kept as text (and where it is inside the pending text), in case it ends up starting a line
    // (`far`: stayed as text only because it is earlier or further ahead than the line, not because of "the", "see", a list…)
    type Mention = { tok: Extract<Token, { k: 'move' }>; ply: number; start: number; end: number; far: boolean; contrast?: boolean };
    let mention: Mention | null = null;
    // all references in pending text (for an earlier one in the same sentence: "9.♘c3 is good against 9…♘g8 with
    // the idea 10.♘d5, but Black plays 9…♗g4! 10.h3» = 9.♘c3 ♗g4)
    let mentions: Mention[] = [];
    // text after a reference, excluding any following references (the dots on their move numbers do not end a sentence)
    const gapAfter = (m: Mention): string => {
      let gap = '';
      let at = m.end;
      for (const o of mentions) {
        if (o.start < m.end) continue;
        gap += pending.slice(at, o.start);
        at = o.end;
      }
      return gap + pending.slice(at);
    };
    // new move in the tree, with the pending text
    const put = (at: { parent: GameNode; move: number }, from: GameNode, main: boolean, proseSideline = false): GameNode => {
      const existed = at.parent.children.some((c) => c.move === at.move);
      // a digression from another place: reading may return to the line where it was; not when the move continues
      // the main line from its end ("c) 7...♗a5† 8.♗d2±" and then "8.e5! ♘e4?!"): the variation being read has
      // ended, and an "8...♘g4!" in the text that follows is an alternative to 8...♘e4, not a continuation of 8.♗d2
      if (at.parent !== from && !this.contexts.includes(from) && !(main && at.parent === this.mainTip)) this.contexts.push(from);
      const node = this.play(at.parent, at.move, main, proseSideline);
      if (label && !placed) {
        this.labels.set(label[1], { first: node, end: node });
        this.activeLabel = label[1];
        this.hints = [];
        // the label's line is now the paragraph base
        this.contexts = [];
        // the section ("1.41 6 Be2") becomes its own game at the end
        if (section) this.sections.push({ title: SECTION_TITLE_RE.exec(text)?.slice(1, 3).join(' ') ?? section[1], node });
      } else if (diagramAt && !placed) {
        this.hints = [];
      }
      firstPlaced ??= node;
      placed = true;
      if (pending.trim()) {
        // text between moves: after the previous one; before the paragraph's first move: before
        // a new variation ("The main alternative is…"), otherwise at the position it starts from
        if (last && at.parent !== last && !existed) {
          // "… Or 31...Rxb6": a short variation intro goes before its first move
          // ("♖xf2 mate": "mate" belongs to the previous move)
          const mate = /^\s*(?:check)?mate\b[.!]?/i.exec(pending)?.[0].length ?? 0;
          let cut = Math.max(...[...pending.replace(/:\s*$/, '').matchAll(/[.;:!?]["”)]?\s+/g)].map((m) => m.index + m[0].length), mate);
          // (the parenthesized source stays on the previous move: "9.♗b3 ♗f5 (Odeev-Buker, Adana 2006) 9…♘a5?")
          cut += /^\s*\([^()]*\p{Lu}[^()]*\b(?:1[5-9]|20)\d\d\b[^()]*\)[.;,]?\s*/u.exec(pending.slice(cut))?.[0].length ?? 0;
          const head = pending.slice(0, cut);
          const tail = pending.slice(cut);
          // (and a sentence ending with a colon: "White had a defence, … for a young player: 10.♗xg7!")
          const words = tail.trim().split(/\s+/).length;
          if (tail.trim() && (words <= 8 || (words <= 40 && /:\s*$/.test(tail))) && !/[.!?]\s*$/.test(tail)) {
            this.addComment(last, head);
            this.addComment(node, tail, true);
          } else this.addComment(last, pending);
        } else if (last) this.addComment(last, pending);
        else if (resumedProse && !from.isRoot && at.parent !== from) {
          resumedProse = false;
          const [head, tail] = /[.!?]["”)]?\s*$/.test(pending) ? [pending, ''] : splitLead(pending);
          if (head) this.addComment(from, head);
          if (tail) {
            if (!existed && !main) this.addComment(node, tail, true);
            else this.addComment(at.parent, tail);
          }
        } else if (!existed && !main) {
          // completed sentences stay where we were reading; the last one leads into the new move
          const [head, tail] = splitLead(pending);
          if (head) this.addComment(from, head);
          this.addComment(node, tail, true);
        } else if (existed && !from.isRoot) {
          // move that already exists ("Now let us detail the first four white moves… 1.e4"): the text before it
          // stays where we were reading, not before the game's first move
          this.addComment(from, pending);
        } else this.addComment(at.parent, pending);
      }
      pending = '';
      return node;
    };
    // inline label inside the paragraph ("(b) 4 f4"): the next move starts a variation alongside its sibling labels
    let labelNext: string | null = null;
    // the bracket opened right after a main-line move (per bracket), and such a bracket just closed
    const seqAtOpen: boolean[] = [];
    let afterVar = false;
    // the label of the line being read (its end is the base for sub-labels, e.g. "(a2)" inside "(a)")
    let inLabel: string | null = null;
    let altDemoted = false;
    // commentary/refutation prose variation in boldless or non-bold text ("after 2. P-QB4 it is not good on account of 3. Kt-QB3...")
    let inProseVar = false;
    let proseSavedCursor: GameNode | null = null;
    const PROSE_VAR_INTRO_RE =
      /(?:\b(?:on account of|because of|not good|inferior|weak|dubious|loses to|fails to|met by|refuted by|instead of|rather than|if instead|for example|e\.g\.|threatening|with the threat|would (?:allow|permit|meet|be met|lose)|could (?:play|answer|reply)|should (?:white|black) (?:play|try|answer|capture|take)|had (?:white|black) played)\b[^.!?;]{0,55}$|(?:^|[.!?;]\s*)(?:if|or|suppose|against|bad is)\s+$)/i;
    for (let i = 0; i < toks.length; i++) {
      const t = toks[i];
      if (t.k === 'text') {
        pending += t.raw;
        if (t.raw !== ' ' && !/^\.?[,;]+$/.test(t.raw)) seq = afterVar = false;
        continue;
      }
      if (t.k === 'label') {
        labelNext = t.name;
        this.hints = this.labelHints(t.name);
        seq = false;
        continue;
      }
      if (t.k === 'open') {
        const isVar = bracketHasMove(i);
        bracketIsVar.push(isVar);
        if (!isVar) {
          pending += t.raw;
          continue;
        }
        flush(null);
        // "15.♕xd5 (Fedorov-Murtazin, Kazan 2014; 15.g3 …)": the source is a comment on the move before the parenthesis,
        // and after ";" the variation begins
        let j = i + 1;
        let lead = '';
        while (j < toks.length && toks[j].k === 'text') lead += toks[j++].raw;
        if (toks[j]?.k === 'move' && /^\s*[^;()]*\b(?:1[5-9]|20)\d\d\b[^;()]*;\s*$/.test(lead) && /\p{Lu}/u.test(lead)) {
          this.addComment(last ?? this.cursor, lead.replace(/;\s*$/, ''));
          i = j - 1;
        }
        stack.push(this.cursor);
        bracketSawMove.push(false);
        seqAtOpen.push(seq && last !== null && this.mainNodes.has(last));
        last = null;
        seq = false;
        continue;
      }
      if (t.k === 'close') {
        const isVar = bracketIsVar.pop() ?? false;
        if (!isVar || !stack.length) {
          pending += t.raw;
          continue;
        }
        flush(null);
        this.cursor = stack.pop()!;
        bracketSawMove.pop();
        last = this.cursor.isRoot ? null : this.cursor;
        seq = false;
        afterVar = seqAtOpen.pop() ?? false;
        continue;
      }
      // move; the first one after a diagram sets who is to move
      // (the first numbered move in following paragraphs too: "White has a weakness on b3…" and then "19...d4!")
      const numbered = (q: Token): q is Extract<Token, { k: 'move' }> => q.k === 'move' && q.num !== null;
      // square in prose, not a move: "develop their bishop to b5", "pushing the d pawn to d4" (otherwise became "1.d4")
      // (and in OCR text with piece symbols, where "to g3" is rarely "to ♕g3" that lost its symbol)
      if (t.num === null && !t.main && /^[a-h][1-8]$/.test(t.san) && /\b(?:to|on|at|onto|into|from|towards|squares?)\s*$/i.test(pending)) {
        pending += t.raw;
        continue;
      }
      let settled: boolean | 'text' = false;
      if (this.lazy) {
        const savedNum = t.num;
        const nextIdx = toks.findIndex((q, k) => k > i && numbered(q));
        const nextNum = nextIdx >= 0 ? (toks[nextIdx] as Extract<Token, { k: 'move' }>) : [...this.upcoming, ...this.nextParas].map((u) => upcomingTokens(u, this.bare).find(numbered)).find(Boolean);
        // Protect lazyFen from threat/prose sentences right under a diagram
        // (e.g. "Now Black threatens to trade his bad bishop by Bg5. 12.Qd2 Be6 13.Nc3" or "Now the threat is 11...Nc4." + "A. 11.Bd4"):
        // keep the threat move as root prose so the real numbered continuation settles the true side-to-move.
        if (nextNum && isDiagramThreatMove(pending)) {
          settled = 'text';
        } else {
          // Dropped-tens-digit typo on the first numbered move of a custom FEN diagram
          // (e.g. "7...Qc4" followed by "18.Nd5 ... 17...Rfe8", or "1..." followed by "12. 13. 14.")
          if (t.num !== null && t.num >= 1 && t.num <= 9 && !t.san.endsWith('#')) {
            const followNums: number[] = [];
            let bDepth = 0;
            for (let k = i + 1; k < toks.length && followNums.length < 6; k++) {
              const q = toks[k];
              if (q.k === 'open') bDepth++;
              else if (q.k === 'close') bDepth = Math.max(0, bDepth - 1);
              else if (bDepth === 0 && q.k === 'move' && q.num !== null) followNums.push(q.num);
            }
            if (followNums.length < 6) {
              for (const u of [...this.upcoming, ...this.nextParas]) {
                if (u.diagram || u.heading || followNums.length >= 6) break;
                let uDepth = 0;
                for (const q of upcomingTokens(u, this.bare)) {
                  if (q.k === 'open') uDepth++;
                  else if (q.k === 'close') uDepth = Math.max(0, uDepth - 1);
                  else if (uDepth === 0 && q.k === 'move' && q.num !== null) {
                    followNums.push(q.num);
                    if (followNums.length >= 6) break;
                  }
                }
              }
            }
            const hasNormalNext = followNums.some((n) => n >= t.num! + 1 && n <= t.num! + 3);
            if (!hasNormalNext && followNums.length >= 2) {
              for (const shift of [10, 20, 30]) {
                const cand = t.num + shift;
                const hits = followNums.filter((n) => n >= cand && n <= cand + 4).length;
                if (hits >= 2) {
                  t.num = cand;
                  break;
                }
              }
            }
          }
          const adjacent = nextIdx >= 0 && toks.slice(i + 1, nextIdx).every((q) => q.k === 'text' && /^[\s!?….,\u2013\u2014-]*$/.test(q.raw));
          settled = this.settle(t, nextNum, adjacent);
          if (!settled) t.num = savedNum;
        }
      }
      if (settled === 'text') {
        stack.length = 0;
        last = null;
        seq = false;
        pending += t.raw;
        continue;
      }
      if (settled) {
        stack.length = 0;
        last = null;
        seq = true;
      }
      const firstInBracket = stack.length > 0 && !bracketSawMove[bracketSawMove.length - 1];
      if (bracketSawMove.length > 0) bracketSawMove[bracketSawMove.length - 1] = true;
      let ply: number | null = null;
      if (t.num !== null) ply = (t.num - 1) * 2 + (t.black ? 2 : 1) - this.base;
      else if (seq) ply = this.cursor.ply + 1;
      // unnumbered first move inside a parenthesized variation ("14. QxR (if instead PxKt, RxKt ch)"):
      // alternative to cursor (at cursor.parent) or direct reply (at cursor), verified strictly by legality
      else if (firstInBracket && last === null) {
        const preferAlt = /\b(?:instead|or|better|not|rather)\b/i.test(pending);
        if (preferAlt && this.cursor.parent && this.legal(this.cursor.parent, t.san, t.check)) ply = this.cursor.ply;
        else if (this.legal(this.cursor, t.san, t.check)) ply = this.cursor.ply + 1;
        else if (this.cursor.parent && this.legal(this.cursor.parent, t.san, t.check)) ply = this.cursor.ply;
      }
      // OCR text: unnumbered main-line reply after a parenthesized variation
      // («7.0-0 (7.f4 ♘d4 8.♕d4 ♗c5) ♘f6»)
      else if (afterVar && imageText && t.main && !stack.length) ply = this.cursor.ply + 1;
      // long algebraic: an unnumbered main-line move continues the main line, also after a variation in the
      // text (the number was lost in OCR, "…more naturally. 0-0 c8-e6 11.f1-d1") or alone in a paragraph after a comment
      // ("25...." / "A brilliant solution!" / "e6-e5!!")
      else if (longNotation && t.main && !stack.length) ply = this.mainTip.ply + 1;
      // the game's first move without "1" (OCR: "d4 ♘f6 2 ♘f3 g6"): at its start, from the
      // starting position, when the next numbered move is White's 2 and the sequence is playable from there
      else if ((ocrText || imageText) && t.main && !stack.length && this.cursor === this.game.root && !this.game.root.children.length && !this.base && !this.lazy) {
        const nx = toks.slice(i + 1).find((q): q is Extract<Token, { k: 'move' }> => q.k === 'move');
        const second = nx && nx.num === null ? toks.slice(toks.indexOf(nx) + 1).find((q): q is Extract<Token, { k: 'move' }> => q.k === 'move') : undefined;
        if (nx?.main && second?.main && second.num === 2 && !second.black && this.legal(this.cursor, t.san)) ply = 1;
      }
      // unnumbered Black reply after prose commentary ("4 c3 <prose> Nf6 <prose> 5 d4"):
      // when White just moved on the main line (no Black reply yet) and this move is legal there,
      // play it as Black's reply when bold, standalone at paragraph start, or confirmed by White's next numbered move
      let unnumberedBlackReply = false;
      if (
        ply === null &&
        t.num === null &&
        !stack.length &&
        !this.lazy &&
        this.mainTip !== this.game.root &&
        !this.mainTip.children.length &&
        (this.mainTip.ply + this.base) % 2 === 1 &&
        !MENTION_PREV.test(pending) &&
        !MENTION_GAP.test(pending)
      ) {
        const candMove = this.legal(this.mainTip, t.san, t.check);
        if (candMove) {
          const nextNumTok =
            toks.slice(i + 1).find(numbered) ??
            [...this.upcoming, ...this.nextParas]
              .slice(0, 6)
              .map((u) => upcomingTokens(u, this.bare).find(numbered))
              .find(Boolean);
          const nextMatchesWhite = Boolean(
            nextNumTok &&
              !nextNumTok.black &&
              plyOf(nextNumTok)! - this.base === this.mainTip.ply + 2 &&
              this.legalAfter(this.mainTip, candMove, nextNumTok.san),
          );
          const proseWords = toks
            .filter((q) => q.k === 'text')
            .map((q) => q.raw)
            .join('')
            .match(/\p{L}{3,}/gu)?.length ?? 0;
          const isBareSquare = /^[a-h][1-8]$/.test(t.san);
          const atParaStart = !placed && !pending.trim();
          const hasProseGap = atParaStart || /\p{L}{3,}/u.test(pending);
          const boldConfirm =
            hasProseGap &&
            t.main &&
            (!pending.trim() || !/(?:would|could|might|threat|plan|idea|aim|hope|want|prefer|avoid)\s+\S{0,25}$/i.test(pending));
          const standaloneConfirm = atParaStart && proseWords <= 3 && (!isBareSquare || nextMatchesWhite);
          const lookaheadConfirm = hasProseGap && nextMatchesWhite && (!isBareSquare || atParaStart);
          if (boldConfirm || standaloneConfirm || lookaheadConfirm) {
            ply = this.mainTip.ply + 1;
            unnumberedBlackReply = true;
          }
        }
      }
      // unnumbered bold White move at paragraph start (e.g. under a diagram where OCR dropped the move number:
      // "Qd2?", "d5", "Bg3"): when Black just moved on the main line (no White reply yet) and this bold move is
      // legal on mainTip, play it as White's move (bare pawn square requires confirmation by Black's next numbered move)
      if (
        ply === null &&
        t.num === null &&
        t.main &&
        !stack.length &&
        !this.lazy &&
        this.mainTip !== this.game.root &&
        !this.mainTip.children.length &&
        (this.mainTip.ply + this.base) % 2 === 0 &&
        !placed &&
        !pending.trim()
      ) {
        const candMove = this.legal(this.mainTip, t.san, t.check);
        if (candMove) {
          const isBareSquare = /^[a-h][1-8]$/.test(t.san);
          let ok = !isBareSquare;
          if (!ok) {
            const nextNumTok =
              toks.slice(i + 1).find(numbered) ??
              [...this.upcoming, ...this.nextParas]
                .slice(0, 6)
                .map((u) => upcomingTokens(u, this.bare).find(numbered))
                .find(Boolean);
            ok = Boolean(
              nextNumTok &&
                nextNumTok.black &&
                plyOf(nextNumTok)! - this.base === this.mainTip.ply + 2 &&
                this.legalAfter(this.mainTip, candMove, nextNumTok.san),
            );
          }
          if (ok) ply = this.mainTip.ply + 1;
        }
      }
      afterVar = false;
      if (ply === null) {
        // inline text reference (e.g. "with ...Kf7 and ...Re8"): stays as text, for arrows
        pending += t.raw;
        continue;
      }
      if (inProseVar && !stack.length && (t.main || Boolean(labelNext) || (/[.!?]/.test(pending) && !PROSE_VAR_INTRO_RE.test(pending)))) {
        if (proseSavedCursor) {
          flush(null);
          this.cursor = proseSavedCursor;
          last = this.cursor.isRoot ? null : this.cursor;
        }
        inProseVar = false;
        proseSavedCursor = null;
      }
      // an isolated reference to a move earlier or further ahead than the line ("could have played 1.h4"), or after
      // "transposes to", "see", "instead of" stays as text; only inside brackets or when more moves follow is it a variation
      const lone = !t.main && t.num !== null && !nextIsSeq(i) && !(label && !placed) && !labelNext;
      const named = lone && toks[i + 1]?.k === 'text' && MENTION_NEXT.test(toks.slice(i + 1, i + 5).map((x) => x.raw).join(''));
      // list of references at the same ply ("6...d6 or 6...Nf6"); for dotless numbers, not "in 4 a3, 5 ... Ne7 is…"
      const listed = mentionAt >= 0 && LIST_GAP.test(pending.slice(mentionAt)) && (!this.bare || mention?.ply === ply);
      const far = !stack.length && (ply < this.cursor.ply || ply > this.cursor.ply + 1);
      // (after a colon the move is introduced, not merely referenced: "White nevertheless had a defence: 10.♗xg7!.")
      const presented = /:\s*$/.test(pending) && !named;
      const CONTRAST_PREV_RE =
        /(?:\bimprovement\s+(?:on|over)|\balternative\s+to|\bcompared\s+(?:with|to)|\b(?:preferable|superior|inferior)\s+to|\bunlike|\binstead\s+of|\bprevents?|\bavoids?)\s*$/i;
      // move sequence that cross-references another line ("transposes to 4…♕e7 5.d4", "usually arising after 3…♘f6
      // 4.d4"), or inside a non-mainline variation contrasts with the already-played mainline move ("in order to
      // prevent 15...Be7 16.Be3"): keep as comment text instead of jumping back to the mainline mid-sentence
      const isMainlineContrastSeq = (() => {
        if (!last || this.mainNodes.has(last) || !CONTRAST_PREV_RE.test(pending)) return false;
        const mainAtPly = this.ancestorAt(this.mainTip, ply);
        if (!mainAtPly || !mainAtPly.parent) return false;
        const mCheck = this.legal(mainAtPly.parent, t.san, t.check);
        return Boolean(mCheck && mCheck === mainAtPly.move);
      })();
      if (!t.main && t.num !== null && !stack.length && !lone && !(label && !placed) && !labelNext && (REFERENCE_SEQ_RE.test(pending) || isMainlineContrastSeq)) {
        // (the sequence only continues across spaces and following move numbers: "4…♕e7; 5…d6?!" is another variation)
        let j = i;
        let at = plyOf(t)!;
        while (j + 1 < toks.length) {
          const q = toks[j + 1];
          if (q.k === 'text' && q.raw === ' ') j++;
          else if (q.k === 'move' && (plyOf(q) ?? at + 1) === at + 1) {
            at++;
            j++;
          } else break;
        }
        while (j > i && toks[j].k === 'text') j--;
        for (let k = i; k <= j; k++) pending += toks[k].raw;
        i = j;
        seq = false;
        continue;
      }
      // Dropped-tens-digit helper in active games ("7...Qc4 Then both 18.Nd5 Bxd5", "26...Kh8" -> "6...Kh8"):
      // matches `cursor`, `mainTip`, `cursor.parent`, or `mainTip.parent` when `expNum >= 10 && expNum % 10 === t.num`
      // and the move plus its immediate (or short-prose numbered) continuation at `absPly + 1` play 100% legally.
      const findDroppedTens = (): { parent: GameNode; move: number; expPly: number } | null => {
        if (this.lazy || t.num === null || t.num < 1 || t.num > 9) return null;
        const anchors: GameNode[] = [];
        for (const a of [this.cursor, this.mainTip, this.cursor.parent, this.mainTip.parent]) {
          if (a && !anchors.includes(a)) anchors.push(a);
        }
        for (const a of anchors) {
          const expPly = a.ply + 1;
          const absPly = expPly + this.base;
          const expNum = Math.ceil(absPly / 2);
          const expBlack = absPly % 2 === 0;
          if (expNum < 10 || expNum % 10 !== t.num || expBlack !== t.black) continue;
          const m = this.legal(a, t.san, t.check);
          if (!m) continue;
          const nx = aheadOf(i, absPly)[0];
          if (nx && this.legalAfter(a, m, nx)) return { parent: a, move: m, expPly };
          if (imageText && t.main && a === this.mainTip) return { parent: a, move: m, expPly };
          // Short prose between the typo move and its confirmed next numbered move ("7...Qc4 Then both 18.Nd5")
          let gap = '';
          let nextMoveTok: Extract<Token, { k: 'move' }> | null = null;
          for (let j = i + 1; j < toks.length && gap.length <= 45; j++) {
            const q = toks[j];
            if (q.k === 'open' || q.k === 'close' || q.k === 'label') break;
            if (q.k === 'text') {
              if (q.raw.includes(';')) break;
              gap += q.raw;
              continue;
            }
            nextMoveTok = q;
            break;
          }
          if (nextMoveTok && nextMoveTok.num !== null && plyOf(nextMoveTok) === absPly + 1 && this.legalAfter(a, m, nextMoveTok.san)) {
            return { parent: a, move: m, expPly };
          }
        }
        return null;
      };
      const prev = MENTION_PREV.test(pending) || MENTION_GAP.test(pending);
      let droppedTensPre: { parent: GameNode; move: number; expPly: number } | null = null;
      if (lone && !presented && far && !listed && !named && !prev && t.num !== null && t.num >= 1 && t.num <= 9) {
        const litCur = this.ancestorAt(this.cursor, ply - 1);
        const litMain = this.ancestorAt(this.mainTip, ply - 1);
        const legalLiteral = Boolean((litCur && this.legal(litCur, t.san, t.check)) || (litMain && this.legal(litMain, t.san, t.check)));
        if (!legalLiteral) droppedTensPre = findDroppedTens();
      }
      if (lone && !presented && !droppedTensPre && (listed || named || prev || far)) {
        mention = { tok: t, ply, start: pending.length, end: pending.length + t.raw.length, far: false, contrast: prev && CONTRAST_PREV_RE.test(pending) };
        mention.far = far && !listed && !named && !prev;
        mentions = mentions.filter((o) => pending.slice(o.start, o.end) === o.tok.raw);
        mentions.push(mention);
        pending += t.raw;
        mentionAt = pending.length;
        seq = false;
        continue;
      }
      mentionAt = -1;
      let before = this.cursor;
      this.ahead = PUA_RE.test(t.san) || imageText ? aheadOf(i, undefined, 12) : [];
      if (imageText && t.main) {
        let memo: string[] | null = null;
        const near = this.ahead;
        const from = ply + this.base;
        this.far = () => {
          if (!memo) {
            const a = mainAhead(i);
            const b = a.length || near.length ? a : lineAhead(i, from);
            memo = b.length > near.length ? b : near;
          }
          return memo;
        };
      }
      // in the same sentence as the previous move ("…29.♔f1 c4 or win a pawn with 27...fxe4†") or a pure ";" move-pair
      // separator ("5. ......P-KR3; 6. BxKt, BxKt ch; 7. PxB"): stay in the active line rather than escaping to contexts
      const joined = last !== null && (!/[.!?;:]/.test(pending) || /^\s*[,;]+\s*$/.test(pending));
      // chapter main-line move: first at its end (after sections A)…E), "4.d4" continues
      // the chapter's 3…g6, not the 4.d4 of section E) 3…♗e7)
      const tokMain = t.main && !altDemoted && !stack.length;
      let spot = t.top ? this.topSpot(ply, t.san, t.check) : null;
      this.seq = aheadOf(i, undefined, imageText ? 8 : 4);
      if (imageText && t.num !== null) {
        const paraStart = !placed && !stack.length && !joined;
        this.useUpcomingDiag = paraStart;
        this.crossSeq = paraStart && this.seq.length < 4 ? lineAhead(i, ply + this.base).slice(0, 8) : [];
        const probes: Array<{ ply: number; san: string; next?: string }> = [];
        // subsequent numbered moves in the same paragraph at the same parenthesis depth (forward only)
        let pDepth = 0;
        for (let j = i + 1; j < toks.length && probes.length < 4; j++) {
          const q = toks[j];
          if (q.k === 'open') pDepth++;
          else if (q.k === 'close') pDepth = Math.max(0, pDepth - 1);
          else if (pDepth === 0 && q.k === 'move' && q.num !== null) {
            const qPly = plyOf(q)! - this.base;
            if (qPly <= ply) break;
            if (qPly <= ply + 6) probes.push({ ply: qPly, san: q.san, next: aheadOf(j)[0] });
          }
        }
        // only at the start of a new paragraph: probes from following paragraphs (e.g. labels a)/b) 16.h3)
        if (paraStart) {
          for (let u = 0; u < Math.min(4, this.upcoming.length) && probes.length < 4; u++) {
            const up = this.upcoming[u];
            if (up.diagram) continue;
            const ut = upcomingTokens(up, this.bare);
            for (let j = 0; j < ut.length && probes.length < 4; j++) {
              const q = ut[j];
              if (q.k === 'move' && q.num !== null) {
                if (!tokMain && q.main) break;
                const qPly = plyOf(q)! - this.base;
                if (qPly > ply && qPly <= ply + 6) {
                  const nx = ut.slice(j + 1).find((x): x is Extract<Token, { k: 'move' }> => x.k === 'move');
                  probes.push({ ply: qPly, san: q.san, next: nx?.san });
                  break;
                }
              }
            }
          }
        }
        this.paraProbes = probes;
      }
      // Mark the previous move if trailing pending prose held an inline "(Game N)" reference before a bold move
      if (last && !this.mainNodes.has(last) && INLINE_GAME_REF_RE.test(pending)) this.gameRefNodes.add(last);
      // Consecutive unnumbered continuation move ("6.Re1 b5"): stays directly on `last` when legal instead of jumping to another branch at the same ply.
      if (
        !spot &&
        t.num === null &&
        seq &&
        tokMain &&
        last &&
        last === this.cursor &&
        last !== this.mainTip &&
        ply === last.ply + 1 &&
        !/[\uE000-\uF8FF]/.test(t.san)
      ) {
        const directMove = this.legal(last, t.san, t.check);
        if (directMove) spot = { parent: last, move: directMove };
      }
      // Mid-sentence bold reply explicitly continuing a non-bold variation ("Alternatively 6...Nf6 is met by 7.Qd2"):
      // keep it attached to the active non-bold variation `last` instead of jumping back to `mainTip` mid-sentence.
      if (
        !spot &&
        tokMain &&
        !stack.length &&
        !label &&
        !labelNext &&
        !this.mainTip.isRoot &&
        last &&
        last !== this.mainTip &&
        !this.mainNodes.has(last) &&
        ply === last.ply + 1 &&
        PROSE_VAR_INTRO_RE.test(pending)
      ) {
        const contMove = this.legal(last, t.san, t.check);
        if (contMove) spot = { parent: last, move: contMove };
      }
      // For a bold main-line move outside brackets/labels once the game has started, try local `tries` first and
      // defer tree-wide `recent()` search until after `mainTip` misread-move-number and 1-move gap recovery run
      // (so a typo like "36...Kd8" after "37.Qxg6+" is not hijacked into an unrelated old variation).
      const deferGlobal = Boolean(tokMain && !stack.length && !label && !labelNext && !this.mainTip.isRoot);
      const savedSeq = deferGlobal ? this.seq : [];
      const savedCrossSeq = deferGlobal ? this.crossSeq : [];
      const savedProbes = deferGlobal ? this.paraProbes : [];
      const savedUseDiag = deferGlobal ? this.useUpcomingDiag : false;
      const savedAhead = deferGlobal ? this.ahead : [];
      const savedFar = deferGlobal ? this.far : undefined;
      spot ??= this.where(ply, t.san, tokMain, deferGlobal ? false : Boolean(label) || tokMain || Boolean(labelNext), !stack.length && !joined, false, t.check);
      this.seq = [];
      this.crossSeq = [];
      this.paraProbes = [];
      this.useUpcomingDiag = false;
      this.ahead = [];
      this.far = undefined;
      if (!t.main && !(mention && mention.ply === ply - 1) && nextIsSeq(i)) {
        // (an earlier reference in the same sentence, kept as text only because it was earlier than the line)
        mentions = mentions.filter((o) => pending.slice(o.start, o.end) === o.tok.raw);
        const want = ply - 1;
        const old = [...mentions].reverse().find((o) => o.ply === want);
        if (old?.far && !/[.!?;:]/.test(gapAfter(old))) mention = old;
      }
      if (mention && mention.ply === ply - 1 && !t.main && !(mention.contrast && spot && spot.parent === this.cursor)) {
        // the recent reference turned out to be the start of the line ("we will only study the 5.Bxc6 line… 5...dxc6 6.d3"); and
        // when the move also fits elsewhere, an isolated move earlier in the line ("Relatively best is 27.♘g2 when Black can
        // take back the pawn with 27...♖d3† 28.♔e2"), if the sequence plays further there, or ties and is in the same sentence
        // (the reference's position: where the following sequence plays further)
        this.seq = [t.san, ...aheadOf(i)];
        const m0 = this.where(mention.ply, mention.tok.san, false, false, !stack.length, false, mention.tok.check);
        this.seq = [];
        const near = !/[.!?;:]/.test(gapAfter(mention));
        // (comparison with the line past brackets and comments; tie: in the same sentence, or the move already exists in
        // `spot` and the reference is a new line: "But 17...f5!? is trickier. White has three options: a) 18.♗h6?")
        const sp = spot;
        const tie = near || Boolean(sp && sp.parent.children.some((c) => c.move === sp.move));
        const fits = m0 && !this.gaveUp(m0.parent, !last || last === this.mainTip ? pending.slice(0, mention.start) : '') && this.legalAfter(m0.parent, m0.move, t.san) && (!sp || this.fitsAfter(m0, sp, [t.san, ...lineAhead(i, ply + this.base)], tie));
        // (reference to an existing move, "9...Bd7 also clears the c-file, so that 10 Nc3? …": only the position of the
        // continuation; the text containing the reference stays before it)
        const known = fits && sp && m0 ? m0.parent.children.find((c) => c.move === m0.move) : undefined;
        if (known) spot = { parent: known, move: this.legal(known, t.san, t.check) };
        else if (fits && m0) {
          const after = pending.slice(mention.end);
          pending = pending.slice(0, mention.start);
          const n0 = put(m0, before, false);
          this.after(n0, mention.tok);
          last = n0;
          pending = after;
          before = n0;
          spot = this.where(ply, t.san, false, false, !stack.length, false, t.check);
        }
      }
      mention = null;
      // Main-line move with a misread/typo move number (e.g. "36...Kd8" right after "37.Qxg6+", or OCR dots read
      // as digits "6 222 cxd4"): attach right onto `mainTip` if the side to move matches, the move is legal there,
      // and the next bold numbered main-line move at `mainTip.ply + 2` continues it legally.
      if (
        !spot &&
        tokMain &&
        !stack.length &&
        t.num !== null &&
        ply !== this.mainTip.ply + 1 &&
        !this.mainTip.isRoot &&
        (imageText || (this.isPlayerGame && !this.mainTip.children.some((c) => this.mainNodes.has(c)))) &&
        (imageText || ((this.mainTip.ply + 1 + this.base) % 2 === 0) === t.black)
      ) {
        const m = this.legal(this.mainTip, t.san, t.check);
        let nx: Extract<Token, { k: 'move' }> | undefined;
        for (let j = i + 1; j < toks.length && !nx; j++) {
          const q = toks[j];
          if (q.k === 'move' && q.main && q.num !== null) nx = q;
        }
        for (const up of this.upcoming) {
          if (nx) break;
          nx = upcomingTokens(up, this.bare).find((q): q is Extract<Token, { k: 'move' }> => q.k === 'move' && q.main && q.num !== null);
        }
        if (m && nx && plyOf(nx)! - this.base === this.mainTip.ply + 2 && this.legalAfter(this.mainTip, m, nx.san)) {
          spot = { parent: this.mainTip, move: m };
          ply = this.mainTip.ply + 1;
        }
      }
      if (!spot && t.num !== null && (t.main || ocrText || letterCipher)) {
        // one move was missed before this one (poor scanned-book text, word skipped by OCR): insert the
        // unique legal move after which this and following moves are playable; in a variation (OCR books) also when the number
        // of a missed White move stayed on Black's ("2 ♗b7" instead of "2 ♘c3 ♗b7")
        const anchor = t.top ? this.topTip : t.main ? this.mainTip : this.cursor;
        const shift = !t.main && !t.black && ply === anchor.ply + 1;
        if (ply === anchor.ply + 2 || shift) {
          const at = shift ? ply + 1 : ply;
          // (up to 12 moves ahead: "17 ♕e7 18 ♘xg5 … 21 ♖de1" distinguishes 17.♔b1 from 17.♖d2)
          const from = plyOf(t)! + (shift ? 1 : 0);
          // first the sequence as-is; if that is not enough to disambiguate one move, the line past comments and variations
          let fill = this.gapMove(anchor, t.san, aheadOf(i, from, 12), t.main ? 1 : 3) || (ocrText || letterCipher ? this.gapMove(anchor, t.san, lineAhead(i, from), 4) : 0);
          // text read from an image: the main line that follows, past comments and variations ("1...♘c5! (3 points) … 2...♘d3
          // 3.♖b1 … 9.♔d1", where OCR lost "2.♔e2": only after it do they all play); not when only a piece of the move
          // survived, "18.♖f1† f5 19.♖xf5†" ("♖f5" without the symbol): there the only one that fits is usually another
          if (!fill && imageText && t.main && !shift && !/(?:^|[^A-Za-z])[a-h][1-8]/.test(pending)) fill = this.gapMove(anchor, t.san, mainAhead(i), 3);
          // (only White's setup moves, each with its comment: "1.e4 Normal. 2.♘c3 … 3.f4 One of the key
          // moves… 4.♘f3"; Black has no move in the book yet, so insert a null move "--", not an arbitrary legal move.
          // Never insert a null move "--" inside a named player game (`isPlayerGame`), an exercise, or any game where Black has already played.)
          const blackAlreadyMoved = this.game.mainline().some((n, idx) => idx % 2 === 1 && (n.move & F_NULL) === 0);
          if (!fill && this.game.isStandardStart && !this.isPlayerGame && !this.exercise && !blackAlreadyMoved && t.main && !t.black && !shift && !ocrText && !letterCipher && !nextIsSeq(i) && this.nullFits(anchor, t.san)) fill = NULL_MOVE;
          if (fill) {
            before = put({ parent: anchor, move: fill }, before, t.main);
            last = before;
            spot = this.where(at, t.san, t.main, true, !stack.length, true, t.check);
            if (spot) ply = at;
          }
        }
      }
      // Deferred tree-wide `recent()` fallback for bold main-line moves (only if `mainTip` typo & gap recovery did not apply)
      if (!spot && deferGlobal) {
        this.seq = savedSeq;
        this.crossSeq = savedCrossSeq;
        this.paraProbes = savedProbes;
        this.useUpcomingDiag = savedUseDiag;
        this.ahead = savedAhead;
        this.far = savedFar;
        spot = this.where(ply, t.san, tokMain, true, !stack.length && !joined, false, t.check);
        this.seq = [];
        this.crossSeq = [];
        this.paraProbes = [];
        this.useUpcomingDiag = false;
        this.ahead = [];
        this.far = undefined;
      }
      // wrong move number inside a move sequence ("The Petroff, 1 e4 e5 3 Nf3 Nf6"): right after the move just
      // inserted, with no text in between, with the right color, if this move and the next are playable there
      const prevTok = i >= 2 && toks[i - 1].k === 'text' && !toks[i - 1].raw.trim() ? toks[i - 2] : null;
      const glued = prevTok?.k === 'move' && last !== null && last.san.replace(/[+#!?]/g, '') === prevTok.san.replace(/[+#!?]/g, '');
      if (!spot && t.num !== null && last && glued && !pending.trim() && ply === last.ply + 3) {
        const m = this.legal(last, t.san, t.check);
        const nx = aheadOf(i)[0];
        if (m && nx && this.legalAfter(last, m, nx)) {
          spot = { parent: last, move: m };
          ply = last.ply + 1;
        }
      }
      // section without its opening moves: its start taken from a previous game (`seedLine`)
      if (
        !spot &&
        t.num !== null &&
        ply > 1 &&
        !this.exercise &&
        !this.lazy &&
        !this.fromImage &&
        this.seeds.length &&
        !this.game.root.children.length &&
        ((this.bare && t.main) || (!this.bare && !REFERENCE_SEQ_RE.test(pending) && (Boolean(label) || this.isPlayerGame || (t.main && aheadOf(i).length >= 1) || aheadOf(i).length >= 2)))
      ) {
        const minFollow = this.bare || label || this.isPlayerGame ? 0 : 1;
        const path = this.seedLine(ply, t.san, aheadOf(i), minFollow);
        if (path) {
          let at = this.game.root;
          for (const s of path) at = this.play(at, s.move, true);
          const m = this.legal(at, t.san, t.check);
          if (m) spot = { parent: at, move: m };
        }
      }
      // Dropped 1st digit of move number ("26...Kh8" -> "6...Kh8", "7...Qc4 Then both 18.Nd5 Bxd5"):
      // applies safely to both bold main-line moves and non-bold variations when verified by continuation legality.
      if (!spot && t.num !== null && t.num >= 1 && t.num <= 9) {
        const hit = droppedTensPre ?? findDroppedTens();
        if (hit) {
          spot = { parent: hit.parent, move: hit.move };
          ply = hit.expPly;
        }
      }
      // variation starting from another point in the analysis: where at least 3 of its moves are playable in sequence
      if (!spot && t.num !== null) spot = this.anchor(ply, [t.san, ...aheadOf(i)]);
      // the game has ended ("40. a2-a3 Black resigned.", or named player game after "1-0"/"0-1"):
      // the analysis after it does not continue the main line and stays cleanly as comment text (not an unplaced warning)
      const stoppedAtGameEnd = Boolean(spot && !t.main && this.gaveUp(spot.parent, !last || last === this.mainTip ? pending : ''));
      if (stoppedAtGameEnd) spot = null;
      if (!spot) {
        if (t.num !== null && !stoppedAtGameEnd) this.unplaced.push({ page: p.page, text: snippet(text, t.raw) });
        pending += t.raw;
        seq = false;
        if (labelNext) {
          labelNext = null;
          this.hints = [];
        }
        continue;
      }
      const known = spot.parent.children.find((c) => c.move === spot.move);
      if (lone && known && this.descends(this.cursor, known)) {
        pending += t.raw;
        mentionAt = pending.length;
        seq = false;
        continue;
      }
      // Inline "(Game N)" reference right after an alternative move ("and 5...e6 (Game 20)."):
      // keep it as a variation (never let it steal `mainTip` even if bold) and mark it so following bold moves prefer `mainTip`.
      const afterMoveRaw = toks
        .slice(i + 1, i + 12)
        .map((x) => x.raw)
        .join('');
      const hasInlineGameRef =
        /^\s*[!?]{0,2}\s*\(\s*(?:see\s+|in\s+|cf\.?\s+)?(?:game|example)\s+\d{1,3}\b[^()]{0,30}\)/i.test(afterMoveRaw);
      if (hasInlineGameRef && !stack.length && !label && !labelNext && spot.parent.children.length > 0 && spot.parent.children[0].move !== spot.move) {
        if (tokMain) altDemoted = true;
      }
      // OCR text: falsely bolded alternative (outside parentheses) at the same ply where `mainTip`
      // is still waiting for a reply (0 children), or after a variation intro phrase ("Instead…", "because of:", "also"),
      // stays a variation and does not steal the main line from an existing move
      if (imageText && !stack.length && !label && !labelNext && tokMain) {
        if (spot.parent.children[0] === this.mainTip && !this.mainTip.children.length && spot.parent.children[0].move !== spot.move) altDemoted = true;
        else if (
          spot.parent.children.length > 0 &&
          spot.parent.children[0].move !== spot.move &&
          (/\b(?:because of|instead(?:\s+[^.;!?]{0,40})?|also|for example|e\.g\.|fails to|could have(?:\s+[^.;!?]{0,30})?|more prudent(?:\s+[^.;!?]{0,25})?|went wrong with|rather than|as in|such as)\s*:?\s*$/i.test(pending) ||
            (!placed && !pending.trim() && this.prevVarIntro))
        ) {
          altDemoted = true;
        }
      }
      // Digital EPUB/PDF annotated games: bold commentary alternative inside prose (e.g. "After 16...f5? 17.exf5",
      // "Here too Black should try 36...f6 37.gxf6", or "14.Ne3!? Nf8 15.c4..." with non-bold continuation)
      // when `parent` already has a bold main-line move: demote to variation so it never hijacks `mainTip`.
      if (
        !imageText &&
        this.isPlayerGame &&
        !stack.length &&
        !label &&
        !labelNext &&
        tokMain &&
        spot.parent.children.length > 0 &&
        this.mainNodes.has(spot.parent.children[0]) &&
        spot.parent.children[0].move !== spot.move
      ) {
        const nextMv = toks.slice(i + 1).find((q): q is Extract<Token, { k: 'move' }> => q.k === 'move');
        const hasProseBefore = /\p{L}{2,}/u.test(pending);
        const hasNonBoldContinuation = Boolean(nextMv && !nextMv.main) || (!nextMv && /\p{L}{3,}/u.test(afterMoveRaw));
        if (hasProseBefore || hasNonBoldContinuation) altDemoted = true;
      }
      if (!inProseVar && !t.main && !stack.length && !label && !labelNext && this.cursor !== this.game.root && pending.trim() && PROSE_VAR_INTRO_RE.test(pending)) {
        inProseVar = true;
        proseSavedCursor = this.cursor;
      }
      const keepMain = !citedMiniature && !stack.length && ((t.main && !altDemoted) || (unnumberedBlackReply && spot.parent === this.mainTip && !inProseVar));
      const node = put(spot, before, keepMain, inProseVar || citedMiniature);
      if (keepMain && this.mainNodes.has(node)) this.gameEnded = false;
      if (citedMiniature && !this.mainNodes.has(node)) this.citedMiniatureNodes.add(node);
      if (hasInlineGameRef && !this.mainNodes.has(node)) this.gameRefNodes.add(node);
      if (t.top) this.topTip = node;
      this.after(node, t);
      // book without bold for the main line (Windows OCR): a single alternative move followed by a comment ("6 d3 is correct")
      // is a variation; reading continues from the line's move ("6…♘c5" after 6.a3?)
      if (lone && letterCipher && boldless && !before.isRoot && spot.parent === before.parent && node !== before) this.cursor = before;
      last = node;
      seq = true;
      if (labelNext) {
        this.labels.set(labelNext, { first: node, end: node });
        inLabel = labelNext;
        labelNext = null;
        this.hints = [];
      } else if (!stack.length) {
        // the label's line advances: sub-labels (e.g. A1 -> A1a, A1b) start from its end
        const curLab = inLabel ?? (label ? label[1] : this.activeLabel);
        const l = curLab ? this.labels.get(curLab) : undefined;
        if (l && this.descends(node, l.first)) l.end = node;
      }
    }
    this.tail = (this.bare || ocrText || letterCipher || imageText) && seq && !stack.length && !pending.trim() && !isMainPara;
    // remainder: on the paragraph's last move or the current node
    while (stack.length) this.cursor = stack.pop()!;
    if (pending.trim()) {
      if (last) {
        this.addComment(last, pending);
        if (citedMiniature && !this.mainNodes.has(last)) this.citedMiniatureNodes.add(last);
      } else {
        this.addComment(this.cursor, pending);
        if (citedMiniature && !this.mainNodes.has(this.cursor)) this.citedMiniatureNodes.add(this.cursor);
      }
    }
    if (proseSavedCursor && !isMainPara) this.cursor = proseSavedCursor;
    this.hints = [];
    this.prevVarIntro = imageText && /\b(?:because of|for example|fails to|instead|as in|such as)\s*:\s*$/i.test(text);
    if (isMainPara) {
      if (!this.mainNodes.has(this.cursor)) this.resume = { at: this.cursor, colon: /:\s*$/.test(text) };
      this.cursor = this.mainTip;
      this.activeLabel = null;
      // dotless move numbers: after a section list, parsing returns to the branching point
      const first = firstPlaced as GameNode | null;
      if (this.bare && first?.parent && SECTION_GUIDE_RE.test(text)) this.cursor = this.mainTip = first.parent;
    } else if (this.activeLabel) {
      // the label's line advances as long as subsequent paragraphs continue it
      const l = this.labels.get(this.activeLabel);
      if (l && this.descends(this.cursor, l.first)) l.end = this.cursor;
    }
  }

  private descends(n: GameNode | null, of: GameNode): boolean {
    for (; n; n = n.parent) if (n === of) return true;
    return false;
  }

  /**
   * Where label `name` starts: "A2)" beside "A1)" (same parent), "A1)" inside "A)"'s line.
   * A repeated label starts a new group (new branching point).
   */
  private labelHints(name: string): GameNode[] {
    const parentOf = (l: string) => (l.includes('.') ? l.replace(/\.\d+$/, '') : l.length > 1 ? l.slice(0, -1) : null);
    // dotless move numbers: each note has its own labels, so "(a)" starts a new group (stale "(b)", "(c)"
    // would otherwise route the move to another note's branching point)
    if (this.bare && /^[aA]$/.test(name)) this.labels.clear();
    if (this.labels.has(name)) {
      if (parentOf(name) === null) this.labels.clear();
      else for (const k of [...this.labels.keys()]) if (k.startsWith(name)) this.labels.delete(k);
    }
    const out: GameNode[] = [];
    const parent = parentOf(name);
    const sibs = [...this.labels.entries()].filter(([k]) => k !== name && parentOf(k) === parent).reverse();
    for (const [, v] of sibs) if (v.first.parent) out.push(v.first.parent);
    for (let p = parent; p; p = parentOf(p)) {
      const v = this.labels.get(p);
      if (v) out.push(v.end, v.first);
    }
    return out;
  }

  private after(node: GameNode, t: Extract<Token, { k: 'move' }>): void {
    // who played, from the position after the move: text ply is counted from the diagram (`base`), and in a
    // game starting from a Black-to-move diagram it gave the opposite color ("26.♔f1→" as $41)
    const white = node.fen.split(' ')[1] === 'b';
    // "Qh5+=": check and "=" when the move gives check, otherwise "+=" = ⩲
    const nags = t.plus && /[+#]$/.test(node.san) ? t.nags.slice(1) : t.nags;
    const pre = t.pre ? [PREFIX_NAGS[t.pre]] : [];
    for (const n of [...pre, ...nagsOf(nags, white)]) if (!node.nags.includes(n)) node.nags.push(n);
    this.cursor = node;
  }

  /**
   * A caption under a diagram, "Position after: 19...h5!?": its move leads to the diagram's position. A label
   * "Diagram 4-3" is a caption only when its first numbered move is already on the line, or when it has none. In a
   * scanned book the label beside the diagram sticks to the first line of the text ("Diagram 4-3 1.d3! White has a
   * tempo…"): the move is then the first one from the diagram's position, and the paragraph is read as text. As a
   * caption it was lost whole, with all of its moves.
   */
  isCaption(p: BookParagraph): boolean {
    if (p.caption) return true;
    if (!CAPTION_RE.test(p.text)) return false;
    if (!DIAGRAM_LABEL_RE.test(p.text)) return true;
    const mv = captionMove(p, this.bare);
    return !mv || this.captionNode(mv) !== null;
  }

  /** The node of a caption's move: on the cursor's path or the main line, otherwise the latest identical move. */
  private captionNode(mv: Extract<Token, { k: 'move' }>): GameNode | null {
    const ply = (mv.num! - 1) * 2 + (mv.black ? 2 : 1);
    const same = (n: GameNode | null) => n && n.ply === ply && sanKey(n.san) === sanKey(mv.san);
    const onPath = (from: GameNode) => {
      let n: GameNode | null = from;
      while (n && n.ply > ply) n = n.parent;
      return same(n) ? n : null;
    };
    let hit = onPath(this.cursor) ?? onPath(this.mainTip);
    if (!hit) for (let i = this.order.length - 1; i >= 0 && !hit; i--) if (same(this.order[i])) hit = this.order[i];
    return hit;
  }

  /**
   * Diagram text read before its board: how many moves of `p` play one after the other from the diagram's position,
   * and how many in this game, from wherever the first numbered one fits. Those that do not continue the line (the
   * alternatives "1.♔b2= 1.♔c2=" after "1.♔b4!?") or do not play are skipped, without stopping it.
   */
  playsAhead(p: BookParagraph, placement: string, turn: 'w' | 'b' | null): { game: number; diagram: number } {
    const all = upcomingTokens(p, this.bare).filter((t): t is Extract<Token, { k: 'move' }> => t.k === 'move');
    const i0 = all.findIndex((t) => t.num !== null);
    if (i0 < 0) return { game: 0, diagram: 0 };
    const toks = all.slice(i0, i0 + 24);
    const abs = (t: Extract<Token, { k: 'move' }>) => (t.num === null ? null : (t.num - 1) * 2 + (t.black ? 2 : 1));
    const line = (fen: string, ply: number | null): number => {
      let pos: Position;
      try {
        pos = Position.fromFen(fen);
      } catch {
        return 0;
      }
      let n = 0;
      for (const t of toks) {
        const at = abs(t);
        if (at !== null && ply !== null && at !== ply + 1) {
          if (!n) return 0;
          continue;
        }
        const m = sanIn(pos, t.san);
        if (!m) {
          if (!n) return 0;
          continue;
        }
        pos.makeMove(m);
        ply = at ?? (ply === null ? null : ply + 1);
        if (++n >= 12) break;
      }
      return n;
    };
    // (in this game: from every node where the first numbered move follows)
    const want = abs(toks[0])! - 1 - this.base;
    let game = 0;
    const walk = (n: GameNode) => {
      if (n.ply === want) game = Math.max(game, line(n.fen, n.ply + this.base));
      else if (n.ply < want) for (const c of n.children) walk(c);
    };
    walk(this.game.root);
    return { game, diagram: line(diagramFen(placement, turn ?? (toks[0].black ? 'b' : 'w')), null) };
  }

  /** "Position after: 13.0-0": the diagram's position; reading continues from there. */
  private caption(p: BookParagraph): void {
    const mv = captionMove(p, this.bare);
    if (!mv) return;
    const hit = this.captionNode(mv);
    if (hit) this.cursor = hit;
  }

  /**
   * OCR text: at any branch where the first move (`children[0]`) became `mainNodes` from an isolated
   * false bold (1-2 bold nodes deep), while a sibling move has a clearly deeper, continuous main line
   * (≥ 3 bold nodes and ≥ 2× the first), promote the true main line to `children[0]`.
   */
  reconcileMainline(playerGame = false): void {
    if (imageText || playerGame) {
      const memo = new Map<GameNode, number>();
      const boldDepth = (n: GameNode): number => {
        const hit = memo.get(n);
        if (hit !== undefined) return hit;
        let best = 0;
        for (const c of n.children) {
          const d = boldDepth(c);
          if (d > best) best = d;
        }
        const res = (this.mainNodes.has(n) ? 1 : 0) + best;
        memo.set(n, res);
        return res;
      };
      const walk = (n: GameNode) => {
        if (n.children.length >= 2) {
          const first = n.children[0];
          if (this.mainNodes.has(first)) {
            const d0 = boldDepth(first);
            const maxShort = playerGame ? 8 : 4;
            if (d0 <= maxShort) {
              let best = first;
              let bestD = d0;
              for (let k = 1; k < n.children.length; k++) {
                const c = n.children[k];
                if (!this.mainNodes.has(c)) continue;
                const dk = boldDepth(c);
                const strongLead = d0 <= 2 ? dk >= 3 && dk >= d0 * 2 : dk >= Math.max(16, d0 * 3);
                if (strongLead && dk > bestD) {
                  best = c;
                  bestD = dk;
                }
              }
              if (best !== first) {
                n.children.splice(n.children.indexOf(best), 1);
                n.children.unshift(best);
              }
            }
          }
        }
        for (const c of n.children) walk(c);
      };
      walk(this.game.root);
    }
    const labeledNodes = new Set<GameNode>();
    for (const l of this.labels.values()) labeledNodes.add(l.first);
    for (const s of this.sections) labeledNodes.add(s.node);
    rescueBuriedMainline(this.game.root, {
      playerGame,
      exercise: this.exercise,
      proseSidelines: this.proseSidelines,
      labeledNodes,
      mainNodes: this.mainNodes,
    });
  }

  /** When the first continuation is a single bare move while another is analyzed, make the analyzed one first. */
  promoteLines(playerGame = false): void {
    this.reconcileMainline(playerGame);
    const size = (n: GameNode): number => n.children.reduce((s, c) => s + 1 + size(c), 0);
    const walk = (n: GameNode) => {
      const first = n.children[0];
      if (first && !this.mainNodes.has(first) && n.children.length > 1) {
        const real = this.proseSidelines.has(first) ? n.children.find((c) => !this.proseSidelines.has(c)) : undefined;
        if (real) {
          n.children.splice(n.children.indexOf(real), 1);
          n.children.unshift(real);
        } else if (!first.children.length) {
          let best = first;
          for (const c of n.children) if (!this.mainNodes.has(c) && (this.proseSidelines.has(first) || !this.proseSidelines.has(c)) && size(c) > size(best)) best = c;
          if (best !== first) {
            n.children.splice(n.children.indexOf(best), 1);
            n.children.unshift(best);
          }
        }
      }
      // text before a move that remained the first continuation: comment on the previous move (not "{…} {…}")
      const lead = n.children[0];
      if (lead?.preComment && !n.isRoot) {
        n.comment = n.comment ? `${n.comment} ${lead.preComment}` : lead.preComment;
        lead.preComment = '';
      }
      for (const c of n.children) walk(c);
    };
    walk(this.game.root);
  }

  /**
   * Final comment cleanup: "mate" after a checkmating move ("#" already shows it) and a bare
   * result ("1-0") are stripped; the main-line result becomes the game result.
   */
  tidy(): void {
    const walk = (n: GameNode, main: boolean) => {
      if (n.comment && !n.isRoot && /^mate\b/i.test(n.comment)) {
        try {
          // (and anything left with only punctuation: "mate ;" before the next variation)
          if (Position.fromFen(n.fen).isCheckmate()) n.comment = n.comment.replace(/^mate\b[.!]?\s*/i, '').replace(/^[\s.,;:]+$/, '');
        } catch {
          // invalid position: keep the comment
        }
      }
      const res = /^(?:\((1[\u2013-]0|0[\u2013-]1|½[\u2013-]½|1\/2[\u2013-]1\/2)\)|(1[\u2013-]0|0[\u2013-]1|½[\u2013-]½|1\/2[\u2013-]1\/2))(?![\d,])[.]?\s*/.exec(n.comment);
      // (keep in a variation: it is the result of the cited game, "16…♔xh7 0-1 (Sikula-Marzolo)")
      if (res && main && !this.citedMiniatureNodes.has(n)) {
        const tok = res[1] ?? res[2];
        if (this.game.headers.Result === '*') this.game.headers.Result = tok.replace(/\u2013/g, '-').replace('½-½', '1/2-1/2');
        n.comment = n.comment.slice(res[0].length);
      } else if (main && !n.children.length && !this.citedMiniatureNodes.has(n) && this.game.headers.Result === '*') {
        const trailRes = /\s+(?:\((1[\u2013-]0|0[\u2013-]1|½[\u2013-]½|1\/2[\u2013-]1\/2)\)|(1[\u2013-]0|0[\u2013-]1|½[\u2013-]½|1\/2[\u2013-]1\/2))\.?$/.exec(n.comment);
        if (trailRes) {
          const tok = trailRes[1] ?? trailRes[2];
          this.game.headers.Result = tok.replace(/\u2013/g, '-').replace('½-½', '1/2-1/2');
          n.comment = n.comment.slice(0, trailRes.index).trimEnd();
        }
      }
      n.children.forEach((c, i) => walk(c, main && i === 0));
    };
    walk(this.game.root, true);
    // game (with venue or year) ending in checkmate or resignation without a written result
    const h = this.game.headers;
    if (h.Result !== '*' || (h.Site === '?' && h.Date === '????.??.??') || this.exercise) return;
    // (the book's line of moves, `mainNodes`: the children's order is not final yet, and the first one may
    // be a variation)
    let end = this.game.root;
    while (end.children[0]) end = end.children.find((c) => this.mainNodes.has(c)) ?? end.children[0];
    if (end.isRoot || this.citedMiniatureNodes.has(end)) return;
    let mate = false;
    try {
      mate = Position.fromFen(end.fen).isCheckmate();
    } catch {
      mate = false;
    }
    const resigned = /\b(white|black)\s+(?:resigned|resigns|gave up)\b/i.exec(end.comment);
    // (the side to move in the mated position lost; not the parity of `ply`, which counts from the root: in a game from
    // a diagram with Black to move, "1...♕g2†!! … 3...♘h3#", it gave 1-0)
    if (mate) h.Result = end.fen.split(' ')[1] === 'b' ? '1-0' : '0-1';
    else if (resigned) h.Result = resigned[1].toLowerCase() === 'black' ? '1-0' : '0-1';
  }

  /** The end of the main line of a game that ended by resignation or an agreed draw ("40.a3 Black resigned."),
   * in its comment or in the `before` text that follows and is not in a comment yet. Only in long algebraic: in other
   * books the continuation after the resignation ("White resigned, since … 5.Kc2 Kxb4 6.Kd3") stays moves, as before. */
  private gaveUp(n: GameNode, before = ''): boolean {
    if (n !== this.mainTip || n.children.length) return false;
    if (longNotation && GAVE_UP_RE.test(`${n.comment} ${before}`)) return true;
    // Named player game ended with an explicit result token ("44.h4 1-0 ...", standalone "0-1" paragraph,
    // or resignation prose right before a standalone result paragraph): keep post-resignation analysis as comment text.
    if (this.isPlayerGame && this.mainNodes.has(n)) {
      const hasUpcomingBoldMove = [...this.upcoming, ...this.nextParas]
        .slice(0, 12)
        .some((up) => !up.diagram && upcomingTokens(up, this.bare).some((tk) => tk.k === 'move' && tk.main && tk.num !== null));
      if (hasUpcomingBoldMove) return false;
      if (this.gameEnded) return true;
      const startResRe = /^\s*(?:\((?:1[\u2013-]0|0[\u2013-]1|1\/2[\u2013-]1\/2|½[\u2013-]½)\)|(?:1[\u2013-]0|0[\u2013-]1|1\/2[\u2013-]1\/2|½[\u2013-]½))(?=$|[\s.,;)])/;
      if (startResRe.test(n.comment) || startResRe.test(before)) return true;
      // Bare result token after sentence punctuation (e.g. "Threatening 20...Qg2#. 0-1 There is no defence:"), excluding cited years ("2008 1-0")
      const midResRe = /(?:[.!?]\s+)(?:1[\u2013-]0|0[\u2013-]1|1\/2[\u2013-]1\/2|½[\u2013-]½)(?=$|[\s.,;)])/;
      if (midResRe.test(n.comment) || midResRe.test(before)) return true;
      const nextBareRes =
        this.upcoming.length > 0 &&
        /^(?:\((?:1[\u2013-]0|0[\u2013-]1|1\/2[\u2013-]1\/2|½[\u2013-]½)\)|(?:1[\u2013-]0|0[\u2013-]1|1\/2[\u2013-]1\/2|½[\u2013-]½))\.?$/.test(
          this.upcoming[0].text.trim(),
        );
      if (nextBareRes && /\b(?:resign(?:s|ed)?|capitulat(?:ion|ed|es)?|gives?\s+up|gave\s+up|no\s+defen[cs]e|no\s+escape|throws?\s+in\s+the\s+towel)\b/i.test(`${n.comment} ${before}`)) {
        return true;
      }
    }
    return false;
  }

  /** Text at the end of the main line (a chapter conclusion), without parsing moves. */
  noteEnd(text: string): void {
    let n = this.game.root;
    while (n.children[0]) n = n.children[0];
    this.addComment(n, text);
  }

  /** Move-free text (section intro, exercises): attach to the current node. */
  note(text: string): void {
    this.addComment(this.cursor, text);
  }
}

/** "Sentence. Sentence. If Black plays" → ["Sentence. Sentence.", "If Black plays"]. */
function splitLead(s: string): [string, string] {
  let cut = -1;
  const re = /[.!?]["”)]?\s+(?=[A-ZΑ-Ω"“(])/g;
  for (let m = re.exec(s); m; m = re.exec(s)) cut = m.index + m[0].length;
  return cut < 0 ? ['', s] : [s.slice(0, cut), s.slice(cut)];
}

const sanKey = (s: string) => s.replace(/[+#!?]/g, '').replace(/0/g, 'O');

function cleanComment(s: string): string {
  return s
    .replace(/[¢£¤¥¦]\s?(?=[a-h1-8]?x?[a-h][1-8])/g, (c) => FIGURINES_CB[c.trim()])
    .replace(/[¢£¤¥¦]/g, (c) => FIGURINES_CB[c])
    .replace(/†/g, '+')
    .replace(/‡/g, '#')
    .replace(/[²³÷]/g, (c) => ({ '²': '⩲', '³': '⩱', '÷': '∞' })[c] ?? c)
    .replace(/(?<!\p{Script=Greek})[μµ](?!\p{Script=Greek})/gu, '∓')
    // ("⯹" is not rendered by any Windows font)
    .replace(/⯹/g, '=/∞')
    .replace(/[{}]/g, (c) => (c === '{' ? '(' : ')'))
    .replace(
      /(?:^|\s)(?:(?:\.\s*){4,}|(?:\u2026\s*){2,}|\u2026\s*\.\s*\.|\.\s*\.\s*\u2026)\s*\d{1,4}(?!\s*[.\u2026]\s*[KQRBNa-hO0])(?:\s+(?:Part|Chapter|Section|Appendix|Index)\s*\d{0,3}\b[^.;!\n]{0,45})*/gi,
      ' ',
    )
    .replace(/\s+/g, ' ')
    // (not before the "..." of a Black move: "idea is ...Nh4")
    .replace(/\s+(?!\.\.\.)([,.;:!?)\]])/g, '$1')
    .replace(/([([])\s+/g, '$1')
    .replace(/^[\s,;:]+/, '')
    // a single leading period (end of the move's sentence), not the "..." of a Black move
    .replace(/^\.(?!\.)\s*/, '')
    // the ";" separating two variations in the book ("…♘xc2=; 10…0-0-0") does not belong to the comment
    .replace(/\s*;$/, '')
    .trim();
}

/**
 * Impossible diagram position: the non-moving side (`side`) is in check, or without `side` both kings
 * are in check. Usually two identical pieces with swapped colors, like the queens on d8/d1
 * ("rnbQkb1r/…/RNBqKB1R"). Swaps the colors of such a pair when doing so leaves neither king in check;
 * otherwise the position is kept as-is.
 */
export function swapColors(placement: string, side?: 'w' | 'b'): string {
  const check = (pl: string, s: 'w' | 'b') => {
    try {
      return Position.fromFen(`${pl} ${s} - - 0 1`).inCheck();
    } catch {
      return true;
    }
  };
  if (side ? !check(placement, side === 'w' ? 'b' : 'w') : !(check(placement, 'w') && check(placement, 'b'))) return placement;
  const grid = [...placement.split('/').join('').replace(/\d/g, (d) => '.'.repeat(Number(d)))];
  if (grid.length !== 64) return placement;
  const text = (g: string[]) => [0, 1, 2, 3, 4, 5, 6, 7].map((r) => g.slice(r * 8, r * 8 + 8).join('').replace(/\.+/g, (m) => String(m.length))).join('/');
  for (const t of 'QRBNP')
    for (let a = 0; a < 64; a++) {
      if (grid[a] !== t) continue;
      for (let b = 0; b < 64; b++) {
        if (grid[b] !== t.toLowerCase()) continue;
        const g = [...grid];
        g[a] = t.toLowerCase();
        g[b] = t;
        const pl = text(g);
        if (!check(pl, 'w') && !check(pl, 'b')) return pl;
      }
    }
  return placement;
}

/**
 * If a FEN placement has exactly one White queen ('Q') and one Black queen ('q'),
 * returns the placement with their colors swapped ('Q' <-> 'q'); otherwise returns null.
 */
export function swapQueenPair(placement: string): string | null {
  const grid = [...placement.split('/').join('').replace(/\d/g, (d) => '.'.repeat(Number(d)))];
  if (grid.length !== 64) return null;
  let wIdx = -1;
  let bIdx = -1;
  for (let i = 0; i < 64; i++) {
    if (grid[i] === 'Q') {
      if (wIdx >= 0) return null;
      wIdx = i;
    } else if (grid[i] === 'q') {
      if (bIdx >= 0) return null;
      bIdx = i;
    }
  }
  if (wIdx < 0 || bIdx < 0) return null;
  grid[wIdx] = 'q';
  grid[bIdx] = 'Q';
  return [0, 1, 2, 3, 4, 5, 6, 7]
    .map((r) => grid.slice(r * 8, r * 8 + 8).join('').replace(/\.+/g, (m) => String(m.length)))
    .join('/');
}

/** True only for a structurally valid chess diagram placement (1 K, 1 k, <= 32 pieces, no pawns on ranks 1/8). */
export function isValidDiagramPlacement(placement: string): boolean {
  const rows = placement.split('/');
  if (rows.length !== 8) return false;
  let wK = 0;
  let bK = 0;
  let total = 0;
  for (let r = 0; r < 8; r++) {
    let file = 0;
    for (const ch of rows[r]) {
      if (ch >= '1' && ch <= '8') {
        file += ch.charCodeAt(0) - 48;
      } else if ('PNBRQKpnbrqk'.includes(ch)) {
        file++;
        total++;
        if (ch === 'K') wK++;
        else if (ch === 'k') bK++;
        else if ((ch === 'P' || ch === 'p') && (r === 0 || r === 7)) return false;
      } else {
        return false;
      }
    }
    if (file !== 8) return false;
  }
  return wK === 1 && bK === 1 && total <= 32;
}

/** True when the non-moving side's king is already in check (illegal FEN position). */
function oppKingInCheck(fen: string): boolean {
  const parts = fen.trim().split(/\s+/);
  if (parts.length < 2) return true;
  const opp = parts[1] === 'b' ? 'w' : 'b';
  try {
    return Position.fromFen(`${parts[0]} ${opp} - - 0 1`).inCheck();
  } catch {
    return true;
  }
}

/** True when at least one side to move has a legal non-opponent-in-check turn. */
export function hasLegalTurn(placement: string): boolean {
  return !oppKingInCheck(`${placement} w - - 0 1`) || !oppKingInCheck(`${placement} b - - 0 1`);
}

/** Split square differences between non-pawn pieces (K/Q/R/B/N) and pawns/empty (P/p/.). */
function pieceAndPawnDiff(a: string, b: string): { pieceDiff: number; pawnDiff: number } {
  const expand = (pl: string) => pl.replace(/\d/g, (n) => '.'.repeat(Number(n))).replace(/\//g, '');
  const xa = expand(a);
  const xb = expand(b);
  if (xa.length !== 64 || xb.length !== 64) return { pieceDiff: 64, pawnDiff: 0 };
  let pieceDiff = 0;
  let pawnDiff = 0;
  for (let i = 0; i < 64; i++) {
    if (xa[i] === xb[i]) continue;
    const isPawnOrEmpty = (c: string) => c === '.' || c === 'P' || c === 'p';
    if (isPawnOrEmpty(xa[i]) && isPawnOrEmpty(xb[i])) pawnDiff++;
    else pieceDiff++;
  }
  return { pieceDiff, pawnDiff };
}

/**
 * Compares a tree placement against an OCR diagram placement over 64 squares:
 * - `missing`: piece in `treePlacement` missing (empty) in `diagPlacement`
 * - `extra`: empty square in `treePlacement` occupied in `diagPlacement`
 * - `wrong`: different piece on the same occupied square
 */
export function subsetBoardDiff(treePlacement: string, diagPlacement: string): { missing: number; extra: number; wrong: number } {
  const expand = (pl: string) => pl.replace(/\d/g, (n) => '.'.repeat(Number(n))).replace(/\//g, '');
  const xa = expand(treePlacement);
  const xb = expand(diagPlacement);
  if (xa.length !== 64 || xb.length !== 64) return { missing: 0, extra: 0, wrong: 64 };
  let missing = 0;
  let extra = 0;
  let wrong = 0;
  for (let i = 0; i < 64; i++) {
    if (xa[i] === xb[i]) continue;
    if (xb[i] === '.') missing++;
    else if (xa[i] === '.') extra++;
    else wrong++;
  }
  return { missing, extra, wrong };
}

/** True when two boards (>= 12 pieces) share nearly identical occupancy (<= 1 empty/occupied diff) with 1..6 mislabeled pieces. */
function sameOccupancyMislabeled(treePlacement: string, diagPlacement: string): boolean {
  const expand = (pl: string) => pl.replace(/\d/g, (n) => '.'.repeat(Number(n))).replace(/\//g, '');
  const xa = expand(treePlacement);
  if (xa.length !== 64) return false;
  let pieces = 0;
  for (let i = 0; i < 64; i++) if (xa[i] !== '.') pieces++;
  if (pieces < 12) return false;
  const sub = subsetBoardDiff(treePlacement, diagPlacement);
  return sub.missing + sub.extra <= 1 && sub.wrong >= 1 && sub.wrong <= 6;
}

const DIAGRAM_THREAT_PREV_RE =
  /(?:\b(?:threatens?(?:\s+to\s+[^.!?]{0,45})?|threat\s+(?:is|of)|intending|aiming\s+(?:at|for)|idea\s+(?:of|is)|plan\s+(?:is|of)|by|with(?:\s+the)?\s+(?:threat|idea|plan)\s+of)\s*)$/i;

/** True when a move immediately under a diagram is introduced as a prose threat/plan in the current sentence. */
function isDiagramThreatMove(beforeText: string): boolean {
  const parts = beforeText.split(/(?:[.!?]\s+(?=[A-Z\d])|[:;]\s*)/);
  const clause = parts[parts.length - 1] ?? beforeText;
  if (DIAGRAM_THREAT_PREV_RE.test(clause)) return true;
  if (/,\s*(?:so|but|however|therefore|hence|thus|now|here)\b/i.test(clause)) return false;
  return (
    /\b(?:threatens?|threat\s+(?:is|of)|intending|aiming\s+(?:at|for)|idea\s+(?:of|is)|plan\s+(?:is|of))\b[^.!?:;]{0,90}\b(?:by|and|or|then)\s*$/i.test(clause) ||
    /\b(?:threatens?|threat\s+(?:is|of))\b[^:;,!?]{0,90}\b(?:followed\s+by|and|then)\s*$/i.test(clause)
  );
}

/** True when a middlegame/opening placement (>= 20 pieces) has 1 'Q' on ranks 7-8 and 1 'q' on ranks 1-2. */
function hasSwappedQueenRanks(placement: string): boolean {
  const grid = [...placement.split('/').join('').replace(/\d/g, (d) => '.'.repeat(Number(d)))];
  if (grid.length !== 64) return false;
  let total = 0;
  let wRow = -1;
  let bRow = -1;
  let wCount = 0;
  let bCount = 0;
  for (let i = 0; i < 64; i++) {
    const c = grid[i];
    if (c === '.') continue;
    total++;
    if (c === 'Q') {
      wCount++;
      wRow = i >> 3;
    } else if (c === 'q') {
      bCount++;
      bRow = i >> 3;
    }
  }
  return total >= 20 && wCount === 1 && bCount === 1 && wRow <= 1 && bRow >= 6;
}

/**
 * Strong middlegame inverted-queen signature (>= 22 pieces): exactly 1 'Q' on ranks 7-8 and 1 'q' on ranks 1-2,
 * while both kings sit normally on their own sides ('K' on ranks 1-2, 'k' on ranks 7-8).
 */
export function hasMiddlegameInvertedQueens(placement: string): boolean {
  const grid = [...placement.split('/').join('').replace(/\d/g, (d) => '.'.repeat(Number(d)))];
  if (grid.length !== 64) return false;
  let total = 0;
  let wQRow = -1;
  let bQRow = -1;
  let wKRow = -1;
  let bKRow = -1;
  let wQ = 0;
  let bQ = 0;
  let wK = 0;
  let bK = 0;
  for (let i = 0; i < 64; i++) {
    const c = grid[i];
    if (c === '.') continue;
    total++;
    const row = i >> 3;
    if (c === 'Q') {
      wQ++;
      wQRow = row;
    } else if (c === 'q') {
      bQ++;
      bQRow = row;
    } else if (c === 'K') {
      wK++;
      wKRow = row;
    } else if (c === 'k') {
      bK++;
      bKRow = row;
    }
  }
  return total >= 22 && wQ === 1 && bQ === 1 && wK === 1 && bK === 1 && wQRow <= 1 && bQRow >= 6 && wKRow >= 6 && bKRow <= 1;
}

/**
 * For a new excerpt diagram with >= 20 pieces and inverted queen ranks ('Q' on ranks 7-8, 'q' on ranks 1-2),
 * verifies against the next 2-4 paragraphs + opponent-in-check legality whether swapping 'Q' <-> 'q' yields
 * strictly more legal moves (or fixes an illegal opponent check while playing >= 1 legal move).
 * For strong middlegame positions (>= 22 pieces with normal king ranks 'K' 1-2 and 'k' 7-8), accepts the swap
 * whenever swapped has no illegal opponent check and plays at least as well (>=) as the original.
 */
function maybeSwapQueensForExcerpt(
  placement: string,
  turn: 'w' | 'b' | null,
  nextParas: BookParagraph[],
  bare: boolean,
): string {
  const strongMid = hasMiddlegameInvertedQueens(placement);
  if (!strongMid && !hasSwappedQueenRanks(placement)) return placement;
  const swapped = swapQueenPair(placement);
  if (!swapped) return placement;

  const probeMoves: ProbeMove[] = [];
  for (const q of nextParas) {
    if (q.diagram || q.heading || probeMoves.length >= 12) break;
    const toks = tokenize(q.runs, bare).filter((t): t is Extract<Token, { k: 'move' }> => t.k === 'move');
    for (const t of toks) {
      if (probeMoves.length >= 12) break;
      probeMoves.push({ san: t.san, num: t.num, black: t.black });
    }
  }
  const firstNumIdx = probeMoves.findIndex((m) => m.num !== null);
  const moves = firstNumIdx > 0 ? probeMoves.slice(firstNumIdx) : probeMoves;
  while (moves.length && moves[0].num === null && /^[a-h][1-8]$/.test(moves[0].san)) moves.shift();

  const oppInCheck = (pl: string, side: 'w' | 'b'): boolean => oppKingInCheck(`${pl} ${side} - - 0 1`);

  if (!moves.length) {
    if (!strongMid) return placement;
    const swapLegal = turn ? !oppInCheck(swapped, turn) : !oppInCheck(swapped, 'w') || !oppInCheck(swapped, 'b');
    return swapLegal ? swapped : placement;
  }

  const first = moves[0];
  const sides: Array<'w' | 'b'> = first.num !== null ? [first.black ? 'b' : 'w'] : turn ? [turn] : ['w', 'b'];
  const origIllegal = sides.every((s) => oppInCheck(placement, s));
  const swapIllegal = sides.every((s) => oppInCheck(swapped, s));
  const origFit = movesFit(placement, turn, moves);
  const swapFit = movesFit(swapped, turn, moves);
  if (
    (!swapIllegal && swapFit > origFit) ||
    (origIllegal && !swapIllegal && swapFit >= 1) ||
    (strongMid && !swapIllegal && swapFit >= origFit)
  ) {
    return swapped;
  }
  return placement;
}

const INLINE_GAME_REF_RE = /\(\s*(?:see\s+|in\s+|cf\.?\s+)?(?:game|example|chapter|section)\s+\d{1,3}\b[^()]{0,30}\)/i;
const EMBEDDED_PLAYERS_REF_RE =
  /\b\p{Lu}\p{L}{2,}\s*[-\u2013\u2014]\s*\p{Lu}\p{L}{2,}[^()]{0,40}\b(?:1[5-9]|20)\d\d\b/u;
const SHORT_GAME_REF_RE = /\b(?:see\s+game|in\s+game|as\s+in\s+game|game\s+\d{1,3})\b/i;
const RESULT_COMMENT_RE =
  /(?:^|[\s.;!?])(?:1[-\u2013]0|0[-\u2013]1|½[-\u2013]½|1\/2[-\u2013]1\/2)(?![\d,])|\b(?:resigned|resigns|gave up|draw agreed|agreed (?:to )?a draw)\b/i;

/**
 * Rescue buried true mainlines across both named player games and non-player studies/endgames/theory.
 * Never promotes prose sidelines, labeled theory sections, or genuine embedded other-player games.
 */
function rescueBuriedMainline(
  root: GameNode,
  opts: {
    playerGame: boolean;
    exercise?: boolean;
    proseSidelines?: Set<GameNode> | WeakSet<GameNode>;
    labeledNodes?: Set<GameNode>;
    mainNodes?: Set<GameNode>;
  },
): void {
  const depthMemo = new Map<GameNode, number>();
  const resMemo = new Map<GameNode, boolean>();
  const lineDepth = (n: GameNode): number => {
    const hit = depthMemo.get(n);
    if (hit !== undefined) return hit;
    let best = 0;
    for (const c of n.children) {
      const d = lineDepth(c);
      if (d > best) best = d;
    }
    const val = 1 + best;
    depthMemo.set(n, val);
    return val;
  };
  const hasResult = (n: GameNode): boolean => {
    const hit = resMemo.get(n);
    if (hit !== undefined) return hit;
    let ok = n.san.endsWith('#') || RESULT_COMMENT_RE.test(n.comment);
    if (!ok && n.children.length) {
      let deepest = n.children[0];
      let bestD = lineDepth(deepest);
      for (let i = 1; i < n.children.length; i++) {
        const d = lineDepth(n.children[i]);
        if (d > bestD) {
          bestD = d;
          deepest = n.children[i];
        }
      }
      ok = hasResult(deepest);
    }
    resMemo.set(n, ok);
    return ok;
  };
  const isBlockedRef = (c: GameNode, dk: number, rk: boolean): boolean => {
    const headText = `${c.preComment} ${c.comment.slice(0, 120)}`;
    if (EMBEDDED_PLAYERS_REF_RE.test(headText)) return true;
    // Allow a 25+ ply branch (or one carrying a final Result) even if its first move mentions "(Game 20)"
    if (SHORT_GAME_REF_RE.test(headText) && dk < 25 && !rk) return true;
    return false;
  };
  const markPathMain = (n: GameNode) => {
    if (!opts.mainNodes) return;
    let cur: GameNode | undefined = n;
    while (cur) {
      opts.mainNodes.add(cur);
      let next: GameNode | undefined;
      let bestD = 0;
      for (const ch of cur.children) {
        const d = lineDepth(ch);
        if (d > bestD) {
          bestD = d;
          next = ch;
        }
      }
      cur = next;
    }
  };
  const walkDeep = (n: GameNode) => {
    if (n.children.length >= 2) {
      const first = n.children[0];
      const d0 = lineDepth(first);
      const r0 = hasResult(first);
      if (!r0) {
        if (opts.playerGame) {
          let best: GameNode | null = null;
          let bestRes = false;
          let bestD = d0;
          for (let k = 1; k < n.children.length; k++) {
            const c = n.children[k];
            if (opts.proseSidelines?.has(c)) continue;
            const dk = lineDepth(c);
            const rk = hasResult(c);
            if (isBlockedRef(c, dk, rk)) continue;
            const qualifies = dk >= Math.max(16, d0 * 3) || (rk && dk >= Math.max(10, d0 * 2));
            if (!qualifies) continue;
            if (!best || (rk && !bestRes) || (rk === bestRes && dk > bestD)) {
              best = c;
              bestRes = rk;
              bestD = dk;
            }
          }
          if (best && best !== first) {
            n.children.splice(n.children.indexOf(best), 1);
            n.children.unshift(best);
            markPathMain(best);
          }
        } else if (d0 <= 10 && !opts.labeledNodes?.has(first) && !nodeLabel.has(first)) {
          const depths = n.children.map(lineDepth);
          let best: GameNode | null = null;
          let bestD = d0;
          for (let k = 1; k < n.children.length; k++) {
            const c = n.children[k];
            if (opts.proseSidelines?.has(c) || opts.labeledNodes?.has(c) || nodeLabel.has(c)) continue;
            if (opts.exercise && opts.mainNodes?.has(first) && !opts.mainNodes?.has(c)) continue;
            const dk = depths[k];
            const rk = hasResult(c);
            if (isBlockedRef(c, dk, rk)) continue;
            if (dk < Math.max(14, d0 * 3)) continue;
            let secondBest = 0;
            for (let j = 0; j < depths.length; j++) if (j !== k && depths[j] > secondBest) secondBest = depths[j];
            if (dk < secondBest * 1.5) continue;
            if (dk > bestD) {
              best = c;
              bestD = dk;
            }
          }
          if (best && best !== first) {
            n.children.splice(n.children.indexOf(best), 1);
            n.children.unshift(best);
            markPathMain(best);
          }
        }
      }
    }
    for (const c of n.children) walkDeep(c);
  };
  walkDeep(root);
}

function snippet(text: string, raw: string): string {
  const i = text.indexOf(raw);
  // (text altered by normalization, e.g. from OCR: the move and the start of the paragraph)
  if (i < 0) return `${raw.trim()} — ${text.slice(0, 60).replace(/\s+/g, ' ')}${text.length > 60 ? '…' : ''}`;
  const from = Math.max(0, i - 40);
  return (from > 0 ? '…' : '') + text.slice(from, i + raw.length + 40).replace(/\s+/g, ' ') + (i + raw.length + 40 < text.length ? '…' : '');
}

// ---------------------------------------------------------------------------
// arrows and circles extracted from comments

type Board = Array<string | null>;

function boardOf(fen: string): Board {
  const b: Board = new Array(128).fill(null);
  const rows = fen.split(' ')[0].split('/');
  for (let r = 0; r < 8; r++) {
    let f = 0;
    for (const ch of rows[r] ?? '') {
      if (/\d/.test(ch)) f += Number(ch);
      else {
        b[(7 - r) * 16 + f] = ch;
        f++;
      }
    }
  }
  return b;
}

const DIRS: Record<string, number[]> = { N: [33, 31, 18, 14, -14, -18, -31, -33], B: [15, 17, -15, -17], R: [1, -1, 16, -16], Q: [1, -1, 16, -16, 15, 17, -15, -17], K: [1, -1, 16, -16, 15, 17, -15, -17] };

/** Can the piece reach `to` from `from` in one move (ignoring checks and pins)? */
function reaches(b: Board, type: string, from: number, to: number): boolean {
  for (const d of DIRS[type]) {
    let s = from + d;
    while (!(s & 0x88)) {
      if (s === to) return true;
      if (type === 'N' || type === 'K' || b[s]) break;
      s += d;
    }
  }
  return false;
}

/** Move geometry ignoring blockers (e.g. "Rc1" with the knight still on b1). */
function lines(type: string, from: number, to: number): boolean {
  const df = Math.abs((from & 7) - (to & 7));
  const dr = Math.abs((from >> 4) - (to >> 4));
  if (type === 'R') return df === 0 || dr === 0;
  if (type === 'B') return df === dr;
  if (type === 'Q') return df === 0 || dr === 0 || df === dr;
  if (type === 'N') return (df === 1 && dr === 2) || (df === 2 && dr === 1);
  return df <= 1 && dr <= 1;
}

const dist = (a: number, b: number) => Math.max(Math.abs((a & 7) - (b & 7)), Math.abs((a >> 4) - (b >> 4)));

/** Arrow for a plan move on a scratch board (which then plays the move for subsequent plan moves). */
export function planArrow(b: Board, san: string, white: boolean): [number, number] | 'there' | null {
  const s = san.replace(/[+#!?]/g, '').replace(/0/g, 'O');
  const own = (p: string | null) => p !== null && (p === p.toUpperCase()) === white;
  const move = (from: number, to: number): [number, number] => {
    b[to] = b[from];
    b[from] = null;
    return [from, to];
  };
  if (s === 'O-O' || s === 'O-O-O') {
    const k = b.findIndex((p) => p === (white ? 'K' : 'k'));
    if (k < 0 || (k & 7) !== 4) return null;
    const short = s === 'O-O';
    const rook = k + (short ? 3 : -4);
    if (b[rook] === (white ? 'R' : 'r')) {
      b[k + (short ? 1 : -1)] = b[rook];
      b[rook] = null;
    }
    return move(k, k + (short ? 2 : -2));
  }
  const m = /^([KQRBN])?([a-h])?([1-8])?x?([a-h][1-8])/.exec(s);
  if (!m) return null;
  const to = parseSquare(m[4]);
  if (to < 0) return null;
  if (!m[1]) {
    // pawn: on the same file behind the square, or on the given file for a capture
    const file = m[2] ? m[2].charCodeAt(0) - 97 : to & 7;
    const step = white ? -16 : 16;
    if (m[2] && m[2].charCodeAt(0) - 97 !== (to & 7)) {
      const from = to + step + (file - (to & 7));
      return !(from & 0x88) && b[from] === (white ? 'P' : 'p') ? move(from, to) : null;
    }
    const pawn = white ? 'P' : 'p';
    const one = to + step;
    if (one & 0x88) return null;
    if (b[one] === pawn) return move(one, to);
    const two = one + step;
    if (!b[one] && !(two & 0x88) && b[two] === pawn && two >> 4 === (white ? 1 : 6)) return move(two, to);
    return null;
  }
  const letter = white ? m[1] : m[1].toLowerCase();
  const cands: number[] = [];
  for (let sq = 0; sq < 128; sq++) {
    if (sq & 0x88 || b[sq] !== letter || !own(b[sq])) continue;
    if (m[2] && (sq & 7) !== m[2].charCodeAt(0) - 97) continue;
    if (m[3] && sq >> 4 !== Number(m[3]) - 1) continue;
    cands.push(sq);
  }
  if (!cands.length) return null;
  if (cands.includes(to)) return 'there';
  const one = cands.filter((sq) => reaches(b, m[1], sq, to));
  const lined = cands.filter((sq) => lines(m[1], sq, to));
  const from = (one.length ? one : lined).sort((x, y) => dist(x, to) - dist(y, to))[0];
  if (from === undefined || from === to) return null;
  return move(from, to);
}

const WEAK_RES = [
  /\bweak(?:ness(?:es)?|ened|est)?\s+(?:on\s+|of\s+|at\s+)?(?:the\s+)?([a-h][1-8])\b/gi,
  /\b([a-h][1-8])[- ](?:pawn|square)\s+(?:is|was|becomes|became|remains|will\s+be)\s+(?:very\s+|quite\s+|a\s+|rather\s+)?(?:weak|vulnerable|a\s+target)/gi,
  /\b(?:backward|isolated|hanging|weak|vulnerable)\s+([a-h][1-8])\b/gi,
  /\bhole\s+(?:on|at)\s+([a-h][1-8])\b/gi,
  /(?<!\p{L})αδυναμ\p{L}*\s+(?:στο\s+|στα\s+|του\s+)?([a-h][1-8])/giu,
  /(?<!\p{L})αδύναμ\p{L}*\s+(?:τετράγωνο\s+|πιόνι\s+)?([a-h][1-8])/giu,
  /\bSchwäche\w*\s+(?:auf\s+)?([a-h][1-8])/gi,
  /\bschwach\w*\s+(?:Feld\s+|Bauer\s+|Punkt\s+)?([a-h][1-8])/gi,
];
const THREAT_RE = /\bthreat|\bthreaten|απειλ|droh/i;
/** Explicit plan keywords immediately preceding an inline move. */
const STRICT_PLAN_RE = /(?:\bplan(?:s|ning)?(?:\s+is)?|\bidea(?:\s+of)?|\bintending|\bthreat(?:en(?:s|ing)?)?|\bprepar(?:e|es|ing)|σχέδιο|ιδέα|απειλ\p{L}*|\bIdee|\bPlan)\s*(?:\.\.\.)?\s*$/iu;
/** Words before a move that is purely a reference ("transposes to 6.Nxf7", "see 9.Qe2", "instead of 9...d6"). */
// (also "the move 2.f4", "counter move 2…d5!", "than", "As after", "avoids", "prevents", "threatens"; not bare "after",
// which often introduces a variation continuing into the next sentence)
const MENTION_PREV = /(?:\bthe|\bmoves?|\bthan|\bas\s+after|\bavoids?|\bprevents?|\bthreaten(?:s|ing)?(?:\s+to\s+play)?|\bthreat\s+(?:is|of)|\bintending|\bidea\s+of|\bsuch\s+as|\btranspos\w*\s+(?:back\s+)?(?:in)?to|\bsee(?:\s+also)?|\bcompare(?:d)?\s+(?:with|to)|\bcf\.?|\binstead\s+of|\bimprovement\s+(?:on|over)|\balternative\s+to|\b(?:preferable|superior|inferior)\s+to|\b(?:reply|response|answer)\s+to|\bunlike|\bsimilar\s+to|\banalogous\s+to|\bas\s+in|(?<!\p{L})μεταθέτει\s+(?:σ(?:ε|το|τη|την))?|(?<!\p{L})(?:δες|βλ\.|αντί\s+(?:για|του|της)))\s*$/iu;
// same with a few intervening words and no punctuation ("prevents the central advance 6…d5", "besides 4…♗c5", "avoids the main
// black option 7…♘a5"); not "prevent the check by playing 16…a5" (the move is the means)
const MENTION_GAP = /(?:\bavoids?|\bprevents?|\bbesides|\bapart\s+from|\bother\s+than|\binstead\s+of|(?<!\p{L})εκτός\s+από|(?<!\p{L})αποτρέπει|(?<!\p{L})αποφεύγει)(?:\s+(?!(?:by|with|play\w*|after|via|through|and|or|but|when|then|if|is|was|since|με|παίζοντας|μετά)(?!\p{L}))[\p{L}’'-]+){0,4}\s*$/iu;
/** Before a move sequence cross-referencing another line ("transposes to", "usually arising after", "reached after", "see game"). */
const REFERENCE_SEQ_RE = /(?:\btranspos\w*\s+(?:back\s+)?(?:in)?to|\b(?:arising|reached|occurring)\s+(?:after|via|from|by)|\bsee(?:\s+also)?|\bcompare(?:\s+with)?|\bcf\.?|(?<!\p{L})μεταθέτει\s+(?:σ(?:ε|το|τη|την))?|(?<!\p{L})(?:δες|βλ\.))\s*(?:the\s+)?(?:(?:line|variation|game|example|section|chapter)\s+(?:\d{1,3}\s*)?)?$/iu;
/** Word after a move that is purely a reference ("the 9.d4 line", "the 3.Bc4 system"). */
const MENTION_NEXT = /^\s*(?:line|lines|variation|system|move order|branch|γραμμή|βαριάντα|σύστημα)(?!\p{L})/iu;
/** Between two references in a list ("6...d6 or 6...Nf6", "9.Qe2, 9.Qf3 and 9.h3"). */
const LIST_GAP = /^\s*(?:,|or|and|ή|και|oder|und|,\s*(?:or|and))\s*$/i;
/** Piece maneuver path ("Nb1-d2-f1-g3"). */
const ROUTE_RE = /(?:^|[\s(])(\.\.\.)?([KQRBN])([a-h1-8])??([a-h][1-8])((?:-[a-h][1-8])+)/g;

/**
 * Comment shapes on the node's position: arrows for mentioned plan moves (unnumbered; with "..."
 * for Black), arrows for piece routes ("Nd2-f1-g3"), red when describing a threat, and circles:
 * red on weaknesses, green on outposts/strong squares, yellow on highlighted squares.
 */
export function commentShapes(text: string, fen: string, bare = false): Shape[] {
  const shapes: Shape[] = [];
  const has = (s: Shape) => shapes.some((x) => x.from === s.from && x.to === s.to);
  const push = (s: Shape) => {
    if (!has(s)) shapes.push(s);
  };
  const sentences = normalizeBookText(text).split(/(?<=[.;!?])\s+(?=[A-ZΑ-Ω"“(])/);
  for (const sentence of sentences) {
    const color = THREAT_RE.test(sentence) ? 'R' : 'G';
    const boards = { w: boardOf(fen), b: boardOf(fen) };
    // piece routes: "Nb1-d2-f1-g3" from the piece's square, "Nbd2-f1-g3" / "Nd2-f1-g3" starting with the move to d2
    ROUTE_RE.lastIndex = 0;
    for (let m = ROUTE_RE.exec(sentence); m; m = ROUTE_RE.exec(sentence)) {
      const first = parseSquare(m[4]);
      const rest = m[5].split('-').filter(Boolean).map((x) => parseSquare(x));
      const black = Boolean(m[1]) || boards.w[first] === m[2].toLowerCase();
      const b = black ? boards.b : boards.w;
      const squares = [first, ...rest];
      if (m[3] || b[first] !== (black ? m[2].toLowerCase() : m[2])) {
        const lead = planArrow(b, m[2] + (m[3] ?? '') + m[4], !black);
        if (Array.isArray(lead)) squares.unshift(lead[0]);
      }
      for (let i = 0; i + 1 < squares.length; i++) push({ color, from: squares[i], to: squares[i + 1] });
    }
    // unnumbered move mentions (numbered ones are already variations in the tree)
    const toks = tokenize([{ text: sentence, main: false }], bare);
    let seq = false;
    // move list after a plan keyword ("the plan is 0-0, a4 and Rc1")
    let inPlan = false;
    for (const t of toks) {
      if (t.k !== 'move') {
        if (t.k === 'text' && t.raw !== ' ' && !/^(and|or|και|ή|und|oder|,|then)$/i.test(t.raw)) {
          seq = false;
          inPlan = false;
        }
        continue;
      }
      if (t.num !== null) {
        seq = true;
        continue;
      }
      if (seq) continue;
      // explicit plans only ("the plan is Nd2", "with the idea …Qh4", "threatening Bxh7"): other inline
      // move mentions produced too many arrows
      const before = toks.slice(Math.max(0, toks.indexOf(t) - 6), toks.indexOf(t)).map((x) => x.raw).join('');
      if (!inPlan && !STRICT_PLAN_RE.test(before)) continue;
      inPlan = true;
      let arrow = t.dots ? null : planArrow(boards.w, t.san, true);
      if (arrow === null) arrow = planArrow(boards.b, t.san, false);
      if (arrow && arrow !== 'there') push({ color, from: arrow[0], to: arrow[1] });
    }
  }
  const circle = (res: RegExp[], color: string) => {
    for (const re of res) {
      re.lastIndex = 0;
      for (let m = re.exec(text); m; m = re.exec(text)) {
        const sq = parseSquare(m[1]);
        if (sq >= 0 && !shapes.some((x) => x.from === sq && x.to === sq)) shapes.push({ color, from: sq, to: sq });
      }
    }
  };
  circle(WEAK_RES, 'R');
  // keep sparse: at most three arrows and one circle per comment
  const arrows = shapes.filter((s) => s.from !== s.to).slice(0, 3);
  const circles = shapes.filter((s) => s.from === s.to).slice(0, 1);
  return [...arrows, ...circles];
}

// ---------------------------------------------------------------------------
// split book into games

const PART_RE = /^(part|μέρος|teil)\s+([IVXLC\d]+)\b/i;
const CHAPTER_RE = /^(chapter|κεφάλαιο|kapitel|глава)\s+(\d+|[a-z]+(?:[-\s](?:one|two|three|four|five|six|seven|eight|nine))?)\b/i;
/** "Game 7" or "♖ GAME ONE ♜" section (one game per section) */
const GAME_RE = /^game\s+(\d{1,3})\b/i;
const GAME_WORD_RE = /^[♔-♟\s]*game\s+(\d{1,3}|[a-z]+(?:[-\s](?:one|two|three|four|five|six|seven|eight|nine))?)[♔-♟\s]*$/i;
/** "Game 10" and players separated by a dash (or "■") on the same line, optionally with venue and year. */
const GAME_LINE_RE = /^game\s+\d{1,3}\s+[A-Z][^!?\d]{0,40}?\s[–—■-]\s?[A-Z][^!?\d]{0,60}?(?:\b(?:1[5-9]|20)\d\d\b\.?)?$/i;
const NUMBER_WORDS = ['one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve', 'thirteen', 'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen'];
const TENS: Record<string, number> = { twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90 };

function parseNumberWord(raw: string): string | null {
  const w = raw.toLowerCase().replace(/\s+/g, '-');
  if (/^\d+$/.test(w)) return w;
  const word = NUMBER_WORDS.indexOf(w);
  if (word >= 0) return String(word + 1);
  const tens = /^(twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety)(?:-(\w+))?$/.exec(w);
  if (tens) {
    const unit = tens[2] ? NUMBER_WORDS.indexOf(tens[2]) + 1 : 0;
    return tens[2] && (unit < 1 || unit > 9) ? null : String(TENS[tens[1]] + unit);
  }
  const roman = /^(xl|x{0,3})(ix|iv|v?i{0,3})$/.exec(w);
  if (!roman) return null;
  const units = roman[2] === 'ix' ? 9 : roman[2] === 'iv' ? 4 : (roman[2].startsWith('v') ? 5 : 0) + (roman[2].match(/i/g)?.length ?? 0);
  return String((roman[1] === 'xl' ? 40 : roman[1].length * 10) + units);
}

/** Chapter number of a heading ("Chapter 3", "Chapter Three", "Chapter III"); null if not a chapter. */
function chapterOf(text: string): string | null {
  const m = CHAPTER_RE.exec(text);
  return m ? parseNumberWord(m[2]) : null;
}

/** Number from a standalone "GAME ONE" / "♖ GAME SIXTY-TWO ♜" line; null if no match. */
function gameWordOf(text: string): string | null {
  const m = GAME_WORD_RE.exec(text);
  return m ? parseNumberWord(m[1]) : null;
}

/** Does the book format move numbers without a dot ("10 h4", "10 ... Nh4")? */
/**
 * A heading continues the previous one (two-line title): the second starts with lowercase, or the first ends
 * with a dash, colon, comma, or non-terminal word ("of", "the", "and"); not if the second is a
 * label or new section ("A) 4.d4", "II. …", "1.e4 e5").
 */
function titleGoesOn(prev: string, next: string): boolean {
  if (LABEL_RE.test(next) || /^(?:[IVXLC]+|[A-Z]\d{0,2})\.\s/.test(next) || MOVE_HEAD_RE.test(normalizeBookText(next)) || chapterOf(next) !== null || PART_RE.test(next)) return false;
  if (/^\p{Ll}/u.test(next)) return true;
  return /(?:[\p{L}\d]-|[:,]|\b(?:of|the|and|or|to|with|a|an|in|on|for|by|against|versus|vs\.?|at|from|into|after|before))$/iu.test(prev.trim());
}

function bareNumbering(paragraphs: BookParagraph[], minBare = 20): boolean {
  const bare = new RegExp(String.raw`(?:^|\s)\d{1,3}\s${SAN_SRC}(?=[\s,;:!?+#)]|$)`, 'g');
  const dotted = new RegExp(String.raw`(?:^|[\s([])\d{1,3}\.\s?${SAN_SRC}(?=[\s,;:!?+#)\]]|$)`, 'g');
  let b = 0;
  let d = 0;
  for (const p of paragraphs) {
    const t = normalizeBookText(p.text);
    b += t.match(bare)?.length ?? 0;
    d += t.match(dotted)?.length ?? 0;
  }
  return b >= minBare && b > 3 * d;
}

/** Dotless move numbers: "heading" that is a main-line move in larger font ("11 Nxh4", "10.1 7 Nf3"). */
const MOVE_HEAD_RE = new RegExp(String.raw`^\d{1,3}\s?\.(?:\s?\.\.)?\s?${SAN_SRC}`);
// (move number >= 2 or "1...", or unnumbered move at start; also dropped piece symbol, "34...gf5", "49.♗5 ♖e8")
const MID_MOVE_HEAD_RE = new RegExp(String.raw`^(?:(?:[2-9]|\d{2,3})\s?\.(?:\s?\.\.)?\s?\S|1\s?\.\s?\.\.\s?\S|${SAN_SRC}[!?†‡+#±∓=∞□]*(?:\s|$))(?=.*[a-h][1-8])`);
function midMoveHead(text: string): boolean {
  const norm = normalizeBookText(text);
  return MID_MOVE_HEAD_RE.test(norm) && !/(?<![\p{L}\d])\p{L}{3,}(?![\p{L}\d])/u.test(norm.replace(/[KQRBN-]/g, ' '));
}
const BARE_MOVE_HEAD_RE = new RegExp(String.raw`^(?:\d{1,2}\.\d{1,3}\s+)?\d{1,3}\s*(?:\.\.\.\s*)?${SAN_SRC}`);
// chapter "Conclusion" heading
const CONCLUSION_RE = /^(?:conclusions?|summary|in conclusion|verdict|final remarks|συμπέρασμα|συμπεράσματα|σύνοψη|fazit|zusammenfassung)[.:]?$/i;
// (plus indexes and bibliography at the end of the book)
const TOC_RE = /^(table of contents|contents|spis treści|περιεχόμενα|inhalt|inhaltsverzeichnis|содержание|index of (?:games|players|variations|openings|names)|bibliography)\b/i;
const SKIP_RE = /^(chapter guide|show in text mode|show\/hide solution|show\/hide|solution)$/i;
/**
 * A players line before a game: "Kochiev — Ivanov USSR 1976", "B. Schneider – Kirst, Porz 1992", "J. R. Capablanca – S. Tartakover", "F.J. Marshall – T. von Scheve".
 * Also with the dash that the image reader read as a hyphen stuck to one name ("H.Pillsbury -G.Marco", "Karff- Graf-Stivenson")
 */
const PLAYER_PARTICLE_SRC = String.raw`(?:(?:van|von|de|di|del|la|le)\s+(?:den\s+|der\s+|de\s+)?)?`;
const PLAYERS_RE = new RegExp(
  String.raw`^((?:(?:[A-Z]\.\s?){1,2}|[A-Z][\p{L}'.]+\s)?${PLAYER_PARTICLE_SRC}[A-Z][\p{L}'-]+(?:\s[A-Z][\p{L}'-]+)?)(?:\s[—–-]\s|\s?[—–]\s?|\s-(?=[A-Z])|(?<=\p{Ll})-\s)((?:(?:[A-Z]\.\s?){1,2})?${PLAYER_PARTICLE_SRC}[A-Z][\p{L}'-]+)(?:,?\s+([^\d]*?))?(?:,?\s*((?:1[5-9]|20)\d\d))?\.?$`,
  'u',
);
/**
 * a game header with initials for both players, the whole line, also with a hyphen without spaces ("G.Maroczy–F.Marshall",
 * "J.Zukertort-J.Blackburne"): the two players in groups 1 and 2, as in `PLAYERS_RE`
 */
const HEAD_PAIR_RE = /^((?:\p{Lu}\.\s?){1,2}\p{Lu}[\p{L}'’-]+(?:\s\p{Lu}[\p{L}'’-]+)?)\s?[–—-]\s?((?:\p{Lu}\.\s?){1,2}\p{Lu}[\p{L}'’-]+(?:\s\p{Lu}[\p{L}'’-]+)?)$/u;
/** two surnames, the whole line ("Sugar-Vegh"): a game header only with the site and year on the next line */
const HEAD_SURNAMES_RE = /^(\p{Lu}[\p{Ll}'’]+(?:\s\p{Lu}[\p{Ll}'’]+)?)\s?[–—-]\s?(\p{Lu}[\p{Ll}'’]+(?:\s\p{Lu}[\p{Ll}'’]+)?)$/u;
/** the site and year of a game on their own line under the players ("Monte Carlo 1903") */
const NEXT_SITE_RE = /^(.*?),?\s*((?:1[5-9]|20)\d\d)(?:,\s*[^\d]{2,45})?\.?$/;
/** a name with initials alone, the whole line: the composer of a study or a problem ("S.Loyd", "N.Grigoriev") */
const COMPOSER_RE = /^(?:\p{Lu}\.){1,2}\p{Lu}[\p{Ll}'’-]+(?:\s\p{Lu}[\p{Ll}'’-]+)?$/u;
/** Numbered example heading in an OCR book ("6.1 Alpha-Beta City 1924", including tight unspaced dash) */
const DECIMAL_NAME_SRC = String.raw`(?:(?:[A-Z]\.){1,2}\s?)?(?:(?:Van|Von|De|Di|Del|La|Le|El)\s+(?:den\s+|der\s+|de\s+)?)?\p{Lu}[\p{L}'.]{1,22}`;
const DECIMAL_EXAMPLE_RE = new RegExp(String.raw`^[▶▸•]?\s*(\d{1,3}\.\d{1,2})\s+(${DECIMAL_NAME_SRC})\s*[-–—]\s*(${DECIMAL_NAME_SRC})(?:\s+(.*?))?(?:,?\s*((?:1[89]|20)\d\d(?:\/\d\d)?))?\.?$`, 'u');
/**
 * a name and a year alone, the whole line, without a second player: the source of a position ("Chandler 1998", "N.Grigoriev 1921", also without the space the image reader loses)
 */
const SOURCE_LINE_RE = /^((?:\p{Lu}\.\s?){0,2}\p{Lu}[\p{Ll}'’-]+(?:\s\p{Lu}[\p{Ll}'’-]+)?),?\s?((?:1[5-9]|20)\d\d)$/u;
const NON_PLAYER_WORD_RE = /^(?:semi|anti|king|queen|rook|bishop|knight|pawn|white|black|open|closed|half|wave|counter|endgame|middlegame|opening|main|side|double|passed|isolated|hanging|backward|weak|strong|good|bad|light|dark|short|long|center|centre|file|rank|line|move|play|attack|defence|defense|structure|formation|technique|chapter|part|section|example|study|diagram|position)$/i;
const MARKED_PLAYER_PREFIX_RE = /^[▶►▸▪•●]\s*(?:(\d{1,3}(?:\.\d{1,3})?)\s+)?/;
const MARKED_NON_PLAYER_WORD_RE =
  /^(?:semi|anti|king|kings|queen|queens|rook|rooks|bishop|bishops|knight|knights|pawn|pawns|white|black|open|closed|half|wave|counter|endgame|endgames|middlegame|opening|openings|variation|variations|system|systems|main|side|double|passed|isolated|hanging|backward|weak|strong|good|bad|light|dark|short|long|center|centre|file|files|rank|ranks|line|lines|move|moves|play|attack|attacks|defence|defense|structure|structures|formation|technique|techniques|method|methods|chapter|part|section|example|examples|study|studies|diagram|position|positions|theme|themes|plan|plans|idea|ideas|strategy|tactic|tactics|sacrifice|exchange|advantage|minority|majority|castling|check|checkmate|mate|draw|stalemate|trapped|pin|fork|skewer|prophylaxis|initiative|tempo|zugzwang|opposition|vs|and|or|the|of|in|on|with|without|against|for|from|to)$/i;
const CITED_MINIATURE_HEAD_RE =
  /(?:^|[\s([,;:])\p{Lu}[\p{L}'’.-]{1,22}(?:\s+\p{Lu}[\p{L}'’.-]{1,18})?\s*[-\u2013\u2014]\s*\p{Lu}[\p{L}'’.-]{1,22}(?:\s+\p{Lu}[\p{L}'’.-]{1,18})?(?:\s*,\s*|\s+\(|\s+)[^\n()]{2,45}?\b(?:1[5-9]|20)\d\d\b[^\n]{0,24}?(?:(?:[:;),.]?\s+(?:(?:(?:it|the\s+game)\s+)?(?:went|continued|was|saw|began|started|ran)(?:\s+on)?(?:\s+with)?\s+)?(?=1(?:\s*\.\s*|\s+)(?:[KQRBNW\u2654-\u265F\uE000-\uF8FFa-h]|O-O|0-0)))|(?:[.:;),]\s+(?:(?:it|the\s+game)\s+)?(?:went|continued|followed|saw)(?:\s+on)?(?:\s+with)?\s+(?=\d{1,2}\s*\.(?:\s*\.\.)?\s*(?:[KQRBNW\u2654-\u265F\uE000-\uF8FFa-h]|O-O|0-0))))/giu;
const CITED_MINIATURE_RES_RE =
  /(?:\((?:1[\u2013-]0|0[\u2013-]1|1\/2[\u2013-]1\/2|½[\u2013-]½)\)|(?:1[\u2013-]0|0[\u2013-]1|1\/2[\u2013-]1\/2|½[\u2013-]½))\.?/;

/** Finds character spans of cited foreign miniatures starting at move 1 ("PlayerX-PlayerY, City 1893: 1 e4 c5 ... 6 Nd6# (1-0)"). */
function findCitedMiniatureSpans(text: string): Array<{ start: number; end: number }> {
  if (!text || text.length < 20) return [];
  const spans: Array<{ start: number; end: number }> = [];
  CITED_MINIATURE_HEAD_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = CITED_MINIATURE_HEAD_RE.exec(text)) !== null) {
    const start = m.index;
    const afterHead = m.index + m[0].length;
    const rest = text.slice(afterHead, Math.min(text.length, afterHead + 600));
    const rm = CITED_MINIATURE_RES_RE.exec(rest);
    let end = text.length;
    if (rm) {
      end = afterHead + rm.index + rm[0].length;
    } else {
      const sent = /[.!?]\s+(?=\p{Lu}\p{Ll})/u.exec(rest);
      if (sent) end = afterHead + sent.index + 1;
    }
    if (spans.length && start <= spans[spans.length - 1].end) {
      spans[spans.length - 1].end = Math.max(spans[spans.length - 1].end, end);
    } else {
      spans.push({ start, end });
    }
    CITED_MINIATURE_HEAD_RE.lastIndex = end;
  }
  return spans;
}

const MARKED_PARTICLE_SRC = String.raw`(?:(?:[Vv]an|[Vv]on|[Dd]e|[Dd]i|[Dd]el|[Dd]ella|[Dd]u|[Dd]a|[Dd]os|[Dd]as|[Ll]a|[Ll]e|[Ee]l|[Aa]l)\s+(?:(?:den|der|de|la|le|los|las|het|ter|ten|van)\s+)?)?`;
const MARKED_INIT_SRC = String.raw`(?:(?:\p{Lu}\p{Ll}?\.\s?){1,2}|\p{Lu}[\p{L}'’.]+\s)?`;
const MARKED_NAME_UNIT = String.raw`${MARKED_INIT_SRC}${MARKED_PARTICLE_SRC}\p{Lu}[\p{L}'’]{1,26}(?:\s\p{Lu}[\p{L}'’]{1,22})?`;
const MARKED_NAME_UNIT_HYPHEN = String.raw`${MARKED_INIT_SRC}${MARKED_PARTICLE_SRC}\p{Lu}[\p{L}'’]{1,26}(?:-\p{Lu}[\p{L}'’]{1,22})?(?:\s\p{Lu}[\p{L}'’]{1,22})?`;
const MARKED_PAIR_DASH_RE = new RegExp(
  String.raw`^(${MARKED_NAME_UNIT_HYPHEN})(?:\s*[\u2013\u2014]\s*|\s+-\s+)(${MARKED_NAME_UNIT_HYPHEN})(?:(?:\s*,\s*|\s+\(|\s+)([^\d()]*?))?(?:,?\s*((?:1[5-9]|20)\d\d))?\)?\.?$`,
  'u',
);
const MARKED_PAIR_RE = new RegExp(
  String.raw`^(${MARKED_NAME_UNIT})(?:\s*[-\u2013\u2014]\s*)(${MARKED_NAME_UNIT})(?:(?:\s*,\s*|\s+\(|\s+)([^\d()]*?))?(?:,?\s*((?:1[5-9]|20)\d\d))?\)?\.?$`,
  'u',
);

/** Parses marked player headers like "▶ 17.1 PlayerA - PlayerB", "▶ 1.7 An.PlayerA - Van den Berg, City 2005", or "▶ 2.3 NameA-NameB - PlayerC". */
function markedPlayerHead(text: string): { num: string; white: string; black: string; site: string; year: string } | null {
  const pm = MARKED_PLAYER_PREFIX_RE.exec(text);
  if (!pm) return null;
  const num = pm[1] ?? '';
  const rest = text.slice(pm[0].length).trim();
  if (!rest || rest.length > 90 || /\d\s*\.\s*\S*[a-h][1-8]/.test(rest)) return null;
  const m = MARKED_PAIR_DASH_RE.exec(rest) ?? MARKED_PAIR_RE.exec(rest);
  if (!m) return null;
  const white = m[1].trim();
  const black = m[2].trim();
  const site = (m[3] ?? '').replace(/[,;:.(]+$/, '').trim();
  const year = m[4] ?? '';
  if (!white || !black) return null;
  if (site.length > 50 || /\d\s?\.\s?\S*[a-h][1-8]/.test(site)) return null;
  const hasBadWord = (s: string) =>
    s
      .split(/[\s./'-]+/)
      .filter(Boolean)
      .some((w) => MARKED_NON_PLAYER_WORD_RE.test(w));
  if (hasBadWord(white) || hasBadWord(black)) return null;
  if (white.replace(/[^A-Za-z\p{L}]/gu, '').length < 2 || black.replace(/[^A-Za-z\p{L}]/gu, '').length < 2) return null;
  return { num, white, black, site, year };
}
const EXERCISE_HEAD_RE =/^[^\d[\]]{2,40},\s?[A-ZΑ-Ω][^\d]{0,4}\s?[–-]\s?[^\d[\]]{2,40}(,\s?[A-ZΑ-Ω][^\d]{0,4})?$/;

/** Metrics of a move tree. */
function countTree(root: GameNode, st: BookStats): void {
  const walk = (n: GameNode) => {
    if (n.comment) st.comments++;
    if (n.preComment) st.comments++;
    st.nags += n.nags.length;
    for (const s of n.shapes) {
      if (s.from === s.to) st.circles++;
      else st.arrows++;
    }
    n.children.forEach((c, i) => {
      st.moves++;
      if (i > 0) st.variations++;
      walk(c);
    });
  };
  walk(root);
}

const TRAPPED_NUM_MOVE_RE = new RegExp(
  String.raw`(?:^|[\s([;,"'\u201c\u2018])(\d{1,3})\s*(\.\s*(?:\.\.\.?)?|\.\.\.)\s*(?:${SAN_SRC})(?=$|[\s.,;:!?+#\u2020\u2021)\]"'\u201d\u2019\u221e\u00b1\u2213=\u00b2\u00b3\u2a72\u2a71\u25a1])`,
  'g',
);

function countTrappedMovesInText(raw: string): number {
  if (!raw || raw.length < 10) return 0;
  const text = normalizeBookText(raw);
  const hits: Array<{ index: number; end: number; ply: number }> = [];
  TRAPPED_NUM_MOVE_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = TRAPPED_NUM_MOVE_RE.exec(text)) !== null) {
    const num = Number(m[1]);
    if (!num || num > 250) continue;
    const isBlack = m[2].replace(/\s+/g, '').length >= 2;
    const ply = (num - 1) * 2 + (isBlack ? 2 : 1);
    hits.push({ index: m.index, end: m.index + m[0].length, ply });
  }
  if (hits.length < 2) return 0;

  let trapped = 0;
  let chainLen = 1;
  let hasForward = false;
  const flushChain = () => {
    if (chainLen >= 3 || (chainLen >= 2 && hasForward)) trapped += chainLen;
  };
  for (let i = 1; i < hits.length; i++) {
    const prev = hits[i - 1];
    const cur = hits[i];
    const gap = cur.index - prev.end;
    const dPly = cur.ply - prev.ply;
    const between = gap >= 0 ? text.slice(prev.end, cur.index) : '';
    const samePlyList = dPly === 0 && /^\s*(?:or|and|vs\.?|versus|,|\/)\s*$/i.test(between);
    if (gap <= 140 && !samePlyList && dPly >= 0 && dPly <= 8) {
      chainLen++;
      if (dPly > 0 && dPly <= 6) hasForward = true;
    } else {
      flushChain();
      chainLen = 1;
      hasForward = false;
    }
  }
  flushChain();
  return trapped;
}

/**
 * Count numbered chess moves trapped in chains (>= 2) inside `{comment}` / `{preComment}`.
 * Ignores isolated prose mentions ("Instead of 5.d4, ...") and same-ply candidate lists ("5.d4 or 5.Bc4").
 */
export function countTrappedMoves(games: Game[]): number {
  let total = 0;
  const walk = (n: GameNode) => {
    if (n.comment) total += countTrappedMovesInText(n.comment);
    if (n.preComment) total += countTrappedMovesInText(n.preComment);
    for (const c of n.children) walk(c);
  };
  for (const g of games) walk(g.root);
  return total;
}

/**
 * Lightweight OCR cleanup applied only on the analysis copy when extracting trapped variations or parsing endnotes:
 * splits glued prose right after move/NAG glyphs ("Re8?!allows" -> "Re8?! allows", "O-O-O∞or" -> "O-O-O∞ or"),
 * rejoins split 2-digit move numbers ("1 3.O-O-O" -> "13.O-O-O"), and normalizes dash/zero castling.
 */
function cleanTrappedComment(raw: string): string {
  return raw
    .replace(/([!?∞±∓²³⩲⩱□→↑⇄⇆])([A-Za-z]{2,})/g, '$1 $2')
    .replace(/(=)([a-z]{2,})/g, '$1 $2')
    .replace(/(^|[\s([;,])([1-9])\s(\d)(?=\s*\.(?:\.\.)?\s*(?:[KQRBNW\uE100-\uF8FFa-h]|[0O][-\u2013\u2014\u2212][0O]))/g, '$1$2$3')
    .replace(
      /(^|[\s([.;,])([0O])(?:\s?[\u2013\u2014\u2212]\s?|[-\u2013\u2014\u2212]{1,2})([0O])(?:(?:\s?[\u2013\u2014\u2212]\s?|[-\u2013\u2014\u2212]{1,2})([0O]))?(?![\w\u2013\u2014\u2212-])/g,
      (_m, pre: string, _a: string, _b: string, c?: string) => `${pre}O-O${c ? '-O' : ''}`,
    );
}

const RAW_TRAPPED_MOVE_START_RE =
  /(?:^|[\s([;,"'\u201c\u2018])(\d{1,3})\s*(\.\s*(?:\.\.\.?)?|\u2026|\.\.\.)\s*(?:[0O][-\u2013\u2014\u2212][0O](?:[-\u2013\u2014\u2212][0O])?|[KQRBNW\uE100-\uF8FF♔♚♕♛♖♜♗♝♘♞♙♟¢£¤¥¦][a-h]?[1-8]?[x×]?[a-h][1-8]|[a-h][x×]?[a-h]?[1-8](?:=?[QRBN])?)(?=$|[\s.,;:!?+#\u2020\u2021)\]"'\u201d\u2019\u221e\u00b1\u2213=\u00b2\u00b3\u2a72\u2a71\u25a1])/g;

const GAME_REF_BEFORE_RE = /\b(?:see\s+game|in\s+game|as\s+in\s+game|compare\s+game|game\s+\d{1,3})\b[^.!?]{0,40}$/i;

/**
 * Split top-level semicolon clauses when a clause begins with a move at `rootNextAbsPly`
 * (e.g. "5...g6 6.Be2 Bg7; 5...Qe7 6.O-O Nf6"), so sibling variations at the initial ply both attach cleanly to root.
 */
function splitRootSiblingClauses(text: string, rootNextAbsPly: number): string[] {
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === '(' || ch === '[') depth++;
    else if (ch === ')' || ch === ']') depth = Math.max(0, depth - 1);
    else if (ch === ';' && depth === 0) {
      const rest = text.slice(i + 1).trimStart();
      const mm = /^(\d{1,3})\s*(\.\s*(?:\.\.\.?)?|\u2026|\.\.\.)/.exec(rest);
      if (mm) {
        const num = Number(mm[1]);
        const isBlack = mm[2].replace(/\s+/g, '').length >= 2 || mm[2].includes('\u2026');
        const ply = (num - 1) * 2 + (isBlack ? 2 : 1);
        if (ply === rootNextAbsPly) {
          parts.push(text.slice(start, i).trim());
          start = i + 1;
        }
      }
    }
  }
  const tail = text.slice(start).trim();
  if (tail) parts.push(tail);
  return parts.length ? parts : [text];
}

function parseAnchoredSubtree(anchorFen: string, text: string, bare: boolean, page = 1): Builder | null {
  const sub = new Builder({}, bare);
  if (!sub.anchorAt(anchorFen)) return null;
  const f = anchorFen.split(' ');
  const rootNextAbsPly = (Math.max(1, Number(f[5]) || 1) - 1) * 2 + (f[1] === 'b' ? 2 : 1);
  const clauses = splitRootSiblingClauses(text, rootNextAbsPly);
  for (let ci = 0; ci < clauses.length; ci++) {
    const c = clauses[ci];
    if (!c) continue;
    if (ci > 0) sub.cursor = sub.game.root;
    sub.paragraph({
      page,
      indent: 0,
      heading: false,
      caption: false,
      runs: [{ text: c, main: false }],
      text: c,
    });
  }
  if (sub.game.root.children.length) {
    sub.promoteLines();
    sub.tidy();
  }
  return sub;
}

function countSubtreeMetrics(root: GameNode): { nodes: number; maxDepth: number } {
  let nodes = 0;
  let maxDepth = 0;
  const walk = (n: GameNode, depth: number) => {
    for (const c of n.children) {
      nodes++;
      if (depth > maxDepth) maxDepth = depth;
      walk(c, depth + 1);
    }
  };
  walk(root, 1);
  return { nodes, maxDepth };
}

function countNewMergeNodes(dstParent: GameNode, srcParent: GameNode): number {
  let added = 0;
  const countAll = (n: GameNode): number => 1 + n.children.reduce((s, c) => s + countAll(c), 0);
  const walk = (dst: GameNode, src: GameNode) => {
    for (const c of src.children) {
      const existing = dst.children.find((x) => x.move === c.move);
      if (existing) walk(existing, c);
      else added += countAll(c);
    }
  };
  walk(dstParent, srcParent);
  return added;
}

/**
 * Universal board-verified 0-token pass: extracts inline move variations trapped inside `{comment}` / `{preComment}`
 * (>= 2 consecutive legal moves, including short captures without "x" and OCR glitches like "Re8?!allows"),
 * merging them safely via `mergeEndnoteSubtree` without ever replacing an existing mainline (`children[0]`),
 * while preserving 100% of surrounding prose and ignoring single mentions and `REFERENCE_SEQ_RE` cross-references.
 */
export function extractTrappedVariations(
  games: Game[],
  bare = false,
): { addedMoves: number; addedVariations: number } {
  let totalAddedMoves = 0;
  let totalAddedVariations = 0;

  for (const g of games) {
    if (!g || g.headers.Exercise !== undefined || g.headers.BookKind === 'exercise' || g.headers.BookKind === 'text') continue;
    if (!g.root.children.length) continue;

    const basePly = (g.startFullmove - 1) * 2 + (g.startTurn === BLACK ? 1 : 0);
    const mainEnd = g.mainlineEnd();
    const resHdr = (g.headers.Result ?? '').trim();
    const isFinished =
      resHdr === '1-0' || resHdr === '0-1' || resHdr === '1/2-1/2' || mainEnd.san.endsWith('#') || GAVE_UP_RE.test(mainEnd.comment);

    for (let pass = 0; pass < 2; pass++) {
      let passAdded = 0;
      const snapshot: GameNode[] = [];
      const byAbsPly = new Map<number, GameNode[]>();
      const nodeOrd = new Map<GameNode, number>();
      const collect = (n: GameNode) => {
        nodeOrd.set(n, snapshot.length);
        snapshot.push(n);
        const ap = n.ply + basePly;
        const list = byAbsPly.get(ap);
        if (list) list.push(n);
        else byAbsPly.set(ap, [n]);
        for (const c of n.children) collect(c);
      };
      collect(g.root);

      const tryExtractAt = (
        anchor: GameNode,
        tail: string,
        trappedBefore: number,
        strictSameGame: boolean,
      ): { sub: Builder; placed: number; remainingSuffix: string } | null => {
        if (isFinished && anchor === mainEnd && !anchor.children.length) return null;
        let sub = parseAnchoredSubtree(anchor.fen, tail, bare);
        if (!sub) return null;

        let { nodes: placed, maxDepth } = countSubtreeMetrics(sub.game.root);
        let remainingSuffix = '';
        const minNodes = strictSameGame ? 3 : 2;
        const maxUnplaced = (p: number) => (strictSameGame ? Math.floor(p / 3) : Math.max(1, Math.floor(p / 2)));

        // If a valid variation was followed by unrelated unplaced moves later in the comment, isolate the clean prefix span
        if (placed >= minNodes && maxDepth >= minNodes && sub.unplaced.length > maxUnplaced(placed)) {
          const firstBad = (sub.unplaced[0]?.text ?? '').split(' \u2014 ')[0].trim();
          const badM = /(\d{1,3})\s*(\.{1,3}|\u2026)?\s*(\S+)/.exec(firstBad);
          let cutIdx = -1;
          if (badM) {
            const esc = badM[3].replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
            const flexRe = new RegExp(`(?:^|[\\s([;,])${badM[1]}\\s*(?:\\.{1,3}|\\u2026)?\\s*${esc}`);
            const hit = flexRe.exec(tail);
            if (hit) cutIdx = hit.index + (hit[0].length - hit[0].trimStart().length);
          }
          if (cutIdx > 4) {
            const subTrim = parseAnchoredSubtree(anchor.fen, tail.slice(0, cutIdx).trimEnd(), bare);
            if (subTrim) {
              const tm = countSubtreeMetrics(subTrim.game.root);
              if (tm.nodes >= minNodes && tm.maxDepth >= minNodes && subTrim.unplaced.length <= maxUnplaced(tm.nodes)) {
                sub = subTrim;
                placed = tm.nodes;
                maxDepth = tm.maxDepth;
                remainingSuffix = tail.slice(cutIdx).trimStart();
              }
            }
          }
        }

        if (placed < minNodes || maxDepth < minNodes) return null;
        if (sub.unplaced.length > maxUnplaced(placed)) return null;

        const trappedInSub = countTrappedMoves([sub.game]);
        if (trappedInSub >= trappedBefore) return null;

        const newNodes = countNewMergeNodes(anchor, sub.game.root);
        if (newNodes < minNodes) return null;

        return { sub, placed, remainingSuffix };
      };

      for (const node of snapshot) {
        for (const field of ['preComment', 'comment'] as const) {
          const raw = node[field];
          if (!raw || raw.length < 10) continue;
          const src = cleanTrappedComment(raw);
          const trappedBefore = countTrappedMovesInText(src);
          if (trappedBefore < 2) continue;

          const cands: Array<{ moveStart: number; end: number; absPly: number; san: string }> = [];
          RAW_TRAPPED_MOVE_START_RE.lastIndex = 0;
          let m: RegExpExecArray | null;
          while ((m = RAW_TRAPPED_MOVE_START_RE.exec(src)) !== null) {
            const num = Number(m[1]);
            if (!num || num > 250) continue;
            const isBlack = m[2].replace(/\s+/g, '').length >= 2 || m[2].includes('\u2026');
            const absPly = (num - 1) * 2 + (isBlack ? 2 : 1);
            const full = m[0];
            const digitOff = full.indexOf(m[1]);
            const moveStart = m.index + (digitOff >= 0 ? digitOff : 0);
            const san = full.slice(digitOff + m[1].length).replace(/^\s*(?:\.+\s*|\u2026\s*)/, '').trim();
            cands.push({ moveStart, end: m.index + full.length, absPly, san });
          }
          if (cands.length < 2) continue;

          let skippedRefEnd = -1;
          for (let ci = 0; ci < cands.length; ci++) {
            const cand = cands[ci];
            const prefix = src.slice(0, cand.moveStart);

            // Skip move sequences introduced by cross-reference prose ("transposes to 4...Qe7 5.d4", "see game", "arising after")
            if (skippedRefEnd >= 0) {
              const gap = src.slice(skippedRefEnd, cand.moveStart);
              if (gap.length <= 28 && !/[.!?;]/.test(gap) && !/\b[A-Za-z]{4,}\b/.test(gap)) {
                skippedRefEnd = cand.end;
                continue;
              }
              skippedRefEnd = -1;
            }
            if (REFERENCE_SEQ_RE.test(prefix) || GAME_REF_BEFORE_RE.test(prefix) || GAVE_UP_RE.test(prefix)) {
              skippedRefEnd = cand.end;
              continue;
            }
            // Skip lone prose mention ("Instead of 4. Ba4, this ...") when no move immediately follows it
            if (MENTION_PREV.test(prefix)) {
              const afterCand = src.slice(cand.end).trimStart();
              const nextIsMove = /^(?:[,;]\s*)?(?:\d{1,3}\s*(?:\.{1,3}|\u2026)\s*)?(?:[0O]-[0O]|(?:[KQRBNW\uE100-\uF8FF][a-h]?[1-8]?x?[a-h][1-8]|[a-h]x?[a-h]?[1-8]))(?=$|[\s.,;:!?+#)])/.test(afterCand);
              if (!nextIsMove) continue;
            }

            const wantParentPly = cand.absPly - 1;
            const tail = src.slice(cand.moveStart);

            // 1) Primary anchor: self -> parent -> linear ancestors up to 6 half-moves back
            let anchor: GameNode | null = null;
            let hit: { sub: Builder; placed: number; remainingSuffix: string } | null = null;
            let cur: GameNode | null = node;
            for (let step = 0; cur && step <= 6; step++, cur = cur.parent) {
              if (cur.ply + basePly === wantParentPly) {
                anchor = cur;
                hit = tryExtractAt(cur, tail, trappedBefore, false);
                break;
              }
            }

            // 2) Strict same-game anchor fallback: when comment sits on a sibling/root/other branch in the same game
            //    and >= 3 consecutive moves play 100% legally at `wantParentPly` with low unplaced ratio.
            if (!hit) {
              const pool = byAbsPly.get(wantParentPly);
              if (pool?.length) {
                const selfOrd = nodeOrd.get(node) ?? 0;
                const legalCands: GameNode[] = [];
                for (const candNode of pool) {
                  if (candNode === anchor) continue;
                  if (isFinished && candNode === mainEnd && !candNode.children.length) continue;
                  try {
                    const pTest = Position.fromFen(candNode.fen);
                    if (sanIn(pTest, normalizeBookText(cand.san))) legalCands.push(candNode);
                  } catch {
                    // invalid FEN
                  }
                }
                if (legalCands.length) {
                  legalCands.sort((a, b) => Math.abs((nodeOrd.get(a) ?? 0) - selfOrd) - Math.abs((nodeOrd.get(b) ?? 0) - selfOrd));
                  let bestAnchor: GameNode | null = null;
                  let bestHit: { sub: Builder; placed: number; remainingSuffix: string } | null = null;
                  for (const candNode of legalCands.slice(0, 6)) {
                    const resHit = tryExtractAt(candNode, tail, trappedBefore, true);
                    if (!resHit) continue;
                    if (
                      !bestHit ||
                      resHit.placed > bestHit.placed ||
                      (resHit.placed === bestHit.placed && resHit.sub.unplaced.length < bestHit.sub.unplaced.length)
                    ) {
                      bestAnchor = candNode;
                      bestHit = resHit;
                    }
                  }
                  if (bestAnchor && bestHit) {
                    anchor = bestAnchor;
                    hit = bestHit;
                  }
                }
              }
            }

            if (!anchor || !hit) continue;
            const { sub, remainingSuffix } = hit;

            // Preserve prose before the variation; move only a short dangling lead-in ("Better is", "Or") to variation preComment
            let keptPrefix = prefix.trim();
            let lead = '';
            if (keptPrefix) {
              const [head, tailLead] = splitLead(keptPrefix);
              const leadWords = tailLead.trim().split(/\s+/).filter(Boolean);
              if (tailLead.trim() && leadWords.length <= 5 && !/[.!?]$/.test(tailLead.trim())) {
                keptPrefix = head.trim();
                lead = tailLead.trim();
              }
            }
            const rootLead = [lead, sub.game.root.comment.trim()].filter(Boolean).join(' ');
            // Update `node[field]` BEFORE merging so any comments merged back onto `node` are preserved
            node[field] = cleanComment([keptPrefix, remainingSuffix].filter(Boolean).join(' '));
            const merged = mergeSubtreeWithStats(anchor, sub.game.root, rootLead);
            if (merged.addedMoves > 0) {
              totalAddedMoves += merged.addedMoves;
              totalAddedVariations += merged.addedVariations;
              passAdded += merged.addedMoves;
              break;
            }
          }
        }
      }
      if (!passAdded) break;
    }
  }

  return { addedMoves: totalAddedMoves, addedVariations: totalAddedVariations };
}

/**
 * Dotless move numbers: split each chapter section ("1.41 6 Be2") into its own game, with the moves
 * leading up to it (without their comments) and all its analysis; anything outside sections stays in the chapter.
 * Deepest sections first so a subsection does not remain inside its parent. Preserves book order.
 */
function splitSections(chapter: Game, sections: Array<{ title: string; node: GameNode }>): Array<{ title: string; game: Game }> {
  // once per section (the chapter's opening index also lists it before its analysis)
  const byNode = new Map<GameNode, string>();
  for (const s of sections) byNode.set(s.node, s.title);
  const made = new Map<GameNode, Game>();
  const inTree = (n: GameNode) => {
    let x: GameNode = n;
    while (x.parent) {
      if (!x.parent.children.includes(x)) return false;
      x = x.parent;
    }
    return x === chapter.root;
  };
  for (const node of [...byNode.keys()].sort((a, b) => b.ply - a.ply)) {
    if (!node.parent || !inTree(node)) continue;
    const g = new Game();
    let at = g.root;
    const path: GameNode[] = [];
    for (let n = node.parent; !n.isRoot; n = n.parent!) path.unshift(n);
    for (const n of path) at = g.addMove(at, n.move);
    const copy = (src: GameNode, parent: GameNode) => {
      const c = g.addMove(parent, src.move);
      c.comment = src.comment;
      c.preComment = src.preComment;
      c.nags = [...src.nags];
      c.shapes = [...src.shapes];
      for (const k of src.children) copy(k, c);
    };
    copy(node, at);
    node.parent.children.splice(node.parent.children.indexOf(node), 1);
    made.set(node, g);
  }
  return [...byNode.entries()].filter(([node]) => made.has(node)).map(([node, title]) => ({ title, game: made.get(node)! }));
}

/** Comment shapes across the entire tree (`bare`: dotless move numbers). */
/** Exercise prompt kept as an initial comment ("White to play and win", "Black to move"). */
const QUESTION_RE = /\b(?:to (?:move|play)|wins?|draws?|mate in \d|find|παίζει|κερδίζει|ισοπαλία|ματ σε|zieht|gewinnt)\b|\?\s*$/i;
/** Solution start: the exercise number ("29.", "29)", "(29)***", "Exercise 29:") followed by a header or moves. */
const SOLUTION_RE = /^\s*(?:(?:exercise|ex\.|position|puzzle|problem|test|diagram|άσκηση|θέση|aufgabe)\s*)?\(?(\d{1,4})\s*([.):])?\**\s+(\S.*)$/i;
/** Exercise code with letter and chapter ("E3.01 **"): below the diagram, and at the start of the solution. */
const CODE_LABEL_RE = /^\s*(?:[WB]\s+)?([A-Z]\d{1,2}\.\d{1,3})(?=[\s*/]|$)/;
const CODE_SOLUTION_RE = /^\s*([A-Z]\d{1,2}\.\d{1,3})()\s+(\S.*)$/;
// exercise label "Ex. 6-7" (chapter-number; from an image, with junk around it: ">Ex. 6-1<", "YEx. 6-4 ★")
const EX_LABEL_RE = /^\W{0,2}\p{Lu}?\W?Ex\s?\.?\s?(\d{1,2})\s?[-–]\s?(\d{1,2})(?!\d)/u;
const EX_LABEL_REST_RE = /^[\s<>★*.]*/;
// "Ex. 6-11" stuck to the end of the previous solution (after the end of a sentence or an evaluation sign)
const EX_LABEL_MID_RE = /(?<=[.!?+#)–-]\s{0,2}|\b[01½]-[01½]\s)Ex\s?\.?\s?(\d{1,2})\s?[-–]\s?(\d{1,2})(?!\d)/u;
/** A test's letter code ("F-4", "F-12 Tactics/Chapter 20 …"), at the start of a solution, after up to one short word of reader noise. */
const TEST_LABEL_RE = /^\W{0,2}(?:\p{L}{1,4}\s)?([A-Z])\s?[-–]\s?(\d{1,2})(?!\d)(?=\s|$)/u;
/** The same code inside a paragraph, where the previous solution ends (after a sentence or an evaluation sign). */
const TEST_LABEL_MID_RE = /(?<=[.!?+#)±∓=–-]\s{1,2}|\b[01½]-[01½]\s)([A-Z])\s?[-–]\s?(\d{1,2})(?!\d)(?=\s)/u;
/** Exercise number as stored in `diagram.label`: "07" = "7", code "E3.01" as is. */
const labelOf = (s: string) => (/^\d+$/.test(s) ? String(Number(s)) : s);
/** First numbered move inside the text (including piece symbols). */
/** First move with a dotless number ("1 ♖a8"): only after an exercise code. */
const BARE_FIRST_MOVE_RE = /(?:^|\s)\d{1,3}\s?(?:\.(?:\s?\.\.)?|…)?\s?(?:[KQRBN¢£¤¥¦-♔-♟]\s?[a-h1-8]?x?[a-h][1-8]|[a-h]x?[a-h]?[1-8]|O-O|0-0)/;
const FIRST_MOVE_RE = /(?:^|\s)\d{1,3}\s?\.(?:\s?\.\.|…)?\s?(?:[KQRBN-¢£¤¥¦-♔-♟]\s?[a-h1-8]?x?[a-h][1-8]|[a-h]x?[a-h]?[1-8]|O-O|0-0)/;
/** End of a solution header ("Capablanca - Mieses, Bad Kissingen 1928"): after the year. */
const HEAD_END_RE = /^[^\d]{2,80}?\s[–—-]\s?[^\d]{2,80}?,[^\d]*?(?:\(\d{1,2}[^)]*\)[^\d]*?)?\b(?:1[5-9]|20)\d\d\b\.?/;
/** Same header from an image where OCR split the year ("201 1"): only without a move dot after it. */
const HEAD_END_IMG_RE = /^[^\d]{2,80}?\s[–—-]\s?[^\d]{2,80}?,[^\d]*?(?:\(\d{1,2}[^)]*\)[^\d]*?)?\b(?:(?:1[5-9]|20)\d\d|(?:1[89]\d|20[0-2])\s+\d(?!\s*\.))\b\.?/;
/** Join a split four-digit year ("Sunny Bay 201 1") strictly in an image header (never before a move dot). */
const fixSplitYear = (s: string): string => (imageText ? s.replace(/([\p{L})],?\s+)(1[89]\d|20[0-2])\s+(\d)(?!\s*\.)\b/gu, '$1$2$3') : s);

/** "Jose Raul Capablanca - T.A. Carter, Saint Louis (simul) 1909" → players, site, year. */
const NAME_PARTICLE_RE = /^(?:van|von|de|der|den|da|di|du|le|la|ter|ten|dos|del|della|zu)$/i;
/**
 * Player name in PGN format, "Last, First" ("Mikhail Tal" → "Tal, Mikhail", "H.V. von Hartingsveldt" → "von
 * Hartingsveldt, H.V."): database search matches from the start of the surname.
 */
export function pgnName(name: string): string {
  // (image-based book: concatenated names, "ShakhriyarMamedyarov", "LeifErlandJohannessen"; not "McDonald", "MacKenzie")
  const t = imageText ? name.trim().replace(/(\p{Lu}\p{Ll}{3,})(?=\p{Lu}\p{Ll}{2,})/gu, '$1 ') : name.trim();
  let w = t.split(/\s+/);
  // (reader noise before a name that starts with an initial, "bawaé B.Larsen", "2 ptoxo V.Anand", "Oe A.Yusupov": words with
  // a digit, lowercase words that are not particles, or of at most two letters without a dot)
  const junk = (x: string) => /\d/.test(x) || (/^\p{Ll}+$/u.test(x.replace(/[^\p{L}]/gu, '')) && !NAME_PARTICLE_RE.test(x)) || (!x.includes('.') && x.replace(/[^\p{L}]/gu, '').length <= 2);
  let lead = 0;
  while (lead < w.length - 1 && junk(w[lead])) lead++;
  if (lead && /^\p{Lu}\./u.test(w[lead])) w = w.slice(lead);
  // (initials glued to the name, "A.Martin Gonzalez", "An.Mercer", "J.Van der Wiel": as the book prints it; turning it
  // round made "Gonzalez, A.Martin")
  if (/^(?:\p{Lu}\p{Ll}?\.){1,3}\p{Lu}\p{Ll}/u.test(w[0])) return w.join(' ');
  if (w.length < 2 || t.includes(',') || /^(?:jr|sr)\.?$/i.test(w[w.length - 1]) || /\d/.test(w[w.length - 1])) return t;
  let k = w.length - 1;
  while (k > 0 && NAME_PARTICLE_RE.test(w[k - 1])) k--;
  if (k === 0) return w.join(' ');
  return `${w.slice(k).join(' ')}, ${w.slice(0, k).join(' ')}`;
}

const SIDEBAR_PROSE_CUT_RE =
  /(?:^|\s)(?:there\s+(?:is|are|was|were)\b|this\s+(?:is|was|position|move|line|game)\b|it\s+(?:is|was|seems)\b|here\s+(?:white|black|we|the)\b|however\b|therefore\b|moreover\b|meanwhile\b|actually\b|notice\s+that\b|note\s+that\b|in\s+this\s+(?:position|game|line)\b|white\s+(?:has|is|can|must|wins|plays)\b|black\s+(?:has|is|can|must|wins|plays)\b|we\s+(?:can|see|have|must)\b|with\s+(?:an?|the)\s+\p{Ll}+\b|without\s+\p{Ll}+\b|extra\b|because\b|although\b|whereas\b|which\s+(?:is|was|gives|allows)\b|that\s+(?:is|was|gives|allows)\b|the\s+(?:game|position|move|pawn|king|queen|rook|bishop|knight|white|black|only|best|main)\b).*/iu;

const LOWER_PROSE_RUN_RE =
  /\s+(?!(?:van|von|de|der|den|da|di|du|le|la|ter|ten|dos|del|della|zu)\b)[a-z]{2,}\s+(?!(?:van|von|de|der|den|da|di|du|le|la|ter|ten|dos|del|della|zu)\b)[a-z]{2,}\b.*$/;

/** Remove 2-column sidebar prose sentences glued onto an exercise player name ("P. Kovac extra, ... There are no"). */
function cleanExercisePlayerFragment(raw: string): string {
  let s = raw.replace(/\s+/g, ' ').trim();
  if (!s) return '';
  // Strip leading prose sentence before a period if a capitalized name follows ("There are no wins. K. Mercer")
  const leadSentence = /^[^.]*\b(?:there\s+(?:is|are|was|were)|this\s+is|here\s+white|here\s+black|white\s+has|black\s+has)\b[^.]*\.\s+(\p{Lu}.*)$/iu.exec(s);
  if (leadSentence) s = leadSentence[1].trim();
  // Strip leading non-particle lowercase prose words glued before a capitalized name ("extra P. Kovac")
  const leadLow = /^(?!(?:van|von|de|der|den|da|di|du|le|la|ter|ten|dos|del|della|zu)\b)[a-z]{2,}(?:[,;:]?\s+(?!(?:van|von|de|der|den|da|di|du|le|la|ter|ten|dos|del|della|zu)\b)[a-z]{2,})*[,;:]?\s+(\p{Lu}.*)$/u.exec(s);
  if (leadLow) s = leadLow[1].trim();
  // Cut trailing English prose clauses ("There are no...", "extra...", "White has...")
  s = s.replace(SIDEBAR_PROSE_CUT_RE, '').trim();
  // Cut trailing runs of >= 2 lowercase non-particle words
  s = s.replace(LOWER_PROSE_RUN_RE, '').trim();
  // Cut a stray trailing lowercase non-particle word after a capitalized name ("P. Kovac extra" -> "P. Kovac")
  if (/\p{Lu}/u.test(s)) {
    while (/\s+(?!(?:van|von|de|der|den|da|di|du|le|la|ter|ten|dos|del|della|zu)\b)[a-z]{2,}[.,;:]*$/.test(s)) {
      s = s.replace(/\s+[a-z]{2,}[.,;:]*$/, '').trim();
    }
  }
  s = s.replace(/[,;:.]+$/, '').trim();
  if (!s || /^(?:extra|there|here|this|that|with|without|from|into|when|where|while|note|notes)$/i.test(s)) return '';
  return s;
}

export function exerciseHeaders(head: string): { white: string; black: string; site: string; year: string } {
  const t = fixSplitYear(head.replace(/\s+/g, ' ').replace(/\s+,/g, ',').trim());
  const m = /^(.+?)\s[–—-]\s?([^,]+?)(?:,\s*(.*?))?(?:,?\s*\b((?:1[5-9]|20)\d\d)\b)?\.?$/.exec(t);
  if (!m || m[1].length > 60 || /\d\s?\.\s?[a-hKQRBNO]/.test(t)) return { white: '', black: '', site: '', year: '' };
  const rawW = cleanExercisePlayerFragment(m[1]);
  let rawB = cleanExercisePlayerFragment(m[2]);
  let rawSite = (m[3] ?? '').replace(SIDEBAR_PROSE_CUT_RE, '').replace(LOWER_PROSE_RUN_RE, '').replace(/[,;:.]+$/, '').trim();
  // Handle "K. Mercer - extra, P. Kovac, Harbor 2005" where sidebar prose occupied the slot before the first comma
  if (!rawB && rawSite) {
    const parts = rawSite.split(',').map((x) => x.trim()).filter(Boolean);
    const salvage = parts[0] ? cleanExercisePlayerFragment(parts[0]) : '';
    if (salvage && /\p{Lu}/u.test(salvage) && !BAD_SITE_HEAD_RE.test(salvage)) {
      rawB = salvage;
      rawSite = parts.slice(1).join(', ').trim();
    }
  }
  if (!rawW || !rawB) return { white: '', black: '', site: '', year: '' };
  if (BAD_SITE_HEAD_RE.test(rawSite)) rawSite = '';
  return { white: pgnName(rawW), black: pgnName(rawB), site: rawSite, year: m[4] ?? '' };
}

const NAME_LINE_RE = /^(\p{Lu}[\p{L}'’.-]*(?:\s+(?:\p{Lu}[\p{L}'’.-]*|van|von|de|der|den|da|di|du|le|la|ter|ten|dos|del|della|zu)){0,3}(?:\s+\d{1,2})?)(?:\s+(\d{4}))?$/u;
const SITE_LINE_RE = /^(.*?),?\s*((?:1[5-9]|20)\d\d)(?:\/\d\d)?(?:\s*\(([\d.]+)\))?\.?$/;
const NON_NAME_HEAD_RE = /^(?:game|section|chapter|part|diagram|example|exercise|variation|figure|table|historical|parallel|introduction|conclusion|summary|solution|note|notes|white|black|appendix|index|contents|preface|foreword)\b/i;
const BAD_SITE_HEAD_RE = /^(?:in|on|at|from|since|by|after|before|during|around|circa|the|this|that|game|chapter|section|part|move|moves|diagram|example|exercise)\b/i;
/** Named game title as in annotated game collections ("Game: 'Wizard chess'", "HISTORICAL PARALLEL"). */
const NAMED_GAME_RE = /^game:\s*[‘’'“”"]([^‘’'“”"]{2,100})[‘’'“”"]\.?$/i;
const HIST_PARALLEL_RE = /^historical\s+parallel(?:\s*[:–—-]\s*(.{2,80}))?$/i;
const VS_LINE_RE = /^(?:vs\.?|v\.|versus)$/i;

function matchPlayerLine(line: string): RegExpExecArray | null {
  const m = NAME_LINE_RE.exec(line);
  if (!m) return null;
  const first = m[1].split(/\s+/)[0] ?? '';
  if (NON_NAME_HEAD_RE.test(m[1]) || NON_PLAYER_WORD_RE.test(first)) return null;
  return m;
}

/**
 * what the image reader reads on the grainy top edge of a black bar ("SAOIAN", "CHAEA TOFRET 微面", also with
 * lowercase letters or digits: "tmoanehronemsmertadamrknire me.mw.w", "RATMTEAEEA MIMEMR2EEFLNGEPE"): a short line
 * without a move that does not end a sentence. It counts only above a line with both players and a line with site and year
 */
function barJunk(line: string): boolean {
  const t = line.trim();
  return t.length > 0 && t.length <= 45 && !/[.!?:;,]$/.test(t) && !/\d\s?\.\s?(?:\.\.\.)?\s?[KQRBN]?x?[a-h][1-8]/.test(t);
}

/** A line with only the two players ("V.Babula – M.Kaminski"), without site and year. */
function playersOnlyLine(line: string): RegExpExecArray | null {
  const m = line.length <= 80 ? PLAYERS_RE.exec(line) : null;
  return m && !m[3]?.trim() && !m[4] ? m : null;
}

function matchSiteLine(line: string): RegExpExecArray | null {
  if (!line || line.length > 70 || /\d\s?\.\s?[a-hKQRBNO]/.test(line)) return null;
  const s = SITE_LINE_RE.exec(fixSplitYear(line));
  if (!s) return null;
  const site = s[1].trim();
  if (!site || site.length < 2 || site.length > 60 || !/^\p{Lu}/u.test(site) || BAD_SITE_HEAD_RE.test(site)) return null;
  return s;
}

/**
 * Multi-line game header ("Game 4" / "White" / "Black" / "City Year" / "1.e4 e5 ...", also with Elo):
 * players, site, year, and where the moves start.
 */
export function gameHeadOf(p: BookParagraph): { white: string; black: string; whiteElo: string; blackElo: string; site: string; year: string; round?: string; end: number } | null {
  const starts = p.lineStarts;
  if (!starts || starts.length < 2) return null;
  const line = (i: number) => p.text.slice(i ? starts[i - 1] : 0, starts[i] ?? p.text.length).trim();
  const w = matchPlayerLine(line(0));
  const b = matchPlayerLine(line(1));
  if (!w || !b) return null;
  const moves = (from: number) => /^\d{1,3}\s?\./.test(normalizeBookText(p.text.slice(from).trimStart()));
  // (prose introduction may follow the site and year before the moves)
  const s = starts.length >= 2 ? SITE_LINE_RE.exec(fixSplitYear(line(2))) : null;
  const end = s ? (starts[2] ?? p.text.length) : moves(starts[1] ?? p.text.length) ? (starts[1] ?? p.text.length) : -1;
  if (end < 0 || /^\d/.test(line(1))) return null;
  const site = s ? s[1].trim() : '';
  const year = s ? s[2] : '';
  const round = s?.[3] ?? '';
  return { white: w[1], black: b[1], whiteElo: w[2] ?? '', blackElo: b[2] ?? '', site, year, ...(round ? { round } : {}), end };
}

/**
 * Stacked game header without a dash ("Stockfish 8" / "AlphaZero" / "London 2018", or "Alexei Shirov" /
 * "Throstur Thorhallsson" / "Reykjavik 1992 (5)"): either across three consecutive paragraphs or in the last
 * three lines of a paragraph (e.g. annotated game collections).
 */
function stackedGameHead(
  paragraphs: BookParagraph[],
  pi: number,
): { white: string; black: string; whiteElo: string; blackElo: string; site: string; year: string; round: string; skip: number; leadEnd: number; end: number } | null {
  const p = paragraphs[pi];
  if (p.heading || p.diagram) return null;
  // 1) in a single paragraph with lineStarts: either at the start (gameHeadOf with valid site+year) or in the last 3 lines
  const starts = p.lineStarts;
  if (starts && starts.length >= 2) {
    const count = starts.length + 1;
    const lineAt = (i: number) => p.text.slice(i ? starts[i - 1] : 0, starts[i] ?? p.text.length).trim();
    const h0 = gameHeadOf(p);
    if (h0 && h0.year && matchSiteLine(lineAt(2))) {
      return { white: h0.white, black: h0.black, whiteElo: h0.whiteElo, blackElo: h0.blackElo, site: h0.site, year: h0.year, round: h0.round ?? '', skip: 0, leadEnd: 0, end: h0.end };
    }
    if (count >= 3) {
      const i0 = count - 3;
      const w = matchPlayerLine(lineAt(i0));
      const b = matchPlayerLine(lineAt(i0 + 1));
      const s = matchSiteLine(lineAt(i0 + 2));
      if (w && b && s) {
        return { white: w[1], black: b[1], whiteElo: w[2] ?? '', blackElo: b[2] ?? '', site: s[1].trim(), year: s[2], round: s[3] ?? '', skip: 0, leadEnd: i0 ? starts[i0 - 1] : 0, end: p.text.length };
      }
      // (when the "Black line" holds both players, the line above it is not White: e.g. what the image reader read on
      // the grainy top edge of a header's black bar, "SAOIAN" / "V.Babula – M.Kaminski" / "Lazne Bohdanec 1996". The
      // header is the last two lines, and the line above stays text before it.
      // Also when that line does not even look like a name, "CHAEA TOFRET 微面": `barJunk`)
      const both = (w || barJunk(lineAt(i0))) && s ? playersOnlyLine(lineAt(i0 + 1)) : null;
      if (both && s) {
        return { white: both[1], black: both[2], whiteElo: '', blackElo: '', site: s[1].trim(), year: s[2], round: s[3] ?? '', skip: 0, leadEnd: starts[i0], end: p.text.length };
      }
    }
  }
  // 2) three consecutive short paragraphs: White / Black / Site Year [(Round)]
  const p1 = paragraphs[pi + 1];
  const p2 = paragraphs[pi + 2];
  if (!p1 || !p2 || p1.heading || p2.heading || p1.diagram || p2.diagram) return null;
  const t0 = p.text.replace(/\s+/g, ' ').trim();
  const t1 = p1.text.replace(/\s+/g, ' ').trim();
  const t2 = p2.text.replace(/\s+/g, ' ').trim();
  if (t0.length > 55 || t1.length > 55 || t2.length > 70) return null;
  const w = matchPlayerLine(t0);
  const b = matchPlayerLine(t1);
  const s = matchSiteLine(t2);
  if (!(w || barJunk(t0)) || !s) return null;
  if (!w || !b) {
    // (the same in three paragraphs: "HTEELT" / "A.Cramer – P.Zilverberg" / "Leeuwarden 1992". The first stays text)
    const both = playersOnlyLine(t1);
    return both ? { white: both[1], black: both[2], whiteElo: '', blackElo: '', site: s[1].trim(), year: s[2], round: s[3] ?? '', skip: 2, leadEnd: p.text.length, end: p.text.length } : null;
  }
  return { white: w[1], black: b[1], whiteElo: w[2] ?? '', blackElo: b[2] ?? '', site: s[1].trim(), year: s[2], round: s[3] ?? '', skip: 2, leadEnd: 0, end: p.text.length };
}

/**
 * Game header with "vs." on a separate line ("Player A" / "vs." / "Player B" / "City Year, OPENING", including
 * wrapping team names, e.g. consultation / simultaneous games).
 */
function vsGameHead(
  paragraphs: BookParagraph[],
  pi: number,
): { white: string; black: string; site: string; year: string; lastPi: number } | null {
  const clean = (k: number) => (k < paragraphs.length && !paragraphs[k].heading && !paragraphs[k].diagram ? paragraphs[k].text.replace(/\s+/g, ' ').trim() : '');
  const t0 = clean(pi);
  if (!t0 || t0.length > 85 || !/^\p{Lu}/u.test(t0) || FIRST_MOVE_RE.test(normalizeBookText(t0))) return null;
  let vsAt = -1;
  if (VS_LINE_RE.test(clean(pi + 1))) vsAt = pi + 1;
  else if (clean(pi + 1) && clean(pi + 1).length <= 50 && !FIRST_MOVE_RE.test(normalizeBookText(clean(pi + 1))) && VS_LINE_RE.test(clean(pi + 2))) vsAt = pi + 2;
  if (vsAt < 0) return null;
  const white = Array.from({ length: vsAt - pi }, (_, k) => clean(pi + k)).join(' ').replace(/\s+/g, ' ').trim();
  const b0 = clean(vsAt + 1);
  if (!b0 || b0.length > 85 || !/^\p{Lu}/u.test(b0) || FIRST_MOVE_RE.test(normalizeBookText(b0))) return null;
  let blackEnd = vsAt + 1;
  const b1 = clean(vsAt + 2);
  const nextYearRe = /^(.*?),?\s*((?:1[5-9]|20)\d\d)(?:,\s*[^\d]{2,45})?\.?$/;
  // if the next line continues Black's name (e.g. "Gottschall" after "H. von"), not site/year
  if (b1 && b1.length <= 40 && /^\p{Lu}[\p{L}'’.-]+(?:\s+[\p{L}'’.-]+){0,3}$/u.test(b1) && !nextYearRe.test(fixSplitYear(b1)) && !FIRST_MOVE_RE.test(normalizeBookText(b1)) && !/[.!?]$/.test(b1)) {
    blackEnd = vsAt + 2;
  }
  const black = Array.from({ length: blackEnd - vsAt }, (_, k) => clean(vsAt + 1 + k)).join(' ').replace(/\s+/g, ' ').trim();
  let lastPi = blackEnd;
  let site = '';
  let year = '';
  const maybeSite = clean(blackEnd + 1);
  const sy = maybeSite && maybeSite.length < 70 && !FIRST_MOVE_RE.test(normalizeBookText(maybeSite)) ? nextYearRe.exec(fixSplitYear(maybeSite)) : null;
  if (sy) {
    site = sy[1].trim();
    year = sy[2];
    lastPi = blackEnd + 1;
  }
  return { white, black, site, year, lastPi };
}

const WHITE_BLACK_LABEL_RE = /^white\s*[:.]?\s+black\s*[:.]?$/i;
const INLINE_WB_HEAD_RE = /^white\s*[:.]\s*([^:\n]{2,55}?)\s+black\s*[:.]\s*([^:\n]{2,55}?)\.?$/i;
const TITLE_ABBR_RE = /^(?:Dr|Mr|Mrs|Ms|St|Jr|Sr|Ch|Ph|Th|Fr|Ed|Wm|Geo|Chas|Robt|Jas|Jno|Capt|Col|Gen|Lt|Prof|Rev)\.$/i;

function cleanTwoColPlayer(raw: string): string {
  const t = raw.replace(/\s+/g, ' ').trim().replace(/[,;:\s]+$/, '');
  if (!t) return '';
  if (t.endsWith('.') && !/(?:^|[\s.])\p{Lu}\.$/u.test(t)) return t.slice(0, -1).trim();
  return t;
}

function isPlausibleTwoColPlayer(name: string): boolean {
  if (!name || name.length < 2 || name.length > 50) return false;
  if (!/^\p{Lu}/u.test(name)) return false;
  if (NON_NAME_HEAD_RE.test(name)) return false;
  if (/\d\s?\.\s?(?:\.\.\.)?\s?[KQRBN]?[a-h][1-8]/.test(name)) return false;
  return (name.match(/\p{L}/gu)?.length ?? 0) >= 2;
}

/**
 * Split a 2-column player line underneath "White : Black :" ("A. A. Player1. A. Player2.",
 * "A. A. Player1    A. Player2", "Player1 - Player2", "A. A. Player1 B. Player2").
 */
function splitTwoColumnPlayers(rawLine: string): { white: string; black: string } | null {
  const trimmed = rawLine.trim();
  if (!trimmed || trimmed.length > 110 || FIRST_MOVE_RE.test(normalizeBookText(trimmed))) return null;

  const gapParts = trimmed.split(/\t| {2,}/).map(cleanTwoColPlayer).filter(Boolean);
  if (gapParts.length === 2 && isPlausibleTwoColPlayer(gapParts[0]) && isPlausibleTwoColPlayer(gapParts[1])) {
    return { white: gapParts[0], black: gapParts[1] };
  }

  const collapsed = trimmed.replace(/\s+/g, ' ');
  const pair = playerPair(collapsed);
  if (pair) {
    const w = cleanTwoColPlayer(pair.white);
    const b = cleanTwoColPlayer(pair.black);
    if (isPlausibleTwoColPlayer(w) && isPlausibleTwoColPlayer(b)) return { white: w, black: b };
  }

  const dotRe = /(\p{L}{2,}\.)\s+(?=\p{Lu})/gu;
  let dm: RegExpExecArray | null;
  while ((dm = dotRe.exec(collapsed)) !== null) {
    if (TITLE_ABBR_RE.test(dm[1])) continue;
    const splitAt = dm.index + dm[1].length;
    const w = cleanTwoColPlayer(collapsed.slice(0, splitAt));
    const b = cleanTwoColPlayer(collapsed.slice(splitAt));
    if (isPlausibleTwoColPlayer(w) && isPlausibleTwoColPlayer(b)) return { white: w, black: b };
  }

  const initSplit = /^(.+?\p{Ll}{2,})\s+(\p{Lu}\.\s*\p{Lu}.+)$/u.exec(collapsed);
  if (initSplit) {
    const w = cleanTwoColPlayer(initSplit[1]);
    const b = cleanTwoColPlayer(initSplit[2]);
    if (isPlausibleTwoColPlayer(w) && isPlausibleTwoColPlayer(b)) return { white: w, black: b };
  }

  const words = collapsed.split(' ');
  if (words.length === 2) {
    const w = cleanTwoColPlayer(words[0]);
    const b = cleanTwoColPlayer(words[1]);
    if (isPlausibleTwoColPlayer(w) && isPlausibleTwoColPlayer(b)) return { white: w, black: b };
  }
  return null;
}

/**
 * Old-book 2-line "White : Black :" header followed by two players ("A. A. Player1. A. Player2."),
 * or inline "White: Player1  Black: Player2", across consecutive paragraphs or inside one paragraph's lines.
 */
function whiteBlackGameHead(
  paragraphs: BookParagraph[],
  pi: number,
): { white: string; black: string; site: string; year: string; lastPi: number; end: number } | null {
  const p = paragraphs[pi];
  if (!p || p.diagram) return null;
  const fullCollapsed = p.text.replace(/\s+/g, ' ').trim();

  const inlineM = fullCollapsed.length <= 120 ? INLINE_WB_HEAD_RE.exec(fullCollapsed) : null;
  if (inlineM) {
    const w = cleanTwoColPlayer(inlineM[1]);
    const b = cleanTwoColPlayer(inlineM[2]);
    if (isPlausibleTwoColPlayer(w) && isPlausibleTwoColPlayer(b)) {
      let lastPi = pi;
      let site = '';
      let year = '';
      const q = paragraphs[pi + 1];
      const sm = q && !q.diagram && !q.heading ? matchSiteLine(q.text.replace(/\s+/g, ' ').trim()) : null;
      if (sm) {
        site = sm[1].trim();
        year = sm[2];
        lastPi = pi + 1;
      }
      return { white: w, black: b, site, year, lastPi, end: p.text.length };
    }
  }

  const starts = p.lineStarts;
  if (starts && starts.length >= 1) {
    const lineAt = (idx: number) => p.text.slice(idx ? starts[idx - 1] : 0, starts[idx] ?? p.text.length);
    const l0 = lineAt(0).replace(/\s+/g, ' ').trim();
    if (WHITE_BLACK_LABEL_RE.test(l0)) {
      const split = splitTwoColumnPlayers(lineAt(1));
      if (split) {
        let end = starts[1] ?? p.text.length;
        let site = '';
        let year = '';
        if (starts.length >= 2) {
          const sm = matchSiteLine(lineAt(2).replace(/\s+/g, ' ').trim());
          if (sm) {
            site = sm[1].trim();
            year = sm[2];
            end = starts[2] ?? p.text.length;
          }
        }
        return { white: split.white, black: split.black, site, year, lastPi: pi, end };
      }
    }
  }

  if (!WHITE_BLACK_LABEL_RE.test(fullCollapsed)) return null;
  let k = pi + 1;
  while (k < paragraphs.length && !paragraphs[k].diagram && !paragraphs[k].text.trim()) k++;
  const p1 = paragraphs[k];
  if (!p1 || p1.diagram) return null;
  const split = splitTwoColumnPlayers(p1.text);
  if (!split) return null;
  let lastPi = k;
  let site = '';
  let year = '';
  const p2 = paragraphs[k + 1];
  const sm = p2 && !p2.diagram && !p2.heading ? matchSiteLine(p2.text.replace(/\s+/g, ' ').trim()) : null;
  if (sm) {
    site = sm[1].trim();
    year = sm[2];
    lastPi = k + 1;
  }
  return { white: split.white, black: split.black, site, year, lastPi, end: p.text.length };
}

// two dash-separated names, up to 4 words each ("S.P. Sethuraman", "Vallejo Pons", "N.N.", OCR-merged "SuatAtalik")
const EXAMPLE_NAME = String.raw`\p{Lu}[\p{L}'’.-]*(?:\s(?:\p{Lu}[\p{L}'’.-]*|van|von|de|der|den|da|di|du|le|la|ter|ten|dos|del|della|zu)){0,3}`;
const EXAMPLE_PAIR_RE = new RegExp(String.raw`^(${EXAMPLE_NAME})(?:\s?[–—]\s?|\s-\s)(${EXAMPLE_NAME})$`, 'u');
const EXERCISE_SOURCE_RE = /^(?:[a-hA-H]\s){0,8}(\p{Lu}[\p{L}'’. -]{1,40}?)\s?[–—]\s?(\p{Lu}[\p{L}'’. -]{1,40}?),\s*([^\d,]{1,40}?),?\s*((?:1[5-9]|20)\d\d)\b\.?\s*/u;
const NUMBERED_PAIR_RE = /^\d{1,3}\s?[.)]\s*(\p{Lu}[\p{L}'’. ]{1,30}?)\s[-–—]\s(\p{Lu}[\p{L}'’. ]{1,30})$/u;

/** "No 12. Queen's Gambit Declined", "Nº 5.", "№ 7": a numbered game with the opening in its title */
/** resignation or an agreed draw in the last move's comment: the game has ended */
const GAVE_UP_RE = /\b(?:white|black)\s+(?:resigned|resigns|gave up)\b|\b(?:draw agreed|agreed (?:to )?a draw)\b/i;
const NUMBERED_TITLE_RE = /^(?:N[oº°]\.?|№)\s?\d{1,3}\.?\s+\p{Lu}/u;
const NOTES_BY_RE = /^Notes by\s+(\p{Lu}.{2,40}?)\.?$/iu;
const PAIR_NAME = String.raw`\p{Lu}[\p{L}'’.\- ]{1,30}`;
const PAIR_SPACED_RE = new RegExp(String.raw`^(${PAIR_NAME}?)(?:\s[-–—]|[-–—]\s)\s?(${PAIR_NAME})$`, 'u');
const PAIR_TIGHT_RE = new RegExp(String.raw`^(${PAIR_NAME}?)[-–—](${PAIR_NAME})$`, 'u');

/**
 * The players on one line: "Rubinstein - Teichmann", and as OCR leaves them, "Rotlewi -Rubinstein",
 * "Spielmann- Rubinstein", "Schlechter-Rubinstein" (without spaces only when the line has one dash; "Rubinstein -
 * Znosko-Borovsky" is split at the dash with the space).
 */
function playerPair(t: string | undefined): { white: string; black: string } | null {
  if (!t || t.length > 60 || /\d/.test(t)) return null;
  const m = PAIR_SPACED_RE.exec(t) ?? ((t.match(/[-–—]/g)?.length ?? 0) === 1 ? PAIR_TIGHT_RE.exec(t) : null);
  return m ? { white: m[1].trim(), black: m[2].trim() } : null;
}

/**
 * A numbered game titled with its opening, on lines of the same paragraph or in consecutive paragraphs: "No 1. Queen's
 * Gambit Declined" / "Rubinstein - Nikolaev" / the event ("3rd All-Russian Masters' Tournament", "Match (Game 4)",
 * as two lines) / "Kiev 1903" / maybe "Notes by Akiba Rubinstein" / maybe one or two intro paragraphs / and then the
 * moves from "1.". Without this
 * the games of such a book became variations of the previous one.
 */
function titledGameHead(
  p: BookParagraph,
  rest: Array<BookParagraph | undefined>,
  fromOne: (t: string) => boolean,
): { white: string; black: string; site: string; year: string; end: number; skip: number; event?: string; annotator?: string } | null {
  const starts = p.lineStarts ?? [];
  const lines: Array<{ text: string; para: number; end: number }> = [];
  for (let i = 0; i <= starts.length; i++) lines.push({ text: p.text.slice(i ? starts[i - 1] : 0, starts[i] ?? p.text.length).trim(), para: 0, end: starts[i] ?? p.text.length });
  if (!NUMBERED_TITLE_RE.test(lines[0].text) || lines[0].text.length > 70) return null;
  for (let k = 0; k < rest.length; k++) {
    const q = rest[k];
    if (!q || q.heading || q.diagram) break;
    lines.push({ text: q.text.trim(), para: k + 1, end: q.text.length });
  }
  const pair = playerPair(lines[1]?.text);
  if (!pair) return null;
  for (let s = 2; s <= 4 && s < lines.length; s++) {
    const site = SITE_LINE_RE.exec(fixSplitYear(lines[s].text));
    if (!site || site[1].length > 60) continue;
    let k = s + 1;
    const notes = lines[k] ? NOTES_BY_RE.exec(lines[k].text) : null;
    if (notes) k++;
    const last = lines[k - 1];
    // (as two intro paragraphs before the moves, "This game was played in Round 3…": they stay the game's comment)
    let m = k;
    while (lines[m] && lines[m].para > last.para && lines[m].para - last.para <= 2 && !fromOne(lines[m].text) && !/^\d/.test(lines[m].text)) m++;
    if (!lines[m] || !fromOne(lines[m].text) || (m > k && lines[m].para === 0)) return null;
    const event = lines.slice(2, s).map((l) => l.text).join(' ');
    return {
      ...pair,
      site: site[1].trim(),
      year: site[2],
      end: last.para === 0 ? last.end : p.text.length,
      skip: last.para,
      ...(event ? { event } : {}),
      ...(notes ? { annotator: notes[1].trim() } : {}),
    };
  }
  return null;
}

/**
 * Numbered complete game ("Complete Games"): "1. Enklaar - Andersson" / "Amsterdam 1973" /
 * "1.e4 c5 ...", in one paragraph (lines) or three (`next`, `after`: the following paragraphs). `end`: where
 * the moves begin in the paragraph; `skip`: how many subsequent paragraphs are still part of the header.
 */
export function numberedGameHead(
  p: BookParagraph,
  next?: BookParagraph,
  after?: BookParagraph,
  third?: BookParagraph,
  ...more: Array<BookParagraph | undefined>
): { white: string; black: string; site: string; year: string; end: number; skip: number; event?: string; annotator?: string } | null {
  const fromOne = (t: string) => /^1\s?\.\s?\S/.test(normalizeBookText(t.trimStart()));
  // (titled with the opening: title, players, site, intro in separate paragraphs, and the moves further down; `more`)
  const titled = titledGameHead(p, [next, after, third, ...more], fromOne);
  if (titled) return titled;
  const starts = p.lineStarts ?? [];
  const line = (i: number) => p.text.slice(i ? starts[i - 1] : 0, starts[i] ?? p.text.length).trim();
  const pair = NUMBERED_PAIR_RE.exec(line(0));
  if (!pair) return null;
  const out = (site: RegExpExecArray, end: number, skip: number) => ({ white: pair[1].trim(), black: pair[2].trim(), site: site[1].trim(), year: site[2], end, skip });
  if (starts.length >= 2) {
    const s = SITE_LINE_RE.exec(fixSplitYear(line(1)));
    return s && fromOne(p.text.slice(starts[1])) ? out(s, starts[1], 0) : null;
  }
  if (starts.length === 1) {
    // (players and site together, moves in the next paragraph)
    const s = SITE_LINE_RE.exec(fixSplitYear(line(1)));
    return s && next && !next.heading && fromOne(next.text) ? out(s, p.text.length, 0) : null;
  }
  const s = next && !next.heading && !next.diagram ? SITE_LINE_RE.exec(fixSplitYear(next.text.trim())) : null;
  if (!s || s[1].length > 60) return null;
  return after && !after.heading && fromOne(after.text) ? out(s, p.text.length, 1) : null;
}

/**
 * Paragraph starting another game: players ("J. R. Capablanca - S. Tartakover"), "♖ GAME ONE ♜" / "Game 7",
 * "Game 4 Kasparov - Karpov", multi-line header (`gameHeadOf`), or numbered complete game (`numberedGameHead`).
 * Lookahead after a diagram (`nextParas`) stops here: moves from the next game do not decide.
 */
function gameStart(p: BookParagraph, next?: BookParagraph, after?: BookParagraph): boolean {
  const t = p.text.replace(/\s+/g, ' ').trim();
  return (
    PLAYERS_RE.test(t) ||
    (t.length <= 36 && gameWordOf(t) !== null) ||
    GAME_LINE_RE.test(t) ||
    NAMED_GAME_RE.test(t) ||
    HIST_PARALLEL_RE.test(t) ||
    gameHeadOf(p) !== null ||
    numberedGameHead(p, next, after) !== null
  );
}

/**
 * Players of a "Game N" header ("□ G.Greco ■ anonymous", "A.White ■ B.Black City 2005"), optionally with site and year.
 * From images, the squares are often lost ("G.Greco anonymous"): match two names with initials ("X.Surname"). Names in
 * PGN format ("Greco, G.").
 */
export function gamePlayers(text: string): { white: string; black: string; site: string; year: string } | null {
  // (concatenated from image: "L.NisipeanuZ.Hracek")
  const t = text.replace(/[□☐]/g, ' ').replace(/\s*■\s*/g, ' ■ ').replace(/(\p{Ll})(\p{Lu}\.)/gu, '$1 $2').replace(/\s+/g, ' ').trim();
  if (!t || t.length > 90 || /\d\s?\.?\s?(?:\.\.\.)?\s?[KQRBN]?[a-h][1-8]/.test(t)) return null;
  const words = t.split(' ');
  // (and multi-letter initials: "Kir.Georgiev", "Ki.Georgiev")
  const INITIALS = /^((?:\p{Lu}\p{Ll}{0,2}\.-?){1,3})(\p{L}[\p{L}'’-]*)$/u;
  const anon = (w: string) => /^(?:anonymous|NN|N\.N\.?)$/i.test(w);
  // how many words the name starting at word `at` has (0: not a name); "N.De Firmian", "J.van der Wiel"
  const nameAt = (at: number): number => {
    const w = words[at];
    if (!w) return 0;
    if (anon(w)) return 1;
    const m = INITIALS.exec(w);
    if (!m || !/^\p{Lu}/u.test(m[2]) && !NAME_PARTICLE_RE.test(m[2])) return 0;
    let k = 1;
    let last = m[2];
    while (NAME_PARTICLE_RE.test(last) && words[at + k] && /^\p{L}/u.test(words[at + k])) last = words[at + k++];
    return k;
  };
  const pgn = (ws: string[]): string => {
    const s = ws.join(' ');
    if (anon(s)) return s;
    const m = /^((?:\p{Lu}\p{Ll}{0,2}\.-?){1,3})\s?(.+)$/u.exec(s);
    return m ? `${m[2]}, ${m[1]}` : s;
  };
  let white: string[];
  let at: number;
  const box = words.indexOf('■');
  if (box > 0) {
    // (with the square: White is everything preceding it, even without initials)
    white = words.slice(0, box);
    if (white.length > 4 || !white.every((w) => /^\p{Lu}/u.test(w) || NAME_PARTICLE_RE.test(w) || anon(w))) return null;
    at = box + 1;
  } else {
    const k = nameAt(0);
    if (!k) return null;
    white = words.slice(0, k);
    at = k;
  }
  const kb = nameAt(at);
  if (!kb) return null;
  let black = words.slice(at, at + kb);
  const rest = words.slice(at + kb).join(' ');
  let site = '';
  let year = '';
  if (rest) {
    const s = SITE_LINE_RE.exec(rest);
    // (with the square or multi-word surname and no year, Black is everything following it: "M.Adams ■ M.Santo Roman", "E.Berg J.Campos Moreno")
    if (
      !s &&
      words.length - at <= 3 &&
      (box > 0
        ? words.slice(at).every((w) => /^\p{Lu}/u.test(w) || NAME_PARTICLE_RE.test(w))
        : words.slice(at + kb).every((w) => /^\p{Lu}\p{Ll}+$/u.test(w) && !NON_PLAYER_WORD_RE.test(w)))
    ) {
      black = words.slice(at);
    }
    else if (!s || s[1].length > 50) return null;
    else {
      site = s[1].trim();
      year = s[2];
    }
  }
  return { white: pgn(white), black: pgn(black), site, year };
}

/** Paragraph runs without the first `from` characters. */
/** Paragraph runs up to text position `to` (inverse of `sliceRuns`). */
function runsUpTo(runs: BookRun[], to: number): BookRun[] {
  const out: BookRun[] = [];
  for (const r of runs) {
    if (to <= 0) break;
    out.push({ ...r, text: r.text.slice(0, to) });
    to -= r.text.length;
  }
  return out;
}

/** "If Black is to move, he draws: 1...♔e5!" in a position where White started, and vice versa ("W/B" positions). */
// (only "to move" near the color, and "1" as a whole number: not "would allow Black to play 21...♗h6")
const WB_BLACK_RE = /\bBlack\b[^.;]{0,12}?\bto move\b[^.;]{0,40}?(?=\s?\b1\s?(?:\.\.\.|…)\s?\S)/;
const WB_WHITE_RE = /\bWhite\b[^.;]{0,12}?\bto move\b[^.;]{0,40}?(?=\s?\b1\s?\.?\s?(?![.…\d])\S)/;

/** The runs up to position `to` of the paragraph's text (the reverse of `sliceRuns`). */
function headRuns(runs: BookRun[], to: number): BookRun[] {
  const out: BookRun[] = [];
  let at = 0;
  for (const r of runs) {
    if (at >= to) break;
    out.push(at + r.text.length <= to ? r : { ...r, text: r.text.slice(0, to - at) });
    at += r.text.length;
  }
  return out;
}

function sliceRunsPrefix(runs: BookRun[], len: number): BookRun[] {
  const out: BookRun[] = [];
  let rem = len;
  for (const r of runs) {
    if (rem <= 0) break;
    if (r.text.length <= rem) {
      out.push({ ...r });
      rem -= r.text.length;
    } else {
      out.push({ ...r, text: r.text.slice(0, rem) });
      rem = 0;
    }
  }
  return out;
}

function sliceRuns(runs: BookRun[], from: number): BookRun[] {
  const out: BookRun[] = [];
  for (const r of runs) {
    if (from >= r.text.length) {
      from -= r.text.length;
      continue;
    }
    out.push({ ...r, text: r.text.slice(from) });
    from = 0;
  }
  return out;
}

/** Does the first move in the text match the diagram position? `null`: the text has no move. */
function firstMoveFits(d: BookDiagram, text: string, bare: boolean): boolean | null {
  const t = tokenize([{ text: normalizeBookText(text), main: false }], bare).find((x): x is Extract<Token, { k: 'move' }> => x.k === 'move');
  if (!t) return null;
  const sides: Array<'w' | 'b'> = t.num !== null ? [t.black ? 'b' : 'w'] : ['w', 'b'];
  return sides.some((side) => {
    const num = t.num ?? 1;
    try {
      if (sanIn(Position.fromFen(diagramFen(d.placement, side, num)), t.san) !== 0) return true;
    } catch {
      // fallback en passant check below
    }
    return epDiagramFen(d.placement, side, num, t.san) !== null;
  });
}

/**
 * Exercise books: solutions (usually at the end of the book or chapter) starting with the exercise number
 * ("29. Capablanca - Carter, Saint Louis 1909 28.Qg7+! ..."). Each solution links to the first diagram with
 * that number that has no solution yet and where its first move is legal. Following paragraphs up to the
 * next solution or heading also belong to the solution.
 */
/**
 * Exercise numbers with a typo in the PDF (on a page 625, 262, 267, 628, 629, 630 or 878, 878, 879...): on each
 * page, numbers are consecutive in reading order (by column or by row); when all match except one or two,
 * those take the number of their slot.
 */
function repairLabels(paras: BookParagraph[]): void {
  const pages = new Map<number, number[]>();
  paras.forEach((p, i) => {
    // (not image diagrams: their two-column layout reading order is unreliable and was overwriting
    // valid numbers; their mismatches are resolved via caption players in `linkExercises`)
    if (p.diagram?.label && p.diagram.x !== undefined && p.diagram.id === undefined) pages.set(p.page, [...(pages.get(p.page) ?? []), i]);
  });
  for (const idx of pages.values()) {
    if (idx.length < 4) continue;
    const d = (i: number) => paras[i].diagram!;
    const width = Math.max(...idx.map((i) => d(i).x!)) - Math.min(...idx.map((i) => d(i).x!));
    const col = (i: number) => Math.round((d(i).x! - Math.min(...idx.map((j) => d(j).x!))) / Math.max(1, width / 2));
    const orders = [
      [...idx].sort((a, b) => col(a) - col(b) || d(b).y! - d(a).y!),
      [...idx].sort((a, b) => d(b).y! - d(a).y! || d(a).x! - d(b).x!),
    ];
    let best: { order: number[]; lo: number; hits: number } | null = null;
    for (const order of orders) {
      for (let k = 0; k < order.length; k++) {
        const lo = Number(d(order[k]).label) - k;
        const hits = order.filter((i, j) => Number(d(i).label) === lo + j).length;
        if (!best || hits > best.hits) best = { order, lo, hits };
      }
    }
    if (!best || best.hits < 3 || best.hits < idx.length - 2 || best.hits === idx.length) continue;
    const { order, lo } = best;
    order.forEach((i, j) => {
      if (Number(d(i).label) !== lo + j) paras[i] = { ...paras[i], diagram: { ...d(i), label: String(lo + j) } };
    });
  }
}

/** Exercises on each page in numeric order (in two columns, reading order gives 1, 4, 2, 5...). */
function orderExercises(paras: BookParagraph[]): void {
  const pages = new Map<number, number[]>();
  paras.forEach((p, i) => {
    if (p.diagram?.label) pages.set(p.page, [...(pages.get(p.page) ?? []), i]);
  });
  for (const slots of pages.values()) {
    const sorted = slots.map((i) => paras[i]).sort((a, b) => Number(a.diagram!.label) - Number(b.diagram!.label));
    slots.forEach((i, k) => (paras[i] = sorted[k]));
  }
}

/**
 * A solution title ("Player Year ...") starts with the first (up to 3) words of diagram `d`'s caption
 * or a heading on its page (for side-by-side diagrams, headings merge into one line and `orderExercises`
 * reorders the diagrams, so containment is sufficient).
 */
function repeatsTitle(paras: BookParagraph[], d: number, rest: string): boolean {
  const norm = (s: string) => s.replace(/\s+/g, ' ').trim().toLowerCase();
  const words = norm(rest).split(' ');
  const page = paras[d].page;
  const titles = [paras[d].diagram?.caption ?? ''];
  for (let j = d - 1, seen = 0; j >= 0 && (seen < 3 || paras[j].page === page); j--) {
    if (paras[j].diagram) continue;
    seen++;
    if (paras[j].heading) titles.push(paras[j].text);
  }
  for (let j = d + 1; j < paras.length && paras[j].page === page; j++) if (paras[j].heading) titles.push(paras[j].text);
  // the first 3 or 2 words (a margin box may follow the title: "Pál Benkö There is...")
  for (const n of [3, 2]) {
    const key = words.slice(0, n).join(' ');
    if (words.length < n || key.length < 8 || /^\d/.test(key)) continue;
    if (titles.some((t) => norm(t).includes(key))) return true;
  }
  return false;
}

/** Surnames of the two players in a heading or caption ("S. Savchenko - Svidler, Kjellerup 1993" → "savchenko|svidler"). */
function playersKey(text: string): string {
  // (from image: concatenated names, "FirstSecond" -> "First Second", as in `pgnName`)
  const s = (imageText ? text.replace(/(\p{Lu}\p{Ll}{3,})(?=\p{Lu}\p{Ll}{2,})/gu, '$1 ') : text).replace(/\s+/g, ' ');
  const m = /^\s*(?:\d{1,3}[.)]\s*)?(.+?)\s[–—-]\s*([^,]+)/.exec(s);
  if (!m) return '';
  const last = (x: string) => (x.trim().split(' ').pop() ?? '').toLowerCase().replace(/[^\p{L}]/gu, '');
  const a = last(m[1]);
  const b = last(m[2]);
  return a.length >= 3 && b.length >= 3 ? `${a}|${b}` : '';
}

const SOLUTIONS_SECTION_HEAD_RE =
  /^(?:(?:chapter|part|section)\s+[IVXLC\d]+\s*[:.\-\u2013\u2014]?\s*)?(?:solutions?(?:\s+to(?:\s+the)?\s+(?:exercises?|problems?|puzzles?|tests?|positions?|tactics?))?|answers?(?:\s+to(?:\s+the)?\s+(?:exercises?|problems?|puzzles?|tests?))?|λ[ύυ]σεις|l[öo]sungen|soluciones|r[ée]ponses|решения)\b[^.]{0,50}$/i;
const EXERCISES_SECTION_HEAD_RE =
  /^(?:(?:chapter|part|section)\s+[IVXLC\d]+\s*[:.\-\u2013\u2014]?\s*)?(?:practical\s+|tactical\s+|strategic\s+|endgame\s+|combination\s+)?(?:exercises?|problems?|puzzles?|test\s+positions?|ασκήσεις|aufgaben|ejercicios|exercices)\b[^.]{0,50}$/i;
const INLINE_DASH_SOL_RE =
  /(?:^|[\s;])(\d{1,4})\s*[-\u2013\u2014\u2212]\s*(?=\d{1,3}\s*\.(?:\s*\.\s*\.)?\s*(?:[KQRBNW\u2654-\u265F\uE000-\uF8FFa-h]|O-O|0-0))/g;
const INLINE_PROSE_DASH_SOL_RE =
  /(?:^|[\s.;!?])(\d{1,4})\s*[-\u2013\u2014\u2212]\s*(?=\p{Lu}[\p{Ll}])/gu;
const INLINE_PAREN_SOL_RE = /(?:^|\s)(\d{1,4})\)\s+/g;
const OCR_PROMO_PAREN_RE = /\b([a-h][18])\(([+#!?]{0,2})/g;

interface InlineSolutionEntry {
  num: number;
  head: string;
  text: string;
  paraIndices: number[];
  page: number;
  inlinePacked: boolean;
}

interface InlineSolutionsRegion {
  headIdx: number;
  endIdx: number;
  solParaIndices: Set<number>;
  entries: InlineSolutionEntry[];
  hasInlinePacked: boolean;
}

function normalizeInlineSolutionText(raw: string): string {
  // Convert bracketed move variations like "[1...Bxe8 2.Qg8#]" into standard parenthesized variations "(1...Bxe8 2.Qg8#)"
  // and normalize full-width punctuation ("！", "？", "－") from OCR scans.
  return raw
    .replace(/\uFF01/g, '!')
    .replace(/\uFF1F/g, '?')
    .replace(/\uFF0D/g, '-')
    .replace(/\[([^\[\]]*\d{1,3}\s*\.[^\[\]]*)\]/g, '($1)')
    .replace(/\s+/g, ' ')
    .trim();
}

function splitInlineSolutionHeadAndMoves(raw: string): { head: string; text: string } {
  const clean = normalizeInlineSolutionText(raw);
  const mv = FIRST_MOVE_RE.exec(clean);
  if (mv && mv.index > 0) {
    const head = clean.slice(0, mv.index).replace(/[:;,\s]+$/, '').trim();
    const text = clean.slice(mv.index).trim();
    if (text) return { head, text };
  }
  return { head: '', text: clean };
}

function topLevelMatches(text: string, re: RegExp): Array<{ index: number; end: number; num: number; matchStart: number }> {
  const out: Array<{ index: number; end: number; num: number; matchStart: number }> = [];
  // Track depth only across balanced (...) and [...] pairs so an OCR-unclosed "(" (e.g. "1.c8(#") never hides later entries.
  const openStack: Array<{ ch: '(' | '['; idx: number }> = [];
  const depths = new Int16Array(text.length + 1);
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === '(' || ch === '[') {
      openStack.push({ ch, idx: i });
    } else if (ch === ')' || ch === ']') {
      const want = ch === ')' ? '(' : '[';
      for (let s = openStack.length - 1; s >= 0; s--) {
        if (openStack[s].ch === want) {
          const start = openStack[s].idx;
          openStack.splice(s);
          for (let k = start + 1; k <= i; k++) depths[k]++;
          break;
        }
      }
    }
  }
  re.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    const digitOff = m[0].indexOf(m[1]);
    const matchStart = m.index + (digitOff >= 0 ? digitOff : 0);
    if (depths[matchStart] !== 0) continue;
    const num = Number(m[1]);
    if (!num || num > 5000) continue;
    out.push({ index: m.index, end: m.index + m[0].length, num, matchStart });
  }
  return out;
}

interface SolutionDiagramFit {
  fits: boolean;
  depth: number;
  side: 'w' | 'b';
  flippedNum: boolean;
  checkScore: number;
  mateMatch: boolean;
  promoFix?: 'Q' | 'N' | 'R' | 'B';
}

interface PreparsedSolVariant {
  promoFix?: 'Q' | 'N' | 'R' | 'B';
  leadSets: Array<Array<Extract<Token, { k: 'move' }>>>;
}

function preparseSolutionLeads(solText: string, bare: boolean): PreparsedSolVariant[] {
  const parseOne = (rawText: string, promoFix?: 'Q' | 'N' | 'R' | 'B'): PreparsedSolVariant => {
    const toks = tokenize([{ text: normalizeBookText(normalizeInlineSolutionText(rawText)), main: false }], bare);
    const topMoves: Array<Extract<Token, { k: 'move' }>> = [];
    let depth = 0;
    for (const t of toks) {
      if (t.k === 'open') depth++;
      else if (t.k === 'close') depth = Math.max(0, depth - 1);
      else if (depth === 0 && t.k === 'move') topMoves.push(t);
    }
    const firstNumIdx = topMoves.findIndex((t) => t.num !== null);
    const startIndices: number[] = [];
    if (firstNumIdx >= 0) {
      startIndices.push(firstNumIdx);
      const firstNum = topMoves[firstNumIdx].num;
      for (let idx = firstNumIdx + 1; idx < topMoves.length && startIndices.length < 3; idx++) {
        if (topMoves[idx].num === firstNum) startIndices.push(idx);
      }
    } else if (topMoves.length) {
      startIndices.push(0);
    }
    const leadSets = startIndices.map((sIdx) => topMoves.slice(sIdx, sIdx + 3)).filter((ls) => ls.length > 0);
    return { promoFix, leadSets };
  };
  OCR_PROMO_PAREN_RE.lastIndex = 0;
  if (OCR_PROMO_PAREN_RE.test(solText)) {
    return (['Q', 'N', 'R', 'B'] as const).map((piece) =>
      parseOne(solText.replace(OCR_PROMO_PAREN_RE, `$1=${piece}$2`), piece),
    );
  }
  return [parseOne(solText)];
}

/** Verifies whether a solution's leading 1..3 moves play legally on diagram `d` (checking both w and b turns, checks, and checkmate). */
function solutionFitsDiagram(
  d: BookDiagram,
  solText: string,
  bare: boolean,
  preparsed?: PreparsedSolVariant[],
): SolutionDiagramFit {
  const variants = preparsed ?? preparseSolutionLeads(solText, bare);
  const evalVariant = (v: PreparsedSolVariant): SolutionDiagramFit => {
    if (!v.leadSets.length) return { fits: false, depth: 0, side: 'w', flippedNum: false, checkScore: 0, mateMatch: false };
    let best: SolutionDiagramFit = {
      fits: false,
      depth: 0,
      side: d.turn ?? 'w',
      flippedNum: false,
      checkScore: 0,
      mateMatch: false,
      promoFix: v.promoFix,
    };
    for (const leadMoves of v.leadSets) {
      const m0 = leadMoves[0];
      const indicated: 'w' | 'b' = m0.num !== null ? (m0.black ? 'b' : 'w') : d.turn ?? 'w';
      const sides: Array<'w' | 'b'> = indicated === 'w' ? ['w', 'b'] : ['b', 'w'];
      const startNum = m0.num ?? 1;
      for (const side of sides) {
        const flippedNum = m0.num !== null && (m0.black ? 'b' : 'w') !== side;
        const trialFen = diagramFen(d.placement, side, startNum);
        if (oppKingInCheck(trialFen)) continue;
        let pos: Position | null = null;
        let mv0 = 0;
        try {
          pos = Position.fromFen(trialFen);
          mv0 = sanIn(pos, m0.san);
        } catch {
          pos = null;
          mv0 = 0;
        }
        if (!mv0) {
          const ep = epDiagramFen(d.placement, side, startNum, m0.san);
          if (ep) {
            try {
              pos = Position.fromFen(ep);
              mv0 = sanIn(pos, m0.san);
            } catch {
              pos = null;
              mv0 = 0;
            }
          }
        }
        if (!mv0 || !pos) continue;
        pos.makeMove(mv0);
        let dCount = 1;
        let checkScore = 0;
        let mateMatch = false;
        if (m0.check === '#') {
          if (pos.isCheckmate()) {
            checkScore += 4;
            mateMatch = true;
          } else {
            checkScore -= 3;
          }
        } else if (m0.check === '+') {
          checkScore += pos.inCheck() ? 2 : -1;
        }
        for (let mi = 1; mi < leadMoves.length; mi++) {
          const mk = leadMoves[mi];
          const mvk = sanIn(pos, mk.san);
          if (!mvk) break;
          pos.makeMove(mvk);
          dCount++;
          if (mk.check === '#') {
            if (pos.isCheckmate()) {
              checkScore += 4;
              mateMatch = true;
            } else {
              checkScore -= 2;
            }
          } else if (mk.check === '+') {
            checkScore += pos.inCheck() ? 2 : -1;
          }
        }
        const cand: SolutionDiagramFit = { fits: true, depth: dCount, side, flippedNum, checkScore, mateMatch, promoFix: v.promoFix };
        const better =
          !best.fits ||
          Number(cand.mateMatch) > Number(best.mateMatch) ||
          (cand.mateMatch === best.mateMatch &&
            (cand.depth > best.depth ||
              (cand.depth === best.depth &&
                (cand.checkScore > best.checkScore ||
                  (cand.checkScore === best.checkScore && Number(best.flippedNum) > Number(cand.flippedNum))))));
        if (better) {
          best = cand;
          if (cand.depth >= leadMoves.length && cand.checkScore >= 0 && !cand.flippedNum && (cand.mateMatch || leadMoves.every((x) => x.check !== '#'))) {
            break;
          }
        }
      }
      if (best.fits && best.depth >= 2 && best.checkScore >= 0 && !best.flippedNum) break;
    }
    return best;
  };
  if (variants.length === 1) return evalVariant(variants[0]);
  let bestPromo: SolutionDiagramFit = { fits: false, depth: 0, side: 'w', flippedNum: false, checkScore: -99, mateMatch: false };
  for (const v of variants) {
    const fit = evalVariant(v);
    if (!fit.fits) continue;
    if (
      !bestPromo.fits ||
      Number(fit.mateMatch) > Number(bestPromo.mateMatch) ||
      (fit.mateMatch === bestPromo.mateMatch &&
        (fit.depth > bestPromo.depth || (fit.depth === bestPromo.depth && fit.checkScore > bestPromo.checkScore)))
    ) {
      bestPromo = fit;
    }
  }
  return bestPromo;
}

/** Extracts inline-packed ("1-1.Rxa6# 2 - 1.Bf6#", "1) Theme 21.Ra2! 2) ...") and single-line solutions under `Solutions` headings. */
function extractInlineSolutionsRegions(paras: BookParagraph[]): InlineSolutionsRegion[] {
  const regions: InlineSolutionsRegion[] = [];
  for (let i = 0; i < paras.length; i++) {
    const p = paras[i];
    if (p.diagram) continue;
    const t = p.text.replace(/\s+/g, ' ').trim();
    if (!t || t.length > 75 || !SOLUTIONS_SECTION_HEAD_RE.test(t) || FIRST_MOVE_RE.test(t)) continue;

    // Region extends until a cluster of >= 3 diagrams starts a new exercise chapter, a back-matter heading ("Glossary"/"Index"), or end of book
    const END_SOLUTIONS_HEAD_RE = /^(?:glossary|index(?:\s+of\b.*)?|bibliography|appendix|acknowledgements?|about\s+the\s+author)\b/i;
    let endIdx = paras.length;
    let diagRun = 0;
    for (let j = i + 1; j < paras.length; j++) {
      if (paras[j].heading && !paras[j].diagram && END_SOLUTIONS_HEAD_RE.test(paras[j].text.trim())) {
        endIdx = j;
        break;
      }
      if (paras[j].diagram) {
        diagRun++;
        if (diagRun >= 3) {
          endIdx = j - 2;
          break;
        }
      } else if (paras[j].text.trim().length > 25 && FIRST_MOVE_RE.test(paras[j].text)) {
        diagRun = 0;
      }
    }

    const entries: InlineSolutionEntry[] = [];
    const solParaIndices = new Set<number>();
    let hasInlinePacked = false;
    let lastNum = 0;
    let curEntry: InlineSolutionEntry | null = null;

    for (let j = i + 1; j < endIdx; j++) {
      const q = paras[j];
      if (q.diagram) {
        curEntry = null;
        continue;
      }
      const raw = q.text.replace(/\s+/g, ' ').trim();
      if (!raw) continue;

      // 1) Dash-separated inline solutions: "1-1.Rxa6# 2 − 1.Bf6# 58 - 1.Bg5+ Ke8 2.Rh8#"
      // Also recover monotonic prose-led dash entries ("344 - The threat of mate on d1... 1.Qd8#") inside dash-packed paragraphs.
      const dashHitsRaw = topLevelMatches(raw, INLINE_DASH_SOL_RE);
      if (dashHitsRaw.length >= 2 || (dashHitsRaw.length === 1 && dashHitsRaw[0].matchStart <= 2)) {
        const dashHits = [...dashHitsRaw];
        if (dashHitsRaw.length >= 2) {
          const proseHits = topLevelMatches(raw, INLINE_PROSE_DASH_SOL_RE);
          for (const ph of proseHits) {
            if (dashHits.some((dh) => Math.abs(dh.matchStart - ph.matchStart) <= 2)) continue;
            // Find immediately surrounding dashHits by string offset and accept only strictly monotonic exercise numbers
            let prevNum = lastNum;
            let nextNum = Infinity;
            for (const dh of dashHitsRaw) {
              if (dh.matchStart < ph.matchStart) prevNum = dh.num;
              else if (dh.matchStart > ph.matchStart) {
                nextNum = dh.num;
                break;
              }
            }
            const fitsBetween = ph.num > prevNum && (nextNum === Infinity ? ph.num <= prevNum + 5 : ph.num < nextNum);
            if (fitsBetween) dashHits.push(ph);
          }
          dashHits.sort((a, b) => a.matchStart - b.matchStart);
        }
        if (dashHits.length >= 2) hasInlinePacked = true;
        solParaIndices.add(j);
        for (let k = 0; k < dashHits.length; k++) {
          const h = dashHits[k];
          const bodyEnd = k + 1 < dashHits.length ? dashHits[k + 1].matchStart : raw.length;
          const slice = raw.slice(h.end, bodyEnd);
          const { head, text } = splitInlineSolutionHeadAndMoves(slice);
          if (!text) continue;
          const entry: InlineSolutionEntry = {
            num: h.num,
            head,
            text,
            paraIndices: [j],
            page: q.page,
            inlinePacked: dashHits.length >= 2 || true,
          };
          entries.push(entry);
          curEntry = entry;
          lastNum = h.num;
        }
        continue;
      }

      // 2) Paren-separated inline solutions: "1) Theme ... 21.Ra2! 2) Theme ... 13...Bc6!"
      const parenHits = topLevelMatches(raw, INLINE_PAREN_SOL_RE).filter((h) => {
        const prevCh = h.matchStart > 0 ? raw[h.matchStart - 1] : '';
        return prevCh !== '(' && prevCh !== '.';
      });
      if (parenHits.length >= 2) {
        // Keep strictly increasing monotonic subsequence of exercise numbers
        const mono: typeof parenHits = [];
        for (const h of parenHits) {
          const prev = mono.length ? mono[mono.length - 1].num : lastNum;
          if (mono.length === 0 ? (prev === 0 ? h.num <= 50 : h.num > prev && h.num <= prev + 10) : h.num > prev && h.num <= prev + 10) {
            mono.push(h);
          }
        }
        if (mono.length >= 2) {
          hasInlinePacked = true;
          solParaIndices.add(j);
          for (let k = 0; k < mono.length; k++) {
            const h = mono[k];
            const bodyEnd = k + 1 < mono.length ? mono[k + 1].matchStart : raw.length;
            const { head, text } = splitInlineSolutionHeadAndMoves(raw.slice(h.end, bodyEnd));
            if (!text) continue;
            const entry: InlineSolutionEntry = {
              num: h.num,
              head,
              text,
              paraIndices: [j],
              page: q.page,
              inlinePacked: true,
            };
            entries.push(entry);
            curEntry = entry;
            lastNum = h.num;
          }
          continue;
        }
      }

      // 3) Single numbered solution per paragraph inside `Solutions` ("1) Theme ... 21.Ra2!", "1. 1.Rxa6#", "1: 1.Bg5+")
      const single = /^(\d{1,4})\s*(?:([):])|(\.)\s*(?=\d{1,3}\s*\.|\p{Lu}[\p{L}'’.-]+\s*[-\u2013\u2014])|[-\u2013\u2014\u2212])\s*(.+)$/u.exec(raw);
      if (single && !q.heading) {
        const num = Number(single[1]);
        const rest = single[4].trim();
        const isMonotonic = lastNum === 0 ? num >= 1 && num <= 50 : num > lastNum && num <= lastNum + 15;
        if (isMonotonic && rest && (FIRST_MOVE_RE.test(rest) || /\b[KQRBN][a-h]?[1-8]?x?[a-h][1-8]/.test(rest) || single[2] === ')')) {
          const { head, text } = splitInlineSolutionHeadAndMoves(rest);
          const entry: InlineSolutionEntry = {
            num,
            head,
            text,
            paraIndices: [j],
            page: q.page,
            inlinePacked: false,
          };
          entries.push(entry);
          solParaIndices.add(j);
          curEntry = entry;
          lastNum = num;
          continue;
        }
      }

      // Continuation paragraph of the current solution entry (not a section heading)
      if (curEntry && !q.heading && !SOLUTIONS_SECTION_HEAD_RE.test(raw)) {
        curEntry.text = `${curEntry.text} ${normalizeInlineSolutionText(raw)}`.trim();
        curEntry.paraIndices.push(j);
        solParaIndices.add(j);
      } else if (q.heading) {
        curEntry = null;
      }
    }

    if (entries.length >= 2) {
      // Re-split entries whose moves arrived on a continuation paragraph (e.g. "1) Theme..." followed by "21.Ra2!")
      for (const e of entries) {
        if (!e.head) {
          const split = splitInlineSolutionHeadAndMoves(e.text);
          if (split.head && split.text) {
            e.head = split.head;
            e.text = split.text;
          }
        }
      }
      regions.push({ headIdx: i, endIdx, solParaIndices, entries, hasInlinePacked });
      i = endIdx - 1;
    }
  }
  return regions;
}

function linkExercises(paras: BookParagraph[], bare: boolean): { solutions: Map<number, { head: string; paras: BookParagraph[]; loose?: boolean; intro?: string; ex?: number[]; fromStart?: boolean; mark?: RegExp }>; consumed: Set<number>; breaks?: Map<number, { head: string; skip: boolean }> } {
  const solutions = new Map<number, { head: string; paras: BookParagraph[]; loose?: boolean; intro?: string; ex?: number[]; fromStart?: boolean; mark?: RegExp }>();
  const consumed = new Set<number>();
  const byLabel = new Map<string, number[]>();
  // (also by caption players: in two-column image diagrams, the number sometimes drifts to the adjacent
  // board)
  const byPlayers = new Map<string, number[]>();
  // exercise codes below the diagram ("W", "E3.01 **", prompt): the diagram label,
  // when the book has at least 3 such codes
  const codes: Array<[number, string]> = [];
  const codeLines = new Set<number>();
  paras.forEach((p, i) => {
    if (!p.diagram || p.diagram.label) return;
    for (let j = i + 1; j <= i + 2 && j < paras.length && !paras[j].diagram; j++) {
      const c = CODE_LABEL_RE.exec(paras[j].text);
      if (c) {
        codes.push([i, c[1]]);
        codeLines.add(j);
        break;
      }
      if (!/^\s*[WB]\s*$/.test(paras[j].text)) {
        // (code interleaved into the adjacent column's text, "...advanced to E6.20 the seventh rank. /** 1 ♖h7+":
        // when the paragraph has exactly one)
        const inline = j === i + 1 ? [...paras[j].text.matchAll(/(?:^|\s)([A-Z]\d{1,2}\.\d{2,3})(?=\s)/g)] : [];
        if (inline.length === 1) {
          codes.push([i, inline[0][1]]);
          codeLines.add(j);
        }
        break;
      }
    }
  });
  if (codes.length >= 3) for (const [i, code] of codes) paras[i] = { ...paras[i], diagram: { ...paras[i].diagram!, label: code } };
  // "Ex. 6-7" alone right above the diagram: its label, when the book has at least 3 of them (the
  // solutions are on solution pages, without a diagram, under the same label)
  const exLabels: Array<[number, string, number]> = [];
  paras.forEach((p, i) => {
    if (!p.diagram || p.diagram.label || i === 0 || paras[i - 1].diagram) return;
    const t = paras[i - 1].text;
    const m = EX_LABEL_RE.exec(t);
    if (m && t.length === m[0].length + EX_LABEL_REST_RE.exec(t.slice(m[0].length))![0].length) exLabels.push([i, `${m[1]}-${m[2]}`, i - 1]);
  });
  // (a test whose boards carry letter codes, "F-4": its solutions start with the code, as with "Ex. 6-7")
  const lettered = paras.filter((p) => /^[A-Z]-\d{1,2}$/.test(p.diagram?.label ?? '')).length >= 3;
  // (both kinds in one book: the earlier match; the two give their label in the same groups)
  const either = (a: RegExp, b: RegExp) => ({
    exec: (t: string) => {
      const m = a.exec(t);
      const n = lettered ? b.exec(t) : null;
      return !n || (m && m.index <= n.index) ? m : n;
    },
    test: (t: string) => a.test(t) || (lettered && b.test(t)),
  });
  const exRe = either(EX_LABEL_RE, TEST_LABEL_RE);
  const midRe = either(EX_LABEL_MID_RE, TEST_LABEL_MID_RE);
  // (or boards that came with their exercise number, "1-5", read above each one)
  const exOnly = exLabels.length >= 3 || lettered || paras.filter((p) => /^\d{1,2}-\d{1,2}$/.test(p.diagram?.label ?? '')).length >= 3;
  if (exOnly) {
    for (const [i, label, j] of exLabels) {
      paras[i] = { ...paras[i], diagram: { ...paras[i].diagram!, label } };
      consumed.add(j);
    }
  }
  paras.forEach((p, i) => {
    if (p.diagram?.label) byLabel.set(p.diagram.label, [...(byLabel.get(p.diagram.label) ?? []), i]);
    // (captionless image diagram: the short paragraph directly above it, "Nebolsina - N. Kosintseva, Moscow
    // 2010", when layout split it from the diagram)
    const above = p.diagram && !p.diagram.caption && p.diagram.id !== undefined && i > 0 && !paras[i - 1].diagram && paras[i - 1].text.length < 90 && !/\d\s?\.\s?[a-hKQRBNO-]/.test(paras[i - 1].text) ? paras[i - 1].text : '';
    const key = p.diagram?.caption ? playersKey(p.diagram.caption) : above ? playersKey(above) : '';
    if (key) byPlayers.set(key, [...(byPlayers.get(key) ?? []), i]);
  });

  // Helper to build a clean synthetic solution paragraph from an inline-extracted solution entry
  const makeInlineSolPara = (sol: InlineSolutionEntry, fit: SolutionDiagramFit): BookParagraph => {
    let txt = fit.promoFix ? sol.text.replace(OCR_PROMO_PAREN_RE, `$1=${fit.promoFix}$2`) : sol.text;
    if (fit.flippedNum) {
      txt = fit.side === 'b' ? txt.replace(/^(\d{1,3})\s*\.\s*(?!\.\.)/, '$1...') : txt.replace(/^(\d{1,3})\s*\.{3}\s*/, '$1.');
    }
    return {
      page: sol.page,
      indent: 0,
      heading: false,
      caption: false,
      runs: [{ text: txt, main: true }],
      text: txt,
    };
  };

  const inlineRegions = !exOnly ? extractInlineSolutionsRegions(paras) : [];

  // (a) Labeled exercise books with packed inline Solutions ("1-1.Rxa6# 2 - 1.Bf6#" or "1) ... 2) ...")
  if (byLabel.size >= 2 && inlineRegions.length) {
    for (const reg of inlineRegions) {
      if (!reg.hasInlinePacked) continue;
      let regionHits = 0;
      for (const sol of reg.entries) {
        const direct = (byLabel.get(String(sol.num)) ?? []).filter((d) => d < reg.headIdx && !solutions.has(d));
        let chosen: { d: number; fit: ReturnType<typeof solutionFitsDiagram> } | null = null;
        for (const d of direct) {
          const fit = solutionFitsDiagram(paras[d].diagram!, sol.text, bare);
          if (fit.fits) {
            chosen = { d, fit };
            break;
          }
        }
        if (!chosen) {
          const nearby: Array<{ d: number; fit: ReturnType<typeof solutionFitsDiagram>; dist: number }> = [];
          for (const delta of [-1, 1, -2, 2, -3, 3]) {
            const cands = (byLabel.get(String(sol.num + delta)) ?? []).filter((d) => d < reg.headIdx && !solutions.has(d));
            for (const d of cands) {
              const fit = solutionFitsDiagram(paras[d].diagram!, sol.text, bare);
              if (fit.fits) nearby.push({ d, fit, dist: Math.abs(delta) });
            }
          }
          if (nearby.length === 1) chosen = { d: nearby[0].d, fit: nearby[0].fit };
          else if (nearby.length > 1) {
            nearby.sort((a, b) => b.fit.depth - a.fit.depth || a.dist - b.dist);
            if (nearby[0].fit.depth > nearby[1].fit.depth) chosen = { d: nearby[0].d, fit: nearby[0].fit };
          }
        }
        if (chosen) {
          solutions.set(chosen.d, { head: sol.head, paras: [makeInlineSolPara(sol, chosen.fit)] });
          for (const pi of sol.paraIndices) consumed.add(pi);
          regionHits++;
        }
      }
      if (regionHits >= 2) {
        consumed.add(reg.headIdx);
        for (const pi of reg.solParaIndices) consumed.add(pi);
        for (let k = reg.headIdx + 1; k < reg.endIdx; k++) {
          if (paras[k].heading && !paras[k].diagram) consumed.add(k);
        }
      }
    }
  }

  // (b) Unlabeled exercise workbooks: >= 3 (or >= 20) unlabeled moveless diagrams BEFORE a Solutions section
  // matched sequentially 1..N with 100% board-verified legality + grid-order (+/-12) & chapter-resync tolerance!
  if (inlineRegions.length) {
    const promptNumOfDiag = (di: number): number | null => {
      for (let j = di + 1; j < paras.length && j <= di + 2; j++) {
        const q = paras[j];
        if (q.diagram || q.heading) break;
        const qt = q.text.trim();
        if (!qt) continue;
        const pm = /^(\d{1,4})\)\s+/.exec(qt);
        return pm ? Number(pm[1]) : null;
      }
      return null;
    };
    const diagramHasOwnMoves = (di: number): boolean => {
      // A diagram immediately followed by a numbered exercise prompt ("32) 17...Ne5?! 18.Be2; what now?") is an exercise, not a solved theory line.
      if (promptNumOfDiag(di) !== null) return false;
      let mvCount = 0;
      for (let j = di + 1; j < paras.length && j <= di + 4; j++) {
        const q = paras[j];
        if (q.diagram || q.heading) break;
        const hits = normalizeBookText(q.text).match(/\b\d{1,3}\s*(?:\.{1,3}|\u2026)\s*(?:[KQRBNW\uE000-\uF8FFa-h]|O-O|0-0)/g);
        if (hits) mvCount += hits.length;
        if (mvCount >= 2) return true;
      }
      return false;
    };

    const rankFit = (fit: SolutionDiagramFit, dist: number, promptMatch = false): number =>
      (promptMatch ? 500 : 0) + (fit.mateMatch ? 1000 : 0) + fit.depth * 100 + fit.checkScore * 12 + (fit.flippedNum ? -15 : 15) - dist * 0.5;

    for (const reg of inlineRegions) {
      if (reg.entries.length < 3) continue;
      const allCandDiags: number[] = [];
      for (let di = 0; di < reg.headIdx; di++) {
        const d = paras[di].diagram;
        if (!d || d.label || solutions.has(di)) continue;
        if (!isValidDiagramPlacement(d.placement)) continue;
        if (diagramHasOwnMoves(di)) continue;
        allCandDiags.push(di);
      }
      if (allCandDiags.length < 3) continue;

      // If a dedicated Exercises chapter heading precedes Solutions in a mixed book (where total book diagrams
      // significantly outnumber this Solutions block, e.g. 350 diagrams vs 40 back-of-book exercises), scope to that chapter.
      // Never chop off diagrams in pure workbook books (where allCandDiags ~= reg.entries.length) or match prose fragments.
      let candDiags = allCandDiags;
      if (allCandDiags.length > reg.entries.length * 1.35) {
        let exHeadIdx = -1;
        for (let k = reg.headIdx - 1; k >= 0; k--) {
          const q = paras[k];
          if (q.diagram || !q.heading) continue;
          const qt = q.text.replace(/\s+/g, ' ').trim();
          if (
            qt.length <= 45 &&
            /^[\p{Lu}\d]/u.test(qt) &&
            !/[;,]|\b(?:are|is|was|were|will|can|have|has|that|this|which|more|than)\b/i.test(qt) &&
            EXERCISES_SECTION_HEAD_RE.test(qt)
          ) {
            exHeadIdx = k;
            break;
          }
        }
        if (exHeadIdx >= 0) {
          const scoped = allCandDiags.filter((di) => di > exHeadIdx);
          if (scoped.length >= Math.max(3, Math.floor(reg.entries.length * 0.85))) {
            candDiags = scoped;
          }
        }
      }

      // Pre-tokenize each solution entry once (avoids ~60x redundant regex/tokenize calls per puzzle in grid books)
      const preparsedByEi = reg.entries.map((sol) => preparseSolutionLeads(sol.text, bare));

      // Detect initial offset: test front (0..5) and tail-aligned offsets (for back-of-book exercise sections without heading)
      const offCandidates = new Set<number>();
      for (let o = 0; o <= Math.min(6, Math.max(0, candDiags.length - 1)); o++) offCandidates.add(o);
      const tailBase = candDiags.length - reg.entries.length;
      if (tailBase > 6) {
        for (let o = Math.max(0, tailBase - 5); o <= Math.min(candDiags.length - 1, tailBase + 5); o++) offCandidates.add(o);
      }
      let bestInitOffset = 0;
      let bestInitHits = -1;
      const probeCount = Math.min(12, reg.entries.length);
      const probeWin = reg.entries.length >= 20 ? 9 : 2;
      for (const off of offCandidates) {
        let hits = 0;
        for (let e = 0; e < probeCount; e++) {
          const sol = reg.entries[e];
          const pre = preparsedByEi[e];
          const center = sol.num - 1 + off;
          if (center < 0 || center >= candDiags.length) continue;
          let hit = solutionFitsDiagram(paras[candDiags[center]].diagram!, sol.text, bare, pre).fits;
          if (!hit && probeWin > 0) {
            for (let d = 1; d <= probeWin && !hit; d++) {
              for (const s of [center - d, center + d]) {
                if (s >= 0 && s < candDiags.length && solutionFitsDiagram(paras[candDiags[s]].diagram!, sol.text, bare, pre).fits) {
                  hit = true;
                  break;
                }
              }
            }
          }
          if (hit) hits++;
        }
        if (hits > bestInitHits) {
          bestInitHits = hits;
          bestInitOffset = off;
        }
      }

      const maxSolNum = reg.entries[reg.entries.length - 1].num;
      const localRadius = reg.entries.length >= 20 ? 12 : 4;
      const minDrift = Math.min(-6, bestInitOffset - 8);
      const maxDrift = Math.max(bestInitOffset + 12, candDiags.length - maxSolNum + 20);
      const usedSlots = new Set<number>();
      const matchedByEi = new Map<number, { diagIdx: number; slot: number; sol: InlineSolutionEntry; fit: SolutionDiagramFit }>();

      // Stage 1: Global Gold-Anchor Pass (drift-proof!)
      // Only locks unmistakable matches (explicit N) prompt, checkmate, >=3-ply legal chain, or >=2-ply non-flipped check)
      // inside the mathematically bounded band [minDrift .. maxDrift], then removes rare drift outliers via rolling median.
      const goldCands: Array<{ ei: number; num: number; slot: number; fit: SolutionDiagramFit; score: number }> = [];
      for (let ei = 0; ei < reg.entries.length; ei++) {
        const sol = reg.entries[ei];
        const pre = preparsedByEi[ei];
        const bandLo =
          reg.entries.length >= 20
            ? Math.max(0, sol.num - 1 + minDrift - localRadius)
            : Math.max(0, sol.num - 1 + bestInitOffset - localRadius);
        const bandHi =
          reg.entries.length >= 20
            ? Math.min(candDiags.length - 1, sol.num - 1 + maxDrift + localRadius)
            : Math.min(candDiags.length - 1, sol.num - 1 + bestInitOffset + localRadius);
        const hits: Array<{ slot: number; fit: SolutionDiagramFit; score: number; gold: boolean; dist: number }> = [];
        const approxCenter = sol.num - 1 + bestInitOffset;
        for (let s = bandLo; s <= bandHi; s++) {
          const fit = solutionFitsDiagram(paras[candDiags[s]].diagram!, sol.text, bare, pre);
          if (!fit.fits) continue;
          const pMatch = promptNumOfDiag(candDiags[s]) === sol.num;
          const gold =
            pMatch ||
            fit.mateMatch ||
            fit.depth >= 3 ||
            (fit.depth >= 2 && fit.checkScore >= 2 && !fit.flippedNum) ||
            (reg.entries.length < 20 && fit.depth >= 2 && !fit.flippedNum);
          const dist = Math.abs(s - approxCenter);
          hits.push({ slot: s, fit, score: rankFit(fit, dist, pMatch), gold, dist });
        }
        const goldHits = hits.filter((h) => h.gold);
        if (!goldHits.length) continue;
        goldHits.sort((a, b) => b.score - a.score || a.dist - b.dist);
        const top = goldHits[0];
        const secondScore = goldHits.length > 1 ? goldHits[1].score : -Infinity;
        if (goldHits.length === 1 || top.score >= secondScore + 80) {
          goldCands.push({ ei, num: sol.num, slot: top.slot, fit: top.fit, score: top.score });
        }
      }
      // Rolling-median outlier rejection across Gold Anchors (keeps exact monotonic drift curve)
      goldCands.sort((a, b) => a.num - b.num);
      const cleanGold: typeof goldCands = [];
      for (let i = 0; i < goldCands.length; i++) {
        const g = goldCands[i];
        const dG = g.slot - (g.num - 1);
        if (goldCands.length >= 7) {
          const nbLo = Math.max(0, i - 4);
          const nbHi = Math.min(goldCands.length - 1, i + 4);
          const nbDrifts: number[] = [];
          for (let j = nbLo; j <= nbHi; j++) nbDrifts.push(goldCands[j].slot - (goldCands[j].num - 1));
          nbDrifts.sort((a, b) => a - b);
          const medD = nbDrifts[Math.floor(nbDrifts.length / 2)];
          if (Math.abs(dG - medD) > localRadius + 2) continue;
        }
        cleanGold.push(g);
      }
      // Resolve any rare slot collision among Gold Anchors by keeping the highest-scoring anchor
      const bestGoldBySlot = new Map<number, (typeof cleanGold)[number]>();
      for (const g of cleanGold) {
        const prev = bestGoldBySlot.get(g.slot);
        if (!prev || g.score > prev.score) bestGoldBySlot.set(g.slot, g);
      }
      for (const g of bestGoldBySlot.values()) {
        usedSlots.add(g.slot);
        matchedByEi.set(g.ei, { diagIdx: candDiags[g.slot], slot: g.slot, sol: reg.entries[g.ei], fit: g.fit });
      }

      // Stage 2 (3 iterations): Anchor-interpolated tight-window matching (stronger/more-specific entries first).
      // Every puzzle page already has 6-9 Gold Anchors locked in, so remaining 1-move tactics drop cleanly into the few remaining slots on the exact same page.
      const specificityOf = (sol: InlineSolutionEntry): number => {
        const t = sol.text;
        return (t.includes('#') ? 4 : 0) + (t.includes('+') ? 2 : 0) + Math.min(3, (t.match(/\d{1,3}\s*\./g) ?? []).length);
      };
      for (let iter = 0; iter < 3; iter++) {
        const anchors = [...matchedByEi.entries()]
          .sort((a, b) => a[0] - b[0])
          .map(([ei, m]) => ({ ei, num: m.sol.num, slot: m.slot, page: paras[m.diagIdx].page }));
        const remaining: number[] = [];
        for (let ei = 0; ei < reg.entries.length; ei++) if (!matchedByEi.has(ei)) remaining.push(ei);
        if (!remaining.length) break;
        remaining.sort((a, b) => specificityOf(reg.entries[b]) - specificityOf(reg.entries[a]) || a - b);

        let added = 0;
        for (const ei of remaining) {
          const sol = reg.entries[ei];
          // Binary/linear locate nearest locked anchors before & after ei
          let prev: (typeof anchors)[number] | null = null;
          let next: (typeof anchors)[number] | null = null;
          for (let a = 0; a < anchors.length; a++) {
            if (anchors[a].ei < ei) prev = anchors[a];
            else {
              next = anchors[a];
              break;
            }
          }
          let exp: number;
          if (prev && next && next.num > prev.num) {
            const frac = (sol.num - prev.num) / (next.num - prev.num);
            exp = Math.round(prev.slot + frac * (next.slot - prev.slot));
          } else if (prev) {
            exp = prev.slot + (sol.num - prev.num);
          } else if (next) {
            exp = next.slot - (next.num - sol.num);
          } else {
            exp = sol.num - 1 + bestInitOffset;
          }
          // Clamp exp inside mathematical drift bounds so boundary extrapolations never overshoot
          const clampLo = Math.max(0, sol.num - 1 + minDrift);
          const clampHi = Math.min(candDiags.length - 1, sol.num - 1 + maxDrift);
          exp = Math.max(clampLo, Math.min(clampHi, exp));

          const loBound = prev ? Math.max(0, prev.slot - localRadius) : Math.max(0, clampLo - localRadius);
          const hiBound = next ? Math.min(candDiags.length - 1, next.slot + localRadius) : Math.min(candDiags.length - 1, clampHi + localRadius);
          const lo = Math.max(loBound, exp - localRadius);
          const hi = Math.min(hiBound, exp + localRadius);
          const win: Array<{ slot: number; fit: SolutionDiagramFit; dist: number; score: number }> = [];
          for (let s = lo; s <= hi; s++) {
            if (usedSlots.has(s)) continue;
            const fit = solutionFitsDiagram(paras[candDiags[s]].diagram!, sol.text, bare, preparsedByEi[ei]);
            if (!fit.fits) continue;
            const dist = Math.abs(s - exp);
            const pg = paras[candDiags[s]].page;
            const samePageBonus = (prev && pg === prev.page) || (next && pg === next.page) ? 40 : 0;
            const pMatch = promptNumOfDiag(candDiags[s]) === sol.num;
            win.push({ slot: s, fit, dist, score: rankFit(fit, dist, pMatch) + samePageBonus });
          }
          if (!win.length) continue;
          win.sort((a, b) => b.score - a.score || a.dist - b.dist);
          const clearWin =
            win.length === 1 ||
            (iter === 0 && win[0].score >= win[1].score + 20) ||
            (iter === 1 && win[0].score > win[1].score) ||
            iter === 2;
          if (clearWin) {
            const pick = win[0];
            usedSlots.add(pick.slot);
            matchedByEi.set(ei, { diagIdx: candDiags[pick.slot], slot: pick.slot, sol, fit: pick.fit });
            added++;
          }
        }
        if (!added) break;
      }

      const matched = [...matchedByEi.values()];

      const denom = Math.min(reg.entries.length, candDiags.length);
      const accepted = matched.length >= 20 || (matched.length >= 3 && matched.length / Math.max(1, denom) >= 0.7);
      if (accepted) {
        const PROSE_SOL_HEAD_RE =
          /\b(?:technique|yes!|no!|exercise|example|following|obviously|here|black\s+had|white\s+had|this\s+is|in\s+the\s+game|the\s+position|an\s+\(?easy|better\s+was|decided\s+on)\b/i;
        for (const { diagIdx, sol, fit } of matched) {
          const oldD = paras[diagIdx].diagram!;
          paras[diagIdx] = {
            ...paras[diagIdx],
            diagram: { ...oldD, label: String(sol.num), turn: oldD.turn ?? fit.side },
          };
          const isProseHead = !sol.head || sol.head.length > 65 || PROSE_SOL_HEAD_RE.test(sol.head);
          solutions.set(diagIdx, {
            head: isProseHead ? '' : sol.head,
            intro: isProseHead && sol.head ? sol.head : undefined,
            paras: [makeInlineSolPara(sol, fit)],
          });
        }
        consumed.add(reg.headIdx);
        for (const pi of reg.solParaIndices) consumed.add(pi);
        for (let k = reg.headIdx + 1; k < reg.endIdx; k++) {
          if (paras[k].heading || paras[k].diagram) consumed.add(k);
        }
      }
    }
  }

  if (byLabel.size < 2) return { solutions, consumed };
  let cur: { head: string; paras: BookParagraph[]; titled?: boolean; intro?: string; d?: number; ex?: number[] } | null = null;
  let lastLabel = -1;
  // header of an "Ex." solution from its parts ("S.Kindermann-A.Yusupov", "Bundesliga 1996"): "White – Black, Site
  // Year", as in the other exercises; "Variation from the game" goes to the opening comment
  const exHead = (c: NonNullable<typeof cur>, text: string) => {
    let t = text.replace(/\s+/g, ' ').trim();
    // (a test's reference to the chapter it repeats, "Positional play/Chapter 21": to the opening comment too)
    const ref = /^\p{L}[\p{L} ]{2,30}\/\s?chapter\s?\d{1,2}\b/iu.exec(t);
    if (ref) {
      c.intro = [c.intro, ref[0]].filter(Boolean).join(' ');
      t = t.slice(ref[0].length).trim();
    }
    const v = /variation from the game/i.exec(t);
    if (v) {
      c.intro = [c.intro, v[0]].filter(Boolean).join(' ');
      t = (t.slice(0, v.index) + t.slice(v.index + v[0].length)).trim();
    }
    // (a word or line without lowercase letters and without a year, "TTREE": noise from the black bar of the scanned
    // title)
    t = t.replace(/(?:^|\s)[\p{Lu}\d]{4,}(?=\s|$)/gu, (w) => (/^\s?(?:1[5-9]|20)\d\d$/.test(w) ? w : '')).trim();
    if (!t || (!/\p{Ll}/u.test(t) && !/(?:1[5-9]|20)\d\d/.test(t)) || (t.match(/\p{L}/gu)?.length ?? 0) < 4) return;
    // "A.Name-B.Name Site Year" on one line: a comma after the second player, as when the site is a separate line
    t = t.replace(/(\p{L}[.']?)\s?[–—-]\s?(?=\p{Lu})/u, '$1 – ');
    t = t.replace(/^([^,–]+ – \p{Lu}\.\s?\p{Lu}[\p{L}'’-]+) (?=\p{Lu}[^,]*\b(?:1[5-9]|20)\d\d$)/u, '$1, ');
    c.head = [c.head, t].filter(Boolean).join(', ');
  };
  // moves of the solution `cur`; when the next solution starts inside them ("… 1-0 Ex. 6-11 P.Svidler-V.Anand … 1.h7"),
  // the first part stays in this one and the rest opens the other
  const takeMoves = (q: BookParagraph, i: number) => {
    for (;;) {
      const mid = midRe.exec(q.text);
      const at = mid ? (byLabel.get(`${mid[1]}-${mid[2]}`) ?? []).filter((d) => d < i && !solutions.has(d)) : [];
      if (!mid || !at.length) {
        if (q.text.trim()) cur!.paras.push(q);
        return;
      }
      if (q.text.slice(0, mid.index).trim()) cur!.paras.push({ ...q, runs: headRuns(q.runs, mid.index), text: q.text.slice(0, mid.index) });
      const after = mid.index + mid[0].length;
      const mv = FIRST_MOVE_RE.exec(q.text.slice(after));
      const from = mv ? after + mv.index + (/^\s/.test(mv[0]) ? 1 : 0) : q.text.length;
      const next: NonNullable<typeof cur> = { head: '', paras: [], ex: [i], d: at[0] };
      exHead(next, q.text.slice(after, from).replace(EX_LABEL_REST_RE, ''));
      solutions.set(at[0], next);
      cur = next;
      q = { ...q, runs: sliceRuns(q.runs, from), text: q.text.slice(from) };
    }
  };
  for (let i = 0; i < paras.length; i++) {
    const p = paras[i];
    if (consumed.has(i)) continue;
    // an "Ex. 6-7" solution on the solutions page: the label, then the players, the year, the site (headings or short
    // paragraphs without moves: the solution's header), then the moves
    const ex = exOnly && !p.diagram ? exRe.exec(p.text) : null;
    const exAt = ex ? (byLabel.get(`${ex[1]}-${ex[2]}`) ?? []).filter((d) => d < i && !solutions.has(d)) : [];
    if (ex && exAt.length) {
      const rest = p.text.slice(ex[0].length).replace(EX_LABEL_REST_RE, '');
      const from = p.text.length - rest.length;
      const moves = FIRST_MOVE_RE.test(rest) || /^\d{1,3}\s?\./.test(rest);
      cur = { head: '', paras: [], ex: [i], d: exAt[0] };
      solutions.set(exAt[0], cur);
      // (the header before the first move, "F-1 Tactics/Chapter 2 J.Smith - B.Jones London 1900 30.Ra8", as when the
      // solution starts inside a paragraph)
      const mv = moves ? FIRST_MOVE_RE.exec(rest) : null;
      const lead = mv && mv.index > 0 ? mv.index + (/^\s/.test(mv[0]) ? 1 : 0) : 0;
      if (lead) exHead(cur, rest.slice(0, lead));
      if (moves) takeMoves({ ...p, runs: sliceRuns(p.runs, from + lead), text: rest.slice(lead), lineStarts: undefined }, i);
      else if (rest.trim()) exHead(cur, rest);
      consumed.add(i);
      continue;
    }
    // (a solution label without a diagram, when the exercise's label was not read: the end of the previous solution; the
    // game that follows belongs to the text)
    if (ex) cur = null;
    if (cur?.ex && !p.diagram && !cur.paras.length && !FIRST_MOVE_RE.test(p.text) && (p.heading || p.centered || p.text.length <= 80)) {
      // (one line, one part: the players and the site are often two lines of the same paragraph)
      const ls = p.lineStarts ?? [];
      [0, ...ls].forEach((a, k) => exHead(cur!, p.text.slice(a, ls[k] ?? p.text.length)));
      cur.ex.push(i);
      consumed.add(i);
      continue;
    }
    if (cur?.ex && !p.diagram && !p.heading && midRe.test(p.text)) {
      cur.ex.push(i);
      consumed.add(i);
      takeMoves(p, i);
      continue;
    }
    // (solution moves written as a heading, "2...g5": the solution continues)
    if (cur?.ex && p.heading && !p.diagram && /^\s*\d{1,3}\s?\./.test(p.text)) {
      cur.paras.push(p);
      cur.ex.push(i);
      consumed.add(i);
      continue;
    }
    // (not the code line itself under the diagram; in a book with "Ex." labels, only those)
    const code = byLabel.size && !codeLines.has(i) && CODE_SOLUTION_RE.exec(p.text);
    const m = exOnly ? null : code && byLabel.has(code[1]) ? code : SOLUTION_RE.exec(p.text);
    const ds = m ? (byLabel.get(labelOf(m[1])) ?? []).filter((d) => d < i && !solutions.has(d)) : [];
    // solution with heading ("3. Title Year"): accepted only when it repeats the title
    // above the exercise diagram (not a numbered chapter heading)
    const titled = p.heading && !p.diagram && m ? ds.find((d) => repeatsTitle(paras, d, m[3])) : undefined;
    if (titled !== undefined) {
      cur = { head: m![3].trim(), paras: [], titled: true, d: titled };
      solutions.set(titled, cur);
      consumed.add(i);
      lastLabel = Number(m![1]);
      continue;
    }
    // (a lone "Diagram 18-4" line, centered, in a solution that is the whole game: it marks where the game reaches the
    // exercise's position, the solution goes on)
    if (cur?.ex && cur.paras.length && p.centered && !p.heading && !p.diagram && /^\s*diagram\s+(?:ex\s?\.?\s?)?\d{1,2}\s?[-–]\s?\d{1,2}\s*$/i.test(p.text)) {
      cur.paras.push(p);
      cur.ex.push(i);
      consumed.add(i);
      continue;
    }
    if (p.diagram || p.heading || p.centered) {
      // (margin caption right after the solution heading: stays in the solution)
      if (cur?.titled && !cur.paras.length && p.centered && !p.heading && !p.diagram) {
        cur.intro = [cur.intro, p.text].filter(Boolean).join(' ');
        consumed.add(i);
        continue;
      }
      cur = null;
      continue;
    }
    // margin box next to the solution heading ("There is 1 extra exercise... 1) After 5.♔b3? ..."): comment
    // at the start, not solution moves (would start the line from the wrong position)
    if (cur?.titled && !cur.paras.length && p.indent >= 100) {
      // (the first paragraph of the solution may have merged with the box: "...in Chapter 6. 1.♘f3 ♔c4 2.♔g5!"; split
      // at the first mainline move after a sentence end that is legal in the exercise position)
      let at = 0;
      let split = -1;
      for (const r of p.runs) {
        if (r.main && /^\s*\d{1,3}\s?\./.test(r.text) && /[.:!?]\s*$/.test(p.text.slice(0, at)) && firstMoveFits(paras[cur.d!].diagram!, r.text, bare)) {
          split = at;
          break;
        }
        at += r.text.length;
      }
      cur.intro = [cur.intro, split < 0 ? p.text : p.text.slice(0, split)].filter(Boolean).join(' ').trim();
      if (split >= 0) cur.paras.push({ ...p, runs: sliceRuns(p.runs, split), text: p.text.slice(split), indent: 0 });
      consumed.add(i);
      continue;
    }
    if (m && (ds.length || byPlayers.size)) {
      const rest = m[3];
      const restAt = p.text.length - rest.length;
      const moveFirst = /^(?:\d{1,3}\s?\.|[KQRBN¢£¤¥¦♔-♟]\s?x?[a-h1-8]|[a-h]x?[a-h]?[1-8]|O-O|0-0)/.test(rest);
      // "29. Qg7+" could also be move 29 of the previous solution: accept only as the next number or with ")" / ":"
      const plausible = !moveFirst || m[2] === ')' || m[2] === ':' || Number(m[1]) === lastLabel + 1 || /^\d{1,3}\s?\./.test(rest);
      const headEnd = (HEAD_END_RE.exec(rest) ?? (imageText ? HEAD_END_IMG_RE.exec(rest) : null))?.[0];
      const mv = moveFirst ? { index: 0 } : (headEnd ? { index: headEnd.length } : (FIRST_MOVE_RE.exec(rest) ?? (m === code ? BARE_FIRST_MOVE_RE.exec(rest) : null)));
      const at = mv ? mv.index : rest.length;
      const head = rest.slice(0, at).trim();
      const sol = rest.slice(at);
      if (plausible && (head || sol.trim())) {
        const key = head ? playersKey(head) : '';
        const named = key ? (byPlayers.get(key) ?? []).filter((x) => x < i && !solutions.has(x) && (paras[x].diagram!.label || paras[x].diagram!.id !== undefined)).reverse() : [];
        // (in an image diagram where the number is OCR-read, "22" → "2", players first; otherwise number first when the
        // first move is legal there, and players only with a nearby number, swap on the same page: in a tactics
        // book the same players appear repeatedly)
        const fitsAt = (x: number) => firstMoveFits(paras[x].diagram!, sol, bare) === true;
        const named2 = (image: boolean) => named.find((x) => (paras[x].diagram!.id !== undefined) === image && (image || Math.abs(Number(paras[x].diagram!.label) - Number(m[1])) <= 4) && firstMoveFits(paras[x].diagram!, sol, bare) !== false);
        // (the code "E3.01" is reliable: match the first exercise with it that has no solution)
        let d = m === code ? ds[0] : named2(true) ?? ds.find(fitsAt) ?? named2(false) ?? ds.find((x) => {
          const fits = firstMoveFits(paras[x].diagram!, sol, bare);
          // without dot/parenthesis after the number ("44 Euwe - Solutions page 231" is a page header): only with a matching move
          return fits ?? (Boolean(head) && Boolean(m[2]));
        });
        // solution with a normal header ("11. Mackenzie - Steinitz, Vienna 1882") that does not match the diagram (error
        // in the book or PDF): attach to the exercise as text, not to another solution
        const loose = d === undefined && Boolean(m[2]) && Boolean(exerciseHeaders(head).white);
        if (loose) d = ds[0];
        if (d !== undefined) {
          // (diagram matched by players without a number: takes the solution's number to become an exercise)
          if (!paras[d].diagram!.label) paras[d] = { ...paras[d], diagram: { ...paras[d].diagram!, label: labelOf(m[1]) } };
          const from = restAt + at;
          cur = { head, paras: sol.trim() ? [{ ...p, runs: sliceRuns(p.runs, from), text: p.text.slice(from) }] : [], ...(loose ? { loose } : {}) };
          solutions.set(d, cur);
          consumed.add(i);
          lastLabel = Number(m[1]);
          continue;
        }
      }
    }
    if (cur) {
      cur.paras.push(p);
      cur.ex?.push(i);
      consumed.add(i);
    }
  }
  // an "Ex." solution that does not play in the diagram's position (a whole game from the start, "1.♘f3 …"): it stays in
  // the flow of the text; the diagram stays an exercise without a solution
  for (const [d, sol] of [...solutions]) {
    const first = sol.ex && sol.paras.find((q) => FIRST_MOVE_RE.test(q.text) || /^\s*\d{1,3}\s?\./.test(q.text));
    // (from the first numbered move: before it the prose has squares, "a6, b6 and c6", that are not moves)
    const at = first ? (FIRST_MOVE_RE.exec(first.text)?.index ?? 0) : 0;
    if (!first) continue;
    // (a game from move 1 that names its exercise where it reaches the position, "… 8...♘ge7?? Diagram Ex. 4-3 Danger!
    // 9.♗xc4!", or "Diagram 18-4" under the solution's own "Ex. 18-4": an opening chapter's exercise whose solution is
    // the whole game; it starts from the initial position. When its first move also plays on the board, "1.?f3" as
    // ♘e5-f3, the mark lets the game go on from the board there, if that reads more moves)
    const label = paras[d].diagram!.label ?? '';
    const mark = /^\d{1,2}-\d{1,2}$/.test(label) ? new RegExp(`diagram\\s+(?:ex\\s?\\.?\\s?)?${label.replace('-', '\\s?[-–]\\s?')}(?!\\d)`, 'i') : null;
    const from = first.text.slice(at).trimStart();
    const marked = mark !== null && /^1\s?\./.test(from) && sol.paras.some((q) => mark.test(q.text));
    if (firstMoveFits(paras[d].diagram!, first.text.slice(at), bare) !== false) {
      if (marked) sol.mark = mark;
      continue;
    }
    if (marked && firstMoveFits({ placement: START_FEN.split(' ')[0], turn: 'w', label: null, caption: '' }, from, bare) === true) {
      sol.fromStart = true;
      sol.mark = mark;
      continue;
    }
    solutions.delete(d);
    // (not the paragraph shared with the previous solution, when the label was stuck inside it)
    for (const k of sol.ex!) if (![...solutions.values()].some((o) => o.ex?.includes(k))) consumed.delete(k);
  }
  // an "Ex." solution label that stays in the text (without the exercise's label, or with a solution that does not play
  // in the diagram): the start of a new game, not a variation of the previous one
  // (with its header from the short lines that follow, as in the solutions; `skip`: the label's paragraph
  // has nothing else)
  const breaks = new Map<number, { head: string; skip: boolean }>();
  for (let k = 0; exOnly && k < paras.length; k++) {
    const q = paras[k];
    // (not the label above its diagram, which was left without a solution)
    const m = !consumed.has(k) && !q.diagram && !paras[k + 1]?.diagram ? exRe.exec(q.text) : null;
    if (!m) continue;
    const c: NonNullable<typeof cur> = { head: '', paras: [] };
    const rest = q.text.slice(m[0].length).replace(EX_LABEL_REST_RE, '');
    const skip = !FIRST_MOVE_RE.test(rest) && !/^\d{1,3}\s?\./.test(rest);
    if (skip) exHead(c, rest);
    for (let j = k + 1; skip && j < paras.length; j++) {
      const h = paras[j];
      if (consumed.has(j) || h.diagram || FIRST_MOVE_RE.test(h.text) || exRe.test(h.text) || !(h.heading || h.centered || h.text.length <= 80)) break;
      const ls = h.lineStarts ?? [];
      [0, ...ls].forEach((a, n) => exHead(c, h.text.slice(a, ls[n] ?? h.text.length)));
      consumed.add(j);
    }
    breaks.set(k, { head: c.head, skip });
  }
  return { solutions, consumed, breaks };
}

function addShapes(root: GameNode, bare: boolean): void {
  const walk = (n: GameNode) => {
    const text = [n.preComment, n.comment].filter(Boolean).join(' ');
    // a comment before a move applies to the position before that move
    // not on the position before the first move: an introduction (or an exercise) is not about the starting position
    if (n.comment && !n.isRoot) for (const s of commentShapes(n.comment, n.fen, bare)) if (!n.shapes.some((x) => x.from === s.from && x.to === s.to)) n.shapes.push(s);
    if (n.preComment && n.parent && !n.parent.isRoot) for (const s of commentShapes(n.preComment, n.parent.fen, bare)) if (!n.parent.shapes.some((x) => x.from === s.from && x.to === s.to)) n.parent.shapes.push(s);
    void text;
    for (const c of n.children) walk(c);
  };
  walk(root);
}

/**
 * Converts a book's paragraphs into games: one game for each chapter's introduction and one for each section
 * ("a) 3.Bc4"), with Event (book title), White (chapter), Black (section), Round, and Annotator headers.
 * Front and back tables of contents are omitted.
 */
/** What the first pass over a book learned (`parseWithBoards` reads it up to 3 times). */
const IMAGE_GLYPH_RE = /[\ue000-\ue0ff]/;
const learned = new WeakMap<BookParagraph[], { ocr: boolean; letters: boolean; image: boolean; shortx: boolean; long: boolean; pieces: Map<string, string[]> | null }>();
const GLYPHY_RE = /[iIlLtJD:'’*r�@%>W!"\\<;]\s?[a-h]?[1-8]?x?[a-h][1-8lIS]|[-\uF100-\uF1FF]/;

/**
 * Parses a book into games. If piece symbols extract as garbled text, a first pass learns which piece each glyph
 * represents (from moves where only one piece is legal), and the main pass applies it consistently, including in comments.
 */
/**
 * "W" / "B" side-to-move markers below diagrams when left as their own paragraph: sets the diagram's turn (more
 * reliable than a right-margin mark's position) rather than becoming a comment ("{B}" in games; the paragraph stays
 * in place because it separates the diagram from what follows). With two consecutive diagrams, markers match in order.
 */
const turnMarks = new WeakSet<BookParagraph>();
function turnMarkers(paragraphs: BookParagraph[]): void {
  let open: BookDiagram[] = [];
  let below = false;
  for (const p of paragraphs) {
    if (p.diagram) {
      open.push(p.diagram);
      below = true;
      continue;
    }
    // ("△"/"▼": White/Black to move, in puzzle books)
    const m = /^\(?([WB△▼])\)?$/.exec(p.text.trim());
    if (!m) {
      // (from image OCR: board coordinate letters directly below the diagram, "g", "a C e g"; used to remain a comment
      // «{g}»)
      if (below && /^(?:[a-hA-H]\s+){0,7}[a-hA-H]$/.test(p.text.trim())) {
        turnMarks.add(p);
        continue;
      }
      if (p.text.trim()) {
        open = [];
        below = false;
      }
      continue;
    }
    const d = open.shift();
    if (!d) continue;
    d.turn = m[1] === 'W' || m[1] === '△' ? 'w' : 'b';
    turnMarks.add(p);
  }
}

// Chapters with an OCR'd "Variation Index": "Chapter N" is an image and gets lost ("Chapr Lineswithoutc4"), so
// no chapter was detected. Each chapter begins with "Variation Index"; its title is the heading
// right before it. Also the opening exercises: diagram captioned "Page 41, Chapter 2" or "Page 200, Ch. 8, (after 11.♖e1)"
// = the solution is in that page's theory (used to become chapter/section titles, creating one fragment per diagram).
const exerciseRefs = new WeakMap<BookDiagram, { no: number; page: string; chapter: string; title: string }>();
const exerciseOf = new WeakMap<Game, { no: number; page: string; chapter: string; title: string }>();
const CHAPTER_EXERCISE_RE = /^Pag\w*\s*(\d{1,3})(?:\s*\/\s*\d{1,3})?\s*,\s*(?:Chapter|Ch\.?)\s*(\d{1,2})\b(?:\s*,?\s*\(\s*after\b.*)?$/i;
function variationIndexFrame(paragraphs: BookParagraph[]): void {
  const index = paragraphs.flatMap((p, i) => (p.heading && /^variation index$/i.test(p.text.trim()) ? [i] : []));
  // (not when chapters are already parsed normally)
  if (index.length < 3 || paragraphs.filter((p) => p.heading && chapterOf(p.text.trim()) !== null).length * 2 >= index.length) return;
  const titles = new Map<string, string>();
  index.forEach((vi, n) => {
    let k = vi - 1;
    while (k >= 0 && !paragraphs[k].diagram && !paragraphs[k].text.trim()) k--;
    const t = paragraphs[k];
    if (!t?.heading || t.diagram || /^variation index$/i.test(t.text.trim())) return;
    const title = t.text.replace(/\s+/g, ' ').trim();
    const text = `Chapter ${n + 1} – ${title}`;
    Object.assign(t, { text, runs: [{ text, main: false }], lineStarts: undefined });
    titles.set(String(n + 1), title);
    framedChapters.add(t);
    // ("Variation Index" is not a section: the chapter intro continues; and the heading before the title
    // is "Chapter" plus the book part, garbled by OCR as "Chapr Lineswithoutc4": used to become a section name)
    const skip = (q: BookParagraph) => {
      q.heading = false;
      turnMarks.add(q);
    };
    skip(paragraphs[vi]);
    // the index itself, to the end of the page: the move order and sections "B21) 12...♘h5" form the skeleton of
    // the tree with its labels (plain paragraphs, not section games; strip page numbers, "14.h3 ♗d7N 513",
    // which became junk comments); its small-diagram captions, "After A) 7.d5?! B1) after 14.♘d2!", and the
    // moves underneath them do not attach to anything: skip them
    let caption = false;
    for (let x = vi + 1; x < paragraphs.length && paragraphs[x].page === paragraphs[vi].page; x++) {
      const q = paragraphs[x];
      if (q.diagram) continue;
      caption ||= /\b(?:after|note to)\b/i.test(q.text);
      if (caption) {
        skip(q);
        continue;
      }
      const runs = q.runs.map((r) => ({ ...r, text: r.text.replace(/(?<![\d–-])\s\d{1,3}(?![\d.–-])(?=\s|$)/g, '') }));
      Object.assign(q, { heading: false, runs, text: runs.map((r) => r.text).join(''), lineStarts: undefined });
      indexLines.add(q);
    }
    let j = k - 1;
    while (j >= 0 && !paragraphs[j].diagram && !paragraphs[j].text.trim()) j--;
    if (paragraphs[j]?.heading && !paragraphs[j].diagram && !/^variation index$/i.test(paragraphs[j].text.trim())) skip(paragraphs[j]);
  });
  // page header containing the chapter title and page number ("- 9.♕c2 509", "Chapter 30" was lost):
  // used to become a heading and section name across 24 games
  const key = (t: string) => t.replace(/\s+/g, '').replace(/[-?]/g, '*');
  const known = new Set([...titles.values()].map(key));
  for (const p of paragraphs) {
    const m = /^(?:Cha\S*\s*\d{0,2}\s*)?[–-]\s*(.+?)\s+\d{1,3}$/.exec(p.text.replace(/\s+/g, ' ').trim());
    if (m && known.has(key(m[1]))) {
      p.heading = false;
      turnMarks.add(p);
    }
  }
  let no = 0;
  const coords = (t: string) => !t || /^(?:[a-hA-H]\s+){0,7}[a-hA-H]$/.test(t);
  // diagrams on a row still missing captions: their captions may have been read on a single line ("Page 422, Chapter
  // 24 Page 445, Chapter 26 Page 476, Chapter 28»)
  let row: BookDiagram[] = [];
  for (let i = 0; i < paragraphs.length; i++) {
    const d = paragraphs[i].diagram;
    if (!d) {
      const t = paragraphs[i].text.replace(/\s+/g, ' ').trim();
      if (coords(t)) continue;
      const caps = [...t.matchAll(CHAPTER_EXERCISES_RE)];
      if (caps.length >= 2 && caps.length === row.length && !t.replace(CHAPTER_EXERCISES_RE, '').trim()) {
        // (left to right: diagram detection order, not their order in the text)
        [...row].sort((a, b) => (a.id ?? 0) - (b.id ?? 0)).forEach((x, n) => exerciseRefs.set(x, { no: ++no, page: caps[n][1], chapter: caps[n][2], title: titles.get(caps[n][2]) ?? '' }));
        paragraphs[i].heading = false;
        turnMarks.add(paragraphs[i]);
      }
      row = [];
      continue;
    }
    let k = i + 1;
    while (k < paragraphs.length && !paragraphs[k].diagram && coords(paragraphs[k].text.trim())) k++;
    const c = paragraphs[k];
    const m = c && !c.diagram ? CHAPTER_EXERCISE_RE.exec(c.text.replace(/\s+/g, ' ').trim()) : null;
    if (!m) {
      row.push(d);
      continue;
    }
    exerciseRefs.set(d, { no: ++no, page: m[1], chapter: m[2], title: titles.get(m[2]) ?? '' });
    c.heading = false;
    turnMarks.add(c);
  }
}

/** Chapter titles with a "Variation Index" frame (`variationIndexFrame`): the book has tree-structured chapters (`joinChapters`). */
const framedChapters = new WeakSet<BookParagraph>();
/** Lines of a chapter's "Variation Index": skeleton of the tree with its section labels. */
const indexLines = new WeakSet<BookParagraph>();
/** Nodes added solely from the index: pruned if theory does not continue them (`joinChapters`). */
const indexNodes = new WeakSet<GameNode>();
const CHAPTER_EXERCISES_RE = /Pag\w*\s*(\d{1,3})(?:\s*\/\s*\d{1,3})?\s*,\s*(?:Chapter|Ch\.?)\s*(\d{1,2})\b(?:\s*,?\s*\(\s*after\b[^)]*\))?/gi;
/** Section label ("B21") on its starting node, in a book with tree-structured chapters. */
const nodeLabel = new WeakMap<GameNode, string>();
const SQUARES = Array.from({ length: 64 }, (_, i) => (i >> 3) * 16 + (i & 7));
/** Single position reused across `joinChapters` calculations (each `Position` allocates a large buffer). */
const scratch = new Position();
const boardDiff = (a: Int8Array, b: Int8Array): number => {
  let d = 0;
  for (const s of SQUARES) if (a[s] !== b[s]) d++;
  return d;
};
const subsetIntBoardDiff = (treeBoard: Int8Array, diagBoard: Int8Array): { missing: number; extra: number; wrong: number } => {
  let missing = 0;
  let extra = 0;
  let wrong = 0;
  for (const s of SQUARES) {
    const a = treeBoard[s];
    const b = diagBoard[s];
    if (a === b) continue;
    if (b === 0) missing++;
    else if (a === 0) extra++;
    else wrong++;
  }
  return { missing, extra, wrong };
};

/** Joins fragments of the same group (chapter or game) when a fragment's start position exists in or is reachable (within 3-4 plies) from another. */
function joinGroup(gs: Game[], gone: Set<Game>, opts: { keepResult?: boolean; clearIntro?: boolean; playerGroup?: boolean; theoryGroup?: boolean } = {}): number {
  const base = gs.find((g) => g.isStandardStart) ?? gs[0];
  const key = (fen: string) => fen.split(' ').slice(0, 2).join(' ');
  const at = new Map<string, GameNode[]>();
  const pool: Array<{ n: GameNode; owner: Game; board: Int8Array; side: string; absPly: number }> = [];
  let poolVersion = 0;
  let stdPoolVersion = 0;
  const add = (n: GameNode, owner: Game) => {
    const k = key(n.fen);
    at.set(k, [...(at.get(k) ?? []), n]);
    scratch.setFen(n.fen);
    const parts = n.fen.split(' ');
    const side = parts[1];
    const absPly = (Math.max(1, Number(parts[5]) || 1) - 1) * 2 + (side === 'b' ? 1 : 0);
    pool.push({ n, owner, board: scratch.board.slice(), side, absPly });
  };
  const owners = new Map<GameNode, Game>();
  const index = (n: GameNode, owner: Game) => {
    add(n, owner);
    owners.set(n, owner);
    for (const c of n.children) index(c, owner);
  };
  // (`san`: fragment position differs slightly from a misread diagram; replay moves from their SAN)
  const sanMove = (at: GameNode, san: string): number => {
    const pos = scratch;
    pos.setFen(at.fen);
    const m = pos.parseSan(san);
    return m && pos.legalMoves().includes(m) ? m : 0;
  };
  const merge = (src: GameNode, dst: GameNode, owner: Game, san = false) => {
    if (src.comment && !dst.comment.includes(src.comment)) dst.comment = dst.comment ? `${dst.comment} ${src.comment}` : src.comment;
    for (const c of src.children) {
      const move = san ? sanMove(dst, c.san) : c.move;
      if (!move) continue;
      let n = dst.children.find((x) => x.move === move);
      if (!n) {
        n = owner.addMove(dst, move);
        Object.assign(n, { preComment: c.preComment, nags: [...c.nags], shapes: [...c.shapes] });
        add(n, owner);
        owners.set(n, owner);
      } else if (c.preComment && !n.preComment.includes(c.preComment)) n.preComment = n.preComment ? `${n.preComment} ${c.preComment}` : c.preComment;
      const l = nodeLabel.get(c);
      if (l && !nodeLabel.has(n)) nodeLabel.set(n, l);
      merge(c, n, owner, san);
    }
  };
  const absorb = (g: Game, dst: GameNode, san = false) => {
    const owner = owners.get(dst)!;
    const prevFirst = dst.children[0];
    const prevLen = dst.children.length;
    const gHasRes = Boolean(g.headers.Result && g.headers.Result !== '*');
    merge(g.root, dst, owner, san);
    if (opts.keepResult && owner.headers.Result === '*' && gHasRes) owner.headers.Result = g.headers.Result;
    if (opts.playerGroup && prevFirst && dst.children.length > prevLen) {
      const depthOf = (node: GameNode): number => {
        let best = 0;
        for (const ch of node.children) best = Math.max(best, depthOf(ch));
        return 1 + best;
      };
      const hasRes = (node: GameNode): boolean => {
        if (node.san.endsWith('#') || RESULT_COMMENT_RE.test(node.comment)) return true;
        if (!node.children.length) return false;
        let deepest = node.children[0];
        let bd = depthOf(deepest);
        for (let k = 1; k < node.children.length; k++) {
          const d = depthOf(node.children[k]);
          if (d > bd) {
            bd = d;
            deepest = node.children[k];
          }
        }
        return hasRes(deepest);
      };
      const d0 = depthOf(prevFirst);
      const r0 = hasRes(prevFirst);
      if (!r0) {
        let best: GameNode | null = null;
        let bestD = d0;
        let bestR = false;
        for (let k = prevLen; k < dst.children.length; k++) {
          const c = dst.children[k];
          const dk = depthOf(c);
          const rk = hasRes(c) || (gHasRes && k === prevLen);
          const qualifies = dk >= Math.max(12, d0 * 3) || (rk && d0 <= 4 && dk >= Math.max(4, d0 + 1));
          if (!qualifies) continue;
          if (!best || (rk && !bestR) || (rk === bestR && dk > bestD)) {
            best = c;
            bestD = dk;
            bestR = rk;
          }
        }
        if (best) {
          dst.children.splice(dst.children.indexOf(best), 1);
          dst.children.unshift(best);
        }
      }
    }
    gone.add(g);
    poolVersion++;
    if (owner.isStandardStart) stdPoolVersion++;
  };
  // from a group node to the target position in up to `depth` plies (each move changes up to 2 squares, castling 4); try
  // the most recent nodes first, as they are closest to the diagram's text
  const bridge = (want: Position, depth: number, ok: (n: GameNode) => boolean): GameNode | null => {
    for (let i = pool.length - 1; i >= 0; i--) {
      const { n, owner, board } = pool[i];
      if (boardDiff(board, want.board) > depth * 2 + 2 || !ok(n)) continue;
      const pos = scratch;
      pos.setFen(n.fen);
      const path: number[] = [];
      const go = (d: number): boolean => {
        const left = boardDiff(pos.board, want.board);
        if (d > 0 && !left && pos.turn === want.turn) return true;
        if (d === depth || left > (depth - d) * 2 + 2) return false;
        for (const m of pos.legalMoves()) {
          // (only move a piece that does not already match the target position: without this ~10" per search)
          if (pos.board[m & 0x7f] === want.board[m & 0x7f]) continue;
          pos.makeMove(m);
          path.push(m);
          const hit = go(d + 1);
          pos.unmakeMove();
          if (hit) return true;
          path.pop();
        }
        return false;
      };
      if (!go(0)) continue;
      let x = n;
      for (const m of path) {
        const had = x.children.find((c) => c.move === m);
        x = had ?? owner.addMove(x, m);
        if (!had) {
          add(x, owner);
          owners.set(x, owner);
        }
      }
      return x;
    }
    return null;
  };
  // (not into the fragment itself, nor into a fragment already merged into another tree)
  const find = (g: Game): GameNode | null => {
    const ok = (n: GameNode) => owners.get(n) !== g && !gone.has(owners.get(n)!);
    const same = at.get(key(g.root.fen)) ?? [];
    for (let i = same.length - 1; i >= 0; i--) if (ok(same[i])) return same[i];
    const want = Position.fromFen(g.root.fen);
    for (let d = 1; d <= 3; d++) {
      const n = bridge(want, d, ok);
      if (n) return n;
    }
    return null;
  };
  // diagram with misread pieces (up to 2 squares diff, or up to 4 squares for player-game/theory fragments
  // verified by consecutive legal mainline moves at exact startPly): unique tree position within that diff
  const misread = (g: Game, onlyStdOwner = false): GameNode | null => {
    const want = Position.fromFen(g.root.fen);
    const gSide = g.root.fen.split(' ')[1];
    let best: GameNode | null = null;
    for (const { n, owner, board } of pool) {
      const d = boardDiff(board, want.board);
      if (!d || d > 2 || owner === g || gone.has(owner) || (onlyStdOwner && !owner.isStandardStart) || n.fen.split(' ')[1] !== gSide) continue;
      if (best && best.fen.split(' ')[0] !== n.fen.split(' ')[0]) {
        best = null;
        break;
      }
      best ??= n;
    }
    const fits = (src: GameNode, atNode: GameNode): boolean =>
      src.children.every((c) => {
        const m = sanMove(atNode, c.san);
        if (!m) return false;
        const x = new GameNode();
        scratch.setFen(atNode.fen);
        scratch.makeMove(m);
        x.fen = scratch.fen();
        return fits(c, x);
      });
    if (best && g.root.children.length && fits(g.root, best)) return best;
    // Allow matching inverted-queen diagrams (`swapQueenPair`) across all groups (including non-player theory chapters)
    // when all leading moves of the fragment play legally from the matched node.
    const qSwappedPl = swapQueenPair(g.root.fen.split(' ')[0]);
    if (qSwappedPl && g.root.children.length) {
      const fenRest = g.root.fen.split(' ').slice(1).join(' ');
      let swappedWant: Position | null = null;
      try {
        swappedWant = Position.fromFen(`${qSwappedPl} ${fenRest}`);
      } catch {
        swappedWant = null;
      }
      if (swappedWant) {
        const gMain = g.mainline();
        const leadCheck = Math.min(4, gMain.length);
        const leadingFits = (atNode: GameNode): boolean => {
          if (!leadCheck) return false;
          let pos: Position;
          try {
            pos = Position.fromFen(atNode.fen);
          } catch {
            return false;
          }
          for (let k = 0; k < leadCheck; k++) {
            const mv = pos.parseSan(gMain[k].san);
            if (!mv) return false;
            pos.makeMove(mv);
          }
          return true;
        };
        let qBest: GameNode | null = null;
        let qBestDiff = Infinity;
        let qTie = false;
        for (const { n, owner, board } of pool) {
          if (owner === g || gone.has(owner) || (onlyStdOwner && !owner.isStandardStart) || n.fen.split(' ')[1] !== gSide) continue;
          const d = boardDiff(board, swappedWant.board);
          if (d > 2) continue;
          if (!leadingFits(n)) continue;
          if (d < qBestDiff) {
            qBest = n;
            qBestDiff = d;
            qTie = false;
          } else if (d === qBestDiff && qBest && qBest.fen.split(' ')[0] !== n.fen.split(' ')[0]) {
            qTie = true;
          }
        }
        if (qBest && !qTie) return qBest;
      }
    }
    if (!opts.playerGroup && !opts.theoryGroup) return null;
    // Ply-verified detour/theory absorption: match a unique node in the parent pool at the exact startPly
    // (within <= 4 OCR squares, or <= 2 for 1-move fragments) where leading mainline moves play 100% legally.
    const richGroup = !!(opts.theoryGroup || opts.playerGroup);
    const gMain = g.mainline();
    if (gMain.length < 1) return null;
    const gStartPly = (g.startFullmove - 1) * 2 + (gSide === 'b' ? 1 : 0);
    const maxCheck = Math.min(6, gMain.length);
    const minRequired = gMain.length === 1 ? 1 : 2;
    const maxDiff = opts.theoryGroup ? (gMain.length === 1 ? 2 : 4) : 2;
    const matches: Array<{ n: GameNode; owner: Game; diff: number; contradictions: number; run: number }> = [];
    for (const { n, owner, board, side, absPly } of pool) {
      if (owner === g || gone.has(owner) || (onlyStdOwner && !owner.isStandardStart)) continue;
      if (side !== gSide || absPly !== gStartPly) continue;
      const d = boardDiff(board, want.board);
      let contradictions = 0;
      if (d > maxDiff) {
        if (!richGroup || gMain.length < 2) continue;
        const sub = subsetIntBoardDiff(board, want.board);
        const cleanSub = sub.extra === 0 && sub.wrong === 0 && sub.missing >= 1 && sub.missing <= 8;
        const nearSub = sub.extra + sub.wrong <= 1 && sub.missing >= 1 && sub.missing <= 6;
        if (!cleanSub && !nearSub) continue;
        contradictions = sub.extra + sub.wrong;
      } else if (richGroup) {
        const sub = subsetIntBoardDiff(board, want.board);
        contradictions = sub.extra + sub.wrong;
      }
      let pos: Position;
      try {
        pos = Position.fromFen(n.fen);
      } catch {
        continue;
      }
      let run = 0;
      for (let k = 0; k < maxCheck; k++) {
        const mv = pos.parseSan(gMain[k].san);
        if (!mv) break;
        pos.makeMove(mv);
        run++;
      }
      if (run >= minRequired) matches.push({ n, owner, diff: d, contradictions, run });
    }
    if (matches.length === 1) return matches[0].n;
    if (matches.length > 1) {
      matches.sort((a, b) =>
        richGroup ? a.contradictions - b.contradictions || a.diff - b.diff || b.run - a.run : a.diff - b.diff || b.run - a.run,
      );
      const top = matches[0];
      if (richGroup && top.contradictions < matches[1].contradictions) return top.n;
      if (top.diff < matches[1].diff) return top.n;
      if (richGroup && top.diff === matches[1].diff && top.run > matches[1].run) return top.n;
      if (richGroup) {
        const topPl = top.n.fen.split(' ')[0];
        const tied = matches.filter((m) => m.contradictions === top.contradictions && m.diff === top.diff && m.run === top.run);
        if (tied.every((m) => m.owner === top.owner && m.n.fen.split(' ')[0] === topPl)) return top.n;
      }
    }
    return null;
  };
  // Fuzzy 1..2-ply bridge for theory and player groups: tolerates 1-2 OCR missing pieces/pawns (boardDiff <= 2 at reached target)
  // when >= 2 consecutive leading mainline moves of the fragment play 100% legally on the reached position.
  const fuzzyBridge = (g: Game, onlyStdOwner = false): GameNode | null => {
    if ((!opts.theoryGroup && !opts.playerGroup) || g.isStandardStart) return null;
    const gMain = g.mainline();
    if (gMain.length < 2) return null;
    const want = Position.fromFen(g.root.fen);
    const gSide = g.root.fen.split(' ')[1];
    const gStartPly = (g.startFullmove - 1) * 2 + (gSide === 'b' ? 1 : 0);
    const maxCheck = Math.min(6, gMain.length);
    const countLegalRun = (fen: string): number => {
      let p: Position;
      try {
        p = Position.fromFen(fen);
      } catch {
        return 0;
      }
      let run = 0;
      for (let k = 0; k < maxCheck; k++) {
        const mv = p.parseSan(gMain[k].san);
        if (!mv) break;
        p.makeMove(mv);
        run++;
      }
      return run;
    };
    let budget = 2000;
    for (let depth = 1; depth <= 2; depth++) {
      const cands: Array<{ n: GameNode; owner: Game; path: number[]; diff: number; run: number; targetPl: string }> = [];
      for (let i = pool.length - 1; i >= 0 && budget > 0; i--) {
        const { n, owner, board, side, absPly } = pool[i];
        if (owner === g || gone.has(owner) || (onlyStdOwner && !owner.isStandardStart)) continue;
        if (g.startFullmove > 1 && absPly + depth !== gStartPly) continue;
        if ((depth % 2 === 0) !== (side === gSide)) continue;
        if (boardDiff(board, want.board) > depth * 2 + 4) continue;
        const pos = scratch;
        pos.setFen(n.fen);
        const path: number[] = [];
        const go = (d: number): void => {
          if (budget <= 0) return;
          const left = boardDiff(pos.board, want.board);
          if (d === depth) {
            if (left >= 1 && left <= 2 && pos.turn === want.turn && pos.parseSan(gMain[0].san)) {
              const targetFen = pos.fen();
              const run = countLegalRun(targetFen);
              if (run >= 2) {
                cands.push({ n, owner, path: [...path], diff: left, run, targetPl: targetFen.split(' ')[0] });
              }
            }
            return;
          }
          if (left > (depth - d) * 2 + 4) return;
          for (const m of pos.legalMoves()) {
            if (budget <= 0) break;
            if (depth === 2 && pos.board[m & 0x7f] === want.board[m & 0x7f] && pos.board[(m >> 7) & 0x7f] === want.board[(m >> 7) & 0x7f]) {
              continue;
            }
            budget--;
            pos.makeMove(m);
            path.push(m);
            go(d + 1);
            pos.unmakeMove();
            path.pop();
          }
        };
        go(0);
      }
      if (!cands.length) continue;
      cands.sort((a, b) => a.diff - b.diff || b.run - a.run);
      const best = cands[0];
      const tied = cands.filter((c) => c.diff === best.diff && c.run === best.run);
      if (tied.length === 1 || tied.every((c) => c.owner === best.owner && c.targetPl === best.targetPl)) {
        let x = best.n;
        for (const m of best.path) {
          const had = x.children.find((c) => c.move === m);
          x = had ?? best.owner.addMove(x, m);
          if (!had) {
            add(x, best.owner);
            owners.set(x, best.owner);
          }
        }
        return x;
      }
    }
    return null;
  };
  // Comment-Move Bridge for theory and player groups: scans move chains inside comments of preceding tree tails and `g.root.comment`,
  // replays them legally from matching tree nodes (at the exact parent ply), and attaches `g` if reached exact,
  // within <= 3 OCR squares, or clean OCR subset (with >= 2 legal moves of `g`).
  const commentMoveBridge = (g: Game): { node: GameNode; ocr: boolean } | null => {
    if ((!opts.theoryGroup && !opts.playerGroup) || g.isStandardStart) return null;
    const gMain = g.mainline();
    const want = Position.fromFen(g.root.fen);
    const gIdx = gs.indexOf(g);

    const anchorsByPly = new Map<number, Array<{ n: GameNode; owner: Game }>>();
    for (const item of pool) {
      if (item.owner === g || gone.has(item.owner)) continue;
      if (opts.theoryGroup && !opts.playerGroup && !item.owner.isStandardStart && item.owner !== base) continue;
      const arr = anchorsByPly.get(item.absPly);
      if (arr) arr.push({ n: item.n, owner: item.owner });
      else anchorsByPly.set(item.absPly, [{ n: item.n, owner: item.owner }]);
    }
    if (!anchorsByPly.size) return null;

    const gStartPly = (g.startFullmove - 1) * 2 + (g.root.fen.split(' ')[1] === 'b' ? 1 : 0);
    const rawComments: string[] = [];
    const seenComments = new Set<string>();
    const pushComment = (c: string) => {
      const t = c.trim();
      if (t.length < 6 || seenComments.has(t) || rawComments.length >= 64) return;
      if (!/\d{1,3}\s*(?:\.{1,3}|\u2026|\s+[KQRBNa-hO0])/.test(t)) return;
      seenComments.add(t);
      rawComments.push(t);
    };
    const collectOwnerComments = (owner: Game) => {
      const baseAbs = (owner.startFullmove - 1) * 2 + (owner.root.fen.split(' ')[1] === 'b' ? 1 : 0);
      const near: Array<{ dist: number; text: string }> = [];
      const stack: Array<{ n: GameNode; absPly: number }> = [{ n: owner.root, absPly: baseAbs }];
      while (stack.length) {
        const { n, absPly } = stack.pop()!;
        const inWindow = gStartPly <= 2 || (absPly >= gStartPly - 22 && absPly <= gStartPly + 2);
        if (inWindow || !n.children.length) {
          const dist = Math.abs(gStartPly - absPly);
          if (n.comment.trim()) near.push({ dist, text: n.comment });
          if (n.preComment.trim()) near.push({ dist, text: n.preComment });
        }
        for (const ch of n.children) stack.push({ n: ch, absPly: absPly + 1 });
      }
      near.sort((a, b) => a.dist - b.dist);
      for (const item of near) {
        pushComment(item.text);
        if (rawComments.length >= 64) break;
      }
    };
    if (g.root.comment) pushComment(g.root.comment);
    for (let pi = gIdx - 1; pi >= Math.max(0, gIdx - 5); pi--) {
      const prev = gs[pi];
      if (prev && !gone.has(prev)) collectOwnerComments(prev);
    }
    if (!gone.has(base)) collectOwnerComments(base);
    if (!rawComments.length) return null;

    const verifyGLeads = (fen: string, minMoves: number): boolean => {
      if (minMoves <= 0) return true;
      if (gMain.length < minMoves) return false;
      let p: Position;
      try {
        p = Position.fromFen(fen);
      } catch {
        return false;
      }
      const check = Math.min(Math.max(2, minMoves), gMain.length);
      for (let k = 0; k < check; k++) {
        const mv = p.parseSan(gMain[k].san);
        if (!mv) return false;
        p.makeMove(mv);
      }
      return true;
    };

    let bestHit: { anchor: GameNode; owner: Game; path: number[]; diff: number; ocr: boolean } | null = null;
    for (const raw of rawComments) {
      const norm = normalizeBookText(raw);
      const toks = tokenize([{ text: norm, main: false }], false);
      for (let ti = 0; ti < toks.length; ti++) {
        const t0 = toks[ti];
        if (t0.k !== 'move' || t0.num === null) continue;
        const startPly = (t0.num - 1) * 2 + (t0.black ? 2 : 1);
        const anchors = anchorsByPly.get(startPly - 1);
        if (!anchors?.length) continue;

        for (const { n: anchor, owner } of anchors.slice(-6)) {
          let pos: Position;
          try {
            pos = Position.fromFen(anchor.fen);
          } catch {
            continue;
          }
          const path: number[] = [];
          let curPly = startPly - 1;
          let bDepth = 0;
          let proseRun = 0;
          for (let tj = ti; tj < toks.length && path.length < 22; tj++) {
            const tk = toks[tj];
            if (tk.k === 'open') {
              if (path.length > 0) bDepth++;
              continue;
            }
            if (tk.k === 'close') {
              if (bDepth > 0) bDepth--;
              continue;
            }
            if (bDepth > 0) continue;
            if (tk.k === 'text') {
              if (path.length > 0) {
                const wc = tk.raw.match(/\p{L}{3,}/gu)?.length ?? 0;
                proseRun += wc;
                if (proseRun >= 45) break;
              }
              continue;
            }
            if (tk.k !== 'move') continue;
            proseRun = 0;
            const tkPly = tk.num === null ? curPly + 1 : (tk.num - 1) * 2 + (tk.black ? 2 : 1);
            if (tkPly !== curPly + 1) break;
            const mv = sanIn(pos, tk.san);
            if (!mv) break;
            pos.makeMove(mv);
            path.push(mv);
            curPly = tkPly;

            if (pos.turn !== want.turn) continue;
            const d = boardDiff(pos.board, want.board);
            if (d === 0) {
              if (verifyGLeads(pos.fen(), gMain.length > 0 ? 1 : 0)) {
                bestHit = { anchor, owner, path: [...path], diff: 0, ocr: false };
                break;
              }
            } else {
              const sub = subsetIntBoardDiff(pos.board, want.board);
              const cleanSub = sub.extra === 0 && sub.wrong === 0 && sub.missing >= 1 && sub.missing <= 8;
              if (d <= 3 || cleanSub) {
                const need = gMain.length === 1 && d <= 2 ? 1 : 2;
                if (verifyGLeads(pos.fen(), need) && (!bestHit || d < bestHit.diff)) {
                  bestHit = { anchor, owner, path: [...path], diff: d, ocr: true };
                }
              }
            }
          }
          if (bestHit?.diff === 0) break;
        }
        if (bestHit?.diff === 0) break;
      }
      if (bestHit?.diff === 0) break;
    }

    if (!bestHit) return null;
    let x = bestHit.anchor;
    for (const m of bestHit.path) {
      const had = x.children.find((c) => c.move === m);
      x = had ?? bestHit.owner.addMove(x, m);
      if (!had) {
        add(x, bestHit.owner);
        owners.set(x, bestHit.owner);
      }
    }
    return { node: x, ocr: bestHit.ocr };
  };
  index(base.root, base);
  let joined = 0;
  const left: Game[] = [];
  for (const g of gs) {
    if (g === base) continue;
    // In theory groups, never blindly merge two independent standard-start analyses: index each as its own root.
    if (opts.theoryGroup && g.isStandardStart) {
      index(g.root, g);
      continue;
    }
    const n = find(g);
    if (!n) {
      index(g.root, g);
      left.push(g);
      continue;
    }
    absorb(g, n);
    joined++;
  }
  if (opts.theoryGroup || opts.playerGroup) {
    // Iterative merge pass: resolves chained splits (#26 -> #25 -> #24 -> #23 -> #19) until convergence.
    // Memoize failed fragments per poolVersion / stdPoolVersion so large theory books avoid redundant DFS passes.
    const findFailedAt = new Map<Game, number>();
    const misreadStdFailedAt = new Map<Game, number>();
    const misreadAllFailedAt = new Map<Game, number>();
    const fuzzyStdFailedAt = new Map<Game, number>();
    const fuzzyAllFailedAt = new Map<Game, number>();
    const commentBridgeFailedAt = new Map<Game, number>();
    let fuzzyNonStdRuns = 0;
    for (let progress = true; progress; ) {
      progress = false;
      for (const g of left) {
        if (gone.has(g) || findFailedAt.get(g) === poolVersion) continue;
        const n = find(g);
        if (!n) {
          findFailedAt.set(g, poolVersion);
          continue;
        }
        absorb(g, n);
        joined++;
        progress = true;
      }
      if (progress) continue;
      const hasOtherNonStd = (g: Game) =>
        (!base.isStandardStart && base !== g && !gone.has(base)) ||
        left.some((x) => x !== g && !gone.has(x) && x.root.children.length > 0);
      for (const onlyStd of [true, false]) {
        const mrCache = onlyStd ? misreadStdFailedAt : misreadAllFailedAt;
        const mrVer = onlyStd ? stdPoolVersion : poolVersion;
        for (const g of left) {
          if (gone.has(g) || mrCache.get(g) === mrVer) continue;
          if (!onlyStd && !hasOtherNonStd(g)) {
            mrCache.set(g, mrVer);
            continue;
          }
          const n = misread(g, onlyStd);
          if (!n) {
            mrCache.set(g, mrVer);
            continue;
          }
          absorb(g, n, true);
          joined++;
          progress = true;
          break;
        }
        if (progress) break;
        if (!onlyStd && fuzzyNonStdRuns >= 1) continue;
        const fbCache = onlyStd ? fuzzyStdFailedAt : fuzzyAllFailedAt;
        const fbVer = onlyStd ? stdPoolVersion : poolVersion;
        let ranNonStd = false;
        for (const g of left) {
          if (gone.has(g) || fbCache.get(g) === fbVer) continue;
          if (!onlyStd && !hasOtherNonStd(g)) {
            fbCache.set(g, fbVer);
            continue;
          }
          if (!onlyStd) ranNonStd = true;
          const n = fuzzyBridge(g, onlyStd);
          if (!n) {
            fbCache.set(g, fbVer);
            continue;
          }
          absorb(g, n, true);
          joined++;
          progress = true;
          break;
        }
        if (!onlyStd && ranNonStd) fuzzyNonStdRuns++;
        if (progress) break;
      }
      if (!progress) {
        const cbVer = opts.playerGroup || !base.isStandardStart ? poolVersion : stdPoolVersion;
        for (const g of left) {
          if (gone.has(g) || commentBridgeFailedAt.get(g) === cbVer) continue;
          const hit = commentMoveBridge(g);
          if (!hit) {
            commentBridgeFailedAt.set(g, cbVer);
            continue;
          }
          absorb(g, hit.node, hit.ocr);
          joined++;
          progress = true;
          break;
        }
      }
    }
  } else {
    // (retry remaining ones: their position may have been introduced by a later fragment in the book)
    for (let again = true; again; ) {
      again = false;
      for (const g of left) {
        const n = gone.has(g) ? null : find(g);
        if (!n) continue;
        absorb(g, n);
        joined++;
        again = true;
      }
    }
    for (const g of left) {
      const n = gone.has(g) ? null : misread(g);
      if (!n) continue;
      absorb(g, n, true);
      joined++;
    }
  }
  if ((opts.playerGroup || opts.theoryGroup) && joined > 0) {
    for (const g of gs) if (!gone.has(g)) rescueBuriedMainline(g.root, { playerGame: Boolean(opts.playerGroup) });
  }
  if (opts.clearIntro) for (const g of left) if (!gone.has(g) && g.headers.Black === 'Εισαγωγή' && !g.isStandardStart) g.headers.Black = 'Από διάγραμμα';
  return joined;
}

/**
 * Chapters with a "Variation Index" (`variationIndexFrame`): one tree per chapter, like the digital book, instead of ~18 fragments
 * (every diagram that failed to link to the line started a new one). In book order, each chapter fragment attaches to the tree
 * where its position already exists, or up to 3 plies prior (missing OCR moves are filled in); unmatched fragments stay separate.
 * Section labels ("B21)") are prepended before their move.
 */
function joinChapters(games: Game[]): number {
  const groups = new Map<string, Game[]>();
  for (const g of games) {
    const m = /^(\d{1,3})(?:\.\d+)?$/.exec(g.headers.Round ?? '');
    if (!m || g.headers.Exercise !== undefined || !g.headers.White?.startsWith(`${m[1]}. `)) continue;
    groups.set(m[1], [...(groups.get(m[1]) ?? []), g]);
  }
  const gone = new Set<Game>();
  const joinedIn = new Map<string, Game[]>();
  for (const [no, gs] of groups) if (joinGroup(gs, gone, { clearIntro: false, theoryGroup: true })) joinedIn.set(no, gs);
  const kept = games.filter((g) => !gone.has(g));
  games.splice(0, games.length, ...kept);
  // index-only branches not continued by theory (no comment, no fragment attached): usually a piece symbol
  // lost in the index's large print, e.g. "1.d4 f6" instead of "1.d4 ♘f6", producing a wrong move
  let pruned = 0;
  const prune = (n: GameNode) => {
    for (const c of [...n.children]) {
      prune(c);
      if (indexNodes.has(c) && !c.children.length && !c.comment && !c.preComment) {
        n.children.splice(n.children.indexOf(c), 1);
        pruned++;
      }
    }
  };
  for (const g of games) prune(g.root);
  // the chapter's main tree is the largest remaining one (not necessarily from the starting position: if the move order
  // was lost, it may have held only index branches that got pruned); now-empty fragments are dropped
  const size = (n: GameNode): number => n.children.reduce((k, c) => k + 1 + size(c), 0);
  const empty = new Set<Game>();
  for (const [no, gs] of joinedIn) {
    const live = gs.filter((g) => !gone.has(g));
    for (const g of live) if (!g.root.children.length && !g.root.comment.trim()) empty.add(g);
    const big = live.filter((g) => !empty.has(g)).sort((a, b) => size(b.root) - size(a.root))[0];
    if (big?.root.children.length) Object.assign(big.headers, { Round: no, Black: 'Όλο το κεφάλαιο' });
  }
  if (empty.size) games.splice(0, games.length, ...games.filter((g) => !empty.has(g)));
  for (const g of games) {
    const walk = (n: GameNode) => {
      for (const c of n.children) {
        const l = nodeLabel.get(c);
        if (l) c.preComment = c.preComment ? `${l}) ${c.preComment}` : `${l})`;
        walk(c);
      }
    };
    walk(g.root);
  }
  return pruned;
}

/**
 * Can position `to` come later in the same game than position `from` (pieces only, not the side to move)? Not when
 * a side has more pawns, more pieces of a kind than promotions would give, or a pawn further back than it
 * was: pawns do not move back, so in each rank the pawns up to there do not multiply.
 */
export function canFollow(from: string, to: string): boolean {
  const read = (pl: string) => {
    const n = new Map<string, number>();
    const ranks: Record<'w' | 'b', number[]> = { w: [], b: [] };
    pl.split('/').forEach((row, ri) => {
      for (const c of row) {
        if (/\d/.test(c)) continue;
        n.set(c, (n.get(c) ?? 0) + 1);
        if (c === 'P') ranks.w.push(8 - ri);
        else if (c === 'p') ranks.b.push(8 - ri);
      }
    });
    return { n, ranks };
  };
  const a = read(from);
  const b = read(to);
  for (const side of ['w', 'b'] as const) {
    const k = (c: string) => (side === 'w' ? c.toUpperCase() : c);
    const pawnsA = a.n.get(k('p')) ?? 0;
    const pawnsB = b.n.get(k('p')) ?? 0;
    if (pawnsB > pawnsA) return false;
    let extra = 0;
    for (const t of 'qrbn') extra += Math.max(0, (b.n.get(k(t)) ?? 0) - (a.n.get(k(t)) ?? 0));
    if (extra > pawnsA - pawnsB) return false;
    for (let r = 2; r <= 7; r++) {
      const behind = (xs: number[]) => xs.filter((x) => (side === 'w' ? x <= r : x >= 9 - r)).length;
      if (behind(b.ranks[side]) > behind(a.ranks[side])) return false;
    }
  }
  return true;
}

/**
 * Fuzzy version of `canFollow` used strictly inside `startPart` for active, unfinished named player games:
 * tolerates up to `maxOcrErr` (default 2) OCR piece/pawn recognition errors in a mid-game diagram while
 * still rejecting unrelated stage jumps (e.g. an opening diagram after an endgame).
 */
function canFollowFuzzy(from: string, to: string, maxOcrErr = 2): boolean {
  if (canFollow(from, to)) return true;
  const read = (pl: string) => {
    const n = new Map<string, number>();
    const ranks: Record<'w' | 'b', number[]> = { w: [], b: [] };
    let total = 0;
    pl.split('/').forEach((row, ri) => {
      for (const c of row) {
        if (/\d/.test(c)) continue;
        total++;
        n.set(c, (n.get(c) ?? 0) + 1);
        if (c === 'P') ranks.w.push(8 - ri);
        else if (c === 'p') ranks.b.push(8 - ri);
      }
    });
    return { n, ranks, total };
  };
  const a = read(from);
  const b = read(to);
  if (b.total > a.total + maxOcrErr) return false;
  let totalErr = 0;
  for (const side of ['w', 'b'] as const) {
    const k = (c: string) => (side === 'w' ? c.toUpperCase() : c);
    const pawnsA = a.n.get(k('p')) ?? 0;
    const pawnsB = b.n.get(k('p')) ?? 0;
    const pawnOver = Math.max(0, pawnsB - pawnsA);
    let extra = 0;
    for (const t of 'qrbn') extra += Math.max(0, (b.n.get(k(t)) ?? 0) - (a.n.get(k(t)) ?? 0));
    const promoOver = Math.max(0, extra - Math.max(0, pawnsA - pawnsB));
    let maxRankOver = 0;
    for (let r = 2; r <= 7; r++) {
      const behind = (xs: number[]) => xs.filter((x) => (side === 'w' ? x <= r : x >= 9 - r)).length;
      const diffR = behind(b.ranks[side]) - behind(a.ranks[side]);
      if (diffR > maxRankOver) maxRankOver = diffR;
    }
    totalErr += Math.max(pawnOver, maxRankOver) + promoOver;
  }
  return totalErr <= maxOcrErr;
}

/** Extract a clean PGN result ("1-0" | "0-1" | "1/2-1/2") from a header or comment string. */
function extractResultToken(headerRes: string | undefined, comment: string): string | null {
  const h = (headerRes ?? '').trim();
  if (h === '1-0' || h === '0-1' || h === '1/2-1/2') return h;
  const m = /(?:^|[\s.;!?])(1[-\u2013]0|0[-\u2013]1|½[-\u2013]½|1\/2[-\u2013]1\/2)(?![\d,])/.exec(comment);
  if (m) return m[1].replace(/\u2013/g, '-').replace('½-½', '1/2-1/2');
  const res = /\b(white|black)\s+(?:resigned|resigns|gave up)\b/i.exec(comment);
  if (res) return res[1].toLowerCase() === 'black' ? '1-0' : '0-1';
  if (/\b(?:draw agreed|agreed (?:to )?a draw)\b/i.test(comment)) return '1/2-1/2';
  return null;
}

const DETOUR_CITED_GAME_RE =
  /\b(\p{Lu}[\p{L}'.-]*(?:\s+(?:van|von|de|der|den|la|le|\p{Lu}[\p{L}'.-]*)){0,3})\s*[-\u2013\u2014]\s*(\p{Lu}[\p{L}'.-]*(?:\s+(?:van|von|de|der|den|la|le|\p{Lu}[\p{L}'.-]*)){0,3})(?:,\s*|\s+)(\p{Lu}[^,()]{1,40}?)\s*\b((?:1[5-9]|20)\d\d)\b/u;

/** Collect all comment text across a game tree (for cited-game header extraction). */
function allGameComments(g: Game): string {
  const parts: string[] = [];
  const walk = (n: GameNode) => {
    if (n.preComment.trim()) parts.push(n.preComment.trim());
    if (n.comment.trim()) parts.push(n.comment.trim());
    for (const c of n.children) walk(c);
  };
  walk(g.root);
  return parts.join(' ');
}

/** Scanned game with player headers split into fragments (`startPart`): reattaches any that link into the original game's tree. */
function joinGameParts(
  games: Game[],
  gameGroup: WeakMap<Game, Builder>,
  gamePages?: WeakMap<Game, { startPage: number; endPage: number }>,
): void {
  const groups = new Map<Builder, Game[]>();
  for (const g of games) {
    if (g.headers.Exercise !== undefined) continue;
    const origin = gameGroup.get(g);
    if (!origin) continue;
    groups.set(origin, [...(groups.get(origin) ?? []), g]);
  }
  const gone = new Set<Game>();
  for (const [originB, gs] of groups) {
    if (gs.length >= 2) {
      // 0-ply Part 2 guard: absorb any empty fragment's Result and comment onto origin and delete the empty duplicate
      const origGame = gs.find((g) => g === originB.game) ?? gs[0];
      for (const g of gs) {
        if (g === origGame || g.root.children.length > 0) continue;
        const foundRes = extractResultToken(g.headers.Result, g.root.comment);
        if (foundRes && origGame.headers.Result === '*') origGame.headers.Result = foundRes;
        const c = g.root.comment.trim();
        if (c) {
          let tip = origGame.root;
          while (tip.children[0]) tip = tip.children[0];
          if (!tip.comment.includes(c)) tip.comment = tip.comment ? `${tip.comment} ${c}` : c;
        }
        gone.add(g);
      }
      const liveGs = gs.filter((g) => !gone.has(g));
      if (liveGs.length >= 2) joinGroup(liveGs, gone, { keepResult: true, playerGroup: true });
      // Absorb any leftover 1-ply custom-FEN diagram stub (e.g. a trailing sideline diagram with 1 reply)
      // whose position matches a node in the primary player game (exact, <= 3 OCR squares, or clean OCR subset).
      const postJoinSurviving = gs.filter((g) => !gone.has(g));
      const primaryG = postJoinSurviving.find((g) => g === originB.game) ?? postJoinSurviving[0];
      if (primaryG && postJoinSurviving.length >= 2) {
        for (const frag of postJoinSurviving) {
          if (frag === primaryG || frag.isStandardStart) continue;
          const fMain = frag.mainline();
          if (fMain.length !== 1 || frag.root.children.length !== 1) continue;
          const targetPl = frag.startFen.split(' ')[0];
          const fSide = frag.startFen.split(' ')[1];
          let bestNode: GameNode | null = null;
          let bestScore = Infinity;
          const walkOrig = (n: GameNode) => {
            if (n.fen.split(' ')[1] === fSide) {
              const nPl = n.fen.split(' ')[0];
              if (nPl === targetPl) {
                bestNode = n;
                bestScore = 0;
              } else {
                const apart = squaresApart(nPl, targetPl);
                if (apart <= 3 && apart < bestScore) {
                  bestScore = apart;
                  bestNode = n;
                } else {
                  const sub = subsetBoardDiff(nPl, targetPl);
                  if (sub.extra === 0 && sub.wrong === 0 && sub.missing >= 1 && sub.missing <= 8 && sub.missing + 0.5 < bestScore) {
                    bestScore = sub.missing + 0.5;
                    bestNode = n;
                  }
                }
              }
            }
            for (const ch of n.children) {
              if (bestScore === 0) return;
              walkOrig(ch);
            }
          };
          walkOrig(primaryG.root);
          let anchor: GameNode | null = bestNode;
          const isFinishedLong = primaryG.headers.Result !== '*' && primaryG.plyCount() >= 30;
          const isEarlierSidelineStub = primaryG.plyCount() >= 24 && frag.startFullmove < Math.ceil(primaryG.plyCount() / 2) - 2;
          if (!anchor && (isFinishedLong || isEarlierSidelineStub) && gamePages) {
            const pSpan = gamePages.get(primaryG);
            const fSpan = gamePages.get(frag);
            if (pSpan && fSpan && pSpan.startPage <= fSpan.startPage && fSpan.endPage <= pSpan.endPage) {
              const pMain = [primaryG.root, ...primaryG.mainline()];
              const targetIdx = Math.min(pMain.length - 1, Math.max(0, (frag.startFullmove - 1) * 2));
              anchor = pMain[targetIdx] ?? primaryG.root;
            }
          }
          if (!anchor) continue;
          const foundRes = extractResultToken(frag.headers.Result, `${frag.root.comment} ${fMain[0].comment}`);
          if (foundRes && primaryG.headers.Result === '*') primaryG.headers.Result = foundRes;
          let attachedNode: GameNode = anchor;
          if (bestNode) {
            try {
              const mv = Position.fromFen(anchor.fen).parseSan(fMain[0].san);
              if (mv) {
                const existing = anchor.children.find((c) => c.move === mv);
                attachedNode = existing ?? primaryG.addMove(anchor, mv);
                if (fMain[0].nags.length && !attachedNode.nags.length) attachedNode.nags = [...fMain[0].nags];
              }
            } catch {
              // keep anchor for comment
            }
          }
          const rc = frag.root.comment.trim();
          if (rc && !anchor.comment.includes(rc)) anchor.comment = anchor.comment.trim() ? `${anchor.comment.trim()} ${rc}` : rc;
          const mc = fMain[0].comment.trim();
          if (mc && !attachedNode.comment.includes(mc)) attachedNode.comment = attachedNode.comment.trim() ? `${attachedNode.comment.trim()} ${mc}` : mc;
          gone.add(frag);
        }
      }
      const surviving = gs.filter((g) => !gone.has(g));
      const removed = gs.filter((g) => gone.has(g));
      if (gamePages && surviving.length && removed.length) {
        const anchor = surviving[0];
        const aSpan = gamePages.get(anchor);
        if (aSpan) {
          for (const r of removed) {
            const rSpan = gamePages.get(r);
            if (rSpan) {
              aSpan.startPage = Math.min(aSpan.startPage, rSpan.startPage);
              aSpan.endPage = Math.max(aSpan.endPage, rSpan.endPage);
            }
          }
        }
      }
      // Internal detour inside a finished named game: if a fragment stayed unmerged inside the page span of a finished
      // origin and its comments explicitly cite another game ("Name - Name, City YYYY"), assign the real cited headers.
      const finishedOrigin = surviving.find((g) => g === originB.game && g.headers.Result !== '*') ?? (surviving[0]?.headers.Result !== '*' ? surviving[0] : null);
      const oSpan = finishedOrigin && gamePages ? gamePages.get(finishedOrigin) : undefined;
      if (finishedOrigin && oSpan) {
        const ow = (finishedOrigin.headers.White ?? '').toLowerCase();
        const ob = (finishedOrigin.headers.Black ?? '').toLowerCase();
        for (const g of surviving) {
          if (g === finishedOrigin) continue;
          const gSpan = gamePages?.get(g);
          if (!gSpan || oSpan.startPage > gSpan.startPage || gSpan.endPage > oSpan.endPage) continue;
          const textAll = allGameComments(g);
          const cm = DETOUR_CITED_GAME_RE.exec(textAll);
          if (!cm) continue;
          const w = cleanExercisePlayerFragment(cm[1]);
          const b = cleanExercisePlayerFragment(cm[2]);
          const site = cm[3].replace(/[,;:.]+$/, '').trim();
          const year = cm[4];
          if (!w || !b || NON_NAME_HEAD_RE.test(w) || NON_NAME_HEAD_RE.test(b)) continue;
          const nw = pgnName(w);
          const nb = pgnName(b);
          if (nw.toLowerCase() === ow && nb.toLowerCase() === ob) continue;
          g.headers.White = nw;
          g.headers.Black = nb;
          if (site && !BAD_SITE_HEAD_RE.test(site)) g.headers.Site = site;
          g.headers.Date = `${year}.??.??`;
        }
      }
    }
  }
  if (gone.size) games.splice(0, games.length, ...games.filter((g) => !gone.has(g)));
}

/** Merge non-player theory chapter/section fragments and multi-diagram custom-FEN studies when chess-verified. */
function joinTheorySubsections(games: Game[], gameGroup: WeakMap<Game, Builder>): void {
  const THEORY_SKIP_GAMES_RE = /\b(?:Complete Games|Illustrative Games|Model Games|Annotated Games)$/i;
  const THEORY_GROUP_WHITE_RE = /^(?:Part\s+[IVXLC\d]+\b|.*\b(?:Quick Repertoire|Step by Step|Theory Summary|Main Lines)$)/i;
  const GENERIC_CHAPTER_BLACK_RE =
    /^(?:|\?|εισαγωγή|όλο το κεφάλαιο|από διάγραμμα|introduction|overview|opening|theory|summary|conclusion|main\s+lines?|gambit|variation|defence|defense|attack|system|notes?)$/i;
  const groups = new Map<string, { gs: Game[]; explicitPart: boolean; studyGroup: boolean }>();
  for (const g of games) {
    if (g.headers.Exercise !== undefined || g.headers.BookKind === 'exercise' || g.headers.BookKind === 'text' || gameGroup.has(g)) continue;
    const w = (g.headers.White ?? '').trim();
    const b = (g.headers.Black ?? '').trim();
    if (!w || THEORY_SKIP_GAMES_RE.test(w)) continue;
    const explicitPart = THEORY_GROUP_WHITE_RE.test(w);
    const genericB = !explicitPart && (GENERIC_CHAPTER_BLACK_RE.test(b) || isMoveChainHeading(b) || /^\d{1,3}\.?$/.test(b));
    const key = explicitPart ? `P\0${w}` : genericB ? `C\0${w}` : `S\0${w}\0${b}`;
    const bucket = groups.get(key);
    if (bucket) bucket.gs.push(g);
    else groups.set(key, { gs: [g], explicitPart, studyGroup: !explicitPart && !genericB });
  }
  const gone = new Set<Game>();
  for (const [, { gs, explicitPart, studyGroup }] of groups) {
    if (gs.length < 2) continue;
    const stdGames = gs.filter((g) => g.isStandardStart && g.root.children.length > 0);
    const customGames = gs.filter((g) => !g.isStandardStart);
    const isMultiDiagramStudy = studyGroup && !stdGames.length && customGames.length >= 2;
    if (!explicitPart && !isMultiDiagramStudy) {
      if (!stdGames.length || !customGames.length) continue;
      // Only run universal chapter joining on titled chapters/sections (skip bare number-only headers like "1." with empty Black)
      const w0 = (stdGames[0].headers.White ?? '').trim();
      const b0 = (stdGames[0].headers.Black ?? '').trim();
      if (!/\p{L}{2,}/u.test(w0) && !/\p{L}{2,}/u.test(b0)) continue;
    }
    if (isMultiDiagramStudy) {
      // Multi-diagram custom-FEN endgame study with identical non-generic (White, Black):
      // merge strictly chess-verified consecutive diagrams without absorbing unrelated 0-ply positions.
      const w0 = (customGames[0].headers.White ?? '').trim();
      const b0 = (customGames[0].headers.Black ?? '').trim();
      if (!/\p{L}{2,}/u.test(b0) || (!/\p{L}{2,}/u.test(w0) && !/\d/.test(w0))) continue;
      const liveStudy = gs.filter((g) => !gone.has(g));
      if (liveStudy.length >= 2) joinGroup(liveStudy, gone, { clearIntro: false, playerGroup: true });
      continue;
    }
    // Absorb leading 0-ply intro fragments (e.g. tabia diagram + comment) into the section's main game.
    const stdIdx = gs.findIndex((g) => g.isStandardStart && g.root.children.length > 0);
    const targetIdx = stdIdx >= 0 ? stdIdx : gs.findIndex((g) => g.root.children.length > 0);
    if (targetIdx > 0) {
      const mainG = gs[targetIdx];
      const introParts: string[] = [];
      for (let i = 0; i < targetIdx; i++) {
        const introG = gs[i];
        if (introG.root.children.length > 0) continue;
        const c = introG.root.comment.trim();
        if (c && !mainG.root.comment.includes(c) && !introParts.includes(c)) introParts.push(c);
        gone.add(introG);
      }
      if (introParts.length) {
        const existing = mainG.root.comment.trim();
        mainG.root.comment = existing ? `${introParts.join(' ')} ${existing}` : introParts.join(' ');
      }
    }
    const liveGs = gs.filter((g) => !gone.has(g));
    if (liveGs.length >= 2) joinGroup(liveGs, gone, { clearIntro: false, theoryGroup: true });
    // Absorb remaining 0-ply and untitled 1-ply (FEN@1, non-mate) custom-FEN stubs inside standard-start theory chapters
    // into their matching node (or root) of the primary theory tree so no orphan 0-1 move stubs survive.
    const postLive = gs.filter((g) => !gone.has(g));
    const hostTheory =
      postLive.find((g) => g.isStandardStart && g.root.children.length > 0) ??
      postLive.find((g) => g.root.children.length > 0);
    if (hostTheory && postLive.length >= 2) {
      const findBestNodeForPlacement = (root: GameNode, targetPl: string): GameNode | null => {
        let bestNode: GameNode | null = null;
        let bestScore = Infinity;
        const walk = (n: GameNode) => {
          const nPl = n.fen.split(' ')[0];
          if (nPl === targetPl) {
            bestNode = n;
            bestScore = 0;
            return;
          }
          const apart = squaresApart(nPl, targetPl);
          if (apart <= 3 && apart < bestScore) {
            bestScore = apart;
            bestNode = n;
          } else {
            const sub = subsetBoardDiff(nPl, targetPl);
            if (sub.extra === 0 && sub.wrong === 0 && sub.missing >= 1 && sub.missing <= 8 && sub.missing + 0.5 < bestScore) {
              bestScore = sub.missing + 0.5;
              bestNode = n;
            }
          }
          for (const ch of n.children) {
            if (bestScore === 0) return;
            walk(ch);
          }
        };
        walk(root);
        return bestNode;
      };
      for (const frag of postLive) {
        if (frag === hostTheory || frag.isStandardStart) continue;
        const fragMain = frag.mainline();
        const isZeroPly = hostTheory.isStandardStart && frag.root.children.length === 0;
        const isOnePlyFen1Stub =
          hostTheory.isStandardStart &&
          frag.startFullmove === 1 &&
          fragMain.length === 1 &&
          frag.root.children.length === 1 &&
          !fragMain[0].san.endsWith('#') &&
          !gameGroup.has(frag);
        if (!isZeroPly && !isOnePlyFen1Stub) continue;
        const parts: string[] = [];
        const rc = frag.root.comment.trim();
        if (rc) parts.push(rc);
        if (isOnePlyFen1Stub) {
          const mc = fragMain[0].comment.trim();
          if (mc && !parts.includes(mc)) parts.push(mc);
        }
        const combined = parts.join(' ').trim();
        if (combined) {
          const matched = findBestNodeForPlacement(hostTheory.root, frag.startFen.split(' ')[0]) ?? hostTheory.root;
          if (!matched.comment.includes(combined)) {
            matched.comment = matched.comment.trim() ? `${matched.comment.trim()} ${combined}` : combined;
          }
        }
        gone.add(frag);
      }
    }
    // Ensure a standard-start theoryMain tree never lands after custom-FEN fragments opened under the same Part subsection
    const surviving = gs.filter((g) => !gone.has(g));
    if (explicitPart && surviving.length >= 2) {
      const idxs = surviving.map((g) => games.indexOf(g)).filter((idx) => idx >= 0);
      if (idxs.length === surviving.length) {
        const roundSub = (g: Game): number => {
          const m = /^\d+\.(\d+)$/.exec((g.headers.Round ?? '').trim());
          return m ? Number(m[1]) : Number.MAX_SAFE_INTEGER;
        };
        const ordered = [...surviving].sort((a, b) => {
          if (a.isStandardStart !== b.isStandardStart) return a.isStandardStart ? -1 : 1;
          return roundSub(a) - roundSub(b);
        });
        const sortedIdxs = [...idxs].sort((a, b) => a - b);
        for (let k = 0; k < sortedIdxs.length; k++) games[sortedIdxs[k]] = ordered[k];
      }
    }
  }
  if (gone.size) games.splice(0, games.length, ...games.filter((g) => !gone.has(g)));
}

/** True when a heading string is actually a chess move chain or ECO table row (e.g. "2 Be6 h6 Qxf6", "4 Bc418 0-019", "18 fxe5") rather than a section title. */
function isMoveChainHeading(raw: string): boolean {
  const hasFootnoteGlitch =
    /[¹²³⁴⁵⁶⁷⁸⁹⁰]/.test(raw) ||
    /\b(?:O-O(?:-O)?|0-0(?:-0)?|[KQRBN]?[a-h]?[1-8]?x?[a-h][1-8])[+#!?]*\d{1,3}\b/.test(raw);
  const cleaned = raw
    .replace(/[¹²³⁴⁵⁶⁷⁸⁹⁰]+/g, ' ')
    .replace(/\b((?:O-O(?:-O)?|0-0(?:-0)?|[KQRBN]?[a-h]?[1-8]?x?[a-h][1-8])[+#!?]*)\d{1,3}\b/g, '$1 ');
  const s = normalizeBookText(cleaned).replace(/\s+/g, ' ').trim();
  if (!s) return false;
  if (/^(?:[a-z]\d?\)|\d+\.\d+\s)/i.test(s)) return false;
  // Single-move or tiny dotless ECO table row starting with move number >= 2 ("18 fxe5", "23 ... fxe5", "12 Bd6 b5")
  if (/^(?:[2-9]|\d{2,3})\s+(?:\.{2,3}\s+)?(?:O-O(?:-O)?|0-0(?:-0)?|[KQRBN]?[a-h]?[1-8]?x?[a-h][1-8])[+#!?]*(?:\s+(?:O-O(?:-O)?|0-0(?:-0)?|[KQRBN]?[a-h]?[1-8]?x?[a-h][1-8])[+#!?]*){0,2}$/.test(s)) {
    return true;
  }
  const toks = tokenize([{ text: s, main: false }], true);
  let mvCount = 0;
  let proseWords = 0;
  for (const t of toks) {
    if (t.k === 'move') mvCount++;
    else if (t.k === 'text') {
      const ws = t.raw.match(/\p{L}{4,}/gu);
      if (ws) proseWords += ws.length;
    }
  }
  return mvCount >= (hasFootnoteGlitch ? 2 : 3) && proseWords <= 1;
}

// ---------------------------------------------------------------------------
// Chapter Endnotes Linker (Offline 0-token monotonic ply + board-verified linking)

interface EndnoteEntry {
  noteNum: number;
  page: number;
  text: string;
}

interface EndnoteBlock {
  endPi: number;
  notes: EndnoteEntry[];
}

const ENDNOTE_HEAD_RE =
  /^(?:notes?|endnotes?|footnotes?|notes?\s+to\s+chapter\s+\w+|chapter\s+\w+\s+notes?|anmerkungen|remarques|notas|σημειώσεις|примечания)\s*:?$/i;

const ENDNOTE_PROSE_LEAD_RE =
  /^(?:[A-Z][a-z]{2,}\b|(?:If|In|Or|On|As|At|By|To|An|It|We|He|No|So|A)\s+[a-z]|\([A-Za-z])/;

function parseEndnoteLine(raw: string, underHeading: boolean): { noteNum: number; body: string; strong: boolean; hasMove: boolean } | null {
  const s = raw.replace(/\s+/g, ' ').trim();
  if (!s || s.length < 4) return null;
  const m = /^(\d{1,3})(?:([).])\s+|\s+)(.+)$/.exec(s);
  if (!m) return null;
  const noteNum = Number(m[1]);
  if (noteNum < 1 || noteNum > 400) return null;
  const punct = m[2] ?? '';
  const body = m[3].trim();
  if (!body || body.length < 2) return null;
  if (PLAYERS_RE.test(body) || /^game\s+\d{1,3}\b/i.test(s)) return null;

  const normBody = normalizeBookText(body);
  const startsWithMoveNum = /^\d{1,3}\s*(?:\.{1,3}|…)\s*\S/.test(normBody);
  const hasDottedMove = /\b\d{1,3}\s*(?:\.{1,3}|…)\s*(?:[KQRBNW\uE100-\uF8FFa-h]|O-O|0-0)/.test(normBody);
  const isTocLike = !hasDottedMove && /\s+(?:page\s+)?\d{1,3}$/i.test(body) && body.length < 75;
  if (isTocLike) return null;

  const startsWithSan = new RegExp(String.raw`^${SAN_SRC}(?:$|\s|[,;:.!?+#)])`).test(normBody);
  const startsWithProse = !startsWithSan && !/^Castles\b/i.test(body) && ENDNOTE_PROSE_LEAD_RE.test(body);

  // Strong endnote: "76 10...b5!?", "76. 10...b5", "80 Curiously, ..." (without dot), or anything under a Notes heading
  const strong = startsWithMoveNum || (!punct && startsWithProse) || (underHeading && (hasDottedMove || startsWithProse));
  if (!strong && !underHeading) return null;
  return { noteNum, body, strong, hasMove: hasDottedMove || startsWithMoveNum };
}

const TOC_DOT_LEADER_RE =
  /(?:(?:\.\s*){4,}|(?:\u2026\s*){2,}|\u2026\s*\.\s*\.|\.\s*\.\s*\u2026)\s*\d{1,4}(?!\s*[.\u2026]\s*[KQRBNa-hO0])(?:\s|$|[;,)])/;

function isEndnoteContinuation(prevText: string, line: string): boolean {
  const s = line.trim();
  if (!s) return false;
  const openParens = (prevText.match(/\(/g)?.length ?? 0) - (prevText.match(/\)/g)?.length ?? 0);
  const openBrackets = (prevText.match(/\[/g)?.length ?? 0) - (prevText.match(/\]/g)?.length ?? 0);
  if (openParens > 0 || openBrackets > 0) return true;
  if (/^(?:\p{Ll}|[)\];,]|\.{3}|\u2026)/u.test(s)) return true;
  const nextMv = /^(\d{1,3})\s*(?:\.{1,3}|\u2026)\s*\S/.exec(normalizeBookText(s));
  if (nextMv) {
    const prevMv = /(\d{1,3})\s*(?:\.{1,3}|\u2026)\s*\S/.exec(normalizeBookText(prevText));
    const n2 = Number(nextMv[1]);
    const n1 = prevMv ? Number(prevMv[1]) : 0;
    if (n1 > 0 && n2 > n1 && n2 <= n1 + 20) return true;
  }
  return false;
}

const GLUED_ENDNOTE_BEFORE_SKIP_RE =
  /\b(?:game|chapter|section|part|line|move|note|page|diagram|example|round|table|figure|no\.?|#)\s*$/i;

/**
 * Split glued consecutive endnotes inside a single paragraph (e.g. note 4 containing "... 14.0-0-0 a5% 5 The immediate 6.exd6 ..."),
 * strictly outside parentheses/brackets and never splitting dotted move numbers ("5.") or prose references ("Game 5").
 */
function splitGluedEndnotes(notes: EndnoteEntry[]): EndnoteEntry[] {
  const out: EndnoteEntry[] = [];
  const sanHeadRe = new RegExp(String.raw`^${SAN_SRC}(?:$|\s|[,;:.!?+#)])`);

  for (let idx = 0; idx < notes.length; idx++) {
    let cur: EndnoteEntry = { ...notes[idx] };
    const nextExistingNum = idx + 1 < notes.length ? notes[idx + 1].noteNum : Infinity;

    // Loop in case 2+ consecutive notes (N, N+1, N+2) were glued into one paragraph
    for (let guard = 0; guard < 6; guard++) {
      const targetNum = cur.noteNum + 1;
      if (targetNum >= nextExistingNum) break;
      const targetStr = String(targetNum);
      let splitPos = -1;
      let bodyStart = -1;
      let depth = 0;

      for (let i = 0; i < cur.text.length; i++) {
        const ch = cur.text[i];
        if (ch === '(' || ch === '[') {
          depth++;
          continue;
        }
        if (ch === ')' || ch === ']') {
          depth = Math.max(0, depth - 1);
          continue;
        }
        if (depth !== 0 || i < 8) continue;
        if (!cur.text.startsWith(targetStr, i)) continue;
        const before = cur.text[i - 1];
        if (!/[\s%;.,!?)\]]/.test(before)) continue;
        const afterIdx = i + targetStr.length;
        const afterCh = cur.text[afterIdx] ?? '';
        // Must be followed by whitespace (never a dotted move number "5.", score "5-3", date "5/6", or another digit)
        if (!/\s/.test(afterCh)) continue;
        const prevSlice = cur.text.slice(Math.max(0, i - 24), i);
        if (GLUED_ENDNOTE_BEFORE_SKIP_RE.test(prevSlice)) continue;

        let j = afterIdx;
        while (j < cur.text.length && /\s/.test(cur.text[j])) j++;
        const rest = cur.text.slice(j);
        if (rest.length < 4) continue;
        const normRest = normalizeBookText(rest);
        const startsMoveNum = /^\d{1,3}\s*(?:\.{1,3}|\u2026)\s*(?:[KQRBNW\uE100-\uF8FFa-h]|O-O|0-0)/.test(normRest);
        const startsProse = !sanHeadRe.test(normRest) && !/^Castles\b/i.test(rest) && ENDNOTE_PROSE_LEAD_RE.test(rest);
        if (startsMoveNum || startsProse) {
          splitPos = i;
          bodyStart = j;
          break;
        }
      }

      if (splitPos < 0) break;
      const leftText = cur.text.slice(0, splitPos).trim();
      const rightText = cur.text.slice(bodyStart).trim();
      if (!leftText || !rightText) break;
      out.push({ noteNum: cur.noteNum, page: cur.page, text: leftText });
      cur = { noteNum: targetNum, page: cur.page, text: rightText };
    }

    out.push(cur);
  }
  return out;
}

/**
 * Pre-scan book paragraphs for end-of-chapter numbered endnote blocks (`>= 4` monotonically increasing notes,
 * e.g. `76 10...b5!?`, `77 11...b5`, ..., `86 ...`, with or without a `Notes` heading).
 */
function detectEndnoteBlocks(paragraphs: BookParagraph[], consumed: Set<number>): Map<number, EndnoteBlock> {
  const blocks = new Map<number, EndnoteBlock>();
  const n = paragraphs.length;

  for (let i = 0; i < n; ) {
    if (consumed.has(i)) {
      i++;
      continue;
    }
    const p0 = paragraphs[i];
    if (p0.diagram) {
      i++;
      continue;
    }
    const t0 = p0.text.replace(/\s+/g, ' ').trim();
    const isNotesHead = p0.heading && ENDNOTE_HEAD_RE.test(t0);
    const scanStart = isNotesHead ? i + 1 : i;
    if (!isNotesHead && p0.heading) {
      i++;
      continue;
    }
    if (!isNotesHead) {
      const firstLine = p0.text.split(/\r?\n/)[0] ?? '';
      if (!parseEndnoteLine(firstLine, false)) {
        i++;
        continue;
      }
    }

    const notes: EndnoteEntry[] = [];
    let strongCount = 0;
    let moveNoteCount = 0;
    let prevNum = 0;
    let lastNotePi = scanStart - 1;
    let pendingCont: Array<{ pi: number; text: string }> = [];

    for (let k = scanStart; k < n; k++) {
      if (consumed.has(k)) break;
      const pk = paragraphs[k];
      if (pk.diagram) break;
      const tk = pk.text.replace(/\s+/g, ' ').trim();
      if (!tk) continue;
      if (pk.heading) {
        if (ENDNOTE_HEAD_RE.test(tk)) continue;
        break;
      }
      if (chapterOf(tk) !== null || PART_RE.test(tk) || TOC_RE.test(tk) || TOC_DOT_LEADER_RE.test(tk) || /^game\s+\d{1,3}\b/i.test(tk)) break;

      const lines = pk.text
        .split(/\r?\n+/)
        .map((l) => l.trim())
        .filter(Boolean);

      let foundInPara = false;
      let joinedCont = false;
      for (const line of lines) {
        const parsed = parseEndnoteLine(line, isNotesHead);
        const mono = parsed && parsed.noteNum > prevNum && (prevNum === 0 || parsed.noteNum <= prevNum + 8);
        if (parsed && mono) {
          if (pendingCont.length && notes.length) {
            notes[notes.length - 1].text += ' ' + pendingCont.map((c) => c.text).join(' ');
            pendingCont = [];
          }
          notes.push({ noteNum: parsed.noteNum, page: pk.page, text: parsed.body });
          if (parsed.strong) strongCount++;
          if (parsed.hasMove) moveNoteCount++;
          prevNum = parsed.noteNum;
          lastNotePi = k;
          foundInPara = true;
        } else if (foundInPara && notes.length) {
          notes[notes.length - 1].text += ' ' + line;
          lastNotePi = k;
        } else if (notes.length && isEndnoteContinuation(notes[notes.length - 1].text, line)) {
          if (pendingCont.length) {
            notes[notes.length - 1].text += ' ' + pendingCont.map((c) => c.text).join(' ');
            pendingCont = [];
          }
          notes[notes.length - 1].text += ' ' + line;
          lastNotePi = k;
          joinedCont = true;
        } else if (notes.length) {
          pendingCont.push({ pi: k, text: line });
        }
      }

      if (!foundInPara && !joinedCont) {
        if (!notes.length) break;
        if (pendingCont.length > 2) break;
      }
    }

    const finalNotes = splitGluedEndnotes(notes);
    const valid =
      finalNotes.length >= 4 &&
      (isNotesHead || (strongCount >= Math.ceil(notes.length * 0.5) && moveNoteCount >= 2));

    if (valid && lastNotePi >= i) {
      blocks.set(i, { endPi: lastNotePi, notes: finalNotes });
      i = lastNotePi + 1;
    } else {
      i++;
    }
  }
  return blocks;
}

function mergeSubtreeWithStats(
  targetParent: GameNode,
  subRoot: GameNode,
  preNoteComment: string,
): { addedMoves: number; addedVariations: number } {
  let addedMoves = 0;
  let addedVariations = 0;
  const rebase = (node: GameNode, parent: GameNode) => {
    node.parent = parent;
    node.ply = parent.ply + 1;
    addedMoves++;
    if (node.children.length > 1) addedVariations += node.children.length - 1;
    for (const c of node.children) rebase(c, node);
  };
  const mergeChildren = (dst: GameNode, src: GameNode, lead: string) => {
    for (let idx = 0; idx < src.children.length; idx++) {
      const c = src.children[idx];
      const existing = dst.children.find((x) => x.move === c.move);
      if (existing) {
        if (idx === 0 && lead && !existing.preComment.includes(lead)) {
          existing.preComment = existing.preComment ? `${existing.preComment} ${lead}` : lead;
        }
        if (c.preComment && !existing.preComment.includes(c.preComment)) {
          existing.preComment = existing.preComment ? `${existing.preComment} ${c.preComment}` : c.preComment;
        }
        if (c.comment && !existing.comment.includes(c.comment)) {
          existing.comment = existing.comment ? `${existing.comment} ${c.comment}` : c.comment;
        }
        for (const nag of c.nags) if (!existing.nags.includes(nag)) existing.nags.push(nag);
        mergeChildren(existing, c, '');
      } else {
        if (idx === 0 && lead) c.preComment = c.preComment ? `${lead} ${c.preComment}` : lead;
        if (dst.children.length > 0) addedVariations++;
        rebase(c, dst);
        dst.children.push(c);
      }
    }
  };
  mergeChildren(targetParent, subRoot, preNoteComment);
  return { addedMoves, addedVariations };
}

function mergeEndnoteSubtree(targetParent: GameNode, subRoot: GameNode, preNoteComment: string): number {
  return mergeSubtreeWithStats(targetParent, subRoot, preNoteComment).addedMoves;
}

/**
 * Link collected chapter endnotes onto their exact board-verified nodes across `games[fromIdx..toIdx)`.
 * Supports both explicit inline footnote markers and monotonic ply+legality matching when OCR drops superscripts.
 */
function linkChapterEndnotes(
  games: Game[],
  fromIdx: number,
  toIdx: number,
  notes: EndnoteEntry[],
  bare: boolean,
  unlinkedOut: UnlinkedEndnote[],
): void {
  if (!notes.length || toIdx <= fromIdx) return;

  interface NodeRef {
    gameIdx: number;
    game: Game;
    basePly: number;
    node: GameNode;
    absPly: number;
    ord: number;
    isMain: boolean;
  }

  const ordered: NodeRef[] = [];
  const byAbsPly = new Map<number, NodeRef[]>();
  const markerNodes = new Map<number, NodeRef[]>();
  const chapterGameIndices: number[] = [];

  for (let gi = fromIdx; gi < toIdx; gi++) {
    const g = games[gi];
    if (!g || g.headers.Exercise !== undefined || !g.root.children.length) continue;
    chapterGameIndices.push(gi);
    const basePly = (g.startFullmove - 1) * 2 + (g.startTurn === BLACK ? 1 : 0);
    const walk = (node: GameNode, isMain: boolean) => {
      const absPly = node.ply + basePly;
      const ref: NodeRef = { gameIdx: gi, game: g, basePly, node, absPly, ord: ordered.length, isMain };
      ordered.push(ref);
      const bucket = byAbsPly.get(absPly);
      if (bucket) bucket.push(ref);
      else byAbsPly.set(absPly, [ref]);

      // Record explicit inline footnote markers in comments ("[76]", "(76)", "^76", or standalone trailing note number)
      const txt = `${node.preComment} ${node.comment}`.trim();
      if (txt) {
        for (const m of txt.matchAll(/(?:\[(\d{1,3})\]|\((\d{1,3})\)|\^(\d{1,3})|(?:^|\s)(\d{1,3})(?=$|\s))/g)) {
          const num = Number(m[1] ?? m[2] ?? m[3] ?? m[4]);
          if (num >= 1 && num <= 400) {
            const list = markerNodes.get(num);
            if (list) list.push(ref);
            else markerNodes.set(num, [ref]);
          }
        }
      }
      for (let ci = 0; ci < node.children.length; ci++) {
        walk(node.children[ci], isMain && ci === 0);
      }
    };
    walk(g.root, true);
  }

  if (!ordered.length) return;

  const extractProbe = (noteText: string): { targetAbsPly: number; probeSans: string[]; firstCheck?: '+' | '#' } | null => {
    const toks = tokenize([{ text: noteText, main: false }], bare);
    const plyOf = (t: Extract<Token, { k: 'move' }>) => (t.num === null ? null : (t.num - 1) * 2 + (t.black ? 2 : 1));
    let bestStart: { idx: number; absPly: number; seq: string[]; check?: '+' | '#' } | null = null;
    for (let i = 0; i < toks.length; i++) {
      const t = toks[i];
      if (t.k !== 'move' || t.num === null) continue;
      const absPly = plyOf(t)!;
      const seq = [t.san];
      let nextPly = absPly;
      for (let j = i + 1; j < toks.length && seq.length < 4; j++) {
        const q = toks[j];
        if (q.k === 'text' && (q.raw === ' ' || /^\.?[,;]+$/.test(q.raw))) continue;
        if (q.k !== 'move') break;
        const qp = plyOf(q);
        if (qp !== null && qp !== nextPly + 1) break;
        nextPly = qp ?? nextPly + 1;
        seq.push(q.san);
      }
      if (!bestStart || seq.length > bestStart.seq.length) {
        bestStart = { idx: i, absPly, seq, check: t.check };
        if (seq.length >= 3) break;
      }
    }
    return bestStart ? { targetAbsPly: bestStart.absPly, probeSans: bestStart.seq, firstCheck: bestStart.check } : null;
  };

  const countNoteNumberedMoves = (raw: string): number => {
    const norm = normalizeBookText(cleanTrappedComment(raw));
    TRAPPED_NUM_MOVE_RE.lastIndex = 0;
    let c = 0;
    while (TRAPPED_NUM_MOVE_RE.exec(norm) !== null) c++;
    return c;
  };

  const evaluateCandidate = (ref: NodeRef, note: EndnoteEntry) => {
    const cleaned = cleanTrappedComment(note.text);
    const sub = parseAnchoredSubtree(ref.node.fen, cleaned, bare, note.page);
    if (!sub || !sub.game.root.children.length) return null;
    const { nodes: placedMoves } = countSubtreeMetrics(sub.game.root);
    const subUnplaced = sub.unplaced.length;
    const trappedInSub = countTrappedMoves([sub.game]);
    const lead = sub.game.root.comment.trim();
    return { ref, sub, placedMoves, subUnplaced, trappedInSub, lead };
  };

  const linkedByNote: Array<NodeRef | null> = new Array(notes.length).fill(null);
  const proseOnlyIndices: number[] = [];
  let lastLinkedOrd = -1;

  for (let ni = 0; ni < notes.length; ni++) {
    const note = notes[ni];
    const probe = extractProbe(cleanTrappedComment(note.text));
    if (!probe) {
      proseOnlyIndices.push(ni);
      continue;
    }

    const parentCandidates = byAbsPly.get(probe.targetAbsPly - 1) ?? [];
    const scored: Array<{ ref: NodeRef; fit: number; marked: boolean }> = [];
    const markedSet = new Set((markerNodes.get(note.noteNum) ?? []).map((r) => r.node));

    for (const ref of parentCandidates) {
      let pos: Position;
      try {
        pos = Position.fromFen(ref.node.fen);
      } catch {
        continue;
      }
      const m0 = sanIn(pos, probe.probeSans[0], probe.probeSans.slice(1), undefined, probe.firstCheck);
      if (!m0) continue;
      pos.makeMove(m0);
      let fit = 1;
      for (let k = 1; k < probe.probeSans.length; k++) {
        const mk = sanIn(pos, probe.probeSans[k]);
        if (!mk) break;
        pos.makeMove(mk);
        fit++;
      }
      const minFit = Math.min(2, probe.probeSans.length);
      if (fit < minFit) continue;
      const marked = markedSet.has(ref.node) || ref.node.children.some((c) => markedSet.has(c));
      scored.push({ ref, fit, marked });
    }

    if (!scored.length) {
      unlinkedOut.push({ noteNum: note.noteNum, page: note.page, text: note.text, chapterGameIndices });
      continue;
    }

    // Build top-3 candidate shortlist: unique explicit marker first, then monotonic forward pool
    const markedHits = scored.filter((s) => s.marked);
    const forward = scored.filter((s) => s.ref.ord >= lastLinkedOrd);
    const pool = forward.length ? forward : scored;
    pool.sort((a, b) => {
      if (b.fit !== a.fit) return b.fit - a.fit;
      if (a.marked !== b.marked) return a.marked ? -1 : 1;
      if (forward.length) {
        const da = a.ref.ord - Math.max(0, lastLinkedOrd);
        const db = b.ref.ord - Math.max(0, lastLinkedOrd);
        if (da !== db) return da - db;
      }
      if (a.ref.isMain !== b.ref.isMain) return a.ref.isMain ? -1 : 1;
      return a.ref.ord - b.ref.ord;
    });

    // Leave genuinely ambiguous 1-move first-note ties across different games for optional AI fallback
    const ambiguousFirst =
      markedHits.length !== 1 &&
      lastLinkedOrd < 0 &&
      pool.length > 1 &&
      pool[0].fit === 1 &&
      pool[1].fit === 1 &&
      pool[0].ref.gameIdx !== pool[1].ref.gameIdx &&
      !pool[0].marked;

    if (ambiguousFirst) {
      unlinkedOut.push({ noteNum: note.noteNum, page: note.page, text: note.text, chapterGameIndices });
      continue;
    }

    const shortlist: Array<{ ref: NodeRef; fit: number; marked: boolean }> = [];
    if (markedHits.length === 1) shortlist.push(markedHits[0]);
    for (const cand of pool) {
      if (shortlist.length >= 3) break;
      if (!shortlist.some((x) => x.ref.node === cand.ref.node)) shortlist.push(cand);
    }

    // Quality Gate: run sub-Builder on top-3 candidates, pick highest placedMoves & lowest unplaced/trapped
    const noteMoves = countNoteNumberedMoves(note.text);
    const evaluated: Array<NonNullable<ReturnType<typeof evaluateCandidate>> & { marked: boolean; rank: number }> = [];
    for (let rk = 0; rk < shortlist.length; rk++) {
      const ev = evaluateCandidate(shortlist[rk].ref, note);
      if (!ev || ev.placedMoves <= 0) continue;
      if (noteMoves >= 6 && (ev.placedMoves < 2 || ev.subUnplaced > ev.placedMoves * 2 || ev.trappedInSub > ev.placedMoves * 2)) {
        continue;
      }
      evaluated.push({ ...ev, marked: shortlist[rk].marked, rank: rk });
    }

    evaluated.sort((a, b) => {
      if (b.placedMoves !== a.placedMoves) return b.placedMoves - a.placedMoves;
      const errA = a.subUnplaced + a.trappedInSub;
      const errB = b.subUnplaced + b.trappedInSub;
      if (errA !== errB) return errA - errB;
      if (a.marked !== b.marked) return a.marked ? -1 : 1;
      return a.rank - b.rank;
    });

    const winner = evaluated[0];
    if (winner) {
      mergeEndnoteSubtree(winner.ref.node, winner.sub.game.root, winner.lead);
      linkedByNote[ni] = winner.ref;
      lastLinkedOrd = winner.ref.ord;
    } else {
      unlinkedOut.push({ noteNum: note.noteNum, page: note.page, text: note.text, chapterGameIndices });
    }
  }

  // Pass 2: Attach prose-only endnotes to explicit marker node or monotonically between N-1 and N+1
  for (const ni of proseOnlyIndices) {
    const note = notes[ni];
    const cleanText = note.text.replace(/\s+/g, ' ').trim();
    if (!cleanText) continue;

    let target: GameNode | null = null;
    const marked = markerNodes.get(note.noteNum);
    if (marked?.length) {
      target = marked[0].node;
    } else {
      let prevRef: NodeRef | null = null;
      for (let k = ni - 1; k >= 0; k--) {
        if (linkedByNote[k]) {
          prevRef = linkedByNote[k];
          break;
        }
      }
      let nextRef: NodeRef | null = null;
      for (let k = ni + 1; k < notes.length; k++) {
        if (linkedByNote[k]) {
          nextRef = linkedByNote[k];
          break;
        }
      }
      if (prevRef && nextRef && prevRef.gameIdx === nextRef.gameIdx && nextRef.ord > prevRef.ord + 1) {
        const midOrd = Math.floor((prevRef.ord + nextRef.ord) / 2);
        target = ordered[midOrd]?.node ?? prevRef.node;
      } else if (prevRef) {
        target = prevRef.node.children[0] ?? prevRef.node;
      } else if (nextRef) {
        target = nextRef.node.parent ?? nextRef.node;
      }
    }

    if (target) {
      const noteLine = `[Note ${note.noteNum}] ${cleanText}`;
      target.comment = target.comment ? `${target.comment} ${noteLine}` : noteLine;
    }
  }
}

/** Removes `[from, to)` text ranges from a paragraph (as well as from its spans and line starts). */
function cutText(p: BookParagraph, cuts: Array<[number, number]>): void {
  let at = 0;
  const runs = p.runs.map((r) => {
    const a = at;
    const b = at + r.text.length;
    at = b;
    let t = '';
    let i = a;
    for (const [s, e] of cuts) {
      if (e <= i || s >= b) continue;
      t += r.text.slice(i - a, Math.max(i, s) - a);
      i = Math.min(e, b);
    }
    return { ...r, text: t + r.text.slice(i - a) };
  });
  const gone = (x: number) => cuts.reduce((k, [s, e]) => k + Math.max(0, Math.min(e, x) - s), 0);
  Object.assign(p, { runs, text: runs.map((r) => r.text).join(''), lineStarts: p.lineStarts?.map((s) => s - gone(s)) });
}

/**
 * Page headers in an OCR'd book, wherever they appear: "538 9.h3" (even page: page number and part title) and
 * "Chapter 30 - 9.♕c2 505" (odd page: chapter title and number), alone or glued onto a paragraph continuing onto
 * the next page ("...23.a4 ♖ae8↑ 506 8.e4 c6 without 9.h3", "A) 11.h3!? - 9.♕c2 505"): these caused junk comments
 * and WRONG variations (e.g. "(9.h3)" at the start of a chapter). Learned from the book itself: a phrase with
 * the book page number (constant offset from the PDF page) occurring on at least 3 pages.
 */
function pageHeaders(paragraphs: BookParagraph[]): void {
  const flat = (t: string) => t.replace(/\s+/g, ' ').trim();
  const key = (t: string) => t.replace(/\s+/g, '');
  const EVEN_RE = /^(\d{1,3}) (\S.{1,50})$/;
  const ODD_RE = /(?:^|\s)[–-] ?([^\s–-][^–]{0,40}?) (\d{1,3})(?= |$)/g;
  const found: Array<{ kind: 'e' | 'o'; page: number; num: number; phrase: string }> = [];
  for (const p of paragraphs) {
    if (p.diagram) continue;
    const t = flat(p.text);
    const e = EVEN_RE.exec(t);
    if (e && Math.abs(Number(e[1]) - p.page) <= 3) found.push({ kind: 'e', page: p.page, num: Number(e[1]), phrase: e[2] });
    for (const m of t.matchAll(ODD_RE)) if (Math.abs(Number(m[2]) - p.page) <= 3 && /\p{L}/u.test(m[1])) found.push({ kind: 'o', page: p.page, num: Number(m[2]), phrase: m[1] });
  }
  // offset between the book page number and the PDF page number (most frequent)
  const offs = new Map<number, number>();
  for (const f of found) offs.set(f.num - f.page, (offs.get(f.num - f.page) ?? 0) + 1);
  const [d, hits] = [...offs].sort((a, b) => b[1] - a[1])[0] ?? [0, 0];
  if (hits < 5) return;
  // (also the next page's number: the paragraph continues there, right above its header)
  const fits = (page: number, num: number) => num - page === d || num - page === d + 1;
  const pages = new Map<string, Set<number>>();
  for (const f of found) if (fits(f.page, f.num)) pages.set(f.kind + key(f.phrase), (pages.get(f.kind + key(f.phrase)) ?? new Set()).add(f.num));
  // (also all numbers of the same parity: the header appears only on even or only on odd pages; avoid matching a cross-reference
  // "- page 152" that happens to be the same page)
  const known = [...pages].filter(([, s]) => s.size >= 3 && new Set([...s].map((n) => n % 2)).size === 1).map(([k]) => k);
  const alts = (kind: string) =>
    known
      .filter((k) => k[0] === kind)
      .map((k) => [...k.slice(1)].map((c) => c.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('\\s*'))
      .join('|');
  const even = alts('e');
  const odd = alts('o');
  const res = [
    even && new RegExp(String.raw`(^|\s)(\d{1,3})\s+(?:${even})(?=\s|$)`, 'g'),
    odd && new RegExp(String.raw`(^|\s)(?:Cha\S*\s*\d{0,2}\s*)?[–-]\s?(?:${odd})\s+(\d{1,3})(?=\s|$)`, 'g'),
  ].filter((r): r is RegExp => !!r);
  if (!res.length) return;
  for (const p of paragraphs) {
    if (p.diagram || p.runs.map((r) => r.text).join('') !== p.text) continue;
    const cuts: Array<[number, number]> = [];
    for (const re of res) {
      for (const m of p.text.matchAll(re)) {
        const num = Number(m[2]);
        if (fits(p.page, num)) cuts.push([m.index + m[1].length, m.index + m[0].length]);
      }
    }
    if (!cuts.length) continue;
    cuts.sort((a, b) => a[0] - b[0]);
    cutText(p, cuts);
    if (!p.text.trim()) {
      p.heading = false;
      turnMarks.add(p);
    }
  }
}

export function parseBook(paragraphs: BookParagraph[], opts: BookOptions): BookResult {
  let book = learned.get(paragraphs);
  if (!book) {
    turnMarkers(paragraphs);
    if (paragraphs.some((p) => IMAGE_GLYPH_RE.test(p.text))) pageHeaders(paragraphs);
    variationIndexFrame(paragraphs);
    if (glyphCode.size > 0x600) {
      glyphCode.clear();
      glyphText.clear();
    }
    const ocr = isOcrText(paragraphs);
    const image = paragraphs.some((p) => IMAGE_GLYPH_RE.test(p.text));
    if (descCode.size > 0x600) {
      descCode.clear();
      descText.clear();
    }
    const long = isLongNotation(paragraphs);
    if (long) longMainRuns(paragraphs);
    book = { ocr, letters: !ocr && isLetterCipher(paragraphs), image, shortx: hasShortCaptures(paragraphs, image), long, pieces: null };
    if (book.ocr || book.letters || paragraphs.some((p) => GLYPHY_RE.test(p.text))) {
      ocrText = book.ocr;
      letterCipher = book.letters;
      imageText = book.image;
      shortCaptures = book.shortx;
      longNotation = book.long;
      glyphVotes = new Map();
      try {
        // (using trusted diagram positions: in books with examples from image diagrams,
        // without them no moves entered the tree in this pass and piece symbols stayed unknown)
        parseBookOnce(paragraphs, { title: opts.title, author: opts.author, trusted: opts.trusted, fixed: opts.fixed, bareMin: opts.bareMin });
        book.pieces = learnGlyphs(glyphVotes);
        // text from image: if unknown grouped symbols remain (e.g., in a small snippet/Snip where an early error
        // cut off the rest), 2nd pass with the pieces already learned so the remaining ones can vote too
        if (book.image && book.pieces.size) {
          const missing = new Set<string>();
          for (const p of paragraphs) for (const m of p.text.matchAll(/[\uE000-\uE0EF]/g)) if (!book.pieces.has(m[0])) missing.add(m[0]);
          if (missing.size) {
            glyphPieces = book.pieces;
            glyphVotes = new Map();
            parseBookOnce(paragraphs, { title: opts.title, author: opts.author, trusted: opts.trusted, fixed: opts.fixed, bareMin: opts.bareMin });
            for (const [g, ps] of learnGlyphs(glyphVotes)) book.pieces.set(g, ps);
          }
        }
      } finally {
        glyphPieces = null;
        glyphVotes = null;
        ocrText = false;
        letterCipher = false;
        imageText = false;
        shortCaptures = false;
        longNotation = false;
      }
    }
    learned.set(paragraphs, book);
  }
  ocrText = book.ocr;
  letterCipher = book.letters;
  imageText = book.image;
  shortCaptures = book.shortx;
  longNotation = book.long;
  boldless = !paragraphs.some((p) => p.runs.some((r) => r.main && r.text.trim()));
  glyphPieces = book.pieces;
  try {
    return parseBookOnce(paragraphs, opts);
  } finally {
    ocrText = false;
    letterCipher = false;
    imageText = false;
    shortCaptures = false;
    longNotation = false;
    boldless = false;
    glyphPieces = null;
  }
}

const PDF_PUA_RE = /[\uE000-\uF8FF\uFFFD]/;
const MOVE_TITLE_RE = /^\d{1,3}\s*\.{1,3}\s*(?:O-O(?:-O)?|0-0(?:-0)?|[KQRBN♔-♟a-h])/;

/** Strip PDF Private-Use-Area dingbats/glyphs from headers across all books (converting known chess figurines first). */
export function sanitizePdfHeader(v?: string): string {
  if (!v) return '';
  const trimmed = v.trim();
  if (!trimmed || trimmed === '?') return trimmed;
  if (!PDF_PUA_RE.test(trimmed)) return trimmed;
  // Only run chess-figurine decoding when a PUA glyph sits directly before a move square;
  // otherwise strip decorative PDF dingbats directly so they never turn into "?".
  const hasChessGlyph = /[\uE000-\uF8FF][a-h1-8]?x?[a-h][1-8]/.test(trimmed);
  const decoded = hasChessGlyph ? glyphShown(normalizeBookText(trimmed)) : trimmed;
  return decoded
    .replace(/[\uE000-\uF8FF\uFFFD]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function isValidFullBookTextTitle(w?: string, b?: string): boolean {
  const rawB = (b ?? '').trim();
  const isPlaceholderB = !rawB || rawB === '?' || /^(?:Εισαγωγή|Όλο το κεφάλαιο|Ασκήσεις)$/.test(rawB);
  const title = isPlaceholderB ? sanitizePdfHeader(w) : sanitizePdfHeader(rawB);
  if (!title || title === '?') return false;
  if (MOVE_TITLE_RE.test(title)) return false;
  return (title.match(/\p{L}/gu)?.length ?? 0) >= 2;
}

/**
 * Does the paragraph start with a clean sequence of ≥2 consecutive legal moves from `1.` in the chess start position
 * (outside parentheses and references)? The first move, the text before it, how many plies of the sequence play one
 * after the other from the start position, and whether one of them is a piece move or castling; otherwise null.
 */
function freshOpening(p: BookParagraph, bare: boolean): { move: Extract<Token, { k: 'move' }>; prefix: string; plies: number; piece: boolean } | null {
  const toks = tokenize(p.runs, bare);
  let depth = 0;
  let prefix = '';
  let i0 = -1;
  for (let i = 0; i < toks.length; i++) {
    const t = toks[i];
    if (t.k === 'open') {
      depth++;
      continue;
    }
    if (t.k === 'close') {
      depth = Math.max(0, depth - 1);
      continue;
    }
    if (depth > 0) continue;
    if (t.k === 'text') {
      prefix += t.raw;
      continue;
    }
    if (t.k === 'move') {
      i0 = i;
      break;
    }
  }
  if (i0 < 0) return null;
  const t0 = toks[i0];
  if (t0.k !== 'move' || t0.num !== 1 || t0.black || REFERENCE_SEQ_RE.test(prefix)) return null;
  const pos = Position.fromFen(START_FEN);
  let plies = 0;
  let piece = false;
  const play = (san: string): boolean => {
    const m = sanIn(pos, san);
    if (!m) return false;
    if (/^[NBRQKO]/.test(pos.san(m))) piece = true;
    pos.makeMove(m);
    plies++;
    return true;
  };
  if (!play(t0.san)) return null;
  for (let i = i0 + 1; i < toks.length; i++) {
    const t = toks[i];
    if (t.k === 'text') {
      if (/^[\s!?†‡+#.,;–—-]*$/.test(t.raw)) continue;
      break;
    }
    if (t.k !== 'move') break;
    const num = Math.floor(plies / 2) + 1;
    if (t.num !== null && (t.num !== num || t.black !== (plies % 2 === 1))) break;
    if (!play(t.san)) break;
  }
  return plies >= 2 ? { move: t0, prefix, plies, piece } : null;
}

function parseBookOnce(paragraphs: BookParagraph[], opts: BookOptions): BookResult {
  // Split numbered player header glued directly after a finished game's result at paragraph end
  // (e.g. "... 27.Ne3 0-1 63. PlayerA - PlayerB"): keeps the next game's player names intact.
  {
    const TRAILING_PLAYER_AFTER_RES_RE =
      /((?:^|\s)(?:1[-\u2013]0|0[-\u2013]1|1\/2[-\u2013]1\/2|½[-\u2013]½|1\/2[-\u2013]½|½[-\u2013]1\/2))\s+(\d{1,3}\.\s+\p{Lu}[\p{L}'’.-]{1,22}(?:\s+\p{Lu}[\p{L}'’.-]{1,18})?\s*[-\u2013\u2014]\s*\p{Lu}[\p{L}'’.-]{1,22}(?:\s+\p{Lu}[\p{L}'’.-]{1,18})?)\s*$/u;
    let expanded: BookParagraph[] | null = null;
    for (let i = 0; i < paragraphs.length; i++) {
      const p = paragraphs[i];
      if (!p.diagram && !p.heading && p.text.length >= 40) {
        const m = TRAILING_PLAYER_AFTER_RES_RE.exec(p.text);
        if (m) {
          const headEnd = m.index + m[1].length;
          const headTxt = p.text.slice(0, headEnd);
          const moveNums = headTxt.match(/\b\d{1,3}\s*\./g)?.length ?? 0;
          if (moveNums >= 3) {
            const tailStart = p.text.indexOf(m[2], headEnd);
            if (tailStart > headEnd) {
              if (!expanded) expanded = paragraphs.slice(0, i);
              expanded.push({ ...p, text: headTxt, runs: sliceRunsPrefix(p.runs, headEnd), lineStarts: p.lineStarts?.filter((s) => s < headEnd) });
              expanded.push({ ...p, text: m[2].trim(), runs: sliceRuns(p.runs, tailStart), lineStarts: undefined });
              continue;
            }
          }
        }
      }
      if (expanded) expanded.push(p);
    }
    if (expanded) paragraphs = expanded;
  }
  // a name read as a heading right under a diagram's label (and its caption), ahead of the diagram's moves ("Diagram 24-3" /
  // "Zairab" / "1.♖e3!"; "Diagram 3-3 Variation from the game …" / "A.Yusupov" / "38.b4!"): the study's composer or the
  // analysis's author, not a section; as a section it named every later game of the chapter
  for (let i = 1; i + 1 < paragraphs.length; i++) {
    const p = paragraphs[i];
    const prev = paragraphs[i - 1];
    const next = paragraphs[i + 1];
    if (p.heading && !p.diagram && !prev.diagram && !prev.heading && /^\s*diagram\s+\d{1,3}(?:[-.]\d{1,3})?(?:\s*$|\s+\D.{0,80}$)/i.test(prev.text) && (/^\p{Lu}[\p{Ll}'’-]+(?:\s\p{Lu}[\p{Ll}'’-]+)?$/u.test(p.text.trim()) || COMPOSER_RE.test(p.text.trim())) && !next.diagram && /^\s*\d{1,3}\s?\.(?:\s?\.\.)?\s?\S/.test(next.text)) paragraphs[i] = { ...p, heading: false };
  }
  const framed = paragraphs.some((p) => framedChapters.has(p));
  const games: Game[] = [];
  const warnings: BookWarning[] = [];
  let builder: Builder | null = null;
  let chapterNo = '';
  let chapterTitle = '';
  let waitChapterTitle = false;
  let waitPartTitle = false;
  let inToc = false;
  let tocIsIndex = false;
  let varIndex = false;
  let tocPage = 0;
  const lastBookPage = paragraphs[paragraphs.length - 1]?.page ?? 0;
  const isBackMatterToc = (): boolean =>
    tocPage > 15 && (tocPage >= lastBookPage - 20 || (tocIsIndex && tocPage >= Math.floor(lastBookPage * 0.55)));
  let lastSubheadPage = -1;
  let lastSubheadLabel = '';
  let lastSubheadParas = 0;
  let lastSubheadDiags = 0;
  const seenSubheadsForPart = new Set<string>();
  let lastTheorySubheadPage = -1;
  let gameChapter = false;
  let lastGameChapterNo = 0;
  let section = 0;
  let exercises = false;
  let started = false;
  let lastHeading = '';
  /** the section name for an example after a game with players: the Black of the last game without players */
  let plainBlack = '';
  /** the book chapter while reading "Game N" games (which are also "chapters") */
  let outer: { no: string; title: string; section: number } | null = null;
  // "Trap 12 - Title", "Example 3", "Lesson 7": word with a number repeated (≥ 3) in headings = section,
  // just like "Chapter N"
  const sectionCount = new Map<string, number>();
  for (const p of paragraphs) {
    const m = p.heading ? /^([A-Z][a-z]{2,14})\s+\d{1,3}\b/.exec(p.text.trim()) : null;
    if (m && !/^(?:chapter|part|game)$/i.test(m[1])) sectionCount.set(m[1], (sectionCount.get(m[1]) ?? 0) + 1);
  }
  const sectionWord = [...sectionCount].sort((a, b) => b[1] - a[1]).find(([, n]) => n >= 3)?.[0];
  const SECTION_HEAD_RE = sectionWord ? new RegExp(String.raw`^${sectionWord}\s+(\d{1,3})\b`) : null;
  // diagram positions per page (for a missing move with tied candidates, `gapMove`)
  const boardsByPage = new Map<number, string[]>();
  for (const p of paragraphs) if (p.diagram?.placement) boardsByPage.set(p.page, [...(boardsByPage.get(p.page) ?? []), p.diagram.placement]);
  // index line: label, moves, and page number at the end; only when an adjacent line matches too
  // (and "A. 8.a3 - page 79")
  const INDEX_ENTRY_RE = /^[A-Za-z]{1,2}(?:\d{1,6}[a-z]?\d?)?[).]\s*\d{1,3}\s?\.(?:\s?\.\.\.)?\s?\S.*\s(?:page\s)?\d{1,3}$/;
  // (one line per paragraph; multiple in one paragraph, "B1) 5.dxc5?! 27 B2) 5.♘f3 cxd4 29", stay as they were)
  const isIndexLine = (k: number) => {
    if (k < 0 || k >= paragraphs.length || paragraphs[k].diagram) return false;
    const t = normalizeBookText(paragraphs[k].text).replace(/\s+/g, ' ').trim();
    return INDEX_ENTRY_RE.test(t) && !/\s[A-Za-z]{1,2}\s?\d{0,6}\s?[)}]\s/.test(t);
  };
  const indexEntry = (k: number) => isIndexLine(k) && (isIndexLine(k - 1) || isIndexLine(k + 1));
  // End-of-chapter tabular Variation-Tree / ECO move-grid pages (cells with superscript footnote numbers glued onto
  // moves like "Bd312 Bb214 exd5!15 0-024 Rae119", no dot after the digits, and almost no normal prose).
  const varTableSkipped = new Set<number>();
  {
    const GLUED_FN_MOVE_RE =
      /(?:^|[\s…])(?:[KQRBN\u2654-\u265F\uE000-\uF8FF][a-h1-8]?x?[a-h][1-8]|[a-h]x?[a-h]?[1-8]|O-O(?:-O)?|0-0(?:-0)?)[+#†‡!?]{0,2}(\d{2,3})(?![.\d])(?=[\s,;∞=±∓⩲⩱/]|$)/g;
    const proseWordCount = (s: string): number =>
      (s.match(/\b[A-Za-z]{4,}\b/g) ?? []).filter((w) => !/^(?:[a-h]x[a-h][1-8]|cxd[1-8]|dxc[1-8]|exd[1-8]|dxe[1-8]|fxe[1-8]|exf[1-8]|gxf[1-8]|fxg[1-8]|hxg[1-8]|gxh[1-8]|axb[1-8]|bxa[1-8]|bxc[1-8]|cxb[1-8])$/.test(w)).length;
    const dottedMovesCount = (s: string): number => (s.match(/\b\d{1,2}\.(?:\.\.)?\s*[KQRBN\u2654-\u265F\uE000-\uF8FFa-h]/g) ?? []).length;
    const pageRows = new Map<number, number>();
    const strongRow = new Set<number>();
    for (let k = 0; k < paragraphs.length; k++) {
      const q = paragraphs[k];
      if (q.diagram) continue;
      const t = q.text.trim();
      if (!t || t.length > 600) continue;
      const fnMatches = [...t.matchAll(GLUED_FN_MOVE_RE)];
      if (fnMatches.length < 2) continue;
      const pw = proseWordCount(t);
      const dm = dottedMovesCount(t);
      const nums = fnMatches.map((m) => Number(m[1]));
      const nonMono = nums.some((n, idx) => idx > 0 && (n < nums[idx - 1] || n - nums[idx - 1] > 1)) || nums.some((n) => n >= 40);
      const isStrong =
        (fnMatches.length >= 3 && pw <= 3 && dm <= 1) ||
        (fnMatches.length >= 2 && pw <= 2 && dm === 0 && (nonMono || /…|[!?]\d{2,3}|0-0\d{2,3}/.test(t)));
      if (isStrong) {
        strongRow.add(k);
        pageRows.set(q.page, (pageRows.get(q.page) ?? 0) + 1);
      }
      if (fnMatches.length >= 5 && pw <= 3 && dm <= 2) {
        varTableSkipped.add(k);
      }
    }
    const tablePages = new Set<number>([...pageRows.entries()].filter(([, cnt]) => cnt >= 2).map(([pg]) => pg));
    if (tablePages.size) {
      for (let k = 0; k < paragraphs.length; k++) {
        const q = paragraphs[k];
        if (!tablePages.has(q.page) || q.diagram) continue;
        if (strongRow.has(k)) {
          varTableSkipped.add(k);
          continue;
        }
        const t = q.text.trim();
        if (!t) continue;
        if (chapterOf(t) !== null && !/^\d{1,2}\s+[KQRBN\uE000-\uF8FFa-h…]/.test(t)) continue;
        const pw = proseWordCount(t);
        const dm = dottedMovesCount(t);
        if (pw <= 4 && dm <= 2) varTableSkipped.add(k);
      }
    }
  }
  let inlineExerciseNo = 0;
  // inline game in text: line with players ("Kochiev - Ivanov USSR 1976") followed by moves from move 1
  const FIRST_NUM_RE = new RegExp(String.raw`(?:^|\s)(\d{1,3})\s?\.?\s?(?:\.\.\.)?\s?(?=${SAN_SRC})`);
  const startsGame = (at: number): boolean => {
    for (let k = at + 1; k < Math.min(paragraphs.length, at + 15); k++) {
      const q = paragraphs[k];
      if (q.heading || q.diagram) return false;
      const t = normalizeBookText(q.text);
      const m = FIRST_NUM_RE.exec(t);
      if (m) return m[1] === '1' && m.index < 3;
    }
    return false;
  };
  /** the next paragraph after `at`, past empty ones but not past a diagram: its index and its text */
  const nextLine = (at: number) => {
    let ni = at + 1;
    while (ni < paragraphs.length && !paragraphs[ni].text.trim() && !paragraphs[ni].diagram) ni++;
    return { ni, next: paragraphs[ni]?.text.trim() ?? '' };
  };
  /** the site and year of a game on line `next` (not a line of moves) */
  const siteOf = (next: string) => (next.length < 65 && !FIRST_NUM_RE.test(normalizeBookText(next)) ? NEXT_SITE_RE.exec(fixSplitYear(next)) : null);
  // a game header printed larger in a book read from images, which reads as a heading: two names with initials, or two
  // surnames with the site and year on the next line ("Sugar-Vegh" / "Hungary 1979")
  const headPlayers = (text: string, at: number): RegExpExecArray | null => {
    const pair = HEAD_PAIR_RE.exec(text);
    if (pair) return pair;
    const names = HEAD_SURNAMES_RE.exec(text);
    if (!names || NON_PLAYER_WORD_RE.test(names[1]) || NON_PLAYER_WORD_RE.test(names[2])) return null;
    return siteOf(nextLine(at).next) ? names : null;
  };
  const startsGameOrDiagram = (at: number): boolean => {
    if (startsGame(at)) return true;
    for (let k = at + 1; k < Math.min(paragraphs.length, at + 4); k++) {
      if (paragraphs[k].diagram) return true;
      if (paragraphs[k].text.trim()) return false;
    }
    return false;
  };
  // how many times each heading appears (running page headers in an OCR book)
  // and short lines without moves: "Chapter 8 -", diagram "a b c d e f g h" labels)
  const headKey = (t: string) => t.replace(/[\s\d]+/g, '').toLowerCase();
  const headCount = new Map<string, number>();
  const shortLine = (t: string) => t.length < 40 && !/[a-h][1-8]/.test(t);
  if (ocrText) for (const p of paragraphs) if (p.heading || shortLine(p.text.trim())) headCount.set(headKey(p.text), (headCount.get(headKey(p.text)) ?? 0) + 1);
  // image-based book: repeated short headers/watermarks across ≥3 different pages (general structural check)
  const IMG_KEEP_HEAD_RE = /^(?:chapter|part|game|section|variation\s+index|quick\s+repertoire|step\s+by\s+step|complete\s+games|illustrative\s+games|model\s+games|conclusion|summary|introduction|exercises?|solutions?|epilogue|preface|index|appendix|test|quiz|trap|example|lesson)\b/i;
  const imgHeadKey = (t: string) => t.replace(/[\s\d\p{P}]+/gu, '').toLowerCase();
  const imgHeadPages = new Map<string, Set<number>>();
  if (imageText) {
    for (const p of paragraphs) {
      if (!p.heading || p.diagram) continue;
      const t = p.text.replace(/\s+/g, ' ').trim();
      if (!t || t.length >= 25 || /[a-h][1-8]/.test(t) || IMG_KEEP_HEAD_RE.test(t) || chapterOf(t) !== null || PART_RE.test(t) || CONCLUSION_RE.test(t)) continue;
      const k = imgHeadKey(t);
      if (!k) continue;
      const s = imgHeadPages.get(k) ?? new Set<number>();
      s.add(p.page);
      imgHeadPages.set(k, s);
    }
  }
  const repeatedHeadKeys = new Set([...imgHeadPages].filter(([, s]) => s.size >= 3).map(([k]) => k));
  // 2nd-line defense for running opening-move page headers across digital/EPUB/extracted paragraphs
  // (e.g. "1.e4 c5 2.Nf3 e6 3.c3 Nf6" repeated verbatim at top of >= 3 different pages)
  const openingHeaderKey = (raw: string): string | null => {
    const stripped = raw
      .replace(/\s+/g, ' ')
      .trim()
      .replace(/^\d{1,4}\s+(?=\d{1,2}\s*\.)/, '')
      .replace(/\s+\d{1,4}$/, '')
      .trim();
    if (stripped.length < 8 || stripped.length > 95) return null;
    const norm = normalizeBookText(stripped);
    if (!/^1\s*\.\s*(?:[a-h][1-8]|[KQRBN\uE100-\uF8FF][a-h]?[1-8]?x?[a-h][1-8])/.test(norm)) return null;
    const squares = norm.match(/[a-h][1-8]/g)?.length ?? 0;
    if (squares < 2) return null;
    const proseWords = norm
      .replace(/\b(?:O-O-O|O-O|[KQRBN]?[a-h]?[1-8]?x?[a-h][1-8])\b/g, ' ')
      .match(/\p{L}{4,}/gu)?.length ?? 0;
    if (proseWords > 3) return null;
    return norm.replace(/\s+/g, ' ').trim().toLowerCase();
  };
  const topOfPageKeys = new Map<number, string>();
  const openingHeaderPages = new Map<string, Set<number>>();
  const openingHeaderFirstPi = new Map<string, number>();
  const seenPageTop = new Set<number>();
  for (let i = 0; i < paragraphs.length; i++) {
    const q = paragraphs[i];
    if (q.diagram || !q.page || seenPageTop.has(q.page)) continue;
    const t = q.text.replace(/\s+/g, ' ').trim();
    if (!t || /^\d{1,4}$/.test(t)) continue;
    seenPageTop.add(q.page);
    const k = openingHeaderKey(t);
    if (!k) continue;
    topOfPageKeys.set(i, k);
    const pgSet = openingHeaderPages.get(k) ?? new Set<number>();
    pgSet.add(q.page);
    openingHeaderPages.set(k, pgSet);
    if (!openingHeaderFirstPi.has(k)) openingHeaderFirstPi.set(k, i);
  }
  const repeatedOpeningHeaderKeys = new Set([...openingHeaderPages].filter(([, s]) => s.size >= 3).map(([k]) => k));
  const date = opts.year ? `${opts.year}.??.??` : '????.??.??';
  const bare = bareNumbering(paragraphs, opts.bareMin ?? 20);
  // numbers without a dot: the chapter title may continue onto the next heading
  let titleOpen = false;
  // the last heading that became a title (of the chapter or a section): a heading right after it may
  // be its continuation on a second line ("II. Black develops his king’s bishop to e7 and adopts the structure" /
  // «known as the ‘little centre’»)
  let headTitle: { kind: 'chapter' | 'section'; pi: number; text: string } | null = null;
  let lastRealHeadPi = -2;
  // inside a chapter's "Conclusion" (its title, until the next heading, diagram, or new move-rich analysis)
  let conclusion: string | null = null;
  let conclusionParas = 0;
  let conclusionChars = 0;
  const clearConclusion = () => {
    conclusion = null;
    conclusionParas = 0;
    conclusionChars = 0;
  };
  // section or introduction without moves (text only, e.g. system overview): not a separate "game", but the
  // first comment of the next game in the chapter that has moves (or standalone if none follows)
  let held: Game | null = null;
  // the chapter's games start here in `games`
  let chapterFrom = 0;
  let notesChapterFrom = 0;
  let chapterEndnotes: EndnoteEntry[] = [];
  const unlinkedEndnotes: UnlinkedEndnote[] = [];
  const gamePages = new WeakMap<Game, { startPage: number; endPage: number }>();
  // (at the end of the chapter: the conclusion goes at the end of its last game, otherwise stays standalone)
  const release = (attach = false) => {
    const last = games.length > chapterFrom ? games[games.length - 1] : null;
    if (held && attach && last?.root.children.length) {
      let n = last.root;
      while (n.children[0]) n = n.children[0];
      n.comment = n.comment ? `${n.comment} ${held.root.comment}` : held.root.comment;
    } else if (held) {
      if (!opts.fullBook || held.root.children.length || !held.isStandardStart || isValidFullBookTextTitle(held.headers.White, held.headers.Black)) {
        games.push(held);
      }
    }
    held = null;
  };

  const withPlayersSet = new WeakSet<Builder>();
  const withPlayers = {
    add: (b: Builder) => {
      withPlayersSet.add(b);
      b.isPlayerGame = true;
    },
    has: (b: Builder) => withPlayersSet.has(b),
    delete: (b: Builder) => {
      withPlayersSet.delete(b);
      b.isPlayerGame = false;
    },
  };
  const partOf = new WeakMap<Builder, Builder>();
  const gameGroup = new WeakMap<Game, Builder>();
  let hasParts = false;
  let hasTheorySubSections = false;
  /** moves recorded after an image diagram */
  const flushProbe = () => {
    const b = builder as Builder | null;
    if (b?.probe) opts.probe?.(b.probe.id, { moves: b.probe.moves, turn: b.probe.turn });
    if (b) b.probe = null;
  };
  const finish = () => {
    flushProbe();
    // (chapter that paused for an inline game: its games are inserted where that game started)
    const slot = builder ? slots.get(builder) : undefined;
    const from = games.length;
    if (builder) {
      const g = builder.game;
      if (framed && !builder.exercise) for (const [name, l] of builder.labels) nodeLabel.set(l.first, name);
      if (!exercises) builder.foldMentions();
      // no moves in the tree while the text has moves (or exercises chapter): the position is a diagram
      // (image) in the book, so it would be an empty board with wrong arrows (never keep unplaced move fragments as text sections)
      if (!g.root.children.length && !builder.exercise && (exercises || builder.unplaced.length > 0)) {
        skippedDiagrams++;
        diagramPage ||= builder.unplaced[0]?.page ?? 0;
      } else {
        warnings.push(...builder.unplaced);
        builder.promoteLines(withPlayers.has(builder));
        builder.tidy();
        // 0-ply Part 2 guard: if a player-game fragment has 0 moves, transfer any Result/comment to origin and drop it
        const origPartB = partOf.get(builder);
        if (origPartB && !g.root.children.length && !builder.exercise) {
          const foundRes = extractResultToken(g.headers.Result, g.root.comment);
          if (foundRes && origPartB.game.headers.Result === '*') origPartB.game.headers.Result = foundRes;
          const c = g.root.comment.trim();
          if (c) {
            let tip = origPartB.game.root;
            while (tip.children[0]) tip = tip.children[0];
            if (!tip.comment.includes(c)) tip.comment = tip.comment ? `${tip.comment} ${c}` : c;
          }
          if (slot !== undefined) {
            games.splice(slot, 0, ...games.splice(from));
            if (builder) slots.delete(builder);
          }
          builder = null;
          return;
        }
        // numbers without a dot: split sections into their own games (a chapter-game with thousands of moves renders slowly)
        const parts = splitSections(g, builder.sections);
        // only if it has content: moves or a comment; without moves it waits for the next game (`held`) unless fullBook preserves genuine standalone prose
        const standaloneProse = Boolean(
          opts.fullBook &&
            !glyphVotes &&
            !builder.unplaced.length &&
            g.isStandardStart &&
            g.root.comment.trim().length >= 25 &&
            isValidFullBookTextTitle(g.headers.White, g.headers.Black),
        );
        if (!g.root.children.length && !builder.exercise && !parts.length && !exercises && builder.section && !standaloneProse) {
          if (g.root.comment) {
            const rawTitle = sanitizePdfHeader(g.headers.Black);
            const title = rawTitle && !/^(?:Εισαγωγή|Ασκήσεις|\?)$/.test(rawTitle) ? rawTitle : '';
            const lead = title ? `${title}${/[.:!?]$/.test(title) ? '' : ':'} ${g.root.comment}` : g.root.comment;
            // (right after the chapter introduction, which has moves: the "I. ... IV. ..." overview is its end)
            const prev = games.length > chapterFrom ? games[games.length - 1] : null;
            if (!held && prev && prev === intro && prev.root.children.length) {
              let n = prev.root;
              while (n.children[0]) n = n.children[0];
              n.comment = n.comment ? `${n.comment} ${lead}` : lead;
            } else if (held) held.root.comment = `${held.root.comment} ${lead}`;
            else {
              held = g;
              g.root.comment = lead;
            }
          }
        } else if (
          g.root.children.length ||
          builder.exercise ||
          (g.root.comment && (!opts.fullBook || !g.isStandardStart || isValidFullBookTextTitle(g.headers.White, g.headers.Black)))
        ) {
          if (held && g.root.children.length && !builder.exercise) {
            g.root.comment = g.root.comment ? `${held.root.comment} ${g.root.comment}` : held.root.comment;
            held = null;
          }
          release();
          if (withPlayers.has(builder)) gameGroup.set(g, partOf.get(builder) ?? builder);
          if (builder.startPage) {
            gamePages.set(g, { startPage: builder.startPage, endPage: builder.endPage || builder.startPage });
          }
          games.push(g);
        }
        for (const part of parts) {
          // round is the section number in the book ("1.41"), the chapter introduction is its chapter number
          Object.assign(part.game.headers, headersFor(chapterName(), part.title), { Round: part.title.split(' ')[0] });
          if (builder.startPage) {
            gamePages.set(part.game, { startPage: builder.startPage, endPage: builder.endPage || builder.startPage });
          }
          games.push(part.game);
        }
        if (parts.length) {
          introAlone = false;
          if (chapterNo) g.headers.Round = chapterNo;
        }
      }
    }
    if (slot !== undefined) {
      const insertAt = Math.max(0, Math.min(slot, games.length));
      games.splice(insertAt, 0, ...games.splice(from));
      if (builder) slots.delete(builder);
    }
    if (builder && builder === theoryMainAnchor) theoryMainAnchor = null;
    builder = null;
  };
  // "GAME 12" in the middle of a theory chapter ("A) 6.♘f3 ...", the game, then "B) 6.♗g5"): the chapter
  // waits (without `finish`), because its next section may continue after the game
  type Suspended = { builder: Builder; gameChapter: boolean; chapterNo: string; chapterTitle: string; section: number; intro: Game | null; introAlone: boolean; lastHeading: string };
  let suspended: Suspended | null = null;
  /** Active standard-start theory tree for the current chapter/subsection, preserved across mid-theory custom-FEN diagrams. */
  let theoryMain: Builder | null = null;
  /** True when `theoryMain` is paused during an embedded player example (`exampleHead`) inside a theory chapter. */
  let theoryMainPausedForExample = false;
  /** Original standard-start theory builder whose slot in `games` must remain before any custom-FEN fragments opened under it. */
  let theoryMainAnchor: Builder | null = null;
  /** `suspended` is a game waiting while a diagram variation is being read (see "detour") */
  let detour = false;
  /** inside numbered full games (`numberedGameHead`), with the theory chapter waiting */
  let numberedRun = false;
  const slots = new Map<Builder, number>();
  /** Finishes a preserved `theoryMain` builder in its original slot without disturbing the currently active `builder`. */
  const commitTheoryMain = () => {
    theoryMainPausedForExample = false;
    if (!theoryMain) return;
    const tm = theoryMain;
    theoryMain = null;
    if (builder === tm) return;
    const saved = builder;
    builder = tm;
    finish();
    builder = saved;
  };
  const restore = (s: Suspended) => {
    suspended = null;
    detour = false;
    ({ gameChapter, chapterNo, chapterTitle, section, intro, introAlone, lastHeading } = s);
    exercises = false;
    builder = s.builder;
  };
  // (new chapter or end of book: finishes the game and then the waiting chapter)
  const finalize = () => {
    commitTheoryMain();
    if (!suspended) return;
    finish();
    restore(suspended);
    finish();
  };
  let skippedDiagrams = 0;
  let diagramPage = 0;
  // the chapter "Introduction"; if no sections follow, it is the whole chapter
  let intro: Game | null = null;
  let introAlone = false;
  // (in books with one game per "Game N", text between two games goes to the next one)
  const closeChapter = (keep = false) => {
    if (!keep) release(true);
    if (!glyphVotes && chapterEndnotes.length > 0 && games.length > notesChapterFrom) {
      linkChapterEndnotes(games, notesChapterFrom, games.length, chapterEndnotes, bare, unlinkedEndnotes);
      chapterEndnotes = [];
    }
    chapterFrom = games.length;
    if (!keep) notesChapterFrom = games.length;
    // (not a chapter introduction followed by "Game N" games: it is not the whole chapter)
    if (intro && introAlone && !(keep && bare && !gameChapter && chapterNo)) intro.headers.Black = 'Όλο το κεφάλαιο';
    intro = null;
  };
  const headersFor = (white: string, black: string): Record<string, string> => {
    section++;
    return {
      Event: opts.title || 'Βιβλίο',
      Site: '?',
      Date: date,
      // ("Game 4": round 4, not 4.1 which is chapter 4's introduction)
      Round: chapterNo ? (gameChapter && section === 1 ? chapterNo : `${chapterNo}.${section}`) : String(section),
      White: white,
      Black: black,
      Result: '*',
      ...(opts.author ? { Annotator: opts.author } : {}),
    };
  };
  const start = (white: string, black: string, section = false) => {
    if (builder && !withPlayers.has(builder)) plainBlack = builder.game.headers.Black;
    finish();
    builder = new Builder(headersFor(white, black), bare);
    if (gameChapter) builder.isPlayerGame = true;
    builder.section = section;
    builder.fullBook = Boolean(opts.fullBook);
    builder.seeds = games.slice(-6).reverse();
    if (black === 'Εισαγωγή') {
      intro = builder.game;
      introAlone = true;
    } else introAlone = false;
  };
  // game ended: result after the last mainline move ("20 Nc4 1-0", `tidy` puts it in
  // headers only at the end) or "Black resigned at move 30"
  const ended = (b: Builder): boolean => {
    if (b.game.headers.Result !== '*') return true;
    let n = b.game.root;
    while (n.children[0]) n = n.children[0];
    if (b.citedMiniatureNodes.has(n)) return false;
    const c = n.comment.trim();
    return /^(?:1[\u2013-]0|0[\u2013-]1|½[\u2013-]½|1\/2[\u2013-]1\/2)(?![\d,])/.test(c) || /\b(?:resigned|gave up|draw agreed|agreed (?:to )?a draw)\b[^.]*\.?$/i.test(c);
  };
  // game fragment from a diagram showing a different position: the game's section; in an image-based book, a game
  // with players keeps its players, place, and year (was showing "7. Evolution/Revolution - Petrik, Tomas")
  // (but not a diagram that cannot be a position of the same game, `canFollow`: neither after the position it reached,
  // nor between its start and that one. It is another example, with the section name; the exercises at the end of the
  // chapter all took the players, site and year of the last game before them)
  const startPart = (b: Builder, placement?: string, nextMoveNum?: number) => {
    if (!withPlayers.has(b)) {
      const ch = chapterName();
      const rawB = (b.game.headers.Black || '').trim();
      const dupBlack = rawB && rawB !== '?' && ch.toLowerCase().includes(rawB.toLowerCase());
      start(ch, dupBlack ? '' : rawB);
      return;
    }
    const origin = partOf.get(b) ?? b;
    // Short custom-FEN example: never leak its player names into a new diagram at an earlier move number
    if (!origin.game.isStandardStart && nextMoveNum !== undefined) {
      const curEndMove = Math.ceil((b.mainTip.ply + b.basePly) / 2);
      if (curEndMove > 1 && nextMoveNum < curEndMove) {
        start(chapterName(), plainBlack);
        return;
      }
    }
    if (placement) {
      // (the game's start is the root of its first part: every other part starts from its diagram)
      const at = (n: GameNode) => n.fen.split(' ')[0];
      // (όχι μετά από ματ ή πατ: η παρτίδα τελείωσε εκεί, και το επόμενο διάγραμμα, «Diagram 21-3» μετά το «3.e8♘#» του
      // Richter – N.N., είναι άλλο παράδειγμα)
      const over = (n: GameNode) => {
        try {
          return Position.fromFen(n.fen).legalMoves().length === 0;
        } catch {
          return false;
        }
      };
      const activeGame = !ended(b);
      const could = (n: GameNode) => {
        if (over(n)) return false;
        const fn = at(n);
        if (canFollow(fn, placement)) return true;
        if (canFollow(at(origin.game.root), placement) && canFollow(placement, fn)) return true;
        return activeGame && canFollowFuzzy(fn, placement, 2);
      };
      if (![b.mainTip, b.cursor].some(could)) {
        start(chapterName(), plainBlack);
        return;
      }
    }
    const { White, Black, Site, Date, Event } = origin.game.headers;
    start(White, Black);
    Object.assign(builder!.game.headers, { Site, Date, Event });
    withPlayers.add(builder!);
    partOf.set(builder!, origin);
    hasParts = true;
  };
  // "8. Jakovenko - Eljanov" (or unnumbered) followed by place and year on the next line, then a diagram
  const exampleHead = (at: number, text: string): { white: string; black: string; site: string; year: string; at: number } | null => {
    const m = EXAMPLE_PAIR_RE.exec(text.replace(/^\d{1,3}\s?\.\s?/, ''));
    if (!m) return null;
    let k = at + 1;
    while (k < paragraphs.length && !paragraphs[k].diagram && !paragraphs[k].text.trim()) k++;
    const q = paragraphs[k];
    const s = q && !q.diagram ? SITE_LINE_RE.exec(fixSplitYear(q.text.replace(/\s+/g, ' ').trim())) : null;
    if (!s || s[1].length > 50 || /\d\s?\.\s?\S*[a-h][1-8]/.test(s[1])) return null;
    let d = k + 1;
    while (d < paragraphs.length && !paragraphs[d].diagram && !paragraphs[d].text.trim()) d++;
    const dg = paragraphs[d]?.diagram;
    if (!dg) return null;
    // (not a diagram captioned "Position after 15...f6": an illustrative position inside theory that continues below)
    let e = d + 1;
    while (e < paragraphs.length && !paragraphs[e].diagram && !paragraphs[e].text.trim()) e++;
    if (/^Position after \d/i.test(paragraphs[e]?.text.trim() ?? '')) return null;
    // (and only from a diagram whose position is trusted: otherwise the game does not start there and the example stayed
    // empty, losing its players too)
    if (dg.id !== undefined && !(opts.trusted?.(dg.id) ?? false)) return null;
    return { white: m[1], black: m[2], site: s[1].trim(), year: s[2], at: k };
  };
  // image-based book: numbered example header "6.1 White-Black City 1924" (tight hyphen) before a diagram or "1."
  const decimalExampleHead = (at: number, text: string): { num: string; white: string; black: string; site: string; year: string } | null => {
    const m = DECIMAL_EXAMPLE_RE.exec(text);
    if (!m) return null;
    const [, num, white, black, rawSite, year = ''] = m;
    if (NON_PLAYER_WORD_RE.test(white) || NON_PLAYER_WORD_RE.test(black) || MARKED_NON_PLAYER_WORD_RE.test(white.split(/\s+/)[0] ?? '') || MARKED_NON_PLAYER_WORD_RE.test(black.split(/\s+/)[0] ?? '')) return null;
    const site = (rawSite ?? '').replace(/,\s*$/, '').trim();
    if (site.length > 55 || /\d\s?\.\s?\S*[a-h][1-8]/.test(site)) return null;
    let hasDiag = false;
    for (let k = at + 1, seen = 0; k < paragraphs.length && seen < 3; k++) {
      const q = paragraphs[k];
      if (q.diagram) {
        if (q.diagram.id === undefined || (opts.trusted?.(q.diagram.id) ?? false)) hasDiag = true;
        break;
      }
      if (q.text.trim()) seen++;
    }
    if (!hasDiag && !(year && startsGame(at))) return null;
    return { num, white, black, site, year };
  };
  // "Game N" game with its players (`gamePlayers`); place and year may also appear on the next line ("Kiev 2005")
  const startPlayers = (pl: NonNullable<ReturnType<typeof gamePlayers>>, at: number) => {
    if (detour && suspended) finalize();
    commitTheoryMain();
    lastSubheadPage = -1;
    lastSubheadLabel = '';
    waitChapterTitle = false;
    chapterTitle = `${pl.white} – ${pl.black}`;
    start(pl.white, pl.black);
    withPlayers.add(builder!);
    let { site, year } = pl;
    const q = paragraphs[at + 1];
    const s = !site && q && !q.heading && !q.diagram ? SITE_LINE_RE.exec(q.text.replace(/\s+/g, ' ').trim()) : null;
    if (s && s[1].length <= 50 && !FIRST_NUM_RE.test(normalizeBookText(q.text))) {
      site = s[1].trim();
      year = s[2];
      ex.consumed.add(at + 1);
    }
    const h = builder!.game.headers;
    if (site) h.Site = site;
    if (year) h.Date = `${year}.??.??`;
  };
  // heading resembling a section title ("Petroff Defence", "Black plays 7...e5!?"), not OCR image noise
  const sectionLike = (t: string) =>
    t.length >= 4 && t.length <= 70 && /^[\p{Lu}\d'‘(]/u.test(t) && !/[;⺀-鿿-■]/u.test(t) && (t.match(/\p{L}/gu)?.length ?? 0) >= t.replace(/\s/g, '').length * 0.6 && !gamePlayers(t);
  // after the heading: "Game N" before moves, or the first move is White's move 1 (a new line from the start)
  const restarts = (at: number): boolean => {
    for (let k = at + 1; k < Math.min(paragraphs.length, at + 40); k++) {
      const q = paragraphs[k];
      if (q.diagram || q.heading) continue;
      const t = q.text.replace(/\s+/g, ' ').trim();
      if (/^game\s+\d{1,3}$/i.test(t) || GAME_LINE_RE.test(t)) return true;
      const mv = tokenize(q.runs, bare).find((x): x is Extract<Token, { k: 'move' }> => x.k === 'move');
      if (mv) return mv.num === 1 && !mv.black;
    }
    return false;
  };
  // ("Trap 12 - Title" or "Part 2 - Step by Step" already carries its section prefix)
  const chapterName = () =>
    chapterNo && !SECTION_HEAD_RE?.test(chapterTitle) && !/^part\s+\d/i.test(chapterTitle)
      ? `${chapterNo}. ${chapterTitle || ''}`.trim()
      : chapterTitle || opts.title || 'Βιβλίο';

  // "floating" diagrams: the text references them by number, "...3 exd5 (Diagram 7)", and
  // pagination places them wherever they fit; their position in the flow does not indicate the game point, so they do not start a snippet
  // (before references are stripped from the text below)
  const FLOATING_REF_RE = /\(\s*Diagram\s+\d{1,4}\s*\)|(?:^|\s)[\dlI]{1,3}[a-z]:\s?after\s+\d{1,3}|[a-h][1-8][+#†‡!?]*\s?\((?:\d{1,3}|[lI]\d?)[a-z]\)/;
  const floating = paragraphs.filter((q) => FLOATING_REF_RE.test(q.text)).length >= 3;
  // inline diagram captions in text ("3b: after 10...Qxf6", from page layout) and references to
  // diagrams ("(1a)", OCR "(la)"): neither moves nor comments
  // (and "(diagram 4)" under diagrams)
  const DIAGRAM_REF_RE = /(?:^|\s)[\dlI]{1,3}[a-z]:\s?after\s+\d{1,3}\s?(?:\.\.\.|…)?\s?\S+|\s?\((?:\d{1,3}|[lI]\d?)[a-z]\)|\s?\([Dd]iagram\s\d{1,3}[a-z]?\)/g;
  paragraphs = paragraphs.map((p) => {
    if (!DIAGRAM_REF_RE.test(p.text)) return p;
    DIAGRAM_REF_RE.lastIndex = 0;
    // (line starts shift as earlier text gets trimmed)
    const cuts: Array<[number, number]> = [];
    let at = 0;
    const runs = p.runs.map((r) => {
      const t = r.text.replace(DIAGRAM_REF_RE, (m: string, off: number) => {
        cuts.push([at + off, m.length]);
        return '';
      });
      at += r.text.length;
      return { ...r, text: t };
    });
    const lineStarts = p.lineStarts?.map((s) => s - cuts.filter(([o, n]) => o + n <= s).reduce((k, [, n]) => k + n, 0));
    return { ...p, runs, text: runs.map((r) => r.text).join(''), lineStarts };
  });
  repairLabels(paragraphs);
  orderExercises(paragraphs);
  const ex = linkExercises(paragraphs, bare);
  let exerciseGames = 0;
  // after an exercise diagram: moveless text until the next exercise belongs to the page (headers, etc.)
  let afterExercise = false;
  const exerciseGame = (d: BookDiagram, solution: { head: string; paras: BookParagraph[]; loose?: boolean; fromStart?: boolean; intro?: string } | undefined) => {
    commitTheoryMain();
    finish();
    const h = exerciseHeaders(solution?.head || d.caption);
    // (exercise with its solution in the theory section: "Exercise 3" and the chapter containing the solution)
    const ref = exerciseRefs.get(d);
    const label = d.label ?? (ref ? String(ref.no) : '');
    const b = new Builder(
      {
        Event: opts.title || 'Βιβλίο',
        Site: h.site || '?',
        Date: h.year ? `${h.year}.??.??` : '????.??.??',
        Round: label,
        White: ref ? `Άσκηση ${ref.no}` : h.white || '?',
        Black: ref ? `${ref.chapter}. ${ref.title}`.replace(/\.\s*$/, '') : h.black || '?',
        Result: '*',
        ...(opts.author ? { Annotator: opts.author } : {}),
        Exercise: label,
      },
      bare,
    );
    if (ref) {
      b.note(`Η λύση είναι στη θεωρία του κεφαλαίου ${ref.chapter}${ref.title ? ` (${ref.title})` : ''}, σελίδα ${ref.page} του βιβλίου.`);
    }
    b.exercise = true;
    // (a solution that is the whole game from move 1: from the initial position, the exercise's position on its way)
    if (!solution?.fromStart) {
      const exPl = solution?.paras?.length ? maybeSwapQueensForExcerpt(d.placement, d.turn, solution.paras, bare) : d.placement;
      const exFen = exPl !== d.placement && d.fen ? d.fen.replace(/^\S+/, exPl) : d.fen;
      if (!b.startFrom(exPl, d.turn, exFen)) b.note('(Η θέση του διαγράμματος δεν αναγνωρίστηκε.)');
      if (d.id !== undefined) Object.assign(b, { probe: { id: d.id, turn: d.turn, moves: [] }, fromImage: true });
    }
    if (!h.white && !ref && (solution?.head || d.caption)) b.note(solution?.head || d.caption);
    // (after `startFrom`, which creates a new game)
    if (ref) exerciseOf.set(b.game, ref);
    return b;
  };

  const endnoteBlocks = detectEndnoteBlocks(paragraphs, ex.consumed);
  // Identify trailing publisher ad / back-cover blurb pages (last 2 pages with ISBN/website and <= 2 chess moves)
  const adPages = new Set<number>();
  if (lastBookPage >= 15) {
    const pageTexts = new Map<number, string[]>();
    for (const q of paragraphs) {
      if (q.page >= lastBookPage - 2 && !q.diagram && q.text.trim()) {
        pageTexts.set(q.page, [...(pageTexts.get(q.page) ?? []), q.text]);
      }
    }
    for (const [pg, texts] of pageTexts) {
      const joined = texts.join(' ');
      const hasAdSignal = /\b97[89][- ]?\d{1,5}[- ]?\d{1,7}[- ]?\d{1,7}[- ]?\d\b|\b97[89]\d{10}\b|\bwww\.[a-z0-9-]+\.(?:com|co\.uk|org|net)\b/i.test(joined);
      const mvHits = normalizeBookText(joined).match(/\b\d{1,3}\s*\.(?:\s*\.\.)?\s*(?:[KQRBN]?[a-h]?[1-8]?x?[a-h][1-8]|O-O|0-0)/g)?.length ?? 0;
      if (hasAdSignal && mvHits <= 2) adPages.add(pg);
    }
  }
  const bookTitleKey = (opts.title || '').replace(/\s+/g, ' ').trim().toLowerCase();
  const aheadOfBoard = new Set<BookParagraph>();
  for (let pi = 0; pi < paragraphs.length; pi++) {
    if (ex.consumed.has(pi)) continue;
    if (adPages.has(paragraphs[pi].page)) continue;
    const endBlock = endnoteBlocks.get(pi);
    if (endBlock) {
      finalize();
      finish();
      chapterEndnotes.push(...endBlock.notes);
      pi = endBlock.endPi;
      continue;
    }
    const brk = ex.breaks?.get(pi);
    if (brk) {
      const h = exerciseHeaders(brk.head);
      if (h.white) {
        start(h.white, h.black);
        withPlayers.add(builder!);
        if (h.site) builder!.game.headers.Site = h.site;
        if (h.year) builder!.game.headers.Date = `${h.year}.??.??`;
      } else finish();
      if (brk.skip) continue;
    }
    let p = paragraphs[pi];
    // diagram text that the image reader read before its board (the text beside the diagram, with
    // the label stuck to the first line, "Diagram 4-7 … 1.♔a6! ♔d7 2.♔b7 …", and then the board): when its moves
    // play from the position of the diagram that follows more than in this game, the diagram comes first.
    // Otherwise the solution became a comment of the previous game, and the text of the next diagram
    // ("Diagram 4-8 1.♔b4!? …") was played on this one's board. (Not "Diagram 4-4 4.d4?? ♔d7", which continues the
    // previous game: it does not play in the 4-4 position.)
    const before = builder as Builder | null;
    const board = paragraphs[pi + 1]?.diagram;
    if (
      imageText &&
      before &&
      board &&
      !p.diagram &&
      !p.heading &&
      !aheadOfBoard.has(p) &&
      !board.label &&
      !exerciseRefs.has(board) &&
      !ex.consumed.has(pi + 1) &&
      board.placement !== '8/8/8/8/8/8/8/8' &&
      DIAGRAM_LABEL_RE.test(p.text) &&
      !before.isCaption(p)
    ) {
      const r = before.playsAhead(p, board.placement, board.turn);
      if (r.diagram >= 3 && r.diagram > r.game) {
        aheadOfBoard.add(p);
        paragraphs[pi] = paragraphs[pi + 1];
        paragraphs[pi + 1] = p;
        pi--;
        continue;
      }
    }
    if (p.heading || p.diagram) clearConclusion();
    const d = p.diagram;
    if (d) {
      if (inToc && !isBackMatterToc() && p.page > tocPage) {
        inToc = false;
      }
      if (p.page === lastSubheadPage) lastSubheadDiags++;
      started = true;
      if (d.label || exerciseRefs.has(d)) {
        // exercise: its solution (from the solution pages) or the text that follows
        let sol = d.label ? ex.solutions.get(pi) : undefined;
        // (a whole game from move 1 that does not reach the board's position, a move the reader garbled on the way: the
        // solution from the board, at "Diagram Ex. 4-1", and the moves before it as the book prints them)
        if (sol?.mark) {
          const trial = new Builder({}, bare);
          const placed = sol.fromStart || trial.startFrom(d.placement, d.turn, d.fen);
          for (const sp of sol.paras) trial.paragraph(sp);
          let seen = !placed;
          for (let n: GameNode | undefined = trial.game.root; sol.fromStart && n && !seen; n = n.children[0]) seen = n.fen.split(' ')[0] === d.placement;
          const k = seen ? -1 : sol.paras.findIndex((q) => sol!.mark!.test(q.text));
          if (k >= 0) {
            const q = sol.paras[k];
            const m = sol.mark.exec(q.text)!;
            const cut = m.index + m[0].length;
            const before = [...sol.paras.slice(0, k).map((x) => x.text), q.text.slice(0, m.index)].join(' ').replace(/\s+/g, ' ').trim();
            // (as text: the pieces as letters, not the reader's placeholders)
            const shown = glyphShown(before).replace(/[\ue0a0-\ue0ef\ue0fa-\ue0fe]/g, (c) => glyphHint(c) ?? c);
            const board = { ...sol, fromStart: false, intro: [sol.intro, shown].filter(Boolean).join(' '), paras: [{ ...q, runs: sliceRuns(q.runs, cut), text: q.text.slice(cut) }, ...sol.paras.slice(k + 1)] };
            // (whichever reads more moves: a move garbled late in the game leaves more before it than after)
            const other = new Builder({}, bare);
            if (other.startFrom(d.placement, d.turn, d.fen)) {
              for (const sp of board.paras) other.paragraph(sp);
              const count = (n: GameNode): number => n.children.reduce((m, c) => m + 1 + count(c), 0);
              if (count(other.game.root) >= count(trial.game.root)) sol = board;
            }
          }
        }
        builder = exerciseGame(d, sol);
        exerciseGames++;
        afterExercise = true;
        if (sol) {
          if (sol.intro) builder.note(sol.intro);
          if (sol.loose) builder.note('(Η λύση του βιβλίου δεν ταιριάζει στη θέση του διαγράμματος: λάθος του βιβλίου ή του PDF.)');
          for (const sp of sol.paras) {
            // (the lone mark line, "Diagram 18-4": the text below it plays from the board)
            if (sol.fromStart && sol.mark?.test(sp.text) && sp.text.trim().length <= 20) {
              builder.markAt(d.placement, d.turn);
              continue;
            }
            builder.paragraph(sp);
          }
          if (sol.fromStart) {
            // (the game passes through the exercise's position, or says so)
            let n: GameNode | undefined = builder.game.root;
            let seen = false;
            while (n && !seen) {
              seen = n.fen.split(' ')[0] === d.placement;
              n = n.children[0];
            }
            if (!seen) builder.note('(Η λύση του βιβλίου δεν ταιριάζει στη θέση του διαγράμματος: λάθος του βιβλίου ή του PDF.)');
          }
          finish();
        }
      } else {
        // image diagram: its position comes from recognition, so it starts a game only when confirmed by
        // the text (`trusted`); following moves are always recorded (`probe`)
        const image = d.id !== undefined;
        const trusted = !image || (opts.trusted?.(d.id!) ?? false);
        // (a board that is not an exercise ends the text after the last exercise: the text below it is its own, not a
        // prompt to drop; otherwise the boards after the last solution of a chapter, with no heading between, lost their
        // text and were dropped as empty games)
        if (trusted && !(image && floating)) afterExercise = false;
        const record = () => {
          if (image && builder) (builder as Builder).probe = { id: d.id!, turn: d.turn, moves: [] };
        };
        // (returning from a detour when a diagram repeats the position of the waiting mainline)
        let dPlacement = d.placement;
        let dFen = d.fen;
        // Reject non-chess / decorative diagrams (> 1 K, > 1 k, > 32 pieces, pawn on 1st/8th rank)
        // and corrupted OCR diagrams where BOTH kings are in check (try swapQueenPair first before rejecting).
        if (isValidDiagramPlacement(dPlacement) && !hasLegalTurn(dPlacement)) {
          const qSwapFix = swapQueenPair(dPlacement);
          if (qSwapFix && hasLegalTurn(qSwapFix)) {
            dPlacement = qSwapFix;
            if (dFen) dFen = dFen.replace(/^\S+/, qSwapFix);
          }
        }
        if (!isValidDiagramPlacement(dPlacement) || !hasLegalTurn(dPlacement)) {
          if (image && opts.probe) {
            if (builder && !(builder as Builder).fromImage) {
              const at = (n: GameNode) => n.fen.split(' ')[0];
              opts.probe(d.id!, { positions: [...new Set([at((builder as Builder).cursor), at((builder as Builder).mainTip)])] });
            }
            record();
          }
          continue;
        }
        const nextExcerptParas = (): BookParagraph[] => {
          const out: BookParagraph[] = [];
          for (let j = pi + 1; j < paragraphs.length && out.length < 4; j++) {
            if (ex.consumed.has(j)) continue;
            const q = paragraphs[j];
            if (q.diagram || q.heading) break;
            if (!q.text.trim()) continue;
            if (builder && (builder as Builder).isCaption(q)) continue;
            out.push(q);
          }
          return out;
        };
        const nextDiagramMoveNum = (): number | undefined => {
          if (dFen) {
            const fm = Number(dFen.split(' ')[5]);
            if (fm > 1) return fm;
          }
          for (const q of nextExcerptParas()) {
            const mv = tokenize(q.runs, bare).find((x): x is Extract<Token, { k: 'move' }> => x.k === 'move' && x.num !== null);
            if (mv?.num) return mv.num;
          }
          return undefined;
        };
        if (detour && suspended) {
          const sat = (n: GameNode) => n.fen.split(' ')[0];
          const qSwapDetour = swapQueenPair(dPlacement);
          const matchesDetour = (pl: string) => sat(suspended!.builder.mainTip) === pl || sat(suspended!.builder.cursor) === pl;
          if (matchesDetour(dPlacement)) {
            finish();
            restore(suspended);
            detour = false;
          } else if (qSwapDetour && matchesDetour(qSwapDetour)) {
            dPlacement = qSwapDetour;
            if (dFen) dFen = dFen.replace(/^\S+/, qSwapDetour);
            finish();
            restore(suspended);
            detour = false;
          }
        }
        if (
          theoryMain &&
          builder &&
          builder !== theoryMain &&
          ((!builder.game.isStandardStart && !withPlayers.has(builder)) || (theoryMainPausedForExample && !builder.empty))
        ) {
          const curB = builder as Builder;
          const tm: Builder = theoryMain;
          const atPl = (n: GameNode) => n.fen.split(' ')[0];
          const curMatches =
            atPl(curB.mainTip) === dPlacement || atPl(curB.cursor) === dPlacement || Boolean(curB.atPlacement(dPlacement, d.turn));
          if (!curMatches) {
            const qSwapTm = swapQueenPair(dPlacement);
            const tmMatches = (pl: string) => atPl(tm.mainTip) === pl || atPl(tm.cursor) === pl || Boolean(tm.atPlacement(pl, d.turn));
            if (tmMatches(dPlacement)) {
              finish();
              builder = tm;
              theoryMain = null;
              theoryMainPausedForExample = false;
            } else if (qSwapTm && tmMatches(qSwapTm)) {
              dPlacement = qSwapTm;
              if (dFen) dFen = dFen.replace(/^\S+/, qSwapTm);
              finish();
              builder = tm;
              theoryMain = null;
              theoryMainPausedForExample = false;
            }
          }
        }
        if (builder && !(builder as Builder).empty) {
          // mid-game diagram: if it shows a different position, start a snippet (a new game from there)
          const b = builder as Builder;
          const at = (n: GameNode) => n.fen.split(' ')[0];
          flushProbe();
          // (not in a game started from an image diagram: its position is also from recognition)
          if (image && !b.fromImage) opts.probe?.(d.id!, { positions: [...new Set([at(b.cursor), at(b.mainTip)])] });
          // (an image diagram only when its position came from the diagram bundle; otherwise it usually shows a position from the
          // game or one of its variations, and the text continues the same game; every "players, place, diagram, 32.h6!" example is a snippet from its position)
          const same = (n: GameNode) => at(n) === dPlacement;
          let qSwapMatchedActive = false;
          if (!same(b.mainTip) && !same(b.cursor) && !b.atPlacement(dPlacement, d.turn)) {
            const qSwap = swapQueenPair(dPlacement);
            if (qSwap) {
              const tipDiff = squaresApart(at(b.mainTip), qSwap);
              const curDiff = squaresApart(at(b.cursor), qSwap);
              const tipPP = pieceAndPawnDiff(at(b.mainTip), qSwap);
              const curPP = pieceAndPawnDiff(at(b.cursor), qSwap);
              const tipPawnOnly = tipPP.pieceDiff === 0 && tipPP.pawnDiff <= 3;
              const curPawnOnly = curPP.pieceDiff === 0 && curPP.pawnDiff <= 3;
              const near =
                tipDiff <= 1 || tipPawnOnly
                  ? b.mainTip
                  : curDiff <= 1 || curPawnOnly
                    ? b.cursor
                    : b.nearPlacement(qSwap, d.turn, 1);
              if (near) {
                dPlacement = qSwap;
                if (dFen) dFen = dFen.replace(/^\S+/, qSwap);
                qSwapMatchedActive = true;
              }
            }
          }
          const sure = !image || ((opts.fixed?.(d.id!) ?? false) && !floating);
          // (not when the following text continues the current game better than starting from the diagram position, or
          // equally when the diagram differs by up to 2 squares, a misread piece: the bundle position is
          // usually correct, but also shows variation positions)
          const keep = () => {
            const next: BookParagraph[] = [];
            // (up to the first numbered move, if it did not come in the first four paragraphs, up to eight: the label, the composer
            // and the intro of an exercise, "7-12 W?" / "7/4. A.Kalinin" / "… by means of ♘e7 …", were enough for the
            // previous game to "continue" with the prose's "♘e7", and the solution "1.♘g2!! ♗b4+" went to it)
            let first = -1;
            for (let j = pi + 1; j < paragraphs.length && (next.length < 4 || (first < 0 && next.length < 8)); j++) {
              if (ex.consumed.has(j)) continue;
              const q = paragraphs[j];
              if (next.length >= 4 && (q.heading || q.diagram)) break;
              if (first < 0 && !q.diagram && tokenize(q.runs, bare).some((x) => x.k === 'move' && x.num !== null)) first = next.length;
              next.push(q);
            }
            const { tip, diagram } = b.runsAfter(first >= 4 ? next.slice(first) : next.slice(0, 4), dPlacement, d.turn);
            return (
              tip > diagram ||
              (tip === diagram &&
                tip > 0 &&
                (Math.min(squaresApart(at(b.mainTip), dPlacement), squaresApart(at(b.cursor), dPlacement)) <= 2 ||
                  (tip >= 2 && (sameOccupancyMislabeled(at(b.mainTip), dPlacement) || sameOccupancyMislabeled(at(b.cursor), dPlacement)))))
            );
          };
          // Sideline Diagram Guard (both digital and scanned): when an active game already has moves and an inline
          // diagram shows a sideline position (or same position with 1-3 OCR errors), do NOT split into a new game
          // if the next move-bearing paragraph (skipping 1-2 prose intros / recognizing sub-labels like "A1) 15.Na4"
          // or "A1.15.Na4") legally continues the active tree!
          const sidelineKeep = (): boolean => {
            const SUB_LABEL_STRIP_RE = /^\s*(?:[A-Za-z]{1,2}(?:\d{1,3}[a-z]?\d?)?(?:\.\d{1,2}){0,2}\)\s*|[A-Za-z]\d{1,2}\.(?=\d{1,3}\s*\.))/;
            const stripLeadLabel = (q: BookParagraph): BookParagraph => {
              const lm = SUB_LABEL_STRIP_RE.exec(q.text);
              if (!lm) return q;
              const trimmedRuns = sliceRuns(q.runs, lm[0].length);
              return { ...q, runs: trimmedRuns, text: trimmedRuns.map((r) => r.text).join('') };
            };
            const next: BookParagraph[] = [];
            for (let j = pi + 1; j < paragraphs.length && next.length < 4; j++) {
              if (ex.consumed.has(j)) continue;
              const q = paragraphs[j];
              if (q.diagram) break;
              const qt = q.text.replace(/\s+/g, ' ').trim();
              if (!qt) continue;
              if (q.heading) {
                const isTheorySubHead =
                  (LABEL_RE.test(qt) || /^[A-Za-z]\d{1,2}\.\d{1,3}\s*\./.test(qt)) &&
                  /\d\s?\.(?:\s?\.\.\.?)?\s?(?:\S*[a-h][1-8]|[O0]-[O0])/.test(normalizeBookText(qt));
                if (!isTheorySubHead) break;
              }
              if (PLAYERS_RE.test(qt) || /^game\s+\d{1,3}\b/i.test(qt) || chapterOf(qt) !== null || PART_RE.test(qt) || TOC_RE.test(qt)) break;
              if (b.isCaption(q)) continue;
              next.push(q);
            }
            if (!next.length) return false;

            // Scan across the first up to 4 non-empty paragraphs for the first paragraph containing a non-threat numbered move
            let moveIdx = -1;
            let firstMv: Extract<Token, { k: 'move' }> | undefined;
            const strippedNext = next.map(stripLeadLabel);
            const nextToksList = strippedNext.map((q) => tokenize(q.runs, bare));
            const hasLaterNum = (pIdx: number, tIdx: number): boolean => {
              for (let k = tIdx + 1; k < nextToksList[pIdx].length; k++) {
                const q = nextToksList[pIdx][k];
                if (q.k === 'move' && q.num !== null) return true;
              }
              for (let p2 = pIdx + 1; p2 < nextToksList.length; p2++) {
                if (nextToksList[p2].some((q) => q.k === 'move' && q.num !== null)) return true;
              }
              return false;
            };
            for (let idx = 0; idx < nextToksList.length; idx++) {
              const toks = nextToksList[idx];
              let beforeTxt = '';
              for (let ti = 0; ti < toks.length; ti++) {
                const x = toks[ti];
                if (x.k === 'text') {
                  beforeTxt += x.raw;
                  continue;
                }
                if (x.k === 'move' && x.num !== null) {
                  if (isDiagramThreatMove(beforeTxt) && hasLaterNum(idx, ti)) {
                    beforeTxt += x.raw;
                    continue;
                  }
                  moveIdx = idx;
                  firstMv = x;
                  break;
                }
                if (x.k === 'move') beforeTxt += x.raw;
              }
              if (firstMv) break;
            }
            if (moveIdx < 0 || !firstMv || firstMv.num === null || (firstMv.num === 1 && !firstMv.black)) return false;

            const moveSlice = strippedNext.slice(moveIdx);
            const { tip, diagram } = b.runsAfter(moveSlice, dPlacement, d.turn);
            const wantPly = (firstMv.num - 1) * 2 + (firstMv.black ? 2 : 1) - b.basePly;
            let ancRun = 0;
            let matchedNode: GameNode | null = null;
            let matchedApart = Infinity;
            if (wantPly >= 1) {
              const ancCandidates: GameNode[] = [];
              const addAnc = (node: GameNode | null) => {
                if (node && !ancCandidates.includes(node)) ancCandidates.push(node);
              };
              const collectAnc = (start: GameNode) => {
                let cur: GameNode | null = start;
                while (cur && cur.ply > wantPly - 1) cur = cur.parent;
                if (cur && cur.ply === wantPly - 1) addAnc(cur);
              };
              collectAnc(b.mainTip);
              collectAnc(b.cursor);
              for (const rn of b.recentNodesAt(wantPly - 1, 250)) addAnc(rn);

              const seqMoves: Array<Extract<Token, { k: 'move' }>> = [];
              let foundFirst = false;
              for (let sIdx = moveIdx; sIdx < nextToksList.length && seqMoves.length < 32; sIdx++) {
                for (const x of nextToksList[sIdx]) {
                  if (x.k !== 'move') continue;
                  if (!foundFirst) {
                    if (x === firstMv) foundFirst = true;
                    else continue;
                  }
                  seqMoves.push(x);
                  if (seqMoves.length >= 32) break;
                }
              }
              for (const anc of ancCandidates) {
                try {
                  const pTest = Position.fromFen(anc.fen);
                  let curPly = anc.ply + b.basePly;
                  let cnt = 0;
                  let skippingAlt = false;
                  for (const mvTok of seqMoves) {
                    const tp = mvTok.num === null ? curPly + 1 : (mvTok.num - 1) * 2 + (mvTok.black ? 2 : 1);
                    if (skippingAlt) {
                      if (mvTok.num !== null && tp === curPly + 1) skippingAlt = false;
                      else continue;
                    }
                    if (tp !== curPly + 1) {
                      if (cnt >= 1 && mvTok.num !== null && tp === curPly) {
                        skippingAlt = true;
                        continue;
                      }
                      break;
                    }
                    const mv = sanIn(pTest, mvTok.san);
                    if (!mv) break;
                    pTest.makeMove(mv);
                    curPly = tp;
                    if (++cnt >= 14) break;
                  }
                  if (cnt > 0) {
                    const apart = squaresApart(at(anc), dPlacement);
                    if (cnt > ancRun || (cnt === ancRun && apart < matchedApart)) {
                      ancRun = cnt;
                      matchedNode = anc;
                      matchedApart = apart;
                    }
                  }
                } catch {
                  // invalid FEN
                }
              }
            }
            if (tip >= ancRun && tip > 0) {
              const tipApart = Math.min(squaresApart(at(b.mainTip), dPlacement), squaresApart(at(b.cursor), dPlacement));
              if (tip > ancRun || tipApart < matchedApart) {
                matchedApart = tipApart;
                matchedNode = squaresApart(at(b.mainTip), dPlacement) <= squaresApart(at(b.cursor), dPlacement) ? b.mainTip : b.cursor;
              }
            }
            const gameRun = Math.max(tip, ancRun);
            if (gameRun < 1) return false;
            if (diagram === 0) return true;
            if (gameRun > diagram) return true;
            // Same position with 1-3 OCR errors in the diagram (strictly <= 2 for image diagrams at mainTip/cursor),
            // or a pure OCR deletion subset (missing 1-8 pieces/pawns with 0 extra and 0 wrong pieces, e.g. dark pieces
            // lost on dark squares), while preserving the 3-dropped-pawns floating test.
            const isTheorySection = !withPlayers.has(b);
            const matchedPP = matchedNode ? pieceAndPawnDiff(at(matchedNode), dPlacement) : null;
            const matchedSub = matchedNode ? subsetBoardDiff(at(matchedNode), dPlacement) : null;
            const bWhite = b.game.headers.White ?? '';
            const isEstablishedTheory =
              /^Part\s+[IVXLC\d]+\b/i.test(bWhite) ||
              /\b(?:Quick Repertoire|Step by Step|Theory Summary|Main Lines)$/i.test(bWhite) ||
              b.mainTip.ply >= 8 ||
              (matchedNode !== b.mainTip && matchedNode !== b.cursor);
            const ocrSubsetKeep =
              matchedNode !== null &&
              matchedNode !== b.game.root &&
              matchedSub !== null &&
              matchedSub.extra === 0 &&
              matchedSub.wrong === 0 &&
              matchedSub.missing >= 1 &&
              matchedSub.missing <= 8 &&
              (isEstablishedTheory || matchedSub.missing >= 4 || (matchedPP !== null && matchedPP.pieceDiff >= 1));
            if (ocrSubsetKeep && gameRun >= 1) return true;
            const theoryMissingPiece =
              isTheorySection &&
              matchedNode !== null &&
              matchedNode !== b.game.root &&
              matchedApart >= 1 &&
              matchedApart <= 3 &&
              matchedPP !== null &&
              matchedPP.pieceDiff >= 1 &&
              matchedPP.pieceDiff <= 2;
            const theoryMissingPawns =
              isTheorySection &&
              isEstablishedTheory &&
              matchedNode !== null &&
              matchedNode !== b.game.root &&
              matchedApart >= 1 &&
              matchedApart <= 3 &&
              matchedPP !== null &&
              matchedPP.pieceDiff === 0 &&
              matchedPP.pawnDiff <= 3;
            const maxSameApart = !image || (matchedNode !== b.mainTip && matchedNode !== b.cursor) ? 3 : 2;
            const occMislabeledKeep =
              matchedNode !== null &&
              matchedNode !== b.game.root &&
              sameOccupancyMislabeled(at(matchedNode), dPlacement);
            if (
              gameRun === diagram &&
              matchedNode &&
              ((gameRun >= 2 && (matchedApart <= maxSameApart || occMislabeledKeep)) || (theoryMissingPiece && gameRun >= 1) || (theoryMissingPawns && gameRun >= 2))
            ) {
              return true;
            }
            const diagMove = dFen ? Number(dFen.split(' ')[5]) || 0 : 0;
            return diagMove > firstMv.num && gameRun >= diagram;
          };
          // (moves missed right before the diagram: filled in, `bridge`)
          if (sure && image && !qSwapMatchedActive && !same(b.mainTip) && !same(b.cursor) && !b.atPlacement(dPlacement, d.turn)) {
            const qSwapBridge = swapQueenPair(dPlacement);
            const nearPlain = squaresApart(at(b.mainTip), dPlacement) <= 6;
            const nearSwapped = Boolean(qSwapBridge && squaresApart(at(b.mainTip), qSwapBridge) <= 6);
            if (nearPlain || nearSwapped) {
              let next: { num: number; black: boolean } | null = null;
              for (let j = pi + 1; j < paragraphs.length && j < pi + 6 && !next; j++) {
                const q = paragraphs[j];
                if (q.heading) break;
                // (not the diagram caption, "Position after: 8...♕d7": its move leads to its position, it does not follow)
                if (q.diagram || ex.consumed.has(j) || b.isCaption(q)) continue;
                const mv = tokenize(q.runs, bare).find((x): x is Extract<Token, { k: 'move' }> => x.k === 'move' && x.num !== null);
                if (mv?.num != null) next = { num: mv.num, black: mv.black };
              }
              if (!(nearPlain && b.bridge(dPlacement, d.turn, next)) && nearSwapped && qSwapBridge && b.bridge(qSwapBridge, d.turn, next)) {
                dPlacement = qSwapBridge;
                if (dFen) dFen = dFen.replace(/^\S+/, qSwapBridge);
                qSwapMatchedActive = true;
              }
            }
          }
          if (sure && !qSwapMatchedActive && !same(b.mainTip) && !same(b.cursor) && !b.atPlacement(dPlacement, d.turn) && !(image && keep()) && !sidelineKeep()) {
            // (bypass: when the main line continues further down, the game waits and the diagram's variation
            // goes into an excerpt; on the first matching main-line move, reading returns to it)
            const more: BookParagraph[] = [];
            for (let j = pi + 1, textCount = 0; j < paragraphs.length && textCount < 16; j++) {
              if (ex.consumed.has(j)) continue;
              const q = paragraphs[j];
              if (q.heading) break;
              more.push(q);
              if (!q.diagram && q.text.trim()) textCount++;
            }
            let resumes = false;
            if (image && !suspended && b.mainResumes(more, d)) {
              flushProbe();
              if (!slots.has(b)) slots.set(b, games.length);
              suspended = { builder: b, gameChapter, chapterNo, chapterTitle, section, intro, introAlone, lastHeading };
              detour = true;
              builder = null;
              resumes = true;
            }
            if (!resumes && !theoryMain && !withPlayers.has(b) && !b.exercise && b.game.isStandardStart && b.game.root.children.length > 0) {
              flushProbe();
              const prevSlot = slots.get(b);
              slots.set(b, prevSlot !== undefined ? Math.min(prevSlot, games.length) : games.length);
              theoryMain = b;
              theoryMainAnchor = b;
              plainBlack = b.game.headers.Black;
              builder = null;
            }
            const fixedExPl = maybeSwapQueensForExcerpt(dPlacement, d.turn, nextExcerptParas(), bare);
            if (fixedExPl !== dPlacement) {
              dPlacement = fixedExPl;
              if (dFen) dFen = dFen.replace(/^\S+/, fixedExPl);
            }
            startPart(b, resumes ? undefined : dPlacement, resumes ? undefined : nextDiagramMoveNum());
          }
          if (sure && builder !== b) {
            (builder as Builder | null)?.startFrom(dPlacement, d.turn, dFen);
            if (builder) (builder as Builder).fromImage = image;
          }
          record();
        } else {
          // diagram after an image-diagram that has only text, without moves ("This is called the Ruy López..." below
          // its diagram and after the Sicilian diagram): the previous one stays its own game with its
          // text (otherwise the new position took the text of the previous diagram)
          const fixedExPl = maybeSwapQueensForExcerpt(dPlacement, d.turn, nextExcerptParas(), bare);
          if (fixedExPl !== dPlacement) {
            dPlacement = fixedExPl;
            if (dFen) dFen = dFen.replace(/^\S+/, fixedExPl);
          }
          const prev = builder as Builder | null;
          if (prev && prev.fromImage && !prev.exercise && prev.game.root.comment.trim() && trusted && !(image && floating) && prev.game.root.fen.split(' ')[0] !== dPlacement) startPart(prev, dPlacement, nextDiagramMoveNum());
          if (!builder) start(chapterName(), '');
          flushProbe();
          // (not a "floating" diagram: its position is elsewhere in the game)
          if (trusted && !(image && floating)) {
            (builder as Builder | null)?.startFrom(dPlacement, d.turn, dFen);
            if (builder) (builder as Builder).fromImage = image;
          }
          record();
        }
      }
      continue;
    }
    if (afterExercise && !p.heading && !/\d\s?\.\s?(?:\.\.\s?)?[KQRBNa-h¢£¤¥¦O0]/.test(p.text)) {
      // exercise prompt ("White to play and win"): comment at its start; other text without moves is dropped
      const cur = builder as Builder | null;
      if (cur?.exercise && cur.empty && QUESTION_RE.test(p.text)) cur.note(p.text.trim());
      continue;
    }
    if (p.heading) afterExercise = false;
    // "Variation Index" from image: its lines, labels and moves without prose, repeat
    // the chapter tree and their page numbers were lost; do not parse them (the index ends at the first
    // prose paragraph or the next heading)
    if (p.heading) varIndex = imageText && /^variation index$/i.test(p.text.trim());
    else if (varIndex && !p.diagram) {
      if (!/\b[A-Za-z]{4,}\b/.test(p.text.replace(/\b[A-Z]\d{0,3}\)/g, ''))) continue;
      varIndex = false;
    }
    // "Game 3" with "G.Greco ■ anonymous" / "Europe 1620" below it (not a heading)
    if (!p.heading && !p.diagram && gameChapter && waitChapterTitle && !inToc) {
      const pl = gamePlayers(p.text);
      if (pl) {
        startPlayers(pl, pi);
        continue;
      }
    }
    // "Game 4" followed by the players on separate lines, without a dash: the game headers
    const head = !p.heading && gameChapter && waitChapterTitle && !inToc ? gameHeadOf(p) : null;
    if (head) {
      commitTheoryMain();
      waitChapterTitle = false;
      chapterTitle = `${head.white} – ${head.black}`;
      start(pgnName(head.white), pgnName(head.black));
      withPlayers.add(builder!);
      const h = (builder as Builder | null)!.game.headers;
      if (head.site) h.Site = head.site;
      if (head.year) h.Date = `${head.year}.??.??`;
      if (head.whiteElo) h.WhiteElo = head.whiteElo;
      if (head.blackElo) h.BlackElo = head.blackElo;
      const runs = sliceRuns(p.runs, head.end);
      p = { ...p, runs, text: runs.map((r) => r.text).join(''), lineStarts: undefined };
    }
    // numbered full game inside a chapter: new game from the start, with its players
    const numbered = !head && !p.heading && !p.diagram && !inToc ? numberedGameHead(p, paragraphs[pi + 1], paragraphs[pi + 2], paragraphs[pi + 3], paragraphs[pi + 4], paragraphs[pi + 5], paragraphs[pi + 6]) : null;
    if (numbered) {
      commitTheoryMain();
      // (chapter theory waits: text after the games continues there)
      if (!suspended && !numberedRun && builder && !(builder as Builder).empty) {
        const theory = builder as Builder;
        flushProbe();
        if (!slots.has(theory)) slots.set(theory, games.length);
        suspended = { builder: theory, gameChapter, chapterNo, chapterTitle, section, intro, introAlone, lastHeading };
        builder = null;
      }
      numberedRun = true;
      // (also before the first chapter: the game starts here, not at the first line of moves with the book's title)
      started = true;
      start(pgnName(numbered.white), pgnName(numbered.black));
      withPlayers.add(builder!);
      const h = (builder as Builder | null)!.game.headers;
      if (numbered.site) h.Site = numbered.site;
      if (numbered.year) h.Date = `${numbered.year}.??.??`;
      if (numbered.event) h.Event = numbered.event;
      if (numbered.annotator) h.Annotator = numbered.annotator;
      pi += numbered.skip;
      const runs = sliceRuns(p.runs, numbered.end);
      p = { ...p, runs, text: runs.map((r) => r.text).join(''), lineStarts: undefined };
    }
    let text = p.text.replace(/\s+/g, ' ').trim();
    if (!text) continue;
    // Skip Table-of-Contents dot-leader lines ("... ....38 Part 3 ...", "....100 Part 6 ...") before they leak into comments
    if (TOC_DOT_LEADER_RE.test(text)) {
      const leaderHits = (text.match(/(?:(?:\.\s*){4,}|(?:\u2026\s*){2,})\s*\d{1,4}(?!\s*[.\u2026]\s*[KQRBNa-hO0])/g) ?? []).length;
      if (leaderHits >= 2 || !FIRST_MOVE_RE.test(normalizeBookText(text))) continue;
    }
    // 2nd-line defense: skip running opening-move page header repeated at top of >= 3 distinct pages
    const topKey = topOfPageKeys.get(pi);
    if (topKey && repeatedOpeningHeaderKeys.has(topKey) && (pi !== openingHeaderFirstPi.get(topKey) || (builder && !(builder as Builder).empty))) {
      continue;
    }
    // 2-line "White : Black :" player header (classic/descriptive books, heading or normal paragraph)
    const wbHead = !exercises && !inToc && !head && !numbered ? whiteBlackGameHead(paragraphs, pi) : null;
    if (wbHead && (waitChapterTitle || startsGameOrDiagram(wbHead.lastPi) || wbHead.end < p.text.length)) {
      commitTheoryMain();
      const prev = builder as Builder | null;
      const reuseEmpty = Boolean(prev && !prev.game.root.children.length && !prev.exercise && !withPlayers.has(prev));
      const leadComment = reuseEmpty ? prev!.game.root.comment : '';
      if (leadComment) prev!.game.root.comment = '';
      waitChapterTitle = false;
      started = true;
      chapterTitle = `${wbHead.white} - ${wbHead.black}`;
      start(pgnName(wbHead.white), pgnName(wbHead.black));
      if (leadComment) builder!.game.root.comment = leadComment;
      withPlayers.add(builder!);
      const h = builder!.game.headers;
      if (wbHead.site) h.Site = wbHead.site;
      if (wbHead.year) h.Date = `${wbHead.year}.??.??`;
      for (let k = pi + 1; k <= wbHead.lastPi; k++) ex.consumed.add(k);
      if (wbHead.end < p.text.length) {
        const runs = sliceRuns(p.runs, wbHead.end);
        p = { ...p, runs, text: runs.map((r) => r.text).join(''), lineStarts: undefined };
      } else {
        continue;
      }
    }
    // dotless move numbers: large main-line moves and subtitles ("Others:") are not headings
    if (bare && p.heading && (BARE_MOVE_HEAD_RE.test(normalizeBookText(text)) || text.endsWith(':'))) p = { ...p, heading: false };
    // image-based book: bold move line mid-game OCR'd as a heading ("8.exf5! gxf5",
    // "26...fxg6 27.♕xg6 hxg6", "g6 36.♖e6 ♕xg3†") is moves, not a section; not a title with words ("6.♘a4 and 6.♘b3", "10.♖e1 Introduction")
    // (not between two titles: second line of the chapter title, "7.0-0 e5 Sidelines" / "8.e3" / "Variation Index")
    const titled = (dir: 1 | -1, words: boolean) => {
      for (let k = pi + dir; k >= 0 && k < paragraphs.length; k += dir) {
        const q = paragraphs[k];
        if (!q.diagram && !q.text.trim()) continue;
        return !!q.heading && !q.diagram && (!words || !midMoveHead(q.text));
      }
      return false;
    };
    if (!bare && !ocrText && p.heading && imageText && midMoveHead(text) && !(titled(-1, true) && titled(1, false))) p = { ...p, heading: false };
    // chapter with "Variation Index" (`variationIndexFrame`): the chapter's opening move sequence from move 1 ("1.d4 ♘f6 2.♘f3 g6
    // 3.g3 ♗g7 4.♗g2 0-0 5.0-0", above the first diagram) is moves, not a section (the title already belongs to the chapter):
    // otherwise it was not played and the whole chapter started from the diagram, without a tree from the start
    if (framed && p.heading && /^1\s?\.\s?\S/.test(normalizeBookText(text)) && !/(?<![\p{L}\d])\p{L}{3,}(?![\p{L}\d])/u.test(normalizeBookText(text).replace(/[KQRBN-]/g, ' '))) p = { ...p, heading: false };
    // prose with bold moves read as a heading ("Equality results from: 22.♘fd5 ♘xd5 23.♘xd5"): not a section name
    if (!bare && !ocrText && p.heading && imageText && /^[^:\d]{3,40}:\s*\d{1,3}\s?\.\s?\S/.test(normalizeBookText(text))) p = { ...p, heading: false };
    // image-based book: structural cleanup of false headings (repeated watermark across ≥3 pages,
    // garbage/symbols without ≥2 regular letters, or a lowercase line mid-text not continuing a title)
    if (!bare && !ocrText && p.heading && imageText) {
      const normH = normalizeBookText(text);
      const hasMoves = /\d\s?\.(?:\s?\.\.\.?)?\s?(?:\S*[a-h][1-8]|[O0]-[O0])|\d\s?[O0]-[O0]/.test(normH);
      const letters = text.match(/[\p{Script=Latin}\p{Script=Greek}\p{Script=Cyrillic}]/gu)?.length ?? 0;
      const nonSpace = text.replace(/\s/g, '').length;
      if (text.length < 25 && !hasMoves && repeatedHeadKeys.has(imgHeadKey(text))) continue;
      if (!LABEL_RE.test(text) && !hasMoves && (letters < 2 || letters < nonSpace * 0.5 || !/[\p{Script=Latin}\p{Script=Greek}\p{Script=Cyrillic}]{2}/u.test(text))) continue;
      if (/^\p{Ll}/u.test(text) && !LABEL_RE.test(text) && pi !== lastRealHeadPi + 1) p = { ...p, heading: false };
      else if (hasMoves && repeatedHeadKeys.size) {
        const stripped = text.replace(/\s+\S+$/, (w) => (repeatedHeadKeys.has(imgHeadKey(w)) ? '' : w));
        if (stripped !== text && midMoveHead(stripped)) p = { ...p, heading: false, text: stripped, runs: [{ text: stripped, main: true }] };
      }
    }
    if (ocrText && !p.heading && !p.diagram) {
      if (shortLine(text) && (headCount.get(headKey(text)) ?? 0) >= 4) continue;
    }
    if (!bare && p.heading && ocrText) {
      // OCR book: the chapter's initial line in large text ("1.d4 Nf6 2.c4 g6") is main-line
      // moves; a diagram read as text ("k:fj;;;:%t") is not a title
      // and a section with moves ("A) 6.b4?!") is a label inside the chapter game (not a new game from the
      // start); repeated page headers ("Lines without c4") are stripped
      const norm = normalizeBookText(text);
      const moves = /\d\s?\.(?:\s?\.\.\.?)?\s?(?:\S*[a-h][1-8]|[O0]-[O0])|\d\s?[O0]-[O0]/.test(norm);
      if (MOVE_HEAD_RE.test(norm) || (LABEL_RE.test(text) && moves)) p = { ...p, heading: false, runs: p.runs.map((r) => ({ ...r, main: true })) };
      else if (/�/.test(text) || (!LABEL_RE.test(text) && !moves && (text.match(/\p{L}/gu)?.length ?? 0) < text.replace(/\s/g, '').length * 0.6)) continue;
      else if (!/^variation index$/i.test(text) && (headCount.get(headKey(text)) ?? 0) >= 4) continue;
    }
    // digital/image theoretical subsection heading ("A) 5.d4", "A1) 9.Nc3", "A1a) 10.0-0-0?!", "A1b) 10.Nde2")
    // inside an active chapter/theory tree when the following text does NOT restart from move 1: treat as labeled moves
    if (!bare && p.heading && !ocrText && LABEL_RE.test(text)) {
      const norm = normalizeBookText(text);
      const hasLabeledMoves = /\d\s?\.(?:\s?\.\.\.?)?\s?(?:\S*[a-h][1-8]|[O0]-[O0])|\d\s?[O0]-[O0]/.test(norm);
      if (hasLabeledMoves && !restarts(pi) && ((builder && !(builder as Builder).empty) || suspended)) {
        p = { ...p, heading: false, runs: p.runs.map((r) => ({ ...r, main: true })) };
      }
    }
    const PURE_CONTENTS_RE = /^(?:(?:table\s+of\s+)?contents|περιεχόμενα|πίνακας\s+περιεχομένων)$/i;
    const TOC_DOT_PAGE_RE = /(?:\.\s*\.|\u2026)\s*\d{1,4}\s*$/;
    const TOC_PART_LINE_RE = /^(?:part|chapter|μέρος|teil)\s+[IVXLC\d]+\b.*(?:(?:\.\s*\.|\u2026)\s*\d{1,4}|\s\d{1,4})\s*$/i;
    const isTocEntryLine = (s: string): boolean =>
      TOC_DOT_PAGE_RE.test(s) ||
      TOC_DOT_LEADER_RE.test(s) ||
      TOC_PART_LINE_RE.test(s) ||
      (s.length <= 70 &&
        /^(?:quick\s+repertoire|step\s+by\s+step|complete\s+games|illustrative\s+games|model\s+games|annotated\s+games|introduction|preface|bibliography|index|symbols|explanation)\b.*\s\d{1,4}\s*$/i.test(
          s,
        ));
    const hasTocPageNum = TOC_DOT_PAGE_RE.test(text) || TOC_DOT_LEADER_RE.test(text) || TOC_PART_LINE_RE.test(text);
    const openingTocHead =
      !inToc && !chapterNo && games.length <= 2 && p.page <= 12 && text.length <= 32 && PURE_CONTENTS_RE.test(text);
    let openingPartToc = false;
    if (!inToc && !chapterNo && games.length <= 2 && p.page <= 12 && TOC_PART_LINE_RE.test(text)) {
      let consecToc = 0;
      let consecPartToc = 0;
      for (let j = pi; j < paragraphs.length && consecToc < 6; j++) {
        const q = paragraphs[j];
        if (q.diagram) break;
        const qt = q.text.replace(/\s+/g, ' ').trim();
        if (!qt) continue;
        if (TOC_PART_LINE_RE.test(qt)) {
          consecToc++;
          consecPartToc++;
        } else if (isTocEntryLine(qt)) {
          consecToc++;
        } else {
          break;
        }
      }
      if (consecPartToc >= 3 || (consecPartToc >= 2 && consecToc >= 3)) openingPartToc = true;
    }
    const backIndexHead =
      !inToc &&
      p.page > 15 &&
      p.page >= lastBookPage - 20 &&
      text.length <= 50 &&
      /^index\s+of\s+(?:games|players|variations|openings|names)\s*$/i.test(text);
    if ((p.heading && TOC_RE.test(text)) || openingTocHead || openingPartToc || backIndexHead) {
      // table of contents: at the start of the book up to the first chapter, at the end until the end
      if (openingTocHead || openingPartToc || backIndexHead) {
        if (builder || suspended || theoryMain) {
          finalize();
          finish();
        }
      }
      inToc = true;
      tocPage = p.page;
      tocIsIndex = backIndexHead || (!openingTocHead && !openingPartToc && /index of|bibliography/i.test(text));
      continue;
    }
    const isBackToc = isBackMatterToc();
    const THEORY_SUBHEAD_RE = /^(?:quick\s+repertoire|step\s+by\s+step|complete\s+games|illustrative\s+games|model\s+games|annotated\s+games|theory\s+summary|main\s+lines)$/i;
    // book without "Chapter N" headings: the table of contents is no more than 6 pages;
    // also exit front-matter TOC cleanly once a later page has no TOC entries and starts real body content / Part 1
    if (inToc && !isBackToc) {
      if (p.page - tocPage > 6) {
        inToc = false;
      } else if (p.page > tocPage && !hasTocPageNum && !isTocEntryLine(text)) {
        let pageHasToc = false;
        let pageHasBody = false;
        let pageNumEndCount = 0;
        let seenOnPage = 0;
        for (let j = pi; j < paragraphs.length && paragraphs[j].page === p.page && seenOnPage < 14; j++) {
          const q = paragraphs[j];
          if (q.diagram) {
            pageHasBody = true;
            continue;
          }
          const qt = q.text.replace(/\s+/g, ' ').trim();
          if (!qt) continue;
          seenOnPage++;
          if (isTocEntryLine(qt)) {
            pageHasToc = true;
            break;
          }
          const qNorm = normalizeBookText(qt);
          const hasMove = /\d\s*\.\s*(?:\.\.\.)?\s*(?:[KQRBNW\uE100-\uF8FFa-h]|O-O|0-0)/.test(qNorm);
          if (hasMove) {
            pageHasBody = true;
          } else if (qt.length <= 70 && /\s\d{1,3}$/.test(qt) && !/\b(?:1[5-9]|20)\d\d$/.test(qt)) {
            pageNumEndCount++;
          } else if (qt.length <= 45 && THEORY_SUBHEAD_RE.test(qt) && qt === qt.toUpperCase() && /[A-Z]/.test(qt)) {
            pageHasBody = true;
          } else if (qt.length >= 85 && /[.!?]$/.test(qt)) {
            pageHasBody = true;
          }
        }
        if (pageHasToc || (!pageHasBody && pageNumEndCount >= 2)) {
          tocPage = p.page;
        } else {
          const isCleanPart1 =
            text.length <= 70 &&
            !/\d\s?\.\s?(?:\.\.\.)?\s?[KQRBNa-hO0]/.test(text) &&
            /^(?:part|μέρος|teil)\s+(?:1|I)\b(?:\s*[:.\-\u2013\u2014]?\s*.*)?$/i.test(text);
          if (pageHasBody) {
            inToc = false;
          } else if (isCleanPart1 || (tocIsIndex && p.heading && !TOC_RE.test(text))) {
            let hasTocAhead = false;
            let checked = 0;
            for (let j = pi + 1; j < paragraphs.length && checked < 6; j++) {
              const q = paragraphs[j];
              if (q.diagram) break;
              const qt = q.text.replace(/\s+/g, ' ').trim();
              if (!qt) continue;
              checked++;
              if (isTocEntryLine(qt)) {
                hasTocAhead = true;
                break;
              }
            }
            if (!hasTocAhead) inToc = false;
          }
        }
      }
    }
    const isTheorySubhead = (s: string): boolean =>
      s.length <= 45 &&
      THEORY_SUBHEAD_RE.test(s) &&
      ((s === s.toUpperCase() && /[A-Z]/.test(s)) || (chapterNo !== '' && /^Part\s+\d/i.test(chapterTitle)));
    // Inline "Part N 1.e4 ..." (moves on the same line after Part N) or trailing "... Part N" on the same page
    // as a preceding THEORY_SUBHEAD ("QUICK REPERTOIRE"): update Part number without losing the moves on the line.
    if (!inToc && !hasTocPageNum) {
      const leadPartMoves = /^(?:part|μέρος|teil)\s+(\d{1,2})(?:\s*[:.\-\u2013\u2014]?\s+)(?=\d{1,3}\s*\.)/i.exec(text);
      const trailPartMoves =
        !leadPartMoves &&
        p.page === lastSubheadPage &&
        lastSubheadLabel !== '' &&
        lastSubheadDiags === 0 &&
        lastSubheadParas <= 1 &&
        (!builder || !withPlayers.has(builder))
          ? /\s+(?:part|μέρος|teil)\s+(\d{1,2})\s*$/i.exec(text)
          : null;
      if (leadPartMoves) {
        const partNo = leadPartMoves[1];
        const sameSubPage =
          p.page === lastSubheadPage &&
          lastSubheadLabel !== '' &&
          lastSubheadDiags === 0 &&
          lastSubheadParas <= 1 &&
          (!builder || !withPlayers.has(builder));
        if (sameSubPage) {
          chapterNo = partNo;
          gameChapter = false;
          chapterTitle = `Part ${partNo} - ${lastSubheadLabel}`;
          waitPartTitle = false;
          started = true;
          seenSubheadsForPart.clear();
          seenSubheadsForPart.add(lastSubheadLabel.toLowerCase());
          lastTheorySubheadPage = p.page;
          if (/^(?:Quick Repertoire|Step by Step|Theory Summary|Main Lines)$/i.test(lastSubheadLabel)) {
            hasTheorySubSections = true;
          }
          if (builder) {
            (builder as Builder).game.headers.White = chapterTitle;
            (builder as Builder).game.headers.Round = `${partNo}.${section || 1}`;
          }
          lastSubheadPage = -1;
          lastSubheadLabel = '';
        } else {
          clearConclusion();
          finalize();
          finish();
          closeChapter();
          outer = null;
          suspended = null;
          detour = false;
          numberedRun = false;
          lastSubheadPage = -1;
          lastSubheadLabel = '';
          seenSubheadsForPart.clear();
          lastTheorySubheadPage = -1;
          chapterNo = partNo;
          gameChapter = false;
          chapterTitle = `Part ${partNo}`;
          plainBlack = '';
          section = 0;
          exercises = false;
          waitPartTitle = false;
          started = true;
          hasTheorySubSections = true;
        }
        const rawLead = /^\s*(?:part|μέρος|teil)\s+\d{1,2}(?:\s*[:.\-\u2013\u2014]?\s+)/i.exec(p.text);
        if (rawLead) {
          const runs = sliceRuns(p.runs, rawLead[0].length);
          const nextText = runs.map((r) => r.text).join('');
          p = { ...p, heading: false, runs, text: nextText, lineStarts: undefined };
          text = nextText.replace(/\s+/g, ' ').trim();
        }
      } else if (trailPartMoves) {
        const partNo = trailPartMoves[1];
        const rawTrail = /\s+(?:part|μέρος|teil)\s+\d{1,2}\s*$/i.exec(p.text);
        if (rawTrail && rawTrail.index > 0) {
          chapterNo = partNo;
          gameChapter = false;
          chapterTitle = `Part ${partNo} - ${lastSubheadLabel}`;
          waitPartTitle = false;
          started = true;
          seenSubheadsForPart.clear();
          seenSubheadsForPart.add(lastSubheadLabel.toLowerCase());
          lastTheorySubheadPage = p.page;
          if (/^(?:Quick Repertoire|Step by Step|Theory Summary|Main Lines)$/i.test(lastSubheadLabel)) {
            hasTheorySubSections = true;
          }
          if (builder) {
            (builder as Builder).game.headers.White = chapterTitle;
            (builder as Builder).game.headers.Round = `${partNo}.${section || 1}`;
          }
          lastSubheadPage = -1;
          lastSubheadLabel = '';
          const runs = runsUpTo(p.runs, rawTrail.index);
          const nextText = runs.map((r) => r.text).join('');
          p = { ...p, heading: false, runs, text: nextText, lineStarts: undefined };
          text = nextText.replace(/\s+/g, ' ').trim();
        }
      }
    }
    const isShortPartLine =
      !inToc &&
      !hasTocPageNum &&
      text.length <= 70 &&
      !/\d\s?\.\s?(?:\.\.\.)?\s?[KQRBNa-hO0]/.test(text) &&
      (p.heading
        ? PART_RE.test(text)
        : text.length <= 55 &&
          !/[.?!]$/.test(text) &&
          /^part\s+\d{1,2}\b/i.test(text) &&
          !/^part\s+\d{1,2}\s+(?:of|is|was|will|can|shows|deals|covers|contains)\b/i.test(text));
    if (isShortPartLine) {
      const pm = /^(?:part|μέρος|teil)\s+([IVXLC\d]+)\b(?:\s*[:.\-\u2013\u2014]?\s*(.*))?$/i.exec(text);
      const partNo = pm?.[1] ?? '';
      const partRest = (pm?.[2] ?? '').trim();
      // Same-page 2-frame layout: THEORY_SUBHEAD ("QUICK REPERTOIRE") immediately before "PART N"
      // with <= 1 move paragraph and 0 diagrams between them -> rename the active builder instead of splitting it.
      if (
        p.page === lastSubheadPage &&
        lastSubheadLabel !== '' &&
        lastSubheadDiags === 0 &&
        lastSubheadParas <= 1 &&
        partNo !== '' &&
        (!builder || !withPlayers.has(builder))
      ) {
        chapterNo = partNo;
        gameChapter = false;
        chapterTitle = `Part ${partNo} - ${lastSubheadLabel}`;
        waitPartTitle = false;
        started = true;
        seenSubheadsForPart.clear();
        seenSubheadsForPart.add(lastSubheadLabel.toLowerCase());
        lastTheorySubheadPage = p.page;
        if (/^(?:Quick Repertoire|Step by Step|Theory Summary|Main Lines)$/i.test(lastSubheadLabel)) {
          hasTheorySubSections = true;
        }
        if (builder) {
          (builder as Builder).game.headers.White = chapterTitle;
          (builder as Builder).game.headers.Round = `${partNo}.${section || 1}`;
        }
        lastSubheadPage = -1;
        lastSubheadLabel = '';
        continue;
      }
      clearConclusion();
      finalize();
      finish();
      closeChapter();
      outer = null;
      suspended = null;
      detour = false;
      numberedRun = false;
      lastSubheadPage = -1;
      lastSubheadLabel = '';
      seenSubheadsForPart.clear();
      lastTheorySubheadPage = -1;
      chapterNo = partNo;
      gameChapter = false;
      chapterTitle = partNo ? (partRest ? `Part ${partNo} - ${partRest}` : `Part ${partNo}`) : text;
      plainBlack = '';
      section = 0;
      exercises = false;
      waitPartTitle = !partRest;
      started = true;
      hasTheorySubSections = true;
      continue;
    }
    if (!inToc && isTheorySubhead(text)) {
      clearConclusion();
      finalize();
      finish();
      closeChapter();
      outer = null;
      suspended = null;
      detour = false;
      numberedRun = false;
      waitPartTitle = false;
      const subLabel = text
        .trim()
        .replace(/\s+/g, ' ')
        .toLowerCase()
        .replace(/\b\w/g, (c) => c.toUpperCase())
        .replace(/\b(By|Of|In|To|And)\b/g, (w) => w.toLowerCase());
      const subKind = subLabel.toLowerCase();
      // If OCR dropped "PART N+1", auto-increment numeric chapterNo when a new "Quick Repertoire" starts
      // on a later page after we already saw Complete/Illustrative/Model Games (or both Quick Repertoire + Step by Step).
      const finishedPrevPart =
        seenSubheadsForPart.has('complete games') ||
        seenSubheadsForPart.has('illustrative games') ||
        seenSubheadsForPart.has('model games') ||
        seenSubheadsForPart.has('annotated games') ||
        (seenSubheadsForPart.has('step by step') && seenSubheadsForPart.has('quick repertoire'));
      if (subKind === 'quick repertoire' && /^\d+$/.test(chapterNo) && p.page > lastTheorySubheadPage && finishedPrevPart) {
        chapterNo = String(Number(chapterNo) + 1);
        seenSubheadsForPart.clear();
      }
      seenSubheadsForPart.add(subKind);
      lastTheorySubheadPage = p.page;
      gameChapter = false;
      exercises = false;
      plainBlack = '';
      chapterTitle = chapterNo ? `Part ${chapterNo} - ${subLabel}` : subLabel;
      started = true;
      lastSubheadPage = p.page;
      lastSubheadLabel = subLabel;
      lastSubheadParas = 0;
      lastSubheadDiags = 0;
      if (/^(?:Quick Repertoire|Step by Step|Theory Summary|Main Lines)$/i.test(subLabel)) {
        hasTheorySubSections = true;
      }
      continue;
    }
    if (p.heading && waitPartTitle && chapterOf(text) === null) {
      if (chapterNo && !isTheorySubhead(text)) {
        chapterTitle = `Part ${chapterNo} - ${text}`;
      }
      waitPartTitle = false;
      continue;
    }
    // books with one game per section "Game 7" or "♖ GAME ONE ♜": this is also a chapter, even if not a heading
    // (also "Game 10 A.White ■ B.Black City 2002" on one line, from image: the dash was read as "■")
    // Guard standalone non-heading "Game N" (e.g. stray cross-reference or split running header "Game 63") against opening bogus chapters.
    const standaloneBareGame = !p.heading && /^game\s+(\d{1,3})$/i.exec(text);
    const gameWordNo = !standaloneBareGame && text.length <= 36 ? gameWordOf(text) : null;
    const bareGameOk = (() => {
      if (!standaloneBareGame) return false;
      const gn = Number(standaloneBareGame[1]);
      if (gn === 1 || (lastGameChapterNo > 0 && gn > lastGameChapterNo && gn <= lastGameChapterNo + 5)) return true;
      let checked = 0;
      for (let k = pi + 1; k < paragraphs.length && checked < 2; k++) {
        if (paragraphs[k].diagram) break;
        const nt = paragraphs[k].text.replace(/\s+/g, ' ').trim();
        if (!nt) continue;
        checked++;
        if (
          gamePlayers(nt) !== null ||
          PLAYERS_RE.test(nt) ||
          headPlayers(nt, k) !== null ||
          (nt.length <= 80 && !/\d\s*\./.test(nt) && /^[^-\u2013\u2014]{2,35}\s+[-\u2013\u2014]\s+[^-\u2013\u2014]{2,35}$/.test(nt))
        ) {
          return true;
        }
      }
      return false;
    })();
    const gameNo =
      gameWordNo ??
      (p.heading || bareGameOk || GAME_LINE_RE.test(text.replace(/\s*■\s*/g, ' ■ ')) || (/^game\s+\d{1,3}\s/i.test(text) && gamePlayers(text.replace(GAME_RE, '')) !== null)
        ? (GAME_RE.exec(text)?.[1] ?? null)
        : null);
    const sectionNo = p.heading && SECTION_HEAD_RE ? (SECTION_HEAD_RE.exec(text)?.[1] ?? null) : null;
    // "Chapter One" in bold but not a heading (from image), with the title below it as a heading ("1 e4 e5")
    const titleNext = paragraphs[pi + 1]?.heading && !paragraphs[pi + 1].diagram ? paragraphs[pi + 1] : null;
    const chapterLine = !p.heading && text.length <= 24 && /^chapter\s+[\w-]+$/i.test(text) && titleNext !== null;
    const chapter = gameNo ?? sectionNo ?? (p.heading || chapterLine ? chapterOf(text) : null);
    // (in back-matter indexes, "Chapter N" entries are a list, not chapters)
    if (chapter !== null && inToc && isBackToc) continue;
    if (chapter !== null) {
      inToc = false;
      waitPartTitle = false;
      lastSubheadPage = -1;
      lastSubheadLabel = '';
      // (the previous chapter's "Conclusion" ends here, even if "GAME 3" is not a heading)
      clearConclusion();
      const theory = builder as Builder | null;
      if (gameNo !== null && (!gameChapter || theory?.section || theory?.game === intro) && !exercises && theory && !theory.exercise && theory.labelNames.size && theory.game.root.children.length) {
        finalize();
        flushProbe();
        if (!slots.has(theory)) slots.set(theory, games.length);
        suspended = { builder: theory, gameChapter, chapterNo, chapterTitle, section, intro, introAlone, lastHeading };
        builder = null;
      } else if (gameNo === null || detour || suspended?.gameChapter) {
        finalize();
      } else {
        commitTheoryMain();
      }
      finish();
      closeChapter(gameNo !== null);
      // (the book chapter; for sections between "Game N" games, see below)
      if (gameNo === null) {
        outer = null;
        seenSubheadsForPart.clear();
        lastTheorySubheadPage = -1;
      } else if (!gameChapter) outer = { no: chapterNo, title: chapterTitle, section };
      chapterNo = chapter;
      gameChapter = gameNo !== null;
      if (gameChapter) {
        const gn = Number(gameNo);
        if (Number.isFinite(gn) && gn > 0) lastGameChapterNo = gn;
      }
      chapterTitle = sectionNo !== null ? text : gameWordNo !== null ? '' : text.replace(gameChapter ? GAME_RE : CHAPTER_RE, '').replace(/^[\s–:-]+/, '').trim();
      if (chapterLine && !chapterTitle && titleNext) {
        chapterTitle = titleNext.text.replace(/\s+/g, ' ').trim();
        ex.consumed.add(pi + 1);
      }
      waitChapterTitle = !chapterTitle;
      section = 0;
      exercises = false;
      started = true;
      const pl = gameChapter && chapterTitle ? gamePlayers(chapterTitle) : null;
      const singleLinePair =
        !pl && gameChapter && chapterTitle
          ? /^(.+?)(?:\s+[-\u2013\u2014]\s+|\s*[\u2013\u2014]\s*)(.+)$/.exec(chapterTitle)
          : null;
      const validSinglePair =
        singleLinePair &&
        !MARKED_NON_PLAYER_WORD_RE.test(singleLinePair[1].trim().split(/\s+/)[0] ?? '') &&
        !MARKED_NON_PLAYER_WORD_RE.test(singleLinePair[2].trim().split(/\s+/)[0] ?? '');
      if (pl) startPlayers(pl, pi);
      else if (validSinglePair && singleLinePair) {
        start(pgnName(singleLinePair[1].trim()), pgnName(singleLinePair[2].trim()));
        withPlayers.add(builder!);
      } else if (!waitChapterTitle) {
        exercises = /exercis|ασκήσ|aufgab|test your/i.test(chapterTitle);
        start(chapterName(), exercises ? 'Ασκήσεις' : 'Εισαγωγή', !gameChapter);
        titleOpen = bare;
        // ("Chapter two" with a two-line title below it, "How to Start the Game with the" / "White Pieces": the
        // second line continues the first, which was read together with "Chapter two")
        headTitle = chapterLine ? { kind: 'chapter', pi: pi + 1, text: chapterTitle } : { kind: 'chapter', pi, text };
        lastRealHeadPi = headTitle.pi;
      }
      continue;
    }
    if (inToc) continue;
    // variation index with page numbers at the start of the chapter ("A2) 7.cxd5 Nxd5 8.Qb3 216"): neither
    // moves nor labels (the index's "B)" is not section B yet), plus tabular ECO/variation-tree pages
    if (indexEntry(pi) || varTableSkipped.has(pi)) continue;
    if (p.heading && waitChapterTitle && gameChapter && !inToc) {
      const pl = gamePlayers(text);
      if (pl) {
        startPlayers(pl, pi);
        continue;
      }
    }
    if (p.heading && waitChapterTitle && !markedPlayerHead(text) && !CONCLUSION_RE.test(text) && !/^\d{1,3}\.?$/.test(text) && !isMoveChainHeading(text)) {
      chapterTitle = text;
      waitChapterTitle = false;
      exercises = /exercis|ασκήσ|aufgab|test your/i.test(chapterTitle);
      // "Game 7" followed by "PlayerA - PlayerB" (with spaced or unspaced dash): the game's players
      const players = gameChapter ? /^(.+?)(?:\s+[-\u2013\u2014]\s+|\s*[\u2013\u2014]\s*)(.+)$/.exec(chapterTitle) : null;
      // (the chapter's intro read before its title, a "Contents" box beside "CHAPTER 2": that game, still without
      // moves, takes the title, instead of staying "2." with the title starting an empty game of its own)
      const intro = builder as Builder | null;
      if (!players && intro?.empty && intro.game.headers.White === `${chapterNo}.`) {
        intro.game.headers.White = chapterName();
        intro.game.headers.Black = exercises ? 'Ασκήσεις' : 'Εισαγωγή';
        titleOpen = bare;
        headTitle = { kind: 'chapter', pi, text };
        lastRealHeadPi = pi;
        continue;
      }
      if (players) {
        start(players[1].trim(), players[2].trim());
        withPlayers.add(builder!);
      } else start(chapterName(), exercises ? 'Ασκήσεις' : 'Εισαγωγή', !gameChapter);
      titleOpen = bare && !players;
      if (!players) {
        headTitle = { kind: 'chapter', pi, text };
        lastRealHeadPi = pi;
      }
      continue;
    }
    // two-line title: "Ready for the pole position:" / "The Grand Prix Attack against the Sicilian"
    const open = builder as Builder | null;
    if (p.heading && !bare && headTitle && pi === headTitle.pi + 1 && open?.empty && (!open.game.root.comment || headTitle.kind === 'chapter') && titleGoesOn(headTitle.text, text)) {
      const sep = /[\p{L}\d]-$/u.test(headTitle.text) ? '' : ' ';
      if (headTitle.kind === 'chapter') {
        chapterTitle = `${chapterTitle}${sep}${text}`;
        open.game.headers.White = chapterName();
      } else {
        open.game.headers.Black = `${open.game.headers.Black}${sep}${text}`;
        lastHeading = open.game.headers.Black;
      }
      headTitle = { kind: headTitle.kind, pi, text };
      lastRealHeadPi = pi;
      continue;
    }
    // dotless move numbers: two-line title ("Advance Variation: Introduction and" / "Traditional Lines")
    const current = builder as Builder | null;
    if (p.heading && titleOpen && current) {
      chapterTitle = `${chapterTitle} ${text}`;
      current.game.headers.White = chapterName();
      continue;
    }
    titleOpen = false;
    if (SKIP_RE.test(text)) {
      const curB = builder as Builder | null;
      if (
        curB &&
        !curB.game.headers.Exercise &&
        (/^show\/hide(?:\s+solution)?$/i.test(text) ||
          (/^solution$/i.test(text) &&
            (exercises ||
              /\bexercise\b/i.test(`${curB.game.headers.White ?? ''} ${curB.game.headers.Black ?? ''}`) ||
              /(?:■|\b(?:white|black)\s+to\s+move\b)/i.test(curB.game.root.comment))))
      ) {
        curB.game.headers.Exercise = String(++inlineExerciseNo);
        if (!curB.game.isStandardStart || curB.hasLazyFen) curB.exercise = true;
      }
      continue;
    }
    // "Conclusion" (centered title or heading): text up to the next heading is the chapter's
    // conclusion, at the end of the main line, and any moves it mentions stay text (used to split into fragments, one per
    // move mentioned)
    const open2 = builder as Builder | null;
    if (CONCLUSION_RE.test(text) && (p.heading || p.centered || text.length < 20) && open2 && !open2.empty && !open2.exercise) {
      conclusion = text.replace(/[.:]$/, '');
      conclusionParas = 0;
      conclusionChars = 0;
      continue;
    }
    if (conclusion !== null && open2 && !p.heading) {
      const normConc = normalizeBookText(text);
      const numMovesInPara = (normConc.match(/\b\d{1,3}\s*(?:\.{1,3}|\u2026)\s*(?:[KQRBNW\u2654-\u265F\uE000-\uF8FFa-h]|O-O|0-0)/g) ?? []).length;
      const startsMove1Game = /(?:^|\s)1\s*(?:\.\s*|\s+)(?:e4|d4|c4|Nf3|Nc3|g3|b3|f4|c3|d3|e3)\b/.test(normConc);
      const startsNewStructure =
        numMovesInPara >= 4 ||
        startsMove1Game ||
        LABEL_RE.test(text) ||
        SECTION_RE.test(text) ||
        /^(?:part|chapter|section|game)\s+[IVXLC\d]+\b/i.test(text) ||
        (text.length <= 100 && (PLAYERS_RE.test(text) || markedPlayerHead(text) !== null)) ||
        (imageText && !exercises && !bare && text.length <= 80 && exampleHead(pi, text) !== null) ||
        ((conclusionParas >= 4 || conclusionChars >= 1500) && numMovesInPara >= 1);
      if (startsNewStructure) {
        clearConclusion();
      } else {
        open2.noteEnd(normalizeBookText(conclusion ? `${conclusion}: ${text}` : text));
        conclusion = '';
        conclusionParas++;
        conclusionChars += text.length;
        continue;
      }
    }
    // book game: "Kochiev - Ivanov USSR 1976" and moves from move 1 (place/year also on the next
    // line: "Club Match 1988"); its diagrams stay inside it
    // image-based book: diagram example with its players ("8. White - Black" / "City Year" /
    // diagram): new game with the players (was parsed as a section name or comment of the previous one)
    const example = imageText && !exercises && !bare && text.length <= 80 ? exampleHead(pi, text) : null;
    if (example) {
      const prev = builder as Builder | null;
      const activeTheory =
        prev &&
        prev.game.isStandardStart &&
        !prev.empty &&
        !prev.exercise &&
        !withPlayers.has(prev) &&
        !gameChapter &&
        (hasTheorySubSections || /\b(?:Quick Repertoire|Step by Step|Theory Summary|Main Lines)\b/i.test(chapterTitle) || prev.labelNames.size > 0);
      if (!theoryMain && activeTheory && prev) {
        flushProbe();
        if (!slots.has(prev)) slots.set(prev, games.length);
        theoryMain = prev;
        theoryMainAnchor ??= prev;
        theoryMainPausedForExample = true;
        builder = null;
      } else if (theoryMain) {
        theoryMainPausedForExample = true;
      }
      const curPrev = builder as Builder | null;
      const lead = curPrev && !curPrev.game.root.children.length && !curPrev.exercise ? curPrev.game.root.comment : '';
      if (lead) curPrev!.game.root.comment = '';
      started = true;
      start(pgnName(example.white), pgnName(example.black));
      if (lead) builder!.game.root.comment = lead;
      withPlayers.add(builder!);
      builder!.isPlayerGame = true;
      const h = builder!.game.headers;
      h.Event = chapterName();
      if (example.site) h.Site = example.site;
      h.Date = `${example.year}.??.??`;
      ex.consumed.add(example.at);
      continue;
    }
    // EPUB/digital marked example player header: "▶ 17.1 PlayerA - PlayerB", "▶ 17.2 A.PlayerA - PlayerB"
    // Run before `decimalExampleHead` so multi-word particles ("Van den Berg") and 2-letter initials ("An.Mercer") parse cleanly.
    const markedPl = !exercises && !inToc && text.length <= 100 ? markedPlayerHead(text) : null;
    if (markedPl) {
      if (detour && suspended) finalize();
      commitTheoryMain();
      let site = markedPl.site;
      let year = markedPl.year;
      if (!year) {
        const { ni, next } = nextLine(pi);
        const nextYear = siteOf(next);
        if (nextYear) {
          site = site || nextYear[1].trim();
          year = nextYear[2];
          ex.consumed.add(ni);
        }
      }
      const prev = builder as Builder | null;
      const lead = prev && !prev.game.root.children.length && !prev.exercise ? prev.game.root.comment : '';
      if (lead) prev!.game.root.comment = '';
      started = true;
      start(pgnName(markedPl.white), pgnName(markedPl.black));
      if (lead) builder!.game.root.comment = lead;
      withPlayers.add(builder!);
      const h = builder!.game.headers;
      h.Event = chapterName();
      if (markedPl.num) h.Round = markedPl.num;
      if (site) h.Site = site;
      if (year) h.Date = `${year}.??.??`;
      continue;
    }
    const decEx = !exercises && !inToc && !bare && text.length <= 100 ? decimalExampleHead(pi, text) : null;
    if (decEx) {
      if (detour && suspended) finalize();
      commitTheoryMain();
      const prev = builder as Builder | null;
      const lead = prev && !prev.game.root.children.length && !prev.exercise ? prev.game.root.comment : '';
      if (lead) prev!.game.root.comment = '';
      started = true;
      start(pgnName(decEx.white), pgnName(decEx.black));
      if (lead) builder!.game.root.comment = lead;
      withPlayers.add(builder!);
      const h = builder!.game.headers;
      h.Event = chapterName();
      h.Round = decEx.num;
      if (decEx.site) h.Site = decEx.site;
      if (decEx.year) h.Date = `${decEx.year.slice(0, 4)}.??.??`;
      continue;
    }
    const fixedYearText = fixSplitYear(text);
    const MODEL_GAME_WITH_YEAR_RE = new RegExp(
      String.raw`^((?:(?:[A-Z]\.\s?){1,2}|[A-Z][\p{L}'.]+\s)?${PLAYER_PARTICLE_SRC}[A-Z][\p{L}'-]{2,22}(?:\s[A-Z][\p{L}'-]{2,18})?)\s*[—–-]\s*((?:(?:[A-Z]\.\s?){1,2})?${PLAYER_PARTICLE_SRC}[A-Z][\p{L}'-]{2,22}(?:\s[A-Z][\p{L}'-]{2,18}(?=,\s))?)(?:,?\s+([^\n]{2,45}?))?,?\s*((?:1[5-9]|20)\d\d)\.?$`,
      'u',
    );
    const namedRaw =
      !exercises && fixedYearText.length <= 85
        ? (PLAYERS_RE.exec(fixedYearText) ?? MODEL_GAME_WITH_YEAR_RE.exec(fixedYearText))
        : null;
    const named =
      namedRaw &&
      !MARKED_NON_PLAYER_WORD_RE.test(namedRaw[1].trim().split(/\s+/)[0] ?? '') &&
      !MARKED_NON_PLAYER_WORD_RE.test(namedRaw[2].trim().split(/\s+/)[0] ?? '')
        ? namedRaw
        : null;
    // (also a game header that reads as a heading in a book read from images, `headPlayers`: it is not a section. As a
    // section it gave its name to the following examples)
    // (also a players line under a diagram that has no moves yet, when the text that follows plays from its position,
    // even with prose before the first move: "Variation from the game" / "A.Dreev – A.Yusupov" / "Aeroflot Open,
    // Moscow 2003" / "White can survive the double check. 1.g3!". Otherwise the players stayed a comment, and the diagram
    // kept the players of the previous game)
    const underDiagram = (at: number): boolean => {
      const prev = builder as Builder | null;
      if (!prev || prev.game.root.children.length || prev.exercise) return false;
      const after: BookParagraph[] = [];
      for (let j = at + 1; j < paragraphs.length && after.length < 4; j++) if (!ex.consumed.has(j)) after.push(paragraphs[j]);
      return prev.playsFromDiagram(after);
    };
    // Standalone model-game header inside an opening/strategy chapter ("Alpha - Beta Harbor 1991" or
    // "Mercer - Kovac" / "Harbor 1992") followed immediately by a diagram or tabiya continuation move ("10...Be6?!").
    const startsModelGame = (at: number, m: RegExpExecArray): boolean => {
      const hasYear = Boolean(m[4]);
      const nxt = nextLine(at);
      const hasNextYear = !hasYear && Boolean(siteOf(nxt.next));
      if (!hasYear && !hasNextYear) return false;
      const startK = hasNextYear ? nxt.ni + 1 : at + 1;
      let textSeen = 0;
      for (let k = startK; k < Math.min(paragraphs.length, startK + 5); k++) {
        const q = paragraphs[k];
        if (q.heading) return false;
        if (q.diagram) return true;
        const qt = q.text.replace(/\s+/g, ' ').trim();
        if (!qt) continue;
        textSeen++;
        const norm = normalizeBookText(qt);
        if (/^\d{1,2}\s*\.(?:\s*\.\.)?\s*(?:[KQRBNW\u2654-\u265F\uE000-\uF8FFa-h]|O-O|0-0)/.test(norm)) return true;
        if (textSeen >= 2) break;
      }
      return false;
    };
    const players = named && (startsGame(pi) || underDiagram(pi) || startsModelGame(pi, named)) ? named : imageText && p.heading && !exercises && text.length <= 80 ? headPlayers(text, pi) : null;
    if (players) {
      if (detour && suspended) finalize();
      commitTheoryMain();
      let site = players[3]?.trim() ?? '';
      let year = players[4] ?? '';
      let black = players[2];
      const { ni, next } = nextLine(pi);
      const nextYear = siteOf(next);
      if (!year && nextYear) {
        // (when place and year are on the next line, whatever follows Black on the same line is the rest of their
        // name: e.g. "First Last - First Last" / "City 2011")
        if (site && nextYear[1].trim() && /^\p{Lu}[\p{L}'’-]+(?:\s\p{Lu}[\p{L}'’-]+)?$/u.test(site)) {
          black = `${black} ${site}`;
          site = '';
        }
        site = site || nextYear[1].trim();
        year = nextYear[2];
        ex.consumed.add(ni);
      }
      // chapter intro without moves (text only) becomes the game's first comment, not a separate game
      const prev = builder as Builder | null;
      const reuseEmpty = Boolean(prev && !prev.game.root.children.length && !prev.exercise);
      // (a header under the diagram that started the game, as in the stacked header below: "P.Keres –
      // R.Fischer" and then "1.♕e5!!", which plays only from the diagram's position)
      const after: BookParagraph[] = [];
      for (let j = pi + 1; j < paragraphs.length && after.length < 4; j++) if (!ex.consumed.has(j)) after.push(paragraphs[j]);
      if (reuseEmpty && prev!.playsFromDiagram(after)) {
        // (the site and year that the diagram took from the previous game are not this one's)
        Object.assign(prev!.game.headers, { White: pgnName(players[1]), Black: pgnName(black), Site: '?', Date: '????.??.??' });
      } else {
        const lead = reuseEmpty ? prev!.game.root.comment : '';
        if (lead) prev!.game.root.comment = '';
        started = true;
        start(pgnName(players[1]), pgnName(black));
        if (lead) builder!.game.root.comment = lead;
      }
      withPlayers.add(builder!);
      const h = builder!.game.headers;
      h.Event = chapterName();
      if (site) h.Site = site;
      if (year) h.Date = `${year}.??.??`;
      continue;
    }
    // game with "vs." on a separate line (e.g. consultation / simultaneous games)
    const vsHead = !exercises && !inToc ? vsGameHead(paragraphs, pi) : null;
    if (vsHead && startsGame(vsHead.lastPi)) {
      commitTheoryMain();
      const prev = builder as Builder | null;
      const lead = prev && !prev.game.root.children.length && !prev.exercise ? prev.game.root.comment : '';
      if (lead) prev!.game.root.comment = '';
      const fmtSide = (name: string) => (/[,()]/.test(name) ? name : pgnName(name));
      started = true;
      start(fmtSide(vsHead.white), fmtSide(vsHead.black));
      if (lead) builder!.game.root.comment = lead;
      withPlayers.add(builder!);
      const h = builder!.game.headers;
      h.Event = chapterName();
      if (vsHead.site) h.Site = vsHead.site;
      if (vsHead.year) h.Date = `${vsHead.year}.??.??`;
      for (let k = pi + 1; k <= vsHead.lastPi; k++) ex.consumed.add(k);
      continue;
    }
    // named game or "HISTORICAL PARALLEL" (as in annotated game collections): new game before its intro
    const namedMatch = !exercises && !inToc && text.length <= 120 ? (NAMED_GAME_RE.exec(text) ?? HIST_PARALLEL_RE.exec(text)) : null;
    if (namedMatch && startsGame(pi)) {
      commitTheoryMain();
      const prev = builder as Builder | null;
      const lead = prev && !prev.game.root.children.length && !prev.exercise ? prev.game.root.comment : '';
      if (lead) prev!.game.root.comment = '';
      const label = (namedMatch[1] ?? '').trim();
      started = true;
      start(label || text, '');
      if (lead) builder!.game.root.comment = lead;
      builder!.game.headers.Event = label || chapterName();
      continue;
    }
    // stacked game header without a dash ("Stockfish 8" / "AlphaZero" / "London 2018", "Alexei Shirov" /
    // "Throstur Thorhallsson" / "Reykjavik 1992 (5)"): across 3 lines (or at paragraph end) or across 3 paragraphs
    // (not on a paragraph already turned into a header above, `head` or `numbered`: `p` is already sliced, and the same
    // header again started a second game and trimmed as many chars from the moves as the header length, "...4.d3 The Giuoco Pianis")
    const stacked = !exercises && !inToc && !head && !numbered ? stackedGameHead(paragraphs, pi) : null;
    // (also under a diagram with text before the first move, like the players line above, `underDiagram`:
    // "RATMTEAEEA …" / "A.Nimzowitsch - V.Vukovic" / "Kecskemet 1927" / "The black queen on c6 is very active. … 1.♕h5!")
    if (stacked && (startsGameOrDiagram(pi + stacked.skip) || underDiagram(pi + stacked.skip))) {
      commitTheoryMain();
      if (stacked.leadEnd > 0 && builder) {
        const introPart = p.text.slice(0, stacked.leadEnd).replace(/\s+/g, ' ').trim();
        if (introPart) (builder as Builder).note(normalizeBookText(introPart));
      }
      const prev = builder as Builder | null;
      const reuseEmpty = Boolean(prev && !prev.game.root.children.length && !prev.exercise);
      const prevEvent = reuseEmpty ? prev!.game.headers.Event : '';
      // (a header under the diagram that started the game, with no moves yet: "V.Babula – M.Kaminski" / "Lazne
      // Bohdanec 1996" and then "1.♗c3", which plays only from the diagram's position. The players go to the diagram's
      // game; a new game from the start position lost the position, and every move after the first became a comment)
      const rest = stacked.end < p.text.length ? sliceRuns(p.runs, stacked.end) : null;
      const next: BookParagraph[] = rest ? [{ ...p, runs: rest, text: rest.map((r) => r.text).join(''), lineStarts: undefined }] : [];
      for (let j = pi + stacked.skip + 1; j < paragraphs.length && next.length < 4; j++) if (!ex.consumed.has(j)) next.push(paragraphs[j]);
      if (reuseEmpty && prev!.playsFromDiagram(next)) {
        Object.assign(prev!.game.headers, { White: pgnName(stacked.white), Black: pgnName(stacked.black) });
      } else {
        const lead = reuseEmpty ? prev!.game.root.comment : '';
        if (lead) prev!.game.root.comment = '';
        started = true;
        start(pgnName(stacked.white), pgnName(stacked.black));
        if (lead) builder!.game.root.comment = lead;
      }
      withPlayers.add(builder!);
      const h = builder!.game.headers;
      h.Event = prevEvent && prevEvent !== '?' ? prevEvent : chapterName();
      if (stacked.site) h.Site = stacked.site;
      if (stacked.year) h.Date = `${stacked.year}.??.??`;
      if (stacked.round) h.Round = stacked.round;
      if (stacked.whiteElo) h.WhiteElo = stacked.whiteElo;
      if (stacked.blackElo) h.BlackElo = stacked.blackElo;
      for (let k = pi + 1; k <= pi + stacked.skip; k++) ex.consumed.add(k);
      if (stacked.end < p.text.length) {
        const runs = sliceRuns(p.runs, stacked.end);
        p = { ...p, runs, text: runs.map((r) => r.text).join(''), lineStarts: undefined };
      } else {
        continue;
      }
    }
    // the source of an image diagram's position on its own line, between the diagram and the first move
    // ("Chandler 1998" on the black bar, and then "1...♕g2†!!"): White and the year of the diagram's game. As
    // text it stayed a comment, and the position took the section name or the players of the previous game
    const source = !exercises && !inToc && imageText && !p.heading && text.length <= 40 ? SOURCE_LINE_RE.exec(text) : null;
    if (source && !NON_NAME_HEAD_RE.test(source[1]) && !NON_PLAYER_WORD_RE.test(source[1].split(/\s+/)[0])) {
      const cur = builder as Builder | null;
      let k = pi - 1;
      while (k >= 0 && !paragraphs[k].diagram && (!paragraphs[k].text.trim() || paragraphs[k].caption) && k > pi - 4) k--;
      const { next } = nextLine(pi);
      const m = FIRST_NUM_RE.exec(normalizeBookText(next));
      if (cur && cur.fromImage && cur.empty && !cur.exercise && k >= 0 && paragraphs[k].diagram && m && m.index < 3) {
        Object.assign(cur.game.headers, { White: pgnName(source[1]), Black: '?', Site: '?', Date: `${source[2]}.??.??` });
        withPlayers.add(cur);
        continue;
      }
    }
    if (!started) {
      // before the first chapter: cover, copyright, table of contents; in fullBook mode keep front-matter
      // sections (Preface, Foreword, Introduction, Symbols, How to Use) in reading order
      const FRONT_MATTER_RE =
        /^(?:preface|foreword|introduction|acknowledgements?|about\s+(?:this\s+)?book|how\s+to\s+use|symbols?|notation|bibliography|epilogue|afterword|πρόλογος|εισαγωγή|προλεγόμενα|ευχαριστίες|σύμβολα|επίλογος|vorwort|einleitung|avant-propos|pr[oó]logo|introducci[oó]n)\b/i;
      const cleanFront = sanitizePdfHeader(text);
      if (opts.fullBook && !glyphVotes && p.heading && FRONT_MATTER_RE.test(cleanFront) && !TOC_RE.test(cleanFront)) {
        started = true;
        chapterNo = '';
        chapterTitle = '';
        start(cleanFront, '', true);
        continue;
      }
      // if the text starts directly with moves (no chapters), start a game (also in descriptive notation: "1. P-K4")
      if (!p.heading && (bare ? /\b1\s(e4|d4|c4|Nf3|g3|b3|f4|[\uE800-\uEFFF]a1)(?!\w)/ : /\b1\.\s?(e4|d4|c4|Nf3|g3|b3|f4|[\uE800-\uEFFF]a1)(?!\w)/).test(normalizeBookText(text))) {
        started = true;
        start(opts.title || 'Βιβλίο', '');
      } else continue;
    }
    if (p.heading) {
      // dotless move numbers: one game per chapter, so another title stays a comment inside it; same for a
      // "Game N" game that has not ended yet (no result: commentary subtitle)
      // (not a labeled section, "B. Black plays ...d7-d6...", "II. ...": that starts a section, and its text goes into the next game)
      const labelled = /^(?:[A-H]|[IVX]{1,4})\.\s+\p{Lu}/u.test(text);
      // "Game N" games inside chapters (dotless move numbers): between games are the chapter sections
      // ("Philidor Defence", "Petroff Defence"). A heading after a finished game, or when text restarts
      // from move 1, starts a book chapter section (not a game comment or its title)
      if (bare && gameChapter && current && !current.empty && !current.exercise && sectionLike(text) && (ended(current) || restarts(pi))) {
        gameChapter = false;
        chapterNo = outer?.no ?? '';
        chapterTitle = outer?.title ?? '';
        section = outer?.section ?? 0;
        start(chapterName(), text, true);
        lastHeading = text;
        headTitle = { kind: 'section', pi, text };
        continue;
      }
      const inGame = gameChapter && current && !current.empty && current.game.headers.Result === '*' && !current.exercise && !labelled;
      // (a composer's name printed larger in a book read from images, "S.Loyd", between the diagram and the solution: text
      // of its position, not a section. As a section it took the solution away from its position, and the diagram was lost)
      const composer = imageText && !!current?.fromImage && current.empty && COMPOSER_RE.test(text);
      // (also the example's title under the diagram and its label, "Diagram 11-11" / "Example 1", on a black
      // bar, or another short title there, and the bar's junk, when the text below plays in the position: as a
      // section the new game was left without the position, and the solution went to the next diagram)
      const above = paragraphs[pi - 1]?.diagram ?? (/^diagram\b/i.test(paragraphs[pi - 1]?.text.trim() ?? '') ? paragraphs[pi - 2]?.diagram : undefined);
      const playsHere = (d: BookDiagram): boolean => {
        const next: BookParagraph[] = [];
        for (let j = pi + 1; j < paragraphs.length && next.length < 4 && !paragraphs[j].diagram; j++) next.push(paragraphs[j]);
        const { tip, diagram } = new Builder({}, bare).runsAfter(next, d.placement, d.turn);
        return diagram > 0 && diagram >= tip;
      };
      const bareNumHead = /^\d{1,3}\.?$/.test(text);
      const moveChainHead = isMoveChainHeading(text);
      const bookTitleHead = Boolean(bookTitleKey && text.replace(/\s+/g, ' ').trim().toLowerCase() === bookTitleKey);
      if ((bareNumHead || bookTitleHead) && current && !current.empty) continue;
      const boardTitle = imageText && !!above && !!current?.fromImage && current.empty && (/^[A-Z][a-z]{2,10}\s?\d{1,3}$/.test(text) || (text.length <= 40 && !/\d\.\s?\S/.test(text) && playsHere(above)));
      if (bare || inGame || composer || boardTitle || bareNumHead || moveChainHead || bookTitleHead) p = { ...p, heading: false };
      else {
        // chapter section ("a) 3.Bc4") or another title: new game; "Variation Index" takes the
        // chapter title preceding it
        const index = /^variation index$/i.test(text);
        // (after numbered full games: end of those games, as below; otherwise waiting theory stayed
        // "on hold" until the end of the book and no diagram bypass could happen anymore)
        if (suspended && numberedRun) {
          finish();
          restore(suspended);
          numberedRun = false;
        }
        // (same as a diagram detour that has not ended by here: the search to resume stops at the
        // heading, `mainResumes`, and the section starts a new game. Otherwise the game remained "on hold": a move from the
        // new section that fit in its line returned there, and the next diagram did not open its own detour)
        if (detour && suspended) finalize();
        commitTheoryMain();
        start(chapterName(), index && lastHeading ? lastHeading : text, true);
        if (!index) {
          lastHeading = text;
          headTitle = { kind: 'section', pi, text };
          lastRealHeadPi = pi;
        }
        continue;
      }
    }
    if (exercises && EXERCISE_HEAD_RE.test(text) && !p.runs.some((r) => !r.main && r.text.trim())) {
      commitTheoryMain();
      const [w, b] = text.split(/\s[–-]\s/);
      start(w?.trim() || chapterName(), b?.trim() || '');
      builder!.note('Η θέση της άσκησης είναι διάγραμμα (εικόνα) στο βιβλίο· εδώ μένουν η ερώτηση και η λύση ως κείμενο.');
      continue;
    }
    // after numbered full games: text restarting from move 1 ("1.e4 c5 2.♘f3 ...", theory
    // of the next part), a theory label ("A) 5.d4", "B) 6.♗g5") fitting waiting theory, or a heading returns to the waiting theory game
    if (suspended && numberedRun && !numbered) {
      const toks = p.heading ? [] : tokenize(p.runs, bare);
      const mv = toks.find((t) => t.k === 'move');
      const labM = !p.heading ? LABEL_RE.exec(text) : null;
      const labFitsTheory = Boolean(
        labM &&
          mv?.k === 'move' &&
          mv.num !== null &&
          suspended.builder.fitsLine((mv.num - 1) * 2 + (mv.black ? 2 : 1), mv.san),
      );
      if (p.heading || labFitsTheory || (mv?.k === 'move' && mv.num === 1 && !mv.black && builder && !(builder as Builder).empty)) {
        finish();
        restore(suspended);
        numberedRun = false;
      }
    }
    // next waiting section of the chapter ("B) 6.♗g5" after "A)...", or "A) 5.d4" after an illustrative game), if it fits its line
    if (suspended && gameChapter && builder) {
      const toks = tokenize(p.runs, bare);
      const lab = toks.find((t) => t.k !== 'text' || t.raw.trim());
      const mv = toks.find((t) => t.k === 'move');
      const labM = LABEL_RE.exec(text);
      const name = lab?.k === 'label' ? lab.name : (labM?.[1] ?? '');
      const singleCap = /^[A-Z]$/.test(name);
      const prevLabel = /^[B-Z]$/.test(name) ? String.fromCharCode(name.charCodeAt(0) - 1) : '';
      const mvPly = mv?.k === 'move' && mv.num !== null ? (mv.num - 1) * 2 + (mv.black ? 2 : 1) : -1;
      const prevMatch = Boolean(prevLabel && suspended.builder.labelNames.has(prevLabel) && !suspended.builder.labelNames.has(name) && !(builder as Builder).labelNames.has(prevLabel));
      const freshTheoryAfterGame = Boolean(singleCap && name === 'A' && !(builder as Builder).labelNames.size && ended(builder as Builder));
      if ((prevMatch || freshTheoryAfterGame) && mvPly > 0 && mv?.k === 'move' && suspended.builder.fitsLine(mvPly, mv.san)) {
        finish();
        restore(suspended);
      }
    }
    // theoretical section starting directly with "A) 5.d4 ..." right after an illustrative player game ended:
    // close the illustrative game cleanly and open a theory builder seeded with its opening moves
    if (!suspended && !exercises && builder && !(builder as Builder).labelNames.size && !p.heading) {
      const topLab = /^([A-Z])\)\s+/.exec(text);
      if (topLab && topLab[1] === 'A') {
        const curB = builder as Builder;
        const strippedRuns = sliceRuns(p.runs, topLab[0].length);
        const mv = tokenize(strippedRuns, bare).find((t): t is Extract<Token, { k: 'move' }> => t.k === 'move' && t.num !== null);
        if (mv && mv.num !== null) {
          const mvPly = (mv.num - 1) * 2 + (mv.black ? 2 : 1);
          const pastIllustrative = ended(curB) || (withPlayers.has(curB) && curB.mainTip.ply >= mvPly + 10);
          if (mvPly > 1 && pastIllustrative && !curB.empty && mvPly !== curB.mainTip.ply + 1) {
            finish();
            start(chapterName(), '');
          }
        }
      }
    }
    if (!builder) start(chapterName(), '');
    // (end of detour: the waiting game's main line continues; before `upcoming` and `labelNames`
    // so labels like "A)" / "B22)" are recorded in the restored tree)
    if (
      detour &&
      suspended &&
      builder &&
      !(builder as Builder).acceptsLazy(p) &&
      !(builder as Builder).continuesMain(p) &&
      (suspended.builder.continuesMain(p, true) || suspended.builder.returnsFromDetour(p, (builder as Builder).basePly))
    ) {
      finish();
      restore(suspended);
      detour = false;
    }
    // Theory auto-resume: when a mid-theory custom-FEN diagram or embedded player example opened a fragment (`builder !== theoryMain`)
    // and the next move paragraph fails on that fragment (or starts at an earlier move number)
    // while playing legally on an existing position of `theoryMain`, finish the fragment and resume `theoryMain`.
    if (
      theoryMain &&
      builder &&
      builder !== theoryMain &&
      ((!builder.game.isStandardStart && !withPlayers.has(builder)) || (theoryMainPausedForExample && !builder.empty))
    ) {
      const curB = builder as Builder;
      const tm: Builder = theoryMain;
      const SUB_LAB_RE = /^\s*(?:[A-Za-z]{1,2}(?:\d{1,3}[a-z]?\d?)?(?:\.\d{1,2}){0,2}\)\s*|[A-Za-z]\d{1,2}\.(?=\d{1,3}\s*\.))/;
      const lm = SUB_LAB_RE.exec(p.text);
      const scanRuns = lm ? sliceRuns(p.runs, lm[0].length) : p.runs;
      const scanToks = tokenize(scanRuns, bare);
      let parenDepth = 0;
      let leadMv: Extract<Token, { k: 'move' }> | null = null;
      let startsAtLead = true;
      const seqMoves: Array<Extract<Token, { k: 'move' }>> = [];
      for (const tok of scanToks) {
        if (tok.k === 'open') {
          if (seqMoves.length) break;
          parenDepth++;
          continue;
        }
        if (tok.k === 'close') {
          if (seqMoves.length) break;
          parenDepth = Math.max(0, parenDepth - 1);
          continue;
        }
        if (parenDepth > 0) continue;
        if (!leadMv) {
          if (tok.k === 'move' && tok.num !== null) {
            leadMv = tok;
            seqMoves.push(tok);
          } else if (tok.k === 'text' && /\p{L}{2,}/u.test(tok.raw)) {
            startsAtLead = false;
          }
          continue;
        }
        if (tok.k === 'move') {
          seqMoves.push(tok);
          if (seqMoves.length >= 6) break;
        } else if (tok.k === 'text' && (/[.!?]\s+\p{Lu}/u.test(tok.raw) || (tok.raw.match(/\p{L}{3,}/gu)?.length ?? 0) >= 3)) {
          break;
        }
      }
      if (leadMv && leadMv.num !== null && !(leadMv.num === 1 && !leadMv.black)) {
        const leadNum = leadMv.num;
        const leadBlack = leadMv.black;
        const leadAbsPly = (leadNum - 1) * 2 + (leadBlack ? 2 : 1);
        const curStartMove = curB.game.startFullmove;
        let failsCur = leadNum < curStartMove;
        if (!failsCur) {
          if (curB.empty) {
            failsCur = !curB.acceptsLazy(p);
          } else {
            const curWantPly = leadAbsPly - curB.basePly;
            if (curWantPly < 1) {
              failsCur = true;
            } else {
              const curNodes: GameNode[] = [];
              const addCur = (node: GameNode | null) => {
                if (node && !curNodes.includes(node)) curNodes.push(node);
              };
              const walkCur = (startNode: GameNode) => {
                let x: GameNode | null = startNode;
                while (x && x.ply > curWantPly - 1) x = x.parent;
                if (x && x.ply === curWantPly - 1) addCur(x);
              };
              walkCur(curB.mainTip);
              walkCur(curB.cursor);
              for (const rn of curB.recentNodesAt(curWantPly - 1, 250)) addCur(rn);
              let playsOnCur = false;
              for (const node of curNodes) {
                try {
                  if (sanIn(Position.fromFen(node.fen), leadMv.san)) {
                    playsOnCur = true;
                    break;
                  }
                } catch {
                  // invalid FEN
                }
              }
              if (!playsOnCur) failsCur = true;
            }
          }
        }
        if (failsCur) {
          const tmWantPly = leadAbsPly - tm.basePly;
          if (tmWantPly >= 2) {
            const tmNodes: GameNode[] = [];
            const addTm = (node: GameNode | null) => {
              if (node && !tmNodes.includes(node)) tmNodes.push(node);
            };
            const walkTm = (startNode: GameNode) => {
              let x: GameNode | null = startNode;
              while (x && x.ply > tmWantPly - 1) x = x.parent;
              if (x && x.ply === tmWantPly - 1) addTm(x);
            };
            walkTm(tm.mainTip);
            walkTm(tm.cursor);
            for (const rn of tm.recentNodesAt(tmWantPly - 1, 300)) addTm(rn);
            let bestRun = 0;
            for (const node of tmNodes) {
              try {
                const posTest = Position.fromFen(node.fen);
                let curPly = node.ply + tm.basePly;
                let cnt = 0;
                for (const mvTok of seqMoves) {
                  const tp = mvTok.num === null ? curPly + 1 : (mvTok.num - 1) * 2 + (mvTok.black ? 2 : 1);
                  if (tp !== curPly + 1) break;
                  const mv = sanIn(posTest, mvTok.san);
                  if (!mv) break;
                  posTest.makeMove(mv);
                  curPly = tp;
                  cnt++;
                }
                if (cnt > bestRun) bestRun = cnt;
              } catch {
                // invalid FEN
              }
            }
            const singleMoveVerified =
              bestRun === 1 &&
              seqMoves.length === 1 &&
              (leadMv.main || startsAtLead || tmWantPly === tm.mainTip.ply + 1 || tmWantPly === tm.cursor.ply + 1);
            if (bestRun >= 2 || singleMoveVerified) {
              finish();
              builder = tm;
              theoryMain = null;
              theoryMainPausedForExample = false;
            }
          }
        }
      }
    }
    // game from an image diagram at a later move (`base >= 2`), or an empty intro diagram that does not accept
    // "1.": if a clean sequence of >=2 legal moves from `1.` in the starting position follows, start a new game
    // (also in a game from a diagram that counts from "1." and already has moves, when the paragraph starts with the
    // sequence, its "1." does not play in the diagram's position, and the sequence is an opening: ≥6 plies from the
    // start position, with a piece move. "1.d4 d5 2.c4 e6 3.♘c3 ♘f6…" after an example with "1.♕h5!" from its position
    // became a comment of the example, and the game started from its next diagram, at move nine. Not with
    // pawn moves only: "1.e4 c6 2.d4 d5" in an endgame is usually king moves that lost their symbol)
    const fresh = builder && (builder as Builder).fromImage && !(builder as Builder).exercise ? freshOpening(p, bare) : null;
    if (
      fresh &&
      (((builder as Builder).basePly >= 2 && !(builder as Builder).empty) ||
        ((builder as Builder).empty && !(builder as Builder).acceptsLazy(p)) ||
        (!(builder as Builder).empty && !fresh.prefix.trim() && fresh.plies >= 6 && fresh.piece && !(builder as Builder).playsFirst(fresh.move.san)))
    ) {
      if (detour && suspended) finalize();
      commitTheoryMain();
      const tailHead = (() => {
        if (!imageText || pi < 2) return null;
        const sitePara = paragraphs[pi - 1];
        const prevPara = paragraphs[pi - 2];
        if (sitePara.diagram || prevPara.diagram) return null;
        const sm = SITE_LINE_RE.exec(fixSplitYear(sitePara.text.replace(/\s+/g, ' ').trim()));
        if (!sm || sm[1].length > 50 || /\d\s?\.\s?\S*[a-h][1-8]/.test(sm[1])) return null;
        const lastRun = [...prevPara.runs].reverse().find((r) => r.text.trim());
        const t = lastRun?.main ? lastRun.text.trim() : '';
        const em = t ? EXAMPLE_PAIR_RE.exec(t) : null;
        if (em) return { white: em[1], black: em[2], site: sm[1].trim(), year: sm[2] };
        const pm = t ? gamePlayers(t) : null;
        return pm ? { white: pm.white, black: pm.black, site: sm[1].trim(), year: sm[2] } : null;
      })();
      if (tailHead) {
        start(pgnName(tailHead.white), pgnName(tailHead.black));
        const h = (builder as Builder).game.headers;
        h.Site = tailHead.site;
        h.Date = `${tailHead.year}.??.??`;
        if (chapterNo) h.Event = chapterName();
        withPlayers.add(builder as Builder);
      } else start(chapterName(), '');
    }
    // (next paragraphs up to the next heading or game, up to 4: used to fill in a missing move)
    if (ocrText || letterCipher) {
      const up: BookParagraph[] = [];
      for (let k = pi + 1; k < paragraphs.length && up.length < 4; k++) {
        const q = paragraphs[k];
        if (q.heading || q.diagram || PLAYERS_RE.test(q.text.trim())) break;
        if (q.text.trim()) up.push(q);
      }
      builder!.upcoming = up;
      builder!.pageBoards = [p.page, p.page + 1].flatMap((pg) => boardsByPage.get(pg) ?? []);
    } else if (imageText) {
      // (text from image: continuation of the main line across diagrams up to the next heading or game)
      const up: BookParagraph[] = [];
      for (let k = pi + 1; k < paragraphs.length && up.length < 12; k++) {
        const q = paragraphs[k];
        if (q.diagram) continue;
        if (q.heading || PLAYERS_RE.test(q.text.trim()) || numberedGameHead(q, paragraphs[k + 1], paragraphs[k + 2], paragraphs[k + 3], paragraphs[k + 4], paragraphs[k + 5], paragraphs[k + 6])) break;
        if (q.text.trim()) up.push(q);
      }
      builder!.upcoming = up;
    } else {
      // digital text: first numbered move in the following paragraphs, as in OCR text, for the first
      // move after a diagram and for unnumbered Black replies separated by prose
      const up: BookParagraph[] = [];
      for (let k = pi + 1; k < paragraphs.length && up.length < 6; k++) {
        const q = paragraphs[k];
        if (q.heading || q.diagram || gameStart(q, paragraphs[k + 1], paragraphs[k + 2])) break;
        if (q.text.trim()) up.push(q);
      }
      builder!.nextParas = up;
    }
    const lead = /^([A-Za-z]{1,2}(?:\d{1,6}[a-z]?\d?)?(?:\.\d{1,2}){0,3})\)\s/.exec(text) ?? (imageText ? DOT_LABEL_RE.exec(text) : null);
    if (lead) builder!.labelNames.add(lead[1]);
    // "W/B" position ("With White to move... 1 ♔b7! ... If Black is to move, he draws: 1...♔e5! 2 ♔b7"): the line where
    // the other side starts is a second game from the same position (a single game's initial position has one side to move)
    // (the first line can be in the same paragraph: splitting happens when, after playing it, the initial position has
    // the other side to move)
    const cur = builder as Builder;
    const pl = cur.game.root.fen.split(' ')[0];
    // (first point before which the first side's move has already been played: "With White to move... 1 ♔b7!" does not
    // split, whereas the following "If Black is to move... 1...♔e5!" does)
    const cands =
      pl === 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR'
        ? []
        : ([['b', WB_BLACK_RE.exec(p.text)], ['w', WB_WHITE_RE.exec(p.text)]] as const)
            .flatMap(([side, m]) => (m ? [{ side, at: m.index + m[0].length }] : []))
            .filter(({ side, at }) => !cur.empty || (side === 'b' ? /(?:^|\s)1\s?\.?\s?(?![.…\d])\S/ : /(?:^|\s)1\s?(?:\.\.\.|…)\s?\S/).test(normalizeBookText(p.text.slice(0, at))))
            .sort((a, b) => a.at - b.at);
    const { side, at } = cands[0] ?? { side: null, at: -1 };
    if (side) {
      cur.paragraph({ ...p, runs: runsUpTo(p.runs, at), text: p.text.slice(0, at) });
      p = { ...p, runs: sliceRuns(p.runs, at), text: p.text.slice(at) };
      const root = cur.game.root.fen.split(' ');
      if (!cur.empty && root[1] !== side) {
        startPart(cur);
        const next = builder as Builder;
        next.startFrom(root[0], side);
        Object.assign(next, { fromImage: cur.fromImage, upcoming: cur.upcoming, nextParas: cur.nextParas });
      }
    }
    if (indexLines.has(paragraphs[pi])) {
      // line from the chapter index (`variationIndexFrame`): only its moves and labels; anything that fails to parse
      // (unrecognized piece symbol in the large index font) does not become a comment or an "unparsed" move
      // (the theory repeats it); the chapter just started, so the tree is small
      const b = builder as Builder;
      const keep = new Map<GameNode, [string, string]>();
      const all = (n: GameNode, f: (n: GameNode) => void) => {
        f(n);
        for (const c of n.children) all(c, f);
      };
      all(b.game.root, (n) => keep.set(n, [n.comment, n.preComment]));
      const u = b.unplaced.length;
      b.paragraph(p);
      b.unplaced.length = u;
      all(b.game.root, (n) => {
        const k = keep.get(n);
        if (!k) indexNodes.add(n);
        [n.comment, n.preComment] = k ?? ['', ''];
      });
      continue;
    }
    if (withPlayers.has(builder!)) builder!.isPlayerGame = true;
    builder!.paragraph(p);
    if (p.page === lastSubheadPage) lastSubheadParas++;
  }
  finalize();
  finish();
  closeChapter();
  if (skippedDiagrams && !exerciseGames) warnings.push({ page: diagramPage, text: `${skippedDiagrams} ασκήσεις ή ενότητες δεν μπήκαν: ξεκινούν από θέση που υπάρχει μόνο ως εικόνα (διάγραμμα) στο βιβλίο.` });

  // scanned book: exercise without players whose solution begins with the source ("g Baadur Jobava - Alexander Grischuk,
  // Calvia (ol) 2004 White's attack...", with "g" from the diagram coordinates): extract players, site, and year
  // from there (otherwise it remained "? - ?")
  if (imageText) {
    for (const g of games) {
      const h = g.headers;
      if (h.Exercise === undefined || h.White !== '?' || h.Black !== '?') continue;
      const m = EXERCISE_SOURCE_RE.exec(g.root.comment);
      if (!m) continue;
      Object.assign(h, { White: pgnName(m[1]), Black: pgnName(m[2]), Site: m[3].trim(), Date: `${m[4]}.??.??` });
      g.root.comment = g.root.comment.slice(m[0].length);
    }
  }
  if (opts.shapes) for (const g of games) addShapes(g.root, bare);
  // scanned book: render piece symbols in headings as letters ("6.♘a4 and 6.♘b3" showed as "6. a4 and 6. b3" or
  // with missing-glyph boxes)
  if (imageText) {
    for (const g of games) {
      for (const k of ['White', 'Black', 'Event']) {
        const v = g.headers[k];
        if (v && /[-]/.test(v)) g.headers[k] = glyphShown(normalizeBookText(v));
      }
    }
  }
  const stats: BookStats = { games: games.length, moves: 0, variations: 0, comments: 0, nags: 0, arrows: 0, circles: 0, unplaced: warnings.length };
  for (const g of games) countTree(g.root, stats);
  // (after metrics: moves filled in to connect fragments are not book moves)
  // (skip during the piece-symbol learning pass: its output is discarded)
  // Run extractTrappedVariations BEFORE joinChapters / joinGameParts / joinTheorySubsections so newly freed
  // moves become join targets for all downstream chapter and fragment mergers.
  if (!glyphVotes) {
    const preExtracted = extractTrappedVariations(games, bare);
    if (preExtracted.addedMoves > 0) {
      stats.moves += preExtracted.addedMoves;
      stats.variations += preExtracted.addedVariations;
    }
  }
  if (framed && !glyphVotes) {
    stats.moves -= joinChapters(games);
    stats.games = games.length;
  }
  if (!glyphVotes && hasParts) {
    const beforeParts = games.length;
    joinGameParts(games, gameGroup, gamePages);
    const merged = beforeParts - games.length;
    if (merged > 0) stats.mergedParts = (stats.mergedParts ?? 0) + merged;
    stats.games = games.length;
  }
  if (!glyphVotes) {
    joinTheorySubsections(games, gameGroup);
    stats.games = games.length;
  }
  if (!glyphVotes) {
    const extracted = extractTrappedVariations(games, bare);
    if (extracted.addedMoves > 0) {
      stats.moves += extracted.addedMoves;
      stats.variations += extracted.addedVariations;
    }
  }
  // Clean broken non-player Black headers (bare numbers like "63." or move chains) and drop empty
  // "Part N - Complete/Illustrative/Model/Annotated Games" banners immediately before a named player game.
  if (!glyphVotes) {
    const PART_GAMES_BANNER_RE = /^Part\s+([IVXLC\d]+)\s*-\s*(?:Complete|Illustrative|Model|Annotated)\s+Games$/i;
    const hasCommentOrVar = (root: GameNode): boolean => {
      const stack: GameNode[] = [root];
      while (stack.length) {
        const cur = stack.pop()!;
        if (cur.comment.trim() || cur.preComment.trim() || cur.children.length > 1) return true;
        for (const ch of cur.children) stack.push(ch);
      }
      return false;
    };
    const dropBanners = new Set<number>();
    for (let idx = 0; idx < games.length; idx++) {
      const g = games[idx];
      if (!gameGroup.has(g) && g.headers.Exercise === undefined) {
        const b = (g.headers.Black ?? '').trim();
        if (b && (/^\d{1,3}\.?$/.test(b) || isMoveChainHeading(b))) {
          g.headers.Black = '';
        }
      }
      const w = (g.headers.White ?? '').trim();
      const bm = PART_GAMES_BANNER_RE.exec(w);
      if (bm && !gameGroup.has(g) && g.headers.Exercise === undefined && g.plyCount() <= 12 && !hasCommentOrVar(g.root)) {
        const next = games[idx + 1];
        if (next && gameGroup.has(next)) {
          dropBanners.add(idx);
        }
      }
    }
    if (dropBanners.size) {
      const kept = games.filter((_, idx) => !dropBanners.has(idx));
      games.splice(0, games.length, ...kept);
      stats.games = games.length;
    }
  }
  // Final custom-FEN validation pass: drop unrecoverable decorative/illegal 0-move FENs and auto-flip w <-> b
  // whenever a custom FEN leaves the opponent king in check while the opposite turn is 100% legal.
  if (!glyphVotes) {
    const dropIllegal = new Set<number>();
    const replaySubtree = (src: GameNode, dst: GameNode, target: Game): boolean => {
      for (let ci = 0; ci < src.children.length; ci++) {
        const c = src.children[ci];
        let mv = 0;
        try {
          mv = Position.fromFen(dst.fen).parseSan(c.san);
        } catch {
          mv = 0;
        }
        if (!mv) {
          if (ci === 0) return false;
          continue;
        }
        const n = target.addMove(dst, mv);
        n.comment = c.comment;
        n.preComment = c.preComment;
        n.nags = [...c.nags];
        n.shapes = c.shapes.map((s) => ({ ...s }));
        if (!replaySubtree(c, n, target) && ci === 0) return false;
      }
      return true;
    };
    for (let idx = 0; idx < games.length; idx++) {
      const g = games[idx];
      if (g.isStandardStart) continue;
      const pl = g.startFen.split(' ')[0];
      if (!isValidDiagramPlacement(pl) || !hasLegalTurn(pl)) {
        if (g.headers.Exercise === undefined) dropIllegal.add(idx);
        continue;
      }
      if (!oppKingInCheck(g.startFen)) continue;
      const parts = g.startFen.split(' ');
      const altSide = parts[1] === 'b' ? 'w' : 'b';
      const altFen = `${parts[0]} ${altSide} ${parts[2] ?? '-'} - ${parts[4] ?? '0'} ${parts[5] ?? '1'}`;
      if (!oppKingInCheck(altFen)) {
        const rebuilt = new Game(altFen);
        Object.assign(rebuilt.headers, g.headers, { SetUp: '1', FEN: altFen });
        rebuilt.root.comment = g.root.comment;
        if (!g.root.children.length || replaySubtree(g.root, rebuilt.root, rebuilt)) {
          const span = gamePages.get(g);
          if (span) gamePages.set(rebuilt, span);
          games[idx] = rebuilt;
        }
      } else if (g.headers.Exercise === undefined && !g.root.children.length) {
        dropIllegal.add(idx);
      }
    }
    if (dropIllegal.size) {
      const kept = games.filter((_, idx) => !dropIllegal.has(idx));
      games.splice(0, games.length, ...kept);
      stats.games = games.length;
    }
  }
  // exercises whose solution is in the theory: the theory continuation from the same position becomes their solution (after
  // metrics: these are not new book moves). Positions are compared without side to move, which the diagram does not show.
  const open = games.flatMap((g, i) => (exerciseOf.has(g) && !g.root.children.length ? [i] : []));
  if (open.length) {
    const at = new Map<string, GameNode>();
    const walk = (n: GameNode) => {
      for (const c of n.children) {
        const k = c.fen.split(' ')[0];
        if (c.children.length && !at.has(k)) at.set(k, c);
        walk(c);
      }
    };
    for (const g of games) if (!g.headers.Exercise) walk(g.root);
    const copy = (from: GameNode, to: GameNode) => {
      for (const c of from.children) {
        const n = new GameNode();
        Object.assign(n, { parent: to, move: c.move, san: c.san, comment: c.comment, preComment: c.preComment, nags: [...c.nags], fen: c.fen, ply: to.ply + 1 });
        to.children.push(n);
        copy(c, n);
      }
    };
    // (image diagram with 1-2 misread pieces: the unique theory position in the same chapter that differs only in
    // piece type, not placement; replace the exercise position with the correct theory position)
    const board = (pl: string) => pl.split('/').flatMap((r) => [...r].flatMap((c) => (/\d/.test(c) ? Array<string>(Number(c)).fill('.') : [c])));
    const misread = (old: Game): GameNode | undefined => {
      const ref = exerciseOf.get(old)!;
      const a = board(old.root.fen.split(' ')[0]);
      let best: GameNode | undefined;
      let tie = false;
      for (const g of games) {
        if (g.headers.Exercise || !g.headers.White?.startsWith(`${ref.chapter}. `)) continue;
        const look = (n: GameNode) => {
          for (const c of n.children) {
            const b = board(c.fen.split(' ')[0]);
            let diff = 0;
            for (let q = 0; q < 64 && diff <= 2; q++) if (a[q] !== b[q]) diff += a[q] === '.' || b[q] === '.' ? 3 : 1;
            if (diff <= 2 && c.children.length) {
              if (best && best.fen.split(' ')[0] !== c.fen.split(' ')[0]) tie = true;
              best ??= c;
            }
            look(c);
          }
        };
        look(g.root);
      }
      return tie ? undefined : best;
    };
    for (const i of open) {
      const old = games[i];
      const src = at.get(old.root.fen.split(' ')[0]) ?? misread(old);
      if (!src) continue;
      const g = new Game(src.fen);
      for (const [k, v] of Object.entries(old.headers)) if (k !== 'FEN' && k !== 'SetUp') g.headers[k] = v;
      g.root.comment = old.root.comment;
      copy(src, g.root);
      games[i] = g;
    }
  }
  if (exerciseGames) {
    stats.exercises = exerciseGames;
    stats.solved = games.filter((g) => g.headers.Exercise && g.root.children.length).length;
  }
  // Sanitize any untranslated PDF Private-Use-Area glyphs ([\uE000-\uF8FF]) from headers across all books
  if (!glyphVotes) {
    for (const g of games) {
      for (const key of ['White', 'Black', 'Event', 'Site', 'BookChapter'] as const) {
        const rawVal = g.headers[key];
        if (!rawVal || !PDF_PUA_RE.test(rawVal)) continue;
        const cleaned = sanitizePdfHeader(rawVal);
        if (cleaned) g.headers[key] = cleaned;
        else if (key === 'White' || key === 'Black' || key === 'Event') g.headers[key] = '?';
        else delete g.headers[key];
      }
    }
  }
  if (opts.fullBook && !glyphVotes) {
    let textSections = 0;
    const bookTitleClean = sanitizePdfHeader(opts.title);
    const bookTitleLow = bookTitleClean.toLowerCase();
    const seenPlayerPairs = new Map<string, number>();

    for (let idx = 0; idx < games.length; idx++) {
      const g = games[idx];
      const h = g.headers;
      const clean = (v?: string) => {
        const s = sanitizePdfHeader(v);
        return s && s !== '?' ? s : '';
      };
      const hasMoves = g.root.children.length > 0;
      const isExercise =
        h.Exercise !== undefined ||
        (!g.isStandardStart && !hasMoves && /exercis|ασκήσ|puzzle|test|quiz|aufgab|problem/i.test(`${h.White ?? ''} ${h.Black ?? ''} ${h.Event ?? ''}`));
      const kind: 'text' | 'game' | 'exercise' = isExercise ? 'exercise' : !hasMoves && g.isStandardStart ? 'text' : 'game';
      if (kind === 'text') textSections++;
      let w = clean(h.White);
      const b = clean(h.Black);
      let bNamed = /^(?:Εισαγωγή|Όλο το κεφάλαιο|Ασκήσεις)$/.test(b) ? '' : b;
      const ev = clean(h.Event);

      // Avoid duplicating White's or Black's name when White or Black already contains "PlayerA - PlayerB"
      if (w && bNamed && w.toLowerCase() !== bNamed.toLowerCase()) {
        const escB = bNamed.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        const dupEndRe = new RegExp(`\\s*[-\\u2013\\u2014]\\s*${escB}$`, 'i');
        const dupStartRe = new RegExp(`^(?:\\d{1,3}\\.\\s*)?${escB}\\s*[-\\u2013\\u2014]\\s*(.+)$`, 'i');
        if (dupEndRe.test(w)) {
          w = w.replace(dupEndRe, '').replace(/^\d{1,3}\.\s*/, '').trim();
          h.White = w;
          h.Black = bNamed;
        } else {
          const mStart = dupStartRe.exec(w);
          if (mStart && mStart[1].trim()) {
            const realBlack = mStart[1].trim();
            w = bNamed;
            bNamed = realBlack;
            h.White = w;
            h.Black = bNamed;
          } else {
            const escW = w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
            const bDupStartRe = new RegExp(`^(?:\\d{1,3}\\.\\s*)?${escW}\\s*[-\\u2013\\u2014]\\s*(.+)$`, 'i');
            const mB = bDupStartRe.exec(bNamed);
            if (mB && mB[1].trim()) {
              bNamed = mB[1].trim();
              h.Black = bNamed;
            }
          }
        }
      }

      // Never put the book title into White when a chapter name exists in Black (for text or intro theory sections)
      const whiteIsBookTitle = Boolean(bookTitleLow && w.toLowerCase() === bookTitleLow);
      if (kind !== 'exercise' && ((kind === 'text' && bNamed) || (whiteIsBookTitle && bNamed))) {
        const chName = whiteIsBookTitle ? bNamed : [w, bNamed].filter(Boolean).join(' · ');
        h.White = chName;
        h.Black = '';
        if (bookTitleClean && (!ev || ev === '?')) h.Event = bookTitleClean;
        w = chName;
        bNamed = '';
      } else if (kind === 'text' && b && !bNamed) {
        h.Black = '';
      }

      const exNum = clean(h.Exercise);
      const exPlayers = w && bNamed && w !== bNamed ? `${w} - ${bNamed}` : w || bNamed;
      const exHasNum = exNum && exPlayers && new RegExp(`^(?:ex(?:ercise)?\\.?\\s*#?|άσκηση\\s*#?)?\\s*${exNum.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?:[.\\s:\\-)]|$)`, 'i').test(exPlayers);

      let chapter =
        kind === 'exercise'
          ? exNum
            ? exPlayers
              ? exHasNum
                ? exPlayers
                : `${exNum}. ${exPlayers}`
              : `Exercise ${exNum}`
            : exPlayers || ev || bookTitleClean || 'Book'
          : kind === 'text'
            ? w || ev || bookTitleClean || 'Book'
            : w && bNamed
              ? `${w} - ${bNamed}`
              : w || bNamed || ev || bookTitleClean || 'Book';

      // Cleanly label any remaining unmerged Part 2/3 of a player game without repeating Black's name
      if (kind === 'game' && w && bNamed) {
        const pairKey = `${w.toLowerCase()}|${bNamed.toLowerCase()}`;
        const prevCount = seenPlayerPairs.get(pairKey) ?? 0;
        seenPlayerPairs.set(pairKey, prevCount + 1);
        const rdPart = /^\d+\.(\d+)$/.exec(clean(h.Round));
        if (prevCount > 0 && (rdPart || !g.isStandardStart)) {
          const partNo = rdPart ? Number(rdPart[1]) : prevCount + 1;
          chapter = `${w} - ${bNamed} (Part ${partNo})`;
        }
      }

      h.BookOrder = String(idx + 1);
      h.BookChapter = chapter;
      h.BookKind = kind;
    }
    stats.textSections = textSections;
  }
  if (!glyphVotes) {
    stats.trappedMoves = countTrappedMoves(games);
  }
  const pgn = games.map((g) => writeGame(g)).join('\n\n') + '\n';
  return {
    games,
    stats,
    warnings,
    pgn,
    consumedIndices: ex.consumed,
    gamePages,
    ...(unlinkedEndnotes.length ? { unlinkedEndnotes } : {}),
  };
}

/**
 * Deterministic move-tree parser for a single diagram FEN + candidate solution paragraphs (used by AI Book Enhancer
 * to verify cross-page exercise solutions and repaired OCR move snippets strictly against legal moves on the board).
 * Tries the given turn first; if 0 moves parse and `tryOppositeTurn` is true, also tests the opposite side to move.
 */
export function parseBookParagraphsOnFen(
  fen: string,
  paragraphs: BookParagraph[],
  opts: { bare?: boolean; tryOppositeTurn?: boolean } = {},
): { game: Game; placedMoves: number; usedFlippedTurn: boolean } | null {
  const tryParse = (testFen: string): { game: Game; placedMoves: number } | null => {
    let pos: Position;
    try {
      pos = Position.fromFen(testFen);
    } catch {
      return null;
    }
    const parts = pos.fen().split(' ');
    const placement = parts[0];
    const turn = parts[1] === 'b' ? 'b' : 'w';
    const b = new Builder({}, Boolean(opts.bare));
    if (!b.startFrom(placement, turn, pos.fen())) return null;
    for (const p of paragraphs) b.paragraph(p);
    b.promoteLines();
    b.tidy();
    const countNodes = (n: GameNode): number => n.children.reduce((s, c) => s + 1 + countNodes(c), 0);
    const placedMoves = countNodes(b.game.root);
    return placedMoves > 0 ? { game: b.game, placedMoves } : null;
  };

  const origTurn = fen.trim().split(/\s+/)[1] === 'b' ? 'b' : 'w';
  const primary = tryParse(fen);
  if (primary) {
    const finalTurn = primary.game.startFen.trim().split(/\s+/)[1] === 'b' ? 'b' : 'w';
    return { ...primary, usedFlippedTurn: finalTurn !== origTurn };
  }

  if (opts.tryOppositeTurn) {
    const parts = fen.trim().split(/\s+/);
    if (parts.length >= 2) {
      parts[1] = parts[1] === 'b' ? 'w' : 'b';
      const flipped = tryParse(parts.join(' '));
      if (flipped) return { ...flipped, usedFlippedTurn: true };
    }
  }
  return null;
}
