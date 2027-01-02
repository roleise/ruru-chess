/** Μετάφραση των σύντομων αιτιών ανάλυσης, μαζί με παλιές αποθηκευμένες αναλύσεις. */
import type { Text } from '../core/review.ts';
import { LT, language } from './i18n.ts';
import { translateCoachGerman } from './reviewCoachGerman.ts';

const bands: Record<string, string> = {
  winning: 'gewonnen',
  'clearly better': 'klar besser',
  'slightly better': 'etwas besser',
  equal: 'ausgeglichen',
  'slightly worse': 'etwas schlechter',
  'clearly worse': 'klar schlechter',
  lost: 'verloren',
};

/** Μόνο γνωστές μορφές: άγνωστο κείμενο μένει αγγλικό αντί για αβέβαιη ερμηνεία. */
export function reviewReason(reason: Pick<Text, "el" | "en">): string {
  if (language() === 'el') return reason.el;
  if (language() !== 'de') return reason.en;
  const original = reason.en;
  const missed = original.startsWith('Missed win: ');
  const body = missed ? original.slice('Missed win: '.length) : original;
  const normalized = body.charAt(0).toUpperCase() + body.slice(1);
  const fixed: Record<string, string> = {
    'The only winning move': 'Der einzige Gewinnzug',
    'The only move that keeps the advantage': 'Der einzige Zug, der den Vorteil behauptet',
    'The only move that holds': 'Der einzige Zug, der die Stellung hält',
    'Loses a pawn': 'Verliert einen Bauern',
    'Loses the knight': 'Verliert den Springer',
    'Loses the bishop': 'Verliert den Läufer',
    'Loses the rook': 'Verliert den Turm',
    'Loses the queen': 'Verliert die Dame',
    'Loses two pawns': 'Verliert zwei Bauern',
    'Loses the exchange': 'Verliert die Qualität',
  };
  let translated = fixed[normalized];
  let m: RegExpExecArray | null;
  if (!translated && (m = /^(Allows|Misses) mate in (\d+)$/.exec(normalized))) {
    translated = m[1] === 'Allows' ? LT('', 'Allows mate in {count}', { count: m[2] }) : LT('', 'Misses mate in {count}', { count: m[2] });
  } else if (!translated && (m = /^Loses material \(−(\d+)\)$/.exec(normalized))) {
    translated = LT('', 'Loses material (−{count})', { count: m[1] });
  } else if (!translated && (m = /^A sacrifice \(−(\d+)\) that (wins|holds)$/.exec(normalized))) {
    translated = m[2] === 'wins' ? LT('', 'A sacrifice (−{count}) that wins', { count: m[1] }) : LT('', 'A sacrifice (−{count}) that holds', { count: m[1] });
  } else if (!translated && (m = /^From (.+) to (.+)$/.exec(normalized))) {
    if (bands[m[1]] && bands[m[2]]) translated = LT('', 'from {before} to {after}', { before: bands[m[1]], after: bands[m[2]] });
  } else if (!translated && (m = /^The position stays (.+)$/.exec(normalized))) {
    if (bands[m[1]]) translated = LT('', 'the position stays {position}', { position: bands[m[1]] });
  } else if (!translated && (m = /^Loses ground \(the position stays (.+)\)$/.exec(normalized))) {
    if (bands[m[1]]) translated = LT('', 'Loses ground (the position stays {position})', { position: bands[m[1]] });
  } else if (!translated && (m = /^The position goes from (.+) to (.+)$/.exec(normalized))) {
    if (bands[m[1]] && bands[m[2]]) translated = LT('', 'The position goes from {before} to {after}', { before: bands[m[1]], after: bands[m[2]] });
  }
  if (!translated) return original;
  return missed ? LT('', 'Missed win: {reason}', { reason: translated.charAt(0).toLocaleLowerCase('de') + translated.slice(1) }) : translated;
}

/** Γνωστές φράσεις Ruru· οι υπόλοιπες μένουν στο πρωτότυπο. */
export function reviewCoach(text: Pick<Text, "el" | "en">): string {
  if (language() === 'el') return text.el;
  if (language() !== 'de') return text.en;
  return translateCoachGerman(text.en) ?? text.en;
}
