import { EventEmitter } from 'node:events';
import { fork } from 'node:child_process';
import { afterEach, expect, it, vi } from 'vitest';
import { DiagramNet } from '../src/server/books/diagramnet.ts';

vi.mock('node:child_process', () => ({ fork: vi.fn() }));
const image = { w: 4, h: 4, px: new Uint8Array(16) };
function helper() {
  const p = Object.assign(new EventEmitter(), {
    exitCode: null as number | null, send: vi.fn(),
    kill: vi.fn((_signal?: string) => { p.exitCode = 1; p.emit('exit', 1); return true; }),
  });
  return p;
}
afterEach(() => { vi.useRealTimers(); vi.mocked(fork).mockReset(); });

it('settles every pending crop on timeout, reports the error and restarts without accepting retired replies', async () => {
  vi.useFakeTimers();
  const children: ReturnType<typeof helper>[] = [];
  vi.mocked(fork).mockImplementation(() => {
    const p = helper(); children.push(p); return p as unknown as ReturnType<typeof fork>;
  });
  const net = new DiagramNet('/tmp/model.js', { timeoutMs: 100 });
  const error = vi.fn();
  const first = net.read(image, error);
  const second = net.read(image, error);
  await vi.advanceTimersByTimeAsync(100);
  expect(await first).toBeNull();
  expect(await second).toBeNull();
  expect(error).toHaveBeenCalledTimes(2);
  expect(error.mock.calls[0][0]).toMatch(/timed out/);
  expect(children[0].kill).toHaveBeenCalledWith('SIGKILL');
  const next = net.read(image);
  const id = children[1].send.mock.calls[0][0].id;
  children[0].emit('message', { id, ok: true, placement: 'stale' });
  children[0].emit('exit', 1);
  children[1].emit('message', { id, ok: true, placement: '4k3/8/8/8/8/8/8/4K3', confidence: 0.9 });
  expect(await next).toMatchObject({ placement: '4k3/8/8/8/8/8/8/4K3' });
  net.close();
  expect(vi.getTimerCount()).toBe(0);
});

it('closing resolves pending work immediately and never restarts a cancelled worker', async () => {
  vi.useFakeTimers();
  const p = helper(); vi.mocked(fork).mockReturnValue(p as unknown as ReturnType<typeof fork>);
  const net = new DiagramNet('/tmp/model.js');
  const error = vi.fn();
  const result = net.read(image, error);
  net.close();
  expect(await result).toBeNull();
  expect(await net.read(image)).toBeNull();
  expect(error).not.toHaveBeenCalled();
  expect(fork).toHaveBeenCalledTimes(1);
  expect(vi.getTimerCount()).toBe(0);
});
