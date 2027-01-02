import { assistantError } from './assistantText.ts';
import { useEffect, useRef, useState, type PointerEvent } from 'react';
import { BLACK_BIT, BISHOP, KING, KNIGHT, PAWN, QUEEN, ROOK, parseSquare, squareName, to64, to88 } from '../../core/chess.ts';
import { MEMORY_SECONDS, memoryFen, memorySquare } from '../../core/assistant/memory.ts';
import type { MemoryCard, MemoryResult, TrainingEntry } from '../../core/assistant/types.ts';
import { TOBY_ID } from '../../core/toby.ts';
import { api } from '../api.ts';
import { Board, pieceUrl } from '../components/Board.tsx';
import { clientPointToSquare } from '../components/boardCoords.ts';
import { L } from '../i18n.ts';
import { useApp, type Tab } from '../store.ts';
import { cardId, moveText } from './personalText.ts';
import { TobyProfile, type TobyExercise } from './TobyProfile.tsx';
import { tobyPercent } from './TobyReplies.tsx';
import './memory.css';

type MemoryTab = Extract<Tab, { kind: 'memory' }>;
type Round = { id: string; cards: MemoryCard[]; toby?: TobyExercise[] };
type RankedMemory = { cards: MemoryCard[]; entries: TrainingEntry[] };
type Check = { result: MemoryResult; attempts: number; successes: number; difficult: boolean };
type Phase = 'ready' | 'observe' | 'rebuild' | 'result';
const sideName = (side: MemoryCard['side']) => side === 'white' ? L('Λευκά', 'White') : L('Μαύρα', 'Black');
const pieceNames = () => ['', L('Πιόνι', 'Pawn'), L('Ίππος', 'Knight'), L('Αξιωματικός', 'Bishop'),
  L('Πύργος', 'Rook'), L('Βασίλισσα', 'Queen'), L('Βασιλιάς', 'King')];
const pieceLabel = (piece: number) => piece ? sideName(piece & BLACK_BIT ? 'black' : 'white') + ' · ' +
  pieceNames()[piece & 7] : L('Κενό', 'Empty');
const fieldName = (index: number) => squareName(to88(index));
const empty = () => Array<number>(64).fill(0);

function MemoryBoard({ fen, side, edit, pieces, errors, original }: {
  fen: string; side: 'white' | 'black'; edit?: (from: number, to: number) => void; pieces?: number[];
  errors?: MemoryResult; original?: boolean;
}) {
  const settings = useApp(state => state.settings);
  const surface = useRef<HTMLDivElement>(null);
  const start = useRef<number | null>(null);
  const flipped = side === 'black';
  const fields = (values: string[], color: string) => values.map(name => ({
    from: parseSquare(name), to: parseSquare(name), color,
  }));
  const shapes = errors ? [
    ...fields(errors.wrong, 'O'),
    ...(original ? fields(errors.missing, 'B') : fields(errors.extra, 'R')),
  ] : [];
  const release = (event: PointerEvent<HTMLButtonElement>) => {
    const from = start.current;
    start.current = null;
    if (from === null || !edit || !surface.current) return;
    const to = clientPointToSquare(event.clientX, event.clientY, surface.current.getBoundingClientRect(), flipped).sq;
    if (to >= 0) edit(from, to64(to));
  };
  return (
    <div className="mem-board" data-fen={fen}>
      <Board fen={fen} orientation={side} movable="none" frame={false} shapes={shapes}
        theme={settings?.boardTheme} pieceSet={settings?.pieceSet} coordinates={settings?.showCoordinates ?? true} />
      {edit && pieces && <div ref={surface} className="mem-grid" aria-label={L('Ανακατασκευή θέσης', 'Rebuild position')}>
        {Array.from({ length: 64 }, (_, offset) => {
          const index = memorySquare(offset, flipped);
          return <button type="button" key={index} data-field={fieldName(index)}
            aria-label={fieldName(index) + ' · ' + pieceLabel(pieces[index])}
            onPointerDown={event => {
              if (event.button !== 0) return;
              start.current = index;
              event.currentTarget.setPointerCapture(event.pointerId);
            }}
            onPointerCancel={() => { start.current = null; }}
            onPointerUp={release}
            onClick={event => { if (!event.detail) edit(index, index); }} />;
        })}
      </div>}
    </div>
  );
}

