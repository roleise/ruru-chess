import { describe, expect, it } from 'vitest';
import { isPerfect, maxMatching } from '../../src/core/tournament/matching.ts';
import { rng } from '../../src/core/tournament/rng.ts';

function graph(n: number, edges: Array<[number, number]>): boolean[][] {
  const adj = Array.from({ length: n }, () => new Array<boolean>(n).fill(false));
  for (const [a, b] of edges) adj[a][b] = adj[b][a] = true;
  return adj;
}

/** Size of a maximum matching by trying everything (small graphs only). */
function bruteForce(adj: boolean[][], alive: boolean[]): number {
  const n = adj.length;
  const go = (used: number): number => {
    let v = 0;
    while (v < n && (used & (1 << v) || !alive[v])) v++;
    if (v === n) return 0;
    let best = go(used | (1 << v));
    for (let u = v + 1; u < n; u++) if (alive[u] && !(used & (1 << u)) && adj[v][u]) best = Math.max(best, 1 + go(used | (1 << v) | (1 << u)));
    return best;
  };
  return go(0);
}

function check(mate: number[], adj: boolean[][], alive: boolean[]) {
  mate.forEach((m, v) => {
    if (m === -1) return;
    expect(alive[v] && alive[m]).toBe(true);
    expect(mate[m]).toBe(v);
    expect(adj[v][m]).toBe(true);
  });
}

describe('maximum matching (Edmonds)', () => {
  it('finds the perfect matching through an odd cycle (blossom)', () => {
    // triangle 0-1-2 with a tail 2-3-4-5: a greedy 1-2 first would leave 0 alone
    const adj = graph(6, [[0, 1], [1, 2], [2, 0], [2, 3], [3, 4], [4, 5]]);
    const mate = maxMatching(adj, undefined, [-1, 2, 1, 4, 3, -1]);
    expect(isPerfect(mate)).toBe(true);
    check(mate, adj, new Array(6).fill(true));
  });

  it('says no when there is no perfect matching (star)', () => {
    const adj = graph(4, [[0, 1], [0, 2], [0, 3]]);
    expect(isPerfect(maxMatching(adj))).toBe(false);
  });

  it('agrees with brute force on 500 random graphs, with dead vertices and a starting matching', () => {
    const rand = rng(12345, 'matching-test');
    for (let t = 0; t < 500; t++) {
      const n = 1 + Math.floor(rand() * 10);
      const edges: Array<[number, number]> = [];
      const p = rand();
      for (let a = 0; a < n; a++) for (let b = a + 1; b < n; b++) if (rand() < p) edges.push([a, b]);
      const adj = graph(n, edges);
      const alive = Array.from({ length: n }, () => rand() < 0.85);
      // a greedy starting matching among alive vertices
      const init = new Array<number>(n).fill(-1);
      if (t % 2) for (const [a, b] of edges) if (alive[a] && alive[b] && init[a] === -1 && init[b] === -1) [init[a], init[b]] = [b, a];
      const mate = maxMatching(adj, alive, t % 2 ? init : undefined);
      check(mate, adj, alive);
      expect(mate.filter((m) => m !== -1).length / 2, `graph ${t}`).toBe(bruteForce(adj, alive));
    }
  });
});
