/**
 * A scoresheet written by hand becomes a game: the AI of the user copies the boxes from the photo, core/scoresheet.ts
 * finds the legal moves, and what is not sure is checked here, next to the photo.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeft, ArrowRight, ImagePlus, ScanText, Trash2, Undo2 } from 'lucide-react';
import { create } from 'zustand';
import { BLACK, Position, START_FEN, moveFrom, moveTo } from '../../core/chess.ts';
import { decodeSheet, sheetPgn, type SheetBox, type SheetGame } from '../../core/scoresheet.ts';
import { api } from '../api.ts';
import { useAssistantStore } from '../assistant/store.ts';
import { L, Lv } from '../i18n.ts';
import { newTabId, reportError, useApp } from '../store.ts';
import { MoveInput } from '../tactics/common.tsx';
import { Board } from './Board.tsx';
import { useTypedArrow } from './TypedMoves.tsx';
import { Dialog } from './ui.tsx';
import './scoresheet.css';

const MAX_PICTURES = 4;
/** Longer sides than this cost time and show nothing more. */
const MAX_SIDE = 2600;

const useSheet = create<{ pictures: string[] | null }>(() => ({ pictures: null }));

/** Opens the window, with pictures (data addresses) or empty, to choose a photo there. */
export const openScoresheet = (pictures: string[] = []): void => useSheet.setState({ pictures });

/** Reading handwriting needs the AI that the user has set in Settings: without it nothing of this shows. */
export const useCanReadSheets = (): boolean => useAssistantStore((s) => s.ready);

