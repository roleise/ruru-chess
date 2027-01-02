/**
 * Player and class names: two names count as the same when they differ only in spaces, case or accents
 * ("Νίκος", " ΝΙΚΟΣ ", "νικος"). The core itself does not check names; the organizer's windows and the server do.
 */

/** A name as stored: trimmed, one space between words (case and accents kept). */
export function cleanName(name: string): string {
  return name.trim().replace(/\s+/g, ' ');
}

/** Key for comparing names: cleaned, without accents (NFD, combining marks dropped), lower case, final sigma as sigma. */
export function nameKey(name: string): string {
  return cleanName(name.normalize('NFD').replace(/\p{M}/gu, ''))
    .toLowerCase()
    .replace(/ς/g, 'σ');
}

/** Names whose key appears more than once, each given once as first written. */
export function duplicateNames(names: readonly string[]): string[] {
  const seen = new Map<string, number>();
  const out: string[] = [];
  for (const n of names) {
    const k = nameKey(n);
    const c = (seen.get(k) ?? 0) + 1;
    seen.set(k, c);
    if (c === 2) out.push(cleanName(names.find((x) => nameKey(x) === k)!));
  }
  return out;
}
