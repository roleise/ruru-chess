import { describe, expect, it } from 'vitest';
import {
  formatBenchmarkMarkdown,
  runSyntheticBookAiBenchmark,
} from '../../scripts/benchmark-book-ai.ts';

describe('Wave 4b Book Parser AI A/B Benchmark (3 books: without AI vs with Book AI)', () => {
  it('measures clear verified gains across all 3 books with 100% valid PGN and 0 accepted hallucinations', async () => {
    const results = await runSyntheticBookAiBenchmark();
    expect(results).toHaveLength(3);

    const [book1, book2, book3] = results;

    // Book 1: Tactical Exercises Workbook (4 cross-page exercises solved including flipped turn; 1 decoy hallucination rejected!)
    expect(book1.withoutAi.exercises).toBe(5);
    expect(book1.withoutAi.solved).toBe(0);
    expect(book1.withAi.solved).toBe(4);
    expect(book1.withAi.aiStats?.aiSolvedExercises).toBe(4);
    expect(book1.hallucinationsRejected).toBe(1);
    expect(book1.deltaFidelityPct).toBeGreaterThan(10);
    expect(book1.withAi.validGamesPct).toBe(100);

    // Book 2: Annotated Classic Games Collection (split game stitched + PUA/OCR damaged moves repaired)
    expect(book2.withoutAi.splitParts).toBeGreaterThanOrEqual(1);
    expect(book2.withAi.splitParts).toBe(0);
    expect(book2.withAi.aiStats?.mergedParts).toBeGreaterThanOrEqual(1);
    expect(book2.withAi.aiStats?.aiRepairedMoves).toBeGreaterThanOrEqual(5);
    expect(book2.deltaMoves).toBeGreaterThanOrEqual(5);
    expect(book2.withAi.fidelityPct).toBeGreaterThan(book2.withoutAi.fidelityPct);
    expect(book2.withAi.validGamesPct).toBe(100);

    // Book 3: Two-Column Strategy & Endgame Manual (2 scrambled diagrams unscrambled + 2 separated exercises solved)
    expect(book3.withAi.aiStats?.aiRepairedMoves).toBeGreaterThanOrEqual(10);
    expect(book3.withAi.solved).toBe(2);
    expect(book3.withoutAi.solved).toBe(0);
    expect(book3.deltaFidelityPct).toBeGreaterThan(10);
    expect(book3.withAi.validGamesPct).toBe(100);

    const md = formatBenchmarkMarkdown(results);
    expect(md).toContain('Book 1: Tactical Exercises Workbook');
    expect(md).toContain('Book 2: Annotated Classic Games Collection');
    expect(md).toContain('Book 3: Two-Column Strategy & Endgame Manual');
    expect(md).not.toMatch(/[\u2013\u2014]/);
  });
});
