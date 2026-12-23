/** Small, task-oriented tools shared by both managed chess gateways. */
import {chessVocabulary as vocabulary} from './chess-vocabulary.mjs';
import {segmentFromPosition} from './game-segment.mjs';
const schema = (properties, required = []) => ({ type: 'object', properties, required, additionalProperties: false });
const database = { type: 'string', description: 'Name der Datenbank oder ID. Beispiel: Megabase 2027, My Games, MySpiele.' };
const sessionId = { type: 'string', description: 'Optional; ohne Angabe das aktuelle Brettfenster.' };
export const compositeTools = [
  { name: 'get_current_game', description: 'Welche Partie ist offen? Wer spielt, wer ist dran, wie viele Halbzüge, Ergebnis, Stellung, Schach/Matt/Patt, ECO, Datenbank. Für legale Züge square=e2. Nur bei ausdrücklich gewünschter Navigation navigate={number:10,unit:fullmove,side:white} für Weiß im 10. Vollzug oder unit:halfmove für den 10. einzelnen Zug. Vollzug und Halbzug getrennt.', inputSchema: schema({ sessionId, square: {type:'string', description:'Optional: Brettfeld für legale Züge, z. B. e2.'},navigate:{type:'object',description:'Nur wenn der Nutzer ausdrücklich zum Zug springen möchte.',properties:{number:{type:'integer',minimum:0},unit:{type:'string',enum:['fullmove','halfmove']},side:{type:'string',enum:['white','black'],description:'Optional für Vollzug: Weiß (Standard) oder Schwarz.'}},required:['number','unit'],additionalProperties:false} }) },
  { name: 'get_game_by_id', description: 'Partie nach interner Nummer/ID in einer Datenbank öffnen und Spieler, Ergebnis, Halbzuganzahl, ECO und Stellung lesen. Beispiel: Megabase 2027, Partie 1. Ändert das angezeigte Brett; speichert nicht.', inputSchema: schema({ database, gameId: { type: 'integer', minimum: 1, description: 'Interne Partie-ID, keine Zeilennummer und keine externe Lichess-ID.' }, sessionId }, ['gameId']) },
  { name: 'get_database_summary', description: 'Datenbank anhand ihres Namens finden und Anzahl der Partien, Verfügbarkeit und Eigenschaften abfragen. Beispiel: Wie viele Spiele sind in Megabase 2027?', inputSchema: schema({ database, sessionId }, ['database']) },
  { name: 'search_database_games', description: 'In einer benannten oder aktuellen Datenbank Partien finden, z. B. Spiele von Carlsen gegen Nakamura, Turnier, Jahr, Schachöffnung/ECO oder Ergebnis. Wählt Bibliotheksmodus und Datenbank, speichert nicht.', inputSchema: schema({ database, sessionId, player: { type: 'string' }, opponent: { type: 'string' }, color: { type: 'string', enum: ['white', 'black', 'any'] }, event: { type: 'string' }, year: { type: 'integer', minimum: 1, maximum: 9999 }, date:{type:'string',description:'Genaues Datum YYYY.MM.DD oder YYYY-MM-DD, z. B. 1929.08.13.'}, eco: { type: 'string' }, result: { type: 'string', enum: ['1-0','0-1','1/2-1/2','win','loss','draw'] }, limit: { type: 'integer', minimum: 1, maximum: 30 } }) },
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
  const halfmoves=p.mainlineLength??facts.mainlineHalfmoves??null;const cursor=p.ply??facts.cursorPly??null;
  const startBlack=Number.isInteger(cursor)&&['w','b'].includes(p.turn)?((p.turn==='b')!==(cursor%2===1)):null;
  const pairs=Number.isInteger(halfmoves)&&startBlack!==null?Math.floor(Math.max(0,halfmoves-(startBlack?1:0))/2):null;
  const moveNumbers=Number.isInteger(halfmoves)&&startBlack!==null?(halfmoves?Math.ceil((halfmoves+(startBlack?1:0))/2):0):null;
  const boardDb = p.gameUri?.match(/^db:\/\/([^/]+)\//)?.[1] ?? s.gameUri?.match(/^db:\/\/([^/]+)\//)?.[1];
  const db = catalogue.find(d => d.id === boardDb);
  const white=headers.White ?? s.white ?? null;
  const black=headers.Black ?? s.black ?? null;
  const factsDe=[`Weiß: ${white??"unbekannt"}`,`Schwarz: ${black??"unbekannt"}`,`Ergebnis: ${resultLabel(storedResult)}`,`Gespeicherte Halbzüge: ${halfmoves??"unbekannt"}`,`Vollständige Zugpaare: ${pairs??"unbekannt"}`,`Brettcursor (Halbzug): ${cursor??"unbekannt"}`].join("\n");
  return { factsDe, database: requested?.title ?? db?.title ?? null, databaseId: requested?.id ?? boardDb ?? null,
    selectedDatabase: catalogue.find(d => d.id === s.dbId)?.title ?? s.databaseName ?? null,
    gameUri: requested?.uri ?? p.gameUri ?? s.gameUri ?? null, sessionId: s.id,
    white, black,
    event: headers.Event ?? s.event ?? null, date: headers.Date ?? null, eco: p.gameInfo?.extra?.ECO ?? null,
    result: storedResult, resultDe: resultLabel(storedResult), storedResultStatusDe: facts.resultStatusDe ?? null,
    halfmoves,completeFullMovePairs:pairs,fullmoveNumbers:moveNumbers,unpairedHalfmoves:pairs===null?null:halfmoves-2*pairs,cursorHalfmove:cursor,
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
    let navigation;
    if (args.navigate!==undefined) {
      const a=args.navigate;
      if(!a||typeof a!=='object'||Array.isArray(a)||Object.keys(a).some(k=>!['number','unit','side'].includes(k))||!Number.isSafeInteger(a.number)||a.number<0||!['fullmove','halfmove'].includes(a.unit)||(a.side!==undefined&&(!['white','black'].includes(a.side)||a.unit!=='fullmove'))||(a.unit==='fullmove'&&a.number===0))throw Error('Navigation: gültige Zugnummer, Einheit fullmove oder halfmove und gegebenenfalls Seite white/black angeben.');
      if(a.unit==='halfmove'&&a.number===0){await invoke('go_to_start',{sessionId:s.id});navigation={unit:a.unit,number:0,expectedPly:0};}
      else {
        const source=await invoke('get_position',{sessionId:s.id,allMoves:true,includePgn:true});
        const segment=segmentFromPosition(source,{fromMove:a.number,toMove:a.number,unit:a.unit});
        const side=a.side==='black'?'Schwarz':'Weiß';
        const target=a.unit==='halfmove'?segment.moves[0]:segment.moves.find(m=>m.side===side)??(a.side===undefined?segment.moves[0]:undefined);
        if(!target)throw Error('Die gewünschte Farbe hat in diesem Vollzug keinen gespeicherten Halbzug.');
        await invoke('go_to_move',{sessionId:s.id,pathKey:target.pathKey});
        navigation={unit:a.unit,number:a.number,side:target.side,expectedPly:target.ply,move:target.move,san:target.san};
      }
    }
    const position=await invoke('get_position',{sessionId:s.id});
    if(navigation&&position.ply!==navigation.expectedPly)throw Error('Die angeforderte Brettposition wurde nicht erreicht.');
    const game={...summary(s,position,catalogue),...(navigation?{navigation}: {})};
    if(!args.square)return game;
    return {...game,square:args.square,legalMoves:await invoke('valid_moves',{sessionId:s.id,square:args.square})};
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
  const { database: _, sessionId: __, year, date, limit = 10, ...criteria } = args;
  if(date!=null){
    const normalized=date.replaceAll('.','-');const m=/^(\d{4})-(\d{2})-(\d{2})$/.exec(normalized);
    const end=m?new Date(`${normalized}T00:00:00Z`):null;
    if(!m||!end||!Number.isFinite(end.getTime())||end.toISOString().slice(0,10)!==normalized||(year!=null&&year!==Number(m[1])))throw Error('Ungültiges oder widersprüchliches Partiedatum.');
    criteria.dateFrom=normalized;criteria.dateTo=normalized;
  } else if (year != null) { criteria.dateFrom = String(year).padStart(4,'0'); criteria.dateTo = criteria.dateFrom; }
  for (const field of ['player','opponent']) {
    if (!criteria[field]) continue;
    const matches = await invoke('search_players', {sessionId:s.id,prefix:criteria[field],limit:10});
    const names = (matches.rows ?? []).map(row => typeof row === 'string' ? row : row.name).filter(Boolean);
    const exact = names.find(n => normalize(n) === normalize(criteria[field]));
    if (exact) criteria[field] = exact;
    else if (names.length === 1) criteria[field] = names[0];
    else if (names.length > 1) return {database:db.title, databaseId:db.id, ambiguousPlayer:criteria[field], ambiguousField:field, candidates:names, needsClarification:true, summaryDe:`Mehrere Treffer für ${field==='player'?'Spieler':'Gegner'}: ${criteria[field]}. Bitte den gemeinten Namen auswählen.`};
    else return {database:db.title,databaseId:db.id,total:0,rows:[],unresolvedPlayer:criteria[field],unresolvedField:field,summaryDe:`Kein passender ${field==='player'?'Spieler':'Gegner'} gefunden: ${criteria[field]}.`};
  }
  const result = await invoke('search_games', { ...criteria, limit, sessionId:s.id });
  // Native compact arrays are efficient for general clients, but named rows prevent
  // the model from shifting columns or interpreting ratings as halfmove counts.
  const rows = (result.rows ?? []).map(row => {
    const game = Array.isArray(row) && Array.isArray(result.columns) ? Object.fromEntries(result.columns.map((key,i)=>[key,row[i]])) : row;
    return { uri:game.uri,white:game.white,black:game.black,result:game.result,resultDe:resultLabel(game.result),date:game.date,event:game.event,site:game.site,eco:game.eco,halfmoves:game.plies,whiteElo:game.whiteElo,blackElo:game.blackElo };
  });
  const cell=value=>String(value??'–').replaceAll('\\','\\\\').replaceAll('|','\\|').replace(/[\r\n]+/g,' ');
  const table=['| Weiß | Schwarz | Datum | Ergebnis | ECO | Halbzüge |','|---|---|---|---|---|---:|',...rows.map(row=>'| '+[row.white,row.black,row.date,row.resultDe,row.eco,row.halfmoves].map(cell).join(' | ')+' |')].join('\n');
  return { database:db.title, databaseId:db.id, total:result.total ?? rows.length, rows, tableDe:table, ...(result.hint ? {hint:result.hint} : {}) };
}

/** Curated German/English paraphrases for the native and composite catalogue. */
const fillerWords = new Set(['der','die','das','den','dem','des','ein','eine','einen','einem','einer','von','auf','in','im','zu','zum','zur','und','mir','mich','mein','meine','meinen','bitte','mal','doch','jetzt','gerade','eigentlich','auch','the','a','an','to','for','of','my','me','please']);
function meaningfulWords(value) {
  return String(value ?? '').normalize('NFKD').replace(/\p{M}/gu,'').toLowerCase().replace(/ß/g,'ss').split(/[^a-z0-9]+/).filter(word=>word && !fillerWords.has(word));
}
function wordMatches(a,b) { return a===b || (Math.min(a.length,b.length)>=4 && (a.startsWith(b)||b.startsWith(a))); }
export function vocabularyScore(name, query) {
  const q = normalize(query); if (!q) return 0;
  const words = meaningfulWords(query);
  return Math.max(0, ...(vocabulary[name] ?? []).map(term => {
    const t = normalize(term);
    if (q===t) return 80;
    if (t.length>=7 && q.includes(t)) return 65;
    if (q.length>=5 && t.includes(q)) return 25;
    const terms=meaningfulWords(term);
    if (terms.length<2) return 0;
    const matched=terms.filter(t=>words.some(w=>wordMatches(t,w))).length;
    return matched>=2 && matched/terms.length>=0.8 ? 35+Math.min(15, matched*3) : 0;
  }));
}
