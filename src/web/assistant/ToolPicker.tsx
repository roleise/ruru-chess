import { assistantError } from './assistantText.ts';
import { useEffect, useState } from 'react';
import { Dialog } from '../components/ui.tsx';
import { api } from '../api.ts';
import { L } from '../i18n.ts';

interface Tool {
  name: string;
  labelEl: string;
  labelEn: string;
  tier: string;
  parameters: Record<string, unknown>;
}

export function ToolPicker({ close, insert, execute }: { close: () => void; insert: (name: string) => void; execute: (text: string) => void }) {
  const [query, setQuery] = useState('');
  const [tools, setTools] = useState<Tool[]>([]);
  const [error, setError] = useState('');
  const [results, setResults] = useState<{ names: string[]; method: string; ambiguous: boolean }>();
  const [argumentsByTool, setArguments] = useState<Record<string, string>>({});
  const [searching, setSearching] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    api.get<{ unavailable: boolean; tools: Tool[] }>('/api/assistant/tools?all=1', { signal: controller.signal }).then(
      result => {
        if (controller.signal.aborted) return;
        setTools(result.tools);
        if (result.unavailable) setError(L('Ο ιδιωτικός MCP δεν είναι διαθέσιμος.', 'Private MCP unavailable.'));
      }, err => { if (!controller.signal.aborted) setError(assistantError(err)); });
    return () => controller.abort();
  }, []);
  const label = (tool: Tool) => tool.name.startsWith('mcp_') ? tool.name : L(tool.labelEl, tool.labelEn);
  const filtered = results ? results.names.flatMap(name => tools.filter(tool => tool.name === 'mcp_' + name))
    : tools.filter(tool => (tool.name + ' ' + label(tool)).toLowerCase().includes(query.trim().toLowerCase()));
  const search = async () => {
    setSearching(true);
    setError('');
    try { setResults(await api.post('/api/assistant/tool-search', { query })); }
    catch (error) { setError(assistantError(error)); }
    finally { setSearching(false); }
  };
  const command = (tool: Tool) => 'Werkzeug ' + tool.name + ' ' + (argumentsByTool[tool.name] ?? '{}');
  return <Dialog title={L('Εργαλεία', 'Tools')} onClose={close} width={570}>
    <input type="search" value={query} disabled={searching} onChange={event => { setQuery(event.target.value); setResults(undefined); }} autoFocus
      placeholder={L('Φίλτρο εργαλείων', 'Filter tools')} />
    <button type="button" disabled={searching || !query.trim()} onClick={() => void search()}>
      {L('Αναζήτηση βάσει νοήματος', 'Search by meaning')}
    </button>
    {results && <p>{results.method === 'semantic-hybrid' ? L('Σημασιολογική αναζήτηση', 'Semantic search') :
      L('Αναζήτηση με λέξεις', 'Keyword search')} · {results.names.length}
      {results.ambiguous && ' · ' + L('Επιλέξτε εργαλείο', 'Select a tool')}</p>}
    {error && <span role="alert">{error}</span>}
    <div className="qa-overview">
      {filtered.map(tool => <details key={tool.name}>
        <summary>{label(tool)}{label(tool) !== tool.name && ' · ' + tool.name}</summary>
        <pre>{JSON.stringify(tool.parameters, null, 2)}</pre>
        {tool.name.startsWith('mcp_') && <>
          <label>JSON<textarea rows={4} style={{ display: 'block', width: '100%', fontFamily: 'monospace' }} value={argumentsByTool[tool.name] ?? '{}'}
            onChange={event => setArguments({ ...argumentsByTool, [tool.name]: event.target.value })} /></label>
          <button type="button" onClick={() => { close(); execute(command(tool)); }}>
            {tool.tier === 'confirm' ? L('Αίτημα έγκρισης', 'Request approval') : L('Εκτέλεση', 'Run')}
          </button>
        </>}
        <button type="button" onClick={() => { insert(tool.name.startsWith('mcp_') ? command(tool) : tool.name + ' '); close(); }}>{L('Εισαγωγή', 'Insert')}</button>
      </details>)}
    </div>
  </Dialog>;
}
