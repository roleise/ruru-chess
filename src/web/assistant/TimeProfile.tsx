import { useEffect, useState } from 'react';
import { L, language } from '../i18n.ts';
import { api } from '../api.ts';
import { newTabId, useApp, type Tab } from '../store.ts';
import { Board } from '../components/Board.tsx';
import { useAssistantStore } from './store.ts';
import { assistantError } from './assistantText.ts';
import { notation } from './moveLabel.ts';
import { duration } from './StudyOverview.tsx';
import './comparison.css';

type Bucket = {
  checkedPressure: number; checkedNormal: number; errorsPressure: number; errorsNormal: number;
  unknown: number; errorsUnknown: number; pressure: number; normal: number; moves: number;
};
type Entry = {
  id: string; title: string; source: string; ply: number; san: string; phase: string; side: string;
  beforeFen: string; afterFen: string; pressure: boolean | null; mistake: boolean | null; conflict?: boolean;
  previous: number | null; clock: number | null; spent: number | null; threshold?: number;
};
type Report = {
  names: string[]; games: number; duplicates: number; conflicts: number; skipped: number;
  summary: Bucket; phases: Record<string, Bucket>; entries: Entry[];
};

export function openTimeProfile(names?: string[]) {
  useAssistantStore.getState().closeDock();
  useApp.getState().openTab({ id: newTabId('time'), kind: 'timeProfile', names,
    title: L('Προφίλ πίεσης χρόνου', 'Time pressure profile') }, true);
}

function rate(errors: number, checked: number) {
  return checked ? errors + '/' + checked + ' · ' + (errors / checked).toLocaleString(language(),
    { style: 'percent', maximumFractionDigits: 1 }) : '—';
}

function phaseText(phase: string) {
  if (phase === 'Eröffnung') return L('Άνοιγμα', 'Opening');
  if (phase === 'Endspiel') return L('Φινάλε', 'Endgame');
  return L('Μέση παρτίδα', 'Middlegame');
}

