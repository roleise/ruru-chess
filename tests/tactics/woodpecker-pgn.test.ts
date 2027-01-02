import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { Tactics } from '../../src/server/tactics/context.ts';
import { puzzleKey } from '../../src/server/tactics/pack.ts';
import { TacticsService } from '../../src/server/tactics/service.ts';

const dirs: string[] = [];

function makeTactics(): { t: Tactics; svc: TacticsService } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ruru-wp-pgn-'));
  dirs.push(dir);
  const t = new Tactics(dir);
  return { t, svc: new TacticsService(t) };
}

afterEach(() => {
  while (dirs.length) {
    const d = dirs.pop()!;
    fs.rmSync(d, { recursive: true, force: true });
  }
});

describe('Woodpecker PGN import and mistakes-only cycles', () => {
  const SAMPLE_PGN = `[Event "Mate in 1"]
[SetUp "1"]
[FEN "6k1/5ppp/8/8/8/8/5PPP/4R1K1 w - - 0 1"]
[Result "1-0"]

1. Re8# 1-0

[Event "Fork"]
[SetUp "1"]
[FEN "r1bqkb1r/pppp1ppp/2n2n2/4p2Q/2B1P3/8/PPPP1PPP/RNB1K1NR w KQkq - 4 4"]
[Result "1-0"]

4. Qxf7# 1-0

[Event "Back rank"]
[SetUp "1"]
[FEN "3r2k1/5ppp/8/8/8/8/5PPP/3R2K1 w - - 0 1"]
[Result "1-0"]

1. Rxd8# 1-0

[Event "Empty game should be skipped"]
[Result "*"]

*`;

  it('imports valid PGN exercises into a Woodpecker set, supports mistakes-only repeat cycle, and tracks stats', () => {
    const { t, svc } = makeTactics();
    try {
      const created = svc.createWoodpeckerFromPgn({
        name: 'My PGN Drills',
        pgn: SAMPLE_PGN,
        targetDays: 14,
      }) as {
        id: number;
        name: string;
        total: number;
        imported: number;
        skipped: number;
        current: { id: number; n: number; total: number; mistakes: number; mistakesOnly: boolean };
      };

      expect(created.name).toBe('My PGN Drills');
      expect(created.total).toBe(3);
      expect(created.imported).toBe(3);
      expect(created.skipped).toBe(1);
      expect(created.current.n).toBe(1);
      expect(created.current.total).toBe(3);
      expect(created.current.mistakesOnly).toBe(false);

      // Cycle 1: solve puzzle 1 correctly, fail puzzles 2 and 3
      const p1 = svc.woodpeckerNextId(created.id, created.current.id)!;
      expect(p1).toBeTruthy();
      svc.attempt({ id: puzzleKey(p1), mode: 'woodpecker', win: true, ms: 4000, deck: created.id, cycle: created.current.id });

      const p2 = svc.woodpeckerNextId(created.id, created.current.id)!;
      expect(p2).toBeTruthy();
      svc.attempt({ id: puzzleKey(p2), mode: 'woodpecker', win: false, ms: 7000, deck: created.id, cycle: created.current.id });

      const p3 = svc.woodpeckerNextId(created.id, created.current.id)!;
      expect(p3).toBeTruthy();
      const res3 = svc.attempt({ id: puzzleKey(p3), mode: 'woodpecker', win: false, ms: 9000, deck: created.id, cycle: created.current.id }) as {
        cycle: { solved: number; total: number; finished: boolean };
      };
      expect(res3.cycle.finished).toBe(true);
      expect(res3.cycle.solved).toBe(3);

      const after1 = svc.woodpecker(created.id) as {
        cycles: Array<{ n: number; solved: number; correct: number; mistakes: number; total_ms: number; mistakesOnly: boolean }>;
        recommendation: { lastMistakes: number };
      };
      expect(after1.cycles[0].correct).toBe(1);
      expect(after1.cycles[0].mistakes).toBe(2);
      expect(after1.cycles[0].total_ms).toBe(20000);
      expect(after1.recommendation.lastMistakes).toBe(2);

      // Cycle 2: repeat ONLY mistakes (should serve exactly p2 and p3!)
      const c2 = svc.startCycle(created.id, 7, true) as {
        current: { id: number; n: number; total: number; mistakesOnly: boolean };
      };
      expect(c2.current.n).toBe(2);
      expect(c2.current.total).toBe(2);
      expect(c2.current.mistakesOnly).toBe(true);

      const c2First = svc.woodpeckerNextId(created.id, c2.current.id)!;
      expect(c2First).toBe(p2);
      svc.attempt({ id: puzzleKey(c2First), mode: 'woodpecker', win: true, ms: 2000, deck: created.id, cycle: c2.current.id });

      const c2Second = svc.woodpeckerNextId(created.id, c2.current.id)!;
      expect(c2Second).toBe(p3);
      const c2End = svc.attempt({ id: puzzleKey(c2Second), mode: 'woodpecker', win: true, ms: 3000, deck: created.id, cycle: c2.current.id }) as {
        cycle: { solved: number; total: number; finished: boolean };
      };
      expect(c2End.cycle.finished).toBe(true);
      expect(c2End.cycle.total).toBe(2);
      expect(svc.woodpeckerNextId(created.id, c2.current.id)).toBeNull();

      // Starting another mistakes-only cycle when previous had 0 mistakes throws cleanly
      expect(() => svc.startCycle(created.id, 3, true)).toThrow();

      // Cycle 3: full cycle still has all 3 puzzles intact!
      const c3 = svc.startCycle(created.id, 7, false) as {
        current: { id: number; n: number; total: number; mistakesOnly: boolean };
      };
      expect(c3.current.n).toBe(3);
      expect(c3.current.total).toBe(3);
      expect(c3.current.mistakesOnly).toBe(false);
      expect(svc.woodpeckerNextId(created.id, c3.current.id)).toBe(p1);
    } finally {
      t.close();
    }
  });

  it('a small set is solved again and again: one day is the end only for a set that once took longer', () => {
    const { t, svc } = makeTactics();
    const DAY = 86_400_000;
    type Set = { id: number; current: { id: number; next: string | null }; recommendation: { nextTargetDays: number; complete: boolean } };
    /** Solves the current cycle, as if it had started so many days ago; the first `missed` puzzles go wrong. */
    const solve = (id: number, days: number, missed = 0) => {
      const cycle = (svc.woodpecker(id) as Set).current.id;
      t.user.db.exec(`UPDATE cycle SET started = ${Date.now() - days * DAY + 3_600_000} WHERE id = ${cycle}`);
      for (let k = 0, p = svc.woodpeckerNextId(id, cycle); p !== null; k++, p = svc.woodpeckerNextId(id, cycle)) svc.attempt({ id: puzzleKey(p), mode: 'woodpecker', win: k >= missed, ms: 1000, cycle });
      return (svc.woodpecker(id) as Set).recommendation;
    };
    try {
      const small = (svc.createWoodpeckerFromPgn({ name: 'Small', pgn: SAMPLE_PGN }) as Set).id;
      for (let n = 1; n <= 6; n++) {
        expect(solve(small, 1), `cycle ${n}`).toMatchObject({ complete: false, nextTargetDays: 1 });
        svc.startCycle(small);
      }
      expect(solve(small, 1).complete).toBe(true);

      const long = (svc.createWoodpeckerFromPgn({ name: 'Long', pgn: SAMPLE_PGN }) as Set).id;
      expect(solve(long, 20, 2)).toMatchObject({ complete: false, nextTargetDays: 10 });
      // a cycle of only the mistakes neither ends the set nor shortens the time of the next full one
      svc.startCycle(long, undefined, true);
      expect(solve(long, 1)).toMatchObject({ complete: false, nextTargetDays: 10 });
      svc.startCycle(long);
      expect(solve(long, 1).complete).toBe(true);
    } finally {
      t.close();
    }
  });
});
