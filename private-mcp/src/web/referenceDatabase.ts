import type { DbInfo } from './api.ts';

/** Κρατά την επιλεγμένη βάση και κατά την ενημέρωση του ευρετηρίου. */
export function referenceDatabase(library: DbInfo[], selected: string | null): string | null {
  if (selected && library.some((db) => db.id === selected)) return selected;
  return [...library].filter((db) => db.games > 0 && db.busy?.kind !== 'convert').sort((a, b) => b.games - a.games)[0]?.id ?? null;
}
