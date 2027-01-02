/**
 * Which of the recorded phrases (src/data/voice/moves.json, scripts/make-voice.py) say a chess move or ask about one, plus the
 * 8 calibration moves (one per file a to h from the starting position).
 */
import { START_FEN } from '../chess.ts';

/** What the voice says besides moves. */
export type VoicePrompt = 'no-moves' | 'not-now' | 'back' | 'back-again' | 'cancelled' | 'again';

/**
 * The phrases that say a move: "Nbxd7+" is "knight b takes d7" and "check". `has`: does this phrase exist? A move is one
 * phrase, said in one breath. Only what hardly ever happens (three knights, two queens on one file) is put together.
 */
export function moveClips(san: string, has: (clip: string) => boolean): string[] {
  const raw = san.trim().replace(/[!?]+$/, '');
  const move = raw.replace(/[+#]+$/, '').replace(/^0-0(-0)?$/, (castles) => castles.replaceAll('0', 'O'));
  const check = raw.endsWith('#') ? ['#'] : raw.endsWith('+') ? ['+'] : [];
  if (has(move)) return [move, ...check];
  const m = /^([QRBN])([a-h]?[1-8]?)(x?)([a-h][1-8])$/.exec(move);
  if (!m) return [];
  const [, piece, from, takes, to] = m;
  const first = `${piece}${from}${takes || '-'}`;
  return [...(has(first) ? [first] : [`${piece}-`, from, takes || '-']), to, ...check];
}

/** Asks about 1 to 3 moves: "d3. Yes, or no?" or "One, bishop b4. Two, bishop d4. Which one?" */
export function askClips(sans: readonly string[], has: (clip: string) => boolean): string[] {
  const moves = sans.slice(0, 3).map((san) => moveClips(san, has)).filter((clips) => clips.length > 0);
  if (moves.length < 2) return moves.flatMap((clips) => [...clips, 'yes-no']);
  return [...moves.flatMap((clips, i) => [['one', 'two', 'three'][i], ...clips]), 'which'];
}

export interface CalibrationStep {
  file: string;
  san: string;
  uci: string;
  fen: string;
  /** NATO phonetic hint for clarity */
  nato: string;
}

const NATO_NAMES: Record<string, string> = {
  a: 'alpha',
  b: 'bravo',
  c: 'charlie',
  d: 'delta',
  e: 'echo',
  f: 'foxtrot',
  g: 'golf',
  h: 'hotel',
};

/** 8 legal pawn moves from the starting position, one per file a..h (~15s total). */
export const CALIBRATION_STEPS: readonly CalibrationStep[] = [...'abcdefgh'].map((file) => ({
  file,
  san: `${file}4`,
  uci: `${file}2${file}4`,
  fen: START_FEN,
  nato: `${NATO_NAMES[file]} 4`,
}));
