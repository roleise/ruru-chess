import test from 'node:test';
import assert from 'node:assert/strict';
import {executeComposite,resolveDatabase,vocabularyScore} from '../mcp/composite-tools.mjs';
const dbs=[{id:'db-1',title:'Mega Database 2027',available:true},{id:'db-2',title:'Mega Database 2025',available:true},{id:'db-3',title:'My Games',available:true},{id:'db-4',title:'Offline',available:false}];
test('database aliases are deterministic and ambiguous names never select a database',()=>{
 assert.equal(resolveDatabase(dbs,'Sample Games').id,'db-1');assert.equal(resolveDatabase(dbs,'Mega Datenbank 2027').id,'db-1');assert.throws(()=>resolveDatabase(dbs,'Mega'),/nicht eindeutig/);assert.throws(()=>resolveDatabase(dbs,'Offline'),/nicht verfügbar/);
});
test('partie ID opens the exact URI and checks the actual game before reporting data',async()=>{
 const calls=[];let s={id:'s',dbId:'db-3',active:true,gameUri:'db://db-3/2'};
 const invoke=async(n,a)=>{calls.push([n,a]);if(n==='list_databases')return dbs;if(n==='list_sessions')return [s];if(n==='open_game'){s={...s,gameUri:a.uri,dbId:'db-1'};return true;}if(n==='get_position')return {mainlineLength:25,ply:0,gameInfo:{standard:{White:'A',Black:'B',Result:'*'},extra:{ECO:'C53'}}};throw Error(n);};
 const r=await executeComposite('get_game_by_id',{database:'Sample Games',gameId:1},invoke);assert.equal(r.gameUri,'db://db-1/1');assert.equal(r.halfmoves,25);assert.equal(r.result,'*');assert.deepEqual(calls.map(c=>c[0]),['list_databases','list_sessions','open_game','list_sessions','get_position']);assert.equal(calls[2][1].uri,'db://db-1/1');
 await assert.rejects(executeComposite('get_game_by_id',{gameId:0},invoke),/Ungültige Zahl/);
});
test('no stale game result if opening did not select the specified URI',async()=>{
 await assert.rejects(executeComposite('get_game_by_id',{database:'Sample Games',gameId:1},async n=>n==='list_databases'?dbs:n==='list_sessions'?[{id:'s',gameUri:'db://db-3/2',dbId:'db-3'}]:true),/verifiziert/);
});
test('common informal language is mapped to the relevant functions',()=>{
 for(const [name,q] of [['get_current_game','Was ist auf dem Brett?'],['get_game_by_id','welches Spiel Nummer 1'],['search_database_games','Spiele von Carlsen'],['valid_moves','Wohin darf mein Springer?']])assert.ok(vocabularyScore(name,q)>0, q);
});

test('informal player name resolves to the exact database spelling before search',async()=>{
 const calls=[];const s={id:'s',dbId:'db-1',gameMode:'library'};
 const result=await executeComposite('search_database_games',{database:'Sample Games',player:'Saduleto',year:1590,limit:5},async(n,a)=>{calls.push([n,a]);if(n==='list_databases')return dbs;if(n==='list_sessions')return [s];if(n==='search_players')return {rows:[{name:'Saduleto, Giovanni',count:2}]};if(n==='search_games')return {total:2,rows:[]};throw Error(n);});
 assert.equal(result.total,2);assert.deepEqual(calls.at(-1),['search_games',{player:'Saduleto, Giovanni',dateFrom:'1590',dateTo:'1590',limit:5,sessionId:'s'}]);
});

test('compact search rows use named halfmove fields and distinguish PGN unknown result',async()=>{
 const result=await executeComposite('search_database_games',{database:'Sample Games'},async(n)=>n==='list_databases'?dbs:n==='list_sessions'?[{id:'s',dbId:'db-1',gameMode:'library'}]:{total:1,columns:['uri','white','result','whiteElo','plies'],rows:[['db://db-1/1','A','*',2400,40]]});
 assert.equal(result.rows[0].halfmoves,40);assert.equal(result.rows[0].whiteElo,2400);assert.match(result.rows[0].resultDe,/unbekannt/);assert.match(result.tableDe,/A \| – \| – \| Ergebnis unbekannt.*\| – \| 40 \|/);assert.doesNotMatch(result.tableDe,/2400/);
});

test('current game with a square queries legal moves without changing the board',async()=>{
 const calls=[];const r=await executeComposite('get_current_game',{square:'e2'},async(n,a)=>{calls.push(n);return n==='list_databases'?dbs:n==='list_sessions'?[{id:'s',dbId:'db-1',gameUri:'db://db-1/1'}]:n==='get_position'?{mainlineLength:25,ply:0,gameInfo:{standard:{Result:'*'}},positionFacts:{status:'ongoing',inCheck:false}}:[{san:'e3'},{san:'e4'}];});
 assert.deepEqual(calls,['list_databases','list_sessions','get_position','valid_moves']);assert.equal(r.legalMoves.length,2);assert.equal(r.positionFacts.status,undefined);assert.equal(r.result,'*');
});

