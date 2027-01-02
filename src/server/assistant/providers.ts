/**
 * Lightweight zero-SDK multi-provider LLM client for Ruru Assistant.
 * Supports:
 * - Google Gemini API (native v1beta REST, key in `x-goog-api-key` header, tool calling)
 * - OpenAI (`/v1/responses`, tool calling)
 * - OpenRouter / LM Studio / Custom OpenAI-compatible (`/v1/chat/completions`, tool calling)
 * - Ollama (`/api/chat`, tool calling)
 * - Anthropic Claude API (`/v1/messages`, tool calling)
 * Strict secret scrubbing guarantees API keys never appear in error messages or logs.
 */
import { providerPreset, validateProviderUrl, type AssistantProviderId } from '../../core/assistant/types.ts';

export interface LlmToolSchema {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}

export interface LlmToolCall {
  id: string;
  name: string;
  arguments: Record<string, unknown>;
}

export interface LlmImagePart {
  mimeType: string;
  dataBase64: string;
}

export type LlmTurnMessage =
  | { role: 'system'; content: string }
  | { role: 'user'; content: string; images?: LlmImagePart[] }
  | { role: 'assistant'; content: string; toolCalls?: LlmToolCall[]; rawParts?: Array<Record<string, unknown>> }
  | { role: 'tool'; toolCallId: string; name: string; content: string };

/** Build Gemini user turn parts (`text` + optional `inlineData` images). */
export function buildGeminiUserParts(content: string, images?: LlmImagePart[]): Array<Record<string, unknown>> {
  const parts: Array<Record<string, unknown>> = [];
  if (content) parts.push({ text: content });
  if (images?.length) {
    for (const img of images) {
      if (!img.dataBase64) continue;
      parts.push({ inlineData: { mimeType: img.mimeType || 'image/png', data: img.dataBase64 } });
    }
  }
  return parts.length ? parts : [{ text: '' }];
}

/** Build OpenAI-compatible user message content (string for text-only, multimodal array when images are present). */
export function buildOpenAiUserContent(content: string, images?: LlmImagePart[]): string | Array<Record<string, unknown>> {
  const valid = (images ?? []).filter((img) => Boolean(img.dataBase64));
  if (!valid.length) return content;
  const parts: Array<Record<string, unknown>> = [{ type: 'text', text: content }];
  for (const img of valid) {
    const mime = img.mimeType || 'image/png';
    parts.push({ type: 'image_url', image_url: { url: `data:${mime};base64,${img.dataBase64}` } });
  }
  return parts;
}

/** Build Anthropic Claude user content blocks (`text` + optional `base64` image blocks). */
export function buildAnthropicUserBlocks(content: string, images?: LlmImagePart[]): Array<Record<string, unknown>> {
  const blocks: Array<Record<string, unknown>> = [];
  if (images?.length) {
    for (const img of images) {
      if (!img.dataBase64) continue;
      blocks.push({
        type: 'image',
        source: { type: 'base64', media_type: img.mimeType || 'image/png', data: img.dataBase64 },
      });
    }
  }
  blocks.push({ type: 'text', text: content });
  return blocks;
}

export interface LlmCallOptions {
  provider: AssistantProviderId;
  model: string;
  baseUrl: string;
  apiKey: string;
  messages: LlmTurnMessage[];
  tools?: LlmToolSchema[];
  temperature?: number;
  maxTokens?: number;
  jsonMode?: boolean;
  signal?: AbortSignal;
}

export interface LlmCallResult {
  text: string;
  toolCalls: LlmToolCall[];
  /** The turn of the model exactly as it came. It goes back unchanged with the tool results: signatures and thinking belong to it. */
  rawParts?: Array<Record<string, unknown>>;
}

function scrubSecret(msg: string, secret: string): string {
  if (!secret || secret.length < 4) return msg;
  return msg.split(secret).join('***');
}

function safeParseJsonObj(raw: unknown): Record<string, unknown> {
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) return raw as Record<string, unknown>;
  if (typeof raw === 'string') {
    try {
      const p = JSON.parse(raw);
      if (p && typeof p === 'object' && !Array.isArray(p)) return p as Record<string, unknown>;
    } catch {
      // ignore malformed JSON
    }
  }
  return {};
}

/** A model on this computer may need minutes for the first answer. */
const LOCAL_TIMEOUT_MS = 290_000;

/** Today's models think before they answer, and their thinking counts in the limit of the answer. */
const THINKING_ROOM = 8000;

const RETRYABLE_HTTP = new Set([429, 502, 503, 504]);

