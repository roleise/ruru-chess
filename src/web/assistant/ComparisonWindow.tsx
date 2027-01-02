import { assistantError } from './assistantText.ts';
import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ArrowLeft, ArrowRight, FlipVertical, SkipBack, SkipForward } from 'lucide-react';
import type { ArchivedGame, AssistantChatMessage, CheckedComparison, ComparisonSource, PlanSelection } from '../../core/assistant/types.ts';
import { Position, moveFrom, moveTo } from '../../core/chess.ts';
import type { Game, GameNode } from '../../core/game.ts';
import { parseGames } from '../../core/pgn.ts';
import { comparisonNode } from '../../core/assistant/boardNavigation.ts';
import { pathOf } from '../../core/share.ts';
import type { StudyCommand } from '../../core/assistant/voiceChess.ts';
import { StudyVoice } from './StudyVoice.tsx';
import { tobyPercent, useTobyPrediction } from './TobyReplies.tsx';
import { PlanReplies, usePlanReplies } from './PlanReplies.tsx';
import { planVariation } from './planVariation.ts';
import type { PlanLaunch } from './comparison.ts';
import { tobyEvaluation } from './TobyMoments.tsx';
import { Study } from './Study.tsx';
import { CheckVariation } from './VariationCheck.tsx';
import { GameFilters } from './GameFilters.tsx';
import { api, type SearchCriteria, type GameRow } from '../api.ts';
import { Board } from '../components/Board.tsx';
import { L, language } from '../i18n.ts';
import { useApp, type Tab } from '../store.ts';
import { useAssistantStore } from './store.ts';
import { AnswerPicker, CheckAnswer } from './AnswerQuality.tsx';
import { ReferencePanel } from './ReferencePanel.tsx';
import './comparison.css';

type CompareTab = Extract<Tab, { kind: 'comparison' }>;
type Loaded = { pgn: string; game: Game; source: ComparisonSource; suggested: number };
type Question = 'compare' | 'judge' | 'changes' | 'plan' | 'why' | 'missed' | 'motif' | 'hint';

import { moveLabel, notation } from './moveLabel.ts';

async function loadGame(source: ComparisonSource, signal: AbortSignal): Promise<Loaded> {
  let pgn: string;
  let suggested = 1;
  if ('analysisId' in source) {
    const reply = await api.get<AssistantChatMessage>('/api/assistant/analyses/' + source.analysisId, { signal });
    const analysis = reply.verifiedAnalysis!;
    pgn = analysis.pgn;
    suggested = analysis.suggestedPly ?? 1;
  } else {
    const { dbId, gameId } = source;
    const data = await api.get<{ pgn: string }>('/api/db/' + dbId + '/game/' + gameId, { signal });
    pgn = data.pgn;
  }
  const [parsed] = parseGames(pgn);
  if (!parsed || parsed.error || !parsed.game.mainline().length)
    throw Error(L('Η παρτίδα δεν έχει κινήσεις.', 'This game has no moves.'));
  return { pgn, game: parsed.game, source, suggested };
}

type Preview = { id: string; label: string; pgn: string; ply: number; game?: string };
type PreviewEntry = Pick<Preview, 'id' | 'label' | 'game'>;

function PreviewPicker({ kind, onOpen }: { kind: 'drafts' | 'boards'; onOpen: (preview: Preview) => void }) {
  const [list, setList] = useState<PreviewEntry[]>();
  const [older, setOlder] = useState('');
  const [versions, setVersions] = useState<[Preview, Preview]>();
  const [error, setError] = useState('');
  const [selected, setSelected] = useState('');
  const [refresh, setRefresh] = useState(0);
  const url = '/api/assistant/' + kind;
  useEffect(() => {
    const controller = new AbortController();
    setError('');
    setList(undefined);
    setSelected('');
    setOlder('');
    setVersions(undefined);
    api.get<PreviewEntry[]>(url, { signal: controller.signal }).then(
      items => { if (!controller.signal.aborted) setList(items); },
      err => { if (!controller.signal.aborted) setError(assistantError(err)); });
    return () => controller.abort();
  }, [url, refresh]);
  const open = async () => {
    try { onOpen(await api.get<Preview>(url + '?id=' + selected)); }
    catch (err) { setError(assistantError(err)); }
  };
  const newer = list?.find(item => item.id === selected);
  const related = kind === 'drafts' && newer && list ? list.slice(list.indexOf(newer) + 1).filter(item => item.game === newer.game) : [];
  const compare = async () => {
    try {
      const pair = await Promise.all([older, selected].map(id => api.get<Preview>(url + '?id=' + id)));
      if (pair[0].game !== pair[1].game) throw Error(L('Η παρτίδα έχει αλλάξει.', 'The game has changed.'));
      setVersions([pair[0], pair[1]]);
    } catch (err) { setError(assistantError(err)); }
  };
  return <>
    <select value={selected} onChange={event => { setSelected(event.target.value); setOlder(''); setVersions(undefined); }} aria-label={L('Παρτίδα', 'Game')}>
      <option value="">{L('Επιλογή παρτίδας', 'Select game')}</option>
      {list?.map(item => <option value={item.id} key={item.id}>{item.label}</option>)}
    </select>
    <div className="zc-row">
      <button type="button" disabled={!selected} onClick={open}>{L('Προεπισκόπηση', 'Preview')}</button>
      <button type="button" onClick={() => setRefresh(refresh + 1)}>{L('Ανανέωση', 'Refresh')}</button>
    </div>
    {related.length > 0 && <div className="zc-row">
      <select value={older} onChange={event => { setOlder(event.target.value); setVersions(undefined); }}>
        <option value="">{L('Παλαιότερη έκδοση', 'Older version')}</option>
        {related.map(item => <option value={item.id} key={item.id}>{item.label}</option>)}
      </select>
      <button type="button" disabled={!older} onClick={compare}>{L('Σύγκριση εκδόσεων', 'Compare versions')}</button>
    </div>}
    {versions && <VersionDiff versions={versions} onOpen={onOpen} />}
    {error && <span role="alert">{error}</span>}
    {list?.length === 0 && <span>{kind === 'boards' ? L('Δεν υπάρχουν ανοιχτές σκακιέρες.', 'No open boards.') :
      L('Δεν βρέθηκαν παρτίδες.', 'No games found.')}</span>}
  </>;
}

