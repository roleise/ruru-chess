/** Strict subset of ChessRoller metadata filters. Unsupported blocks fail closed. */
import type {GameRow} from '../src/server/db/store.ts';
import type {Game, GameNode} from '../src/core/game.ts';
import {compilePositionPredicate} from './position-filter.ts';
import {compileMaterialPredicate} from './material-filter.ts';
import {compileMovePredicate} from './move-filter.ts';
import {compileAttackPredicate} from './attack-filter.ts';
import {compileSequenceBlock} from './sequence-filter.ts';
type StringFilter={value?:string|null;values?:string[];valueTo?:string;operation?:string};
type NumericFilter=number|{min?:number;max?:number;includeNull?:boolean};
type FilterInput={name:string;blocks:unknown[];metadata?:Record<string,unknown>;gameIds?:unknown;category?:string;builtin?:boolean};
const stringKeys=new Set(['white','black','player','opponent','event','site','round','annotator','eco']);
const numberKeys=new Set(['date','year','whiteElo','blackElo','eloDifference','playerElo','opponentElo','moveCount','result']);
export type FilterSort={field:'date'|'white_elo'|'move_count';direction:'asc'|'desc'};
export function validateSort(value:unknown):FilterSort[]{
 if(!Array.isArray(value)||!value.length||value.length>3||value.some(x=>!x||typeof x!=='object'||!['date','white_elo','move_count'].includes(x.field)||!['asc','desc'].includes(x.direction)||Object.keys(x).some(k=>!['field','direction'].includes(k))))throw new Error('Invalid sort filter');
 return value as FilterSort[];
}
const allowedOps=new Set(['contains','equals','startsWith','endsWith','notContains','notEqual','anyOf','alias','hasItem','startsWithAny','prefixRange']);
type NodePredicate = (node: GameNode) => boolean;
type GamePredicate = (game: Game) => boolean;
type CompiledBlock = {node: NodePredicate} | {game: GamePredicate};

function combineBlocks(children: CompiledBlock[], operation: 'and'|'or'): CompiledBlock {
 const nodes = children.flatMap(child => 'node' in child ? [child.node] : []);
 const games = children.flatMap(child => 'game' in child ? [child.game] : []);
 const nodeMatch: NodePredicate = operation === 'and'
  ? node => nodes.every(match => match(node))
  : node => nodes.some(match => match(node));
 if (!games.length) return {node:nodeMatch};
 // Sequence predicates span an entire variation line. The other predicates
 // within the same group still need to match together at a single node.
 const matches = [...games, ...(nodes.length ? [(game:Game) => game.allNodes().some(nodeMatch)] : [])];
 return {game: operation === 'and' ? game => matches.every(match => match(game)) : game => matches.some(match => match(game))};
}

function compileBlock(input: unknown, depth = 0): CompiledBlock {
 if (depth > 20 || !input || typeof input !== 'object' || Array.isArray(input)) throw new Error('Invalid filter block');
 const block = input as Record<string, unknown>;
 switch(block.type){
  case 'move': return {node:compileMovePredicate(input)};
  case 'material': return {node:compileMaterialPredicate(input)};
  case 'attacks': return {node:compileAttackPredicate(input)};
  case 'board': return {node:compilePositionPredicate(input)};
  case 'sequence':
  case 'consecutive': return {game:compileSequenceBlock(input)};
  case 'and':
  case 'or': {
   if (Object.keys(block).some(k => !['type','blocks'].includes(k)) || !Array.isArray(block.blocks) || !block.blocks.length || block.blocks.length > 200) throw new Error('Invalid compound filter');
   return combineBlocks(block.blocks.map(child => compileBlock(child, depth + 1)), block.type);
  }
  case 'not': {
   if (Object.keys(block).some(k => !['type','block'].includes(k))) throw new Error('Invalid negated filter');
   const match = compileBlock(block.block, depth + 1);
   if ('game' in match) throw new Error('Sequences cannot be negated');
   return {node:node => !match.node(node)};
  }
  default: throw new Error('Unsupported filter block');
 }
}

function compileBlocks(blocks: unknown[]): GamePredicate {
 const match = combineBlocks(blocks.map(block => compileBlock(block)), 'and');
 return 'game' in match ? match.game : game => game.allNodes().some(match.node);
}

