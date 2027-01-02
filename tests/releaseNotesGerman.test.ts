import { describe, expect, it } from 'vitest';
import { RELEASE_NOTES } from '../src/core/releaseNotes.ts';
import privateDe from '../src/web/locales/private/de.json';
import de from '../src/web/locales/de.json';
import { L, setLanguage, setLocaleDict } from '../src/web/i18n.ts';

describe('German release notes', () => {
  it('covers the translated versions and keeps the original Greek text', () => {
    const dictionary = { ...de, ...privateDe } as Record<string, string>;
    const visit = (value: unknown) => {
      if (!value || typeof value !== 'object') return;
      if ('el' in value && 'en' in value) {
        const entry = value as { el: string; en: string };
        expect(dictionary[entry.en], entry.en).toBeTruthy();
        setLocaleDict('de', dictionary);
        setLanguage('de');
        expect(L(entry.el, entry.en)).toBe(dictionary[entry.en]);
        setLanguage('el');
        expect(L(entry.el, entry.en)).toBe(entry.el);
        return;
      }
      Object.values(value).forEach(visit);
    };
    for (const note of RELEASE_NOTES) visit(note);
    setLanguage('en');
  });
});
