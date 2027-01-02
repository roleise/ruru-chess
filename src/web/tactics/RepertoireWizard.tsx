/**
 * Leela + Maia + GM Specialists Repertoire Builder Wizard dialog.
 * Simple 3-item main UI (Opening & Side, Elo & Style, Build) with automatic 6-signal orchestration,
 * friendly 1-click Lc0 fallback when Leela/Maia are missing, and a collapsed-by-default Advanced drawer.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Bot, Check, ChevronDown, ChevronRight, Database, Play, Sparkles, Square, Swords, Users } from 'lucide-react';
import { Position, START_FEN } from '../../core/chess.ts';
import { TOBY_ID } from '../../core/toby.ts';
import { parseGames } from '../../core/pgn.ts';
import { buildRepertoireIndex, posKey } from '../../core/repertoire/deviations.ts';
import {
  presetForElo,
  type GmSpecialist,
  type OpeningCatalogEntry,
  type RepertoireBuildResult,
  type RepertoireDepthMode,
  type RepertoireProgress,
  type RepertoireSide,
  type RepertoireStyle,
} from '../../core/repertoire/index.ts';
import { api, onServerEvent, type DbInfo } from '../api.ts';
import { Lc0Install } from '../components/Lc0Install.tsx';
import { useOpeningAnalysis, useOpeningReference } from '../components/OpeningAnalysis.tsx';
import { notation } from '../assistant/moveLabel.ts';
import { Dialog, Progress } from '../components/ui.tsx';
import { L, Lt, fmtNum, language, type Texts } from '../i18n.ts';
import { useLc0 } from '../play/lc0.ts';
import { reportError, useApp } from '../store.ts';
import { useAssistantStore } from '../assistant/store.ts';

interface Capabilities {
  stockfish: { ready: boolean; engineId: string | null; name: string | null };
  leela: { ready: boolean; engineId: string | null; name: string | null };
  human: {
    maia2Ready: boolean;
    maia1Ready: boolean;
    maia1Levels: number[];
    leelaReady: boolean;
    activeTier: 'maia2' | 'maia1' | 'leela-prior' | 'none';
  };
  referenceDbs: Array<{ id: string; name: string; games: number; indexed: boolean }>;
}

interface BuildJobPayload {
  id: string;
  status: 'running' | 'done' | 'cancelled' | 'error';
  progress: RepertoireProgress;
  result?: RepertoireBuildResult;
  error?: string;
}

const DEPTH_LIGHT: Texts = {
  el: 'Ελαφρύ',
  en: 'Light',
  de: 'Leicht',
  es: 'Ligero',
  fr: 'Léger',
  pt: 'Leve',
  ru: 'Лёгкий',
  tr: 'Hafif',
  uk: 'Легкий',
  uz: 'Yengil',
  zh: '轻量',
};

const DEFAULT_OPENING: OpeningCatalogEntry = {
  eco: 'C60',
  name: 'Ruy Lopez: Cozio Defense',
  pgn: '1. e4 e5 2. Nf3 Nc6 3. Bb5 Nge7',
  movesSan: ['e4', 'e5', 'Nf3', 'Nc6', 'Bb5', 'Nge7'],
  fen: 'r1bqkb1r/ppppnppp/2n5/1B2p3/4P3/5N2/PPPP1PPP/RNBQK2R w KQkq - 4 4',
};

/** Parse raw input as SAN/UCI moves ONLY if every non-move-number token is a legal move from START_FEN. */
function parseAllOpeningMoves(raw: string): { movesSan: string[]; fen: string; pgn: string } | null {
  const tokens = raw
    .replace(/\{[^}]*\}/g, ' ')
    .replace(/\([^)]*\)/g, ' ')
    .split(/\s+/)
    .filter(Boolean);
  const moveTokens: string[] = [];
  for (const t of tokens) {
    if (/^\d+\.+$/.test(t) || t === '*' || t === '1-0' || t === '0-1' || t === '1/2-1/2') continue;
    const clean = t.replace(/^\d+\.+/, '').replace(/[!?]+$/, '');
    if (clean) moveTokens.push(clean);
  }
  if (!moveTokens.length) return null;

  const pos = Position.fromFen(START_FEN);
  const movesSan: string[] = [];
  const pgnParts: string[] = [];
  for (const tok of moveTokens) {
    const m = pos.parseSan(tok) || pos.parseUci(tok);
    if (!m) return null;
    const san = pos.san(m);
    if (pos.turn === 0) pgnParts.push(`${pos.fullmove}. ${san}`);
    else pgnParts.push(san);
    movesSan.push(san);
    pos.makeMove(m);
  }
  return { movesSan, fen: pos.fen(), pgn: pgnParts.join(' ') };
}