export function sleepAbortable(ms: number, signal?: AbortSignal | null): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(Object.assign(new Error('Aborted'), { name: 'AbortError' }));
      return;
    }
    const t = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(t);
      reject(Object.assign(new Error('Aborted'), { name: 'AbortError' }));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

const RETRY_IN = /(?:retry|try again) in\s+(\d+(?:\.\d+)?)\s*s/i;
const DAY_LIMIT = /per ?day/i;

/** Free keys have a limit for every minute. Its error says how many seconds are left, and here they are; 0 for any other error. */
export function limitWait(err: unknown): number {
  return (err as { waitSeconds?: number }).waitSeconds ?? 0;
}

/** What the user reads when a request is refused: what to do about it, and the code. */
function refusal(status: number, detail: string, raw: string): string {
  if (status === 401 || status === 403 || /api key not valid/i.test(detail)) {
    return `Ο πάροχος AI δεν δέχτηκε το κλειδί. Έλεγξέ το στις Ρυθμίσεις. (HTTP ${status})`;
  }
  if (status === 402 || /credit balance|insufficient_quota/i.test(raw)) {
    return `Ο λογαριασμός σου στον πάροχο AI δεν έχει υπόλοιπο. (HTTP ${status})`;
  }
  if (status === 404) return 'Το μοντέλο AI δεν βρέθηκε. Διάλεξε άλλο στις Ρυθμίσεις. (HTTP 404)';
  if (status === 429) {
    if (DAY_LIMIT.test(raw)) return 'Έφτασες το όριο της ημέρας στον πάροχο AI. Διάλεξε άλλο μοντέλο στις Ρυθμίσεις ή δοκίμασε αύριο. (HTTP 429)';
    const seconds = RETRY_IN.exec(detail)?.[1];
    return seconds
      ? `Έφτασες το όριο του παρόχου AI. Δοκίμασε ξανά σε ${Math.ceil(Number(seconds))} δευτερόλεπτα. (HTTP 429)`
      : 'Έφτασες το όριο του παρόχου AI. Δοκίμασε ξανά σε λίγο. (HTTP 429)';
  }
  if (status >= 500) return `Ο πάροχος AI έχει πρόβλημα αυτή τη στιγμή. Δοκίμασε ξανά σε λίγο. (HTTP ${status})`;
  return `HTTP ${status}: ${detail}`;
}

async function fetchJsonWithTimeout(
  url: string,
  init: RequestInit,
  apiKey: string,
  timeoutMs = 120_000,
  opts: { retry429?: boolean } = {},
): Promise<Record<string, unknown>> {
  const MAX_ATTEMPTS = 3;
  const BACKOFF_MS = [700, 1600];
  let lastErr: Error | null = null;

  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
    const timeoutAc = new AbortController();
    const timer = setTimeout(() => timeoutAc.abort(), timeoutMs);
    const combinedSignal = init.signal ? AbortSignal.any([init.signal, timeoutAc.signal]) : timeoutAc.signal;
    try {
      const res = await fetch(url, { ...init, signal: combinedSignal });
      const text = await res.text();
      if (!res.ok) {
        let detail = text.slice(0, 260);
        try {
          const parsed = JSON.parse(text) as { error?: { message?: string } | string; message?: string };
          if (typeof parsed.error === 'string') detail = parsed.error;
          else if (parsed.error?.message) detail = parsed.error.message;
          else if (parsed.message) detail = parsed.message;
        } catch {
          // plain text error
        }
        const err = new Error(scrubSecret(refusal(res.status, detail, text), apiKey));
        // the limit of the day: more requests now would not help
        if (res.status === 429 && DAY_LIMIT.test(text)) throw err;
        const seconds = res.status === 429 ? Math.ceil(Number(RETRY_IN.exec(detail)?.[1] ?? res.headers.get('retry-after')) || 0) : 0;
        if (seconds > 0 && seconds <= 60) throw Object.assign(err, { waitSeconds: seconds });
        const shouldRetry =
          RETRYABLE_HTTP.has(res.status) &&
          (res.status !== 429 || opts.retry429 !== false) &&
          attempt < MAX_ATTEMPTS - 1 &&
          !init.signal?.aborted;
        if (shouldRetry) {
          lastErr = err;
          clearTimeout(timer);
          await sleepAbortable(BACKOFF_MS[attempt] ?? 1600, init.signal);
          continue;
        }
        throw err;
      }
      return JSON.parse(text) as Record<string, unknown>;
    } catch (err) {
      const e = err as Error;
      if (limitWait(e) || (e.name === 'AbortError' && init.signal?.aborted)) throw e;
      if (e.name === 'AbortError') throw new Error('Λήξη χρόνου αναμονής από τον πάροχο AI.');
      if (attempt < MAX_ATTEMPTS - 1 && /fetch failed|ECONNRESET|ETIMEDOUT/i.test(e.message) && !init.signal?.aborted) {
        lastErr = e;
        clearTimeout(timer);
        await sleepAbortable(BACKOFF_MS[attempt] ?? 1600, init.signal);
        continue;
      }
      if (/fetch failed|ECONNRESET|ETIMEDOUT/i.test(e.message)) {
        throw new Error(
          /^http:\/\/(127\.0\.0\.1|localhost|\[::1\])[:/]/.test(url)
            ? 'Το πρόγραμμα AI σε αυτόν τον υπολογιστή δεν απαντά. Άνοιξέ το και δοκίμασε ξανά.'
            : 'Δεν υπάρχει σύνδεση με τον πάροχο AI. Έλεγξε το internet και δοκίμασε ξανά.',
        );
      }
      if (!e.message || e instanceof SyntaxError) throw new Error('Σφάλμα επικοινωνίας με τον πάροχο AI.');
      throw new Error(scrubSecret(e.message, apiKey));
    } finally {
      clearTimeout(timer);
    }
  }
  throw lastErr ?? new Error('Σφάλμα επικοινωνίας με τον πάροχο AI.');
}

