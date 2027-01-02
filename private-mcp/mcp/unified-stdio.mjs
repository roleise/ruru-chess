import toolLocales from './tool-locales.json' with { type: 'json' };
/** One compact chat-facing catalogue, preserving access to each native tool. */
import {spawn} from 'node:child_process';
import readline from 'node:readline';
import {segmentTool,getGameSegment} from './game-segment.mjs';
import {compositeTools,executeComposite,vocabularyScore} from './composite-tools.mjs';
import {createSemanticSearch} from './semantic-tools.mjs';

// The six previous manually approved operations and explicit annotation changes.
export const manualTools=new Set(['create_database','sync_source','import_file','copy_games','save_game','save_kibitzer_options_as_default','set_comment','set_nags','delete_node','promote_variation','demote_variation','set_board_markup','promote_transposition']);
// Keep the visible catalogue at eight tools so Cherry can expose them directly.
const directNames=['get_game_segment'];
const legacyDirectNames=['list_sessions','get_position','list_databases','list_sync_sources',...directNames];
const schema=(properties,required)=>({type:'object',properties,required,additionalProperties:false});
const findTool={name:'find_chess_tool',description:'Findet Schachfunktionen anhand deutscher oder englischer Alltagssprache und Fachbegriffe. Liefert das genaue Eingabeschema und den Aufrufweg.',inputSchema:schema({query:{type:'string'}},['query'])};
const invokeSchema=schema({name:{type:'string'},arguments:{type:'object',additionalProperties:true}},['name','arguments']);
const invokeTool={name:'call_chess_tool',description:'Führt eine native Funktion aus find_chess_tool mit exakt deren Argumenten aus. Für normale Lese- und Sitzungsaktionen.',inputSchema:invokeSchema};
const writeTool={name:'call_chess_write',description:'Manuelle Freigabe: dauerhafte Speicherung, Import, Synchronisierung oder Kommentar-/Variantenänderung. Nur auf ausdrücklichen Auftrag.',inputSchema:schema({...invokeSchema.properties,allowClear:{type:'boolean'}},['name','arguments'])};
const text=value=>({content:[{type:'text',text:JSON.stringify(value)}]});
const failure=message=>({...text({error:String(message)}),isError:true});
const norm=s=>s.toLowerCase().normalize('NFC').replace(/[^a-z0-9äöüß\p{Script=Greek}]/gu,'');
const language = ['en','el'].includes(process.env.SCHACH_LANGUAGE) ? process.env.SCHACH_LANGUAGE : 'de';
const description = (name, fallback) => language === 'de' ? fallback : toolLocales[name]?.[language] ?? fallback;

// A language model may explicitly use a conventional focus alias in an optional session field.
// This resolves the documented alias to the focused native session rather than guessing an ID.
export function focusedArguments(name,args,native){
 if(!native.get(name)?.inputSchema?.properties?.sessionId)return args;
 if(!['default','current','focused'].includes(args?.sessionId))return args;
 const {sessionId:_,...rest}=args;return rest;
}

export function compactPositionResult(result,args){
 if(result?.isError||args?.allMoves||args?.includePgn||args?.includeVariations)return result;
 const content=result?.content?.find(c=>c.type==='text');if(!content)return result;
 try{const p=JSON.parse(content.text);const facts=p.positionFacts??{};return text({sessionId:p.sessionId,dbId:p.dbId,databaseName:p.databaseName,gameUri:p.gameUri,fen:p.fen,turn:p.turn,ply:p.ply,currentPathKey:p.currentPathKey,mainlineLength:p.mainlineLength,gameCursorFacts:p.gameCursorFacts,positionFacts:{summaryDe:facts.summaryDe,pieceSquaresDe:facts.pieceSquaresDe,mateInOneMoves:facts.mateInOneMoves},gameInfo:p.gameInfo,lastMove:p.lastMove});}catch{return result;}
}

