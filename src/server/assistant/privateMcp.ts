import { randomUUID, createHash } from 'node:crypto';
import { isAbsolute, join } from 'node:path';
import { safeFileName } from '../text.ts';
import type { RegisteredTool, ToolRunContext } from './registry.ts';

type Fields = Record<string, unknown>;
export type PrivateConnection = { port: number; token: string };
type PrivateTool = { name: string; inputSchema: Fields; description: string; protected: boolean };
type PrivateClient = {
  tools: PrivateTool[];
  search: (query: string) => Promise<{ names: string[]; method: string; ambiguous: boolean }>;
  validate: (name: string, args: Fields) => void;
  call: (name: string, args: Fields, approved?: boolean) => Promise<unknown>;
};
type ClientModule = {
  connectPrivateTools: (connection: PrivateConnection, language: string, signal?: AbortSignal) => Promise<PrivateClient>;
  needsConfirmation: (name: string, args: Fields) => boolean;
};

const clientModule = new URL('../../../private-mcp/mcp/assistant-client.mjs', import.meta.url).href;
const loadClient = (): Promise<ClientModule> => import(clientModule);
const prefix = 'mcp_';
const lifetime = 10 * 60 * 1000;

interface Session {
  id: string;
  white: string;
  black: string;
  gameUri: string | null;
  databaseName?: string;
  dbId?: string;
  busy?: string;
  gameMode: string;
}
interface Selection {
  session: Session;
  message: string;
  expires: number;
  token: string;
  position: string;
}

interface Pending {
  name: string;
  args: Fields;
  expires: number;
  token: string;
  boards: string;
  position?: string;
}

/** One bridge per desktop. The private server's bearer token stays in the server
 * process and never enters a chat, a tool schema, or a confirmation payload. */
export class PrivateMcp {
  private readonly pending = new Map<string, Pending>();
  private readonly choices = new Map<string, Selection>();
  private readonly connection: () => PrivateConnection | undefined;
  private readonly language: () => string;
  private readonly enabled: () => boolean;
  private readonly databaseDir: () => string;

  constructor(connection: () => PrivateConnection | undefined, language: () => string, enabled: () => boolean, databaseDir: () => string) {
    this.connection = connection;
    this.language = language;
    this.enabled = enabled;
    this.databaseDir = databaseDir;
  }

  private current(): PrivateConnection {
    if (!this.enabled()) throw Error('Private MCP tools require a local AI model.');
    const connection = this.connection();
    if (!connection) throw Error('Start the MCP connection in Settings.');
    return connection;
  }

  async catalogue(signal?: AbortSignal) {
    const module = await loadClient();
    const connection = this.current();
    const client = await module.connectPrivateTools(connection, this.language(), signal);
    return { client, connection, module };
  }

  async status() {
    const { client } = await this.catalogue();
    return { tools: client.tools.map(({ name, protected: guarded }) => ({ name, protected: guarded })) };
  }

  private async sessions(client: PrivateClient): Promise<Session[]> {
    const sessions = await client.call('list_sessions', {});
    if (!Array.isArray(sessions)) throw Error('Invalid board list.');
    return sessions;
  }

  private async snapshot(client: PrivateClient, session: Session) {
    const state = await client.call('get_position', { sessionId: session.id, includePgn: true, allMoves: true }) as Fields;
    if (state.sessionId !== session.id || state.gameUri !== session.gameUri || typeof state.fen !== 'string')
      throw Error('The board has changed.');
    return { position: JSON.stringify([state.fen, state.ply, state.currentPathKey, state.pgn]), fen: state.fen };
  }

