/** Read a bounded mainline segment without moving the visible board. */
import {parseGame} from '../src/core/pgn.ts';
import {Position,moveFrom,moveTo,squareName} from '../src/core/chess.ts';
import {spawn} from 'node:child_process';
import readline from 'node:readline';
import fs from 'node:fs';

export const segmentTool={name:'get_game_segment',description:'Liest Vollzugbereich (z.B. 33.–36. = beide Seiten, acht Halbzüge), Kommentare, Start-FEN, FEN nach jedem Halbzug und exakte pathKeys. analysis=true ergänzt kurze lokale Stockfish-Bewertungen. Enthält gespeichertes Partieergebnis und aktuelle Zugseite; Brettcursor ist unabhängig von der gespeicherten Partie. Keine Brettänderung.',inputSchema:{type:'object',properties:{fromMove:{type:'integer',minimum:1},toMove:{type:'integer',minimum:1},sessionId:{type:'string',description:'Für das fokussierte Fenster weglassen; default ist ebenfalls fokussiert im Chat-Adapter.'},analysis:{type:'boolean'}},required:['fromMove','toMove'],additionalProperties:false}};

function normalizedSan(s){return String(s??'').replaceAll('0','O').replace(/[+#?!]+$/,'');}
function material(fen){const weights={p:1,n:3,b:3,r:5,q:9,k:0};let score=0;for(const c of fen.split(' ')[0])if(weights[c.toLowerCase()]!==undefined)score+=(c===c.toUpperCase()?1:-1)*weights[c.toLowerCase()];return score;}

export function segmentFromPosition(position,args){
 const {fromMove,toMove,sessionId,analysis}=args??{};
 if(Object.keys(args??{}).some(k=>!['fromMove','toMove','sessionId','analysis'].includes(k))||!Number.isInteger(fromMove)||!Number.isInteger(toMove)||fromMove<1||toMove<fromMove||toMove-fromMove>=8||sessionId!==undefined&&typeof sessionId!=='string'||analysis!==undefined&&typeof analysis!=='boolean')throw Error('Vollzüge fromMove/toMove als Ganzzahlen angeben; maximal acht Vollzüge pro Abfrage.');
 if(typeof position?.pgn!=='string'||!Array.isArray(position.moves))throw Error('Vollständige PGN und native Hauptlinienzugpfade sind erforderlich.');
 const {game,error}=parseGame(position.pgn);if(error)throw Error('PGN konnte nicht vollständig gelesen werden: '+error);
 const nodes=game.mainline(),paths=new Map(position.moves.map(m=>[m.ply,m]));
 if(nodes.length!==position.mainlineLength||paths.size!==nodes.length)throw Error('PGN und vollständige Hauptlinienzugpfade stimmen nicht überein.');
 const selected=nodes.filter(n=>n.moveNumber(game.startFullmove,game.startTurn)>=fromMove&&n.moveNumber(game.startFullmove,game.startTurn)<=toMove);
 if(!selected.length)throw Error('Der gewünschte Vollzugbereich existiert in dieser Partie nicht.');
 const moves=selected.map(n=>{
  const native=paths.get(n.ply);if(!native||typeof native.pathKey!=='string'||normalizedSan(native.san)!==normalizedSan(n.san))throw Error('Abweichender nativer Zugpfad bei Halbzug '+n.ply+'; keine Pfade geraten.');
  const before=n.parent.fen,after=n.fen;const out={move:n.moveNumber(game.startFullmove,game.startTurn),side:n.whiteMoved(game.startTurn)?'Weiß':'Schwarz',ply:n.ply,pathKey:native.pathKey,san:native.san,sanDe:native.san.replace(/^[QRBN]|(?<==)[QRBN]/g,c=>({Q:'D',R:'T',B:'L',N:'S'})[c]),from:squareName(moveFrom(n.move)),to:squareName(moveTo(n.move)),fenAfter:after};
  if(n.comment)out.comment=n.comment;if(n.preComment)out.preComment=n.preComment;if(n.nags.length)out.nags=n.nags;if(n.evalText)out.pgnEvaluation=n.evalText;
  const delta=material(after)-material(before);if(delta)out.materialDeltaWhite=delta;return out;
 });
 const boardSideToMove=position.turn==='w'?'Weiß':position.turn==='b'?'Schwarz':null;const boardCursorHalfmove=Number.isInteger(position.ply)?position.ply:null;return {summaryDe:`Gespeicherte Partie: ${nodes.length} Halbzüge. Der angeforderte Abschnitt ${fromMove}–${toMove} enthält ${moves.length} gespeicherte Halbzüge. Ergebnis ${game.headers.Result}. Der Brettcursor ${boardCursorHalfmove??'unbekannt'} zeigt nur die aktuelle Anzeige, unabhängig von der gespeicherten Partie. Aktuelle Zugseite: ${boardSideToMove??'unbekannt'}. Die vorhandenen Züge sind zu kommentieren.`,white:game.headers.White,black:game.headers.Black,result:game.headers.Result,boardCursorHalfmove,boardSideToMove,requestedFullMoves:[fromMove,toMove],availableFullMoves:[nodes[0]?.moveNumber(game.startFullmove,game.startTurn),nodes.at(-1)?.moveNumber(game.startFullmove,game.startTurn)],mainlineHalfmoves:nodes.length,startFen:selected[0].parent.fen,moves};
}

function enginePath(){const candidates=['/opt/homebrew/bin/stockfish','/usr/local/bin/stockfish',...(process.env.PATH??'').split(':').filter(Boolean).map(p=>p+'/stockfish')];return candidates.find(p=>{try{fs.accessSync(p,fs.constants.X_OK);return fs.statSync(p).isFile();}catch{return false;}});}
async function evaluateFens(fens){
 const path=enginePath();if(!path)throw Error('Kein lokales Stockfish für kurze Analyse verfügbar.');
 const child=spawn(path,[],{stdio:['pipe','pipe','ignore']});const lines=readline.createInterface({input:child.stdout});const buffer=[];let wake,failed;
 lines.on('line',line=>{buffer.push(line);wake?.();});child.on('error',e=>{failed=e;wake?.();});child.on('exit',()=>{failed??=Error('Stockfish beendet');wake?.();});child.stdin.on('error',e=>{failed=e;wake?.();});
 const send=line=>child.stdin.write(line+'\n');
 async function until(predicate,timeout=3500){const deadline=Date.now()+timeout;for(;;){while(buffer.length){const line=buffer.shift();if(predicate(line))return line;}if(failed)throw failed;const remaining=deadline-Date.now();if(remaining<=0)throw Error('Stockfish-Zeitlimit');await new Promise(resolve=>{const timer=setTimeout(()=>{wake=undefined;resolve();},remaining);wake=()=>{clearTimeout(timer);wake=undefined;resolve();};});}}
 try{
  send('uci');await until(l=>l==='uciok');send('setoption name Threads value 1');send('setoption name Hash value 16');send('setoption name MultiPV value 1');send('isready');await until(l=>l==='readyok');
  const result=[];
  for(const fen of fens){let score,depth,pv;send('position fen '+fen);send('go movetime 120');
   const best=await until(line=>{const m=/\bscore (cp|mate) (-?\d+)/.exec(line);if(m&&!/\b(?:lowerbound|upperbound)\b/.test(line)){score={type:m[1],value:Number(m[2])*(fen.split(' ')[1]==='w'?1:-1)};depth=Number(/\bdepth (\d+)/.exec(line)?.[1]??0);pv=/\bpv (\S+)/.exec(line)?.[1];}return line.startsWith('bestmove ');});
   const uci=best.split(/\s+/)[1];let bestSan;try{const pos=Position.fromFen(fen),move=pos.parseUci(uci==='(none)'?pv??'':uci);if(move&&pos.legalMoves().includes(move))bestSan=pos.san(move);}catch{}
   result.push({scoreWhite:score??null,depth:depth??null,bestSan:bestSan??null});
  }return result;
 }finally{try{send('quit');child.stdin.end();}catch{}lines.close();child.kill();}
}
export async function getGameSegment(position,args){
 const segment=segmentFromPosition(position,args);
 let scores;
 if(args.analysis){try{scores=await evaluateFens([segment.startFen,...segment.moves.map(m=>m.fenAfter)]);segment.engine={name:'Stockfish',movetimeMs:120,threads:1,hashMiB:16,scorePerspective:'Weiß, Bauerneinheiten, kurze Schätzung'};}catch(e){segment.engineError=String(e.message??e);}}
 const num=score=>score?.type==='cp'?(score.value>=0?'+':'')+(score.value/100).toFixed(2).replace('.',','):score?.type==='mate'?'Mattwert '+score.value:'unbekannt';
 for(const [i,m] of segment.moves.entries()){
  const piece={K:'König',Q:'Dame',R:'Turm',B:'Läufer',N:'Springer'}[m.san[0]]??'Bauer';
  let fact=/^[O0]-[O0]/.test(m.san)?'Rochade.':`${piece} ${m.from}–${m.to}${m.san.includes('x')?', schlägt eine Figur oder einen Bauern':''}${m.san.endsWith('#')?', matt':m.san.endsWith('+')?', gibt Schach':''}.`;
  if(scores){const a=scores[i].scoreWhite,b=scores[i+1].scoreWhite;fact+=` Kurze Weißbewertung ${num(a)} → ${num(b)}${a?.type==='cp'&&b?.type==='cp'?' Bauerneinheiten':''}.`;if(a?.type==='cp'&&b?.type==='cp'){const delta=(b.value-a.value)*(m.side==='Weiß'?1:-1);fact+=Math.abs(delta)<35?' Geringe Änderung; kein klarer Fehler aus dieser Kurzsuche ableitbar.':delta<0?' Bewertung verschlechtert sich für die ziehende Seite.':' Bewertung verbessert sich für die ziehende Seite.';}const best=scores[i].bestSan;if(best&&normalizedSan(best)!==normalizedSan(m.san))fact+=` Kurze Engine-Alternative: ${best.replace(/^[QRBN]|(?<==)[QRBN]/g,c=>({Q:'D',R:'T',B:'L',N:'S'})[c])}.`;}
  m.commentDe=`${m.move}${m.side==='Weiß'?'.':'...'} ${m.sanDe}: ${fact}`;
 }
 return segment;
}
