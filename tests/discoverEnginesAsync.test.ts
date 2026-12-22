import {EventEmitter} from 'node:events';
import {expect, it, vi} from 'vitest';

const mocks = vi.hoisted(() => ({worker: vi.fn()}));
vi.mock('node:worker_threads', () => ({Worker: mocks.worker}));
import {discoverEnginesAsync} from '../src/server/engine.ts';

it('keeps discovery bounded when filesystem scanning stalls and coalesces concurrent scans', async () => {
  vi.useFakeTimers();
  const worker = Object.assign(new EventEmitter(), {unref:vi.fn()});
  mocks.worker.mockImplementation(function () { return worker; });
  try {
    const first = discoverEnginesAsync();
    const second = discoverEnginesAsync();
    expect(mocks.worker).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(3000);
    expect(await first).toEqual([]);
    expect(await second).toEqual([]);
    const recovered = discoverEnginesAsync();
    worker.emit('message', ['/opt/homebrew/bin/stockfish']);
    expect(await recovered).toEqual(['/opt/homebrew/bin/stockfish']);
  } finally { vi.useRealTimers(); }
});
