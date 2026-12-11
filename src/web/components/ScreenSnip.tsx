/**
 * Παγκόσμιο απόκομμα οθόνης (Electron desktop): κόβει οποιαδήποτε περιοχή από όλη την οθόνη
 * (browser, YouTube, Kindle, Chessable, PDF κ.λπ.) και την περνά στα υπάρχοντα endpoints:
 * - Διάγραμμα -> POST /api/book/page-diagrams (?single=1 με fallback πλήρους ανίχνευσης)
 * - Κινήσεις -> POST /api/book/snip-import (υποστηρίζει 1 έως 8 διαδοχικά αποκόμματα)
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { Crop, FileInput, Pencil, Plus, ScanSearch, Trash2 } from 'lucide-react';
import { Position, START_FEN } from '../../core/chess.ts';
import { api, onServerEvent } from '../api.ts';
import { L, language } from '../i18n.ts';
import { newTabId, reportError, useApp } from '../store.ts';
import { Board } from './Board.tsx';
import { setupProblem } from './GameDialogs.tsx';
import { Dialog } from './ui.tsx';

const MAX_SNIPS = 8;

interface CapturedSnip {
  png: string;
  width: number;
  height: number;
  dpi: number;
}

interface ScreenSnipReply {
  cancelled?: boolean;
  error?: string;
  png?: string;
  width?: number;
  height?: number;
  dpi?: number;
  snips?: CapturedSnip[];
}

interface DetectedDiagram {
  box: { x: number; y: number; w: number; h: number };
  fen: string;
  valid: boolean;
  source: 'net' | 'shapes';
}

interface SnipGame {
  title: string;
  white: string;
  black: string;
  moves: number;
  pgn: string;
  page?: number;
}

interface SnipProgress {
  status: 'upload' | 'reading' | 'ocr' | 'parsing';
  page: number;
  pages: number;
}

export interface BoardSnipTarget {
  boardFen: () => string;
  onPosition: (fen: string, edit: boolean) => void;
  onGame: (pgn: string) => boolean;
}

let cachedCaps: Promise<string[]> | null = null;
function fetchHostCaps(): Promise<string[]> {
  if (!cachedCaps) {
    cachedCaps = api
      .get<{ caps: string[] }>('/api/window/caps')
      .then((r) => (Array.isArray(r.caps) ? r.caps : []))
      .catch(() => []);
  }
  return cachedCaps;
}

/** True μόνο όταν η εφαρμογή τρέχει μέσα από Electron host που υποστηρίζει `screen-snip`. */
export function useCanScreenSnip(): boolean {
  const [can, setCan] = useState(false);
  useEffect(() => {
    let alive = true;
    void fetchHostCaps().then((caps) => {
      if (alive) setCan(caps.includes('screen-snip'));
    });
    return () => {
      alive = false;
    };
  }, []);
  return can;
}

let activeBoardTarget: BoardSnipTarget | null = null;

/** Καταχωρεί την ενεργή σκακιέρα ώστε το Screen Snip να μπορεί να φορτώσει απευθείας πάνω της ή να ξεκινήσει από τη θέση της. */
export function useRegisterBoardSnip(active: boolean, target: BoardSnipTarget): void {
  const ref = useRef(target);
  ref.current = target;
  useEffect(() => {
    if (!active) return;
    const proxy: BoardSnipTarget = {
      boardFen: () => ref.current.boardFen(),
      onPosition: (fen, edit) => ref.current.onPosition(fen, edit),
      onGame: (pgn) => ref.current.onGame(pgn),
    };
    activeBoardTarget = proxy;
    return () => {
      if (activeBoardTarget === proxy) activeBoardTarget = null;
    };
  }, [active]);
}

const SNIP_EVENT = 'ruru:screen-snip-trigger';

/** Ξεκινά τη διαδικασία παγκόσμιου αποκόμματος οθόνης από οποιοδήποτε κουμπί της εφαρμογής. */
export function triggerScreenSnip(): void {
  window.dispatchEvent(new CustomEvent(SNIP_EVENT));
}

function base64ToPngBlob(b64: string): Blob {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new Blob([bytes], { type: 'image/png' });
}

const withTurn = (fen: string, turn: 'w' | 'b') => fen.split(' ').map((p, i) => (i === 1 ? turn : p)).join(' ');

