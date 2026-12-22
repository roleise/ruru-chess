/** Παράθυρο βάσης: λίστα παρτίδων, αναζήτηση, παίκτες, τουρνουά, ανοίγματα, στατιστικά. */
import { useCallback, useEffect, useRef, useState } from 'react';
import { Search, FilterX, FilePlus2, Copy, Trash2, RotateCcw, Download, Layers, ListTree, Users, Trophy, BarChart3, Rows3, DatabaseZap, Eraser, BookOpen, Tag, History, Square, X } from 'lucide-react';
import { START_FEN } from '../../core/chess.ts';
import { api, onServerEvent, pickFiles, type ApiError, type GameRow, type SearchCriteria, type ViewSpec } from '../api.ts';
import { L, LT, fmtNum } from '../i18n.ts';
import { newTabId, reportError, useApp, type Tab } from '../store.ts';
import { GameList } from '../components/GameList.tsx';
import { MergeDialog } from '../components/MergeDialog.tsx';
import { MAX_MERGE } from '../../core/merge.ts';
import { SearchDialog, describeFilter, type SearchSpec } from '../components/SearchDialog.tsx';
import { ContextMenu, Dialog, Field, Progress, type MenuItem } from '../components/ui.tsx';
import { GamePreview, OpeningsPane, PlayersPane, RepertoirePane, StatsPane, TournamentsPane, type OpeningLine } from './db/Panes.tsx';
import type { NotationStyle } from '../components/Notation.tsx';
import { openSend } from '../social/social.ts';
import { SOCIAL } from '../../core/features.ts';
import { ReindexDialog } from '../components/DbTools.tsx';
import { NameEditorDialog } from '../components/NameEditorDialog.tsx';
import { MyGamesSyncButton } from '../components/MyGamesSyncButton.tsx';
import { MyGamesAccountsDialog } from '../components/MyGamesAccountsDialog.tsx';
import { MyGamesHistoryDialog } from '../components/MyGamesHistoryDialog.tsx';
import { useMyGamesSync } from '../mygamesSync.ts';
import type { DictName } from '../components/AutocompleteInput.tsx';

type DbTab = Extract<Tab, { kind: 'db' }>;
type Pane = 'games' | 'players' | 'tournaments' | 'openings' | 'repertoire' | 'stats';

