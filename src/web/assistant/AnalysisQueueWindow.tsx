import { assistantError, stageName } from './assistantText.ts';
import { useEffect, useState } from 'react';
import { ArrowDown, ArrowUp, Check, Pause, Play, X } from 'lucide-react';
import type { AnalysisQueueStatus, AssistantChatMessage, QueueItem, QueueSource } from '../../core/assistant/types.ts';
import { GameFilters } from './GameFilters.tsx';
import { api, type SearchCriteria, onServerEvent, onServerOpen, type GameRow } from '../api.ts';
import { L, language } from '../i18n.ts';
import { useApp, type Tab } from '../store.ts';
import { useAssistantStore } from './store.ts';
import { openComparison } from './comparison.ts';
import { TobyMoments } from './TobyMoments.tsx';
import './analysisQueue.css';

type QueueTab = Extract<Tab, { kind: 'analysisQueue' }>;
const endpoint = '/api/assistant/queue';
const key = (item: QueueSource) => item.dbId + '/' + item.gameId;
const name = (row: GameRow) => row.white + ' – ' + row.black;

function GameSelection({ initial, begin, busy }: {
  initial?: QueueSource[]; begin: (items: QueueSource[]) => void; busy: boolean;
}) {
  const library = useApp(state => state.library);
  const [dbId, setDbId] = useState(initial?.[0]?.dbId ?? library.find(db => db.name === 'Annotated Games')?.id ?? '');
  const [filter, setFilter] = useState<SearchCriteria>({ deleted: false });
  const [offset, setOffset] = useState(0);
  const [count, setCount] = useState(0);
  const [rows, setRows] = useState<GameRow[]>([]);
  const [error, setError] = useState('');
  const [selection, setSelection] = useState<QueueItem[]>([]);
  const pageSize = 100;
  const database = library.find(db => db.id === dbId);
  const item = (row: GameRow): QueueItem => ({
    dbId, database: database?.name ?? '', gameId: row.id, title: name(row), plies: row.plies
  });

  useEffect(() => {
    if (!initial?.length) return;
    const controller = new AbortController();
    const options = { signal: controller.signal };
    Promise.all(initial.map(async source => {
      const result = await api.get<{ row: GameRow }>('/api/db/' + source.dbId + '/game/' + source.gameId, options);
      return {
        ...source, database: library.find(db => db.id === source.dbId)?.name ?? '',
        title: name(result.row), plies: result.row.plies
      };
    })).then(items => {
      if (!controller.signal.aborted) setSelection(items);
    }, err => { if (!controller.signal.aborted) setError(assistantError(err)); });
    return () => controller.abort();
  }, [initial]);

  useEffect(() => {
    setRows([]);
    setCount(0);
    setError('');
    if (!dbId) return;
    const controller = new AbortController();
    const options = { signal: controller.signal };
    const path = '/api/db/' + dbId;
    api.post<{ key: string; count: number }>(path + '/view', { filter }, options)
      .then(async view => {
        const query = new URLSearchParams({ key: view.key, offset: String(offset), limit: String(pageSize) });
        const result = await api.get<{ rows: GameRow[] }>(path + '/rows?' + query, options);
        if (!controller.signal.aborted) {
          setCount(view.count);
          setRows(result.rows);
        }
      }).catch(err => { if (!controller.signal.aborted) setError(assistantError(err)); });
    return () => controller.abort();
  }, [dbId, offset, filter]);

  const changeOrder = (index: number, direction: number) => {
    const next = [...selection];
    const [item] = next.splice(index, 1);
    next.splice(index + direction, 0, item);
    setSelection(next);
  };
  return (
    <div className="aq-grid">
      <section>
        <div className="aq-filters">
          <label>{L('Βάση', 'Database')}
            <select value={dbId} onChange={event => {
              setDbId(event.target.value);
              setFilter({ deleted: false });
              setOffset(0);
            }}>
              <option value="">{L('Επιλογή βάσης', 'Choose database')}</option>
              {library.map(db => <option key={db.id} value={db.id} disabled={!!db.busy}>{db.name}</option>)}
            </select>
          </label>
          <GameFilters key={dbId} apply={value => { setFilter(value); setOffset(0); }} />
        </div>
        {error && <p role="alert">{error}</p>}
        <div className="aq-pages">
          <strong>{L('Παρτίδες', 'Games')} · {count.toLocaleString(language())}</strong>
          {count > pageSize && <>
            <button type="button" disabled={!offset} onClick={() => setOffset(offset - pageSize)}>‹</button>
            <span>{offset + 1}–{Math.min(count, offset + pageSize)}</span>
            <button type="button" disabled={offset + pageSize >= count} onClick={() => setOffset(offset + pageSize)}>›</button>
          </>}
        </div>
        <div className="aq-games">
          {rows.map(row => {
            const selected = selection.some(value => key(value) === key(item(row)));
            return <label className="aq-game" key={row.id}>
              <input type="checkbox" checked={selected} disabled={busy || !row.plies || (!selected && selection.length >= 100)}
                onChange={event => setSelection(event.target.checked ? [...selection, item(row)] :
                  selection.filter(value => key(value) !== key(item(row))))} />
              <span><strong>#{row.id} · {name(row)}</strong>
                <small>{row.event} · {row.date ? String(row.date).slice(0, 4) + ' · ' : ''}{row.plies} {L('ημικινήσεις', 'half-moves')}</small>
              </span>
            </label>;
          })}
        </div>
      </section>
      <section className="aq-list">
        <h2>{L('Επιλογή', 'Selection')} · {selection.length}</h2>
        <ol>
          {selection.map((row, i) => <li key={key(row)}>
            <span><strong>{row.title}</strong><small>{row.database} · #{row.gameId} · {row.plies} {L('ημικινήσεις', 'half-moves')}</small></span>
            <div className="aq-actions">
              <button type="button" disabled={!i || busy} aria-label={L('Πάνω', 'Move up')} onClick={() => changeOrder(i, -1)}><ArrowUp size={16} /></button>
              <button type="button" disabled={i === selection.length - 1 || busy} aria-label={L('Κάτω', 'Move down')} onClick={() => changeOrder(i, 1)}><ArrowDown size={16} /></button>
              <button type="button" disabled={busy} aria-label={L('Αφαίρεση', 'Remove')} onClick={() => setSelection(selection.filter(item => item !== row))}><X size={16} /></button>
            </div>
          </li>)}
        </ol>
        <button type="button" className="primary aq-start" disabled={busy || !selection.length} onClick={() => begin(selection)}>
          <Play size={16} /> {L('Ανάλυση επιλογής', 'Analyse selection')} · {selection.length}
        </button>
      </section>
    </div>
  );
}

