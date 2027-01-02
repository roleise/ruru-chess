/**
 * One private tournament: the header (name, format, progress), its pages (rounds, standings or crosstable, players;
 * a knockout has the bracket and the players) and the menu. Changes go to the local server one at a time; the page
 * reloads when another window changes the tournament.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { Activity, FastForward, History, MoreVertical, Printer, TriangleAlert, X } from 'lucide-react';
import { maxSwissRounds } from '../../core/tournament/advisor.ts';
import { earlyEnd } from '../../core/tournament/assist.ts';
import { tourGame } from '../../core/tournament/games.ts';
import { progress } from '../../core/tournament/progress.ts';
import { lastEnteredRound } from '../../core/tournament/standings.ts';
import type { GameRef } from '../../core/tournament/state.ts';
import type { ErrCode, Player, Result } from '../../core/tournament/types.ts';
import { api, ApiError, onServerEvent } from '../api.ts';
import { ContextMenu, Dialog, type MenuItem } from '../components/ui.tsx';
import { Segmented } from '../components/ui/Segmented.tsx';
import { L, Lv } from '../i18n.ts';
import { playServer, serverBusy, serverDown } from '../online/server.ts';
import { OWLS } from '../../core/play/owls.ts';
import { useLc0 } from '../play/lc0.ts';
import { BotAvatar, PlayGame } from '../play/PlayGame.tsx';
import { NO_HINTS, type PlayResult, type PlaySettings } from '../play/session.ts';
import { fetchMaia2 } from '../play/maia2.ts';
import { newTabId, useApp } from '../store.ts';
import { botSpecFor, patchTournamentPgnHeaders } from './botMatch.ts';
import { LiveBotArena } from './LiveBotArena.tsx';
import {
  getAutoStartedRound,
  setAutoStartedRound,
  useLiveBotStore,
  type LiveBotBoardSpec,
  type LiveSpeedMode,
} from './liveBotStore.ts';
import { OnlineTourMatch, type OnlineTourRoom } from './OnlineTourMatch.tsx';
import { BracketView } from './BracketView.tsx';
import { ConfirmDelete, deleteTournamentText } from './ConfirmDelete.tsx';
import { CrossView } from './CrossView.tsx';
import { GameCheck } from './GameCheck.tsx';
import { PlayersView } from './PlayersView.tsx';
import { PrintView } from './PrintView.tsx';
import { RoundView } from './RoundView.tsx';
import { StandingsView } from './StandingsView.tsx';
import { goTo, loadList, refKey, type OpenDoc, type TourCtx, type TourTab } from './store.ts';
import { clockText, errorText, formatName, matchGamesText, playersText, progressText, refusedText, tourDbName } from './texts.ts';

type ChangeOut = { ok: true; doc: Omit<OpenDoc, 'fromBak'> } | { ok: false; code: ErrCode; data?: Record<string, unknown> };
type EnterOut = { ok: true; dbId: string; gameId: number; doc?: Omit<OpenDoc, 'fromBak'> } | { ok: false; code: ErrCode };

type Ask = 'rename' | 'rounds' | 'end' | 'delete' | null;

interface ActiveLocalMatch {
  ref: GameRef;
  white: Player;
  black: Player;
  friend: boolean;
  playSettings: PlaySettings;
  roundLabel: string;
  date: string;
}

interface ActiveArenaView {
  focusKey: string | null;
}

export function TournamentPage({ id }: { id: string }) {
  const [doc, setDoc] = useState<OpenDoc | null>(null);
  // once opened from the backup copy, the notice stays while the page is open (a change writes the file again)
  const [fromBak, setFromBak] = useState(false);
  const [error, setError] = useState('');
  const [loadError, setLoadError] = useState('');
  const [tab, setTab] = useState<TourTab>('rounds');
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const [ask, setAsk] = useState<Ask>(null);
  // the print page (mockup 12) in place of the tournament page
  const [printing, setPrinting] = useState(false);
  const [activeMatch, setActiveMatch] = useState<ActiveLocalMatch | null>(null);
  const [onlineRoom, setOnlineRoom] = useState<OnlineTourRoom | null>(null);
  const [arenaView, setArenaView] = useState<ActiveArenaView | null>(null);
  const [savedRefs, setSavedRefs] = useState<Set<string>>(() => new Set());
  const latest = useRef<OpenDoc | null>(null);
  const library = useApp((a) => a.library);
  const settings = useApp((a) => a.settings);
  const lc0 = useLc0();
  const liveSession = useLiveBotStore((st) => st.sessions[id]);
  const startOrAttachLive = useLiveBotStore((st) => st.startOrAttach);
  const setLiveSpeed = useLiveBotStore((st) => st.setSpeed);
  const stopLiveSession = useLiveBotStore((st) => st.stopSession);
  const queue = useRef<Promise<unknown>>(Promise.resolve());

  const loadSavedRefs = useCallback(() => {
    void api
      .get<{ games: Array<{ ref: GameRef }> }>(`/api/tournaments/${id}/games`)
      .then((r) => setSavedRefs(new Set((r.games ?? []).map((x) => refKey(x.ref)))))
      .catch(() => {});
  }, [id]);

  const show = (d: OpenDoc) => {
    latest.current = d;
    setDoc(d);
  };
  const load = useCallback(
    () =>
      api.get<OpenDoc>(`/api/tournaments/${id}`).then(
        (d) => {
          show(d);
          if (d.fromBak) setFromBak(true);
          setLoadError('');
        },
        (e: unknown) => setLoadError(errorText(e)),
      ),
    [id],
  );
  useEffect(() => {
    void load();
    loadSavedRefs();
    return onServerEvent('tournaments', (m: { id: string; rev: number | null }) => {
      if (m.id !== id) return;
      // deleted (here or in another window): back to the list
      if (m.rev === null) goTo({ page: 'home' });
      else if (m.rev !== latest.current?.rev) {
        void load();
        loadSavedRefs();
      }
    });
  }, [id, load, loadSavedRefs]);

  const change = useCallback(
    (body: Record<string, unknown>, rev?: number): Promise<string> => {
      const send = async (): Promise<string> => {
        const at = rev ?? latest.current?.rev;
        try {
          const out = await api.post<ChangeOut>(`/api/tournaments/${id}`, { ...body, rev: at });
          if (!out.ok) return refusedText(out.code, out.data);
          show({ ...out.doc, fromBak: false });
          // a change that went through (from a dialog or a popover too) takes an older error away
          setError('');
          return '';
        } catch (e) {
          if (e instanceof ApiError && e.message === 'REV') void load();
          return errorText(e);
        }
      };
      const p = queue.current.then(send);
      queue.current = p.catch(() => undefined);
      return p;
    },
    [id, load],
  );

  // "Enter the game": after the changes already sent, as it may write the tournament (its new database)
  const enter = useCallback(
    (ref: GameRef) => {
      const send = async () => {
        try {
          const out = await api.post<EnterOut>(`/api/tournaments/${id}/game`, { ref, dbName: tourDbName(latest.current?.state.name ?? '') });
          if (!out.ok) return setError(refusedText(out.code));
          if (out.doc) show({ ...out.doc, fromBak: false });
          setError('');
          useApp.getState().openTab({ id: newTabId('game'), kind: 'game', title: '…', source: { dbId: out.dbId, gameId: out.gameId } });
        } catch (e) {
          setError(errorText(e));
        }
      };
      const p = queue.current.then(send);
      queue.current = p.catch(() => undefined);
    },
    [id],
  );

  const recordGame = useCallback(
    (ref: GameRef, result: Result, pgn: string): Promise<string> => {
      const sendOnce = async (at: number): Promise<{ err: string; retry?: boolean }> => {
        try {
          const out = await api.post<ChangeOut>(`/api/tournaments/${id}/record`, {
            rev: at,
            ref,
            result,
            pgn,
            dbName: tourDbName(latest.current?.state.name ?? ''),
          });
          if (!out.ok) return { err: refusedText(out.code, out.data) };
          show({ ...out.doc, fromBak: false });
          if (pgn.trim()) {
            setSavedRefs((prev) => {
              const next = new Set(prev);
              next.add(refKey(ref));
              return next;
            });
          }
          setError('');
          return { err: '' };
        } catch (e) {
          if (e instanceof ApiError && e.message === 'REV') return { err: errorText(e), retry: true };
          return { err: errorText(e) };
        }
      };
      const run = async (): Promise<string> => {
        const at = latest.current?.rev;
        if (at === undefined) return '';
        const first = await sendOnce(at);
        if (!first.retry) return first.err;
        try {
          const fresh = await api.get<OpenDoc>(`/api/tournaments/${id}`);
          show(fresh);
          const second = await sendOnce(fresh.rev);
          return second.err;
        } catch (e) {
          void load();
          return errorText(e);
        }
      };
      const p = queue.current.then(run);
      queue.current = p.catch(() => undefined);
      return p;
    },
    [id, load],
  );

  const defaultEngineId = () => {
    const engines = (settings?.engines ?? []).filter((e) => !e.human);
    if (!engines.length) return '';
    return settings?.defaultEngine && engines.some((e) => e.id === settings.defaultEngine) ? settings.defaultEngine : engines[0].id;
  };

  const playLocalGame = useCallback(
    (ref: GameRef) => {
      const cur = latest.current;
      if (!cur) return;
      const g = tourGame(id, cur.state, ref);
      if (!g) return;
      const white = cur.state.players.find((x) => x.id === g.white);
      const black = cur.state.players.find((x) => x.id === g.black);
      if (!white || !black) return;
      if (white.bot && black.bot) return;
      const rn = 'round' in ref ? ref.round : cur.state.matches.find((m) => m.id === ref.match)?.round ?? 1;
      const date = cur.meta.dates[rn] || cur.meta.created.slice(0, 10);
      const roundLabel = 'round' in ref ? `${ref.round}.${ref.board}` : `${ref.match}.${ref.game}`;
      const clock = { base: cur.meta.clock.minutes * 60, inc: cur.meta.clock.increment };

      if (!white.bot && !black.bot) {
        // Human vs Human: Pass & Play on the same board inside Ruru
        setActiveMatch({
          ref,
          white,
          black,
          friend: true,
          roundLabel,
          date,
          playSettings: {
            color: 'white',
            bot: { ...OWLS[0], name: [black.name, black.name] },
            engineId: '',
            clock,
            hints: NO_HINTS,
          },
        });
        return;
      }

      const engineId = defaultEngineId();
      const botPlayer = white.bot ? white : black;
      const spec = botSpecFor(botPlayer.bot!, botPlayer.name);
      if (spec.kind !== 'maia' && spec.kind !== 'leela' && !engineId) {
        setError(L('Χρειάζεται εγκατεστημένη μηχανή (π.χ. Stockfish) για παρτίδα με bot.', 'An installed engine (e.g. Stockfish) is needed to play against a bot.'));
        return;
      }
      const userColor: 'white' | 'black' = white.bot ? 'black' : 'white';
      setActiveMatch({
        ref,
        white,
        black,
        friend: false,
        roundLabel,
        date,
        playSettings: {
          color: userColor,
          bot: spec,
          engineId: spec.kind === 'leela' ? (lc0?.leela ?? '') : engineId,
          clock,
          hints: NO_HINTS,
        },
      });
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [id, settings, lc0],
  );

  const playOnlineGame = useCallback(
    (ref: GameRef) => {
      const cur = latest.current;
      if (!cur) return;
      const g = tourGame(id, cur.state, ref);
      if (!g) return;
      const white = cur.state.players.find((x) => x.id === g.white);
      const black = cur.state.players.find((x) => x.id === g.black);
      if (!white || !black) return;
      const rn = 'round' in ref ? ref.round : cur.state.matches.find((m) => m.id === ref.match)?.round ?? 1;
      const date = cur.meta.dates[rn] || cur.meta.created.slice(0, 10);
      const roundLabel = 'round' in ref ? `${ref.round}.${ref.board}` : `${ref.match}.${ref.game}`;
      const ui = (settings?.ui ?? {}) as Record<string, unknown>;
      const srv = playServer(ui).trim().replace(/\/+$/, '');
      setError('');
      void fetch(`${srv}/api/new`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: white.name,
          color: 'white',
          tc: { base: cur.meta.clock.minutes * 60, inc: cur.meta.clock.increment },
        }),
      })
        .then(async (res) => {
          if (res.status === 429) throw new Error(serverBusy());
          if (!res.ok) throw new Error(`HTTP ${res.status}`);
          return (await res.json()) as { id: string; token: string };
        })
        .then((r) => {
          setOnlineRoom({ ref, roundLabel, date, white, black, server: srv, roomId: r.id, token: r.token });
        })
        .catch((err) => {
          setError((err as Error).message || serverDown(srv));
        });
    },
    [id, settings],
  );

  const buildBoardSpecs = useCallback(
    (refs: GameRef[]): LiveBotBoardSpec[] => {
      const cur = latest.current;
      if (!cur) return [];
      const specs: LiveBotBoardSpec[] = [];
      for (const ref of refs) {
        const g = tourGame(id, cur.state, ref);
        if (!g || g.result !== null) continue;
        const white = cur.state.players.find((x) => x.id === g.white);
        const black = cur.state.players.find((x) => x.id === g.black);
        if (!white?.bot || !black?.bot) continue;
        const rn = 'round' in ref ? ref.round : cur.state.matches.find((m) => m.id === ref.match)?.round ?? 1;
        const date = cur.meta.dates[rn] || cur.meta.created.slice(0, 10);
        const boardNo = 'round' in ref ? ref.board : ref.game;
        specs.push({
          key: refKey(ref),
          ref,
          boardNo,
          roundLabel: 'round' in ref ? `${ref.round}.${ref.board}` : `${ref.match}.${ref.game}`,
          date,
          white,
          black,
        });
      }
      return specs;
    },
    [id],
  );

  const launchBotsPersistent = useCallback(
    (refs: GameRef[], opts: { openArena: boolean; focusRef?: GameRef; speed?: LiveSpeedMode }) => {
      const cur = latest.current;
      if (!cur) return;
      const engineId = defaultEngineId();
      if (!engineId && !lc0?.leela) {
        setError(L('Χρειάζεται εγκατεστημένη μηχανή (π.χ. Stockfish) για παρτίδες bots.', 'An installed engine (e.g. Stockfish) is needed to run bot games.'));
        return;
      }
      const specs = buildBoardSpecs(refs);
      if (!specs.length) {
        // Still allow viewing an already-running live session even if all clicked refs were finished
        if (opts.openArena && useLiveBotStore.getState().sessions[id]) {
          setArenaView({ focusKey: opts.focusRef ? refKey(opts.focusRef) : null });
        }
        return;
      }
      startOrAttachLive({
        tournamentId: id,
        tournamentName: cur.state.name,
        boards: specs,
        engineId,
        leelaId: lc0?.leela ?? '',
        initialSpeed: opts.speed,
        onRecordGame: recordGame,
      });
      if (opts.openArena) {
        setArenaView({ focusKey: opts.focusRef ? refKey(opts.focusRef) : null });
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [id, settings, lc0, buildBoardSpecs, startOrAttachLive, recordGame],
  );

  const watchLiveBots = useCallback(
    (refs: GameRef[], focusRef?: GameRef) => {
      const running = useLiveBotStore.getState().sessions[id]?.running;
      launchBotsPersistent(refs, { openArena: true, focusRef, speed: running ? undefined : 'live' });
    },
    [id, launchBotsPersistent],
  );

  const runBotGames = useCallback(
    (refs: GameRef[]) => {
      launchBotsPersistent(refs, { openArena: false, speed: 'instant' });
    },
    [launchBotsPersistent],
  );

  const cancelBots = useCallback(() => {
    stopLiveSession(id);
  }, [id, stopLiveSession]);

  const owls = doc?.state.players.some((p) => p.bot) ?? false;
  useEffect(() => {
    if (owls) void fetchMaia2(settings);
  }, [owls, settings]);

  // Auto-start Bot-vs-Bot boards of the active round LIVE in the background whenever a new round is paired!
  useEffect(() => {
    if (!doc) return;
    if (doc.meta.mode === 'otb') return;
    const s = doc.state;
    const engineId = defaultEngineId();
    if (!engineId && !lc0?.leela) return;
    if (s.format !== 'ko' && s.format !== 'dko' && s.rounds.length === 0) {
      setAutoStartedRound(id, '');
      return;
    }
    if (useLiveBotStore.getState().sessions[id]?.running) return;
    let refs: GameRef[] = [];
    let key = '';
    if (s.format === 'ko' || s.format === 'dko') {
      const openMatches = s.matches.filter((m) => m.games.some((g) => g.result === null && !g.auto));
      refs = openMatches.flatMap((m) =>
        m.games
          .map((g, idx) => ({ g, game: idx + 1 }))
          .filter(({ g }) => g.result === null && !g.auto)
          .map(({ game }) => ({ match: m.id, game })),
      );
      const maxRound = openMatches.reduce((mx, m) => Math.max(mx, m.round), 0);
      key = maxRound > 0 ? `ko:${maxRound}` : '';
    } else if (s.rounds.length > 0 && s.ended === undefined) {
      const r = s.rounds.find((rd) => rd.games.some((g) => g.result === null && !g.auto));
      if (r) {
        refs = r.games
          .map((g, i) => ({ g, board: i + 1 }))
          .filter(({ g }) => g.result === null && !g.auto)
          .map(({ board }) => ({ round: r.n, board }));
        key = `r:${r.n}`;
      }
    }
    if (!refs.length || !key || key === getAutoStartedRound(id)) return;
    const botSpecs = buildBoardSpecs(refs);
    if (!botSpecs.length) return;
    setAutoStartedRound(id, key);
    startOrAttachLive({
      tournamentId: id,
      tournamentName: s.name,
      boards: botSpecs,
      engineId,
      leelaId: lc0?.leela ?? '',
      initialSpeed: 'live',
      onRecordGame: recordGame,
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [doc?.rev, doc?.state.rounds.length, id, settings, lc0]);

  if (!doc) {
    return (
      <div className="kb-page tour-page">
        {loadError && (
          <div className="kb-callout danger">
            <TriangleAlert size={16} aria-hidden />
            <span>{loadError}</span>
          </div>
        )}
      </div>
    );
  }

  const s = doc.state;
  const isOtb = doc.meta.mode === 'otb';
  const hasBots = s.players.some((pl) => Boolean(pl.bot));
  const swiss = s.format === 'swiss';
  const rr = s.format === 'rr';
  const ko = s.format === 'ko' || s.format === 'dko';
  const p = progress(s);
  const names = new Map(s.players.map((x) => [x.id, x.name]));
  const listed = p.kind === 'done' ? { kind: 'done' as const, first: p.first.map((x) => names.get(x) ?? '') } : p;
  const liveMoves = new Map<string, number>();
  let botProgress: { done: number; total: number; label: string } | null = null;
  if (liveSession?.running) {
    const done = liveSession.views.filter((v) => v.result !== null).length;
    const active = liveSession.views.filter((v) => v.result === null);
    for (const v of active) liveMoves.set(v.spec.key, Math.max(1, Math.ceil(v.sans.length / 2)));
    const first = active[0];
    botProgress = {
      done,
      total: liveSession.views.length,
      label: first ? `${first.spec.white.name} - ${first.spec.black.name}` : '',
    };
  }

  const ctx: TourCtx = {
    doc,
    change,
    act: (body) => void change(body).then(setError),
    go: setTab,
    enter,
    isOtb,
    playLocalGame,
    playOnlineGame,
    watchLiveBots,
    runBotGames,
    liveMoves,
    savedRefs,
    botProgress,
    botFinishing: Boolean(liveSession?.running && liveSession.speed === 'instant'),
    cancelBots,
  };
  // the database of its games, while it is in the Library
  const db = doc.meta.db ? library.find((d) => d.id === doc.meta.db?.id) : undefined;
  const end = swiss ? earlyEnd(s) : null;
  // round-robin: ends after the last round with a result the organizer entered, while some game is still open
  const rrEnd = rr && s.ended === undefined && p.kind === 'round' ? lastEnteredRound(s) : 0;
  const items: MenuItem[] = [
    { label: L('Αλλαγή ονόματος…', 'Rename…'), onClick: () => setAsk('rename') },
    {
      label: isOtb ? L('Αλλαγή σε παίξιμο στην εφαρμογή', 'Switch to In-app mode') : L('Αλλαγή σε Επιτραπέζιο (OTB)', 'Switch to OTB mode'),
      disabled: !isOtb && hasBots,
      onClick: () => ctx.act({ op: 'setMode', mode: isOtb ? 'app' : 'otb' }),
    },
    ...(swiss
      ? [
          { label: L('Αριθμός γύρων…', 'Number of rounds…'), onClick: () => setAsk('rounds') },
          { label: L('Τέλος τουρνουά…', 'End the tournament…'), disabled: !end, onClick: () => setAsk('end') },
        ]
      : []),
    ...(rr
      ? [
          s.ended !== undefined
            ? { label: L('Συνέχισε το τουρνουά', 'Resume the tournament'), onClick: () => ctx.act({ op: 'end', on: false }) }
            : { label: L('Τέλος τουρνουά…', 'End the tournament…'), disabled: rrEnd === 0, onClick: () => setAsk('end') },
        ]
      : []),
    ...(db
      ? [{ label: L('Άνοιξε τη βάση των παρτίδων', 'Open the database of the games'), onClick: () => useApp.getState().openTab({ id: `db-${db.id}`, kind: 'db', dbId: db.id, title: db.name }) }]
      : []),
    { label: '', separator: true },
    { label: L('Διαγραφή τουρνουά', 'Delete tournament'), danger: true, onClick: () => setAsk('delete') },
  ];
  const close = () => setAsk(null);

  if (printing) {
    return (
      <div className="kb-page tour-page wide">
        <PrintView doc={doc} onBack={() => setPrinting(false)} />
      </div>
    );
  }

  if (arenaView) {
    return (
      <LiveBotArena
        tournamentId={id}
        tournamentName={s.name}
        initialFocusKey={arenaView.focusKey}
        onClose={() => setArenaView(null)}
      />
    );
  }

  if (onlineRoom) {
    return (
      <OnlineTourMatch
        tournamentName={s.name}
        room={onlineRoom}
        onRecordGame={recordGame}
        onBack={() => setOnlineRoom(null)}
      />
    );
  }

  if (activeMatch) {
    const m = activeMatch;
    const handleFinish = (r: PlayResult, rawPgn: string) => {
      const tourRes: Result = r.result === '1-0' ? '1-0' : r.result === '0-1' ? '0-1' : '1/2';
      const pgn = patchTournamentPgnHeaders(rawPgn, {
        event: s.name,
        date: m.date,
        round: m.roundLabel,
        white: m.white.name,
        black: m.black.name,
        whiteElo: m.white.rating,
        blackElo: m.black.rating,
        result: tourRes,
      });
      void recordGame(m.ref, tourRes, pgn).then((err) => {
        if (err) setError(err);
      });
    };
    return (
      <div className="tx bots tour-game-play">
        <PlayGame
          s={m.playSettings}
          active
          friend={m.friend}
          event={s.name}
          backLabel={L('Πίσω στο τουρνουά', 'Back to tournament')}
          onBack={() => setActiveMatch(null)}
          head={
            <div className="bot-head">
              {!m.friend && <BotAvatar bot={m.playSettings.bot} />}
              <div>
                <div className="bot-head-n">{`${m.white.name} - ${m.black.name}`}</div>
                <div className="muted small">{`${s.name} · ${L('Γύρος', 'Round')} ${m.roundLabel}`}</div>
              </div>
            </div>
          }
          speech={!m.friend}
          onFinish={handleFinish}
          endActions={(_r, rawPgn) => (
            <>
              <button
                type="button"
                className="btn btn-primary btn-sm"
                onClick={() => setActiveMatch(null)}
              >
                {L('Πίσω στο τουρνουά', 'Back to tournament')}
              </button>
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={() => {
                  useApp.getState().openTab({
                    id: newTabId('game'),
                    kind: 'game',
                    title: `${m.white.name} - ${m.black.name}`,
                    pgn: rawPgn,
                  });
                }}
              >
                <Activity className="ic" aria-hidden />
                {L('Ανάλυση', 'Analyse')}
              </button>
            </>
          )}
        />
      </div>
    );
  }

  return (
    <div className={`kb-page tour-page ${s.format === 'dko' ? 'xwide' : 'wide'}`}>
      <header className="tour-head tight">
        <div>
          <h1 className="kb-title">{s.name}</h1>
          <div className="tour-hpills">
            <span className="kb-pill plain">{formatName(s.format)}</span>
            {isOtb && <span className="kb-pill plain">OTB</span>}
            <span className="kb-pill plain">{playersText(s.players.length)}</span>
            <span className="kb-pill plain">{ko ? matchGamesText(s.settings.gamesPerMatch) : clockText(doc.meta.clock)}</span>
            <span className={`kb-pill${listed.kind === 'done' ? ' ok' : ''}`}>{progressText(s.format, listed)}</span>
          </div>
        </div>
        <div className="tour-hact">
          <div className="tour-tabs">
            <Segmented
              kb
              label={L('Σελίδα του τουρνουά', 'Tournament page')}
              value={ko && tab === 'standings' ? 'rounds' : tab}
              onChange={setTab}
              options={
                ko
                  ? [
                      { value: 'rounds', label: L('Πίνακας', 'Bracket') },
                      { value: 'players', label: L('Παίκτες', 'Players') },
                    ]
                  : [
                      { value: 'rounds', label: L('Γύροι', 'Rounds') },
                      { value: 'standings', label: rr ? L('Πίνακας', 'Crosstable') : L('Κατάταξη', 'Standings') },
                      { value: 'players', label: L('Παίκτες', 'Players') },
                    ]
              }
            />
          </div>
          <button type="button" className="kb-btn" onClick={() => setPrinting(true)}>
            <Printer aria-hidden />
            {L('Εκτύπωση', 'Print')}
          </button>
          <button
            type="button"
            className="kb-btn icon"
            aria-label={L('Περισσότερα', 'More')}
            title={L('Περισσότερα', 'More')}
            onClick={(e) => {
              const r = e.currentTarget.getBoundingClientRect();
              setMenu({ x: r.right - 240, y: r.bottom + 4 });
            }}
          >
            <MoreVertical aria-hidden />
          </button>
        </div>
      </header>
      {fromBak && (
        <div className="kb-callout warn">
          <History size={16} aria-hidden />
          <span>{L('Άνοιξε από αντίγραφο ασφαλείας. Έλεγξε το τελευταίο αποτέλεσμα που πέρασες.', 'Opened from a backup copy. Check the last result you entered.')}</span>
        </div>
      )}
      {error && (
        <div className="kb-callout danger tour-err" role="alert">
          <TriangleAlert size={16} aria-hidden />
          <span>{error}</span>
          <button type="button" className="kb-btn icon sm" aria-label={L('Κλείσιμο', 'Close')} onClick={() => setError('')}>
            <X aria-hidden />
          </button>
        </div>
      )}
      {botProgress && (
        <div className="kb-callout tour-bot-bar" role="status">
          <div className="tour-arena-left">
            <span className="live-badge">LIVE</span>
            <span>
              {L('Παίζουν τα bots:', 'Playing bots:')} {`${botProgress.done}/${botProgress.total}${botProgress.label ? ` · ${botProgress.label}` : ''}`}
            </span>
          </div>
          <div className="tour-inrow end">
            <button type="button" className="kb-btn sm primary" onClick={() => setArenaView({ focusKey: null })}>
              {L('Προβολή live', 'Watch live')}
            </button>
            <button
              type="button"
              className="kb-btn sm"
              disabled={liveSession?.speed === 'instant'}
              title={L('Ολοκλήρωση των υπόλοιπων παρτίδων των bots άμεσα χωρίς αναμονή', 'Finish the remaining bot games immediately without waiting')}
              onClick={() => setLiveSpeed(id, 'instant')}
            >
              <FastForward size={13} aria-hidden />
              {liveSession?.speed === 'instant' ? L('Ολοκληρώνεται…', 'Finishing…') : L('Ολοκλήρωση άμεσα', 'Finish instantly')}
            </button>
            <button type="button" className="kb-btn sm" onClick={cancelBots}>
              <X size={13} aria-hidden />
              {L('Διακοπή', 'Stop')}
            </button>
          </div>
        </div>
      )}
      {tab === 'rounds' && <GameCheck ctx={ctx} />}
      {!ko && tab === 'rounds' && <RoundView ctx={ctx} />}
      {swiss && tab === 'standings' && <StandingsView ctx={ctx} />}
      {rr && tab === 'standings' && <CrossView ctx={ctx} />}
      {ko && tab !== 'players' && <BracketView ctx={ctx} />}
      {tab === 'players' && <PlayersView ctx={ctx} />}

      {menu && <ContextMenu x={menu.x} y={menu.y} items={items} onClose={() => setMenu(null)} />}
      {ask === 'rename' && <RenameDialog ctx={ctx} onClose={close} />}
      {ask === 'rounds' && <RoundsDialog ctx={ctx} onClose={close} />}
      {ask === 'end' && end && <EndDialog ctx={ctx} end={end} onClose={close} />}
      {ask === 'end' && rrEnd > 0 && <RrEndDialog ctx={ctx} after={rrEnd} onClose={close} />}
      {ask === 'delete' && (
        <ConfirmDelete
          title={L('Διαγραφή τουρνουά', 'Delete tournament')}
          name={s.name}
          text={deleteTournamentText(db?.name)}
          run={async () => {
            stopLiveSession(id);
            setAutoStartedRound(id, '');
            await api.del(`/api/tournaments/${id}`);
            void loadList().catch(() => undefined);
            goTo({ page: 'home' });
          }}
          onClose={close}
        />
      )}
    </div>
  );
}

/** Footer of a small dialog: Cancel and the action; `run` resolves to an error text ('' closes the dialog). */
function useRun(onClose: () => void) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const run = (go: () => Promise<string>) => {
    setBusy(true);
    setError('');
    void go().then((e) => {
      if (!e) onClose();
      else {
        setError(e);
        setBusy(false);
      }
    });
  };
  return { busy, error, run };
}

