import { L } from '../i18n.ts';
import { newTabId, useApp } from '../store.ts';
import { useAssistantStore } from './store.ts';

export function openPersonalBook(fen?: string, names?: string[]) {
  useAssistantStore.getState().closeDock();
  const app = useApp.getState();
  const existing = app.tabs.find(tab => tab.kind === 'personalBook' && tab.fen === fen && !names);
  app.openTab(existing ?? { id: newTabId('book'), kind: 'personalBook', fen, names,
    title: L('Προσωπικό βιβλίο ανοιγμάτων', 'Personal opening book') }, true);
}