  async chooseBoard(message: string, choice?: string, signal?: AbortSignal) {
    const { client, connection } = await this.catalogue(signal);
    const sessions = (await this.sessions(client)).filter(s => !s.id.startsWith('bot:') && s.gameMode !== 'play');
    const now = Date.now();
    for (const [id, request] of this.choices) if (request.expires <= now) this.choices.delete(id);
    if (choice) {
      const item = this.choices.get(choice);
      this.choices.delete(choice);
      const target = sessions.find(s => s.id === item?.session.id);
      if (!item || !target || item.message !== message || item.token !== connection.token ||
          target.gameUri !== item.session.gameUri || target.busy ||
          (await this.snapshot(client, target)).position !== item.position)
        throw Error('The selected board has changed. Select it again.');
      return { session: target };
    }
    if (!sessions.length) throw Error('No analysis board is open.');
    if (sessions.length === 1) return { session: sessions[0] };
    const options: Array<{ id: string; label: string }> = [];
    for (const [i, session] of sessions.entries()) {
      if (session.busy) continue;
      const snapshot = await this.snapshot(client, session);
      const id = randomUUID();
      this.choices.set(id, { session, message, token: connection.token, expires: now + lifetime, position: snapshot.position });
      const game = session.gameUri?.split('/').at(-1);
      const number = snapshot.fen.split(' ')[5];
      const side = snapshot.fen.split(' ')[1] === 'w' ? '.' : '…';
      const label = [String(i + 1), session.white + ' – ' + session.black, session.databaseName,
        game ? '#' + game : '', number + side].filter(Boolean).join(' · ');
      options.push({ id, label });
    }
    if (!options.length) throw Error('No analysis board is available.');
    return { options };
  }

  async previews(id?: string) {
    const { client } = await this.catalogue();
    const sessions = (await this.sessions(client)).filter(s => !s.busy && !s.id.startsWith('bot:') && s.gameMode !== 'play');
    const list = [];
    for (const session of sessions) {
      const state = await client.call('get_position', { sessionId: session.id, includePgn: true, allMoves: true }) as Fields;
      if (state.sessionId !== session.id || state.gameUri !== session.gameUri || typeof state.pgn !== 'string')
        throw Error('The board has changed.');
      const label = [session.white + ' – ' + session.black, session.databaseName,
        session.gameUri?.split('/').at(-1), state.ply].filter(Boolean).join(' · ');
      const key = createHash('sha256').update(JSON.stringify([session.id, state.fen, state.ply, state.currentPathKey, state.pgn])).digest('hex');
      if (id === key) return { id, label, pgn: state.pgn, ply: state.ply };
      list.push({ id: key, label });
    }
    if (id) throw Error('The board has changed. Select it again.');
    return list;
  }

  private async boards(client: PrivateClient): Promise<string> {
    const sessions = await this.sessions(client);
    return JSON.stringify(sessions.map(s => [s.id, s.gameUri, s.dbId, s.gameMode, s.busy]));
  }

  private async ask(client: PrivateClient, connection: PrivateConnection, name: string, args: Fields, ctx: ToolRunContext) {
    const now = Date.now();
    for (const [id, request] of this.pending) if (request.expires <= now) this.pending.delete(id);
    if (this.pending.size >= 64) throw Error('Too many pending requests.');
    const id = randomUUID();
    const copy = structuredClone(args);
    if (name === 'create_database') {
      const title = String(copy.title ?? '').trim();
      if (!title || title.startsWith('.') || safeFileName(title) !== title) throw Error('Invalid database name.');
      if (copy.path == null || copy.path === '' || copy.path === title) {
        copy.path = join(this.databaseDir(), title);
      } else if (typeof copy.path !== 'string' || !isAbsolute(copy.path)) {
        throw Error('Provide an absolute database directory or use the default directory.');
      }
    }
    let position: string | undefined;
    let boardLabel = '';
    if (typeof copy.sessionId === 'string') {
      const session = (await this.sessions(client)).find(s => s.id === copy.sessionId);
      if (!session) throw Error('The selected board is unavailable.');
      const snapshot = await this.snapshot(client, session);
      position = snapshot.position;
      boardLabel = [session.white + ' – ' + session.black, session.databaseName,
        session.gameUri ? '#' + session.gameUri.split('/').at(-1) : '', snapshot.fen].filter(Boolean).join(' · ');
    }
    const target = copy.dbId ?? copy.database;
    let targetName = '';
    if (typeof target === 'string') {
      const databases = await client.call('list_databases', {});
      const database = Array.isArray(databases) ? databases.find(db => db.id === target || db.title === target) : undefined;
      if (name === 'save_game' && (!database?.available || database.canSaveCopy === false || (database.readOnly && !database.canSaveCopy)))
        throw Error('The requested database is not writable.');
      targetName = database?.title ?? target;
    }
    const summary = name === 'save_game' ? [boardLabel, targetName].filter(Boolean).join(' → ') :
      [name, boardLabel, targetName, JSON.stringify(copy)].filter(Boolean).join(' · ');
    if (summary.length > 8000) throw Error('The request is too long to review.');
    const boards = await this.boards(client);
    this.pending.set(id, { name, args: copy, expires: now + lifetime, token: connection.token, boards, position });
    ctx.confirmations.push({
      id, kind: 'private_mcp', status: 'pending', payload: { id },
      titleEl: name === 'save_game' ? 'Αποθήκευση παρτίδας' : 'Έγκριση ενέργειας MCP',
      titleEn: name === 'save_game' ? 'Save game' : 'Approve MCP action',
      summaryEl: summary, summaryEn: summary
    });
    return { approvalRequired: true, performed: false, tool: name };
  }

