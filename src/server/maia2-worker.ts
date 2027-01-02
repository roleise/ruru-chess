/**
 * Maia-2 (CSSLab/maia2, MIT License) in a process of its own, so a long search elsewhere never waits for it and its memory
 * goes away when it closes. onnxruntime-web runs it as WebAssembly on one thread: no native library, the same on every
 * system, about 40 ms per position.
 */
import fs from 'node:fs';
import { createRequire } from 'node:module';

/* eslint-disable @typescript-eslint/no-explicit-any */
interface InitMsg {
  runtime: string;
  model: string;
}

interface InferMsg {
  board: Float32Array;
  eloSelf: number;
  eloOppo: number;
}

let ort: any;
let session: any;

async function init(m: InitMsg): Promise<void> {
  ort = createRequire(import.meta.url)(m.runtime);
  ort.env.wasm.numThreads = 1;
  ort.env.logLevel = 'error';
  session = await ort.InferenceSession.create(fs.readFileSync(m.model), { executionProviders: ['wasm'], logSeverityLevel: 3 });
}

async function infer(m: InferMsg): Promise<{ policy: Float32Array; value: number }> {
  const elo = (bucket: number) => new ort.Tensor('int64', BigInt64Array.from([BigInt(bucket)]), [1]);
  const out = await session.run({ board: new ort.Tensor('float32', m.board, [1, 18, 8, 8]), elo_self: elo(m.eloSelf), elo_oppo: elo(m.eloOppo) });
  return { policy: new Float32Array(out.policy.data), value: Number(out.value.data[0]) };
}

if (process.send) {
  let queue: Promise<void> = Promise.resolve();
  process.on('message', (msg: { id: number; init?: InitMsg; infer?: InferMsg }) => {
    queue = queue.then(async () => {
      try {
        if (msg.init) {
          await init(msg.init);
          process.send!({ id: msg.id, ok: true });
        } else if (msg.infer) {
          process.send!({ id: msg.id, ok: true, ...(await infer(msg.infer)) });
        }
      } catch (err) {
        process.send!({ id: msg.id, ok: false, error: (err as Error).message });
      }
    });
  });
  process.on('disconnect', () => process.exit(0));
}
