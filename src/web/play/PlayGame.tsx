/**
 * Game against a bot or a friend on the same board, from the starting position or a goal position (win or hold
 * a draw): board with player bars and clocks, move list, takeback, draw, resign,
 * hints, and (for goal positions) engine move-checking on every move.
 */
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { ArrowLeft, ChevronLeft, ChevronRight, ChevronsLeft, ChevronsRight, CircleCheck, CircleX, Copy, Flag, FlipVertical2, Handshake, Lightbulb, RotateCcw } from 'lucide-react';
import { Position, START_FEN } from '../../core/chess.ts';
import { Game, type GameNode } from '../../core/game.ts';
import { BoardConnect } from '../components/BoardConnect.tsx';
import { engineMayPlay, usePhysicalBoard, useEBoard } from './eboard.ts';
import { useBotBoard } from './botBoard.ts';
import { finishedBotGame } from './session.ts';
import { Board } from '../components/Board.tsx';
import { useDrawnShapes } from '../components/drawnShapes.ts';
import { TypedMovesButton, useTypedMoves } from '../components/TypedMoves.tsx';
import type { Premove } from '../components/quickMove.ts';
import { EvalBar } from '../components/EnginePanel.tsx';
import { displaySan, type NotationStyle } from '../components/Notation.tsx';
import { Tag } from '../components/ui/Chip.tsx';
import { Spinner } from '../components/ui/Progress.tsx';
import { Switch } from '../components/ui/Switch.tsx';
import { api, type PvLine } from '../api.ts';
import { GameController, useController } from '../gameModel.ts';
import { shortcutKey } from '../commands.ts';
import { L, Lv } from '../i18n.ts';
import { playMoveSound, playSound } from '../sounds.ts';
import { cancelSpeech, speakMove, speakPrompt, unlockSpeech } from '../speech.ts';
import { useApp } from '../store.ts';
import type { AssistantUiAction } from '../../core/assistant/types.ts';
import { isVariationTarget } from '../../core/assistant/boardNavigation.ts';
import { useAssistantStore } from '../assistant/store.ts';
import { MoveInput, useBoardSettings, useScreenKeys } from '../tactics/common.tsx';
import { setUiLater } from '../tactics/store.ts';
import { evalLabel, keepsGoal, solverEval } from '../tactics/practice.ts';
import { materialOf, pressureAcceptsDraw } from '../../core/pressure.ts';
import { acceptsDraw, outcomeFor, practiceSuccess, repetitions, type BotSpec } from '../../core/play/bots.ts';
import { NO_HINTS, clockMovetime, reasonText, requestBotMove, type BlindfoldMode, type EndReason, type PlayHints, type PlayResult, type PlaySettings } from './session.ts';
import { BlindStage, BlindfoldChoice, PeekButton, SpeakMoves } from './Blindfold.tsx';
import { usePlayHints } from './useHints.ts';
import { BotFace, feeling, type Mood } from './faces.tsx';
import { VoiceButton, VoiceCalibrateButton, VoiceLine, useVoiceMoves } from '../windows/voiceMoves.tsx';

export const t2 = (p: [string, string]) => L(p[0], p[1]);

/** "1 move", "3 moves" (localized). */
export const count = (n: number, el: [string, string], en: [string, string]) => L(`${n} ${n === 1 ? el[0] : el[1]}`, `${n} ${n === 1 ? en[0] : en[1]}`);

/** The rating on the card: measured, and only roughly so above 2000. */
export const eloTag = (b: Pick<BotSpec, 'id' | 'elo'>) => (b.id === 'full' ? L('χωρίς όρια', 'no limits') : b.elo > 2000 ? Lv('περίπου {n}', 'about {n}', { n: b.elo }) : String(b.elo));

/** The opponent's face in a circle. */
export function BotAvatar({ bot, large, mood }: { bot: BotSpec; large?: boolean; mood?: Mood }) {
  return (
    <span className={`bot-av bot-av-face${large ? ' bot-av-lg' : ''}`} aria-hidden>
      <BotFace bot={bot} mood={mood} />
    </span>
  );
}

type Side = 'w' | 'b';
interface Clock {
  w: number;
  b: number;
  inc: number;
  /** when the clock started ticking for `side` */
  since: number;
  side: Side;
  /** game plies at the last update point */
  ply: number;
}

const turnOfFen = (fen: string): Side => (fen.split(' ')[1] === 'b' ? 'b' : 'w');
const left = (c: Clock, side: Side) => c[side] - (c.side === side ? Date.now() - c.since : 0);

/** m:ss (tenths under 10s); with `pgn`, h:mm:ss for [%clk]. */
function fmtClock(ms: number, pgn = false): string {
  const s = Math.max(0, ms) / 1000;
  const mmss = (x: number) => `${Math.floor(x / 60)}:${String(Math.floor(x % 60)).padStart(2, '0')}`;
  if (pgn) return `${Math.floor(s / 3600)}:${mmss(s % 3600).padStart(5, '0')}`;
  return s < 10 ? s.toFixed(1) : mmss(s);
}

/** Material difference from FEN (positive: White is ahead). */
export function materialDiff(fen: string): number {
  const v: Record<string, number> = { p: 1, n: 3, b: 3, r: 5, q: 9 };
  let d = 0;
  for (const ch of fen.split(' ')[0]) {
    const x = v[ch.toLowerCase()];
    if (x) d += ch === ch.toUpperCase() ? x : -x;
  }
  return d;
}

const today = () => {
  const d = new Date();
  return `${d.getFullYear()}.${String(d.getMonth() + 1).padStart(2, '0')}.${String(d.getDate()).padStart(2, '0')}`;
};