function VersionDiff({ versions, onOpen }: { versions: [Preview, Preview]; onOpen: (preview: Preview) => void }) {
  const [category, setCategory] = useState('all');
  const evaluation = (node: GameNode) => {
    const value = node.evalText;
    if (!value) return '–';
    return language() === 'en' ? value.replace(',', '.') : value.replace('.', ',');
  };
  const [a, b] = useMemo(() => versions.map(version => parseGames(version.pgn)[0].game.mainline()), [versions]);
  const changes = a.flatMap((node, i) => {
    const next = b[i];
    const different = [
      node.evalText !== next.evalText && 'score',
      node.comment !== next.comment && 'comments',
      node.clock !== next.clock || node.emt !== next.emt ? 'time' : '',
      node.children.slice(1).map(n => n.san).join() !== next.children.slice(1).map(n => n.san).join() && 'lines'
    ];
    return different.some(Boolean) && (category === 'all' || different.includes(category)) ? [node] : [];
  });
  return <>
    <select value={category} onChange={event => setCategory(event.target.value)} aria-label={L('Διαφορές', 'Differences')}>
      <option value="all">{L('Όλα', 'All')}</option>
      <option value="score">{L('Αξιολόγηση', 'Evaluation')}</option>
      <option value="comments">{L('Σχόλια', 'Comments')}</option>
      <option value="lines">{L('Βαριάντες', 'Variations')}</option>
      <option value="time">{L('Χρόνος σκέψης', 'Thinking time')}</option>
    </select>
    <div className="study-list">
      {changes.map(node => <details key={node.ply}>
        <summary>{moveLabel(node)} · {evaluation(node)} → {evaluation(b[node.ply - 1])}</summary>
        {versions.map((version, index) => {
          const n = index ? b[node.ply - 1] : node;
          return <div key={version.id}>
            <button type="button" onClick={() => onOpen({ ...version, ply: node.ply })}>
              {index ? L('Νεότερη έκδοση', 'Newer version') : L('Παλαιότερη έκδοση', 'Older version')}
            </button>
            {n.comment && <details><summary>{L('Αρχικό σχόλιο', 'Original comment')}</summary><p>{n.comment}</p></details>}
            <p>{[n.clock, n.emt, n.children.slice(1).map(moveLabel).join(' · ')].filter(Boolean).join(' · ')}</p>
          </div>;
        })}
      </details>)}
      {!changes.length && <span>{L('Δεν υπάρχουν διαφορές.', 'No differences.')}</span>}
    </div>
  </>;
}

