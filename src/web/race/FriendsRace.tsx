/**
 * Night Flight with friends: shared live tactics race over the relay (/wr/<id>).
 * Supports 2 to 12 players simultaneously solving the same N puzzles (3 to 50) while every owl flies live
 * up the night sky with its solved counter (e.g. "4/12") and live standings.
 * Shared between the Ruru desktop app and the /r/<id> guest browser page.
 */
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Check, CircleStop, Copy, FlipVertical2, LogOut, Moon, Play, RotateCcw, Trophy, Users } from 'lucide-react';
import {
  FLIGHT,
  RACE_MAX_PLAYERS,
  RACE_OWLS,
  REST_MS,
  clampRaceCount,
  flightTime,
  raceStandings,
  raceTarget,
  type RaceAnswer,
  type RaceLevel,
  type RacePuzzle,
  type RaceRoomState,
} from '../../core/race.ts';
import { Board } from '../components/Board.tsx';
import { useTypedArrow } from '../components/TypedMoves.tsx';
import { Spinner } from '../components/ui/Progress.tsx';
import { Segmented } from '../components/ui/Segmented.tsx';
import { L, Lv, fmtNum } from '../i18n.ts';
import { BotFace } from '../play/faces.tsx';
import { playSound } from '../sounds.ts';
import { MoveInput, fmtRating, useBoardSettings } from '../tactics/common.tsx';
import { boardUci, firstSolverPly, sideToMove, type LinePuzzle } from '../tactics/logic.ts';
import { usePuzzleBoard, type OnBoard } from '../tactics/usePuzzleBoard.ts';
import { RaceCountPicker, Sky, type Flyer } from './Sky.tsx';
import { useRaceRoom } from './useRaceRoom.ts';

const RACE_LEVEL_LABELS: Record<RaceLevel, () => string> = {
  easy: () => L('Εύκολο', 'Easy'),
  medium: () => L('Μεσαίο', 'Medium'),
  hard: () => L('Δύσκολο', 'Hard'),
};

function toLinePuzzle(p: RacePuzzle): LinePuzzle {
  return { id: p.id, fen: p.fen, moves: p.moves, pre: sideToMove(p.fen) !== p.color, color: p.color, rating: p.rating };
}

function partOf(cur: OnBoard | null): number {
  if (!cur || cur.right || cur.flash) return 0;
  const first = firstSolverPly(cur.p);
  return (cur.ply - first) / (cur.p.moves.length - first + 1);
}

function formatCode(id: string): string {
  return `${id.slice(0, 4)} ${id.slice(4)}`;
}

/** Local progress through the current round's puzzles. */
interface LocalFlight {
  round: number;
  target: number;
  started: boolean;
  solved: number;
  way: RacePuzzle[];
  spare: RacePuzzle[];
  missed: string[];
  /** the puzzles that were solved, in order, for a message that has to be sent again */
  done: Array<{ id: string; line: string[] }>;
  restEnd: number | null;
}

