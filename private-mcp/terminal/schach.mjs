import { spawn } from 'node:child_process';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createInterface } from 'node:readline';
import { statSync } from 'node:fs';

const app = '/Applications/Schach/Ruru Chess.app/Contents/Resources/app/private-mcp';
const adapters = {
  RuruChess: join(app, 'mcp/managed-stdio.mjs'),
  ChessRoller: join(homedir(), 'Library/Application Support/oMLX/ChessRoller-MCP/managed-stdio.mjs')
};
const load = name => import(pathToFileURL(join(app, name)).href);
export const chess = await load('src/core/chess.ts');
export const pgn = await load('src/core/pgn.ts');
const { segmentFromPosition } = await load('mcp/game-segment.mjs');
const { resolveDatabase } = await load('mcp/composite-tools.mjs');

// Eine Verbindung pro Dialog. Der Prozess bekommt nur die für den Adapter benötigte Umgebung.
export async function connect(program) {
  if (!Object.hasOwn(adapters, program)) throw Error('Bitte RuruChess oder ChessRoller wählen.');
  const child = spawn(process.execPath, [adapters[program], '--unified'], {
    env: { HOME: homedir(), PATH: '/opt/homebrew/bin:/usr/bin:/bin', LANG: 'de_DE.UTF-8' },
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
    const value = JSON.parse(text);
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
    return {
      close,
      databases: () => read('list_databases'),
      sessions: () => read('list_sessions'),
      position: sessionId => read('get_position', { sessionId, allMoves: true, includePgn: true }),
      open: (database, gameId, sessionId) => call('get_game_by_id', { database, gameId, sessionId }),
      importCopy: (uri, dbId, sessionId) => call('call_chess_write', {
        name: 'import_file', arguments: { uri, dbId, sessionId }
      })
    };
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

