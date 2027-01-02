import { describe, expect, it } from 'vitest';
import { boardFrameOf, isDarkUiTheme, isPatternTheme, PATTERN_THEMES, snowOf, themeOf } from '../src/core/uiThemes.ts';

describe('themes', () => {
  it('identifies dark and pattern themes and falls back safely', () => {
    expect(isDarkUiTheme('light')).toBe(false);
    expect(isDarkUiTheme('dark')).toBe(true);
    expect(isDarkUiTheme('black')).toBe(true);
    expect(themeOf({ theme: 'black' })).toBe('black');
    expect(isPatternTheme('black')).toBe(false);
    for (const p of PATTERN_THEMES) {
      expect(isPatternTheme(p)).toBe(true);
      expect(isDarkUiTheme(p)).toBe(true);
      expect(themeOf({ theme: p })).toBe(p);
    }
    expect(isPatternTheme('dark')).toBe(false);
    expect(themeOf(undefined)).toBe('light');
    expect(themeOf({ theme: 'system' })).toBe('light');
    expect(themeOf({ theme: 'christmas' })).toBe('christmas');
    expect(themeOf({ theme: 'unknown' })).toBe('light');
    expect(boardFrameOf(undefined)).toBe('none');
    expect(boardFrameOf({ boardFrame: 'wood' })).toBe('wood');
    expect(boardFrameOf({ boardFrame: 'evergreen' })).toBe('evergreen');
    expect(boardFrameOf({ theme: 'christmas' })).toBe('evergreen');
    expect(boardFrameOf({ theme: 'christmas', boardFrame: 'none' })).toBe('none');
    expect(boardFrameOf({ boardFrame: 'unknown' })).toBe('none');
    expect(snowOf(undefined)).toBe(false);
    expect(snowOf({ theme: 'christmas' })).toBe(true);
    expect(snowOf({ theme: 'christmas', snow: false })).toBe(false);
    expect(snowOf({ theme: 'argyle', snow: true })).toBe(true);
  });
});
