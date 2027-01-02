import { L } from '../i18n.ts';
import { newTabId, useApp, type Tab } from '../store.ts';

export function openMemory(options: Pick<Extract<Tab, { kind: 'memory' }>, 'difficult' | 'fen' | 'toby'> = {}) {
  useApp.getState().openTab({
    id: newTabId('memory'), kind: 'memory', title: L('Προπόνηση μνήμης', 'Memory training'), ...options
  }, true);
}
