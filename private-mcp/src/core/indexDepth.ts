/**
 * Βάθος ευρετηρίου θέσεων (maxPly) και εκτίμηση μεγέθους δίσκου για .pos / .tree.
 */

export const INDEX_MAX_PLY_MIN = 10;
export const INDEX_MAX_PLY_WHOLE = 400;

/** Προεπιλογές βάθους σε ημικινήσεις (κινήσεις × 2· 400 = ολόκληρη παρτίδα). */
export const INDEX_DEPTH_PRESETS = [24, 40, 60, 80, 120, INDEX_MAX_PLY_WHOLE] as const;

/** Αυτόματη επιλογή βάθους ανάλογα με το πλήθος παρτίδων της βάσης. */
export function autoMaxPly(estimatedGames: number): number {
  if (estimatedGames > 3_000_000) return 24;
  if (estimatedGames > 1_000_000) return 40;
  if (estimatedGames > 300_000) return 80;
  return INDEX_MAX_PLY_WHOLE;
}

/** Επικύρωση/περιορισμός προαιρετικού `maxPly` από αίτημα API (undefined = κράτα υπάρχον ή αυτόματο). */
export function normalizeIndexMaxPly(raw: unknown): number | undefined {
  if (raw === undefined || raw === null || raw === '') return undefined;
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) return undefined;
  return Math.round(Math.min(INDEX_MAX_PLY_WHOLE, Math.max(INDEX_MAX_PLY_MIN, n)));
}

/** Επόμενη προεπιλογή βάθους >= minPly (ή ολόκληρη παρτίδα). */
export function nextIndexDepth(minPly: number): number {
  return INDEX_DEPTH_PRESETS.find((p) => p >= minPly) ?? INDEX_MAX_PLY_WHOLE;
}

/**
 * Κατά προσέγγιση μέγεθος αρχείων ευρετηρίου (.pos + .tree) στον δίσκο.
 * Κάθε εγγραφή .pos είναι 12 bytes· η μέση παρτίδα έχει ~75-85 ημικινήσεις.
 */
export function estimateIndexBytes(games: number, maxPly: number): number {
  if (!Number.isFinite(games) || games <= 0) return 0;
  const p = Math.max(INDEX_MAX_PLY_MIN, Math.min(INDEX_MAX_PLY_WHOLE, maxPly));
  const avgPlies = p <= 60 ? p : p <= 80 ? 60 + (p - 60) * 0.75 : Math.min(85, 75 + (p - 80) * 0.15);
  return Math.round(games * (avgPlies + 1) * 12 * 1.05);
}
