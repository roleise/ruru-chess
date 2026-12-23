import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,writeFile,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {buildSemanticIndex,createSemanticSearch,corpus,corpusDigest,defaultEmbeddingModel} from '../mcp/semantic-tools.mjs';
import {lookupToolsSemantic,manualTools,validateInvocation,makeUnifiedCatalogue} from '../mcp/unified-stdio.mjs';
const native=new Map(['get_position','list_sessions','get_game_segment','get_games','sync_source','set_comment'].map(name=>[name,{name,description:name,inputSchema:{type:'object',properties:{}}}]));
test('exact names and decisive aliases never call the embedding backend',async()=>{
 let calls=0;const embed=async()=>{calls++;return new Map([['sync_source',.99]])};
 const result=await lookupToolsSemantic(native,'get_position',embed);assert.equal(result.tools[0].name,'get_position');assert.equal(result.matchMethod,'lexical');assert.equal(calls,0);
 const alias=await lookupToolsSemantic(native,'was ist auf dem brett',embed);assert.equal(alias.tools[0].name,'get_current_game');assert.equal(calls,0);
});
test('semantic discovery returns real schemas and preserves manual routing; failure falls back',async()=>{
 const result=await lookupToolsSemantic(native,'Neuer Satz ohne bekannte Wörter',async()=>new Map([['set_comment',.85],['sync_source',.6]]));
 assert.equal(result.tools[0].name,'set_comment');assert.equal(result.tools[0].invokeVia,'call_chess_write');assert.equal(result.firstCandidateDe,'Werkzeug: set_comment\nAufrufweg: call_chess_write');assert.ok(manualTools.has(result.tools[0].name));assert.equal(result.matchMethod,'semantic-hybrid');
 const fallback=await lookupToolsSemantic(native,'Wer sitzt auf welcher Seite?',async()=>{throw Error('offline')});assert.equal(fallback.matchMethod,'lexical-fallback');
});
test('local index persists validated normalized vectors and rejects corrupt, remote, or stale data',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'ruru-index-'));const indexFile=join(dir,'index.json');const config={indexFile,model:defaultEmbeddingModel,endpoint:'http://127.0.0.1:8000/v1/embeddings'};let lastInputs=[];
 const fetcher=async(url,request)=>{assert.equal(url,config.endpoint);lastInputs=JSON.parse(request.body).input;return {ok:true,json:async()=>({data:lastInputs.map((_,index)=>({index,embedding:[1,2,3]})).reverse()})};};
 try{
  const built=await buildSemanticIndex(config,{batchSize:64,fetcher});assert.equal(built.rows,corpus.length);assert.equal(built.corpusDigest,corpusDigest);const s=createSemanticSearch(config,{fetcher});const scores=await s('Wer spielt hier?');assert.equal(lastInputs.length,2);assert.ok(Math.abs(scores.get('get_current_game')-1)<1e-6);
  const data=JSON.parse(await readFile(indexFile,'utf8'));data.vectorDigest='invalid';await writeFile(indexFile,JSON.stringify(data));await assert.rejects(createSemanticSearch(config,{fetcher})('x'),/checksum/);
  data.vectorDigest='invalid';data.corpusDigest='old';await writeFile(indexFile,JSON.stringify(data));await assert.rejects(createSemanticSearch(config,{fetcher})('x'),/rebuilt/);
  await assert.rejects(buildSemanticIndex({...config,endpoint:'https://example.com/v1/embeddings'},{fetcher}),/local HTTP/);
 }finally{await rm(dir,{recursive:true,force:true});}
});

const allNames=Object.keys(JSON.parse(await readFile(new URL('../mcp/tool-input-contract.json',import.meta.url))));
const allNative=new Map(allNames.map(name=>[name,{name,description:name,inputSchema:{type:'object',properties:{}}}]));
test('specific action and object cues distinguish nearby or opposing tool meanings',async()=>{
 const cases=[
  ['Zähle den gesamten Bestand meiner Schachbibliothek','get_database_summary'],
  ['Wie viele Datenbanken sind vorhanden?','list_databases'],
  ['Finde Begegnungen des Großmeisters gegen seinen Rivalen','search_database_games'],
  ['Wo war der Patzer in den Zügen 7 bis 9?','get_game_segment'],
  ['Welche Seite sieht der Rechner im Vorteil?','get_analysis'],
  ['Die Rechnerei soll endlich ein Ende haben','stop_kibitzer'],
  ['Zeig den folgenden Einzelzug','next_move'],
  ['Schreib einen erklärenden Satz neben den Spielzug','set_comment'],
  ['Setz die Alternativlinie in den Hauptstamm','promote_variation'],
  ['Mach die Hauptvariante zur Nebenvariante','demote_variation'],
  ['Lade die Partien aus der PGN-Datei ein','import_file'],
  ['Hol die neu hinzugekommenen Lichess-Partien ab','sync_source'],
 ];
 for (const [query,expected] of cases){
  const result=await lookupToolsSemantic(allNative,query,async()=>new Map([['new_game',.99]]));
  assert.equal(result.tools[0].name,expected,query);
  assert.equal(result.matchMethod,'intent');
  assert.equal(result.tools[0].invokeVia,manualTools.has(expected)?'call_chess_write':expected==='get_game_segment'||expected==='get_database_summary'||expected==='search_database_games'?expected:'call_chess_tool');
 }
 const negated=await lookupToolsSemantic(allNative,'Bitte keine PGN importieren',async()=>new Map());
 assert.equal(negated.needsClarification,true);
 const ambiguous=await lookupToolsSemantic(allNative,'Starte und stoppe die Analyse',async()=>new Map([['start_kibitzer',.8],['stop_kibitzer',.7]]));
 assert.equal(ambiguous.needsClarification,true);
});
test('semantic uncertainty includes close competing scores and offline weak matches',async()=>{
 const result=await lookupToolsSemantic(allNative,'Unbekannte Wendung',async()=>new Map([['next_move',.686],['previous_move',.652]]));
 assert.equal(result.needsClarification,true);
 const fallback=await lookupToolsSemantic(allNative,'Unbekannte Wendung',async()=>{throw Error('offline')});
 assert.equal(fallback.needsClarification,true);
});
test('invalid names suggest a valid logical name without executing it or bypassing approval',()=>{
 assert.throws(()=>validateInvocation('call_chess_tool',{name:'mcp__ruruchess__getPosition_abcdef01234567',arguments:{}},allNative),/get_position über call_chess_tool/);
 assert.throws(()=>validateInvocation('call_chess_tool',{name:'setComment',arguments:{}},allNative),/set_comment über call_chess_write/);
 assert.throws(()=>validateInvocation('call_chess_tool',{name:'set_comment',arguments:{}},allNative),/Manuelle Freigabe/);
});

test('all 63 logical names bypass embeddings and retain their execution route',async()=>{
 const combined=['get_current_game','get_game_by_id','get_database_summary','search_database_games'];
 let calls=0;
 for(const name of [...allNames,...combined]){
  const result=await lookupToolsSemantic(allNative,name,async()=>{calls++;return new Map()});
  assert.equal(result.tools[0].name,name);
  assert.equal(result.needsClarification,false);
  assert.equal(result.tools[0].invokeVia,manualTools.has(name)?'call_chess_write':combined.includes(name)||name==='get_game_segment'?name:'call_chess_tool');
 }
 assert.equal(calls,0);
 const visible=makeUnifiedCatalogue(allNative);
 assert.equal(visible.length,8);
 assert.equal(visible.filter(tool=>tool.name==='call_chess_write').length,1);
});
