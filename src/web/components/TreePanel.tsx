/**
 * "Reference": moves played in this position from the reference database
 * (games, results, Elo, performance, year) and below them the games reaching
 * it, sorted with recent high-rated games first. Alternatively: Polyglot book (select, swap, and remove here
 * in the "Book" tab, not in Settings). Shows online tablebase with few pieces.
 */
import { useEffect, useMemo, useState } from 'react';
import { ArrowDown, ArrowUp, ListTree, ListOrdered, BookOpen, FolderOpen, X, DatabaseZap } from 'lucide-react';
import { Position } from '../../core/chess.ts';
import { INDEX_MAX_PLY_WHOLE, nextIndexDepth } from '../../core/indexDepth.ts';
import { api, isAbortError, onServerEvent, pickFiles, type DbInfo, type TreeMoveInfo } from '../api.ts';
import { L, fmtNum } from '../i18n.ts';
import { reportError, useApp } from '../store.ts';
import { ReindexDialog } from './DbTools.tsx';
import { displaySan, type NotationStyle } from './Notation.tsx';
import { useOpeningAnalysis, useOpeningReference } from './OpeningAnalysis.tsx';
import { tobyPercent } from '../assistant/TobyReplies.tsx';
import { openPersonalBook } from '../assistant/personalBook.ts';
import { TreeLruCache, shouldFetchPositionGames, treeCacheKey } from './treeCache.ts';
import {
  DEFAULT_TREE_SORT,
  nextRefSort,
  nextTreeSort,
  serverRefSortOf,
  sortRefGames,
  sortTreeMoves,
  type RefSort,
  type RefSortCol,
  type TreeSort,
  type TreeSortCol,
} from './treeSort.ts';

interface Props {
  fen: string;
  style: NotationStyle;
  dbId: string | null;
  onDbChange: (id: string) => void;
  onPlay: (uci: string) => void;
  onShowGames?: (dbId: string, fen: string) => void;
  /** double-click on a game in the list */
  onOpenGame?: (dbId: string, gameId: number) => void;
}

interface TreeResponse {
  indexed: boolean;
  stale?: boolean;
  total: number;
  moves: TreeMoveInfo[];
  maxPly?: number;
}

interface RefGame {
  id: number;
  white: string;
  black: string;
  welo: number;
  belo: number;
  result: number;
  date: number;
  event: string;
  /** upcoming moves of the game from this position (SAN) */
  next: string[];
}

interface BookResponse {
  configured: boolean;
  name?: string;
  moves: Array<{ uci: string; san: string; weight: number; pct: number }>;
}

interface TablebaseResponse {
  category: string;
  dtz: number | null;
  dtm: number | null;
  moves: Array<{ uci: string; san: string; category: string; dtz: number | null; dtm: number | null }>;
}

const RESULTS = ['*', '1-0', '½-½', '0-1'];
const surname = (name: string) => name.split(',')[0] || '?';
const treeClientCache = new TreeLruCache<TreeResponse>(128);
const gamesClientCache = new TreeLruCache<{ total: number; games: RefGame[] }>(128);

export function ScoreBar({ w, d, l }: { w: number; d: number; l: number }) {
  const t = w + d + l || 1;
  const pw = (w / t) * 100;
  const pd = (d / t) * 100;
  const pl = 100 - pw - pd;
  return (
    <div className="scorebar" title={`+${w} =${d} −${l}`}>
      <div className="sb-w" style={{ width: `${pw}%` }}>{pw >= 14 ? `${Math.round(pw)}%` : ''}</div>
      <div className="sb-d" style={{ width: `${pd}%` }}>{pd >= 14 ? `${Math.round(pd)}%` : ''}</div>
      <div className="sb-l" style={{ width: `${pl}%` }}>{pl >= 14 ? `${Math.round(pl)}%` : ''}</div>
    </div>
  );
}