// Keep the direct tool schema lean: larger catalogues activate an additional
// client-side discovery layer in some chat clients, increasing tool-call churn.
const visibleDescriptions={
 get_game_segment:'Kommentiere/analysiere einen gespeicherten Zugbereich. unit=fullmove: beide Farben; unit=halfmove: Einzelzüge. Stockfish: analysis=true.',
 get_current_game:'Aktuelle Partie, Stellung, Spieler, Ergebnis, Halb-/Vollzüge. Optional square: legale Züge; navigate: ausdrücklich gewünschter Brettsprung.',
 get_game_by_id:'Partie nach interner ID in benannter/aktueller Datenbank öffnen und verifizieren. Spieler, Ergebnis, Länge.',
 get_database_summary:'Datenbankname auflösen und Anzahl der Partien/Verfügbarkeit lesen.',
 search_database_games:'Partien nach Datenbank, Spielern, Datum, Jahr, ECO oder Ergebnis suchen.',
 find_chess_tool:'Passendes Werkzeug anhand einer deutschen/englischen Formulierung finden. Schema und Aufrufweg.',
 call_chess_tool:'Native Lese-/Sitzungsfunktion aus find_chess_tool mit exakten Argumenten ausführen.',
 call_chess_write:'Manuelle Freigabe: dauerhafte Speicherung, Import, Synchronisierung oder Kommentar-/Variantenänderung nur ausdrücklich.'
};
function compactSchema(value){
 if(Array.isArray(value))return value.map(compactSchema);
 if(!value||typeof value!=='object')return value;
 return Object.fromEntries(Object.entries(value).filter(([key])=>key!=='description'&&key!=='$schema').map(([key,v])=>[key,compactSchema(v)]));
}
export function makeUnifiedCatalogue(native){
 const direct=directNames.map(name=>name==='get_game_segment'?segmentTool:native.get(name)).filter(Boolean);
 return [...direct,...compositeTools,findTool,invokeTool,writeTool].map(t=>({...t,description:description(t.name,visibleDescriptions[t.name]),inputSchema:compactSchema(t.inputSchema)}));
}
// Narrow combinations of action and object words distinguish similar embeddings.
// A match only affects discovery: execution still uses the normal validated route.
const intentRules = [
 ['read_help', /(?:ανάγνωση|διάβασε|read)/, /(?:βοήθεια|οδηγ|help|guide)/],
 ['show_help', /(?:εμφάνισε|άνοιξε|δείξε|open|show)/, /(?:βοήθεια|οδηγ|help|guide)/],
 ['promote_transposition', /(?:μετάθεση|αντιμετάθεση|transposition)/, /(?:κύρια|προώθηση|προώθησε|promote|main line)/],
 ['list_databases', /(?:λίστα|ποιες|όλες|δείξε|εμφάνισε)/, /(?:βάσεις|βάσεων)/],
 ['list_sessions', /(?:ανοιχτ|ενεργ|όλες|λίστα|δείξε)/, /(?:σκακιέρ|παρτίδ|παράθυρ)/],
 ['get_current_game', /(?:τρέχουσα παρτίδα|ποιος παίζει|ποιος έχει σειρά|τι παρτίδα|ποια παρτίδα)/],
 ['get_position', /(?:τρέχουσα θέση|θέση στη σκακιέρα|δείξε τη θέση)/],
 ['valid_moves', /(?:νόμιμες κινήσεις|επιτρεπτές κινήσεις|πού μπορεί να πάει)/],
 ['get_analysis', /(?:τι λέει το stockfish|αξιολόγηση της θέσης|αποτελέσματα ανάλυσης)/],
 ['search_database_games', /(?:βρες|αναζήτησε|αναζήτηση)/, /(?:παρτίδ|παιχνίδ)/],
 ['get_database_summary', /(?:πόσες|πλήθος|αριθμός)/, /(?:παρτίδ|παιχνίδ)/, /(?:βάση|βάσεις)/],
 ['list_engines', /(?:μηχανές|μηχανών)/, /(?:λίστα|εγκατεστημέν|ποιες|διαθέσιμες)/],
 ['list_engines', /(?:list|available|installed)/, /engines/],
 ['next_move', /(?:επόμενη κίνηση|επόμενο βήμα)/],
 ['previous_move', /(?:προηγούμενη κίνηση|ένα βήμα πίσω)/],
 ['go_to_start', /(?:αρχική θέση|αρχή της παρτίδας)/],
 ['go_to_end', /(?:τελική θέση|τέλος της παρτίδας)/],
 ['get_database_summary', /\b(zähl\w*|anzahl|umfang|bestand|wie viele|how many|count)\b/, /\b(schachbibliothek\w*|partienarchiv\w*|partiensammlung\w*|library)\b/],
 ['get_database_summary', /\b(zähl\w*|anzahl|umfang|bestand|wie viele|how many|count)\b/, /\b(partien|spiele|games)\b/, /\b(datenbank\w*|database\w*|bibliothek\w*|megabase|mega database|my games)\b/],
 ['list_databases', /\b(wie viele|how many|welche|which|list)\b/, /\b(datenbanken|databases|bibliotheken)\b/],
 ['search_database_games', /\b(such\w*|find\w*|hätte gern|show|find|search)\b/, /\b(duell\w*|begegnung\w*|partien|spiele|games)\b/, /\b(gegen|zwischen|rival\w*|opponent|between|against)\b/],
 ['get_game_segment', /\b(patzer\w*|fehler\w*|analysier\w*|erklär\w*|comment\w*|mistake\w*)\b/, /\b(?:halbzüge[n]?|vollzüge[n]?|züge[n]?|moves)\s+\d+\s*(?:bis|to|–|-)\s*\d+/],
 ['get_analysis', /\b(rechner|stockfish|engine|computer)\b/, /\b(vorteil|besser|bewert\w*|advantage|ahead|evaluation)\b/, /\b(seite|weiß|schwarz|stellung|position|chancen|side|white|black|advantage|vorteil)\b/],
 ['stop_kibitzer', /\b(rechnerei|rechnen|analyse\w*|stockfish|engine|calculation|analysis)\b/, /\b(ende haben|beend\w*|stopp\w*|aufhören|hör\w* auf|nicht weiter|stop|halt|cease)\b/],
 ['start_kibitzer', /\b(rechnerei|rechnen|analyse\w*|stockfish|engine|calculation|analysis)\b/, /\b(start\w*|beginn\w*|einschalt\w*|hochfahr\w*|begin|start)\b/],
 ['next_move', /\b(nächsten|folgenden|next|weiter)\b/, /\b(einzelzug\w*|halbzug\w*|zug|move)\b/],
 ['previous_move', /\b(vorigen|vorherigen|previous|zurück|back)\b/, /\b(einzelzug\w*|halbzug\w*|zug|move)\b/],
 ['set_board_markup', /\b(setz\w*|zeichne\w*|markier\w*|lösche\w*|draw|mark)\b/, /\b(pfeil\w*|markierung\w*|feld\w*|arrow\w*|square\w*)\b/],
 ['promote_transposition', /\b(mach\w*|tausche\w*|bevorzug\w*|promote)\b/, /\b(zugumstellung\w*|transposition\w*)\b/],
 ['set_comment', /\b(setz\w*|schreib\w*|füg\w*|trag\w*|add|write|insert)\b/, /\b(kommentar\w*|anmerkung\w*|notiz\w*|erklärenden satz|comment|annotation)\b/],
 ['promote_variation', /\b(alternativlinie\w*|nebenvariante\w*|side line|variation)\b.*\b(hauptstamm\w*|hauptlinie\w*|hauptvariante\w*|main line)\b/, /\b(in den|in die|zur|zum|als|make|promote|to the)\b/],
 ['demote_variation', /\b(hauptlinie\w*|hauptvariante\w*|main line)\b.*\b(alternativlinie\w*|nebenvariante\w*|side line)\b/, /\b(zur|zum|als|make|demote|to the)\b/],
 ['import_file', /\b(pgn\w*|partiedatei\w*)\b/, /\b(import\w*|einles\w*|einlesen|einlad\w*|einladen|lade\b.*\bein|übernehm\w*|import|load\b.*\binto)\b/],
 ['sync_source', /\b(lichess|chesscom|chess\.com|online)\b/, /\b(synchronisier\w*|aktualisier\w*|neu\w*|sync|fetch|retrieve)\b/, /\b(hol\w*|abruf\w*|abhol\w*|synchronisier\w*|aktualisier\w*|sync|fetch|retrieve)\b/],
];
function matchedIntents(query){
 const text=String(query).toLowerCase().normalize('NFC');
 return intentRules.filter(([, ...patterns])=>patterns.every(pattern=>pattern.test(text))).map(([name])=>name);
}
function intentCandidates(candidates,query){
 const intents=new Set(matchedIntents(query));
 return candidates.filter(({t})=>intents.has(t.name));
}
function lexicalCandidates(native,query){
 const q=norm(query);if(!q)throw Error('Suchbegriff erforderlich.');
 return [...native.values(),...compositeTools].map(t=>{
  const lexical=vocabularyScore(t.name,query);
  const el=norm(toolLocales[t.name]?.el??'');
  const en=norm(toolLocales[t.name]?.en??'');
  const translated = [el,en].some(value=>value===q) ? 90 : [el,en].some(value=>value.includes(q)) ? 10 : 0;
  const preferred=lexical>0&&compositeTools.some(c=>c.name===t.name)?4:0;
  const score=Math.max(norm(t.name)===q?100:norm(t.name).includes(q)?50:norm(t.description??'').includes(q)?10:0,lexical+preferred,translated);
  return {t,score};
 }).sort((a,b)=>b.score-a.score);
}
function renderCandidates(native,ranked,method){
 const found=ranked.slice(0,4).map(({t,similarity})=>({name:t.name,description:description(t.name,t.description??'').slice(0,250),inputSchema:t.inputSchema,invokeVia:(directNames.includes(t.name)||compositeTools.some(c=>c.name===t.name))?t.name:manualTools.has(t.name)?'call_chess_write':'call_chess_tool',...(similarity===undefined?{}:{semanticSimilarity:Number(similarity.toFixed(3))})}));
 return found.length?{firstCandidateDe:`Werkzeug: ${found[0].name}\nAufrufweg: ${found[0].invokeVia}`,tools:found,matchMethod:method}:{tools:[],matchMethod:method,availableNames:[...native.keys(),...compositeTools.map(t=>t.name)]};
}
export function lookupTools(native,query){
 const candidates=lexicalCandidates(native,query);
 const lexical=candidates.filter(row=>row.score);
 if (candidates[0]?.score!==100) {
  const intent=intentCandidates(candidates,query);
  if (intent.length===1) return renderCandidates(native,intent,'intent');
 }
 return renderCandidates(native,lexical,'lexical');
}
export async function lookupToolsSemantic(native,query,semanticSearch){
 const candidates=lexicalCandidates(native,query);
 const first=candidates[0],second=candidates[1];
 const lexical=candidates.filter(row=>row.score);
 // Exact logical names always take precedence over natural-language rules.
 if(first?.score===100)return {...renderCandidates(native,lexical,'lexical'),needsClarification:false};
 const intents=intentCandidates(candidates,query);
 const negative=/\b(?:nicht|keine[nmr]?|niemals|never|don't|do not|no)\b|(?:μην|χωρίς|όχι|ποτέ)/i.test(query);
 const uncertainIntent=negative&&intents[0]?.t.name!=='stop_kibitzer';
 if(intents.length===1){
  const target=intents[0];
  const ranked=[target,...lexical.filter(row=>row.t.name!==target.t.name)];
  // The actual schema and manual approval route remain authoritative.
  return {...renderCandidates(native,ranked,'intent'),needsClarification:uncertainIntent};
 }
 if(!semanticSearch||first?.score>=80||(first?.score>=65&&first.score-(second?.score??0)>=12))return {...renderCandidates(native,lexical,'lexical'),needsClarification:negative||intents.length>1||!first?.score||first.score<65||first.score-(second?.score??0)<3};
 let scores;
 try{scores=await semanticSearch(query);}catch{return {...renderCandidates(native,lexical,'lexical-fallback'),needsClarification:negative||intents.length>1||!first?.score||first.score<65||first.score-(second?.score??0)<4};}
 const ranked=candidates.map(row=>{
  const similarity=scores.get(row.t.name);
  return {...row,similarity,hybrid:(similarity??-1)*100+Math.min(row.score,65)*0.20};
 }).filter(row=>row.score>0||(row.similarity??-1)>=0.42).sort((a,b)=>b.hybrid-a.hybrid);
 const result=renderCandidates(native,ranked,'semantic-hybrid');
 const confidence=ranked[0]?.similarity??0;const margin=(ranked[0]?.hybrid??0)-(ranked[1]?.hybrid??0);
 return {...result,needsClarification:negative||intents.length>1||confidence<0.54||margin<4};
}
// Names are suggested in errors only. Never silently execute a corrected name.
function unknownToolMessage(name,native){
 const logical=String(name).replace(/^mcp__[^_]+__/,'').replace(/_[a-f0-9]{12,}$/i,'');
 const key=norm(logical);
 const names=[...native.keys(),...compositeTools.map(t=>t.name)];
 const exact=names.filter(candidate=>norm(candidate)===key);
 const candidates=exact.length?exact:names.filter(candidate=>key.length>=5&&(norm(candidate).includes(key)||key.includes(norm(candidate)))).slice(0,4);
 const suggestions=candidates.map(candidate=>`${candidate} über ${manualTools.has(candidate)?'call_chess_write':'call_chess_tool'}`);
 return 'Unbekannte Schachfunktion '+JSON.stringify(name)+'. '+(suggestions.length?'Passende gültige Kennung: '+suggestions.join(', ')+'. ':'')+'Einmal find_chess_tool mit dem ursprünglichen Auftrag aufrufen und das zurückgegebene Schema verwenden.';
}
export function validateInvocation(route,params,native){
 if(!params||typeof params.name!=='string'||!params.arguments||typeof params.arguments!=='object'||Array.isArray(params.arguments))throw Error('name und arguments aus find_chess_tool übergeben.');
 if(!native.has(params.name))throw Error(unknownToolMessage(params.name,native));
 if(manualTools.has(params.name)!==(route==='call_chess_write'))throw Error(manualTools.has(params.name)?'Manuelle Freigabe über call_chess_write erforderlich.':'Diese Funktion über call_chess_tool aufrufen.');
 if(params.name==='set_comment'&&params.arguments.comment===''&&params.allowClear!==true)throw Error('Leerer Kommentar löscht bestehenden Text. Nur ausdrücklich gewünschtes Löschen mit allowClear=true und manueller Freigabe.');
 return {name:params.name,arguments:focusedArguments(params.name,params.arguments,native)};
}

export async function serveUnified(childPath,childArgs){
 const child=spawn(process.execPath,[childPath,...childArgs],{stdio:['pipe','pipe','inherit']});const pending=new Map();let sequence=0;
 readline.createInterface({input:child.stdout}).on('line',line=>{try{const m=JSON.parse(line),entry=pending.get(m.id);if(entry){pending.delete(m.id);clearTimeout(entry.timer);m.error?entry.reject(Error(m.error.message)):entry.resolve(m.result);}}catch{}});
 function failPending(error){for(const p of pending.values()){clearTimeout(p.timer);p.reject(error);}pending.clear();}
 child.on('error',failPending);child.on('exit',()=>failPending(Error('Nativer MCP-Adapter beendet.')));child.stdin.on('error',failPending);
 const rpc=(method,params={})=>new Promise((resolve,reject)=>{const id=++sequence;const timer=setTimeout(()=>{pending.delete(id);reject(Error('MCP-Zeitlimit: '+method));},40000);pending.set(id,{resolve,reject,timer});child.stdin.write(JSON.stringify({jsonrpc:'2.0',id,method,params})+'\n');});
 const notify=(method,params)=>child.stdin.write(JSON.stringify({jsonrpc:'2.0',method,params})+'\n');let catalogue;
 async function native(){if(!catalogue){const list=await rpc('tools/list');catalogue=new Map(list.tools.map(t=>[t.name,t]));if(catalogue.has('get_game_segment'))catalogue.set('get_game_segment',segmentTool);}return catalogue;}
 const semanticSearch=createSemanticSearch();
 async function call(name,args){const map=await native();if(name==='find_chess_tool')return text(await lookupToolsSemantic(map,args.query??'',semanticSearch));
 if(name==='get_game_segment'||name==='call_chess_tool'&&args.name==='get_game_segment'){
  const a=name==='get_game_segment'?args:args.arguments;
  if(!a||typeof a!=='object'||Array.isArray(a))throw Error('Zugbereich fehlt.');
  const normalized=focusedArguments('get_game_segment',a,map);
  const raw=await rpc('tools/call',{name:'get_position',arguments:{allMoves:true,includePgn:true,...(normalized.sessionId?{sessionId:normalized.sessionId}:{})}});
  const item=raw?.content?.find(x=>x.type==='text');if(raw?.isError||!item)throw Error(item?.text??'Vollständige Partie nicht verfügbar.');
  return text(await getGameSegment(JSON.parse(item.text),normalized));
 }
 const compositeName=name==='call_chess_tool'&&compositeTools.some(t=>t.name===args.name)?args.name:name;const compositeArgs=compositeName===name?args:args.arguments;if(compositeTools.some(t=>t.name===compositeName)){const invoke=async(n,a)=>{const r=await rpc('tools/call',{name:n,arguments:focusedArguments(n,a,map)});const c=r?.content?.find(x=>x.type==='text');if(r?.isError||!c)throw Error(c?.text??'Native tool failed: '+n);return JSON.parse(c.text);};return text(await executeComposite(compositeName,compositeArgs,invoke));}if(name==='call_chess_tool'||name==='call_chess_write'){const invocation=validateInvocation(name,args,map);const result=await rpc('tools/call',invocation);return invocation.name==='get_position'?compactPositionResult(result,invocation.arguments):result;}if(!legacyDirectNames.includes(name)||!map.has(name))throw Error(unknownToolMessage(name,map));const result=await rpc('tools/call',{name,arguments:focusedArguments(name,args,map)});return name==='get_position'?compactPositionResult(result,args):result;}
 const write=m=>process.stdout.write(JSON.stringify(m)+'\n');const input=readline.createInterface({input:process.stdin,crlfDelay:Infinity});let chain=Promise.resolve();
 input.on('line',line=>{chain=chain.then(async()=>{let m;try{m=JSON.parse(line);}catch{write({jsonrpc:'2.0',id:null,error:{code:-32700,message:'Parse error'}});return;}try{if(!Object.hasOwn(m,'id')){notify(m.method,m.params);return;}let result;
 if(m.method==='tools/list')result={tools:makeUnifiedCatalogue(await native())};else if(m.method==='tools/call'){try{result=await call(m.params?.name,m.params?.arguments??{});}catch(e){result=failure(e.message??e);}}else result=await rpc(m.method,m.params);write({jsonrpc:'2.0',id:m.id,result});}catch(e){if(Object.hasOwn(m,'id'))write({jsonrpc:'2.0',id:m.id,error:{code:-32603,message:String(e.message??e)}});}}).catch(e=>console.error(e));});
 await new Promise(resolve=>input.once('close',resolve));await chain;child.stdin.end();child.kill();
}
