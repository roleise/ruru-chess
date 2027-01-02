/**
 * Night Flight: a race of puzzles to the moon, built for playing live with friends (2 to 12 players over the relay)
 * or solo against your best flight and 1 to 7 owls that keep to your pace. Supports configurable puzzle count (3 to 50, presets 5/10/12/20).
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { CircleStop, Download, FlipVertical2, Link2, ListChecks, Moon, Play, RotateCcw, Trophy, Users } from 'lucide-react';
import { owl } from '../../core/play/owls.ts';
import {
  FLIGHT,
  RACE_LEVELS,
  RACE_MAX_BOTS,
  RACE_MAX_PUZZLES,
  RACE_MAX_SPARE,
  REST_MS,
  clampRaceBots,
  clampRaceCount,
  flightTime,
  flownAt,
  owlSplits,
  parseRaceLink,
  raceBots,
  raceLevelFor,
  raceSheet,
  steady,
  thinned,
  type RaceAnswer,
  type RaceLevel,
  type RacePuzzle,
  type RaceRoomState,
} from '../../core/race.ts';
import { SheetDialog, useKeepSheet } from '../answers/SheetDialog.tsx';
import { shortcutKey, type Command } from '../commands.ts';
import { Board } from '../components/Board.tsx';
import { Spinner } from '../components/ui/Progress.tsx';
import { Keys } from '../components/ui/Kbd.tsx';
import { Segmented } from '../components/ui/Segmented.tsx';
import { L, Lv, fmtNum } from '../i18n.ts';
import { playServer, serverBusy, serverDown } from '../online/server.ts';
import { BotFace } from '../play/faces.tsx';
import { t2 } from '../play/PlayGame.tsx';
import { accountOf } from '../social/social.ts';
import { useAssistantStore } from '../assistant/store.ts';
import { reportError, useApp } from '../store.ts';
import { tacticsApi, type CompactPuzzle, type RaceSet, type RunRow } from '../tactics/api.ts';
import { MoveInput, fmtRating, useBoardSettings, useScreenKeys, type CommandsRef } from '../tactics/common.tsx';
import { boardUci, firstSolverPly, fromCompact } from '../tactics/logic.ts';
import { setUiLater, useTactics } from '../tactics/store.ts';
import { usePuzzleBoard, type OnBoard } from '../tactics/usePuzzleBoard.ts';
import { FriendsRace } from './FriendsRace.tsx';
import { RaceCountPicker, Sky, type Flyer } from './Sky.tsx';

/** The host's button for the answers of a race with friends, which are kept on this computer as they come. */
function RaceAnswers({ state, log }: { state: RaceRoomState; log: RaceAnswer[] }) {
  const [open, setOpen] = useState(false);
  const sheet = useMemo(() => (log.length && state.puzzles.length ? raceSheet(state, log) : null), [state, log]);
  useKeepSheet(sheet);
  if (!sheet) return null;
  return (
    <>
      <button type="button" className="btn btn-secondary btn-sm race-answers" onClick={() => setOpen(true)}>
        <ListChecks className="ic ic-sm" aria-hidden />
        {L('Απαντήσεις', 'Answers')}
      </button>
      {open && createPortal(<SheetDialog id={sheet.id} sheet={sheet} onClose={() => setOpen(false)} />, document.body)}
    </>
  );
}

export const nightFlight = () => L('Νυχτερινή πτήση', 'Night Flight');
export const LEVELS: Record<RaceLevel, () => string> = {
  easy: () => L('Εύκολο', 'Easy'),
  medium: () => L('Μεσαίο', 'Medium'),
  hard: () => L('Δύσκολο', 'Hard'),
};

interface Flight {
  set: RaceSet;
  target: number;
  phase: 'ready' | 'count' | 'fly' | 'over';
  /** still to solve; the first one is on the board */
  way: CompactPuzzle[];
  spare: CompactPuzzle[];
  started: number;
  ended: number;
  /** when each puzzle was solved (ms from the start) */
  splits: number[];
  done: Array<{ id: string; win: boolean; ms: number; rating: number }>;
  /** when the current puzzle appeared */
  since: number;
  /** after a mistake: when the flight goes on */
  restEnd: number | null;
}

