/**
 * When a spoken phrase begins and when it is over, for short chess moves.
 *
 * The voice level is read every 10 ms. After 0.2 s of quiet the phrase is already sent to be recognised, but nothing is
 * played before 0.6 s of quiet. If the user goes on before that, the request is dropped and the whole phrase, with the
 * new part, is judged again. Half a phrase ("knight ...") may wait up to 1.5 s for its end.
 *
 * The clock is the sound itself, so the same code runs on the microphone and on recorded clips.
 */

const STEP = 10;
const LEVEL = 0.012;
const ONSET = 60;
const MIN_VOICE = 100;
/** quiet, in ms: send, play, stop waiting for the rest of half a phrase */
const SEND_AFTER = 200;
const PLAY_AFTER = 600;
const GIVE_UP_AFTER = 1500;
/** sound kept before the first and after the last voice */
const EDGE = 200;
/** push-to-talk: people let go of the key while the last sound is still in the air */
const TAIL = 150;
/** nobody needs 10 s for a move: longer talk is ignored */
export const MAX_PHRASE_MS = 9_600;

export interface PhraseEvents<R> {
  /** Recognise this sound. `signal` stops it when the user goes on talking. */
  recognize: (sound: Float32Array, signal: AbortSignal) => Promise<R>;
  /** Only half a phrase: wait a little for the rest. */
  unfinished: (result: R) => boolean;
  /** The phrase is over and this is what it was. */
  done: (result: R) => void;
  failed: (error: unknown) => void;
}

export class PhraseListener<R> {
  /** voice level right now, for the microphone button */
  level = 0;
  private readonly rate: number;
  private readonly events: PhraseEvents<R>;
  private readonly step: number;
  /** the last seconds of sound, written in a circle */
  private readonly ring: Float32Array;
  private written = 0;
  private sum = 0;
  private now = 0;
  private noise = 0.012;
  private speaking = false;
  /** too long for a move: ignored until it ends */
  private talk = false;
  private voiced = 0;
  private from = 0;
  private last = 0;
  /** the quietest moment of this phrase, for a room that is simply loud */
  private quietest = 1;
  /** until then a new phrase does not begin: the computer itself makes a sound */
  private deafUntil = 0;
  /** microphone muted while the app speaks an opponent move */
  private muted = false;
  /** push-to-talk: the phrase is what is said while the key is down (`to`: Infinity until it is let go) */
  private ptt = false;
  private held: { from: number; to: number } | null = null;
  private request: { abort: AbortController; result?: { value: R } } | null = null;

  constructor(rate: number, events: PhraseEvents<R>) {
    this.rate = rate;
    this.events = events;
    this.step = Math.round((rate * STEP) / 1000);
    this.ring = new Float32Array(Math.ceil((rate * (MAX_PHRASE_MS + GIVE_UP_AFTER + 1000)) / 1000));
  }

  /** ms since the last voice (or since the start) */
  get silentMs(): number {
    return this.now - this.last;
  }

  push(block: Float32Array): void {
    if (this.muted) {
      this.level = 0;
      return;
    }
    for (const v of block) {
      this.ring[this.written % this.ring.length] = v;
      this.written++;
      this.sum += v * v;
      if (this.written % this.step === 0) {
        const level = Math.sqrt(this.sum / this.step);
        this.sum = 0;
        this.tick(level);
      }
    }
  }

  /** Mutes listening while the app speaks aloud; unmuting adds a short tail ignore for speaker echo. */
  setMuted(muted: boolean, tailMs = 350): void {
    this.muted = muted;
    if (muted) {
      this.reset();
      this.level = 0;
    } else if (tailMs > 0) {
      this.ignore(tailMs);
    }
  }

  /** Switches between continuous voice detection and manual push-to-talk. */
  setPushToTalk(on: boolean): void {
    if (this.ptt === on) return;
    this.ptt = on;
    this.reset();
  }

  /** The key is down. */
  startPush(): void {
    if (!this.ptt || this.muted) return;
    this.request?.abort.abort();
    this.request = null;
    // (down again at once: the same phrase goes on)
    this.held = { from: this.held?.from ?? this.now - EDGE, to: Infinity };
  }

  /** The key is up: what was said is recognised at once. */
  stopPush(): void {
    if (this.held?.to !== Infinity) return;
    if (this.now - this.held.from < EDGE + MIN_VOICE) this.held = null;
    else this.held.to = this.now + TAIL;
  }

  /** The computer plays a sound (a move on the board): that alone is not a phrase. Speech that goes on after it is. */
  ignore(ms: number): void {
    this.deafUntil = Math.max(this.deafUntil, this.now + ms);
  }

  /** Forget the phrase: the position changed, or the microphone closes. */
  reset(): void {
    this.request?.abort.abort();
    this.request = null;
    this.speaking = false;
    this.talk = false;
    this.voiced = 0;
    this.quietest = 1;
    this.held = null;
  }

  private tick(level: number): void {
    this.now += STEP;
    this.level = level;
    if (this.ptt) {
      if (!this.held) return;
      this.last = this.now;
      const { from, to } = this.held;
      if (this.now < to) return;
      this.held = null;
      this.send(Math.max(from, to - MAX_PHRASE_MS), to, true);
      return;
    }
    if (level >= Math.max(LEVEL, Math.min(0.07, this.noise * 2.4))) {
      this.voiced += STEP;
      this.last = this.now;
      if (!this.speaking && this.voiced >= ONSET && this.now > this.deafUntil) {
        this.speaking = true;
        this.from = this.now - this.voiced;
      }
      // the user goes on: what was sent is only a part
      this.request?.abort.abort();
      this.request = null;
    } else if (!this.speaking) {
      this.noise = this.noise * 0.94 + Math.min(level, 0.025) * 0.06;
      this.voiced = Math.max(0, this.voiced - STEP * 1.5);
    }
    if (!this.speaking) return;

    this.quietest = Math.min(this.quietest, level);
    if (!this.talk && this.last - this.from > MAX_PHRASE_MS) {
      this.talk = true;
      this.noise = Math.max(this.noise, Math.min(0.03, this.quietest));
    }
    const quiet = this.now - this.last;
    if (quiet >= SEND_AFTER && !this.request && !this.talk && this.voiced >= MIN_VOICE) this.send(this.from - EDGE, this.last + EDGE);
    if (quiet < PLAY_AFTER) return;
    if (!this.request) {
      this.reset();
      return;
    }
    const { result } = this.request;
    if (!result || (quiet < GIVE_UP_AFTER && this.events.unfinished(result.value))) return;
    this.request = null;
    this.reset();
    this.events.done(result.value);
  }

  /** `over`: nothing more is coming, the answer is played as soon as it is there. */
  private send(from: number, to: number, over = false): void {
    const at = (ms: number) => Math.round((ms * this.rate) / 1000);
    const start = Math.max(0, at(from));
    const sound = new Float32Array(Math.min(this.written, at(to)) - start);
    for (let i = 0; i < sound.length; i++) sound[i] = this.ring[(start + i) % this.ring.length];
    const request: NonNullable<typeof this.request> = { abort: new AbortController() };
    this.request = request;
    this.events.recognize(sound, request.abort.signal).then(
      (value) => {
        request.result = { value };
        if (!over || this.request !== request) return;
        this.request = null;
        this.events.done(value);
      },
      (error: unknown) => {
        if (this.request !== request) return;
        this.request = null;
        this.reset();
        this.events.failed(error);
      },
    );
  }
}
