import { describe, expect, it } from 'vitest';
import { shortcutKey } from '../src/web/commands.ts';

describe('letter shortcuts', () => {
  it('are the same key with a Greek or a Russian keyboard, and with Caps Lock', () => {
    for (const key of ['s', 'S', '\u03C3', '\u03A3', '\u044B']) expect(shortcutKey({ key, code: 'KeyS' })).toBe('s');
    expect(shortcutKey({ key: '\u03C6', code: 'KeyF' })).toBe('f');
  });

  it('follow the letter that is written on a Latin keyboard, not its place', () => {
    expect(shortcutKey({ key: 'z', code: 'KeyY' })).toBe('z');
    expect(shortcutKey({ key: 'a', code: 'KeyQ' })).toBe('a');
    expect(shortcutKey({ key: ',', code: 'KeyM' })).toBe(',');
  });

  it('leave the other keys as they are', () => {
    for (const key of ['ArrowLeft', 'Enter', ' ', '1', '!']) expect(shortcutKey({ key, code: 'X' })).toBe(key);
  });
});
