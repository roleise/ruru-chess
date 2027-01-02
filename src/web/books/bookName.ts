/**
 * The name of a book on the shelf: a database made from a downloaded file has the name of that file, often with the
 * site it came from, an id at the end and dashes in place of the spaces. The full name shows on hover.
 */
export function bookName(name: string): string {
  // ("(2)": the same book once more)
  const [, whole, copy] = /^(.*?)(\s*\(\d{1,2}\))?$/s.exec(name)!;
  let s = whole
    // "(site.org, other.site)" anywhere, "site.org-" or "www.site.org_" in front (not "vol.ii")
    .replace(/\s*[([][^()[\]]*\b[a-z0-9-]{4,}\.[a-z]{2,6}\b[^()[\]]*[)\]]/g, '')
    .replace(/^(?:www\.)?[a-z0-9-]{4,}\.[a-z]{2,6}[-_]+/, '')
    // a long id: letters a-f and digits mixed
    .replace(/[-_\s]+(?=[a-f]*\d)(?=\d*[a-f])[0-9a-f]{12,}$/, '')
    .replace(/_(?:compress(?:ed)?|text|ocr|djvu)$/i, '')
    .trim();
  // the address of a page, not a title: words with dashes
  if (!/\s/.test(s) && /[-_].*[-_]/.test(s)) {
    s = s
      .replace(/[-_]+(?:\d{9}[\dx]|97[89]\d{10})(?=[-_]|$)/gi, '')
      .replace(/[-_]+/g, ' ')
      .trim();
    s = s.charAt(0).toLocaleUpperCase() + s.slice(1);
  }
  // (nothing left that reads as a title: as it was)
  return /\p{L}{2}/u.test(s) ? s + (copy ?? '') : name;
}
