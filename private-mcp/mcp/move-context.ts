import {F_CAPTURE,F_EP,PAWN,moveFrom,moveTo,parseSquare,pieceColor,pieceType,PIECE_LETTERS} from '../src/core/chess.ts';
import type {Position} from '../src/core/chess.ts';
import type {GameNode} from '../src/core/game.ts';

export type TacticFacts = Record<string, number[]>;
export type MatchedStep = {node:GameNode; facts:TacticFacts};
export type ReferenceScope = {index?:number; references?:Set<number>; declarations?:readonly Set<string>[]};
const squareFields = ['from','to','capturedSquare'];
const tacticFields = ['forkTargets','pinTarget','skewerFront','skewerBack'];
const attackFields = ['movedAttacksAfter','movedAttacksBefore','capturedAttacks'];
const contextNames = new Set(['pin_attacker','pin_target','pinned_mask','skewer_attacker','skewer_front','skewer_back','skewered_front','skewered_back','fork_attacker','fork_targets','forked_targets']);

export type SquareMatcher = (square:number|undefined,node:GameNode,steps:readonly MatchedStep[],facts:TacticFacts)=>boolean;
type ContextPredicate = (node:GameNode,steps:readonly MatchedStep[],facts:TacticFacts)=>boolean;
type SquareSource = (node:GameNode,steps:readonly MatchedStep[],facts:TacticFacts)=>number[];
type ValueSource = (node:GameNode,steps:readonly MatchedStep[],position:Position,facts:TacticFacts)=>number|undefined;
const values=[0,1,3,3,5,9,99];

export function capturedSquare(node: GameNode): number|undefined {
 if (!(node.move&F_CAPTURE)) return undefined;
 const to = moveTo(node.move);
 return (node.move&F_EP) ? to-(node.parent!.position().turn===0?16:-16) : to;
}
function stepSquares(node:GameNode|undefined,value:string,facts:TacticFacts):number[] {
 if (!node) return [];
 if (tacticFields.includes(value)) return facts[value]??[];
 if(attackFields.includes(value)){
  const position=(value==='movedAttacksAfter'?node:node.parent)?.position();
  const from=value==='capturedAttacks'?capturedSquare(node):value==='movedAttacksBefore'?moveFrom(node.move):moveTo(node.move);
  if(!position||from===undefined||!position.board[from])return [];
  const attacked:number[]=[];
  for(let sq=0;sq<128;sq++){
   if(sq&0x88){sq+=7;continue;}
   if(sq!==from&&position.pieceAttacks(from,sq))attacked.push(sq);
  }
  return attacked;
 }
 if (!squareFields.includes(value)) return [];
 const square=value==='capturedSquare'?capturedSquare(node):value==='from'?moveFrom(node.move):moveTo(node.move);
 return square===undefined?[]:[square];
}
function previousStep(input:unknown,scope:ReferenceScope):number {
 const step=(input as {step?:unknown})?.step;
 if(typeof step!=='number'||scope.index===undefined||!Number.isSafeInteger(step)||step<0||step>=scope.index)throw new Error('Invalid previous-step reference');
 scope.references?.add(step);
 return step;
}
function contextSource(name:string,scope:ReferenceScope):SquareSource {
 for(let i=0;i<(scope.index??0);i++)scope.references?.add(i);
 return (_node,steps,facts)=>{
  if(Object.hasOwn(facts,name))return facts[name];
  for(let i=steps.length-1;i>=0;i--)if(Object.hasOwn(steps[i].facts,name))return steps[i].facts[name];
  return [];
 };
}
function compileSquareSource(input:unknown,scope:ReferenceScope):SquareSource {
 if(typeof input==='string'&&contextNames.has(input))return contextSource(input,scope);
 if(typeof input==='string'||Array.isArray(input)){
  const names=Array.isArray(input)?input:[input];
  if(!names.length||names.some(s=>typeof s!=='string'||! /^[a-h][1-8]$/.test(s)))throw new Error('Unsupported square source');
  const squares=[...new Set(names.map(s=>parseSquare(s)))];
  return ()=>squares;
 }
 if(!input||typeof input!=='object')throw new Error('Invalid square source');
 const ref=input as Record<string,unknown>;
 if(Object.hasOwn(ref,'thisMove')&&Object.keys(ref).length===1&&squareFields.includes(String(ref.thisMove)))
  return (node,_steps,facts)=>stepSquares(node,String(ref.thisMove),facts);
 if(Object.hasOwn(ref,'thisStep')&&Object.keys(ref).length===1&&[...tacticFields,...attackFields].includes(String(ref.thisStep)))
  return (node,_steps,facts)=>stepSquares(node,String(ref.thisStep),facts);
 if(Object.keys(ref).length===2&&Object.hasOwn(ref,'step')&&Object.hasOwn(ref,'value')&&[...squareFields,...tacticFields,...attackFields].includes(String(ref.value))){
  const step=previousStep(ref,scope);
  if(tacticFields.includes(String(ref.value))&&!scope.declarations?.[step]?.has(String(ref.value)))throw new Error('Referenced step has no '+ref.value);
  return (_node,steps)=>stepSquares(steps[step]?.node,String(ref.value),steps[step]?.facts??{});
 }
 throw new Error('Invalid square source');
}

