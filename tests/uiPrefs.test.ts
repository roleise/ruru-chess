import { describe, expect, it } from 'vitest';
import {
  HIDEABLE_TABS,
  commentColorValue,
  hiddenTabsList,
  hiddenTabsOf,
  notationFontFamily,
  notationPrefsOf,
  shouldOpenInNewWindow,
  uiZoomOf,
  windowPrefsOf,
} from '../src/web/uiPrefs.ts';

describe('uiPrefs', () => {
  it('uiZoomOf clamps and falls back to 100', () => {
    expect(uiZoomOf(undefined)).toBe(100);
    expect(uiZoomOf({})).toBe(100);
    expect(uiZoomOf({ uiZoom: 'bad' })).toBe(100);
    expect(uiZoomOf({ uiZoom: 0 })).toBe(100);
    expect(uiZoomOf({ uiZoom: 50 })).toBe(80);
    expect(uiZoomOf({ uiZoom: 125 })).toBe(125);
    expect(uiZoomOf({ uiZoom: 300 })).toBe(160);
  });

  it('hiddenTabsOf ignores library and unknown tab ids', () => {
    expect([...hiddenTabsOf(undefined)]).toEqual([]);
    expect([...hiddenTabsOf({ hiddenTabs: ['library', 'unknown', 'notes', 'otb'] })]).toEqual(['notes', 'otb']);
    expect(HIDEABLE_TABS).not.toContain('library');
  });

  it('"Play" is hidden only if both "Play a friend" and "Play bots" were hidden', () => {
    expect(HIDEABLE_TABS).not.toContain('bots');
    expect(hiddenTabsOf({ hiddenTabs: ['friend'] }).has('friend')).toBe(false);
    expect(hiddenTabsOf({ hiddenTabs: ['bots'] }).has('friend')).toBe(false);
    expect([...hiddenTabsOf({ hiddenTabs: ['friend', 'otb'] })]).toEqual(['otb']);
    expect([...hiddenTabsOf({ hiddenTabs: ['friend', 'bots', 'otb'] })]).toEqual(['friend', 'otb']);
  });

  it('hiding "Play" in Settings writes both ids, and reads back as hidden', () => {
    expect(hiddenTabsList(new Set(['friend', 'otb']))).toEqual(['friend', 'otb', 'bots']);
    expect(hiddenTabsList(new Set(['otb']))).toEqual(['otb']);
    expect(hiddenTabsList(new Set())).toEqual([]);
    expect(hiddenTabsOf({ hiddenTabs: hiddenTabsList(new Set(['friend'])) }).has('friend')).toBe(true);
  });


  it('notationPrefsOf normalizes font, size, and comment color', () => {
    expect(notationPrefsOf(undefined)).toEqual({ font: 'default', size: 14.5, commentColor: 'default' });
    expect(notationPrefsOf({ notationFont: 'serif', notationSize: 18, commentColor: 'blue' })).toEqual({
      font: 'serif',
      size: 18,
      commentColor: 'blue',
    });
    expect(notationPrefsOf({ notationFont: 'comic', notationSize: 99, commentColor: 'neon' })).toEqual({
      font: 'default',
      size: 14.5,
      commentColor: 'default',
    });
    expect(notationFontFamily('default')).toBeNull();
    expect(notationFontFamily('serif')).toContain('Georgia');
    expect(notationFontFamily('mono')).toContain('monospace');
    expect(commentColorValue('default', false)).toBeNull();
    expect(commentColorValue('blue', false)).toBe('#1d4ed8');
    expect(commentColorValue('blue', true)).toBe('#93c5fd');
  });

  it('windowPrefsOf preserves legacy windows setting and supports split db/game preferences', () => {
    expect(windowPrefsOf(undefined)).toEqual({ db: true, game: true });
    expect(windowPrefsOf({})).toEqual({ db: true, game: true });
    expect(windowPrefsOf({ windows: 'separate' })).toEqual({ db: true, game: true });
    expect(windowPrefsOf({ windows: 'tabs' })).toEqual({ db: false, game: false });
    expect(windowPrefsOf({ windows: 'tabs', windowDb: true })).toEqual({ db: true, game: false });
    expect(windowPrefsOf({ windows: 'separate', windowGame: false })).toEqual({ db: true, game: false });
    expect(windowPrefsOf({ windowDb: false, windowGame: true })).toEqual({ db: false, game: true });
  });

  it('shouldOpenInNewWindow routes db, game, trainer, settings, and library tabs accurately', () => {
    // default: both separate
    expect(shouldOpenInNewWindow('db', undefined, false)).toBe(true);
    expect(shouldOpenInNewWindow('game', undefined, false)).toBe(true);
    expect(shouldOpenInNewWindow('trainer', undefined, false)).toBe(true);
    expect(shouldOpenInNewWindow('settings', undefined, false)).toBe(true);
    expect(shouldOpenInNewWindow('library', undefined, false)).toBe(false);
    expect(shouldOpenInNewWindow('library', undefined, true)).toBe(true);

    // Hekkta workflow: each database in its own window, games as tabs inside that window
    const dbOnly = { windowDb: true, windowGame: false };
    expect(shouldOpenInNewWindow('db', dbOnly, false)).toBe(true);
    expect(shouldOpenInNewWindow('db', dbOnly, true)).toBe(true);
    expect(shouldOpenInNewWindow('game', dbOnly, false)).toBe(false);
    expect(shouldOpenInNewWindow('game', dbOnly, true)).toBe(false);
    expect(shouldOpenInNewWindow('trainer', dbOnly, true)).toBe(false);
    expect(shouldOpenInNewWindow('settings', dbOnly, false)).toBe(true);

    // inverse: databases as tabs, games in separate windows
    const gameOnly = { windowDb: false, windowGame: true };
    expect(shouldOpenInNewWindow('db', gameOnly, false)).toBe(false);
    expect(shouldOpenInNewWindow('game', gameOnly, false)).toBe(true);
    expect(shouldOpenInNewWindow('trainer', gameOnly, false)).toBe(true);

    // all in tabs (legacy and explicit)
    for (const allTabs of [{ windows: 'tabs' }, { windowDb: false, windowGame: false }]) {
      expect(shouldOpenInNewWindow('db', allTabs, false)).toBe(false);
      expect(shouldOpenInNewWindow('game', allTabs, false)).toBe(false);
      expect(shouldOpenInNewWindow('trainer', allTabs, false)).toBe(false);
      expect(shouldOpenInNewWindow('settings', allTabs, false)).toBe(false);
      expect(shouldOpenInNewWindow('library', allTabs, true)).toBe(false);
    }
  });
});
