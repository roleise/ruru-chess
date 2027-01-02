import { language } from './i18n.ts';
import { mcpText } from '../../private-mcp/mcp/mcp-localization.ts';
/** Owner board bridge: dispatches authenticated native MCP commands to this actual tab. */
import { useEffect, useRef } from 'react';
import { api, onServerEvent, WINDOW_ID } from './api.ts';
import type { GameController } from './gameModel.ts';
import { promoteTransposition } from '../core/transposition.ts';
import { Game, type GameNode } from '../core/game.ts';
import type { PlayConfig } from '../../private-mcp/mcp/play-config.ts';
import { Position, START_FEN, parseSquare } from '../core/chess.ts';
import {referencePathKey,pathIndices} from '../../private-mcp/mcp/path-keys.ts';
import {legalMovesFrom,orderedLegalMoves,terminalPositionResult} from '../../private-mcp/mcp/position-response.ts';
import { writeGame, parseGames } from '../core/pgn.ts';
import {loadEco} from './eco.ts';
import {classifySyncEco} from '../core/ecoSync.ts';
import {renderDiagramPng} from '../../private-mcp/mcp/diagram-png.ts';
import { useApp, newTabId } from './store.ts';
import {BOARD_THEMES,DEFAULT_BOARD_THEME,pieceUrl} from './components/Board.tsx';

const markupColors = { green: 'G', yellow: 'Y', red: 'R', orange: 'O', blue: 'B', cyan: 'C' } as const;
type MarkupColor = keyof typeof markupColors;
type Arrow = { from: string; to: string; color?: MarkupColor };
type MarkedSquare = { square: string; color?: MarkupColor };

export function boardMarkup(node: GameNode, arrows?: Arrow[], squares?: MarkedSquare[]) {
  const shape = (from: string, to: string, color: MarkupColor = 'green') => ({
    from: parseSquare(from), to: parseSquare(to), color: markupColors[color],
  });
  const retained = node.shapes.filter(s => s.from === s.to ? squares === undefined : arrows === undefined);
  const marks = [...retained, ...(arrows ?? []).map(a => shape(a.from, a.to, a.color)),
    ...(squares ?? []).map(s => shape(s.square, s.square, s.color))];
  if (marks.some(s => s.from < 0 || s.to < 0 || !s.color) || arrows?.some(a => a.from === a.to))
    throw new Error('Invalid board markup.');
  return marks;
}

