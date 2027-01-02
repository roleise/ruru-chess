import type { QueueSource } from '../../core/assistant/types.ts';
import { L } from '../i18n.ts';
import { newTabId, useApp } from '../store.ts';

export function openAnalysisQueue(selection?: QueueSource[]) {
  const app = useApp.getState();
  const existing = app.tabs.find(tab => tab.kind === 'analysisQueue');
  if (existing && !selection) {
    app.activate(existing.id);
    return;
  }
  app.openTab({ id: newTabId('queue'), kind: 'analysisQueue', title: L('Ουρά ανάλυσης', 'Analysis queue'), selection }, true);
}
