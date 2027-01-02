/**
 * What the board does with what was heard: play, take back, ask, sleep. Pure: the board window carries out the result.
 *
 * On a free board it never asks. It plays the best answer, and "no" takes it back and plays the next one. Where a wrong
 * move costs something (mistakes practice, training, a game against the engine) it asks when two answers are close (with
 * a slightly wider margin in Blindfold mode so borderline b/d/e/p files ask aloud instead of silently playing wrong).
 * A move that was not clear enough to play is asked about anywhere: "d3?", yes or no, or simply the move once more.
 * When it does not know at all, it asks to hear it again.
 */
import { Position, moveFrom, moveTo } from '../chess.ts';
import { LIMIT, type Scored, type SpokenCommand, type SpokenOption } from './spokenMove.ts';

/** Closer than this, where a wrong move costs something, it asks. */
const ASK_UNDER = 1.5;
/** Wider certainty margin in Blindfold mode so borderline files (b/d/e/p) ask aloud instead of playing wrong. */
const ASK_UNDER_STRICT = 2.4;
/** After so many wrong answers to one phrase it is better to hear it again: the right one was never lower. */
const TRIES = 3;
/** A move refused with "no" must be this much clearer to be played again in the same position. */
const REFUSED = 4;

type ScoredMove = Scored & SpokenOption;
interface SaidMove {
  before: string;
  /** the position it led to; "no" works only while the board still shows it */
  after: string;
  uci: string;
  /** what "no" plays next, best first */
  rest: SpokenOption[];
  /** how it was heard, to learn from it once the move stays */
  heard: Scored[];
  /** already taught to learnLetters immediately on correction */
  learned?: boolean;
}
interface RejectedMove {
  fen: string;
  heard: Scored[];
  ucis: string[];
}
export interface VoiceBoardState {
  asleep: boolean;
  last: SaidMove | null;
  /** `confirm`: only the first option is asked, yes or no; the others are what "no" asks next */
  question: { fen: string; options: SpokenOption[]; heard: Scored[]; confirm?: boolean } | null;
  /** the moves that "no" took back in this position */
  refused: { fen: string; ucis: string[] } | null;
  /** original misheard phrase after undo / takeBack so the immediately re-spoken move teaches learnLetters */
  rejected?: RejectedMove | null;
}
export const newVoiceBoard = (): VoiceBoardState => ({ asleep: false, last: null, question: null, refused: null, rejected: null });

export type VoiceAct =
  /** `takeBack`: first take back the last move, which was said too. `next`: what "no" would play */
  | { do: 'play'; move: SpokenOption; takeBack: boolean; next: SpokenOption | null }
  | { do: 'takeBack' }
  | { do: 'ask'; options: SpokenOption[] }
  /** "d3?", yes or no */
  | { do: 'confirm'; move: SpokenOption }
  /** the answer to a list that the board itself has open */
  | { do: 'pick'; index: number }
  | { do: 'command'; command: Exclude<SpokenCommand, 'no' | 'yes'> }
  /** not understood */
  | { do: 'again' }
  | { do: 'nothing' };

const option = ({ uci, san }: SpokenOption): SpokenOption => ({ uci, san });
const isMove = (t: Scored): t is ScoredMove => t.kind === 'move' || t.kind === 'fix';
const asMoves = (said: readonly Scored[]): Array<Scored & SpokenOption> => said.filter(isMove).map((t) => ({ kind: 'move', ...option(t), score: t.score }));

/** What one phrase may play, best first. */
const tries = (moves: readonly ScoredMove[]): SpokenOption[] => moves.filter((t) => t.score >= LIMIT).slice(0, TRIES).map(option);

/** How a move was heard, and which one it really was: for learnLetters. */
export interface Lesson {
  heard: Scored[];
  uci: string;
}
export interface Reaction {
  act: VoiceAct;
  state: VoiceBoardState;
  learn?: Lesson;
}
export interface Rules {
  /** a wrong move costs something here */
  careful: boolean;
  /** wider disambiguation margin (Blindfold mode) so borderline b/d/e/p files ask aloud */
  strict?: boolean;
  /** "stop listening" only sleeps, because the microphone could not be opened again without hands */
  handsFree: boolean;
  /** the last change of the game was the said move */
  canTakeBack: boolean;
}

