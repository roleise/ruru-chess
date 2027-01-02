/**
 * Hears spoken moves on this computer: keeps moveEars-worker.ts running while the microphone is open, reads its scores
 * with spokenMove.ts, and stores the eight numbers learned about the user's voice. The sound itself is never written
 * anywhere and never leaves the computer; there is no other recognizer to fall back to.
 */
import { fork, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { HINT, NO_LETTERS, isVoiceLetters, learnLetters, readScores, sayable, sentencesOf, type Heard, type Situation, type VoiceLetters } from '../../core/assistant/spokenMove.ts';
import type { MoveEarsStatus } from '../../core/assistant/types.ts';
import type { Lesson } from '../../core/assistant/voiceBoard.ts';
import { WHISPER_SAMPLE_RATE } from '../../core/assistant/wav.ts';
import { findPpocr } from '../books/ppocr.ts';
import { HttpError } from '../library.ts';
import { VOICE_MODEL, modelDir, modelInstalled } from './voiceModel.ts';

/** closes when nobody spoke for so long; it opens again in under a second */
const IDLE_MS = 10 * 60_000;
/** the user went on talking: the next request is near, so the engine does not start in between */
const LINGER_MS = 700;
const MAX_SECONDS = 12;

interface Reply {
  id: number;
  ok: boolean;
  error?: string;
  scores?: number[];
  ms?: [number, number];
}

/** half of the threads, so that the rest of the app stays quick; more than 4 do not help */
const threads = () => Math.max(1, Math.min(4, Math.floor(os.availableParallelism() / 2)));

/** Samples of a 16 kHz mono WAV made by encodePcm16kWav. */
export function wavSamples(wav: Buffer): Float32Array {
  const samples = (wav.length - 44) >> 1;
  if (samples < 1 || samples > MAX_SECONDS * WHISPER_SAMPLE_RATE || wav.toString('latin1', 0, 4) !== 'RIFF') throw new HttpError(400, 'Μη έγκυρος ήχος');
  return Float32Array.from({ length: samples }, (_, i) => wav.readInt16LE(44 + i * 2) / 32768);
}

export class MoveEars {
  private worker: ChildProcess | null = null;
  private ready: Promise<unknown> | null = null;
  private waiting = new Map<number, { resolve: (r: Reply) => void; reject: (e: Error) => void }>();
  private nextId = 1;
  private idle: NodeJS.Timeout | undefined;
  private readonly lettersFile: string;
  private readonly quietEngines: () => () => void;

  /** `quietEngines` pauses the live analysis and returns what starts it again. */
  constructor(lettersFile: string, quietEngines: () => () => void) {
    this.lettersFile = lettersFile;
    this.quietEngines = quietEngines;
  }

  status(): MoveEarsStatus {
    const model = modelInstalled();
    const runtime = Boolean(findPpocr()?.runtime);
    return { ready: model && runtime, missingModelBytes: model ? 0 : VOICE_MODEL.bytes, missingRuntime: !runtime, learned: this.letters().some((v) => v !== 0) };
  }

  /** Starts the model, so that the first move does not wait for it. */
  async open(): Promise<void> {
    if (!this.ready) {
      const runtime = findPpocr()?.runtime;
      if (!runtime || !this.status().ready) throw new HttpError(409, 'Λείπει το μοντέλο φωνής');
      const p = fork(fileURLToPath(new URL('./moveEars-worker.ts', import.meta.url)), [], {
        serialization: 'advanced',
        execArgv: [],
        stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
        windowsHide: true,
      });
      this.worker = p;
      p.on('message', (r: Reply) => {
        const w = this.waiting.get(r.id);
        this.waiting.delete(r.id);
        if (r.ok) w?.resolve(r);
        else w?.reject(new Error(r.error));
      });
      const gone = () => {
        if (this.worker === p) this.close();
      };
      p.on('error', gone);
      p.on('exit', gone);
      this.ready = this.ask({ init: { runtime, dir: modelDir(), threads: threads() } }).catch((e: unknown) => {
        if (this.worker === p) this.close();
        throw e;
      });
    }
    this.stayOpen();
    await this.ready;
  }

  /** What was said in this situation. An aborted request stops the model too. */
  async hear(sound: Float32Array, situation: Situation, signal: AbortSignal): Promise<Heard> {
    // asleep, it hears everything in the room: not worth stopping the engine
    const goOn = situation.asleep ? () => {} : this.quietEngines();
    try {
      await this.open();
      const things = sayable(situation);
      const sentences = sentencesOf(things);
      const { scores } = await this.ask({ score: { pcm: sound, hint: HINT, sentences } }, signal);
      return readScores(things, sentences, scores!, this.letters());
    } finally {
      if (signal.aborted) setTimeout(goOn, LINGER_MS);
      else goOn();
    }
  }

  private letters(): VoiceLetters {
    try {
      const v: unknown = JSON.parse(fs.readFileSync(this.lettersFile, 'utf8'));
      return isVoiceLetters(v) ? v : NO_LETTERS;
    } catch {
      return NO_LETTERS;
    }
  }

  learn({ heard, uci }: Lesson): void {
    const letters = learnLetters(this.letters(), heard, uci);
    fs.mkdirSync(path.dirname(this.lettersFile), { recursive: true });
    fs.writeFileSync(this.lettersFile, JSON.stringify(letters));
  }

  forget(): void {
    fs.rmSync(this.lettersFile, { force: true });
  }

  close(): void {
    clearTimeout(this.idle);
    const p = this.worker;
    this.worker = null;
    this.ready = null;
    p?.kill('SIGKILL');
    for (const w of this.waiting.values()) w.reject(new Error('Το μοντέλο φωνής έκλεισε'));
    this.waiting.clear();
  }

  private stayOpen(): void {
    clearTimeout(this.idle);
    this.idle = setTimeout(() => this.close(), IDLE_MS);
    this.idle.unref();
  }

  private ask(message: Record<string, unknown>, signal?: AbortSignal): Promise<Reply> {
    const p = this.worker;
    return new Promise((resolve, reject) => {
      if (!p || signal?.aborted) return reject(new Error('aborted'));
      const id = this.nextId++;
      this.waiting.set(id, { resolve, reject });
      signal?.addEventListener('abort', () => {
        if (!this.waiting.delete(id)) return;
        if (p.connected) p.send({ id, cancel: true });
        reject(new Error('aborted'));
      }, { once: true });
      p.send({ id, ...message }, (err) => {
        if (err && this.waiting.delete(id)) reject(err);
      });
    });
  }
}
