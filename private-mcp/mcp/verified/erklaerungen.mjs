export const model = 'mlx-community--Qwen3.5-4B-OptiQ-4bit';
export async function modelReply(input, timeout, signal) {
  const deadline = AbortSignal.timeout(timeout);
  let response, data;
  try {
    response = await fetch('http://127.0.0.1:29175/v1/chat/completions', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input),
      signal: signal ? AbortSignal.any([signal, deadline]) : deadline, redirect: 'error'
    });
    if (response.ok) data = await response.json();
  } catch (error) {
    signal?.throwIfAborted();
    const reason = deadline.aborted ? 'Zeitüberschreitung' : 'keine lesbare Antwort';
    throw Error('Lokaler Prüfdienst Qwen3.5 4B · ' + reason + '.', { cause: error });
  }
  if (!response.ok) throw Error('Lokaler Prüfdienst Qwen3.5 4B · HTTP ' + response.status);
  if (data.model !== model || typeof data.choices?.[0]?.message?.content !== 'string')
    throw Error('Lokaler Prüfdienst Qwen3.5 4B · unerwartetes Modell oder ungültige Antwort.');
  return data;
}
