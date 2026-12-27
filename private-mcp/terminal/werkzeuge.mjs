import { toolNames, needsApproval, readIntent, finalAnswer, validateArguments } from './schach.mjs';
import { translate } from './uebersetzung.mjs';

const readOnly = new Set(['get_current_game', 'get_database_summary', 'list_sessions', 'list_databases',
  'list_engines', 'list_opening_books', 'list_sync_sources', 'get_position', 'get_database_info',
  'get_filter', 'get_games', 'list_kibitzers', 'get_analysis', 'search_players', 'search_tournaments',
  'validate_fen', 'valid_moves', 'get_game_segment', 'render_diagram_svg']);
const pageSize = 10;
const safeText = value => String(value).replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/g, ' ');
function showCandidates(result, print) {
  print('Werkzeugsuche · ' + result.matchMethod);
  if (!result.tools.length) print('Kein eindeutiger Treffer. „Werkzeuge“ zeigt die verfügbaren Namen.');
  result.tools.forEach((tool, i) => print((i + 1) + '. ' + tool.name + ' · ' + tool.description +
    (needsApproval(tool.name) ? ' · Freigabe erforderlich' : '')));
}
function schemaHint(tool, print) {
  print(tool.name + ' · ' + tool.description);
  print('Argumente: ' + JSON.stringify(tool.inputSchema));
  print('Aufruf: Werkzeug ' + tool.name + ' {…}');
}
function render(result, name, print) {
  if (result === null) return;
  if (result?.needsClarification || result?.ambiguousPlayer || result?.unresolvedPlayer) {
    print(safeText(result.summaryDe ?? 'Bitte den Spieler genauer angeben.'));
    result.candidates?.forEach((value, i) => print((i + 1) + '. ' + safeText(value)));
    return;
  }
  if (result?.tableDe || result?.factsDe) {
    print(safeText(result.tableDe ?? result.factsDe));
    if (result.rows) print('Angezeigt: ' + result.rows.length + ' · Treffer: ' + (result.total ?? result.rows.length));
    return;
  }
  if (name === 'get_position' && result?.positionFacts && !result.pgn) {
    print(safeText(result.gameCursorFacts?.summaryDe ?? ''));
    print(safeText(result.positionFacts.summaryDe ?? ''));
    print(safeText(result.positionFacts.pieceSquaresDe ?? ''));
    print('FEN ' + result.fen);
    return;
  }
  if (result?.previewUrl) {
    print('Diagramm: ' + safeText(result.previewUrl));
    return;
  }
  const text = JSON.stringify(result, null, 2);
  print(safeText(text.slice(0, 16000)));
  if (text.length > 16000) return text.slice(16000);
}
function naturalArgs(name, command) {
  const args = {};
  const square = command.match(/\b([a-h][1-8])\b/i)?.[1]?.toLowerCase();
  if (name === 'valid_moves' && square) args.square = square;
  if (name === 'get_current_game' && square && /legal|möglich|züge/i.test(command)) args.square = square;
  if (name === 'list_engines' && /option|detailliert|parameter/i.test(command)) args.includeOptions = true;
  if (name === 'get_database_summary') {
    const database = command.match(/(?:\bin|\baus|\bvon|\bder Datenbank)\s+(?:der Datenbank\s+)?(.+?)[?!.]*$/i)?.[1];
    if (database) args.database = database;
  }
  if (name === 'get_game_by_id') {
    const game = command.match(/(?:partie|spiel|id)\s+(?:nr\.?\s*)?(\d+)(?:\s+(?:aus|in)\s+(.+?))?[.?!]*$/i);
    if (game) {
      args.gameId = Number(game[1]);
      if (game[2]) args.database = game[2];
    }
  }
  if (name === 'get_games') args.limit = pageSize;
  if (name === 'get_game_segment') {
    const range = readIntent(command);
    if (range?.kind === 'segment') return range.args;
  }
  if (name === 'search_players' || name === 'search_tournaments') {
    const term = command.match(/(?:spieler|turnier)\s+(?:namens\s+)?(.+?)[.?!]*$/i)?.[1];
    if (term) args[name === 'search_players' ? 'prefix' : 'query'] = term;
    args.limit = pageSize;
  }
  if (name === 'get_current_game' && /spring|geh|navigier/i.test(command)) {
    const m = command.match(/\b(halbzug|vollzug|zug)\s+(\d+)\b/i);
    if (m) {
      args.navigate = { number: Number(m[2]), unit: /^halb/i.test(m[1]) ? 'halfmove' : 'fullmove' };
      if (args.navigate.unit === 'fullmove' && /schwarz/i.test(command)) args.navigate.side = 'black';
    }
  }
  return args;
}

