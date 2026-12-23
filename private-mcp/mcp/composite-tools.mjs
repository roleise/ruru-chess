/** Small, task-oriented tools shared by both managed chess gateways. */
const schema = (properties, required = []) => ({ type: 'object', properties, required, additionalProperties: false });
const database = { type: 'string', description: 'Name der Datenbank oder ID. Beispiel: Megabase 2027, My Games, MySpiele.' };
const sessionId = { type: 'string', description: 'Optional; ohne Angabe das aktuelle Brettfenster.' };
export const compositeTools = [
  { name: 'get_current_game', description: 'Welche Partie ist offen? Wer spielt, wer ist dran, wie viele Halbzüge, Ergebnis, Stellung, Schach/Matt/Patt, ECO, Datenbank. Für Fragen wie wohin darf die Figur auf e2 ziehen, square=e2 angeben; liefert legale Züge. Liest alles am aktiven Brett in einem Aufruf.', inputSchema: schema({ sessionId, square: {type:'string', description:'Optional: Brettfeld für legale Züge, z. B. e2.'} }) },
  { name: 'get_game_by_id', description: 'Partie nach interner Nummer/ID in einer Datenbank öffnen und Spieler, Ergebnis, Halbzuganzahl, ECO und Stellung lesen. Beispiel: Megabase 2027, Partie 1. Ändert das angezeigte Brett; speichert nicht.', inputSchema: schema({ database, gameId: { type: 'integer', minimum: 1, description: 'Interne Partie-ID, keine Zeilennummer und keine externe Lichess-ID.' }, sessionId }, ['gameId']) },
  { name: 'get_database_summary', description: 'Datenbank anhand ihres Namens finden und Anzahl der Partien, Verfügbarkeit und Eigenschaften abfragen. Beispiel: Wie viele Spiele sind in Megabase 2027?', inputSchema: schema({ database, sessionId }, ['database']) },
  { name: 'search_database_games', description: 'In einer benannten oder aktuellen Datenbank Partien finden, z. B. Spiele von Carlsen gegen Nakamura, Turnier, Jahr, Schachöffnung/ECO oder Ergebnis. Wählt Bibliotheksmodus und Datenbank, speichert nicht.', inputSchema: schema({ database, sessionId, player: { type: 'string' }, opponent: { type: 'string' }, color: { type: 'string', enum: ['white', 'black', 'any'] }, event: { type: 'string' }, year: { type: 'integer', minimum: 1, maximum: 9999 }, eco: { type: 'string' }, result: { type: 'string', enum: ['1-0','0-1','1/2-1/2','win','loss','draw'] }, limit: { type: 'integer', minimum: 1, maximum: 30 } }) },
];

