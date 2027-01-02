/**
 * Pure TypeScript 16kHz 16-bit mono PCM WAV encoder (zero dependencies, browser & Node compatible).
 * Produces standard RIFF/WAVE files accepted natively by `whisper.cpp` (`whisper-server`) and OpenAI/Groq Whisper
 * without requiring `ffmpeg` on the user's machine.
 */

export const WHISPER_SAMPLE_RATE = 16_000;

/**
 * Float32 PCM chunks (typically 44.1kHz or 48kHz from Web Audio) to a 16kHz mono Int16 WAV.
 * Sounds above 8 kHz are filtered out first: 16 kHz cannot hold them, and without the filter they fold back as false
 * tones on top of the voice.
 */
export function encodePcm16kWav(chunks: readonly Float32Array[], inputSampleRate: number): Uint8Array {
  let totalIn = 0;
  for (const c of chunks) totalIn += c.length;
  if (totalIn === 0 || !Number.isFinite(inputSampleRate) || inputSampleRate <= 0) {
    return buildWavHeaderAndSamples(new Int16Array(0), WHISPER_SAMPLE_RATE);
  }

  const merged = new Float32Array(totalIn);
  let offset = 0;
  for (const c of chunks) {
    merged.set(c, offset);
    offset += c.length;
  }

  const samples = inputSampleRate === WHISPER_SAMPLE_RATE ? merged : resample(merged, inputSampleRate / WHISPER_SAMPLE_RATE);
  const pcm = new Int16Array(samples.length);
  for (let i = 0; i < samples.length; i++) {
    const clamped = Math.max(-1, Math.min(1, samples[i]));
    pcm[i] = clamped < 0 ? Math.round(clamped * 0x8000) : Math.round(clamped * 0x7fff);
  }
  return buildWavHeaderAndSamples(pcm, WHISPER_SAMPLE_RATE);
}

/** Every `ratio`-th sample through a low-pass filter (windowed sinc, 32 output samples to each side). */
function resample(x: Float32Array, ratio: number): Float32Array {
  const out = new Float32Array(Math.max(1, Math.floor(x.length / ratio)));
  const cut = Math.min(0.5, 0.46 / ratio);
  const reach = Math.ceil(32 * Math.max(1, ratio));
  // the filter depends only on where between two samples the output falls: 48 kHz needs one, 44.1 kHz 160
  const filters = new Map<number, Float32Array>();
  const filterAt = (frac: number) => {
    const key = Math.round(frac * 1e6);
    let f = filters.get(key);
    if (!f) {
      f = new Float32Array(2 * reach + 1);
      let sum = 0;
      for (let k = 0; k < f.length; k++) {
        const d = k - reach - frac;
        const a = 2 * Math.PI * cut * d;
        f[k] = Math.abs(d) > reach ? 0 : (a === 0 ? 1 : Math.sin(a) / a) * (0.5 + 0.5 * Math.cos((Math.PI * d) / (reach + 1)));
        sum += f[k];
      }
      for (let k = 0; k < f.length; k++) f[k] /= sum;
      filters.set(key, f);
    }
    return f;
  };
  for (let i = 0; i < out.length; i++) {
    const at = i * ratio;
    const base = Math.floor(at);
    const f = filterAt(at - base);
    const first = base - reach;
    let v = 0;
    for (let k = Math.max(0, -first); k < f.length && first + k < x.length; k++) v += f[k] * x[first + k];
    out[i] = v;
  }
  return out;
}

function buildWavHeaderAndSamples(pcm: Int16Array, sampleRate: number): Uint8Array {
  const dataBytes = pcm.length * 2;
  const buf = new ArrayBuffer(44 + dataBytes);
  const view = new DataView(buf);

  // RIFF chunk descriptor
  writeAscii(view, 0, 'RIFF');
  view.setUint32(4, 36 + dataBytes, true);
  writeAscii(view, 8, 'WAVE');

  // fmt sub-chunk (PCM = 1, mono = 1, 16-bit)
  writeAscii(view, 12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);

  // data sub-chunk
  writeAscii(view, 36, 'data');
  view.setUint32(40, dataBytes, true);

  let pos = 44;
  for (let i = 0; i < pcm.length; i++, pos += 2) {
    view.setInt16(pos, pcm[i], true);
  }
  return new Uint8Array(buf);
}

function writeAscii(view: DataView, offset: number, text: string): void {
  for (let i = 0; i < text.length; i++) {
    view.setUint8(offset + i, text.charCodeAt(i));
  }
}

/** Stack-safe Uint8Array -> base64 encoder (works identically in browser & Node). */
export function bytesToBase64(bytes: Uint8Array): string {
  if (typeof Buffer !== 'undefined') {
    return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('base64');
  }
  let bin = '';
  const step = 0x8000;
  for (let i = 0; i < bytes.length; i += step) {
    const slice = bytes.subarray(i, Math.min(bytes.length, i + step));
    bin += String.fromCharCode(...slice);
  }
  return btoa(bin);
}
