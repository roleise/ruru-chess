import { useEffect, useState } from 'react';
import type { GuidedPosition, TrainingCard } from '../../core/assistant/types.ts';
import type { GameNode } from '../../core/game.ts';
import type { StudyCommand } from '../../core/assistant/voiceChess.ts';
import { api } from '../api.ts';
import { L, language } from '../i18n.ts';
import { newTabId, useApp } from '../store.ts';
import { assistantError } from './assistantText.ts';
import { AnswerPicker, CheckAnswer } from './AnswerQuality.tsx';
import { StudyVoice } from './StudyVoice.tsx';
import { useAssistantStore } from './store.ts';

export type GuidedMode = 'dialog' | 'plans';

export function Guided({ mode, node, moves, start, pgn, preview, active, initial }: {
  active: boolean; initial?: StudyCommand;
  mode: GuidedMode; node: GameNode; moves: string[]; start: string; pgn: string;
  preview: (fen?: string) => void;
}) {
  const [result, setResult] = useState<GuidedPosition>();
  const [stage, setStage] = useState(0);
  const [step, setStep] = useState(0);
  const [level, setLevel] = useState<'simple' | 'club'>('simple');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const voiceLang = useAssistantStore(state => state.studyLanguage);
  const lang = voiceLang === 'de' ? 'de' : language();
  const plans = mode === 'plans';
  useEffect(() => {
    const controller = new AbortController();
    setError('');
    setResult(undefined);
    api.post<GuidedPosition>('/api/assistant/guided', { mode, start, moves, fen: node.fen, pgn, lang },
      { signal: controller.signal }).then(data => {
      if (!controller.signal.aborted && data.fen === node.fen) setResult(data);
    }).catch(err => { if (!controller.signal.aborted) setError(assistantError(err)); });
    return () => controller.abort();
  }, [node, mode, start, pgn, lang]);
  const train = async (displayed = false) => {
    if (!node.parent || busy) return;
    setBusy(true);
    setError('');
    try {
      const position = node.parent.position();
      const sequence = moves.slice(0, -1);
      if (displayed && stage < 2) {
        sequence.push(node.san);
        position.makeMove(node.move);
        if (stage === 1 && node.children[0]) {
          sequence.push(node.children[0].san);
          position.makeMove(node.children[0].move);
        }
      } else if (displayed && result) {
        for (const move of result.steps.slice(0, step)) {
          sequence.push(position.san(move.move));
          position.makeMove(move.move);
          if (position.fen() !== move.fen) throw Error('Die Stellung hat sich geändert.');
        }
      }
      const fen = position.fen();
      if (position.status() !== 'ongoing') throw Error('Diese Stellung hat keine weiteren Züge.');
      await api.post('/api/assistant/collection/position', { start, moves: sequence, fen, pgn });
      const id = fen.split(' ').slice(0, 4).join(' ');
      const round = await api.post<{ id: string; cards: TrainingCard[] }>('/api/assistant/collection/round', { ids: [id] });
      if (displayed) useAssistantStore.getState().stopVoiceFn?.();
      useApp.getState().openTab({ id: newTabId('training'), kind: 'personalTraining', section: 'collection', round,
        title: L('Συλλογή προπόνησης', 'Training collection') }, true);
    } catch (err) { setError(assistantError(err)); }
    finally { setBusy(false); }
  };
  const show = (index: number) => {
    if (!result) return;
    setStep(index);
    preview(index ? result.steps[index - 1].fen : result.start);
  };
  const opponent = () => {
    setStage(1);
    preview(node.children[0]?.fen ?? node.fen);
  };
  const showLine = (index: number) => {
    setStage(2);
    show(index);
  };
  const run = (command: StudyCommand) => {
    if (!result) return;
    if (command === 'opponent') opponent();
    else if (command === 'line') showLine(result.steps.length ? 1 : 0);
    else if (command === 'start') showLine(0);
    else if (command === 'train') void train(true);
    else if (command === 'white') {
      const index = node.position().turn === 0 ? 0 : 1;
      if (result.steps[index]) show(index + 1);
      else setError('Für Weiß ist in dieser Stellung kein Plan verfügbar.');
    }
  };
  return <div className="zc-references">
    <StudyVoice active={active} initial={initial} ready={!!result && !busy} run={run}
      accepts={command => plans ? command === 'white' || command === 'start' :
        command === 'opponent' || command === 'line' || command === 'start' || command === 'train'} />
    {!result ? <span role="status">{error || 'Stockfish…'}</span> : <>
    <strong>{result.assessment}</strong>
    <div>{result.detail}</div>
    {plans && result.quality && <AnswerPicker level={level} onChange={setLevel} />}
    {plans && result.steps.slice(0, 2).map((move, i) => <button key={i} type="button" onClick={() => show(i + 1)}
      aria-pressed={step === i + 1} className="zc-hit">
      <strong>{move.side} · {move.label}</strong><span>{move.idea}</span>
    </button>)}
    {!plans && stage === 0 && <button type="button" onClick={opponent}>{L('Εκμεταλλεύτηκε ο αντίπαλος την ευκαιρία;', 'Did the opponent take advantage?')}</button>}
    {!plans && stage > 0 && <div>{result.response}</div>}
    {!plans && stage === 1 && <button type="button" onClick={() => showLine(0)}>
      {L('Δείξε τη βαριάντα', 'Show variation')}
    </button>}
    {(plans || stage === 2) && !!result.steps.length && <>
      {(!plans || level === 'club') && <strong>Stockfish · {result.score} · d{result.depth}</strong>}
      <div className="zc-steps">
        <button type="button" onClick={() => show(0)}>{L('Αρχική θέση', 'Initial position')}</button>
        {result.steps.map((move, i) => <button key={i} type="button" aria-pressed={step === i + 1}
          onClick={() => show(i + 1)}>{move.label}</button>)}
      </div>
    </>}
    {plans && result.quality && <CheckAnswer report={result.quality[level]} level={level} />}
    {!plans && stage === 2 && <button type="button" disabled={busy} onClick={() => void train()}>
      {L('Εξάσκηση στην προηγούμενη θέση', 'Practice the position before the move')}
    </button>}
    {error && <span role="alert">{error}</span>}
    </>}
  </div>;
}
