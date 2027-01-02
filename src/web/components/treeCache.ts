/**
 * Client-side bounded LRU cache and request gating helpers for `TreePanel`.
 * Keeps Back / Forward / Start / transposition navigation instant (0 ms) while
 * preventing redundant `/position-games` requests on unindexed or empty positions.
 */

export class TreeLruCache<V> {
  private map = new Map<string, V>();
  private readonly max: number;

  constructor(max = 128) {
    this.max = max;
  }

  get(key: string): V | undefined {
    const v = this.map.get(key);
    if (v === undefined) return undefined;
    this.map.delete(key);
    this.map.set(key, v);
    return v;
  }

  set(key: string, val: V): void {
    if (this.map.has(key)) this.map.delete(key);
    else if (this.map.size >= this.max) {
      const oldest = this.map.keys().next().value;
      if (oldest !== undefined) this.map.delete(oldest);
    }
    this.map.set(key, val);
  }

  deleteByPrefix(prefix: string): void {
    for (const k of [...this.map.keys()]) {
      if (k.startsWith(prefix)) this.map.delete(k);
    }
  }

  get size(): number {
    return this.map.size;
  }

  clear(): void {
    this.map.clear();
  }
}

export function treeCacheKey(dbId: string, games: number, indexStale: boolean, fen: string): string {
  return `${dbId}\0${games}\0${indexStale ? 1 : 0}\0${fen}`;
}

/** True only when the tree response indicates there are indexed games worth fetching reference rows for. */
export function shouldFetchPositionGames(tree: { indexed: boolean; total: number } | null | undefined): boolean {
  return Boolean(tree && tree.indexed && tree.total > 0);
}