function RenameDialog({ ctx, onClose }: { ctx: TourCtx; onClose: () => void }) {
  const [rev0] = useState(ctx.doc.rev);
  const [name, setName] = useState(ctx.doc.state.name);
  const { busy, error, run } = useRun(onClose);
  const ok = name.trim() !== '';
  // the database of its games is renamed with it while it still has the name it was given
  const save = () => ok && run(() => ctx.change({ op: 'rename', name: name.trim(), dbName: tourDbName(name.trim()) }, rev0));
  return (
    <Dialog
      title={L('Αλλαγή ονόματος', 'Rename')}
      onClose={onClose}
      width={460}
      footer={
        <>
          <button type="button" className="kb-btn" onClick={onClose}>
            {L('Ακύρωση', 'Cancel')}
          </button>
          <button type="button" className="kb-btn primary" disabled={busy || !ok} onClick={save}>
            {L('Αποθήκευση', 'Save')}
          </button>
        </>
      }
    >
      <label className="kb-field">
        {L('Όνομα τουρνουά', 'Tournament name')}
        <input className="kb-input" value={name} maxLength={80} autoFocus onChange={(e) => setName(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && save()} />
      </label>
      {error && <p className="tour-ferr">{error}</p>}
    </Dialog>
  );
}

/** Swiss: more or fewer rounds, from the rounds already paired up to the limit for the number of players. */
function RoundsDialog({ ctx, onClose }: { ctx: TourCtx; onClose: () => void }) {
  const s = ctx.doc.state;
  const [rev0] = useState(ctx.doc.rev);
  const min = Math.max(1, s.rounds.length);
  const max = maxSwissRounds(s.players.length);
  const [rounds, setRounds] = useState(Math.min(max, Math.max(min, s.settings.rounds)));
  const { busy, error, run } = useRun(onClose);
  return (
    <Dialog
      title={L('Αριθμός γύρων', 'Number of rounds')}
      onClose={onClose}
      width={460}
      footer={
        <>
          <button type="button" className="kb-btn" onClick={onClose}>
            {L('Ακύρωση', 'Cancel')}
          </button>
          <button type="button" className="kb-btn primary" disabled={busy || rounds === s.settings.rounds} onClick={() => run(() => ctx.change({ op: 'setRounds', rounds }, rev0))}>
            {L('Αποθήκευση', 'Save')}
          </button>
        </>
      }
    >
      <div className="kb-field">
        {L('Γύροι', 'Rounds')}
        <div className="tour-numrow">
          <div className="tour-stepn">
            <button type="button" aria-label={L('Λιγότεροι γύροι', 'Fewer rounds')} disabled={rounds <= min} onClick={() => setRounds(rounds - 1)}>
              −
            </button>
            <b aria-live="polite">{rounds}</b>
            <button type="button" aria-label={L('Περισσότεροι γύροι', 'More rounds')} disabled={rounds >= max} onClick={() => setRounds(rounds + 1)}>
              +
            </button>
          </div>
          <span className="tour-note">{Lv('από {min} έως {max}', 'from {min} to {max}', { min, max })}</span>
        </div>
      </div>
      <p className="tour-note">
        {L(
          'Λιγότεροι από τους γύρους που έχουν ζευγάρια δεν γίνεται. Αν μειώσεις τους γύρους, σβήνονται οι απουσίες των γύρων που φεύγουν.',
          'It cannot be fewer than the rounds already paired. With fewer rounds, the absences of the rounds that go are removed.',
        )}
      </p>
      {error && <p className="tour-ferr">{error}</p>}
    </Dialog>
  );
}

/** Swiss: end after the last complete round, cancelling a pairing that has no result yet. */
function EndDialog({ ctx, end, onClose }: { ctx: TourCtx; end: { after: number; undo: boolean }; onClose: () => void }) {
  const [rev0] = useState(ctx.doc.rev);
  const { busy, error, run } = useRun(onClose);
  const go = async () => {
    if (end.undo) {
      const e = await ctx.change({ op: 'undoRound' }, rev0);
      if (e) return e;
    }
    return ctx.change({ op: 'setRounds', rounds: end.after }, end.undo ? undefined : rev0);
  };
  return (
    <Dialog
      title={L('Τέλος τουρνουά', 'End the tournament')}
      onClose={onClose}
      width={480}
      footer={
        <>
          <button type="button" className="kb-btn" onClick={onClose}>
            {L('Ακύρωση', 'Cancel')}
          </button>
          <button type="button" className="kb-btn primary" disabled={busy} onClick={() => run(go)}>
            {Lv('Τέλος μετά τον γύρο {n}', 'End after round {n}', { n: end.after })}
          </button>
        </>
      }
    >
      <p className="tour-confirm">
        <span>
          {end.undo
            ? Lv(
                'Το τουρνουά τελειώνει μετά τον γύρο {n} και τα ζευγάρια του γύρου {m} ακυρώνονται. Η κατάταξη μένει όπως είναι τώρα.',
                'The tournament ends after round {n} and the pairings of round {m} are cancelled. The standings stay as they are now.',
                { n: end.after, m: end.after + 1 },
              )
            : Lv('Το τουρνουά τελειώνει μετά τον γύρο {n}. Η κατάταξη μένει όπως είναι τώρα.', 'The tournament ends after round {n}. The standings stay as they are now.', { n: end.after })}
        </span>
      </p>
      {error && <p className="tour-ferr">{error}</p>}
    </Dialog>
  );
}

/**
 * Round-robin: end after the last round with a result, also when that round or an earlier one still has games
 * without a result; those games are not played and do not count. It can go on again from the same menu.
 */
function RrEndDialog({ ctx, after, onClose }: { ctx: TourCtx; after: number; onClose: () => void }) {
  const s = ctx.doc.state;
  const [rev0] = useState(ctx.doc.rev);
  const { busy, error, run } = useRun(onClose);
  const open = s.rounds.slice(0, after).reduce((a, r) => a + r.games.filter((g) => g.result === null).length, 0);
  return (
    <Dialog
      title={L('Τέλος τουρνουά', 'End the tournament')}
      onClose={onClose}
      width={480}
      footer={
        <>
          <button type="button" className="kb-btn" onClick={onClose}>
            {L('Ακύρωση', 'Cancel')}
          </button>
          <button type="button" className="kb-btn primary" disabled={busy} onClick={() => run(() => ctx.change({ op: 'end', on: true }, rev0))}>
            {Lv('Τέλος μετά τον γύρο {n}', 'End after round {n}', { n: after })}
          </button>
        </>
      }
    >
      <p className="tour-confirm">
        <span>
          {Lv(
            'Το τουρνουά τελειώνει μετά τον γύρο {n}, τον τελευταίο με αποτέλεσμα. Οι παρτίδες χωρίς αποτέλεσμα δεν παίζονται και δεν μετράνε, ούτε τα forfeit από απουσίες στους επόμενους γύρους.',
            'The tournament ends after round {n}, the last one with a result. The games without a result are not played and do not count, and neither do forfeits from absences in later rounds.',
            { n: after },
          )}
        </span>
      </p>
      {open > 0 && (
        <p className="tour-ferr warn">
          {open === 1
            ? Lv('Ως τον γύρο {n} λείπει 1 αποτέλεσμα. Αν η παρτίδα παίχτηκε, πέρασέ το πρώτα.', 'Up to round {n}, 1 result is missing. If the game was played, enter it first.', { n: after })
            : Lv('Ως τον γύρο {n} λείπουν {k} αποτελέσματα. Αν οι παρτίδες παίχτηκαν, πέρασέ τα πρώτα.', 'Up to round {n}, {k} results are missing. If the games were played, enter them first.', { n: after, k: open })}
        </p>
      )}
      <p className="tour-note">{L('Μπορείς να το συνεχίσεις αργότερα από το ίδιο μενού.', 'You can resume it later from the same menu.')}</p>
      {error && <p className="tour-ferr">{error}</p>}
    </Dialog>
  );
}