function snipErrorText(code: string): string {
  if (code === 'screen-permission') {
    return L(
      'Το macOS χρειάζεται άδεια καταγραφής οθόνης για το Ruru Chess (Ρυθμίσεις συστήματος -> Απόρρητο και ασφάλεια -> Καταγραφή οθόνης). Ενεργοποίησέ τη και ξαναάνοιξε την εφαρμογή.',
      'macOS needs Screen Recording permission for Ruru Chess (System Settings -> Privacy & Security -> Screen Recording). Enable it and reopen the app.',
    );
  }
  if (code === 'busy') {
    return L('Υπάρχει ήδη ένα απόκομμα οθόνης σε εξέλιξη.', 'A screen snip is already in progress.');
  }
  return L('Δεν ήταν δυνατή η λήψη αποκόμματος οθόνης.', 'Could not capture the screen.');
}

async function detectDiagrams(pngB64: string): Promise<DetectedDiagram[]> {
  const blob = base64ToPngBlob(pngB64);
  const run = async (single: boolean) => {
    const res = await fetch(`/api/book/page-diagrams${single ? '?single=1' : ''}`, {
      method: 'POST',
      headers: { 'Content-Type': 'image/png' },
      body: blob,
    });
    const data = (await res.json().catch(() => null)) as { diagrams?: DetectedDiagram[]; error?: string } | null;
    if (!res.ok || !data) throw new Error(data?.error ?? `HTTP ${res.status}`);
    return Array.isArray(data.diagrams) ? data.diagrams : [];
  };
  const first = await run(true);
  if (first.length > 0) return first;
  return await run(false);
}

/** Κουμπί εικονιδίου στην πάνω μπάρα (εμφανίζεται μόνο στο Electron με `screen-snip`). */
export function ScreenSnipTopButton() {
  const can = useCanScreenSnip();
  if (!can) return null;
  return (
    <button
      className="icon-btn"
      title={L('Απόκομμα από όλη την οθόνη (διάγραμμα ή κινήσεις)', 'Screen snip from anywhere (diagram or moves)')}
      aria-label={L('Απόκομμα οθόνης', 'Screen snip')}
      onClick={triggerScreenSnip}
    >
      <Crop size={17} />
    </button>
  );
}

/** Κουμπί γραμμής εργαλείων της σκακιέρας (δίπλα στο PDF). */
export function ScreenSnipBoardButton() {
  const can = useCanScreenSnip();
  if (!can) return null;
  return (
    <button
      className="bw-tb"
      title={L('Απόκομμα από όλη την οθόνη (διάγραμμα ή κινήσεις από browser, βίντεο, Kindle κ.λπ.)', 'Screen snip from anywhere on screen (diagram or moves from browser, video, Kindle, etc.)')}
      onClick={triggerScreenSnip}
    >
      <Crop size={16} />
      <span>{L('Οθόνη', 'Snip')}</span>
    </button>
  );
}

