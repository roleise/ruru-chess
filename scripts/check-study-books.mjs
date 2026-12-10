import {bookGraphFingerprint} from './book-graph.mjs';
// Real-book regression inputs stay outside git. No personal database is opened.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import {Router} from '../src/server/http.ts';
import {registerBooks} from '../src/server/books/import.ts';
import {parseGames} from '../src/core/pgn.ts';
import {Position,F_NULL} from '../src/core/chess.ts';
const args=process.argv.slice(2),option=(name,fallback)=>{const i=args.indexOf(name);return i<0?fallback:args[i+1];};
const fixtures=option('--fixtures',process.env.RURU_STUDY_FIXTURES),out=option('--out',null);
if(!fixtures)throw Error('Use --fixtures <directory containing the local book-id.pdf files>');
if(out)fs.mkdirSync(out,{recursive:true});
const sourceScores=JSON.parse(fs.readFileSync(new URL('./study-source-scores.json',import.meta.url)));
const manifest=JSON.parse(fs.readFileSync(new URL('./study-book-cases.json',import.meta.url)));
const router=new Router();registerBooks(router,{});
const server=await router.listen(0,'127.0.0.1'),base=`http://127.0.0.1:${server.address().port}`,results=[];
const walk=n=>[n,...n.children.flatMap(walk)];
function anchors(book,range,data,games){
 const checks=[],check=(name,ok)=>checks.push({name,passed:Boolean(ok)});
 const prefix=s=>games.some(g=>g.mainline().map(n=>n.san).slice(0,s.split(' ').length).join(' ')===s);
 const placement=s=>games.some(g=>g.root.fen.split(' ')[0]===s);
 const id=book+'-'+range.join('-');
 for(const [i,score]of (sourceScores[id]??[]).entries())check('source score '+(i+1),prefix(score));
 if(id==='king-35-37')check('complete printed opening',prefix('e4 e5 Nf3 Nc6 Bc4 Bc5 b4 Bxb4 c3 Ba5 d4 exd4 O-O dxc3'));
 if(id==='king-70-72'){check('all nine diagrams',data.stats?.diagrams===9&&games.length===9);check('pawn g2',placement('8/p5b1/6kp/6p1/5p2/6B1/P4PPP/6K1'));}
 if(id==='hertan-12-16')check('forcing fragment retained',prefix('e6 O-O Rxc5 Rxc5 exd7 Rxg5'));
 if(id==='silicon-198-201')check('independent 52.c5',games.some(g=>walk(g.root).some(n=>n.san==='c5'&&n.parent?.fen.split(' ')[5]==='52'&&n.parent.fen.split(' ')[1]==='w')));
 if(id==='workbook-299-302')for(const n of [183,184,185,186])check('exercise '+n,data.games.some(g=>g.title.includes(String(n))));
 if(id==='rozman-449-452')check('sparse page-452 board',placement('7K/8/8/5Q2/8/8/3pk3/8'));
 if(id==='endings-9-12')check('full queen mate',prefix('Qc3 Ke4 Kb7 Kd5 Kc7 Ke4 Kd6 Kf4 Qd3 Kg5 Ke5 Kg4 Qe3 Kh5 Kf5 Kh4 Qd3 Kh5 Qh3#'));
 if(id==='course-77-80')check('complete opening mate',prefix('e4 e5 Nf3 Nc6 Bc4 f6 Nh4 g5 Qh5+ Ke7 Nf5#'));
 if(id==='polgar-80-83')check('printed mate',prefix('Qa4+ Qa5 Qxa5#'));
 if(id==='polgar-320-323')for(const move of ['Kxg1','Nxf3'])check('linked solution '+move,games.some(g=>g.root.children.some(n=>n.san===move)));
 if(id==='capa-15-18')check('prose negative control',games.length===0);
 if(id==='capa-60-63'){check('French opening from printed table',prefix('e4 e6 d4 d5 Nc3 Bb4 exd5 exd5 Bd3 Nc6'));check('four game boundaries',games.filter(g=>g.root.children.length).length>=4);}
 if(id==='harding-30-33'){check('first independent opening',prefix('e4 c5 Nf3 d6 d4 cxd4'));check('second independent opening',prefix('e4 e5 Nf3 Nc6 Bc4 Bc5'));}
 if(id==='kotov-25-28')check('correct turn, number and printed fragment',games.some(g=>g.root.fen.split(' ')[1]==='b'&&g.root.fen.split(' ')[5]==='12'&&g.mainline().slice(0,3).map(n=>n.san).join(' ')==='Rd8 Nf1 d5'));
 if(id==='kotov-25-28'){
  const euwe=games.find(g=>g.root.fen.startsWith('3q1r2/p4p1k'));
  check('actual 22.a3 with recommended siblings retained',euwe?.root.children[0]?.san==='a3'&&['b3','Rxe6'].every(s=>euwe.root.children.some(n=>n.san===s)));
 }
 if(id==='kotov-80-83'){
  const reti=games.find(g=>g.root.fen.startsWith('r5k1/1N3pp1/5n2')),
   rc4=reti?.mainline().find(n=>n.san==='Rc4'),refuted=rc4?.children.find(n=>n.san==='Nxd2');
  check('Reti refutation stays on its own branch',refuted?.children.some(n=>n.san==='Nxd2')&&!refuted?.children.some(n=>n.san==='Bg2'));
  check('inline mate is represented on the source variation',games.some(g=>walk(g.root).some(n=>n.san==='Nb6#'&&Position.fromFen(n.fen).isCheckmate())));
  for(let n=175;n<=182;n++)check('unsolved exercise '+n,games.some(g=>new RegExp('^'+n+'(?:\\s|$)').test(g.headers.Event??'')&&g.root.children.length===0));
 }
 if(id==='fischer-50-53')check('opening figurines',prefix('e4 c5 Nf3 e6 d4 cxd4 Nxd4 a6 c4 Qc7'));
 if(id==='woodpecker-80-83'){const g=games.find(g=>g.root.fen.split(' ')[5]==='9'),n=g?.root.children.find(n=>n.san==='Nf3'),b=g?.root.children.find(n=>n.san==='Be3');check('printed sibling replies',n?.children.some(n=>n.san==='Bg4')&&b?.children.some(n=>n.san==='e5')&&!n?.children.some(n=>n.san==='e5'));}
 if(id==='woodpecker-550-553'){const expected=['Rc8','Bb4 Re2 Bc3','Bxf4 Bxb2 Rb1 Bg7','Bc3 c6 Nxb6 axb6 Rf2','Rxc3 Qxc3 Nc4 b5 Qa3 f6 Rc1','dxe5 Ng4 Qxa5 bxa5 Re1','f4'];check('seven printed mainlines',JSON.stringify(games.map(g=>g.mainline().map(n=>n.san).join(' ')))===JSON.stringify(expected));}
 return checks;
}
try{
 for(const book of manifest.books){
  const bytes=fs.readFileSync(path.join(fixtures,book.file)),sha256=crypto.createHash('sha256').update(bytes).digest('hex');
  if(sha256!==book.sha256)throw Error(`Input hash mismatch: ${book.id}`);
  const upload=await fetch(base+'/api/book/pdf-session?name='+encodeURIComponent(book.name),{method:'POST',headers:{'Content-Type':'application/pdf'},body:bytes});const session=await upload.json();if(!upload.ok)throw Error(JSON.stringify(session));
  try{for(const test of manifest.cases.filter(c=>c.book===book.id)){
   console.error('Checking',book.id,test.range.join('-'));
   const response=await fetch(base+`/api/book/pdf-session/${session.sid}/pages`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({from:test.range[0],to:test.range[1],movesOnly:false})});const data=await response.json(),games=[],errors=[];let nodes=0,nulls=0;
   for(const g of data.games??[])for(const parsed of parseGames(g.pgn)){if(parsed.error)errors.push('PGN: '+parsed.error);games.push(parsed.game);for(const n of walk(parsed.game.root)){if(!n.parent)continue;nodes++;if(n.move&F_NULL){nulls++;continue;}if(!Position.fromFen(n.parent.fen).legalMoves().includes(n.move))errors.push('Illegal '+n.san);}}
   if(!response.ok)errors.push('HTTP '+response.status);if(nodes<(test.minNodes??0))errors.push('Previously retained nodes missing');
   const graphSha256=bookGraphFingerprint(games);if(test.graphSha256&&graphSha256!==test.graphSha256)errors.push('Previously accepted move tree changed');
   const checks=anchors(book.id,test.range,data,games);for(const c of checks)if(!c.passed)errors.push(c.name);
   const row={book:book.id,name:book.name,range:test.range,sha256,graphSha256,nodes,nullMoves:nulls,games:games.length,stats:data.stats,recognition:data.recognition,checks,errors,passed:errors.length===0};results.push(row);
   if(out){fs.writeFileSync(path.join(out,`${book.id}-${test.range.join('-')}-response.json`),JSON.stringify(data,null,2));fs.writeFileSync(path.join(out,'results.json'),JSON.stringify(results,null,2));}
   console.log(JSON.stringify({book:row.book,range:row.range,nodes,passed:row.passed,errors}));
  }}finally{await fetch(base+`/api/book/pdf-session/${session.sid}/close`,{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'});}
 }
}finally{server.closeAllConnections();server.close();}
if(results.some(r=>!r.passed))process.exitCode=1;