const normalize = value => String(value ?? '').normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replace(/ß/g, 'ss').replace(/[^a-z0-9]/g, '');
const databaseKey = value => normalize(value).replace(/mega(?:datenbank|database|base)/g, 'megabase');
export function resolveDatabase(catalogue, query) {
  const key = databaseKey(query);
  if (!key) throw Error('Bitte einen Datenbanknamen angeben.');
  const exact = catalogue.filter(db => db.id === query || databaseKey(db.title) === key);
  const candidates = exact.length ? exact : catalogue.filter(db => databaseKey(db.title).includes(key));
  if (candidates.length !== 1) throw Error(candidates.length ? 'Datenbankname nicht eindeutig: ' + candidates.map(db => db.title).join(', ') : 'Datenbank nicht gefunden: ' + query);
  const db = candidates[0];
  if (!db.available) throw Error('Datenbank nicht verfügbar: ' + db.title);
  if (!db.id || /[/\s]/.test(db.id)) throw Error('Ungültige Datenbank-ID.');
  return db;
}
function pickSession(sessions, requested) {
  if (requested && !['default','current','focused'].includes(requested)) {
    const s = sessions.find(s => s.id === requested);
    if (!s) throw Error('Brettfenster nicht gefunden.');
    return s;
  }
  const active = sessions.find(s => s.active === true);
  if (active) return active;
  if (sessions.length === 1) return sessions[0];
  throw Error(sessions.length ? 'Mehrere Brettfenster; bitte Sitzung angeben.' : 'Keine Partie oder kein Brettfenster geöffnet.');
}
function resultLabel(result) {
  return ({'1-0':'Weiß gewinnt (1-0)','0-1':'Schwarz gewinnt (0-1)','1/2-1/2':'Remis (1/2-1/2)','*':'Ergebnis unbekannt oder nicht angegeben (PGN *)'})[result] ?? 'Ergebnis nicht angegeben';
}
function summary(s, p, catalogue, requested) {
  const headers = p.gameInfo?.standard ?? {};
  const facts = p.gameCursorFacts ?? {};
  const {status: _boardStatus, ...positionFacts} = p.positionFacts ?? {};
  const storedResult = headers.Result ?? facts.resultPGN ?? null;
  const boardDb = p.gameUri?.match(/^db:\/\/([^/]+)\//)?.[1] ?? s.gameUri?.match(/^db:\/\/([^/]+)\//)?.[1];
  const db = catalogue.find(d => d.id === boardDb);
  return { database: requested?.title ?? db?.title ?? null, databaseId: requested?.id ?? boardDb ?? null,
    selectedDatabase: catalogue.find(d => d.id === s.dbId)?.title ?? s.databaseName ?? null,
    gameUri: requested?.uri ?? p.gameUri ?? s.gameUri ?? null, sessionId: s.id,
    white: headers.White ?? s.white ?? null, black: headers.Black ?? s.black ?? null,
    event: headers.Event ?? s.event ?? null, date: headers.Date ?? null, eco: p.gameInfo?.extra?.ECO ?? null,
    result: storedResult, resultDe: resultLabel(storedResult), storedResultStatusDe: facts.resultStatusDe ?? null,
    halfmoves: p.mainlineLength ?? facts.mainlineHalfmoves ?? null, cursorHalfmove: p.ply ?? facts.cursorPly ?? null,
    fullmove: facts.fullmoveNumber ?? null, sideToMove: facts.currentSide ?? null, fen: p.fen,
    positionFacts, summaryDe: facts.summaryDe };
}
export async function executeComposite(name, args, invoke) {
  const definition = compositeTools.find(t => t.name === name);
  if (!definition || !args || typeof args !== 'object' || Array.isArray(args)) throw Error('Ungültige Werkzeugargumente.');
  for (const k of Object.keys(args)) if (!(k in definition.inputSchema.properties)) throw Error('Unbekanntes Argument: ' + k);
  for (const k of definition.inputSchema.required) if (args[k] == null) throw Error('Erforderliches Argument: ' + k);
  for (const [k,v] of Object.entries(args)) {
    const spec = definition.inputSchema.properties[k];
    if (spec.type === 'string' && (typeof v !== 'string' || !v.trim())) throw Error('Ungültiger Text: ' + k);
    if (spec.type === 'integer' && (!Number.isSafeInteger(v) || v < spec.minimum || (spec.maximum != null && v > spec.maximum))) throw Error('Ungültige Zahl: ' + k);
    if (spec.enum && !spec.enum.includes(v)) throw Error('Ungültiger Wert: ' + k);
  }
  const catalogue = await invoke('list_databases', {});
  if (name === 'get_database_summary') {
    const db = resolveDatabase(catalogue, args.database);
    const info = await invoke('get_database_info', { dbId: db.id, ...(args.sessionId ? {sessionId: args.sessionId} : {}) });
    return { ...info, database: db.title, databaseId: db.id };
  }
  let s = pickSession(await invoke('list_sessions', {}), args.sessionId);
  if (name === 'get_current_game') {
    if (args.square && !/^[a-h][1-8]$/.test(args.square)) throw Error('Brettfeld muss a1 bis h8 sein.');
    const game = summary(s, await invoke('get_position', {sessionId:s.id}), catalogue);
    if (!args.square) return game;
    return { ...game, square:args.square, legalMoves:await invoke('valid_moves',{sessionId:s.id,square:args.square}) };
  }
  const db = resolveDatabase(catalogue, args.database ?? s.dbId ?? '');
  if (name === 'get_game_by_id') {
    const uri = `db://${db.id}/${args.gameId}`;
    if (s.gameUri !== uri) {
      const opened = await invoke('open_game', { sessionId: s.id, uri });
      if (opened === false || opened?.success === false) throw Error('Partie konnte nicht geöffnet werden.');
      const openedUri = opened?.sourceUri === uri ? opened.uri : uri;
      const sessions = await invoke('list_sessions', {});
      s = sessions.find(x => x.id === (opened?.sessionId ?? s.id) && x.gameUri === openedUri) ?? sessions.find(x => x.gameUri === openedUri);
      if (!s) throw Error('Geöffnete Partie konnte nicht eindeutig verifiziert werden.');
    }
    const p = await invoke('get_position', { sessionId: s.id });
    if (p.gameUri && p.gameUri !== s.gameUri) throw Error('Partie wurde zwischenzeitlich gewechselt.');
    return { ...summary(s,p,catalogue,{...db,uri}), internalGameId: args.gameId };
  }
  if (s.gameMode !== 'library') await invoke('set_mode', { sessionId:s.id, mode:'library' });
  if (s.dbId !== db.id) await invoke('switch_database', { sessionId:s.id, dbId:db.id });
  const { database: _, sessionId: __, year, limit = 10, ...criteria } = args;
  if (year != null) { criteria.dateFrom = String(year).padStart(4,'0'); criteria.dateTo = criteria.dateFrom; }
  for (const field of ['player','opponent']) {
    if (!criteria[field]) continue;
    const matches = await invoke('search_players', {sessionId:s.id,prefix:criteria[field],limit:10});
    const names = (matches.rows ?? []).map(row => typeof row === 'string' ? row : row.name).filter(Boolean);
    const exact = names.find(n => normalize(n) === normalize(criteria[field]));
    if (exact) criteria[field] = exact;
    else if (names.length === 1) criteria[field] = names[0];
    else if (names.length > 1) return {database:db.title, databaseId:db.id, ambiguousPlayer:criteria[field], candidates:names, summaryDe:'Bitte den gemeinten Spieler aus den gefundenen Namen wählen.'};
    else return {database:db.title,databaseId:db.id,total:0,rows:[],summaryDe:'Kein passender Spieler gefunden: '+criteria[field]};
  }
  const result = await invoke('search_games', { ...criteria, limit, sessionId:s.id });
  // Native compact arrays are efficient for general clients, but named rows prevent
  // the model from shifting columns or interpreting ratings as halfmove counts.
  const rows = (result.rows ?? []).map(row => {
    const game = Array.isArray(row) && Array.isArray(result.columns) ? Object.fromEntries(result.columns.map((key,i)=>[key,row[i]])) : row;
    return { uri:game.uri,white:game.white,black:game.black,result:game.result,resultDe:resultLabel(game.result),date:game.date,event:game.event,site:game.site,eco:game.eco,halfmoves:game.plies,whiteElo:game.whiteElo,blackElo:game.blackElo };
  });
  return { database:db.title, databaseId:db.id, total:result.total ?? rows.length, rows, ...(result.hint ? {hint:result.hint} : {}) };
}

/** Curated German/English paraphrases for the native and composite catalogue. */
const vocabulary = {
  get_current_game: ['welche partie ist offen','was ist auf dem brett','wer spielt','wer ist dran','who is playing','current game','aktuelle partie','halbzüge ergebnis'],
  get_game_by_id: ['partie nummer','spiel nummer','interne id','partie id','partie laden','spiel öffnen','game by id','game number','get game id'],
  get_database_summary: ['wie viele partien','anzahl spiele','datenbankgröße','datenbank information','database count','database info'],
  search_database_games: ['partien finden','spiele suchen','spiele von','partien gegen','find games','search database','partien im jahr'],
  list_databases: ['welche datenbanken','datenbankliste','bibliotheken','databases'],
  switch_database: ['datenbank wechseln','datenbank auswählen','select database'],
  get_game_segment: ['züge kommentieren','züge erklären','zugabschnitt analysieren','warum dieser zug','comment moves','analyse moves'],
  get_position: ['stellung','schachstatus','wer am zug','brettstellung','position'],
  valid_moves: ['wohin darf','was darf ziehen','legale züge','mögliche züge','legal moves'],
  make_move: ['ziehe','spiele zug','figur ziehen','make move'],
  go_to_move: ['springe zu zug','gehe zu zug','halbzug wechseln','jump to move'],
  previous_move: ['zurück','einen zug zurück','previous move'], next_move: ['weiter','nächster zug','next move'],
  go_to_start: ['partieanfang','anfang','start der partie'], go_to_end: ['partieende','letzter zug','ende der partie'],
  list_engines: ['welche engines','schachprogramme','rechenprogramme','engine katalog'],
  get_analysis: ['enginebewertung','gewinnwahrscheinlichkeit','bewertung der stellung','wdl'],
  start_kibitzer: ['analyse starten','engine einschalten','rechne die stellung'], stop_kibitzer: ['analyse stoppen','engine ausschalten'],
  list_opening_books: ['eröffnungsbücher','bücher','opening books'], list_sync_sources: ['synchronisationsquellen','online konten','import quellen'],
  sync_source: ['synchronisieren','online partien aktualisieren','sync games'], render_diagram_svg: ['brett zeichnen','schachbild','diagramm','bild der stellung'],
  save_game: ['partie speichern','spiel sichern'], set_comment: ['kommentar eintragen','anmerkung hinzufügen'],
  search_players: ['spieler suchen','spieler finden'], search_tournaments: ['turniere suchen','turnier finden'],
  import_file: ['pgn importieren','datei einlesen'], copy_games: ['partien kopieren','spiele übertragen'],
};
export function vocabularyScore(name, query) {
  const q = normalize(query); if (!q) return 0;
  return Math.max(0, ...(vocabulary[name] ?? []).map(term => {
    const t = normalize(term);
    return q === t ? 80 : t.length >= 7 && q.includes(t) ? 65 : q.length >= 5 && t.includes(q) ? 25 : 0;
  }));
}
