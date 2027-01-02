import { useEffect, useState } from 'react';
import { Position, START_FEN } from '../../core/chess.ts';
import type { Game } from '../../core/game.ts';
import { parseGames } from '../../core/pgn.ts';
import type { BookHit, BookLine, BookPosition, PersonalBook } from '../../core/assistant/personalBook.ts';
import { api } from '../api.ts';
import { Board } from '../components/Board.tsx';
import { useOpeningAnalysis } from '../components/OpeningAnalysis.tsx';
import { L, fmtNum } from '../i18n.ts';
import { useApp, type Tab } from '../store.ts';
import { assistantError } from './assistantText.ts';
import { moveLabel, notation } from './moveLabel.ts';
import { PreviewBoard } from './ReferencePanel.tsx';
import { tobyPercent } from './TobyReplies.tsx';
import './comparison.css';
import './personalBook.css';

const url = '/api/assistant/personal-book';
type BookTab = Extract<Tab, { kind: 'personalBook' }>;
type Preview = { game: Game; ply: number; hit: BookHit; limit: number };

function results(games: BookHit[]) {
  const wins = games.filter(g => g.result === (g.side === 'white' ? '1-0' : '0-1')).length;
  const draws = games.filter(g => g.result === '1/2-1/2').length;
  const unknown = games.filter(g => g.result === '*').length;
  return '+' + wins + ' =' + draws + ' −' + (games.length - wins - draws - unknown) + (unknown ? ' ?' + unknown : '');
}

function BookTable({ data, fen, selected, select, active, ownOnly }: {
  data?: BookPosition; fen: string; selected: string; select: (uci: string) => void; active: boolean; ownOnly: boolean;
}) {
  const moves = data?.moves ?? [];
  const analysis = useOpeningAnalysis(fen, moves.map(move => move.uci), { active, initiallyEnabled: true });
  if (!data || !moves.length) return null;
  const { references } = data;
  const total = moves.reduce((sum, move) => sum + move.games.length, 0);
  const pos = Position.fromFen(fen);
  const prefix = pos.fullmove + (pos.turn === 0 ? '.' : '…');
  return <>
    {analysis.controls}
    <div className="opening-table">
      <table className="data-table compact personal-book-table">
        <thead><tr>
          <th>{L('Κίνηση', 'Move')}</th>
          <th className="num">{L('Παρτίδες', 'Games')}</th>
          <th className="num">{ownOnly ? L('Προσωπική συχνότητα', 'Personal frequency') : L('Συχνότητα', 'Frequency')}</th>
          {references.map(db => <th key={db.name} className="num" title={db.name}>
            {db.name}
          </th>)}
          {analysis.headers}
          <th>{L('Αποτελέσματα', 'Results')}</th>
        </tr></thead>
        <tbody>{moves.map(move => <tr key={move.uci} className={selected === move.uci ? 'selected' : ''}>
          <td><button type="button" onClick={() => select(move.uci)} aria-pressed={selected === move.uci}>
            {prefix}{notation(move.san)}
          </button></td>
          <td className="num">{move.games.length}/{total}</td>
          <td className="num">{tobyPercent(move.games.length / total)}</td>
          {references.map(db => {
            const count = db.counts[move.uci] ?? 0;
            return <td key={db.name} className="num" title={db.total ? fmtNum(count) + ' / ' + fmtNum(db.total) : undefined}>
              {db.total ? tobyPercent(count / db.total) : '—'}
            </td>;
          })}
          {analysis.cells(move.uci)}
          <td>{results(move.games)}</td>
        </tr>)}</tbody>
      </table>
    </div>
  </>;
}

