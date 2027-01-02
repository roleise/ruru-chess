/** Dates of games: "2004.05.??" in the PGN, 20040500 in the databases (0 for unknown parts). */

/** Also with the day first ("26/12/2026"), without a day ("2026.12") and without dots ("20261226"). */
export function parsePgnDate(s: string | undefined): number {
  const text = (s ?? '').trim();
  const num = (x: string) => (/^\d+$/.test(x) ? Number(x) : 0);
  // the year is the part with four digits
  const dayFirst = /^(\d{1,2}|\?+)[.\-/](\d{1,2}|\?+)[.\-/](\d{4})(?!\d)/.exec(text);
  const m = dayFirst
    ? [dayFirst[3], dayFirst[2], dayFirst[1]]
    : (/^(\d{1,4}|\?+)[.\-/](\d{1,2}|\?+)[.\-/](\d{1,2}|\?+)/.exec(text) ?? /^(\d{4})(\d\d)(\d\d)$/.exec(text) ?? /^(\d{4})[.\-/](\d{1,2})()$/.exec(text))?.slice(1);
  if (!m) {
    const y = /^(\d{4})/.exec(text);
    return y ? Number(y[1]) * 10000 : 0;
  }
  const y = num(m[0]);
  let mo = num(m[1]);
  let d = num(m[2]);
  // "12/26/2026": the month first
  if (dayFirst && mo > 12 && d >= 1 && d <= 12) [mo, d] = [d, mo];
  if (y > 2999 || mo > 12 || d > 31) return y <= 2999 ? y * 10000 : 0;
  return y * 10000 + mo * 100 + d;
}

export function formatPgnDate(n: number): string {
  if (!n) return '????.??.??';
  const y = Math.floor(n / 10000);
  const m = Math.floor(n / 100) % 100;
  const d = n % 100;
  return `${y ? String(y).padStart(4, '0') : '????'}.${m ? String(m).padStart(2, '0') : '??'}.${d ? String(d).padStart(2, '0') : '??'}`;
}