export function TimeProfile({ tab }: { tab: Extract<Tab, { kind: 'timeProfile' }> }) {
  const settings = useApp(s => s.settings);
  const [report, setReport] = useState<Report>();
  const [error, setError] = useState('');
  const [filter, setFilter] = useState('all');
  const [selected, setSelected] = useState<Entry>();
  const [after, setAfter] = useState(false);
  const [reload, setReload] = useState(0);
  const [page, setPage] = useState<'board' | 'controls'>('controls');
  useEffect(() => {
    const controller = new AbortController();
    setError('');
    api.post<Report>('/api/assistant/time-profile', { names: tab.names }, { signal: controller.signal }).then(data => {
      if (controller.signal.aborted) return;
      setReport(data);
      setSelected(undefined);
    }).catch(err => { if (!controller.signal.aborted) setError(assistantError(err)); });
    return () => controller.abort();
  }, [tab.names, reload]);
  const entries = report?.entries.filter(row => filter === 'all' || (filter === 'pressure' && row.pressure) ||
    (filter === 'errors' && row.mistake) || (filter === 'both' && row.pressure && row.mistake) ||
    (filter === 'conflicts' && row.conflict)) ?? [];
  const row = selected && entries.includes(selected) ? selected : entries[0];
  return <div className="zc-window personal-book" data-page={page}>
    <div className="zc-mobile">
      <button type="button" disabled={!row} onClick={() => setPage('board')}>{L('Σκακιέρα', 'Board')}</button>
      <button type="button" onClick={() => setPage('controls')}>{L('Επιλογές', 'Controls')}</button>
    </div>
    <div className="zc-stage">
      {row && <div className="zc-board">
        <div className="zc-caption"><strong>{row.title}</strong>
          <span>{L('Ημικίνηση', 'Half-move')} {row.ply} · {notation(row.san)}</span>
        </div>
        <div className="zc-diagram">
          <Board fen={after ? row.afterFen : row.beforeFen} movable="none" orientation={row.side === 'Weiß' ? 'white' : 'black'}
            theme={settings?.boardTheme} pieceSet={settings?.pieceSet} coordinates={settings?.showCoordinates ?? true} />
        </div>
        <div className="zc-navigation">
          <button type="button" aria-pressed={!after} onClick={() => setAfter(false)}>{L('Πριν', 'Before')}</button>
          <button type="button" aria-pressed={after} onClick={() => setAfter(true)}>{L('Μετά', 'After')}</button>
        </div>
      </div>}
    </div>
    <div className="zc-controls">
      {error && <span role="alert">{error}</span>}
      {!report && !error && <span role="status">{L('Φόρτωση…', 'Loading…')}</span>}
      {report && <>
        <strong>{report.names.join(', ')} · {report.games} {L('Παρτίδες', 'Games')}</strong>
        <button type="button" onClick={() => setReload(reload + 1)}>{L('Ανανέωση', 'Refresh')}</button>
        {report.skipped > 0 && <span>{L('Παραλείφθηκαν', 'Skipped')} · {report.skipped}</span>}
        {!report.games ? <span>{L('Δεν υπάρχουν στοιχεία ρολογιού.', 'No clock data.')}</span> : <>
          <div className="opening-table">
            <table className="data-table compact">
              <thead><tr>
                <th>{L('Φάση', 'Phase')}</th><th>{L('Πίεση χρόνου', 'Time pressure')}</th>
                <th>{L('Χωρίς πίεση χρόνου', 'Without time pressure')}</th>
              </tr></thead>
              <tbody>{[[L('Σύνολο', 'Overall'), report.summary] as const,
                ...Object.entries(report.phases).map(([phase, bucket]) => [phaseText(phase), bucket] as const)]
                .map(([label, b]) => <tr key={label}>
                  <td>{label}</td><td>{rate(b.errorsPressure, b.checkedPressure)}</td><td>{rate(b.errorsNormal, b.checkedNormal)}</td>
                </tr>)}</tbody>
            </table>
          </div>
          <small>{L('Λάθη / αξιολογημένες κινήσεις', 'Mistakes / evaluated moves')}</small>
          <span>{L('Άγνωστη πίεση χρόνου', 'Unknown time pressure')} · {report.summary.unknown} · {L('Λάθη', 'Mistakes')} {report.summary.errorsUnknown}</span>
          <span>{L('Αντικρουόμενες ώρες', 'Clock conflicts')} · {report.conflicts}</span>
          <select value={filter} onChange={event => { setFilter(event.target.value); setAfter(false); }}>
            <option value="all">{L('Όλα', 'All')}</option>
            <option value="pressure">{L('Πίεση χρόνου', 'Time pressure')}</option>
            <option value="errors">{L('Λάθη', 'Mistakes')}</option>
            <option value="both">{L('Λάθη σε πίεση χρόνου', 'Mistakes under time pressure')}</option>
            <option value="conflicts">{L('Αντικρουόμενες ώρες', 'Clock conflicts')}</option>
          </select>
          <small>{L('Πριν · μετά · χρόνος κίνησης', 'Before · after · time spent')}</small>
          {entries.map(item => <button key={item.id + '/' + item.ply} className="pt-opening" type="button"
            aria-pressed={item === row} onClick={() => { setSelected(item); setAfter(false); setPage('board'); }}>
            <strong>{item.title} · {notation(item.san)}</strong>
            <span>{phaseText(item.phase)} · {item.source} · {[item.previous, item.clock, item.spent].map(duration).join(' · ')}</span>
            <span>{item.conflict && L('Αντικρουόμενες ώρες', 'Clock conflicts')}{item.pressure && ' ≤ ' + item.threshold + ' s'}
              {item.mistake && ' · ' + L('Λάθος', 'Mistake')}</span>
          </button>)}
        </>}
      </>}
    </div>
  </div>;
}