/** The level the user chose, or the one that suits their puzzle rating. */
export function flightLevel(): RaceLevel {
  const saved = ((useApp.getState().settings?.ui as Record<string, unknown> | undefined)?.nightFlight as { level?: string } | undefined)?.level;
  return saved && Object.hasOwn(RACE_LEVELS, saved) ? (saved as RaceLevel) : raceLevelFor(useTactics.getState().ratings?.standard.rating ?? 1500);
}

/** The puzzle count the user chose (3 to 50, default 12). */
export function flightCount(): number {
  const saved = ((useApp.getState().settings?.ui as Record<string, unknown> | undefined)?.nightFlight as { count?: number } | undefined)?.count;
  return saved === undefined ? FLIGHT : clampRaceCount(saved);
}

/** How many owls the user chose to fly against alone (1 to 7, default 1). */
export function flightBots(): number {
  return clampRaceBots(((useApp.getState().settings?.ui as Record<string, unknown> | undefined)?.nightFlight as { bots?: number } | undefined)?.bots ?? 1);
}

/** A flight that reached the moon (`null` for anything else). */
export const finished = (r: RunRow | null | undefined, target: number = FLIGHT): RunRow | null => (r && r.score >= target && r.ms ? r : null);

/** The moments of a kept flight; without them, an even pace. */
function splitsOf(r: RunRow, target: number): number[] {
  try {
    const s = (JSON.parse(r.info ?? '{}') as { splits?: number[] }).splits;
    if (s?.length === target) return s;
  } catch {
    // unreadable: even pace
  }
  return steady(r.ms! / target, target);
}

/** The owls of a solo flight, and when each one solves its puzzles. `ms`: its time to the moon, before the start only about. */
function owlsOf(f: Flight | null, level: RaceLevel, bots: number, target: number) {
  const usual = f?.set.usual ?? null;
  const pace = usual ?? RACE_LEVELS[level].pace;
  const ratings = thinned(f?.set.puzzles ?? [], target).map((p) => p.rating);
  return raceBots(level, bots).map(({ owl: id, edge }, i) => {
    const splits = owlSplits({ ratings, mine: f?.splits ?? [], usual: pace, known: usual !== null, edge, seed: (f?.started ?? 0) + i });
    return { id, owl: id, name: t2(owl(id).name), splits, ms: f?.started ? splits[target - 1] : pace * edge * target };
  });
}

/** The time now, renewed while `on`. */
function useNow(on: boolean): number {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    if (!on) return;
    setNow(Date.now());
    const id = setInterval(() => setNow(Date.now()), 150);
    return () => clearInterval(id);
  }, [on]);
  return now;
}

const elapsed = (f: Flight, now: number) => (f.phase === 'fly' ? Math.max(0, now - f.started) : f.phase === 'over' ? f.ended - f.started : 0);

function Clock({ f }: { f: Flight }) {
  const now = useNow(f.phase === 'fly');
  return (
    <div className="tx-clock tnum" role="timer" aria-label={L('Χρόνος', 'Time')}>
      {flightTime(elapsed(f, now)).slice(0, -2)}
    </div>
  );
}

/** How much of the current puzzle is solved (0 to 1). */
function partOf(cur: OnBoard | null): number {
  if (!cur || cur.right || cur.flash) return 0;
  const first = firstSolverPly(cur.p);
  return (cur.ply - first) / (cur.p.moves.length - first + 1);
}