/**
 * What to do with what was heard, the state after it, and what it teaches about this voice. `maybe`: the moves it may
 * have been when nothing was clear.
 */
export function react(s: VoiceBoardState, fen: string, heardNow: readonly Scored[], { careful, strict = false, handsFree, canTakeBack }: Rules, maybe: readonly Scored[] = []): Reaction {
  const refusedAt = (at: string) => (s.refused?.fen === at ? s.refused.ucis : []);
  const old = refusedAt(fen);
  const asked = s.question?.confirm && s.question.fen === fen ? s.question : null;
  const confirm = (state: VoiceBoardState, options: SpokenOption[], heard: Scored[]): Reaction =>
    options.length ? { act: { do: 'confirm', move: options[0] }, state: { ...state, question: { fen, options, heard, confirm: true } } } : { act: { do: 'again' }, state: { ...state, question: null } };
  const said = old.length ? heardNow.map((t) => (t.kind === 'move' && old.includes(t.uci) ? { ...t, score: t.score - REFUSED } : t)).sort((a, b) => b.score - a.score) : heardNow;
  const best = said[0];
  const ignore: Reaction = { act: { do: 'nothing' }, state: s };
  if (s.asleep && !(best?.kind === 'command' && best.command === 'wake')) return ignore;
  if (!best || best.score < LIMIT) {
    const options = maybe.filter(isMove).map(option).filter((o) => !old.includes(o.uci)).slice(0, TRIES);
    // the same move once more is a yes
    if (asked && options[0]?.uci === asked.options[0].uci) return answer(s, 0);
    return options.length ? confirm(s, options, asMoves(maybe)) : { act: { do: 'again' }, state: s };
  }
  if (asked && best.kind === 'command' && best.command === 'no') {
    const [move, ...rest] = asked.options;
    return confirm({ ...s, refused: { fen, ucis: [...old, move.uci] } }, rest, asked.heard);
  }
  if (best.kind === 'command' && best.command !== 'no') {
    // otherwise the move stays anyway
    if (best.command === 'yes') return asked ? answer(s, 0) : ignore;
    const command = best.command === 'stop' && handsFree ? 'sleep' : best.command;
    const act: VoiceAct = { do: 'command', command };
    if (command === 'wake') return s.asleep ? { act, state: { ...s, asleep: false } } : ignore;
    if (command === 'sleep') return { act, state: { ...s, asleep: true, question: null } };
    if (command === 'cancel') return { act, state: { ...s, question: null } };
    if (command === 'repeat') return { act, state: s };
    if (command === 'undo') {
      const rejected: RejectedMove | null = s.last
        ? {
            fen: s.last.before,
            heard: s.last.heard,
            ucis: [...(s.rejected?.fen === s.last.before ? s.rejected.ucis : []), s.last.uci],
          }
        : (s.rejected ?? null);
      return { act, state: { ...s, last: null, rejected } };
    }
    // a move taken back is not a move to learn from, and what was refused there before may be meant this time
    return { act, state: command === 'back' ? { ...s, last: null, refused: null } : s };
  }
  if (best.kind === 'answer') {
    const q = s.question;
    if (!q) return { act: { do: 'pick', index: best.index }, state: s };
    const move = q.options[best.index];
    if (!move) return ignore;
    return { act: { do: 'play', move, takeBack: false, next: null }, state: { ...s, question: null, rejected: null }, learn: { heard: q.heard, uci: move.uci } };
  }

  if (best.kind === 'fix' || best.kind === 'command') {
    const last = canTakeBack && s.last?.after === fen ? s.last : null;
    if (!last) return ignore;
    // "no": the next one of the same phrase. "no, golf five": what was said now, but not the move just refused
    const refused = { fen: last.before, ucis: [...refusedAt(last.before), last.uci] };
    const now = asMoves(said).filter((t) => !refused.ucis.includes(t.uci));
    const [move, ...rest] = best.kind === 'fix' ? tries(now) : last.rest;
    if (!move) {
      const rejected: RejectedMove = { fen: last.before, heard: last.heard, ucis: refused.ucis };
      return { act: { do: 'takeBack' }, state: { ...s, last: null, refused, rejected } };
    }
    // the first phrase says more about the voice, if the right move was in it
    const heard = best.kind === 'fix' && !last.heard.some((t) => isMove(t) && t.uci === move.uci) ? now : last.heard;
    return {
      act: { do: 'play', move, takeBack: true, next: rest[0] ?? null },
      state: { ...s, refused, rejected: null, last: { before: last.before, after: '', uci: move.uci, rest, heard, learned: true } },
      learn: { heard, uci: move.uci },
    };
  }

  if (best.kind !== 'move') return ignore;
  // Learn immediately if the user just undid/took back a misheard move here and re-spoke the intended one
  const correctedLearn =
    s.rejected &&
    s.rejected.fen === fen &&
    !s.rejected.ucis.includes(best.uci) &&
    s.rejected.heard.some((t) => isMove(t) && t.uci === best.uci)
      ? { heard: s.rejected.heard, uci: best.uci }
      : undefined;
  // Otherwise, the move before this one was not taken back: that is how the user says it
  const learn = correctedLearn ?? (s.last?.after && !s.last.learned ? { heard: s.last.heard, uci: s.last.uci } : undefined);
  const moves = said.filter((t): t is ScoredMove => t.kind === 'move');
  const heard = asMoves(heardNow.filter((t) => t.kind === 'move'));
  const refused = old.length ? s.refused : null;
  const margin = strict ? ASK_UNDER_STRICT : ASK_UNDER;
  const close = moves.filter((t) => best.score - t.score < margin);
  if (careful && close.length > 1) {
    const options = close.slice(0, 3).map(option);
    return { act: { do: 'ask', options }, state: { ...s, last: null, refused, rejected: null, question: { fen, options, heard } }, learn };
  }
  const [move, ...rest] = tries(moves);
  return {
    act: { do: 'play', move, takeBack: false, next: rest[0] ?? null },
    state: { ...s, question: null, refused, rejected: null, last: { before: fen, after: '', uci: best.uci, rest, heard } },
    learn,
  };
}

