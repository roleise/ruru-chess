import { assistantError } from './assistantText.ts';
import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import type { ComparisonSource, ReferenceGame, ReferenceSearch } from '../../core/assistant/types.ts';
import type { Game } from '../../core/game.ts';
import { parseGames } from '../../core/pgn.ts';
import { api } from '../api.ts';
import { Board } from '../components/Board.tsx';
import { L, language } from '../i18n.ts';
import { useApp } from '../store.ts';

type Preview = { game: Game; ply: number; hit: ReferenceGame };
const showSan = (san: string) => language() === 'de'
  ? san.replace(/[QRBN]/g, piece => ({ Q: 'D', R: 'T', B: 'L', N: 'S' })[piece]!) : san;

export function PreviewBoard({ preview, back }: { preview: Pick<Preview, 'game' | 'ply'>; back: () => void }) {
  const settings = useApp(state => state.settings);
  const [ply, setPly] = useState(preview.ply);
  const nodes = [preview.game.root, ...preview.game.mainline()];
  const node = nodes[ply];
  return (
    <div className="zc-board zc-preview">
      <div className="zc-caption">
        <strong>{preview.game.headers.White} – {preview.game.headers.Black}</strong>
        <span>{L('Ημικίνηση', 'Half-move')} {ply} / {nodes.length - 1} · {showSan(node.san)}</span>
      </div>
      <div className="zc-diagram" data-fen={node.fen}>
        <Board fen={node.fen} orientation="white" movable="none" lastMove={node.parent ? node.move : undefined}
          theme={settings?.boardTheme} pieceSet={settings?.pieceSet} coordinates={settings?.showCoordinates ?? true} />
      </div>
      <div className="zc-navigation">
        <button type="button" disabled={!ply} onClick={() => setPly(ply - 1)}>{L('Πίσω', 'Back')}</button>
        <button type="button" onClick={() => setPly(preview.ply)}>{L('Θέση', 'Position')}</button>
        <button type="button" disabled={ply === nodes.length - 1} onClick={() => setPly(ply + 1)}>{L('Επόμενο', 'Next')}</button>
      </div>
      <button type="button" onClick={back}>{L('Επιστροφή στην αρχική παρτίδα', 'Return to original game')}</button>
    </div>
  );
}

export function ReferencePanel({ fen, startFen, source, initial, stage, showBoard }: {
  fen: string; startFen?: string; source?: ComparisonSource; initial?: ReferenceSearch; stage?: HTMLElement; showBoard?: () => void;
}) {
  const library = useApp(state => state.library);
  const preferred = library.filter(db => db.games > 0).sort((a, b) => b.games - a.games)[0] ?? library.find(db => db.name === 'Annotated Games');
  const [position, setPosition] = useState(fen);
  const [dbId, setDbId] = useState(initial?.dbId ?? preferred?.id ?? '');
  const [result, setResult] = useState(initial);
  const [preview, setPreview] = useState<Preview>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [request, setRequest] = useState<AbortController>();
  useEffect(() => () => request?.abort(), [request]);
  const run = async (hit?: ReferenceGame) => {
    if (!dbId || busy) return;
    const controller = new AbortController();
    setRequest(controller);
    setBusy(true);
    setError('');
    setPreview(undefined);
    if (!hit) setResult(undefined);
    try {
      if (hit) {
        const data = await api.post<{ pgn: string; ply: number }>('/api/assistant/reference', { dbId, hit, fen: position }, { signal: controller.signal });
        if (controller.signal.aborted) return;
        const [parsed] = parseGames(data.pgn);
        if (!parsed || parsed.error || data.ply !== hit.ply) throw Error(L('Η παρτίδα έχει αλλάξει.', 'The game has changed.'));
        setPreview({ game: parsed.game, ply: data.ply, hit });
        showBoard?.();
      } else {
        const data = await api.post<ReferenceSearch>('/api/assistant/references', { dbId, fen: position, source }, { signal: controller.signal });
        if (!controller.signal.aborted && data.fen === position && data.dbId === dbId) setResult(data);
      }
    } catch (error) {
      if (!controller.signal.aborted) setError(assistantError(error));
    } finally {
      if (!controller.signal.aborted) setBusy(false);
    }
  };
  const display = preview && <PreviewBoard preview={preview} back={() => setPreview(undefined)} />;
  return (
    <div className="zc-references">
      {startFen && startFen !== fen && <select aria-label={L('Θέση', 'Position')} value={position} disabled={busy}
        onChange={event => {
          setPosition(event.target.value);
          setPreview(undefined);
          setResult(undefined);
        }}>
        <option value={fen}>{L('Τρέχουσα θέση', 'Current position')}</option>
        <option value={startFen}>{L('Αρχική θέση του σχεδίου', 'Initial position of the plan')}</option>
      </select>}
      <div className="zc-row">
        <select aria-label={L('Βάση για σύγκριση', 'Reference database')} value={dbId} disabled={busy}
          onChange={event => {
            setDbId(event.target.value);
            setResult(undefined);
            setPreview(undefined);
            setError('');
          }}>
          <option value="">{L('Επιλογή βάσης', 'Choose database')}</option>
          {library.map(db => <option key={db.id} value={db.id}>{db.name}</option>)}
        </select>
        {busy ? <button type="button" onClick={() => {
          request?.abort();
          setBusy(false);
        }}>{L('Ακύρωση', 'Cancel')}</button> :
          <button type="button" onClick={() => void run()} disabled={!dbId}>{L('Αναζήτηση', 'Search')}</button>}
      </div>
      {busy && <span role="status">{L('Αναζήτηση…', 'Searching…')}</span>}
      {error && <span role="alert">{error}</span>}
      {result && <>
        <span>{result.database} · {result.games.length + result.sameGame} / {result.total} · {L('Ελεγμένες παρτίδες', 'Verified games')}</span>
        {result.fullScan && <span>{L('Αναζήτηση σε όλες τις κύριες γραμμές', 'All main lines searched')}</span>}
        {result.limited && <span>{L('Η θέση υπερβαίνει το βάθος του ευρετηρίου.', 'The position is beyond the index depth.')}</span>}
        {result.sameGame > 0 && <span>{L('Αντίγραφα της αρχικής παρτίδας', 'Copies of the original game')} · {result.sameGame}</span>}
        {!result.games.length && !result.limited && <span>{L('Δεν βρέθηκαν άλλες παρτίδες.', 'No other games found.')}</span>}
        {[...result.games, ...(result.copies ?? [])].map(hit => (
          <button type="button" className="zc-hit" key={hit.id} disabled={busy} onClick={() => void run(hit)}>
            {result.copies?.includes(hit) && <span>{L('Αρχική παρτίδα', 'Original game')}</span>}
            <strong>{hit.white} – {hit.black}</strong>
            <span>{hit.event} · {hit.date ? String(hit.date).slice(0, 4) + ' · ' : ''}#{hit.id} · {L('Ημικίνηση', 'Half-move')} {hit.ply}</span>
            <span>{hit.next.map(showSan).join(' ') || L('Τέλος παρτίδας', 'End of game')}</span>
          </button>
        ))}
      </>}
      {display && (stage ? createPortal(display, stage) : display)}
    </div>
  );
}
