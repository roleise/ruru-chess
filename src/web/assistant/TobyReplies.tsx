import { useEffect, useState } from 'react';
import { Position } from '../../core/chess.ts';
import { TOBY_ID, tobyDefaults, type TobyPrediction } from '../../core/toby.ts';
import { api } from '../api.ts';
import { L, language } from '../i18n.ts';
import { useApp } from '../store.ts';
import { notation } from './moveLabel.ts';
import './tobyReplies.css';

export function useTobyPrediction(fen?: string, replyRating?: number, delay = 0) {
  const engine = useApp(state => state.settings?.engines.find(e => e.id === TOBY_ID));
  const [response, setResponse] = useState<{ fen: string; rating?: number; data?: TobyPrediction }>();
  const pos = fen && Position.fromFen(fen);
  const enabled = !!engine && !!pos && !pos.chess960 && pos.status() === 'ongoing';
  useEffect(() => {
    setResponse(undefined);
    if (!enabled || !fen) return;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      api.post<TobyPrediction>('/api/toby/position', { fen, replyRating }, { signal: controller.signal })
        .then(data => {
          if (controller.signal.aborted) return;
          if (data.fen !== fen) throw Error('The position has changed.');
          setResponse({ fen, rating: replyRating, data });
        })
        .catch(() => {
          if (!controller.signal.aborted) setResponse({ fen, rating: replyRating });
        });
    }, delay);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [enabled, engine, fen, replyRating, delay]);
  const current = response?.fen === fen && response?.rating === replyRating ? response : undefined;
  return { engine, enabled, prediction: current?.data, failed: !!current && !current.data };
}

export function tobyPercent(value?: number) {
  if (value === undefined) return '—';
  if (value > 0 && value < 0.00005) return '< 0.01 %';
  return value.toLocaleString(language(), { style: 'percent', maximumFractionDigits: 2 });
}

export function TobyReplies({ fen, preferredRating, onRating, title }: {
  fen: string; preferredRating?: number; onRating: (value: number) => void; title?: string;
}) {
  const override = preferredRating && preferredRating <= 3600 && preferredRating > 0 ? preferredRating : undefined;
  const { engine, enabled, prediction, failed } = useTobyPrediction(fen, override);
  if (!enabled || !engine) return null;
  const pos = Position.fromFen(fen);
  const option = pos.turn === 0 ? 'White Rating' : 'Black Rating';
  const rating = override ?? Number(engine.options[option] ?? tobyDefaults[option]);
  const choices = [...new Set([rating, ...Array.from({ length: 21 }, (_, i) => 800 + i * 100)])].sort((a, b) => a - b);
  const side = pos.turn === 0 ? L('Λευκά', 'White') : L('Μαύρα', 'Black');
  const label = L('Πιθανότερες απαντήσεις', 'Most likely replies');
  const replies = Object.entries(prediction?.moves ?? {}).sort((a, b) => b[1] - a[1]).slice(0, 3);
  return <section className="toby-replies" aria-label={title ?? label}>
    <div className="toby-replies-head">
      <strong>{title ?? label}</strong>
      <select aria-label={L('Έλο αντιπάλου', 'Opponent rating')} value={rating}
        onChange={event => onRating(Number(event.target.value))}>
        {choices.map(n => <option key={n} value={n}>{n} Elo</option>)}
      </select>
    </div>
    <div className="muted small">Toby · {side} · {prediction?.source ?? String(engine.options['Rating Source'] ?? tobyDefaults['Rating Source'])}</div>
    <div role="status" className="toby-replies-list">
      {prediction ? replies.map(([uci, p]) => (
        <span key={uci}><b>{notation(pos.san(pos.parseUci(uci)))}</b> {tobyPercent(p)}</span>
      )) : failed ? L('Δεν υπάρχουν πιθανότητες από τον Toby.', 'Toby probabilities unavailable.')
        : L('Υπολογισμός πιθανοτήτων με τον Toby…', 'Calculating move probabilities with Toby…')}
    </div>
  </section>;
}
