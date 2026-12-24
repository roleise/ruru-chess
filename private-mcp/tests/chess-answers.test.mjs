import test from 'node:test';
import assert from 'node:assert/strict';
import {readIntent,normalizeCalls,finalAnswer,unpack} from '../mcp/chess-answers.mjs';
import {turn} from '../mcp/chess-chat.mjs';
import {DatabaseSync} from 'node:sqlite';
import {searchGames} from '../mcp/search.ts';

const tools=['getGameSegment','searchDatabaseGames','callChessTool'].map(t=>({function:{name:'mcp__ruruchess__'+t+'_abcdef123456'}}));
const proposed=(args)=>({function:{name:tools[1].function.name,arguments:JSON.stringify(args)}});
const id='a'.repeat(32);
const player='Capablanca, Jose Raul';
const rows=[1,2,3].map(n=>({uri:'db://example/'+n,white:'A',black:'B',halfmoves:n,resultDe:'Remis'}));
test('column labels do not impose two color filters or split a full name',()=>{
  const intent=readIntent('Zeige zwei Partien des Schachspielers Capablanca, Jose Raul aus Mega Database 2027, mit Weiß, Schwarz, Datum, Ergebnis und Halbzügen.');
  const calls=normalizeCalls(intent,[proposed({player:'Capablanca',opponent:'Jose Raul',color:'white',limit:30}),proposed({color:'black'})],tools,id);
  assert.equal(calls.length,1);
  assert.deepEqual(JSON.parse(calls[0].function.arguments),{player,limit:2});
  const answer=finalAnswer(intent,[{rows,total:42}]);
  assert.equal(answer.split('\n').length,4);
  assert.ok(!answer.includes('ECO'));
});
test('explicit color and per-color counts are distinct',()=>{
  const single=readIntent('Finde zwei Partien von A als Schwarz.');
  assert.deepEqual(single.colors,['black']);
  const each=readIntent('Zeige je zwei Partien von A als Weiß und als Schwarz.');
  const calls=normalizeCalls(each,[proposed({player:'A'})],tools,id);
  assert.deepEqual(calls.map(c=>JSON.parse(c.function.arguments).color),['white','black']);
  assert.ok(calls.every(c=>c.id.startsWith('call_'+id+'_')));
  assert.equal(finalAnswer(each,[{rows:rows.slice(0,2)},{rows:rows.slice(1)}]).split('\n').filter(l=>l.startsWith('| A |')).length,3);
});
test('an ambiguous player is terminal and does not issue another model request',()=>{
  const text='Finde zwei Partien von Capablanca in Mega Database 2027.';
  assert.equal(readIntent('Finde Partien von Capablanca in Mega Database 2027.').player,'Capablanca');
  assert.equal(readIntent('Welches Werkzeug passt zu „Finde zwei Partien von Capablanca“?'),null);
  const calls=normalizeCalls(readIntent(text),[proposed({player,limit:20})],tools,id);
  assert.equal(JSON.parse(calls[0].function.arguments).player,'Capablanca');
  const data={ambiguousPlayer:'Capablanca',needsClarification:true,candidates:[player,'Capablanca, Joanilton']};
  const body={tools,messages:[{role:'user',content:text},{role:'assistant',tool_calls:calls},{role:'tool',tool_call_id:calls[0].id,content:JSON.stringify({content:[{type:'text',text:JSON.stringify(data)}]})}]};
  const result=turn(body);
  assert.match(result.answer,/Welchen Spieler/);
  assert.match(result.answer,/Joanilton/);
  assert.equal(turn({...body,messages:[...body.messages,{role:'user',content:'Hallo'}]}),null);
  const next=turn({...body,messages:[...body.messages,{role:'assistant',content:result.answer},{role:'user',content:'2'}]});
  assert.equal(next.intent.selection.player,'Capablanca, Joanilton');
  assert.equal(next.intent.limit,2);
});
test('move rows bind ply, full move, side and SAN, independent of comment text',()=>{
  const intent=readIntent('Lies die Halbzüge 2 bis 4 mit Stockfish.');
  const moves=['d5','c4','dxc4'].map((sanDe,i)=>({ply:i+2,move:i?2:1,side:i===1?'Weiß':'Schwarz',sanDe,commentDe:'Kommentar d5'}));
  const result={requestedUnit:'halfmove',requestedRange:[2,4],moves,engine:{name:'Stockfish'}};
  const resultText=finalAnswer(intent,[result]);
  assert.match(resultText,/\| 2 \| 1\.\.\. \| Schwarz \| d5 \|/);
  assert.match(resultText,/\| 3 \| 2\. \| Weiß \| c4 \|/);
  assert.match(resultText,/\| 4 \| 2\.\.\. \| Schwarz \| dxc4 \|/);
  assert.match(finalAnswer(intent,[{...result,moves:moves.slice(1)}]),/nicht eindeutig/);
  assert.match(finalAnswer(intent,[{...result,moves:[moves[0],moves[0],moves[2]]}]),/nicht eindeutig/);
  assert.equal(readIntent('Zeige Vollzüge 2 bis 4.').args.unit,'fullmove');
});
test('other tools, write requests and ordinary chats are not intercepted',()=>{
  for (const text of ['Speichere zwei Partien von A','Kommentiere die Halbzüge 2–4 und speichere sie','Welche Engines sind installiert?','Gehe zu Halbzug 4']) assert.equal(readIntent(text),null);
  assert.equal(turn({messages:[{role:'user',content:'Zeige zwei Partien von A'}],tools:[]}),null);
  assert.deepEqual(unpack([{type:'text',text:'{"rows":[]}'}]),{rows:[]});
});

test('indexed player preselection preserves the exact name, color, result and order',()=>{
  const db=new DatabaseSync(':memory:');
  try {
    db.exec("CREATE TABLE players(id INTEGER PRIMARY KEY,name TEXT); CREATE TABLE games(id INTEGER PRIMARY KEY,white INTEGER,black INTEGER,flags INTEGER); CREATE INDEX games_white ON games(white); CREATE INDEX games_black ON games(black); INSERT INTO players VALUES(1,'A'),(2,'B'),(3,'a'),(4,'A'); INSERT INTO games VALUES(1,1,2,0),(2,2,4,0),(3,3,2,0),(4,2,1,256),(5,2,2,0)");
    const fixture={db,rows:ids=>ids.map(id=>db.prepare('SELECT g.id, w.name AS white,b.name AS black FROM games g JOIN players w ON w.id=g.white JOIN players b ON b.id=g.black WHERE g.id=?').get(id))};
    assert.deepEqual(searchGames(fixture,{player:'A'}).ids,[1,2]);
    assert.deepEqual(searchGames(fixture,{player:'A',color:'black',opponent:'B'}).ids,[2]);
    assert.deepEqual(searchGames(fixture,{player:'A',color:'white'}).ids,[1]);
    assert.deepEqual(searchGames(fixture,{player:'a'}).ids,[3]);
    assert.deepEqual(searchGames(fixture,{player:'B'}).ids,[1,2,3,5]);
    assert.deepEqual(searchGames(fixture,{}).ids,[1,2,3,5]);
  } finally {db.close();}
});
