/** Database window tabs: Players, Tournaments, Openings, Stats, Preview. */
import { useCallback, useEffect, useMemo, useRef, useState, type Dispatch, type MutableRefObject, type SetStateAction } from 'react';
import { Cpu, FlipVertical2, Search } from 'lucide-react';
import { Position, START_FEN } from '../../../core/chess.ts';
import { parseGames } from '../../../core/pgn.ts';
import type { GameNode } from '../../../core/game.ts';
import type { TiebreakKey, Tiebreaks } from '../../../core/tiebreak.ts';
import { api, type GameRow, type SearchCriteria } from '../../api.ts';
import { shortcutKey } from '../../commands.ts';
import { L, Lo, fmtDate, fmtNum, resultText } from '../../i18n.ts';
import { reportError, useApp } from '../../store.ts';
import { Board } from '../../components/Board.tsx';
import { useDrawnShapes } from '../../components/drawnShapes.ts';
import { NumberInput } from '../../components/ui.tsx';
import { TreePanel, ScoreBar } from '../../components/TreePanel.tsx';
import { EnginePanel } from '../../components/EnginePanel.tsx';
import { displaySan, type NotationStyle } from '../../components/Notation.tsx';
import { useEcoBook } from '../../eco.ts';
import { jumpOpeningPly, pushOpeningMoves, stepOpeningPly, type OpeningLine, type OpeningState } from './openingNav.ts';

// ---------------------------------------------------------------------------
// Players

interface PlayerRow {
  id: number;
  name: string;
  games: number;
  maxElo: number;
  first: number;
  last: number;
}

interface Dossier {
  name: string;
  games: number;
  score: { white: number[]; black: number[] };
  ratings: Array<{ year: number; elo: number }>;
  openings: { white: Array<{ eco: string; games: number; w: number; d: number; l: number }>; black: Array<{ eco: string; games: number; w: number; d: number; l: number }> };
  opponents: Array<{ name: string; games: number; w: number; d: number; l: number }>;
  first: number;
  last: number;
}

function RatingChart({ data }: { data: Array<{ year: number; elo: number }> }) {
  if (data.length < 2) return null;
  const W = 420;
  const H = 120;
  const minY = Math.min(...data.map((d) => d.elo)) - 30;
  const maxY = Math.max(...data.map((d) => d.elo)) + 30;
  const minX = data[0].year;
  const maxX = data[data.length - 1].year;
  const x = (y: number) => 30 + ((y - minX) / Math.max(1, maxX - minX)) * (W - 40);
  const y = (e: number) => H - 18 - ((e - minY) / Math.max(1, maxY - minY)) * (H - 28);
  const path = data.map((d, i) => `${i ? 'L' : 'M'}${x(d.year).toFixed(1)},${y(d.elo).toFixed(1)}`).join(' ');
  return (
    <svg className="rating-chart" viewBox={`0 0 ${W} ${H}`}>
      <line x1={30} x2={W - 10} y1={H - 18} y2={H - 18} className="axis" />
      <text x={30} y={H - 4} className="lbl">{minX}</text>
      <text x={W - 10} y={H - 4} className="lbl" textAnchor="end">{maxX}</text>
      <text x={2} y={y(maxY - 30) + 4} className="lbl">{maxY - 30}</text>
      <text x={2} y={y(minY + 30) + 4} className="lbl">{minY + 30}</text>
      <path d={path} className="line" fill="none" />
      {data.map((d) => (
        <circle key={d.year} cx={x(d.year)} cy={y(d.elo)} r={2.5} className="pt">
          <title>{`${d.year}: ${d.elo}`}</title>
        </circle>
      ))}
    </svg>
  );
}

