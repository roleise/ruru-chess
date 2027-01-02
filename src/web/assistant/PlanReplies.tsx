import { useEffect, useState } from 'react';
import type { ComparisonRequest, PlanReplies as ReplyData, PlanSelection, TrainingCard } from '../../core/assistant/types.ts';
import { Position } from '../../core/chess.ts';
import { TOBY_ID, tobyDefaults } from '../../core/toby.ts';
import { api } from '../api.ts';
import { L, language } from '../i18n.ts';
import { newTabId, useApp } from '../store.ts';
import { notation } from './moveLabel.ts';
import { assistantError } from './assistantText.ts';
import { executeAssistantUiActions } from './uiActions.ts';
import { openComparison, type PlanLaunch } from './comparison.ts';
import { tobyEvaluation } from './TobyMoments.tsx';
import { tobyPercent } from './TobyReplies.tsx';
import './planReplies.css';

export function usePlanReplies(request: ComparisonRequest | undefined, active: boolean, launch?: PlanLaunch) {
  const engine = useApp(state => state.settings?.engines.find(e => e.id === TOBY_ID));
  const [rating, setRating] = useState(launch?.replyRating ?? request?.replyRating);
  const [response, setResponse] = useState<{ request: ComparisonRequest; engine: typeof engine; rating?: number; data?: ReplyData }>();
  const enabled = !!engine && !!request?.second;
  const current = response && response.request === request && response.rating === rating && response.engine === engine ? response : undefined;
  const saved = launch?.replies;
  const initial = saved && request && rating === launch.replyRating && saved.initial === request.fen &&
    saved.branches[0]?.san === request.first && saved.branches[1]?.san === request.second ? saved : undefined;
  useEffect(() => {
    if (!active || !enabled || current || initial || !request) return;
    const controller = new AbortController();
    api.post<ReplyData>('/api/assistant/plan-replies', { ...request, replyRating: rating }, { signal: controller.signal })
      .then(data => {
        if (controller.signal.aborted) return;
        if (data.initial !== request.fen || data.branches[0]?.san !== request.first || data.branches[1]?.san !== request.second)
          throw Error('The position has changed.');
        setResponse({ request, rating, data, engine });
      })
      .catch(() => {
        if (!controller.signal.aborted) setResponse({ request, rating, engine });
      });
    return () => controller.abort();
  }, [active, enabled, current, initial, request, rating, engine]);
  return { engine, rating, setRating, data: enabled ? initial ?? current?.data : undefined, failed: !!current && !current.data };
}

export function ChatPlan({ request }: { request: ComparisonRequest }) {
  const model = usePlanReplies(request, true);
  const review = (selected?: PlanLaunch['selected']) => openComparison(request.source, request.ply,
    { ...request, replyRating: model.rating, replies: model.data, selected });
  return <>
    <PlanReplies request={request} model={model} onPlay={(branch, uci) => review({ branch, uci })} />
    <button type="button" className="ra-compare" onClick={() => review()}>
      {L('Επεξεργασία στη σκακιέρα', 'Review on board')}
    </button>
  </>;
}

type SavedCopy = { dbId: string; dbName: string; gameId: number; title: string; duplicate: boolean };
type TrainingResult = { count: number; added: number; round?: { id: string; cards: TrainingCard[] } };