export interface PlayGameProps {
  s: PlaySettings;
  active: boolean;
  /** initial position (otherwise standard starting position) */
  startFen?: string;
  /** opponent is a friend on the same board (no engine) */
  friend?: boolean;
  /** position goal for the user's side */
  goal?: 'win' | 'draw';
  /** PGN "Event" tag */
  event: string;
  backLabel: string;
  onBack: () => void;
  /** side top: opponent (with the face it makes now) or position card */
  head: ReactNode | ((mood: Mood) => ReactNode);
  /** bot lines at start and end */
  speech?: boolean;
  /** end-of-game buttons (analyze, retry, next…) */
  shareBotBoard?: boolean;
  endActions: (r: PlayResult, pgn: string, finishedBoard?: GameController) => ReactNode;
  /** once at the end (for stats or tournament recording) */
  onFinish?: (r: PlayResult, pgn: string) => void;
}

/** Move-check comment: whether the goal was held, with evaluation. */
interface CoachNote {
  ply: number;
  ok: boolean;
  text: string;
}

export function PlayGame({ s, active, startFen = START_FEN, friend = false, goal, event, backLabel, onBack, head, speech = false, shareBotBoard = false, endActions, onFinish }: PlayGameProps) {
  const settings = useApp((st) => st.settings);
  const toast = useApp((st) => st.toast);
  const ui = (settings?.ui ?? {}) as Record<string, unknown>;
  const bs = useBoardSettings();
  const style = (ui.notation as NotationStyle | undefined) ?? 'figurine';
  const bot = s.bot;
  const oppName = friend ? L('Φίλος', 'Friend') : t2(bot.name);
  const me = L('Εσύ', 'You');

  const ctrl = useMemo(() => {
    const c = new GameController(new Game(startFen));
    const player = L('Παίκτης', 'Player');
    c.setHeaders({
      ...c.game.headers,
      Event: event,
      Site: 'Ruru Chess',
      Date: today(),
      White: s.color === 'white' ? player : oppName,
      Black: s.color === 'white' ? oppName : player,
      Result: '*',
      ...(!friend && bot.id !== 'full' && bot.id !== 'custom' ? { [s.color === 'white' ? 'BlackElo' : 'WhiteElo']: String(bot.elo) } : {}),
      ...(s.clock ? { TimeControl: `${s.clock.base}+${s.clock.inc}` } : {}),
    });
    c.dirty = false;
    return c;
    // one game per mount (new game = new key)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useController(ctrl);

  const main: GameNode[] = [];
  for (let n = ctrl.game.root.children[0]; n; n = n.children[0]) main.push(n);
  const tip = main.length ? main[main.length - 1] : ctrl.game.root;
  const node = ctrl.node;
  const atTip = node === tip;
  const tipPos = Position.fromFen(tip.fen);
  const turn: 'white' | 'black' = tipPos.turn === 0 ? 'white' : 'black';
  // pass-and-play: the user plays both sides on the same board
  const userTurn = friend || turn === s.color;
  const userWhite = s.color === 'white';

  const finishedBoard = useRef<GameController | null>(null);
  const [over, setOver] = useState<PlayResult | null>(null);
  const overRef = useRef<PlayResult | null>(null);
  const physicalBoard = useEBoard();
  const physicalPlay = !friend && physicalBoard?.phase === 'connected' && physicalBoard.boardType === 'chesslink' && physicalBoard.transport === 'bluetooth';
  const activeRef = useRef(active);
  activeRef.current = active;
  const [thinking, setThinking] = useState(false);
  const thinkingRef = useRef(false);
  const [error, setError] = useState<string | null>(null);
  const [orientation, setOrientation] = useState<'white' | 'black'>(s.color);
  const [hints, setHints] = useState<PlayHints>(s.hints);
  const initialBlind: BlindfoldMode = friend ? 'off' : (s.blindfold ?? 'off');
  const [blindMode, setBlindMode] = useState<BlindfoldMode>(initialBlind);
  const [peeking, setPeeking] = useState(false);
  const peeks = useRef(0);
  const [speakOn, setSpeakOn] = useState<boolean>(!friend && (s.speakMoves ?? (initialBlind !== 'off' || ui.voiceSpeakOpponent === true)));
  const speakOnRef = useRef(speakOn);
  speakOnRef.current = speakOn;
  const [confirmOwnMove, setConfirmOwnMove] = useState<boolean>(!friend && s.confirmOwnMove === true);
  const blindActive = blindMode !== 'off' && !over && !peeking;

  const changeBlindMode = (next: BlindfoldMode) => {
    if (friend) return;
    unlockSpeech();
    const turningOn = blindMode === 'off' && next !== 'off';
    setBlindMode(next);
    setPeeking(false);
    if (next !== 'off') setHints(NO_HINTS);
    if (turningOn) setSpeakOn(true);
    const prevBots = ((useApp.getState().settings?.ui as Record<string, unknown> | undefined)?.bots ?? {}) as Record<string, unknown>;
    setUiLater({ bots: { ...prevBots, blindfold: next, ...(turningOn ? { speakMoves: true } : {}) } });
  };

  const toggleSpeakOn = (next: boolean) => {
    if (friend) return;
    setSpeakOn(next);
    if (next) unlockSpeech();
    else cancelSpeech();
    const prevBots = ((useApp.getState().settings?.ui as Record<string, unknown> | undefined)?.bots ?? {}) as Record<string, unknown>;
    setUiLater({ bots: { ...prevBots, speakMoves: next } });
  };

  const toggleConfirmOwnMove = (next: boolean) => {
    if (friend) return;
    setConfirmOwnMove(next);
    if (next) unlockSpeech();
    const prevBots = ((useApp.getState().settings?.ui as Record<string, unknown> | undefined)?.bots ?? {}) as Record<string, unknown>;
    setUiLater({ bots: { ...prevBots, confirmOwnMove: next } });
  };

  const repeatLastMove = () => {
    if (tip.isRoot) return;
    speakMove(tip.san);
  };

  const repeatLastBotMove = () => {
    const botSide: Side = userWhite ? 'b' : 'w';
    let target: GameNode | null = null;
    for (let i = main.length - 1; i >= 0; i--) {
      if (turnOfFen(main[i].parent!.fen) === botSide) {
        target = main[i];
        break;
      }
    }
    const chosen = target ?? (tip.isRoot ? null : tip);
    if (!chosen) {
      speakPrompt('no-moves');
      return;
    }
    speakMove(chosen.san);
  };
  const moveInputRef = useRef<HTMLInputElement>(null);
  const [say, setSay] = useState(speech && !friend ? t2(bot.says.hi) : '');
  const [drawPending, setDrawPending] = useState(false);
  const [drawOfferPly, setDrawOfferPly] = useState(-10);
  const [coach, setCoach] = useState<boolean>(Boolean(goal) && ui.playoutCoach !== false);
  const [note, setNote] = useState<CoachNote | null>(null);
  // arrows and circles (right-click): cleared as soon as the position changes
  const drawn = useDrawnShapes(node.fen);
  const canType = !physicalPlay && !over && atTip && userTurn && !thinking;
  const typed = useTypedMoves({ active, fen: tip.fen, ready: canType, onMove: (uci) => void playUciMove(uci), hidden: Boolean(over) || blindMode !== 'off' });
  // premove while the bot is thinking (disabled in pass-and-play)
  const [premove, setPremove] = useState<Premove | null>(null);
  const coachBefore = useRef<number | null>(null);
  const mistakes = useRef(0);
  const takebacks = useRef(0);
  const hinted = useRef(0);
  const botScore = useRef<number | null>(null);
  const [feels, setFeels] = useState<Mood>('calm');
  const mood: Mood = over ? (over.outcome === 'win' ? 'sad' : over.outcome === 'loss' ? 'proud' : 'calm') : thinking ? 'think' : feels;
  const reqId = useRef(0);
  const [clock, setClock] = useState<Clock | null>(() =>
    s.clock ? { w: s.clock.base * 1000, b: s.clock.base * 1000, inc: s.clock.inc * 1000, since: Date.now(), side: turnOfFen(startFen), ply: 0 } : null,
  );
  const clockRef = useRef(clock);
  clockRef.current = clock;
  const [, setTick] = useState(0);

  const sound = (san: string) => {
    if (bs.sounds) playMoveSound(san);
  };

  const botSession = useBotBoard(shareBotBoard && active && !friend && !goal, tip, userWhite ? 'w' : 'b', oppName,
    ctrl.game.headers.Date, over?.result ?? '*');
  const finish = (result: string, reason: EndReason) => {
    if (overRef.current) return;
    reqId.current++;
    thinkingRef.current = false;
    setThinking(false);
    const outcome = outcomeFor(result, s.color) ?? 'draw';
    ctrl.setHeaders({ ...ctrl.game.headers, Result: result });
    const r: PlayResult = {
      result,
      reason,
      outcome,
      plies: main.length,
      takebacks: takebacks.current,
      hinted: hinted.current,
      success: goal ? practiceSuccess(goal, outcome) : null,
      mistakes: mistakes.current,
      ...(blindMode !== 'off' ? { peeks: peeks.current } : {}),
    };
    setPeeking(false);
    overRef.current = r;
    if (shareBotBoard) finishedBoard.current = new GameController(finishedBotGame(ctrl.game, tip));
    setOver(r);
    setClock((c) => c && { ...c, [c.side]: left(c, c.side), since: Date.now() });
    onFinish?.(r, ctrl.pgn());
    if (speech && !friend) setSay(outcome === 'draw' ? L('Ισοπαλία. Καλή παρτίδα!', 'A draw. Good game!') : t2(outcome === 'win' ? bot.says.lost : bot.says.won));
    if (bs.sounds) playSound((r.success ?? outcome === 'win') ? 'success' : 'notify');
  };

  // clock: on each new move, stops the mover's clock (+ increment) and records [%clk]
  useEffect(() => {
    const c = clockRef.current;
    if (!c || overRef.current || main.length === c.ply) return;
    const now = Date.now();
    if (main.length > c.ply) {
      const moved = c.side;
      const rest = c[moved] - (now - c.since) + c.inc;
      tip.clock = fmtClock(rest, true);
      setClock({ ...c, [moved]: rest, since: now, side: turnOfFen(tip.fen), ply: main.length });
    } else {
      // takeback: clock time is not refunded
      setClock({ ...c, [c.side]: c[c.side] - (now - c.since), since: now, side: turnOfFen(tip.fen), ply: main.length });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [main.length]);

  // clock: display refresh and flag fall
  useEffect(() => {
    if (!clock || over) return;
    const t = setInterval(() => {
      const c = clockRef.current;
      if (!c) return;
      if (left(c, c.side) > 0) return setTick((x) => x + 1);
      finish(c.side === 'w' ? '0-1' : '1-0', 'flag');
      toast(c.side === 'w' ? L('Έπεσε η σημαία των λευκών', 'White’s flag fell') : L('Έπεσε η σημαία των μαύρων', 'Black’s flag fell'), 'info');
    }, 200);
    return () => clearInterval(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [clock === null, over]);

  // end of the game on the board
  useEffect(() => {
    if (overRef.current) return;
    const st = tipPos.status();
    if (st === 'checkmate') finish(tipPos.turn === 0 ? '0-1' : '1-0', 'checkmate');
    else if (st === 'stalemate') finish('1/2-1/2', 'stalemate');
    else if (st === 'insufficient') finish('1/2-1/2', 'insufficient');
    else if (st === 'fifty') finish('1/2-1/2', 'fifty');
    else if (repetitions([ctrl.game.root.fen, ...main.map((n) => n.fen)]) >= 3) finish('1/2-1/2', 'repetition');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tip]);

  // bot's move
  useEffect(() => {
    if (!engineMayPlay(boardOwner, tip.fen, active)) return;
    if (friend || over || error || thinking || userTurn || tipPos.status() !== 'ongoing') return;
    const id = ++reqId.current;
    const fen = tip.fen;
    const moves = main.map((n) => Position.fromFen(n.parent!.fen).moveToUci(n.move));
    const c = clockRef.current;
    const movetime = c ? clockMovetime(left(c, c.side), c.inc, bot.movetime ?? 5000) : bot.movetime;
    thinkingRef.current = true;
    setThinking(true);
    requestBotMove(s, {
      fen,
      startFen: ctrl.game.root.fen,
      moves,
      movetime,
      fens: [ctrl.game.root.fen, ...main.map((n) => n.fen)],
      prevScore: botScore.current,
      clock: c ? { left: left(c, c.side), inc: c.inc } : undefined,
    })
      .then((r) => {
        if (id !== reqId.current || overRef.current) return;
        let cur = ctrl.game.root;
        while (cur.children[0]) cur = cur.children[0];
        if (cur !== tip || cur.fen !== fen || !engineMayPlay(boardOwner, fen, activeRef.current)) return;
        const p = Position.fromFen(fen);
        const m = r.uci ? p.parseUci(r.uci) : 0;
        if (!m) {
          setError(L('Η μηχανή δεν έδωσε κίνηση.', 'The engine returned no move.'));
          return;
        }
        setFeels(feeling(botScore.current, r.score));
        if (r.score !== null) botScore.current = r.score;
        const san = p.san(m);
        if (ctrl.node === cur) ctrl.play(m);
        else ctrl.addLine(cur, [m]);
        sound(san);
        if (speakOnRef.current) speakMove(san, { queue: true });
      })
      .catch((e) => id === reqId.current && setError(e instanceof Error ? e.message : String(e)))
      .finally(() => {
        if (id === reqId.current) {
          thinkingRef.current = false;
          setThinking(false);
        }
      });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tip, userTurn, over, error, thinking, active, physicalBoard?.phase, physicalBoard?.owner, physicalBoard?.placement]);

  // move check (goal positions): evaluation before and after each user move
  const evalFor = async (fen: string): Promise<number | null> => {
    const r = await api.post<{ line: PvLine | null }>('/api/engine/move', { fen, movetime: 600 });
    return solverEval(r.line ?? undefined, userWhite);
  };
  useEffect(() => {
    if (!goal || !coach || main.length > 0 || coachBefore.current !== null) return;
    evalFor(startFen)
      .then((v) => (coachBefore.current = v))
      .catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [coach]);
  const judge = (fen: string, ply: number) => {
    if (!goal || !coach || friend) return;
    evalFor(fen)
      .then((after) => {
        const ok = keepsGoal(goal, coachBefore.current, after);
        if (!ok) mistakes.current++;
        coachBefore.current = after;
        const lost = goal === 'win' ? L('η νίκη', 'the win') : L('η ισοπαλία', 'the draw');
        setNote({
          ply,
          ok,
          text: ok
            ? L(`Κρατά τον στόχο (${evalLabel(after)}).`, `Keeps the goal (${evalLabel(after)}).`)
            : L(`Μάλλον χάθηκε ${lost} (${evalLabel(after)}). Πάρε πίσω ή συνέχισε να παλεύεις.`, `Probably ${lost} slipped away (${evalLabel(after)}). Take back or keep fighting.`),
        });
      })
      .catch(() => {});
  };

  const hintState = usePlayHints(tip.fen, hints, Boolean(active && atTip && userTurn && !thinking && !over));

  const onMove = (from: number, to: number, promo: number) => {
    if (physicalPlay || over || !atTip || !userTurn || thinking) return;
    unlockSpeech();
    const pos = Position.fromFen(tip.fen);
    const m = pos.findMove(from, to, promo);
    if (!m) return;
    const san = pos.san(m);
    if (hints.best || hints.threat || hints.evalBar) hinted.current++;
    const n = ctrl.play(m);
    sound(san);
    if (!friend) judge(n.fen, n.ply);
  };

  const playUciMove = (uci: string, physical = false): boolean => {
    if (physicalPlay && !physical) return false;
    if (overRef.current || thinkingRef.current) return false;
    let cur = ctrl.game.root;
    while (cur.children[0]) cur = cur.children[0];
    if (ctrl.node !== cur) return false;
    const pos = Position.fromFen(cur.fen);
    const curTurn: 'white' | 'black' = pos.turn === 0 ? 'white' : 'black';
    if (!friend && curTurn !== s.color) return false;
    unlockSpeech();
    const m = pos.parseUci(uci);
    if (!m) return false;
    const san = pos.san(m);
    if (hints.best || hints.threat || hints.evalBar) hinted.current++;
    const n = ctrl.play(m);
    sound(san);
    if (!friend) judge(n.fen, n.ply);
    return true;
  };

  const togglePeek = () => {
    if (blindMode === 'off' || over) return;
    if (!peeking) peeks.current++;
    setPeeking(!peeking);
  };

  useEffect(() => () => cancelSpeech(), []);

  const startSide: Side = turnOfFen(ctrl.game.root.fen);
  const userFirst = startSide === (userWhite ? 'w' : 'b');
  const userMoves = friend ? main.length : userFirst ? Math.ceil(main.length / 2) : Math.floor(main.length / 2);
  const canTakeback = !over && userMoves > 0 && !drawPending;
  const takeback = (steps?: number): boolean => {
    if (!canTakeback) return false;
    reqId.current++;
    thinkingRef.current = false;
    setThinking(false);
    setError(null);
    setNote(null);
    setPremove(null);
    // back to the position before the user's last move (vs. friend: one ply)
    let target = friend || !userTurn ? tip.parent! : tip.parent!.parent!;
    if (steps !== undefined) {
      if (!Number.isInteger(steps) || steps < 1 || steps > main.length) return false;
      target = tip;
      for (let i = 0; i < steps; i++) target = target.parent!;
    }
    ctrl.goTo(target);
    ctrl.deleteRemaining(target);
    takebacks.current++;
    coachBefore.current = null;
    if (goal && coach) {
      evalFor(target.fen)
        .then((v) => (coachBefore.current = v))
        .catch(() => {});
    }
    return true;
  };

  const physicalTakeback = canTakeback ? (friend || !userTurn ? tip.parent : tip.parent?.parent) : null;
  const botMovePosition = !friend && tip.parent ? Position.fromFen(tip.parent.fen) : null;
  const botMove = botMovePosition && (botMovePosition.turn === 0 ? 'white' : 'black') !== s.color
    ? { fen: tip.parent!.fen, uci: botMovePosition.moveToUci(tip.move) } : undefined;
  const boardOwner = usePhysicalBoard({
    active, fen: tip.fen, playing: !friend,
    contextKey: String(ctrl.version),
    botMove,
    canMove: Boolean(active && !over && atTip && userTurn && !thinking),
    takebackFen: active && atTip && !over && physicalTakeback ? physicalTakeback.fen : '',
    takebackFens: active && atTip && canTakeback ? [ctrl.game.root, ...main].slice(0, -1).reverse().map((n) => n.fen) : [],
    onMove: (uci) => { if (ctrl.node === tip) playUciMove(uci, true); },
    onTakeback: (steps) => { takeback(steps) },
  });

  const voice = useVoiceMoves({
    ctrl,
    active: active && !friend && !over,
    handsFree: ui.voiceHandsFree === true,
    pushToTalk: ui.voicePushToTalk === true,
    careful: true,
    strict: blindMode !== 'off',
    spokenFeedback: blindMode !== 'off' || speakOn,
    confirmMove: blindMode !== 'off' && speakOn && confirmOwnMove,
    choices: null,
    pick: () => {},
    play: playUciMove,
    undo: takeback,
    takeBack: takeback,
    repeat: repeatLastBotMove,
    back: () => ctrl.back(),
    forward: () => ctrl.forward(),
    flip: () => setOrientation((o) => (o === 'white' ? 'black' : 'white')),
    toast,
  });

  // While the game is on the screen, the chat of the Assistant is about it: a move written there is played here
  const fromChat = useRef<(action: AssistantUiAction) => void>(() => {});
  fromChat.current = (action) => {
    if (action.kind === 'play_moves') playUciMove(action.ucis[0]);
    else if (action.kind === 'remove_last') takeback();
    else if (action.kind === 'board_view') setOrientation((o) => action.orientation ?? (action.flip ? (o === 'white' ? 'black' : 'white') : o));
    else if (action.kind === 'copy_clipboard') {
      void navigator.clipboard?.writeText(action.format === 'pgn' ? ctrl.pgn() : node.fen).catch(() => {});
      toast(L('Αντιγράφηκε', 'Copied'), 'ok');
    } else if (action.kind === 'draw_shapes' && !blindActive) {
      drawn.show(ctrl.node.fen, action.shapes, !action.clearFirst);
    } else if (action.kind === 'navigate' && !blindActive && !isVariationTarget(action.target)) {
      const line = [ctrl.game.root, ...main];
      const at = line.indexOf(ctrl.node);
      const steps = action.steps ?? 1;
      const to = { start: 0, end: main.length, back: at - steps, forward: at + steps, ply: action.ply ?? at }[action.target];
      ctrl.goTo(line[Math.max(0, Math.min(main.length, to))]);
    }
  };
  const inChat = active && !friend;
  useEffect(() => {
    if (!inChat) return;
    const { setLiveGame } = useAssistantStore.getState();
    const { White, Black, Event } = ctrl.game.headers;
    setLiveGame({
      fen: node.fen,
      pgn: ctrl.pgn(),
      ply: node.ply,
      totalPlies: tip.ply,
      lastMoveSan: node.san || undefined,
      white: White,
      black: Black,
      event: Event,
      result: over?.result,
      orientation,
      playing: s.color,
      sessionId: shareBotBoard ? botSession : undefined,
      coachPlayer: shareBotBoard && !goal && !over && !blindActive ? s.color : undefined,
      targetElo: bot.id === 'full' ? undefined : bot.strength.elo ?? bot.elo,
      onPlayUci: (uci) => fromChat.current({ kind: 'play_moves', ucis: [uci] }),
      onExecuteAction: (action) => fromChat.current(action),
    });
    return () => setLiveGame(null);
  }, [inChat, node, tip, over, orientation, ctrl, s.color, botSession, shareBotBoard, goal, blindActive, bot]);

  // premove: played immediately once the bot moves if legal (otherwise cleared silently);
  // also cleared at game end or if the user navigates away from the latest position
  useEffect(() => {
    if (!premove) return;
    if (physicalPlay || overRef.current || !atTip) {
      setPremove(null);
      return;
    }
    if (!userTurn || thinking) return;
    setPremove(null);
    onMove(premove.from, premove.to, 0);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [premove, tip, userTurn, thinking, atTip, over, physicalPlay]);

  const played = main.length;
  const canOfferDraw = !over && userTurn && !thinking && !drawPending && (friend || (played >= 2 && played >= drawOfferPly + 4));
  const offerDraw = () => {
    if (!canOfferDraw) return;
    if (friend) {
      if (window.confirm(L('Συμφωνείτε σε ισοπαλία;', 'Do you both agree to a draw?'))) finish('1/2-1/2', 'agreement');
      return;
    }
    setDrawOfferPly(played);
    setDrawPending(true);
    setTimeout(() => {
      setDrawPending(false);
      if (overRef.current) return;
      // with target (Play position): not while the engine has something to play for (material or evaluation in its favor)
      // the first 20 moves are no time for a draw, but a position that was set up may have hardly any pieces left (rook against rook: 10)
      const ok = s.pressure
        ? pressureAcceptsDraw(botScore.current, played, tip.fen, !userWhite)
        : acceptsDraw(botScore.current, materialOf(tip.fen).total > 10 ? played : 40, bot.id === 'full');
      if (ok) finish('1/2-1/2', 'agreement');
      else {
        if (speech) setSay(L('Όχι, ας παίξουμε κι άλλο!', 'No, let’s play on!'));
        toast(L(`${oppName}: απέρριψε την ισοπαλία.`, `${oppName} declined the draw.`), 'info');
      }
    }, 700);
  };

  const resign = () => {
    if (over) return;
    if (friend) {
      const loser = turn;
      if (!window.confirm(loser === 'white' ? L('Εγκαταλείπουν τα λευκά;', 'Does White resign?') : L('Εγκαταλείπουν τα μαύρα;', 'Does Black resign?'))) return;
      finish(loser === 'white' ? '0-1' : '1-0', 'resign');
      return;
    }
    if (!window.confirm(L('Να εγκαταλείψεις την παρτίδα;', 'Resign the game?'))) return;
    finish(userWhite ? '0-1' : '1-0', 'resign');
  };

  const leave = () => {
    if (!over && main.length > 0 && !window.confirm(L('Η παρτίδα δεν τελείωσε. Να βγεις χωρίς αποτέλεσμα;', 'The game is not over. Leave without a result?'))) return;
    reqId.current++;
    onBack();
  };

  const copyFen = () => {
    void navigator.clipboard?.writeText(node.fen).then(
      () => toast(L('Το FEN αντιγράφηκε: παίξ’ το και αλλού.', 'FEN copied: play it elsewhere too.'), 'ok'),
      () => toast(node.fen, 'info'),
    );
  };

  useScreenKeys(active, (e) => {
    if (e.key === 'ArrowLeft') ctrl.back();
    else if (e.key === 'ArrowRight') ctrl.forward();
    else if (e.key === 'Home') ctrl.toStart();
    else if (e.key === 'End') ctrl.goTo(tip);
    else if (shortcutKey(e) === 'f') setOrientation((o) => (o === 'white' ? 'black' : 'white'));
    else return false;
    return true;
  });

  // move list: current move is always visible
  const listRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    listRef.current?.querySelector('.on')?.scrollIntoView({ block: 'nearest' });
  }, [node]);
  const rows: Array<{ num: number; w?: GameNode; b?: GameNode }> = [];
  for (const n of main) {
    const parentFen = n.parent!.fen.split(' ');
    const num = Number(parentFen[5]) || 1;
    if (parentFen[1] === 'w') rows.push({ num, w: n });
    else if (rows.length && rows[rows.length - 1].num === num && !rows[rows.length - 1].b) rows[rows.length - 1].b = n;
    else rows.push({ num, b: n });
  }

  const userSide: Side = userWhite ? 'w' : 'b';
  const diff = materialDiff(node.fen);
  const plus = (side: Side) => {
    const d = side === 'w' ? diff : -diff;
    return d > 0 ? `+${d}` : '';
  };
  const bar = (side: Side) => {
    const isOpp = side !== userSide;
    const c = clock;
    // stop the clock at the end
    const t = c ? (over ? c[side] : left(c, side)) : 0;
    const running = Boolean(c && !over && c.side === side);
    return (
      <div className={`play-bar${running ? ' is-running' : ''}`}>
        {isOpp && !friend ? (
          <BotAvatar bot={bot} mood={mood} />
        ) : (
          <span className="bot-av bot-av-you" aria-hidden>
            {(isOpp ? oppName : me).slice(0, 1)}
          </span>
        )}
        <span className="play-bar-name">
          {isOpp ? oppName : me}
          {isOpp && !friend && bot.id !== 'custom' && <Tag>{eloTag(bot)}</Tag>}
          <span className="faint small">{side === 'w' ? L('λευκά', 'White') : L('μαύρα', 'Black')}</span>
          <span className="play-bar-mat tnum">{plus(side)}</span>
        </span>
        {isOpp && thinking && <Spinner label="" />}
        {side === top && (
          <BoardConnect showGuidance={false} context={{ owner: boardOwner, fen: tip.fen, key: String(ctrl.version), blocked: thinking || drawPending || Boolean(clock && !over) }} />
        )}
        {c && <span className={`play-clock tnum${running ? ' on' : ''}${t < 10_000 ? ' low' : ''}`}>{fmtClock(t)}</span>}
      </div>
    );
  };
  const top: Side = orientation === 'white' ? 'b' : 'w';
  const bottom: Side = top === 'w' ? 'b' : 'w';
  const score = over ? over.result.replace('1/2-1/2', '½–½').replace('-', '–') : '';
  const goalWord = goal === 'win' ? L('κέρδισε', 'win') : L('κράτα την ισοπαλία', 'hold the draw');
  const overTitle = over
    ? over.success !== null
      ? over.success
        ? L('Τα κατάφερες!', 'Well done!')
        : L('Δεν τα κατάφερες αυτή τη φορά', 'Not this time')
      : over.outcome === 'win'
        ? L('Κέρδισες!', 'You won!')
        : over.outcome === 'loss'
          ? L('Έχασες', 'You lost')
          : L('Ισοπαλία', 'Draw')
    : '';
  const overClass = over ? ((over.success ?? over.outcome === 'win') ? 'is-win' : over.success === false || over.outcome === 'loss' ? 'is-loss' : 'is-draw') : '';

  return (
    <div className="tx-main bots-main">
      <section className="tx-board bots-board" aria-label={L('Σκακιέρα', 'Board')}>
        {bar(top)}
        <div className="bots-boardwrap">
          {hints.evalBar && !blindActive && (
            <div className="bots-evalbar">
              <EvalBar cp={hintState.eval?.cp ?? null} mate={hintState.eval?.mate ?? null} flipped={orientation === 'black'} />
            </div>
          )}
          {physicalBoard?.phase === 'connected' && physicalBoard.guidance && (
            <p className="bots-board-guidance muted small" role="status">{physicalBoard.guidance}</p>
          )}
          <div className="bots-boardbox">
            {blindMode === 'full' && blindActive ? (
              <BlindStage
                ply={tip.ply}
                san={displaySan(tip.san, style)}
                input={<MoveInput ref={moveInputRef} fen={tip.fen} ready={canType} onMove={playUciMove} resetKey="" />}
                onHear={repeatLastMove}
              >
                <VoiceButton voice={voice} />
                <VoiceCalibrateButton voice={voice} />
                <VoiceLine voice={voice} sanOf={(san) => displaySan(san, style)} />
                <PeekButton onClick={togglePeek} />
              </BlindStage>
            ) : (
              <Board
                fen={node.fen}
                orientation={orientation}
                movable={physicalPlay || over || !atTip || !userTurn || thinking ? 'none' : friend ? turn : s.color}
                lastMove={node.isRoot ? undefined : node.move}
                shapes={drawn.shapes}
                onShape={drawn.onShape}
                premovable={!physicalPlay && !friend && !over && atTip && !blindActive ? s.color : undefined}
                premove={atTip && !blindActive ? premove : null}
                onPremove={setPremove}
                hintArrows={typed.arrows.length ? typed.arrows : atTip && !blindActive ? hintState.arrows : []}
                numbers={voice.numbers}
                blindfold={blindActive}
                theme={bs.theme}
                pieceSet={bs.pieceSet}
                coordinates={bs.coordinates}
                animationMs={bs.animationMs}
                oneClick={bs.oneClick && !blindActive}
                onMove={onMove}
              />
            )}
          </div>
        </div>
        {bar(bottom)}
        {typed.box}
      </section>

      <aside className="tx-side bots-side">
        <div className="gl-bar">
          <button type="button" className="btn btn-ghost btn-sm" onClick={leave}>
            <ArrowLeft className="ic" aria-hidden />
            {backLabel}
          </button>
          <span className="faint tnum">{L(`κίνηση ${Math.max(1, Math.ceil(main.length / 2))}`, `move ${Math.max(1, Math.ceil(main.length / 2))}`)}</span>
        </div>

        {typeof head === 'function' ? head(mood) : head}
        {say && (
          <div className="bot-say" aria-live="polite">
            {say}
          </div>
        )}

        {!over && (
          <div className={`play-status${error ? ' is-error' : ''}`} role="status" aria-live="polite">
            {error ? (
              <>
                <span>
                  {L('Σφάλμα μηχανής', 'Engine error')}: {error}
                </span>
                <button type="button" className="btn btn-secondary btn-sm" onClick={() => setError(null)}>
                  {L('Ξανά', 'Retry')}
                </button>
              </>
            ) : thinking ? (
              <span>{L(`${oppName}: σκέφτεται…`, `${oppName} is thinking…`)}</span>
            ) : friend ? (
              <span className="play-turn">{turn === 'white' ? L('Παίζουν τα λευκά', 'White to move') : L('Παίζουν τα μαύρα', 'Black to move')}</span>
            ) : userTurn ? (
              <span className="play-turn">
                {atTip ? (goal ? L(`Σειρά σου: ${goalWord}!`, `Your move: ${goalWord}!`) : L('Σειρά σου', 'Your move')) : L('Σειρά σου· γύρνα στην τελευταία θέση (End) για να παίξεις.', 'Your move; go back to the last position (End) to play.')}
              </span>
            ) : (
              <span className="muted">…</span>
            )}
          </div>
        )}

        {!over && note && note.ply === tip.ply - (userTurn ? 1 : 0) && (
          <div className={`tx-verdict ${note.ok ? 'is-ok' : 'is-bad'}`} role="status">
            {note.ok ? <CircleCheck className="ic" aria-hidden /> : <CircleX className="ic" aria-hidden />}
            <span>{note.text}</span>
          </div>
        )}

        {!over && !friend && (
          <div className="play-blind-bar">
            <SpeakMoves on={speakOn} onToggle={() => toggleSpeakOn(!speakOn)} onRepeat={tip.isRoot ? null : repeatLastMove} />
            {blindMode !== 'off' && speakOn && (
              <Switch
                checked={confirmOwnMove}
                onChange={toggleConfirmOwnMove}
                label={L('Επιβεβαίωση της δικής μου κίνησης', 'Confirm my own move aloud')}
              />
            )}
            <BlindfoldChoice value={blindMode} onChange={changeBlindMode} />
          </div>
        )}

        {!over && blindMode !== 'off' && (blindMode === 'board' || peeking) && (
          <div className="blind-controls">
            {blindMode === 'board' && <MoveInput ref={moveInputRef} fen={tip.fen} ready={canType} onMove={playUciMove} resetKey="" />}
            <div className="blind-controls-row">
              <PeekButton peeking={peeking} onClick={togglePeek} />
            </div>
          </div>
        )}

        {!over && !friend && (blindMode !== 'full' || peeking) && (
          <div className="play-voice-row">
            <VoiceButton voice={voice} />
            <VoiceCalibrateButton voice={voice} />
            <VoiceLine voice={voice} sanOf={(san) => displaySan(san, style)} />
          </div>
        )}

        {over && (
          <div className={`play-over ${overClass}`} role="status">
            <div className="play-over-head">
              <span className="play-over-score tnum">{score}</span>
              <span className="play-over-title">{overTitle}</span>
            </div>
            <div className="muted small">
              {goal && (goal === 'win' ? L('Στόχος: νίκη. ', 'Target: win. ') : L('Στόχος: ισοπαλία. ', 'Target: draw. '))}
              {reasonText(over.reason, over.outcome === 'loss')} · {count(Math.ceil(over.plies / 2), ['κίνηση', 'κινήσεις'], ['move', 'moves'])}
              {over.peeks !== undefined ? ` · ${L('Στα τυφλά', 'Blindfold')} (${Lv('ματιές: {n}', 'peeks: {n}', { n: over.peeks })})` : ''}
              {over.takebacks ? ` · ${count(over.takebacks, ['πάρε πίσω', 'πάρε πίσω'], ['takeback', 'takebacks'])}` : ''}
              {over.hinted ? ` · ${count(over.hinted, ['κίνηση με βοήθειες', 'κινήσεις με βοήθειες'], ['move with hints', 'moves with hints'])}` : ''}
              {goal && coach && !friend ? ` · ${count(over.mistakes, ['κίνηση που έχασε τον στόχο', 'κινήσεις που έχασαν τον στόχο'], ['move that lost the goal', 'moves that lost the goal'])}` : ''}
            </div>
            <div className="play-over-actions">{endActions(over, (finishedBoard.current ?? ctrl).pgn(), finishedBoard.current ?? undefined)}</div>
          </div>
        )}

        <div className="bots-moves" ref={listRef} aria-label={L('Κινήσεις', 'Moves')}>
          {rows.length === 0 && <span className="faint small">{L('Δεν έχουν παιχτεί κινήσεις ακόμη.', 'No moves yet.')}</span>}
          {rows.map((r) => (
            <div key={`${r.num}-${r.w?.id ?? 'x'}`} className="bots-move-row tnum">
              <span className="bots-move-num">{r.num}.</span>
              {r.w ? (
                <button type="button" className={`bots-move${r.w === node ? ' on' : ''}`} onClick={() => ctrl.goTo(r.w!)}>
                  {displaySan(r.w.san, style)}
                </button>
              ) : (
                <span className="bots-move faint">…</span>
              )}
              {r.b && (
                <button type="button" className={`bots-move${r.b === node ? ' on' : ''}`} onClick={() => ctrl.goTo(r.b!)}>
                  {displaySan(r.b.san, style)}
                </button>
              )}
            </div>
          ))}
        </div>
        <div className="bots-nav" role="group" aria-label={L('Πλοήγηση', 'Navigation')}>
          <button type="button" className="btn btn-ghost btn-sm" title={L('Αρχή (Home)', 'Start (Home)')} onClick={() => ctrl.toStart()}>
            <ChevronsLeft className="ic" aria-hidden />
          </button>
          <button type="button" className="btn btn-ghost btn-sm" title={L('Πίσω (←)', 'Back (←)')} onClick={() => ctrl.back()}>
            <ChevronLeft className="ic" aria-hidden />
          </button>
          <button type="button" className="btn btn-ghost btn-sm" title={L('Μπροστά (→)', 'Forward (→)')} onClick={() => ctrl.forward()}>
            <ChevronRight className="ic" aria-hidden />
          </button>
          <button type="button" className="btn btn-ghost btn-sm" title={L('Τελευταία θέση (End)', 'Last position (End)')} onClick={() => ctrl.goTo(tip)}>
            <ChevronsRight className="ic" aria-hidden />
          </button>
          <button type="button" className="btn btn-ghost btn-sm" title={L('Αναστροφή σκακιέρας (F)', 'Flip board (F)')} onClick={() => setOrientation((o) => (o === 'white' ? 'black' : 'white'))}>
            <FlipVertical2 className="ic" aria-hidden />
          </button>
          <button type="button" className="btn btn-ghost btn-sm" title={L('Αντιγραφή FEN της θέσης', 'Copy the position’s FEN')} onClick={copyFen}>
            <Copy className="ic" aria-hidden />
          </button>
          {!over && blindMode === 'off' && <TypedMovesButton typed={typed} />}
        </div>

        {!over && (
          <>
            <div className="play-actions">
              <button type="button" className="btn btn-secondary btn-sm" disabled={!canTakeback} onClick={() => takeback()} title={L('Πάρε πίσω την τελευταία κίνηση', 'Take back the last move')}>
                <RotateCcw className="ic ic-sm" aria-hidden />
                {L('Πάρε πίσω', 'Take back')}
              </button>
              <button type="button" className="btn btn-secondary btn-sm" disabled={!canOfferDraw} onClick={offerDraw} title={friend ? L('Ισοπαλία με συμφωνία', 'Draw by agreement') : L('Πρόταση ισοπαλίας', 'Offer a draw')}>
                <Handshake className="ic ic-sm" aria-hidden />
                {drawPending ? L('Το σκέφτεται…', 'Thinking…') : L('Ισοπαλία;', 'Offer draw')}
              </button>
              <button type="button" className="btn btn-secondary btn-sm btn-danger" onClick={resign}>
                <Flag className="ic ic-sm" aria-hidden />
                {L('Εγκατάλειψη', 'Resign')}
              </button>
            </div>
            {blindMode === 'off' && (
              <div className="play-opt">
                <span className="field-label play-sec">
                  <Lightbulb className="ic ic-sm" aria-hidden />
                  {L('Βοήθειες', 'Hints')}
                </span>
                <div className="play-hints">
                  {goal && !friend && (
                    <Switch
                      checked={coach}
                      onChange={(v) => {
                        setCoach(v);
                        setUiLater({ playoutCoach: v });
                      }}
                      label={L('Έλεγχος κάθε κίνησης (κρατά τον στόχο;)', 'Check every move (does it keep the goal?)')}
                    />
                  )}
                  <Switch checked={hints.best} onChange={(v) => setHints({ ...hints, best: v })} label={L('Βέλος καλύτερης κίνησης', 'Best-move arrow')} />
                  <Switch checked={hints.threat} onChange={(v) => setHints({ ...hints, threat: v })} label={L('Απειλή του αντιπάλου', 'Opponent’s threat')} />
                  <Switch checked={hints.evalBar} onChange={(v) => setHints({ ...hints, evalBar: v })} label={L('Μπάρα αξιολόγησης', 'Evaluation bar')} />
                </div>
              </div>
            )}
          </>
        )}
      </aside>
    </div>
  );
}