function OpeningPreview({ root, dbId, elo, stockfish, pgn }: {
  root: string; dbId: string; elo: number; stockfish: boolean; pgn?: string;
}) {
  const [path, setPath] = useState<string[]>([]);
  const repertoire = useMemo(() => {
    if (!pgn) return;
    const games = parseGames(pgn).map(({ game }, id) => ({ game, id }));
    return buildRepertoireIndex(games);
  }, [pgn]);
  const pos = Position.fromFen(root);
  const labels = path.map((uci, index) => {
    const move = pos.parseUci(uci);
    const prefix = pos.turn === 0 ? pos.fullmove + '.' : index === 0 ? pos.fullmove + '…' : '';
    const label = prefix + notation(pos.san(move));
    pos.makeMove(move);
    return label;
  });
  const fen = pos.fen();
  const reference = useOpeningReference(dbId, fen);
  const expected = new Set(repertoire?.positions.get(posKey(fen))?.expected);
  const moves: Array<{ uci: string; san: string; games: number }> = [...reference.moves];
  if (!reference.loading && pos.status() === 'ongoing') {
    const known = new Set(moves.map(move => move.san));
    for (const move of pos.legalMoves()) {
      const san = pos.san(move);
      if (!known.has(san) && (!reference.moves.length || expected.has(san))) {
        moves.push({ san, uci: pos.moveToUci(move), games: 0 });
      }
    }
  }
  const analysis = useOpeningAnalysis(fen, moves.map(move => move.uci), { targetElo: elo, stockfish });
  const label = pos.fullmove + (pos.turn === 0 ? '.' : '…');
  return <div className="opening-repertoire">
    <div className="opening-path">
      <button type="button" className="btn btn-sm" disabled={!path.length} onClick={() => setPath([])}>
        {L('Αρχική θέση', 'Initial position')}
      </button>
      {path.length > 0 && <button type="button" className="btn btn-sm" onClick={() => setPath(path.slice(0, -1))}>
        {L('Πίσω', 'Back')}
      </button>}
      <span>{labels.join(' ')}</span>
    </div>
    {analysis.controls}
    {reference.loading && <span role="status">…</span>}
    {reference.unavailable && <small>{L('Δεν υπάρχει ευρετήριο θέσεων.', 'No position index.')}</small>}
    <div className="opening-table">
      <table className="data-table compact">
        <thead><tr>
          <th>{L('Κίνηση', 'Move')}</th>
          <th className="num">{L('Παρτίδες', 'Games')}</th>
          <th className="num">{L('Συχνότητα', 'Frequency')}</th>
          {analysis.headers}
        </tr></thead>
        <tbody>{moves.map(move => <tr key={move.uci}>
          <td><button type="button" className="link-btn" onClick={() => setPath([...path, move.uci])}>
            {label}{notation(move.san)}
          </button>{expected.has(move.san) && <small className="opening-in-repertoire">
            <Check size={12} aria-hidden /> {L('Ρεπερτόριο', 'Repertoire')}
          </small>}</td>
          <td className="num">{reference.moves.length ? fmtNum(move.games) : '—'}</td>
          <td className="num">{reference.frequency(move.uci)}</td>
          {analysis.cells(move.uci)}
        </tr>)}</tbody>
      </table>
    </div>
  </div>;
}

