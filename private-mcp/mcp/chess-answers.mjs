/** Deterministic read-only chess answers for an OpenAI Chat Completions client. */
const numbers = ['null','ein','zwei','drei','vier','fünf','sechs','sieben','acht','neun','zehn','elf','zwölf','dreizehn','vierzehn','fünfzehn','sechzehn','siebzehn','achtzehn','neunzehn','zwanzig'];
const numeral = '(?:[0-9]+|eine[nr]?|'+numbers.slice(1).join('|')+')';
const number = value => /^\d+$/.test(value) ? Number(value) : numbers.indexOf(value.toLowerCase().replace(/^eine[nr]?$/, 'ein'));
const cell = value => String(value ?? '–').replace(/[\r\n]+/g,' ').replaceAll('\\','\\\\').replaceAll('|','\\|').replaceAll('<','&lt;').replaceAll('>','&gt;');
const table = (columns, rows) => [columns,columns.map(()=> '---'), ...rows].map(row=>'| '+row.map(cell).join(' | ')+' |').join('\n');

export function moveTable(segment) {
  return table(['Halbzug','Vollzug','Zugseite','SAN','Kommentar'],segment.moves.map(
    m=>[m.ply, m.move+(m.side==='Schwarz'?'...':'.'),m.side,m.sanDe,m.commentDe]
  ));
}

export function searchTable(rows, showEco=true) {
  const columns = ['Weiß','Schwarz','Datum','Ergebnis',...(showEco?['ECO']:[]),'Halbzüge'];
  return table(columns,rows.map(r=>[r.white,r.black,r.date,r.resultDe,...(showEco?[r.eco]:[]),r.halfmoves]));
}

export function readIntent(text) {
  const query = text.normalize('NFC').trim();
  const range = query.match(/\b(halbzug|halbzüge[n]?|vollzug|vollzüge[n]?|züge[n]?)\s+(\d+)\.?\s*(?:bis|–|—|-|to)\s*(\d+)/iu);
  const first = query.match(new RegExp('erst(?:en|e)\\s+('+numeral+')\\s+(halbzüge|vollzüge|züge)','iu'));
  const single = query.match(/\b(halbzug|vollzug)\s+(\d+)\b/iu);
  if ((range || first || single) && /analys|komment|erklär|bewert|lies|zeige|stockfish|san/i.test(query)
      && !/\b(?:speicher\w*|eintrag\w*|ändere|lösche|springe|navigiere|öffne|lade|importiere)\b/i.test(query)) {
    const unit = (range?.[1] ?? first?.[2] ?? single[1]).toLowerCase().startsWith('halb') ? 'halfmove' : 'fullmove';
    const fromMove = first ? 1 : Number((range??single)[2]);
    const toMove = first ? number(first[1]) : Number(range?.[3] ?? fromMove);
    return {kind:'segment',args:{unit,fromMove,toMove,analysis:/stockfish|kurzbewertung|analys|bewert|komment|erklär/i.test(query) && !/ohne (?:stockfish|analyse)/i.test(query)}};
  }
  if (/\b(?:welches werkzeug|welche funktion|werkzeugsuche|find_chess_tool|nicht ausführen)\b/i.test(query)) return null;
  const count = query.match(new RegExp('\\b('+numeral+')\\s+(?:(?:gespeicherte|aktuelle|letzte|erste|weitere|neue)\\s+)?(?:partien?|spiele?)\\b','iu'));
  const namedSearch = /\b(?:partien|spiele)\s+(?:von|des (?:schach)?spielers)\s+/iu.test(query);
  if ((!count && !namedSearch) || !/\b(?:zeige?|finde?|such\w*|gib|liste|hole?|möchte|hätte)\b/i.test(query)
      || /\b(?:speicher\w*|kopier\w*|importier\w*|synchronisier\w*|lösche|öffne|lade|kommentier\w*)\b/i.test(query)) return null;
  const limit = count ? number(count[1]) : 10;
  const each = /\b(?:je(?:weils)?|pro farbe)\b/i.test(query) && /weiß/i.test(query) && /schwarz/i.test(query);
  const color = query.match(/\b(?:als|mit|für)\s+(?:den\s+)?(weiß|schwarz)(?:en steinen)?(?!\s*,|\s+und\s+(?:als\s+)?(?:weiß|schwarz))/iu);
  const name = query.match(/\b(?:von|des\s+(?:schach)?spielers)\s+(.+?)(?=\s+(?:in|aus|gegen|als|mit|für|vom|im|zwischen|und|bei|jeweils)\s|,\s*(?:mit|als|in|aus|gegen|datum|weiß|schwarz|ergebnis)\b|[.?!;]|$)/iu);
  const player = name?.[1].trim();
  const colors = each ? ['white','black'] : [color ? (color[1].toLowerCase()==='weiß'?'white':'black') : undefined];
  return {kind:'search',limit,colors,player,showEco:/\beco\b/i.test(query),hasOpponent:/\bgegen\b/i.test(query)};
}