export function TreePanel({ fen, style, dbId, onDbChange, onPlay, onShowGames, onOpenGame }: Props) {
  const library = useApp((s) => s.library);
  const settings = useApp((s) => s.settings);
  const saveSettings = useApp((s) => s.saveSettings);
  const [source, setSource] = useState<'db' | 'book'>('db');
  const [bookState, setBook] = useState<{ fen: string; data: BookResponse } | null>(null);
  const [treeState, setTreeState] = useState<{ fen: string; dbId: string; data: TreeResponse } | null>(null);
  const [games, setGames] = useState<{ total: number; games: RefGame[] } | null>(null);
  const [treeSort, setTreeSort] = useState<TreeSort>(DEFAULT_TREE_SORT);
  const [refSort, setRefSort] = useState<RefSort | null>(null);
  const [tb, setTb] = useState<TablebaseResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [treeLoading, setTreeLoading] = useState(false);
  const [gamesLoading, setGamesLoading] = useState(false);
  const [reindexTarget, setReindexTarget] = useState<{ db: DbInfo; suggested?: number } | null>(null);
  const [dbRev, setDbRev] = useState(0);
  const book = bookState?.fen === fen ? bookState.data : null;
  const loading = treeLoading || gamesLoading;

  const eligibleDbs = library.filter((d) => d.games > 0 && d.busy?.kind !== 'convert');
  const effectiveDb =
    dbId && library.some((d) => d.id === dbId)
      ? dbId
      : ([...eligibleDbs].sort((a, b) => b.games - a.games)[0]?.id ?? null);
  const effectiveEntry = effectiveDb ? library.find((d) => d.id === effectiveDb) ?? null : null;
  const tree = treeState?.fen === fen && treeState.dbId === effectiveDb ? treeState.data : null;
  const moves = source === 'db' ? tree?.moves : book?.moves;
  const analysis = useOpeningAnalysis(fen, moves?.map(move => move.uci) ?? []);
  const bookReference = useOpeningReference(source === 'book' && analysis.show ? effectiveDb ?? '' : '', fen);
  const totalMoves = tree?.moves.reduce((sum, move) => sum + move.games, 0) ?? 0;
  const effectiveBusy = Boolean(effectiveEntry?.busy);
  const effectiveGames = effectiveEntry?.games ?? 0;
  const effectiveStale = Boolean(effectiveEntry?.indexStale);

  useEffect(() => {
    return onServerEvent('db', (d: { id?: string }) => {
      if (!d?.id) return;
      treeClientCache.deleteByPrefix(`${d.id}\0`);
      gamesClientCache.deleteByPrefix(`${d.id}\0`);
      if (d.id === effectiveDb) setDbRev((v) => v + 1);
    });
  }, [effectiveDb]);
  const openReindex = (db: DbInfo, suggested?: number) => {
    if (dbId !== db.id) onDbChange(db.id);
    setReindexTarget({ db, suggested });
  };
  const pieces = useMemo(() => {
    try {
      const p = Position.fromFen(fen);
      let n = 0;
      for (let sq = 0; sq < 128; sq++) if (!(sq & 0x88) && p.board[sq]) n++;
      return n;
    } catch {
      return 32;
    }
  }, [fen]);

  // Effect 1: Opening tree (or Polyglot book) + optional online tablebase
  useEffect(() => {
    let alive = true;
    const ac = new AbortController();
    setError(null);

    const cacheKey = source === 'db' && effectiveDb ? treeCacheKey(effectiveDb, effectiveGames, effectiveStale, fen) : '';
    const cached = cacheKey && !effectiveBusy ? treeClientCache.get(cacheKey) : undefined;
    if (cached && effectiveDb) {
      setTreeState({ fen, dbId: effectiveDb, data: cached });
      setTreeLoading(false);
      if (settings?.onlineLookups && pieces <= 7) {
        void api
          .get<TablebaseResponse | null>(`/api/online/tablebase?fen=${encodeURIComponent(fen)}`, { signal: ac.signal })
          .then((r) => alive && setTb(r))
          .catch(() => {});
      } else {
        setTb(null);
      }
      return () => {
        alive = false;
        ac.abort();
      };
    }

    const t = setTimeout(async () => {
      setTreeLoading(true);
      try {
        if (source === 'db') {
          if (!effectiveDb) {
            setTreeState(null);
            setGames(null);
            return;
          }
          const r = await api.post<TreeResponse>(`/api/db/${effectiveDb}/tree`, { fen }, { signal: ac.signal });
          if (!alive) return;
          setTreeState({ fen, dbId: effectiveDb, data: r });
          if (cacheKey && r.indexed && !r.stale && !effectiveBusy) treeClientCache.set(cacheKey, r);
        } else {
          const r = await api.get<BookResponse>(`/api/book?fen=${encodeURIComponent(fen)}`, { signal: ac.signal });
          if (alive) setBook({ fen, data: r });
        }
        if (settings?.onlineLookups && pieces <= 7) {
          const r = await api
            .get<TablebaseResponse | null>(`/api/online/tablebase?fen=${encodeURIComponent(fen)}`, { signal: ac.signal })
            .catch((err) => {
              if (isAbortError(err)) throw err;
              return null;
            });
          if (alive) setTb(r);
        } else if (alive) setTb(null);
      } catch (e) {
        if (alive && !isAbortError(e)) setError((e as Error).message);
      } finally {
        if (alive) setTreeLoading(false);
      }
    }, 30);
    return () => {
      alive = false;
      clearTimeout(t);
      ac.abort();
    };
  }, [fen, source, effectiveDb, effectiveBusy, effectiveGames, effectiveStale, dbRev, pieces, settings?.onlineLookups, settings?.bookPath]);

  const serverSort = useMemo(() => serverRefSortOf(refSort), [refSort]);
  const serverSortKey = serverSort ? `${serverSort.col}:${serverSort.desc ? 'd' : 'a'}` : '';

  // Effect 2: Reference games for the current position (re-runs independently when server sort changes, without refetching /tree)
  useEffect(() => {
    if (source !== 'db' || !effectiveDb) {
      setGames(null);
      setGamesLoading(false);
      return;
    }
    if (!treeState || treeState.fen !== fen || treeState.dbId !== effectiveDb) return;
    if (!shouldFetchPositionGames(treeState.data)) {
      setGames(null);
      setGamesLoading(false);
      return;
    }
    const baseKey = treeCacheKey(effectiveDb, effectiveGames, effectiveStale, fen);
    const gamesKey = `${baseKey}\0${serverSortKey}`;
    const cached = !effectiveBusy ? gamesClientCache.get(gamesKey) : undefined;
    if (cached) {
      setGames(cached);
      setGamesLoading(false);
      return;
    }
    let alive = true;
    const ac = new AbortController();
    setGamesLoading(true);
    void api
      .post<{ total: number; games: RefGame[] }>(
        `/api/db/${effectiveDb}/position-games`,
        {
          fen,
          limit: 40,
          deep: false,
          ...(serverSort ? { sort: serverSort } : {}),
        },
        { signal: ac.signal },
      )
      .then((g) => {
        if (!alive) return;
        setGames(g);
        if (!treeState.data.stale && !effectiveBusy && g) gamesClientCache.set(gamesKey, g);
      })
      .catch((err) => {
        if (alive && !isAbortError(err)) setGames(null);
      })
      .finally(() => {
        if (alive) setGamesLoading(false);
      });
    return () => {
      alive = false;
      ac.abort();
    };
  }, [fen, source, effectiveDb, effectiveBusy, effectiveGames, effectiveStale, treeState, serverSort, serverSortKey]);

  /** Polyglot book: file picker dialog (empty = detach; file stays on disk). */
  const chooseBook = async () => {
    const p = (await pickFiles('book').catch(() => []))[0];
    if (p) await saveSettings({ bookPath: p }).catch(reportError);
  };
  const removeBook = () => void saveSettings({ bookPath: '' }).catch(reportError);

  const pos = useMemo(() => {
    try {
      return Position.fromFen(fen);
    } catch {
      return Position.start();
    }
  }, [fen]);

  /** Numbered moves from the position (e.g. "7.Nc3 d6 8.h3"). */
  const lineText = (sans: string[]) => {
    let n = pos.fullmove;
    let white = pos.turn === 0;
    return sans
      .map((s, i) => {
        const t = (white ? `${n}.` : i === 0 ? `${n}...` : '') + displaySan(s, style);
        if (!white) n++;
        white = !white;
        return t;
      })
      .join(' ');
  };

  const totalW = tree ? tree.moves.reduce((a, m) => a + m.w, 0) : 0;
  const totalD = tree ? tree.moves.reduce((a, m) => a + m.d, 0) : 0;
  const totalL = tree ? tree.moves.reduce((a, m) => a + m.l, 0) : 0;
  const sortedMoves = useMemo(() => (tree ? sortTreeMoves(tree.moves, treeSort) : []), [tree, treeSort]);
  const sortedGames = useMemo(() => (games ? sortRefGames(games.games, refSort) : []), [games, refSort]);
  const posPly = (pos.fullmove - 1) * 2 + pos.turn;
  const beyondIndex = Boolean(
    tree?.indexed && tree.maxPly && tree.maxPly < INDEX_MAX_PLY_WHOLE && posPly >= tree.maxPly && !tree.moves.length && tree.total === 0,
  );

  const treeHeader = (col: TreeSortCol, label: string, opts?: { num?: boolean; title?: string }) => {
    const active = treeSort.col === col;
    return (
      <th
        className={`sortable${opts?.num ? ' num' : ''}${active ? ' sorted' : ''}`}
        aria-sort={active ? (treeSort.desc ? 'descending' : 'ascending') : 'none'}
        title={opts?.title ?? L('Ταξινόμηση', 'Sort')}
        onClick={() => setTreeSort((cur) => nextTreeSort(cur, col))}
      >
        <span className="th-sort">
          <span>{label}</span>
          {active && (treeSort.desc ? <ArrowDown size={11} aria-hidden /> : <ArrowUp size={11} aria-hidden />)}
        </span>
      </th>
    );
  };

  const refHeader = (col: RefSortCol, label: string, opts?: { num?: boolean; title?: string }) => {
    const active = refSort?.col === col;
    return (
      <th
        className={`sortable${opts?.num ? ' num' : ''}${active ? ' sorted' : ''}`}
        aria-sort={active ? (refSort.desc ? 'descending' : 'ascending') : 'none'}
        title={opts?.title ?? L('Ταξινόμηση', 'Sort')}
        onClick={() => setRefSort((cur) => nextRefSort(cur, col))}
      >
        <span className="th-sort">
          <span>{label}</span>
          {active && (refSort.desc ? <ArrowDown size={11} aria-hidden /> : <ArrowUp size={11} aria-hidden />)}
        </span>
      </th>
    );
  };

  return (
    <div className="panel tree-panel">
      <div className="tree-head">
        <div className="seg">
          <button className={source === 'db' ? 'on' : ''} onClick={() => setSource('db')} title={L('Από τη βάση αναφοράς', 'From the reference database')}>
            <ListTree size={14} /> {L('Βάση', 'Database')}
          </button>
          <button className={source === 'book' ? 'on' : ''} onClick={() => setSource('book')} title={L('Βιβλίο ανοιγμάτων (Polyglot)', 'Opening book (Polyglot)')}>
            <BookOpen size={14} /> {L('Βιβλίο', 'Book')}
          </button>
        </div>
        {!pos.chess960 && <button type="button" className="kb-btn ghost sm" onClick={() => openPersonalBook(fen)}
          title={L('Προσωπικό βιβλίο ανοιγμάτων', 'Personal opening book')}>
          {L('Το βιβλίο μου', 'My book')}
        </button>}
        {(source === 'db' || analysis.show) && (
          <select value={effectiveDb ?? ''} onChange={(e) => onDbChange(e.target.value)} title={L('Βάση αναφοράς', 'Reference database')}>
            {library
              .filter((d) => !d.busy || d.id === effectiveDb || d.busy.kind === 'index')
              .map((d: DbInfo) => (
                <option key={d.id} value={d.id}>
                  {d.name} ({fmtNum(d.games)})
                  {d.busy ? ` · ${d.busy.kind === 'index' ? L('Ευρετήριο…', 'Indexing…') : L('ενημέρωση…', 'updating…')}` : ''}
                </option>
              ))}
          </select>
        )}
        {source === 'db' && effectiveEntry && !effectiveEntry.busy && (
          <button
            className="link-btn"
            onClick={() => openReindex(effectiveEntry)}
            title={L('Αλλαγή βάθους / ανακατασκευή ευρετηρίου θέσεων…', 'Change position index depth / rebuild…')}
          >
            <DatabaseZap size={14} />{' '}
            {tree?.indexed && tree.maxPly
              ? tree.maxPly >= INDEX_MAX_PLY_WHOLE
                ? L('Ευρετήριο: Όλη', 'Index: Full')
                : L(`Ευρετήριο: ${Math.round(tree.maxPly / 2)} κιν.`, `Index: ${Math.round(tree.maxPly / 2)} mv`)
              : L('Ευρετήριο…', 'Index…')}
          </button>
        )}
        {source === 'db' && tree && effectiveDb && onShowGames && tree.total > 0 && (
          <button className="link-btn" onClick={() => onShowGames(effectiveDb, fen)} title={L('Όλες οι παρτίδες της θέσης στο παράθυρο της βάσης', 'All games of this position in the database window')}>
            <ListOrdered size={14} /> {fmtNum(tree.total)} {L('παρτίδες', 'games')}
          </button>
        )}
        {source === 'book' && book?.configured && (
          <>
            <span className="book-name" title={settings?.bookPath}>
              {book.name}
            </span>
            <button className="link-btn" onClick={() => void chooseBook()} title={L('Άλλο βιβλίο Polyglot (.bin)', 'Another Polyglot book (.bin)')}>
              <FolderOpen size={14} /> {L('Αλλαγή…', 'Change…')}
            </button>
            <button className="link-btn" onClick={removeBook} title={L('Αφαίρεση βιβλίου (το αρχείο μένει στον δίσκο)', 'Remove book (the file stays on disk)')}>
              <X size={14} /> {L('Αφαίρεση', 'Remove')}
            </button>
          </>
        )}
        {loading && <span className="spinner" />}
      </div>
      {error && <div className="error-text">{error}</div>}
      {source === 'db' && tree && !tree.indexed && (
        <div className="muted small">
          {L('Η βάση δεν έχει ευρετήριο θέσεων.', 'This database has no position index.')}
          {effectiveEntry && !effectiveEntry.busy && (
            <>
              {' '}
              <button className="link-btn" onClick={() => openReindex(effectiveEntry)}>
                {L('Δημιουργία…', 'Build…')}
              </button>
            </>
          )}
        </div>
      )}
      {source === 'db' && (tree?.stale || effectiveBusy) && <div className="muted small">{L('Το ευρετήριο ενημερώνεται…', 'Index is being updated…')}</div>}
      {analysis.controls}
      {bookReference.unavailable && <small>{L('Δεν υπάρχει ευρετήριο θέσεων.', 'No position index.')}</small>}
      {source === 'db' && tree && (
        <div className="opening-table">
        <table className="tree-table">
          <thead>
            <tr>
              {treeHeader('move', L('Κίνηση', 'Move'))}
              {treeHeader('games', L('Παρτίδες', 'Games'), { num: true })}
              {analysis.show && <th className="num">{L('Συχνότητα', 'Frequency')}</th>}
              {analysis.headers}
              {treeHeader('results', L('Αποτελέσματα', 'Results'))}
              {treeHeader('score', L('Βαθμ.', 'Score'), { num: true })}
              {treeHeader('elo', 'Elo', { num: true, title: L('Μέσο Elo όσων έπαιξαν την κίνηση', 'Average rating of players') })}
              {treeHeader('perf', 'Perf', { num: true, title: L('Επίδοση', 'Performance') })}
              {treeHeader('year', L('Έτος', 'Year'), { num: true, title: L('Τελευταία φορά που παίχτηκε', 'Last played') })}
            </tr>
          </thead>
          <tbody>
            {sortedMoves.map((m) => (
              <tr key={m.uci} onClick={() => onPlay(m.uci)}>
                <td className="tree-move">{displaySan(m.san, style)}</td>
                <td className="num">{fmtNum(m.games)}</td>
                {analysis.show && <td className="num">{tobyPercent(m.games / totalMoves)}</td>}
                {analysis.cells(m.uci)}
                <td>
                  <ScoreBar w={m.w} d={m.d} l={m.l} />
                </td>
                <td className="num">{m.w + m.d + m.l ? `${Math.round(m.score * 100)}%` : ''}</td>
                <td className="num">{m.elo || ''}</td>
                <td className="num">{m.perf || ''}</td>
                <td className="num">{m.year || ''}</td>
              </tr>
            ))}
            {tree.moves.length > 0 && (
              <tr className="total">
                <td>Σ</td>
                <td className="num">{fmtNum(totalMoves)}</td>
                {analysis.show && <td colSpan={1 + analysis.columns} />}
                <td>
                  <ScoreBar w={totalW} d={totalD} l={totalL} />
                </td>
                <td colSpan={4} />
              </tr>
            )}
            {!tree.moves.length && tree.indexed && (
              <tr>
                <td colSpan={7} className="muted small">
                  {tree.total > 0 ? (
                    L('Η θέση είναι τελική σε όλες τις παρτίδες.', 'This position ends all games.')
                  ) : beyondIndex && tree.maxPly ? (
                    <>
                      {L(
                        `Το ευρετήριο της βάσης φτάνει έως την κίνηση ${Math.floor(tree.maxPly / 2)} (${tree.maxPly} ημικινήσεις).`,
                        `Position index covers up to move ${Math.floor(tree.maxPly / 2)} (${tree.maxPly} plies).`,
                      )}
                      {effectiveEntry && !effectiveEntry.busy && (
                        <>
                          {' '}
                          <button
                            className="link-btn"
                            onClick={() => openReindex(effectiveEntry, nextIndexDepth(Math.max(tree.maxPly! + 1, posPly + 1)))}
                          >
                            {L('Ανακατασκευή σε μεγαλύτερο βάθος…', 'Rebuild deeper…')}
                          </button>
                        </>
                      )}
                    </>
                  ) : (
                    L('Καμία παρτίδα της βάσης δεν φτάνει σε αυτή τη θέση.', 'No game in this database reaches this position.')
                  )}
                </td>
              </tr>
            )}
          </tbody>
        </table>
        </div>
      )}
      {source === 'db' && effectiveDb && games && games.games.length > 0 && (
        <div className="ref-games">
          <div className="ref-head">
            {L('Παρτίδες της θέσης', 'Games with this position')}{' '}
            <span className="muted">
              · {refSort ? (
                <>
                  <button type="button" className="link-btn" onClick={() => setRefSort(null)}>
                    {L('Επαναφορά ταξινόμησης', 'Reset sort')}
                  </button>
                  {' · '}
                </>
              ) : (
                `${L('πρώτα οι πρόσφατες με παίκτες 2400+', 'recent 2400+ games first')} · `
              )}
              {L('διπλό κλικ για άνοιγμα', 'double-click to open')}
            </span>
          </div>
          <table className="tree-table ref-table">
            <thead>
              <tr>
                {refHeader('white', L('Λευκά', 'White'))}
                {refHeader('welo', 'Elo', { num: true, title: L('Elo λευκών', 'White Elo') })}
                {refHeader('black', L('Μαύρα', 'Black'))}
                {refHeader('belo', 'Elo', { num: true, title: L('Elo μαύρων', 'Black Elo') })}
                {refHeader('result', L('Αποτ.', 'Res.'))}
                {refHeader('date', L('Έτος', 'Year'), { num: true })}
                {refHeader('continuation', L('Συνέχεια', 'Continuation'))}
              </tr>
            </thead>
            <tbody>
              {sortedGames.map((g) => (
                <tr key={g.id} onDoubleClick={() => onOpenGame?.(effectiveDb, g.id)} title={`${g.white} – ${g.black}${g.event ? ` · ${g.event}` : ''}`}>
                  <td>{surname(g.white)}</td>
                  <td className="num">{g.welo || ''}</td>
                  <td>{surname(g.black)}</td>
                  <td className="num">{g.belo || ''}</td>
                  <td>{RESULTS[g.result] ?? ''}</td>
                  <td className="num">{Math.floor(g.date / 10000) || ''}</td>
                  <td className="cont">{lineText(g.next)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {source === 'book' && book && !book.configured && (
        <div className="book-empty">
          <p className="muted small">
            {L(
              'Ένα βιβλίο ανοιγμάτων Polyglot (.bin) δείχνει επιλεγμένες κινήσεις για κάθε θέση, π.χ. το ρεπερτόριό σου από άλλο πρόγραμμα. Μπορείς να φτιάξεις ένα και από μια βάση σου («Δημιουργία βιβλίου Polyglot…» στις Βάσεις).',
              'A Polyglot opening book (.bin) shows chosen moves for each position, e.g. your repertoire from another program. You can also create one from one of your databases (“Create Polyglot book…” in Databases).',
            )}
          </p>
          <button className="kb-btn ghost sm" onClick={() => void chooseBook()}>
            <FolderOpen size={14} /> {L('Διάλεξε βιβλίο…', 'Choose book…')}
          </button>
        </div>
      )}
      {source === 'book' && book?.configured && (
        <div className="opening-table">
        <table className="tree-table">
          <thead>
            <tr>
              <th>{L('Κίνηση', 'Move')}</th>
              <th className="num">{L('Βάρος', 'Weight')}</th>
              <th className="num">{L('Βιβλίο', 'Book')} %</th>
              {analysis.show && effectiveDb && <th className="num">{L('Βάση', 'Database')} %</th>}
              {analysis.headers}
            </tr>
          </thead>
          <tbody>
            {book.moves.map((m) => (
              <tr key={m.uci} onClick={() => onPlay(m.uci)}>
                <td className="tree-move">{displaySan(m.san, style)}</td>
                <td className="num">{m.weight}</td>
                <td className="num">{Math.round(m.pct * 100)}%</td>
                {analysis.show && effectiveDb && <td className="num">{bookReference.loading ? '…' : bookReference.frequency(m.uci)}</td>}
                {analysis.cells(m.uci)}
              </tr>
            ))}
            {!book.moves.length && (
              <tr>
                <td colSpan={3} className="muted small">
                  {L('Η θέση δεν υπάρχει στο βιβλίο.', 'Position not in book.')}
                </td>
              </tr>
            )}
          </tbody>
        </table>
        </div>
      )}
      {tb && (
        <div className="tablebase">
          <div className="small">
            <b>Tablebase:</b> {tbCategory(tb.category)}
            {tb.dtm !== null ? ` · DTM ${Math.abs(tb.dtm)}` : ''}
            {tb.dtz !== null ? ` · DTZ ${Math.abs(tb.dtz)}` : ''}
          </div>
          {tb.moves.slice(0, 8).map((m) => (
            <span key={m.uci} className={`tb-move ${m.category}`} onClick={() => onPlay(m.uci)}>
              {displaySan(m.san, style)} <small>{tbCategory(invert(m.category))}</small>
            </span>
          ))}
        </div>
      )}
      <div className="muted tiny">{pos.turn === 0 ? L('Παίζουν τα λευκά', 'White to move') : L('Παίζουν τα μαύρα', 'Black to move')}</div>
      {reindexTarget && <ReindexDialog db={reindexTarget.db} initialMaxPly={reindexTarget.suggested} onClose={() => setReindexTarget(null)} />}
    </div>
  );
}

function invert(c: string): string {
  return c === 'win' ? 'loss' : c === 'loss' ? 'win' : c;
}

function tbCategory(c: string): string {
  switch (c) {
    case 'win':
      return L('νίκη', 'win');
    case 'loss':
      return L('ήττα', 'loss');
    case 'draw':
      return L('ισοπαλία', 'draw');
    case 'cursed-win':
    case 'maybe-win':
      return L('νίκη (50 κιν.)', 'win (50-move)');
    case 'blessed-loss':
    case 'maybe-loss':
      return L('ήττα (50 κιν.)', 'loss (50-move)');
    default:
      return c;
  }
}
