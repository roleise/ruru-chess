import { useState } from 'react';
import type { StudyRow } from '../../core/assistant/types.ts';
import type { Game } from '../../core/game.ts';
import { L, language } from '../i18n.ts';
import { moveLabel } from './moveLabel.ts';
import { scoreText } from './personalText.ts';

export function duration(seconds: number | null) {
  if (seconds == null) return '–';
  const whole = Math.floor(seconds);
  const two = (n: number) => String(n).padStart(2, '0');
  return Math.floor(whole / 3600) + ':' + two(Math.floor(whole / 60) % 60) + ':' + two(whole % 60);
}

export function StudyOverview({ initialMode, game, rows, ply, jump, train }: {
  train?: (plies: number[]) => void; initialMode?: string; game: Game; rows: StudyRow[]; ply: number; jump: (ply: number) => void;
}) {
  const [side, setSide] = useState('');
  const [phase, setPhase] = useState('');
  const [mode, setMode] = useState(initialMode ?? 'evaluation');
  const nodes = game.mainline();
  const selected = rows.filter(row => (!side || nodes[row.ply - 1].whiteMoved(game.startTurn) === (side === 'w')) &&
    (!phase || phase === row.phase));
  const errors = selected.filter(row => row.mistake);
  const clocks = mode === 'clock' || mode === 'pressure';
  const times = selected.filter(row => row.clock != null || row.spent != null);
  const critical = selected.filter(row => (row.chanceLoss ?? 0) > 0).sort((a, b) => (b.chanceLoss ?? 0) - (a.chanceLoss ?? 0));
  const visible = mode === 'mistakes' ? errors : mode === 'critical' ? critical.slice(0, 3) :
    mode === 'pressure' ? times.filter(row => row.pressure) : clocks ? times : selected;
  const shown = new Set(selected);
  const percent = (n: number) => n.toLocaleString(language(), { maximumFractionDigits: 1 });
  return <>
    <div className="zc-row">
      <select aria-label={L('Πλευρά', 'Side')} value={side} onChange={event => setSide(event.target.value)}>
        <option value="">{L('Και τα δύο χρώματα', 'Both colors')}</option>
        <option value="w">{L('Λευκά', 'White')}</option>
        <option value="b">{L('Μαύρα', 'Black')}</option>
      </select>
      <select aria-label={L('Φάση', 'Phase')} value={phase} onChange={event => setPhase(event.target.value)}>
        <option value="">{L('Όλες οι φάσεις', 'All phases')}</option>
        <option value="Eröffnung">{L('Άνοιγμα', 'Opening')}</option>
        <option value="Mittelspiel">{L('Μέση παρτίδα', 'Middlegame')}</option>
        <option value="Endspiel">{L('Φινάλε', 'Endgame')}</option>
      </select>
    </div>
    <select value={mode} onChange={event => setMode(event.target.value)} aria-label={L('Προβολή', 'View')}>
      <option value="evaluation">{L('Πορεία αξιολόγησης', 'Evaluation history')}</option>
      <option value="critical">{L('Κρίσιμες στιγμές', 'Critical moments')}</option>
      <option value="mistakes">{L('Λάθη', 'Mistakes')}</option>
      <option value="clock">{L('Χρόνος σκέψης', 'Thinking time')}</option>
      <option value="pressure">{L('Πίεση χρόνου', 'Time pressure')}</option>
    </select>
    {clocks ? <div>{L('Χρονομετρημένες κινήσεις', 'Timed moves')} · {times.length} / {selected.length}
      {game.headers.TimeControl && ' · ' + game.headers.TimeControl}</div> :
      <div>{L('Αξιολογημένες κινήσεις', 'Evaluated moves')} · {selected.filter(row => row.value != null || row.mate != null).length} / {selected.length}
        {' · '}{L('Λάθη', 'Mistakes')} · {errors.length}</div>}
    {train && !clocks && errors.length > 0 && <div className="zc-row">
      {errors.some(row => row.ply === ply) && <button type="button" onClick={() => train([ply])}>{L('Εξάσκηση', 'Practice')}</button>}
      <button type="button" onClick={() => train(errors.map(row => row.ply))}>
        {L('Εξάσκηση στα λάθη', 'Practice mistakes')} · {errors.length}
      </button>
    </div>}
    {mode === 'evaluation' && rows.some(row => row.value != null || row.mate != null) &&
      <div className="study-chart" aria-label={L('Αξιολόγηση από την πλευρά των λευκών', 'Evaluation from White’s perspective')}>
        {rows.map(row => {
          const value = row.mate ? row.mate * 6 : row.value;
          const amount = Math.min(50, Math.abs(value ?? 0) * 8);
          return <button type="button" key={row.ply} onClick={() => jump(row.ply)}
            aria-pressed={row.ply === ply} title={moveLabel(nodes[row.ply - 1]) + ' · ' + scoreText(row.evaluation)}
            disabled={!shown.has(row)}><span style={{ height: amount + '%', bottom: (value ?? 0) >= 0 ? '50%' : 50 - amount + '%' }} /></button>;
        })}
      </div>}
    {clocks && <small>{L('Πριν · μετά · χρόνος κίνησης', 'Before · after · time spent')}</small>}
    {!visible.length && <span>{clocks && !times.length ? L('Δεν υπάρχουν στοιχεία ρολογιού.', 'No clock data.') :
      L('Δεν βρέθηκαν κινήσεις.', 'No matching moves.')}</span>}
    <div className="study-list">
      {visible.map(row => <button key={row.ply} type="button" aria-pressed={row.ply === ply} onClick={() => jump(row.ply)}>
        <strong>{moveLabel(nodes[row.ply - 1])}</strong>
        {clocks ? <span>{[row.before, row.clock, row.spent].map(duration).join(' · ')}
          {row.spent != null && (row.recorded ? ' · %emt' : ' · Δ')}
          {row.pressure && ' · ≤ ' + row.threshold + ' s'}</span> :
          <span>{row.value == null && !row.mate ? '–' : scoreText(row.evaluation)}
            {row.chanceLoss != null && ' · −' + percent(row.chanceLoss) + ' pp'}</span>}
      </button>)}
    </div>
  </>;
}
