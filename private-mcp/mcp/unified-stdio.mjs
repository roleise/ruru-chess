/** One compact chat-facing catalogue, preserving access to each native tool. */
import {spawn} from 'node:child_process';
import readline from 'node:readline';
import {segmentTool} from './game-segment.mjs';
import {compositeTools,executeComposite,vocabularyScore} from './composite-tools.mjs';

// The six previous manually approved operations and explicit annotation changes.
export const manualTools=new Set(['create_database','sync_source','import_file','copy_games','save_game','save_kibitzer_options_as_default','set_comment','set_nags','delete_node','promote_variation','demote_variation']);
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
const norm=s=>s.toLowerCase().replace(/[^a-z0-9äöüß]/g,'');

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

export function makeUnifiedCatalogue(native){
 const direct=directNames.map(name=>name==='get_game_segment'?segmentTool:native.get(name)).filter(Boolean).map(t=>({...t,description:t.name==='get_position'?'Fokussierte aktuelle Stellung, Schachstatus, Zugseite, Halbzugcursor, Vollzug, Partie und vorhandene Datenbankinformationen lesen. sessionId weglassen.':t.name==='list_sessions'?'Aktuelle Brettfenster, Spieler, Modus und jeweilige Datenbank lesen.':t.name==='list_databases'?'Katalog der verfügbaren Datenbanken und IDs lesen. Für die aktive Datenbank list_sessions verwenden.':t.name==='list_sync_sources'?'Synchronisationsquellen und Status lesen.':t.name==='get_game_segment'?'Erkläre, kommentiere oder analysiere einen Zugabschnitt der aktuell geöffneten gespeicherten Partie. Beispiel: erste zwei Züge = fromMove 1, toMove 2; Züge 33 bis 36 = fromMove 33, toMove 36. Vollzüge beide Farben. analysis=true für Stockfish-Kurzanalyse.':t.description}));
 return [...direct,...compositeTools,findTool,invokeTool,writeTool];
}
export function lookupTools(native,query){
 const q=norm(query);if(!q)throw Error('Suchbegriff erforderlich.');
 const sorted=[...native.values(),...compositeTools].map(t=>{
  const lexical=vocabularyScore(t.name,query);
  const preferred=lexical>0&&compositeTools.some(c=>c.name===t.name)?4:0;
  const score=Math.max(norm(t.name)===q?100:norm(t.name).includes(q)?50:norm(t.description??'').includes(q)?10:0,lexical+preferred);
  return {t,score};
 }).filter(x=>x.score).sort((a,b)=>b.score-a.score).slice(0,4);
 const found=sorted.map(({t})=>({name:t.name,description:(t.description??'').slice(0,250),inputSchema:t.inputSchema,invokeVia:(directNames.includes(t.name)||compositeTools.some(c=>c.name===t.name))?t.name:manualTools.has(t.name)?'call_chess_write':'call_chess_tool'}));
 return found.length?{tools:found}:{tools:[],availableNames:[...native.keys(),...compositeTools.map(t=>t.name)]};
}
export function validateInvocation(route,params,native){
 if(!params||typeof params.name!=='string'||!params.arguments||typeof params.arguments!=='object'||Array.isArray(params.arguments))throw Error('name und arguments aus find_chess_tool übergeben.');
 if(!native.has(params.name))throw Error('Unbekannte native Schachfunktion.');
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
 async function native(){if(!catalogue){const list=await rpc('tools/list');catalogue=new Map(list.tools.map(t=>[t.name,t]));}return catalogue;}
 async function call(name,args){const map=await native();if(name==='find_chess_tool')return text(lookupTools(map,args.query??''));const compositeName=name==='call_chess_tool'&&compositeTools.some(t=>t.name===args.name)?args.name:name;const compositeArgs=compositeName===name?args:args.arguments;if(compositeTools.some(t=>t.name===compositeName)){const invoke=async(n,a)=>{const r=await rpc('tools/call',{name:n,arguments:focusedArguments(n,a,map)});const c=r?.content?.find(x=>x.type==='text');if(r?.isError||!c)throw Error(c?.text??'Native tool failed: '+n);return JSON.parse(c.text);};return text(await executeComposite(compositeName,compositeArgs,invoke));}if(name==='call_chess_tool'||name==='call_chess_write'){const invocation=validateInvocation(name,args,map);const result=await rpc('tools/call',invocation);return invocation.name==='get_position'?compactPositionResult(result,invocation.arguments):result;}if(!legacyDirectNames.includes(name)||!map.has(name))throw Error('Werkzeug über find_chess_tool suchen.');const result=await rpc('tools/call',{name,arguments:focusedArguments(name,args,map)});return name==='get_position'?compactPositionResult(result,args):result;}
 const write=m=>process.stdout.write(JSON.stringify(m)+'\n');const input=readline.createInterface({input:process.stdin,crlfDelay:Infinity});let chain=Promise.resolve();
 input.on('line',line=>{chain=chain.then(async()=>{let m;try{m=JSON.parse(line);}catch{write({jsonrpc:'2.0',id:null,error:{code:-32700,message:'Parse error'}});return;}try{if(!Object.hasOwn(m,'id')){notify(m.method,m.params);return;}let result;
 if(m.method==='tools/list')result={tools:makeUnifiedCatalogue(await native())};else if(m.method==='tools/call'){try{result=await call(m.params?.name,m.params?.arguments??{});}catch(e){result=failure(e.message??e);}}else result=await rpc(m.method,m.params);write({jsonrpc:'2.0',id:m.id,result});}catch(e){if(Object.hasOwn(m,'id'))write({jsonrpc:'2.0',id:m.id,error:{code:-32603,message:String(e.message??e)}});}}).catch(e=>console.error(e));});
 await new Promise(resolve=>input.once('close',resolve));await chain;child.stdin.end();child.kill();
}
