/** Tests: which recorded phrases say a move, the voice that plays them, and PhraseListener push-to-talk + auto-mute. */
import fs from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PhraseListener } from '../../src/core/assistant/phraseListener.ts';
import { CALIBRATION_STEPS, askClips, moveClips } from '../../src/core/assistant/speechMove.ts';
import { Position } from '../../src/core/chess.ts';

const recorded = JSON.parse(fs.readFileSync('src/data/voice/moves.json', 'utf8')) as { clips: Record<string, [number, number]> };
const has = (clip: string) => clip in recorded.clips;

describe('the phrases of a move', () => {
  it('says moves, captures, castling, disambiguation and promotions', () => {
    expect(moveClips('Nf3', has)).toEqual(['Nf3']);
    expect(moveClips('e4', has)).toEqual(['e4']);
    expect(moveClips('Bxc6+', has)).toEqual(['Bxc6', '+']);
    expect(moveClips('exd5!?', has)).toEqual(['exd5']);
    expect(moveClips('Rae1', has)).toEqual(['Rae1']);
    expect(moveClips('Nbd7+', has)).toEqual(['Nbd7', '+']);
    expect(moveClips('N1xd2', has)).toEqual(['N1xd2']);
    expect(moveClips('Q4e1', has)).toEqual(['Q4-', 'e1']);
    expect(moveClips('Qa4xc6', has)).toEqual(['Q-', 'a4', 'x', 'c6']);
    expect(moveClips('Qh4e1#', has)).toEqual(['Q-', 'h4', '-', 'e1', '#']);
    expect(moveClips('O-O', has)).toEqual(['O-O']);
    expect(moveClips('0-0-0+', has)).toEqual(['O-O-O', '+']);
    expect(moveClips('exd8=Q#', has)).toEqual(['exd8=Q', '#']);
    expect(moveClips('what', has)).toEqual([]);
  });

  it('asks about 1 to 3 moves', () => {
    expect(askClips(['d3'], has)).toEqual(['d3', 'yes-no']);
    expect(askClips(['Bb4', 'Bd4'], has)).toEqual(['one', 'Bb4', 'two', 'Bd4', 'which']);
    expect(askClips(['b4', 'd4', 'g4+'], has)).toEqual(['one', 'b4', 'two', 'd4', 'three', 'g4', '+', 'which']);
    expect(askClips([], has)).toEqual([]);
  });

  it('every move of a game is recorded, and every phrase is in the file', () => {
    const pos = Position.fromFen('r3k2r/pPp1qppp/2n2n2/3pp3/1b2P1b1/2NP1N2/PPPBQpPP/R3K2R w KQkq - 0 1');
    for (const uci of ['e2e3', 'e7e6']) {
      for (const move of pos.legalMoves()) {
        const clips = moveClips(pos.san(move), has);
        expect(clips.length, pos.san(move)).toBeGreaterThan(0);
        expect(clips.filter((c) => !has(c)), pos.san(move)).toEqual([]);
      }
      pos.makeMove(pos.parseUci(uci));
    }
    for (const prompt of ['no-moves', 'not-now', 'back', 'back-again', 'cancelled', 'again']) expect(has(prompt), prompt).toBe(true);
    const size = fs.statSync('src/data/voice/moves.ogg').size;
    expect(Object.values(recorded.clips).reduce((end, [at, bytes]) => (at === end && bytes > 0 ? end + bytes : -1), 0)).toBe(size);
  });

  it('calibration steps are 8 legal moves covering files a to h', () => {
    expect(CALIBRATION_STEPS).toHaveLength(8);
    expect(CALIBRATION_STEPS.map((s) => s.file)).toEqual(['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h']);
    for (const step of CALIBRATION_STEPS) {
      const pos = Position.fromFen(step.fen);
      expect(pos.parseUci(step.uci)).not.toBe(0);
    }
  });
});

