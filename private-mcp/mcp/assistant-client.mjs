import { randomUUID } from 'node:crypto';
import { chessVocabulary } from './chess-vocabulary.mjs';
import { compositeTools, executeComposite } from './composite-tools.mjs';
import { compactPositionResult, focusedArguments, manualTools, validateInvocation, lookupToolsSemantic } from './unified-stdio.mjs';
import { createSemanticSearch, defaultEmbeddingEndpoint, defaultEmbeddingModel } from './semantic-tools.mjs';
import { userInfo } from 'node:os';
import { join } from 'node:path';
import { validateDirectInput } from './tool-input.ts';
import toolLocales from './tool-locales.json' with { type: 'json' };

// The desktop manager supplies the active loopback endpoint and its token.
// Neither the model nor the chat client can select a host or provide a token.
const boardChanges = new Set([
  'make_move', 'play_moves', 'set_fen', 'new_game', 'setup_game',
  'start_game', 'stop_game', 'resign', 'offer_draw', 'accept_draw', 'update_player'
]);
const boardNavigation = new Set([
  'open_game', 'get_game_by_id', 'switch_database', 'set_mode', 'go_to_move',
  'go_to_start', 'go_to_end', 'previous_move', 'next_move', 'search_database_games',
  'search_games', 'set_filter', 'clear_filter', 'load_filter', 'save_filter'
]);
export const protectedTool = name => manualTools.has(name) || boardChanges.has(name);
export function needsConfirmation(name, args) {
  return protectedTool(name) || boardNavigation.has(name) || (name === 'get_current_game' && args.navigate != null);
}

export async function connectPrivateTools(connection, language, signal) {
  const { port, token } = connection;
  if (!Number.isInteger(port) || port < 1024 || port > 65535 || !/^[a-f0-9]{64}$/.test(token))
    throw Error('Private MCP connection unavailable.');
  const url = 'http://127.0.0.1:' + port + '/mcp';
  async function rpc(method, params, timeout = 20000) {
    const id = randomUUID();
    const deadline = AbortSignal.timeout(timeout);
    const response = await fetch(url, {
      method: 'POST', redirect: 'error',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', Authorization: 'Bearer ' + token },
      body: JSON.stringify({ jsonrpc: '2.0', id, method, params }),
      signal: signal ? AbortSignal.any([signal, deadline]) : deadline
    });
    if (!response.ok) throw Error('Private MCP HTTP ' + response.status);
    const body = await response.text();
    const reply = response.headers.get('content-type')?.includes('text/event-stream')
      ? body.split('\n').filter(line => line.startsWith('data:')).map(line => JSON.parse(line.slice(5))).find(data => data.id === id)
      : JSON.parse(body);
    if (!reply || reply.id !== id || reply.error) throw Error(reply?.error?.message ?? 'Invalid private MCP reply.');
    return reply.result;
  }

  const list = await rpc('tools/list', {});
  const native = new Map(list.tools.map(tool => [tool.name, tool]));
  const catalog = new Map([...native, ...compositeTools.map(tool => [tool.name, tool])]);
  const names = Object.keys(chessVocabulary).sort();
  if (names.some(name => !catalog.get(name)?.inputSchema)) throw Error('Incomplete private MCP catalogue.');
  const tools = names.map(name => ({
    name, inputSchema: catalog.get(name).inputSchema,
    description: toolLocales[name]?.[language] ?? toolLocales[name]?.en ?? catalog.get(name).description,
    protected: protectedTool(name)
  }));

  async function invoke(name, args) {
    const result = await rpc('tools/call', { name, arguments: focusedArguments(name, args, native) }, 90000);
    const payload = name === 'get_position' ? compactPositionResult(result, args) : result;
    const content = payload.content?.find(item => item.type === 'text');
    if (payload.isError) throw Error(content?.text ?? 'Private MCP tool failed.');
    if (!content) {
      const image = payload.content?.find(item => item.type === 'image');
      if (image?.data) return { rendered: true, mimeType: image.mimeType, bytes: image.data.length };
      throw Error('Missing private MCP result.');
    }
    try { return JSON.parse(content.text); } catch { return { text: content.text }; }
  }

  async function call(name, args, approved = false) {
    if (!Object.hasOwn(chessVocabulary, name)) throw Error('Unknown private MCP tool.');
    if (!approved && needsConfirmation(name, args)) throw Error('Approval required.');
    if (compositeTools.some(tool => tool.name === name)) return executeComposite(name, args, invoke);
    const route = manualTools.has(name) ? 'call_chess_write' : 'call_chess_tool';
    const invocation = validateInvocation(route, { name, arguments: args }, native);
    return invoke(name, invocation.arguments);
  }
  const search = async query => {
    const indexFile = process.env.RURU_CHESS_EMBEDDING_INDEX ?? (process.env.RURU_PRIVATE_PROFILE
      ? join(process.env.RURU_PRIVATE_PROFILE, 'ToolIndex', 'chess-tool-index.json')
      : join(userInfo().homedir, 'Library', 'Application Support', 'oMLX', 'ToolIndex', 'chess-tool-index.json'));
    const result = await lookupToolsSemantic(native, query, createSemanticSearch({
      indexFile, endpoint: defaultEmbeddingEndpoint, model: defaultEmbeddingModel,
    }));
    return { names: result.tools.map(tool => tool.name), method: result.matchMethod, ambiguous: result.needsClarification };
  };
  const validate = (name, args) => {
    if (!names.includes(name)) throw Error('Unknown private MCP tool.');
    const schema = catalog.get(name).inputSchema;
    validateDirectInput(name === 'create_database' ? { ...schema, required: ['title'] } : schema, args);
    if (native.has(name) && !compositeTools.some(tool => tool.name === name))
      validateInvocation(manualTools.has(name) ? 'call_chess_write' : 'call_chess_tool', { name, arguments: args }, native);
  };
  return { tools, call, search, validate };
}
