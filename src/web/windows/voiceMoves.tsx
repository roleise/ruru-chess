/**
 * Spoken moves at the board: the microphone in the row under it, the one line of text there, and the numbers of a
 * question. Supports continuous listening, hands-free ("sleep"/"wake up"), push-to-talk (hold Space or mic),
 * Blindfold spoken dialogue (aloud disambiguation, "Didn't catch that", move confirmation, "repeat" / "undo"),
 * calibration prompt when not yet calibrated, and automatic microphone muting while speech plays.
 */
import { Mic, Moon, SlidersHorizontal } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { GameNode } from '../../core/game.ts';
import { PhraseListener } from '../../core/assistant/phraseListener.ts';
import type { Heard, SpokenOption } from '../../core/assistant/spokenMove.ts';
import type { MoveEarsStatus } from '../../core/assistant/types.ts';
import { answer as answerWith, moved, newVoiceBoard, played, questionSquares, react, type Reaction } from '../../core/assistant/voiceBoard.ts';
import { bytesToBase64, encodePcm16kWav } from '../../core/assistant/wav.ts';
import { api, isAbortError, onServerEvent } from '../api.ts';
import { openMoveMic, type MoveMic } from '../assistant/moveMic.ts';
import { isChatField, useAssistantStore } from '../assistant/store.ts';
import type { GameController } from '../gameModel.ts';
import { shortcutKey } from '../commands.ts';
import { L, Lv } from '../i18n.ts';
import { playSayAgain, tellSounds } from '../sounds.ts';
import {
  cancelSpeech,
  speakAskOptions,
  speakMove,
  speakPrompt,
  tellSpeech,
  unlockSpeech,
} from '../speech.ts';
import { VoiceCalibrationDialog } from './VoiceCalibration.tsx';
import { VoiceDownload } from './VoiceDownload.tsx';

const CLOSE_AFTER_MS = 5 * 60_000;
/** the sound leaves the speakers a little later than it is played */
const SOUND_TAIL_MS = 250;
/** People talking in the room should not make it ask all the time. */
const ASK_AGAIN_IN_A_ROW = 3;
/** "d3?" goes away by itself: a "yes" much later was for somebody else. */
const CONFIRM_MS = 12_000;

/** The board, as the voice uses it: everything under the rules of the mouse and the keys. */
export interface VoiceBoard {
  ctrl: GameController;
  active: boolean;
  handsFree: boolean;
  /** hold Space or the microphone button to speak a move */
  pushToTalk?: boolean;
  /** a wrong move costs something: practice, training, a game against the engine */
  careful: boolean;
  /** wider disambiguation margin (Blindfold mode) so borderline b/d/e/p files ask aloud instead of guessing */
  strict?: boolean;
  /** speak disambiguation questions, "Didn't catch that", and undo/cancel confirmations aloud */
  spokenFeedback?: boolean;
  /** briefly confirm the user's own spoken move aloud in Blindfold before the bot responds */
  confirmMove?: boolean;
  /** the list of variations is open */
  choices: SpokenOption[] | null;
  pick: (index: number | null) => void;
  /** false when a move is not allowed now */
  play: (uci: string) => boolean;
  /** returns false if nothing could be undone */
  undo: () => boolean | void;
  /** optional custom takeback hook when reverting a misheard move (e.g. cancels bot thinking) */
  takeBack?: () => void;
  /** repeats the opponent's last move aloud on "repeat" / "say again" */
  repeat?: () => void;
  back: () => void;
  forward: () => void;
  flip: () => void;
  toast: (message: string, kind: 'info' | 'error') => void;
}

type Line =
  | { kind: 'played'; san: string; next?: string }
  | { kind: 'text'; text: string }
  | { kind: 'again'; text: string }
  | { kind: 'ask'; options: SpokenOption[] }
  | { kind: 'confirm'; san: string };

export interface VoiceMoves {
  state: 'off' | 'opening' | 'on' | 'asleep' | 'standby' | 'ptt';
  pushToTalk: boolean;
  line: Line | null;
  /** squares of the numbers on the board */
  numbers: number[] | undefined;
  /** true when local speech model + runtime are installed, and no voice calibration/learning is stored yet */
  needsCalibration: boolean;
  calibrating: boolean;
  openCalibration: () => void;
  closeCalibration: () => void;
  onCalibrated: () => void;
  /** true when the 1-click install dialog for speech model / Scan Pack is open */
  download: boolean;
  closeDownload: () => void;
  downloaded: () => void;
  toggle: () => void;
  pushDown: () => void;
  pushUp: () => void;
  /** by key or mouse; null closes the question. False when there is none */
  answer: (index: number | null) => boolean;
  /** "d3?" answered with the mouse, like the spoken yes and no */
  confirm: (yes: boolean) => void;
  /** shows the voice level */
  levelRef: React.RefObject<HTMLSpanElement | null>;
}

