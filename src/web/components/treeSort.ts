/**
 * Pure sorting helpers for TreePanel's Opening Moves table (`.tree-table`) and
 * Reference Games table (`.ref-table`).
 * Missing / zero / unknown (`*`) values always sort to the bottom in both directions.
 */

export type RefSortCol = 'white' | 'welo' | 'black' | 'belo' | 'result' | 'date' | 'continuation';
export type ServerRefSortCol = 'welo' | 'belo' | 'result' | 'date';

export interface RefSort {
  col: RefSortCol;
  desc: boolean;
}

export interface SortableRefGame {
  white: string;
  black: string;
  welo: number;
  belo: number;
  result: number;
  date: number;
  next: string[];
}

export type TreeSortCol = 'move' | 'games' | 'results' | 'score' | 'elo' | 'perf' | 'year';

export interface TreeSort {
  col: TreeSortCol;
  desc: boolean;
}

export interface SortableTreeMove {
  san: string;
  games: number;
  w: number;
  d: number;
  l: number;
  score: number;
  elo: number;
  perf: number;
  year: number;
}

export const DEFAULT_TREE_SORT: TreeSort = { col: 'games', desc: true };

const SERVER_REF_COLS = new Set<ServerRefSortCol>(['welo', 'belo', 'result', 'date']);

export function serverRefSortOf(sort: RefSort | null): { col: ServerRefSortCol; desc: boolean } | undefined {
  if (!sort || !SERVER_REF_COLS.has(sort.col as ServerRefSortCol)) return undefined;
  return { col: sort.col as ServerRefSortCol, desc: sort.desc };
}

export function defaultRefSortDesc(col: RefSortCol): boolean {
  return col === 'welo' || col === 'belo' || col === 'result' || col === 'date';
}

/** 3-state cycle for Reference Games: default ranking -> column default dir -> flipped dir -> default ranking. */
export function nextRefSort(cur: RefSort | null, col: RefSortCol): RefSort | null {
  const def = defaultRefSortDesc(col);
  if (!cur || cur.col !== col) return { col, desc: def };
  if (cur.desc === def) return { col, desc: !def };
  return null;
}

/** 2-state cycle for Opening Moves table. */
export function nextTreeSort(cur: TreeSort, col: TreeSortCol): TreeSort {
  if (cur.col !== col) return { col, desc: col !== 'move' };
  return { col, desc: !cur.desc };
}

function compareNonZero(a: number, b: number, desc: boolean): number {
  if (a === b) return 0;
  if (a === 0) return 1;
  if (b === 0) return -1;
  return desc ? b - a : a - b;
}

function compareText(a: string, b: string, desc: boolean): number {
  const ae = !a || a === '?';
  const be = !b || b === '?';
  if (ae && be) return 0;
  if (ae) return 1;
  if (be) return -1;
  const cmp = a.localeCompare(b, undefined, { sensitivity: 'base' });
  return desc ? -cmp : cmp;
}

const surnameOf = (name: string) => (name.split(',')[0] ?? '').trim();
const resultRank = (r: number) => (r === 1 ? 3 : r === 2 ? 2 : r === 3 ? 1 : 0);

export function sortRefGames<T extends SortableRefGame>(games: readonly T[], sort: RefSort | null): T[] {
  if (!sort) return [...games];
  const out = [...games];
  out.sort((a, b) => {
    switch (sort.col) {
      case 'white':
        return compareText(surnameOf(a.white), surnameOf(b.white), sort.desc) || compareText(a.white, b.white, sort.desc);
      case 'black':
        return compareText(surnameOf(a.black), surnameOf(b.black), sort.desc) || compareText(a.black, b.black, sort.desc);
      case 'welo':
        return compareNonZero(a.welo, b.welo, sort.desc);
      case 'belo':
        return compareNonZero(a.belo, b.belo, sort.desc);
      case 'result':
        return compareNonZero(resultRank(a.result), resultRank(b.result), sort.desc);
      case 'date':
        return compareNonZero(a.date, b.date, sort.desc);
      case 'continuation':
        return compareText(a.next.join(' '), b.next.join(' '), sort.desc);
    }
  });
  return out;
}

export function sortTreeMoves<T extends SortableTreeMove>(moves: readonly T[], sort: TreeSort): T[] {
  const out = [...moves];
  out.sort((a, b) => {
    let d = 0;
    switch (sort.col) {
      case 'move':
        d = compareText(a.san, b.san, sort.desc);
        break;
      case 'games':
        d = sort.desc ? b.games - a.games : a.games - b.games;
        break;
      case 'results': {
        const ta = a.w + a.d + a.l || 1;
        const tb = b.w + b.d + b.l || 1;
        const wa = a.w / ta;
        const wb = b.w / tb;
        d = wa === wb ? (sort.desc ? b.d / tb - a.d / ta : a.d / ta - b.d / tb) : sort.desc ? wb - wa : wa - wb;
        break;
      }
      case 'score':
        d = sort.desc ? b.score - a.score : a.score - b.score;
        break;
      case 'elo':
        d = compareNonZero(a.elo, b.elo, sort.desc);
        break;
      case 'perf':
        d = compareNonZero(a.perf, b.perf, sort.desc);
        break;
      case 'year':
        d = compareNonZero(a.year, b.year, sort.desc);
        break;
    }
    return d || b.games - a.games;
  });
  return out;
}
