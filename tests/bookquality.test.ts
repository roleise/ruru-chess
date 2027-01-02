import { describe, expect, it } from 'vitest';
import type { BookStats } from '../src/core/bookparse.ts';
import { bookVerdict, moveTokens, textWarning, worstPages } from '../src/core/bookquality.ts';

const stats = (o: Partial<BookStats>): BookStats => ({ games: 10, moves: 0, variations: 0, comments: 0, nags: 0, arrows: 0, circles: 0, unplaced: 0, ...o });

describe('ποιότητα ανάγνωσης βιβλίου', () => {
  it('καθαρές και χαλασμένες κινήσεις στο κείμενο', () => {
    expect(moveTokens('1.e4 e5 2.Nf3 Nc6 3.Bc4 (3.d4 exd4) 12...Rxh4! 0-0-0 ♘f3 ¤f6†')).toEqual({ squares: 10, clean: 10 });
    expect(moveTokens('Ei:d1 illb1 lt\'le4 33...uc1+ and the e4-e5 push')).toEqual({ squares: 5, clean: 1 });
  });

  it('έγκαιρη ένδειξη: σκαναρισμένο, χαλασμένο κείμενο, κανονικό', () => {
    expect(textWarning({ read: 10, ocr: 10, squares: 0, clean: 0 })).toBe('scanned');
    expect(textWarning({ read: 100, ocr: 1, squares: 184, clean: 78 })).toBe('garbled');
    expect(textWarning({ read: 100, ocr: 1, squares: 10043, clean: 9347 })).toBeNull();
    expect(textWarning({ read: 3, ocr: 3, squares: 20, clean: 2 })).toBeNull(); // too early
    expect(textWarning(undefined)).toBeNull();
  });

  it('ετυμηγορία: ψηφιακά βιβλία καλή, σκαναρισμένα πειραματική', () => {
    expect(bookVerdict(stats({ moves: 27127, unplaced: 130, ocrPages: 1 }), 303).level).toBe('good');
    expect(bookVerdict(stats({ moves: 5721, unplaced: 42, ocrPages: 2 }), 470).level).toBe('good');
    expect(bookVerdict(stats({ moves: 51614, unplaced: 1330, ocrPages: 1 }), 875).level).toBe('good');
    const ex = bookVerdict(stats({ moves: 15, unplaced: 187, diagrams: 494, verified: 3, ocrPages: 2 }), 126);
    expect(ex.level).toBe('experimental');
    expect(ex.issues).toEqual(['moves', 'diagrams']);
    expect(bookVerdict(stats({ moves: 22, unplaced: 590, diagrams: 207, verified: 9, ocrPages: 141 }), 141).level).toBe('experimental');
    expect(bookVerdict(stats({ moves: 2376, unplaced: 880, diagrams: 314, verified: 29, ocrPages: 114 }), 116).level).toBe('experimental');
    const ko = bookVerdict(stats({ moves: 17030, unplaced: 13000, ocrPages: 7 }), 722, [], { read: 722, ocr: 7, squares: 1000, clean: 400 });
    expect(ko.level).toBe('partial');
    expect(ko.issues).toEqual(['moves', 'text']);
  });

  it('σελίδες με τα περισσότερα προβλήματα', () => {
    const w = [5, 9, 9, 3, 9, 5, 7].map((page) => ({ page, text: '' }));
    expect(worstPages(w, 3)).toEqual([
      { page: 9, count: 3 },
      { page: 5, count: 2 },
      { page: 3, count: 1 },
    ]);
    expect(bookVerdict(stats({ moves: 100, unplaced: 100 }), 10, w).worst[0]).toEqual({ page: 9, count: 3 });
  });

  it('ειλικρινής 4-δείκτης πιστότητας (placed, intact, confirmed diagrams, exercisesSolved)', () => {
    // High placed% (95%) but 50% missing diagrams and 50% split games -> honest ~76% fidelity & partial level
    const vSplit = bookVerdict(
      stats({ games: 15, moves: 950, unplaced: 50, diagrams: 100, verified: 50, splitParts: 5 }),
      200,
    );
    expect(vSplit.placed).toBeCloseTo(0.95, 2);
    expect(vSplit.confirmed).toBeCloseTo(0.5, 2);
    expect(vSplit.intact).toBeCloseTo(0.5, 2);
    expect(vSplit.fidelity).toBeLessThan(0.8);
    expect(vSplit.fidelity).toBeCloseTo((0.5 * 0.95 + 0.2 * 0.5 + 0.15 * 0.5) / 0.85, 3);
    expect(vSplit.issues).toContain('splits');
    expect(vSplit.level).toBe('partial');

    // Pure exercise book: 100% solved, 98% placed, 96% confirmed diagrams -> high fidelity, intact omitted
    const vEx = bookVerdict(
      stats({ games: 100, exercises: 100, solved: 100, moves: 980, unplaced: 20, diagrams: 100, verified: 96, splitParts: 0 }),
      120,
    );
    expect(vEx.intact).toBeUndefined();
    expect(vEx.exercisesSolved).toBe(1);
    expect(vEx.fidelity).toBeGreaterThan(0.97);
    expect(vEx.level).toBe('good');
  });

  it('Wave 2: trappedMoves lowers fidelity and flags trapped issue while preserving verdict.placed', () => {
    const clean = bookVerdict(stats({ moves: 1000, unplaced: 20, trappedMoves: 0 }), 100);
    expect(clean.placed).toBeCloseTo(1000 / 1020, 4);
    expect(clean.trappedMoves).toBe(0);
    expect(clean.issues).not.toContain('trapped');
    expect(clean.level).toBe('good');

    // High placed% (~98%) on paper, but 600 moves trapped in comments -> honest fidelity drops to ~61.7% & partial level!
    const trapped = bookVerdict(stats({ moves: 1000, unplaced: 20, trappedMoves: 600 }), 100);
    expect(trapped.placed).toBeCloseTo(1000 / 1020, 4);
    expect(trapped.trappedMoves).toBe(600);
    expect(trapped.fidelity).toBeCloseTo(1000 / 1620, 4);
    expect(trapped.fidelity).toBeLessThan(clean.fidelity - 0.3);
    expect(trapped.issues).toContain('trapped');
    expect(trapped.level).toBe('partial');

    // Extreme trapping (more trapped than placed) -> experimental
    const severe = bookVerdict(stats({ moves: 500, unplaced: 10, trappedMoves: 800 }), 100);
    expect(severe.level).toBe('experimental');
    expect(severe.issues).toContain('trapped');
  });
});