  async confirm(id: string) {
    const pending = this.pending.get(id);
    if (!pending || pending.expires <= Date.now()) throw Error('Approval expired. Request the action again.');
    this.pending.delete(id);
    const { client, connection } = await this.catalogue();
    if (connection.token !== pending.token || await this.boards(client) !== pending.boards)
      throw Error('The private connection or board has changed. Request the action again.');
    if (pending.position) {
      const session = (await this.sessions(client)).find(s => s.id === pending.args.sessionId);
      if (!session || (await this.snapshot(client, session)).position !== pending.position)
        throw Error('The selected board has changed. Request the action again.');
    }
    const result = await client.call(pending.name, pending.args, true);
    if (result === false || (result && typeof result === 'object' && 'ok' in result && result.ok === false))
      throw Error('The private MCP operation was rejected.');
    return { ok: true, tool: pending.name };
  }

  async register(registry: Map<string, RegisteredTool>, signal?: AbortSignal, direct = false) {
    const { client, connection, module } = await this.catalogue(signal);
    for (const tool of client.tools) {
      const name = prefix + tool.name;
      const description = tool.description + (tool.protected ? ' Requires explicit user approval.' : '') +
        (tool.name === 'create_database' ? ' Supply a title, omit path for the default library directory.' : '');
      const parameters = tool.name === 'create_database' ? { ...tool.inputSchema, required: ['title'] } : tool.inputSchema;
      registry.set(name, {
        schema: { name, description, parameters },
        tier: tool.protected ? 'confirm' : 'read',
        labelEn: 'MCP · ' + tool.name, labelEl: 'MCP · ' + tool.name,
        execute: async (args, ctx) => {
          if (this.current().token !== connection.token) throw Error('The MCP connection changed.');
          if ((tool.inputSchema.properties as Fields | undefined)?.sessionId && tool.name !== 'get_database_summary') {
            const sessions = await this.sessions(client);
            const id = ctx.sessionId ?? ctx.board?.sessionId;
            if (id && args.sessionId && args.sessionId !== id) throw Error('The selected board does not match the request.');
            const selected = id ?? (sessions.length === 1 ? sessions[0].id : undefined);
            if (!selected || !sessions.some(s => s.id === selected)) throw Error('Please select a board first.');
            args = { ...args, sessionId: selected };
          }
          if (direct) client.validate(tool.name, args);
          if (module.needsConfirmation(tool.name, args)) return this.ask(client, connection, tool.name, args, ctx);
          const value = await client.call(tool.name, args);
          if (value && typeof value === 'object' && !Array.isArray(value)) {
            const result = value as Fields;
            if (typeof result.fen === 'string') ctx.seenFens.add(result.fen);
            return result;
          }
          return { result: value };
        }
      });
    }
  }

  close() {
    this.pending.clear();
    this.choices.clear();
  }
}
