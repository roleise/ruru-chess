/** Compact presentation for explicitly selected German-language chat profiles. */
// A column header is emitted only when every row has all the same own keys.
// This preserves nulls, optional keys, ordering, and every original value.
export function compactTable(rows) {
  if (!Array.isArray(rows) || rows.length < 2) return rows;
  if (rows.some(row => !row || typeof row !== 'object' || Array.isArray(row))) return rows;
  const columns=Object.keys(rows[0]);
  if (!columns.length || rows.some(row => Object.keys(row).length !== columns.length || columns.some(key => !Object.hasOwn(row,key)))) return rows;
  const table={columns,rows:rows.map(row=>columns.map(key=>row[key]))};
  return JSON.stringify(table).length < JSON.stringify(rows).length ? table : rows;
}

// A detailed inventory often contains the same UCI option rows for many engines.
// Share identical rows within this response only; references are zero-based and reversible.
export function compactEngineInventory(engines){
  const ordinary=engines.map(engine=>Array.isArray(engine.options)?{...engine,options:compactTable(engine.options)}:engine);
  const options=engines.flatMap(e=>Array.isArray(e.options)?e.options:[]);
  if(!options.length)return {engines:ordinary};
  const columns=Object.keys(options[0]);
  if(!columns.length||options.some(row=>!row||typeof row!=='object'||Array.isArray(row)||Object.keys(row).length!==columns.length||columns.some(key=>!Object.hasOwn(row,key))))return {engines:ordinary};
  const rows=[],index=new Map();
  const refs=engines.map(e=>{if(!Array.isArray(e.options)||!e.options.length)return e;
    const rowRefs=e.options.map(option=>{const values=columns.map(k=>option[k]),key=JSON.stringify(values);let i=index.get(key);if(i===undefined){i=rows.length;rows.push(values);index.set(key,i);}return i;});
    return {...e,options:{columns,rowRefs,sharedRows:'engineOptionRows'}};
  });
  const engineOptionRows={columns,rows};
  return JSON.stringify(refs).length+JSON.stringify(engineOptionRows).length<JSON.stringify(ordinary).length?{engines:refs,engineOptionRows}:{engines:ordinary};
}

// Distinguish the saved score from the position at the cursor. These are
// derived display facts; the native move tree, tags and position fields remain intact.
export function gameCursorFacts(value) {
  const tag=value.gameInfo?.standard?.Result;
  const resultPGN=typeof tag==='string' && tag.length ? tag : null;
  const labels={'1-0':'Weiß gewinnt (1-0)','0-1':'Schwarz gewinnt (0-1)','1/2-1/2':'Remis (1/2-1/2)','*':'Ergebnis offen oder nicht angegeben (PGN *)'};
  const resultDe=Object.hasOwn(labels,resultPGN)?labels[resultPGN]:'Ergebnis nicht bekannt';
  const completed=['1-0','0-1','1/2-1/2'].includes(resultPGN);
  const resultStatusDe=completed?'Gespeicherte Partie ist abgeschlossen.':'Gespeichertes Partieergebnis ist offen oder unbekannt.';
  const cursorPly=Number.isInteger(value.ply)&&value.ply>=0?value.ply:null;
  const mainlineHalfmoves=Number.isInteger(value.mainlineLength)&&value.mainlineLength>=0?value.mainlineLength:null;
  const returnedMoveEntries=Array.isArray(value.moves)?value.moves.length:null;
  const window=Array.isArray(value.moves)&&Number.isInteger(value.movesWindow?.from)&&Number.isInteger(value.movesWindow?.to)?value.movesWindow:null;
  const fenFields=typeof value.fen==='string'?value.fen.split(/\s+/):[];
  const fullmoveNumber=fenFields.length===6&&/^\d+$/.test(fenFields[5])?Number(fenFields[5]):null;
  const currentSide=fenFields[1]==='w'?'Weiß':fenFields[1]==='b'?'Schwarz':null;
  const lastMoveSide=cursorPly&&currentSide?(currentSide==='Weiß'?'Schwarz':'Weiß'):null;
  const fullmoveDe=fullmoveNumber===null?'':`Aktueller Vollzug laut FEN: ${fullmoveNumber}, ${currentSide} am Zug. ${lastMoveSide?`Der letzte Halbzug wurde von ${lastMoveSide} ausgeführt.`:''}`;
  const cursorDe=cursorPly===0?'Brettcursor 0 (Startstellung vor dem ersten Halbzug).':cursorPly===null?'Brettcursor unbekannt.':`Brettcursor bei Halbzug ${cursorPly}.`;
  const mainlineDe=mainlineHalfmoves===null?'Gesamtlänge der Hauptlinie unbekannt.':`Gespeicherte Hauptlinie: ${mainlineHalfmoves} Halbzüge.`;
  const windowDe=returnedMoveEntries===null?'':`Die Rückgabe moves enthält ${returnedMoveEntries} Zug-Einträge${window?` im Zugfenster ${window.from}–${window.to}`:''}. Die Gesamtlänge stammt ausschließlich aus mainlineLength.`;
  return {cursorPly,fullmoveNumber,currentSide,lastMoveSide,resultStatusDe,mainlineHalfmoves,returnedMoveEntries,movesWindow:window,resultPGN,resultDe,summaryDe:`${cursorDe} ${fullmoveDe} ${mainlineDe} Gespeichertes Partieergebnis: ${resultDe}. ${resultStatusDe} ${windowDe} Schachstatus beschreibt die aktuelle Brettstellung und gibt kein gespeichertes Partieergebnis oder einen laufenden Spielprozess an.`.replace(/\s+/g,' ').trim()};
}

