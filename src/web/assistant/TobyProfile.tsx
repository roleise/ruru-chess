import { useEffect, useMemo, useState } from 'react';
import { findingProbabilities, rankedFindings } from '../../core/assistant/tobyFindings.ts';
import type { MemoryCard, TrainingEntry } from '../../core/assistant/types.ts';
import { TOBY_ID, tobyDefaults, type TobyPrediction } from '../../core/toby.ts';
import { api } from '../api.ts';
import { L } from '../i18n.ts';
import { useApp } from '../store.ts';
import { notation } from './moveLabel.ts';
import { openMemory } from './memory.ts';
import { cardId, moveText } from './personalText.ts';
import { tobyPercent } from './TobyReplies.tsx';

type Results = Map<string, TobyPrediction | null>;

export type TobyExercise = { entry: TrainingEntry; probability: number; rating: number; requestedRating?: number };
type TrainingActions = { busy: boolean } & (
  | { chosen: TrainingEntry; select: (entry: TrainingEntry) => void; saved: Set<string>;
      train: (items: TobyExercise[], practice: boolean) => void }
  | { chosen?: undefined; progress: Map<string, MemoryCard>; repeat: (items: TobyExercise[]) => void }
);

function TobySelection({ ranked, busy, ...actions }: TrainingActions & { ranked: TobyExercise[] }) {
  const [selection, setSelection] = useState<Set<string>>();
  const [expanded, setExpanded] = useState(false);
  const selected = selection ?? new Set(ranked.slice(0, 3).map(item => item.entry.id));
  const items = ranked.filter(item => selected.has(item.entry.id));
  const stored = 'saved' in actions ? items.filter(item => actions.saved.has(cardId(item.entry.fen))).length : 0;
  const toggle = (id: string) => {
    const next = new Set(selected);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    setSelection(next);
  };
  if (!ranked.length) return null;
  return <>
    {(expanded ? ranked : ranked.slice(0, 3)).map(({ entry, probability }) => {
      const progress = 'progress' in actions ? actions.progress.get(cardId(entry.fen)) : undefined;
      return <div key={entry.id} className="pt-toby-choice">
        <input type="checkbox" checked={selected.has(entry.id)} disabled={busy}
          aria-label={moveText(entry.label) + ' · ' + entry.title} onChange={() => toggle(entry.id)} />
        <button className="pt-toby-rank" type="button" disabled={busy}
          onClick={() => 'select' in actions ? actions.select(entry) : toggle(entry.id)}>
          <span>{moveText(entry.label)} · {entry.title}
            {progress && <small>{entry.chance ? L('Χαμένη ευκαιρία', 'Missed chance') : L('Λάθος', 'Mistake')}
              {' · '}{L('Προσπάθειες', 'Attempts')} {progress.attempts} · {progress.successes}/2
              {progress.difficult && ' · ' + L('Για επανάληψη', 'For review')}</small>}
          </span><b>{tobyPercent(probability)}</b>
        </button>
      </div>;
    })}
    {ranked.length > 3 && <button type="button" aria-expanded={expanded} disabled={busy}
      onClick={() => setExpanded(!expanded)}>
      {expanded ? L('Πρώτες τρεις θέσεις', 'Top three positions') : L('Όλες οι θέσεις της κατάταξης', 'All ranked positions')} · {ranked.length}
    </button>}
    <small role="status">{L('Επιλεγμένες', 'Selected')} {items.length}
      {'saved' in actions && ' · ' + L('Στη συλλογή', 'In collection') + ' ' + stored}</small>
    {'train' in actions && <div className="pt-row">
      <button type="button" disabled={busy || stored === items.length} onClick={() => actions.train(items, false)}>
        {L('Προσθήκη επιλογής στη συλλογή', 'Add selection to collection')}
      </button>
      <button type="button" className="primary" disabled={busy || !items.length} onClick={() => actions.train(items, true)}>
        {L('Εξάσκηση επιλογής', 'Practice selection')} · {items.length}
      </button>
    </div>}
    <button type="button" className={'repeat' in actions ? 'primary' : undefined} disabled={busy || !items.length}
      onClick={() => 'repeat' in actions ? actions.repeat(items) : openMemory({ toby: items })}>
      {L('Απομνημόνευση επιλεγμένων θέσεων', 'Memorize selection')} · {items.length}
    </button>
  </>;
}

