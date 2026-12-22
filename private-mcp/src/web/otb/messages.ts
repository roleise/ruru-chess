/** Γνωστά μηνύματα των τοπικών διαδρομών OTB· άγνωστο κείμενο μένει αναλλοίωτο. */
import { L, LT } from '../i18n.ts';

const messages: Record<string, string> = {
  'Η διαδρομή δεν είναι αρχείο.': 'The path is not a file.',
  'Το αρχείο JSON είναι πολύ μεγάλο.': 'The JSON file is too large.',
  'Μη έγκυρη διεύθυνση καταλόγου.': 'Invalid catalog address.',
  'Ο κατάλογος υπερβαίνει το όριο μεγέθους.': 'The catalog exceeds the size limit.',
  'Κενό αρχείο.': 'The file is empty.',
  'Το αρχείο υπερβαίνει το όριο των 16 MB.': 'The file exceeds the 16 MB limit.',
  'Το αρχείο δεν είναι έγκυρο JSON ή .json.gz.': 'The file is not valid JSON or .json.gz.',
  'Επιτρέπονται μόνο αρχεία .json ή .json.gz.': 'Only .json or .json.gz files are allowed.',
  'Το αρχείο δεν βρέθηκε.': 'The file was not found.',
  'Δώσε αρχείο JSON (.json ή .json.gz).': 'Provide a JSON file (.json or .json.gz).',
  'Μη αποδεκτός σύνδεσμος (επιτρέπονται μόνο http:// και https://).': 'Invalid link (only http:// and https:// are allowed).',
  'Δεν δόθηκε αρχείο .xlsx.': 'No .xlsx file was provided.',
  'Κενό αρχείο .xlsx.': 'The .xlsx file is empty.',
  'Το αρχείο .xlsx υπερβαίνει το όριο των 15 MB.': 'The .xlsx file exceeds the 15 MB limit.',
  'Αποτυχία ανάγνωσης .xlsx.': 'Failed to parse .xlsx file.',
  'Το αρχείο είναι παλιό .xls — εξήγαγε μορφή Excel (.xlsx) από το Chess-Results.': 'This is an old .xls file — export an Excel (.xlsx) file from Chess-Results.',
  'Μη έγκυρο αρχείο .xlsx (δεν βρέθηκε έγκυρη δομή ZIP).': 'Invalid .xlsx file (no valid ZIP structure found).',
  'Η μορφή ZIP64 δεν υποστηρίζεται.': 'ZIP64 is not supported.',
  'Το αρχείο .xlsx περιέχει υπερβολικά πολλές εγγραφές.': 'The .xlsx file contains too many entries.',
  'Κατεστραμμένος κατάλογος ZIP στο αρχείο .xlsx.': 'The ZIP directory in the .xlsx file is corrupt.',
  'Το αρχείο .xlsx υπερβαίνει το όριο ασφαλείας μεγέθους.': 'The .xlsx file exceeds the safe size limit.',
  'Κατεστραμμένη εγγραφή ZIP στο αρχείο .xlsx.': 'A ZIP entry in the .xlsx file is corrupt.',
  'Κομμένο αρχείο .xlsx.': 'The .xlsx file is truncated.',
  'Δεν βρέθηκε φύλλο εργασίας (xl/worksheets/sheet1.xml) στο αρχείο .xlsx.': 'No worksheet was found in the .xlsx file (xl/worksheets/sheet1.xml).',
  'Το αρχείο .xlsx είναι κενό.': 'The .xlsx file is empty.',
  'Δεν αναγνωρίστηκαν στήλες λίστας συμμετεχόντων (Name / Rtg / FED). Βεβαιώσου ότι εξήγαγες τη λίστα παικτών (Starting rank) από το Chess-Results.': 'Participant columns (Name / Rtg / FED) were not recognized. Export the starting list from Chess-Results.',
  'Δεν βρέθηκαν γραμμές παικτών κάτω από την επικεφαλίδα.': 'No player rows were found below the header.',
};

export function otbMessage(original: string): string {
  const known = Object.hasOwn(messages, original) ? messages[original] : undefined;
  if (known) return L(original, known);
  const method = /^Μη υποστηριζόμενη μέθοδος συμπίεσης ZIP \((\d+)\)\.$/.exec(original);
  return method ? LT('Μη υποστηριζόμενη μέθοδος συμπίεσης ZIP ({method}).', 'Unsupported ZIP compression method ({method}).', { method: method[1] }) : original;
}

/** Το reportError εμφανίζει μόνο το μήνυμα, χωρίς αλλαγή των δεδομένων του server. */
export function otbError(error: unknown): Error {
  return new Error(otbMessage(error instanceof Error ? error.message : String(error)));
}
