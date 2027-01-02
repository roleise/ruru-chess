/**
 * Round-robin pairings as in the published Berger tables. Players are numbered 1..N with N even; with an odd
 * number of players N = n + 1, and whoever is paired with N rests in that round.
 */

/** Pairs [white, black] of round r (1-based), in board order. */
export function bergerRound(n: number, r: number): Array<[number, number]> {
  const N = n % 2 ? n + 1 : n;
  const M = N - 1;
  const p = (((r - 1) * (N / 2)) % M) + 1;
  const pairs: Array<[number, number]> = [r % 2 ? [p, N] : [N, p]];
  for (let k = 1; k < N / 2; k++) pairs.push([((p - 1 + k) % M) + 1, ((((p - 1 - k) % M) + M) % M) + 1]);
  return pairs;
}

/**
 * All rounds. Double round-robin: the second cycle repeats the first with colours reversed, and the last two
 * rounds of the first cycle swap places so that nobody gets the same colour three times in a row.
 */
export function bergerTable(n: number, double = false): Array<Array<[number, number]>> {
  const N = n % 2 ? n + 1 : n;
  const first = Array.from({ length: N - 1 }, (_, i) => bergerRound(n, i + 1));
  if (!double) return first;
  const second = first.map((round) => round.map(([w, b]): [number, number] => [b, w]));
  if (first.length >= 3) [first[first.length - 2], first[first.length - 1]] = [first[first.length - 1], first[first.length - 2]];
  return [...first, ...second];
}
