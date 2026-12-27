import { spawn } from 'node:child_process';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createInterface } from 'node:readline';
import { existsSync, statSync } from 'node:fs';

const app = '/Applications/Schach/Ruru Chess.app/Contents/Resources/app/private-mcp';
const bundledTools = fileURLToPath(new URL('./tools/', import.meta.url));
const toolRoot = existsSync(bundledTools) ? bundledTools : join(homedir(), 'Library/Application Support/oMLX');
const adapters = {
  RuruChess: join(app, 'mcp/managed-stdio.mjs'),
  ChessRoller: join(toolRoot, 'ChessRoller-MCP/managed-stdio.mjs')
};
const load = name => import(pathToFileURL(join(app, name)).href);
export const chess = await load('src/core/chess.ts');
export const pgn = await load('src/core/pgn.ts');
const { segmentFromPosition } = await load('mcp/game-segment.mjs');
const { resolveDatabase } = await load('mcp/composite-tools.mjs');
const { chessVocabulary } = await load('mcp/chess-vocabulary.mjs');
const { manualTools } = await load('mcp/unified-stdio.mjs');
export const toolNames = Object.keys(chessVocabulary).sort();
export const requiresWrite = name => manualTools.has(name);
const boardChanges = new Set(['make_move', 'play_moves', 'set_fen', 'new_game', 'setup_game',
  'start_game', 'stop_game', 'resign', 'offer_draw', 'accept_draw', 'update_player']);
export const needsApproval = name => requiresWrite(name) || boardChanges.has(name);
export const { readIntent, finalAnswer } = await load('mcp/chess-answers.mjs');

export async function validateArguments(tool, args) {
  const schema = tool.inputSchema;
  if (!args || typeof args !== 'object' || Array.isArray(args)) throw Error('Ein JSON-Objekt mit Argumenten wird benötigt.');
  const extra = Object.keys(args).filter(key => !Object.hasOwn(schema.properties ?? {}, key));
  if (extra.length) throw Error('Unbekannte Felder: ' + extra.join(', '));
  const missing = (schema.required ?? []).filter(key => !Object.hasOwn(args, key));
  if (missing.length) throw Error('Fehlende Angaben: ' + missing.join(', '));
  if (tool.invokeVia === tool.name) {
    // Die vier kombinierten Werkzeuge haben eigene, vom jeweiligen Adapter geprüfte Schemas.
    for (const [key, value] of Object.entries(args)) {
      const field = schema.properties[key];
      const type = field.type;
      if ((type === 'integer' ? !Number.isSafeInteger(value) : typeof value !== type) ||
          (field.enum && !field.enum.includes(value)) || value < field.minimum || value > field.maximum)
        throw Error('Ungültiger Wert für ' + key);
    }
    return;
  }
  const { compatibleToolInput } = await load('mcp/tool-input.ts');
  const check = compatibleToolInput(tool.name, { safeParse: data => ({ success: true, data }) });
  const result = check['~standard'].validate(args).value;
  if (!result.ok) throw Error(result.message);
}