function Palette({ selected, choose }: { selected: number; choose: (piece: number) => void }) {
  const set = useApp(state => state.settings?.pieceSet ?? 'cburnett');
  return <div className="mem-palette">
    {([0, BLACK_BIT]).map(color => (
      <div key={color} className="mem-pieces">
        {[KING, QUEEN, ROOK, BISHOP, KNIGHT, PAWN].map(type => {
          const p = type | color;
          return <button type="button" key={p} aria-pressed={selected === p} aria-label={pieceLabel(p)}
            title={pieceLabel(p)} data-piece={p} onClick={() => choose(p)}>
            <img src={pieceUrl(set, p)} alt="" draggable={false} />
          </button>;
        })}
      </div>
    ))}
    <button type="button" aria-pressed={!selected} onClick={() => choose(0)}>{L('Γόμα', 'Eraser')}</button>
  </div>;
}

function ResultPanel({ result }: { result: Check }) {
  const { correct, total, missing, wrong, extra } = result.result;
  return <div className="mem-result">
    <strong>{correct}/{total} · {L('Σωστά τοποθετημένα κομμάτια', 'Correctly placed pieces')}</strong>
    <div className="mem-missing">{L('Λείπουν', 'Missing')} · {missing.length} {missing.join(', ')}</div>
    <div className="mem-wrong">{L('Λάθος τοποθέτηση', 'Misplaced')} · {wrong.length} {wrong.join(', ')}</div>
    <div className="mem-extra">{L('Επιπλέον', 'Extra')} · {extra.length} {extra.join(', ')}</div>
    <span>{L('Σωστές επαναλήψεις', 'Successful rounds')} · {result.successes}/2</span>
    {result.difficult && <strong>{L('Για επανάληψη', 'For review')}</strong>}
  </div>;
}