export function RepertoireWizard({
  onClose,
  onSaved,
}: {
  onClose: () => void;
  onSaved: (entry: DbInfo, side: RepertoireSide, openTrainer: boolean) => void | Promise<void>;
}) {
  const lc0 = useLc0();
  const hasToby = useApp(state => state.settings?.engines.some(e => e.id === TOBY_ID));
  const [previewOpen, setPreviewOpen] = useState(false);
  const [caps, setCaps] = useState<Capabilities | null>(null);

  // 1. Opening & side (single unified input: search opening name OR paste/type SAN moves)
  const [query, setQuery] = useState('');
  const [matches, setMatches] = useState<OpeningCatalogEntry[]>([]);
  const [selected, setSelected] = useState<OpeningCatalogEntry>(DEFAULT_OPENING);
  const [side, setSide] = useState<RepertoireSide>('black');

  // 2. Elo, Style & Depth (Full/Tournament pre-selected by default)
  const [elo, setElo] = useState(1600);
  const [style, setStyle] = useState<RepertoireStyle>('solid');
  const [depthMode, setDepthMode] = useState<RepertoireDepthMode>('tournament');

  // Advanced (collapsed by default; all installed signals auto-enabled behind the scenes)
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [refDbId, setRefDbId] = useState('');
  const [useExplorer, setUseExplorer] = useState(true);
  const [useHuman, setUseHuman] = useState(true);
  const [useLeela, setUseLeela] = useState(true);
  const [useStockfish, setUseStockfish] = useState(true);
  const [specialists, setSpecialists] = useState<GmSpecialist[]>([]);
  const [loadingSpecs, setLoadingSpecs] = useState(false);
  const [selectedSpecs, setSelectedSpecs] = useState<string[]>([]);

  // Build job & save
  const [job, setJob] = useState<BuildJobPayload | null>(null);
  const [saveName, setSaveName] = useState('');
  const [saving, setSaving] = useState(false);
  const [assistantReady, setAssistantReady] = useState(false);
  const [annotatingAi, setAnnotatingAi] = useState(false);
  const [aiNotesInfo, setAiNotesInfo] = useState<{ applied: number; rejected: number } | null>(null);
  const jobIdRef = useRef<string | null>(null);

  const preset = useMemo(() => presetForElo(elo, depthMode), [elo, depthMode]);

  const parsedInputMoves = useMemo(() => {
    const raw = query.trim();
    if (!raw) return null;
    return parseAllOpeningMoves(raw);
  }, [query]);

  const effectiveOpening = useMemo<OpeningCatalogEntry>(() => {
    if (parsedInputMoves && parsedInputMoves.movesSan.length > 0) {
      const exactCatalog = matches.find((m) => m.fen === parsedInputMoves.fen);
      if (exactCatalog) return exactCatalog;
      return {
        eco: '',
        name: L('Προσαρμοσμένο Άνοιγμα', 'Custom Opening'),
        pgn: parsedInputMoves.pgn,
        movesSan: parsedInputMoves.movesSan,
        fen: parsedInputMoves.fen,
      };
    }
    return selected;
  }, [parsedInputMoves, matches, selected]);

  const loadCaps = useCallback(async () => {
    try {
      const c = await api.get<Capabilities>('/api/repertoire/capabilities');
      setCaps(c);
      setRefDbId((prev) => {
        if (prev && c.referenceDbs.some((d) => d.id === prev)) return prev;
        // Only auto-pick a genuine reference collection (200+ games), never a small generated repertoire
        const indexed = [...c.referenceDbs].filter((d) => d.indexed && d.games >= 200).sort((a, b) => b.games - a.games);
        return indexed[0]?.id ?? '';
      });
    } catch {
      // Ignore transient errors
    }
  }, []);

  useEffect(() => {
    void loadCaps();
  }, [loadCaps, lc0?.leela, lc0?.maia.length]);

  const configVersion = useAssistantStore((s) => s.configVersion);

  useEffect(() => {
    void api
      .get<{ ready: boolean }>('/api/assistant/config')
      .then((r) => setAssistantReady(Boolean(r.ready)))
      .catch(() => setAssistantReady(false));
  }, [configVersion]);

  // Debounced opening search from openings.tsv
  useEffect(() => {
    const q = query.trim();
    if (!q) {
      setMatches([]);
      return;
    }
    let live = true;
    const t = setTimeout(() => {
      void api
        .get<{ openings: OpeningCatalogEntry[] }>(`/api/repertoire/openings?q=${encodeURIComponent(q)}&limit=8`)
        .then((r) => live && setMatches(r.openings))
        .catch(() => live && setMatches([]));
    }, 180);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [query]);

  // Fetch GM specialists whenever refDbId, root FEN, or side changes
  useEffect(() => {
    if (!refDbId) {
      setSpecialists([]);
      setSelectedSpecs([]);
      return;
    }
    let alive = true;
    setLoadingSpecs(true);
    void api
      .post<{ totalGames: number; specialists: GmSpecialist[] }>('/api/repertoire/specialists', {
        dbId: refDbId,
        fen: effectiveOpening.fen,
        side,
      })
      .then((r) => {
        if (!alive) return;
        setSpecialists(r.specialists);
        setSelectedSpecs(r.specialists.slice(0, 3).map((s) => s.name));
      })
      .catch(() => {
        if (!alive) return;
        setSpecialists([]);
        setSelectedSpecs([]);
      })
      .finally(() => {
        if (alive) setLoadingSpecs(false);
      });
    return () => {
      alive = false;
    };
  }, [refDbId, effectiveOpening.fen, side]);

  // Subscribe to live server progress events
  useEffect(() => {
    return onServerEvent('repertoireBuild', (payload: BuildJobPayload) => {
      if (!payload || payload.id !== jobIdRef.current) return;
      setJob(payload);
      if (payload.status === 'done' && payload.result) {
        setSaveName(payload.result.title);
      }
    });
  }, []);

  const running = job?.status === 'running';
  const result = job?.status === 'done' ? job.result : null;

  const startBuild = async () => {
    if (running) return;
    setAiNotesInfo(null);
    try {
      const lang = language() === 'el' ? 'el' : 'en';
      const created = await api.post<BuildJobPayload>('/api/repertoire/build', {
        openingName: effectiveOpening.name,
        eco: effectiveOpening.eco,
        rootMovesSan: effectiveOpening.movesSan,
        rootFen: effectiveOpening.fen,
        side,
        elo,
        style,
        depthMode,
        lang,
        refDbId: refDbId || null,
        useExplorer,
        useHuman,
        useLeela,
        useStockfish,
        selectedSpecialists: selectedSpecs,
      });
      jobIdRef.current = created.id;
      setJob(created);
    } catch (err) {
      reportError(err);
    }
  };

  const cancelBuild = async () => {
    const id = jobIdRef.current;
    if (!id) return;
    try {
      await api.post(`/api/repertoire/build/${id}/cancel`, {});
    } catch {
      // Ignore cancel error
    }
  };

  const handleClose = () => {
    if (running) void cancelBuild();
    onClose();
  };

  const handleAiAnnotate = async () => {
    if (!result || annotatingAi) return;
    setAnnotatingAi(true);
    try {
      const lang = language() === 'el' ? 'el' : 'en';
      const r = await api.post<{ combinedPgn: string; appliedNotes: number; rejectedNotes: number; chapters: number }>(
        '/api/assistant/annotate-repertoire',
        {
          pgn: result.combinedPgn,
          openingName: result.title,
          side,
          elo,
          lang,
        },
      );
      setJob((prev) =>
        prev && prev.result ? { ...prev, result: { ...prev.result, combinedPgn: r.combinedPgn } } : prev,
      );
      setAiNotesInfo({ applied: r.appliedNotes, rejected: r.rejectedNotes });
    } catch (err) {
      reportError(err);
    } finally {
      setAnnotatingAi(false);
    }
  };

  const handleSave = async (openTrainer: boolean) => {
    if (!result || saving) return;
    setSaving(true);
    try {
      const r = await api.post<{ entry: DbInfo; games: number }>('/api/repertoire/save', {
        jobId: job?.id,
        name: saveName.trim() || result.title,
        pgn: result.combinedPgn,
      });
      onClose();
      await onSaved(r.entry, side, openTrainer);
    } catch (err) {
      reportError(err);
    } finally {
      setSaving(false);
    }
  };

  const toggleSpec = (name: string) => {
    setSelectedSpecs((prev) => (prev.includes(name) ? prev.filter((x) => x !== name) : [...prev, name]));
  };

  const pct =
    job && job.progress.total > 0
      ? Math.min(100, Math.round((job.progress.done / job.progress.total) * 100))
      : 0;

  const needsLc0 = Boolean(caps && (!caps.leela.ready || (!caps.human.maia2Ready && !caps.human.maia1Ready)));

  const activeSignalsSummary = useMemo(() => {
    const active: string[] = [];
    if (useStockfish && caps?.stockfish.ready) active.push('Stockfish');
    if (useLeela && caps?.leela.ready) active.push('Leela');
    if (useHuman && caps?.human.maia2Ready) active.push('Maia-2');
    else if (useHuman && caps?.human.maia1Ready) active.push('Maia');
    if (useExplorer) active.push('Lichess');
    if (refDbId) active.push(L('Βάση αναφοράς', 'Reference database'));
    return active.join(' · ');
  }, [caps, useStockfish, useLeela, useHuman, useExplorer, refDbId]);

  return (
    <Dialog
      title={L('Χτίσε Ρεπερτόριο (Leela + Maia)', 'Build Repertoire (Leela + Maia)')}
      onClose={handleClose}
      width={680}
      footer={
        <>
          <button type="button" onClick={handleClose}>
            {L('Άκυρο', 'Cancel')}
          </button>
          {running ? (
            <button type="button" onClick={() => void cancelBuild()}>
              <Square size={14} aria-hidden />
              {L('Διακοπή', 'Stop')}
            </button>
          ) : !result ? (
            <button type="button" className="primary" onClick={() => void startBuild()}>
              <Sparkles size={14} aria-hidden />
              {L('Δημιουργία ρεπερτορίου', 'Build repertoire')}
            </button>
          ) : (
            <>
              <button type="button" disabled={saving} onClick={() => void startBuild()}>
                <Play size={14} aria-hidden />
                {L('Εκ νέου', 'Rebuild')}
              </button>
              <button type="button" disabled={saving} onClick={() => void handleSave(true)}>
                <Swords size={14} aria-hidden />
                {L('Αποθήκευση & Εξάσκηση', 'Save & Train')}
              </button>
              <button type="button" className="primary" disabled={saving} onClick={() => void handleSave(false)}>
                <Database size={14} aria-hidden />
                {L('Αποθήκευση & Άνοιγμα βάσης', 'Save & Open database')}
              </button>
            </>
          )}
        </>
      }
    >
      <div className="rw-body">
        {/* 1. Opening & Side (single unified search / SAN input) */}
        <section className="rw-sec">
          <h3>{L('1. Άνοιγμα και πλευρά', '1. Opening and side')}</h3>
          <div className="rw-row">
            <div className="rw-search-wrap">
              <input
                type="text"
                value={query}
                disabled={running}
                onChange={(e) => {
                  setQuery(e.target.value);
                  setJob(null);
                }}
                placeholder={L(
                  'Όνομα ανοίγματος ή κινήσεις (π.χ. Cozio ή 1. e4 e5 2. Nf3 Nc6 3. Bb5 Nge7)…',
                  'Opening name or moves (e.g. Cozio or 1. e4 e5 2. Nf3 Nc6 3. Bb5 Nge7)…',
                )}
              />
              {matches.length > 0 && (
                <div className="rw-matches">
                  {matches.map((m) => (
                    <button
                      key={`${m.eco}:${m.name}:${m.pgn}`}
                      type="button"
                      className="rw-match-item"
                      onClick={() => {
                        setSelected(m);
                        setQuery('');
                        setMatches([]);
                        setJob(null);
                      }}
                    >
                      <span className="rw-eco">{m.eco}</span>
                      <span className="rw-mname">{m.name}</span>
                      <span className="rw-mpgn">{m.pgn}</span>
                    </button>
                  ))}
                </div>
              )}
            </div>
            <div className="rw-seg">
              <button
                type="button"
                className={side === 'white' ? 'primary' : ''}
                disabled={running}
                onClick={() => {
                  setSide('white');
                  setJob(null);
                }}
              >
                <span className="op-dot w" aria-hidden />
                {L('Λευκά', 'White')}
              </button>
              <button
                type="button"
                className={side === 'black' ? 'primary' : ''}
                disabled={running}
                onClick={() => {
                  setSide('black');
                  setJob(null);
                }}
              >
                <span className="op-dot b" aria-hidden />
                {L('Μαύρα', 'Black')}
              </button>
            </div>
          </div>
          <div className="rw-picked">
            <strong>{effectiveOpening.eco ? `${effectiveOpening.eco} ` : ''}{effectiveOpening.name}</strong>
            <span className="muted">{effectiveOpening.pgn}</span>
          </div>
        </section>

        {/* 2. Elo & Style */}
        <section className="rw-sec">
          <h3>{L('2. Επίπεδο (Elo) και στυλ', '2. Rating (Elo) and style')}</h3>
          <div className="rw-elo-row">
            <label htmlFor="rw-elo-num">{L('Στόχος Elo:', 'Target Elo:')}</label>
            <input
              id="rw-elo-range"
              type="range"
              min={800}
              max={2400}
              step={50}
              value={elo}
              disabled={running}
              onChange={(e) => {
                setElo(Number(e.target.value));
                setJob(null);
              }}
            />
            <input
              id="rw-elo-num"
              type="number"
              min={600}
              max={2800}
              step={50}
              value={elo}
              disabled={running}
              onChange={(e) => {
                const v = Number(e.target.value);
                if (Number.isFinite(v)) {
                  setElo(v);
                  setJob(null);
                }
              }}
              className="rw-elo-input"
            />
          </div>
          {hasToby && <details open={previewOpen} onToggle={event => setPreviewOpen(event.currentTarget.open)}>
            <summary>Toby{useStockfish && ' + Stockfish'} · {caps?.referenceDbs.find(db => db.id === refDbId)?.name
              ?? L('Χωρίς βάση αναφοράς', 'No reference database')}</summary>
            {previewOpen && Number.isInteger(elo) && elo >= 600 && elo <= 2800 &&
              <OpeningPreview key={effectiveOpening.fen} root={effectiveOpening.fen} dbId={refDbId} elo={elo}
                stockfish={useStockfish} pgn={result?.combinedPgn} />}
          </details>}
          <div className="rw-styles">
            {(
              [
                ['solid', L('Συμπαγές', 'Solid')],
                ['aggressive', L('Επιθετικό', 'Aggressive')],
                ['simple', L('Απλό', 'Simple')],
              ] as Array<[RepertoireStyle, string]>
            ).map(([k, label]) => (
              <button
                key={k}
                type="button"
                className={style === k ? 'primary' : ''}
                disabled={running}
                onClick={() => {
                  setStyle(k);
                  setJob(null);
                }}
              >
                {label}
              </button>
            ))}
          </div>
          <div className="rw-styles" style={{ marginTop: 8 }}>
            <span className="muted small" style={{ alignSelf: 'center', marginRight: 4 }}>{L('Βάθος:', 'Depth:')}</span>
            {(
              [
                ['quick', Lt(DEPTH_LIGHT)],
                ['standard', L('Κανονικό', 'Normal')],
                ['tournament', L('Βαθύ', 'Deep')],
              ] as Array<[RepertoireDepthMode, string]>
            ).map(([k, label]) => (
              <button
                key={k}
                type="button"
                className={depthMode === k ? 'primary' : ''}
                disabled={running}
                onClick={() => {
                  setDepthMode(k);
                  setJob(null);
                }}
              >
                {label}
              </button>
            ))}
          </div>
          <p className="muted small rw-preset-note">
            {L(
              `Αυτόματο βάθος +${preset.extraFullMoves} κινήσεις · έως ${preset.maxChapters} κεφάλαια.`,
              `Auto depth +${preset.extraFullMoves} moves · up to ${preset.maxChapters} chapters.`,
            )}
            {activeSignalsSummary ? ` · ${activeSignalsSummary}` : ''}
          </p>
        </section>

        {needsLc0 && (
          <div className="rw-fallback-box">
            <p className="small muted">
              {L(
                'Μπορείς να χτίσεις ρεπερτόριο και τώρα με όσα σήματα είναι διαθέσιμα (π.χ. Stockfish + Lichess Explorer), ή να εγκαταστήσεις Leela και Maia με 1 κλικ:',
                'You can build a repertoire right now with the available signals (such as Stockfish + Lichess Explorer), or install Leela and Maia in 1 click:',
              )}
            </p>
            <Lc0Install compact />
          </div>
        )}

        {/* Collapsed-by-default Advanced options */}
        <div className="rw-adv-wrap">
          <button
            type="button"
            className="rw-adv-toggle"
            onClick={() => setShowAdvanced((v) => !v)}
            aria-expanded={showAdvanced}
          >
            {showAdvanced ? <ChevronDown size={14} aria-hidden /> : <ChevronRight size={14} aria-hidden />}
            <span>{L('Προχωρημένα (GM Specialists, πηγές)', 'Advanced (GM Specialists, signals)')}</span>
          </button>

          {showAdvanced && (
            <section className="rw-sec rw-adv-body">
              <div className="rw-styles">
                <button
                  type="button"
                  className={style === 'gm' ? 'primary' : ''}
                  disabled={running}
                  onClick={() => {
                    setStyle(style === 'gm' ? 'solid' : 'gm');
                    setJob(null);
                  }}
                >
                  {L('Στυλ GM Specialists', 'GM Specialist Style')}
                </button>
              </div>

              <div className="rw-signals">
                <label className="rw-chk">
                  <input type="checkbox" checked={useExplorer} disabled={running} onChange={(e) => setUseExplorer(e.target.checked)} />
                  <span>{L('Lichess Explorer (online)', 'Lichess Explorer (online)')}</span>
                </label>
                <label className="rw-chk">
                  <input
                    type="checkbox"
                    checked={useHuman && Boolean(caps && caps.human.activeTier !== 'none')}
                    disabled={running || !caps || caps.human.activeTier === 'none'}
                    onChange={(e) => setUseHuman(e.target.checked)}
                  />
                  <span>
                    {caps?.human.maia2Ready
                      ? 'Maia-2'
                      : caps?.human.maia1Ready
                        ? L('Maia (ανθρώπινες απαντήσεις)', 'Maia (human replies)')
                        : L('Maia (δεν έχει εγκατασταθεί)', 'Maia (not installed)')}
                  </span>
                </label>
                <label className="rw-chk">
                  <input
                    type="checkbox"
                    checked={useLeela && Boolean(caps?.leela.ready)}
                    disabled={running || !caps?.leela.ready}
                    onChange={(e) => setUseLeela(e.target.checked)}
                  />
                  <span>
                    {caps?.leela.ready
                      ? L('Leela (WDL + Sharpness)', 'Leela (WDL + Sharpness)')
                      : L('Leela (δεν έχει εγκατασταθεί)', 'Leela (not installed)')}
                  </span>
                </label>
                <label className="rw-chk">
                  <input
                    type="checkbox"
                    checked={useStockfish && Boolean(caps?.stockfish.ready)}
                    disabled={running || !caps?.stockfish.ready}
                    onChange={(e) => setUseStockfish(e.target.checked)}
                  />
                  <span>
                    {caps?.stockfish.ready
                      ? L('Stockfish Safety Gate', 'Stockfish Safety Gate')
                      : L('Stockfish (δεν βρέθηκε)', 'Stockfish (not found)')}
                  </span>
                </label>
              </div>

              <div className="rw-ref-row">
                <label htmlFor="rw-ref-db">{L('Βάση αναφοράς (GM Specialists):', 'Reference database (GM Specialists):')}</label>
                <select
                  id="rw-ref-db"
                  value={refDbId}
                  disabled={running}
                  onChange={(e) => setRefDbId(e.target.value)}
                >
                  <option value="">{L('Καμία (χωρίς βάση αναφοράς)', 'None (no reference database)')}</option>
                  {(caps?.referenceDbs ?? []).map((d) => (
                    <option key={d.id} value={d.id}>
                      {d.name} ({fmtNum(d.games)})
                    </option>
                  ))}
                </select>
              </div>

              {refDbId && (
                <div className="rw-specs">
                  <div className="rw-specs-head">
                    <Users size={14} aria-hidden />
                    <span>
                      {loadingSpecs
                        ? L('Αναζήτηση GM Specialists στη βάση…', 'Searching GM Specialists in database…')
                        : specialists.length > 0
                          ? L(`Βρέθηκαν ${specialists.length} GM Specialists:`, `Found ${specialists.length} GM Specialists:`)
                          : L('Δεν βρέθηκαν παίκτες με αρκετές παρτίδες σε αυτή τη θέση.', 'No players with enough games found in this position.')}
                    </span>
                  </div>
                  {specialists.length > 0 && (
                    <div className="rw-spec-list">
                      {specialists.map((s) => (
                        <label key={s.playerId} className="rw-spec-chip">
                          <input
                            type="checkbox"
                            checked={selectedSpecs.includes(s.name)}
                            disabled={running}
                            onChange={() => toggleSpec(s.name)}
                          />
                          <span>
                            {s.name} ({fmtNum(s.games)}, {s.scorePct}%)
                          </span>
                        </label>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </section>
          )}
        </div>

        {/* Progress & Preview */}
        {running && job && (
          <section className="rw-sec rw-progress">
            <div className="rw-prog-top">
              <span>
                {L('Χτίσιμο ρεπερτορίου…', 'Building repertoire…')}{' '}
                {job.progress.currentLine ? `(${job.progress.currentLine})` : ''}
              </span>
              <span className="tnum">
                {job.progress.done}/{job.progress.total} ({pct}%)
              </span>
            </div>
            <Progress value={pct / 100} />
          </section>
        )}

        {job?.status === 'cancelled' && (
          <div className="muted small">{L('Η δημιουργία ρεπερτορίου ακυρώθηκε.', 'Repertoire build was cancelled.')}</div>
        )}

        {job?.status === 'error' && (
          <div className="error-text small">{job.error}</div>
        )}

        {result && (
          <section className="rw-sec rw-preview">
            <div className="rw-preview-head">
              <Check size={16} aria-hidden />
              <strong>
                {L(
                  `Έτοιμο: ${result.stats.chapters} κεφάλαια, ${result.stats.positions} θέσεις, ${result.stats.totalLines} γραμμές (βάθος έως κίνηση ${result.stats.maxFullMove}).`,
                  `Ready: ${result.stats.chapters} chapters, ${result.stats.positions} positions, ${result.stats.totalLines} lines (depth up to move ${result.stats.maxFullMove}).`,
                )}
              </strong>
            </div>
            <div className="rw-chapters">
              {result.chapters.map((ch) => (
                <div key={ch.index} className="rw-ch-item">
                  <span className="rw-ch-title">{ch.title}</span>
                  <span className="muted small tnum">
                    {ch.lineCount} {L('γραμμές', 'lines')} · {ch.positionCount} {L('θέσεις', 'positions')}
                  </span>
                </div>
              ))}
            </div>
            {assistantReady && (
              <div className="rw-save-row" style={{ justifyContent: 'space-between', alignItems: 'center' }}>
                <button
                  type="button"
                  className="kb-btn sm"
                  disabled={annotatingAi || saving}
                  onClick={() => void handleAiAnnotate()}
                >
                  <Bot size={14} aria-hidden />
                  {annotatingAi
                    ? L('Εμπλουτισμός με AI σχόλια…', 'Adding AI coach notes…')
                    : aiNotesInfo
                      ? L('Ξανά σχόλια AI', 'Regenerate AI notes')
                      : L('Προσθήκη επαληθευμένων σχολίων AI', 'Add verified AI coach notes')}
                </button>
                {aiNotesInfo && (
                  <span className="muted small tnum">
                    +{aiNotesInfo.applied} {L('επαληθευμένα σχόλια', 'verified notes')}
                  </span>
                )}
              </div>
            )}
            <div className="rw-save-row">
              <label htmlFor="rw-save-name">{L('Όνομα βάσης:', 'Database name:')}</label>
              <input
                id="rw-save-name"
                type="text"
                value={saveName}
                onChange={(e) => setSaveName(e.target.value)}
              />
            </div>
          </section>
        )}
      </div>
    </Dialog>
  );
}
