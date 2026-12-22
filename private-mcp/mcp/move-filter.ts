/** Explicitly supported single-move subset; reject unimplemented tactical predicates. */
import {F_CAPTURE,F_CASTLE,F_EP,F_NULL,PAWN,moveFrom,moveTo,movePromo,pieceType,pieceColor,PIECE_LETTERS} from '../src/core/chess.ts';
import type {Game, GameNode} from '../src/core/game.ts';
import type {Position} from '../src/core/chess.ts';
import {seeOn} from '../src/core/coach.ts';
import {capturedSquare,compileSquareReference,compileSquareMatcher,compileMoveContext,type MatchedStep,type TacticFacts,type ReferenceScope} from './move-context.ts';
/** Pseudo-attacks, including attacks by pinned pieces, as required for king checks. */
function attacksSquare(p:Position,from:number,to:number):boolean {
 const piece=p.board[from],type=pieceType(piece),df=(to&7)-(from&7),dr=(to>>4)-(from>>4);
 if(type===1)return dr===(pieceColor(piece)===0?1:-1)&&Math.abs(df)===1;
 if(type===2)return (Math.abs(df)===1&&Math.abs(dr)===2)||(Math.abs(df)===2&&Math.abs(dr)===1);
 if(type===6)return Math.max(Math.abs(df),Math.abs(dr))===1;
 const diagonal=Math.abs(df)===Math.abs(dr)&&df!==0,straight=(df===0)!==(dr===0);
 if(!((type===3&&diagonal)||(type===4&&straight)||(type===5&&(diagonal||straight))))return false;
 const step=Math.sign(df)+16*Math.sign(dr);for(let sq=from+step;sq!==to;sq+=step)if(p.board[sq])return false;return true;
}
function checkKind(p:Position,move:number,kind:string):boolean {
 const king=p.kingSq[p.turn],attackers:number[]=[];
 for(let sq=0;sq<128;sq++){if(sq&0x88){sq+=7;continue;}const piece=p.board[sq];if(piece&&pieceColor(piece)!==p.turn&&attacksSquare(p,sq,king))attackers.push(sq);}
 if(kind==='double')return attackers.length>=2;
 const destination=moveTo(move),rook=move&F_CASTLE?(destination&0x70)|((destination&7)===6?5:3):-1;
 const moved=(sq:number)=>sq===destination||sq===rook;
 return kind==='direct'?attackers.some(moved):attackers.some(sq=>!moved(sq));
}
function lineTactics(p:Position,from:number,kind:'pin'|'skewer',front?:string[],rear?:string[]):Array<{front:number;back:number}> {
 const matches:Array<{front:number;back:number}>=[];
 const attacker=p.board[from],type=pieceType(attacker),directions=type===3?[15,17,-15,-17]:type===4?[1,-1,16,-16]:type===5?[1,-1,16,-16,15,17,-15,-17]:[];
 const value=[0,1,3,3,5,9,1000];
 for(const d of directions){let sq=from+d;while(!(sq&0x88)&&!p.board[sq])sq+=d;if(sq&0x88)continue;const frontSquare=sq,a=p.board[sq];sq+=d;while(!(sq&0x88)&&!p.board[sq])sq+=d;if(sq&0x88)continue;const b=p.board[sq];
  if(pieceColor(a)===pieceColor(attacker)||pieceColor(b)!==pieceColor(a))continue;
  const first=pieceType(a),second=pieceType(b);if(front&&!front.includes(PIECE_LETTERS[first].toLowerCase()))continue;if(rear&&!rear.includes(PIECE_LETTERS[second].toLowerCase()))continue;
  if(kind==='pin'?value[first]<value[second]:value[first]>value[second])matches.push({front:frontSquare,back:sq});
 }return matches;
}
export function compileMovePredicate(input:unknown, scope:ReferenceScope = {}):(node:GameNode,steps?:readonly MatchedStep[],facts?:TacticFacts)=>boolean {
 if(!input||typeof input!=='object'||Array.isArray(input))throw new Error('Invalid move block');
 const b=input as Record<string,unknown>;
 if(b.type!=='move'||Object.keys(b).some(k=>!['type','from','to','pieces','capture','promotion','check','gameEnd','fork','pin','skewer','moveNumber','sideToMove','squareTests','counts','compare','materialSince'].includes(k)))throw new Error('Unsupported move block option');
 const pieces=(v:unknown):string[]|undefined=>{if(v===undefined)return;if(!Array.isArray(v)||!v.length||v.some(x=>typeof x!=='string'||!['p','n','b','r','q','k'].includes(x)))throw new Error('Invalid piece filter');return v;};
 const context=compileMoveContext(b,scope);
 const from=compileSquareMatcher(b.from,scope),to=compileSquareMatcher(b.to,scope),types=pieces(b.pieces);
 if(b.capture!==undefined&&(!b.capture||typeof b.capture!=='object'||Array.isArray(b.capture)||Object.keys(b.capture).some(k=>!['match','pieces','ref','material'].includes(k))||!['yes','no'].includes((b.capture as {match:string}).match)))throw new Error('Unsupported capture filter');
 const capture=(b.capture as {match:string}|undefined)?.match;
 const capturedTypes=pieces((b.capture as {pieces?:unknown}|undefined)?.pieces);
 const material=(b.capture as {material?:unknown}|undefined)?.material;
 const rangeMaterial=material&&typeof material==='object'&&!Array.isArray(material)?material as {min?:number;max?:number}:undefined;
 if(material!==undefined&&(capture!=='yes'||(!['wins','loses','even'].includes(String(material))&&
   (!rangeMaterial||Object.entries(rangeMaterial).some(([key,value])=>!['min','max'].includes(key)||!Number.isFinite(value))||
    (rangeMaterial.min!==undefined&&rangeMaterial.max!==undefined&&rangeMaterial.min>rangeMaterial.max)))))throw new Error('Invalid capture material filter');
 const captureRef=(b.capture as {ref?:unknown}|undefined)?.ref;
 const capturedMatcher=captureRef===undefined?undefined:compileSquareReference(captureRef,scope);
 if(capturedMatcher&&capture!=='yes')throw new Error('Capture reference requires capture match yes');
 if(capturedTypes&&capture!=='yes')throw new Error('Captured pieces require capture match yes');
 const promo=Array.isArray(b.promotion)?pieces(b.promotion):b.promotion;
 if(promo!==undefined&&typeof promo!=='boolean'&&!Array.isArray(promo))throw new Error('Invalid promotion filter');
 if(b.check!==undefined&&typeof b.check!=='boolean'&&!['direct','discovered','double'].includes(String(b.check)))throw new Error('Unsupported check filter');
 const endNegated=!!b.gameEnd&&typeof b.gameEnd==='object'&&Object.keys(b.gameEnd).length===1&&Object.hasOwn(b.gameEnd,'not');
 const endKind=endNegated?(b.gameEnd as {not:unknown}).not:b.gameEnd;
 if(endKind!==undefined&&!['checkmate','stalemate','lastMove'].includes(String(endKind)))throw new Error('Unsupported game-end filter');
 const fork=b.fork as {mode?:unknown;minTargets?:unknown;targets?:unknown}|undefined;
 if(fork!==undefined&&(!fork||typeof fork!=='object'||Array.isArray(fork)||Object.keys(fork).some(k=>!['mode','minTargets','targets'].includes(k))||!['creates','has'].includes(String(fork.mode))||(fork.minTargets!==undefined&&(!Number.isSafeInteger(fork.minTargets)||(fork.minTargets as number)<2||(fork.minTargets as number)>16))))throw new Error('Invalid fork filter');
 const forkTargets=pieces(fork?.targets),forkMinimum=(fork?.minTargets??2) as number;
 const lines=(['pin','skewer'] as const).map(kind=>{const x=b[kind] as {mode?:unknown;front?:unknown;rear?:unknown;side?:unknown}|undefined;if(x===undefined)return null;
  if(!x||typeof x!=='object'||Array.isArray(x)||Object.keys(x).some(k=>!['mode','front','rear',...(kind==='pin'?['side']:[])].includes(k))||!['creates','has'].includes(String(x.mode))||(x.side!==undefined&&!['opponent','mover'].includes(String(x.side))))throw new Error('Unsupported line tactic');
  return {kind,mode:x.mode,front:pieces(x.front),rear:pieces(x.rear),side:x.side};}).filter(x=>x!==null);
 if(b.sideToMove!==undefined&&b.sideToMove!=='w'&&b.sideToMove!=='b')throw new Error('Invalid side');
 const range=b.moveNumber as {min?:number;max?:number}|undefined;
 if(range!==undefined&&(!range||typeof range!=='object'||Array.isArray(range)||Object.entries(range).some(([k,v])=>!['min','max'].includes(k)||!Number.isSafeInteger(v)||(v as number)<1)||(range.min!==undefined&&range.max!==undefined&&range.min>range.max)))throw new Error('Invalid move number');
 return (n,steps=[],facts={})=>{
  if(!n.parent||n.move&F_NULL)return false;
  const [board,turn,,, ,number]=n.parent.fen.split(' ');void board;
  if(b.sideToMove!==undefined&&turn!==b.sideToMove)return false;
  if((range?.min!==undefined&&Number(number)<range.min)||(range?.max!==undefined&&Number(number)>range.max))return false;
  if(fork){
   const targets=(p:Position,fromSq:number)=>{
    const attacker=p.board[fromSq],found:number[]=[];
    if(!attacker)return found;
    for(let sq=0;sq<128;sq++){
     if(sq&0x88){sq+=7;continue;}
     const target=p.board[sq],type=pieceType(target);
     if(target&&pieceColor(target)!==pieceColor(attacker)&&(fork.mode!=='creates'||type!==6)&&
       (!forkTargets||forkTargets.includes(PIECE_LETTERS[type].toLowerCase()))&&attacksSquare(p,fromSq,sq))found.push(sq);
    }
    return found;
   };
   const after=targets(n.position(),moveTo(n.move));
   if(after.length<forkMinimum)return false;
   if(fork.mode==='creates'&&targets(n.parent.position(),moveFrom(n.move)).length>=forkMinimum)return false;
   facts.forkTargets=after;
   if(fork.mode==='creates'){facts.fork_attacker=[moveTo(n.move)];facts.fork_targets=after;}
   else facts.forked_targets=after;
  }
  for(const x of lines){
   const position=n.position();
   let after:Array<{front:number;back:number}>;
   if(x.mode==='creates'){
    after=lineTactics(position,moveTo(n.move),x.kind,x.front,x.rear);
    if(lineTactics(n.parent.position(),moveFrom(n.move),x.kind,x.front,x.rear).length)return false;
   } else {
    after=[];
    const mover=n.parent.position().turn;
    for(let square=0;square<128;square++){
     if(square&0x88){square+=7;continue;}
     const attacker=position.board[square];
     if(!attacker)continue;
     // In has-mode, ChessRoller considers all lines on the resulting board.
     // A pin's side refers to the pinned piece, not the attacking slider.
     if(x.kind==='pin'&&x.side&&(pieceColor(attacker)===mover)!==(x.side==='opponent'))continue;
     after.push(...lineTactics(position,square,x.kind,x.front,x.rear));
    }
   }
   if(!after.length)return false;
   const fronts=[...new Set(after.map(t=>t.front))],backs=[...new Set(after.map(t=>t.back))];
   if(x.kind==='pin'){
    if(x.mode==='creates'){facts.pinTarget=fronts;facts.pin_attacker=[moveTo(n.move)];facts.pin_target=fronts;}
    else facts.pinned_mask=fronts;
   } else {
    facts.skewerFront=fronts;facts.skewerBack=backs;
    if(x.mode==='creates'){facts.skewer_attacker=[moveTo(n.move)];facts.skewer_front=fronts;facts.skewer_back=backs;}
    else {facts.skewered_front=fronts;facts.skewered_back=backs;}
   }
  }
  if(from&&!from(moveFrom(n.move),n,steps,facts))return false;
  if(to&&!to(moveTo(n.move),n,steps,facts))return false;
  if(types&&!types.includes(PIECE_LETTERS[pieceType(n.parent.position().board[moveFrom(n.move)])].toLowerCase()))return false;
  if(capture&&Boolean(n.move&F_CAPTURE)!==(capture==='yes'))return false;
  if(capturedMatcher&&!capturedMatcher(capturedSquare(n),n,steps,facts))return false;
  if(capturedTypes){const captured=n.move&F_EP?PAWN:pieceType(n.parent.position().board[moveTo(n.move)]);if(!capturedTypes.includes(PIECE_LETTERS[captured]?.toLowerCase()))return false;}
  if(material!==undefined){
   const exchangeValues=[0,100,320,330,500,900,9900];
   const captured=n.move&F_EP?PAWN:pieceType(n.parent.position().board[moveTo(n.move)]);
   const gain=exchangeValues[captured]-seeOn(n.position(),moveTo(n.move),0,exchangeValues);
   if(material==='wins'&&gain<=0||material==='loses'&&gain>=0||material==='even'&&gain!==0||
      (rangeMaterial?.min!==undefined&&gain<rangeMaterial.min)||(rangeMaterial?.max!==undefined&&gain>rangeMaterial.max))return false;
  }
  const promoted=movePromo(n.move);if(typeof promo==='boolean'&&Boolean(promoted)!==promo)return false;
  if(Array.isArray(promo)&&(!promoted||!promo.includes(PIECE_LETTERS[promoted].toLowerCase())))return false;
  if(typeof b.check==='boolean'&&/[+#]$/.test(n.san)!==b.check)return false;
  if(typeof b.check==='string'&&!checkKind(n.position(),n.move,b.check))return false;
  if(endKind!==undefined){
   let matches:boolean;
   if(endKind==='lastMove')matches=n.children.length===0;
   else {const p=n.position();matches=p.legalMoves().length===0&&p.inCheck()===(endKind==='checkmate');}
   if(endNegated?matches:!matches)return false;
  }
  return context(n,steps,facts);
 };
}

export function compileMoveBlock(input: unknown): (game: Game) => boolean {
  const matches = compileMovePredicate(input);
  return game => game.allNodes().some(node=>matches(node));
}
