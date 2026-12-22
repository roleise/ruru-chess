import {afterEach, describe, expect, it, vi} from 'vitest';
import {chesscomJson} from '../src/server/watch.ts';

describe('public Chess.com archive requests',()=>{
  afterEach(()=>{vi.unstubAllGlobals();vi.useRealTimers();});
  it('retries a transient connection failure once inside the provider queue',async()=>{
    vi.useFakeTimers();
    const request=vi.fn().mockRejectedValueOnce(new TypeError('fetch failed')).mockResolvedValueOnce(new Response(JSON.stringify({games:[]}),{status:200}));
    vi.stubGlobal('fetch',request);
    const pending=chesscomJson<{games:unknown[]}>('/player/hikaru/games/2026/12');
    await vi.advanceTimersByTimeAsync(0);
    expect(request).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1000);
    await expect(pending).resolves.toEqual({games:[]});
    expect(request).toHaveBeenCalledTimes(2);
    expect(request.mock.calls[0][0]).toBe(request.mock.calls[1][0]);
  });
  it('does not retry a rate-limited response',async()=>{
    const request=vi.fn().mockResolvedValue(new Response('',{status:429}));
    vi.stubGlobal('fetch',request);
    await expect(chesscomJson('/player/hikaru/games/2026/12')).rejects.toThrow('rate');
    expect(request).toHaveBeenCalledTimes(1);
  });
});
