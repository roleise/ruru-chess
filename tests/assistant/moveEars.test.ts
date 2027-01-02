/** The process that scores sentences, and what stands around it, with a made-up model: ready scores instead of sound. */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { NO_LETTERS } from '../../src/core/assistant/spokenMove.ts';
import { encodePcm16kWav } from '../../src/core/assistant/wav.ts';
import { START_FEN } from '../../src/core/chess.ts';
import { MoveEars, wavSamples } from '../../src/server/assistant/moveEars.ts';
import { VOICE_MODEL } from '../../src/server/assistant/voiceModel.ts';
import { appLocalDir } from '../../src/server/rename.ts';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ruru-ears-'));
const env = { speech: process.env.KNIGHTBASE_SPEECH_DIR, pack: process.env.KNIGHTBASE_PPOCR_DIR };
const letters = path.join(dir, 'user', 'voice-letters.json');

/** log probability of a piece after another one ('' = the beginning, '.' = the end); everything else is far behind */
const LIKELY: Record<string, Record<string, number>> = { '': { ' knight': -0.5 }, ' knight': { ' f': -0.3, ' c': -0.9 }, ' f': { 3: -0.1 }, ' c': { 3: -0.1 }, 3: { '.': -0.1 } };

beforeAll(() => {
  // the runtime: `hear` takes 120 ms, `say` reads the table
  fs.writeFileSync(
    path.join(dir, 'runtime.cjs'),
    `const fs = require('fs');
class Tensor { constructor(type, data, dims) { this.type = type; this.data = data; this.dims = dims; } }
exports.Tensor = Tensor;
exports.InferenceSession = { create: async (file) => {
  if (file.endsWith('hear.onnx')) return { run: async () => { await new Promise((r) => setTimeout(r, 120)); return { ck0: 1 }; } };
  const table = JSON.parse(fs.readFileSync(file, 'utf8'));
  return { run: async ({ ids, pos, want }) => {
    const after = (row) => (pos.data[0] === 0n ? 'start' : String(ids.data[row]));
    return { nk0: 0, nv0: 0, lp: { data: Float32Array.from({ length: want.dims[0] }, (_, i) => table[after(Number(want.data[i * 2]))]?.[String(want.data[i * 2 + 1])] ?? -20) } };
  } };
} };`,
  );
  const words = [' knight', ' f', ' c'];
  // every beginning of a word is a piece, so words are put together from the left; all letters exist alone
  const list = [...new Set([...' abcdefghijklmnopqrstuvwxyz0123456789.,', ...words.flatMap((w) => [...w].map((_, i) => w.slice(0, i + 1)))])];
  const pieces = Object.fromEntries(list.map((w, i) => [w, i]));
  const end = list.length;
  fs.writeFileSync(path.join(dir, 'words.json'), JSON.stringify({ pieces, end, start: [end + 1], before: end + 2, layers: 1, heads: 1, size: 1 }));
  fs.writeFileSync(path.join(dir, 'say.onnx'), JSON.stringify(Object.fromEntries(Object.entries(LIKELY).map(([a, next]) => [a ? pieces[a] : 'start', Object.fromEntries(Object.entries(next).map(([b, p]) => [b === '.' ? end : pieces[b], p]))]))));
  fs.writeFileSync(path.join(dir, 'hear.onnx'), '');
  for (const f of ['det', 'rec', 'dict']) fs.writeFileSync(path.join(dir, f), '');
  fs.writeFileSync(path.join(dir, 'ppocr.json'), JSON.stringify({ runtime: 'runtime.cjs', det: 'det', rec: 'rec', dict: 'dict' }));
});
let ears: MoveEars | null = null;
let quiet = 0;
let stops = 0;
const open = () => (ears = new MoveEars(letters, () => (quiet++, stops++, () => void quiet--)));
afterEach(() => {
  ears?.close();
  process.env.KNIGHTBASE_SPEECH_DIR = dir;
  process.env.KNIGHTBASE_PPOCR_DIR = dir;
});
afterAll(() => {
  for (const [k, v] of [['KNIGHTBASE_SPEECH_DIR', env.speech], ['KNIGHTBASE_PPOCR_DIR', env.pack]] as const) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  fs.rmSync(dir, { recursive: true, force: true });
});
const sound = new Float32Array(16_000);
const never = new AbortController().signal;