type Source = {dbId:string;gameId:number;viewKey?:string}|undefined;
type GuardState={dialog:boolean;playing:boolean;training:boolean;live:boolean;shared:boolean;analysis:boolean;playColor:'white'|'black'|'both'|'none'|null;thinking:boolean};
type PlayActions={start:(cfg:PlayConfig,resume:boolean)=>void;stop:()=>void};
export function useMcpBoard(ctrl:GameController, tabId:string, active:boolean, loaded:boolean, source:Source, state:GuardState, onOpen:(source:Source)=>void, actions:PlayActions) {
 const generatedGame=useRef<Game|null>(null);
 const actionsRef=useRef(actions);actionsRef.current=actions;
 const stateRef=useRef(state);stateRef.current=state;
 const sendHeartbeatRef=useRef<()=>void>(()=>{});
 const busy=(s:GuardState)=>s.dialog?'dialog':s.playing?'play':s.training?'training':s.live?'live':s.shared?'shared':s.analysis?'analysis':ctrl.locked?'locked':null;
 useEffect(()=>{sendHeartbeatRef.current();},[state.dialog,state.playing,state.training,state.live,state.shared,state.analysis,ctrl.locked]);
 useEffect(()=>{
  if(!loaded)return;
  let done=false, timer:ReturnType<typeof setInterval>|undefined, off=()=>{};
  let baseline:string|null=null;
  const sid=WINDOW_ID+':'+tabId;
  const bridgeId=crypto.randomUUID();
  let focusedAt=active?Date.now():0;
  const pathKey=(n:GameNode)=>referencePathKey(ctrl.game.pathTo(n).map(x=>x.parent!.children.indexOf(x)));
  const find=(k:string)=>{let n=ctrl.game.root;for(const i of pathIndices(k)){if(!n.children[i])throw new Error('Unknown pathKey');n=n.children[i];}return n;};
  const readStored=async()=>source?await api.get<{pgn:string}>(`/api/mcp-board/db/${encodeURIComponent(source.dbId)}/game/${source.gameId}`):null;
  const heartbeat=()=>{if(active&&document.hasFocus())focusedAt=Date.now();return api.post('/api/mcp-board/heartbeat',{id:sid,bridgeId,white:ctrl.game.headers.White,black:ctrl.game.headers.Black,event:ctrl.game.headers.Event,gameUri:source?`db://${source.dbId}/${source.gameId}`:null,dbId:source?.dbId??null,viewKey:source?.viewKey??null,active,focusedAt,busy:busy(stateRef.current),playing:stateRef.current.playing,result:ctrl.game.headers.Result??'*'}).catch(()=>{});};
  sendHeartbeatRef.current=()=>{void heartbeat();};
  async function run(method:string,args:any){
   const current=stateRef.current;
   const blocked=busy(current);
   if(method==='render_diagram_svg'){
    const settings=useApp.getState().settings;const theme=BOARD_THEMES[settings?.boardTheme??DEFAULT_BOARD_THEME]??BOARD_THEMES[DEFAULT_BOARD_THEME];
    const pieceSet=settings?.pieceSet==='merida'?'merida':'cburnett';
    return {data:await renderDiagramPng(String(args.fen),Boolean(args.flip),theme,pieceSet,pieceUrl)};
   }
   if(method==='guard'){if(blocked)throw new Error('Ruru window busy: '+blocked);return {ok:true};}
   if((method==='get_position'||method==='valid_moves') && current.training)throw new Error('Ruru window busy: training');
   const playAction=blocked==='play' && Boolean(current.playColor) && ['stop_play','resign_play','draw_play','play_guard','play_move'].includes(method);
   if(method!=='get_position' && method!=='valid_moves' && blocked && !playAction)throw new Error('Ruru window busy: '+blocked);
   if(method==='get_position'){
    const n=ctrl.node,p=Position.fromFen(n.fen),main=ctrl.game.mainline();
    const standardKeys=['Result','Date','White','Black','Event','Site','Round'];
    const extraKeys=['WhiteElo','BlackElo','Opening','ECO','TimeControl','Annotator','Termination'];
    const generated=generatedGame.current===ctrl.game&&!source;
    const headers={...ctrl.game.headers};
    let ecoDerived=false;
    if(ctrl.game.isStandardStart&&main.length&&(generated||!headers.ECO?.trim()||headers.ECO==='?')){
     try{const code=classifySyncEco(await loadEco(),main.map(x=>x.san));if(code){headers.ECO=code;ecoDerived=!generated;}}catch{/* retain existing metadata if the opening reference is unavailable */}
    }
    const standard=Object.fromEntries(standardKeys.filter(key=>headers[key]!==undefined).map(key=>{const value=headers[key];return [key,source&&(['Event','Site','Round'].includes(key)&&value==='?'||key==='Date'&&value==='????.??.??')?'':value];}));
    const extra=Object.fromEntries(extraKeys.filter(key=>source||headers[key]!==undefined).map(key=>[key,headers[key]??'']));
    const custom=Object.fromEntries(Object.entries(headers).filter(([key])=>!standardKeys.includes(key)&&!extraKeys.includes(key)));
    const terminalResult=terminalPositionResult(p);
    if(terminalResult)standard.Result=terminalResult;
    if(generated)for(const key of ['Event','Site','Round'])if(standard[key]==='?')delete standard[key];
    const r:Record<string,unknown>={fen:n.fen,turn:p.turn===0?'w':'b',ply:n.ply,currentPathKey:pathKey(n),moves:main.map(x=>({ply:x.ply,san:x.san,pathKey:pathKey(x)})),mainlineLength:main.length,legalMoves:orderedLegalMoves(p).map(x=>p.san(x)),isGameOver:Boolean(terminalResult),gameInfo:generated?{standard,extra}:{standard,extra,custom,tags:[],...(ecoDerived?{ecoDerived:true}:{})},lastMove:n.isRoot?null:n.san};
    if (current.playing && (current.playColor === 'white' || current.playColor === 'black'))
      r.coachPlayer = current.playColor;
    if(args.includePgn){
     let pgn=ctrl.pgn().trimEnd();
     if(generated){
      const split=pgn.indexOf('\n\n');
      if(split>=0){const tags=pgn.slice(0,split).split('\n').filter(t=>!/^\[(?:Event|Site|Round) "\?"\]$/.test(t));if(headers.ECO&&!tags.some(t=>t.startsWith('[ECO ')))tags.push(`[ECO "${headers.ECO}"]`);pgn=tags.join('\n')+pgn.slice(split);}
     }
     r.pgn=pgn.replace(/\{[^}]*\}|\[[^\r\n]*\]|\b\d+\.\.\.\s+/g,t=>t.startsWith('{')?t.replace(/(\r?\n)(?=\[)/g,'$1 '):t.startsWith('[')?t:t.trimEnd());
    }
    if(args.includeVariations)r.variations=ctrl.game.allNodes().filter(x=>!x.isRoot&&!x.isMainline()).map(x=>({ply:x.ply,san:x.san,pathKey:pathKey(x),parentPathKey:pathKey(x.parent!)}));
    return r;
   }
   if(method==='valid_moves'){
    return legalMovesFrom(ctrl.position(), args.square);
   }
   if(method==='go_to_move'){ctrl.goTo(find(args.pathKey));return {ok:true};}
   if(method==='previous_move'){if(!ctrl.node.parent)throw new Error('Previous move is not available');ctrl.back();return {ok:true};}
   if(method==='next_move'){if(!ctrl.node.children.length)throw new Error('Next move is not available');ctrl.forward();return {ok:true};}
   if(method==='go_to_start'){if(ctrl.node.isRoot)throw new Error('Already at beginning');ctrl.toStart();return {ok:true};}
   if(method==='go_to_end'){if(!ctrl.node.children.length)throw new Error('Already at end');ctrl.toEnd();return {ok:true};}
   if(method==='set_comment'){
    if(ctrl.locked)throw new Error('Game is locked');if(/[{}]/.test(args.comment))throw new Error('PGN braces are not allowed');const n=find(args.pathKey);if(n.isRoot)throw new Error('Root comment not supported');
    const commands=[...n.comment.matchAll(/\[%[^\]]+\]/g)].map(x=>x[0]).filter(x=>x!=='[%diag]'&&!args.comment.includes(x));
    ctrl.setComment(n,[args.comment,...commands].filter(Boolean).join(' '));return {ok:true};
   }
   if(method==='library_move'){
    const pos=ctrl.position();let move=0;
    try{move=args.san?pos.parseSan(args.san):pos.parseUci(args.from+args.to+(args.promotion??''));}catch{}
    if(!move||!pos.legalMoves().includes(move))throw new Error(`Illegal move "${args.san??args.from+args.to}". Call get_position for the legal moves.`);
    if(ctrl.dirty)throw new Error('Opening a scratch game would replace unsaved changes');
    const g=new Game(ctrl.game.startFen),start=Position.fromFen(g.startFen);
    let n=g.root;
    for(const entry of ctrl.game.pathTo(ctrl.node)){n=g.addMove(n,entry.move,start);start.makeMove(entry.move);}
    n=g.addMove(n,move,start);start.makeMove(move);
    const today=new Date();g.headers.Date=[today.getFullYear(),String(today.getMonth()+1).padStart(2,'0'),String(today.getDate()).padStart(2,'0')].join('.');
    g.headers.White='*scratch*';g.headers.Black='*scratch*';g.headers.Result=terminalPositionResult(start)??'*';
    if(g.isStandardStart){const opening=(await loadEco()).classifySan(g.mainline().map(entry=>entry.san));if(opening)g.headers.ECO=opening.eco;}
    generatedGame.current=g;ctrl.load(g);ctrl.goTo(n);onOpen(undefined);return {ok:true};
   }
   if(method==='make_move'){
    const pos=ctrl.position();let move=0;
    try{move=args.san?pos.parseSan(args.san):pos.parseUci(args.from+args.to+(args.promotion??''));}catch{move=0;}
    if(!move||!pos.legalMoves().includes(move))throw new Error('Illegal move');
    const parent=ctrl.node,existing=parent.children.find(n=>n.move===move);
    if(args.variationMode==='overwrite'&&existing&&parent.children.length>1)ctrl.edit(()=>{parent.children=[existing];});
    const next=ctrl.play(move,{replaceMainline:args.variationMode==='overwrite'});
    if(next===parent)throw new Error('Move not applied');
    return {ok:true,san:next.san,pathKey:pathKey(next),fen:next.fen};
   }
   if(method==='set_board_markup'){
    const node=find(args.pathKey);
    const shapes=boardMarkup(node,args.arrows,args.squares);
    ctrl.edit(()=>{node.shapes=shapes;});
    return {ok:true,pathKey:pathKey(node)};
   }
   if(method==='promote_transposition'){
    const promoted=promoteTransposition(ctrl.game,find(args.pathKey));
    ctrl.edit(()=>{ctrl.game=promoted.game;ctrl.node=promoted.selected;});
    return {ok:true,pathKey:pathKey(ctrl.node),fen:ctrl.node.fen};
   }
   if(method==='set_nags'){
    const n=find(args.pathKey);if(n.isRoot)throw new Error('Root has no move annotations');
    const nags=[...new Set<number>(args.nags as number[])].sort((a,b)=>a-b);ctrl.edit(()=>{n.nags=nags;});return {ok:true};
   }
   if(method==='delete_node'){
    const n=find(args.pathKey),parent=n.parent;if(!parent)throw new Error('Cannot delete root');
    const affected=ctrl.game.pathTo(ctrl.node).includes(n);
    ctrl.edit(()=>{parent.children.splice(parent.children.indexOf(n),1);if(affected)ctrl.node=parent;});return {ok:true};
   }
   if(method==='promote_variation'){
    const n=find(args.pathKey);let branch=n;while(branch.parent&&branch.parent.children[0]===branch)branch=branch.parent;
    if(!branch.parent)throw new Error('Move is not in a variation');ctrl.promote(n);return {ok:true};
   }
   if(method==='demote_variation'){
    let branch=find(args.pathKey);while(branch.parent&&branch.parent.children.length<2)branch=branch.parent;
    const parent=branch.parent;if(!parent)throw new Error('No sibling variation');const idx=parent.children.indexOf(branch);
    if(idx<0||idx===parent.children.length-1)throw new Error('Variation already last');
    ctrl.edit(()=>{[parent.children[idx],parent.children[idx+1]]=[parent.children[idx+1],parent.children[idx]];});return {ok:true};
   }
   if(method==='configure_play_headers'){
    // Setup can change a generated, unplayed game's players and clock settings.
    // Imported or manually named games retain their existing tags.
    if(source||(generatedGame.current!==ctrl.game&&(ctrl.game.headers.White!=='?'||ctrl.game.headers.Black!=='?')))return {ok:true};
    const headers={...ctrl.game.headers};
    for(const key of ['WhiteElo','BlackElo','TimeControl'])delete headers[key];
    Object.assign(headers,args.headers);const wasDirty=ctrl.dirty;
    generatedGame.current=ctrl.game;ctrl.setHeaders(headers);if(!wasDirty)ctrl.markSaved();return {ok:true};
   }
   if(method==='deal_play'){
    if(ctrl.dirty)throw new Error('New game would replace unsaved changes');const g=new Game(args.fen);Object.assign(g.headers,args.headers??{});generatedGame.current=g;const pos=Position.fromFen(args.fen);let n=g.root;
    for(const san of args.moves as string[]){const move=pos.parseSan(san);if(!move||!pos.legalMoves().includes(move))throw new Error('Illegal opening move');n=g.addMove(n,move,pos);pos.makeMove(move);}
    ctrl.load(g);if(n!==g.root)ctrl.goTo(n);onOpen(undefined);return {ok:true};
   }
   if(method==='deal_line'){
    if(ctrl.dirty)throw new Error('play_moves would replace unsaved changes');const g=new Game(ctrl.game.startFen);g.headers={...ctrl.game.headers,Result:'*'};const pos=Position.fromFen(g.startFen);let n=g.root;
    for(const san of args.moves as string[]){const move=pos.parseSan(san);if(!move||!pos.legalMoves().includes(move))throw new Error('Illegal move in line');n=g.addMove(n,move,pos);pos.makeMove(move);}
    const status=pos.status();if(status!=='ongoing')g.headers.Result=status==='checkmate'?(pos.turn===0?'0-1':'1-0'):'1/2-1/2';
    ctrl.load(g,true);if(n!==g.root)ctrl.goTo(n);onOpen(undefined);return {ok:true,turn:pos.turn===0?'white':'black',status};
   }
   if(method==='start_play'){actionsRef.current.start(args.config,Boolean(args.resume));return {ok:true};}
   if(method==='play_guard'){return {turn:ctrl.position().turn===0?'white':'black'};}
   if(method==='stop_play'){actionsRef.current.stop();return {ok:true};}
   if(method==='resign_play'){actionsRef.current.stop();ctrl.setHeaders({...ctrl.game.headers,Result:(current.playColor==='both'?(ctrl.position().turn===0?'white':'black'):current.playColor)==='white'?'0-1':'1-0'});return {ok:true};}
   if(method==='draw_play'){actionsRef.current.stop();ctrl.setHeaders({...ctrl.game.headers,Result:'1/2-1/2'});return {ok:true};}
   if(method==='play_move'){
    if(!current.playColor||current.playColor==='none'||current.thinking)throw new Error('Manual move is not available now');const pos=ctrl.position();if(current.playColor!=='both'&&(pos.turn===0?'white':'black')!==current.playColor)throw new Error('Not the manual player turn');
    let move=0;try{move=args.san?pos.parseSan(args.san):pos.parseUci(args.from+args.to+(args.promotion??''));}catch{}if(!move||!pos.legalMoves().includes(move))throw new Error('Illegal move');
    const parent=ctrl.node,n=ctrl.play(move,{replaceMainline:true});if(n===parent)throw new Error('Move not applied');return {ok:true,san:n.san,pathKey:pathKey(n),fen:n.fen};
   }
   if(method==='new_game'||method==='set_fen'){
    if(ctrl.dirty)throw new Error('New position would replace unsaved changes');
    const fen=method==='new_game'?START_FEN:args.fen;
    try{Position.fromFen(fen);}catch{throw new Error('Position cannot be loaded by Ruru');}
    ctrl.newGame(fen,method==='set_fen');onOpen(undefined);return {ok:true};
   }
   if(method==='open_game'){
    const parsed=parseGames(args.pgn);if(parsed.length!==1||parsed[0].error)throw new Error('Invalid game');
    if(ctrl.dirty){
     // A native game switch must not discard unsaved analysis. Open a new visible owner window instead.
     const tabId=newTabId('mcp-game'),headers=parsed[0].game.headers;
     const title=`${headers.White??'?'} – ${headers.Black??'?'}`;
     await api.post('/api/window',{origin:location.origin,tab:{id:tabId,kind:'game',title,...(args.source?{source:args.source}:{pgn:args.pgn})}});
     return {ok:true,openedTabId:tabId,preservedUnsaved:true};
    }
    ctrl.load(parsed[0].game);onOpen(args.source??undefined);return {ok:true};
   }
   if(method==='save_as'){
    const v=ctrl.version,pgn=ctrl.pgn();const saved=await api.post<{id:number}>(`/api/mcp-board/db/${encodeURIComponent(args.dbId)}/save-copy`,{pgn});
    if(ctrl.version!==v)throw new Error('Copy was saved but the window changed during saving');
    ctrl.markSaved();onOpen({dbId:args.dbId,gameId:saved.id});return {result:'added',uri:`db://${args.dbId}/${saved.id}`};
   }
   if(method==='save_game'){
    if(!source||baseline===null)throw new Error('Game has no verified saved source');
    const v=ctrl.version,pgn=ctrl.pgn();
    const saved=await api.post<{pgn:string}>(`/api/mcp-board/db/${encodeURIComponent(source.dbId)}/game/${source.gameId}`,{pgn,expected:baseline});
    baseline=saved.pgn;
    if(ctrl.version!==v)throw new Error('Game changed during save');ctrl.markSaved();
    return {result:'updated',uri:`db://${source.dbId}/${source.gameId}`, ...(args.includePgn ? {pgn} : {})};
   }
   throw new Error('Unsupported command');
  }
  void (async()=>{
   try{
    await api.get('/api/mcp-board/status');
    if(source){const v=ctrl.version;const stored=await readStored();if(v===ctrl.version && stored?.pgn===writeGame(ctrl.game,{maxLine:0}))baseline=stored.pgn;}
    if(done)return;
    off=onServerEvent('mcp-board-command',(c:any)=>{
     if(c.sid!==sid)return;
     void run(c.method,c.args??{}).then(result=>api.post('/api/mcp-board/reply',{id:c.id,sid,result})).catch(e=>api.post('/api/mcp-board/reply',{id:c.id,sid,error:mcpText(String(e?.message??e),language())})).catch(()=>{});
    });
    await heartbeat();timer=setInterval(heartbeat,1000);
   }catch{/* MCP test backend is disabled */}
  })();
  return ()=>{done=true;sendHeartbeatRef.current=()=>{};off();if(timer)clearInterval(timer);};
 },[ctrl,tabId,active,loaded,source?.dbId,source?.gameId,onOpen]);
}
