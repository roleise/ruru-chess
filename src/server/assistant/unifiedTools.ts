import { randomUUID } from 'node:crypto';
import type { AssistantChatMessage } from '../../core/assistant/types.ts';
import type { AgentTurnInput } from './agent.ts';
import type { AssistantServices, RegisteredTool, ToolRunContext } from './registry.ts';
import { localized, wantsGameAnalysis } from './verifiedGame.ts';
import { boardFactRequest, exchangeText } from './boardFacts.ts';

type Registry = Map<string, RegisteredTool>;
type Fields = Record<string, unknown>;

// The assistant uses the native schema for these tasks. The private transport
// can still be selected by name or by an explicit request for a board session.
const alternatives = new Map([
  ['mcp_list_databases', 'list_databases'],
  ['mcp_get_database_summary', 'list_databases'],
  ['mcp_search_database_games', 'search_games'],
  ['mcp_search_games', 'search_games'],
  ['mcp_create_database', 'create_database'],
  ['mcp_get_game_by_id', 'open_game_from_db'],
  ['mcp_open_game', 'open_game_from_db'],
  ['mcp_get_current_game', 'get_current_position'],
  ['mcp_get_position', 'get_current_position'],
  ['mcp_play_moves', 'board_play_moves'],
  ['mcp_go_to_start', 'board_navigate'],
  ['mcp_go_to_end', 'board_navigate'],
  ['mcp_previous_move', 'board_navigate'],
  ['mcp_next_move', 'board_navigate'],
  ['mcp_set_comment', 'board_annotate'],
  ['mcp_set_nags', 'board_annotate'],
  ['mcp_set_board_markup', 'board_draw_shapes'],
  ['mcp_set_fen', 'board_edit_game'],
  ['mcp_save_game', 'save_active_game'],
]);

export function selectLocalTools(registry: Registry, message: string, session: boolean) {
  const lower = message.toLowerCase();
  const named = new Set([...registry.keys()].filter(name => name.startsWith('mcp_') &&
    lower.split(/[^\w]+/).includes(name)));
  const inSession = session || /\b(?:mcp|session|sitzung|brettfenster)\b|συνεδρία/iu.test(message);
  const remoteTasks = new Set([...named].map(name => alternatives.get(name)));
  const ordinary = new Set(['list_databases', 'search_games', 'create_database']);
  for (const [remote, native] of alternatives) {
    if (!registry.has(remote)) continue;
    if (named.has(remote) || (inSession && !ordinary.has(native) && !remoteTasks.has(native))) {
      registry.delete(native);
    } else registry.delete(remote);
  }
  return named;
}

const languageOf = (text: string) => /[Α-Ωα-ω]/u.test(text) ? 'el' :
  /\b(?:welche|zeige|zeig|suche|finde|öffne|brett|partie|partien|datenbank\w*|speicher\w*|analysier\w*|wie viele|meine|erstelle|lege)\b/iu.test(text) ? 'de' : 'en';

function reply(text: string): AssistantChatMessage {
  return { id: randomUUID(), role: 'assistant', createdAt: Date.now(), text };
}

async function invoke(registry: Registry, name: string, args: Fields, input: AgentTurnInput) {
  const tool = registry.get(name);
  if (!tool) throw Error('Tool unavailable.');
  const ctx: ToolRunContext = {
    lang: input.lang, signal: input.signal, userMessage: input.message, board: input.board,
    sessionId: typeof args.sessionId === 'string' ? args.sessionId : undefined,
    seenFens: new Set(), confirmations: [], badges: [], uiActions: [],
  };
  const result = await tool.execute(args, ctx);
  const message = reply('');
  message.tools = [{ name, labelEn: tool.labelEn, labelEl: tool.labelEl, ok: result.ok !== false }];
  if (ctx.confirmations.length) message.confirmations = ctx.confirmations;
  if (ctx.uiActions?.length) message.uiActions = ctx.uiActions;
  return { message, result };
}

