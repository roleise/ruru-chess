/**
 * AI programs on this computer can use Ruru through the Model Context Protocol (mcpProtocol.ts): `/api/mcp`, off until
 * the user turns it on in Settings, with a key of its own. They only read; a change opens a question in Ruru's window,
 * and only the answer there lets it happen. Programs that start a command instead use mcpStdio.ts.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { ChatBoardContext, ConfirmationCard, McpInfo } from '../../core/assistant/types.ts';
import { START_FEN } from '../../core/chess.ts';
import { decodeGame } from '../../core/codec.ts';
import { writeGame } from '../../core/pgn.ts';
import { HANDLED, type Router } from '../http.ts';
import { APP_DIR, ensureDir } from '../paths.ts';
import { noDb, resolveDb } from './dbOtbTools.ts';
import { CHANGE_TOOLS, READ_TOOLS, answer, localToolDescription, checkHeaders, rpcError, say, type Answer, type ToolReply } from './mcpProtocol.ts';
import { createToolRegistry, fitArguments, type AssistantServices, type RegisteredTool, type ToolRunContext } from './registry.ts';

/** Many clients give up after a minute. What needs longer goes on, and the same call again brings its result. */
const WAIT_MS = 45_000;
const KEEP_MS = 10 * 60_000;
const PGN_MAX = 40_000;
/** An argument in the question to the user, at most. */
const SHOWN_MAX = 80;

/** Arguments for the chat inside Ruru: they move its window, or spend the user's own AI key. */
const CHAT_ONLY = ['openInDbTab', 'openOtbTab', 'withAiComments'];
/** Descriptions that speak of Ruru's window. */
const DESCRIPTIONS: Record<string, string> = {
  search_games: 'Searches the games of a local database by player, colour, event, ECO code, year, Elo, result, or a position (FEN). Defaults to "My Games".',
  save_repertoire_to_db: 'Asks to save a repertoire of build_repertoire_preview, by its previewId, as a new local database.',
  search_otb_tournaments:
    'Searches the directory of over the board tournaments by country, city, dates, time control, fee, prizes, norms, or offers for a player. Final details are in the official announcement.',
};

type Fields = Record<string, unknown>;

interface Stored {
  enabled: boolean;
  key: string;
  /** where Ruru listens now, for mcpStdio.ts */
  port: number;
}