describe('spoken moves on this computer', () => {
  it('says what is missing and how big it is, and has nothing else to fall back to', async () => {
    process.env.KNIGHTBASE_SPEECH_DIR = path.join(dir, 'none');
    process.env.KNIGHTBASE_PPOCR_DIR = path.join(dir, 'none');
    expect(open().status()).toEqual({ ready: false, missingModelBytes: VOICE_MODEL.bytes, missingRuntime: true, learned: false });
    await expect(ears!.hear(sound, { fen: START_FEN }, never)).rejects.toMatchObject({ status: 409 });
    expect(quiet).toBe(0);
    process.env.KNIGHTBASE_PPOCR_DIR = dir;
    expect(ears!.status()).toMatchObject({ ready: false, missingRuntime: false });
  });

  it('detects the Scan Pack immediately when installed, without restart or cache', () => {
    // where each system keeps the data of the program (localAppDataDir)
    const place = process.platform === 'win32' ? 'LOCALAPPDATA' : process.platform === 'darwin' ? 'HOME' : 'XDG_DATA_HOME';
    const prevPlace = process.env[place];
    const prevPpocr = process.env.KNIGHTBASE_PPOCR_DIR;
    const tempLocal = fs.mkdtempSync(path.join(os.tmpdir(), 'ruru-ears-local-'));
    try {
      delete process.env.KNIGHTBASE_PPOCR_DIR;
      process.env.KNIGHTBASE_SPEECH_DIR = path.join(tempLocal, 'no-speech');
      process.env[place] = tempLocal;

      const me = open();
      expect(me.status().missingRuntime).toBe(true);

      // Simulate installing Scan Pack into appLocalDir()/ocr/ppocr
      const ppDir = path.join(appLocalDir(), 'ocr', 'ppocr');
      expect(ppDir.startsWith(tempLocal)).toBe(true);
      fs.mkdirSync(ppDir, { recursive: true });
      for (const f of ['runtime.cjs', 'det', 'rec', 'dict']) fs.writeFileSync(path.join(ppDir, f), '');
      fs.writeFileSync(path.join(ppDir, 'ppocr.json'), JSON.stringify({ runtime: 'runtime.cjs', det: 'det', rec: 'rec', dict: 'dict' }));

      expect(me.status()).toMatchObject({ ready: false, missingModelBytes: VOICE_MODEL.bytes, missingRuntime: false });
    } finally {
      if (prevPlace === undefined) delete process.env[place];
      else process.env[place] = prevPlace;
      if (prevPpocr === undefined) delete process.env.KNIGHTBASE_PPOCR_DIR;
      else process.env.KNIGHTBASE_PPOCR_DIR = prevPpocr;
      fs.rmSync(tempLocal, { recursive: true, force: true });
    }
  });

  it('scores the sentences piece by piece and keeps the engine quiet meanwhile', async () => {
    open();
    const heard = ears!.hear(sound, { fen: START_FEN }, never);
    expect(quiet).toBe(1);
    const { said, half } = await heard;
    expect(quiet).toBe(0);
    expect(half).toBe(false);
    expect(said[0]).toMatchObject({ kind: 'move', san: 'Nf3' });
    expect(said[0].score).toBeCloseTo(-0.5 - 0.3 - 0.1 - 0.1, 1);
    expect(said[1]).toMatchObject({ san: 'Nc3' });
  });

  it('one unclear piece does not drop every move: a branch is measured against its own length', async () => {
    const file = path.join(dir, 'say.onnx');
    const table = fs.readFileSync(file, 'utf8');
    const { pieces } = JSON.parse(fs.readFileSync(path.join(dir, 'words.json'), 'utf8')) as { pieces: Record<string, number> };
    const unclear = JSON.parse(table) as Record<string, Record<string, number>>;
    unclear[pieces[' knight']] = { [pieces[' f']]: -9.5, [pieces[' c']]: -10.5 };
    fs.writeFileSync(file, JSON.stringify(unclear));
    try {
      open();
      const { said, maybe } = await ears!.hear(sound, { fen: START_FEN }, never);
      expect(said).toEqual([]);
      expect(maybe.slice(0, 2)).toMatchObject([{ san: 'Nf3' }, { san: 'Nc3' }]);
      expect(maybe[0].score).toBeCloseTo(-0.5 - 9.5 - 0.1 - 0.1, 1);
    } finally {
      fs.writeFileSync(file, table);
    }
  });

  it('a request that is thrown away stops, and the next one is not late', async () => {
    open();
    await ears!.open();
    const t = performance.now();
    const gone = new AbortController();
    const first = ears!.hear(sound, { fen: START_FEN }, gone.signal);
    setTimeout(() => gone.abort(), 20);
    await expect(first).rejects.toThrow('aborted');
    expect(performance.now() - t).toBeLessThan(110);
    // the engine does not start between the two
    expect(quiet).toBe(1);
    expect((await ears!.hear(sound, { fen: START_FEN }, never)).said[0]).toMatchObject({ san: 'Nf3' });
    await new Promise((r) => setTimeout(r, 750));
    expect(quiet).toBe(0);
  });

  it('asleep it does not stop the engine', async () => {
    open();
    stops = 0;
    expect((await ears!.hear(sound, { fen: START_FEN, asleep: true }, never)).said).toEqual([]);
    expect(stops).toBe(0);
  });

  it('keeps eight numbers and nothing else, and forgets them', async () => {
    open();
    expect(ears!.status().learned).toBe(false);
    const { said } = await ears!.hear(sound, { fen: START_FEN }, never);
    ears!.learn({ heard: said, uci: 'b1c3' });
    expect(fs.readdirSync(path.dirname(letters))).toEqual([path.basename(letters)]);
    const saved = JSON.parse(fs.readFileSync(letters, 'utf8')) as number[];
    expect(saved).toHaveLength(8);
    expect(saved[2]).toBeGreaterThan(0);
    expect(saved[5]).toBeLessThan(0);
    expect(ears!.status().learned).toBe(true);
    // and they are used: the same sound is now the move that was meant
    expect((await ears!.hear(sound, { fen: START_FEN }, never)).said[0]).toMatchObject({ san: 'Nc3' });
    ears!.forget();
    expect(ears!.status().learned).toBe(false);
    fs.writeFileSync(letters, '{"broken":1}');
    expect(ears!.status().learned).toBe(false);
    expect(NO_LETTERS).toEqual([0, 0, 0, 0, 0, 0, 0, 0]);
  });

  it('starts again after the process is gone', async () => {
    open();
    await ears!.open();
    ears!.close();
    expect((await ears!.hear(sound, { fen: START_FEN }, never)).said[0]).toMatchObject({ san: 'Nf3' });
  });
});

it('reads the WAV of the page back, and refuses anything else', () => {
  const tone = Float32Array.from({ length: 4800 }, (_, i) => 0.5 * Math.sin(i / 20));
  const back = wavSamples(Buffer.from(encodePcm16kWav([tone], 16_000)));
  expect(back).toHaveLength(4800);
  expect(Math.max(...back.map((v, i) => Math.abs(v - tone[i])))).toBeLessThan(0.01);
  for (const bad of [Buffer.alloc(0), Buffer.alloc(400), Buffer.from(encodePcm16kWav([new Float32Array(16_000 * 13)], 16_000))]) expect(() => wavSamples(bad)).toThrow();
});