export function normalizeCalls(intent, calls, tools, requestId) {
  const name = intent.kind==='search' ? 'search_database_games' : 'get_game_segment';
  const suffix = intent.kind==='search' ? 'searchDatabaseGames' : 'getGameSegment';
  const registered = tools.find(t=>t.function?.name?.match(new RegExp('^mcp__(ruruchess|chessroller)__'+suffix+'_[a-f0-9]+$','i')))?.function.name;
  if (!registered) return null;
  const wrapper = tools.find(t=>t.function?.name?.match(/^mcp__(ruruchess|chessroller)__callChessTool_[a-f0-9]+$/i))?.function.name;
  const proposed = calls.find(c=>c.function?.name?.includes(suffix) || c.function?.name===wrapper && parse(c.function.arguments)?.name===name);
  if (!proposed && intent.kind==='search' && !intent.selection) return null;
  const given = parse(proposed?.function?.arguments) ?? {};
  const wrapped = proposed?.function?.name===wrapper && given.name===name;
  const args = intent.selection ?? (wrapped ? given.arguments : given);
  const safe = intent.kind==='segment' ? {...intent.args} : {...args,limit:intent.limit};
  if (intent.kind==='search') {
    if (intent.player) safe.player=intent.player;
    if (!intent.hasOpponent) delete safe.opponent;
    delete safe.color;
  }
  if (args?.sessionId) safe.sessionId=args.sessionId;
  return (intent.colors ?? [undefined]).map((color,index)=>{
    const payload = color ? {...safe,color} : safe;
    return {id:'call_'+requestId+'_'+index,type:'function',function:{name:wrapped?wrapper:registered,arguments:JSON.stringify(wrapped?{name,arguments:payload}:payload)}};
  });
}

function parse(value) {
  try {return typeof value==='string'?JSON.parse(value):value;} catch {return null;}
}
export function unpack(value) {
  for (let n=0;n<6;n++) {
    if (typeof value==='string') value=parse(value);
    else if (Array.isArray(value)) value=value.find(x=>x.type==='text')?.text;
    else if (value?.content) value=value.content;
    else if (value?.type==='text') value=value.text;
    else return value;
  }
  return null;
}

export function finalAnswer(intent, results) {
  const error = results.find(r=>r?.error || r?.isError);
  if (error || results.some(r=>!r)) return error?.error ? 'Die Anfrage konnte nicht abgeschlossen werden. '+cell(error.error) : 'Das Werkzeug lieferte kein auswertbares Ergebnis. Bitte prüfe die Anfrage.';
  const ambiguity = results.find(r=>r.needsClarification || r.ambiguousPlayer);
  if (ambiguity) return (ambiguity.summaryDe ?? 'Welchen Spieler meinst du?')+'\n\n'+ (ambiguity.candidates??[]).map((x,i)=>(i+1)+'. '+cell(x)).join('\n');
  const absent = results.find(r=>r.unresolvedPlayer);
  if (absent) return absent.summaryDe;
  if (intent.kind==='segment') {
    const s=results[0], {unit,fromMove,toMove}=intent.args;
    const valid = s.requestedUnit===unit && s.requestedRange?.[0]===fromMove && s.requestedRange?.[1]===toMove
      && s.moves?.length>0 && s.moves.every((m,i)=>Number.isInteger(m.ply) && Number.isInteger(m.move)
        && ['Weiß','Schwarz'].includes(m.side) && m.sanDe && m.commentDe && (!i||m.ply===s.moves[i-1].ply+1)
        && (unit==='halfmove' ? m.ply===fromMove+i : m.move>=fromMove && m.move<=toMove));
    if (!valid) return 'Der Zugbereich konnte nicht eindeutig geprüft werden. Bitte prüfe die Partie und die Zugnummern.';
    if (intent.args.analysis && !s.engine && !s.engineError) return 'Die Stockfish-Analyse fehlt. Bitte wiederhole die Anfrage.';
    const warning = s.engineError ? 'Stockfish nicht verfügbar. '+cell(s.engineError)+'\n\n' : '';
    const incomplete = unit==='halfmove' && s.moves.at(-1).ply<toMove ? 'Die Partie endet bei Halbzug '+s.moves.at(-1).ply+'.\n\n' : '';
    const rendered=moveTable(s);
    if (s.tableDe && s.tableDe!==rendered) return 'Die Tabelle stimmt nicht mit den Zugdaten überein.';
    return warning+incomplete+rendered;
  }
  if (results.length!==intent.colors.length || results.some(r=>!Array.isArray(r.rows))) return 'Die Partiensuche ist unvollständig. Bitte wiederhole die Anfrage.';
  const seen=new Set(), sections=[];
  for (const [i,r] of results.entries()) {
    const rows = [];
    for (const row of r.rows) {
      if (!row.uri || seen.has(row.uri)) continue;
      rows.push(row);
      seen.add(row.uri);
      if (rows.length === intent.limit) break;
    }
    const heading = intent.colors.length===2 ? (i===0?'**Als Weiß**':'**Als Schwarz**')+'\n\n':'';
    sections.push(heading+(rows.length ? searchTable(rows,intent.showEco) : 'Keine passenden Partien gefunden.'));
  }
  return sections.join('\n\n');
}