export function PlayersPane({
  dbId,
  refreshToken = 0,
  onFilter,
  onRename,
}: {
  dbId: string;
  refreshToken?: number;
  onFilter: (f: SearchCriteria) => void;
  onRename?: (name: string, onDone: (nextName: string) => void) => void;
}) {
  const [prefix, setPrefix] = useState('');
  const [rows, setRows] = useState<PlayerRow[]>([]);
  const [sel, setSel] = useState<string | null>(null);
  const [dossier, setDossier] = useState<Dossier | null>(null);
  const eco = useEcoBook();

  // (a late answer for the previous text or player never covers the newer one)
  useEffect(() => {
    let live = true;
    const t = setTimeout(() => {
      api
        .get<PlayerRow[]>(`/api/db/${dbId}/players?prefix=${encodeURIComponent(prefix)}&limit=300`)
        .then((r) => live && setRows(r))
        .catch(reportError);
    }, 150);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [dbId, prefix, refreshToken]);

  useEffect(() => {
    if (!sel) return;
    let live = true;
    setDossier(null);
    api
      .get<Dossier>(`/api/db/${dbId}/player?name=${encodeURIComponent(sel)}`)
      .then((d) => live && setDossier(d))
      .catch(reportError);
    return () => {
      live = false;
    };
  }, [dbId, sel, refreshToken]);

  const ecoName = (code: string) => (eco ? eco.entries.find((e) => e.eco === code)?.name.split(':')[0] ?? '' : '');
  const pct = (s: number[]) => {
    const t = s[0] + s[1] + s[2];
    return t ? Math.round(((s[0] + s[1] / 2) / t) * 100) : 0;
  };

  return (
    <div className="split-pane">
      <div className="list-side">
        <div className="search-box">
          <Search size={14} />
          <input value={prefix} onChange={(e) => setPrefix(e.target.value)} placeholder={L('Επώνυμο παίκτη…', 'Player surname…')} autoFocus />
        </div>
        <div className="simple-list">
          {rows.map((r) => (
            <div key={r.id} className={`sl-row${sel === r.name ? ' sel' : ''}`} onClick={() => setSel(r.name)} onDoubleClick={() => onFilter({ player: r.name, exact: true })}>
              <span className="sl-main">{r.name}</span>
              <span className="sl-aux">{fmtNum(r.games)}</span>
              <span className="sl-aux">{r.maxElo || ''}</span>
              <span className="sl-aux">{r.first ? `${Math.floor(r.first / 10000)}–${Math.floor(r.last / 10000)}` : ''}</span>
            </div>
          ))}
          {!rows.length && <div className="muted small pad">{L('Κανένας παίκτης', 'No players')}</div>}
        </div>
      </div>
      <div className="detail-side">
        {!sel && <div className="muted pad">{L('Διάλεξε παίκτη για το «φάκελο» του (στατιστικά, ανοίγματα, βαθμολογία).', 'Pick a player to see the dossier (stats, openings, rating).')}</div>}
        {dossier && (
          <div className="dossier">
            <h2>{dossier.name}</h2>
            <div className="muted">
              {fmtNum(dossier.games)} {L('παρτίδες', 'games')} · {dossier.first}–{dossier.last}
            </div>
            <div className="row gap wrap actions">
              <button onClick={() => onFilter({ player: dossier.name, exact: true })}>{L('Όλες οι παρτίδες', 'All games')}</button>
              <button onClick={() => onFilter({ white: dossier.name, exact: true })}>{L('Με τα λευκά', 'With White')}</button>
              <button onClick={() => onFilter({ black: dossier.name, exact: true })}>{L('Με τα μαύρα', 'With Black')}</button>
              {onRename && (
                <button onClick={() => onRename(dossier.name, (next) => setSel(next))}>
                  {L('Μετονομασία…', 'Rename…')}
                </button>
              )}
            </div>
            <div className="score-grid">
              <div>
                <b>{L('Με λευκά', 'As White')}</b> +{dossier.score.white[0]} ={dossier.score.white[1]} −{dossier.score.white[2]} ({pct(dossier.score.white)}%)
                <ScoreBar w={dossier.score.white[0]} d={dossier.score.white[1]} l={dossier.score.white[2]} />
              </div>
              <div>
                <b>{L('Με μαύρα', 'As Black')}</b> +{dossier.score.black[0]} ={dossier.score.black[1]} −{dossier.score.black[2]} ({pct(dossier.score.black)}%)
                <ScoreBar w={dossier.score.black[0]} d={dossier.score.black[1]} l={dossier.score.black[2]} />
              </div>
            </div>
            {dossier.ratings.length > 1 && (
              <>
                <h3>{L('Βαθμολογία Elo (μέγιστη ανά έτος)', 'Elo rating (max per year)')}</h3>
                <RatingChart data={dossier.ratings} />
              </>
            )}
            <div className="two-col">
              {(['white', 'black'] as const).map((c) => (
                <div key={c}>
                  <h3>{c === 'white' ? L('Ανοίγματα με λευκά', 'Openings as White') : L('Ανοίγματα με μαύρα', 'Openings as Black')}</h3>
                  <table className="data-table compact">
                    <tbody>
                      {dossier.openings[c].map((o) => (
                        <tr key={o.eco}>
                          <td>
                            <b>{o.eco}</b> <span className="muted">{Lo(ecoName(o.eco))}</span>
                          </td>
                          <td className="num">{o.games}</td>
                          <td className="num">{Math.round(((o.w + o.d / 2) / Math.max(1, o.games)) * 100)}%</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ))}
            </div>
            <h3>{L('Συχνότεροι αντίπαλοι', 'Most frequent opponents')}</h3>
            <table className="data-table compact">
              <tbody>
                {dossier.opponents.map((o) => (
                  <tr key={o.name} onDoubleClick={() => onFilter({ white: dossier.name, black: o.name, ignoreColors: true, exact: true })}>
                    <td>{o.name}</td>
                    <td className="num">{o.games}</td>
                    <td className="num">
                      +{o.w} ={o.d} −{o.l}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Tournaments

interface TournamentRow {
  event: string;
  site: string;
  year: number;
  games: number;
  eventId: number;
  siteId: number;
}

interface Crosstable {
  event: string;
  site: string;
  maxRound: number;
  roundRobin: boolean;
  tiebreaks: TiebreakKey[];
  players: Array<{
    name: string;
    elo: number;
    points: number;
    games: number;
    tb: Tiebreaks;
    results: Array<string | null>;
    rounds: Array<{ round: number; opp: number; color: 'w' | 'b'; res: string }>;
  }>;
  ids: number[];
}

/** Abbreviation and description for each tie-break. */
function tbLabel(k: TiebreakKey): [string, string] {
  if (k === 'bh') return ['BH', L('Buchholz: άθροισμα βαθμών των αντιπάλων', 'Buchholz: sum of the opponents’ scores')];
  if (k === 'bhc1') return ['BH-1', L('Buchholz χωρίς τον χαμηλότερο αντίπαλο', 'Buchholz without the lowest opponent')];
  if (k === 'sb') return ['SB', L('Sonneborn-Berger: βαθμοί κάθε αντιπάλου × αποτέλεσμα', 'Sonneborn-Berger: each opponent’s score × result')];
  return [L('Ν', 'W'), L('Νίκες', 'Wins')];
}

const fmtTb = (x: number) => (Number.isInteger(x) ? String(x) : x.toFixed(2).replace(/0$/, ''));

export function TournamentsPane({
  dbId,
  refreshToken = 0,
  onShowIds,
  onRename,
}: {
  dbId: string;
  refreshToken?: number;
  onShowIds: (ids: number[], label: string) => void;
  onRename?: (kind: 'events' | 'sites', name: string, onDone: (nextName: string) => void) => void;
}) {
  const [prefix, setPrefix] = useState('');
  const [rows, setRows] = useState<TournamentRow[]>([]);
  const [sel, setSel] = useState<TournamentRow | null>(null);
  const [table, setTable] = useState<Crosstable | null>(null);
  const pendingSel = useRef<{ kind: 'events' | 'sites'; name: string; year: number } | null>(null);

  useEffect(() => {
    let live = true;
    const t = setTimeout(() => {
      api
        .get<TournamentRow[]>(`/api/db/${dbId}/tournaments?prefix=${encodeURIComponent(prefix)}&limit=500`)
        .then((nextRows) => {
          if (!live) return;
          setRows(nextRows);
          const p = pendingSel.current;
          if (p) {
            pendingSel.current = null;
            const hit =
              nextRows.find((r) => (p.kind === 'events' ? r.event === p.name : r.site === p.name) && r.year === p.year) ??
              nextRows.find((r) => (p.kind === 'events' ? r.event === p.name : r.site === p.name)) ??
              null;
            setSel(hit);
          } else {
            setSel((cur) => {
              if (!cur) return null;
              return nextRows.find((r) => r.eventId === cur.eventId && r.siteId === cur.siteId && r.year === cur.year) ?? cur;
            });
          }
        })
        .catch(reportError);
    }, 150);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [dbId, prefix, refreshToken]);

  useEffect(() => {
    if (!sel) return;
    let live = true;
    setTable(null);
    api
      .get<Crosstable>(`/api/db/${dbId}/crosstable?event=${sel.eventId}&site=${sel.siteId}&year=${sel.year}`)
      .then((t) => live && setTable(t))
      .catch(reportError);
    return () => {
      live = false;
    };
  }, [dbId, sel, refreshToken]);

  return (
    <div className="split-pane">
      <div className="list-side">
        <div className="search-box">
          <Search size={14} />
          <input value={prefix} onChange={(e) => setPrefix(e.target.value)} placeholder={L('Όνομα τουρνουά…', 'Tournament name…')} />
        </div>
        <div className="simple-list">
          {rows.map((r) => (
            <div key={`${r.eventId}-${r.siteId}-${r.year}`} className={`sl-row${sel === r ? ' sel' : ''}`} onClick={() => setSel(r)}>
              <span className="sl-main">{r.event || '?'}</span>
              <span className="sl-aux wide">{r.site}</span>
              <span className="sl-aux">{r.year || ''}</span>
              <span className="sl-aux">{fmtNum(r.games)}</span>
            </div>
          ))}
          {!rows.length && <div className="muted small pad">{L('Κανένα τουρνουά', 'No tournaments')}</div>}
        </div>
      </div>
      <div className="detail-side">
        {!sel && <div className="muted pad">{L('Διάλεξε τουρνουά για τον πίνακα αποτελεσμάτων.', 'Pick a tournament to see the crosstable.')}</div>}
        {table && sel && (
          <div className="crosstable-wrap">
            <h2>
              {table.event} <span className="muted">{table.site} {sel.year || ''}</span>
            </h2>
            <div className="row gap wrap actions">
              <button onClick={() => onShowIds(table.ids, `${table.event} ${sel.year || ''}`)}>{L('Παρτίδες τουρνουά', 'Tournament games')}</button>
              {onRename && sel.event && (
                <button
                  onClick={() =>
                    onRename('events', sel.event, (next) => {
                      pendingSel.current = { kind: 'events', name: next, year: sel.year };
                    })
                  }
                >
                  {L('Μετονομασία τουρνουά…', 'Rename event…')}
                </button>
              )}
              {onRename && sel.site && (
                <button
                  onClick={() =>
                    onRename('sites', sel.site, (next) => {
                      pendingSel.current = { kind: 'sites', name: next, year: sel.year };
                    })
                  }
                >
                  {L('Μετονομασία τόπου…', 'Rename site…')}
                </button>
              )}
            </div>
            <div className="table-scroll">
              {table.roundRobin ? (
                <table className="crosstable">
                  <thead>
                    <tr>
                      <th>#</th>
                      <th>{L('Παίκτης', 'Player')}</th>
                      <th>Elo</th>
                      {table.players.map((_, i) => (
                        <th key={i}>{i + 1}</th>
                      ))}
                      <th>{L('Βαθμοί', 'Pts')}</th>
                      {table.tiebreaks.map((k) => (
                        <th key={k} title={tbLabel(k)[1]}>
                          {tbLabel(k)[0]}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {table.players.map((p, i) => (
                      <tr key={p.name}>
                        <td>{i + 1}</td>
                        <td className="name">{p.name}</td>
                        <td>{p.elo || ''}</td>
                        {p.results.map((r, j) => (
                          <td key={j} className={r === null ? 'self' : ''}>
                            {r ?? ''}
                          </td>
                        ))}
                        <td className="pts">
                          {String(p.points).replace('.5', '½')} / {p.games}
                        </td>
                        {table.tiebreaks.map((k) => (
                          <td key={k} className="tb">
                            {fmtTb(p.tb[k])}
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              ) : (
                <table className="crosstable swiss">
                  <thead>
                    <tr>
                      <th>#</th>
                      <th>{L('Παίκτης', 'Player')}</th>
                      <th>Elo</th>
                      {Array.from({ length: table.maxRound }, (_, i) => (
                        <th key={i}>{L('Γ', 'R')}{i + 1}</th>
                      ))}
                      <th>{L('Βαθμοί', 'Pts')}</th>
                      {table.tiebreaks.map((k) => (
                        <th key={k} title={tbLabel(k)[1]}>
                          {tbLabel(k)[0]}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {table.players.map((p, i) => (
                      <tr key={p.name}>
                        <td>{i + 1}</td>
                        <td className="name">{p.name}</td>
                        <td>{p.elo || ''}</td>
                        {Array.from({ length: table.maxRound }, (_, r) => {
                          const g = p.rounds.find((x) => x.round === r + 1);
                          return (
                            <td key={r} title={g ? table.players[g.opp - 1]?.name : ''}>
                              {g ? `${g.opp}${g.color === 'w' ? L('λ', 'w') : L('μ', 'b')}${g.res}` : ''}
                            </td>
                          );
                        })}
                        <td className="pts">
                          {String(p.points).replace('.5', '½')} / {p.games}
                        </td>
                        {table.tiebreaks.map((k) => (
                          <td key={k} className="tb">
                            {fmtTb(p.tb[k])}
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Openings (database tree explorer)

export type { OpeningLine, OpeningState };

interface OpeningsProps {
  dbId: string;
  style: NotationStyle;
  /** current line + ply cursor and flip state live in the database window: preserved when switching to "Games" and back */
  state: OpeningState;
  setState: Dispatch<SetStateAction<OpeningState>>;
  flipped: boolean;
  setFlipped: Dispatch<SetStateAction<boolean>>;
  /** whether this database tab is active (otherwise the engine stops and keyboard shortcuts pause) */
  visible: boolean;
  /** key for the engine (one per database window) */
  sessionId: string;
  onPositionGames: (fen: string) => void;
  onOpenGame: (gameId: number) => void;
}

export function OpeningsPane({ dbId, style, state, setState, flipped, setFlipped, visible, sessionId, onPositionGames, onOpenGame }: OpeningsProps) {
  const settings = useApp((s) => s.settings);
  // engine starts off whenever the tab opens; stops on leave (unmount -> analysis/close)
  const [engine, setEngine] = useState(false);
  const { line, ply } = state;
  const fen = ply > 0 && line[ply - 1] ? line[ply - 1].fen : START_FEN;
  const lastMove = ply > 0 ? line[ply - 1]?.move : undefined;
  const fenRef = useRef(fen);
  fenRef.current = fen;
  const eco = useEcoBook();
  const opening = useMemo(() => {
    if (!eco) return null;
    for (let i = Math.min(ply, line.length) - 1; i >= 0; i--) {
      const item = line[i];
      let hi = item.hashHi;
      let lo = item.hashLo;
      if (hi === undefined || lo === undefined) {
        const p = Position.fromFen(item.fen);
        hi = p.hashHi;
        lo = p.hashLo;
      }
      const o = eco.lookup(hi, lo);
      if (o) return o;
    }
    return null;
  }, [eco, line, ply]);

  // Keyboard navigation: ←/→ step through the line non-destructively, Home/End jump to start/end, F flips board
  useEffect(() => {
    if (!visible) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable)) return;
      if (document.querySelector('.modal-backdrop, [role="dialog"]')) return;
      if (e.key === 'ArrowLeft') {
        e.preventDefault();
        setState((s) => stepOpeningPly(s, -1));
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        setState((s) => stepOpeningPly(s, 1));
      } else if (e.key === 'Home') {
        e.preventDefault();
        setState((s) => jumpOpeningPly(s, 0));
      } else if (e.key === 'End') {
        e.preventDefault();
        setState((s) => jumpOpeningPly(s, s.line.length));
      } else if (shortcutKey(e) === 'f') {
        e.preventDefault();
        setFlipped((f) => !f);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [visible, setState, setFlipped]);
  /** Plays one or more UCI moves (engine line or tree click) from the current position. */
  const play = useCallback(
    (...ucis: string[]) => {
      const p = Position.fromFen(fenRef.current);
      const add: OpeningLine = [];
      for (const uci of ucis) {
        const m = p.parseUci(uci);
        if (!m) break;
        const san = p.san(m);
        p.makeMove(m);
        add.push({ uci, san, fen: p.fen(), move: m, hashHi: p.hashHi, hashLo: p.hashLo });
      }
      if (add.length) setState((s) => pushOpeningMoves(s, add));
    },
    [setState],
  );

  const onBoardMove = useCallback(
    (from: number, to: number, promo: number) => {
      const p = Position.fromFen(fenRef.current);
      const m = p.findMove(from, to, promo);
      if (!m) return;
      const uci = p.moveToUci(m);
      const san = p.san(m);
      p.makeMove(m);
      setState((s) => pushOpeningMoves(s, [{ uci, san, fen: p.fen(), move: m, hashHi: p.hashHi, hashLo: p.hashLo }]));
    },
    [setState],
  );
  const drawn = useDrawnShapes(fen);
  const oneClick = (settings?.ui as Record<string, unknown> | undefined)?.oneClick !== false;

  return (
    <div className="openings-pane">
      <div className="op-board">
        <Board
          fen={fen}
          orientation={flipped ? 'black' : 'white'}
          movable="both"
          lastMove={lastMove}
          shapes={drawn.shapes}
          onShape={drawn.onShape}
          theme={settings?.boardTheme}
          pieceSet={settings?.pieceSet}
          animationMs={settings?.animationMs}
          oneClick={oneClick}
          frame={false}
          onMove={onBoardMove}
        />
        <div className="op-line">
          <button onClick={() => setState((s) => jumpOpeningPly(s, 0))} disabled={ply === 0} title={`${L('Αρχή', 'Start')} (Home)`}>
            {L('Αρχή', 'Start')}
          </button>
          <button onClick={() => setState((s) => stepOpeningPly(s, -1))} disabled={ply === 0} title={`${L('Πίσω', 'Back')} (←)`}>
            {L('Πίσω', 'Back')}
          </button>
          <button onClick={() => setState((s) => stepOpeningPly(s, 1))} disabled={ply >= line.length} title={`${L('Μπροστά', 'Forward')} (→)`}>
            {L('Μπροστά', 'Forward')}
          </button>
          <button className={flipped ? 'on' : ''} title={`${L('Γύρισμα σκακιέρας', 'Flip board')} (F)`} aria-label={L('Γύρισμα σκακιέρας', 'Flip board')} aria-pressed={flipped} onClick={() => setFlipped((f) => !f)}>
            <FlipVertical2 size={16} />
          </button>
          <button className={engine ? 'on' : ''} aria-pressed={engine} title={L('Ανάλυση της θέσης με τη μηχανή', 'Analyse the position with the engine')} onClick={() => setEngine((e) => !e)}>
            <Cpu size={14} /> {L('Μηχανή', 'Engine')}
          </button>
          <span className="op-moves">
            {line.map((m, i) => (
              <span
                key={i}
                className={`pv-move${i === ply - 1 ? ' active' : i >= ply ? ' future' : ''}`}
                onClick={() => setState((s) => jumpOpeningPly(s, i + 1))}
              >
                {i % 2 === 0 ? `${i / 2 + 1}. ` : ''}
                {displaySan(m.san, style)}{' '}
              </span>
            ))}
          </span>
        </div>
        {opening && (
          <div className="opening-line">
            <b>{opening.eco}</b> {Lo(opening.name)}
          </div>
        )}
        {engine && visible && (
          <div className="op-engine">
            <EnginePanel session={sessionId} fen={fen} style={style} autoStart onPlayLine={(ucis) => play(...ucis)} onClose={() => setEngine(false)} />
          </div>
        )}
      </div>
      <div className="op-tree">
        <TreePanel fen={fen} style={style} dbId={dbId} onDbChange={() => {}} onPlay={play} onShowGames={(_id, f) => onPositionGames(f)} onOpenGame={(_id, gameId) => onOpenGame(gameId)} />
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Stats

interface DbStats {
  games: number;
  players: number;
  events: number;
  firstYear: number;
  lastYear: number;
  results: number[];
  avgElo: number;
}

export function StatsPane({ dbId, busy, onReindex }: { dbId: string; busy?: boolean; onReindex?: () => void }) {
  const [info, setInfo] = useState<{ stats: DbStats; index: { entries: number; maxPly: number; stale: boolean } | null } | null>(null);
  useEffect(() => {
    api.get<{ stats: DbStats; index: { entries: number; maxPly: number; stale: boolean } | null }>(`/api/db/${dbId}/info`).then(setInfo).catch(reportError);
  }, [dbId, busy]);
  if (!info) return <div className="pad muted">…</div>;
  const s = info.stats;
  const total = s.results.reduce((a, b) => a + b, 0) || 1;
  return (
    <div className="stats-pane pad">
      <div className="stat-cards">
        <div className="stat-card">
          <div className="v">{fmtNum(s.games)}</div>
          <div className="k">{L('Παρτίδες', 'Games')}</div>
        </div>
        <div className="stat-card">
          <div className="v">{fmtNum(s.players)}</div>
          <div className="k">{L('Παίκτες', 'Players')}</div>
        </div>
        <div className="stat-card">
          <div className="v">{fmtNum(s.events)}</div>
          <div className="k">{L('Τουρνουά', 'Events')}</div>
        </div>
        <div className="stat-card">
          <div className="v">{s.firstYear ? `${s.firstYear}–${s.lastYear}` : '–'}</div>
          <div className="k">{L('Χρονική περίοδος', 'Years')}</div>
        </div>
        <div className="stat-card">
          <div className="v">{s.avgElo || '–'}</div>
          <div className="k">{L('Μέσο Elo (λευκά και μαύρα)', 'Average Elo (White and Black)')}</div>
        </div>
      </div>
      <h3>{L('Αποτελέσματα', 'Results')}</h3>
      <ScoreBar w={s.results[0]} d={s.results[1]} l={s.results[2]} />
      <div className="muted small">
        1-0: {fmtNum(s.results[0])} ({Math.round((s.results[0] / total) * 100)}%) · ½-½: {fmtNum(s.results[1])} ({Math.round((s.results[1] / total) * 100)}%) · 0-1: {fmtNum(s.results[2])} ({Math.round((s.results[2] / total) * 100)}%) · *: {fmtNum(s.results[3])}
      </div>
      <h3>{L('Ευρετήριο θέσεων', 'Position index')}</h3>
      {info.index ? (
        <div className="muted small">
          {fmtNum(info.index.entries)} {L('θέσεις', 'positions')} · {L('βάθος', 'depth')} {info.index.maxPly >= 400 ? L('όλη η παρτίδα', 'whole game') : `${info.index.maxPly} ${L('ημικινήσεις', 'plies')}`}
          {info.index.stale ? ` · ${L('ενημερώνεται', 'updating')}` : ''}
          {onReindex && (
            <>
              {' · '}
              <button className="link-btn" onClick={onReindex}>
                {L('Αλλαγή βάθους / Ανακατασκευή…', 'Change depth / Rebuild…')}
              </button>
            </>
          )}
        </div>
      ) : (
        <div className="muted small">
          {L('Δεν υπάρχει ακόμη.', 'Not built yet.')}
          {onReindex && (
            <>
              {' '}
              <button className="link-btn" onClick={onReindex}>
                {L('Δημιουργία…', 'Build…')}
              </button>
            </>
          )}
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Game preview

/** Preview of the selected game: shows final position; ← / → in the list (stepRef) steps move by move. */
export function GamePreview({ dbId, row, stepRef }: { dbId: string; row: GameRow | null; stepRef?: MutableRefObject<((dir: -1 | 1) => void) | null> }) {
  const settings = useApp((s) => s.settings);
  const style = (((settings?.ui as Record<string, unknown> | undefined)?.notation as NotationStyle | undefined) ?? 'figurine') as NotationStyle;
  const [data, setData] = useState<{ start: string; startTurn: number; startFullmove: number; main: GameNode[]; moves: string } | null>(null);
  const [ply, setPly] = useState(0);
  const last = data?.main.length ?? 0;
  if (stepRef) {
    // → at the end wraps back to the first move
    stepRef.current = (dir) => data && setPly((p) => (dir > 0 && p >= last ? Math.min(1, last) : Math.max(0, Math.min(last, p + dir))));
  }
  useEffect(() => {
    if (!row) {
      setData(null);
      return;
    }
    let alive = true;
    const t = setTimeout(() => {
      api
        .get<{ pgn: string }>(`/api/db/${dbId}/game/${row.id}`)
        .then((r) => {
          if (!alive) return;
          const g = parseGames(r.pgn)[0]?.game;
          if (!g) return;
          const main = g.mainline();
          const text = main
            .slice(0, 40)
            .map((n) => (n.whiteMoved(g.startTurn) ? `${n.moveNumber(g.startFullmove, g.startTurn)}.${n.san}` : n.san))
            .join(' ');
          setData({ start: g.startFen, startTurn: g.startTurn, startFullmove: g.startFullmove, main, moves: text + (main.length > 40 ? ' …' : '') });
          setPly(main.length);
        })
        .catch(() => {});
    }, 120);
    return () => {
      alive = false;
      clearTimeout(t);
    };
  }, [dbId, row]);
  if (!row) return <div className="preview muted pad">{L('Διάλεξε παρτίδα για προεπισκόπηση', 'Select a game to preview')}</div>;
  const node = data && ply > 0 ? data.main[ply - 1] : null;
  return (
    <div className="preview">
      <div className="preview-board">
        <Board fen={node ? node.fen : (data?.start ?? START_FEN)} orientation="white" movable="none" lastMove={node?.move} theme={settings?.boardTheme} pieceSet={settings?.pieceSet} coordinates={false} frame={false} />
      </div>
      {data && (
        <div className="muted small tnum" title={L('← / → στη λίστα: κίνηση πίσω / μπροστά', '← / → in the list: move back / forward')}>
          {node ? `${node.moveNumber(data.startFullmove, data.startTurn)}${node.whiteMoved(data.startTurn) ? '.' : '…'}${displaySan(node.san, style)}` : L('αρχή', 'start')}
          {` · ← →`}
        </div>
      )}
      <div className="preview-head">
        <b>{row.white}</b> {row.welo ? `(${row.welo})` : ''} – <b>{row.black}</b> {row.belo ? `(${row.belo})` : ''} <span className="res">{resultText(row.result)}</span>
      </div>
      <div className="muted small">
        {[row.event, row.site, fmtDate(row.date), row.round ? `${L('γύρος', 'rd')} ${row.round}` : ''].filter(Boolean).join(' · ')}
      </div>
      <div className="preview-moves">{data?.moves}</div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Repertoire: reference report + game deviation check

interface RepLine {
  line: string;
  fen: string;
  ply: number;
  games: number;
  beyondIndex: boolean;
  recent: GameRow[];
}

interface RepDeviationRow {
  ply: number;
  moveLabel: string;
  deviator: 'white' | 'black';
  who: 'mine' | 'opponent';
  expected: string[];
  played: string;
  fenBefore: string;
  fenAfter: string;
  lineBefore: string;
  continuationSans: string[];
  repGameId: number;
  game: GameRow;
}

interface RepDeviationsReply {
  detectedSide: 'white' | 'black';
  mySide: 'white' | 'black';
  /** whose games these are: only those with the colour of the repertoire were checked ('' = games of many players) */
  player: string;
  repertoirePositions: number;
  totalScanned: number;
  totalDeviations: number;
  truncated: boolean;
  deviations: RepDeviationRow[];
}

export function RepertoirePane({
  dbId,
  onOpenLine,
  onOpenGame,
  onShowGames,
}: {
  dbId: string;
  onOpenLine: (pgn: string) => void;
  onOpenGame: (targetDbId: string, gameId: number, ply: number) => void;
  onShowGames: (refId: string, fen: string) => void;
}) {
  const library = useApp((s) => s.library);
  const toast = useApp((s) => s.toast);
  const others = library.filter((d) => d.id !== dbId && !d.busy && d.games > 0).sort((a, b) => b.games - a.games);
  const myGamesDb = others.find((d) => d.kind === 'mygames');

  const [tab, setTab] = useState<'report' | 'deviations'>('report');
  const [ref, setRef] = useState(others[0]?.id ?? '');
  const [minPly, setMinPly] = useState(6);
  const [data, setData] = useState<{ lines: RepLine[]; truncated: boolean; indexMaxPly: number } | null>(null);
  const [busy, setBusy] = useState(false);

  // Deviation check state
  const [gamesDb, setGamesDb] = useState(myGamesDb?.id ?? others[0]?.id ?? '');
  const [repSide, setRepSide] = useState<'auto' | 'white' | 'black'>('auto');
  const [whoFilter, setWhoFilter] = useState<'all' | 'mine' | 'opponent'>('all');
  const [devData, setDevData] = useState<RepDeviationsReply | null>(null);
  const [devBusy, setDevBusy] = useState(false);
  const [addingKey, setAddingKey] = useState<string | null>(null);
  const [addedKeys, setAddedKeys] = useState<Record<string, boolean>>({});

  const runReport = async () => {
    setBusy(true);
    try {
      setData(await api.post('/api/repertoire/report', { repertoire: dbId, reference: ref, minPly }));
    } catch (e) {
      reportError(e);
    } finally {
      setBusy(false);
    }
  };

  const runDeviations = async () => {
    if (!gamesDb) return;
    setDevBusy(true);
    try {
      const res = await api.post<RepDeviationsReply>('/api/repertoire/deviations', {
        repertoire: dbId,
        gamesDb,
        side: repSide,
      });
      setDevData(res);
      setAddedKeys({});
    } catch (e) {
      reportError(e);
    } finally {
      setDevBusy(false);
    }
  };

  const addDeviation = async (d: RepDeviationRow) => {
    const key = `${d.game.id}:${d.ply}`;
    setAddingKey(key);
    try {
      await api.post('/api/repertoire/add-deviation', {
        repertoire: dbId,
        repGameId: d.repGameId,
        fenBefore: d.fenBefore,
        lineBefore: d.lineBefore,
        sans: d.continuationSans,
      });
      setAddedKeys((prev) => ({ ...prev, [key]: true }));
      toast(L('Η βαριάντα προστέθηκε στο ρεπερτόριο', 'Variation added to the repertoire'), 'ok');
      void useApp.getState().refreshLibrary();
    } catch (e) {
      reportError(e);
    } finally {
      setAddingKey(null);
    }
  };

  const allDevs = devData?.deviations ?? [];
  const mineCount = allDevs.filter((d) => d.who === 'mine').length;
  const oppCount = allDevs.filter((d) => d.who === 'opponent').length;
  const visibleDevs = whoFilter === 'all' ? allDevs : allDevs.filter((d) => d.who === whoFilter);

  return (
    <div className="pad repertoire-pane">
      <div className="rep-tabs" role="tablist">
        <button type="button" role="tab" aria-selected={tab === 'report'} className={tab === 'report' ? 'on' : ''} onClick={() => setTab('report')}>
          {L('Αναφορά ρεπερτορίου', 'Repertoire report')}
        </button>
        <button type="button" role="tab" aria-selected={tab === 'deviations'} className={tab === 'deviations' ? 'on' : ''} onClick={() => setTab('deviations')}>
          {L('Έλεγχος αποκλίσεων παρτίδων', 'Deviation check')}
        </button>
      </div>

      {tab === 'report' ? (
        <>
          <h2>{L('Αναφορά ρεπερτορίου', 'Repertoire report')}</h2>
          <p className="muted small">
            {L(
              'Οι γραμμές αυτής της βάσης θεωρούνται το ρεπερτόριό σου. Για το τέλος κάθε γραμμής βρίσκονται οι παρτίδες της βάσης αναφοράς που φτάνουν εκεί, με τις πιο πρόσφατες πρώτες.',
              'The lines of this database are treated as your repertoire. For the end of every line, the games of the reference database that reach it are listed, most recent first.',
            )}
          </p>
          <div className="row gap wrap">
            <label className="field">
              <span>{L('Βάση αναφοράς', 'Reference database')}</span>
              <select value={ref} onChange={(e) => setRef(e.target.value)}>
                {others.map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.name} ({fmtNum(d.games)})
                  </option>
                ))}
              </select>
            </label>
            <label className="field">
              <span>{L('Ελάχιστο βάθος (ημικινήσεις)', 'Minimum depth (plies)')}</span>
              <NumberInput min={1} max={60} value={minPly} onChange={setMinPly} />
            </label>
            <button className="primary" disabled={!ref || busy} onClick={() => void runReport()}>
              {busy ? L('Αναζήτηση…', 'Searching…') : L('Δημιουργία αναφοράς', 'Create report')}
            </button>
          </div>
          {data && (
            <>
              {data.truncated && <p className="muted small">{L('Δείχνονται οι πρώτες 1.000 γραμμές.', 'Showing the first 1,000 lines.')}</p>}
              <table className="data-table rep-table">
                <thead>
                  <tr>
                    <th>{L('Γραμμή', 'Line')}</th>
                    <th className="num">{L('Παρτίδες', 'Games')}</th>
                    <th>{L('Πιο πρόσφατες', 'Most recent')}</th>
                    <th />
                  </tr>
                </thead>
                <tbody>
                  {data.lines.map((l) => (
                    <tr key={l.fen}>
                      <td className="rep-line" title={l.line}>
                        {l.line}
                      </td>
                      <td className="num">{l.beyondIndex && !l.games ? <span title={L('Πιο βαθιά από το ευρετήριο της βάσης αναφοράς', 'Deeper than the reference index')}>-</span> : fmtNum(l.games)}</td>
                      <td className="small">
                        {l.recent.map((g) => (
                          <div key={g.id}>
                            {fmtDate(g.date)} {g.white.split(',')[0]} - {g.black.split(',')[0]} {resultText(g.result)}
                          </div>
                        ))}
                      </td>
                      <td>
                        <div className="row gap">
                          <button className="small-btn" onClick={() => onOpenLine(`${l.line} *`)}>
                            {L('Σκακιέρα', 'Board')}
                          </button>
                          {l.games > 0 && (
                            <button className="small-btn" onClick={() => onShowGames(ref, l.fen)}>
                              {L('Παρτίδες', 'Games')}
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </>
          )}
        </>
      ) : (
        <>
          <h2>{L('Έλεγχος αποκλίσεων παρτίδων', 'Deviation check')}</h2>
          <p className="muted small">
            {L(
              'Σύγκρινε μια βάση παρτίδων (π.χ. My Games) με αυτό το ρεπερτόριο για να βρεις την ακριβή πρώτη κίνηση που ξέφυγε από τη θεωρία.',
              'Compare a games database (e.g. My Games) against this repertoire to spot the exact first move where a game left your lines.',
            )}
          </p>
          <div className="row gap wrap">
            <label className="field">
              <span>{L('Βάση παρτίδων', 'Games database')}</span>
              <select value={gamesDb} onChange={(e) => setGamesDb(e.target.value)}>
                {others.map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.name} ({fmtNum(d.games)})
                  </option>
                ))}
              </select>
            </label>
            <label className="field">
              <span>{L('Χρώμα ρεπερτορίου', 'Repertoire colour')}</span>
              <select value={repSide} onChange={(e) => setRepSide(e.target.value as 'auto' | 'white' | 'black')}>
                <option value="auto">{L('Αυτόματο', 'Auto')}</option>
                <option value="white">{L('Λευκά', 'White')}</option>
                <option value="black">{L('Μαύρα', 'Black')}</option>
              </select>
            </label>
            <button className="primary" disabled={!gamesDb || devBusy} onClick={() => void runDeviations()}>
              {devBusy ? L('Έλεγχος…', 'Checking…') : L('Έλεγχος αποκλίσεων', 'Check deviations')}
            </button>
          </div>

          {devData && (
            <>
              <div className="rep-dev-bar">
                <div className="rep-dev-filters">
                  <button type="button" className={whoFilter === 'all' ? 'on' : ''} onClick={() => setWhoFilter('all')}>
                    {L('Όλες', 'All')} ({allDevs.length})
                  </button>
                  <button type="button" className={whoFilter === 'mine' ? 'on' : ''} onClick={() => setWhoFilter('mine')}>
                    {L('Δικές μου', 'Mine')} ({mineCount})
                  </button>
                  <button type="button" className={whoFilter === 'opponent' ? 'on' : ''} onClick={() => setWhoFilter('opponent')}>
                    {L('Αντιπάλου', 'Opponent')} ({oppCount})
                  </button>
                </div>
                <span className="muted small">
                  {L(`Ελέγχθηκαν ${fmtNum(devData.totalScanned)} παρτίδες`, `Scanned ${fmtNum(devData.totalScanned)} games`)}
                  {devData.player && ` · ${L('Παίκτης', 'Player')}: ${devData.player}`}
                  {' · '}
                  {L('Ρεπερτόριο', 'Repertoire')}: {devData.mySide === 'white' ? L('Λευκά', 'White') : L('Μαύρα', 'Black')}
                </span>
              </div>

              {visibleDevs.length === 0 ? (
                <p className="muted small" style={{ marginTop: 12 }}>
                  {L('Δεν βρέθηκαν αποκλίσεις για αυτό το φίλτρο.', 'No deviations found for this filter.')}
                </p>
              ) : (
                <table className="data-table rep-table">
                  <thead>
                    <tr>
                      <th>{L('Παρτίδα', 'Game')}</th>
                      <th>{L('1η απόκλιση', 'First deviation')}</th>
                      <th>{L('Αναμενόμενη', 'Expected')}</th>
                      <th>{L('Παιγμένη', 'Played')}</th>
                      <th>{L('Ποιος ξέφυγε', 'Deviated')}</th>
                      <th />
                    </tr>
                  </thead>
                  <tbody>
                    {visibleDevs.map((d) => {
                      const key = `${d.game.id}:${d.ply}`;
                      const added = Boolean(addedKeys[key]);
                      return (
                        <tr key={key}>
                          <td className="small">
                            <div>
                              <strong>{d.game.white.split(',')[0]}</strong> - <strong>{d.game.black.split(',')[0]}</strong> {resultText(d.game.result)}
                            </div>
                            <div className="muted">
                              {fmtDate(d.game.date)}
                              {d.game.event ? ` · ${d.game.event}` : ''}
                            </div>
                          </td>
                          <td className="rep-dev-move">
                            <code>{d.moveLabel}</code>
                            {d.lineBefore && (
                              <div className="muted small" title={d.lineBefore}>
                                {d.lineBefore.length > 42 ? `${d.lineBefore.slice(0, 42)}…` : d.lineBefore}
                              </div>
                            )}
                          </td>
                          <td>
                            <span className="rep-move-expected">{d.expected.slice(0, 4).join(', ')}</span>
                          </td>
                          <td>
                            <span className="rep-move-played">{d.played}</span>
                          </td>
                          <td>
                            <span className={`rep-who-badge ${d.who}`}>
                              {d.deviator === 'white' ? L('Λευκός', 'White') : L('Μαύρος', 'Black')} · {d.who === 'mine' ? L('Δική μου', 'Mine') : L('Αντιπάλου', 'Opponent')}
                            </span>
                          </td>
                          <td>
                            <div className="row gap">
                              <button className="small-btn" onClick={() => onOpenGame(gamesDb, d.game.id, d.ply)}>
                                {L('Άνοιγμα στη θέση', 'Open at move')}
                              </button>
                              <button
                                className="small-btn"
                                disabled={addingKey === key || added}
                                onClick={() => void addDeviation(d)}
                              >
                                {added ? L('Προστέθηκε', 'Added') : L('Προσθήκη στο ρεπερτόριο', 'Add to repertoire')}
                              </button>
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              )}
            </>
          )}
        </>
      )}
    </div>
  );
}