describe('PhraseListener push-to-talk and mute', () => {
  const tone = (len: number, amp = 0.2) => Float32Array.from({ length: len }, (_, i) => Math.sin(i * 0.1) * amp);

  it('ignores all audio while muted for spoken opponent moves', async () => {
    const recognize = vi.fn(async () => 'ok');
    const done = vi.fn();
    const pl = new PhraseListener<string>(16_000, { recognize, unfinished: () => false, done, failed: () => {} });
    pl.setMuted(true);
    for (let i = 0; i < 40; i++) pl.push(tone(1024));
    for (let i = 0; i < 40; i++) pl.push(new Float32Array(1024));
    expect(recognize).not.toHaveBeenCalled();
    expect(done).not.toHaveBeenCalled();
    expect(pl.level).toBe(0);
    pl.setMuted(false, 350);
    // immediate noise inside tail is ignored
    pl.push(tone(1600));
    expect(recognize).not.toHaveBeenCalled();
  });

  /** a listener that remembers the sounds it was asked to recognise */
  const listening = () => {
    const sounds: Float32Array[] = [];
    const done = vi.fn();
    const pl = new PhraseListener<number>(16_000, {
      recognize: async (sound) => sounds.push(sound),
      unfinished: () => false,
      done,
      failed: () => {},
    });
    const say = (ms: number, amp = 0.2) => pl.push(tone(ms * 16, amp));
    return { pl, sounds, done, say };
  };
  const ms = (sound: Float32Array) => sound.length / 16;

  it('push-to-talk: hears only what is said while the key is down, and answers without waiting for quiet', async () => {
    const { pl, sounds, done, say } = listening();
    pl.setPushToTalk(true);
    say(1000);
    say(1000, 0);
    expect(sounds).toHaveLength(0);

    pl.startPush();
    say(500);
    pl.stopPush();
    expect(sounds).toHaveLength(0); // the last sound is still in the air
    say(150);
    expect(sounds).toHaveLength(1);
    expect(ms(sounds[0])).toBe(200 + 500 + 150);
    await Promise.resolve();
    expect(done).toHaveBeenCalledTimes(1);
    say(1000);
    expect(sounds).toHaveLength(1);

    // a touch of the key is not a phrase
    pl.startPush();
    say(60);
    pl.stopPush();
    say(1000);
    expect(sounds).toHaveLength(1);
  });

  it('push-to-talk: of a very long talk only the end counts, and quiet is counted from the last press', () => {
    const { pl, sounds, say } = listening();
    pl.setPushToTalk(true);
    pl.startPush();
    say(20_000, 0.1);
    say(1000, 0.3);
    expect(pl.silentMs).toBe(0);
    pl.stopPush();
    say(150, 0.3);
    expect(ms(sounds[0])).toBe(9_600);
    expect(Math.max(...sounds[0].slice(-16_000))).toBeGreaterThan(0.29);
    say(3000);
    expect(pl.silentMs).toBe(3000);
  });

  it('push-to-talk: a muted microphone forgets what was being said', () => {
    const { pl, sounds, say } = listening();
    pl.setPushToTalk(true);
    pl.startPush();
    say(500);
    pl.setMuted(true);
    pl.stopPush();
    say(500);
    pl.setMuted(false);
    say(500);
    expect(sounds).toHaveLength(0);
  });

  it('the way of listening can change while the microphone is open', () => {
    const { pl, sounds, say } = listening();
    say(300, 0);
    pl.setPushToTalk(true);
    say(2000, 0.5);
    pl.startPush();
    say(400, 0.4);
    pl.setPushToTalk(false);
    say(700, 0);
    expect(sounds).toHaveLength(0);
    say(500, 0.1);
    say(300, 0);
    expect(sounds).toHaveLength(1);
    expect(ms(sounds[0])).toBe(200 + 500 + 200);
    expect(Math.max(...sounds[0])).toBeCloseTo(0.1, 2);
  });
});

