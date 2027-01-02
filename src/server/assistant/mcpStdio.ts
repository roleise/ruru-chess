/**
 * For AI programs that start a command instead of connecting to an address: JSON-RPC lines on stdin and stdout. The
 * tools run in the open Ruru; everything else is answered here, so the program connects even while Ruru is closed.
 * `node mcpStdio.ts <mcp.json>`, the file where Ruru keeps its port and key (mcp.ts).
 */
import fs from 'node:fs';
import readline from 'node:readline';
import { answer, say, type ToolReply } from './mcpProtocol.ts';

const running = new Map<unknown, AbortController>();

async function call(name: string, args: Record<string, unknown>, signal: AbortSignal): Promise<ToolReply> {
  try {
    const { port, key } = JSON.parse(fs.readFileSync(process.argv[2], 'utf8')) as { port: number; key: string };
    const res = await fetch(`http://127.0.0.1:${port}/api/mcp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }),
      signal,
    });
    const { result, error } = (await res.json()) as { result?: ToolReply; error?: { message: string } };
    return result ?? say({ error: error?.message }, true);
  } catch {
    return say({ error: 'Ruru Chess is not open on this computer. Ask the user to open it, then try again.' }, true);
  }
}

const lines = readline.createInterface({ input: process.stdin });
lines.on('line', async (line) => {
  if (!line.trim()) return;
  let msg: { id?: unknown; method?: string; params?: { requestId?: unknown } };
  try {
    msg = JSON.parse(line);
  } catch {
    return;
  }
  if (msg.method === 'notifications/cancelled') running.get(msg.params?.requestId)?.abort();
  const stop = new AbortController();
  if (msg.id !== undefined) running.set(msg.id, stop);
  const { body } = await answer(msg, (name, args) => call(name, args, stop.signal));
  running.delete(msg.id);
  if (body && !stop.signal.aborted) process.stdout.write(JSON.stringify(body) + '\n');
});
lines.on('close', () => process.exit(0));
