import { useId, useState } from 'react';
import { L, RESULTS, language } from '../i18n.ts';
import type { SearchCriteria } from '../api.ts';

// ECO-Familien für die deutsche Eingabe. Die Server filtern nach den
// ECO-Kennungen der gespeicherten Partien.
const openings = new Map<string, string>([
  ['sizilianisch', 'B20-B99'], ['sizilianische', 'B20-B99'], ['sizilianer', 'B20-B99'],
  ['französisch', 'C00-C19'], ['französische', 'C00-C19'], ['franzose', 'C00-C19'],
  ['spanisch', 'C60-C99'], ['spanische', 'C60-C99'], ['ruy lopez', 'C60-C99'],
  ['italienisch', 'C50-C54'], ['italienische', 'C50-C54'], ['italiener', 'C50-C54'],
  ['englisch', 'A10-A39'], ['englische', 'A10-A39'],
  ['damengambit', 'D06-D69'], ['angenommenes damengambit', 'D20-D29'],
  ['abgelehntes damengambit', 'D30-D69'], ['slawisch', 'D10-D19'], ['slawische', 'D10-D19'],
  ['königsgambit', 'C30-C39'], ['königsindisch', 'E60-E99'], ['königsindische', 'E60-E99'],
  ['damenindisch', 'E12-E19'], ['damenindische', 'E12-E19'], ['nimzoindisch', 'E20-E59'],
  ['nimzoindische', 'E20-E59'], ['grünfeld', 'D70-D99'], ['grünfeldindisch', 'D70-D99'],
  ['grünfeldindische', 'D70-D99'], ['caro-kann', 'B10-B19'], ['caro kann', 'B10-B19'],
  ['skandinavisch', 'B01'], ['skandinavische', 'B01'], ['aljechin', 'B02-B05'],
  ['pirc', 'B07-B09'], ['schottisch', 'C44-C45'], ['schottische', 'C44-C45'],
  ['wiener', 'C25-C29'], ['russisch', 'C42-C43'], ['russische', 'C42-C43'],
  ['petroff', 'C42-C43'], ['londoner system', 'D02'], ['najdorf', 'B90-B99'],
  ['drachenvariante', 'B70-B79'], ['sveshnikov', 'B33'], ['berliner', 'C65-C67']
]);


