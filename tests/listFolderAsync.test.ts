import {EventEmitter} from 'node:events';
import {expect, it, vi} from 'vitest';
const mocks = vi.hoisted(() => ({worker:vi.fn()}));
vi.mock('node:worker_threads', () => ({Worker:mocks.worker}));
import {listFolderAsync} from '../src/server/fileDialog.ts';

it('times out a blocked directory without duplicating scans and can recover', async () => {
  vi.useFakeTimers();
  const worker = Object.assign(new EventEmitter(), {unref:vi.fn()});
  mocks.worker.mockImplementation(function () { return worker; });
  try {
    const first = expect(listFolderAsync('/slow')).rejects.toThrow('timed out');
    const second = expect(listFolderAsync('/slow')).rejects.toThrow('timed out');
    expect(mocks.worker).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(5000);
    await first; await second;
    const recovered = listFolderAsync('/slow');
    const result = {dir:'/slow', parent:'/',entries:[]};
    worker.emit('message', {result});
    expect(await recovered).toEqual(result);
  } finally { vi.useRealTimers(); }
});
