import { useEffect, useState } from 'react';
import { Download } from 'lucide-react';
import { tobyDefaults, tobyPlatforms, type TobyPlatform } from '../../core/toby.ts';
import { api, onServerEvent, type EngineConfig } from '../api.ts';
import { L } from '../i18n.ts';
import { reportError } from '../store.ts';
import { NumberInput } from './ui.tsx';

const platforms = { windows: 'Windows', macos: 'macOS · Apple Silicon', linux: 'Linux' };
type InstallState = {
  status: 'downloading' | 'installing' | 'done' | 'error';
  got: number;
  total: number;
  version?: string;
  upToDate?: boolean;
  error?: string;
};

export function TobySettings({ engine, save }: {
  engine?: EngineConfig;
  save: (options: EngineConfig['options']) => void;
}) {
  const [loading, setLoading] = useState<TobyPlatform>();
  const [version, setVersion] = useState('');
  const [platform, setPlatform] = useState<TobyPlatform>();
  const [state, setState] = useState<InstallState | null>(null);
  const options = { ...tobyDefaults, ...engine?.options };
  useEffect(() => {
    const request = new AbortController();
    api.get<{ platform?: TobyPlatform; state: InstallState | null }>('/api/toby', { signal: request.signal })
      .then(data => { setPlatform(data.platform); setState(data.state); })
      .catch(() => {});
    const off = onServerEvent('tobyDownload', setState);
    return () => { request.abort(); off(); };
  }, []);
  const installing = state?.status === 'downloading' || state?.status === 'installing';
  const install = () => api.post<InstallState>('/api/toby/install').then(setState).catch(reportError);
  const status = state?.status === 'downloading'
    ? L('Λήψη', 'Downloading') + '… ' + (state.total ? Math.round(100 * state.got / state.total) + '%' : '')
    : state?.status === 'installing' ? L('Εγκατάσταση…', 'Installing…')
    : state?.status === 'done' ? 'Toby ' + state.version + ' · ' + (state.upToDate ? L('Ενημερωμένο', 'Up to date') : L('Εγκαταστάθηκε', 'Installed'))
    : '';
  const download = async (platform: TobyPlatform) => {
    setLoading(platform);
    setVersion('');
    try {
      const release = await api.post<{ version: string }>('/api/toby/download/' + platform);
      setVersion(platforms[platform] + ' · Toby ' + release.version);
    } catch (error) {
      reportError(error);
    } finally {
      setLoading(undefined);
    }
  };
  return <div className="toby-settings">
    <strong>Toby · {L('Πιθανότητες κινήσεων', 'Move probabilities')}</strong>
    {platform && <div className="row gap wrap">
      <button className={engine ? '' : 'primary'} disabled={installing} onClick={install}>
        <Download size={15} /> {engine ? L('Ενημέρωση Toby', 'Update Toby') : L('Εγκατάσταση Toby', 'Install Toby')}
      </button>
      <span className="muted small" role="status">{status}</span>
      {state?.status === 'error' && <span className="error-text small" role="alert">{state.error}</span>}
    </div>}
    <div className="row gap wrap">
      {tobyPlatforms.map(platform => <button key={platform} disabled={!!loading || installing} onClick={() => void download(platform)}>
        <Download size={15} /> {platforms[platform]}
      </button>)}
      <span className="muted small" role="status">
        {loading ? L('Έλεγχος έκδοσης…', 'Checking release…') : version || L('Λήψη της τελευταίας έκδοσης', 'Download the latest release')}
      </span>
    </div>
    {engine && <div className="row gap wrap">
      {(['White Rating', 'Black Rating'] as const).map(key => (
        <label key={key}>{key === 'White Rating' ? L('Έλο λευκών', 'White rating') : L('Έλο μαύρων', 'Black rating')}
          <NumberInput min={1} max={3600} value={Number(options[key])} onChange={value => save({ ...options, [key]: value })} />
        </label>
      ))}
      <label>{L('Χρόνος σκέψης', 'Time control')}
        <select value={String(options['Time Control'])} onChange={e => save({ ...options, 'Time Control': e.target.value })}>
          <option value="Classical">{L('Κλασικό', 'Classical')}</option>
          <option value="Rapid">Rapid</option>
          <option value="Blitz">Blitz</option>
        </select>
      </label>
      <label>{L('Πηγή αξιολόγησης', 'Rating source')}
        <select value={String(options['Rating Source'])} onChange={e => save({ ...options, 'Rating Source': e.target.value })}>
          {['FIDE', 'Lichess Classical', 'Lichess Rapid', 'Lichess Blitz', 'Lichess Bullet', 'Chess.com Rapid', 'Chess.com Blitz'].map(name => <option key={name}>{name}</option>)}
        </select>
      </label>
    </div>}
  </div>;
}