export async function directToolTurn(services: AssistantServices, input: AgentTurnInput) {
  const command = input.message.trim();
  const search = /^(?:werkzeugsuche|tool search|αναζήτηση εργαλείων)\s+(.+)$/iu.exec(command);
  const call = /^(?:(?:werkzeug|tool|εργαλείο)\s+([a-z_]+)|(mcp_[a-z_]+))(?:\s+([\s\S]+))?$/iu.exec(command);
  if (!call && !search) return;
  const mcp = services.privateMcp;
  if (!mcp) throw Error('Private MCP unavailable.');
  if (search) {
    const { client } = await mcp.catalogue(input.signal);
    const matches = await client.search(search[1]);
    return reply(matches.names.map(name => 'mcp_' + name).join('\n') ||
      localized(input.uiLanguage ?? input.lang, 'Kein passendes Werkzeug gefunden.', 'No matching tool.', 'Δεν βρέθηκε εργαλείο.'));
  }
  const name = (call![1] ?? call![2]).toLowerCase().replace(/^mcp_/, '');
  let args: Fields;
  try { args = JSON.parse(call![3] ?? '{}'); } catch { throw Error('Invalid JSON arguments.'); }
  if (!args || typeof args !== 'object' || Array.isArray(args)) throw Error('Invalid JSON arguments.');
  const registry: Registry = new Map();
  await mcp.register(registry, input.signal, true);
  const tool = registry.get('mcp_' + name);
  if (!tool) throw Error('Unknown private MCP tool.');
  const needsBoard = (tool.schema.parameters.properties as Fields)?.sessionId && name !== 'get_database_summary';
  if (needsBoard && !args.sessionId && !input.board?.sessionId) {
    const selection = await mcp.chooseBoard(command, input.boardChoice, input.signal);
    if (selection.options) return { ...reply(localized(input.uiLanguage ?? input.lang,
      'Welches Brettfenster meinst du?', 'Which board do you mean?', 'Ποια σκακιέρα εννοείτε;')),
      requestedAction: command, boardChoices: selection.options };
    args.sessionId = selection.session!.id;
  }
  const { message, result } = await invoke(registry, 'mcp_' + name, args, input);
  message.text = message.confirmations?.length ? localized(input.uiLanguage ?? input.lang,
    'Bitte die Aktion prüfen und bestätigen.', 'Review and approve the action.', 'Ελέγξτε και εγκρίνετε την ενέργεια.')
    : JSON.stringify(result, null, 2).slice(0, 32000);
  return message;
}

export async function boardFactTurn(registry: Registry, input: AgentTurnInput) {
  const request = boardFactRequest(input);
  if (!request) {
    if (!input.board || input.analysisId || input.boardChoice || input.comparison) return;
    const lang = input.lang === 'el' || /[Α-Ωα-ω]/u.test(input.message) ? 'el' :
      /^(?:bitte\s+)?(?:was |welch|wie |analysiere|vergleich|erkläre)/iu.test(input.message) ? 'de' : 'en';
    const url = new URL('../../../private-mcp/mcp/verified/rueckfragen.mjs', import.meta.url).href;
    const { positionReview } = await import(url);
    const result = await positionReview(input.board.fen, input.message, lang, input.signal ?? new AbortController().signal);
    if (!result) return;
    const message = reply(result.text);
    message.tools = result.engine
      ? [{ name: 'verify_with_stockfish', labelEn: 'Stockfish', labelEl: 'Stockfish', ok: true }]
      : [{ name: 'board_facts', labelEn: 'Board facts', labelEl: 'Στοιχεία σκακιέρας', ok: true }];
    return message;
  }
  if (request.kind === 'facts') {
    const message = reply(request.text);
    message.tools = [{ name: 'board_facts', labelEn: 'Board facts', labelEl: 'Στοιχεία σκακιέρας', ok: true }];
    return message;
  }
  const { pos, played, lang } = request;
  const { message, result } = await invoke(registry, 'verify_with_stockfish', {
    fen: pos.fen(), searchmoves: [pos.moveToUci(played)], multipv: 1,
  }, input);
  if (!Array.isArray(result.lines)) return;
  const text = exchangeText(pos, played, lang, result.lines);
  if (!text) return;
  message.text = text;
  return message;
}