export function TobyProfile({ entries, active, initialRating, ...actions }: TrainingActions & {
  entries: TrainingEntry[]; active: boolean; initialRating?: number;
}) {
  const chosen = actions.chosen;
  const engine = useApp(state => state.settings?.engines.find(e => e.id === TOBY_ID));
  const [rating, setRating] = useState(initialRating);
  const [cache, setCache] = useState<{ key: string; results: Results }>();
  const [limit, setLimit] = useState(12);
  const positions = [...new Set(entries.map(e => e.fen))];
  const key = positions.join('\n');
  const options = { ...tobyDefaults, ...engine?.options };
  const profileKey = JSON.stringify([engine?.path, options, rating]);
  const results = cache?.key === profileKey ? cache.results : new Map<string, TobyPrediction | null>();
  // Keep the focus position responsive on large profiles. Limit background
  // requests to one at a time, and share the answer for every motif there.
  useEffect(() => {
    setLimit(12);
  }, [profileKey]);
  useEffect(() => {
    if (!active || !engine || !key) return;
    const controller = new AbortController();
    const batch = key.split('\n').slice(0, limit);
    if (chosen && !batch.includes(chosen.fen)) batch.unshift(chosen.fen);
    const run = async () => {
      for (const fen of batch) {
        if (controller.signal.aborted) return;
        if (results.has(fen)) continue;
        let value: TobyPrediction | null = null;
        try {
          const data = await api.post<TobyPrediction>('/api/toby/position', { fen, replyRating: rating }, { signal: controller.signal });
          if (data.fen === fen) value = data;
        } catch { /* Missing model data is distinct from a zero probability. */ }
        if (controller.signal.aborted) return;
        setCache(old => ({
          key: profileKey,
          results: new Map(old?.key === profileKey ? old.results : []).set(fen, value),
        }));
      }
    };
    void run();
    return () => controller.abort();
  }, [active, engine, key, chosen?.fen, limit, profileKey]);
  const ranked = useMemo(() => {
    const seen = new Set<string>();
    const exercises: TobyExercise[] = [];
    for (const item of rankedFindings(entries, results)) {
      const { entry } = item;
      const id = cardId(entry.fen);
      const prediction = results.get(entry.fen);
      if (!prediction || seen.has(id)) continue;
      seen.add(id);
      const actualRating = entry.side === 'Weiß' ? prediction.whiteRating : prediction.blackRating;
      exercises.push({ ...item, rating: actualRating, requestedRating: rating });
    }
    return exercises;
  }, [entries, results, rating]);
  if (!engine) return null;
  const prediction = chosen && results.get(chosen.fen);
  const detail = chosen && prediction && findingProbabilities(chosen, prediction);
  const completed = positions.filter(fen => results.has(fen)).length;
  const white = rating && chosen?.side !== 'Schwarz' ? rating : options['White Rating'];
  const black = rating && chosen?.side !== 'Weiß' ? rating : options['Black Rating'];
  const choices = [...new Set([Number(options['White Rating']), Number(options['Black Rating']),
    ...Array.from({ length: 21 }, (_, i) => 800 + i * 100)])].sort((a,b) => a - b);
  const percent = (p?: number) => p === undefined ? L('Δεν αναφέρεται', 'Not reported') : tobyPercent(p);
  return <section className="pt-toby">
    <div className="pt-toby-head">
      <strong>Toby · {L('Πιθανότητα της κίνησης', 'Move probability')}</strong>
      <select aria-label={L('Ισχύς παιχνιδιού', 'Playing strength')} value={rating ?? ''}
        disabled={actions.busy} onChange={e => setRating(e.target.value ? Number(e.target.value) : undefined)}>
        <option value="">{L('Ρυθμίσεις Toby', 'Toby settings')}</option>
        {choices.map(n => <option key={n} value={n}>{n} Elo</option>)}
      </select>
    </div>
    <small>{String(options['Rating Source'])} · {L('Λευκά', 'White')} {String(white)} · {L('Μαύρα', 'Black')} {String(black)} · {options['Time Control'] === 'Classical' ? L('Κλασικό', 'Classical') : String(options['Time Control'])}</small>
    {chosen && <div className="pt-toby-move">
      <span>{L('Κίνηση παρτίδας', 'Game move')} · {moveText(chosen.label)}</span>
      <b>{prediction === undefined ? '…' : prediction === null ? '—' : percent(detail?.played)}</b>
    </div>}
    {detail?.alternative && <div className="pt-toby-move">
      <span>{L('Εναλλακτική', 'Alternative')} · {notation(detail.alternative.san)}</span>
      <b>{percent(detail.alternative.probability)}</b>
    </div>}
    {prediction === null && <small>{L('Δεν υπάρχουν πιθανότητες από τον Toby.', 'Toby probabilities unavailable.')}</small>}
    <div className="pt-toby-head">
      <strong>{!chosen ? L('Λάθη και χαμένες ευκαιρίες', 'Mistakes and missed chances') :
        chosen.chance ? L('Πιθανότερες χαμένες ευκαιρίες', 'Most likely missed chances') : L('Πιθανότερα λάθη', 'Most likely mistakes')}</strong>
      <small role="status">{completed}/{positions.length} · {L('Θέσεις', 'Positions')}</small>
    </div>
    {completed > 0 && !ranked.length && <small>{L('Δεν υπάρχουν πιθανότητες από τον Toby.', 'Toby probabilities unavailable.')}</small>}
    <TobySelection key={profileKey + key} ranked={ranked} {...actions} />
    {completed < positions.length && limit < positions.length && <button type="button" onClick={() => setLimit(n => n + 12)}>
      {L('Υπολογισμός περισσότερων θέσεων', 'Calculate more positions')}
    </button>}
  </section>;
}