/** A picture upright and not larger than needed. */
async function shrink(src: Blob): Promise<string> {
  const img = await createImageBitmap(src);
  const k = Math.min(1, MAX_SIDE / Math.max(img.width, img.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(img.width * k);
  canvas.height = Math.round(img.height * k);
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
  return canvas.toDataURL('image/jpeg', 0.92);
}

export function ScoresheetHost() {
  const pictures = useSheet((s) => s.pictures);
  return pictures ? <ScoresheetWindow start={pictures} /> : null;
}

const RESULTS = ['1-0', '0-1', '1/2-1/2', '*'];

function ScoresheetWindow({ start }: { start: string[] }) {
  const settings = useApp((s) => s.settings);
  const openTab = useApp((s) => s.openTab);
  const [pictures, setPictures] = useState<string[]>([]);
  const [shown, setShown] = useState(0);
  const [big, setBig] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [headers, setHeaders] = useState<Record<string, string>>({});
  const [sheet, setSheet] = useState<SheetGame | null>(null);
  const [fixed, setFixed] = useState<Record<number, string>>({});
  const [at, setAt] = useState(0);
  const [before, setBefore] = useState<Array<{ sheet: SheetGame; fixed: Record<number, string>; at: number }>>([]);
  const file = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const alive = useRef(true);
  const { arrows, onPreview } = useTypedArrow();
  const close = () => useSheet.setState({ pictures: null });

  const add = async (files: Iterable<Blob>) => {
    try {
      const more = await Promise.all([...files].map(shrink));
      setPictures((p) => [...p, ...more].slice(0, MAX_PICTURES));
    } catch {
      setError(L('Η εικόνα δεν άνοιξε. Δοκίμασε JPG ή PNG.', 'The picture could not be opened. Try JPG or PNG.'));
    }
  };
  useEffect(() => {
    alive.current = true;
    void Promise.all(start.map((p) => fetch(p).then((r) => r.blob()))).then(add, reportError);
    // Ctrl+V: a picture that was copied, from a snip of Windows for example
    const onPaste = (e: ClipboardEvent) => {
      const files = [...(e.clipboardData?.files ?? [])].filter((f) => f.type.startsWith('image/'));
      if (!files.length) return;
      e.preventDefault();
      e.stopPropagation();
      void add(files);
    };
    window.addEventListener('paste', onPaste, true);
    return () => {
      alive.current = false;
      window.removeEventListener('paste', onPaste, true);
    };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  /** The game again, from the boxes and the moves that the user chose; then the next move to look at. */
  const decode = (boxes: readonly SheetBox[], chosen: Record<number, string>, letters: number | undefined, from: number) => {
    const next = decodeSheet(boxes, chosen, letters);
    const doubt = next.moves.findIndex((m, i) => i >= from && m.doubt);
    setSheet(next);
    setFixed(chosen);
    setAt(doubt >= 0 ? doubt : next.left.length ? next.moves.length : Math.min(from, next.moves.length));
  };

  const read = async () => {
    setBusy(true);
    setError('');
    try {
      const r = await api.post<{ headers: Record<string, string>; boxes: SheetBox[] }>('/api/assistant/scoresheet', { pictures });
      if (!alive.current) return;
      setHeaders(r.headers);
      setBefore([]);
      decode(r.boxes, {}, undefined, 0);
    } catch (e) {
      if (alive.current) setError((e as Error).message);
    } finally {
      if (alive.current) setBusy(false);
    }
  };

  /** the position before the chosen move */
  const pos = useMemo(() => {
    const p = Position.fromFen(START_FEN);
    for (const m of sheet?.moves.slice(0, at) ?? []) p.makeMove(p.parseSan(m.san));
    return p;
  }, [sheet, at]);
  const move = sheet?.moves[at];
  const m = move ? pos.parseSan(move.san) : 0;
  useEffect(() => {
    list.current?.querySelector('[aria-current]')?.scrollIntoView({ block: 'nearest' });
  }, [at, sheet]);

  const choose = (san: string) => {
    if (!sheet) return;
    setBefore([...before, { sheet, fixed, at }]);
    decode(sheet.boxes, { ...fixed, [at]: san }, sheet.letters, at + 1);
  };
  const undo = () => {
    const last = before[before.length - 1];
    if (!last) return;
    setSheet(last.sheet);
    setFixed(last.fixed);
    setAt(last.at);
    setBefore(before.slice(0, -1));
  };
  /** One box more or less before the chosen move: the moves after it go one place on or back. */
  const shift = (by: 1 | -1) => {
    if (!sheet) return;
    const boxes = [...sheet.boxes];
    if (by === 1) boxes.splice(at, 0, []);
    else boxes.splice(at, 1);
    const chosen: Record<number, string> = {};
    for (const [key, san] of Object.entries(fixed)) {
      const i = Number(key);
      if (i < at) chosen[i] = san;
      else if (by === 1 || i > at) chosen[i + by] = san;
    }
    setBefore([...before, { sheet, fixed, at }]);
    decode(boxes, chosen, sheet.letters, at);
  };

  const open = () => {
    if (!sheet) return;
    const pgn = sheetPgn(headers, sheet, (left) => Lv('Από το παρτιδόφυλλο, χωρίς θέση: {left}', 'From the scoresheet, not placed: {left}', { left }));
    openTab({ id: newTabId('game'), kind: 'game', title: [headers.White, headers.Black].filter(Boolean).join(' - ') || L('Παρτιδόφυλλο', 'Scoresheet'), pgn });
    close();
  };

  const doubts = sheet?.moves.filter((x) => x.doubt).length ?? 0;
  const result = headers.Result && RESULTS.includes(headers.Result) ? headers.Result : (sheet?.result ?? '*');
  const cell = (i: number) => {
    const x = sheet?.moves[i];
    if (!x && i !== sheet?.moves.length) return <span />;
    return (
      <button
        type="button"
        className={`sheet-mv${x?.doubt ? ' is-doubt' : ''}${i in fixed ? ' is-fixed' : ''}`}
        aria-current={i === at || undefined}
        aria-label={x ? (x.doubt ? `${x.san}, ${L('θέλει έλεγχο', 'needs a look')}` : x.san) : L('Επόμενη κίνηση', 'Next move')}
        onClick={() => setAt(i)}
      >
        {x ? x.san : '+'}
      </button>
    );
  };

  return (
    <Dialog
      title={L('Παρτιδόφυλλο', 'Scoresheet')}
      onClose={close}
      width={sheet ? 1180 : 640}
      footer={
        <>
          {pictures.length < MAX_PICTURES && (
            <button type="button" disabled={busy} onClick={() => file.current?.click()}>
              <ImagePlus size={15} aria-hidden /> {L('Πρόσθεσε φωτογραφία', 'Add a photo')}
            </button>
          )}
          <span style={{ flex: 1 }} />
          {pictures.length > 0 && (
            <button type="button" className={sheet ? '' : 'primary'} disabled={busy} onClick={() => void read()}>
              <ScanText size={15} aria-hidden /> {busy ? L('Διαβάζω το παρτιδόφυλλο…', 'Reading the scoresheet…') : sheet ? L('Διάβασέ το ξανά', 'Read it again') : L('Διάβασε τις κινήσεις', 'Read the moves')}
            </button>
          )}
          {sheet && (
            <button type="button" className="primary" disabled={busy || !sheet.moves.length} onClick={open}>
              {L('Άνοιξε την παρτίδα', 'Open the game')}
            </button>
          )}
        </>
      }
    >
      <input
        ref={file}
        type="file"
        accept="image/*"
        multiple
        hidden
        onChange={(e) => {
          void add(e.target.files ?? []);
          e.target.value = '';
        }}
      />
      <div className={`sheet-win${sheet ? ' has-game' : ''}`}>
        <div className="sheet-photos">
          {pictures.length ? (
            <>
              <button type="button" className={`sheet-photo${big ? ' is-big' : ''}`} title={big ? L('Μικρότερη', 'Smaller') : L('Μεγαλύτερη', 'Larger')} onClick={() => setBig((b) => !b)}>
                <img src={pictures[Math.min(shown, pictures.length - 1)]} alt={L('Φωτογραφία του παρτιδόφυλλου', 'Photo of the scoresheet')} />
              </button>
              <div className="sheet-pages">
                {pictures.length > 1 &&
                  pictures.map((_, i) => (
                    <button key={i} type="button" className={`small-btn${i === shown ? ' primary' : ''}`} onClick={() => setShown(i)}>
                      {i + 1}
                    </button>
                  ))}
                {!sheet && (
                  <button
                    type="button"
                    className="small-btn"
                    disabled={busy}
                    onClick={() => {
                      setPictures(pictures.filter((_, i) => i !== shown));
                      setShown(0);
                    }}
                  >
                    <Trash2 size={13} aria-hidden /> {L('Αφαίρεση', 'Remove')}
                  </button>
                )}
              </div>
            </>
          ) : (
            <button type="button" className="sheet-drop" onClick={() => file.current?.click()}>
              <ImagePlus size={26} aria-hidden />
              {L('Διάλεξε μια φωτογραφία του παρτιδόφυλλου, ή πάτα Ctrl+V για επικόλληση', 'Choose a photo of the scoresheet, or press Ctrl+V to paste one')}
            </button>
          )}
          {error && (
            <p className="sheet-error" role="alert">
              {error}
            </p>
          )}
          {!sheet && (
            <p className="muted small">
              {L(
                'Η φωτογραφία πηγαίνει στο AI που διάλεξες στις Ρυθμίσεις, με το δικό σου κλειδί. Μετά το Ruru βρίσκει τη νόμιμη κίνηση για κάθε κουτάκι.',
                'The photo goes to the AI that you chose in Settings, with your own key. Then Ruru finds the legal move for each box.',
              )}
            </p>
          )}
        </div>

        {sheet && (
          <div className="sheet-game">
            <div className="sheet-heads">
              {(
                [
                  ['White', L('Λευκά', 'White')],
                  ['Black', L('Μαύρα', 'Black')],
                  ['Event', L('Διοργάνωση', 'Event')],
                  ['Date', L('Ημερομηνία', 'Date')],
                ] as const
              ).map(([key, label]) => (
                <label key={key}>
                  {label}
                  <input className="input input-sm" value={headers[key] ?? ''} onChange={(e) => setHeaders({ ...headers, [key]: e.target.value })} />
                </label>
              ))}
              <label>
                {L('Αποτέλεσμα', 'Result')}
                <select value={result} onChange={(e) => setHeaders({ ...headers, Result: e.target.value })}>
                  {RESULTS.map((r) => (
                    <option key={r}>{r}</option>
                  ))}
                </select>
              </label>
            </div>
            <div className="sheet-moves" ref={list}>
              {Array.from({ length: Math.floor(sheet.moves.length / 2) + 1 }, (_, i) => (
                <div key={i} className="sheet-row">
                  <span>{i + 1}.</span>
                  {cell(2 * i)}
                  {cell(2 * i + 1)}
                </div>
              ))}
            </div>
            <p className="small" role="status">
              {doubts === 1 ? L('1 κίνηση θέλει έλεγχο', '1 move needs a look') : doubts ? Lv('{n} κινήσεις θέλουν έλεγχο', '{n} moves need a look', { n: doubts }) : L('Όλες οι κινήσεις ταιριάζουν', 'All moves fit')}
            </p>
          </div>
        )}

        {sheet && (
          <div className="sheet-check">
            <div className="sheet-board">
              <Board
                fen={pos.fen()}
                orientation="white"
                movable={pos.turn === BLACK ? 'black' : 'white'}
                hintArrows={arrows.length ? arrows : m ? [{ color: move?.doubt ? 'Y' : 'G', from: moveFrom(m), to: moveTo(m) }] : []}
                theme={settings?.boardTheme}
                pieceSet={settings?.pieceSet}
                coordinates={settings?.showCoordinates ?? true}
                onMove={(from, to, promo) => {
                  const played = pos.findMove(from, to, promo);
                  if (played) choose(pos.san(played));
                }}
              />
            </div>
            <div className="sheet-nav">
              <button type="button" className="icon-btn" disabled={at === 0} aria-label={L('Προηγούμενη', 'Previous')} onClick={() => setAt(at - 1)}>
                <ArrowLeft size={16} aria-hidden />
              </button>
              <span>
                {Math.floor(at / 2) + 1}
                {at % 2 ? '…' : '.'} {move ? <b>{move.san}</b> : null}{' '}
                <span className="muted">{move ? (move.written ? Lv('στο χαρτί: {text}', 'on paper: {text}', { text: move.written }) : L('κενό κουτάκι', 'empty box')) : null}</span>
              </span>
              <button type="button" className="icon-btn" disabled={!before.length} title={L('Αναίρεση', 'Undo')} aria-label={L('Αναίρεση', 'Undo')} onClick={undo}>
                <Undo2 size={16} aria-hidden />
              </button>
              <button type="button" className="icon-btn" disabled={at >= sheet.moves.length} aria-label={L('Επόμενη', 'Next')} onClick={() => setAt(at + 1)}>
                <ArrowRight size={16} aria-hidden />
              </button>
            </div>
            {move ? (
              <div className="sheet-picks">
                {[move.san, ...move.others].map((san, i) => (
                  <button key={san} type="button" className={`small-btn${i === 0 ? ' primary' : ''}`} onClick={() => choose(san)}>
                    {san}
                  </button>
                ))}
              </div>
            ) : (
              sheet.left.length > 0 && <p className="sheet-error">{Lv('Από εδώ και κάτω δεν ταιριάζουν: {left}', 'From here on these do not fit: {left}', { left: sheet.left.slice(0, 12).join(' ') })}</p>
            )}
            <MoveInput fen={pos.fen()} ready resetKey={`${at}`} onPreview={onPreview} onMove={(uci) => choose(pos.san(pos.parseUci(uci)))} />
            <div className="sheet-picks">
              <button type="button" className="small-btn" disabled={at >= sheet.boxes.length} onClick={() => shift(1)}>
                {L('Λείπει μια κίνηση εδώ', 'A move is missing here')}
              </button>
              <button type="button" className="small-btn" disabled={at >= sheet.boxes.length} onClick={() => shift(-1)}>
                {L('Αυτό δεν είναι κίνηση', 'This is not a move')}
              </button>
            </div>
          </div>
        )}
      </div>
    </Dialog>
  );
}