describe('the voice', () => {
  /** what was started: the phrase (its number in the file), when, and how long it lasts */
  let started: Array<{ clip: string; at: number; stopped: boolean }>;
  let speech: typeof import('../../src/web/speech.ts');
  let muted: boolean[];

  beforeEach(async () => {
    vi.useFakeTimers();
    vi.resetModules();
    started = [];
    const names = Object.keys(recorded.clips);
    // each phrase of this file is its own number, and lasts one second
    const clips = Object.fromEntries(names.map((n, i) => [n, [i * 2, 2]]));
    const data = new Uint16Array(names.map((_, i) => i)).buffer;
    vi.stubGlobal('window', { addEventListener: () => {}, removeEventListener: () => {} });
    vi.stubGlobal('fetch', async (url: string) => ({ json: async () => ({ clips }), arrayBuffer: async () => data, url }));
    vi.stubGlobal(
      'AudioContext',
      class {
        state = 'running';
        currentTime = 0;
        destination = {};
        decodeAudioData = async (b: ArrayBuffer) => ({ clip: names[new Uint16Array(b)[0]], sampleRate: 100, getChannelData: () => new Float32Array(100).fill(0.5) });
        createBufferSource = () => {
          const one = { clip: '', at: 0, stopped: false };
          return {
            set buffer(b: { clip: string }) {
              one.clip = b.clip;
            },
            connect: () => {},
            start: (at: number) => {
              one.at = at;
              started.push(one);
            },
            stop: () => (one.stopped = true),
          };
        };
      },
    );
    speech = await import('../../src/web/speech.ts');
    muted = [];
    speech.tellSpeech((on) => muted.push(on));
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('says a move and keeps the microphone muted until the end', async () => {
    speech.speakMove('Q4e1+');
    expect(muted).toEqual([true]);
    await vi.advanceTimersByTimeAsync(1);
    // no pause after "queen 4 to", a short one before "check"
    expect(started.map((s) => [s.clip, s.at])).toEqual([['Q4-', 0], ['e1', 1], ['+', 2.04]]);
    await vi.advanceTimersByTimeAsync(3000);
    expect(muted).toEqual([true]);
    await vi.advanceTimersByTimeAsync(300);
    expect(muted).toEqual([true, false]);
  });

  it('waits a little longer before the next choice of a question', async () => {
    speech.speakAskOptions(['Bb4+', 'Bd4']);
    await vi.advanceTimersByTimeAsync(1);
    const order = ['one', 'Bb4', '+', 'two', 'Bd4', 'which'];
    expect(started.map((s) => s.clip)).toEqual(order);
    expect(started.map((s) => Number(s.at.toFixed(2)))).toEqual([0, 1.1, 2.14, 3.39, 4.49, 5.74]);
  });

  it('queues the answer of the opponent after the move of the user, and drops it when something new is said', async () => {
    speech.speakMove('e4');
    speech.speakMove('e5', { queue: true });
    await vi.advanceTimersByTimeAsync(1);
    expect(started.map((s) => s.clip)).toEqual(['e4']);
    await vi.advanceTimersByTimeAsync(1200);
    expect(started.map((s) => s.clip)).toEqual(['e4', 'e5']);
    expect(muted).toEqual([true]);
    speech.speakPrompt('back');
    await vi.advanceTimersByTimeAsync(1);
    expect(started.map((s) => [s.clip, s.stopped])).toEqual([['e4', true], ['e5', true], ['back', false]]);
  });

  it('is quiet at once when the user wants to talk, also while it is still loading', async () => {
    speech.speakAskOptions(['Bb4', 'Bd4']);
    speech.cancelSpeech();
    await vi.advanceTimersByTimeAsync(5000);
    expect(started).toEqual([]);
    expect(muted).toEqual([true, false]);
  });

  it('without sound the microphone opens again', async () => {
    vi.stubGlobal('fetch', async () => Promise.reject(new Error('offline')));
    speech.speakMove('Nf3');
    await vi.advanceTimersByTimeAsync(10);
    expect(started).toEqual([]);
    expect(muted).toEqual([true, false]);
  });
});