export function compileSquareReference(input:unknown,scope:ReferenceScope,allowLiteral=false):SquareMatcher {
 const negated=!!input&&typeof input==='object'&&!Array.isArray(input)&&Object.hasOwn(input,'not');
 if(negated&&Object.keys(input as object).length!==1)throw new Error('Invalid negated square reference');
 const value=negated?(input as {not:unknown}).not:input;
 const context=typeof value==='string'&&contextNames.has(value);
 const step=!!value&&typeof value==='object'&&!Array.isArray(value)&&Object.hasOwn(value,'step');
 const literal=allowLiteral&&!negated&&(typeof value==='string'||Array.isArray(value));
 if((allowLiteral&&negated&&context)||(!context&&!step&&!literal))throw new Error('Unsupported square reference');
 const source=compileSquareSource(value,scope);
 return (square,node,steps,facts)=>{
  const equal=square!==undefined&&source(node,steps,facts).includes(square);
  return negated?!equal:equal;
 };
}
export function compileSquareMatcher(input:unknown,scope:ReferenceScope):SquareMatcher|undefined {
 if(input===undefined)return undefined;
 return compileSquareReference(input,scope,true);
}

function movedValue(node:GameNode):number|undefined {
 const piece=node.parent?.position().board[moveFrom(node.move)];
 return piece?values[pieceType(piece)]:undefined;
}
export function capturedValue(node:GameNode):number|undefined {
 if (!(node.move&F_CAPTURE)) return undefined;
 const piece=node.move&F_EP?PAWN:pieceType(node.parent!.position().board[moveTo(node.move)]);
 return values[piece]||undefined;
}
function materialFor(node:GameNode,color:number):number {
 const position=node.position();
 let material=0;
 for(let sq=0;sq<128;sq++){
  if(sq&0x88){sq+=7;continue;}
  const piece=position.board[sq];
  if(piece)material+=(pieceColor(piece)===color?1:-1)*values[pieceType(piece)];
 }
 return material;
}
function compileValue(input:unknown,scope:ReferenceScope):ValueSource {
 if(typeof input==='number'){
  if(!Number.isSafeInteger(input)||input<0||input>255)throw new Error('Value must be a whole number from 0 to 255');
  return ()=>input;
 }
 if(input==='moved')return movedValue;
 if(input==='captured')return capturedValue;
 if(!input||typeof input!=='object'||Array.isArray(input))throw new Error('Unsupported value reference');
 const ref=input as Record<string,unknown>;
 if(Object.keys(ref).length===1&&Object.hasOwn(ref,'pieceOn')){
  const source=compileSquareSource(ref.pieceOn,scope);
  return (node,steps,position,facts)=>{
   const found=source(node,steps,facts).map(sq=>values[pieceType(position.board[sq])]).filter(v=>v>0);
   return found.length?Math.min(...found):undefined;
  };
 }
 if(Object.keys(ref).length===2&&Object.hasOwn(ref,'step')&&['movedValue','capturedValue','material'].includes(String(ref.value))){
  const step=previousStep(ref,scope);
  return (_node,steps)=>{
   const previous=steps[step]?.node;
   if(!previous)return undefined;
   if(ref.value==='material')return materialFor(previous,previous.parent!.position().turn);
   return ref.value==='movedValue'?movedValue(previous):capturedValue(previous);
  };
 }
 throw new Error('Unsupported value reference');
}