export function PlanReplies({ request, model, selected, onPlay, onRating, picked, onPick }: {
  request: ComparisonRequest;
  model: ReturnType<typeof usePlanReplies>;
  selected?: PlanLaunch['selected'];
  onPlay: (branch: number, uci: string) => void;
  onRating?: (rating: number) => void;
  picked?: PlanSelection[];
  onPick?: (items: PlanSelection[]) => void;
}) {
  const { engine, rating, setRating, data, failed } = model;
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState<SavedCopy>();
  const [training, setTraining] = useState<TrainingResult>();
  const [error, setError] = useState('');
  if (!engine || !request.second) return null;
  const exercises = picked?.filter(item => {
    const reply = data?.branches[item.branch]?.moves.find(m => m.uci === item.uci);
    return reply && reply.score.pv.length > 1;
  }) ?? [];
  const train = async (practice: boolean) => {
    if (!data?.saveId || !exercises.length || saving) return;
    setSaving(true);
    setError('');
    try {
      const result = await api.post<TrainingResult>('/api/assistant/collection/plan', {
        saveId: data.saveId, selection: exercises, practice,
      });
      setTraining(result);
      if (result.round) useApp.getState().openTab({
        id: newTabId('training'), kind: 'personalTraining', section: 'collection', round: result.round,
        title: L('Συλλογή προπόνησης', 'Training collection'),
      }, true);
    } catch (error) {
      setError(assistantError(error));
    } finally {
      setSaving(false);
    }
  };
  const save = async () => {
    if (!data?.saveId || !picked?.length || saving) return;
    setSaving(true);
    setError('');
    try {
      const result = await api.post<SavedCopy>('/api/assistant/plan-replies/save', {
        saveId: data.saveId, selection: picked, lang: language(),
      });
      setSaved(result);
      void useApp.getState().refreshLibrary().catch(() => {});
    } catch (error) {
      setError(assistantError(error));
    } finally {
      setSaving(false);
    }
  };
  const pos = Position.fromFen(request.fen);
  const white = pos.turn !== 0;
  const option = white ? 'White Rating' : 'Black Rating';
  const strength = rating ?? Number(engine?.options[option] ?? tobyDefaults[option]);
  const choices = [...new Set([strength, ...Array.from({ length: 21 }, (_, i) => 800 + i * 100)])].sort((a, b) => a - b);
  const unavailable = L('Δεν υπάρχουν πιθανότητες από τον Toby.', 'Toby probabilities unavailable.');
  const label = L('Πιθανότερες απαντήσεις', 'Most likely replies');
  const side = white ? L('Λευκά', 'White') : L('Μαύρα', 'Black');
  const perspective = L('Αξιολόγηση από την πλευρά των λευκών', 'Evaluation from White’s perspective');
  return <section className="plan-replies" aria-label={label}>
      <div className="plan-replies-head">
        <strong>{label} · {side}</strong>
        <select aria-label={L('Έλο αντιπάλου', 'Opponent rating')} value={strength} disabled={saving}
          onChange={event => (onRating ?? setRating)(Number(event.target.value))}>
          {choices.map(n => <option key={n} value={n}>{n} Elo</option>)}
        </select>
      </div>
      <small>Toby · {data?.profile.source ?? String(engine?.options['Rating Source'] ?? tobyDefaults['Rating Source'])} · {perspective}</small>
      {!data && <span role="status">{failed ? unavailable :
        L('Υπολογισμός απαντήσεων με Toby και Stockfish…', 'Calculating replies with Toby and Stockfish…')}</span>}
      {data?.branches.map((branch, index) => {
        const after = Position.fromFen(branch.fen);
        const prefix = after.fullmove + (white ? '.' : '…');
        const title = L('Μετά την κίνηση', 'After the move') + ' ' + pos.fullmove + (white ? '…' : '.') + notation(branch.san);
        return <div key={branch.san} className="plan-replies-branch" data-fen={branch.fen}>
          {branch.moves.length ? <table>
            <thead><tr><th>{title}</th><th>Toby</th><th title={perspective}>Stockfish</th></tr></thead>
            <tbody>{branch.moves.map(move => <tr key={move.uci}>
              <td>{picked && onPick && <input type="checkbox" disabled={saving}
                aria-label={title + ' · ' + prefix + notation(move.san)}
                checked={picked.some(item => item.branch === index && item.uci === move.uci)}
                onChange={event => {
                  setSaved(undefined);
                  setTraining(undefined);
                  setError('');
                  onPick(event.target.checked ? [...picked, { branch: index, uci: move.uci }]
                    : picked.filter(item => item.branch !== index || item.uci !== move.uci));
                }} />}
              <button type="button" className="plan-reply-move" disabled={saving} onClick={() => {
                setSaved(undefined);
                setTraining(undefined);
                setError('');
                onPlay(index, move.uci);
              }}
                aria-pressed={selected ? selected.branch === index && selected.uci === move.uci : undefined}>
                {prefix}{notation(move.san)}
              </button></td>
              <td>{tobyPercent(move.probability)}</td>
              <td>{tobyEvaluation(move.score)}</td>
            </tr>)}</tbody>
          </table> : <div>{title} · {branch.terminal ? L('Η παρτίδα έχει τελειώσει.', 'Game over.') : unavailable}</div>}
        </div>;
      })}
      {picked && data?.saveId && <>
        <div className="plan-training">
          <button type="button" disabled={saving || !exercises.length} onClick={() => void train(false)}>
            {L('Προσθήκη στη συλλογή προπόνησης', 'Add to training collection')} · {exercises.length}
          </button>
          <button type="button" className="primary" disabled={saving || !exercises.length} onClick={() => void train(true)}>
            {L('Εξάσκηση στις καλύτερες απαντήσεις', 'Practice best responses')} · {exercises.length}
          </button>
        </div>
        {picked.length > exercises.length && <small>{L('Οι τελικές θέσεις δεν έχουν απάντηση για εξάσκηση.',
          'Final positions have no response to practice.')}</small>}
        {training && <span role="status">{L('Στη συλλογή προπόνησης', 'In training collection')} {training.count}
          {' · '}{L('Νέες κάρτες', 'New cards')} {training.added}</span>}
      </>}
      {picked && data?.saveId && <button type="button" className="plan-save" disabled={saving || !picked.length}
        onClick={() => void save()}>
        {saving ? L('Αποθήκευση…', 'Saving…') : L('Αποθήκευση επιλογής ως αντίγραφο στις Annotated Games', 'Save selection as a copy in Annotated Games')}
        {' · '}{picked.length}
      </button>}
      {error && <span role="alert">{error}</span>}
      {saved && <div className="plan-save-result">
        <span role="status">{saved.duplicate ? L('Ήδη αποθηκευμένη', 'Already saved') : L('Αποθηκεύτηκε', 'Saved')}
          {' · '}{saved.dbName} · #{saved.gameId}</span>
        <button type="button" onClick={() => executeAssistantUiActions([{ kind: 'open_db_game',
          dbId: saved.dbId, gameId: saved.gameId, title: saved.title, ply: request.ply }])}>
          {L('Άνοιγμα παρτίδας', 'Open game')}
        </button>
      </div>}
    </section>;
}
