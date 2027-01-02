/**
 * How well does a sound fit each of many sentences? Whisper base.en (MIT License) as two ONNX graphs, run by the
 * onnxruntime-node of the Scan Pack in a child process, like maia2-worker.ts.
 *
 * The model writes nothing. The sound is heard once; then every sentence gets the sum of the log probabilities of its
 * word pieces and of its end. All sentences form one tree, so a common beginning is computed once, and branches that are
 * far behind the best one are dropped.
 */
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';

/* eslint-disable @typescript-eslint/no-explicit-any */
type Tensor = any;
interface Words {
  pieces: Record<string, number>;
  end: number;
  start: number[];
  before: number;
  layers: number;
  heads: number;
  size: number;
}
interface Node {
  children: Map<number, Node>;
  /** index of the sentence that ends here */
  sentence: number;
}

/** 30 s: the model hears worse with a shorter window, even when the rest of it is silence */
const WINDOW = 480_000;
/** a branch this far behind the best one of the same length is dropped, and at most so many go on */
const DROP = 16;
const WIDTH = 24;

const die = (): never => {
  process.kill(process.pid, 'SIGKILL');
  throw new Error('unreachable');
};

let ort: any;
let hear: any;
let say: any;
let words: Words;
const cancelled = new Set<number>();

async function init(m: { runtime: string; dir: string; threads: number }): Promise<void> {
  ort = createRequire(import.meta.url)(m.runtime);
  const opts = { intraOpNumThreads: m.threads, interOpNumThreads: 1, logSeverityLevel: 3 };
  words = JSON.parse(fs.readFileSync(path.join(m.dir, 'words.json'), 'utf8')) as Words;
  [hear, say] = await Promise.all(['hear.onnx', 'say.onnx'].map((f) => ort.InferenceSession.create(path.join(m.dir, f), opts)));
}

/** The few words of chess come back in thousands of sentences. */
const known = new Map<string, number[]>();
/** Byte-pair encoding: the pair whose union is the most common piece is joined first. */
function encodeWord(word: string): number[] {
  let ids = known.get(word);
  if (ids) return ids;
  const b = [...word];
  const id = (s: string) => words.pieces[s] ?? Infinity;
  while (b.length > 1) {
    let at = 0;
    for (let i = 1; i < b.length - 1; i++) if (id(b[i] + b[i + 1]) < id(b[at] + b[at + 1])) at = i;
    if (id(b[at] + b[at + 1]) === Infinity) break;
    b.splice(at, 2, b[at] + b[at + 1]);
  }
  ids = b.map(id);
  known.set(word, ids);
  return ids;
}
const encode = (text: string): number[] => (` ${text}`.match(/ ?[A-Za-z]+| ?\d+| ?[^\sA-Za-z\d]+/g) ?? []).flatMap(encodeWord);

function treeOf(sentences: string[]): Node {
  const node = (): Node => ({ children: new Map(), sentence: -1 });
  const root = node();
  sentences.forEach((s, i) => {
    let at = root;
    for (const id of [...encode(s), words.end]) {
      if (!at.children.has(id)) at.children.set(id, node());
      at = at.children.get(id)!;
    }
    at.sentence = i;
  });
  return root;
}

const int64 = (v: number[], dims: number[]) => new ort.Tensor('int64', BigInt64Array.from(v, BigInt), dims);

/** Log probability of every sentence, -Infinity for the ones dropped on the way. */
async function score(id: number, pcm: Float32Array, hint: string, sentences: string[]): Promise<{ scores: number[]; ms: [number, number] }> {
  const t0 = performance.now();
  const sound = new Float32Array(WINDOW);
  sound.set(pcm.subarray(0, WINDOW));
  const cross: Record<string, Tensor> = await hear.run({ pcm: new ort.Tensor('float32', sound, [1, WINDOW]) });
  const t1 = performance.now();

  const { layers, heads, size, end } = words;
  const head = [words.before, ...encode(hint), ...words.start];
  let past: Record<string, Tensor> = {};
  for (let i = 0; i < layers; i++) {
    past[`pk${i}`] = new ort.Tensor('float32', new Float32Array(0), [1, heads, size, 0]);
    past[`pv${i}`] = new ort.Tensor('float32', new Float32Array(0), [1, heads, 0, size]);
  }
  /** what is already computed; each new piece sees the pieces before it in its own sentence */
  let seen = 0;
  const step = async (ids: number[], pos: number[], sees: number[][], want: number[][]): Promise<Float32Array> => {
    const mask = new Float32Array(ids.length * (seen + ids.length)).fill(-1e9);
    sees.forEach((list, row) => {
      for (const k of list) mask[row * (seen + ids.length) + k] = 0;
    });
    const out = await say.run({
      ids: int64(ids, [1, ids.length]),
      pos: int64(pos, [1, ids.length]),
      mask: new ort.Tensor('float32', mask, [ids.length, seen + ids.length]),
      want: int64(want.flat(), [want.length, 2]),
      ...past,
      ...cross,
    });
    past = Object.fromEntries(Object.keys(past).map((k) => [k, out[`n${k.slice(1)}`]]));
    seen += ids.length;
    return out.lp.data as Float32Array;
  };

  const scores = sentences.map(() => -Infinity);
  let open: Array<{ node: Node; sum: number; sees: number[] }> = [{ node: treeOf(sentences), sum: 0, sees: head.map((_, i) => i) }];
  let ids = head;
  let pos = head.map((_, i) => i);
  let sees = head.map((_, i) => pos.slice(0, i + 1));
  let first = head.length - 1;
  while (open.length && !cancelled.has(id)) {
    const next = open.flatMap((o, row) => [...o.node.children].map(([token, node]) => ({ o, row: row + first, token, node, sum: 0 })));
    const lp = await step(ids, pos, sees, next.map((n) => [n.row, n.token]));
    next.forEach((n, i) => {
      n.sum = n.o.sum + lp[i];
      if (n.token === end) scores[n.node.sentence] = n.sum;
    });
    // only against its own length: a short beginning always looks better, and one unclear square would drop every move
    const best = Math.max(...next.map((n) => n.sum));
    const go = next.filter((n) => n.token !== end && n.sum > best - DROP).sort((a, b) => b.sum - a.sum).slice(0, WIDTH);
    open = go.map((n, i) => ({ node: n.node, sum: n.sum, sees: [...n.o.sees, seen + i] }));
    ids = go.map((n) => n.token);
    pos = go.map(() => pos[pos.length - 1] + 1);
    sees = open.map((o) => o.sees);
    first = 0;
  }
  return { scores, ms: [t1 - t0, performance.now() - t1] };
}

if (process.send) {
  let queue: Promise<void> = Promise.resolve();
  process.on('message', (msg: { id: number; init?: Parameters<typeof init>[0]; cancel?: boolean; score?: { pcm: Float32Array; hint: string; sentences: string[] } }) => {
    if (msg.cancel) {
      cancelled.add(msg.id);
      return;
    }
    queue = queue.then(async () => {
      try {
        if (msg.init) {
          await init(msg.init);
          process.send!({ id: msg.id, ok: true });
        } else if (msg.score && !cancelled.has(msg.id)) {
          process.send!({ id: msg.id, ok: true, ...(await score(msg.id, msg.score.pcm, msg.score.hint, msg.score.sentences)) });
        }
      } catch (err) {
        process.send!({ id: msg.id, ok: false, error: (err as Error).message });
      }
      cancelled.delete(msg.id);
    });
  });
  process.on('disconnect', die);
}