export function compileFilter(input:unknown):(row:GameRow,game?:Game)=>boolean {
 if(!input||typeof input!=='object'||Array.isArray(input))throw new Error('Invalid filter set');const f=input as FilterInput;
 if(typeof f.name!=='string'||!Array.isArray(f.blocks)||f.blocks.length>200)throw new Error('Invalid filter blocks');
 const block=f.blocks.length?compileBlocks(f.blocks):undefined;
 if(Object.keys(f).some(k=>!['name','blocks','metadata','gameIds','category','builtin'].includes(k)))throw new Error('Unsupported filter property');
 const metadata=f.metadata??{};if(!metadata||typeof metadata!=='object'||Array.isArray(metadata))throw new Error('Invalid filter metadata');
 for(const [key,value] of Object.entries(metadata)){
  if(stringKeys.has(key)){
   if(!value||typeof value!=='object'||Array.isArray(value))throw new Error('Unsupported string filter');const v=value as StringFilter;
   if(typeof v.value!=='string'&&!(v.value===null&&['anyOf','startsWithAny'].includes(v.operation??'')&&Array.isArray(v.values)))throw new Error('Invalid string filter value');
   if(v.operation&&!allowedOps.has(v.operation))throw new Error('Unsupported string operation');
   if(v.values!==undefined&&(!Array.isArray(v.values)||v.values.some(x=>typeof x!=='string')))throw new Error('Invalid string values');
  }else if(numberKeys.has(key)){
   if(typeof value==='number'){if(!Number.isFinite(value))throw new Error('Invalid numeric filter');}
   else if(!value||typeof value!=='object'||Array.isArray(value)||Object.entries(value).some(([k,v])=>!['min','max','includeNull'].includes(k)||(k==='includeNull'?typeof v!=='boolean':typeof v!=='number'||!Number.isFinite(v))))throw new Error('Invalid numeric filter');
  }else if(key==='sort'){validateSort(value);}
  else if(key==='hasComment'){if(typeof value!=='boolean')throw new Error('Invalid comment filter');}
  else throw new Error('Unsupported metadata filter: '+key);
 }
 if((metadata.opponent!==undefined||metadata.playerElo!==undefined||metadata.opponentElo!==undefined)&&metadata.player===undefined)throw new Error('Opponent and player rating filters require player');
 const gid=f.gameIds as {op?:string;value?:number;min?:number;max?:number;ids?:number[]}|undefined;
 if(gid){
  if(typeof gid!=='object'||Array.isArray(gid)||!['equals','range','inSet'].includes(gid.op??''))throw new Error('Invalid game ID filter');
  if(gid.op==='equals'&&(!Number.isSafeInteger(gid.value)||Object.keys(gid).some(k=>!['op','value'].includes(k))))throw new Error('Invalid game ID filter');
  if(gid.op==='range'&&((gid.min!==undefined&&!Number.isSafeInteger(gid.min))||(gid.max!==undefined&&!Number.isSafeInteger(gid.max))||(gid.min!==undefined&&gid.max!==undefined&&gid.min>gid.max)||Object.keys(gid).some(k=>!['op','min','max'].includes(k))))throw new Error('Invalid game ID filter');
  if(gid.op==='inSet'&&(!Array.isArray(gid.ids)||gid.ids.length>100000||gid.ids.some(x=>!Number.isSafeInteger(x))||Object.keys(gid).some(k=>!['op','ids'].includes(k))))throw new Error('Invalid game ID filter');
 }
 const stringMatch=(text:string,filter:StringFilter)=>{const s=text.toLowerCase(),v=(filter.value??'').toLowerCase(),vs=(filter.values??[]).map(x=>x.toLowerCase());switch(filter.operation??'contains'){
  case 'contains':case 'hasItem':return s.includes(v);case 'equals':case 'alias':return text===filter.value;case 'startsWith':return s.startsWith(v);case 'endsWith':return s.endsWith(v);case 'notContains':return !s.includes(v);case 'notEqual':return text!==filter.value;case 'anyOf':return (filter.values??[]).includes(text);case 'startsWithAny':return vs.some(x=>s.startsWith(x));case 'prefixRange':return s>=v&&s<=(filter.valueTo??filter.value??'').toLowerCase();default:return false;}};
 const numMatch=(n:number,filter:NumericFilter,missing:boolean)=>typeof filter==='number'?n===filter:missing?filter.includeNull===true:(filter.min===undefined||n>=filter.min)&&(filter.max===undefined||n<=filter.max);
 return (row:GameRow,game?:Game)=>{
  if(block&&(!game||!block(game)))return false;
  if(gid){if(gid.op==='equals'&&row.id!==gid.value)return false;if(gid.op==='range'&&((gid.min!==undefined&&row.id<gid.min)||(gid.max!==undefined&&row.id>gid.max)))return false;if(gid.op==='inSet'&&!gid.ids!.includes(row.id))return false;}
  for(const [key,value] of Object.entries(metadata)){
   if(key==='player'){if(!stringMatch(row.white,value as StringFilter)&&!stringMatch(row.black,value as StringFilter))return false;continue;}
   if(key==='opponent'){const player=metadata.player as StringFilter|undefined;if(!player)throw new Error('Opponent filter requires player');if(!((stringMatch(row.white,player)&&stringMatch(row.black,value as StringFilter))||(stringMatch(row.black,player)&&stringMatch(row.white,value as StringFilter))))return false;continue;}
   if(stringKeys.has(key)){if(!stringMatch(String((row as unknown as Record<string,unknown>)[key]??''),value as StringFilter))return false;continue;}
   if(key==='hasComment'){if(Boolean(row.flags&2)!==value)return false;continue;}
   if(key==='sort')continue;
   let n:number;
   switch(key){case 'result':n=row.result;break;case 'date':n=row.date;break;case 'year':n=Math.floor(row.date/10000);break;case 'whiteElo':n=row.welo;break;case 'blackElo':n=row.belo;break;case 'eloDifference':n=row.welo&&row.belo?Math.abs(row.welo-row.belo):0;break;case 'moveCount':n=Math.ceil(row.plies/2);break;case 'playerElo':case 'opponentElo':{const player=metadata.player as StringFilter|undefined;if(!player)throw new Error('Player rating filter requires player');const white=stringMatch(row.white,player);n=key==='playerElo'?(white?row.welo:row.belo):(white?row.belo:row.welo);break;}default:throw new Error('Unsupported numeric filter');}
   if(!numMatch(n,value as NumericFilter,n===0&&key!=='moveCount'))return false;
  }
  return true;
 };
}