// Eine Verbindung pro Dialog. Der Prozess bekommt nur die für den Adapter benötigte Umgebung.
export async function connect(program) {
  if (!Object.hasOwn(adapters, program)) throw Error('Bitte RuruChess oder ChessRoller wählen.');
  const child = spawn(process.execPath, [adapters[program], '--unified'], {
    env: { HOME: homedir(), PATH: '/opt/homebrew/bin:/usr/bin:/bin', LANG: 'de_DE.UTF-8',
      RURU_CHESS_EMBEDDING_INDEX: join(toolRoot, 'ToolIndex/chess-tool-index.json') },
    stdio: ['pipe', 'pipe', 'inherit']
  });
  const lines = createInterface({ input: child.stdout, crlfDelay: Infinity });
  let sequence = 0, pending, failure;
  function fail(error) {
    failure = error;
    pending?.reject(error);
  }
  child.on('error', fail);
  child.stdin.on('error', fail);
  child.on('exit', () => fail(Error('Schachadapter beendet.')));
  lines.on('line', line => {
    try {
      const message = JSON.parse(line);
      if (message.id !== pending?.id || !pending) return;
      if (message.error) pending.reject(Error(message.error.message));
      else pending.resolve(message.result);
    } catch (error) { fail(error); }
  });
  function close() {
    lines.close();
    child.stdin.end();
    if (child.exitCode === null) child.kill();
  }
  async function rpc(method, params = {}) {
    if (failure) throw failure;
    if (pending) throw Error('Parallele Adapteranfrage.');
    const id = ++sequence;
    const message = JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n';
    let timer;
    try {
      return await new Promise((resolve, reject) => {
        pending = { id, resolve, reject };
        timer = setTimeout(() => reject(Error('Zeitüberschreitung beim Schachadapter.')), 45000);
        child.stdin.write(message);
      });
    } finally {
      clearTimeout(timer);
      pending = undefined;
    }
  }
  async function call(name, args) {
    const result = await rpc('tools/call', { name, arguments: args });
    const text = result?.content?.find(item => item.type === 'text')?.text;
    if (!text) throw Error('Leere MCP-Antwort.');
    let value;
    try { value = JSON.parse(text); }
    catch { throw Error(text.slice(0, 1000)); }
    if (result.isError || value?.error) throw Error(value?.error || 'Schachserver meldet einen Fehler.');
    return value;
  }
  try {
    await rpc('initialize', { protocolVersion: '2025-03-26', capabilities: {},
      clientInfo: { name: 'Schach-Terminal', version: '1.0' } });
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n');
    const { tools } = await rpc('tools/list');
    if (!tools.some(t => t.name === 'call_chess_write')) throw Error('Freigabeweg fehlt.');
    const read = (name, args = {}) => call('call_chess_tool', { name, arguments: args });
    const find = query => call('find_chess_tool', { query });
    // Routing ausschließlich anhand der vom Adapter bestätigten, exakten Kennung.
    async function resolveTool(name) {
      if (!toolNames.includes(name)) throw Error('Unbekanntes Werkzeug: ' + name);
      const answer = await find(name);
      const tool = answer.tools?.[0];
      if (tool?.name !== name || answer.needsClarification || !tool.inputSchema)
        throw Error('Werkzeug nicht eindeutig verfügbar: ' + name);
      const direct = tools.some(t => t.name === name);
      const route = manualTools.has(name) ? 'call_chess_write' : direct ? name : 'call_chess_tool';
      if (tool.invokeVia !== route) throw Error('Abweichender Aufrufweg: ' + name);
      return tool;
    }
    async function dispatch(tool, args, allowClear = false) {
      if (manualTools.has(tool.name))
        return call('call_chess_write', { name: tool.name, arguments: args, ...(allowClear ? { allowClear: true } : {}) });
      return tool.invokeVia === tool.name ? call(tool.name, args) : read(tool.name, args);
    }
    const client = {
      program,
      close, find, resolveTool, invoke,
      databases: () => read('list_databases'),
      sessions: () => read('list_sessions'),
      position: sessionId => read('get_position', { sessionId, allMoves: true, includePgn: true }),
      open: (database, gameId, sessionId) => call('get_game_by_id', { database, gameId, sessionId }),
      async protectedAction(name, args, dialog) {
        const tool = await resolveTool(name);
        if (!needsApproval(name)) throw Error('Kein freigabepflichtiges Werkzeug.');
        await validateArguments(tool, args);
        const { authorizeAction } = await import('./freigabe.mjs');
        return authorizeAction(client, tool, args, dialog, () => dispatch(tool, args, name === 'set_comment' && args.comment === ''));
      },
      async publishCopy(options) {
        const { publish } = await import('./freigabe.mjs');
        const tool = await resolveTool('import_file');
        return publish({ ...options, client, program }, async args => {
          await validateArguments(tool, args);
          return dispatch(tool, args);
        });
      }
    };
    async function invoke(name, args = {}) {
      if (needsApproval(name)) throw Error('Manuelle Freigabe erforderlich.');
      const tool = await resolveTool(name);
      await validateArguments(tool, args);
      return dispatch(tool, args);
    }
    return client;
  } catch (error) {
    close();
    throw error;
  }
}

