import { useEffect, useRef, useState } from 'react';
import { Cable } from 'lucide-react';
import { Dialog } from './ui.tsx';
import { L } from '../i18n.ts';
import { boardAction, useEBoard } from '../play/eboard.ts';
import { trapTab, useDialogStack } from './ui/Dialog.tsx';
import { api } from '../api.ts';
import { newTabId, useApp } from '../store.ts';

export interface PhysicalBoardContext { owner: string; fen: string; key: string; blocked?: boolean }

export function BoardConnect({ context, showGuidance = true }: { context?: PhysicalBoardContext; showGuidance?: boolean }) {
  const state = useEBoard();
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  return <>
    <button ref={trigger} type="button" className="btn btn-secondary btn-sm" onClick={() => setOpen(true)}>
      <Cable size={16} aria-hidden /> {state?.phase === 'connected' ? L('Συνδεδεμένη σκακιέρα', 'Board connected') : L('Σύνδεση σκακιέρας', 'Connect board')}
    </button>
    {showGuidance && state?.phase === 'connected' && state.guidance && <p className="muted small" role="status">{state.guidance}</p>}
    {open && <BoardConnectDialog context={context} onClose={() => { setOpen(false); trigger.current?.focus(); }} />}
  </>;
}

function BoardConnectDialog({ onClose, context }: { onClose: () => void; context?: PhysicalBoardContext }) {
  const latest = useRef(context); latest.current = context;
  const root = useRef<HTMLDivElement>(null);
  useDialogStack(root, onClose);
  useEffect(() => { root.current?.querySelector<HTMLButtonElement>('button')?.focus(); }, []);
  const board = useEBoard();
  const [boardType,setBoardType]=useState<'chesslink'|'chessnut-air'>(board?.boardType??'chesslink');
  const [transport, setTransport] = useState<'usb' | 'bluetooth'>(board?.boardType==='chessnut-air'?'bluetooth':'usb');
  const [port, setPort] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [side, setSide] = useState<'current' | 'white' | 'black'>('current');
  const [report, setReport] = useState('');
  const [scanning, setScanning] = useState(false);
  const importPosition = async () => {
    if (!context || context.blocked) return;
    const captured = JSON.stringify(context);
    setBusy(true); setError('');
    try {
      const result = await api.post<{ fen: string }>('/api/board/import', { owner: context.owner, fen: context.fen, side });
      if (captured !== JSON.stringify(latest.current)) throw new Error('The board context changed while reading the position. Please try again.');
      useApp.getState().openTab({ id: newTabId('game'), kind: 'game', title: L('Θέση από σκακιέρα', 'E-board position'), fen: result.fen });
      onClose();
    } catch (e) { setError((e as Error).message); }
    finally { setBusy(false); }
  };
  const diagnostics = async () => {
    setBusy(true); setError('');
    try {
      const text = JSON.stringify(await api.get('/api/board/diagnostics'), null, 2);
      setReport(text);
      try { await navigator.clipboard.writeText(text); } catch { /* The selectable report remains available. */ }
    } catch (e) { setError((e as Error).message); }
    finally { setBusy(false); }
  };
  const scan = async () => {
    setBusy(true); setScanning(true); setError('');
    try { setReport(JSON.stringify(await api.post('/api/board/diagnostics/scan',{boardType}), null, 2)); }
    catch (e) { setError((e as Error).message); }
    finally { setBusy(false); setScanning(false); }
  };
  const action = async (name: string, body?: unknown) => {
    setError(''); setBusy(true);
    try { await boardAction(name, body); }
    catch (e) { setError((e as Error).message); }
    finally { setBusy(false); }
  };
  useEffect(() => { if (board?.available) void action('ports'); }, [board?.available]);
  const selectedPort = board?.ports.includes(port) ? port : board?.ports[0] ?? '';
  const connected = board?.phase === 'connected';
  const connecting = board?.phase === 'connecting';
  return <div ref={root} onKeyDown={(e) => trapTab(e, root.current)}><Dialog title={L('Σύνδεση σκακιέρας', 'Connect board')} onClose={onClose} width={490}
    footer={<button onClick={onClose}>{L('Κλείσιμο', 'Close')}</button>}>
    <p><strong>{connected || connecting ? (board?.boardType==='chessnut-air'?'Chessnut Air':'Millennium Exclusive / ChessLink') : L('Ηλεκτρονική σκακιέρα', 'Electronic board')}</strong></p>
    <p className="muted small">{L('Η σύνδεση ισχύει για όλα τα bots, τη Leela, τη Maia και τις δικές σου ρυθμίσεις. Μία ενεργή παρτίδα χρησιμοποιεί τη σκακιέρα κάθε φορά.',
      'The connection is shared by all bots, Leela, Maia and custom settings. One active game uses the board at a time.')}</p>
    <p className="muted small">{L('Σύνδεσε και στήσε τη σκακιέρα πριν αρχίσεις μια παρτίδα με ρολόι.', 'Connect and set up the board before starting a timed game.')}</p>
    <p role="status" aria-live="polite">{connected ? `${L('Συνδέθηκε', 'Connected')}: ${board.name}` : connecting ? L('Σύνδεση…', 'Connecting…') : L('Δεν έχει συνδεθεί', 'Disconnected')}</p>
    {!board?.available && <p className="muted">{L('Απαιτείται η έκδοση macOS με τον εγγενή βοηθό σκακιέρας.', 'Requires the macOS build with the native board helper.')}</p>}
    {!connected && !connecting && <>
      <label className="field"><span className="field-label">{L('Σκακιέρα', 'Board')}</span>
        <select className="select" aria-label={L('Σκακιέρα', 'Board')} value={boardType} onChange={(e)=>{const next=e.target.value as 'chesslink'|'chessnut-air';setBoardType(next);if(next==='chessnut-air')setTransport('bluetooth');}} disabled={busy}>
          <option value="chesslink">Millennium ChessLink</option><option value="chessnut-air">Chessnut Air</option>
        </select>
      </label>
      {boardType==='chessnut-air' && <p className="muted small">{L('Η σύνδεση Chessnut Air δεν έχει ακόμη επαληθευτεί με φυσική σκακιέρα.', 'Chessnut Air has not yet been verified with a physical board.')}</p>}
      <label className="field"><span className="field-label">{L('Σύνδεση', 'Connection')}</span>
        <select className="select" aria-label={L('Σύνδεση', 'Connection')} value={transport} onChange={(e) => setTransport(e.target.value as 'usb' | 'bluetooth')} disabled={busy}>
          <option value="usb" disabled={boardType==='chessnut-air'}>USB</option><option value="bluetooth">Bluetooth LE</option>
        </select>
      </label>
      {transport === 'usb' ? <label className="field"><span className="field-label">{L('Θύρα USB', 'USB port')}</span>
        <select className="select" value={selectedPort} onChange={(e) => setPort(e.target.value)} disabled={busy}>
          {!board?.ports.length && <option value="">{L('Δεν βρέθηκε θύρα USB', 'No USB port found')}</option>}
          {board?.ports.map((p) => <option key={p} value={p}>{p}</option>)}
        </select>
      </label> : <p className="muted small">{boardType==='chessnut-air'
        ? L('Άναψε το Chessnut Air και αποσύνδεσέ το από άλλες εφαρμογές. Επίτρεψε την πρόσβαση Bluetooth όταν ζητηθεί.', 'Turn on Chessnut Air and disconnect it from other apps. Allow Bluetooth access when macOS asks.')
        : L('Άναψε το ChessLink και αποσύνδεσέ το από άλλες εφαρμογές. Επίτρεψε την πρόσβαση Bluetooth όταν ζητηθεί από το macOS.',
        'Turn on ChessLink and disconnect it from other apps. Allow Bluetooth access when macOS asks.')}</p>}
      <div className="toolbar">
        {transport === 'usb' && <button disabled={busy || !board?.available} onClick={() => void action('ports')}>{L('Ανανέωση', 'Refresh ports')}</button>}
        <button className="primary" disabled={busy || !board?.available || (transport === 'usb' && !selectedPort)} onClick={() => void action('connect', { transport, port: selectedPort,boardType })}>{L('Σύνδεση', 'Connect')}</button>
      </div>
    </>}
    {(connected || connecting) && <div className="toolbar">
      {connected && <button disabled={busy} onClick={() => void action('reverse')}>{L('Αντιστροφή φυσικής σκακιέρας', 'Reverse physical board')}</button>}
      {connected && <button disabled={busy} onClick={() => void action('automatic')}>{L('Αυτόματος προσανατολισμός', 'Detect orientation automatically')}</button>}
      <button disabled={busy} onClick={() => void action('disconnect')}>{connecting ? L('Ακύρωση', 'Cancel connection') : L('Αποσύνδεση', 'Disconnect')}</button>
    </div>}
    {connected && <>
      <p className="muted small">{L('Προσανατολισμός', 'Orientation')}: {board.rotated ? L('αντίστροφος', 'reversed') : L('κανονικός', 'normal')} · {board.orientationMode ?? 'automatic'}{board.orientationKnown ? '' : ' (uncertain)'}</p>
      <div className="toolbar">
        <button disabled={busy || !context || board.owner !== context.owner} onClick={() => void action('synchronize', { owner: context?.owner })}>{L('Συγχρονισμός τρέχουσας θέσης', 'Synchronize current position')}</button>
      </div>
      <label className="field"><span className="field-label">{L('Σειρά στην εισαγόμενη θέση', 'Side to move in imported position')}</span>
        <select className="select" value={side} onChange={(e) => setSide(e.target.value as typeof side)} disabled={busy}>
          <option value="current">{L('Διατήρηση τρέχουσας σειράς', 'Keep current side')}</option>
          <option value="white">{L('Λευκά', 'White')}</option><option value="black">{L('Μαύρα', 'Black')}</option>
        </select>
      </label>
      <button disabled={busy || !context || context.blocked || board.owner !== context.owner} onClick={() => void importPosition()}>{L('Εισαγωγή θέσης από τη φυσική σκακιέρα', 'Import physical position')}</button>
      <p className="muted small">{L('Ανοίγει νέα σκακιέρα χωρίς αλλαγή ή αποθήκευση της προηγούμενης παρτίδας.', 'Opens a separate board without changing or saving the previous game.')}</p>
      {context?.blocked && <p role="status">{L('Η εισαγωγή δεν είναι διαθέσιμη κατά την ανάλυση ή σε ενεργή παρτίδα με ρολόι.', 'Position import is unavailable during analysis or a running timed game.')}</p>}
    </>}
    <button disabled={busy} onClick={() => void diagnostics()}>{L('Αντιγραφή διαγνωστικής αναφοράς', 'Copy diagnostic report')}</button>
    {!connected && !connecting && <button disabled={busy || !board?.available} onClick={() => void scan()}>{L('Διαγνωστική αναζήτηση Bluetooth', 'Scan Bluetooth for diagnostics')}</button>}
    {scanning && <button onClick={() => void boardAction('disconnect')}>{L('Ακύρωση αναζήτησης', 'Cancel diagnostic scan')}</button>}
    {board?.firmware && <p className="muted small">{board.boardType==='chessnut-air'?'Chessnut Air':'ChessLink'} firmware: {board.firmware}</p>}
    {report && <textarea aria-label="Diagnostic report" readOnly value={report} rows={8} style={{ width: '100%' }} />}
    {board?.guidance && <p role="status">{board.guidance}</p>}
    {connected && <p className="muted small">{board.owner ? L('Η σκακιέρα χρησιμοποιείται από μια παρτίδα.', 'The board is attached to an active game.') : L('Άνοιξε μια παρτίδα bot για να χρησιμοποιήσεις τη σκακιέρα.', 'Start or open a bot game to use the board.')}</p>}
    {(error || board?.error) && <p role="alert">{error || board?.error}</p>}
  </Dialog></div>;
}
