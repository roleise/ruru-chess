/**
 * Settings -> AI Assistant (100% opt-in, BYOK or local Ollama/LM Studio).
 * SECURITY: Never fetches or displays stored API keys (only `hasKey` + `keyLast4`, Change/Delete only!).
 * Supports free-form model IDs, presets and locally installed chat models.
 */
import { useCallback, useEffect, useState } from 'react';
import { Check, Download, Loader2, Mic, PlugZap, RefreshCw, ShieldCheck, Trash2, X } from 'lucide-react';
import {
  ASSISTANT_PROVIDERS,
  providerPreset,
  type AssistantProviderId,
  type AssistantPublicConfig,
} from '../../core/assistant/types.ts';
import { api, onServerEvent } from '../api.ts';
import { Field } from '../components/ui.tsx';
import { L } from '../i18n.ts';
import { reportError, useApp } from '../store.ts';
import { useAssistantStore } from './store.ts';
import { useLocalModels } from './useLocalModels.ts';
import './assistant.css';

interface WhisperModelInfo {
  id: 'small' | 'turbo';
  labelEl: string;
  labelEn: string;
  descEl: string;
  descEn: string;
  sizeMb: number;
  installed: boolean;
}

const whisperWarnings: Record<string, string> = {
  'CMake is missing. Install CMake to build whisper-server.': 'Λείπει το CMake. Εγκαταστήστε το για τη μεταγλώττιση του whisper-server.',
  'Apple Command Line Tools are missing. Run xcode-select --install.': 'Λείπουν τα εργαλεία της Apple. Εκτελέστε xcode-select --install.',
  'Apple Command Line Tools or the macOS SDK are unavailable. Check xcode-select.': 'Τα εργαλεία της Apple ή το macOS SDK δεν είναι διαθέσιμα. Ελέγξτε το xcode-select.',
  'An executable whisper-server is required for this platform.': 'Απαιτείται εκτελέσιμο whisper-server για αυτή την πλατφόρμα.',
  'Not enough free space for Whisper.': 'Δεν υπάρχει αρκετός ελεύθερος χώρος για το Whisper.',
  'Whisper model verification failed.': 'Αποτυχία επαλήθευσης του μοντέλου Whisper.',
  'Whisper source verification failed.': 'Αποτυχία επαλήθευσης του πηγαίου κώδικα του Whisper.',
  'Whisper server package verification failed.': 'Αποτυχία επαλήθευσης του πακέτου whisper-server.',
  'Voice input requires microphone access.': 'Απαιτείται πρόσβαση στο μικρόφωνο για φωνητική εισαγωγή.',
};

interface WhisperStatusPayload {
  supported: boolean;
  warnings?: string[];
  binaryInstalled: boolean;
  installedModels: Array<'small' | 'turbo'>;
  activeModel: 'small' | 'turbo' | null;
  ready: boolean;
  running: boolean;
  download: {
    status: 'downloading_bin' | 'extracting' | 'building' | 'downloading_model' | 'done' | 'error' | 'cancelled';
    model: 'small' | 'turbo';
    got: number;
    total: number;
    error?: string;
  } | null;
  models: WhisperModelInfo[];
}

