import { describe, expect, it } from 'vitest';
import { TreeLruCache, shouldFetchPositionGames, treeCacheKey } from '../src/web/components/treeCache.ts';
import { clientPointToSquare } from '../src/web/components/boardCoords.ts';
import { squareName } from '../src/core/chess.ts';

describe('TreePanel client cache & request gating', () => {
  it('TreeLruCache evicts least-recently-used entries and refreshes on get', () => {
    const cache = new TreeLruCache<number>(2);
    cache.set('a', 1);
    cache.set('b', 2);
    expect(cache.get('a')).toBe(1); // 'a' becomes MRU, 'b' is now LRU
    cache.set('c', 3); // evicts 'b'
    expect(cache.get('b')).toBeUndefined();
    expect(cache.get('a')).toBe(1);
    expect(cache.get('c')).toBe(3);
  });

  it('TreeLruCache invalidates only entries matching a database prefix', () => {
    const cache = new TreeLruCache<string>(10);
    cache.set(treeCacheKey('db1', 100, false, 'fenA'), 'v1');
    cache.set(treeCacheKey('db1', 100, false, 'fenB'), 'v2');
    cache.set(treeCacheKey('db2', 50, false, 'fenA'), 'v3');
    cache.deleteByPrefix('db1\0');
    expect(cache.size).toBe(1);
    expect(cache.get(treeCacheKey('db2', 50, false, 'fenA'))).toBe('v3');
  });

  it('treeCacheKey changes when game count or indexStale changes', () => {
    const k1 = treeCacheKey('db1', 100, false, 'fen');
    const k2 = treeCacheKey('db1', 101, false, 'fen');
    const k3 = treeCacheKey('db1', 100, true, 'fen');
    expect(k1).not.toBe(k2);
    expect(k1).not.toBe(k3);
  });

  it('shouldFetchPositionGames skips unindexed and empty positions', () => {
    expect(shouldFetchPositionGames(null)).toBe(false);
    expect(shouldFetchPositionGames({ indexed: false, total: 0 })).toBe(false);
    expect(shouldFetchPositionGames({ indexed: false, total: 50 })).toBe(false);
    expect(shouldFetchPositionGames({ indexed: true, total: 0 })).toBe(false);
    expect(shouldFetchPositionGames({ indexed: true, total: 1 })).toBe(true);
  });
});

describe('Board cached-rect coordinate conversion', () => {
  const rect = { left: 100, top: 200, width: 400, height: 400 }; // 50px per square

  it('maps client points to squares accurately for White orientation', () => {
    // a8 is top-left (x=125, y=225), h1 is bottom-right (x=475, y=575), e4 is file 4, rank 3 (x=325, y=425)
    expect(squareName(clientPointToSquare(125, 225, rect, false).sq)).toBe('a8');
    expect(squareName(clientPointToSquare(475, 575, rect, false).sq)).toBe('h1');
    expect(squareName(clientPointToSquare(325, 425, rect, false).sq)).toBe('e4');
  });

  it('maps client points accurately for flipped (Black) orientation', () => {
    expect(squareName(clientPointToSquare(125, 225, rect, true).sq)).toBe('h1');
    expect(squareName(clientPointToSquare(475, 575, rect, true).sq)).toBe('a8');
  });

  it('returns sq=-1 for out-of-bounds points or zero-sized rect', () => {
    expect(clientPointToSquare(50, 225, rect, false).sq).toBe(-1);
    expect(clientPointToSquare(550, 225, rect, false).sq).toBe(-1);
    expect(clientPointToSquare(125, 225, { left: 0, top: 0, width: 0, height: 0 }, false).sq).toBe(-1);
  });
});
