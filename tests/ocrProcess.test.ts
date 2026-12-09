import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { spawn } from 'node:child_process';
import { afterEach, expect, it, vi } from 'vitest';
import { SystemOcr } from '../src/server/books/ocr.ts';

vi.mock('node:child_process', () => ({ spawn: vi.fn() }));

function helper() {
  const p = Object.assign(new EventEmitter(), {
    stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(),
    exitCode: null as number | null,
    kill: vi.fn((_signal?: string) => { p.exitCode = 1; p.emit('exit', 1); return true; }),
  });
  return p;
}
afterEach(() => { vi.useRealTimers(); vi.mocked(spawn).mockReset(); });

it('times out a page, retires the FIFO helper and restarts for the next page without accepting stale replies', async () => {
  vi.useFakeTimers();
  const children: ReturnType<typeof helper>[] = [];
  vi.mocked(spawn).mockImplementation(() => {
    const p = helper(); children.push(p);
    queueMicrotask(() => p.stdout.write('{"pages":2,"lang":"en"}\n'));
    return p as unknown as ReturnType<typeof spawn>;
  });
  const ocr = new SystemOcr(null, 'en', { timeoutMs: 100 });
  await ocr.ready;
  const first = ocr.ocr(1, '/tmp/page.bmp');
  const second = ocr.ocr(2, '/tmp/page.bmp');
  await vi.advanceTimersByTimeAsync(100);
  expect((await first).error).toMatch(/page 1.*timed out/);
  expect(children[0].kill).toHaveBeenCalledWith('SIGKILL');
  expect(children).toHaveLength(2);
  children[0].stdout.write('{"page":1,"w":999,"h":999,"lines":[]}\n');
  children[0].emit('exit', 1);
  children[1].stdout.write('{"page":2,"w":80,"h":90,"lines":[]}\n');
  expect(await second).toMatchObject({ page: 2, w: 80, h: 90 });
  ocr.close();
  expect(vi.getTimerCount()).toBe(0);
});

it('bounds startup and settles pending requests immediately when cancelled', async () => {
  vi.useFakeTimers();
  const p = helper();
  vi.mocked(spawn).mockReturnValue(p as unknown as ReturnType<typeof spawn>);
  const ocr = new SystemOcr(null, 'en', { startupTimeoutMs: 100 });
  const startup = expect(ocr.ready).rejects.toThrow(/startup.*timed out/);
  await vi.advanceTimersByTimeAsync(100);
  await startup;
  expect(p.kill).toHaveBeenCalledWith('SIGKILL');
  ocr.close();
  expect((await ocr.ocr(1, '/tmp/page.bmp')).error).toMatch(/closed/);
  expect(vi.getTimerCount()).toBe(0);
});

it('cancels a request and queued requests without waiting for their deadlines', async () => {
  vi.useFakeTimers();
  const p = helper();
  vi.mocked(spawn).mockReturnValue(p as unknown as ReturnType<typeof spawn>);
  const ocr = new SystemOcr(null);
  p.stdout.write('{"pages":2}\n');
  await ocr.ready;
  const a = ocr.ocr(1, '/tmp/page.bmp');
  const b = ocr.ocr(2, '/tmp/page.bmp');
  await vi.advanceTimersByTimeAsync(0);
  ocr.kill();
  expect((await a).error).toMatch(/closed/);
  expect((await b).error).toMatch(/closed/);
  expect(spawn).toHaveBeenCalledTimes(1);
  expect(vi.getTimerCount()).toBe(0);
});