function GamePicker({ source, onChange, onPreview }: {
  source?: ComparisonSource; onChange: (source?: ComparisonSource) => void; onPreview: (preview: Preview) => void;
}) {
  const library = useApp(state => state.library);
  const [kind, setKind] = useState<'boards' | 'drafts'>();
  const [archive, setArchive] = useState<ArchivedGame[]>([]);
  const [dbId, setDbId] = useState(source && 'dbId' in source ? source.dbId : '');
  const [rows, setRows] = useState<GameRow[]>([]);
  const [count, setCount] = useState<number>();
  const [offset, setOffset] = useState(0);
  const [error, setError] = useState('');
  const [filter, setFilter] = useState<SearchCriteria>({ deleted: false });
  const pageSize = 100;
  const chosen = source ? 'analysisId' in source ? source.analysisId : String(source.gameId) : '';
  useEffect(() => {
    const controller = new AbortController();
    api.get<ArchivedGame[]>('/api/assistant/analyses', { signal: controller.signal }).then(entries => {
      setArchive(entries);
      if (!source && !entries.length && !kind) setDbId(current => current || library.find(db => db.name === 'Annotated Games')?.id || '');
    }).catch(err => { if (!controller.signal.aborted) setError(assistantError(err)); });
    return () => controller.abort();
  }, []);
  useEffect(() => {
    setRows([]);
    setCount(undefined);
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
  const changePage = (next: number) => {
    onChange(undefined);
    setOffset(next);
  };
  return (
    <div className="zc-picker">
      <label>{L('Βάση', 'Database')}
        <select value={kind ?? dbId} onChange={event => {
          const value = event.target.value;
          const preview = value === 'drafts' || value === 'boards' ? value : undefined;
          setKind(preview);
          onChange(undefined);
          setDbId(preview ? "" : value);
          setOffset(0);
          setFilter({ deleted: false });
        }}>
          <option value="">{L('Αρχείο αναλύσεων', 'Analysis archive')}</option>
          <option value="boards">{L('Ανοιχτές σκακιέρες', 'Open boards')}</option>
          <option value="drafts">{L('Προσχέδια', 'Drafts')}</option>
          {library.map(db => <option key={db.id} value={db.id}>{db.name}</option>)}
        </select>
      </label>
      {kind ? <PreviewPicker key={kind} kind={kind} onOpen={onPreview} /> : <label>{L('Παρτίδα', 'Game')}
        <select value={chosen} onChange={event => {
          const value = event.target.value;
          onChange(!value ? undefined : dbId ? { dbId, gameId: Number(value) } : { analysisId: value });
        }}>
          <option value="">{L('Επιλογή παρτίδας', 'Select game')}</option>
          {dbId && chosen && !rows.some(row => String(row.id) === chosen) && <option value={chosen}>#{chosen}</option>}
          {dbId ? rows.map(row => (
            <option key={row.id} value={row.id}>#{row.id} · {row.white} – {row.black} · {row.event}</option>
          )) : archive.map(entry => (
            <option key={entry.id} value={entry.id}>{entry.title} · {entry.source} · {new Date(entry.createdAt).toLocaleString(language())}</option>
          ))}
        </select>
      </label>}
      {dbId && (
        <GameFilters key={dbId} apply={value => { onChange(undefined); setOffset(0); setFilter(value); }}>
          {count != null && count > pageSize && <>
            <button type="button" disabled={!offset} onClick={() => changePage(offset - pageSize)} aria-label={L('Προηγούμενη σελίδα', 'Previous page')}>‹</button>
            <span>{offset + 1}–{Math.min(count, offset + pageSize)} / {count}</span>
            <button type="button" disabled={offset + pageSize >= count} onClick={() => changePage(offset + pageSize)} aria-label={L('Επόμενη σελίδα', 'Next page')}>›</button>
          </>}
        </GameFilters>
      )}
      {dbId && count === 0 && !error && <span>{L('Δεν βρέθηκαν παρτίδες.', 'No games found.')}</span>}
      {error && <span role="alert">{error}</span>}
    </div>
  );
}

export function ComparisonWindow({ tab, active }: { tab: CompareTab; active: boolean }) {
  const [source, setSource] = useState(tab.source);
  const [loaded, setLoaded] = useState<Loaded>();
  const [snapshot, setSnapshot] = useState<{ game: Game; pgn: string } | undefined>(() => tab.snapshot
    ? { game: parseGames(tab.snapshot)[0].game, pgn: tab.snapshot } : undefined);
  const [ply, setPly] = useState(tab.ply ?? 1);
  const [study, setStudy] = useState(!!tab.study);
  const [error, setError] = useState('');
  const [stage, setStage] = useState<HTMLDivElement | null>(null);
  const [page, setPage] = useState<'board' | 'controls'>('controls');
  useEffect(() => {
    setLoaded(undefined);
    setError('');
    if (!source) return;
    const controller = new AbortController();
    loadGame(source, controller.signal).then(result => {
      if (controller.signal.aborted) return;
      const requested = source === tab.source ? tab.ply : undefined;
      setPly(requested && requested <= result.game.mainline().length ? requested : result.suggested);
      setLoaded(result);
    }).catch(err => { if (!controller.signal.aborted) setError(assistantError(err)); });
    return () => controller.abort();
  }, [source, tab.source, tab.ply]);
  const openPreview = (preview: Preview) => {
    const [parsed] = parseGames(preview.pgn);
    if (!parsed || parsed.error || !parsed.game.mainline().length) {
      setError(L('Η παρτίδα δεν έχει κινήσεις.', 'This game has no moves.'));
      return;
    }
    setPly(Math.max(1, Math.min(preview.ply, parsed.game.mainline().length)));
    setError('');
    setStudy(true);
    setSnapshot({ game: parsed.game, pgn: preview.pgn });
    setSource(undefined);
    setPicker(false);
  };
  const display = loaded ?? snapshot;
  const nodes = useMemo(() => loaded?.game.mainline() ?? [], [loaded]);
  const [picker, setPicker] = useState(!tab.source && !tab.snapshot);
  const [movePath, setMovePath] = useState(tab.plan?.movePath ?? tab.movePath);
  const [initialCommand, setInitialCommand] = useState(tab.plan?.initialCommand);
  const selectedNode = loaded && comparisonNode(loaded.game, { ply, movePath });
  return (
    <div className="zc-window" data-page={page}>
      <div className="zc-mobile">
        <button type="button" aria-pressed={page === 'board'} disabled={!display} onClick={() => setPage('board')}>{L('Σκακιέρα', 'Board')}</button>
        <button type="button" aria-pressed={page === 'controls'} onClick={() => setPage('controls')}>{L('Επιλογές', 'Controls')}</button>
      </div>
      <div ref={setStage} className="zc-stage" />
      <div className="zc-controls">
        {display && <button type="button" aria-expanded={picker} onClick={() => setPicker(!picker)}>
          {L('Αναζήτηση παρτίδων', 'Game search')} · {display.game.headers.White} – {display.game.headers.Black}
        </button>}
        <div hidden={!picker && !!display}>
          <GamePicker source={source} onChange={next => { setInitialCommand(undefined); setMovePath(undefined); setSnapshot(undefined); setSource(next); setPicker(!next); }}
            onPreview={openPreview} />
        </div>
        {error && <div role="alert">{error}</div>}
        {loaded && <div className="zc-row">
          <button type="button" aria-pressed={!study} onClick={() => setStudy(false)}>{L('Σύγκριση κινήσεων', 'Move comparison')}</button>
          <button type="button" aria-pressed={study} onClick={() => { setInitialCommand(undefined); setStudy(true); }}>{L('Επισκόπηση παρτίδας', 'Game overview')}</button>
        </div>}
        {loaded && !study && (
          <label>{L('Ημικίνηση', 'Half-move')}
            <select value={selectedNode?.isMainline() ? ply : -1} onChange={event => { setInitialCommand(undefined); setMovePath(undefined); setPly(Number(event.target.value)); }}>
              {selectedNode && !selectedNode.isMainline() && <option value={-1}>{moveLabel(selectedNode)} · {L('Βαριάντα', 'Variation')}</option>}
              {nodes.map(node => <option key={node.ply} value={node.ply}>{moveLabel(node)} · {node.ply}/{nodes.length}</option>)}
            </select>
          </label>
        )}
        {display && stage && (study || !loaded) && <Study key={display.game.root.id} {...display} initialView={tab.view} initialMode={tab.mode} stage={stage} ply={ply} setPly={setPly}
          active={active} movePath={movePath} initialCommand={tab.initialCommand}
          showBoard={() => setPage('board')} />}
        {loaded && stage && !study && selectedNode?.parent && <Comparison key={selectedNode.id} loaded={loaded} node={selectedNode}
          plan={source === tab.source && ply === tab.plan?.ply && selectedNode.san === tab.plan.played ? { ...tab.plan, initialCommand } : undefined}
          stage={stage} active={active} showBoard={() => setPage('board')} />}
      </div>
    </div>
  );
}

function Comparison({ loaded, node, plan, stage, active, showBoard }: {
  loaded: Loaded; node: GameNode; plan?: PlanLaunch; stage: HTMLDivElement; active: boolean; showBoard: () => void;
}) {
  const settings = useApp(state => state.settings);
  const [first, setFirst] = useState(plan?.first ?? node.san);
  const [second, setSecond] = useState(plan?.second ?? '');
  const [checked, setResult] = useState<CheckedComparison>();
  const voiceLang = useAssistantStore(state => state.studyLanguage);
  const result = checked?.translations?.[voiceLang === 'de' ? 'de' : language()] ?? checked;
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [question, setQuestion] = useState<Question>('compare');
  const [level, setLevel] = useState<'simple' | 'club'>('simple');
  const [branch, setBranch] = useState(0);
  const [step, setStep] = useState(0);
  const [selected, setSelected] = useState(plan?.selected);
  const [picked, setPicked] = useState<PlanSelection[]>(plan?.selected ? [plan.selected] : []);
  const [original, setOriginal] = useState(false);
  const [parallel, setParallel] = useState(false);
  const [voiceMessage, setVoiceMessage] = useState('');
  const [flipped, setFlipped] = useState(false);
  const [saving, setSaving] = useState(false);
  const [references, setReferences] = useState(false);
  const running = useRef<{ id: string; abort: AbortController } | null>(null);
  const start = node.parent!;
  const path = useMemo(() => node.isMainline() ? undefined : pathOf(node), [node]);
  const legal = useMemo(() => {
    const pos = start.position();
    return pos.legalMoves().map(move => pos.san(move)).sort((a, b) => notation(a).localeCompare(notation(b)));
  }, [start]);
  const current = result?.lines[branch];
  const planRequest = useMemo(() => checked?.lines.length === 2 ? {
    source: loaded.source, ply: node.ply, fen: checked.initial, played: node.san, movePath: path,
    first: checked.lines[0].san, second: checked.lines[1].san, replyRating: plan?.replyRating,
  } : undefined, [checked, loaded.source, node, plan?.replyRating, path]);
  const replies = usePlanReplies(planRequest, active && question === 'plan', plan);
  const replyBranch = question === 'plan' ? replies.data?.branches[branch] : undefined;
  const variation = current && replyBranch && selected?.branch === branch
    ? planVariation(current, replyBranch, selected.uci) : undefined;
  const preview = variation && !original;
  const hints = useMemo(() => {
    if (!replyBranch) return [];
    const pos = Position.fromFen(replyBranch.fen);
    return replyBranch.moves.map(reply => {
      const move = pos.parseUci(reply.uci);
      return { from: moveFrom(move), to: moveTo(move), color: 'B' };
    });
  }, [replyBranch]);
  const showHints = step === 1 && !!hints.length;
  const { enabled: toby, prediction, failed: tobyFailed } = useTobyPrediction(checked?.initial);
  const steps = (preview ? variation.steps : current?.steps) ?? [{ fen: node.fen, label: moveLabel(node), move: node.move }];
  const currentFen = steps[step - 1]?.fen ?? start.fen;
  const lastMove = steps[step - 1]?.move;
  const cancel = () => {
    const request = running.current;
    if (!request) return;
    running.current = null;
    request.abort.abort();
    void api.post('/api/assistant/chat/' + request.id + '/cancel').catch(() => {});
  };
  useEffect(() => cancel, []);
  const select = (index: number, position: number) => {
    setParallel(false);
    setVoiceMessage('');
    setOriginal(true);
    if (branch !== index) setSelected(undefined);
    setBranch(index);
    setStep(position);
    setReferences(false);
    showBoard();
  };
  const playReply = (index: number, uci: string) => {
    setParallel(false);
    setVoiceMessage('');
    setSelected({ branch: index, uci });
    setPicked(old => old.some(item => item.branch === index && item.uci === uci) ? old : [...old, { branch: index, uci }]);
    setOriginal(false);
    setBranch(index);
    setStep(2);
    setReferences(false);
    showBoard();
  };
  const switchLine = (stockfish: boolean) => {
    if (!variation || !current) return;
    setOriginal(stockfish);
    setStep(Math.min(step, stockfish ? current.steps.length : variation.steps.length));
    setReferences(false);
    showBoard();
  };
  const clearReply = () => {
    setParallel(false);
    setSelected(undefined);
    setOriginal(false);
    if (variation) setStep(1);
  };
  const change = (a: string, b: string) => {
    cancel();
    setBusy(false);
    setError('');
    setResult(undefined);
    clearReply();
    setPicked([]);
    setQuestion('compare');
    setReferences(false);
    setFirst(a);
    setSecond(b);
    setBranch(0);
    setStep(0);
  };
  const compare = async (showPlan = false) => {
    if (running.current) return;
    const request = { id: crypto.randomUUID(), abort: new AbortController() };
    running.current = request;
    setError('');
    setBusy(true);
    setReferences(false);
    try {
      const answer = await api.post<CheckedComparison>('/api/assistant/compare', {
        requestId: request.id, translations: true, source: loaded.source, ply: node.ply, fen: start.fen,
        played: node.san, first, second: second || undefined, movePath: path,
      }, { signal: request.abort.signal });
      if (running.current !== request) return;
      if (answer.initial !== start.fen || answer.lines[0]?.san !== first || (second && answer.lines[1]?.san !== second))
        throw Error(L('Η θέση άλλαξε.', 'The position has changed.'));
      setResult(answer);
      setQuestion(showPlan && answer.lines.length === 2 ? 'plan' : 'compare');
      setSecond(answer.lines[1]?.san ?? '');
      const selectedReply = showPlan && answer.plan && plan?.selected;
      setSelected(selectedReply || undefined);
      setPicked(selectedReply ? [selectedReply] : []);
      setOriginal(false);
      setBranch(selectedReply ? selectedReply.branch : showPlan && answer.plan ? answer.plan.preferred : 0);
      setStep(selectedReply ? 2 : showPlan && answer.plan ? 1 : 0);
    } catch (error) {
      if (running.current === request) setError(assistantError(error));
    } finally {
      if (running.current === request) {
        running.current = null;
        setBusy(false);
      }
    }
  };
  useEffect(() => {
    if (plan && plan.fen === start.fen && plan.played === node.san) void compare(true);
  }, []);
  useEffect(() => {
    if (!active) return;
    const context = {
      request: { source: loaded.source, ply: node.ply, fen: start.fen, played: node.san, first, second: second || undefined, movePath: path },
      position: currentFen,
    };
    useAssistantStore.setState({ comparison: context });
    return () => {
      if (useAssistantStore.getState().comparison === context) useAssistantStore.setState({ comparison: null });
    };
  }, [active, loaded, node, start, first, second, currentFen, path]);

  const save = async () => {
    if (!('analysisId' in loaded.source) || saving) return;
    setSaving(true);
    try {
      const reply = await api.post<AssistantChatMessage>('/api/assistant/analyses/' + loaded.source.analysisId + '/save');
      const assistant = useAssistantStore.getState();
      assistant.pushMessage(reply);
      assistant.openDock();
    } catch (error) {
      setError(assistantError(error));
    } finally {
      setSaving(false);
    }
  };
  const label = (san: string) => notation(san) + (san === node.san ? ' · ' + L('Παρτίδα', 'Game') : '');
  const levelText = question === 'plan' ? result?.plan?.text :
    question === 'why' || question === 'missed' || question === 'motif' || question === 'hint'
      ? result?.explanations?.[question]?.[level] :
    result?.[question === 'judge' ? 'judgement' : 'summary']?.[level];
  const before = L('Πριν την κίνηση', 'Before the move');
  const after = L('Μετά την κίνηση', 'After the move');
  const title = loaded.game.headers.White + ' – ' + loaded.game.headers.Black;
  const runCommand = (command: StudyCommand) => {
    if (command === 'start') {
      select(branch, 0);
      return;
    }
    if (error || !current || !planRequest || !replies.data) {
      setVoiceMessage('Für diese Stellung liegen keine geprüften Toby-Gegenzüge vor.');
      return;
    }
    const candidate = replies.data.branches[branch];
    const reply = command === 'second' ? candidate?.moves[1] : variation?.reply ?? candidate?.moves[0];
    if (!reply || !planVariation(current, candidate, reply.uci)) {
      setVoiceMessage(command === 'second' ? 'Für diesen Zug gibt es keinen zweiten Gegenzug.' : 'Keine zweite Fortsetzung verfügbar.');
      return;
    }
    playReply(branch, reply.uci);
    setParallel(command === 'compare');
  };
  const queueCommand = (command: StudyCommand) => {
    if (command !== 'second' && command !== 'compare' && command !== 'start') return false;
    if (command !== 'start') {
      if (!checked && !busy) void compare(true);
      else if (checked) setQuestion('plan');
    }
    return true;
  };
  const ready = !!error || (!busy && !!checked && (!planRequest || !replies.engine || !!replies.data || replies.failed));
  return (
    <>
      <StudyVoice active={active} initial={plan?.initialCommand} accepts={queueCommand} ready={ready} run={runCommand} />
      {voiceMessage && <span role="status">{voiceMessage}</span>}
      {createPortal(
        <div className="zc-board" onKeyDown={event => {
          if (!active || !['ArrowLeft', 'ArrowRight'].includes(event.key)) return;
          event.preventDefault();
          setStep(Math.min(steps.length, Math.max(0, step + (event.key === 'ArrowLeft' ? -1 : 1))));
        }}>
          <div className="zc-caption">
            <strong>{title}</strong>
            <span>{step ? steps[step - 1].label : before + ' ' + moveLabel(node)}
              {preview && step >= 2 && ' · Toby ' + tobyPercent(variation.reply.probability) + ' · Stockfish ' + tobyEvaluation(variation.reply.score)}</span>
          </div>
          <div className="zc-diagram" data-fen={currentFen} tabIndex={0} aria-label={L('Σκακιέρα', 'Board')}>
            <Board fen={currentFen} lastMove={lastMove} orientation={flipped ? 'black' : 'white'}
              shapes={question === 'plan' && step === 1 && branch === result?.plan?.preferred
                ? result.plan.fields.map((sq, i) => ({ from: sq, to: sq, color: i ? 'R' : 'G' })) : undefined}
              hintArrows={showHints ? hints : undefined}
              onHintClick={showHints && replyBranch ? i => playReply(branch, replyBranch.moves[i].uci) : undefined}
              onSquareClick={showHints && replyBranch ? (sq, button) => {
                if (button !== 0) return;
                const index = hints.findIndex(hint => hint.to === sq);
                if (index >= 0 && index === hints.findLastIndex(hint => hint.to === sq))
                  playReply(branch, replyBranch.moves[index].uci);
              } : undefined}
              movable="none" theme={settings?.boardTheme} pieceSet={settings?.pieceSet}
              coordinates={settings?.showCoordinates ?? true} animationMs={settings?.animationMs ?? 250} />
          </div>
          {variation && current && <div className="zc-navigation zc-plan-variants">
            <button type="button" aria-pressed={!preview} onClick={() => switchLine(true)}>
              Stockfish · {current.steps[1]?.label ?? current.san}
            </button>
            <button type="button" aria-pressed={!!preview} onClick={() => switchLine(false)}>
              Toby · {variation.steps[1].label}
            </button>
          </div>}
          <div className="zc-navigation">
            <button type="button" onClick={() => setStep(0)} disabled={step === 0} title={before} aria-label={before}><SkipBack size={16} /></button>
            <button type="button" onClick={() => setStep(step - 1)} disabled={step === 0} aria-label={L('Πίσω', 'Back')}><ArrowLeft size={16} /></button>
            <output>{step} / {steps.length}</output>
            <button type="button" onClick={() => setStep(step + 1)} disabled={step === steps.length} aria-label={L('Επόμενη κίνηση', 'Next move')}><ArrowRight size={16} /></button>
            <button type="button" onClick={() => setStep(steps.length)} disabled={step === steps.length} aria-label={L('Τέλος', 'End')}><SkipForward size={16} /></button>
            <button type="button" onClick={() => setFlipped(!flipped)} aria-label={L('Περιστροφή σκακιέρας', 'Flip board')}><FlipVertical size={16} /></button>
          </div>
        </div>, stage)}
      <div className="zc-row">
        <button type="button" onClick={() => select(branch, 0)}>{before}</button>
        <button type="button" onClick={() => select(branch, 1)}>{after} · {notation(current?.san ?? node.san)}</button>
      </div>
      <div className="zc-row">
        <label>{L('Πρώτη κίνηση', 'First move')}
          <select value={first} onChange={event => change(event.target.value, event.target.value === second ? '' : second)}>
            {legal.map(san => <option key={san} value={san}>{label(san)}</option>)}
          </select>
        </label>
        <label>{L('Εναλλακτική', 'Alternative')}
          <select value={second} disabled={legal.length < 2} onChange={event => change(first, event.target.value)}>
            <option value="">{L('Αυτόματα', 'Automatic')}</option>
            {legal.filter(san => san !== first).map(san => <option key={san} value={san}>{label(san)}</option>)}
          </select>
        </label>
      </div>
      <div className="zc-row">
        <button className="primary" type="button" onClick={busy ? () => { cancel(); setBusy(false); } : () => void compare()}>
          {busy ? L('Ακύρωση', 'Cancel') : L('Σύγκριση', 'Compare moves')}
        </button>
        {'analysisId' in loaded.source && <button type="button" disabled={saving} onClick={() => void save()}>
          {L('Αποθήκευση στις Annotated Games', 'Save to Annotated Games')}
        </button>}
      </div>
      {result?.plan && <button className="zc-plan" type="button" aria-pressed={question === 'plan'} onClick={() => {
        setQuestion('plan');
        select(result.plan!.preferred, 1);
      }}>{L('Γιατί είναι καλύτερο αυτό το σχέδιο;', 'Why is this plan better?')}</button>}
      <button className="zc-reference" type="button" aria-expanded={references} onClick={() => setReferences(!references)}>
        {L('Συγκριτικές παρτίδες για αυτή τη θέση', 'Comparison games for this position')}
      </button>
      {references && <ReferencePanel key={currentFen} fen={currentFen} startFen={start.fen}
        source={loaded.source} stage={stage} showBoard={showBoard} />}
      {busy && <span role="status">{L('Έλεγχος κινήσεων…', 'Checking moves…')}</span>}
      {error && <span role="alert">{error}</span>}
      {result && (
        <>
          <div className="zc-row">
            {current?.steps[1] && <button type="button" onClick={() => select(branch, 2)}>
              {L('Δείξε την απάντηση', 'Play the reply')} · {current.steps[1].label}
            </button>}
            <button type="button" onClick={() => select(branch, 0)}>{L('Αρχική θέση', 'Initial position')}</button>
          </div>
          {toby && <div className="muted small" role="status">
            {prediction
              ? `Toby · ${prediction.source} · ${prediction.whiteRating} / ${prediction.blackRating} · ${prediction.timeControl === 'Classical' ? L('Κλασικό', 'Classical') : prediction.timeControl}`
              : tobyFailed ? L('Δεν υπάρχουν πιθανότητες από τον Toby.', 'Toby probabilities unavailable.')
                : L('Υπολογισμός πιθανοτήτων με τον Toby…', 'Calculating move probabilities with Toby…')}
          </div>}
          <div className="zc-lines">
            {result.lines.map((line, index) => (
              <div key={line.san} className="zc-line" data-active={index === branch}>
                <button type="button" className="zc-branch" aria-pressed={index === branch} onClick={() => select(index, 1)}>
                  <strong>{label(line.san)}</strong>
                  <span>Stockfish {line.evaluation}</span>
                  {toby && <span title={L('Πιθανότητα να παιχτεί η κίνηση', 'Probability of this move being played')}>
                    Toby {tobyPercent(prediction?.moves[start.position().moveToUci(line.steps[0].move)])}
                  </span>}
                </button>
                <div className="zc-steps">
                  {line.steps.map((move, i) => <button key={i} type="button"
                    aria-pressed={index === branch && step === i + 1 && (!preview || i === 0)}
                    onClick={() => select(index, i + 1)}>{move.label}</button>)}
                </div>
                <CheckVariation key={line.steps.map(move => move.fen).join(' ')} node={start}
                  line={line.steps.map((move, i) => Position.fromFen(i ? line.steps[i - 1].fen : start.fen).san(move.move))}
                  jump={step => select(index, step)} />
              </div>
            ))}
          </div>
          <div className="zc-row">
            <select aria-label={L('Ερώτηση', 'Question')} value={question} onChange={event => {
              const next = event.target.value as Question;
              if (next !== 'plan') clearReply();
              setQuestion(next);
              if (next === 'plan' && result.plan) select(result.plan.preferred, 1);
              if (next === 'why' || next === 'motif' || next === 'hint' || next === 'missed') select(0, next === 'missed' ? Math.min(2, result.lines[0].steps.length) : 1);
            }}>
              <option value="compare">{L('Σύγκριση κινήσεων', 'Compare moves')}</option>
              {result.plan && <option value="plan">{L('Γιατί είναι καλύτερο αυτό το σχέδιο;', 'Why is this plan better?')}</option>}
              {result.judgement && <option value="judge">{L('Ήταν καλή αυτή η κίνηση;', 'Was this a good move?')}</option>}
              {result.explanations && <>
                <option value="why">{L('Γιατί αυτή η κίνηση;', 'Why this move?')}</option>
                {result.explanations.missed && <option value="missed">{L('Τι μου διέφυγε;', 'What did I miss?')}</option>}
                <option value="motif">{L('Εξήγηση μοτίβου', 'Explain the motif')}</option>
                <option value="hint">{L('Τι να προσέξω την επόμενη φορά;', 'What should I look for next time?')}</option>
              </>}
              <option value="changes">{L('Τι αλλάζει με αυτή την κίνηση;', 'What changes after this move?')}</option>
            </select>
            {question !== 'changes' && question !== 'plan' && <AnswerPicker level={level} onChange={setLevel} />}
          </div>
          <div className="zc-answer" aria-live="polite">{question === 'changes' ? result.changes.join('\n') : levelText}</div>
          {parallel && variation && current && <section className="zc-parallel" aria-label="Fortsetzungen">
            <div className="zc-row">
              <button type="button" aria-pressed={original} onClick={() => switchLine(true)}>Stockfish · {current.evaluation}</button>
              <button type="button" aria-pressed={!original} onClick={() => switchLine(false)}>Toby · {tobyPercent(variation.reply.probability)} · Stockfish {tobyEvaluation(variation.reply.score)}</button>
            </div>
            {current.steps.slice(0, variation.steps.length).map((move, index) => (
              <div className="zc-row" key={index}>
                {[move, variation.steps[index]].map((item, column) => <button key={column} type="button"
                  aria-pressed={step === index + 1 && original === (column === 0)}
                  onClick={() => { setOriginal(column === 0); setStep(index + 1); showBoard(); }}>
                  {item.label}
                </button>)}
              </div>
            ))}
          </section>}
          {variation && !parallel && <div className="zc-plan-continuation">
            <strong>Toby · {variation.steps[1].label} · {tobyPercent(variation.reply.probability)} · Stockfish {tobyEvaluation(variation.reply.score)}</strong>
            <div className="zc-steps">
              {variation.steps.map((move, index) => <button key={index} type="button" aria-pressed={!!preview && step === index + 1}
                onClick={() => { setOriginal(false); setStep(index + 1); setReferences(false); showBoard(); }}>
                {move.label}
              </button>)}
            </div>
          </div>}
          {planRequest && <div hidden={question !== 'plan'}>
            <PlanReplies key={replies.data?.saveId + ':' + picked.map(item => item.branch + '/' + item.uci).join(',')}
              request={planRequest} model={replies} selected={preview ? selected : undefined}
              picked={picked} onPick={setPicked} onPlay={playReply}
              onRating={rating => { clearReply(); setPicked([]); replies.setRating(rating); }} />
          </div>}
          {question === 'compare' && <CheckAnswer report={result.quality.summary[level]} level={level} />}
          {question === 'judge' && result.quality.judgement && <CheckAnswer report={result.quality.judgement[level]} level={level} />}
          <details>
            <summary>{L('Έλεγχος θέσης', 'Board evidence')}</summary>
            <div>{result.archived ? L('Αρχείο αναλύσεων', 'Analysis archive') : 'Stockfish'} · {moveLabel(node)}</div>
            <div className="zc-fen">{result.initial}</div>
            {step > 0 && <><div>{steps[step - 1].label}</div><div className="zc-fen">{currentFen}</div></>}
          </details>
        </>
      )}
    </>
  );
}
