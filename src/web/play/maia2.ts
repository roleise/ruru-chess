/**
 * "Human play" pack (Maia-2) on the server: status, download, cancel and removal, shared across all windows.
 * With it the owls play like people. It comes with the app, or by itself the first time an owl is about to play.
 */
import { useEffect, useState } from 'react';
import { api, onServerEvent, type Settings } from '../api.ts';

export interface Maia2Status {
  installed: boolean;
  /** it came with the app: nothing to download or remove */
  bundled: boolean;
  /** size of the download */
  bytes: number;
  state: { status: 'downloading' | 'installing' | 'done' | 'error' | 'cancelled'; got: number; total: number; error?: string } | null;
}

let cache: Maia2Status | null = null;
let first: Promise<void> | null = null;
const subs = new Set<(s: Maia2Status) => void>();

function publish(s: Maia2Status): void {
  cache = s;
  for (const f of subs) f(s);
}

function ensure(): Promise<void> {
  if (!first) {
    onServerEvent('maia2', publish);
    first = api
      .get<Maia2Status>('/api/maia2')
      .then(publish)
      .catch(() => {
        first = null;
      });
  }
  return first;
}

/** Status of the pack (null until the server responds). */
export function useMaia2(): Maia2Status | null {
  const [s, setS] = useState<Maia2Status | null>(cache);
  useEffect(() => {
    void ensure();
    subs.add(setS);
    if (cache) setS(cache);
    return () => {
      subs.delete(setS);
    };
  }, []);
  return s;
}

/** Is it installed? Asked before every move of an owl. */
export async function hasMaia2(): Promise<boolean> {
  if (!cache) await ensure();
  return cache?.installed ?? false;
}

let tried = false;
/** Downloads the pack if it is missing, once. Not when automatic downloads are off, or after the user has said no. */
export async function fetchMaia2(s: Settings | null): Promise<void> {
  if (tried || !s || s.updateCheck === false || s.autoUpdate === false || (s.ui as { noHumanPack?: boolean } | undefined)?.noHumanPack) return;
  tried = true;
  await ensure();
  if (cache && !cache.installed && !cache.state) await installMaia2().catch(() => {});
}

export const installMaia2 = () => api.post<Maia2Status>('/api/maia2/install', {}).then(publish);
export const cancelMaia2 = () => api.post('/api/maia2/cancel', {});
export const removeMaia2 = () => api.del<Maia2Status>('/api/maia2').then(publish);