/** Call Google Gemini native REST API (API key strictly in `x-goog-api-key` header, NEVER in URL!). */
async function callGemini(opts: LlmCallOptions): Promise<LlmCallResult> {
  const base = opts.baseUrl.replace(/\/+$/, '');
  const model = encodeURIComponent(opts.model.replace(/^models\//, ''));
  const url = `${base}/v1beta/models/${model}:generateContent`;

  const systemParts: Array<{ text: string }> = [];
  const contents: Array<{ role: 'user' | 'model'; parts: Array<Record<string, unknown>> }> = [];

  for (const m of opts.messages) {
    if (m.role === 'system') {
      systemParts.push({ text: m.content });
    } else if (m.role === 'user') {
      contents.push({ role: 'user', parts: buildGeminiUserParts(m.content, m.images) });
    } else if (m.role === 'assistant') {
      if (m.rawParts?.length) {
        contents.push({ role: 'model', parts: m.rawParts });
      } else {
        const parts: Array<Record<string, unknown>> = [];
        if (m.content) parts.push({ text: m.content });
        if (m.toolCalls?.length) {
          for (const tc of m.toolCalls) {
            parts.push({ functionCall: { name: tc.name, args: tc.arguments } });
          }
        }
        if (parts.length) contents.push({ role: 'model', parts });
      }
    } else if (m.role === 'tool') {
      let respObj: Record<string, unknown>;
      try {
        const parsed = JSON.parse(m.content);
        respObj = parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : { result: parsed };
      } catch {
        respObj = { result: m.content };
      }
      const frPart = { functionResponse: { ...(m.toolCallId.startsWith('gem_') ? {} : { id: m.toolCallId }), name: m.name, response: respObj } };
      const prev = contents[contents.length - 1];
      if (prev && prev.role === 'user' && prev.parts.length > 0 && prev.parts.every((p) => 'functionResponse' in p)) {
        prev.parts.push(frPart);
      } else {
        contents.push({ role: 'user', parts: [frPart] });
      }
    }
  }

  const body: Record<string, unknown> = {
    contents,
    generationConfig: {
      temperature: opts.temperature ?? 0.35,
      maxOutputTokens: opts.maxTokens,
      ...(opts.jsonMode ? { responseMimeType: 'application/json' } : {}),
    },
  };
  if (systemParts.length) {
    body.systemInstruction = { parts: systemParts };
  }
  if (opts.tools?.length) {
    body.tools = [
      {
        functionDeclarations: opts.tools.map((t) => ({
          name: t.name,
          description: t.description,
          parameters: t.parameters,
        })),
      },
    ];
  }

  const data = await fetchJsonWithTimeout(
    url,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': opts.apiKey,
      },
      body: JSON.stringify(body),
      signal: opts.signal,
    },
    opts.apiKey,
  );

  const candidates = Array.isArray(data.candidates) ? (data.candidates as Array<Record<string, unknown>>) : [];
  const first = candidates[0] ?? {};
  const content = (first.content as { parts?: Array<Record<string, unknown>> } | undefined) ?? {};
  const parts = Array.isArray(content.parts) ? content.parts : [];

  const texts: string[] = [];
  const toolCalls: LlmToolCall[] = [];
  let tcSeq = 0;
  for (const part of parts) {
    if (typeof part.text === 'string' && part.text && part.thought !== true) texts.push(part.text);
    if (part.functionCall && typeof part.functionCall === 'object') {
      const fc = part.functionCall as { id?: string; name?: string; args?: unknown };
      if (fc.name) {
        toolCalls.push({
          id: fc.id || `gem_${++tcSeq}_${fc.name}`,
          name: fc.name,
          arguments: safeParseJsonObj(fc.args),
        });
      }
    }
  }
  return {
    text: texts.join('\n').trim(),
    toolCalls,
    ...(parts.length ? { rawParts: parts } : {}),
  };
}

