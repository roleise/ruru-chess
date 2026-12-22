/**
 * «Συγχρονισμός Lichess / Chess.com» της βάσης «Οι παρτίδες μου»: κοινό για τη γραμμή εργαλείων της βάσης, την κάρτα της
 * στη Βιβλιοθήκη και τις Ρυθμίσεις. Ο server επιτρέπει έναν συγχρονισμό το λεπτό (`cooldownSec` / `nextAllowedAt`)·
 * εδώ μόνο ο αντίστροφος μετρητής του κουμπιού. Χωρίς username το κλικ ανοίγει τις Ρυθμίσεις στο «Οι παρτίδες μου».
 */
import { useEffect, useState } from 'react';
import { api, onServerEvent } from './api.ts';
import { L, LT } from './i18n.ts';
import { reportError, useApp } from './store.ts';

export interface MyGamesStatus {
  on: boolean;
  at: number | null;
  added: number;
  total: number;
  error: string | null;
  running?: boolean;
  importingHistory?: boolean;
  cooldownSec?: number;
  nextAllowedAt?: number | null;
}

/** Το id της ρύθμισης στις Ρυθμίσεις (για κύλιση ως εκεί). */
export const MYGAMES_SETTING_ID = 'setting-mygames';

/** Ανοίγει τις Ρυθμίσεις και κυλά στη ρύθμιση «Οι παρτίδες μου» (μόλις φανεί). */
export function openMyGamesSettings(): void {
  useApp.getState().openTab({ id: 'settings', kind: 'settings', title: 'Settings' });
  let tries = 0;
  const go = () => {
    const el = document.getElementById(MYGAMES_SETTING_ID);
    if (el) el.scrollIntoView({ block: 'center', behavior: 'smooth' });
    else if (++tries < 20) setTimeout(go, 100);
  };
  setTimeout(go, 50);
}

export function useMyGamesSync(enabled = true): { status: MyGamesStatus | null; busy: boolean; left: number; sync: () => void; syncNow: () => void; history: (months: number | null) => void; stopHistory: () => void } {
  const [status, setStatus] = useState<MyGamesStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!enabled) { setStatus(null); return; }
    let active = true;
    api
      .get<MyGamesStatus>('/api/mygames')
      .then((s) => { if (active) setStatus(s); })
      .catch(() => {});
    const off = onServerEvent('mygamesStatus', (s: MyGamesStatus) => { if (active) setStatus(s); });
    return () => { active = false; off(); };
  }, [enabled]);
  const next = status?.nextAllowedAt ?? 0;
  const left = next > now ? Math.ceil((next - now) / 1000) : 0;
  // ο μετρητής ανανεώνεται κάθε δευτερόλεπτο μόνο όσο μετρά
  useEffect(() => {
    if (!enabled || next <= Date.now()) return;
    const t = setInterval(() => {
      setNow(Date.now());
      if (Date.now() >= next) clearInterval(t);
    }, 1000);
    setNow(Date.now());
    return () => clearInterval(t);
  }, [enabled, next]);

  // Παράκαμψη μόνο του παλιού status μετά από επιτυχή αποθήκευση· το όριο του server ισχύει κανονικά.
  const syncNow = () => {
    setBusy(true);
    api
      .post<MyGamesStatus & { cooldown?: boolean }>('/api/mygames/sync', {})
      .then((s) => {
        setStatus(s);
        // οι νέες τις αναγγέλλει το γεγονός «mygames» (App)· εδώ μόνο το «τίποτα νέο»
        if (!s.cooldown && !s.added && !s.error) useApp.getState().toast(L('Καμία νέα παρτίδα.', 'No new games.'));
        if (s.error) useApp.getState().toast(LT('Σφάλμα συγχρονισμού ({error}).', 'Sync error ({error}).', { error: s.error }), 'error');
      })
      .catch(reportError)
      .finally(() => setBusy(false));
  };
  const sync = () => {
    if (status && !status.on) {
      openMyGamesSettings();
      return;
    }
    syncNow();
  };
  const history = (months: number | null) => { api.post<MyGamesStatus>('/api/mygames/history', { months }).then(setStatus).catch(reportError); };
  const stopHistory = () => { api.post<MyGamesStatus>('/api/mygames/stop', {}).then(setStatus).catch(reportError); };
  return { status, busy: busy || Boolean(status?.running), left, sync, syncNow, history, stopHistory };
}

/** Το κείμενο του κουμπιού: «Συγχρονισμός Lichess / Chess.com» ή, όσο μετρά, «45″». */
export function syncLabel(left: number, short = false): string {
  if (left > 0) return `${left}″`;
  return short ? L('Συγχρονισμός', 'Sync') : L('Συγχρονισμός Lichess / Chess.com', 'Sync Lichess / Chess.com');
}
