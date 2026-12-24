/** Test-only, read-only game search. Unsupported saved/complex filters are rejected. */
import type {GameDatabase,GameRow} from '../src/server/db/store.ts';
import {decodeGame} from '../src/core/codec.ts';
import {Position,START_FEN,moveFrom,moveTo,movePromo,squareName} from '../src/core/chess.ts';
import {formatPgnDate,RESULT_TEXT,searchKey} from '../src/server/text.ts';
import {compileFilter,validateSort,type FilterSort} from './filterset.ts';
export type SearchArgs={player?:string;color?:'white'|'black'|'any';opponent?:string;event?:string;site?:string;dateFrom?:string;dateTo?:string;eco?:string;result?:string;minElo?:number;maxElo?:number;playerMinElo?:number;playerMaxElo?:number;opponentMinElo?:number;opponentMaxElo?:number;fen?:string;moves?:string[];sort?:'date'|'elo'|'moves';sortDirection?:'asc'|'desc';limit?:number;filterSet?:unknown;savedFilter?:string};
export function gameRows(db:GameDatabase,id:string,ids:number[]){return db.rows(ids).map(r=>({uri:`db://${id}/${r.id}`,white:r.white||'?',black:r.black||'?',result:RESULT_TEXT[r.result]??'*',date:r.date?formatPgnDate(r.date):null,event:r.event==='?'?'':r.event||'',site:r.site==='?'?null:r.site||null,round:r.round||null,whiteElo:r.welo||null,blackElo:r.belo||null,eco:r.eco||null,plies:r.plies}));}
function dateBound(value:string|undefined,upper:boolean):number|undefined {if(value===undefined)return;const m=/^(\d{4})(?:-(\d{2})-(\d{2}))?$/.exec(value);if(!m)throw new Error('Dates are YYYY or YYYY-MM-DD.');const y=Number(m[1]),mo=m[2]?Number(m[2]):upper?12:0,d=m[3]?Number(m[3]):upper?31:0;if(m[2]&&(mo<1||mo>12||d<1||d>31))throw new Error('Invalid date');return y*10000+mo*100+d;}
export function searchGames(db:GameDatabase,args:SearchArgs){
 let filterPredicate:ReturnType<typeof compileFilter>|undefined;let originalFilter:unknown;let filterNeedsGame=false;let sort:FilterSort[]=[];
 if(args.savedFilter!==undefined)throw new Error('Saved filters require a configured test filter');
 if(args.filterSet!==undefined){
  if(Object.entries(args).some(([k,v])=>v!==undefined&&!['sessionId','filterSet','limit'].includes(k)))throw new Error('filterSet cannot be combined with search fields');
  originalFilter=args.filterSet;filterPredicate=compileFilter(originalFilter);const metadata=(originalFilter as {metadata?:{sort?:unknown}}).metadata;if(metadata?.sort!==undefined)sort=validateSort(metadata.sort);filterNeedsGame=Array.isArray((originalFilter as {blocks?:unknown})?.blocks)&&Boolean((originalFilter as {blocks:unknown[]}).blocks.length);args={...args,filterSet:undefined};
 }
 const player=args.player??'',opponent=args.opponent??'';
 if(args.sort)sort=[{field:args.sort==='elo'?'white_elo':args.sort==='moves'?'move_count':'date',direction:args.sortDirection??'desc'}];
 if((args.playerMinElo!==undefined||args.playerMaxElo!==undefined||args.opponentMinElo!==undefined||args.opponentMaxElo!==undefined)&&!player)throw new Error('Player rating filters require player');
 if((args.result==='win'||args.result==='loss'||args.result==='draw')&&(!player||!args.color||args.color==='any'))throw new Error('Relative result requires player and color');
 const lower=dateBound(args.dateFrom,false),upper=dateBound(args.dateTo,true);if(lower!==undefined&&upper!==undefined&&lower>upper)throw new Error('Invalid date range');
 const ecoParts=(args.eco??'').toUpperCase().split(',').map(x=>x.trim()).filter(Boolean);
 for(const x of ecoParts)if(!/^[A-E]\d{0,2}(?:-[A-E]\d{2})?$/.test(x))throw new Error('Invalid ECO filter');
 const posKey=(f:string)=>Position.fromFen(f).fen().split(' ').slice(0,4).join(' ');
 const blocks:unknown[]=[];
 let wantedFen:string|undefined;if(args.fen){
  const pos=Position.fromFen(args.fen);wantedFen=posKey(args.fen);
  const [position,sideToMove,,ep]=wantedFen.split(' '),rights=['none','king','queen','both'];
  blocks.push({type:'board',mode:'exact',position,pieces:['wp','wn','wb','wr','wq','wk','bp','bn','bb','br','bq','bk'],sideToMove,castling:{white:rights[pos.castling&3],black:rights[(pos.castling>>2)&3]},epFile:ep==='-'?'none':ep[0]});
 }
 let openingPredicate:ReturnType<typeof compileFilter>|undefined;
 if(args.moves?.length){
  const position=Position.fromFen(START_FEN);
  const moves=args.moves.map((san,i)=>{
   const move=position.parseSan(san);if(!move||!position.legalMoves().includes(move))throw new Error('Invalid opening move: '+san);
   const promo=movePromo(move),step={type:'move',from:squareName(moveFrom(move)),to:squareName(moveTo(move)),...(i===0?{moveNumber:{min:1,max:1}}:{}),...(promo?{promotion:[' pnbrqk'[promo]]}:{})};
   position.makeMove(move);return step;
  });
  const block={type:'consecutive',moves};blocks.push(block);openingPredicate=compileFilter({name:'',blocks:[block]});
 }
 
 const matches=(r:GameRow)=>{
  let decoded:ReturnType<typeof decodeGame>|undefined;
  if(filterNeedsGame){const stored=db.getGame(r.id);if(!stored)return false;decoded=decodeGame(stored.tokens,stored.comments,stored.fen??START_FEN);}
  if(filterPredicate&&!filterPredicate(r,decoded))return false;
  const w=r.white,b=r.black;let playerSide:'white'|'black'|undefined;
  if(player){if(args.color==='white'){if(w!==player)return false;playerSide='white';}else if(args.color==='black'){if(b!==player)return false;playerSide='black';}else{if(w!==player&&b!==player)return false;playerSide=w===player?'white':'black';}}
  if(opponent){if(!playerSide){if(w!==opponent&&b!==opponent)return false;}else if((playerSide==='white'?b:w)!==opponent)return false;}
  if(args.event&&!searchKey(r.event).includes(searchKey(args.event)))return false;if(args.site&&!searchKey(r.site).includes(searchKey(args.site)))return false;
  if(lower!==undefined&&r.date<lower)return false;if(upper!==undefined&&r.date>upper)return false;
  if(ecoParts.length&&!ecoParts.some(x=>x.includes('-')?(r.eco>=x.split('-')[0]&&r.eco<=x.split('-')[1]):r.eco.startsWith(x)))return false;
  let result=args.result;if(result==='draw')result='1/2-1/2';if(result==='win')result=playerSide==='white'?'1-0':'0-1';if(result==='loss')result=playerSide==='white'?'0-1':'1-0';if(result&&RESULT_TEXT[r.result]!==result)return false;
  const wr=playerSide==='white'?{min:args.playerMinElo??args.minElo,max:args.playerMaxElo??args.maxElo}:playerSide==='black'?{min:args.opponentMinElo??args.minElo,max:args.opponentMaxElo??args.maxElo}:{min:args.minElo,max:args.maxElo};
  const br=playerSide==='black'?{min:args.playerMinElo??args.minElo,max:args.playerMaxElo??args.maxElo}:playerSide==='white'?{min:args.opponentMinElo??args.minElo,max:args.opponentMaxElo??args.maxElo}:{min:args.minElo,max:args.maxElo};
  if((wr.min!==undefined&&r.welo<wr.min)||(wr.max!==undefined&&(r.welo===0||r.welo>wr.max))||(br.min!==undefined&&r.belo<br.min)||(br.max!==undefined&&(r.belo===0||r.belo>br.max)))return false;
  if(wantedFen||args.moves?.length){if(!decoded){const g=db.getGame(r.id);if(!g)return false;decoded=decodeGame(g.tokens,g.comments,g.fen??START_FEN);}if(openingPredicate&&!openingPredicate(r,decoded))return false;if(wantedFen&&!decoded.allNodes().some(n=>posKey(n.fen)===wantedFen))return false;}
  return true;
 };
 // Read fixed-size pages in a worker. Do not retain every row object for large databases.
 const matchedIds:number[]=[];const sortKeys=new Map<number,number[]>();let chunk:number[]=[];
 const collect=()=>{for(const r of db.rows(chunk)){if(!matches(r))continue;matchedIds.push(r.id);if(sort.length)sortKeys.set(r.id,sort.map(x=>x.field==='date'?r.date:x.field==='white_elo'?r.welo:r.plies));}chunk=[];};
 // Use the existing player indexes to narrow the scan. The full predicate
 // remains authoritative for color, opponent, other filters and ordering.
 const playerIds='SELECT id FROM players WHERE name = ? COLLATE BINARY';
 const playerFilter=player ? (args.color==='white' ? 'white IN ('+playerIds+')'
  : args.color==='black' ? 'black IN ('+playerIds+')'
  : '(white IN ('+playerIds+') OR black IN ('+playerIds+'))') : '';
 const bindings=player ? (args.color==='white'||args.color==='black' ? [player] : [player,player]) : [];
 const sql='SELECT id FROM games WHERE (flags & 256)=0'+(playerFilter?' AND '+playerFilter:'')+' ORDER BY id';
 for(const row of db.db.prepare(sql).iterate(...bindings) as Iterable<{id:number}>){chunk.push(row.id);if(chunk.length===500)collect();}if(chunk.length)collect();
 if(sort.length)matchedIds.sort((a,b)=>{for(let i=0;i<sort.length;i++){const x=sortKeys.get(a)![i],y=sortKeys.get(b)![i];if(x===y)continue;if(sort[i].field!=='move_count'&&(!x||!y))return x? -1:1;return (sort[i].direction==='asc'?1:-1)*(x-y);}return a-b;});
 const metadata:Record<string,unknown>={};
 let exportable=Object.entries(args).every(([k,v])=>v===undefined||['sessionId','player','color','opponent','event','site','dateFrom','dateTo','minElo','maxElo','playerMinElo','playerMaxElo','opponentMinElo','opponentMaxElo','result','eco','sort','sortDirection','fen','moves','limit'].includes(k));
 if(args.player){const who=args.color==='white'?'white':args.color==='black'?'black':'player';metadata[who]={operation:'alias',value:args.player};}
 if(args.opponent){if(!args.player)exportable=false;else {const who=args.color==='white'?'black':args.color==='black'?'white':'opponent';metadata[who]={operation:'alias',value:args.opponent};}}
 if(args.result){const result=args.result==='win'?(args.color==='white'?'1-0':'0-1'):args.result==='loss'?(args.color==='white'?'0-1':'1-0'):args.result==='draw'?'1/2-1/2':args.result;metadata.result=RESULT_TEXT.indexOf(result);}
 if(ecoParts.length){if(ecoParts.some(x=>x.includes('-')))exportable=false;else metadata.eco={operation:'startsWithAny',value:null,values:ecoParts};}
 if(sort.length)metadata.sort=sort;
 if(args.event)metadata.event={operation:'contains',value:args.event};if(args.site)metadata.site={operation:'contains',value:args.site};
 if(lower!==undefined||upper!==undefined)metadata.date={...(lower!==undefined?{min:lower}:{}),...(upper!==undefined?{max:upper}:{})};
 const range=(min:number|undefined,max:number|undefined)=>min===undefined&&max===undefined?undefined:{...(min!==undefined?{min}:{}),...(max!==undefined?{max}:{})};
 if(args.player&&(!args.color||args.color==='any')){
  const p=range(args.playerMinElo??args.minElo,args.playerMaxElo??args.maxElo),o=range(args.opponentMinElo??args.minElo,args.opponentMaxElo??args.maxElo);if(p)metadata.playerElo=p;if(o)metadata.opponentElo=o;
 }else{
  const w=range(args.color==='white'?args.playerMinElo??args.minElo:args.color==='black'?args.opponentMinElo??args.minElo:args.minElo,args.color==='white'?args.playerMaxElo??args.maxElo:args.color==='black'?args.opponentMaxElo??args.maxElo:args.maxElo);
  const b=range(args.color==='black'?args.playerMinElo??args.minElo:args.color==='white'?args.opponentMinElo??args.minElo:args.minElo,args.color==='black'?args.playerMaxElo??args.maxElo:args.color==='white'?args.opponentMaxElo??args.maxElo:args.maxElo);if(w)metadata.whiteElo=w;if(b)metadata.blackElo=b;
 }
 const filterSet=originalFilter??{name:'',blocks,metadata};return {ids:matchedIds,filterSet,exportable:originalFilter!==undefined||exportable,requestedPlayer:args.player};
}