export function registerMcp(
  r: Router,
  services: AssistantServices,
  confirm: (kind: string, payload: Fields) => Promise<object>,
  { file = path.join(APP_DIR, 'mcp.json'), waitMs = WAIT_MS } = {},
): { listening: (port: number) => void } {
  const { lib } = services;

  let stored: Stored = { enabled: false, key: '', port: 0 };
  try {
    stored = { ...stored, ...(JSON.parse(fs.readFileSync(file, 'utf8')) as Partial<Stored>) };
  } catch {
    // never turned on
  }
  const store = (change: Partial<Stored>) => {
    stored = { ...stored, ...change };
    ensureDir(path.dirname(file));
    fs.writeFileSync(file, JSON.stringify(stored), { mode: 0o600 });
  };

  // ---------------------------------------------------------------------------
  // The tools

  const getGame: RegisteredTool = {
    tier: 'read',
    labelEl: 'Παρτίδα',
    labelEn: 'Game',
    schema: {
      name: 'get_game',
      description: 'Reads one game as PGN, with its variations and comments. dbId and gameId come from search_games.',
      parameters: { type: 'object', properties: { dbId: { type: 'string' }, gameId: { type: 'number' } }, required: ['dbId', 'gameId'] },
    },
    execute: async (args) => {
      const target = resolveDb(lib, { dbId: args.dbId });
      if (!target) return noDb(lib, args.dbId);
      const g = lib.handle(target.id).db.getGame(Number(args.gameId));
      if (!g) return { ok: false, error: 'No such game in this database.' };
      const game = decodeGame(g.tokens, g.comments, g.fen ?? START_FEN);
      game.headers = { ...game.headers, ...g.headers };
      const pgn = writeGame(game, { maxLine: 0 });
      if (pgn.length <= PGN_MAX) return { pgn };
      return { pgn: writeGame(game, { maxLine: 0, comments: false, variations: false }), note: 'Too long: without its variations and comments.' };
    },
  };
  const registry = createToolRegistry(services).set('get_game', getGame);

  const describe = (name: string) => {
    const { description, parameters } = registry.get(name)!.schema;
    const properties = Object.fromEntries(Object.entries(parameters.properties as Fields).filter(([k]) => !CHAT_ONLY.includes(k)));
    return {
      name,
      call: CHANGE_TOOLS.includes(name) ? 'request_change' : 'use_tool',
      description: localToolDescription(name, lib.settings.language, DESCRIPTIONS[name] ?? description),
      arguments: { ...parameters, properties },
    };
  };

  function find(query: string) {
    const words = query.toLowerCase().match(/[\p{L}0-9]+/gu) ?? [];
    const tools = [...READ_TOOLS, ...CHANGE_TOOLS].map(describe).map((tool) => {
      const text = [tool.name, tool.description, ...['de', 'en', 'el'].map(lang => localToolDescription(tool.name, lang, ''))].join(' ').toLowerCase();
      // ("evaluate" also finds "evaluations")
      return { tool, hits: words.filter((w) => text.includes(w.length > 6 ? w.slice(0, 6) : w)).length };
    });
    const found = tools.filter((t) => t.hits).sort((a, b) => b.hits - a.hits).slice(0, 5);
    if (!found.length) return { tools: tools.map((t) => t.tool) };
    return { tools: found.map((t) => t.tool), others: tools.filter((t) => !found.includes(t)).map((t) => t.tool.name) };
  }

  // ---------------------------------------------------------------------------
  // The windows: the board that is open, and the user's answer to a change

  type Seen = { board: ChatBoardContext | null; at: number };
  const boardQuestions = new Map<string, (window: Seen) => void>();
  /** The board of the window that the user looked at last. */
  function openBoard(): Promise<ChatBoardContext | null> {
    return new Promise((resolve) => {
      const id = crypto.randomUUID();
      let waiting = r.clientCount;
      let last: Seen = { board: null, at: -1 };
      const done = () => {
        clearTimeout(timer);
        boardQuestions.delete(id);
        resolve(last.board);
      };
      const timer = setTimeout(done, 500);
      boardQuestions.set(id, (window) => {
        if (window.board && window.at > last.at) last = window;
        if (--waiting <= 0) done();
      });
      r.broadcast('mcpBoard', { id });
    });
  }
  r.post('/api/assistant/mcp/board', (req) => boardQuestions.get(req.body?.id)?.(req.body as Seen));

  let asking: {
    card: ConfirmationCard;
    uiActions?: unknown[];
    toolResult?: Record<string, unknown>;
    answered: (reply: ToolReply) => void;
  } | null = null;
  /** (without the payload: it may hold a whole PGN) */
  const shown = () => asking && { ...asking.card, payload: {} };
  const ask = (next: typeof asking) => {
    asking = next;
    r.broadcast('mcpAsk', shown());
  };
  /** What an allowed change does in the window. The first main window that takes it does it, however many are open. */
  let todo: { id: string; actions: unknown[]; taken: () => void } | null = null;
  const inOneWindow = (actions: unknown[]) =>
    new Promise<boolean>((resolve) => {
      const id = crypto.randomUUID();
      const late = setTimeout(() => {
        if (todo?.id === id) todo = null;
        resolve(false);
      }, Math.min(3000, waitMs));
      todo = {
        id,
        actions,
        taken: () => {
          clearTimeout(late);
          resolve(true);
        },
      };
      r.broadcast('mcpUiActions', { id });
    });
  r.post('/api/assistant/mcp/take', (req) => {
    if (!todo || todo.id !== req.body?.id) return { actions: [] };
    const { actions, taken } = todo;
    todo = null;
    taken();
    return { actions };
  });

  /** The chat in a separate window: what only the main one has. */
  r.post('/api/assistant/main-window', async (req) => ({ done: await inOneWindow([req.body?.actions ?? []].flat()) }));

  r.post('/api/assistant/mcp/answer', async (req) => {
    const question = asking;
    if (!question || question.card.id !== req.body?.id) return;
    ask(null);
    if (req.body.allow !== true) return question.answered(say({ allowed: false, note: 'The user said no.' }));
    try {
      if (question.card.kind === 'mcp_ui_action') {
        const done = !question.uiActions?.length || (await inOneWindow(question.uiActions));
        return question.answered(
          done
            ? say({ allowed: true, ...(question.toolResult ?? {}) })
            : say({ allowed: true, error: 'The main window of Ruru Chess is closed, so nothing happened. Ask the user to open it.' }, true),
        );
      }
      const { entry } = (await confirm(question.card.kind, question.card.payload)) as { entry: { id: string; name: string; games: number } };
      question.answered(say({ allowed: true, database: { id: entry.id, name: entry.name, games: entry.games } }));
    } catch (e) {
      question.answered(say({ allowed: true, error: (e as Error).message }, true));
      throw e;
    }
  });

  // ---------------------------------------------------------------------------

  async function run(name: string, args: Fields, signal: AbortSignal): Promise<ToolReply> {
    const tool = describe(name);
    const { properties, required } = tool.arguments as { properties: Fields; required: string[] };
    const missing = required.filter((k) => args[k] === undefined);
    if (missing.length) return say({ error: `Missing arguments: ${missing.join(', ')}`, tool }, true);
    const unknown = Object.keys(args).filter((k) => !(k in properties) && !CHAT_ONLY.includes(k));
    if (unknown.length) return say({ error: `Unknown arguments: ${unknown.join(', ')}`, tool }, true);
    args = fitArguments(registry.get(name)!.schema, args);

    const ctx: ToolRunContext = { lang: lib.settings.language === 'el' ? 'el' : 'en', signal, seenFens: new Set(), confirmations: [], badges: [], uiActions: [] };
    // the board that is open: for the tools that work on it, and for the ones that may begin from it
    const begins = name === 'start_bot_game' || name === 'start_wise_owl_quiz';
    const shares = name === 'start_shared_analysis' && args.fromCurrentBoard !== false && !args.pgn;
    const onBoard = begins ? args.fromCurrentPosition === true : name === 'get_current_position' || shares || ('fen' in properties && name !== 'search_games' && name !== 'start_shared_analysis');
    if (onBoard && !args.fen) {
      const board = await openBoard();
      if (!board && !shares) return say({ error: name === 'get_current_position' || begins ? 'No board is open in Ruru Chess.' : 'No board is open in Ruru Chess: give a fen.' }, true);
      if (board) ctx.board = board;
    }
    const chatOnly = Object.fromEntries(CHAT_ONLY.map((k) => [k, false]));
    const regTool = registry.get(name)!;
    const result = await regTool.execute({ ...args, ...chatOnly }, ctx);
    if (name === 'get_current_position' && ctx.board) {
      return say({ ...result, pgn: ctx.board.pgn?.slice(0, PGN_MAX), dbId: ctx.board.sourceDbId, gameId: ctx.board.sourceGameId });
    }
    if (result.ok === false) return say(result, true);

    let card = ctx.confirmations[0];
    let pendingUiActions: unknown[] | undefined;
    if (!card && CHANGE_TOOLS.includes(name)) {
      const summary = Object.entries(args)
        .filter(([, v]) => v !== undefined && v !== '')
        .map(([k, v]) => {
          const text = (Array.isArray(v) ? v.join(', ') : String(v)).replace(/\s+/g, ' ');
          return `${k}: ${text.length > SHOWN_MAX ? `${text.slice(0, SHOWN_MAX)}…` : text}`;
        })
        .join(' · ');
      card = {
        id: crypto.randomUUID(),
        kind: 'mcp_ui_action',
        titleEl: regTool.labelEl,
        titleEn: regTool.labelEn,
        summaryEl: summary ? `${regTool.labelEl} (${summary})` : regTool.labelEl,
        summaryEn: summary ? `${regTool.labelEn} (${summary})` : regTool.labelEn,
        payload: { tool: name, args },
        status: 'pending',
      };
      pendingUiActions = ctx.uiActions ?? [];
    }
    if (!card) return say(result, false);

    if (asking) return say({ error: 'The last question is still open in the Ruru Chess window. Ask the user to answer it first.' }, true);
    signal.addEventListener('abort', () => asking?.card === card && ask(null));
    return new Promise((answered) => ask({ card, uiActions: pendingUiActions, toolResult: result, answered }));
  }

  const jobs = new Map<string, { reply: Promise<ToolReply>; stop: AbortController }>();

  async function call(gateway: string, input: Fields, signal: AbortSignal): Promise<ToolReply> {
    if (gateway === 'find_tool') return say(find(String(input.query ?? '')));
    const allowed = gateway === 'use_tool' ? READ_TOOLS : CHANGE_TOOLS;
    const name = String(input.name);
    if (!allowed.includes(name)) return say({ error: `${gateway} has no tool "${name}"`, tools: allowed }, true);
    let args = (input.arguments ?? {}) as Fields | string;
    try {
      if (typeof args === 'string') args = JSON.parse(args) as Fields; // (some models write them as text)
    } catch {
      return say({ error: 'arguments is not a JSON object' }, true);
    }

    const id = JSON.stringify([name, args]);
    let job = jobs.get(id);
    if (!job) {
      const stop = new AbortController();
      const reply = run(name, args, stop.signal).catch((e: Error) => say({ error: e.message }, true));
      jobs.set(id, (job = { reply, stop }));
      void reply.then(() => setTimeout(() => jobs.delete(id), KEEP_MS).unref());
    }
    const { reply, stop } = job;
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<null>((resolve) => {
      timer = setTimeout(resolve, waitMs, null);
      signal.addEventListener('abort', () => {
        stop.abort();
        jobs.delete(id);
        resolve(null);
      });
    });
    const result = await Promise.race([reply, late]);
    clearTimeout(timer);
    if (result) {
      jobs.delete(id);
      return result;
    }
    const why = gateway === 'use_tool' ? 'Ruru is still working on it.' : 'The question is open in the Ruru Chess window: ask the user to answer it there.';
    return say({ waiting: true, note: `${why} Make the same call again for the result.` });
  }

  // ---------------------------------------------------------------------------
  // The address

  const hash = (s: string) => crypto.createHash('sha256').update(s).digest();
  /** (older programs keep the line open when they give up, and say so in a message) */
  const running = new Map<unknown, AbortController>();
  r.post('/api/mcp', async (req) => {
    const { res, raw, body } = req;
    const send = (a: Answer) => {
      res.writeHead(a.status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...(a.status === 401 ? { 'WWW-Authenticate': 'Bearer' } : {}) });
      res.end(a.body && JSON.stringify(a.body));
      return HANDLED;
    };
    if (!stored.enabled) return send(rpcError(403, -32000, 'The connection for AI programs is off. The user can turn it on in Ruru Chess: Settings, AI Assistant.'));
    if (!crypto.timingSafeEqual(hash(raw.headers.authorization ?? ''), hash(`Bearer ${stored.key}`))) {
      return send(rpcError(401, -32000, 'Wrong key. The right one is in Ruru Chess: Settings, AI Assistant.'));
    }
    if (body?.method === 'notifications/cancelled') running.get(body.params?.requestId)?.abort();
    const gone = new AbortController();
    res.on('close', () => res.writableFinished || gone.abort());
    if (body?.id !== undefined) running.set(body.id, gone);
    const reply = checkHeaders(body, raw.headers) ?? (await answer(body, (name, args) => call(name, args, gone.signal), lib.settings.language));
    if (running.get(body?.id) === gone) running.delete(body?.id);
    return send(reply);
  });
  // (no stream of events, no session to end)
  for (const method of ['GET', 'DELETE']) {
    r.add(method, '/api/mcp', ({ res }) => {
      res.writeHead(405, { Allow: 'POST' }).end();
      return HANDLED;
    });
  }

  // ---------------------------------------------------------------------------
  // Settings

  const info = (): McpInfo => ({
    enabled: stored.enabled,
    url: `http://127.0.0.1:${stored.port}/api/mcp`,
    key: stored.key,
    // (an AppImage runs from another folder every time)
    command: process.env.APPIMAGE ? null : { command: process.execPath, args: [fileURLToPath(new URL('./mcpStdio.ts', import.meta.url)), file] },
    asking: shown(),
  });
  r.get('/api/assistant/mcp', () => info());
  r.post('/api/assistant/mcp', (req) => {
    const { enabled, newKey } = req.body as { enabled?: boolean; newKey?: boolean };
    store({
      enabled: enabled ?? stored.enabled,
      key: newKey || !stored.key ? crypto.randomBytes(24).toString('base64url') : stored.key,
      port: req.raw.socket.localPort!,
    });
    return info();
  });

  return {
    listening: (port) => {
      if (stored.enabled && stored.port !== port) store({ port });
    },
  };
}
