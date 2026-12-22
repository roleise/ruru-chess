/**
 * Σελιδοδείκτες του πάνελ PDF («Ασκήσεις», «Λύσεις», «Κεφ. 3»…): σελίδα και όνομα, ανά PDF (όνομα + μέγεθος) στο
 * localStorage, όπως η σελίδα και η «Βάση μελέτης». Ένας ανά σελίδα, με τη σειρά των σελίδων.
 */
import { L } from '../i18n.ts';

export interface PdfMark {
  page: number;
  /** κενό: «Σελίδα N» (βλ. `markLabel`) */
  name: string;
}

type PdfFile = { name: string; size: number };

const marksKey = (f: PdfFile) => `kb.pdfMarks:${f.name}:${f.size}`;
const byPage = (a: PdfMark, b: PdfMark) => a.page - b.page;

export const markLabel = (m: PdfMark) => m.name || L(`Σελίδα ${m.page}`, `Page ${m.page}`);

export function loadMarks(f: PdfFile): PdfMark[] {
  try {
    const v: unknown = JSON.parse(localStorage.getItem(marksKey(f)) ?? '[]');
    if (!Array.isArray(v)) return [];
    return v
      .filter((m): m is PdfMark => Number.isInteger(m?.page) && m.page > 0 && typeof m.name === 'string')
      .map((m) => ({ page: m.page, name: m.name }))
      .sort(byPage);
  } catch {
    return [];
  }
}

export function saveMarks(f: PdfFile, marks: PdfMark[]): void {
  try {
    if (marks.length) localStorage.setItem(marksKey(f), JSON.stringify(marks));
    else localStorage.removeItem(marksKey(f));
  } catch {
    /* χωρίς αποθήκευση: μένουν μόνο ώσπου να κλείσει το PDF */
  }
}

/** Σελιδοδείκτης στη σελίδα `page`· αν η σελίδα έχει ήδη, αλλάζει μόνο το όνομά του. */
export function addMark(marks: PdfMark[], page: number, name: string): PdfMark[] {
  return [...marks.filter((m) => m.page !== page), { page, name: name.trim() }].sort(byPage);
}

export function renameMark(marks: PdfMark[], page: number, name: string): PdfMark[] {
  return marks.map((m) => (m.page === page ? { page, name: name.trim() } : m));
}

export function removeMark(marks: PdfMark[], page: number): PdfMark[] {
  return marks.filter((m) => m.page !== page);
}
