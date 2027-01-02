/** The microphone for spoken moves: every sample, taken off the main thread so that none is lost while the board draws. */
import { L } from '../i18n.ts';

const BLOCK = 1024;
const WORKLET = `registerProcessor('moves', class extends AudioWorkletProcessor {
  constructor() { super(); this.block = new Float32Array(${BLOCK}); this.n = 0; }
  process(inputs) {
    const c = inputs[0][0];
    for (let i = 0; i < 128; i++) this.block[this.n + i] = c ? c[i] : 0;
    this.n += 128;
    if (this.n === ${BLOCK}) { this.port.postMessage(this.block.slice()); this.n = 0; }
    return true;
  }
});`;

export interface MoveMic {
  rate: number;
  close: () => void;
}

/**
 * Keeps the sound of `ctx` from being silent, with something nobody can hear. After 30 s of silence Chromium leaves the
 * loudspeaker and runs the sound of the page with a timer, and on a Mac half of what the microphone hears is then lost.
 */
export function neverSilent(ctx: AudioContext): void {
  const source = ctx.createConstantSource();
  source.offset.value = 1e-9;
  source.connect(ctx.destination);
  source.start();
}

/** `onEnd`: unplugged, or taken away by the system. Throws a message for the user when there is no microphone to use. */
export async function openMoveMic(onSound: (block: Float32Array) => void, onEnd: () => void): Promise<MoveMic> {
  if (!navigator.mediaDevices?.getUserMedia) throw new Error(L('Δεν βρέθηκε μικρόφωνο', 'No microphone found'));
  let stream: MediaStream;
  try {
    // echo cancellation also takes out the sounds of the board when they come from the speakers
    stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
  } catch (e) {
    const denied = (e as { name?: string }).name === 'NotAllowedError';
    throw new Error(denied ? L('Δεν δόθηκε άδεια για το μικρόφωνο', 'The microphone was not allowed') : L('Δεν βρέθηκε μικρόφωνο', 'No microphone found'), { cause: e });
  }
  const ctx = new AudioContext();
  const url = URL.createObjectURL(new Blob([WORKLET], { type: 'text/javascript' }));
  const close = () => {
    for (const t of stream.getTracks()) {
      t.onended = null;
      t.stop();
    }
    if (ctx.state !== 'closed') void ctx.close();
  };
  try {
    await ctx.audioWorklet.addModule(url);
  } catch (e) {
    close();
    throw e;
  } finally {
    URL.revokeObjectURL(url);
  }
  // without a click on the page so far, a browser may keep it silent until there is one
  const wake = () => void ctx.resume();
  if (ctx.state === 'suspended') {
    wake();
    window.addEventListener('pointerdown', wake, { capture: true, once: true });
    window.addEventListener('keydown', wake, { capture: true, once: true });
  }
  const node = new AudioWorkletNode(ctx, 'moves', { channelCount: 1, channelCountMode: 'explicit' });
  node.port.onmessage = (e: MessageEvent<Float32Array>) => onSound(e.data);
  ctx.createMediaStreamSource(stream).connect(node);
  // (a node that leads nowhere may not run)
  node.connect(ctx.destination);
  neverSilent(ctx);
  for (const t of stream.getAudioTracks()) {
    t.onended = () => {
      close();
      onEnd();
    };
  }
  return { rate: ctx.sampleRate, close };
}