export function FriendsRace({
  server,
  id,
  token,
  name,
  onToken,
  onLoadNewRound,
  onRetry,
  onLeave,
  hostTools,
}: {
  server: string;
  id: string;
  token: string | null;
  name?: string;
  onToken?: (t: string) => void;
  /** desktop host only: loads a fresh puzzle batch for another round in the same room */
  onLoadNewRound?: (level: RaceLevel, count: number) => Promise<{ puzzles: RacePuzzle[]; spare: RacePuzzle[] }>;
  onRetry?: (ids: string[]) => void;
  onLeave?: () => void;
  /** desktop host only: keeps and shows what everyone answers */
  hostTools?: (state: RaceRoomState, log: RaceAnswer[]) => ReactNode;
}) {
  const bs = useBoardSettings();
  const conn = useRaceRoom(server, id, token, { name, onToken });
  const state = conn.state;
  const target = raceTarget(state);
  const [now, setNow] = useState(Date.now());
  const [copied, setCopied] = useState(false);
  const [flipped, setFlipped] = useState(false);
  const [nextLevel, setNextLevel] = useState<RaceLevel>('medium');
  const [nextCount, setNextCount] = useState<number>(FLIGHT);
  const nextCountDraftRef = useRef(String(FLIGHT));
  const [busyAgain, setBusyAgain] = useState(false);
  const [local, setLocal] = useState<LocalFlight | null>(null);
  const localRef = useRef<LocalFlight | null>(null);
  const stateRef = useRef(state);
  stateRef.current = state;
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const inputRef = useRef<HTMLInputElement>(null);
  const typed = useTypedArrow();

  const putLocal = (next: LocalFlight | null) => {
    localRef.current = next;
    setLocal(next);
  };

  // keep default rematch level and count synced to room settings
  useEffect(() => {
    if (state?.level) setNextLevel(state.level);
  }, [state?.level]);
  useEffect(() => {
    if (state) setNextCount(raceTarget(state));
  }, [state?.round, state?.target]);

  // tick every 150ms while flying (for countdown, clock, and resting indicators)
  const flying = state?.phase === 'fly';
  useEffect(() => {
    if (!flying) return;
    setNow(Date.now());
    const t = setInterval(() => setNow(Date.now()), 150);
    return () => clearInterval(t);
  }, [flying]);

  useEffect(() => {
    if (!copied) return;
    const t = setTimeout(() => setCopied(false), 2000);
    return () => clearTimeout(t);
  }, [copied]);

  const board = usePuzzleBoard({
    solved: (line) => {
      const r = localRef.current;
      const st = stateRef.current;
      if (!r || !r.started || st?.phase !== 'fly') return;
      const idx = r.solved;
      const did = { id: r.way[0].id, line };
      conn.send({ t: 'solve', round: r.round, idx, ...did });
      const nextSolved = idx + 1;
      const nextWay = r.way.slice(1);
      const next: LocalFlight = { ...r, solved: nextSolved, way: nextWay, done: Object.assign([...r.done], { [idx]: did }), restEnd: null };
      putLocal(next);
      if (nextSolved >= r.target || !nextWay.length) {
        board.stop();
        playSound('success');
      } else {
        setFlipped(false);
        board.show(toLinePuzzle(nextWay[0]));
      }
    },
    missed: (line) => {
      const r = localRef.current;
      const st = stateRef.current;
      if (!r || !r.started || st?.phase !== 'fly') return;
      const missed = r.way[0];
      conn.send({ t: 'miss', round: r.round, idx: r.solved, id: missed.id, line });
      const other = [...r.spare].sort((a, b) => Math.abs(a.rating - missed.rating) - Math.abs(b.rating - missed.rating))[0] ?? missed;
      const restEnd = Date.now() + REST_MS;
      const next: LocalFlight = {
        ...r,
        missed: r.missed.includes(missed.id) ? r.missed : [...r.missed, missed.id],
        way: [other, ...r.way.slice(1)],
        spare: r.spare.filter((p) => p !== other),
        restEnd,
      };
      putLocal(next);
      clearTimeout(timer.current);
      timer.current = setTimeout(() => {
        const cur = localRef.current;
        if (!cur || stateRef.current?.phase !== 'fly' || cur.solved >= cur.target) return;
        putLocal({ ...cur, restEnd: null });
        setFlipped(false);
        if (cur.way[0]) board.show(toLinePuzzle(cur.way[0]));
      }, REST_MS);
    },
  });

  // synchronise local flight with room round & phase
  useEffect(() => {
    if (!state) return;
    const me = state.players.find((p) => p.pid === conn.pid);
    if (state.phase === 'lobby') {
      clearTimeout(timer.current);
      board.clear();
      putLocal(null);
      return;
    }
    if (state.phase === 'over') {
      clearTimeout(timer.current);
      board.stop();
      return;
    }
    if (state.phase === 'fly' && state.puzzles.length) {
      const cur = localRef.current;
      if (!cur || cur.round !== state.round) {
        clearTimeout(timer.current);
        board.clear();
        const goal = raceTarget(state);
        const alreadySolved = me?.solved ?? 0;
        const way = state.puzzles.slice(alreadySolved, goal);
        putLocal({
          round: state.round,
          target: goal,
          started: false,
          solved: alreadySolved,
          way,
          spare: [...state.spare],
          missed: [],
          done: [],
          restEnd: null,
        });
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state?.phase, state?.round, state?.puzzles.length, conn.pid]);

  // begin showing the first puzzle right when the synchronised countdown reaches 0
  const serverNow = now + conn.offset;
  const countdownLeft = state?.phase === 'fly' ? Math.max(0, state.startedAt - serverNow) : 0;
  const countNum = countdownLeft > 0 ? Math.min(3, Math.ceil(countdownLeft / 700)) : 0;
  const raceElapsed =
    state?.phase === 'fly'
      ? Math.max(0, serverNow - state.startedAt)
      : state?.phase === 'over' && state.startedAt && state.endedAt
        ? Math.max(0, state.endedAt - state.startedAt)
        : 0;

  useEffect(() => {
    if (state?.phase !== 'fly' || !local || local.started || local.solved >= local.target) return;
    if (countdownLeft > 0) return;
    const startedLocal: LocalFlight = { ...local, started: true };
    putLocal(startedLocal);
    if (startedLocal.way[0]) {
      setFlipped(false);
      board.show(toLinePuzzle(startedLocal.way[0]));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state?.phase, local?.round, local?.started, countdownLeft]);

  useEffect(() => () => clearTimeout(timer.current), []);

  const link = `${server.replace(/\/+$/, '')}/r/${id}`;
  const isHost = conn.role === 'host';
  const here = conn.status === 'open';
  const me = state?.players.find((p) => p.pid === conn.pid) ?? null;

  // solves that got lost with the connection are sent again; the server takes each of them once
  const known = me?.solved ?? 0;
  const mine = state?.phase === 'fly' && local?.round === state.round ? local.solved : 0;
  useEffect(() => {
    if (!here || !state || mine <= known) return;
    const t = setInterval(() => {
      for (let idx = known; idx < mine; idx++) conn.send({ t: 'solve', round: state.round, idx, ...local?.done[idx] });
    }, 1000);
    return () => clearInterval(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [here, mine, known, state?.round]);

  const cur = board.cur;
  const color = cur?.p.color ?? 'white';
  const mySolved = local?.solved ?? me?.solved ?? 0;
  const finishedMe = mySolved >= target;
  const canMove = Boolean(state?.phase === 'fly' && local?.started && !finishedMe && local.restEnd === null && cur?.open);

  const flyers: Flyer[] = (state?.players ?? []).map((p) => {
    const isMe = p.pid === conn.pid;
    const solved = isMe ? mySolved : p.solved;
    const at = isMe
      ? Math.min(1, (solved + (state?.phase === 'fly' && local?.started && !finishedMe ? partOf(cur) : 0)) / target)
      : p.finishedMs !== null
        ? 1
        : Math.min(1, solved / target);
    const resting = isMe ? local?.restEnd !== null : p.restUntil > 0 && raceElapsed < p.restUntil;
    return {
      id: p.pid,
      name: isMe ? L('Εσύ', 'You') : p.name,
      owl: p.owl,
      at,
      solved,
      you: isMe,
      resting: state?.phase === 'fly' && countdownLeft === 0 ? resting : false,
      mood: p.finishedMs !== null ? 'proud' : resting ? 'worried' : 'calm',
    };
  });

  const handleAgain = async () => {
    if (!onLoadNewRound || busyAgain) return;
    const raw = nextCountDraftRef.current.trim();
    const chosenCount = raw ? clampRaceCount(raw) : nextCount;
    if (chosenCount !== nextCount) setNextCount(chosenCount);
    setBusyAgain(true);
    try {
      const batch = await onLoadNewRound(nextLevel, chosenCount);
      conn.send({ t: 'again', level: nextLevel, puzzles: batch.puzzles, spare: batch.spare });
    } finally {
      setBusyAgain(false);
    }
  };

  if (conn.status === 'gone' || conn.status === 'full') {
    return (
      <div className="tx-center">
        <div className="panel tx-task" style={{ maxWidth: 420 }}>
          <h1>{conn.status === 'full' ? L('Ο αγώνας είναι γεμάτος', 'The race is full') : L('Ο αγώνας δεν υπάρχει πια', 'This race no longer exists')}</h1>
          <p className="muted">
            {conn.status === 'full'
              ? L('Το δωμάτιο έφτασε το όριο παικτών.', 'This room has reached the player limit.')
              : L('Το link έληξε ή δεν είναι σωστό.', 'The link has expired or is not valid.')}
          </p>
          {onLeave && (
            <button type="button" className="btn btn-primary" onClick={onLeave}>
              {L('Πίσω', 'Back')}
            </button>
          )}
        </div>
      </div>
    );
  }

  if (!state) {
    return (
      <div className="tx-center">
        <Spinner label={L('Σύνδεση στον αγώνα…', 'Connecting to the race…')} />
      </div>
    );
  }

  const standings = raceStandings(state.players);
  const myMissed = local?.missed ?? [];
  const onlineCount = state.players.filter((p) => p.online).length;

  return (
    <div className="tx-main">
      <section className="tx-board" aria-label={L('Σκακιέρα', 'Board')} data-puzzle={cur?.p.id}>
        <Board
          fen={cur?.fen ?? '8/8/8/8/8/8/8/8 w - - 0 1'}
          orientation={flipped ? (color === 'white' ? 'black' : 'white') : color}
          movable={canMove ? color : 'none'}
          lastMove={cur?.last}
          shapes={cur?.right ? [cur.right.shape] : undefined}
          hintArrows={typed.arrows}
          theme={bs.theme}
          pieceSet={bs.pieceSet}
          coordinates={bs.coordinates}
          animationMs={Math.min(bs.animationMs, 160)}
          oneClick={bs.oneClick}
          onMove={(from, to, promo) => {
            const uci = canMove && cur ? boardUci(cur.fen, from, to, promo) : null;
            if (uci) board.move(uci);
          }}
        />
        {cur?.flash && <span className="tx-flash" aria-hidden>{`✗ ${cur.flash}`}</span>}
      </section>

      <aside className="tx-side">
        <div className="panel tx-task tx-run">
          <div className="tx-turn">
            <Moon className="ic" aria-hidden />
            <span>
              {L('Νυχτερινή πτήση', 'Night Flight')} · {RACE_LEVEL_LABELS[state.level]()} · {Lv('{n} puzzles', '{n} puzzles', { n: target })}
            </span>
            {state.phase === 'fly' && cur && !finishedMe && (
              <span className="faint tx-id">
                {color === 'white' ? L('Λευκά', 'White') : L('Μαύρα', 'Black')} · {fmtRating(cur.p.rating)}
              </span>
            )}
            {isHost && hostTools?.(state, conn.log)}
            {onLeave && (
              <button type="button" className="btn btn-ghost btn-icon btn-sm" style={{ marginLeft: 'auto' }} title={L('Έξοδος από τον αγώνα', 'Leave the race')} aria-label={L('Έξοδος από τον αγώνα', 'Leave the race')} onClick={onLeave}>
                <LogOut className="ic ic-sm" aria-hidden />
              </button>
            )}
          </div>

          {!here && (
            <p className="tx-type-err" role="status">
              {L('Χάθηκε η σύνδεση· ξαναπροσπαθώ…', 'Connection lost; reconnecting…')}
            </p>
          )}

          {state.phase === 'lobby' && (
            <>
              <div className="race-link-row">
                <input className="input" readOnly value={link} onFocus={(e) => e.currentTarget.select()} aria-label="Link" />
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  onClick={() =>
                    void navigator.clipboard?.writeText(link).then(
                      () => setCopied(true),
                      () => {},
                    )
                  }
                >
                  {copied ? <Check className="ic ic-sm" aria-hidden /> : <Copy className="ic ic-sm" aria-hidden />}
                  {copied ? L('Αντιγράφηκε', 'Copied') : L('Αντιγραφή', 'Copy')}
                </button>
              </div>
              <div className="faint small race-code">
                {L('Κωδικός:', 'Code:')} <b className="tnum">{formatCode(state.id)}</b> · <Users className="ic ic-sm" aria-hidden /> <span className="tnum">{onlineCount}/{RACE_MAX_PLAYERS}</span>
              </div>

              <div className="race-owl-pick" role="group" aria-label={L('Διάλεξε κουκουβάγια', 'Choose your owl')}>
                {RACE_OWLS.slice(0, 12).map((o) => (
                  <button
                    key={o}
                    type="button"
                    className={`race-owl-btn${me?.owl === o ? ' on' : ''}`}
                    aria-pressed={me?.owl === o}
                    disabled={!here}
                    onClick={() => conn.send({ t: 'owl', owl: o })}
                  >
                    <BotFace bot={{ id: o }} mood={me?.owl === o ? 'happy' : 'calm'} />
                  </button>
                ))}
              </div>

              <ul className="race-roster">
                {state.players.map((p) => (
                  <li key={p.pid} className={p.pid === conn.pid ? 'is-you' : undefined}>
                    <span className="flight-face" aria-hidden>
                      <BotFace bot={{ id: p.owl }} mood="calm" />
                    </span>
                    <span className="ellipsis">{p.pid === conn.pid ? L('Εσύ', 'You') : p.name}</span>
                    {!p.online && <span className="faint small">{L('εκτός', 'offline')}</span>}
                  </li>
                ))}
              </ul>

              {isHost ? (
                <div className="tx-actions tx-actions-done">
                  <button type="button" className="btn btn-primary btn-lg" disabled={!here} onClick={() => conn.send({ t: 'start' })}>
                    <Play className="ic" aria-hidden />
                    {L('Ξεκίνα τον αγώνα', 'Start the race')}
                  </button>
                </div>
              ) : (
                <p className="muted small" style={{ margin: 0 }}>
                  {L('Περιμένουμε τον οικοδεσπότη να ξεκινήσει τον αγώνα…', 'Waiting for the host to start the race…')}{' '}
                  {L('Ο οικοδεσπότης βλέπει τι απαντάς.', 'The host sees what you answer.')}
                </p>
              )}
            </>
          )}

          {state.phase === 'fly' && (
            <>
              <div className="tx-run-top">
                <div className="tx-clock tnum" role="timer" aria-label={L('Χρόνος', 'Time')}>
                  {countdownLeft > 0 ? `0:00` : flightTime(raceElapsed).slice(0, -2)}
                </div>
                <div className="tx-score">
                  <span className="tnum">
                    {mySolved}/{target}
                  </span>
                </div>
              </div>

              {finishedMe ? (
                <div className="tx-verdict is-ok" role="status">
                  <Trophy className="ic" aria-hidden />
                  <span>
                    {me?.finishedMs != null
                      ? Lv('Έφτασες στο φεγγάρι σε {t}!', 'You reached the moon in {t}!', { t: flightTime(me.finishedMs) })
                      : L('Έφτασες στο φεγγάρι!', 'You reached the moon!')}
                  </span>
                </div>
              ) : local?.restEnd !== null && local ? (
                <div className="flight-rest" role="status">
                  <span>{cur?.right ? Lv('Σωστό ήταν {san}', '{san} was right', { san: cur.right.san }) : '…'}</span>
                  <i style={{ animationDuration: `${REST_MS}ms` }} aria-hidden />
                </div>
              ) : countdownLeft === 0 ? (
                <MoveInput ref={inputRef} fen={cur?.fen ?? ''} ready={canMove} onMove={board.move} onPreview={typed.onPreview} resetKey={cur?.p.id ?? ''} />
              ) : null}

              {standings.length > 1 && (
                <ol className="flight-times is-live" aria-label={L('Ζωντανή κατάταξη', 'Live standings')}>
                  {standings.map((p, i) => (
                    <li key={p.pid} className={p.pid === conn.pid ? 'is-you' : undefined}>
                      <span className="tnum">{i + 1}</span>
                      <span className="flight-face" aria-hidden>
                        <BotFace bot={{ id: p.owl }} mood={p.finishedMs !== null ? 'proud' : 'calm'} />
                      </span>
                      <span className="ellipsis">{p.pid === conn.pid ? L('Εσύ', 'You') : p.name}</span>
                      <b className="tnum">{p.finishedMs !== null ? flightTime(p.finishedMs) : `${p.pid === conn.pid ? mySolved : p.solved}/${target}`}</b>
                    </li>
                  ))}
                </ol>
              )}

              <div className="tx-actions">
                <span style={{ flex: 1 }} />
                <button type="button" className="btn btn-ghost btn-icon" onClick={() => setFlipped((x) => !x)} aria-label={L('Γύρισμα σκακιέρας', 'Flip board')} title={L('Γύρισμα σκακιέρας', 'Flip board')}>
                  <FlipVertical2 className="ic" aria-hidden />
                </button>
                {isHost && (
                  <button type="button" className="btn btn-ghost" disabled={!here} onClick={() => conn.send({ t: 'end' })}>
                    <CircleStop className="ic" aria-hidden />
                    {L('Τέλος', 'End')}
                  </button>
                )}
              </div>
            </>
          )}

          {state.phase === 'over' && (
            <>
              <div className="tx-run-over">
                <h1>
                  {standings[0]?.pid === conn.pid && standings[0]?.finishedMs !== null
                    ? L('Πρώτη κουκουβάγια στο φεγγάρι!', 'First owl on the moon!')
                    : L('Τελική κατάταξη', 'Final standings')}
                </h1>
              </div>

              <ol className="flight-times">
                {standings.map((p, i) => (
                  <li key={p.pid} className={p.pid === conn.pid ? 'is-you' : undefined}>
                    <span className="tnum">{i + 1}</span>
                    <span className="flight-face" aria-hidden>
                      <BotFace bot={{ id: p.owl }} mood={i === 0 ? 'proud' : 'calm'} />
                    </span>
                    <span className="ellipsis">{p.pid === conn.pid ? L('Εσύ', 'You') : p.name}</span>
                    <b className="tnum">{p.finishedMs !== null ? flightTime(p.finishedMs) : `${p.solved}/${target}`}</b>
                  </li>
                ))}
              </ol>

              {isHost && onLoadNewRound && (
                <>
                  <Segmented<RaceLevel>
                    value={nextLevel}
                    label={L('Επίπεδο', 'Level')}
                    onChange={setNextLevel}
                    options={(Object.keys(RACE_LEVEL_LABELS) as RaceLevel[]).map((v) => ({ value: v, label: RACE_LEVEL_LABELS[v]() }))}
                  />
                  <RaceCountPicker
                    count={nextCount}
                    onChange={setNextCount}
                    onDraftChange={(raw) => {
                      nextCountDraftRef.current = raw;
                    }}
                    disabled={busyAgain || !here}
                  />
                  <div className="tx-actions tx-actions-done">
                    <button type="button" className="btn btn-primary" disabled={busyAgain || !here} onClick={() => void handleAgain()}>
                      <RotateCcw className="ic" aria-hidden />
                      {L('Νέος αγώνας', 'New race')}
                    </button>
                    {onRetry && myMissed.length > 0 && (
                      <button type="button" className="btn btn-secondary" onClick={() => onRetry(myMissed)}>
                        {Lv('Τα λάθη ξανά ({n})', 'Your mistakes again ({n})', { n: fmtNum(myMissed.length) })}
                      </button>
                    )}
                  </div>
                </>
              )}

              {(!isHost || !onLoadNewRound) && onRetry && myMissed.length > 0 && (
                <div className="tx-actions tx-actions-done">
                  <button type="button" className="btn btn-secondary" onClick={() => onRetry(myMissed)}>
                    {Lv('Τα λάθη ξανά ({n})', 'Your mistakes again ({n})', { n: fmtNum(myMissed.length) })}
                  </button>
                </div>
              )}
            </>
          )}
        </div>

        <Sky flyers={flyers} total={target} flying={state.phase === 'fly' && countdownLeft === 0} message={countNum ? String(countNum) : undefined} />
      </aside>
    </div>
  );
}