function compileSquareTestRow(input:unknown,scope:ReferenceScope,count:boolean):ContextPredicate {
 if(!input||typeof input!=='object'||Array.isArray(input))throw new Error('Invalid square test');
 const row=input as Record<string,unknown>;
 const keys=[count?'in':'on','tests',count?'min':'negate','than','by','byPieces','between','at'];
 if(Object.keys(row).some(k=>!keys.includes(k)))throw new Error('Unsupported square test option');
 const source=compileSquareSource(row[count?'in':'on'],scope);
 const supported=['occupied','attacked','defended','attackedBy','valueAbove','hanging','attackedByLower','badSpot','between'];
 if(!Array.isArray(row.tests)||!row.tests.length||row.tests.some(t=>!supported.includes(String(t))))throw new Error('Unsupported square test kind');
 const tests=row.tests as string[];
 if(row.at!==undefined&&row.at!=='before')throw new Error('Invalid square test time');
 if(row.negate!==undefined&&typeof row.negate!=='boolean')throw new Error('Invalid square test negation');
 if(count&&(!Number.isSafeInteger(row.min)||(row.min as number)<0||(row.min as number)>64))throw new Error('Invalid square count');
 const than=tests.includes('valueAbove')?compileValue(row.than,scope):undefined;
 const by=tests.includes('attackedBy')?compileSquareSource(row.by,scope):undefined;
 let between:SquareSource[]|undefined;
 if(tests.includes('between')){
  if(!Array.isArray(row.between)||row.between.length!==2)throw new Error('Between requires two square references');
  between=row.between.map(endpoint=>compileSquareSource(endpoint,scope));
 }
 const types=row.byPieces;
 if(types!==undefined&&(!Array.isArray(types)||!types.length||types.some(type=>!['p','n','b','r','q','k'].includes(String(type)))))throw new Error('Invalid attacking pieces');
 return (node,steps,facts)=>{
  const position=(row.at==='before'?node.parent!:node).position();
  const candidates=source(node,steps,facts);
  const from=by?.(node,steps,facts)??[];
  const threshold=than?.(node,steps,position,facts);
  const endpoints=between?.map(source=>source(node,steps,facts));
  const isBetween=(target:number,a:number,b:number)=>{
   if(a===b||target===a||target===b)return false;
   const af=a&7,ar=a>>4,bf=b&7,br=b>>4,df=bf-af,dr=br-ar;
   if(df!==0&&dr!==0&&Math.abs(df)!==Math.abs(dr))return false;
   const step=Math.sign(df)+16*Math.sign(dr);
   for(let square=a+step;square!==b;square+=step)if(square===target)return true;
   return false;
  };
  const matches=(target:number)=>{
   const piece=position.board[target];
   return tests.some(test=>{
    if(test==='occupied')return Boolean(piece);
    if(test==='between')return endpoints![0].some(a=>endpoints![1].some(b=>isBetween(target,a,b)));
    if(test==='valueAbove')return Boolean(piece)&&threshold!==undefined&&values[pieceType(piece)]>threshold;
    if(test==='attackedBy')return from.some(sq=>sq!==target&&Boolean(position.board[sq])&&
      (!types||(types as string[]).includes(PIECE_LETTERS[pieceType(position.board[sq])].toLowerCase()))&&position.pieceAttacks(sq,target));
    if(!piece)return false;
    const color=pieceColor(piece),value=values[pieceType(piece)];
    let attacked=false,defended=false,lower=false;
    for(let sq=0;sq<128;sq++){
     if(sq&0x88){sq+=7;continue;}
     const attacker=position.board[sq];
     if(sq===target||!attacker||!position.pieceAttacks(sq,target))continue;
     if(pieceColor(attacker)===color)defended=true;
     else {attacked=true;if(values[pieceType(attacker)]<value)lower=true;}
    }
    switch(test){
     case 'attacked':return attacked;
     case 'defended':return defended;
     case 'hanging':return !defended;
     case 'attackedByLower':return lower;
     case 'badSpot':return attacked&&(!defended||lower);
     default:return false;
    }
   });
  };
  if(count)return candidates.filter(matches).length>=(row.min as number);
  const found=candidates.some(matches);
  return row.negate?!found:found;
 };
}
function compileCompare(input:unknown,scope:ReferenceScope):ContextPredicate {
 if(!input||typeof input!=='object'||Array.isArray(input))throw new Error('Invalid value comparison');
 const row=input as Record<string,unknown>;
 if(Object.keys(row).some(k=>!['a','b','op'].includes(k))||!['lt','lte','eq','gte','gt'].includes(String(row.op)))throw new Error('Invalid value comparison');
 const a=compileValue(row.a,scope),b=compileValue(row.b,scope);
 return (node,steps,facts)=>{
  const position=node.position(),left=a(node,steps,position,facts),right=b(node,steps,position,facts);
  if(left===undefined||right===undefined)return false;
  switch(row.op){case 'lt':return left<right;case 'lte':return left<=right;case 'eq':return left===right;case 'gte':return left>=right;case 'gt':return left>right;default:return false;}
 };
}

export function compileMoveContext(block:Record<string,unknown>,scope:ReferenceScope):ContextPredicate {
 const predicates:ContextPredicate[]=[];
 if(block.materialSince!==undefined){
  const range=block.materialSince as {step:number;min?:number;max?:number};
  if(!range||typeof range!=='object'||Array.isArray(range)||Object.keys(range).some(k=>!['step','min','max'].includes(k))||
    (range.min!==undefined&&!Number.isFinite(range.min))||(range.max!==undefined&&!Number.isFinite(range.max))||
    (range.min!==undefined&&range.max!==undefined&&range.min>range.max))throw new Error('Invalid material-since range');
  const step=previousStep(range,scope);
  predicates.push((node,steps)=>{
   const previous=steps[step]?.node;
   if(!previous)return false;
   const color=previous.parent!.position().turn;
   const delta=materialFor(node,color)-materialFor(previous,color);
   return (range.min===undefined||delta>=range.min)&&(range.max===undefined||delta<=range.max);
  });
 }
 for(const key of ['squareTests','counts','compare']){
  const rows=block[key];
  if(rows===undefined)continue;
  if(!Array.isArray(rows)||rows.length>200)throw new Error('Invalid move context rows');
  for(const row of rows)predicates.push(key==='compare'?compileCompare(row,scope):compileSquareTestRow(row,scope,key==='counts'));
 }
 return (node,steps,facts)=>predicates.every(matches=>matches(node,steps,facts));
}
