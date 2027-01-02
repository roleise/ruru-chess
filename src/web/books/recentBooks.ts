/** Books read beside the board, the last one first, for "Go on reading" in "Books". Kept in localStorage, like the page of each book. */
const KEY = 'kb.pdfRecent';
const MAX = 8;

export interface RecentBook {
  name: string;
  size: number;
  page: number;
  pages: number;
}

const same = (a: RecentBook, b: Pick<RecentBook, 'name' | 'size'>) => a.name === b.name && a.size === b.size;

export function recentBooks(): RecentBook[] {
  try {
    const v: unknown = JSON.parse(localStorage.getItem(KEY) ?? '[]');
    return Array.isArray(v) ? v.filter((b): b is RecentBook => typeof b?.name === 'string' && [b.size, b.page, b.pages].every((n) => Number.isInteger(n) && n > 0)) : [];
  } catch {
    return [];
  }
}

function keep(list: RecentBook[]): RecentBook[] {
  try {
    localStorage.setItem(KEY, JSON.stringify(list.slice(0, MAX)));
  } catch {
    /* storage unavailable: no shelf */
  }
  return list;
}

export const rememberBook = (b: RecentBook) => keep([b, ...recentBooks().filter((x) => !same(x, b))]);
export const forgetBook = (b: RecentBook) => keep(recentBooks().filter((x) => !same(x, b)));