interface MicHandle {
  close: () => void;
  setPushToTalk: (on: boolean) => void;
  startPush: () => void;
  stopPush: () => void;
}

/** Push-to-talk: Space writes in a text field and presses a button reached with the keys, not one left behind by a click. */
function spaceIsTaken(el: Element | null, clicked: boolean): boolean {
  if (document.querySelector('.modal-backdrop, .context-menu')) return true;
  if (!(el instanceof HTMLElement) || el.matches('.voice-mic, .tx-type input')) return false; // (a typed move has no spaces)
  if (el.isContentEditable || el.matches('textarea, input:not([type=checkbox], [type=radio], [type=range], [type=button])')) return true;
  return !clicked && el.matches('button, a, select, summary, input, [role=button], [role=tab], [role=option]');
}

export function useVoiceMoves(board: VoiceBoard): VoiceMoves {
  const { ctrl, active, handsFree, pushToTalk = false } = board;
  const now = useRef(board);
  now.current = board;
  const [state, setState] = useState<VoiceMoves['state']>('off');
  const [line, setLine] = useState<Line | null>(null);
  const [earsStatus, setEarsStatus] = useState<MoveEarsStatus | null>(null);
  const [calibrating, setCalibrating] = useState(false);
  const [download, setDownload] = useState(false);
  const voice = useRef(newVoiceBoard());
  const mic = useRef<MicHandle | null>(null);
  const holdingRef = useRef(false);
  const levelRef = useRef<HTMLSpanElement | null>(null);
  /** what the last said move changed, to know that nothing else happened since */
  const mine = useRef<{ node: unknown; edits: number; added: boolean } | null>(null);
  /** phrases in a row that were not understood */
  const misses = useRef(0);
  const lineTimer = useRef<ReturnType<typeof setTimeout>>(undefined);

  const refreshStatus = useCallback(() => {
    void api
      .get<MoveEarsStatus>('/api/assistant/moves')
      .then(setEarsStatus)
      .catch(() => {});
  }, []);

  useEffect(() => {
    if (!active) return;
    refreshStatus();
    const offs = [onServerEvent('scanPack', refreshStatus), onServerEvent('voiceModel', refreshStatus)];
    return () => offs.forEach((off) => off());
  }, [active, refreshStatus]);

  const show = useCallback((l: Line | null, ms = 6000) => {
    clearTimeout(lineTimer.current);
    setLine(l);
    if (l?.kind === 'confirm')
      lineTimer.current = setTimeout(() => {
        voice.current = { ...voice.current, question: null };
        setLine(null);
      }, CONFIRM_MS);
    else if (l && l.kind !== 'ask') lineTimer.current = setTimeout(() => setLine(null), ms);
  }, []);

  const close = useCallback(() => {
    holdingRef.current = false;
    mic.current?.close();
    mic.current = null;
    voice.current = newVoiceBoard();
    show(null);
    setState('off');
  }, [show]);

  const openCalibration = useCallback(() => {
    close();
    setCalibrating(true);
  }, [close]);

  const closeCalibration = useCallback(() => {
    setCalibrating(false);
  }, []);

  const onCalibrated = useCallback(() => {
    refreshStatus();
  }, [refreshStatus]);

  const canTakeBack = useCallback(() => mine.current?.node === ctrl.node && mine.current.edits === ctrl.edits, [ctrl]);
  const rules = useCallback(() => {
    const { careful, strict, handsFree: free } = now.current;
    return { careful, strict: Boolean(strict), handsFree: free, canTakeBack: canTakeBack() };
  }, [canTakeBack]);

  const carryOut = useCallback(
    ({ act, state: next, learn }: Reaction) => {
      const b = now.current;
      voice.current = next;
      if (learn) {
        void api
          .post('/api/assistant/moves/learn', learn)
          .then(() => setEarsStatus((prev) => (prev ? { ...prev, learned: true } : prev)))
          .catch(() => {});
      }
      const doTakeBack = () => {
        if (b.takeBack) b.takeBack();
        else if (mine.current?.added) ctrl.undo();
        else if (ctrl.node.parent) ctrl.goTo(ctrl.node.parent);
      };
      if (act.do === 'play') {
        if (act.takeBack) doTakeBack();
        const { node, edits } = ctrl;
        const allowed = b.play(act.move.uci);
        const changed = ctrl.node !== node;
        mine.current = changed ? { node: ctrl.node, edits: ctrl.edits, added: ctrl.edits !== edits } : null;
        voice.current = played(voice.current, changed ? ctrl.node.fen : null);
        if (allowed) {
          show({ kind: 'played', san: act.move.san, next: changed && !b.careful ? act.next?.san : undefined });
          if (b.confirmMove) speakMove(act.move.san);
        } else {
          show({ kind: 'text', text: L('Δεν παίζεις εσύ τώρα', 'It is not your move now') }, 2500);
          if (b.spokenFeedback) speakPrompt('not-now');
        }
      } else if (act.do === 'takeBack') {
        doTakeBack();
        if (b.spokenFeedback) speakPrompt('back-again');
        else playSayAgain();
        show({ kind: 'again', text: L('Πίσω. Πες την ξανά', 'Taken back. Say it again') }, 4000);
      } else if (act.do === 'ask') {
        show({ kind: 'ask', options: act.options });
        if (b.spokenFeedback) speakAskOptions(act.options.map((o) => o.san));
      } else if (act.do === 'confirm') {
        show({ kind: 'confirm', san: act.move.san });
        if (b.spokenFeedback) speakAskOptions([act.move.san]);
        else playSayAgain();
      } else if (act.do === 'pick') b.pick(act.index);
      else if (act.do === 'command') {
        const { command } = act;
        if (command === 'stop') return close();
        if (command === 'repeat') {
          const { question } = voice.current;
          if (question && b.spokenFeedback) {
            speakAskOptions(question.options.slice(0, question.confirm ? 1 : undefined).map((o) => o.san));
          } else {
            b.repeat?.();
          }
          return;
        }
        if (command === 'undo') {
          if (b.undo() !== false && b.spokenFeedback) speakPrompt('back');
        } else if (command === 'back') b.back();
        else if (command === 'forward') b.forward();
        else if (command === 'flip') b.flip();
        else if (command === 'cancel') {
          if (b.choices) b.pick(null);
          if (b.spokenFeedback) speakPrompt('cancelled');
        }
        setState(b.pushToTalk ? (holdingRef.current ? 'ptt' : 'standby') : voice.current.asleep ? 'asleep' : 'on');
        show(command === 'sleep' ? { kind: 'text', text: L('Κοιμάμαι. Πες «wake up»', 'Asleep. Say "wake up"') } : command === 'wake' ? { kind: 'text', text: L('Σε ακούω', 'Listening') } : null, 4000);
      }
    },
    [ctrl, close, show],
  );

  const open = useCallback(async (asked = false) => {
    unlockSpeech();
    if (mic.current) return;
    let stopped = false;
    let real: MoveMic | null = null;
    let listener: PhraseListener<{ heard: Heard; node: GameNode; choices: SpokenOption[] | null }> | null = null;
    let timer: ReturnType<typeof setInterval> | undefined;
    // the user can speak at once: what is said while the model starts waits for it (`letGo`: where the key came up)
    let early: Float32Array[] | null = [];
    let letGo: number | null = null;
    const me: MicHandle = {
      close: () => {
        stopped = true;
        real?.close();
        listener?.reset();
        tellSounds(null);
        tellSpeech(null);
        clearInterval(timer);
      },
      setPushToTalk: (on) => listener?.setPushToTalk(on),
      startPush: () => {
        if (!early) return listener?.startPush();
        early = [];
        letGo = null;
      },
      stopPush: () => {
        if (early) letGo = early.length;
        else listener?.stopPush();
      },
    };
    mic.current = me;
    const fail = (message: string) => {
      if (mic.current !== me) return;
      close();
      now.current.toast(message, 'error');
    };
    setState('opening');
    useAssistantStore.getState().stopVoiceFn?.();
    try {
      const status = await api.get<MoveEarsStatus>('/api/assistant/moves');
      setEarsStatus(status);
      if (stopped) return;
      if (!status.ready) {
        close();
        if (asked) setDownload(true);
        else show({ kind: 'text', text: L('Λείπει το μοντέλο φωνής: πάτησε το μικρόφωνο', 'The speech model is missing: press the microphone') });
        return;
      }
      real = await openMoveMic(
        (block) => {
          if (early) early.push(block);
          else listener!.push(block);
          levelRef.current?.style.setProperty('--level', String(Math.min(1, (listener?.level ?? 0) * 9)));
        },
        () => fail(L('Το μικρόφωνο αποσυνδέθηκε', 'The microphone was disconnected')),
      );
      if (stopped) return real.close();
      const { rate } = real;
      listener = new PhraseListener(rate, {
        recognize: async (sound, signal) => {
          const { choices } = now.current;
          const { node } = ctrl;
          const { asleep, question, last } = voice.current;
          const before = canTakeBack() && last?.after === node.fen ? last.before : null;
          const wav = bytesToBase64(encodePcm16kWav([sound], rate));
          const confirming = Boolean(question?.confirm) && !choices;
          const heard = await api.post<Heard>('/api/assistant/moves/hear', { wav, fen: node.fen, before, question: choices ?? (confirming ? null : question?.options) ?? null, confirming, asleep }, { signal });
          return { heard, node, choices };
        },
        unfinished: ({ heard }) => heard.half,
        done: ({ heard, node, choices }) => {
          // the board changed while it was thinking: the answer was for another position
          if (stopped || node !== ctrl.node || Boolean(choices) !== Boolean(now.current.choices)) return;
          const { spokenFeedback } = now.current;
          const reaction = react(voice.current, ctrl.node.fen, heard.said, rules(), misses.current < ASK_AGAIN_IN_A_ROW ? heard.maybe : []);
          if (reaction.act.do !== 'again') {
            misses.current = reaction.act.do === 'confirm' && !heard.said.length ? misses.current + 1 : 0;
            return carryOut(reaction);
          }
          voice.current = reaction.state;
          const loud = !heard.noise && ++misses.current <= ASK_AGAIN_IN_A_ROW;
          if (loud) {
            if (spokenFeedback) speakPrompt('again');
            else playSayAgain();
          }
          // (an open question stays where it is)
          if (!voice.current.question) show({ kind: loud ? 'again' : 'text', text: L('Δεν το κατάλαβα. Πες το ξανά', 'I did not catch that. Say it again') }, loud ? 4000 : 1500);
        },
        failed: (e) => {
          if (isAbortError(e)) return;
          // hands-free it goes on listening: nobody could open it again
          if (now.current.handsFree) show({ kind: 'text', text: (e as Error).message }, 4000);
          else fail((e as Error).message);
        },
      });
      if (now.current.pushToTalk) listener.setPushToTalk(true);
      await api.post('/api/assistant/moves/open');
      if (stopped) return;
      const listens = listener;
      const [said, cut] = [early, letGo ?? early.length];
      early = null;
      if (letGo !== null || holdingRef.current) listens.startPush();
      for (const b of said.slice(0, cut)) listens.push(b);
      if (letGo !== null) listens.stopPush();
      for (const b of said.slice(cut)) listens.push(b);
      tellSounds((ms) => listens.ignore(ms + SOUND_TAIL_MS));
      tellSpeech((speaking) => listens.setMuted(speaking, 350));
      timer = setInterval(() => {
        if (!now.current.handsFree && listens.silentMs > CLOSE_AFTER_MS) close();
      }, 1000);
      setState(now.current.pushToTalk ? (holdingRef.current ? 'ptt' : 'standby') : 'on');
    } catch (e) {
      fail((e as Error).message);
    }
  }, [ctrl, canTakeBack, carryOut, close, rules, show]);

  const toggle = useCallback(() => {
    if (mic.current) close();
    else void open(true);
  }, [open, close]);

  const closeDownload = useCallback(() => setDownload(false), []);
  const downloaded = useCallback(() => {
    setDownload(false);
    refreshStatus();
    void open(true);
  }, [open, refreshStatus]);

  const pushDown = useCallback(() => {
    if (!now.current.pushToTalk || holdingRef.current) return;
    holdingRef.current = true;
    // the app stops talking when the user wants to
    cancelSpeech();
    if (!mic.current) {
      void open(true);
      return;
    }
    mic.current.startPush();
    setState((s) => (s === 'opening' ? s : 'ptt'));
  }, [open]);

  const pushUp = useCallback(() => {
    if (!holdingRef.current) return;
    holdingRef.current = false;
    if (!mic.current) return;
    mic.current.stopPush();
    setState((s) => (s === 'ptt' ? 'standby' : s));
  }, []);

  // live update when push-to-talk setting changes while the microphone is open
  useEffect(() => {
    if (!mic.current) return;
    mic.current.setPushToTalk(pushToTalk);
    setState((s) => (s === 'off' || s === 'opening' ? s : pushToTalk ? (holdingRef.current ? 'ptt' : 'standby') : voice.current.asleep ? 'asleep' : 'on'));
  }, [pushToTalk]);

  // the board of another tab, or a closed one, hears nothing; the two microphones are never open together
  const chatListening = useAssistantStore((s) => s.chatListening);
  useEffect(() => {
    if (!active || chatListening) return;
    if (now.current.handsFree && !now.current.pushToTalk) void open();
    return close;
  }, [active, chatListening, handsFree, pushToTalk, open, close]);

  const { node } = ctrl;
  useEffect(() => {
    misses.current = 0;
    const path: string[] = [];
    for (let n: typeof node | null = node; n; n = n.parent) path.unshift(n.fen);
    const next = moved(voice.current, path);
    if (voice.current.question && !next.question) show(null);
    voice.current = next;
  }, [node, show]);

  useEffect(() => {
    if (!active) return;
    let clicked = true;
    const onPointerDown = () => {
      clicked = true;
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Tab') clicked = false;
      if (e.altKey && !e.ctrlKey && !e.metaKey && shortcutKey(e) === 'm' && !isChatField(document.activeElement)) {
        e.preventDefault();
        toggle();
        return;
      }
      if (now.current.pushToTalk && e.code === 'Space' && !e.ctrlKey && !e.metaKey && !e.altKey) {
        // (a key that is held down comes again and again)
        if (!holdingRef.current && (e.repeat || spaceIsTaken(document.activeElement, clicked))) return;
        e.preventDefault();
        pushDown();
      }
    };
    const onKeyUp = (e: KeyboardEvent) => {
      if (e.code === 'Space' && holdingRef.current) {
        e.preventDefault();
        pushUp();
      }
    };
    const onBlur = () => {
      if (holdingRef.current) pushUp();
    };
    window.addEventListener('pointerdown', onPointerDown, true);
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    window.addEventListener('blur', onBlur);
    return () => {
      window.removeEventListener('pointerdown', onPointerDown, true);
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('blur', onBlur);
    };
  }, [active, toggle, pushDown, pushUp]);

  const answer = useCallback(
    (index: number | null) => {
      const { question } = voice.current;
      if (!question || (index !== null && (!question.options[index] || (question.confirm && index > 0)))) return false;
      if (index === null) {
        voice.current = { ...voice.current, question: null };
        show(null);
      } else carryOut(answerWith(voice.current, index));
      return true;
    },
    [carryOut, show],
  );

  const confirm = useCallback(
    (yes: boolean) => {
      const reaction = react(voice.current, ctrl.node.fen, [{ kind: 'command', command: yes ? 'yes' : 'no', score: 0 }], rules());
      if (reaction.act.do !== 'again') return carryOut(reaction);
      voice.current = reaction.state;
      show(null);
    },
    [ctrl, carryOut, rules, show],
  );

  const numbers = line?.kind === 'ask' && voice.current.question ? questionSquares(voice.current.question.fen, line.options) : undefined;
  const needsCalibration = Boolean(earsStatus?.ready && !earsStatus.learned);
  return {
    state,
    pushToTalk,
    line,
    numbers,
    needsCalibration,
    calibrating,
    openCalibration,
    closeCalibration,
    onCalibrated,
    download,
    closeDownload,
    downloaded,
    toggle,
    pushDown,
    pushUp,
    answer,
    confirm,
    levelRef,
  };
}

