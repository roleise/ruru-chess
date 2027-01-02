import {chess960Fen,Position,START_FEN} from '../src/core/chess.ts';
import type {Library} from '../src/server/library.ts';
import {isolatedTablebaseDir} from './tablebase.ts';
import {resolvePlayBook} from './opening-books.ts';
export type EngineSide={engineId:string;level:number;elo?:number;useBook:boolean;book?:string;useTablebases:boolean;resigns:boolean};
export type PlayClock={base:number;inc:number;whiteBase:number;blackBase:number;whiteInc:number;blackInc:number};
export type PlayConfig={otherBook?: string|null;scope?:string;manual:'white'|'black'|'both'|'none';engineId:string;level:number;elo?:number;whiteEngine?:EngineSide;blackEngine?:EngineSide;movetime:number;clock:PlayClock|null;startFen:string;startMoves:string[];randomColor:boolean;status:'configured'|'running'|'paused'|'over';started?:boolean;drawOffered?:boolean};
function engineSide(lib:Library,player:any,native=false):EngineSide|undefined {
 if(player==='manual')return undefined;if(!player||typeof player!=='object')throw new Error('Invalid engine player');
 const engine=lib.settings.engines.find(e=>e.id===player.engine||e.name===player.engine);if(!engine)throw new Error('Unknown engine');
 if(player.useTablebases)isolatedTablebaseDir(lib,native);
 const book=resolvePlayBook(lib,player.book);
 const params=player.params??{};for(const key of Object.keys(params))if(!['Skill Level','UCI_Elo','UCI_LimitStrength'].includes(key))throw new Error('Unsupported play engine option');
 const level=params['Skill Level']===undefined?20:Number(params['Skill Level']);if(!Number.isInteger(level)||level<0||level>20)throw new Error('Invalid skill level');
 const elo=params.UCI_Elo===undefined?undefined:Number(params.UCI_Elo);if(elo!==undefined&&(!Number.isInteger(elo)||elo<100||elo>4000))throw new Error('Invalid engine Elo');
 if(params.UCI_LimitStrength!==undefined&&!['true','false'].includes(params.UCI_LimitStrength))throw new Error('Invalid strength option');
 if(params.UCI_LimitStrength==='false'&&elo!==undefined)throw new Error('Inconsistent strength options');
 return {engineId:engine.id,level,useBook:player.useBook!==false,...(book?{book}:{}),useTablebases:Boolean(player.useTablebases),resigns:player.resigns!==false,...(elo!==undefined?{elo}:{})};
}
export function makePlayConfig(lib:Library,a:any,native=false):PlayConfig {
 const wm=a.white==='manual',bm=a.black==='manual';if(wm===bm&&a.randomColor)throw new Error('randomColor requires one manual side');
 const whiteEngine=engineSide(lib,a.white,native),blackEngine=engineSide(lib,a.black,native),engine=whiteEngine??blackEngine;
 const otherBook = a.otherBook === null ? null : resolvePlayBook(lib, a.otherBook);
 if (otherBook !== undefined && wm === bm) throw new Error('otherBook requires one manual player.');
 const base=a.timeSeconds??300,inc=a.incrementSeconds??0,wb=a.whiteTimeSeconds??base,bb=a.blackTimeSeconds??base,wi=a.whiteIncrementSeconds??inc,bi=a.blackIncrementSeconds??inc;
 if(![wb,bb,wi,bi].every(x=>Number.isFinite(x)&&x>=0&&x<=86400))throw new Error('Invalid clocks');
 const movetime=Math.round((a.moveTimeSeconds??2)*1000);if(movetime<50||movetime>60000)throw new Error('Move time outside isolated test limits');
 if(a.variant==='chess960'&&a.startMoves?.length)throw new Error('startMoves require standard chess');
 if(a.variant!=='chess960'&&a.startPosition!==undefined)throw new Error('startPosition requires chess960');
 const startFen=a.variant==='chess960'?chess960Fen(a.startPosition??Math.floor(Math.random()*960)):START_FEN;
 const startMoves=(a.startMoves??[]) as string[];if(startMoves.length>200)throw new Error('Opening line too long');const pos=Position.fromFen(startFen);
 for(const san of startMoves){let m=0;try{m=pos.parseSan(san);}catch{}if(!m||!pos.legalMoves().includes(m))throw new Error('Illegal opening move');pos.makeMove(m);}
 return {otherBook,manual:wm&&bm?'both':wm?'white':bm?'black':'none',engineId:engine?.engineId??'',level:engine?.level??20,...(engine?.elo!==undefined?{elo:engine.elo}:{}),...(whiteEngine?{whiteEngine}:{}),...(blackEngine?{blackEngine}:{}),movetime,clock:wb||bb?{base:wb,inc:wi,whiteBase:wb,blackBase:bb,whiteInc:wi,blackInc:bi}:null,startFen,startMoves,randomColor:Boolean(a.randomColor),status:'configured'};
}
/** Move the single engine with the chosen manual color, preserving its options. */
export function setManualSide(cfg:PlayConfig,manual:'white'|'black'):void {
 if(cfg.manual==='both'||cfg.manual==='none')throw new Error('Exactly one manual player is required');
 const engine=cfg.whiteEngine??cfg.blackEngine;if(!engine)throw new Error('Engine configuration unavailable');
 if (cfg.manual !== manual && cfg.otherBook !== undefined) {
  const alternate = cfg.otherBook;
  cfg.otherBook = engine.useBook ? engine.book : null;
  engine.useBook = alternate !== null;
  engine.book = alternate ?? undefined;
 }
 cfg.manual=manual;cfg.whiteEngine=manual==='black'?engine:undefined;cfg.blackEngine=manual==='white'?engine:undefined;
 cfg.engineId=engine.engineId;cfg.level=engine.level;cfg.elo=engine.elo;
}

/** Whether the current board still is the unplayed starting line of the configured game. */
export function isUnplayedStart(cfg:PlayConfig|undefined,position:{fen:string;ply:number;mainlineLength:number}):boolean {
 if(cfg?.started)return false;
 const start=Position.fromFen(cfg?.startFen??START_FEN),moves=cfg?.startMoves??[];
 for(const san of moves)start.makeMove(start.parseSan(san));
 return position.ply===moves.length&&position.mainlineLength===moves.length&&position.fen===start.fen();
}
