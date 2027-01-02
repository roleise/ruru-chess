import { describe, expect, it } from 'vitest';
import type { DbInfo } from '../src/web/api.ts';
import { GROUP_BLACK, GROUP_WHITE, groupDisplayLabel, matchesGroup, visibleDbs } from '../src/web/libraryView.ts';

function makeDb(id: string, name: string, extra: Partial<DbInfo> = {}): DbInfo {
  return {
    id,
    name,
    file: `/tmp/${id}.kbdb`,
    kind: 'user',
    games: 10,
    size: 1024,
    created: 1000,
    busy: null,
    indexStale: false,
    ...extra,
  };
}

describe('library database groups', () => {
  const dbs: DbInfo[] = [
    makeDb('w1', 'White 1.e4'),
    makeDb('b1', 'Sicilian Najdorf'),
    makeDb('c1', 'Endgame Studies'),
    makeDb('u1', 'Unsorted Games'),
  ];
  const dbGroups: Record<string, string> = {
    w1: GROUP_WHITE,
    b1: GROUP_BLACK,
    c1: 'Studies',
  };

  it('filters databases by built-in and custom groups cleanly', () => {
    expect(visibleDbs(dbs, '', 'all', 'name', { favorites: [], now: 2000, group: null, dbGroups }).map((d) => d.id)).toEqual(['c1', 'b1', 'u1', 'w1']);
    expect(visibleDbs(dbs, '', 'all', 'name', { favorites: [], now: 2000, group: GROUP_WHITE, dbGroups }).map((d) => d.id)).toEqual(['w1']);
    expect(visibleDbs(dbs, '', 'all', 'name', { favorites: [], now: 2000, group: GROUP_BLACK, dbGroups }).map((d) => d.id)).toEqual(['b1']);
    expect(visibleDbs(dbs, '', 'all', 'name', { favorites: [], now: 2000, group: 'Studies', dbGroups }).map((d) => d.id)).toEqual(['c1']);
  });

  it('combines group filter with search query and favorites filter', () => {
    const ctx = { favorites: ['w1', 'b1'], now: 2000, group: GROUP_WHITE, dbGroups };
    expect(visibleDbs(dbs, 'e4', 'fav', 'name', ctx).map((d) => d.id)).toEqual(['w1']);
    expect(visibleDbs(dbs, 'sicilian', 'fav', 'name', ctx)).toEqual([]);
    expect(matchesGroup(dbs[3], { favorites: [], now: 2000, group: GROUP_WHITE, dbGroups })).toBe(false);
    expect(groupDisplayLabel(GROUP_WHITE)).toBe('With White');
    expect(groupDisplayLabel(GROUP_BLACK)).toBe('With Black');
    expect(groupDisplayLabel('Studies')).toBe('Studies');
  });
});
