import type { ComparisonRequest, ComparisonSource, PlanReplies, PlanSelection } from '../../core/assistant/types.ts';
import { L } from '../i18n.ts';
import { newTabId, useApp } from '../store.ts';
import { useAssistantStore } from './store.ts';

export type PlanLaunch = ComparisonRequest & {
  replies?: PlanReplies;
  selected?: PlanSelection;
  initialCommand?: import('../../core/assistant/voiceChess.ts').StudyCommand;
};

export function openComparison(source?: ComparisonSource, ply?: number, plan?: PlanLaunch, search = false, view?: 'tree' | 'book' | 'overview', mode?: 'pressure' | 'evaluation') {
  useAssistantStore.getState().closeDock();
  const app = useApp.getState();
  const existing = app.tabs.find(tab => tab.kind === 'comparison' && !source && !search);
  if (existing) {
    app.openTab(existing, true);
    return;
  }
  app.openTab({
    id: newTabId('comparison'), kind: 'comparison', source, ply, plan, study: search, view, mode,
    title: view ? L('Επισκόπηση παρτίδας', 'Game overview') : search ? L('Αναζήτηση παρτίδων', 'Game search') : L('Σύγκριση κινήσεων', 'Move comparison'),
  }, true);
}
