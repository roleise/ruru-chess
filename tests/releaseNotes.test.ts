import { describe, expect, it } from 'vitest';
import { RELEASE_NOTES, findReleaseNote, latestReleaseVersion, notesSince, shouldAutoShowReleaseNotes } from '../src/core/releaseNotes.ts';

describe('release notes data and auto-show logic', () => {
  it('has complete bilingual (el & en) user-facing notes for 4.1.0, 4.0.0, 3.3.0, 3.2.1, 3.2.0, 3.1.0 and 3.0.0', () => {
    expect(RELEASE_NOTES.length).toBeGreaterThanOrEqual(7);
    expect(latestReleaseVersion()).toBe('4.1.0');
    const seen = new Set<string>();
    for (const r of RELEASE_NOTES) {
      expect(seen.has(r.version)).toBe(false);
      seen.add(r.version);
      expect(r.headline.el.trim().length).toBeGreaterThan(0);
      expect(r.headline.en.trim().length).toBeGreaterThan(0);
      expect(r.subtitle.el.trim().length).toBeGreaterThan(0);
      expect(r.subtitle.en.trim().length).toBeGreaterThan(0);
      // οι μικρές εκδόσεις διορθώσεων (x.y.1, …) έχουν λιγότερες ενότητες
      const patch = !r.version.endsWith('.0');
      expect(r.highlights.length).toBeGreaterThanOrEqual(2);
      expect(r.sections.length).toBeGreaterThanOrEqual(patch ? 1 : 3);
      for (const h of r.highlights) {
        expect(h.title.el && h.title.en && h.desc.el && h.desc.en).toBeTruthy();
      }
      for (const s of r.sections) {
        expect(s.title.el && s.title.en).toBeTruthy();
        expect(s.items.length).toBeGreaterThan(0);
        for (const item of s.items) {
          expect(item.title.el && item.title.en && item.desc.el && item.desc.en).toBeTruthy();
        }
      }
    }
    expect(findReleaseNote('4.1.0').version).toBe('4.1.0');
    expect(findReleaseNote('4.1.0').devNote?.every((p) => p.el.trim() && p.en.trim())).toBe(true);
    expect(findReleaseNote('4.0.0').version).toBe('4.0.0');
    expect(findReleaseNote('4.0.0').devNote?.every((p) => p.el.trim() && p.en.trim())).toBe(true);
    expect(findReleaseNote('3.3.0').version).toBe('3.3.0');
    expect(findReleaseNote('3.3.0').devNote?.every((p) => p.el.trim() && p.en.trim())).toBe(true);
    expect(findReleaseNote('3.2.1').version).toBe('3.2.1');
    expect(findReleaseNote('3.2.0').version).toBe('3.2.0');
    expect(findReleaseNote('3.2.0').sections.flatMap((s) => s.items).filter((i) => i.fromUsers).length).toBe(8);
    expect(findReleaseNote('3.1.0').version).toBe('3.1.0');
    expect(findReleaseNote('3.0.0').version).toBe('3.0.0');
    expect(findReleaseNote('3.1.0-rc1').version).toBe('3.1.0');
    expect(findReleaseNote('9.9.9').version).toBe(latestReleaseVersion());
  });

  it('after an update also lists the versions in between (newest first)', () => {
    const v = (current: string, seen?: string | null) => notesSince(current, seen).map((r) => r.version);
    // από την 3.1.0 στην 3.2.1: και η 3.2.0
    expect(v('3.2.1', '3.1.0')).toEqual(['3.2.0']);
    expect(v('3.2.1', '3.0.0')).toEqual(['3.2.0', '3.1.0']);
    // από την 3.2.0: μόνο η τρέχουσα
    expect(v('3.2.1', '3.2.0')).toEqual([]);
    // άγνωστη προηγούμενη έκδοση: όσες της ίδιας σειράς
    expect(v('3.2.1', undefined)).toEqual(['3.2.0']);
    expect(v('3.2.1', null)).toEqual(['3.2.0']);
    // ίδια ή νεότερη «προηγούμενη» (π.χ. επιστροφή σε παλιότερη): τίποτα
    expect(v('3.2.1', '3.2.1')).toEqual([]);
    expect(v('3.1.0', '3.2.0')).toEqual([]);
    // από την 3.2.0 στην 3.3.0: και η 3.2.1
    expect(v('3.3.0', '3.2.0')).toEqual(['3.2.1']);
    // από την 3.3.0 στην 4.0.0: μόνο η τρέχουσα· από την 3.2.1: και η 3.3.0
    expect(v('4.0.0', '3.3.0')).toEqual([]);
    // από την 4.0.0 στην 4.1.0: μόνο η τρέχουσα· από την 3.3.0: και η 4.0.0
    expect(v('4.1.0', '4.0.0')).toEqual([]);
    expect(v('4.1.0', '3.3.0')).toEqual(['4.0.0']);
  });

  it('auto-shows once after an update and skips popups, already-seen, or brand-new guide runs', () => {
    // αναβάθμιση από παλιότερη έκδοση: ανοίγει 1 φορά
    expect(shouldAutoShowReleaseNotes({ appVersion: '3.1.0', seenVersion: '3.0.0', isPopup: false, guideWelcomeDone: false })).toBe(true);
    // πρώτη φορά χωρίς seenVersion, αλλά ο χρήστης έχει ήδη τελειώσει τον Οδηγό: ανοίγει 1 φορά
    expect(shouldAutoShowReleaseNotes({ appVersion: '3.1.0', seenVersion: undefined, isPopup: false, guideWelcomeDone: true })).toBe(true);
    // brand-new χρήστης με τον Οδηγό ανοιχτό: δεν μπλοκάρει το «Καλώς ήρθες»
    expect(shouldAutoShowReleaseNotes({ appVersion: '3.1.0', seenVersion: undefined, isPopup: false, guideWelcomeDone: false })).toBe(false);
    // ήδη είδε την τρέχουσα έκδοση: δεν ξανανοίγει
    expect(shouldAutoShowReleaseNotes({ appVersion: '3.1.0', seenVersion: '3.1.0', isPopup: false, guideWelcomeDone: true })).toBe(false);
    // δευτερεύον παράθυρο (popup): ποτέ
    expect(shouldAutoShowReleaseNotes({ appVersion: '3.1.0', seenVersion: '3.0.0', isPopup: true, guideWelcomeDone: true })).toBe(false);
    // απενεργοποιημένο (π.χ. e2e): ποτέ
    expect(shouldAutoShowReleaseNotes({ appVersion: '3.1.0', seenVersion: '3.0.0', isPopup: false, off: true, guideWelcomeDone: true })).toBe(false);
  });
});
