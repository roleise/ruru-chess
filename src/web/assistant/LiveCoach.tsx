import { assistantError } from './assistantText.ts';
import { useEffect, useState } from 'react';
import type { AnswerLevel, CoachAdvice } from '../../core/assistant/types.ts';
import { api } from '../api.ts';
import { L, language } from '../i18n.ts';
import { AnswerPicker, CheckAnswer } from './AnswerQuality.tsx';
import { TobyReplies } from './TobyReplies.tsx';
import type { ActiveBoardBridge } from './store.ts';

type Hint = { id: string; hint: string; translations?: Record<string, string> };

export function LiveCoach({ board, stop }: { board?: ActiveBoardBridge | null; stop: () => void }) {
  const [side, setSide] = useState<'white' | 'black'>();
  const [level, setLevel] = useState<AnswerLevel>('simple');
  const [replyRating, setReplyRating] = useState<number>();
  const [hint, setHint] = useState<Hint>();
  const [checked, setAdvice] = useState<CoachAdvice>();
  const advice = checked?.translations?.[language()] ?? checked;
  const [focus, setFocus] = useState<{ focus: string; translations?: Record<string, string> }>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [retry, setRetry] = useState(0);
  const sessionId = board?.sessionId;
  useEffect(() => setReplyRating(undefined), [sessionId]);
  const fen = board?.fen;
  const ply = board?.ply;
  const atTip = ply === board?.totalPlies;
  const current = !!sessionId && !!board?.coachPlayer && side === board.coachPlayer && !board.result;
  const myTurn = fen?.split(' ')[1] === (side === 'white' ? 'w' : 'b');
  const ready = current && atTip && myTurn;
  const [request, setRequest] = useState<AbortController>();
  useEffect(() => () => request?.abort(), [request]);
  useEffect(() => {
    setHint(undefined);
    setAdvice(undefined);
    setFocus(undefined);
    setError('');
    setBusy(false);
    if (!ready) return;
    const controller = new AbortController();
    setRequest(controller);
    setBusy(true);
    api.post<Hint>('/api/assistant/coach/hint', { side, sessionId, ply, fen, lang: language() }, { signal: controller.signal })
      .then(data => {
        if (!controller.signal.aborted) setHint(data);
      }, err => {
        if (!controller.signal.aborted) setError(assistantError(err));
      }).finally(() => { if (!controller.signal.aborted) setBusy(false); });
    return () => controller.abort();
  }, [ready, side, sessionId, ply, fen, retry]);
  const reveal = async (focusOnly = false) => {
    if (!hint || busy || !ready || !request) return;
    setBusy(true);
    try {
      const action = focusOnly ? 'focus' : 'reveal';
      const result = await api.post<CoachAdvice | { focus: string }>('/api/assistant/coach/' + action,
        { id: hint.id }, { signal: request.signal });
      if (request.signal.aborted) return;
      if ('focus' in result) setFocus(result);
      else setAdvice(result);
    } catch (err) {
      if (!request.signal.aborted) setError(assistantError(err));
    } finally {
      if (!request.signal.aborted) setBusy(false);
    }
  };
  return (
    <div className="ra-live-coach">
      <div className="ra-coach-head">
        <strong>{L('Ζωντανός προπονητής', 'Live coach')}</strong>
        <button type="button" onClick={stop}>{L('Τερματισμός προπονητή', 'Stop coach')}</button>
      </div>
      {!board?.coachPlayer || !sessionId || board.result ? (
        <p>{L('Ανοίξτε μια παρτίδα εναντίον μηχανής ή ρομπότ.', 'Open a game against an engine or bot.')}</p>
      ) : !side ? <>
        <div>{board.white} – {board.black}</div>
        <div className="ra-coach-colors">
          <button type="button" disabled={board.coachPlayer !== 'white'} onClick={() => setSide('white')}>{L('Παίζω με τα λευκά', 'I play White')}</button>
          <button type="button" disabled={board.coachPlayer !== 'black'} onClick={() => setSide('black')}>{L('Παίζω με τα μαύρα', 'I play Black')}</button>
        </div>
      </> : <>
        <div>{board.white} – {board.black} · {L('Ημικίνηση', 'Half-move')} {ply}</div>
        <AnswerPicker level={level} onChange={setLevel} />
        {!atTip && <p>{L('Επιστρέψτε στην τελευταία κίνηση.', 'Return to the last move.')}</p>}
        {atTip && !myTurn && <p>{L('Αναμονή για την κίνηση του αντιπάλου.', 'Waiting for the opponent’s move.')}</p>}
        {busy && <p role="status">{L('Έλεγχος θέσης…', 'Checking the position…')}</p>}
        {error && <div role="alert">{error} <button type="button" onClick={() => setRetry(retry + 1)}>{L('Δοκιμάστε ξανά', 'Try again')}</button></div>}
        {ready && hint && !error && <>
          <p className="ra-coach-hint">{hint.translations?.[language()] ?? hint.hint}</p>
          {focus && <p className="ra-coach-focus">{focus.translations?.[language()] ?? focus.focus}</p>}
          {!advice ? <div className="ra-coach-colors">
            {!focus && <button type="button" className="ra-more-hint" disabled={busy} onClick={() => void reveal(true)}>
              {L('Επόμενη υπόδειξη', 'Another hint')}
            </button>}
            <button className="primary ra-reveal" type="button" disabled={busy} onClick={() => void reveal()}>
              {L('Δείξε την κίνηση', 'Show move')}
            </button>
          </div> : <>
            <strong className="ra-coach-move">{advice.move}</strong>
            <TobyReplies fen={advice.afterFen} preferredRating={replyRating ?? board.targetElo} onRating={setReplyRating} />
            <p className="ra-coach-answer">{advice.answer[level]}</p>
            <CheckAnswer report={advice.quality[level]} level={level} />
            {level === 'club' && <p className="ra-coach-line">Stockfish · {L('Βάθος', 'Depth')} {advice.depth} · {advice.evaluation}<br />{advice.line}</p>}
          </>}
        </>}
      </>}
    </div>
  );
}