function FlightSky({ f, level, bots, target, best, cur, count }: { f: Flight; level: RaceLevel; bots: number; target: number; best: RunRow | null; cur: OnBoard | null; count: number }) {
  const now = useNow(f.phase === 'fly');
  const t = elapsed(f, now);
  const bestSplits = best ? splitsOf(best, target) : null;
  const bestSolved = bestSplits ? (f.phase === 'ready' || f.phase === 'count' ? 0 : bestSplits.filter((s) => s <= t).length) : 0;
  const me = Math.min(1, (f.splits.length + (f.phase === 'fly' ? partOf(cur) : 0)) / target);
  const flyers: Flyer[] = [
    ...owlsOf(f, level, bots, target).map(({ id, name, splits }): Flyer => {
      const at = flownAt(splits, t, target);
      return {
        id,
        name,
        owl: id,
        at,
        solved: splits.filter((s) => s <= t).length,
        mood: f.phase !== 'fly' ? 'calm' : at > me + 0.04 ? 'happy' : at < me - 0.04 ? 'worried' : 'calm',
      };
    }),
    { id: 'you', name: L('Εσύ', 'You'), owl: 'full', at: me, solved: f.splits.length, you: true, resting: f.restEnd !== null },
    ...(bestSplits
      ? [{ id: 'best', name: L('Ρεκόρ', 'Your best'), owl: 'full', at: flownAt(bestSplits, t, target), solved: bestSolved, ghost: true }]
      : []),
  ];
  return <Sky flyers={flyers} total={target} flying={f.phase === 'fly'} message={f.phase === 'count' ? String(count) : undefined} />;
}

/** Times to the moon, the fastest first. `about`: a time that is only expected. The player's record takes no place in the race. */
function Times({ rows }: { rows: Array<{ id: string; owl: string; name: string; ms: number; you?: boolean; about?: boolean }> }) {
  const sorted = [...rows].sort((a, b) => a.ms - b.ms);
  const racers = sorted.filter((r) => r.id !== 'best');
  return (
    <ol className={`flight-times${rows.length > 4 ? ' is-many' : ''}${rows.length > 3 && rows.some((r) => r.about) ? ' is-plan' : ''}`}>
      {sorted.map((r) => (
        <li key={r.id} className={r.you ? 'is-you' : undefined}>
          {r.id === 'best' ? <Trophy className="ic ic-sm" aria-hidden /> : <span className="tnum">{racers.indexOf(r) + 1}</span>}
          <span className="flight-face" aria-hidden>
            <BotFace bot={{ id: r.owl }} mood={r.you ? 'proud' : 'calm'} />
          </span>
          <span className="ellipsis">{r.name}</span>
          <b className="tnum">{r.about ? `~${flightTime(r.ms).slice(0, -2)}` : flightTime(r.ms)}</b>
        </li>
      ))}
    </ol>
  );
}

function toRaceBatch(set: RaceSet, target: number): { puzzles: RacePuzzle[]; spare: RacePuzzle[] } {
  const map = (p: CompactPuzzle): RacePuzzle => ({ id: p.id, fen: p.fen, moves: p.moves, rating: p.rating, color: p.color });
  return { puzzles: set.puzzles.slice(0, target).map(map), spare: set.spare.slice(0, RACE_MAX_SPARE).map(map) };
}