function MemoryTask({ card, toby, roundId, active, onResult, next, exit, replay, index, total }: {
  card: MemoryCard; roundId: string; active: boolean; onResult: (result: Check) => void;
  toby?: TobyExercise;
  replay?: () => void;
  next: () => void; exit: () => void; index: number; total: number;
}) {
  const [phase, setPhase] = useState<Phase>('ready');
  const [remaining, setRemaining] = useState(MEMORY_SECONDS);
  const [pieces, setPieces] = useState(empty);
  const [undo, setUndo] = useState<number[][]>([]);
  const [selected, setSelected] = useState(PAWN);
  const [result, setResult] = useState<Check>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const deadline = useRef(0);
  const request = useRef<AbortController | null>(null);
  useEffect(() => () => request.current?.abort(), []);
  useEffect(() => {
    if (phase !== 'observe') return;
    const tick = () => {
      const left = Math.max(0, Math.ceil((deadline.current - Date.now()) / 1000));
      setRemaining(left);
      // Opening Settings can hide the tab. Only the original deadline ends the observation.
      if (!left) setPhase('rebuild');
    };
    tick();
    const timer = window.setInterval(tick, 100);
    document.addEventListener('visibilitychange', tick);
    window.addEventListener('focus', tick);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', tick);
      window.removeEventListener('focus', tick);
    };
  }, [phase]);

  const observe = () => {
    setPieces(empty());
    setUndo([]);
    setResult(undefined);
    setError('');
    setSelected(PAWN);
    setRemaining(MEMORY_SECONDS);
    deadline.current = Date.now() + 1000 * MEMORY_SECONDS;
    setPhase('observe');
  };
  const change = (newPieces: number[]) => {
    setUndo(items => [...items, pieces]);
    setPieces(newPieces);
  };
  const edit = (from: number, to: number) => {
    if (phase !== 'rebuild' || busy) return;
    const copy = pieces.slice();
    if (from === to) copy[to] = pieces[to] === selected ? 0 : selected;
    else if (pieces[from]) {
      copy[to] = pieces[from];
      copy[from] = 0;
    }
    if (copy.some((piece, i) => piece !== pieces[i])) change(copy);
  };
  const check = async () => {
    if (request.current || phase !== 'rebuild') return;
    const controller = new AbortController();
    request.current = controller;
    setBusy(true);
    setError('');
    try {
      const feedback = await api.post<Check>('/api/assistant/memory/check', {
        roundId, id: card.id, pieces,
      }, { signal: controller.signal });
      if (controller.signal.aborted) return;
      setResult(feedback);
      setPhase('result');
      onResult(feedback);
    } catch (error) {
      if (!controller.signal.aborted) setError(assistantError(error));
    } finally {
      if (!controller.signal.aborted) setBusy(false);
      request.current = null;
    }
  };

  return <div className="pt-window mem-task">
    <div className="mem-stage">
      {phase === 'ready' && <div className="mem-ready">
        <h2>{L('Απομνημονεύστε τη θέση', 'Remember the position')}</h2>
        <p>{L('Δείτε τη θέση για 15 δευτερόλεπτα και μετά τοποθετήστε τα κομμάτια σε άδεια σκακιέρα.',
          'Study the position for 15 seconds, then place the pieces on an empty board.')}</p>
        <button type="button" className="primary mem-start" onClick={observe}>{L('Προβολή για 15 δευτερόλεπτα', 'View for 15 seconds')}</button>
      </div>}
      {phase === 'observe' && active && <MemoryBoard fen={card.fen} side={card.side} />}
      {phase === 'rebuild' && <MemoryBoard fen={memoryFen(pieces)} side={card.side} pieces={pieces} edit={edit} />}
      {phase === 'result' && result && <div className="mem-comparison">
        <div><strong>{L('Αρχική θέση', 'Original')}</strong>
          <MemoryBoard fen={card.fen} side={card.side} errors={result.result} original /></div>
        <div><strong>{L('Η ανακατασκευή σας', 'Your reconstruction')}</strong>
          <MemoryBoard fen={memoryFen(pieces)} side={card.side} errors={result.result} /></div>
      </div>}
    </div>
    <div className="pt-controls">
      <div className="pt-row">
        <strong>{L('Θέση', 'Position')} {index + 1}/{total}</strong>
        <button type="button" onClick={exit} disabled={busy}>{L('Τέλος προπόνησης', 'End training')}</button>
      </div>
      <div>{sideName(card.side)} · {L('Σειρά για κίνηση', 'To move')}</div>
      {toby && <div>Toby · {toby.rating} Elo · {toby.entry.chance
        ? L('Χαμένη ευκαιρία', 'Missed chance') : L('Λάθος', 'Mistake')}</div>}
      {phase === 'observe' && <div className="mem-countdown" role="timer">{remaining} s</div>}
      {phase === 'rebuild' && <>
        <strong>{L('Ανακατασκευή θέσης', 'Rebuild position')}</strong>
        <Palette selected={selected} choose={setSelected} />
        <p>{L('Πατήστε σε τετράγωνο για να τοποθετήσετε ένα κομμάτι. Σύρετε ένα κομμάτι για να το μετακινήσετε.',
          'Click to place a piece. Drag a piece to move it.')}</p>
        <div className="pt-row">
          <button type="button" disabled={!undo.length || busy} onClick={() => {
            setPieces(undo[undo.length - 1]);
            setUndo(undo.slice(0, -1));
          }}>{L('Αναίρεση', 'Undo')}</button>
          <button type="button" disabled={!pieces.some(Boolean) || busy} onClick={() => change(empty())}>
            {L('Εκκαθάριση σκακιέρας', 'Clear board')}
          </button>
        </div>
        <span>{pieces.filter(Boolean).length} · {L('Κομμάτια', 'Pieces')}</span>
        <button type="button" className="primary mem-check" disabled={busy} onClick={() => void check()}>
          {L('Έλεγχος θέσης', 'Check position')}
        </button>
      </>}
      {error && <span role="alert">{error}</span>}
      {phase === 'result' && result && <>
        <ResultPanel result={result} />
        {toby ? <p>{toby.entry.title} · {moveText(toby.entry.label)} · {tobyPercent(toby.probability)}</p>
          : <p>{card.title} · {moveText(card.label)}</p>}
        <button type="button" onClick={observe}>{L('Δείτε ξανά', 'View again')}</button>
        {replay && index + 1 === total && <button type="button" onClick={replay}>
          {L('Επανάληψη της επιλογής', 'Repeat selection')}
        </button>}
        <button type="button" className="primary mem-next" onClick={next}>
          {index + 1 < total ? L('Επόμενη θέση', 'Next position') : L('Ολοκλήρωση γύρου', 'Finish round')}
        </button>
      </>}
    </div>
  </div>;
}

