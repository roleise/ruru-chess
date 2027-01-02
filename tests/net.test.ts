import { describe, expect, it } from 'vitest';
import { NO_ANSWER, netError } from '../src/server/net.ts';

describe('what the user reads when a site does not answer', () => {
  it('puts the errors of the connection in words', () => {
    expect(netError(new TypeError('fetch failed')).message).toBe(NO_ANSWER);
    expect(netError(new TypeError('terminated')).message).toBe(NO_ANSWER);
    expect(netError(new DOMException('The operation was aborted due to timeout', 'TimeoutError')).message).toBe(NO_ANSWER);
  });

  it('leaves every other error as it is, also a cancel of the user', () => {
    const own = new Error('Ακυρώθηκε');
    expect(netError(own)).toBe(own);
    const cancel = new DOMException('This operation was aborted', 'AbortError');
    expect(netError(cancel)).toBe(cancel);
    const bug = new TypeError('x is not a function');
    expect(netError(bug)).toBe(bug);
  });
});