/** `wait`: why it cannot be opened yet. */
export function VoiceButton({ voice: { state, pushToTalk, line, toggle, pushDown, pushUp, levelRef, download, closeDownload, downloaded }, wait }: { voice: VoiceMoves; wait?: string }) {
  const title = pushToTalk
    ? state === 'ptt'
      ? L('Μίλα τώρα… άφησε για αποστολή', 'Speak now… release to send')
      : L('Πάτα και μίλα: κράτα πατημένο το κουμπί ή το Space (Alt+M κλείνει το μικρόφωνο)', 'Push-to-talk: hold this button or Space (Alt+M closes the mic)')
    : state === 'off'
      ? L('Κινήσεις με τη φωνή, στα αγγλικά (Alt+M). Ο ήχος μένει στον υπολογιστή σου', 'Spoken moves, in English (Alt+M). The sound stays on your computer')
      : state === 'asleep'
        ? L('Κοιμάμαι. Πες «wake up»', 'Asleep. Say "wake up"')
        : L('Σε ακούω. Κλείσιμο με Alt+M', 'Listening. Alt+M closes it');
  return (
    <>
      <button
        type="button"
        className={`icon-btn voice-mic ${state}${line?.kind === 'again' ? ' again' : ''}`}
        title={wait ?? title}
        aria-label={wait ?? title}
        aria-pressed={state !== 'off' && state !== 'standby'}
        disabled={wait !== undefined}
        onClick={pushToTalk ? undefined : toggle}
        onPointerDown={pushToTalk ? (e) => { e.preventDefault(); pushDown(); } : undefined}
        onPointerUp={pushToTalk ? () => pushUp() : undefined}
        onPointerLeave={pushToTalk ? () => pushUp() : undefined}
        onPointerCancel={pushToTalk ? () => pushUp() : undefined}
      >
        {state === 'asleep' ? <Moon size={16} /> : <Mic size={16} />}
        {(state === 'on' || state === 'ptt') && <span ref={levelRef} className="level" />}
      </button>
      {download && <VoiceDownload onClose={closeDownload} onReady={downloaded} />}
    </>
  );
}

