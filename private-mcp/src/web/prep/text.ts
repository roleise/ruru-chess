/** Κείμενα της «Προετοιμασίας» που χρειάζονται και η φόρμα και η αναφορά. */
import { intlLocale, type AppLang } from '../../core/lang.ts';
import type { PrepColor, PrepOpts, PrepSpeed } from '../../core/prep.ts';
import { L, LT, fmtNum } from '../i18n.ts';

export const speedName = (s: PrepSpeed) => (s === 'classical' ? L('Κλασικό', 'Classical') : s === 'daily' ? L('Daily / αλληλογραφία', 'Daily / correspondence') : s[0].toUpperCase() + s.slice(1));
export const sourceName = (s: string) => (s === 'lichess' ? 'Lichess' : s === 'chesscom' ? 'Chess.com' : 'OTB');
export const colorName = (c: PrepColor) => (c === 'white' ? L('Λευκά', 'As White') : c === 'black' ? L('Μαύρα', 'As Black') : L('Και τα δύο', 'Both colors'));

/** Ημερομηνία στην επιλεγμένη γλώσσα της εφαρμογής. */
export const prepTimestamp = (at: number, lang: AppLang): string => new Date(at).toLocaleString(intlLocale(lang));

/** Σφάλμα μιας πηγής: rate, auth, notfound, net (sites), failed (βάσεις). `local`: παλιές προετοιμασίες. */
export function errText(code: string, src: string): string {
  if (src === 'otb' || src === 'local') return L('FIDE / OTB: η αναζήτηση στις βάσεις σου δεν ολοκληρώθηκε.', 'FIDE / OTB: searching your databases did not finish.');
  const site = sourceName(src);
  if (code === 'notfound') return LT('{site}: δεν υπάρχει αυτός ο χρήστης.', '{site}: no such user.', { site });
  if (code === 'rate') return LT('{site}: πολλά αιτήματα — περίμενε ένα λεπτό και πάτα «Ενημέρωση».', '{site}: too many requests — wait a minute and press “Update”.', { site });
  if (code === 'auth') return LT('{site}: η σύνδεση απορρίφθηκε.', '{site}: the connection was rejected.', { site });
  return LT('{site}: δεν απάντησε (δίκτυο).', '{site}: no response (network).', { site });
}

/** Τα φίλτρα μιας προετοιμασίας σε μία γραμμή. */
export function scopeText(o: PrepOpts): string {
  const period = o.after ? LT('μετά από {date}', 'after {date}', { date: o.after }) : o.months ? LT('τελευταίοι {count} μήνες', 'last {count} months', { count: o.months }) : L('όλες οι ημερομηνίες', 'all time');
  return [
    period,
    o.max ? LT('ως {count} παρτίδες', 'up to {count} games', { count: fmtNum(o.max) }) : '',
    o.color === 'white' ? L('με λευκά', 'as White') : o.color === 'black' ? L('με μαύρα', 'as Black') : '',
    o.speeds.map(speedName).join(', '),
    o.rated ? L('μόνο rated', 'rated only') : '',
  ]
    .filter(Boolean)
    .join(' · ');
}
