/**
 * Automatic saving in the app (Settings → Databases & Online services, on by default): finished friend games
 * and shared analyses go to one database game per key (core/autosave.ts, server route /api/autosave).
 */
import type { AutoSaved } from '../core/autosave.ts';
import { ApiError, api } from './api.ts';
import { L } from './i18n.ts';
import { useApp } from './store.ts';

export const autoSaveOn = (ui: Record<string, unknown> | null | undefined): boolean => ui?.autoSave !== false;

/** The game this key already points to, if any. */
export const savedFor = (key: string): Promise<AutoSaved | null> => api.get<{ saved: AutoSaved | null }>(`/api/autosave?key=${encodeURIComponent(key)}`).then((r) => r.saved);

/**
 * Saves (or updates) the game for `key`, refreshes the library and shows where it went. `dbId`: database picked
 * with Save; otherwise the one in Settings or "My Games". `quiet`: no message, also on failure.
 */
export async function saveFor(key: string, pgn: string, opts: { dbId?: string; auto?: boolean; quiet?: boolean } = {}): Promise<AutoSaved | null> {
  const app = useApp.getState();
  try {
    const r = await api.post<AutoSaved & { updated: boolean }>('/api/autosave', { key, pgn, ...(opts.dbId ? { dbId: opts.dbId } : {}) });
    await app.refreshLibrary().catch(() => {});
    if (opts.quiet) return r;
    const name = useApp.getState().library.find((d) => d.id === r.dbId)?.name ?? '';
    app.toast(`${opts.auto ? L('Αποθηκεύτηκε αυτόματα στη βάση:', 'Saved automatically to:') : L('Αποθηκεύτηκε στη βάση:', 'Saved to:')} ${name}`, 'ok');
    return r;
  } catch (e) {
    if (opts.quiet) return null;
    const nodb = e instanceof ApiError && e.status === 409;
    app.toast(
      nodb
        ? L('Η αυτόματη αποθήκευση δεν βρήκε βάση. Διάλεξε μία στις Ρυθμίσεις.', 'Automatic saving found no database. Pick one in Settings.')
        : L('Η αποθήκευση απέτυχε.', 'Saving failed.'),
      'error',
    );
    return null;
  }
}

/** While the window closes: the request has to leave without waiting for an answer (keepalive, up to 64 KB). */
export function sendOnExit(method: 'POST' | 'PUT', url: string, body: unknown): void {
  void fetch(url, { method, keepalive: true, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }).catch(() => {});
}
