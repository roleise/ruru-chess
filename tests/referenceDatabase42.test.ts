import { createElement } from 'react';
import { START_FEN } from '../src/core/chess.ts';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { DbInfo, JobInfo } from '../src/web/api.ts';
import { referenceDatabase } from '../src/web/referenceDatabase.ts';
import { BarChart } from '../src/web/components/BarChart.tsx';
import { TreePanel } from '../src/web/components/TreePanel.tsx';
import { loadLanguage, setLanguage } from '../src/web/i18n.ts';

const state = vi.hoisted(() => ({ library: [] as DbInfo[], settings: null, saveSettings: () => {} }));
vi.mock('../src/web/components/DbTools.tsx', () => ({ ReindexDialog: () => null }));
vi.mock('../src/web/store.ts', () => ({ useApp: (select: (value: typeof state) => unknown) => select(state), reportError: () => {} }));

const database = (id: string, games: number, kind?: string): DbInfo => ({
  id, name: id, games, file: '', kind: 'user', size: 0, indexStale: false, created: 0,
  busy: kind ? { kind } as JobInfo : null,
});
afterEach(() => setLanguage('en'));

describe('4.2 reference database selection', () => {
  it('keeps the selected database while its index is rebuilding', () => {
    const dbs = [database('small', 10, 'index'), database('large', 100)];
    expect(referenceDatabase(dbs, 'small')).toBe('small');
    expect(referenceDatabase(dbs, null)).toBe('large');
    expect(referenceDatabase([dbs[0]], null)).toBe('small');
  });
  it('does not automatically select a database being converted or an empty database', () => {
    const dbs = [database('convert', 1000, 'convert'), database('empty', 0), database('available', 4)];
    expect(referenceDatabase(dbs, 'missing')).toBe('available');
    expect(referenceDatabase([dbs[0], dbs[1]], null)).toBeNull();
    expect(referenceDatabase(dbs, 'convert')).toBe('convert');
  });
  it('shows an indexing selected database in the reference selector', async () => {
    const prior = state.library;
    try {
      state.library = [database('IndexTest', 10, 'index'), database('Available', 100)];
      await loadLanguage('de');
      const html = renderToStaticMarkup(createElement(TreePanel, { fen: START_FEN, style: 'letters', dbId: 'IndexTest', onDbChange: () => {}, onPlay: () => {} }));
      expect(html).toContain('value="IndexTest" selected');
      expect(html).toContain('Indizierung…');
      expect(html).toContain('Available');
    } finally { state.library = prior; }
  });
  it('localizes a dynamic chart maximum and retains the Greek original', async () => {
    const props = { title: 'Test', orientation: 'vertical' as const, bars: [{ label: 'A', value: 42 }] };
    await loadLanguage('de');
    expect(renderToStaticMarkup(createElement(BarChart, props))).toContain('Höchstwert: 42');
    await loadLanguage('el');
    expect(renderToStaticMarkup(createElement(BarChart, props))).toContain('Μέγιστο: 42');
  });
});
