/**
 * Double knockout bracket: winners bracket (W), losers bracket (L), grand final (GF) and a reset final (GF2)
 * that is played only when the losers-bracket champion wins the grand final.
 *
 * With S = 2^K slots the losers bracket has 2(K-1) rounds. Odd rounds pair the winners of the previous
 * losers round; even rounds bring in the losers of a winners round. Those drop in reversed order every other
 * time, so that a player does not meet again, right away, someone they beat earlier. Byes go into the losers
 * bracket too ('bye' slots) and nobody is knocked out by a bye.
 *
 * `round` is the time slot: W k plays in slot k, L m in slot m + 1, GF in 2K, GF2 in 2K + 1.
 */
import { firstSlots, side } from './knockout.ts';
import type { Match } from './types.ts';

export function buildDoubleKo(seeded: readonly number[]): Match[] {
  const slots = firstSlots(seeded);
  const S = slots.length;
  const K = Math.log2(S);
  const LB = 2 * (K - 1);
  const lbCount = (m: number) => S >> (Math.floor((m + 1) / 2) + 1);
  const ms: Match[] = [];
  for (let k = 1; k <= K; k++) {
    const cnt = S >> k;
    for (let j = 1; j <= cnt; j++) {
      const winnerTo: [string, 'a' | 'b'] = k < K ? [`W${k + 1}-${Math.ceil(j / 2)}`, side(j)] : ['GF', 'a'];
      let loserTo: [string, 'a' | 'b'];
      if (k === 1) loserTo = K === 1 ? ['GF', 'b'] : [`L1-${Math.ceil(j / 2)}`, side(j)];
      else loserTo = [`L${2 * (k - 1)}-${(k - 1) % 2 === 1 ? cnt + 1 - j : j}`, 'b'];
      ms.push({ id: `W${k}-${j}`, round: k, a: k === 1 ? slots[2 * j - 2] : null, b: k === 1 ? slots[2 * j - 1] : null, games: [], winnerTo, loserTo });
    }
  }
  for (let m = 1; m <= LB; m++) {
    for (let j = 1; j <= lbCount(m); j++) {
      let winnerTo: [string, 'a' | 'b'];
      if (m === LB) winnerTo = ['GF', 'b'];
      else if (m % 2 === 1) winnerTo = [`L${m + 1}-${j}`, 'a'];
      else winnerTo = [`L${m + 1}-${Math.ceil(j / 2)}`, side(j)];
      ms.push({ id: `L${m}-${j}`, round: m + 1, a: null, b: null, games: [], winnerTo });
    }
  }
  ms.push({ id: 'GF', round: 2 * K, a: null, b: null, games: [] });
  ms.push({ id: 'GF2', round: 2 * K + 1, a: null, b: null, games: [] });
  // stable sort by time slot keeps every match after the matches that feed it
  return ms.sort((x, y) => x.round - y.round);
}