export function PersonalBookWindow({ tab, active }: { tab: BookTab; active: boolean }) {
  const library = useApp(state => state.library);
  const settings = useApp(state => state.settings);
  const [book, setBook] = useState<PersonalBook>();
  const [names, setNames] = useState(tab.names ?? []);
  const [input, setInput] = useState('');
  const [path, setPath] = useState([tab.fen ?? START_FEN]);
  const fen = path.at(-1)!;
  const [ownOnly, setOwnOnly] = useState(true);
  const [selected, setSelected] = useState('');
  const [refs, setRefs] = useState<string[]>();
  const [data, setData] = useState<BookPosition>();
  const [preview, setPreview] = useState<Preview>();
  const [limit, setLimit] = useState(0);
  const [page, setPage] = useState<'board' | 'controls'>('controls');
  const [flipped, setFlipped] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(false);
  const databases = library.filter(db => db.games > 0).sort((a,b) => b.games - a.games);
  const defaultRefs = databases.filter(db => db.games > 0).sort((a, b) => b.games - a.games).slice(0, 3);
  const refsKey = (refs ?? (defaultRefs.length ? defaultRefs : databases.slice(0, 3)).map(db => db.id))
    .filter(id => databases.some(db => db.id === id)).join(',');
  const run = async (action: () => Promise<void>) => {
    setBusy(true);
    setError('');
    try { await action(); } catch (err) { setError(assistantError(err)); }
    finally { setBusy(false); }
  };
  const load = (selectedNames?: string[]) => run(async () => {
    const next = await api.post<PersonalBook>(url, { names: selectedNames });
    setBook(next);
    setNames(next.names);
    setPreview(undefined);
  });
  useEffect(() => { void load(tab.names); }, [tab.id]);
  useEffect(() => {
    if (!book) return;
    const controller = new AbortController();
    setData(undefined);
    setPreview(undefined);
    setLoading(true);
    api.post<BookPosition>(url + '/position', { id: book.id, fen, ownOnly, refs: refsKey ? refsKey.split(',') : [] },
      { signal: controller.signal }).then(result => {
      if (!controller.signal.aborted) {
        setData(result);
        setSelected(previous => result.moves.some(move => move.uci === previous) ? previous : result.moves[0]?.uci ?? '');
      }
    }).catch(err => { if (!controller.signal.aborted) setError(assistantError(err)); })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [book?.id, fen, ownOnly, refsKey]);
  const current = data?.fen === fen ? data : undefined;
  const move = current?.moves.find(item => item.uci === selected);
  const jump = (next: string[]) => {
    setError('');
    setPreview(undefined);
    setPath(next);
  };
  const play = (uci: string) => {
    const pos = Position.fromFen(fen);
    const legal = pos.parseUci(uci);
    if (!legal || !pos.legalMoves().includes(legal)) return;
    pos.makeMove(legal);
    jump([...path, pos.fen()]);
  };
  const openGame = (hit: BookHit) => run(async () => {
    const result = await api.post<{ pgn: string; ply: number; limit: number }>(url + '/game', { id: book!.id, gameId: hit.id, fen });
    const parsed = parseGames(result.pgn)[0];
    if (!parsed || parsed.error) throw Error('Invalid game.');
    setPreview({ game: parsed.game, ply: result.ply, hit, limit: result.limit });
    setLimit(Math.min(result.limit, result.ply));
    setPage('board');
  });
  const changeLines = (remove?: string) => run(async () => {
    const lines = remove ? await api.del<BookLine[]>(url + '/lines/' + remove, { id: book!.id }) :
      await api.post<BookLine[]>(url + '/lines', { id: book!.id, gameId: preview!.hit.id, fen, ply: limit });
    setBook({ ...book!, lines });
    setPreview(undefined);
    setPage('controls');
  });
  const playerOptions = [...new Set([...(book?.players ?? []), ...names])];
  const selectedRefs = refsKey ? refsKey.split(',') : [];
  return <div className="zc-window personal-book" data-page={page}>
    <div className="zc-mobile">
      <button type="button" aria-pressed={page === 'board'} onClick={() => setPage('board')}>{L('Σκακιέρα', 'Board')}</button>
      <button type="button" aria-pressed={page === 'controls'} onClick={() => setPage('controls')}>{L('Επιλογές', 'Controls')}</button>
    </div>
    <div className="zc-stage">
      {preview ? <PreviewBoard key={preview.hit.id} preview={preview} back={() => { setPreview(undefined); setPage('controls'); }} /> :
        <div className="zc-board">
          <div className="zc-caption">{Position.fromFen(fen).turn === 0 ? L('Παίζουν τα λευκά', 'White to move') : L('Παίζουν τα μαύρα', 'Black to move')}</div>
          <div className="zc-diagram" data-fen={fen}>
            <Board fen={fen} movable="none" orientation={flipped ? 'black' : 'white'}
              theme={settings?.boardTheme} pieceSet={settings?.pieceSet} coordinates={settings?.showCoordinates ?? true} />
          </div>
          <div className="zc-navigation">
            <button type="button" disabled={busy || fen === START_FEN} onClick={() => jump([START_FEN])}>{L('Αρχική θέση', 'Initial position')}</button>
            <button type="button" disabled={busy || path.length < 2} onClick={() => jump(path.slice(0, -1))}>{L('Πίσω', 'Back')}</button>
            <button type="button" onClick={() => setFlipped(!flipped)}>{L('Περιστροφή σκακιέρας', 'Flip board')}</button>
          </div>
        </div>}
    </div>
    <div className="zc-controls">
      {error && <span role="alert">{error}</span>}
      {!book && <button type="button" disabled={busy} onClick={() => void load(tab.names)}>
        {busy ? L('Φόρτωση…', 'Loading…') : L('Επαναφόρτωση', 'Reload book')}
      </button>}
      {book && <>
        <details>
          <summary>{L('Παίκτες', 'Players')} · {book.names.join(', ')}</summary>
          <select multiple value={names} aria-label={L('Παίκτες', 'Players')} disabled={busy}
            onChange={event => setNames([...event.target.selectedOptions].map(option => option.value))}>
            {playerOptions.map(name => <option key={name}>{name}</option>)}
          </select>
          <div className="zc-row">
            <input value={input} placeholder={L('Όνομα παίκτη', 'Player name')} onChange={event => setInput(event.target.value)} />
            <button type="button" disabled={!input.trim()} onClick={() => {
              setNames([...new Set([...names, input.trim()])]);
              setInput('');
            }}>{L('Προσθήκη', 'Add')}</button>
            <button type="button" disabled={busy || !names.length} onClick={() => void load(names)}>{L('Εφαρμογή', 'Apply')}</button>
          </div>
        </details>
        <div className="opening-path">
          <strong>{book.total} {L('Παρτίδες', 'Games')}</strong>
          <span>{book.duplicates} {book.duplicates === 1 ? L('Διπλότυπο', 'Duplicate') : L('Διπλότυπα', 'Duplicates')}</span>
          {book.skipped > 0 && <span>{book.skipped} {L('Παραλείφθηκαν', 'Skipped')}</span>}
          <button type="button" disabled={busy} onClick={() => void load(book.names)}>{L('Επαναφόρτωση', 'Reload book')}</button>
        </div>
        <details>
          <summary>{L('Βάσεις αναφοράς', 'Reference databases')} · {selectedRefs.length}/3</summary>
          <select multiple value={selectedRefs} aria-label={L('Βάσεις αναφοράς', 'Reference databases')}
            disabled={busy} onChange={event => setRefs([...event.target.selectedOptions].map(option => option.value).slice(0, 3))}>
            {databases.map(db => <option key={db.id} value={db.id}>{db.name}</option>)}
          </select>
        </details>
        <details>
          <summary>{L('Γραμμές ανοίγματος', 'Opening lines')} · {book.lines.length}</summary>
          {book.lines.map(line => <div key={line.id} className="personal-book-line">
            <div>{line.owner} · {line.title} · {line.source}</div>
            <span>{line.moves.map((san, i) => (i % 2 ? '' : (i / 2 + 1) + '.') + notation(san)).join(' ')}</span>
            <button type="button" disabled={busy} onClick={() => {
              if (window.confirm(L('Να αφαιρεθεί αυτή η γραμμή;', 'Remove this opening line?'))) void changeLines(line.id);
            }}>{L('Αφαίρεση', 'Remove')}</button>
          </div>)}
        </details>
        <label className="book-filter">
          <input type="checkbox" checked={ownOnly} disabled={busy} onChange={event => setOwnOnly(event.target.checked)} />
          {L('Μόνο οι κινήσεις μου', 'Only my moves')}
        </label>
        {loading && <span role="status">{L('Φόρτωση…', 'Loading…')}</span>}
        {current && !current.moves.length && <span>{!book.total ? L('Δεν βρέθηκαν παρτίδες για αυτά τα ονόματα.', 'No games for these names.') :
          !current.matches ? L('Αυτή η θέση δεν εμφανίστηκε στις παρτίδες σου.', 'This position did not occur in your games.') :
          !current.continuations ? L('Δεν καταγράφηκε συνέχεια.', 'No continuation recorded.') :
          L('Εδώ έπαιξαν μόνο οι αντίπαλοί σου.', 'Only your opponents moved here.')}</span>}
        <BookTable data={current} fen={fen} ownOnly={ownOnly} active={active} selected={selected}
          select={uci => { setSelected(uci); setPreview(undefined); }} />
        {move && <>
          <button className="primary" type="button" disabled={busy} onClick={() => play(move.uci)}>
            {L('Συνέχεια', 'Continuation')} · {notation(move.san)}
          </button>
          <div className="personal-book-games">
            {move.games.map(hit => <button key={hit.id} type="button" disabled={busy} aria-pressed={hit.id === preview?.hit.id}
              onClick={() => void openGame(hit)}>
              <strong>{hit.title} · {hit.result}</strong>
              <span>{hit.opening.map(notation).join(' ')}</span>
              <small>{hit.source} · {L('Ημικίνηση', 'Half-move')} {hit.ply} · {hit.side === 'white' ? L('Λευκά', 'White') : L('Μαύρα', 'Black')}</small>
            </button>)}
          </div>
          {preview && preview.limit > 0 && <div className="personal-book-line">
            <label>{L('Τελευταία ημικίνηση της γραμμής', 'Last half-move of the opening line')}
              <select value={limit} onChange={event => setLimit(Number(event.target.value))}>
                {preview.game.mainline().slice(0, preview.limit).map(node => <option key={node.ply} value={node.ply}>{moveLabel(node)}</option>)}
              </select>
            </label>
            <button type="button" disabled={busy} onClick={() => void changeLines()}>{L('Αποθήκευση γραμμής', 'Save opening line')}</button>
          </div>}
        </>}
      </>}
    </div>
  </div>;
}