export function NightFlight({ active, commandsRef, onRetry }: { active: boolean; commandsRef: CommandsRef; onRetry: (ids: string[]) => void }) {
  const bs = useBoardSettings();
  const ui = useApp((s) => (s.settings?.ui ?? {}) as Record<string, unknown>);
  // Emphasize playing with friends as the primary mode
  const [mode, setMode] = useState<'friends' | 'solo'>('friends');
  const [room, setRoom] = useState<{ server: string; id: string; token: string | null; name: string } | null>(null);
  const [joinInput, setJoinInput] = useState('');
  const [roomErr, setRoomErr] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [level, setLevel] = useState(flightLevel);
  const [target, setTarget] = useState(flightCount);
  const [bots, setBots] = useState(flightBots);
  const targetDraftRef = useRef(String(target));
  const [records, setRecords] = useState<Record<string, RunRow>>({});
  const [f, setF] = useState<Flight | null>(null);
  const ref = useRef<Flight | null>(null);
  const [count, setCount] = useState(3);
  const [record, setRecord] = useState(false);
  const [flipped, setFlipped] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const startRef = useRef<HTMLButtonElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const put = (next: Flight | null) => {
    ref.current = next;
    setF(next);
  };

  const board = usePuzzleBoard({
    solved: () => {
      const r = ref.current;
      if (r?.phase !== 'fly') return;
      const now = Date.now();
      const splits = [...r.splits, now - r.started];
      const next: Flight = { ...r, splits, done: [...r.done, { id: r.way[0].id, win: true, ms: now - r.since, rating: r.way[0].rating }], way: r.way.slice(1) };
      if (splits.length === r.target) finish(next);
      else show(next);
    },
    missed: () => {
      const r = ref.current;
      if (r?.phase !== 'fly') return;
      const now = Date.now();
      const missed = r.way[0];
      // another puzzle of about the same rating takes its place
      const other = [...r.spare].sort((a, b) => Math.abs(a.rating - missed.rating) - Math.abs(b.rating - missed.rating))[0] ?? missed;
      put({ ...r, done: [...r.done, { id: missed.id, win: false, ms: now - r.since, rating: missed.rating }], way: [other, ...r.way.slice(1)], spare: r.spare.filter((p) => p !== other), restEnd: now + REST_MS });
      timer.current = setTimeout(() => ref.current?.phase === 'fly' && show({ ...ref.current, restEnd: null }), REST_MS);
    },
  });
  const show = (r: Flight) => {
    setFlipped(false);
    put({ ...r, since: Date.now() });
    board.show(fromCompact(r.way[0]));
  };

  const seq = useRef(0);
  const load = async (lv = level) => {
    const my = ++seq.current;
    clearTimeout(timer.current);
    board.clear();
    setRecord(false);
    put(null);
    try {
      const [set, recs] = await Promise.all([tacticsApi.race(lv, RACE_MAX_PUZZLES), tacticsApi.records().catch(() => ({}))]);
      if (my === seq.current) {
        setRecords(recs);
        put({ set, target, phase: 'ready', way: set.puzzles, spare: set.spare, started: 0, ended: 0, splits: [], done: [], since: 0, restEnd: null });
      }
    } catch (e) {
      reportError(e);
      if (my === seq.current) put({ set: { puzzles: [], spare: [], stats: { best: null, recent: [], count: 0, average: null, todayBest: null } }, target, phase: 'ready', way: [], spare: [], started: 0, ended: 0, splits: [], done: [], since: 0, restEnd: null });
    }
  };
  // Reload the puzzle pool ONLY when the difficulty level changes, never while editing the puzzle count
  useEffect(() => {
    void load(level);
    return () => clearTimeout(timer.current);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [level]);
  useEffect(() => {
    if (active && (f?.phase === 'ready' || f?.phase === 'over')) startRef.current?.focus({ preventScroll: true });
  }, [f?.phase, active]);

  const resolveDraftTarget = (): number => {
    const raw = targetDraftRef.current.trim();
    const n = raw ? clampRaceCount(raw) : target;
    if (n !== target) {
      setTarget(n);
      setUiLater({ nightFlight: { level, count: n, bots } });
    }
    return n;
  };

  const start = () => {
    const r = ref.current;
    if (r?.phase !== 'ready') return;
    const goal = resolveDraftTarget();
    if (r.set.puzzles.length < goal) return;
    put({ ...r, target: goal, way: thinned(r.set.puzzles, goal), spare: [...r.set.spare], phase: 'count' });
    const step = (n: number) => {
      if (n === 0) return ref.current && show({ ...ref.current, phase: 'fly', started: Date.now() });
      setCount(n);
      timer.current = setTimeout(() => step(n - 1), 700);
    };
    step(3);
  };

  function finish(r: Flight) {
    clearTimeout(timer.current);
    board.stop();
    const over: Flight = { ...r, phase: 'over', ended: r.splits.length === r.target ? r.started + r.splits[r.target - 1] : Date.now(), restEnd: null };
    put(over);
    if (!r.done.length) return;
    tacticsApi
      .saveRun({
        mode: 'race',
        variant: r.target === FLIGHT ? level : `${level}:${r.target}`,
        score: r.splits.length,
        errors: r.done.filter((d) => !d.win).length,
        topRating: Math.max(0, ...r.done.filter((d) => d.win).map((d) => d.rating)),
        ms: over.ended - over.started,
        puzzles: r.done.map((d) => ({ id: d.id, win: d.win, ms: d.ms })),
        splits: r.splits,
      })
      .then((x) => {
        setRecord(x.best?.id === x.id && r.splits.length === r.target);
        void useTactics.getState().refresh().catch(() => {});
      })
      .catch(reportError);
  }
  const stop = () => {
    const r = ref.current;
    if (r?.phase === 'fly') finish(r);
    else if (r?.phase === 'count') {
      clearTimeout(timer.current);
      put({ ...r, phase: 'ready' });
    }
  };
  const flip = () => setFlipped((x) => !x);

  useScreenKeys(active && !room, (e) => {
    const phase = ref.current?.phase;
    if (e.key === 'Enter' && phase === 'ready' && mode === 'solo') start();
    else if (e.key === 'Enter' && phase === 'over') void load();
    else if (e.key === 'Enter' && phase === 'fly') inputRef.current?.focus();
    else if (shortcutKey(e) === 'f') flip();
    else return;
    return true;
  });
  useEffect(() => {
    const commands = (): Command[] => {
      if (room) return [];
      const phase = ref.current?.phase;
      return [
        { id: 'race.start', title: L('Ξεκίνα', 'Start'), group: nightFlight(), icon: Play, keys: 'Enter', disabled: phase !== 'ready' || mode !== 'solo', run: start },
        { id: 'race.stop', title: L('Τέλος του γύρου τώρα', 'End the run now'), group: nightFlight(), icon: CircleStop, disabled: phase !== 'fly', run: stop },
        { id: 'race.flip', title: L('Γύρισμα σκακιέρας', 'Flip board'), extra: ['Flip'], group: nightFlight(), icon: FlipVertical2, keys: 'F', run: flip },
      ];
    };
    commandsRef.current = commands;
    return () => {
      if (commandsRef.current === commands) commandsRef.current = () => [];
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [level, target, mode, room]);

  const cur = board.cur;
  const color = cur?.p.color ?? 'white';
  const curTarget = f && f.phase !== 'ready' ? f.target : target;
  const statKey = curTarget === FLIGHT ? `race:${level}` : `race:${level}:${curTarget}`;
  const best = finished(records[statKey], curTarget);
  const owls = owlsOf(f, level, bots, curTarget).map((o) => ({ ...o, about: !f?.started }));
  const rivals = [
    ...owls,
    ...(best ? [{ id: 'best', owl: 'full', name: record ? L('Προηγούμενο ρεκόρ', 'Previous best') : L('Ρεκόρ σου', 'Your best'), ms: best.ms! }] : []),
  ];
  const home = f?.phase === 'over' && f.splits.length === curTarget;
  const first = home && owls.every((o) => f.splits[curTarget - 1] < o.ms);
  const missed = f?.done.filter((d) => !d.win).map((d) => d.id) ?? [];

  const playerName = () =>
    accountOf(ui)?.name || (((ui.friend as { name?: string } | undefined)?.name ?? '') as string).trim() || L('Φίλος', 'Friend');

  const pendingNightFlight = useAssistantStore((s) => s.pendingNightFlight);
  const setPendingNightFlight = useAssistantStore((s) => s.setPendingNightFlight);
  const autoLaunchRef = useRef<{ mode: 'solo' | 'friends'; count: number; level: RaceLevel; inviteFriends?: string[] } | null>(null);

  useEffect(() => {
    if (!pendingNightFlight) return;
    const req = pendingNightFlight;
    setPendingNightFlight(null);
    const goal = clampRaceCount(req.count);
    targetDraftRef.current = String(goal);
    setTarget(goal);
    setLevel(req.level);
    setMode(req.mode);
    if (req.bots) setBots(req.bots);
    autoLaunchRef.current = { mode: req.mode, count: goal, level: req.level, inviteFriends: req.inviteFriends };
    // the puzzles of a flight that began are used up (another level loads its own)
    if (req.level === level && ref.current && ref.current.phase !== 'ready') void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pendingNightFlight, setPendingNightFlight]);

  useEffect(() => {
    const req = autoLaunchRef.current;
    if (!req || !f || f.phase !== 'ready' || ref.current !== f) return;
    if (level !== req.level || target !== req.count || mode !== req.mode) return;
    autoLaunchRef.current = null;
    if (req.mode === 'friends') {
      void createFriendsRace().then(() => {
        if (req.inviteFriends?.length) {
          useApp
            .getState()
            .toast(
              L(`Έτοιμο το link αγώνα για: ${req.inviteFriends.join(', ')}`, `Race link ready for: ${req.inviteFriends.join(', ')}`),
              'ok',
            );
        }
      });
    } else if (f.set.puzzles.length >= req.count) {
      start();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [f, level, target, mode, pendingNightFlight]);

  const createFriendsRace = async () => {
    if (creating) return;
    const goal = resolveDraftTarget();
    setRoomErr(null);
    setCreating(true);
    const server = playServer(ui);
    try {
      const set = await tacticsApi.race(level, goal);
      const batch = toRaceBatch(set, goal);
      if (batch.puzzles.length < goal || !batch.spare.length) {
        setRoomErr(L('Δεν βρέθηκαν puzzles για τον αγώνα.', 'No puzzles were found for the race.'));
        return;
      }
      const myName = playerName();
      const res = await fetch(`${server}/api/race/new`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: myName, level, puzzles: batch.puzzles, spare: batch.spare }),
      });
      if (res.status === 429) {
        setRoomErr(serverBusy());
        return;
      }
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const j = (await res.json()) as { id: string; token: string };
      setRoom({ server, id: j.id, token: j.token, name: myName });
    } catch {
      setRoomErr(serverDown(server));
    } finally {
      setCreating(false);
    }
  };

  const joinFriendsRace = () => {
    setRoomErr(null);
    const id = parseRaceLink(joinInput);
    if (!id) {
      setRoomErr(L('Λάθος link ή κωδικός αγώνα (8 γράμματα και ψηφία).', 'Invalid race link or code (8 letters and digits).'));
      return;
    }
    setRoom({ server: playServer(ui), id, token: null, name: playerName() });
  };

  const openGetPuzzles = () => {
    setUiLater({ improvePage: 'tactics' });
    useAssistantStore.getState().setPendingTraining({ page: 'tactics' });
    useApp.getState().activate('tactics');
  };

  if (room) {
    return (
      <FriendsRace
        server={room.server}
        id={room.id}
        token={room.token}
        name={room.name}
        onLoadNewRound={async (lv, n) => toRaceBatch(await tacticsApi.race(lv, n), n)}
        onRetry={onRetry}
        hostTools={(state, log) => <RaceAnswers state={state} log={log} />}
        onLeave={() => {
          setRoom(null);
          setMode('friends');
        }}
      />
    );
  }

  const noLocalPuzzles = Boolean(f && f.set.puzzles.length < curTarget);

  return (
    <div className="tx-main">
      <section className="tx-board" aria-label={L('Σκακιέρα', 'Board')} data-puzzle={cur?.p.id}>
        <Board
          fen={cur?.fen ?? f?.set.puzzles[0]?.fen ?? '8/8/8/8/8/8/8/8 w - - 0 1'}
          orientation={flipped ? (color === 'white' ? 'black' : 'white') : color}
          movable={f?.phase === 'fly' && cur?.open ? color : 'none'}
          lastMove={cur?.last}
          shapes={cur?.right ? [cur.right.shape] : undefined}
          theme={bs.theme}
          pieceSet={bs.pieceSet}
          coordinates={bs.coordinates}
          animationMs={Math.min(bs.animationMs, 160)}
          oneClick={bs.oneClick}
          onMove={(from, to, promo) => {
            const uci = cur?.open ? boardUci(cur.fen, from, to, promo) : null;
            if (uci) board.move(uci);
          }}
        />
        {cur?.flash && <span className="tx-flash" aria-hidden>{`✗ ${cur.flash}`}</span>}
      </section>
      <aside className="tx-side">
        <div className="panel tx-task tx-run">
          <div className="tx-turn">
            <Moon className="ic" aria-hidden />
            <span>{nightFlight()}</span>
            {f?.phase === 'fly' && cur && (
              <span className="faint tx-id">
                {color === 'white' ? L('Παίζεις με τα λευκά', 'You play White') : L('Παίζεις με τα μαύρα', 'You play Black')} · {fmtRating(cur.p.rating)}
              </span>
            )}
          </div>
          {!f ? (
            <div className="tx-loading">
              <Spinner label={L('Φόρτωση', 'Loading')} />
            </div>
          ) : f.phase === 'ready' ? (
            <>
              <Segmented<'friends' | 'solo'>
                value={mode}
                label={L('Τρόπος', 'Mode')}
                onChange={(v) => {
                  setMode(v);
                  setRoomErr(null);
                }}
                options={[
                  { value: 'friends', label: L('Με φίλους', 'With friends') },
                  { value: 'solo', label: L('Σόλο', 'Solo') },
                ]}
              />
              <p className="muted tx-prompt">{Lv('Λύσε {n} puzzles και φτάσε στο φεγγάρι. Κάθε λάθος σε σταματά για {s}″.', 'Solve {n} puzzles and reach the moon. Every mistake stops you for {s}″.', { n: target, s: REST_MS / 1000 })}</p>
              <Segmented<RaceLevel>
                value={level}
                label={L('Επίπεδο', 'Level')}
                onChange={(v) => {
                  if (ref.current?.phase !== 'ready') return;
                  setUiLater({ nightFlight: { level: v, count: target, bots } });
                  setLevel(v);
                }}
                options={(Object.keys(LEVELS) as RaceLevel[]).map((v) => ({ value: v, label: LEVELS[v]() }))}
              />
              <RaceCountPicker
                count={target}
                onDraftChange={(raw) => {
                  targetDraftRef.current = raw;
                }}
                onChange={(n) => {
                  if (ref.current?.phase !== 'ready') return;
                  setUiLater({ nightFlight: { level, count: n, bots } });
                  setTarget(n);
                }}
              />
              {mode === 'friends' ? (
                <div className="race-friends-setup">
                  <button type="button" className="btn btn-primary btn-lg" disabled={creating || noLocalPuzzles} onClick={() => void createFriendsRace()}>
                    <Users className="ic" aria-hidden />
                    {creating ? L('Ετοιμάζεται…', 'Creating…') : L('Φτιάξε αγώνα με link', 'Create race with a link')}
                  </button>
                  {noLocalPuzzles && (
                    <button type="button" className="btn btn-secondary btn-sm" onClick={openGetPuzzles}>
                      <Download className="ic ic-sm" aria-hidden />
                      {L('Λήψη puzzles', 'Get puzzles')}
                    </button>
                  )}
                  <div className="race-join-row">
                    <input
                      className="input"
                      value={joinInput}
                      placeholder={L('Link ή κωδικός αγώνα (π.χ. abcd efgh)', 'Race link or code (e.g. abcd efgh)')}
                      onChange={(e) => {
                        setJoinInput(e.target.value);
                        setRoomErr(null);
                      }}
                      onKeyDown={(e) => {
                        e.stopPropagation();
                        if (e.key === 'Enter') joinFriendsRace();
                      }}
                    />
                    <button type="button" className="btn btn-secondary" disabled={!joinInput.trim()} onClick={joinFriendsRace}>
                      <Link2 className="ic ic-sm" aria-hidden />
                      {L('Μπες', 'Join')}
                    </button>
                  </div>
                  {roomErr && <p className="tx-type-err">{roomErr}</p>}
                  <p className="faint small" style={{ margin: 0 }}>
                    {Lv('Οι φίλοι μπαίνουν από τον browser χωρίς λογαριασμό ή από το Ruru. Όλοι λύνουν τα ίδια {n} puzzles.', 'Friends join from their browser with no account, or from Ruru. Everyone solves the same {n} puzzles.', { n: target })}
                  </p>
                </div>
              ) : (
                <>
                  <div className="race-count-bar" role="group" aria-label={L('Αριθμός αντιπάλων', 'Number of opponents')}>
                    <span className="faint small race-count-lbl">{L('Αντίπαλοι:', 'Opponents:')}</span>
                    <div className="race-presets">
                      {Array.from({ length: RACE_MAX_BOTS }, (_, i) => i + 1).map((n) => (
                        <button
                          key={n}
                          type="button"
                          className={`race-preset-btn is-small tnum${bots === n ? ' on' : ''}`}
                          aria-pressed={bots === n}
                          onClick={() => {
                            setUiLater({ nightFlight: { level, count: target, bots: n } });
                            setBots(n);
                          }}
                        >
                          {n}
                        </button>
                      ))}
                    </div>
                  </div>
                  <Times rows={rivals} />
                  <p className="faint small" style={{ margin: 0 }}>
                    {L('Οι κουκουβάγιες πετάνε στον ρυθμό σου. Για να κερδίσεις, λύσε λίγο πιο γρήγορα.', 'The owls keep pace with you. To win, solve a little faster than usual.')}
                  </p>
                  <div className="tx-actions tx-actions-done">
                    <button ref={startRef} type="button" className="btn btn-primary btn-lg" disabled={noLocalPuzzles} onClick={start}>
                      <Play className="ic" aria-hidden />
                      {L('Ξεκίνα', 'Start')}
                      <Keys keys="Enter" />
                    </button>
                    {noLocalPuzzles && (
                      <button type="button" className="btn btn-secondary" onClick={openGetPuzzles}>
                        <Download className="ic" aria-hidden />
                        {L('Λήψη puzzles', 'Get puzzles')}
                      </button>
                    )}
                  </div>
                  {noLocalPuzzles && <p className="tx-type-err">{L('Δεν βρέθηκαν puzzles για τον γύρο.', 'No puzzles were found for the run.')}</p>}
                </>
              )}
            </>
          ) : f.phase === 'count' || f.phase === 'fly' ? (
            <>
              <div className="tx-run-top">
                <Clock f={f} />
                <div className="tx-score">
                  <span className="tnum">
                    {f.splits.length}/{curTarget}
                  </span>
                </div>
              </div>
              {f.restEnd !== null ? (
                <div className="flight-rest" role="status">
                  <span>{cur?.right ? Lv('Σωστό ήταν {san}', '{san} was right', { san: cur.right.san }) : '…'}</span>
                  <i style={{ animationDuration: `${REST_MS}ms` }} aria-hidden />
                </div>
              ) : (
                <MoveInput ref={inputRef} fen={cur?.fen ?? ''} ready={Boolean(cur?.open)} onMove={board.move} resetKey={cur?.p.id ?? ''} />
              )}
              <div className="tx-actions">
                <span style={{ flex: 1 }} />
                <button type="button" className="btn btn-ghost btn-icon" onClick={flip} aria-label={L('Γύρισμα σκακιέρας', 'Flip board')} title={L('Γύρισμα σκακιέρας', 'Flip board')} data-keys="F">
                  <FlipVertical2 className="ic" aria-hidden />
                </button>
                <button type="button" className="btn btn-ghost" onClick={stop}>
                  <CircleStop className="ic" aria-hidden />
                  {L('Τέλος', 'End')}
                </button>
              </div>
            </>
          ) : (
            <>
              <div className="tx-run-over">
                <h1>{first ? L('Πρώτη κουκουβάγια στο φεγγάρι!', 'First owl on the moon!') : home ? L('Έφτασες στο φεγγάρι!', 'You reached the moon!') : Lv('{n} από {all} αστέρια', '{n} of {all} stars', { n: f.splits.length, all: curTarget })}</h1>
                {record && (
                  <div className="tx-verdict is-ok">
                    <Trophy className="ic" aria-hidden />
                    <span>{L('Νέο ρεκόρ!', 'New record!')}</span>
                  </div>
                )}
              </div>
              {home && <Times rows={[...rivals, { id: 'you', owl: 'full', name: L('Εσύ', 'You'), ms: f.splits[curTarget - 1], you: true }]} />}
              <div className="tx-actions tx-actions-done">
                <button ref={startRef} type="button" className="btn btn-primary" onClick={() => void load()}>
                  <RotateCcw className="ic" aria-hidden />
                  {L('Ξανά', 'Again')}
                  <Keys keys="Enter" />
                </button>
                {missed.length > 0 && (
                  <button type="button" className="btn btn-secondary" onClick={() => onRetry(missed)}>
                    {Lv('Τα λάθη ξανά ({n})', 'Your mistakes again ({n})', { n: fmtNum(missed.length) })}
                  </button>
                )}
              </div>
            </>
          )}
        </div>
        {f && <FlightSky f={f} level={level} bots={mode === 'solo' ? bots : 1} target={curTarget} best={best} cur={cur} count={count} />}
      </aside>
    </div>
  );
}