export async function databaseTurn(services: AssistantServices, registry: Registry, input: AgentTurnInput) {
  const text = input.message.trim();
  const low = text.toLowerCase();
  const lang = languageOf(text);
  const say = (de: string, en: string, el: string) => localized(lang, de, en, el);
  if (/\bmcp_|\b(?:sitzung|session|brettfenster)\b|συνεδρία/iu.test(text)) return;
  const list = /^(?:bitte +)?(?:(?:zeige?|liste|nenne?|show|list) +(?:mir +)?(?:alle +)?(?:meine |my |the |all )?|(?:welche|was für) +)(?:datenbanken|databases|bibliotheken)(?: +(?:habe ich|gibt es|sind verfügbar|sind vorhanden|do i have|are available))?[.?!]*$/iu.test(text) ||
    /^(?:ποιες|δείξε|εμφάνισε) (?:μου )?(?:τις |όλες τις )?βάσεις(?: δεδομένων)?(?: έχω| υπάρχουν)?[;;?!.]*$/iu.test(text);
  const count = /^(?:wie viele|how many|πόσες)\s+(?:partien|spiele|games|παρτίδες)(?:\s|$)/iu.test(text);
  const lookup = /^(?:bitte +)?(?:zeige?|finde|suche|list|show|find|search|δείξε|βρες|αναζήτησε)\s/iu.test(text) &&
    /(?:parti(?:e|en)|spiele|games|παρτίδ)/iu.test(text);
  const open = /^(?:bitte +)?(?:öffne|open|άνοιξε)\s+(?:die |the |την )?(?:partie|game|παρτίδα)\s*(?:nr\.?|id|#)?\s*(\d+)/iu.exec(text);
  const create = /^(?:bitte +)?(?:erstelle|erzeuge|create|δημιούργησε)\s+(?:eine |a |μια )?(?:neue |new |νέα )?(?:datenbank|database|βάση)\s+(?:mit dem namen |named |called |με όνομα )?(.+?)\s*[.?!]*$/iu.exec(text);
  if (!list && !count && !lookup && !open && !create) return;

  if (create && !/(?:\bpgn\b|verzeichnis|ordner|pfad|folder|directory|path|\/|\\)/iu.test(text)) {
    const name = create[1].replace(/^[„“"«']|[“”"»']$/g, '').trim();
    if (!name || !registry.has('create_database')) return;
    const { message, result } = await invoke(registry, 'create_database', { name }, input);
    message.text = result.ok === false ? String(result.error) : say('Neue Datenbank', 'New database', 'Νέα βάση') + ' · ' + name;
    return message;
  }

  const entries = services.lib.entries;
  const named = entries.filter(db => low.includes(db.name.toLowerCase()));
  if (!named.length && /(?:my games|meine partien|οι παρτίδες μου)/iu.test(text)) {
    const mine = entries.find(db => db.kind === 'mygames');
    if (mine) named.push(mine);
  }
  if (named.length > 1) return reply(say('Bitte eine Datenbank auswählen.', 'Choose a database.', 'Επιλέξτε μία βάση δεδομένων.'));
  const db = named[0];
  if (list || (count && db)) {
    const { message, result } = await invoke(registry, 'list_databases', {}, input);
    const rows = result.databases as Array<{ id: string; name: string; games: number; readOnly?: boolean; available?: boolean }>;
    const shown = db ? rows.filter(row => row.id === db.id) : rows;
    message.text = shown.map(row => row.name + ' · ' + row.games.toLocaleString(lang) +
      (row.available === false ? ' · ' + say('nicht verfügbar', 'unavailable', 'μη διαθέσιμη') :
        row.readOnly ? ' · ' + say('schreibgeschützt', 'read-only', 'μόνο για ανάγνωση') : '')).join('\n') ||
      say('Keine verfügbare Datenbank.', 'No available database.', 'Δεν υπάρχει διαθέσιμη βάση.');
    return message;
  }
  if (!db) return;
  if (open) {
    const gameId = Number(open[1]);
    const record = services.lib.handle(db.id).db.getGame(gameId);
    if (!record || record.row.flags & 256) return reply(say('Partie nicht gefunden.', 'Game not found.', 'Η παρτίδα δεν βρέθηκε.'));
    const title = record.row.white + ' – ' + record.row.black;
    const message = reply(title);
    const id = randomUUID();
    message.confirmations = [{
      id, kind: 'open_database_game', status: 'pending', titleEn: 'Open game in a board tab?', titleEl: 'Άνοιγμα παρτίδας σε καρτέλα σκακιέρας;',
      summaryEl: db.name + ' · #' + gameId + ' · ' + title, summaryEn: db.name + ' · #' + gameId + ' · ' + title,
      payload: { dbId: db.id, gameId, title },
    }];
    return message;
  }
  if (!lookup) return;
  const at = low.indexOf(db.name.toLowerCase());
  if (at < 0) return;
  const rest = (text.slice(0, at) + text.slice(at + db.name.length)).replace(/[.?!]+$/, '').trim();
  const player = /(?:\bvon|\bby|\bfor|\bspieler|του|της)\s+([\p{L}'’.-]+)(?=\s|$)/iu.exec(rest)?.[1];
  const simple = /^(?:bitte +)?(?:zeige?|finde|suche|list|show|find|search|δείξε|βρες|αναζήτησε)\s+(?:mir\s+)?(?:(?:alle|all|die|the|τις|όλες|τις)\s+)*(?:partien|spiele|games|παρτίδες)(?:\s+(?:von|by|for|του|της)\s+[\p{L}'’.-]+)?\s*(?:aus|in|from|από|στην)?$/iu;
  if (!simple.test(rest)) return;
  const { message, result } = await invoke(registry, 'search_games', { dbId: db.id, player, limit: 30 }, input);
  const rows = result.games as Array<{ white: string; black: string; gameId: number }>;
  const heading = [db.name, result.matchedPlayer, result.totalMatches].filter(v => v !== undefined).join(' · ');
  message.text = [heading, ...rows.map(row =>
    '#' + row.gameId + ' · ' + row.white + ' – ' + row.black)].join('\n');
  message.found = JSON.stringify({ search_games: result }).slice(0, 4000);
  return message;
}

export async function boardTurn(services: AssistantServices, registry: Registry, input: AgentTurnInput) {
  const text = input.message.trim();
  const lang = languageOf(text);
  const say = (de: string, en: string, el: string) => localized(lang, de, en, el);
  const analysis = wantsGameAnalysis(text);
  const explicitDb = services.lib.entries.some(db => text.toLowerCase().includes(db.name.toLowerCase()));
  const list = /^(?:bitte\s+)?(?:welche|zeige?|liste|show|list|which|ποιες|δείξε)\s+(?:(?:mir|all|alle|the|die|meine|μου|τις)\s+)*(?:offene[nr]?\s+|open\s+|ανοιχτές\s+)?(?:brettfenster|bretter|boards|sessions|σκακιέρες)(?:\s+(?:sind offen|sind geöffnet|are open))?[?!.;;]*$/iu.test(text);
  const read = /^(?:welche partie ist offen|was ist auf dem brett|(?:zeige?|lies) (?:mir )?(?:die )?(?:aktuelle )?(?:stellung|partie)|(?:show|read) (?:the )?(?:current )?(?:position|game)|which game is open|ποια παρτίδα είναι ανοιχτή|δείξε την τρέχουσα θέση)[?!.;;]*$/iu.test(text);
  const write = /^(?:bitte +)?(?:speicher\w*|save|αποθήκευσε)\s+(?:die |the |την )?(?:aktuelle |current |τρέχουσα )?(?:partie|game|παρτίδα)(?:\s+(?:in|to|στις)\s+(.+?))?[.?!;;]*$/iu.exec(text);
  const sessionRequest = /\b(?:brettfenster|sitzung|session|mcp)\b|συνεδρία/iu.test(text);
  if (read && input.board && !input.boardChoice) {
    const { message, result } = await invoke(registry, 'get_current_position', {}, input);
    message.text = [input.board.white, input.board.black, say('Halbzug', 'Ply', 'Ημικίνηση') + ' ' + (input.board.ply ?? 0),
      result.fen].filter(Boolean).join(' · ');
    return { reply: message };
  }
  const needsChoice = list || (analysis && !explicitDb) || read || !!write || sessionRequest || !!input.boardChoice;
  if (!needsChoice || !services.privateMcp) return {};
  if (input.board?.playing && (write || analysis)) throw Error(say('Bitte zuerst die laufende Partie beenden.', 'Finish the game first.', 'Ολοκληρώστε πρώτα την παρτίδα.'));
  const selection = await services.privateMcp.chooseBoard(text, input.boardChoice, input.signal);
  if (selection.options) {
    return { reply: { ...reply(say('Welches Brettfenster meinst du?', 'Which board do you mean?', 'Ποια σκακιέρα εννοείτε;')),
      requestedAction: text, boardChoices: selection.options } };
  }
  const session = selection.session!;
  if (list || read) {
    const { message, result } = await invoke(registry, 'mcp_get_position', { sessionId: session.id }, { ...input, board: undefined });
    message.text = [session.white + ' – ' + session.black, session.databaseName, session.gameUri?.split('/').at(-1),
      say('Halbzug', 'Ply', 'Ημικίνηση') + ' ' + result.ply, result.fen].filter(Boolean).join(' · ');
    return { reply: message };
  }
  if (write) {
    const target = write[1]?.trim();
    const db = target && services.lib.entries.find(d => d.name.toLowerCase() === target.toLowerCase());
    if (target && !db) throw Error(say('Bitte eine verfügbare Datenbank wählen.', 'Choose an available database.', 'Επιλέξτε διαθέσιμη βάση.'));
    const { message } = await invoke(registry, 'mcp_save_game', { sessionId: session.id, ...(db ? { dbId: db.id } : {}) },
      { ...input, board: undefined });
    message.text = say('Bitte das Speicherziel bestätigen.', 'Confirm the save destination.', 'Επιβεβαιώστε τον προορισμό αποθήκευσης.');
    return { reply: message };
  }
  return { sessionId: session.id };
}
