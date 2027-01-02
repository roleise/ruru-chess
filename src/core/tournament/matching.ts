/**
 * Maximum matching in a general graph (Edmonds' blossom algorithm, O(V^3)).
 *
 * adj[v][u] is true when v and u may be paired (symmetric). Only vertices with alive[v] take part.
 * `init` is an optional valid starting matching: the search only augments from free vertices, so completing
 * a matching that is almost perfect is quick. Returns mate[v], or -1 when v is unmatched.
 */
export function maxMatching(adj: readonly (readonly boolean[])[], alive?: readonly boolean[], init?: readonly number[]): number[] {
  const n = adj.length;
  const on = (v: number) => !alive || alive[v];
  const match = init ? [...init] : new Array<number>(n).fill(-1);
  const p = new Array<number>(n);
  const base = new Array<number>(n);
  const used = new Array<boolean>(n);
  const blossom = new Array<boolean>(n);
  const q: number[] = [];

  const lca = (a: number, b: number): number => {
    const seen = new Array<boolean>(n).fill(false);
    for (;;) {
      a = base[a];
      seen[a] = true;
      if (match[a] === -1) break;
      a = p[match[a]];
    }
    for (;;) {
      b = base[b];
      if (seen[b]) return b;
      b = p[match[b]];
    }
  };

  const markPath = (v: number, b: number, child: number) => {
    while (base[v] !== b) {
      blossom[base[v]] = true;
      blossom[base[match[v]]] = true;
      p[v] = child;
      child = match[v];
      v = p[match[v]];
    }
  };

  const findPath = (root: number): number => {
    used.fill(false);
    p.fill(-1);
    for (let i = 0; i < n; i++) base[i] = i;
    used[root] = true;
    q.length = 0;
    q.push(root);
    for (let qh = 0; qh < q.length; qh++) {
      const v = q[qh];
      for (let to = 0; to < n; to++) {
        if (!adj[v][to] || !on(to) || base[v] === base[to] || match[v] === to) continue;
        if (to === root || (match[to] !== -1 && p[match[to]] !== -1)) {
          const cur = lca(v, to);
          blossom.fill(false);
          markPath(v, cur, to);
          markPath(to, cur, v);
          for (let i = 0; i < n; i++) {
            if (!blossom[base[i]]) continue;
            base[i] = cur;
            if (!used[i]) {
              used[i] = true;
              q.push(i);
            }
          }
        } else if (p[to] === -1) {
          p[to] = v;
          if (match[to] === -1) return to;
          used[match[to]] = true;
          q.push(match[to]);
        }
      }
    }
    return -1;
  };

  for (let v = 0; v < n; v++) {
    if (!on(v) || match[v] !== -1) continue;
    let u = findPath(v);
    while (u !== -1) {
      const pv = p[u];
      const ppv = match[pv];
      match[u] = pv;
      match[pv] = u;
      u = ppv;
    }
  }
  return match;
}

/** True when every alive vertex is matched. */
export function isPerfect(mate: readonly number[], alive?: readonly boolean[]): boolean {
  return mate.every((m, v) => m !== -1 || (alive !== undefined && !alive[v]));
}
