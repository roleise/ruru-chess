import { useEffect, useState } from 'react';
import { Position } from '../../core/chess.ts';
import { openingStockfish, tobyDefaults, type OpeningEvaluation } from '../../core/toby.ts';
import { api, type TreeMoveInfo } from '../api.ts';
import { L } from '../i18n.ts';
import { useApp } from '../store.ts';
import { tobyEvaluation } from '../assistant/TobyMoments.tsx';
import { tobyPercent, useTobyPrediction } from '../assistant/TobyReplies.tsx';
import { TreeLruCache } from './treeCache.ts';
import './openingAnalysis.css';

type Reference = { indexed: boolean; moves: TreeMoveInfo[] };

export function useOpeningReference(dbId: string, fen: string) {
  const key = dbId && dbId + '/' + fen;
  const [response, setResponse] = useState<{ key: string; tree?: Reference }>();
  useEffect(() => {
    if (!dbId) return;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      api.post<Reference>('/api/db/' + encodeURIComponent(dbId) + '/tree', { fen }, { signal: controller.signal })
        .then(tree => { if (!controller.signal.aborted) setResponse({ key, tree }); })
        .catch(() => { if (!controller.signal.aborted) setResponse({ key }); });
    }, 150);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [dbId, fen, key]);
  const current = response?.key === key ? response : undefined;
  const allMoves = current?.tree?.moves ?? [];
  const moves = allMoves.filter(move => move.uci !== '0000');
  const total = allMoves.reduce((sum, move) => sum + move.games, 0);
  const counts = new Map(moves.map(move => [move.uci, move.games]));
  return {
    moves,
    frequency: (uci: string) => total && uci !== '0000' ? tobyPercent((counts.get(uci) ?? 0) / total) : '—',
    unavailable: !!current && !current.tree?.indexed,
    loading: !!key && !current,
  };
}

const stockfishCache = new TreeLruCache<OpeningEvaluation>(64);

function useStockfish(fen: string, moves: string[], enabled: boolean) {
  const engines = useApp(state => state.settings?.engines);
  const defaultId = useApp(state => state.settings?.defaultEngine);
  const engine = openingStockfish(engines ?? [], defaultId);
  const searchmoves = [...new Set(moves)].sort().join(' ');
  const key = enabled && engine && searchmoves ? JSON.stringify([engine, fen, searchmoves]) : '';
  const [response, setResponse] = useState<{ key: string; result?: OpeningEvaluation }>();
  useEffect(() => {
    if (!key) return;
    const cached = stockfishCache.get(key);
    if (cached) {
      setResponse({ key, result: cached });
      return;
    }
    const controller = new AbortController();
    const timer = setTimeout(() => {
      api.post<OpeningEvaluation>('/api/opening/stockfish', { fen, moves: searchmoves.split(' ') }, { signal: controller.signal })
        .then(result => {
          if (controller.signal.aborted) return;
          if (result.fen !== fen || !Object.keys(result.scores).length) throw Error('Invalid evaluation.');
          stockfishCache.set(key, result);
          setResponse({ key, result });
        })
        .catch(() => { if (!controller.signal.aborted) setResponse({ key }); });
    }, 250);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [key, fen, searchmoves]);
  const current = response?.key === key ? response : undefined;
  return { scores: current?.result?.scores, failed: !engine || (!!current && !current.result) };
}

/** The rating belongs to the player to move. A repertoire supplies its own target Elo. */
export function useOpeningAnalysis(fen: string, moves: string[], options: {
  active?: boolean;
  initiallyEnabled?: boolean;
  targetElo?: number;
  stockfish?: boolean;
} = {}) {
  const pos = Position.fromFen(fen);
  const [enabled, setEnabled] = useState(options.initiallyEnabled || options.targetElo !== undefined);
  const [ratings, setRatings] = useState<Record<number, number>>({});
  const available = moves.length > 0 && !pos.chess960 && pos.status() === 'ongoing';
  const active = available && enabled && options.active !== false;
  const override = options.targetElo ?? ratings[pos.turn];
  const { engine, prediction, failed } = useTobyPrediction(active ? pos.fen() : undefined, override, 250);
  const stockfish = options.stockfish !== false;
  const sf = useStockfish(pos.fen(), moves.filter(move => move !== '0000'), !!engine && active && stockfish);
  const option = pos.turn === 0 ? 'White Rating' : 'Black Rating';
  const rating = override ?? Number(engine?.options[option] ?? tobyDefaults[option]);
  const choices = [...new Set([rating, ...Array.from({ length: 21 }, (_, i) => 800 + i * 100)])].sort((a, b) => a - b);
  const side = pos.turn === 0 ? L('Λευκά', 'White') : L('Μαύρα', 'Black');
  const perspective = L('Αξιολόγηση από την πλευρά των λευκών', 'Evaluation from White’s perspective');
  const show = !!engine && active;
  const controls = engine && available && (
    <div className="opening-analysis">
      {options.targetElo === undefined && <button type="button" className="btn btn-sm" aria-pressed={enabled}
        onClick={() => setEnabled(!enabled)}>Toby{stockfish && ' + Stockfish'}</button>}
      {show && <>
        <span>{side} · {prediction?.source ?? String(engine.options['Rating Source'] ?? tobyDefaults['Rating Source'])}</span>
        {options.targetElo !== undefined ? <strong>{rating} Elo</strong> :
          <select aria-label={'Toby · ' + side + ' · Elo'} value={rating}
            onChange={event => setRatings({ ...ratings, [pos.turn]: Number(event.target.value) })}>
            {choices.map(n => <option key={n} value={n}>{n} Elo</option>)}
          </select>}
        {stockfish && <small>{perspective}</small>}
        <span role="status" className="muted small">
          {failed ? L('Δεν υπάρχουν πιθανότητες από τον Toby.', 'Toby probabilities unavailable.') :
            !prediction && L('Υπολογισμός πιθανοτήτων με τον Toby…', 'Calculating move probabilities with Toby…')}
          {stockfish && sf.failed && ' · ' + L('Το Stockfish δεν είναι διαθέσιμο.', 'Stockfish unavailable.')}
        </span>
      </>}
    </div>
  );
  const headers = show && <>
    <th className="num">Toby</th>
    {stockfish && <th className="num" title={perspective}>Stockfish</th>}
  </>;
  const cells = (uci: string) => {
    const score = sf.scores?.[uci];
    return show && <>
      <td className="num opening-probability">{prediction || failed ? tobyPercent(prediction?.moves[uci]) : '…'}</td>
      {stockfish && <td className="num" title={score ? 'Stockfish · d' + score.depth : undefined}>
        {score ? tobyEvaluation(score) : sf.scores || sf.failed ? '—' : '…'}
      </td>}
    </>;
  };
  return { controls, headers, cells, show, columns: show ? (stockfish ? 2 : 1) : 0 };
}