export function compactChatResult(name,result) {
  if(result?.isError||!Array.isArray(result?.content))return result;
  const text=result.content.find(item=>item.type==='text');
  if(!text)return result;
  let value,engineOptionRows;
  try {value=JSON.parse(text.text);} catch {return result;}
  if(!value||typeof value!=='object')return result;
  if(['get_position','render_diagram_svg'].includes(name)&&value.positionFacts){
    const {pieceSquares,summaryEn,...facts}=value.positionFacts;
    if(value.fen===facts.fen)delete facts.fen;
    value.positionFacts=facts;
    // The FEN and authoritative occupied-square map convey the same board.
    if(name==='get_position'&&value.fen&&facts.pieceSquaresDe)delete value.board;
    if(name==='get_position'){value={gameCursorFacts:gameCursorFacts(value),...value};if(value.sessionId&&['1-0','0-1','1/2-1/2'].includes(value.gameCursorFacts.resultPGN)){delete facts.status;delete value.isGameOver;}}
  } else if(name==='get_position'){
    value={gameCursorFacts:gameCursorFacts(value),...value};
  } else if(['get_games','search_games'].includes(name)&&Array.isArray(value.rows)){
    const table=compactTable(value.rows);
    if(!Array.isArray(table))value={...value,...table};
  } else if(name==='list_engines'&&Array.isArray(value)){
    const compact=compactEngineInventory(value);value=compact.engines;engineOptionRows=compact.engineOptionRows;
  }
  const content=result.content.map(item=>item===text?{...item,text:JSON.stringify(value)}:item);
  if(name==='list_engines'&&Array.isArray(value)){
    const detailed=value.some(e=>Array.isArray(e.options)||e.options?.columns||e.optionsAvailable===false);
    const missing=value.filter(e=>e.optionsAvailable===false).map(e=>e.name);
    const summaryDe=`${value.length} konfigurierte Engines. Verwende engineCount als Anzahl.`+(detailed?` Detailoptionen verfügbar: ${value.length-missing.length}. Nicht verfügbar: ${missing.length}${missing.length?' ('+missing.join(', ')+')':''}.`:'' );
    content.push({type:'text',text:JSON.stringify({engineCount:value.length,...(detailed?{optionsAvailableCount:value.length-missing.length,optionsMissingCount:missing.length,optionsMissingEngines:missing}:{}),...(engineOptionRows?{engineOptionRows}:{}),summaryDe})});
  }
  return {...result,content};
}
export function compactDescription(name) {
  if(name==='get_position')return ' Deutsch: gameCursorFacts.summaryDe und positionFacts.summaryDe verwenden. mainlineLength ist die gesamte gespeicherte Hauptlinie; moves und movesWindow sind ggf. nur ein Zugfenster. Result * bedeutet offen/nicht angegeben. Niemals aus Brettstatus ongoing auf das gespeicherte Ergebnis schließen. Fokussiertes Fenster: sessionId weglassen; allMoves/includePgn nur bei ausdrücklichem Wunsch.';
  if(name==='render_diagram_svg')return ' Deutsch: pieceSquaresDe und summaryDe aus positionFacts wörtlich verwenden; bei Bedarf für Englisch übersetzen. Keine Schachstellung erfinden. FEN und Figurenfelder ersetzen die redundante ASCII-Brettanzeige.';
  if(['get_games','search_games'].includes(name))return ' Kompakte Ausgabe: Wenn columns vorhanden ist, entsprechen die Werte jedes rows-Arrays den Spalten in dieser Reihenfolge. URI unverändert übernehmen; mit limit/offset paginieren.'+(name==='search_games'?' Bei Spielernamen erst search_players aufrufen, Schreibweise inklusive Leerzeichen unverändert übernehmen.':'');
  if(name==='search_players')return ' Die zurückgegebenen Namen inklusive Leerzeichen und Interpunktion exakt für search_games übernehmen.';
  if(name==='list_engines')return ' Falls options.columns vorhanden ist, entsprechen options.rows den Spalten. includeOptions nur bei Bedarf verwenden.';
  return '';
}