import {readFileSync} from 'node:fs';
import {chessVocabulary} from '../mcp/chess-vocabulary.mjs';
import {lookupTools} from '../mcp/unified-stdio.mjs';
test('all 63 native and four combined tools have informal vocabulary; common requests rank correctly',()=>{
 const contract=JSON.parse(readFileSync(new URL('../mcp/tool-input-contract.json',import.meta.url)));
 const native=new Map(Object.entries(contract).map(([name,inputSchema])=>[name,{name,inputSchema,description:name}]));
 assert.equal(Object.keys(contract).length,63);assert.equal(Object.keys(chessVocabulary).length,67);for (const name of Object.keys(contract)) {
  const minimum = { show_help: 3, read_help: 4, promote_transposition: 4 }[name] ?? 5;
  assert.ok(chessVocabulary[name].length >= minimum, name);
 }assert.ok(Object.values(chessVocabulary).flat().length>=500);
 const cases={'Was ist auf dem Brett?':'get_current_game','Wie viele Spiele sind eigentlich in der Megabase?':'get_database_summary','Zeige mir ein paar Spiele von Saduleto':'search_database_games','Öffne Spiel Nummer 1':'get_game_by_id','Wohin darf mein Pferd auf e2?':'get_current_game','Zeig mir den Anfang':'go_to_start','Geh einen Zug zurück':'previous_move','Blättere einen Zug weiter':'next_move','Zeig mir die Endstellung':'go_to_end','Was sagt Stockfish?':'get_analysis','Lass Stockfish rechnen':'start_kibitzer','Hör bitte auf zu rechnen':'stop_kibitzer','Wie viele Engines sind installiert?':'list_engines','Biete remis an':'offer_draw','Ich gebe auf':'resign','Schreibe bitte einen Kommentar zum Zug':'set_comment','Welche Bibliotheken gibt es hier?':'list_databases','Hole neue Spiele vom Konto':'sync_source','Was war an diesem Zug falsch?':'get_game_segment','Mach die Nebenvariante zur Hauptvariante':'promote_variation','Füge eine PGN zur Datenbank hinzu':'import_file','Ist diese FEN gültig?':'validate_fen','Mach ein Diagramm':'render_diagram_svg'};
 for(const [phrase,expected] of Object.entries(cases))assert.equal(lookupTools(native,phrase).tools[0]?.name,expected,phrase);
 for(const name of Object.keys(contract))assert.equal(lookupTools(native,name).tools[0]?.name,name);
 for (const [phrase, name] of [
   ['Δείξε την τρέχουσα θέση', 'get_position'],
   ['Ανάγνωση βοήθειας', 'read_help'],
   ['Άνοιξε τη βοήθεια', 'show_help'],
   ['Προώθηση μετάθεσης στην κύρια γραμμή', 'promote_transposition'],
   ['List available engines', 'list_engines']
 ]) assert.equal(lookupTools(native,phrase).tools[0]?.name,name,phrase);
});

test('navigation uses verified native path keys and distinguishes fullmove and halfmove',async()=>{
 const pgn='[Result "*"]\n\n1. e4 e5 2. Nf3 Nc6 3. Bb5 a6 *';const moves=['e4','e5','Nf3','Nc6','Bb5','a6'].map((san,i)=>({san,ply:i+1,pathKey:'native-'+(i+1)}));let ply=0;let path;
 const invoke=async(n,a)=>{if(n==='list_databases')return dbs;if(n==='list_sessions')return [{id:'s',dbId:'db-1',gameUri:'db://db-1/1'}];if(n==='get_position')return {pgn,moves,mainlineLength:6,ply,turn:ply%2?'b':'w',gameInfo:{standard:{Result:'*'}}};if(n==='go_to_move'){path=a.pathKey;ply=Number(path.split('-')[1]);return true;}throw Error(n);};
 const full=await executeComposite('get_current_game',{navigate:{number:2,unit:'fullmove',side:'black'}},invoke);assert.equal(path,'native-4');assert.equal(full.cursorHalfmove,4);assert.equal(full.completeFullMovePairs,3);
 const half=await executeComposite('get_current_game',{navigate:{number:2,unit:'halfmove'}},invoke);assert.equal(path,'native-2');assert.equal(half.cursorHalfmove,2);assert.equal(half.navigation.side,'Schwarz');
});


test('ambiguous and unresolved player searches identify the affected parameter without guessing',async()=>{
 const s={id:'s',dbId:'db-1',gameMode:'library'};
 const invoke=async(n,a)=>{if(n==='list_databases')return dbs;if(n==='list_sessions')return [s];if(n==='search_players')return {rows:a.prefix==='A'?[{name:'A'}]:a.prefix==='B'?[{name:'B, One'},{name:'B, Two'}]:[]};throw Error('Search must stop before execution: '+n);};
 const ambiguous=await executeComposite('search_database_games',{database:'Sample Games',player:'A',opponent:'B'},invoke);
 assert.equal(ambiguous.ambiguousField,'opponent');assert.equal(ambiguous.needsClarification,true);assert.equal(ambiguous.ambiguousPlayer,'B');
 const absent=await executeComposite('search_database_games',{database:'Sample Games',player:'Unknown'},invoke);
 assert.equal(absent.unresolvedField,'player');assert.equal(absent.total,0);assert.deepEqual(absent.rows,[]);
});
