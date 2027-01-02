/**
 * "Sync Lichess / Chess.com" for the "My Games" database: shared by the database toolbar, its Library card,
 * and Settings. The server allows one sync per minute, and its own automatic one counts too: inside that minute
 * it answers `cooldown` and we say so calmly. The button itself never locks and never counts down.
 */
import { useEffect, useState } from 'react';
import { api, onServerEvent } from './api.ts';
import { L } from './i18n.ts';
import { reportError, useApp } from './store.ts';

export interface MyGamesStatus {
  on: boolean;
  at: number | null;
  added: number;
  total: number;
  error: string | null;
  running?: boolean;
  importingHistory?: boolean;
}

/** Setting element ID in Settings (for scrolling into view). */
export const MYGAMES_SETTING_ID = 'setting-mygames';

/** Asks for a sync now and says what came of it (null: the server did not answer). */
export async function syncMyGames(): Promise<MyGamesStatus | null> {
  const { toast } = useApp.getState();
  try {
    const s = await api.post<MyGamesStatus & { cooldown?: boolean }>('/api/mygames/sync', {});
    // new games are announced by the "mygames" event (App)
    if (!s.on) toast(L('Σύνδεσε τον λογαριασμό σου στο Lichess ή Chess.com', 'Connect your Lichess or Chess.com account'));
    else if (s.error) toast(L(`Σφάλμα συγχρονισμού (${s.error}).`, `Sync error (${s.error}).`), 'error');
    else if (s.cooldown) toast(L('Ο έλεγχος έγινε πριν από λίγο. Δοκίμασε ξανά σε ένα λεπτό.', 'Checked a moment ago. Try again in a minute.'));
    else if (!s.added) toast(L('Καμία νέα παρτίδα.', 'No new games.'));
    return s;
  } catch (e) {
    reportError(e);
    return null;
  }
}

export function useMyGamesSync(enabled = true): {
  status: MyGamesStatus | null;
  /** a sync asked from here is under way (the automatic ones run quietly) */
  busy: boolean;
  syncNow: () => void;
  history: (months: number | null) => void;
  stopHistory: () => void;
} {
  const [status, setStatus] = useState<MyGamesStatus | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!enabled) return;
    api
      .get<MyGamesStatus>('/api/mygames')
      .then(setStatus)
      .catch(() => {});
    return onServerEvent('mygamesStatus', (s: MyGamesStatus) => setStatus(s));
  }, [enabled]);

  const syncNow = () => {
    if (busy) return;
    setBusy(true);
    void syncMyGames().then((s) => {
      if (s) setStatus(s);
      setBusy(false);
    });
  };

  /** Starts history import for the chosen period; the server responds immediately and streams progress via mygamesStatus events. */
  const history = (months: number | null) => {
    api.post<MyGamesStatus>('/api/mygames/history', { months }).then(setStatus).catch(reportError);
  };
  /** Stops an active history import cleanly between pages. */
  const stopHistory = () => {
    api.post<MyGamesStatus>('/api/mygames/stop', {}).then(setStatus).catch(reportError);
  };
  return { status, busy, syncNow, history, stopHistory };
}

export const syncLabel = () => L('Συγχρονισμός Lichess / Chess.com', 'Sync Lichess / Chess.com');
