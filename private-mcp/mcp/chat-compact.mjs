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

export function compactChatResult(name,result) {
  if(result?.isError||!Array.isArray(result?.content))return result;
  const text=result.content.find(item=>item.type==='text');
  if(!text)return result;
  let value;
  try {value=JSON.parse(text.text);} catch {return result;}
  if(!value||typeof value!=='object')return result;
  if(['get_position','render_diagram_svg'].includes(name)&&value.positionFacts){
    const {pieceSquares,summaryEn,...facts}=value.positionFacts;
    if(value.fen===facts.fen)delete facts.fen;
    value.positionFacts=facts;
    // The FEN and authoritative occupied-square map convey the same board.
    if(name==='get_position'&&value.fen&&facts.pieceSquaresDe)delete value.board;
  } else if(['get_games','search_games'].includes(name)&&Array.isArray(value.rows)){
    const table=compactTable(value.rows);
    if(!Array.isArray(table))value={...value,...table};
  } else if(name==='list_engines'&&Array.isArray(value)){
    value=value.map(engine=>Array.isArray(engine.options)?{...engine,options:compactTable(engine.options)}:engine);
  }
  return {...result,content:result.content.map(item=>item===text?{...item,text:JSON.stringify(value)}:item)};
}
export function compactDescription(name) {
  if(['get_position','render_diagram_svg'].includes(name))return ' Deutsch: pieceSquaresDe und summaryDe aus positionFacts wörtlich verwenden; bei Bedarf für Englisch übersetzen. Keine Schachstellung erfinden. FEN und Figurenfelder ersetzen die redundante ASCII-Brettanzeige.';
  if(['get_games','search_games'].includes(name))return ' Kompakte Ausgabe: Wenn columns vorhanden ist, entsprechen die Werte jedes rows-Arrays den Spalten in dieser Reihenfolge. URI unverändert übernehmen; mit limit/offset paginieren.'+(name==='search_games'?' Bei Spielernamen erst search_players aufrufen, Schreibweise inklusive Leerzeichen unverändert übernehmen.':'');
  if(name==='search_players')return ' Die zurückgegebenen Namen inklusive Leerzeichen und Interpunktion exakt für search_games übernehmen.';
  if(name==='list_engines')return ' Falls options.columns vorhanden ist, entsprechen options.rows den Spalten. includeOptions nur bei Bedarf verwenden.';
  return '';
}
