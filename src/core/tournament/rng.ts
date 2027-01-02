/**
 * Deterministic random numbers for tournaments. Every draw has its own key (for example 'lot', or 'arm' and a
 * match id), so a draw does not depend on which other draws were made before it.
 */
export function rng(seed: number, ...keys: Array<string | number>): () => number {
  let h = (seed >>> 0) ^ 0x6a09e667;
  for (const k of keys) {
    const s = `${k}|`;
    for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 0x01000193) >>> 0;
  }
  let a = h | 0;
  // splitmix32
  return () => {
    a = (a + 0x9e3779b9) | 0;
    let t = a ^ (a >>> 16);
    t = Math.imul(t, 0x21f0aaad);
    t ^= t >>> 15;
    t = Math.imul(t, 0x735a2d97);
    return ((t ^ (t >>> 15)) >>> 0) / 4294967296;
  };
}

/** Fisher-Yates shuffle into a new array. */
export function shuffle<T>(items: readonly T[], rand: () => number): T[] {
  const a = [...items];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}