/** Visible 15-second voice calibration button shown next to the microphone when no voice offsets are learned yet. */
export function VoiceCalibrateButton({ voice }: { voice: VoiceMoves }) {
  if (!voice.needsCalibration && !voice.calibrating) return null;
  return (
    <>
      {voice.needsCalibration && (
        <button
          type="button"
          className="btn btn-secondary btn-sm voice-cal-cta"
          onClick={voice.openCalibration}
          title={L('Σύντομη ρύθμιση 15″ για μεγαλύτερη ακρίβεια στα γράμματα a έως h', 'Quick 15s calibration for better accuracy on letters a to h')}
        >
          <SlidersHorizontal className="ic ic-sm" aria-hidden />
          {L('Ρύθμιση φωνής (15″)', 'Calibrate voice (15s)')}
        </button>
      )}
      {voice.calibrating && <VoiceCalibrationDialog onDone={voice.onCalibrated} onClose={voice.closeCalibration} />}
    </>
  );
}

/** What stands in the place of "White to move" for a while, always in one line. `message`: what the board says itself. */
export function VoiceLine({ voice, sanOf, message }: { voice: VoiceMoves; sanOf: (san: string) => string; message?: string }) {
  const { line, answer, confirm, numbers } = voice;
  if (!line) return null;
  if (line.kind === 'confirm') {
    return (
      <span className="voice-line confirm" role="status" title={L('Πες yes ή no στα αγγλικά, ή πάτα το', 'Say yes or no, or click it')}>
        <b>{Lv('{move};', '{move}?', { move: sanOf(line.san) })}</b>
        <span className="rest">{L('Πες', 'Say')}</span>
        <button onClick={() => confirm(true)}>yes</button>
        <button onClick={() => confirm(false)}>no</button>
      </span>
    );
  }
  if (line.kind === 'ask') {
    return (
      <span className={`voice-line ask${numbers ? ' marked' : ''}`} role="status">
        {line.options.map((o, i) => (
          <button key={o.uci} onClick={() => answer(i)}>
            <i>{i + 1}</i>
            {/* a promotion has no numbers on the board: the piece tells them apart */}
            <span>{numbers ? sanOf(o.san) : sanOf(o.san).replace(/^.*=|[+#]$/g, '')}</span>
          </button>
        ))}
      </span>
    );
  }
  if (line.kind === 'text' || line.kind === 'again') {
    return (
      <span className={`voice-line ${line.kind}`} role="status" title={line.text}>
        <span className="rest">{line.text}</span>
      </span>
    );
  }
  const next = line.next && sanOf(line.next);
  return (
    <span className="voice-line" role="status" title={message}>
      <b>{sanOf(line.san)}</b>
      {next ? (
        <span className="rest">
          · <span className="wide">{Lv('πες no για {move}', 'say no for {move}', { move: next })}</span>
          <span className="narrow">no: {next}</span>
        </span>
      ) : (
        message && <span className="rest">· {message}</span>
      )}
    </span>
  );
}
