/**
 * Local-only Ruru Assistant configuration & secret storage.
 * SECURITY: API keys live ONLY in `assistant-secrets.json` inside `APP_DIR` (never in `settings.json`),
 * and are NEVER returned to the browser. Public getters return ONLY `hasKey` + `keyLast4`.
 */
import fs from 'node:fs';
import path from 'node:path';
import {
  ASSISTANT_PROVIDERS,
  providerPreset,
  validateProviderUrl,
  type AssistantProviderId,
  type AssistantPublicConfig,
} from '../../core/assistant/types.ts';
import { APP_DIR, ensureDir } from '../paths.ts';

export interface StoredAssistantConfig {
  enabled: boolean;
  provider: AssistantProviderId;
  model: string;
  baseUrl: string;
  /** Stored per-provider so switching between Gemini/OpenAI/Claude never wipes another provider's key. */
  keys: Partial<Record<AssistantProviderId, string>>;
}

const VALID_PROVIDERS = new Set<string>(ASSISTANT_PROVIDERS.map((p) => p.id));

function defaultStored(): StoredAssistantConfig {
  const p = providerPreset('gemini');
  return {
    enabled: false,
    provider: 'gemini',
    model: p.defaultModel,
    baseUrl: p.defaultBaseUrl,
    keys: {},
  };
}

export class AssistantConfigStore {
  private readonly file: string;
  private state: StoredAssistantConfig;

  constructor(dir = APP_DIR) {
    ensureDir(dir);
    this.file = path.join(dir, 'assistant-secrets.json');
    this.state = this.load();
  }

  private load(): StoredAssistantConfig {
    const def = defaultStored();
    try {
      if (!fs.existsSync(this.file)) return def;
      const raw = JSON.parse(fs.readFileSync(this.file, 'utf8')) as Partial<StoredAssistantConfig>;
      const provider: AssistantProviderId =
        typeof raw.provider === 'string' && VALID_PROVIDERS.has(raw.provider)
          ? (raw.provider as AssistantProviderId)
          : def.provider;
      const preset = providerPreset(provider);
      const urlCheck = validateProviderUrl(provider, typeof raw.baseUrl === 'string' ? raw.baseUrl : preset.defaultBaseUrl);
      const keys: Partial<Record<AssistantProviderId, string>> = {};
      if (raw.keys && typeof raw.keys === 'object') {
        for (const [k, v] of Object.entries(raw.keys)) {
          if (VALID_PROVIDERS.has(k) && typeof v === 'string' && v.trim()) {
            keys[k as AssistantProviderId] = v.trim();
          }
        }
      }
      return {
        enabled: Boolean(raw.enabled),
        provider,
        model: typeof raw.model === 'string' && raw.model.trim() ? raw.model.trim() : preset.defaultModel,
        baseUrl: urlCheck.ok ? urlCheck.url : preset.defaultBaseUrl,
        keys,
      };
    } catch {
      return def;
    }
  }

  private persist(): void {
    const dir = path.dirname(this.file);
    ensureDir(dir);
    fs.writeFileSync(this.file, JSON.stringify(this.state, null, 2) + '\n', { encoding: 'utf8', mode: 0o600 });
    try {
      fs.chmodSync(this.file, 0o600);
    } catch {
      // Windows ignores POSIX chmod
    }
  }

  /** Safe public view returned to the browser: NEVER contains the raw API key! */
  getPublic(): AssistantPublicConfig {
    const key = this.state.keys[this.state.provider] ?? '';
    return {
      enabled: this.state.enabled,
      provider: this.state.provider,
      model: this.state.model,
      baseUrl: this.state.baseUrl,
      hasKey: key.length > 0,
      keyLast4: key.length >= 4 ? key.slice(-4) : key.length > 0 ? '****' : '',
    };
  }

  /** Internal server-only credentials used for outbound LLM calls (NEVER serialize to HTTP!). */
  getResolved(): {
    enabled: boolean;
    provider: AssistantProviderId;
    model: string;
    baseUrl: string;
    apiKey: string;
  } {
    return {
      enabled: this.state.enabled,
      provider: this.state.provider,
      model: this.state.model,
      baseUrl: this.state.baseUrl,
      apiKey: this.state.keys[this.state.provider] ?? '',
    };
  }

  /** Internal server-only key lookup for a specific provider (NEVER serialize to HTTP!). */
  getKeyFor(provider: AssistantProviderId): string {
    return this.state.keys[provider] ?? '';
  }

  /** Returns whether the active provider is ready to make calls (enabled + key if cloud provider). */
  isReady(): boolean {
    const r = this.getResolved();
    if (!r.enabled) return false;
    const preset = providerPreset(r.provider);
    if (preset.needsKey && !r.apiKey) return false;
    return r.model.trim().length > 0;
  }

  update(patch: {
    enabled?: boolean;
    provider?: AssistantProviderId;
    model?: string;
    baseUrl?: string;
    apiKey?: string;
    clearKey?: boolean;
  }): { ok: true; config: AssistantPublicConfig } | { ok: false; error: string } {
    const nextProvider: AssistantProviderId =
      patch.provider && VALID_PROVIDERS.has(patch.provider) ? patch.provider : this.state.provider;
    const preset = providerPreset(nextProvider);

    const rawUrl = patch.baseUrl !== undefined ? patch.baseUrl : nextProvider !== this.state.provider ? preset.defaultBaseUrl : this.state.baseUrl;
    const urlCheck = validateProviderUrl(nextProvider, rawUrl);
    if (!urlCheck.ok) return { ok: false, error: urlCheck.error };

    const nextModel =
      patch.model !== undefined
        ? patch.model.trim() || preset.defaultModel
        : nextProvider !== this.state.provider
          ? preset.defaultModel
          : this.state.model;

    const nextKeys = { ...this.state.keys };
    if (patch.clearKey) {
      delete nextKeys[nextProvider];
    } else if (typeof patch.apiKey === 'string' && patch.apiKey.trim()) {
      nextKeys[nextProvider] = patch.apiKey.trim();
    }

    const nextEnabled =
      patch.enabled !== undefined
        ? Boolean(patch.enabled)
        : Boolean(this.state.enabled || (typeof patch.apiKey === 'string' && patch.apiKey.trim().length > 0) || !preset.needsKey);

    this.state = {
      enabled: nextEnabled,
      provider: nextProvider,
      model: nextModel,
      baseUrl: urlCheck.url,
      keys: nextKeys,
    };
    this.persist();
    return { ok: true, config: this.getPublic() };
  }
}
