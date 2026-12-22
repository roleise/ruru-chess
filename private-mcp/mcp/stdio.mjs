/** Local stdio adapter for an explicitly configured isolated Ruru MCP test. */
import fs from 'node:fs';
import readline from 'node:readline';
import {pathToFileURL} from 'node:url';
import {randomUUID} from 'node:crypto';
import {Position} from '../src/core/chess.ts';
import {compactChatResult,compactDescription} from './chat-compact.mjs';
function validateConnection(url, token) {
 if(!url||!/^http:\/\/127\.0\.0\.1:\d+\/mcp$/.test(url))throw new Error('Local Ruru MCP URL is required');
 if(!/^[a-f0-9]{64}$/.test(token))throw new Error('Invalid Ruru session token');
 return {url,token};
}
// Msty's Tool Console can represent JSON values in string fields. Parse only
// values whose advertised schema permits the resulting non-string type. The
// server still validates every argument, including ranges and object contents.
export function decodeConsoleArguments(args, schema) {
 if (!args || typeof args !== 'object' || Array.isArray(args) || !schema?.properties) return args;
 function accepts(rule, value) {
  if (!rule || typeof rule !== 'object') return false;
  if (typeof rule.$ref === 'string' && rule.$ref.startsWith('#/')) {
   const target=rule.$ref.slice(2).split('/').reduce((node,key)=>node?.[key.replaceAll('~1','/').replaceAll('~0','~')],schema);
   return target!==rule && accepts(target,value);
  }
  if (rule.anyOf || rule.oneOf) return (rule.anyOf??rule.oneOf).some(option=>accepts(option,value));
  if (rule.type==='array') return Array.isArray(value);
  if (rule.type==='object') return value!==null && typeof value==='object' && !Array.isArray(value);
  if (rule.type==='boolean') return typeof value==='boolean';
  if (rule.type==='integer') return typeof value==='number' && Number.isInteger(value);
  if (rule.type==='number') return typeof value==='number' && Number.isFinite(value);
  return false;
 }
 return Object.fromEntries(Object.entries(args).map(([name,value])=>{
  if (typeof value !== 'string' || value.length > 1024*1024) return [name,value];
  try {const decoded=JSON.parse(value);return [name,accepts(schema.properties[name],decoded)?decoded:value];}
  catch {return [name,value];}
 }));
}
// A language model should not have to infer square coordinates from a diagram.
// Derive explicit occupied squares from the successful tool's FEN, preserving
// the server's canonical response for regular MCP clients.
export function positionFacts(fen) {
 if(typeof fen!=='string') return undefined;
 const [placement,turn]=fen.trim().split(/\s+/);
 const ranks=placement.split('/');
 if(ranks.length!==8||!['w','b'].includes(turn)) return undefined;
 const names={k:'king',q:'queen',r:'rook',b:'bishop',n:'knight',p:'pawn'};
 const namesDe={k:'König',q:'Dame',r:'Turm',b:'Läufer',n:'Springer',p:'Bauer'};
 const pieces={},piecesDe={};
 for(const [rank,row] of ranks.entries()) {
  let file=0;
  for(const symbol of row) {
   if(/^[1-8]$/.test(symbol)){file+=Number(symbol);continue;}
   const name=names[symbol.toLowerCase()];
   if(!name||file>=8) return undefined;
   const color=symbol===symbol.toUpperCase()?'white':'black';
   const square='abcdefgh'[file]+(8-rank);
   const type=symbol.toLowerCase();
   pieces[square]=`${color} ${name}`;
   piecesDe[square]=`${color==='white'?'weiß':'schwarz'}${type==='q'?'e':'er'} ${namesDe[type]}`;
   file++;
  }
  if(file!==8) return undefined;
 }
 const sideToMove=turn==='w'?'white':'black';
 const facts={fen,sideToMove,pieceSquares:pieces,pieceSquaresDe:piecesDe};
 // The chess core, rather than the language model, determines check and mate.
 // Diagram-only FENs may be syntactically valid but lack a legal chess position.
 let position;
 try {
  position=Position.fromFen(fen);
  if(Object.values(pieces).filter(piece=>piece==='white king').length!==1 ||
     Object.values(pieces).filter(piece=>piece==='black king').length!==1 ||
     position.isAttacked(position.kingSq[position.turn^1],position.turn)) return facts;
 } catch {return facts;}
 const inCheck=position.inCheck();
 const status=position.status();
 const moves=position.legalMoves().map(move=>position.san(move));
 const mateInOneMoves=moves.filter(move=>move.endsWith('#'));
 const checkingMoves=moves.filter(move=>move.endsWith('+'));
 const checkmate=status==='checkmate', stalemate=status==='stalemate';
 const sideDe=turn==='w'?'Weiß':'Schwarz';
 const yesNo=value=>value?'ja':'nein';
 const summaryDe=`${sideDe} am Zug. Schach: ${yesNo(inCheck)}. Schachmatt: ${yesNo(checkmate)}. Patt: ${yesNo(stalemate)}. Mattzüge in einem Zug: ${mateInOneMoves.join(', ')||'keine'}.`;
 const summaryEn=`${sideToMove==='white'?'White':'Black'} to move. In check: ${inCheck?'yes':'no'}. Checkmate: ${checkmate?'yes':'no'}. Stalemate: ${stalemate?'yes':'no'}. Mate in one moves: ${mateInOneMoves.join(', ')||'none'}.`;
 return {...facts,inCheck,checkmate,stalemate,status,mateInOneMoves,checkingMoves,summaryDe,summaryEn};
}
export function addPositionFacts(result) {
 if(result?.isError||!Array.isArray(result?.content)) return result;
 const text=result.content.find(item=>item.type==='text');
 if(!text) return result;
 try {
  const value=JSON.parse(text.text);
  const position=positionFacts(value.fen);
  if(!position)return result;
  return {...result,content:result.content.map(item=>item===text?{...item,text:JSON.stringify({positionFacts:position,...value})}:item)};
 } catch {return result;}
}
// Keep the binary MCP image for clients which support it, and give text-only
// tool consoles an inspectable result derived from the actual PNG bytes.
export function addImageMetadata(result, previewText=false, fen) {
 if (!Array.isArray(result?.content) || result.isError || result.content.some(item=>item.type==='text')) return result;
 const image=result.content.find(item=>item.type==='image' && item.mimeType==='image/png' && typeof item.data==='string');
 if (!image) return result;
 const bytes=Buffer.from(image.data,'base64');
 if (bytes.length<24 || bytes.subarray(0,8).toString('hex')!=='89504e470d0a1a0a' || bytes.toString('ascii',12,16)!=='IHDR') return result;
 const info={type:'image',mimeType:image.mimeType,width:bytes.readUInt32BE(16),height:bytes.readUInt32BE(20),bytes:bytes.length};
 const preview=result._meta?.['ruru/diagram']?.previewUrl;
 if(typeof preview==='string'&&/^http:\/\/127\.0\.0\.1:\d+\/diagram\/[a-f0-9]{48}\.png$/.test(preview)){info.previewUrl=preview;info.markdown=`![Schachdiagramm](${preview})`;}
 if(previewText){const position=positionFacts(fen);if(position)info.positionFacts=position;}
 const metadata={type:'text',text:JSON.stringify(info)};
 // A text-only chat client can render the real PNG through its short-lived
 // local link without ingesting a base64 image as model context.
 return {...result,content:previewText&&info.previewUrl?[metadata]:[metadata,...result.content]};
}
export async function serveStdio(url, tokenFile, resolveConnection, options={}) {
const fixed = resolveConnection ? undefined : validateConnection(url,fs.readFileSync(tokenFile,'utf8').trim());
const connection = resolveConnection ?? (() => fixed);
const lines=readline.createInterface({input:process.stdin,crlfDelay:Infinity});
let queue=Promise.resolve();
const schemas=new Map();
const pendingImports=new Set();
lines.on('line',line=>{queue=queue.then(async()=>{
 let message;try{message=JSON.parse(line);}catch{process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:null,error:{code:-32700,message:'Parse error'}})+'\n');return;}
 try{
  if(message.method==='tools/call'&&options.allowedTools&&!options.allowedTools.has(message.params?.name)){
   if(Object.hasOwn(message,'id'))process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:message.id,result:{isError:true,content:[{type:'text',text:'Tool unavailable in this RuruChess chat group. Select the corresponding assistant or all-tools assistant.'}]}})+'\n');
   return;
  }
  if(message.method==='tools/call' && message.params?.arguments){
   const schema=schemas.get(message.params.name);
   message.params.arguments=decodeConsoleArguments(message.params.arguments,schema);
  }
  const current=await connection();
  const {url,token}=validateConnection(current.url,current.token);
  const request=async payload=>{
   const response=await fetch(url,{method:'POST',headers:{'Content-Type':'application/json','Accept':'application/json, text/event-stream','Authorization':'Bearer '+token},body:JSON.stringify(payload),signal:AbortSignal.timeout(20000)});
   if(!response.ok)throw new Error(`Ruru MCP HTTP ${response.status}`);
   if(!Object.hasOwn(payload,'id'))return;
   const body=await response.text();
   const content=response.headers.get('content-type')?.includes('text/event-stream')?body.split('\n').filter(x=>x.startsWith('data:')).map(x=>x.slice(5).trim()).find(x=>{try{return JSON.parse(x).id===payload.id;}catch{return false;}}):body;
   if(!content)throw new Error('Missing MCP response');
   return JSON.parse(content);
  };
  const name=message.params?.name;
  // In the model-chat adapter, dependent calls can arrive in one batch.
  // Wait on a previous import on that session instead of repeating mutations.
  if(options.previewText&&message.method==='tools/call'&&name!=='list_sessions'&&name!=='get_position'&&name!=='valid_moves'&&name!=='render_diagram_svg'&&pendingImports.size){
   const sid=message.params?.arguments?.sessionId;
   const deadline=Date.now()+15000;
   while(true){
    const reply=await request({jsonrpc:'2.0',id:randomUUID(),method:'tools/call',params:{name:'list_sessions',arguments:{}}});
    const sessions=JSON.parse(reply.result?.content?.[0]?.text??'null');
    if(!Array.isArray(sessions))throw new Error('Cannot determine import status. Call list_sessions before retrying.');
    const active=sessions.find(session=>session.id===(sid??sessions[0]?.id));
    const marker=active&&pendingImports.has(active.id)?active.id:pendingImports.has('')?'':undefined;
    if(marker===undefined)break;
    if(!active){pendingImports.delete(marker);break;}
    if(active.busy!=='import'){
     pendingImports.delete(marker);
     if(active.lastImport?.status==='error')throw new Error(`Previous import failed: ${active.lastImport.error??'unknown error'}`);
     break;
    }
    if(Date.now()>=deadline)throw new Error('Import still running. Wait for list_sessions.lastImport.status=complete before repeating this tool.');
    await new Promise(resolve=>setTimeout(resolve,150));
   }
  }
  const parsed=await request(message);
  if(!parsed)return;
  if(options.previewText&&message.method==='tools/call'&&name==='import_file'&&!parsed.result?.isError){
   try{if(JSON.parse(parsed.result?.content?.[0]?.text).status==='started')pendingImports.add(message.params.arguments?.sessionId??'');}catch{}
  }
  if(message.method==='tools/list' && Array.isArray(parsed.result?.tools)) {
   if(options.allowedTools)parsed.result.tools=parsed.result.tools.filter(tool=>options.allowedTools.has(tool.name));
   for(const tool of parsed.result.tools) {
   schemas.set(tool.name,tool.inputSchema);
   if(options.previewText&&tool.name==='import_file')tool.description=(tool.description??'')+' Import starts asynchronously; list_sessions reports busy and lastImport. Wait for lastImport.status=complete before dependent operations.';
   if(options.compact)tool.description=(tool.description??'')+compactDescription(tool.name);
   if(options.previewText&&!options.compact&&['get_position','render_diagram_svg'].includes(tool.name)) tool.description=(tool.description??'')+' For exact piece locations quote positionFacts.pieceSquaresDe verbatim in German or positionFacts.pieceSquares in English. For check, checkmate, stalemate and mate-in-one questions quote positionFacts.summaryDe (German) or summaryEn (English) verbatim. Use only positionFacts.mateInOneMoves for mate moves; checkingMoves are non-mating checks. If those fields are absent, do not claim a chess status.';
   }
  }
  if(message.method==='tools/call' && message.params?.name==='render_diagram_svg' && parsed.result) parsed.result=addImageMetadata(parsed.result,Boolean(options.previewText),message.params.arguments?.fen);
  if(options.previewText&&message.method==='tools/call'&&message.params?.name==='get_position'&&parsed.result) parsed.result=addPositionFacts(parsed.result);
  if(options.compact&&message.method==='tools/call'&&parsed.result)parsed.result=compactChatResult(name,parsed.result);
  process.stdout.write(JSON.stringify(parsed)+'\n');
 }catch(e){if(Object.hasOwn(message,'id'))process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:message.id,error:{code:-32603,message:String(e.message??e)}})+'\n');}
}).catch(e=>console.error('Adapter error:',e.message));});

await new Promise(resolve => lines.once('close', resolve));
await queue;
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
 await serveStdio(process.env.RURU_MCP_URL, process.env.RURU_MCP_TOKEN_FILE);
}