export function DatabaseWindow({ tab }: { tab: DbTab }) {
  const dbId = tab.dbId;
  const library = useApp((s) => s.library);
  const settings = useApp((s) => s.settings);
  const openTab = useApp((s) => s.openTab);
  const toast = useApp((s) => s.toast);
  const info = library.find((d) => d.id === dbId);
  const myGamesSync = useMyGamesSync(info?.kind === 'mygames');
  const style: NotationStyle = ((settings?.ui as Record<string, unknown> | undefined)?.notation as NotationStyle) ?? 'figurine';

  const [pane, setPane] = useState<Pane>('games');
  const [myGamesBannerClosed, setMyGamesBannerClosed] = useState(false);
  // «Ανοίγματα»: η γραμμή και το γύρισμα μένουν όταν πας στις «Παρτίδες» και γυρίσεις
  const [opLine, setOpLine] = useState<OpeningLine>([]);
  const [opFlip, setOpFlip] = useState(false);
  const visible = useApp((s) => s.active === tab.id);
  const [search, setSearch] = useState<SearchSpec & { ids?: number[]; label?: string; deep?: boolean }>({ filter: tab.filter ?? {}, fen: tab.fen ?? null });
  const [sort, setSort] = useState<{ col: string; desc: boolean }>({ col: 'id', desc: false });
  const [view, setView] = useState<{ key: string; count: number; posTotal?: number; limited?: boolean } | null>(null);
  const [selected, setSelected] = useState<Set<number>>(new Set());
  // ← / → στη λίστα: κίνηση-κίνηση στην προεπισκόπηση
  const previewStep = useRef<((dir: -1 | 1) => void) | null>(null);
  const [focus, setFocus] = useState<GameRow | null>(null);
  const [loading, setLoading] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const [dialog, setDialog] = useState<null | 'search' | 'copy' | 'reindex' | 'mygames' | 'mygames-history'>(tab.openSearch ? 'search' : null);
  const [nameEditor, setNameEditor] = useState<{ kind?: DictName; from?: string; onDone?: (nextName: string) => void } | null>(null);
  const [menu, setMenu] = useState<{ x: number; y: number; items: MenuItem[] } | null>(null);
  const [copyTarget, setCopyTarget] = useState('');
  /** «Συγχώνευση παρτίδων»: οι επιλεγμένες, με τη σειρά της βάσης */
  const [merge, setMerge] = useState<number[] | null>(null);
  const busy = info?.busy;
  // η βάση εισάγεται: λίστα και παρτίδες ανοίγουν ήδη· αλλαγές, αναζήτηση θέσης και δέντρο μετά το τέλος
  const importing = busy?.kind === 'import';

  // μεγάλες σαρώσεις (θέση, υλικό, ελιγμός): πρόοδος από τον server και ακύρωση
  const [scan, setScan] = useState<{ id: string; label: string; done: number; total: number; slow?: boolean } | null>(null);
  const scanRef = useRef<string | null>(null);
  const lastOk = useRef(search);
  useEffect(() => onServerEvent('scan', (d: { id: string; label: string; done: number; total: number }) => setScan((s) => (s && s.id === d.id ? { ...s, ...d } : s))), []);
  // ακύρωση από τον χρήστη: πίσω στην τελευταία αναζήτηση που ολοκληρώθηκε
  const cancelScan = () => {
    if (scanRef.current) void api.post(`/api/scan/${scanRef.current}/cancel`).catch(() => {});
    setSearch(lastOk.current);
  };

  const loadView = useCallback(async () => {
    if (busy?.kind === 'convert') return;
    // νέα αναζήτηση: η προηγούμενη σάρωση δεν χρειάζεται πια
    if (scanRef.current) void api.post(`/api/scan/${scanRef.current}/cancel`).catch(() => {});
    const scanId = Math.random().toString(36).slice(2);
    scanRef.current = scanId;
    setScan({ id: scanId, label: '', done: 0, total: 0 });
    setLoading(true);
    // χωρίς γνωστή πρόοδο (φίλτρα / ταξινόμηση σε worker): «Ακύρωση» μετά από 1,5 δευτ.
    const slow = setTimeout(() => setScan((s) => (s && s.id === scanId ? { ...s, slow: true } : s)), 1500);
    try {
      const spec: ViewSpec = { filter: search.ids ? { ...search.filter, ids: search.ids } : search.filter, fen: search.fen ?? undefined, sort, deep: search.deep };
      const r = await api.post<{ key: string; count: number; posTotal?: number; limited?: boolean }>(`/api/db/${dbId}/view`, { ...spec, scanId });
      if (scanRef.current === scanId) {
        setView(r);
        lastOk.current = search;
      }
    } catch (e) {
      const status = (e as ApiError).status;
      if (status !== 499) reportError(e);
      // π.χ. αναζήτηση θέσης όσο η βάση εισάγεται: πίσω στην τελευταία λίστα, αλλιώς το μήνυμα
      // θα ξαναβγαίνει σε κάθε ανανέωση της λίστας
      if (status === 409 && (search.label ?? describeFilter(search))) setSearch(lastOk.current === search ? { filter: {}, fen: null } : lastOk.current);
    } finally {
      clearTimeout(slow);
      if (scanRef.current === scanId) {
        scanRef.current = null;
        setScan(null);
        setLoading(false);
      }
    }
  }, [dbId, search, sort, busy]);

  useEffect(() => {
    if (info) void loadView();
  }, [loadView, refresh, info?.games, Boolean(info)]);

  // εισαγωγή σε ανοιχτή βάση: μόνο η λίστα παρτίδων ως το τέλος
  useEffect(() => {
    if (importing) setPane('games');
  }, [importing]);

  // αναζήτηση θέσης από άλλο παράθυρο (δέντρο ανοιγμάτων)
  useEffect(() => {
    const fn = (e: Event) => {
      const d = (e as CustomEvent<{ dbId: string; fen?: string | null; filter?: SearchCriteria; openSearch?: boolean }>).detail;
      if (d.dbId !== dbId) return;
      setPane('games');
      if (d.openSearch) setDialog('search');
      else setSearch({ filter: d.filter ?? {}, fen: d.fen ?? null });
    };
    window.addEventListener('knightbase:position-search', fn);
    return () => window.removeEventListener('knightbase:position-search', fn);
  }, [dbId]);

  // αλλαγές στη βάση από άλλο παράθυρο (π.χ. αποθήκευση παρτίδας): νέα φόρτωση της λίστας
  useEffect(() => {
    const fn = (e: Event) => {
      if ((e as CustomEvent<string>).detail === dbId) setRefresh((r) => r + 1);
    };
    window.addEventListener('knightbase:db-changed', fn);
    return () => window.removeEventListener('knightbase:db-changed', fn);
  }, [dbId]);

  const openGame = (row: GameRow) => {
    openTab({
      id: newTabId('game'),
      kind: 'game',
      title: `${row.white.split(',')[0]} – ${row.black.split(',')[0]}`,
      source: { dbId, gameId: row.id, viewKey: view?.key },
    });
  };

  const ids = () => [...selected];

  // `list`: οι παρτίδες του δεξιού κλικ (το μενού φτιάχνεται πριν ενημερωθεί το `selected`)
  const markDeleted = async (deleted: boolean, list = ids()) => {
    if (!list.length) return;
    await api.post(`/api/db/${dbId}/delete`, { ids: list, deleted }).catch(reportError);
    setRefresh((r) => r + 1);
  };

  /** Delete / κάδος: οι επιλεγμένες σβήνονται για πάντα, μετά από ερώτηση. */
  const erase = async (list = ids()) => {
    const n = list.length;
    if (!n) return;
    const q = n === 1 ? L('Να διαγραφεί αυτή η παρτίδα; Δεν αναιρείται.', 'Delete this game? This cannot be undone.') : LT('Να διαγραφούν {count} παρτίδες; Δεν αναιρείται.', 'Delete {count} games? This cannot be undone.', { count: n });
    if (!window.confirm(q)) return;
    try {
      await api.post(`/api/db/${dbId}/erase`, { ids: list });
      setSelected(new Set());
      setFocus(null);
      setRefresh((x) => x + 1);
      void useApp.getState().refreshLibrary();
    } catch (e) {
      reportError(e);
    }
  };

  const purge = async () => {
    if (!window.confirm(L('Να σβηστούν για πάντα οι παρτίδες που σημάδεψες για διαγραφή; Δεν αναιρείται.', 'Erase every game you flagged for deletion? This cannot be undone.'))) return;
    try {
      const r = await api.post<{ removed: number }>(`/api/db/${dbId}/purge`);
      toast(LT('Αφαιρέθηκαν {count} παρτίδες', 'Removed {count} games', { count: r.removed }), 'ok');
      setSelected(new Set());
      setRefresh((x) => x + 1);
      void useApp.getState().refreshLibrary();
    } catch (e) {
      reportError(e);
    }
  };

  const exportPgn = async (onlySelected: boolean, list = ids()) => {
    const name = `${info?.name ?? 'export'}.pgn`;
    const paths = await pickFiles('save', { name }).catch((e) => {
      reportError(e);
      return [];
    });
    if (!paths.length) return;
    try {
      const body = onlySelected && list.length ? { ids: list, path: paths[0] } : { key: view?.key, path: paths[0] };
      const r = await api.post<{ exported: number; path: string }>(`/api/db/${dbId}/export`, body);
      toast(LT('Εξήχθησαν {count} παρτίδες στο {path}', 'Exported {count} games to {path}', { count: fmtNum(r.exported), path: r.path }), 'ok');
    } catch (e) {
      reportError(e);
    }
  };

  const copyTo = async () => {
    if (!copyTarget) return;
    try {
      const body = selected.size ? { ids: ids(), target: copyTarget } : { key: view?.key, target: copyTarget };
      const r = await api.post<{ copied: number }>(`/api/db/${dbId}/copy`, body);
      toast(LT('Αντιγράφηκαν {count} παρτίδες', 'Copied {count} games', { count: fmtNum(r.copied) }), 'ok');
      setDialog(null);
      void useApp.getState().refreshLibrary();
    } catch (e) {
      reportError(e);
    }
  };

  const findDoubles = async () => {
    // με «Ακύρωση» όπως οι σαρώσεις (στη Lumbras κρατά ~2 λεπτά)
    if (scanRef.current) void api.post(`/api/scan/${scanRef.current}/cancel`).catch(() => {});
    const scanId = Math.random().toString(36).slice(2);
    scanRef.current = scanId;
    setScan({ id: scanId, label: L('Διπλές παρτίδες…', 'Duplicate games…'), done: 0, total: 0, slow: true });
    try {
      const r = await api.post<{ doubles: number }>(`/api/db/${dbId}/doubles`, { mark: true, scanId });
      toast(r.doubles ? LT('Βρέθηκαν {count} διπλές παρτίδες — σημάνθηκαν για διαγραφή', 'Found {count} duplicates — flagged for deletion', { count: r.doubles }) : L('Δεν βρέθηκαν διπλές παρτίδες', 'No duplicates found'), 'ok');
      setRefresh((x) => x + 1);
    } catch (e) {
      if ((e as ApiError).status !== 499) reportError(e);
    } finally {
      if (scanRef.current === scanId) {
        scanRef.current = null;
        setScan(null);
      }
    }
  };

  const copyPgnToClipboard = async (list: number[]) => {
    try {
      const texts: string[] = [];
      for (const id of list.slice(0, 200)) texts.push((await api.get<{ pgn: string }>(`/api/db/${dbId}/game/${id}`)).pgn);
      await navigator.clipboard.writeText(texts.join('\n\n'));
      toast(L('Το PGN αντιγράφηκε', 'PGN copied'), 'ok');
    } catch (e) {
      reportError(e);
    }
  };

  const rowMenu = (row: GameRow, x: number, y: number) => {
    // δεξί κλικ σε παρτίδα εκτός επιλογής: η επιλογή γίνεται μόνο αυτή
    const sel = selected.has(row.id) ? ids() : [row.id];
    setMenu({
      x,
      y,
      items: [
        { label: L('Άνοιγμα παρτίδας', 'Open game'), onClick: () => openGame(row) },
        { separator: true, label: '' },
        { label: L('Αντιγραφή σε βάση…', 'Copy to database…'), onClick: () => setDialog('copy'), disabled: importing },
        { label: L('Αντιγραφή PGN', 'Copy PGN'), onClick: () => void copyPgnToClipboard(sel) },
        { label: L('Εξαγωγή επιλεγμένων σε PGN…', 'Export selected to PGN…'), onClick: () => void exportPgn(true, sel), disabled: importing },
        ...(SOCIAL ? [{ label: L('Αποστολή επιλεγμένων σε φίλο ή ομάδα…', 'Send selected to a friend or team…'), onClick: () => openSend({ dbId, ids: sel }) }] : []),
        ...(sel.length >= 2
          ? [
              {
                label: sel.length > MAX_MERGE ? LT('Συγχώνευση παρτίδων… (ως {count})', 'Merge games… (up to {count})', { count: MAX_MERGE }) : L('Συγχώνευση παρτίδων…', 'Merge games…'),
                onClick: () => setMerge([...sel].sort((a, b) => a - b)),
                disabled: importing || sel.length > MAX_MERGE,
              },
            ]
          : []),
        { separator: true, label: '' },
        { label: L('Διαγραφή…', 'Delete…'), onClick: () => void erase(sel), danger: true, disabled: importing },
        { label: L('Επαναφορά', 'Undelete'), onClick: () => void markDeleted(false, sel), disabled: importing },
      ],
    });
  };

  const applyMcpFilter=async()=>{
    try {
      const result=await api.get<{available:boolean;ids?:number[];filterSet?:{name?:string;metadata?:{sort?:Array<{field:string;direction:string}>}};activeFilterName?:string|null}>(`/api/mcp/control/filter/${encodeURIComponent(dbId)}`);
      if(!result.available||!result.ids){toast(L('Δεν υπάρχει ενεργό φίλτρο MCP για αυτή τη βάση.','No active MCP filter for this database.'),'ok');return;}
      setPane('games');setSelected(new Set());setFocus(null);
      setSearch({filter:{},fen:null,ids:result.ids,label:result.activeFilterName||result.filterSet?.name||'MCP filter'});
      const order=result.filterSet?.metadata?.sort?.[0];
      const column=order&&({date:'date',white_elo:'welo',move_count:'plies'} as Record<string,string>)[order.field];
      if(column)setSort({col:column,desc:order.direction==='desc'});
    } catch(e){reportError(e);}
  };
  const filterText = search.label ?? describeFilter(search);
  const filtered = Boolean(filterText);

  const afterImport = L('μόλις τελειώσει η εισαγωγή', 'once the import finishes');
  const paneButton = (p: Pane, icon: React.ReactNode, label: string, off = false) => (
    <button className={pane === p ? 'on' : ''} disabled={off} onClick={() => setPane(p)} title={off ? `${label}: ${afterImport}` : label}>
      {icon}
      <span>{label}</span>
    </button>
  );

  if (busy?.kind === 'convert') {
    const p = busy.progress;
    return (
      <div className="db-window busy pad">
        <h2>{info?.name}</h2>
        <p>
          {L('Μετατροπή στη νέα μορφή…', 'Converting to the new format…')} {fmtNum(p.games)} {L('παρτίδες', 'games')}
          {p.totalBytes ? ` (${Math.round((p.bytes / p.totalBytes) * 100)}%)` : ''}
        </p>
        {p.message && <p className="muted">{p.message}</p>}
      </div>
    );
  }

  return (
    <div className="db-window">
      <nav className="db-side">
        {paneButton('games', <Rows3 size={18} />, L('Παρτίδες', 'Games'))}
        {paneButton('players', <Users size={18} />, L('Παίκτες', 'Players'), importing)}
        {paneButton('tournaments', <Trophy size={18} />, L('Τουρνουά', 'Tournaments'), importing)}
        {paneButton('openings', <ListTree size={18} />, L('Ανοίγματα', 'Openings'), importing)}
        {paneButton('repertoire', <BookOpen size={18} />, L('Ρεπερτόριο', 'Repertoire'), importing)}
        {paneButton('stats', <BarChart3 size={18} />, L('Στατιστικά', 'Statistics'), importing)}
      </nav>
      <div className="db-main">
        {importing && busy && (
          <div className="import-strip">
            {busy.progress.phase === 'indexing'
              ? `${L('Η εισαγωγή τελειώνει', 'The import is finishing')}: ${busy.progress.message ?? L('ευρετήρια…', 'indexes…')}`
              : busy.progress.existing
              ? `${L('Η εισαγωγή ξεκινά', 'The import is starting')}: ${L('οι παρτίδες της βάσης στο ευρετήριο θέσεων', "the database's games into the position index")} ${fmtNum(busy.progress.existing.done)} / ${fmtNum(busy.progress.existing.total)}`
              : `${L('Εισάγονται ακόμη', 'Still importing')}: ${fmtNum(busy.progress.games)} ${L('παρτίδες', 'games')}${busy.progress.totalBytes > 1000 ? ` (${Math.round((busy.progress.bytes / busy.progress.totalBytes) * 100)}%)` : ''}`}
            <span className="muted">
              {' · '}
              {L('η λίστα ανανεώνεται μόνη της· αναζήτηση θέσης, δέντρο, παίκτες, τουρνουά και αλλαγές μόλις τελειώσει.', 'the list refreshes by itself; position search, tree, players, tournaments and changes once it finishes.')}
            </span>
          </div>
        )}
        {pane === 'games' && (
          <>
            <div className="toolbar">
              <button
                className="primary new-game-btn"
                disabled={importing}
                onClick={() => openTab({ id: newTabId('game'), kind: 'game', title: L('Νέα παρτίδα', 'New game'), fen: START_FEN, targetDb: dbId })}
                title={L('Νέα παρτίδα σε αυτή τη βάση (αποθηκεύεται εδώ)', 'New game in this database (saved here)')}
              >
                <FilePlus2 size={16} /> {L('Νέα παρτίδα', 'New game')}
              </button>
              {info?.kind === 'mygames' && (
                <>
                  <MyGamesSyncButton onConfigure={() => setDialog('mygames')} />
                  {(settings?.myGames?.lichess || settings?.myGames?.chesscom) && (
                    <>
                      <button type="button" className="mg-accounts" onClick={() => setDialog('mygames')} title={L('Ρύθμιση λογαριασμών Lichess / Chess.com', 'Configure Lichess / Chess.com accounts')}>
                        {settings.myGames.lichess && <span>Lichess: {settings.myGames.lichess}</span>}
                        {settings.myGames.chesscom && <span>Chess.com: {settings.myGames.chesscom}</span>}
                      </button>
                      <button type="button" className="small-btn mg-sync" onClick={() => setDialog('mygames-history')} title={L('Εισαγωγή παλιών παρτίδων', 'Import past games')}>
                        <History size={14} aria-hidden />
                        <span>{myGamesSync.status?.importingHistory ? `${L('Εισαγωγή…', 'Importing…')} ${myGamesSync.status.added}` : L('Εισαγωγή ιστορικού…', 'Import history…')}</span>
                      </button>
                      {myGamesSync.status?.importingHistory && <button type="button" className="small-btn mg-sync" onClick={myGamesSync.stopHistory}><Square size={12} aria-hidden /> {L('Διακοπή', 'Stop')}</button>}
                    </>
                  )}
                </>
              )}
              <span className="sep" />
              <button onClick={() => setDialog('search')} title={L('Αναζήτηση / φίλτρο', 'Search / filter')}>
                <Search size={16} /> {L('Αναζήτηση', 'Search')}
              </button>
              <button disabled={importing} onClick={()=>void applyMcpFilter()} title={L('Εφαρμογή ενεργού φίλτρου MCP','Apply active MCP filter')}>MCP filter</button>
              <button disabled={!filtered} onClick={() => setSearch({ filter: {}, fen: null })} title={L('Καθαρισμός φίλτρου', 'Clear filter')}>
                <FilterX size={16} />
              </button>
              <span className="sep" />
              <button disabled={importing} onClick={() => setDialog('copy')} title={L('Αντιγραφή σε άλλη βάση', 'Copy to another database')}>
                <Copy size={16} />
              </button>
              <button disabled={importing || !selected.size} onClick={() => void erase()} title={L('Διαγραφή (Del)', 'Delete (Del)')}>
                <Trash2 size={16} />
              </button>
              <button disabled={importing || !selected.size} onClick={() => void markDeleted(false)} title={L('Επαναφορά', 'Undelete')}>
                <RotateCcw size={16} />
              </button>
              <button disabled={importing} onClick={() => void purge()} title={L('Σβήσιμο όσων σημάνθηκαν, για πάντα', 'Erase flagged games for good')}>
                <Eraser size={16} />
              </button>
              <span className="sep" />
              <button disabled={importing} onClick={() => void exportPgn(false)} title={L('Εξαγωγή λίστας σε PGN', 'Export list to PGN')}>
                <Download size={16} />
              </button>
              <button disabled={importing} onClick={() => void findDoubles()} title={L('Εύρεση διπλών παρτίδων', 'Find duplicate games')}>
                <Layers size={16} />
              </button>
              <button
                disabled={importing || Boolean(busy)}
                onClick={() => setDialog('reindex')}
                title={L('Ανακατασκευή ευρετηρίου θέσεων…', 'Rebuild position index…')}
              >
                <DatabaseZap size={16} /> {L('Ευρετήριο', 'Index')}
              </button>
              <button disabled={importing || Boolean(busy)} onClick={() => setNameEditor({})}
                title={L('Επεξεργασία ονομάτων: μαζική μετονομασία ή συγχώνευση', 'Name editor: bulk rename or merge')}>
                <Tag size={16} /> {L('Ονόματα', 'Names')}
              </button>
              <span className="spacer" />
              {loading && <span className="spinner" />}
              {scan && (scan.total > 1 || scan.slow) && (
                <span className="scan-progress">
                  {scan.total > 1 ? (
                    <Progress value={scan.done / scan.total} label={`${scan.label} ${Math.round((100 * scan.done) / scan.total)}%`} />
                  ) : (
                    <span className="muted small">{scan.label || L('Αναζήτηση…', 'Searching…')}</span>
                  )}
                  <button className="small-btn" onClick={cancelScan}>
                    {L('Ακύρωση', 'Cancel')}
                  </button>
                </span>
              )}
              {filtered && (
                <span className="filter-chip" title={filterText}>
                  {L('Φίλτρο', 'Filter')}: {filterText}
                </span>
              )}
              {view?.limited && (
                <span className="warn-chip">
                  {L('Η θέση είναι πιο βαθιά από το ευρετήριο', 'The position is deeper than the index')}{' '}
                  <button className="link-btn" disabled={loading} onClick={() => setSearch((s) => ({ ...s, deep: true }))}>
                    {L('Σάρωση όλων των παρτίδων', 'Scan all games')}
                  </button>
                </span>
              )}
            </div>
            {info?.kind === 'mygames' && myGamesSync.status && !myGamesSync.status.on && !myGamesBannerClosed && (
              <div className="import-strip mg-connect-strip">
                <span>{L('Σύνδεσε τον λογαριασμό σου στο Lichess ή Chess.com για να έρχονται οι παρτίδες σου εδώ με 1 κλικ.', 'Connect your Lichess or Chess.com account to bring your games here in 1 click.')}</span>
                <button type="button" className="small-btn primary" onClick={() => setDialog('mygames')}>
                  {L('Σύνδεση λογαριασμών', 'Connect accounts')}
                </button>
                <button type="button" className="icon-btn" onClick={() => setMyGamesBannerClosed(true)} aria-label={L('Κλείσιμο', 'Close')} title={L('Κλείσιμο', 'Close')}>
                  <X size={14} />
                </button>
              </div>
            )}
            <div className="games-split">
              <GameList
                dbId={dbId}
                viewKey={view?.key ?? null}
                count={view?.count ?? 0}
                sort={sort}
                onSort={(col) => setSort((s) => ({ col, desc: s.col === col ? !s.desc : col === 'date' || col === 'welo' || col === 'belo' }))}
                selected={selected}
                onSelect={(s, r) => {
                  setSelected(s);
                  setFocus(r);
                }}
                onOpen={openGame}
                onContext={rowMenu}
                onDeleteKey={importing ? undefined : () => void erase()}
                onStep={(d) => previewStep.current?.(d)}
                // κατά την εισαγωγή: νέες παρτίδες = οι σελίδες της λίστας ξαναφορτώνονται
                refreshToken={importing ? `${refresh}:${view?.count ?? 0}` : refresh}
              />
              <GamePreview dbId={dbId} row={focus} stepRef={previewStep} />
            </div>
          </>
        )}
        {pane === 'players' && (
          <PlayersPane
            dbId={dbId}
            refreshToken={refresh}
            onRename={busy ? undefined : (name, onDone) => setNameEditor({ kind: 'players', from: name, onDone })}
            onFilter={(f) => {
              setSearch({ filter: f, fen: null });
              setPane('games');
            }}
          />
        )}
        {pane === 'tournaments' && (
          <TournamentsPane
            dbId={dbId}
            refreshToken={refresh}
            onRename={busy ? undefined : (kind, name, onDone) => setNameEditor({ kind, from: name, onDone })}
            onShowIds={(list, label) => {
              setSearch({ filter: {}, fen: null, ids: list, label });
              setPane('games');
            }}
          />
        )}
        {pane === 'openings' && (
          <OpeningsPane
            dbId={dbId}
            style={style}
            line={opLine}
            setLine={setOpLine}
            flipped={opFlip}
            setFlipped={setOpFlip}
            visible={visible}
            sessionId={`${tab.id}-openings`}
            onPositionGames={(fen) => {
              setSearch({ filter: {}, fen });
              setPane('games');
            }}
            onOpenGame={(gameId) => openTab({ id: newTabId('game'), kind: 'game', title: '…', source: { dbId, gameId } })}
          />
        )}
        {pane === 'repertoire' && (
          <RepertoirePane
            dbId={dbId}
            onOpenLine={(pgn) => openTab({ id: newTabId('game'), kind: 'game', title: L('Γραμμή ρεπερτορίου', 'Repertoire line'), pgn })}
            onShowGames={(refId, fen) => {
              const ref = library.find((d) => d.id === refId);
              openTab({ id: `db-${refId}`, kind: 'db', dbId: refId, title: ref?.name ?? 'DB', fen });
              setTimeout(() => window.dispatchEvent(new CustomEvent('knightbase:position-search', { detail: { dbId: refId, fen } })), 50);
            }}
          />
        )}
        {pane === 'stats' && <StatsPane dbId={dbId} busy={Boolean(busy)} onReindex={info && !busy ? () => setDialog('reindex') : undefined} />}
      </div>

      {menu && <ContextMenu x={menu.x} y={menu.y} items={menu.items} onClose={() => setMenu(null)} />}
      {merge && (
        <MergeDialog
          dbId={dbId}
          ids={merge}
          onClose={() => setMerge(null)}
          onOpen={(gameId) => openTab({ id: newTabId('game'), kind: 'game', title: '…', source: { dbId, gameId } })}
        />
      )}
      {dialog === 'search' && (
        <SearchDialog
          initial={search}
          onClose={() => setDialog(null)}
          onSearch={(s) => {
            setSearch(s);
            setDialog(null);
          }}
        />
      )}
      {dialog === 'reindex' && info && <ReindexDialog db={info} onClose={() => setDialog(null)} />}
      {dialog === 'mygames' && info?.kind === 'mygames' && <MyGamesAccountsDialog onClose={() => setDialog(null)} />}
      {dialog === 'mygames-history' && info?.kind === 'mygames' && <MyGamesHistoryDialog status={myGamesSync.status} onStart={myGamesSync.history} onStop={myGamesSync.stopHistory} onClose={() => setDialog(null)} />}
      {nameEditor && info && <NameEditorDialog db={info} initialKind={nameEditor.kind} initialFrom={nameEditor.from} onClose={() => setNameEditor(null)} onRenamed={(res) => {
        if (res.kind === nameEditor.kind && res.from === nameEditor.from) {
          nameEditor.onDone?.(res.to);
          setNameEditor((current) => current ? { ...current, from: res.to } : current);
        }
        setRefresh((x) => x + 1);
      }} />}
      {dialog === 'copy' && (
        <Dialog
          title={selected.size ? LT('Αντιγραφή {count} παρτίδων', 'Copy {count} games', { count: selected.size }) : LT('Αντιγραφή όλης της λίστας ({count})', 'Copy the whole list ({count})', { count: fmtNum(view?.count ?? 0) })}
          onClose={() => setDialog(null)}
          footer={
            <>
              <button onClick={() => setDialog(null)}>{L('Άκυρο', 'Cancel')}</button>
              <button className="primary" disabled={!copyTarget} onClick={() => void copyTo()}>
                {L('Αντιγραφή', 'Copy')}
              </button>
            </>
          }
        >
          <Field label={L('Προς τη βάση', 'To database')} wide>
            <select value={copyTarget} onChange={(e) => setCopyTarget(e.target.value)}>
              <option value="">—</option>
              {library
                .filter((d) => d.id !== dbId && !d.busy)
                .map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.name} ({fmtNum(d.games)})
                  </option>
                ))}
            </select>
          </Field>
        </Dialog>
      )}
    </div>
  );
}
