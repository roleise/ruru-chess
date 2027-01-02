/** Text utilities: normalization for search, dates, and results. */

/** Search key: lowercase, stripped of accents/diaereses, "ς" → "σ". */
export function searchKey(s: string): string {
  return s
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/ς/g, 'σ')
    .trim();
}

/** Words of a name key: "vachier-lagrave, maxime" → ['vachier', 'lagrave', 'maxime']. */
export function nameWords(key: string): string[] {
  return key.split(/[\s,.\-'’()]+/).filter(Boolean);
}

export { formatPgnDate, parsePgnDate } from '../core/pgnDate.ts';

/** 0 = *, 1 = 1-0, 2 = ½-½, 3 = 0-1 */
export function parseResult(s: string | undefined): number {
  switch ((s ?? '').trim()) {
    case '1-0':
      return 1;
    case '1/2-1/2':
    case '½-½':
    case '1/2':
      return 2;
    case '0-1':
      return 3;
    default:
      return 0;
  }
}

export const RESULT_TEXT = ['*', '1-0', '1/2-1/2', '0-1'];

export function parseElo(s: string | undefined): number {
  if (!s) return 0;
  const n = parseInt(s, 10);
  return Number.isFinite(n) && n > 0 && n < 4000 ? n : 0;
}

/** Windows-safe filename. */
export function safeFileName(s: string): string {
  return s.replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_').replace(/\s+/g, ' ').trim().slice(0, 120) || 'database';
}