export function AssistantSettings() {
  const toast = useApp((s) => s.toast);
  const [cfg, setCfg] = useState<AssistantPublicConfig | null>(null);
  const [provider, setProvider] = useState<AssistantProviderId>('gemini');
  const [model, setModel] = useState('gemini-3.5-flash-lite');
  const [baseUrl, setBaseUrl] = useState('https://generativelanguage.googleapis.com');
  const enabled = useAssistantStore((s) => s.enabled);

  // Write-only API key input (NEVER prefilled with stored secret, NEVER has a "Show" button!)
  const [newKey, setNewKey] = useState('');
  const [editingKey, setEditingKey] = useState(false);

  const local = useLocalModels(provider, baseUrl, enabled);
  const [geminiModels, setGeminiModels] = useState<string[]>([]);
  const [modelsError, setModelsError] = useState<string | null>(null);
  const [loadingModels, setLoadingModels] = useState(false);
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<{ ok: boolean; latencyMs?: number; error?: string } | null>(null);
  const [whisper, setWhisper] = useState<WhisperStatusPayload | null>(null);
  const [whisperBusy, setWhisperBusy] = useState(false);

  const loadConfig = useCallback(async () => {
    try {
      const r = await api.get<{ config: AssistantPublicConfig; ready: boolean }>('/api/assistant/config');
      setCfg(r.config);
      setProvider(r.config.provider);
      setModel(r.config.model);
      setBaseUrl(r.config.baseUrl);
    } catch {
      // Ignore transient load error
    }
  }, []);

  const loadWhisper = useCallback(async () => {
    try {
      const st = await api.get<WhisperStatusPayload>('/api/assistant/whisper/status');
      setWhisper(st);
    } catch {
      // ignore
    }
  }, []);

  useEffect(() => {
    void loadConfig();
    void loadWhisper();
    return onServerEvent('whisperStatus', (st: WhisperStatusPayload) => {
      if (st) setWhisper(st);
    });
  }, [loadConfig, loadWhisper]);

  const fetchGeminiModels = useCallback(async (draftKey?: string, silent = false) => {
    setLoadingModels(true);
    if (!silent) setModelsError(null);
    try {
      const r = await api.post<{ ok: boolean; models: string[]; error?: string }>('/api/assistant/gemini-models', {
        ...(draftKey?.trim() ? { apiKey: draftKey.trim() } : {}),
      });
      setGeminiModels(r.models ?? []);
      if (!r.ok && r.error && !silent) setModelsError(r.error);
    } catch (err) {
      setGeminiModels([]);
      if (!silent) setModelsError((err as Error).message);
    } finally {
      setLoadingModels(false);
    }
  }, []);

  const hasStoredKeyForActive = Boolean(cfg && cfg.provider === provider && cfg.hasKey);

  useEffect(() => {
    if (enabled && provider === 'gemini' && hasStoredKeyForActive) {
      void fetchGeminiModels(undefined, true);
    }
  }, [enabled, provider, hasStoredKeyForActive, fetchGeminiModels]);

  const preset = providerPreset(provider);
  const modelOptions =
    local.local && local.models.length > 0
      ? local.models
      : provider === 'gemini' && geminiModels.length > 0
        ? geminiModels
        : [...preset.models];

  const handleProviderChange = (next: AssistantProviderId) => {
    const p = providerPreset(next);
    setProvider(next);
    setModel(p.defaultModel);
    setBaseUrl(p.defaultBaseUrl);
    setNewKey('');
    setEditingKey(false);
    setTestResult(null);
    setModelsError(null);
  };

  /** One click shows the Assistant everywhere, one click takes it away. */
  const switchOn = (on: boolean) =>
    api.post('/api/assistant/config', { enabled: on }).then(() => {
      useAssistantStore.setState({ enabled: on });
      useAssistantStore.getState().bumpConfig();
    }, reportError);

  const handleSave = async (extra?: { clearKey?: boolean }) => {
    if (saving) return;
    setSaving(true);
    setTestResult(null);
    try {
      const payload: Record<string, unknown> = {
        provider,
        model: model.trim() || preset.defaultModel,
        ...(preset.needsBaseUrl ? { baseUrl: baseUrl.trim() || preset.defaultBaseUrl } : {}),
      };
      if (extra?.clearKey) {
        payload.clearKey = true;
      } else if (newKey.trim()) {
        payload.apiKey = newKey.trim();
      }
      const r = await api.post<{ config: AssistantPublicConfig; ready: boolean }>('/api/assistant/config', payload);
      setCfg(r.config);
      setModel(r.config.model);
      setBaseUrl(r.config.baseUrl);
      setNewKey('');
      setEditingKey(false);
      useAssistantStore.getState().bumpConfig();
      toast(L('Αποθηκεύτηκαν οι ρυθμίσεις του Βοηθού AI.', 'AI Assistant settings saved.'), 'ok');
    } catch (err) {
      reportError(err);
    } finally {
      setSaving(false);
    }
  };

  const handleTest = async () => {
    if (testing) return;
    setTesting(true);
    setTestResult(null);
    try {
      const r = await api.post<{ ok: boolean; latencyMs: number; error?: string }>('/api/assistant/test', {
        provider,
        model: model.trim() || preset.defaultModel,
        ...(preset.needsBaseUrl ? { baseUrl: baseUrl.trim() || preset.defaultBaseUrl } : {}),
        ...(newKey.trim() ? { apiKey: newKey.trim() } : {}),
      });
      setTestResult(r);
    } catch (err) {
      setTestResult({ ok: false, error: (err as Error).message });
    } finally {
      setTesting(false);
    }
  };

  const handleInstallWhisper = async (modelId: 'small' | 'turbo') => {
    setWhisperBusy(true);
    try {
      const st = await api.post<WhisperStatusPayload>('/api/assistant/whisper/install', { model: modelId });
      setWhisper(st);
    } catch (err) {
      reportError(err);
    } finally {
      setWhisperBusy(false);
    }
  };

  const handleSelectWhisper = async (modelId: 'small' | 'turbo') => {
    setWhisperBusy(true);
    try {
      const st = await api.post<WhisperStatusPayload>('/api/assistant/whisper/select', { model: modelId });
      setWhisper(st);
      useAssistantStore.getState().bumpConfig();
      toast(L('Άλλαξε το ενεργό μοντέλο Whisper.', 'Active Whisper model updated.'), 'ok');
    } catch (err) {
      reportError(err);
    } finally {
      setWhisperBusy(false);
    }
  };

  const handleCancelWhisper = async () => {
    try {
      const st = await api.post<WhisperStatusPayload>('/api/assistant/whisper/cancel', {});
      setWhisper(st);
    } catch {
      // ignore
    }
  };

  const handleUninstallWhisper = async () => {
    setWhisperBusy(true);
    try {
      const st = await api.del<WhisperStatusPayload>('/api/assistant/whisper');
      setWhisper(st);
      useAssistantStore.getState().bumpConfig();
      toast(L('Αφαιρέθηκε το τοπικό Whisper.', 'Local Whisper removed.'), 'info');
    } catch (err) {
      reportError(err);
    } finally {
      setWhisperBusy(false);
    }
  };

  const dl = whisper?.download ?? null;
  const isDownloadingWhisper = Boolean(
    dl && (dl.status === 'downloading_bin' || dl.status === 'extracting' || dl.status === 'building' || dl.status === 'downloading_model'),
  );
  const dlPct = dl && dl.total > 0 ? Math.min(100, Math.round((dl.got / dl.total) * 100)) : 0;

  const onOff = (
    <label className="rw-chk">
      <input type="checkbox" checked={enabled} onChange={(e) => void switchOn(e.target.checked)} />
      <span>{L('Ενεργοποίηση Βοηθού AI (Ruru Assistant)', 'Enable AI Assistant (Ruru Assistant)')}</span>
    </label>
  );
  if (!enabled) {
    return (
      <div className="ras-box">
        {onOff}
        <p className="muted small" style={{ margin: 0 }}>
          {L('Όσο είναι κλειστός, δεν φαίνεται πουθενά στο Ruru.', 'While it is off, it does not show anywhere in Ruru.')}
        </p>
      </div>
    );
  }

  return (
    <div className="ras-box">
      {onOff}
      <p className="muted small" style={{ margin: 0 }}>
        {L(
          '100% προαιρετικό (opt-in). Το Ruru Chess λειτουργεί πλήρως offline χωρίς AI. Αν συνδέσεις δικό σου API key (π.χ. δωρεάν Gemini tier) ή τοπικό Ollama, το κλειδί μένει μόνο στον τοπικό server και δεν επιστρέφεται ποτέ στον browser.',
          '100% optional (opt-in). Ruru Chess works fully offline without AI. If you connect your own API key (such as free Gemini tier) or local Ollama, the key stays only on the local server and is never returned to the browser.',
        )}
      </p>
      <p className="muted small" style={{ margin: 0 }}>
        {L(
          'Διαβάζει και φωτογραφίες από χειρόγραφα παρτιδόφυλλα: με το απόκομμα οθόνης ή από το μενού «Περισσότερα» της σκακιέρας.',
          'It also reads photos of handwritten scoresheets: with the Screen Snip, or from the menu “More” of the board.',
        )}
      </p>

      <Field label={L('Πάροχος AI', 'AI Provider')}>
        <select
          className="ras-input"
          value={provider}
          onChange={(e) => handleProviderChange(e.target.value as AssistantProviderId)}
        >
          {ASSISTANT_PROVIDERS.map((p) => (
            <option key={p.id} value={p.id}>
              {p.id === 'lmstudio' && baseUrl === 'http://127.0.0.1:29175'
                ? L('oMLX (τοπικά)', 'oMLX (local)') : L(p.labelEl, p.labelEn)}
            </option>
          ))}
        </select>
      </Field>

      {preset.needsBaseUrl && (
        <Field label={L('Διεύθυνση διακομιστή (URL)', 'Server URL')}>
          <div className="ras-row">
            <input
              type="text"
              className="ras-input"
              value={baseUrl}
              onChange={(e) => setBaseUrl(e.target.value)}
              placeholder={preset.defaultBaseUrl}
            />
            {local.local && (
              <button type="button" disabled={local.loading} onClick={local.refresh}>
                <RefreshCw size={14} aria-hidden />
                {L('Εντοπισμός μοντέλων', 'Detect models')}
              </button>
            )}
          </div>
          <span className="muted small">
            {preset.localOnly
              ? L('Επιτρέπονται μόνο τοπικές διευθύνσεις 127.0.0.1 ή localhost.', 'Only local 127.0.0.1 or localhost URLs are allowed.')
              : L('Επιτρέπεται μόνο https:// ή τοπικό localhost.', 'Only https:// or local localhost URLs are allowed.')}
          </span>
        </Field>
      )}

      <Field label={L('Μοντέλο (προεπιλογή ή ελεύθερο Model ID)', 'Model (preset or custom Model ID)')}>
        <div className="ras-row">
          <input
            type="text"
            className="ras-input"
            value={model}
            onChange={(e) => setModel(e.target.value)}
            placeholder={preset.defaultModel}
          />
          {provider === 'gemini' && (
            <button type="button" disabled={loadingModels} onClick={() => void fetchGeminiModels(newKey)}>
              <RefreshCw size={14} aria-hidden />
              {L('Εντοπισμός μοντέλων', 'Detect models')}
            </button>
          )}
        </div>
        {local.failed && <span className="ras-status-err">{L('Δεν βρέθηκαν τοπικά μοντέλα συνομιλίας.', 'No local chat models found.')}</span>}
        {modelsError && <span className="ras-status-err">{modelsError}</span>}
        {modelOptions.length > 0 && (
          <div className="ras-presets">
            {(local.local ? modelOptions : modelOptions.slice(0, 12)).map((m) => (
              <button
                key={m}
                type="button"
                className={`ras-preset-pill${model === m ? ' active' : ''}`}
                onClick={() => setModel(m)}
              >
                {m}
              </button>
            ))}
          </div>
        )}
      </Field>

      {preset.needsKey && (
        <Field label={L('API Key (αποθηκεύεται μόνο τοπικά)', 'API Key (stored locally only)')}>
          {hasStoredKeyForActive && !editingKey ? (
            <div className="ras-row">
              <span className="ras-key-badge">
                <ShieldCheck size={14} aria-hidden />
                {L('Αποθηκευμένο', 'Saved')} ••••{cfg?.keyLast4}
              </span>
              <button type="button" onClick={() => setEditingKey(true)}>
                {L('Αλλαγή κλειδιού', 'Change key')}
              </button>
              <button type="button" disabled={saving} onClick={() => void handleSave({ clearKey: true })}>
                <Trash2 size={14} aria-hidden />
                {L('Διαγραφή', 'Delete')}
              </button>
            </div>
          ) : (
            <div className="ras-row">
              <input
                type="password"
                autoComplete="off"
                className="ras-input"
                value={newKey}
                onChange={(e) => setNewKey(e.target.value)}
                placeholder={L('Επικόλληση API key…', 'Paste API key…')}
              />
              {editingKey && (
                <button
                  type="button"
                  onClick={() => {
                    setEditingKey(false);
                    setNewKey('');
                  }}
                >
                  {L('Άκυρο', 'Cancel')}
                </button>
              )}
            </div>
          )}
        </Field>
      )}

      <div className="ras-row">
        <button type="button" className="primary" disabled={saving} onClick={() => void handleSave()}>
          <Check size={14} aria-hidden />
          {L('Αποθήκευση ρυθμίσεων AI', 'Save AI settings')}
        </button>
        <button type="button" disabled={testing} onClick={() => void handleTest()}>
          <PlugZap size={14} aria-hidden />
          {testing ? L('Δοκιμή…', 'Testing…') : L('Δοκιμή σύνδεσης', 'Test connection')}
        </button>
        {testResult && (
          <span className={testResult.ok ? 'ras-status-ok' : 'ras-status-err'}>
            {testResult.ok
              ? `${L('Συνδεδεμένο', 'Connected')} (${testResult.latencyMs ?? 0} ms)`
              : testResult.error}
          </span>
        )}
      </div>

      {whisper && (
        <div className="ras-whisper-card">
          <div className="ras-whisper-head">
            <div className="ras-whisper-title">
              <Mic size={15} aria-hidden />
              <strong>{L('Τοπική φωνή για AI chat (Whisper)', 'Local voice for AI chat (Whisper)')}</strong>
              {whisper.ready ? (
                <span className="ras-status-ok">
                  {L('Έτοιμο', 'Ready')} ({whisper.activeModel === 'turbo' ? 'Turbo' : 'Small'})
                </span>
              ) : (
                <span className="muted small">{L('Προαιρετικό (μη εγκατεστημένο)', 'Optional (not installed)')}</span>
              )}
            </div>
            {(whisper.binaryInstalled || whisper.installedModels.length > 0) && !isDownloadingWhisper && (
              <button type="button" disabled={whisperBusy} onClick={() => void handleUninstallWhisper()}>
                <Trash2 size={13} aria-hidden />
                {L('Απεγκατάσταση', 'Uninstall')}
              </button>
            )}
          </div>
          <p className="muted small" style={{ margin: 0 }}>
            {L(
              'Το AI chat του Ruru Assistant αναγνωρίζει τοπικά ελληνικά, αγγλικά και γερμανικά. Στο Apple Silicon η πρώτη εγκατάσταση του whisper-server απαιτεί CMake και τα εργαλεία γραμμής εντολών της Apple.',
              'Ruru Assistant transcribes Greek, English and German locally for AI chat. On Apple Silicon, the first installation of whisper-server requires CMake and Apple Command Line Tools.',
            )}
          </p>

          {whisper.warnings?.map(warning => <p role="alert" key={warning} className="ras-status-err">
            {L(whisperWarnings[warning] ?? warning, warning)}
          </p>)}
          {!navigator.mediaDevices?.getUserMedia && <p role="alert" className="ras-status-err">
            {L('Απαιτείται πρόσβαση στο μικρόφωνο για φωνητική εισαγωγή.', 'Voice input requires microphone access.')}
          </p>}
          {isDownloadingWhisper && dl && (
            <div className="ras-whisper-progress">
              <div className="ras-whisper-prog-row">
                <span className="small">
                  <Loader2 size={13} className="ra-spin" aria-hidden style={{ verticalAlign: 'middle', marginRight: 6 }} />
                  {dl.status === 'downloading_bin'
                    ? L('Λήψη whisper.cpp…', 'Downloading whisper.cpp…')
                    : dl.status === 'extracting'
                      ? L('Αποσυμπίεση…', 'Extracting…')
                      : dl.status === 'building'
                        ? L('Μεταγλώττιση του whisper-server για Apple Silicon…', 'Building whisper-server for Apple Silicon…')
                        : L('Λήψη μοντέλου Whisper…', 'Downloading Whisper model…')}
                  {dl.total > 0 ? ` ${dlPct}% (${Math.round(dl.got / 1048576)} / ${Math.round(dl.total / 1048576)} MB)` : ''}
                </span>
                <button type="button" onClick={() => void handleCancelWhisper()}>
                  <X size={13} aria-hidden />
                  {L('Ακύρωση', 'Cancel')}
                </button>
              </div>
              <div className="ras-whisper-bar">
                <div className="ras-whisper-bar-fill" style={{ width: `${dl.status === 'extracting' || dl.status === 'building' ? 100 : dlPct}%` }} />
              </div>
            </div>
          )}

          {dl?.status === 'error' && dl.error && !whisper.warnings?.length &&
            <span role="alert" className="ras-status-err">{L(whisperWarnings[dl.error] ?? dl.error, dl.error)}</span>}

          <div className="ras-whisper-models">
            {whisper.models.map((m) => {
              const isActive = whisper.ready && whisper.activeModel === m.id;
              return (
                <div key={m.id} className={`ras-whisper-model${isActive ? ' active' : ''}`}>
                  <div className="ras-whisper-model-info">
                    <strong>{L(m.labelEl, m.labelEn)}</strong>
                    <span className="muted small">{L(m.descEl, m.descEn)}</span>
                  </div>
                  <div className="ras-whisper-model-act">
                    {isActive ? (
                      <span className="ras-status-ok">
                        <Check size={13} aria-hidden style={{ verticalAlign: 'middle', marginRight: 3 }} />
                        {L('Ενεργό', 'Active')}
                      </span>
                    ) : m.installed && whisper.binaryInstalled ? (
                      <button type="button" disabled={whisperBusy || isDownloadingWhisper} onClick={() => void handleSelectWhisper(m.id)}>
                        {L('Επιλογή', 'Use')}
                      </button>
                    ) : (
                      <button
                        type="button"
                        className={m.id === 'small' ? 'primary' : undefined}
                        disabled={whisperBusy || isDownloadingWhisper || !whisper.supported}
                        onClick={() => void handleInstallWhisper(m.id)}
                      >
                        <Download size={13} aria-hidden />
                        {L('Εγκατάσταση', 'Install')}
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}