// Für komplexere Formulierungen nur das bereits ausgewählte Schema senden.
// Vorschläge bleiben Text, bis der Benutzer den sichtbaren Aufruf bestätigt.
async function suggestArguments(tool, command) {
  const model = 'mlx-community--Qwen3.5-4B-OptiQ-4bit';
  const request = {
    model, temperature: 0, max_tokens: 220, stream: false, chat_template_kwargs: { enable_thinking: false },
    messages: [
      { role: 'system', content: 'Extrahiere ausschließlich ausdrücklich genannte Argumente für das angegebene Schachwerkzeug. Keine erfundenen Daten, keine IDs ergänzen, keine Werkzeuge aufrufen. Antworte nur mit einem JSON-Objekt. Fehlende Angaben weglassen.' },
      { role: 'user', content: JSON.stringify({ name: tool.name, schema: tool.inputSchema, text: command }) }
    ]
  };
  const response = await fetch('http://127.0.0.1:29175/v1/chat/completions', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(request),
    signal: AbortSignal.timeout(60000), redirect: 'error'
  });
  if (!response.ok) throw Error('Lokaler Prüfdienst meldet HTTP ' + response.status);
  const data = await response.json();
  if (data.model !== model) throw Error('Falsches Modell für die Argumentauswahl.');
  const raw = data.choices[0].message.content.trim().replace(/^\x60\x60\x60(?:json)?\s*|\s*\x60\x60\x60$/gi, '');
  let args;
  try { args = JSON.parse(raw); } catch { throw Error('Bitte die Angaben direkt als JSON eingeben.'); }
  if (args?.name === tool.name && Object.keys(args).length === 2 && Object.hasOwn(args, 'arguments'))
    args = args.arguments;
  await validateArguments(tool, args);
  return args;
}
function searchArgs(command, intent) {
  const criteria = { limit: intent.limit };
  if (intent.player) criteria.player = intent.player;
  const opponent = command.match(/\bgegen\s+(.+?)(?=\s+(?:in|aus|als|mit|vom|im|zwischen|und|bei|jeweils)\s|[.?!;]|$)/i);
  if (opponent) criteria.opponent = opponent[1].trim();
  const database = command.match(/\b(?:aus|in)\s+(?:der Datenbank\s+)?(.+?)(?=\s+(?:von|gegen|als|mit|vom|im|jeweils)\s|[.?!;]|$)/i);
  if (database) criteria.database = database[1].trim();
  const year = command.match(/\b(?:im Jahr|aus dem Jahr|im)\s+(\d{4})\b/i);
  if (year) criteria.year = Number(year[1]);
  const date = command.match(/\b(\d{4}[.-]\d{2}[.-]\d{2})\b/);
  if (date) criteria.date = date[1];
  const eco = command.match(/\b([A-E]\d\d)\b/i);
  if (eco) criteria.eco = eco[1].toUpperCase();
  if (!criteria.player && !criteria.opponent && !criteria.database && !criteria.year && !criteria.date && !criteria.eco && !/\b\d+\s+partien\b/i.test(command))
    throw Error('Bitte Spieler oder Datenbank für die Suche nennen.');
  return criteria;
}

