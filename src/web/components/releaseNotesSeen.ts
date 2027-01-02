/** Whether the user has seen the notes of this version. The notes themselves are a file of their own, read when needed. */
import { useEffect } from 'react';
import { OPEN_KEY, useApp } from '../store.ts';
import { setUiLater } from '../tactics/store.ts';
import { useAppInfo } from './About.tsx';
import type { GuideState } from './Guide.tsx';

let from: string | null | undefined;
/** The version the user had before, when the tab opened by itself after an update (null: unknown, undefined: it did not). */
export const upgradedFrom = (): string | null | undefined => from;

const seenOf = (ui: Record<string, unknown>) => (typeof ui.releaseNotesSeen === 'string' ? ui.releaseNotesSeen : undefined);

/**
 * Whether there is an unread new release (for the badge dot on the "Releases / Patch Notes" tab).
 */
export function useUnseenReleaseNotes(): boolean {
  const settings = useApp((s) => s.settings);
  const info = useAppInfo();
  if (!settings || !info?.version || OPEN_KEY) return false;
  const ui = (settings.ui ?? {}) as Record<string, unknown>;
  if (ui.releaseNotesOff === true) return false;
  return seenOf(ui) !== info.version.split('-')[0];
}

/**
 * Checks once on main window startup whether the user updated to a new version
 * and auto-opens the Patch Notes tab once.
 */
export function useReleaseNotesAutoOpen(onOpen: () => void): void {
  const settings = useApp((s) => s.settings);
  const info = useAppInfo();
  useEffect(() => {
    if (!settings || !info?.version || OPEN_KEY) return;
    const ui = (settings.ui ?? {}) as Record<string, unknown>;
    const seen = seenOf(ui);
    const current = info.version.split('-')[0];
    const off = ui.releaseNotesOff === true;
    if (off || seen === current) return;
    const guide = ui.guide as GuideState | undefined;
    const guideWelcomeDone = Boolean(guide?.off || guide?.seen?.includes('welcome'));
    void import('../../core/releaseNotes.ts').then(({ shouldAutoShowReleaseNotes }) => {
      if (shouldAutoShowReleaseNotes({ appVersion: info.version, seenVersion: seen, isPopup: false, off, guideWelcomeDone })) {
        from = seen ?? null;
        setUiLater({ releaseNotesSeen: current });
        onOpen();
      } else if (!seen && !guideWelcomeDone) {
        setUiLater({ releaseNotesSeen: current });
      }
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [Boolean(settings), info?.version]);
}