export function selectSession(sessions) {
  const active = sessions.filter(s => s.active);
  if (active.length === 1) return active[0];
  if (sessions.length === 1) return sessions[0];
  throw Error(sessions.length ? 'Bitte das gewünschte Brettfenster aktivieren.' :
    'Kein Brettfenster. Bitte im Schachprogramm eine Partie öffnen.');
}

export function readPgn(text) {
  const games = pgn.parseGames(text);
  if (games.length !== 1 || games[0].error) throw Error('Genau eine vollständig lesbare PGN-Partie erforderlich.');
  const game = games[0].game;
  if (!game.plyCount()) throw Error('Die Partie enthält noch keine Züge.');
  if (game.root.position().chess960) throw Error('Für Chess960 ist eine eigene Stockfish-Konfiguration nötig.');
  return game;
}

export async function fromBoard(client, requested) {
  let session = selectSession(await client.sessions());
  if (requested) {
    const opened = await client.open(requested.database, requested.gameId, session.id);
    session = (await client.sessions()).find(s => s.id === opened.sessionId && s.gameUri === opened.gameUri);
    if (!session) throw Error('Geöffnete Partie nicht eindeutig.');
  }
  const pos = await client.position(session.id);
  const game = readPgn(pos.pgn);
  const current = (await client.sessions()).find(s => s.id === session.id);
  if (!current || session.gameUri !== current.gameUri || (pos.gameUri && pos.gameUri !== session.gameUri))
    throw Error('Die angezeigte Partie wurde gewechselt.');
  if (game.mainline().length !== pos.mainlineLength) throw Error('Länge von PGN und Brett weicht ab.');
  const moves = game.mainline();
  for (let first = 1; first <= moves.length; first += 16) {
    const segment = segmentFromPosition(pos, { fromMove: first, toMove: Math.min(first + 15, moves.length), unit: 'halfmove' });
    for (const move of segment.moves) {
      if (moves[move.ply - 1].fen !== move.fenAfter) throw Error('Abweichender Zugpfad bei Halbzug ' + move.ply);
    }
  }
  return { game, source: session.gameUri || 'Aktuelles Brett', sessionId: session.id };
}

// Nur für die explizite Auswahl einer lokalen Ruru-Datenbank. Keine Schreibverbindung.
export async function fromRuruDatabase(client, request) {
  const db = resolveDatabase(await client.databases(), request.database);
  if (!/^[^/\\]+$/.test(db.title) || db.title.startsWith('.')) throw Error('Ungültiger Datenbankname.');
  const file = join(homedir(), 'Documents/Ruru', db.title + '.kbdb');
  const wal = file + '-wal';
  const checkWal = () => {
    if (statSync(wal, { throwIfNoEntry: false })?.size) throw Error('Datenbank hat laufende Änderungen. Bitte die Partie am Brett öffnen.');
  };
  checkWal();
  const { GameDatabase } = await load('src/server/db/store.ts');
  const { decodeGame } = await load('src/core/codec.ts');
  const database = new GameDatabase(file, { reader: true, immutable: true });
  try {
    const record = database.getGame(request.gameId);
    if (!record) throw Error('Partie-ID nicht gefunden.');
    const game = decodeGame(record.tokens, record.comments, record.fen ?? undefined);
    game.headers = { ...game.headers, ...record.headers };
    checkWal();
    return { game: readPgn(pgn.writeGame(game, { maxLine: 0 })), source: db.title + ' · ' + request.gameId };
  } finally { database.close(); }
}

