import {expect,it} from 'vitest';
import {parseGame} from '../src/core/pgn.ts';
import {normalizeBookText,tokenize,parseBook} from '../src/core/bookparse.ts';
import {hasGermanPieceNotation} from '../src/core/booknotation.ts';
import {recoverOcrMoveRows,isBoardCoordinate,type Paragraph} from '../src/server/books/pdf.ts';
import {mergeStudyGames} from '../src/server/books/studymerge.ts';
import {borderlessBoard,type Gray} from '../src/server/books/vision.ts';
import {annotateDiagrams,type Item} from '../src/server/books/diagrams.ts';
const game=(text:string)=>{const r=parseGame(text);if(r.error)throw Error(r.error);return r.game;};
it('adds an independent endgame even when a later opening succeeded',()=>{
 const opening=game('1.e4 e5 2.Nf3 Nc6 *');
 const end=game('[SetUp "1"]\n[FEN "7k/8/6K1/8/8/8/8/1Q6 w - - 0 52"]\n52.Qb8# *');
 expect(mergeStudyGames([opening],[end]).games).toHaveLength(2);
});
it('keeps the complete digital game when an image fragment repeats its continuation',()=>{
 const full=game('1.e4 e5 2.Nf3 Nc6 3.Bb5 a6 4.Ba4 Nf6 5.O-O Be7 6.Re1 b5 7.Bb3 d6 *');
 const crop=game('[SetUp "1"]\n[FEN "r1bqk2r/1pppbpp1/p1n2n2/4p3/B3P3/5N2/PPPP1PPP/RNBQ1RK1 w kq - 0 6"]\n6.Re1 b5 7.Bb3 d6 *');
 const out=mergeStudyGames([full],[crop]);expect(out.games).toHaveLength(1);expect(out.games[0].mainline()).toHaveLength(14);
});
it('merges a genuine additional legal variation without losing digital comments',()=>{
 const base=game('1.e4 {keep this} e5 2.Nf3 *'),extra=game('1.e4 e5 (1...c5) 2.Nf3 *');
 const out=mergeStudyGames([base],[extra]);expect(out.games).toHaveLength(1);
 expect(out.games[0].root.children[0].comment).toBe('keep this');expect(out.games[0].root.children[0].children.map(n=>n.san)).toEqual(['e5','c5']);
});
it('does not merge unrelated openings or a different short diagram example',()=>{
 expect(mergeStudyGames([game('1.e4 e5 *')],[game('1.d4 d5 *')]).games).toHaveLength(2);
 const other=game('[SetUp "1"]\n[FEN "7k/8/8/8/8/8/4P3/K7 w - - 0 1"]\n1.e4 *');
 expect(mergeStudyGames([game('1.e4 e5 *')],[other]).games).toHaveLength(2);
});
it('joins only known figurines to complete numbered and unnumbered SAN',()=>{
 expect(normalizeBookText('1.♖ a1 ♖ xa2 2.♕ b3+')).toBe('1.Ra1 Rxa2 2.Qb3+');
 expect(normalizeBookText('The ♖ is a rook.')).toBe('The R is a rook.');
});
it('repairs malformed OCR ellipses only for move prefixes',()=>{
 const ts=tokenize([{text:'1.... e5 2.… Nc6 .4 ... Bxb4',main:true,ocr:true}]).filter(t=>t.k==='move');
 expect(ts.map(t=>[t.num,t.black,t.san])).toEqual([[1,true,'e5'],[2,true,'Nc6'],[4,true,'Bxb4']]);
});
it('promotes only an independently legal printed opening chain of OCR move rows',()=>{
 const p=(text:string):Paragraph=>({page:1,indent:0,heading:false,caption:false,runs:[{text,main:false}],text,ocr:true});
 const ps=recoverOcrMoveRows(['1.e4','1.... e5','2.Nf3','2.… Nc6'].map(p));expect(ps.every(p=>p.runs[0].main)).toBe(true);
 expect(recoverOcrMoveRows(['1.e4','1...e4','2.Nf3','2...Nc6'].map(p)).every(p=>!p.runs[0].main)).toBe(true);
});
it('does not turn a prose pawn route into a guessed king move',()=>{
 expect(tokenize([{text:'Der Bauer geht von f5 nach f4.',main:false,ocr:true}]).filter(t=>t.k==='move')).toEqual([]);
});
it('recognizes clear German piece notation without a knight letter, but not mixed English',()=>{
 expect(hasGermanPieceNotation('Die Dame und der Läufer: 1.e4 e5 2.Lc4 Lc5 3.Dh5 Df6')).toBe(true);
 expect(hasGermanPieceNotation('The queen: 1.Bc4 Bc5 2.Qh5 Qf6. Dd4 Lc4')).toBe(false);
});
it('finds an embedded borderless 8x8 board but rejects stripes and flat images',()=>{
 const image=(pattern:(r:number,c:number)=>number):Gray=>({w:320,h:320,px:Uint8Array.from({length:320*320},(_,i)=>pattern(Math.floor(i/320/40),Math.floor(i%320/40)))});
 expect(borderlessBoard(image((r,c)=>(r+c)%2?125:230))).not.toBeNull();
 expect(borderlessBoard(image((r)=>r%2?125:230))).toBeNull();expect(borderlessBoard(image(()=>230))).toBeNull();
});
it('keeps a large three-digit diagram label and masks only actual board coordinates',()=>{
 const b:Item={str:'',x:100,y:500,w:160,size:20,font:'#diagram',diagram:{placement:'7k/8/8/8/8/8/8/K7',id:0,turn:null,label:null,caption:''}};
 const label:Item={str:'184',x:70,y:495,w:22,size:8,font:'ocr'};
 annotateDiagrams([b],[label]);expect(b.diagram).toMatchObject({label:'184',labelExplicit:true});
 expect(isBoardCoordinate({str:'8',x:88,y:484,w:5,size:7,font:'ocr'},[b])).toBe(true);
 expect(isBoardCoordinate({...label,str:'1.'},[b])).toBe(false);
});
it('accepts explicit right-reply alternatives and OCR commas/check-word joins',()=>{
 const ps=[{page:1,indent:0,heading:false,caption:false,runs:[{text:'1.e4 e5 2.Nf3 Nc6',main:true}],text:'1.e4 e5 2.Nf3 Nc6'},
 {page:1,indent:0,heading:false,caption:false,runs:[{text:'After 1.e4 the right reply was 1...c5!',main:false}],text:'After 1.e4 the right reply was 1...c5!'}];
 const ts=tokenize([{text:'1...., Kxg7 2.Qxd4+folgt',main:true,ocr:true}]).filter(t=>t.k==='move');
 expect(ts.map(t=>[t.num,t.black,t.san])).toEqual([[1,true,'Kxg7'],[2,false,'Qxd4']]);
 // The actual alternative must remain an explicit legal branch, not a guessed reply.
 const r=parseBook(ps,{title:'Synthetic',author:''});expect(r.games[0].root.children[0].children.map(n=>n.san)).toContain('c5');
});
it('keeps a legal OCR opening intact across a false prose heading and reversed move-row fields',()=>{
 const p=(text:string,heading=false):Paragraph=>({page:1,indent:0,heading,caption:false,runs:[{text,main:false}],text,ocr:true});
 const input=['1.e4','1...e5','2.Nf3','2...Nc6','3.Bc4','3...Bc5','4.b4'].map(t=>p(t));
 input.push(p('Black can capture',true),...['4...Bxb4','5.c3','Ba5 5. ***','6.d4','6...exd4','7.O-O','7...dxc3'].map(t=>p(t)));
 const recovered=recoverOcrMoveRows(input);expect(recovered[7].heading).toBe(false);expect(recovered[10].text).toBe('5...Ba5');
 const r=parseBook(recovered,{title:'Synthetic',author:''});expect(r.games).toHaveLength(1);expect(r.games[0].mainline().map(n=>n.san)).toEqual(['e4','e5','Nf3','Nc6','Bc4','Bc5','b4','Bxb4','c3','Ba5','d4','exd4','O-O','dxc3']);
 const bad=recoverOcrMoveRows([...input.slice(0,10),p('Ba4 5. ***')]);expect(bad[10].text).toBe('Ba4 5. ***');
});
it('corrects a weak scan glyph only with three independent high-confidence pawn templates',async()=>{
 const {corroborateScanPawns}=await import('../src/server/books/scanconsensus.ts');
 const cell=(v:number)=>({dark:true,sharp:Float32Array.from([v,v,v,v]),bg:0,contrast:.3,occ:true});
 const placement=(p:string)=>`8/8/8/8/8/8/6${p}1/8`;
 const setup=(confidence=.65,templates=3)=>{
  const cells=Array.from({length:templates+1},(_,i)=>Array.from({length:64},()=>cell(i*.01)));
  const fixed=new Map(cells.map((_,i)=>[i,placement(i?'P':'N')]));
  const candidates=new Map(cells.map((_,i)=>[i,Array.from({length:8},()=>Array.from({length:8},()=>[{piece:i?'P':'N',probability:i?.96:confidence}]))]));
  return {cells,fixed,candidates};
 };
 const a=setup();corroborateScanPawns(a.cells,a.fixed,a.candidates);expect(a.fixed.get(0)).toBe(placement('P'));
 const b=setup(.95);corroborateScanPawns(b.cells,b.fixed,b.candidates);expect(b.fixed.get(0)).toBe(placement('N'));
 const c=setup(.65,2);corroborateScanPawns(c.cells,c.fixed,c.candidates);expect(c.fixed.get(0)).toBe(placement('N'));
 const d=setup();d.cells[0][54]=cell(.5);corroborateScanPawns(d.cells,d.fixed,d.candidates);expect(d.fixed.get(0)).toBe(placement('N'));
});