export function MemoryWindow({ tab, active }: { tab: MemoryTab; active: boolean }) {
  const hasToby = useApp(state => state.settings?.engines.some(e => e.id === TOBY_ID));
  const [cards, setCards] = useState<MemoryCard[]>([]);
  const [entries, setEntries] = useState<TrainingEntry[]>([]);
  const [source, setSource] = useState(tab.toby ? 'toby' : '');
  const [game, setGame] = useState('');
  const [kind, setKind] = useState(tab.toby ? (tab.toby[0]?.entry.chance ? 'chances' : 'errors') : '');
  const [side, setSide] = useState('');
  const [difficult, setDifficult] = useState(Boolean(tab.difficult));
  const [round, setRound] = useState<Round>();
  const [index, setIndex] = useState(0);
  const [initial, setInitial] = useState(tab.toby ?? tab.fen);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const ranked = source === 'toby';
  const start = async (ids: string[], toby?: TobyExercise[]) => {
    if (!ids.length || busy) return;
    setBusy(true);
    setError('');
    try {
      const data = await api.post<Round>('/api/assistant/memory/round', { ids });
      setIndex(0);
      setRound({ ...data, toby });
    } catch (error) {
      setError(assistantError(error));
    } finally {
      setBusy(false);
    }
  };
  const repeat = (items: TobyExercise[]) => start(items.map(item => cardId(item.entry.fen)), items);
  const replay = round?.toby;
  useEffect(() => {
    if (round || !active) return;
    if (Array.isArray(initial)) {
      setInitial(undefined);
      void repeat(initial);
      return;
    }
    const controller = new AbortController();
    const options = { signal: controller.signal };
    const load = ranked ? api.get<RankedMemory>('/api/assistant/memory?ranked=1', options)
      : api.get<MemoryCard[]>('/api/assistant/memory', options).then(cards => ({ cards, entries: [] }));
    load.then(data => {
      if (controller.signal.aborted) return;
      setCards(data.cards);
      setEntries(data.entries);
      if (initial) {
        setInitial(undefined);
        const card = data.cards.find(c => c.id === cardId(initial));
        if (card) void start([card.id]);
      }
    }, err => { if (!controller.signal.aborted) setError(assistantError(err)); });
    return () => controller.abort();
  }, [active, round, ranked]);

  const selected = cards.filter(c => (!source || c.source === source) && (!side || c.side === side) && (!difficult || c.difficult));
  const progress = new Map(cards.map(c => [c.id, c]));
  const games = new Map(entries.map(e => [e.gameId, e.title]));
  const findings = entries.filter(e => {
    const card = progress.get(cardId(e.fen));
    return card && (!game || e.gameId === game) && (!side || card.side === side) && (!difficult || card.difficult) &&
      (kind === 'chances' ? e.chance : kind === 'errors' ? e.error : e.error || e.chance);
  });
  return <>
    {round && <MemoryTask key={round.id + index} card={round.cards[index]} toby={round.toby?.[index]} roundId={round.id} active={active}
      replay={replay && !busy ? () => repeat(replay) : undefined}
      index={index} total={round.cards.length} onResult={data => setCards(old => old.map(c =>
        c.id !== round.cards[index].id ? c : { ...c, attempts: data.attempts, successes: data.successes, difficult: data.difficult }))}
      exit={() => setRound(undefined)} next={() => index + 1 < round.cards.length ? setIndex(index + 1) : setRound(undefined)} />}
    <div className="mem-library" hidden={!!round}>
      <h2>{L('Προπόνηση μνήμης', 'Memory training')}</h2>
      <div className="mem-filters">
        <select value={source} onChange={event => setSource(event.target.value)} aria-label={L('Πηγή', 'Source')}>
          <option value="">{L('Όλες οι πηγές', 'All sources')}</option>
          {(hasToby || ranked) && <option value="toby">Toby · {L('Λάθη και χαμένες ευκαιρίες', 'Mistakes and missed chances')}</option>}
          <option value="opening">{L('Προπόνηση ανοιγμάτων', 'Opening training')}</option>
          <option value="profile">{L('Προσωπικό προφίλ', 'Personal profile')}</option>
          <option value="collection">{L('Συλλογή προπόνησης', 'Training collection')}</option>
        </select>
        {ranked && <>
          <select value={kind} aria-label={L('Τύπος', 'Type')} onChange={event => setKind(event.target.value)}>
            <option value="">{L('Λάθη και χαμένες ευκαιρίες', 'Mistakes and missed chances')}</option>
            <option value="errors">{L('Λάθη', 'Mistakes')}</option>
            <option value="chances">{L('Χαμένες ευκαιρίες', 'Missed chances')}</option>
          </select>
          <select value={game} aria-label={L('Παρτίδα', 'Game')} onChange={event => setGame(event.target.value)}>
            <option value="">{L('Όλες οι παρτίδες', 'All games')}</option>
            {[...games].map(([id, title]) => <option value={id} key={id}>{title}</option>)}
          </select>
        </>}
        <select value={side} onChange={event => setSide(event.target.value)} aria-label={L('Χρώμα', 'Color')}>
          <option value="">{L('Και τα δύο χρώματα', 'Both colors')}</option>
          <option value="white">{sideName('white')}</option><option value="black">{sideName('black')}</option>
        </select>
        <label><input type="checkbox" checked={difficult} onChange={event => setDifficult(event.target.checked)} />
          {L('Μόνο δύσκολες θέσεις', 'Only difficult positions')}</label>
      </div>
      {error && <span role="alert">{error}</span>}
      {ranked ? <>
        {hasToby && <TobyProfile active={active && !round} entries={findings} busy={busy} progress={progress} repeat={repeat}
          initialRating={tab.toby?.[0]?.requestedRating} />}
        {!findings.length && <p>{L('Δεν υπάρχουν τεκμηριωμένα ευρήματα για αυτή την επιλογή.', 'No verified findings for this selection.')}</p>}
      </> : <>
        <div className="mem-actions">
          <button type="button" className="primary mem-round" disabled={!selected.length || busy} onClick={() => void start(selected.map(c => c.id))}>
            {L('Έναρξη γύρου', 'Start round')} · {selected.length}
          </button>
          <button type="button" disabled={busy || !cards.some(c => c.difficult)}
            onClick={() => { setDifficult(true); setSource(''); setSide(''); void start(cards.filter(c => c.difficult).map(c => c.id)); }}>
            {L('Επανάληψη δύσκολων θέσεων', 'Review difficult positions')} · {cards.filter(c => c.difficult).length}
          </button>
          {hasToby && <button type="button" disabled={busy} onClick={() => setSource('toby')}>
            Toby · {L('Λάθη και χαμένες ευκαιρίες', 'Mistakes and missed chances')}
          </button>}
        </div>
        <div className="mem-cards">
          {selected.map(card => <button key={card.id} type="button" disabled={busy} className="mem-card" onClick={() => void start([card.id])}>
            <strong>{card.title} · {moveText(card.label)}</strong>
            <span>{sideName(card.side)} · {L('Προσπάθειες', 'Attempts')} {card.attempts} · {card.successes}/2</span>
            {card.difficult && <span>{L('Για επανάληψη', 'For review')}</span>}
          </button>)}
        </div>
      </>}
    </div>
  </>;
}
