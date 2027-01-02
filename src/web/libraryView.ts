/** Databases: search, filters, sorting, and card badges (pure functions for LibraryWindow and tests). */
import { TACTICS_FOLDER, TACTICS_FOLDER_EL } from '../core/ownNames.ts';
import type { DbInfo } from './api.ts';
import { normalize } from './search.ts';
import { L, language } from './i18n.ts';

export type LibFilter = 'all' | 'fav' | 'books' | 'big' | 'recent';
export type LibSort = 'recent' | 'name' | 'games';

export const LIB_FILTERS: LibFilter[] = ['all', 'fav', 'books', 'big', 'recent'];
export const LIB_SORTS: LibSort[] = ['recent', 'name', 'games'];

/** "Large databases": minimum number of games required. */
export const BIG_DB = 100_000;
/** "Recent": databases opened within this many days. */
export const RECENT_DAYS = 30;

export const GROUP_WHITE = '__white';
export const GROUP_BLACK = '__black';
export const BUILTIN_GROUPS = [GROUP_WHITE, GROUP_BLACK] as const;

export function groupDisplayLabel(groupId: string): string {
  if (groupId === GROUP_WHITE) return L('Με Λευκά', 'With White');
  if (groupId === GROUP_BLACK) return L('Με Μαύρα', 'With Black');
  return groupId;
}

export interface LibContext {
  /** IDs of favorite databases */
  favorites: string[];
  now: number;
  /** Active database group filter (null/undefined = all groups) */
  group?: string | null;
  /** Map of dbId -> groupId */
  dbGroups?: Record<string, string>;
}

/** Does the database belong to the active group filter? */
export function matchesGroup(db: DbInfo, ctx: LibContext): boolean {
  if (!ctx.group) return true;
  return (ctx.dbGroups?.[db.id] ?? '') === ctx.group;
}

/** Does the database match the filter? */
export function inFilter(db: DbInfo, f: LibFilter, ctx: LibContext): boolean {
  switch (f) {
    case 'fav':
      return ctx.favorites.includes(db.id);
    case 'books':
      return db.origin === 'book';
    case 'big':
      return db.games >= BIG_DB;
    case 'recent':
      return db.lastOpened !== undefined && ctx.now - db.lastOpened <= RECENT_DAYS * 86_400_000;
    default:
      return true;
  }
}

/** Search by database name and source filename (accent- and case-insensitive). */
export function matchesQuery(db: DbInfo, q: string): boolean {
  const words = normalize(q.trim()).split(/\s+/).filter(Boolean);
  if (!words.length) return true;
  const hay = normalize(`${db.name} ${db.source?.path.split(/[\\/]/).pop() ?? ''}`);
  return words.every((w) => hay.includes(w));
}

/** Sorting: most recently opened (or created) first, name (Greek collation), most games first. */
export function sortDbs(list: DbInfo[], sort: LibSort): DbInfo[] {
  const byName = (a: DbInfo, b: DbInfo) => a.name.localeCompare(b.name, 'el', { sensitivity: 'base', numeric: true });
  return [...list].sort((a, b) => {
    if (sort === 'name') return byName(a, b);
    if (sort === 'games') return b.games - a.games || byName(a, b);
    return (b.lastOpened ?? b.created) - (a.lastOpened ?? a.created) || byName(a, b);
  });
}

/** Visible databases: search, filter, group, and sort. */
export function visibleDbs(list: DbInfo[], q: string, f: LibFilter, sort: LibSort, ctx: LibContext): DbInfo[] {
  return sortDbs(
    list.filter((d) => inFilter(d, f, ctx) && matchesGroup(d, ctx) && matchesQuery(d, q)),
    sort,
  );
}

export type BadgeKind = 'reference' | 'book' | 'mygames' | 'clipboard';

/** Card labels: reference database, book, "My Games", "Scratchpad". */
export function dbBadges(db: DbInfo, referenceDb: string | null | undefined): BadgeKind[] {
  const out: BadgeKind[] = [];
  if (referenceDb && db.id === referenceDb) out.push('reference');
  if (db.origin === 'book') out.push('book');
  if (db.kind === 'mygames') out.push('mygames');
  if (db.kind === 'clipboard') out.push('clipboard');
  return out;
}

const samePath = (a: string, b: string) => a.replace(/[\\/]+$/, '').toLowerCase() === b.replace(/[\\/]+$/, '').toLowerCase();

/** A folder Ruru made in its databases folder, named in the UI language (the ones with an English name only in Portuguese); the folder keeps its name on disk. */
export function folderLabel(name: string, dir: string, databasesDir: string | undefined): string {
  if (!databasesDir || !samePath(dir, databasesDir)) return name;
  if (name === TACTICS_FOLDER_EL || name === TACTICS_FOLDER) return L('Τακτική', 'Tactics');
  if (language() !== 'pt') return name;
  if (name === 'engines') return L('Μηχανές', 'Engines');
  if (name === '_downloads') return L('Λήψεις', 'Downloads');
  return name;
}