const families = [
  ['B20-B99', 'Sicilian', 'Σικελική', 'Sizilianisch'],
  ['C00-C19', 'French', 'Γαλλική', 'Französisch'],
  ['C60-C99', 'Spanish', 'Ισπανική', 'Spanisch'],
  ['C50-C54', 'Italian', 'Ιταλική', 'Italienisch'],
  ['D06-D69', 'Queen’s Gambit', 'Γκαμπί της βασίλισσας', 'Damengambit'],
  ['A10-A39', 'English', 'Αγγλική', 'Englisch'],
  ['B10-B19', 'Caro-Kann', 'Κάρο-Καν', 'Caro-Kann'],
  ['E60-E99', 'King’s Indian', 'Ινδική του βασιλιά', 'Königsindisch'],
  ['E20-E59', 'Nimzo-Indian', 'Νιμζοϊνδική', 'Nimzoindisch'],
  ['D10-D19', 'Slav', 'Σλαβική', 'Slawisch'],
  ['B90-B99', 'Najdorf', 'Νάιντορφ', 'Najdorf'],
];
for (const [eco, ...names] of families) {
  for (const name of names) openings.set(name.toLowerCase(), eco);
}
function date(value: string, last: boolean) {
  if (!value) return;
  if (/^[1-9]\d{3}$/.test(value)) return Number(value + (last ? '1231' : '0101'));
  const local = /^(\d{1,2})\.(\d{1,2})\.(\d{4})$/.exec(value);
  const iso = local ? [local[3], local[2].padStart(2, '0'), local[1].padStart(2, '0')].join('-') : value.replaceAll('.', '-');
  const parsed = new Date(iso + 'T00:00:00Z');
  if (!/^[1-9]\d{3}-\d\d-\d\d$/.test(iso) || !Number.isFinite(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== iso)
    throw Error(L('Δώστε έτος ή ημερομηνία (ΗΗ.ΜΜ.ΕΕΕΕ).', 'Enter a year or date (DD.MM.YYYY).'));
  return Number(iso.replaceAll('-', ''));
}

export function gameFilter(data: FormData): SearchCriteria {
  const field = (name: string) => String(data.get(name) ?? '').trim();
  const from = field('from');
  const to = field('to');
  const dateFrom = date(from, false);
  const dateTo = date(to, true);
  if (dateFrom && dateTo && dateFrom > dateTo)
    throw Error(L('Ελέγξτε το διάστημα ημερομηνιών.', 'Check the date range.'));
  const opening = field('opening');
  const name = opening.toLowerCase().replace(/^(?:die |das )/, '')
    .replace(/[- ](?:verteidigung|eröffnung|partie|defence|defense|opening)$/, '').trim();
  const code = openings.get(name) ?? opening.toUpperCase().replace(/^ECO\s*/, '').replace(/\s+/g, '').replace(/[–—]/g, '-');
  const [ecoFrom, ecoTo = ecoFrom] = code.split('-');
  if (code && (!/^[A-E]\d{0,2}(?:-[A-E]\d\d)?$/.test(code) || ecoFrom > ecoTo))
    throw Error(L('Δώστε άνοιγμα, κωδικό ECO ή εύρος (B20–B99).', 'Enter an opening, ECO code or range (B20–B99).'));
  const result = field('result');
  return { deleted: false, player: field('player') || undefined,
    ...(from.length === 4 ? { yearFrom: Number(from) } : { dateFrom }),
    ...(to.length === 4 ? { yearTo: Number(to) } : { dateTo }),
    ecoFrom: ecoFrom || undefined, ecoTo: ecoTo || undefined, results: result ? [Number(result)] : undefined };
}

export function GameFilters({ apply, children }: { apply: (filter: SearchCriteria) => void; children?: React.ReactNode }) {
  const listId = useId();
  const [error, setError] = useState('');
  return <form className="game-filters" onSubmit={event => {
    event.preventDefault();
    try {
      apply(gameFilter(new FormData(event.currentTarget)));
      setError('');
    } catch (err) { setError((err as Error).message); }
  }} onReset={() => { apply({ deleted: false }); setError(''); }}>
    <div className="filter-row">
      <label>{L('Παίκτης', 'Player')}<input name="player" type="search" maxLength={200} /></label>
      <button type="submit">{L('Αναζήτηση', 'Search')}</button>
      {children}
    </div>
    <details>
      <summary>{L('Ημερομηνία, αποτέλεσμα, άνοιγμα', 'Date, result, opening')}</summary>
      <div className="filter-row">
        <label>{L('Από', 'Date from')}<input name="from" placeholder={L('ΕΕΕΕ / ΗΗ.ΜΜ.ΕΕΕΕ', 'YYYY / DD.MM.YYYY')} /></label>
        <label>{L('Έως', 'Date to')}<input name="to" placeholder={L('ΕΕΕΕ / ΗΗ.ΜΜ.ΕΕΕΕ', 'YYYY / DD.MM.YYYY')} /></label>
      </div>
      <div className="filter-row">
        <label>{L('Αποτέλεσμα', 'Result')}
          <select name="result">
            <option value="">{L('Όλα', 'All')}</option>
            {[1, 2, 3].map(i => <option value={i} key={i}>{RESULTS[i]}</option>)}
          </select>
        </label>
        <label>{L('Άνοιγμα', 'Opening')}
          <input name="opening" list={listId} placeholder="B30 / B20–B99" />
          <datalist id={listId}>
            {families.map(([eco, en, el, de]) => <option key={eco} value={language() === 'de' ? de : L(el, en)} label={eco} />)}
          </datalist>
        </label>
      </div>
      <button type="reset">{L('Επαναφορά φίλτρων', 'Reset filters')}</button>
    </details>
    {error && <span role="alert">{error}</span>}
  </form>;
}
