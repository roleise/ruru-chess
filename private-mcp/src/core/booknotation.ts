/** Localized algebraic notation, only in documents explicitly marked German. */
export function germanPieceLetters(text: string): string {
  const pieces: Record<string, string> = { K: 'K', D: 'Q', T: 'R', L: 'B', S: 'N' };
  return text
    .replace(/(^|[^\p{L}\d_])([KDTLS])(?=[a-h]?[1-8]?[-x×:–—−]?[a-h][1-8](?![\p{L}\d]))/gu, (_m, pre: string, p: string) => pre + pieces[p])
    .replace(/([a-h][18]=?)([DTLS])(?=[+#?!]*(?:$|[^\p{L}\d]))/gu, (_m, square: string, p: string) => square + pieces[p]);
}


/** Detect German chess letters from several independent move-shaped tokens.
 * Require S (unambiguous German knight) or clear German prose, multiple letters and a
 * clear majority over English Q/R/N. An isolated D must never select a mode. */
export function hasGermanPieceNotation(text: string): boolean {
  const counts = new Map<string, number>();
  for (const m of text.matchAll(/(^|[^\p{L}\d_])([DSTLQNR])(?=[a-h]?[1-8]?[-x×:–—−]?[a-h][1-8](?![\p{L}\d]))/gu)) {
    counts.set(m[2], (counts.get(m[2]) ?? 0) + 1);
  }
  const german = ['D','S','T','L'].reduce((n,c) => n + (counts.get(c) ?? 0), 0);
  const english = ['Q','N','R'].reduce((n,c) => n + (counts.get(c) ?? 0), 0);
  const germanProse = new Set([...text.toLowerCase().matchAll(/\b(?:der|die|das|und|schwarz|weiß|nach|mit|eine)\b/g)].map((m)=>m[0])).size >= 3;
  const distinct = ['D','S','T','L'].filter(c=>(counts.get(c)??0)>0).length;
  return ((counts.get('S') ?? 0) > 0 || germanProse) && distinct >= 2 && german >= 4 && german >= 3 * english;
}