export function AnalysisQueueWindow({ tab, active }: { tab: QueueTab; active: boolean }) {
  const [status, setStatus] = useState<AnalysisQueueStatus | null>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [newSelection, setNewSelection] = useState(false);
  useEffect(() => {
    if (!active) return;
    const controller = new AbortController();
    const refresh = () => api.get<AnalysisQueueStatus | false>(endpoint, { signal: controller.signal })
      .then(data => { if (!controller.signal.aborted) setStatus(data || null); },
        err => { if (!controller.signal.aborted) setError(assistantError(err)); });
    const off = onServerEvent('analysisQueue', setStatus);
    const reconnect = onServerOpen(refresh);
    void refresh();
    return () => {
      controller.abort();
      off();
      reconnect();
    };
  }, [active]);
  const action = async (command: 'start' | 'pause' | 'resume', items?: QueueSource[]) => {
    setError('');
    setBusy(true);
    try {
      const response = await api.post<AnalysisQueueStatus>(endpoint + '/' + command,
        command === 'start' ? { items: items?.map(({ dbId, gameId }) => ({ dbId, gameId })) } : { id: status?.id });
      setStatus(response);
      setNewSelection(false);
    } catch (error) {
      setError(assistantError(error));
    } finally {
      setBusy(false);
    }
  };
  const review = async (id: string, save: boolean) => {
    setError('');
    try {
      const url = '/api/assistant/analyses/' + id;
      const message = save ? await api.post<AssistantChatMessage>(url + '/save') : await api.get<AssistantChatMessage>(url + '?translations=true');
      const assistant = useAssistantStore.getState();
      assistant.pushMessage(message);
      assistant.openDock();
    } catch (error) {
      setError(assistantError(error));
    }
  };
  const completed = status?.state === 'completed';
  const running = status?.state === 'running';
  const current = status?.items[status.index];
  return <div className="aq-window">
    <h1>{L('Ουρά ανάλυσης', 'Analysis queue')}</h1>
    {error && <div role="alert">{error}</div>}
    {status === undefined ? <p role="status">{L('Φόρτωση…', 'Loading…')}</p> :
      !status || newSelection ? <GameSelection initial={tab.selection} begin={items => void action('start', items)} busy={busy} /> :
      <div className="aq-grid">
        <section>
          <h2>{L('Παρτίδες', 'Games')} · {status.index}/{status.items.length}</h2>
          <ol className="aq-jobs">
            {status.items.map((row, index) => <li key={key(row)} data-current={index === status.index}>
              <div>
                <strong>{row.analysisId && <Check size={16} aria-hidden />} {row.title}</strong>
                <small>{row.database} · #{row.gameId} · {row.plies} {L('ημικινήσεις', 'half-moves')}</small>
              </div>
              {row.analysisId && <div className="aq-actions">
                <button type="button" onClick={() => void review(row.analysisId!, false)}>{L('Άνοιγμα ανάλυσης', 'Open analysis')}</button>
                <button type="button" onClick={() => openComparison({ analysisId: row.analysisId! }, undefined, undefined, true, 'overview')}>{L('Επισκόπηση παρτίδας', 'Game overview')}</button>
                <button type="button" onClick={() => openComparison({ analysisId: row.analysisId! })}>{L('Σύγκριση κινήσεων', 'Move comparison')}</button>
                <button type="button" onClick={() => void review(row.analysisId!, true)}>{L('Αποθήκευση στις Annotated Games', 'Save to Annotated Games')}</button>
              </div>}
              {row.analysisId && <TobyMoments analysis={row.toby} />}
            </li>)}
          </ol>
        </section>
        <section className="aq-progress">
          <h2>{completed ? L('Η ουρά ολοκληρώθηκε', 'Queue completed') :
            running ? L('Ανάλυση σε εξέλιξη', 'Analysis running') :
            status.state === 'error' ? L('Η ανάλυση διακόπηκε', 'Analysis interrupted') : L('Σε παύση', 'Paused')}</h2>
          {current && <>
            <strong>{current.title}</strong>
            <div>{stageName(status.stage)} {status.total > 0 && '· ' + status.done + '/' + status.total}</div>
            <progress value={status.done} max={status.total || 1} />
            <div>{L('Ελεγμένες θέσεις', 'Checked positions')} · {status.positions}/{current.plies + 1}</div>
            <div>{L('Σχόλια', 'Comments')} · {status.comments}/{current.plies}</div>
            <TobyMoments analysis={status.toby} />
          </>}
          {status.error && <div role="alert">{assistantError(status.error)}</div>}
          {completed ? <button type="button" onClick={() => setNewSelection(true)}>{L('Νέα επιλογή', 'New selection')}</button> :
            <button className="primary aq-control" type="button" disabled={busy} onClick={() => void action(running ? 'pause' : 'resume')}>
              {running ? <><Pause size={16} /> {L('Παύση', 'Pause')}</> : <><Play size={16} /> {L('Συνέχιση', 'Resume')}</>}
            </button>}
        </section>
      </div>}
  </div>;
}
