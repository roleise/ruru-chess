import { describe, expect, it } from 'vitest';
import { PhraseListener } from '../../src/core/assistant/phraseListener.ts';

/** Speaks a script to the listener: positive numbers are ms of voice, negative ms of quiet. */
function room(rate = 48_000, opts: { answerAfter?: number; unfinished?: (r: number) => boolean; fail?: boolean } = {}) {
  const log: string[] = [];
  let ms = 0;
  let pending: Array<{ at: number; go: () => void }> = [];
  const listener = new PhraseListener<number>(rate, {
    recognize: (sound, signal) => {
      const seconds = sound.length / rate;
      log.push(`send ${seconds.toFixed(2)} at ${ms}`);
      signal.addEventListener('abort', () => log.push(`stop at ${ms}`));
      return new Promise((ok, no) => pending.push({ at: ms + (opts.answerAfter ?? 0), go: () => (opts.fail ? no(new Error('gone')) : ok(seconds)) }));
    },
    unfinished: opts.unfinished ?? (() => false),
    done: (r) => log.push(`done ${r.toFixed(2)} at ${ms}`),
    failed: () => log.push(`failed at ${ms}`),
  });
  const say = async (...script: number[]) => {
    for (const part of script) {
      for (let k = 0; k < Math.abs(part) / 10; k++) {
        const n = Math.round(rate / 100);
        const block = Float32Array.from({ length: n }, (_, i) => (part > 0 ? 0.2 : 0.002) * Math.sin((2 * Math.PI * 200 * i) / rate));
        ms += 10;
        // odd block sizes, as different microphones give them
        for (let i = 0; i < n; i += 128) listener.push(block.subarray(i, i + 128));
        pending = pending.filter((p) => p.at > ms || (p.go(), false));
        await null;
        await null;
      }
    }
    return log.splice(0);
  };
  return { listener, say };
}

describe('when a spoken phrase begins and ends', () => {
  it('sends after 0.2 s of quiet and is done at 0.6 s, not before', async () => {
    for (const rate of [48_000, 44_100, 16_000]) {
      const r = room(rate);
      // 0.8 s of voice with 0.2 s kept on each side
      expect(await r.say(-1000, 800, -590)).toEqual(['send 1.20 at 2000']);
      expect(await r.say(-10)).toEqual(['done 1.20 at 2400']);
      expect(await r.say(-3000)).toEqual([]);
    }
  });

  it('is done as soon as a slow answer comes', async () => {
    const r = room(48_000, { answerAfter: 900 });
    expect(await r.say(-500, 500, -2000)).toEqual(['send 0.90 at 1200', 'done 0.90 at 2110']);
  });

  it('joins the sound when the user goes on, and drops the first request', async () => {
    const r = room();
    expect(await r.say(-1000, 300, -400, 500, -1000)).toEqual(['send 0.70 at 1500', 'stop at 1710', 'send 1.60 at 2400', 'done 1.60 at 2800']);
  });

  it('also when the answer is late and the move is not played yet', async () => {
    const r = room(48_000, { answerAfter: 1200 });
    const log = await r.say(-1000, 300, -900, 300, -2500);
    expect(log[1]).toMatch(/^stop/);
    expect(log.filter((l) => l.startsWith('done'))).toEqual([expect.stringMatching(/^done 1.90/)]);
  });

  it('waits up to 1.5 s for the rest of half a phrase', async () => {
    const half = { unfinished: (s: number) => s < 1 };
    expect(await room(48_000, half).say(-1000, 300, -3000)).toEqual(['send 0.70 at 1500', 'done 0.70 at 2800']);
    const r = room(48_000, half);
    expect(await r.say(-1000, 300, -1200, 400, -3000)).toEqual(['send 0.70 at 1500', 'stop at 2510', 'send 2.30 at 3100', 'done 2.30 at 3500']);
  });

  it('ignores a click, silence and long talk', async () => {
    const r = room();
    expect(await r.say(-1000, 40, -2000, 80, -2000)).toEqual([]);
    expect(await r.say(12_000, -1000)).toEqual([]);
    // and hears the next phrase
    expect((await r.say(-1000, 500, -700)).filter((l) => l.startsWith('done'))).toHaveLength(1);
  });

  it('reset forgets the phrase and stops its request', async () => {
    const r = room(48_000, { answerAfter: 300 });
    await r.say(-1000, 500, -250);
    r.listener.reset();
    expect(await r.say(-2000)).toEqual(['stop at 1750']);
  });

  it('reports a failed request once and goes on listening', async () => {
    const r = room(48_000, { fail: true });
    expect(await r.say(-1000, 500, -1000)).toEqual(['send 0.90 at 1700', 'failed at 1700']);
    expect(await r.say(500, -1000)).toHaveLength(2);
  });

  it('knows how long nobody spoke', async () => {
    const r = room();
    await r.say(-1000, 500, -2000);
    expect(r.listener.silentMs).toBe(2000);
  });

  it('a sound of the board itself is not a phrase, but speech over it is kept whole', async () => {
    const { listener, say } = room();
    await say(-500);
    listener.ignore(400);
    expect(await say(250, -1500)).toEqual([]);
    listener.ignore(400);
    // it began during the sound and goes on after it: 900 ms and the edges
    const log = await say(900, -700);
    expect(log[0]).toMatch(/^send 1\.[23]/);
    expect(log.at(-1)).toMatch(/^done/);
    expect(await say(300, -700)).toHaveLength(2);
  });

  it('knows how long it has been quiet, for closing after five minutes', async () => {
    const { listener, say } = room();
    await say(300, -4000);
    expect(listener.silentMs).toBeGreaterThanOrEqual(3900);
    expect(listener.silentMs).toBeLessThanOrEqual(4100);
    await say(300);
    expect(listener.silentMs).toBeLessThan(50);
  });
});
