import { parentPort, workerData } from 'node:worker_threads';
import { extractCbv } from './cbv.ts';

try {
  let last = 0;
  const files = extractCbv(workerData.file, workerData.dir, {
    databaseOnly: true,
    onProgress: (progress) => {
      if (Date.now() - last < 250 && progress.bytes !== progress.totalBytes) return;
      last = Date.now();
      parentPort!.postMessage({ type: 'progress', ...progress });
    },
  });
  parentPort!.postMessage({ type: 'done', files });
} catch (error) {
  parentPort!.postMessage({ type: 'error', error: (error as Error).message });
}
