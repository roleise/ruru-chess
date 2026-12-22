/**
 * «Βάση μελέτης» του πάνελ PDF: η βάση όπου πάνε οι παρτίδες και οι θέσεις ενός βιβλίου (μία εγγραφή η καθεμία,
 * στάνταρ PGN). Η επιλογή κρατιέται ανά PDF (όνομα + μέγεθος), όπως και η σελίδα.
 */
import { Position } from '../../core/chess.ts';
import { Game } from '../../core/game.ts';
import { writeGame } from '../../core/pgn.ts';
import { L } from '../i18n.ts';

const studyKey = (f: { name: string; size: number }) => `kb.pdfStudyDb:${f.name}:${f.size}`;

export function storedStudyDb(f: { name: string; size: number }): string | null {
  try {
    return localStorage.getItem(studyKey(f)) || null;
  } catch {
    return null;
  }
}

export function storeStudyDb(f: { name: string; size: number }, dbId: string | null): void {
  try {
    if (dbId) localStorage.setItem(studyKey(f), dbId);
    else localStorage.removeItem(studyKey(f));
  } catch {
    /* χωρίς αποθήκευση: την επόμενη φορά διαλέγεται ξανά */
  }
}

/** Το `Event` των εγγραφών: «<όνομα βιβλίου> · σ. 45». */
export const bookEvent = (fileName: string, page: number) => `${fileName.replace(/\.(pdf|epub)$/i, '')} · ${L('σ.', 'p.')} ${page}`;

/** Κενό `Event` (ή «?»): συμπληρώνεται με το `event`. */
export function withEvent(headers: Record<string, string>, event: string): Record<string, string> {
  const e = headers.Event?.trim();
  return e && e !== '?' ? headers : { ...headers, Event: event };
}

/**
 * «Αποθήκευση όλων στη βάση»: ένα PGN με μία θέση-άσκηση για κάθε διάγραμμα (με τη σειρά τους στη σελίδα, `Round`
 * 1…Ν). Παίζουν Λευκά, εκτός αν τότε θα ήταν σε σαχ ο μαύρος βασιλιάς (η θέση δεν στέκει)· θέση που δεν διαβάζεται
 * παραλείπεται.
 */
export function diagramsPgn(fens: string[], event: string): { pgn: string; count: number } {
  const out: string[] = [];
  for (const fen of fens) {
    try {
      const parts = fen.split(' ');
      parts[1] = 'w';
      const p = Position.fromFen(parts.join(' '));
      if (p.isAttacked(p.kingSq[1], 0)) parts[1] = 'b';
      const g = new Game(Position.fromFen(parts.join(' ')).fen());
      g.headers.Event = event;
      g.headers.Round = String(out.length + 1);
      out.push(writeGame(g));
    } catch {
      /* θέση που δεν στέκει */
    }
  }
  return { pgn: out.join('\n\n'), count: out.length };
}
