import { assistantError } from './assistantText.ts';
import { useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { moveFrom, moveTo, movePromo } from '../../core/chess.ts';
import { Game, type GameNode } from '../../core/game.ts';
import { comparisonNode } from '../../core/assistant/boardNavigation.ts';
import type { StudyCommand } from '../../core/assistant/voiceChess.ts';
import type { ComparisonSource, StudyResult, StudyRow, StudyTask } from '../../core/assistant/types.ts';
import { api, onServerEvent } from '../api.ts';
import { Board } from '../components/Board.tsx';
import { useOpeningAnalysis, useOpeningReference } from '../components/OpeningAnalysis.tsx';
import { tobyPercent } from './TobyReplies.tsx';
import { openPersonalBook } from './personalBook.ts';
import { L, language } from '../i18n.ts';
import { newTabId, useApp } from '../store.ts';
import { StudyOverview } from './StudyOverview.tsx';
import { CheckVariation } from './VariationCheck.tsx';
import { Guided } from './Guided.tsx';
import { TobyMoments } from './TobyMoments.tsx';
import { moveLabel, notation } from './moveLabel.ts';
import { ReferencePanel } from './ReferencePanel.tsx';
import { openAnalysisQueue } from './analysisQueue.ts';
import { useAssistantStore } from './store.ts';
import type { AssistantChatMessage, TrainingCard } from '../../core/assistant/types.ts';

type Branch = { name: string; moves: string[] };
type BookMove = { uci: string; san: string; pct: number; weight: number };
type View = 'overview' | 'tree' | 'book' | 'analysis' | 'references' | 'dialog' | 'plans';

function path(node: GameNode) {
  const moves = [];
  for (let n = node; n.parent; n = n.parent) moves.push(n.san);
  return moves.reverse();
}

function replay(game: Game, moves: string[]) {
  let node = game.root;
  for (const san of moves) {
    const pos = node.position();
    const move = pos.parseSan(san);
    if (!move || !pos.legalMoves().includes(move) || pos.san(move) !== san)
      throw Error(L('Μη έγκυρη συνέχεια.', 'Invalid line.'));
    node = game.addMove(node, move, pos);
  }
  return node;
}

function savedBranches(key: string) {
  try {
    const data = JSON.parse(localStorage.getItem(key) ?? '[]');
    return Array.isArray(data) ? data.filter(branch => typeof branch.name === 'string' &&
      Array.isArray(branch.moves) && branch.moves.every((m: unknown) => typeof m === 'string')) as Branch[] : [];
  } catch { return []; }
}

function OpeningBook({ node, play }: { node: GameNode; play: (san: string) => void }) {
  const [book, setBook] = useState('builtin');
  const [result, setResult] = useState<{ fen: string; moves: BookMove[] }>();
  const moves = result?.fen === node.fen ? result.moves : undefined;
  const analysis = useOpeningAnalysis(node.fen, moves?.map(move => move.uci) ?? []);
  const library = useApp(state => state.library);
  const [referenceId, setReferenceId] = useState('');
  const sources = library.filter(db => db.games && !db.busy).sort((a, b) => b.games - a.games);
  const reference = sources.find(db => db.id === referenceId) ?? sources[0];
  const tree = useOpeningReference(analysis.show ? reference?.id ?? '' : '', node.fen);
  const [error, setError] = useState('');
  const configured = useApp(state => state.settings?.bookPath);
  useEffect(() => {
    const controller = new AbortController();
    setResult(undefined);
    setError('');
    const query = new URLSearchParams({ book, fen: node.fen });
    api.get<{ moves: BookMove[] }>('/api/mcp-board/book?' + query, { signal: controller.signal }).then(
      result => { if (!controller.signal.aborted) setResult({ fen: node.fen, moves: result.moves }); },
      err => { if (!controller.signal.aborted) setError(assistantError(err)); });
    return () => controller.abort();
  }, [node, book]);
  return <>
    <select value={book} onChange={event => setBook(event.target.value)} aria-label={L('Βιβλίο ανοιγμάτων', 'Opening book')}>
      <option value="builtin">{L('Ενσωματωμένο βιβλίο', 'Built-in book')}</option>
      {configured && <option value="ruru-default-book">{configured.split('/').at(-1)}</option>}
    </select>
    <button type="button" onClick={() => openPersonalBook(node.fen)}>
      {L('Προσωπικό βιβλίο ανοιγμάτων', 'Personal opening book')}
    </button>
    {error && <span role="alert">{error}</span>}
    {moves?.length === 0 && <span>{L('Δεν υπάρχουν κινήσεις στο βιβλίο.', 'No book moves.')}</span>}
    {analysis.controls}
    {analysis.show && reference && <label className="opening-path">
      {L('Βάση αναφοράς', 'Reference database')}
      <select value={reference.id} onChange={event => setReferenceId(event.target.value)}>
        {sources.map(db => <option key={db.id} value={db.id}>{db.name}</option>)}
      </select>
      {tree.unavailable && <small>{L('Δεν υπάρχει ευρετήριο θέσεων.', 'No position index.')}</small>}
    </label>}
    {!!moves?.length && <div className="opening-table">
      <table className="data-table compact">
        <thead><tr>
          <th>{L('Κίνηση', 'Move')}</th>
          <th className="num">{L('Βάρος', 'Weight')}</th>
          <th className="num">{L('Βιβλίο', 'Book')} %</th>
          {analysis.show && reference && <th className="num">{L('Βάση', 'Database')} %</th>}
          {analysis.headers}
        </tr></thead>
        <tbody>{moves.map(move => <tr key={move.uci}>
          <td><button className="link-btn" type="button" onClick={() => play(move.san)}>{notation(move.san)}</button></td>
          <td className="num">{move.weight}</td>
          <td className="num">{tobyPercent(move.pct)}</td>
          {analysis.show && reference && <td className="num">{tree.loading ? '…' : tree.frequency(move.uci)}</td>}
          {analysis.cells(move.uci)}
        </tr>)}</tbody>
      </table>
    </div>}
  </>;
}

function Inspect({ game, node, play }: { game: Game; node: GameNode; play: (moves: string[]) => void }) {
  const [task, setTask] = useState<StudyTask>('candidates');
  const [checked, setResult] = useState<StudyResult>();
  const result = checked?.translations?.[language()] ?? checked;
  const [error, setError] = useState('');
  const [request, setRequest] = useState<AbortController>();
  useEffect(() => () => request?.abort(), [request]);
  const run = async () => {
    const controller = new AbortController();
    const requestId = crypto.randomUUID();
    const off = onServerEvent('assistantCandidates', (event: { id: string; result: StudyResult }) => {
      if (!controller.signal.aborted && event.id === requestId && event.result.fen === node.fen)
        setResult(event.result);
    });
    setRequest(controller);
    setError('');
    setResult(undefined);
    try {
      const answer = await api.post<StudyResult>('/api/assistant/inspect', {
        start: game.startFen, moves: path(node), fen: node.fen, task, requestId
      }, { signal: controller.signal });
      if (!controller.signal.aborted && answer.fen === node.fen) setResult(answer);
    } catch (error) {
      if (!controller.signal.aborted) setError(assistantError(error));
    } finally {
      off();
      if (!controller.signal.aborted) setRequest(undefined);
    }
  };
  const outcome = result?.outcome === 'win' ? L('Νίκη', 'Win') : result?.outcome === 'loss' ? L('Ήττα', 'Loss') : L('Ισοπαλία', 'Draw');
  return <>
    <div className="zc-row">
      <select disabled={!!request} aria-label={L('Έλεγχος θέσης', 'Position check')} value={task} onChange={event => {
        setTask(event.target.value as StudyTask);
        setError('');
        setResult(undefined);
      }}>
        <option value="candidates">{L('Υποψήφιες κινήσεις', 'Candidate moves')}</option>
        <option value="deep">{L('Βαθύτερη ανάλυση', 'Deeper search')} · 10 s</option>
        <option value="sacrifice" disabled={!node.parent}>{L('Έλεγχος θυσίας', 'Check sacrifice')}</option>
        <option value="syzygy" disabled={node.position().board.filter(Boolean).length > 6}>Syzygy · ≤ 6</option>
      </select>
      <button type="button" className="primary" onClick={request ? () => { request.abort(); setRequest(undefined); } : run}>
        {request ? L('Ακύρωση', 'Cancel') : L('Έλεγχος', 'Run check')}
      </button>
    </div>
    {error && <span role="alert">{error}</span>}
    {result?.outcome && <div>Syzygy · {L('Πλευρά που παίζει', 'Side to move')} · {outcome}
      {result.detail && ' · ' + result.detail}</div>}
    {result?.lines.map((line, i) => <div key={i} className="zc-line">
      <strong>{task === 'sacrifice' && (i ? L('Αποδοχή', 'Acceptance') : L('Καλύτερη άμυνα', 'Best defence'))}
        {' · '}{line.evaluation} · Stockfish · {line.depth}</strong>
      {line.explanation && <p>{line.explanation}</p>}
      <div className="zc-steps">
        {line.moves.map((san, index) => <button key={index} type="button" onClick={() => play(line.moves.slice(0, index + 1))}>
          {notation(san)}
        </button>)}
      </div>
      {!request && <CheckVariation key={line.moves.join(' ')} node={node} line={line.moves}
        jump={index => play(line.moves.slice(0, index))} />}
    </div>)}
    {task === 'sacrifice' && result?.lines.length === 1 && <span>{L('Δεν υπάρχει άμεση αποδοχή.', 'No immediate acceptance.')}</span>}
  </>;
}

export function Study({ initialView, initialMode, game, source, pgn, stage, ply, setPly, showBoard, active, movePath, initialCommand }: {
  active: boolean; movePath?: string[]; initialCommand?: StudyCommand;
  initialView?: View; initialMode?: string; game: Game; source?: ComparisonSource; pgn: string; stage: HTMLDivElement; ply: number; setPly: (n: number) => void; showBoard: () => void;
}) {
  const settings = useApp(state => state.settings);
  const library = useApp(state => state.library);
  const [targetId, setTargetId] = useState('');
  const mainline = useMemo(() => [game.root, ...game.mainline()], [game]);
  const [node, setNode] = useState(() => comparisonNode(game, { ply, movePath }) ?? game.root);
  const [view, setView] = useState<View>(initialView ?? 'overview');
  const [openingCommand, setOpeningCommand] = useState(initialCommand);
  const [previewFen, setPreviewFen] = useState<string>();
  const [rows, setRows] = useState<StudyRow[]>([]);
  const row = mainline[node.ply] === node ? rows[node.ply - 1] : undefined;
  const explanation = row?.explanations?.[language()] ?? row?.explanation;
  const [error, setError] = useState('');
  const [flip, setFlip] = useState(false);
  const [key, setKey] = useState('');
  const [branches, setBranches] = useState<Branch[]>([]);
  const [name, setName] = useState('');
  const [editing, setEditing] = useState(false);
  const [selected, setSelected] = useState(-1);
  const [history, setHistory] = useState<GameNode[]>([]);
  const [saveBusy, setSaveBusy] = useState(false);
  const [savedPositions, setSavedPositions] = useState<string[]>([]);
  const [againstEngine, setAgainstEngine] = useState(false);
  const [reply, setReply] = useState<StudyResult>();
  const [pending, setPending] = useState<AbortController>();
  useEffect(() => () => pending?.abort(), [pending]);
  useEffect(() => {
    const controller = new AbortController();
    api.post<StudyRow[]>('/api/assistant/overview', { source, pgn }, { signal: controller.signal }).then(
      data => { if (!controller.signal.aborted) setRows(data); },
      err => { if (!controller.signal.aborted) setError(assistantError(err)); });
    crypto.subtle.digest('SHA-256', new TextEncoder().encode(pgn)).then(hash => {
      if (controller.signal.aborted) return;
      const key = 'ruru:branches:' + Array.from(new Uint8Array(hash), x => x.toString(16).padStart(2, '0')).join('');
      setKey(key);
      setBranches(savedBranches(key));
    }).catch(err => { if (!controller.signal.aborted) setError(assistantError(err)); });
    return () => controller.abort();
  }, [pgn, source]);
  const jump = (next: GameNode, trail: GameNode[] = []) => {
    setOpeningCommand(undefined);
    setPreviewFen(undefined);
    pending?.abort();
    setPending(undefined);
    setReply(undefined);
    setEditing(false);
    setName('');
    setNode(next);
    setHistory(trail);
    setError('');
    let origin = next;
    while (origin.parent && mainline[origin.ply] !== origin) origin = origin.parent;
    setPly(Math.max(1, origin.ply));
    showBoard();
  };
  const play = (moves: string[], respond = false) => {
    try {
      const next = replay(game, [...path(node), ...moves]);
      jump(next);
      if (view !== 'book') setView('tree');
      setSelected(-1);
      setName('');
      if (respond && againstEngine && next.position().status() === 'ongoing') {
        const controller = new AbortController();
        setPending(controller);
        void api.post<StudyResult>('/api/assistant/inspect', {
          start: game.startFen, moves: path(next), fen: next.fen, task: 'reply',
        }, { signal: controller.signal }).then(answer => {
          if (controller.signal.aborted) return;
          if (answer.fen !== next.fen) throw Error('The position has changed.');
          jump(replay(game, [...path(next), answer.lines[0].moves[0]]));
          setReply(answer);
        }).catch(error => {
          if (!controller.signal.aborted) setError(assistantError(error));
        }).finally(() => { if (!controller.signal.aborted) setPending(undefined); });
      }
    } catch (err) { setError(assistantError(err)); }
  };
  const forward = history.at(-1) ?? node.children[0];
  const sequence = path(node);
  const position = node.position();
  const remember = async () => {
    setSaveBusy(true);
    setError('');
    try {
      const cards = await api.post<TrainingCard[]>('/api/assistant/collection/position', {
        start: game.startFen, moves: sequence, fen: node.fen, pgn,
      });
      setSavedPositions(cards.map(card => card.id));
    } catch (error) { setError(assistantError(error)); }
    finally { setSaveBusy(false); }
  };
  const move = (from: number, to: number, promotion: number) => {
    const pos = node.position();
    const m = pos.legalMoves().find(m => moveFrom(m) === from && moveTo(m) === to && movePromo(m) === promotion);
    if (m) play([pos.san(m)], true);
  };
  const store = (items: Branch[]) => {
    try {
      localStorage.setItem(key, JSON.stringify(items));
      setBranches(items);
      setSelected(-1);
      setName('');
    } catch (error) { setError(assistantError(error)); }
  };
  const train = async (plies: number[]) => {
    if (saveBusy || !source) return;
    setSaveBusy(true);
    try {
      const round = await api.post<{ id: string; cards: TrainingCard[] }>('/api/assistant/lessons', { source, pgn, plies });
      useApp.getState().openTab({ id: newTabId('training'), kind: 'personalTraining', section: 'collection', round,
        title: L('Συλλογή προπόνησης', 'Training collection') }, true);
    } catch (error) { setError(assistantError(error)); }
    finally { setSaveBusy(false); }
  };
  const save = async () => {
    if (!source || !('analysisId' in source)) return;
    setSaveBusy(true);
    try {
      const reply = await api.post<AssistantChatMessage>('/api/assistant/analyses/' + source.analysisId + '/save', { targetId: targetId || undefined });
      const assistant = useAssistantStore.getState();
      assistant.pushMessage(reply);
      assistant.openDock();
    } catch (error) { setError(assistantError(error)); }
    finally { setSaveBusy(false); }
  };
  return <>
    {createPortal(<div className="zc-board">
      <div className="zc-caption">
        <strong>{game.headers.White} – {game.headers.Black}</strong>
        <span>{node.parent ? moveLabel(node) : L('Αρχική θέση', 'Initial position')} · {node.ply}/{mainline.length - 1}</span>
      </div>
      <div className="zc-diagram" data-fen={previewFen ?? node.fen}>
        <Board fen={previewFen ?? node.fen} orientation={flip ? 'black' : 'white'} lastMove={!previewFen && node.parent ? node.move : undefined}
          movable={view === 'tree' ? 'both' : 'none'} onMove={move} shapes={node.shapes}
          theme={settings?.boardTheme} pieceSet={settings?.pieceSet} coordinates={settings?.showCoordinates ?? true} />
      </div>
      <div className="zc-navigation">
        <button type="button" onClick={() => jump(game.root)}>{L('Αρχή', 'Start')}</button>
        <button type="button" disabled={!node.parent} onClick={() => jump(node.parent!, [...history, node])}>{L('Πίσω', 'Back')}</button>
        <button type="button" disabled={!forward} onClick={() => jump(forward, history.slice(0, -1))}>{L('Επόμενο', 'Next')}</button>
        <button type="button" onClick={() => jump(mainline.at(-1)!)}>{L('Τέλος', 'End')}</button>
        <button type="button" onClick={() => setFlip(!flip)}>{L('Περιστροφή σκακιέρας', 'Flip board')}</button>
      </div>
    </div>, stage)}
    <div className="zc-row">
      {source && ('dbId' in source ? <button type="button" onClick={() => openAnalysisQueue([source])}>{L('Ανάλυση παρτίδας', 'Analyse game')}</button> :
        <button type="button" disabled={saveBusy} onClick={save}>{L('Αποθήκευση αντιγράφου', 'Save a copy')}</button>)}
      <button type="button" onClick={() => jump(mainline[ply])}>{L('Κύρια γραμμή', 'Main line')}</button>
    </div>
    {!previewFen && !position.chess960 && position.status() === 'ongoing' && <button type="button" disabled={saveBusy} onClick={remember}>
      {savedPositions.includes(node.fen.split(' ').slice(0, 4).join(' ')) ?
        L('Στη συλλογή', 'In collection') : L('Αποθήκευση θέσης για προπόνηση', 'Save position for training')}
    </button>}
    {source && 'analysisId' in source && <label>{L('Βάση προορισμού', 'Destination database')}
      <select value={targetId} onChange={event => setTargetId(event.target.value)}>
        <option value="">Annotated Games</option>
        {library.filter(db => db.kind === 'user' && !db.busy && db.name !== 'Annotated Games').map(db =>
          <option value={db.id} key={db.id}>{db.name}</option>)}
      </select>
    </label>}
    <button type="button" onClick={() => useApp.getState().openTab({
      id: newTabId('game'), kind: 'game', title: game.headers.White + ' – ' + game.headers.Black, pgn
    }, true)}>{L('Άνοιγμα σε σκακιέρα', 'Open on board')}</button>
    <select value={view} aria-label={L('Επιλογές παρτίδας', 'Game options')} onChange={event => {
      setOpeningCommand(undefined);
      pending?.abort();
      setPending(undefined);
      setReply(undefined);
      setPreviewFen(undefined);
      setView(event.target.value as View);
    }}>
      <option value="overview">{L('Επισκόπηση παρτίδας', 'Game overview')}</option>
      <option value="tree">{L('Δέντρο βαριάντων', 'Variation tree')}</option>
      <option value="book">{L('Βιβλίο ανοιγμάτων', 'Opening book')}</option>
      <option value="analysis">{L('Ανάλυση θέσης', 'Position analysis')}</option>
      <option value="plans">{L('Σχέδια και των δύο πλευρών', 'Plans for both sides')}</option>
      <option value="dialog">{L('Καθοδηγούμενη συζήτηση κίνησης', 'Guided move review')}</option>
      <option value="references">{L('Συγκριτικές παρτίδες για αυτή τη θέση', 'Comparison games for this position')}</option>
    </select>
    {error && <span role="alert">{error}</span>}
    {view !== 'dialog' && view !== 'plans' && explanation &&
      <div className="zc-answer study-explanation">{explanation}</div>}
    {view !== 'dialog' && view !== 'plans' && <TobyMoments analysis={row?.toby} ply={node.ply} />}
    {view !== 'dialog' && view !== 'plans' && node.comment && node.comment !== explanation && <details>
      <summary>{L('Αρχικό σχόλιο', 'Original comment')}</summary>
      <div className="zc-answer">{node.comment}</div>
    </details>}
    {view === 'dialog' && <select value={mainline[node.ply] === node ? node.ply : -1} onChange={event => jump(mainline[Number(event.target.value)])}>
      <option value={0}>{L('Επιλέξτε κίνηση', 'Select a move')}</option>
      {!node.isMainline() && <option value={-1}>{moveLabel(node)} · {L('Βαριάντα', 'Variation')}</option>}
      {mainline.slice(1).map(n => <option key={n.id} value={n.ply}>{moveLabel(n)}</option>)}
    </select>}
    {(view === 'plans' || (view === 'dialog' && !!node.parent)) &&
      <Guided key={view + node.id} node={node} mode={view} start={game.startFen} moves={sequence} pgn={pgn}
        active={active} initial={openingCommand}
        preview={fen => { setPreviewFen(fen); showBoard(); }} />}
    {view === 'overview' && <StudyOverview train={source && !saveBusy ? train : undefined} initialMode={initialMode} game={game} rows={rows} ply={node.ply} jump={n => jump(mainline[n])} />}
    {view === 'book' && <OpeningBook node={node} play={san => play([san])} />}
    {view === 'analysis' && <Inspect key={node.id} game={game} node={node} play={play} />}
    {view === 'references' && <ReferencePanel key={node.id} fen={node.fen} source={source} stage={stage} showBoard={showBoard} />}
    {view === 'tree' && <>
      <button type="button" aria-pressed={againstEngine} onClick={() => {
        pending?.abort();
        setPending(undefined);
        setReply(undefined);
        setAgainstEngine(!againstEngine);
      }}>{L('Παιχνίδι εναντίον Stockfish', 'Play against Stockfish')}</button>
      {pending && <span role="status">Stockfish…</span>}
      {reply && <div className="zc-answer">
        Stockfish · {notation(reply.lines[0].moves[0])} · {(reply.translations?.[language()] ?? reply).lines[0].evaluation}
        <p>{(reply.translations?.[language()] ?? reply).lines[0].explanation}</p>
      </div>}
      <details className="study-tree">
        <summary>{L('Βαριάντες στην παρτίδα', 'Game variations')}</summary>
        <div className="study-list">
          {game.allNodes().filter(n => n.parent && n.parent.children.indexOf(n) > 0).map(n =>
            <button type="button" key={n.id} style={{ paddingLeft: 8 + Math.min(n.variationDepth(), 8) * 10 }}
              onClick={() => jump(n)}>{n.parent?.parent && moveLabel(n.parent) + ' · '}{moveLabel(n)}</button>)}
        </div>
      </details>
      <div className="zc-steps">
        {sequence.map((san, index) => <button type="button" key={index} onClick={() => jump(replay(game, sequence.slice(0, index + 1)))}>
          {notation(san)}
        </button>)}
      </div>
      <select value="" aria-label={L('Συνέχεια', 'Continuation')} onChange={event => play([event.target.value], true)}>
        <option value="">{L('Παίξτε στη σκακιέρα ή επιλέξτε κίνηση', 'Play on the board or choose a move')}</option>
        {node.children.map(n => <option value={n.san} key={n.id}>{moveLabel(n)} · {L('Βαριάντα', 'Variation')}</option>)}
        {position.legalMoves().map(m => position.san(m)).filter(san => !node.children.some(n => n.san === san))
          .map(san => <option key={san} value={san}>{notation(san)}</option>)}
      </select>
      <div className="zc-row">
        <input value={name} onChange={e => setName(e.target.value)} maxLength={100} placeholder={L('Όνομα βαριάντας', 'Variation name')} />
        <button type="button" disabled={!key || !name.trim() || !node.parent} onClick={() => {
          const entry = { name: name.trim(), moves: editing ? branches[selected].moves : path(node) };
          store(editing ? branches.map((b, i) => i === selected ? entry : b) : [...branches, entry]);
          setEditing(false);
        }}>{editing ? L('Μετονομασία', 'Rename') : L('Αποθήκευση βαριάντας', 'Save variation')}</button>
      </div>
      {editing && <button type="button" onClick={() => { setEditing(false); setName(''); }}>{L('Ακύρωση', 'Cancel')}</button>}
      {branches.length > 0 && <select value={selected} aria-label={L('Αποθηκευμένες βαριάντες', 'Saved variations')} onChange={event => {
        const index = Number(event.target.value);
        setSelected(index);
        setEditing(false);
        setName('');
        if (index >= 0) {
          try { jump(replay(game, branches[index].moves)); } catch (error) { setError(assistantError(error)); }
        }
      }}>
        <option value={-1}>{L('Αποθηκευμένες βαριάντες', 'Saved variations')}</option>
        {branches.map((b, i) => <option key={i} value={i}>{b.name} · {b.moves.map(notation).join(' ')}</option>)}
      </select>}
      {selected >= 0 && !editing && <div className="zc-row">
        <button type="button" onClick={() => { setEditing(true); setName(branches[selected].name); }}>{L('Μετονομασία', 'Rename')}</button>
        <button type="button" onClick={() => {
          if (window.confirm(L('Να αφαιρεθεί η αποθηκευμένη βαριάντα;', 'Remove this saved variation?'))) {
            store(branches.filter((_, i) => i !== selected));
            setEditing(false);
          }
        }}>{L('Αφαίρεση', 'Remove')}</button>
      </div>}
    </>}
  </>;
}