export function createDialogue(client, dialog) {
  const { print, interactive } = dialog;
  let pending, page, remaining;
  async function invoke(name, args) {
    const tool = await client.resolveTool(name);
    if (name === 'get_games' && args.limit === undefined) args.limit = pageSize;
    if (name === 'search_games' && args.limit === undefined) args.limit = pageSize;
    await validateArguments(tool, args);
    if (needsApproval(name)) {
      if (!interactive) throw Error('Freigaben sind nur im interaktiven Terminal möglich.');
      return client.protectedAction(name, args, dialog);
    }
    return client.invoke(name, args);
  }
  async function execute(name, args) {
    const result = await invoke(name, args);
    if (name === 'get_games' && result?.rows?.length && result.rows.length >= args.limit &&
        (args.offset ?? 0) + result.rows.length < (result.total ?? Infinity)) {
      page = { ...args, offset: (args.offset ?? 0) + result.rows.length };
      print('Weitere Seite mit „Nächste Seite“.');
    }
    if (result?.ambiguousPlayer && result.candidates?.length) {
      pending = { name, args, candidates: result.candidates, field: result.ambiguousField };
    }
    remaining = render(result, name, print);
    if (remaining) print('Weitere Ausgabe mit „Nächste Seite“.');
  }
  async function search(criteria, intent) {
    if (intent.limit > 30) throw Error('Bitte höchstens 30 Partien pro Farbe anfordern.');
    const results = [];
    for (const color of intent.colors) {
      const args = { ...criteria, ...(color ? { color } : {}) };
      const result = await invoke('search_database_games', args);
      if (result.ambiguousPlayer || result.unresolvedPlayer) {
        if (result.candidates?.length) pending = { criteria, intent, candidates: result.candidates, field: result.ambiguousField };
        render(result, 'search_database_games', print);
        return;
      }
      results.push(result);
    }
    print(safeText(finalAnswer(intent, results)));
  }
  async function natural(command) {
    const intent = readIntent(command.replace(/^zeig\b/i, 'Zeige'));
    if (intent?.kind === 'segment') {
      const result = await invoke('get_game_segment', intent.args);
      print(safeText(finalAnswer(intent, [result])));
      return;
    }
    if (intent?.kind === 'search') return search(searchArgs(command, intent), intent);
    if (/\b(?:geh\w*|spring\w*|navigier\w*)\s+(?:zum?|auf|nach)\s+(?:halbzug|vollzug|zug)\s+\d+/i.test(command))
      return execute('get_current_game', naturalArgs('get_current_game', command));
    if (/^(?:bitte\s+)?(?:öffne|lade)\s+(?:die\s+)?partie\s+\d+/i.test(command))
      return execute('get_game_by_id', naturalArgs('get_game_by_id', command));
    if (/\b(?:nicht|kein(?:e|en)?|niemals)\b/i.test(command) && !/nicht weiter rechnen/i.test(command))
      throw Error('Bitte den Auftrag eindeutig formulieren.');
    const found = await client.find(command);
    const tool = found.tools?.[0];
    if (!tool || found.needsClarification) {
      showCandidates(found, print);
      print('Bitte das gewünschte Werkzeug mit „Werkzeug NAME“ auswählen.');
      return;
    }
    const name = tool.name;
    const args = naturalArgs(name, command);
    if (name === 'render_diagram_svg') args.fen = (await client.invoke('get_position')).fen;
    if (name === 'get_database_summary' && !args.database) {
      const db = (await client.invoke('get_current_game')).database;
      if (db) args.database = db;
    }
    if (name === 'search_database_games' || !readOnly.has(name) || (tool.inputSchema.required ?? []).some(key => !Object.hasOwn(args, key))) {
      // Eine semantische Ähnlichkeit allein ist niemals ein Auftrag zum Ändern.
      if (command.length <= 1024 && (tool.inputSchema.required?.length || name === 'search_database_games')) {
        const exact = await client.resolveTool(name);
        let proposal;
        try { proposal = await suggestArguments(exact, command); }
        catch (error) {
          print('Vorschlag abgelehnt: ' + error.message);
          schemaHint(exact, print);
          return;
        }
        if (Object.keys(proposal).length) {
          print('Vorschlag · Werkzeug ' + name + ' ' + JSON.stringify(proposal));
          if (interactive && await dialog.ask('Argumente übernehmen? „Ja“ oder leer zum Abbrechen › ') === 'Ja')
            return execute(name, proposal);
          return;
        }
      }
      schemaHint(tool, print);
      if (interactive && !needsApproval(name) && /^(?:geh|spring|starte|stoppe|beende|wechsle|öffne|zeige|schalte|lade|setz|entferne|füge|aktiviere|deaktiviere)/i.test(command)
          && !tool.inputSchema.required?.length && !Object.keys(args).length && name !== 'search_database_games') {
        const reply = await dialog.ask('Dieses Werkzeug ausführen? „Ja“ oder leer zum Abbrechen › ');
        if (reply === 'Ja') return execute(name, args);
      }
      return;
    }
    return execute(name, args);
  }
  return async command => {
    const previous = pending;
    pending = undefined;
    if (previous && /^(?:nr\.?\s*)?\d+$/i.test(command)) {
      const selection = previous.candidates[Number(command.match(/\d+/)[0]) - 1];
      if (!selection || !['player', 'opponent'].includes(previous.field)) throw Error('Bitte eine gültige Auswahl treffen.');
      if (previous.intent) return search({ ...previous.criteria, [previous.field]: selection }, previous.intent);
      return execute(previous.name, { ...previous.args, [previous.field]: selection });
    }
    if (/^nächste seite$/i.test(command)) {
      if (remaining) {
        print(safeText(remaining.slice(0, 16000)));
        remaining = remaining.slice(16000);
        if (remaining || page) print('Weitere Ausgabe mit „Nächste Seite“.');
        return;
      }
      if (!page) throw Error('Keine weitere Seite verfügbar.');
      const next = page;
      page = undefined;
      return execute('get_games', next);
    }
    page = undefined;
    remaining = undefined;
    if (/^(?:werkzeuge|funktionen)$/i.test(command)) {
      print(toolNames.length + ' Funktionen · * erfordert Freigabe');
      print(toolNames.map(name => name + (needsApproval(name) ? ' *' : '')).join('\n'));
      return;
    }
    const find = command.match(/^(?:werkzeugsuche|welches werkzeug für|welche funktion für)\s+(.+)$/i);
    if (find) return showCandidates(await client.find(find[1]), print);
    const help = command.match(/^(?:schema|hilfe)\s+([a-z_]+)$/i);
    if (help) return schemaHint(await client.resolveTool(help[1]), print);
    const exact = command.match(/^(?:werkzeug\s+)?([a-z_]+)(?:\s+(\{.*\}))?$/i);
    if (exact && toolNames.includes(exact[1])) {
      const tool = await client.resolveTool(exact[1]);
      let args = {};
      if (exact[2]) {
        try { args = JSON.parse(exact[2]); } catch { throw Error('Bitte gültige JSON-Argumente angeben.'); }
      } else if (tool.inputSchema.required?.length) {
        schemaHint(tool, print);
        if (!interactive) return;
        const line = await dialog.ask('Argumente als JSON oder leer zum Abbrechen › ');
        if (!line) return;
        try { args = JSON.parse(line); } catch { throw Error('Bitte gültige JSON-Argumente angeben.'); }
      }
      return execute(tool.name, args);
    }
    if (/^(?:übersetze|übersetzung|en-de|de-en)\b/i.test(command)) {
      const translated = await translate(command);
      print(safeText(translated));
      return;
    }
    return natural(command);
  };
}

