import { useEffect, useState } from 'react';
import type { GameNode } from '../../core/game.ts';
import type { VariationCheck, VariationDepth } from '../../core/assistant/types.ts';
import { api, onServerEvent } from '../api.ts';
import { L } from '../i18n.ts';
import { assistantError } from './assistantText.ts';
import { notation } from './moveLabel.ts';
import { tobyEvaluation } from './TobyMoments.tsx';

export function CheckVariation({ node, line, jump }: {
  node: GameNode; line: string[]; jump: (index: number) => void;
}) {
  const [results, setResults] = useState<VariationCheck[]>();
  const [error, setError] = useState('');
  const [request, setRequest] = useState<AbortController>();
  const [deep, setDeep] = useState<Record<number, VariationDepth>>({});
  const [search, setSearch] = useState<{ index: number; depth?: number }>();
  useEffect(() => () => request?.abort(), [request]);
  if (line.length < 5) return null;
  const run = async (check?: VariationCheck) => {
    const controller = new AbortController();
    setRequest(controller);
    if (!check) {
      setResults(undefined);
      setDeep({});
    }
    setError('');
    const moves: string[] = [];
    let root = node;
    while (root.parent) {
      moves.unshift(root.san);
      root = root.parent;
    }
    const body = { start: root.fen, moves, fen: node.fen, line };
    const requestId = crypto.randomUUID();
    const off = check && onServerEvent('variationDepth', (data: { id: string; depth: number }) => {
      if (!controller.signal.aborted && data.id === requestId) setSearch({ index: check.index, depth: data.depth });
    });
    try {
      if (check) {
        setSearch({ index: check.index });
        const answer = await api.post<VariationDepth>('/api/assistant/verify-variation/deep', {
          ...body, requestId, index: check.index, checkpointFen: check.fen,
        }, { signal: controller.signal });
        if (controller.signal.aborted) return;
        if (answer.fen !== check.fen || answer.index !== check.index) throw Error('The position has changed.');
        setDeep(old => ({ ...old, [check.index]: answer }));
      } else {
        const checks = await api.post<VariationCheck[]>('/api/assistant/verify-variation', body, { signal: controller.signal });
        if (!controller.signal.aborted) setResults(checks);
      }
    } catch (error) {
      if (!controller.signal.aborted) setError(assistantError(error));
    } finally {
      off?.();
      if (!controller.signal.aborted) {
        setRequest(undefined);
        setSearch(undefined);
      }
    }
  };
  return <div className="zc-references">
    <button type="button" onClick={() => {
      if (!request) return void run();
      request.abort();
      setRequest(undefined);
      setSearch(undefined);
    }}>
      {request ? L('Ακύρωση', 'Cancel') : L('Επανέλεγχος βαριάντας', 'Check variation')}
    </button>
    {error && <span role="alert">{error}</span>}
    {results?.map(check => <div key={check.index} className="zc-line">
      <button type="button" onClick={() => jump(check.index)}>
        {L('Ημικινήσεις', 'Half-moves')} · {check.index} · {check.changed
          ? L('Πρώτη απόκλιση', 'First deviation') : L('Συμφωνία', 'Agreement')}
      </button>
      {check.scores.map((score, i) => <p key={i}>
        <strong>{notation(score.pv[0])} · {tobyEvaluation(score)} · d{score.depth}</strong>
        <br />{score.pv.map(notation).join(' ')}
      </p>)}
      <div className="zc-row">
        <button type="button" disabled={!!request} onClick={() => void run(check)}>
          {L('Βαθύτερη ανάλυση θέσης', 'Deepen this position')} · 10 s
        </button>
        {search?.index === check.index && <span role="status">Stockfish{search.depth ? ' · d' + search.depth : '…'}</span>}
      </div>
      {deep[check.index] && <div className="zc-plan-continuation">
        <strong>{deep[check.index].engine} · {tobyEvaluation(deep[check.index].score)} · d{deep[check.index].score.depth}</strong>
        <p>{deep[check.index].score.pv.map(notation).join(' ')}</p>
        <small>{L('Αξιολόγηση από την πλευρά των λευκών', 'Evaluation from White’s perspective')}</small>
      </div>}
    </div>)}
  </div>;
}
