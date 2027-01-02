/**
 * The voice of the app: it says the moves of the opponent and asks about the moves the user speaks, always in English. It has
 * its own recorded phrases (src/data/voice, made with scripts/make-voice.py) and needs none of the system, whose only voice on
 * a Greek Windows is Greek. The microphone of the spoken moves is muted while it speaks.
 */
import { askClips, moveClips, type VoicePrompt } from '../core/assistant/speechMove.ts';
import { audioContext } from './sounds.ts';

/** The phrases for something to say, given those that exist. */
type Say = (has: (clip: string) => boolean) => string[];

interface Voice {
  /** all the phrases, one Ogg file after the other */
  data: ArrayBuffer;
  /** the first byte and the length of each */
  clips: Record<string, [number, number]>;
}

/** The silence after a phrase (seconds). */
function pause(clip: string, next = ''): number {
  if (/[-x]$/.test(clip)) return 0; // "queen 4 to" and "e1"
  if (/^[+#]$/.test(next)) return 0.04; // "check" is the end of the move
  return /^(two|three|which|yes-no)$/.test(next) ? 0.25 : 0.1;
}

let voice: Promise<Voice | null> | null = null;
/** counts what was said, so that something still loading knows that it is late */
let turn = 0;
let speaking = false;
let waiting: Say | null = null;
let playing: AudioBufferSourceNode[] = [];
let ends: ReturnType<typeof setTimeout> | undefined;
let observer: ((speaking: boolean) => void) | null = null;

function load(): Promise<Voice | null> {
  voice ??= Promise.all([
    fetch('/api/voice/moves.json').then((r) => r.json() as Promise<Pick<Voice, 'clips'>>),
    fetch('/api/voice/moves.ogg').then((r) => r.arrayBuffer()),
  ])
    .then(([{ clips }, data]) => ({ clips, data }))
    .catch(() => {
      voice = null;
      return null;
    });
  return voice;
}

/** One phrase, without the silence at its ends. */
async function decode(a: AudioContext, { data, clips }: Voice, clip: string) {
  const [at, bytes] = clips[clip];
  const buffer = await a.decodeAudioData(data.slice(at, at + bytes));
  const x = buffer.getChannelData(0);
  let from = 0;
  let to = x.length;
  while (from < to && Math.abs(x[from]) < 0.002) from++;
  while (to > from && Math.abs(x[to - 1]) < 0.002) to--;
  return { buffer, from: from / buffer.sampleRate, length: (to - from) / buffer.sampleRate };
}

function setSpeaking(on: boolean): void {
  if (speaking === on) return;
  speaking = on;
  observer?.(on);
}

function silence(): void {
  clearTimeout(ends);
  for (const s of playing) s.stop();
  playing = [];
}

async function start(say: Say): Promise<void> {
  const mine = ++turn;
  silence();
  setSpeaking(true);
  let seconds = 0;
  try {
    const a = audioContext();
    const v = a && (await load());
    if (a && v) {
      const names = say((clip) => clip in v.clips);
      const phrases = await Promise.all(names.map((clip) => decode(a, v, clip)));
      if (mine !== turn) return;
      phrases.forEach(({ buffer, from, length }, i) => {
        const s = a.createBufferSource();
        s.buffer = buffer;
        s.connect(a.destination);
        s.start(a.currentTime + seconds, from, length);
        playing.push(s);
        seconds += length + pause(names[i], names[i + 1]);
      });
    }
  } catch {
    // no sound: the game goes on without it
  }
  if (mine !== turn) return;
  ends = setTimeout(() => {
    const next = waiting;
    waiting = null;
    if (next) void start(next);
    else setSpeaking(false);
  }, seconds * 1000);
}

function speak(say: Say, queue = false): void {
  if (queue && speaking) waiting = say;
  else {
    waiting = null;
    void start(say);
  }
}

/** Stops talking, and unmutes the microphone. */
export function cancelSpeech(): void {
  turn++;
  waiting = null;
  silence();
  setSpeaking(false);
}

/** Called in a click or a key press: browsers allow sound only after one. */
export function unlockSpeech(): void {
  if (audioContext()) void load();
}

/** The microphone of the spoken moves, muted while the voice speaks. */
export function tellSpeech(cb: ((speaking: boolean) => void) | null): void {
  observer = cb;
  if (speaking) cb?.(true);
}

/** Says a move, "knight takes f3, check". `queue`: after what is being said now. */
export const speakMove = (san: string, options?: { queue?: boolean }): void => speak((has) => moveClips(san, has), options?.queue);

export const speakPrompt = (prompt: VoicePrompt): void => speak(() => [prompt]);

/** Asks which of 1 to 3 moves was meant. */
export const speakAskOptions = (sans: readonly string[]): void => speak((has) => askClips(sans, has));
