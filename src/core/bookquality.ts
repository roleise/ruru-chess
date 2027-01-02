// How cleanly a book was parsed in "Book to Database" (beta): early indicator while reading the PDF and
// verdict after parsing. Digital PDFs (native text) parse well; scanned PDFs or ones with
// garbled text are experimental and the output will have gaps.
import type { BookStats, BookWarning } from './bookparse.ts';

/**
 * Text quality measured while reading the book, before OCR and parsing: pages read, how many
 * go to OCR (scanned or garbage text), and on the remaining pages, tokens containing a board square
 * and how many are clean moves. A scanned book with bad embedded OCR ("Ei:d1", "illb1") or piece symbols
 * lacking ToUnicode ("lt'le4") looks like normal text, but yields few clean moves.
 */
export interface TextScan {
  read: number;
  ocr: number;
  squares: number;
  clean: number;
}

/** A move as written in a book: move number, piece (letter or symbol), squares, promotion, evaluation glyphs. */
const CLEAN_MOVE_RE = /^[([]?(?:\d{1,3}\s?\.{1,3}|…)?(?:[KQRBN♔♕♖♗♘♚♛♜♝♞¢£¤¥¦]?[a-h]?[1-8]?[x:×-]?[a-h][1-8](?:=?[QRBN♕♖♗♘♛♜♝♞])?|[O0]-[O0](?:-[O0])?)(?:e\.p\.)?[+#†‡]?[!?]{0,2}[)\],;:.]*$/;

/** Tokens containing a board square in the text and how many are clean moves (for `TextScan`). */
export function moveTokens(text: string): { squares: number; clean: number } {
  let squares = 0;
  let clean = 0;
  for (const w of text.split(/\s+/)) {
    if (!/[a-h][1-8]/.test(w)) continue;
    squares++;
    if (CLEAN_MOVE_RE.test(w)) clean++;
  }
  return { squares, clean };
}

/**
 * Early quality signal while reading: "scanned" when >=30% of pages go to OCR, "garbled" when under 60% of
 * tokens with a square are clean moves. Waits for a few pages or tokens before deciding so the front matter
 * does not mislead it.
 */
export function textWarning(s: TextScan | undefined): 'scanned' | 'garbled' | null {
  if (!s) return null;
  if (s.read >= 5 && s.ocr >= s.read * 0.3) return 'scanned';
  if (s.squares >= 50 && s.clean < s.squares * 0.6) return 'garbled';
  return null;
}

export type BookLevel = 'good' | 'partial' | 'experimental';
/** what degraded parsing: off-tree moves, OCR pages, unverified diagrams, garbled text, split games, trapped moves */
export type BookIssue = 'moves' | 'ocr' | 'diagrams' | 'text' | 'splits' | 'trapped';

export interface BookVerdict {
  level: BookLevel;
  /** honest weighted overall fidelity (0-1) across placed moves (including trapped penalty), intact games, confirmed diagrams, and solved exercises */
  fidelity: number;
  /** moves added to the tree out of all found (0-1) */
  placed: number;
  /** OCR pages out of total pages (0-1) */
  ocr: number;
  /** image diagrams confirmed by moves (0-1), when present */
  confirmed?: number;
  /** annotated player games kept intact without unmerged split parts (0-1), when present */
  intact?: number;
  /** exercises with a move solution out of all exercises (0-1), when present */
  exercisesSolved?: number;
  /** numbered moves trapped in chains (>= 2) inside comments/preComments, when measured */
  trappedMoves?: number;
  issues: BookIssue[];
  /** pages with the most off-tree moves */
  worst: Array<{ page: number; count: number }>;
}

/** Top `n` pages with the most warnings (moves left as plain text). */
export function worstPages(warnings: BookWarning[], n = 5): Array<{ page: number; count: number }> {
  const by = new Map<number, number>();
  for (const w of warnings) by.set(w.page, (by.get(w.page) ?? 0) + 1);
  return [...by]
    .map(([page, count]) => ({ page, count }))
    .sort((a, b) => b.count - a.count || a.page - b.page)
    .slice(0, n);
}

/**
 * Post-parse verdict. Good: >=90% of moves in tree, <20% OCR pages, image diagrams
 * (when >=20) at least half confirmed, intact games >=80% (when measured), and text without garbled moves.
 * Experimental: under 50 moves, or under half in tree, or mostly-OCR book without >=90% in tree. Otherwise partial.
 */
export function bookVerdict(stats: BookStats, pages: number, warnings: BookWarning[] = [], scan?: TextScan): BookVerdict {
  const found = stats.moves + stats.unplaced;
  const placed = found ? stats.moves / found : 0;
  const trapped = Math.max(0, stats.trappedMoves ?? 0);
  const effectiveFound = found + trapped;
  const effectivePlaced = effectiveFound ? stats.moves / effectiveFound : 0;
  const ocr = pages ? Math.min(1, (stats.ocrPages ?? 0) / pages) : 0;
  const diagrams = stats.diagrams ?? 0;
  const confirmed = diagrams ? Math.min(1, (stats.verified ?? 0) / diagrams) : undefined;
  const gameEntries = Math.max(0, stats.games - (stats.textSections ?? 0) - (stats.exercises ?? 0));
  const intact =
    stats.splitParts !== undefined && gameEntries > 0
      ? Math.max(0, Math.min(1, 1 - stats.splitParts / Math.max(1, gameEntries - stats.splitParts)))
      : undefined;
  const exercisesSolved =
    stats.exercises && stats.exercises > 0
      ? Math.max(0, Math.min(1, (stats.solved ?? 0) / stats.exercises))
      : undefined;

  let wSum = 0.5 * effectivePlaced;
  let wTot = 0.5;
  if (confirmed !== undefined) {
    wSum += 0.2 * confirmed;
    wTot += 0.2;
  }
  if (intact !== undefined) {
    wSum += 0.15 * intact;
    wTot += 0.15;
  }
  if (exercisesSolved !== undefined) {
    wSum += 0.15 * exercisesSolved;
    wTot += 0.15;
  }
  const fidelity = wTot > 0 ? wSum / wTot : effectivePlaced;

  const issues: BookIssue[] = [];
  if (placed < 0.9) issues.push('moves');
  if (ocr >= 0.2) issues.push('ocr');
  if (diagrams >= 20 && confirmed! < 0.5) issues.push('diagrams');
  if (intact !== undefined && intact < 0.8) issues.push('splits');
  if (trapped >= 20 && trapped > stats.moves * 0.05) issues.push('trapped');
  if (textWarning(scan) === 'garbled') issues.push('text');
  const level: BookLevel =
    stats.moves < 50 || effectivePlaced < 0.5 || (ocr >= 0.5 && effectivePlaced < 0.9)
      ? 'experimental'
      : issues.length
        ? 'partial'
        : 'good';
  return {
    level,
    fidelity,
    placed,
    ocr,
    ...(confirmed === undefined ? {} : { confirmed }),
    ...(intact === undefined ? {} : { intact }),
    ...(exercisesSolved === undefined ? {} : { exercisesSolved }),
    ...(stats.trappedMoves === undefined ? {} : { trappedMoves: trapped }),
    issues,
    worst: worstPages(warnings),
  };
}
