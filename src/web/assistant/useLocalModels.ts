import { useEffect, useState } from 'react';
import type { AssistantProviderId } from '../../core/assistant/types.ts';
import { api } from '../api.ts';

export function useLocalModels(provider: AssistantProviderId | undefined, baseUrl: string, enabled: boolean) {
  const [models, setModels] = useState<string[]>([]);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  const [revision, setRevision] = useState(0);
  const local = provider === 'lmstudio' || provider === 'ollama';
  useEffect(() => {
    setModels([]);
    setFailed(false);
    setLoading(false);
    if (!local || !enabled) return;
    const controller = new AbortController();
    const route = provider === 'ollama' ? 'ollama-models' : 'local-models';
    setLoading(true);
    api.get<{ ok: boolean; models: string[] }>(`/api/assistant/${route}?baseUrl=${encodeURIComponent(baseUrl)}`, { signal: controller.signal })
      .then(result => {
        if (controller.signal.aborted) return;
        setModels(result.models);
        setFailed(!result.ok || result.models.length === 0);
      })
      .catch(() => { if (!controller.signal.aborted) setFailed(true); })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [enabled, local, provider, baseUrl, revision]);
  return { local, models, loading, failed, refresh: () => setRevision(n => n + 1) };
}