/** Κεντρικός υποδοχέας διαλόγου Screen Snip (ένας ανά παράθυρο, μέσα στο App). */
export function ScreenSnipHost() {
  const settings = useApp((s) => s.settings);
  const openTab = useApp((s) => s.openTab);
  const toast = useApp((s) => s.toast);

  const [snips, setSnips] = useState<CapturedSnip[]>([]);
  const [selectedIdx, setSelectedIdx] = useState(0);
  const [open, setOpen] = useState(false);
  const [capturing, setCapturing] = useState(false);

  const [diagBusy, setDiagBusy] = useState(false);
  const [diagrams, setDiagrams] = useState<DetectedDiagram[] | null>(null);
  const [diagIdx, setDiagIdx] = useState(0);
  const [turn, setTurn] = useState<'w' | 'b'>('w');

  const [movesBusy, setMovesBusy] = useState<SnipProgress | null>(null);
  const [movesOnly, setMovesOnly] = useState(false);
  const [startMode, setStartMode] = useState<'auto' | 'board' | 'start'>('auto');
  const [games, setGames] = useState<SnipGame[] | null>(null);
  const [note, setNote] = useState('');

  const snipJobId = useRef<string | null>(null);
  const snipsCountRef = useRef(0);
  snipsCountRef.current = snips.length;

  useEffect(() => {
    return onServerEvent('bookSnip', (e: { id: string; status: SnipProgress['status']; page: number; pages: number }) => {
      if (e.id === snipJobId.current) {
        setMovesBusy({ status: e.status, page: e.page, pages: e.pages });
      }
    });
  }, []);

  const cancelMoves = useCallback(() => {
    if (snipJobId.current) void api.post(`/api/book/snip-import/${snipJobId.current}/cancel`).catch(() => {});
  }, []);

  const closeDialog = useCallback(() => {
    cancelMoves();
    snipJobId.current = null;
    setOpen(false);
    setSnips([]);
    setSelectedIdx(0);
    setDiagrams(null);
    setDiagIdx(0);
    setGames(null);
    setNote('');
    setMovesBusy(null);
    setDiagBusy(false);
  }, [cancelMoves]);

  const captureOne = useCallback(
    async (append: boolean) => {
      if (capturing) return;
      cancelMoves();
      snipJobId.current = null;
      setMovesBusy(null);
      setCapturing(true);
      try {
        const body = append
          ? { lang: language(), waitFirst: true, existingCount: snipsCountRef.current, maxSnips: MAX_SNIPS }
          : { lang: language(), maxSnips: MAX_SNIPS };
        const res = await api.post<ScreenSnipReply>('/api/window/screen-snip', body);
        if (res.cancelled) return;
        if (res.error) {
          toast(snipErrorText(res.error), 'error');
          return;
        }
        const items: CapturedSnip[] =
          Array.isArray(res.snips) && res.snips.length > 0
            ? res.snips.map((s) => ({ png: s.png, width: s.width, height: s.height, dpi: s.dpi ?? 180 }))
            : res.png && res.width && res.height
              ? [{ png: res.png, width: res.width, height: res.height, dpi: res.dpi ?? 180 }]
              : [];
        if (!items.length) {
          toast(snipErrorText('capture-failed'), 'error');
          return;
        }
        setNote('');
        setDiagrams(null);
        setDiagIdx(0);
        setGames(null);
        setTurn('w');
        if (append) {
          const nextLen = Math.min(MAX_SNIPS, snipsCountRef.current + items.length);
          setSnips((prev) => [...prev, ...items].slice(0, MAX_SNIPS));
          setSelectedIdx(Math.max(0, nextLen - 1));
        } else {
          const next = items.slice(0, MAX_SNIPS);
          setSnips(next);
          setSelectedIdx(next.length - 1);
        }
        setOpen(true);
      } catch (e) {
        reportError(e);
      } finally {
        setCapturing(false);
      }
    },
    [capturing, toast, cancelMoves],
  );

  useEffect(() => {
    const onTrigger = () => void captureOne(false);
    window.addEventListener(SNIP_EVENT, onTrigger);
    return () => window.removeEventListener(SNIP_EVENT, onTrigger);
  }, [captureOne]);

  if (!open || !snips.length) return null;

  const activeSnip = snips[Math.min(selectedIdx, snips.length - 1)];
  const hasBoard = Boolean(activeBoardTarget);
  const currentBoardFen = activeBoardTarget?.boardFen() ?? '';
  const hasCustomBoardPos = Boolean(currentBoardFen && currentBoardFen.split(' ')[0] !== START_FEN.split(' ')[0]);
  const busy = diagBusy || movesBusy !== null || capturing;

  const runDiagram = async () => {
    if (busy || !activeSnip) return;
    setDiagBusy(true);
    setNote('');
    setGames(null);
    setDiagrams(null);
    setDiagIdx(0);
    setTurn('w');
    try {
      const found = await detectDiagrams(activeSnip.png);
      if (!found.length) {
        setNote(L('Δεν βρέθηκε σκακιστικό διάγραμμα στο απόκομμα. Δοκίμασε να κόψεις πιο κοντά στη σκακιέρα.', 'No chess diagram was found in the snip. Try cropping closer to the board.'));
      } else {
        setDiagrams(found);
      }
    } catch (e) {
      setNote(L(`Η αναγνώριση απέτυχε: ${(e as Error).message}`, `Recognition failed: ${(e as Error).message}`));
    } finally {
      setDiagBusy(false);
    }
  };

  const openPosition = (fen: string, edit: boolean, inNewBoard: boolean) => {
    const problem = setupProblem(fen);
    const shouldEdit = edit || Boolean(problem);
    const cleanFen = shouldEdit ? fen : Position.fromFen(fen).fen();
    if (!inNewBoard && activeBoardTarget) {
      activeBoardTarget.onPosition(cleanFen, shouldEdit);
    } else {
      openTab({
        id: newTabId('game'),
        kind: 'game',
        title: L('Απόκομμα οθόνης', 'Screen Snip'),
        fen: cleanFen,
        ...(shouldEdit ? { setup: true } : {}),
      });
    }
    closeDialog();
  };

  const openGamePgn = (g: SnipGame, inNewBoard: boolean) => {
    if (!inNewBoard && activeBoardTarget) {
      if (activeBoardTarget.onGame(g.pgn)) closeDialog();
    } else {
      const label = [g.white, g.black].filter(Boolean).join(' - ') || g.title || L('Απόκομμα οθόνης', 'Screen Snip');
      openTab({ id: newTabId('game'), kind: 'game', title: label, pgn: g.pgn });
      closeDialog();
    }
  };

  const runMoves = async () => {
    if (busy || !snips.length) return;
    const id = crypto.randomUUID();
    snipJobId.current = id;
    setNote('');
    setDiagrams(null);
    setGames(null);
    setMovesBusy({ status: 'upload', page: 0, pages: snips.length });
    try {
      const mode = hasBoard ? startMode : 'start';
      const body = {
        id,
        source: 'screen',
        name: 'ScreenSnip',
        snips: snips.map((s, idx) => ({ page: idx + 1, png: s.png, dpi: s.dpi })),
        startMode: mode,
        ...(mode !== 'start' && currentBoardFen ? { startFen: currentBoardFen } : {}),
        ...(movesOnly ? { movesOnly: true } : {}),
      };
      const res = await api.post<{ games: SnipGame[]; cancelled?: boolean; recognition?: {review:boolean;unplaced:number;lowResolution?:boolean;scoreRecovered?:boolean;needsPosition?:boolean;commentMoveReferences?:number} }>('/api/book/snip-import', body);
      if (snipJobId.current !== id) return;
      if (res.cancelled) {
        setNote(L('Ακυρώθηκε.', 'Cancelled.'));
        return;
      }
      if (!res.games?.length) {
        setNote(res.recognition?.needsPosition
          ? L('Το απόκομμα αρχίζει στη μέση της παρτίδας. Πρόσθεσε το προηγούμενο διάγραμμα στο απόκομμα ή στήσε τη θέση στη σκακιέρα και επίλεξε «Από τη θέση της σκακιέρας».', 'The snip starts in the middle of a game. Include the preceding diagram in the snip, or set up the position on the board and choose "From board position".')
          : res.recognition?.lowResolution
          ? L('Τα γράμματα είναι πολύ μικρά για να αναγνωριστούν. Μεγέθυνε το έγγραφο και κάνε νέο απόκομμα.', 'The captured text is too small to read. Zoom in on the document and capture again.')
          : L('Δεν βρέθηκαν κινήσεις στο απόκομμα. Αν είναι διάγραμμα, πάτησε «Διάγραμμα -> Σκακιέρα».', 'No moves were found in the snip. If it is a diagram, click "Diagram -> Board".'));
        return;
      }
      if (res.recognition?.review) {
        setNote(res.recognition.scoreRecovered
          ? L('Η παρτίδα ανακτήθηκε από το απόκομμα. Έλεγξε κάθε κίνηση και τα σύμβολα σύλληψης με το πρωτότυπο πριν την ανοίξεις.', 'The score was recovered from the capture. Check each move and capture against the source before opening it.')
          : res.recognition.lowResolution
          ? L('Τα γράμματα στο απόκομμα είναι πολύ μικρά. Μεγέθυνε το έγγραφο και κάνε νέο απόκομμα· έλεγξε τις κινήσεις και τις βαριάντες πριν ανοίξεις την παρτίδα.', 'The captured text is very small. Zoom in on the document and capture again; check moves and variations before opening the game.')
          : res.recognition.commentMoveReferences
          ? movesOnly
            ? L('Κάποιες αναφορές κινήσεων ήταν σε σχόλια και μπορεί να λείπουν. Έλεγξε τις βαριάντες με το πρωτότυπο.', 'Some move references were in comments and may be missing. Check the variations against the source.')
            : L('Κάποιες κινήσεις παραμένουν σε σχόλια. Επιλέγονται μόνο όσες ταιριάζουν νόμιμα στην τρέχουσα θέση ή στη θέση του σχολίου· έλεγξε τις υπόλοιπες με το πρωτότυπο.', 'Some moves remain in comments. Only moves legal from the current or comment position can be clicked; check the rest against the source.')
          : L('Η ανάγνωση χρειάζεται έλεγχο: μπορεί να λείπουν κινήσεις. Έλεγξε την κύρια γραμμή και τις βαριάντες πριν ανοίξεις την παρτίδα.', 'Recognition needs review: some moves may be missing. Check the main line and variations before opening the game.'));
        setGames(res.games);
      } else if (res.games.length === 1) {
        openGamePgn(res.games[0], false);
      } else {
        setGames(res.games);
      }
    } catch (e) {
      if (snipJobId.current !== id) return;
      setNote(L(`Η ανάγνωση απέτυχε: ${(e as Error).message}`, `Reading failed: ${(e as Error).message}`));
    } finally {
      if (snipJobId.current === id) {
        snipJobId.current = null;
        setMovesBusy(null);
      }
    }
  };

  const removeSnip = (idx: number) => {
    const next = snips.filter((_, i) => i !== idx);
    if (!next.length) {
      closeDialog();
      return;
    }
    setSnips(next);
    setSelectedIdx(Math.min(selectedIdx, next.length - 1));
    setDiagrams(null);
    setGames(null);
    setNote('');
  };

  const activeDiagram = diagrams && diagrams[Math.min(diagIdx, diagrams.length - 1)];
  const activeDiagramFen = activeDiagram ? withTurn(activeDiagram.fen, turn) : '';

  const progressLabel = (r: SnipProgress) =>
    r.status === 'upload'
      ? L('Προετοιμασία…', 'Preparing…')
      : r.status === 'reading'
        ? L(`Ανάγνωση αποκόμματος ${r.page}/${r.pages}…`, `Reading snip ${r.page}/${r.pages}…`)
        : r.status === 'ocr'
          ? L(`Αναγνώριση κειμένου ${r.page}/${r.pages}…`, `Text recognition ${r.page}/${r.pages}…`)
          : L('Ανάλυση των κινήσεων…', 'Analysing the moves…');

  return (
    <Dialog
      title={L('Απόκομμα οθόνης', 'Screen Snip')}
      onClose={closeDialog}
      width={680}
      footer={
        <>
          {snips.length < MAX_SNIPS && (
            <button
              type="button"
              disabled={busy}
              onClick={() => void captureOne(true)}
              title={L('Κρύβει το Ruru με μια μικρή μπάρα ώστε να κάνεις scroll σε άλλη σελίδα πριν κόψεις', 'Hides Ruru with a small floating bar so you can scroll to another page before snipping')}
            >
              <Plus size={14} /> {L('Προσθήκη αποκόμματος', 'Add snip')}
            </button>
          )}
          <button type="button" disabled={busy} onClick={() => void captureOne(false)}>
            <Crop size={14} /> {L('Νέο απόκομμα', 'Retake')}
          </button>
          <span style={{ flex: 1 }} />
          <button type="button" onClick={closeDialog}>
            {L('Κλείσιμο', 'Close')}
          </button>
        </>
      }
    >
      <div className="screen-snip-modal">
        <div className="screen-snip-preview">
          <img src={`data:image/png;base64,${activeSnip.png}`} alt={L('Προεπισκόπηση αποκόμματος', 'Snip preview')} />
          <div className="muted tiny">
            {activeSnip.width} × {activeSnip.height} px
            {snips.length > 1 ? ` · ${L(`Απόκομμα ${selectedIdx + 1} από ${snips.length}`, `Snip ${selectedIdx + 1} of ${snips.length}`)}` : ''}
          </div>
        </div>

        {snips.length > 1 && (
          <div className="screen-snip-strip">
            {snips.map((s, i) => (
              <div key={i} className={`screen-snip-thumb${i === selectedIdx ? ' on' : ''}`}>
                <button type="button" className="screen-snip-thumb-btn" onClick={() => setSelectedIdx(i)}>
                  <img src={`data:image/png;base64,${s.png}`} alt={`#${i + 1}`} />
                  <span>#{i + 1}</span>
                </button>
                <button type="button" className="icon-btn" disabled={busy} aria-label={L('Αφαίρεση', 'Remove')} onClick={() => removeSnip(i)}>
                  <Trash2 size={12} />
                </button>
              </div>
            ))}
          </div>
        )}

        <div className="screen-snip-actions">
          <button type="button" className="primary" disabled={busy} onClick={() => void runDiagram()}>
            <ScanSearch size={16} />
            {diagBusy ? L('Αναγνώριση…', 'Recognising…') : L('Διάγραμμα -> Σκακιέρα', 'Diagram -> Board')}
          </button>
          <button type="button" className="primary" disabled={busy} onClick={() => void runMoves()}>
            <FileInput size={16} />
            {movesBusy ? progressLabel(movesBusy) : L('Κινήσεις -> Σκακιέρα', 'Moves -> Board')}
          </button>
          {movesBusy && (
            <button type="button" onClick={cancelMoves}>
              {L('Ακύρωση', 'Cancel')}
            </button>
          )}
        </div>

        <div className="screen-snip-opts">
          <label className="check">
            <input type="checkbox" checked={movesOnly} disabled={busy} onChange={(e) => setMovesOnly(e.target.checked)} />
            {L('Μόνο κινήσεις (χωρίς σχόλια)', 'Moves only (no comments)')}
          </label>
          {hasBoard && (
            <label className="check" title={hasCustomBoardPos ? L('Οι κινήσεις ξεκινούν από τη θέση που φαίνεται τώρα στη σκακιέρα', 'Moves start from the position currently on the board') : undefined}>
              <input
                type="checkbox"
                checked={startMode === 'board'}
                disabled={busy}
                onChange={(e) => setStartMode(e.target.checked ? 'board' : 'auto')}
              />
              {L('Από τη θέση της σκακιέρας', 'From board position')}
            </label>
          )}
        </div>

        {note && <div className="screen-snip-note">{note}</div>}

        {activeDiagram && (
          <div className="screen-snip-result">
            <div className="screen-snip-board">
              <Board
                fen={activeDiagramFen}
                orientation="white"
                movable="none"
                theme={settings?.boardTheme}
                pieceSet={settings?.pieceSet}
                coordinates={settings?.showCoordinates ?? true}
              />
            </div>
            <div className="screen-snip-result-info">
              {diagrams && diagrams.length > 1 && (
                <div className="row gap wrap">
                  {diagrams.map((_, i) => (
                    <button key={i} type="button" className={i === diagIdx ? 'small-btn primary' : 'small-btn'} onClick={() => setDiagIdx(i)}>
                      {L(`Διάγραμμα ${i + 1}`, `Diagram ${i + 1}`)}
                    </button>
                  ))}
                </div>
              )}
              <div className="row gap wrap">
                <label className="check">
                  <input type="radio" name="snip-turn" checked={turn === 'w'} onChange={() => setTurn('w')} />
                  {L('Παίζουν τα λευκά', 'White to move')}
                </label>
                <label className="check">
                  <input type="radio" name="snip-turn" checked={turn === 'b'} onChange={() => setTurn('b')} />
                  {L('Παίζουν τα μαύρα', 'Black to move')}
                </label>
              </div>
              {setupProblem(activeDiagramFen) && (
                <p className="muted small">
                  {L('Η θέση χρειάζεται μια μικρή διόρθωση (θα ανοίξει το «Στήσε θέση»).', 'The position needs a quick adjustment ("Set up position" will open).')}
                </p>
              )}
              <div className="row gap wrap">
                <button type="button" className="primary" onClick={() => openPosition(activeDiagramFen, false, false)}>
                  {hasBoard ? L('Στήσιμο στη σκακιέρα', 'Load on board') : L('Άνοιγμα στη σκακιέρα', 'Open on board')}
                </button>
                {hasBoard && (
                  <button type="button" onClick={() => openPosition(activeDiagramFen, false, true)}>
                    {L('Νέα σκακιέρα', 'New board')}
                  </button>
                )}
                <button type="button" onClick={() => openPosition(activeDiagramFen, true, false)}>
                  <Pencil size={14} /> {L('Διόρθωση θέσης', 'Edit position')}
                </button>
              </div>
            </div>
          </div>
        )}

        {games && games.length > 0 && (
          <div className="screen-snip-games">
            <div className="muted small">{L(`Βρέθηκαν ${games.length} παρτίδες / θέσεις:`, `Found ${games.length} games / positions:`)}</div>
            {games.map((g, i) => {
              const title = [g.white, g.black].filter(Boolean).join(' - ') || g.title || `${L('Παρτίδα', 'Game')} ${i + 1}`;
              return (
                <div key={i} className="screen-snip-game-row">
                  <div>
                    <b>{title}</b>{' '}
                    <span className="muted small">{g.moves ? L(`${g.moves} κιν.`, `${g.moves} mv.`) : L('θέση', 'position')}</span>
                  </div>
                  <div className="row gap">
                    <button type="button" className="small-btn primary" onClick={() => openGamePgn(g, false)}>
                      {L('Άνοιγμα', 'Open')}
                    </button>
                    {hasBoard && (
                      <button type="button" className="small-btn" onClick={() => openGamePgn(g, true)}>
                        {L('Νέα σκακιέρα', 'New board')}
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </Dialog>
  );
}