/** The open question is answered with a key or the mouse. */
export function answer(s: VoiceBoardState, index: number): Reaction {
  return s.question?.options[index] ? react(s, s.question.fen, [{ kind: 'answer', index, score: 0 }], { careful: true, handsFree: false, canTakeBack: false }) : { act: { do: 'nothing' }, state: s };
}

/** After the board carried it out: where the said move led, or null if the board did not accept it. */
export const played = (s: VoiceBoardState, after: string | null): VoiceBoardState => (s.last?.after === '' ? { ...s, last: after ? { ...s.last, after } : null } : s);

/** The board shows another position. `line`: all positions up to it. A question closes, and a move that is gone is not one to learn from. */
export function moved(s: VoiceBoardState, line: readonly string[]): VoiceBoardState {
  const tip = line[line.length - 1];
  const question = s.question && s.question.fen === tip ? s.question : null;
  const last = s.last && (s.last.after === '' || line.includes(s.last.after)) ? s.last : null;
  const rejected = s.rejected && (s.rejected.fen === tip || line.includes(s.rejected.fen)) ? s.rejected : null;
  return question === s.question && last === s.last && rejected === s.rejected ? s : { ...s, question, last, rejected };
}

/** Numbers go on the target squares, or on the moving pieces when two of them go to the same square. */
export function questionSquares(fen: string, options: readonly SpokenOption[]): number[] | undefined {
  const pos = Position.fromFen(fen);
  const moves = options.map((o) => pos.parseUci(o.uci));
  for (const square of [moveTo, moveFrom]) {
    const at = moves.map(square);
    if (new Set(at).size === at.length) return at;
  }
  // a promotion: the same square twice, so only the line under the board
  return undefined;
}
