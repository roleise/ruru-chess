import { afterEach, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { APP_LANGS, baseLang, intlLocale, normalizeLang } from '../src/core/lang.ts';
import { L, LT, language, loadLanguage, setLanguage } from '../src/web/i18n.ts';
import { errText, prepTimestamp, scopeText } from '../src/web/prep/text.ts';
import { lessonOf } from '../src/web/tactics/lesson.ts';
import { chatDay, chatTime } from '../src/web/social/chatDate.ts';
import { MEDALS } from '../src/core/medals.ts';
import { NAG_NAMES } from '../src/core/nag.ts';

afterEach(() => setLanguage('en'));

describe('Application languages', () => {
  it('provides German names for game medals and annotation symbols without changing Greek names', async () => {
    await loadLanguage('de');
    for (const item of [...MEDALS, ...Object.values(NAG_NAMES)]) {
      if (!['Zugzwang', 'Initiative'].includes(item.en)) expect(L(item.el, item.en)).not.toBe(item.en);
    }
    await loadLanguage('el');
    for (const item of [...MEDALS, ...Object.values(NAG_NAMES)]) expect(L(item.el, item.en)).toBe(item.el);
  });
  it('localizes lesson source credits without interpreting author or book text', async () => {
    const el = 'Θέση: {author}, «{book}» ({year}), σελ. {page}, διάγραμμα {diagram}. Εξηγήσεις: Ruru.';
    const en = 'Position: {author}, “{book}” ({year}), p. {page}, diagram {diagram}. Explanations: Ruru.';
    const values = { author: 'Autor {book}', book: 'Buch {year}', year: 1901, page: 42, diagram: 3 };
    await loadLanguage('de');
    expect(LT(el, en, values)).toBe('Stellung: Autor {book}, „Buch {year}“ (1901), S. 42, Diagramm 3. Erläuterungen: Ruru.');
    await loadLanguage('el');
    expect(LT(el, en, values)).toBe('Θέση: Autor {book}, «Buch {year}» (1901), σελ. 42, διάγραμμα 3. Εξηγήσεις: Ruru.');
  });
  it('formats chat dates and times in the app language while preserving English and Greek formats', () => {
    const at = new Date(2024, 0, 3, 17, 26).getTime();
    const dateOptions = { day: 'numeric', month: 'short', year: new Date().getFullYear() === 2024 ? undefined : 'numeric' } as const;
    for (const [lang, locale] of [['de', 'de-DE'], ['fr', 'fr-FR'], ['el', 'el-GR'], ['en', 'en-GB']] as const) {
      expect(chatDay(at, lang)).toBe(new Date(at).toLocaleDateString(locale, dateOptions));
      expect(chatTime(at, lang)).toBe(new Date(at).toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit' }));
    }
  });
  it('keeps names intact in translated chat confirmations', async () => {
    await loadLanguage('de');
    expect(LT('Γράψε κάτι στον/στην {name} 👋', 'Say something to {name} 👋', { name: 'Alex {count}' })).toBe('Schreibe Alex {count} eine Nachricht 👋');
    expect(LT('Να σβηστεί όλη η συνομιλία με τον/την {name}; Σβήνεται και για τους δύο, οριστικά.', 'Delete the whole conversation with {name}? It is deleted for both of you, permanently.', { name: 'Alex' })).toContain('für euch beide dauerhaft gelöscht');
    await loadLanguage('el');
    expect(LT('Γράψε κάτι στον/στην {name} 👋', 'Say something to {name} 👋', { name: 'Alex' })).toBe('Γράψε κάτι στον/στην Alex 👋');
  });
  it('retains the named placeholders in every additional language dictionary', () => {
    const placeholders = (s: string) => [...new Set(s.match(/\{[A-Za-z][A-Za-z0-9_]*\}/g) ?? [])].sort();
    for (const { code } of APP_LANGS.filter(({ code }) => code !== 'el' && code !== 'en')) {
      const entries = JSON.parse(readFileSync(new URL(`../src/web/locales/${code}.json`, import.meta.url), 'utf8')) as Record<string, string>;
      for (const [key, value] of Object.entries(entries)) expect(placeholders(value), `${code}: ${key}`).toEqual(placeholders(key));
    }
  });
  it('normalizes supported locales with predictable fallbacks', () => {
    expect(APP_LANGS).toHaveLength(11);
    expect(normalizeLang('pt-BR')).toBe('pt');
    expect(normalizeLang('de-DE')).toBe('de');
    expect(normalizeLang('EL_gr')).toBe('el');
    expect(normalizeLang('unknown')).toBe('en');
    expect(baseLang('de')).toBe('en');
    expect(baseLang('el')).toBe('el');
    expect(intlLocale('de')).toBe('de-DE');
  });
  it('loads German and retains Greek, English and missing-key fallback', async () => {
    await loadLanguage('de');
    expect(language()).toBe('de');
    expect(L('Βάσεις', 'Databases')).toBe('Datenbanken');
    expect(L('Ηλεκτρονική σκακιέρα', 'Electronic board')).toBe('Elektronisches Schachbrett');
    expect(L('Απόκομμα', 'Screen snip')).toBe('Bildschirmausschnitt');
    expect(L('Εμφάνιση κεφαλίδας', 'Show header')).toBe('Überschrift einblenden');
    expect(L('Κινήσεις κάτω από τη σκακιέρα', 'Moves below the board')).toBe('Züge unter dem Brett');
    expect(L('Άδεια για κάμερα', 'Camera permission')).toBe('Kameraberechtigung');
    expect(L('Ιδιωτικό κείμενο', 'Private text with no translation')).toBe('Private text with no translation');
    await loadLanguage('el'); expect(L('Βάσεις', 'Databases')).toBe('Βάσεις');
    await loadLanguage('en'); expect(L('Βάσεις', 'Databases')).toBe('Databases');
  });
  it('translates named dynamic values while preserving fallback and literal user content', async () => {
    await loadLanguage('de');
    expect(LT('Οι {count} πιο πρόσφατες', 'The {count} most recent', { count: '1.000' })).toBe('Die 1.000 neuesten');
    expect(LT('Τι παίζει ο/η {name} εδώ', 'What {name} plays here', { name: 'Anna {count} $&' })).toBe('Was Anna {count} $& hier spielt');
    expect(LT('Το «{to}» υπάρχει ήδη σε αυτή τη βάση. Οι {count} παρτίδες του «{from}» θα συγχωνευτούν σε αυτό.', '“{to}” already exists in this database. All {count} games of “{from}” will be merged into it.', { to: 'Bob {from}', count: 2, from: 'Alice {count}' })).toBe('„Bob {from}“ existiert bereits in dieser Datenbank. Alle 2 Partien von „Alice {count}“ werden damit zusammengeführt.');
    expect(LT('Καμία βάση με «{query}».', 'No database matching “{query}”.', { query: 'Unbekannt {count}' })).toBe('Keine Datenbank mit „Unbekannt {count}“.');
    expect(LT('Έτοιμο: {name} ({count} παρτίδες)', 'Done: {name} ({count} games)', { name: 'DB {count}', count: 3 })).toBe('Fertig: DB {count} (3 Partien)');
    expect(LT('Άγνωστο {n}', 'Unknown {n}', { n: 17 })).toBe('Unknown 17');
    expect(LT('Κείμενο {missing}', 'Text {missing}', {})).toBe('Text {missing}');
    expect(scopeText({ speeds: ['rapid'], months: 6, max: 1000, rated: false, color: 'white' })).toBe('letzte 6 Monate · bis zu 1.000 Partien · mit Weiß · Rapid');
    expect(errText('notfound', 'lichess')).toBe('Lichess: Dieser Benutzer existiert nicht.');
    await loadLanguage('el');
    expect(LT('Οι {count} πιο πρόσφατες', 'The {count} most recent', { count: 250 })).toBe('Οι 250 πιο πρόσφατες');
    expect(errText('notfound', 'lichess')).toBe('Lichess: δεν υπάρχει αυτός ο χρήστης.');
    await loadLanguage('en');
    expect(LT('Οι {count} πιο πρόσφατες', 'The {count} most recent', { count: 250 })).toBe('The 250 most recent');
  });
  it('preserves moves and the continuation boundary in refutation prompts', async () => {
    const el = 'Μετά το {move} {side} απαντούν ';
    const en = 'After {move}, {side} reply ';
    await loadLanguage('de');
    expect(LT(el, en, { move: '1. a3', side: 'Schwarz' })).toBe('Nach 1. a3 antwortet Schwarz mit ');
    expect(LT('Μηχανή, βάθος {depth}. Το κόκκινο βέλος δείχνει την απάντηση.', 'Engine, depth {depth}. The red arrow shows the reply.', { depth: 12 })).toBe('Engine, Tiefe 12. Der rote Pfeil zeigt die Antwort.');
    await loadLanguage('el');
    expect(LT(el, en, { move: '1. a3', side: 'τα μαύρα' })).toBe('Μετά το 1. a3 τα μαύρα απαντούν ');
    await loadLanguage('en');
    expect(LT(el, en, { move: '1. a3', side: 'Black' })).toBe('After 1. a3, Black reply ');
  });
  it('translates tournament details while preserving values and Greek text', async () => {
    await loadLanguage('de');
    expect(LT('{count} γύροι', '{count} rounds', { count: 9 })).toBe('9 Runden');
    expect(LT('Δηλώσεις έως {date}', 'Register by {date}', { date: '1. Dez. 2098' })).toBe('Anmeldung bis 1. Dez. 2098');
    expect(LT('περιορισμένες θέσεις: {note}', 'limited spots: {note}', { note: 'first 5 {literal}' })).toBe('begrenzte Plätze: first 5 {literal}');
    expect(LT('Ενδεικτική μετατροπή από {amount}', 'Approx. conversion from {amount}', { amount: '300 PLN' })).toBe('Ungefähre Umrechnung von 300 PLN');
    expect(LT('Προετοιμασία για {name}', 'Prepare against {name}', { name: 'Test {count}' })).toBe('Vorbereitung gegen Test {count}');
    expect(L('Σημαντική σημείωση:', 'Important notice:')).toBe('Wichtiger Hinweis:');
    expect(L('Επίλεξε αρχείο Excel (.xlsx) εξαγμένο από το Chess-Results.', 'Please choose an Excel (.xlsx) file exported from Chess-Results.')).toBe('Wähle eine von Chess-Results exportierte Excel-Datei (.xlsx).');
    expect(L('x', 'Free entry (limited spots)')).toBe('Startgeldfrei (begrenzte Plätze)');
    expect(L('x', 'No on-site registration')).toBe('Keine Anmeldung vor Ort');
    expect(L('x', 'Prizes may be conditional on participant count (check brochure).')).toBe('Die Preise können von der Teilnehmerzahl abhängen (siehe Ausschreibung).');
    expect(L('x', 'The automatic check could not confirm every detail — see the official brochure.')).toContain('konnte nicht alle Angaben bestätigen');
    expect(LT('+{count} σε εξέλιξη κρυμμένα', '+{count} ongoing hidden', { count: 2 })).toBe('Laufende Turniere ausgeblendet: 2');
    expect(LT('Καμία δωρεάν διαμονή για το προφίλ σου με τα τρέχοντα φίλτρα. Οι προσφορές του καταλόγου ζητούν: {terms}.', 'No free accommodation for your profile with the current filters. Catalogue offers require: {terms}.', { terms: 'GM ≥ 2500 {literal}' })).toContain('GM ≥ 2500 {literal}');
    await loadLanguage('el');
    expect(LT('{count} γύροι', '{count} rounds', { count: 9 })).toBe('9 γύροι');
    expect(LT('Δηλώσεις έως {date}', 'Register by {date}', { date: '1 Δεκ 2098' })).toBe('Δηλώσεις έως 1 Δεκ 2098');
    expect(LT('περιορισμένες θέσεις: {note}', 'limited spots: {note}', { note: 'first 5' })).toBe('περιορισμένες θέσεις: first 5');
    expect(L('Σημαντική σημείωση:', 'Important notice:')).toBe('Σημαντική σημείωση:');
    expect(LT('Προετοιμασία για {name}', 'Prepare against {name}', { name: 'Test {count}' })).toBe('Προετοιμασία για Test {count}');
    await loadLanguage('en');
    expect(LT('{count} γύροι', '{count} rounds', { count: 9 })).toBe('9 rounds');
  });
  it('translates hidden tournament counts for all selectable languages', async () => {
    const expected = {
      fr: 'Tournois en cours masqués : 2', es: 'Torneos en curso ocultos: 2',
      ru: 'Скрыто текущих турниров: 2', uk: 'Приховано поточних турнірів: 2',
      tr: 'Gizlenen devam eden turnuvalar: 2', uz: 'Yashirilgan davom etayotgan turnirlar: 2',
      zh: '已隐藏正在进行的比赛：2',
    } as const;
    for (const [lang, text] of Object.entries(expected)) {
      await loadLanguage(lang as keyof typeof expected);
      expect(LT('+{count} σε εξέλιξη κρυμμένα', '+{count} ongoing hidden', { count: 2 })).toBe(text);
      expect(LT('+{count} κλειστά/εθνικά κρυμμένα', '+{count} closed/restricted hidden', { count: 2 })).not.toBe('+2 closed/restricted hidden');
    }
  });
  it('formats preparation timestamps using the chosen app language', () => {
    const at = Date.UTC(2026, 11, 17, 15, 42);
    expect(prepTimestamp(at, 'de')).toBe(new Date(at).toLocaleString('de-DE'));
    expect(prepTimestamp(at, 'el')).toBe(new Date(at).toLocaleString('el-GR'));
    expect(prepTimestamp(at, 'en')).toBe(new Date(at).toLocaleString('en-US'));
  });
  it('loads all eight additional dictionaries without touching Greek or English', async () => {
    for (const { code } of APP_LANGS) {
      await loadLanguage(code);
      expect(language()).toBe(code);
      expect(L('Σκακιέρα', 'Board')).not.toBe('');
    }
  });
  it('uses the existing English lesson text for unsupported lesson translations and preserves Greek', async () => {
    const puzzle = { meta: { lesson: true, title: { el: 'Ελληνικός τίτλος', en: 'English title' }, solution: 'Greek solution', solutionEn: 'English solution' } } as never;
    await loadLanguage('de');
    expect(lessonOf(puzzle)).toMatchObject({ title: 'English title', solution: 'English solution' });
    await loadLanguage('el');
    expect(lessonOf(puzzle)).toMatchObject({ title: 'Ελληνικός τίτλος', solution: 'Greek solution' });
  });
  it('localizes training import progress without changing dynamic error details', async () => {
    await loadLanguage('de');
    expect(LT('Εισαγωγή: {count} puzzles', 'Importing: {count} puzzles', { count: 42 })).toBe('Import: 42 Aufgaben');
    expect(LT('«{title}»: {error}', '“{title}”: {error}', { title: 'Quelle {count}', error: 'Detail {title}' })).toBe('„Quelle {count}“: Detail {title}');
    await loadLanguage('el');
    expect(LT('Εισαγωγή: {count} puzzles', 'Importing: {count} puzzles', { count: 42 })).toBe('Εισαγωγή: 42 puzzles');
    expect(LT('«{title}»: {error}', '“{title}”: {error}', { title: 'Πηγή', error: 'λεπτομέρεια' })).toBe('«Πηγή»: λεπτομέρεια');
    await loadLanguage('en');
    expect(LT('Εισαγωγή: {count} puzzles', 'Importing: {count} puzzles', { count: 42 })).toBe('Importing: 42 puzzles');
  });
  it('localizes review timing and preserves Greek move text', async () => {
    await loadLanguage('de');
    expect(LT('Επόμενη επανάληψη {when}.', 'Next review {when}.', { when: LT('σε {count} λεπτά', 'in {count} min', { count: 5 }) })).toBe('Nächste Wiederholung in 5 Minuten.');
    expect(LT('Λύθηκε μετά από λάθος ({move})', 'Solved after a mistake ({move})', { move: 'Sg5+' })).toBe('Nach einem Fehler gelöst (Sg5+)');
    await loadLanguage('el');
    expect(LT('Επόμενη επανάληψη {when}.', 'Next review {when}.', { when: LT('σε {count} λεπτά', 'in {count} min', { count: 5 }) })).toBe('Επόμενη επανάληψη σε 5 λεπτά.');
    await loadLanguage('en');
    expect(LT('Επόμενη επανάληψη {when}.', 'Next review {when}.', { when: LT('σε {count} λεπτά', 'in {count} min', { count: 5 }) })).toBe('Next review in 5 min.');
  });
  it('localizes opening feedback while keeping notation and Greek wording', async () => {
    await loadLanguage('de');
    expect(LT('{move}: δεν είναι στο ρεπερτόριο', '{move}: not in the repertoire', { move: 'Nf3+' })).toBe('Nf3+: nicht im Repertoire');
    expect(LT(' · παίζεται και: {moves}', ' · also played: {moves}', { moves: 'd4, c4' })).toBe(' · ebenfalls gespielt: d4, c4');
    await loadLanguage('el');
    expect(LT('{move}: δεν είναι στο ρεπερτόριο', '{move}: not in the repertoire', { move: 'Nf3+' })).toBe('Nf3+: δεν είναι στο ρεπερτόριο');
    await loadLanguage('en');
    expect(LT('{move}: δεν είναι στο ρεπερτόριο', '{move}: not in the repertoire', { move: 'Nf3+' })).toBe('Nf3+: not in the repertoire');
  });
  it('localizes chart summaries without interpreting dynamic titles', async () => {
    const values = { title: 'Wertung {first}', first: '1.200', start: '3/1', last: '1.250', end: '5/1' };
    await loadLanguage('de');
    expect(LT('{title}: από {first} ({start}) σε {last} ({end})', '{title}: from {first} ({start}) to {last} ({end})', values)).toBe('Wertung {first}: von 1.200 (3/1) auf 1.250 (5/1)');
    await loadLanguage('el');
    expect(LT('Μεταβολή στο διάστημα: {change}', 'Change in the period: {change}', { change: '+50' })).toBe('Μεταβολή στο διάστημα: +50');
    await loadLanguage('en');
    expect(LT('Μεταβολή στο διάστημα: {change}', 'Change in the period: {change}', { change: '+50' })).toBe('Change in the period: +50');
  });
  it('honors the last selection when loading languages concurrently', async () => {
    await Promise.all([loadLanguage('fr'), loadLanguage('de'), loadLanguage('el')]);
    expect(language()).toBe('el'); expect(L('Σκακιέρα', 'Board')).toBe('Σκακιέρα');
  });
});