/** Call OpenAI `/v1/responses`: its current models take tools only there. */
async function callOpenAi(opts: LlmCallOptions): Promise<LlmCallResult> {
  const input: Array<Record<string, unknown>> = [];
  for (const m of opts.messages) {
    if (m.role === 'system') {
      input.push({ role: 'developer', content: m.content });
    } else if (m.role === 'user') {
      const images = (m.images ?? []).filter((img) => img.dataBase64);
      input.push({
        role: 'user',
        content: images.length
          ? [
              { type: 'input_text', text: m.content },
              ...images.map((img) => ({ type: 'input_image', image_url: `data:${img.mimeType || 'image/png'};base64,${img.dataBase64}` })),
            ]
          : m.content,
      });
    } else if (m.role === 'tool') {
      input.push({ type: 'function_call_output', call_id: m.toolCallId, output: m.content });
    } else if (m.rawParts?.length) {
      input.push(...m.rawParts);
    } else if (m.content) {
      input.push({ role: 'assistant', content: m.content });
    }
  }

  const data = await fetchJsonWithTimeout(
    `${opts.baseUrl}/responses`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${opts.apiKey}` },
      body: JSON.stringify({
        model: opts.model,
        input,
        store: false,
        max_output_tokens: opts.maxTokens,
        ...(opts.tools?.length ? { tools: opts.tools.map((t) => ({ type: 'function', ...t, strict: false })) } : {}),
        ...(opts.jsonMode ? { text: { format: { type: 'json_object' } }, reasoning: { effort: 'low' } } : {}),
      }),
      signal: opts.signal,
    },
    opts.apiKey,
  );

  const output = Array.isArray(data.output) ? (data.output as Array<Record<string, unknown>>) : [];
  const texts: string[] = [];
  const toolCalls: LlmToolCall[] = [];
  for (const item of output) {
    if (item.type === 'function_call') {
      toolCalls.push({ id: String(item.call_id), name: String(item.name), arguments: safeParseJsonObj(item.arguments) });
    } else if (item.type === 'message' && Array.isArray(item.content)) {
      for (const c of item.content as Array<Record<string, unknown>>) {
        if (c.type === 'output_text' && typeof c.text === 'string') texts.push(c.text);
      }
    }
  }
  return { text: texts.join('\n').trim(), toolCalls, ...(output.length ? { rawParts: output } : {}) };
}

/**
 * Call Ollama at its own `/api/chat`. Its OpenAI-like address cannot set the size of the context, and on most computers
 * that is 4k: less than our tools alone.
 */
async function callOllama(opts: LlmCallOptions): Promise<LlmCallResult> {
  const messages = opts.messages.map((m) => {
    if (m.role === 'user') {
      const images = (m.images ?? []).map((img) => img.dataBase64).filter(Boolean);
      return { role: 'user', content: m.content, ...(images.length ? { images } : {}) };
    }
    if (m.role === 'tool') return { role: 'tool', tool_name: m.name, content: m.content };
    if (m.role === 'assistant' && m.toolCalls?.length) {
      return {
        role: 'assistant',
        content: m.content,
        tool_calls: m.toolCalls.map((tc) => ({ type: 'function', function: { name: tc.name, arguments: tc.arguments } })),
      };
    }
    return { role: m.role, content: m.content };
  });

  const data = await fetchJsonWithTimeout(
    `${opts.baseUrl.replace(/\/v1$/, '')}/api/chat`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: opts.model,
        messages,
        stream: false,
        options: { num_ctx: 16_384, num_predict: opts.maxTokens, temperature: opts.temperature ?? 0.35 },
        ...(opts.tools?.length ? { tools: opts.tools.map((t) => ({ type: 'function', function: t })) } : {}),
        ...(opts.jsonMode ? { format: 'json' } : {}),
      }),
      signal: opts.signal,
    },
    '',
    LOCAL_TIMEOUT_MS,
  );

  const msg = (data.message ?? {}) as { content?: unknown; tool_calls?: Array<{ function?: { name?: string; arguments?: unknown } }> };
  const toolCalls: LlmToolCall[] = [];
  for (const { function: fn } of msg.tool_calls ?? []) {
    if (fn?.name) toolCalls.push({ id: `oll_${toolCalls.length + 1}`, name: fn.name, arguments: safeParseJsonObj(fn.arguments) });
  }
  return { text: typeof msg.content === 'string' ? msg.content.trim() : '', toolCalls };
}

/** Call OpenRouter / LM Studio / Custom OpenAI-compatible `/chat/completions`. */
async function callOpenAiCompatible(opts: LlmCallOptions): Promise<LlmCallResult> {
  const base = opts.baseUrl.replace(/\/+$/, '');
  const endpoint = base.endsWith('/v1') ? `${base}/chat/completions` : `${base}/v1/chat/completions`;

  const messages: Array<Record<string, unknown>> = [];
  for (const m of opts.messages) {
    if (m.role === 'system') {
      messages.push({ role: 'system', content: m.content });
    } else if (m.role === 'user') {
      messages.push({ role: 'user', content: buildOpenAiUserContent(m.content, m.images) });
    } else if (m.role === 'assistant') {
      const entry: Record<string, unknown> = { role: 'assistant', content: m.content || null };
      if (m.toolCalls?.length) {
        entry.tool_calls = m.toolCalls.map((tc) => ({
          id: tc.id,
          type: 'function',
          function: { name: tc.name, arguments: JSON.stringify(tc.arguments) },
        }));
      }
      messages.push(entry);
    } else if (m.role === 'tool') {
      messages.push({
        role: 'tool',
        tool_call_id: m.toolCallId,
        name: m.name,
        content: m.content,
      });
    }
  }

  const body: Record<string, unknown> = {
    model: opts.model,
    messages,
    temperature: opts.temperature ?? 0.35,
    max_tokens: opts.maxTokens,
  };
  if (opts.tools?.length) {
    body.tools = opts.tools.map((t) => ({
      type: 'function',
      function: { name: t.name, description: t.description, parameters: t.parameters },
    }));
  }
  if (opts.provider === 'lmstudio' && base === 'http://127.0.0.1:29175' && opts.model.includes('Qwen3.5')) {
    body.chat_template_kwargs = { enable_thinking: /Qwen3\.5-9B(?:-|$)/i.test(opts.model) };
  }
  if (opts.jsonMode && opts.provider !== 'lmstudio') {
    body.response_format = { type: 'json_object' };
  }

  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (opts.apiKey) headers.Authorization = `Bearer ${opts.apiKey}`;
  if (opts.provider === 'openrouter') {
    headers['HTTP-Referer'] = 'https://ruruchess.com';
    headers['X-Title'] = 'Ruru Chess';
  }

  const data = await fetchJsonWithTimeout(
    endpoint,
    { method: 'POST', headers, body: JSON.stringify(body), signal: opts.signal },
    opts.apiKey,
    opts.provider === 'lmstudio' ? LOCAL_TIMEOUT_MS : undefined,
  );

  const choices = Array.isArray(data.choices) ? (data.choices as Array<Record<string, unknown>>) : [];
  const msg = (choices[0]?.message as Record<string, unknown> | undefined) ?? {};
  const text = typeof msg.content === 'string' ? msg.content.trim() : '';
  const rawCalls = Array.isArray(msg.tool_calls) ? (msg.tool_calls as Array<Record<string, unknown>>) : [];
  const toolCalls: LlmToolCall[] = [];
  let seq = 0;
  for (const rc of rawCalls) {
    const fn = rc.function as { name?: string; arguments?: unknown } | undefined;
    if (!fn?.name) continue;
    toolCalls.push({
      id: typeof rc.id === 'string' && rc.id ? rc.id : `oai_${++seq}`,
      name: fn.name,
      arguments: safeParseJsonObj(fn.arguments),
    });
  }
  return { text, toolCalls };
}

/** Call Anthropic Claude `/v1/messages` API with tool use. */
async function callAnthropic(opts: LlmCallOptions): Promise<LlmCallResult> {
  const base = opts.baseUrl.replace(/\/+$/, '');
  const url = `${base}/v1/messages`;

  const systemParts: string[] = [];
  const messages: Array<{ role: 'user' | 'assistant'; content: Array<Record<string, unknown>> }> = [];

  for (const m of opts.messages) {
    if (m.role === 'system') {
      systemParts.push(m.content);
    } else if (m.role === 'user') {
      messages.push({ role: 'user', content: buildAnthropicUserBlocks(m.content, m.images) });
    } else if (m.role === 'assistant') {
      let blocks: Array<Record<string, unknown>> = [];
      if (m.content) blocks.push({ type: 'text', text: m.content });
      for (const tc of m.toolCalls ?? []) {
        blocks.push({ type: 'tool_use', id: tc.id, name: tc.name, input: tc.arguments });
      }
      if (m.rawParts?.length) blocks = m.rawParts;
      if (blocks.length) messages.push({ role: 'assistant', content: blocks });
    } else if (m.role === 'tool') {
      const prev = messages[messages.length - 1];
      const block = { type: 'tool_result', tool_use_id: m.toolCallId, content: m.content };
      if (prev && prev.role === 'user' && prev.content[0]?.type === 'tool_result') {
        prev.content.push(block);
      } else {
        messages.push({ role: 'user', content: [block] });
      }
    }
  }

  // No temperature: the models since Claude 4.7 refuse it. The cache makes the tools cheap from the second step on.
  const body: Record<string, unknown> = {
    model: opts.model,
    max_tokens: opts.maxTokens,
    messages,
    cache_control: { type: 'ephemeral' },
    ...(opts.jsonMode ? { output_config: { effort: 'low' } } : {}),
  };
  if (systemParts.length) body.system = systemParts.join('\n\n');
  if (opts.tools?.length) {
    body.tools = opts.tools.map((t) => ({
      name: t.name,
      description: t.description,
      input_schema: t.parameters,
    }));
  }

  const data = await fetchJsonWithTimeout(
    url,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': opts.apiKey,
        'anthropic-version': '2023-06-01',
      },
      body: JSON.stringify(body),
      signal: opts.signal,
    },
    opts.apiKey,
  );

  const blocks = Array.isArray(data.content) ? (data.content as Array<Record<string, unknown>>) : [];
  const texts: string[] = [];
  const toolCalls: LlmToolCall[] = [];
  for (const b of blocks) {
    if (b.type === 'text' && typeof b.text === 'string') texts.push(b.text);
    else if (b.type === 'tool_use' && typeof b.name === 'string') {
      toolCalls.push({
        id: typeof b.id === 'string' && b.id ? b.id : `ant_${toolCalls.length + 1}`,
        name: b.name,
        arguments: safeParseJsonObj(b.input),
      });
    }
  }
  return { text: texts.join('\n').trim(), toolCalls, ...(blocks.length ? { rawParts: blocks } : {}) };
}

/** Unified entry point for all supported LLM providers (validates URL & key before any request). */
export async function callLlmProvider(opts: LlmCallOptions): Promise<LlmCallResult> {
  const preset = providerPreset(opts.provider);
  const urlCheck = validateProviderUrl(opts.provider, opts.baseUrl);
  if (!urlCheck.ok) throw new Error(urlCheck.error);
  if (preset.needsKey && !opts.apiKey.trim()) {
    throw new Error('Δεν έχει ρυθμιστεί API key για τον επιλεγμένο πάροχο AI.');
  }
  const normalized: LlmCallOptions = { ...opts, baseUrl: urlCheck.url, maxTokens: (opts.maxTokens ?? 1400) + THINKING_ROOM };
  if (opts.provider === 'gemini') return callGemini(normalized);
  if (opts.provider === 'anthropic') return callAnthropic(normalized);
  if (opts.provider === 'ollama') return callOllama(normalized);
  if (new URL(urlCheck.url).hostname === 'api.openai.com') return callOpenAi(normalized);
  return callOpenAiCompatible(normalized);
}

/** Auto-discover available Gemini models supporting `generateContent` using `x-goog-api-key` header (never in URL). */
export async function listGeminiModels(apiKey: string): Promise<{ ok: boolean; models: string[]; error?: string }> {
  const cleanKey = apiKey.trim();
  if (!cleanKey) {
    return { ok: false, models: [], error: 'Επικόλλησε ή αποθήκευσε πρώτα ένα Gemini API key.' };
  }
  try {
    const data = await fetchJsonWithTimeout(
      'https://generativelanguage.googleapis.com/v1beta/models?pageSize=100',
      {
        method: 'GET',
        headers: { 'x-goog-api-key': cleanKey },
      },
      cleanKey,
      15_000,
    );
    const rawModels = Array.isArray(data.models) ? (data.models as Array<Record<string, unknown>>) : [];
    const models = rawModels
      .filter((m) => {
        const name = typeof m.name === 'string' ? m.name : '';
        const methods = Array.isArray(m.supportedGenerationMethods) ? m.supportedGenerationMethods : [];
        if (!methods.includes('generateContent')) return false;
        const short = name.replace(/^models\//, '');
        if (!/^gemini-/i.test(short)) return false;
        // for pictures, sound or robots: no chat with tools
        if (/embedding|aqa|image|banana|veo|tts|transcribe|robotics|computer-use|customtools/i.test(short)) return false;
        return true;
      })
      .map((m) => String(m.name).replace(/^models\//, ''))
      .sort((a, b) => b.localeCompare(a, undefined, { numeric: true }));
    return { ok: true, models: [...new Set(models)] };
  } catch (err) {
    return { ok: false, models: [], error: scrubSecret((err as Error).message, cleanKey) };
  }
}

/** Auto-discover locally installed Ollama models from `127.0.0.1` / `localhost` (`/api/tags`). */
export async function listOllamaModels(rawBaseUrl = 'http://127.0.0.1:11434'): Promise<{ ok: boolean; models: string[]; error?: string }> {
  const urlCheck = validateProviderUrl('ollama', rawBaseUrl);
  if (!urlCheck.ok) return { ok: false, models: [], error: urlCheck.error };
  try {
    const res = await fetch(`${urlCheck.url}/api/tags`, { signal: AbortSignal.timeout(3000) });
    if (!res.ok) return { ok: false, models: [], error: `HTTP ${res.status}` };
    const data = (await res.json()) as { models?: Array<{ name?: string }> };
    const models = (data.models ?? [])
      .map((m) => (typeof m.name === 'string' ? m.name.trim() : ''))
      .filter(Boolean)
      .sort();
    return { ok: true, models };
  } catch {
    return { ok: false, models: [], error: 'Δεν βρέθηκε ενεργό Ollama στο τοπικό μηχάνημα.' };
  }
}

/** Local OpenAI-compatible servers, including the oMLX bridge, expose model IDs here. */
export async function listLocalChatModels(rawBaseUrl: string): Promise<{ ok: boolean; models: string[]; error?: string }> {
  const checked = validateProviderUrl('lmstudio', rawBaseUrl);
  if (!checked.ok) return { ok: false, models: [], error: checked.error };
  const base = checked.url.replace(/\/v1$/, '');
  try {
    const res = await fetch(`${base}/v1/models`, { signal: AbortSignal.timeout(3000), redirect: 'error' });
    if (!res.ok) return { ok: false, models: [], error: `HTTP ${res.status}` };
    const data = (await res.json()) as { data?: Array<{ id?: string; type?: string }> };
    if (!Array.isArray(data.data)) return { ok: false, models: [] };
    const ids = data.data
      .filter(item => typeof item?.id === 'string' && !/embedding|rerank/i.test(item.type ?? '') && !/embedding|rerank/i.test(item.id))
      .map(item => item.id!.trim())
      .filter(Boolean);
    return { ok: true, models: [...new Set(ids)].sort() };
  } catch {
    return { ok: false, models: [] };
  }
}

/** Test connection to the configured provider with a minimal 1-word ping. */
export async function testProviderConnection(opts: {
  provider: AssistantProviderId;
  model: string;
  baseUrl: string;
  apiKey: string;
}): Promise<{ ok: boolean; latencyMs: number; reply?: string; error?: string }> {
  const t0 = Date.now();
  try {
    const r = await callLlmProvider({
      ...opts,
      messages: [{ role: 'user', content: 'Reply with OK only.' }],
      maxTokens: 16,
      temperature: 0,
    });
    return { ok: true, latencyMs: Date.now() - t0, reply: r.text.slice(0, 40) || 'OK' };
  } catch (err) {
    return { ok: false, latencyMs: Date.now() - t0, error: (err as Error).message };
  }
}

const ALLOWED_AUDIO_MIMES = new Set([
  'audio/webm',
  'audio/ogg',
  'audio/mp4',
  'audio/mpeg',
  'audio/mp3',
  'audio/wav',
  'audio/x-wav',
  'audio/flac',
]);

const MAX_AUDIO_BASE64_CHARS = 8 * 1024 * 1024; // ~6 MB binary audio (~2+ minutes opus)

/** Whether the configured provider supports direct server-side multilingual audio transcription. */
export function providerSupportsAudioTranscription(provider: AssistantProviderId): boolean {
  return provider === 'gemini' || provider === 'openai';
}

function cleanAudioMime(raw: string): string {
  const base = raw.split(';')[0].trim().toLowerCase();
  return ALLOWED_AUDIO_MIMES.has(base) ? base : 'audio/webm';
}

function extForMime(mime: string): string {
  if (mime.includes('ogg')) return 'ogg';
  if (mime.includes('mp4')) return 'm4a';
  if (mime.includes('mpeg') || mime.includes('mp3')) return 'mp3';
  if (mime.includes('wav')) return 'wav';
  if (mime.includes('flac')) return 'flac';
  return 'webm';
}

/**
 * Transcribe a short spoken chess command or prompt via the user's configured provider:
 * - Gemini: native audio `inlineData` on `generateContent` (multilingual, chess-aware prompt, auto 503 retry).
 * - OpenAI: `/audio/transcriptions` with chess notation hint prompt.
 */
export async function transcribeAudioWithProvider(opts: {
  provider: AssistantProviderId;
  model: string;
  baseUrl: string;
  apiKey: string;
  audioBase64: string;
  mimeType: string;
  langHint?: string;
  signal?: AbortSignal;
}): Promise<{ text: string; engine: 'gemini' | 'whisper' }> {
  const cleanB64 = opts.audioBase64.replace(/^data:[^;]+;base64,/i, '').replace(/\s+/g, '');
  if (!cleanB64 || cleanB64.length < 64) {
    throw new Error('Κενή εγγραφή ήχου.');
  }
  if (cleanB64.length > MAX_AUDIO_BASE64_CHARS) {
    throw new Error('Η εγγραφή ήχου είναι πολύ μεγάλη (όριο 30 δευτερόλεπτα).');
  }
  const mime = cleanAudioMime(opts.mimeType || 'audio/webm');
  const urlCheck = validateProviderUrl(opts.provider, opts.baseUrl);
  if (!urlCheck.ok) throw new Error(urlCheck.error);
  const key = opts.apiKey.trim();
  if (!key) throw new Error('Λείπει το API key στις Ρυθμίσεις Βοηθού AI.');

  if (opts.provider === 'gemini') {
    const base = urlCheck.url.replace(/\/+$/, '').replace(/\/v1beta$/i, '');
    const model = (opts.model.trim() || providerPreset('gemini').defaultModel).replace(/^models\//, '');
    const url = `${base}/v1beta/models/${encodeURIComponent(model)}:generateContent`;
    const prompt = [
      'Transcribe the spoken chess command or question accurately in the exact language spoken (e.g. Greek, English, German, French, Spanish, Russian, Portuguese, Turkish).',
      'When chess moves are clearly spoken, normalize them cleanly into standard algebraic notation (e.g. "άλογο φ3" or "knight f3" -> "Nf3", "μικρό ροκέ" or "castles kingside" -> "O-O", "ε4" -> "e4"), while keeping all surrounding words in the spoken language.',
      'Output ONLY the clean transcript text with no quotes, no preamble, and no explanation. If the audio contains only silence, breathing, or background noise with no speech, return an empty string.',
    ].join(' ');

    const body = {
      contents: [
        {
          role: 'user',
          parts: [
            { text: prompt },
            { inlineData: { mimeType: mime, data: cleanB64 } },
          ],
        },
      ],
      generationConfig: {
        temperature: 0,
        maxOutputTokens: 320 + THINKING_ROOM,
      },
    };

    const data = await fetchJsonWithTimeout(
      url,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-goog-api-key': key,
        },
        body: JSON.stringify(body),
        signal: opts.signal,
      },
      key,
      35_000,
      { retry429: false },
    );

    const candidates = Array.isArray(data.candidates) ? (data.candidates as Array<Record<string, unknown>>) : [];
    const content = (candidates[0]?.content ?? {}) as Record<string, unknown>;
    const parts = Array.isArray(content.parts) ? (content.parts as Array<Record<string, unknown>>) : [];
    const text = parts
      .map((p) => (typeof p.text === 'string' ? p.text : ''))
      .join(' ')
      .replace(/\s+/g, ' ')
      .trim();
    return { text, engine: 'gemini' };
  }

  if (opts.provider === 'openai') {
    const buf = Buffer.from(cleanB64, 'base64');
    const form = new FormData();
    const blob = new Blob([buf], { type: mime });
    form.append('file', blob, `voice.${extForMime(mime)}`);
    form.append('model', 'gpt-transcribe');
    if (opts.langHint && /^[a-z]{2}$/i.test(opts.langHint.trim())) {
      form.append('languages[]', opts.langHint.trim().toLowerCase());
    }
    form.append('prompt', 'Chess moves and commands: e4, d4, Nf3, Nc6, Bc4, O-O, O-O-O, Stockfish, Leela, Maia, Sicilian, Caro-Kann.');

    const res = await fetch(`${urlCheck.url}/audio/transcriptions`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${key}` },
      body: form,
      signal: opts.signal,
    });
    const raw = await res.text();
    if (!res.ok) {
      throw new Error(scrubSecret(refusal(res.status, raw.slice(0, 240), raw), key));
    }
    let parsed: Record<string, unknown> = {};
    try {
      parsed = JSON.parse(raw) as Record<string, unknown>;
    } catch {
      return { text: raw.trim(), engine: 'whisper' };
    }
    return { text: String(parsed.text ?? '').trim(), engine: 'whisper' };
  }

  throw new Error('Ο επιλεγμένος πάροχος δεν υποστηρίζει απομακρυσμένη απομαγνητοφώνηση. Χρησιμοποιείται η αναγνώριση φωνής του browser.');
}
