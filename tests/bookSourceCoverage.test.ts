import {expect,it} from 'vitest';
import {parseBook,type BookParagraph} from '../src/core/bookparse.ts';
import {grayOf,recoverMoveTableRows,linkQuestionPrompts,type Line} from '../src/server/books/pdf.ts';
import {annotateDiagrams,type Item} from '../src/server/books/diagrams.ts';
const p=(text:string,main=false):BookParagraph=>({page:1,indent:0,heading:false,caption:false,runs:[{text,main}],text});
it('keeps immediately printed replies with their explicit sibling move',()=>{
 const board={...p(''),diagram:{placement:'r1bqk2r/pp2ppbp/1nnp2p1/6B1/2PP4/2N5/PP3PPP/2RQKBNR',turn:'w' as const,label:null,caption:'',id:0}};
 const para=p('');para.runs=[{text:'9.d5 ',main:true},{text:'9.Nf3 Bg4; 9.Be3 e5 ',main:false},{text:'9...Ne5 10.Be2',main:true}];para.text=para.runs.map(r=>r.text).join('');
 const r=parseBook([board,para],{title:'test',author:'',trusted:()=>true,fixed:()=>true});const root=r.games[0].root;
 expect(root.children.find(n=>n.san==='Nf3')?.children.map(n=>n.san)).toEqual(['Bg4']);
 expect(root.children.find(n=>n.san==='Be3')?.children.map(n=>n.san)).toEqual(['e5']);
});
it('composites transparent PDF image pixels on white paper',()=>{
 expect([...grayOf({width:3,height:1,kind:3,data:Uint8Array.from([0,0,0,0,0,0,0,255,0,0,0,128])})!.px]).toEqual([255,0,127]);
});
it('reserves an above-board question before the preceding board can steal it',()=>{
 const board=(y:number,id:number):Item=>({str:'\u0001',x:100,y,w:160,size:20,font:'#diagram',diagram:{placement:'8/8/8/8/8/8/8/8',turn:null,label:null,caption:'',id}});
 const a=board(300,0),b=board(80,1),q:Item={str:'19. White to move. Choose a move.',x:100,y:110,w:160,size:10,font:'text'};
 annotateDiagrams([a,b],[q]);expect(a.diagram!.label).toBeNull();expect(b.diagram!.label).toBe('19');
});
it('carries a numbered exercise prompt across a page break',()=>{
 const question=p('20. White to move. Choose a move.');const board={...p(''),page:2,diagram:{placement:'8/8/8/8/8/8/8/8',turn:null,label:null,caption:'',id:0}};
 const r=linkQuestionPrompts([question,board]);expect(r[1].diagram!.label).toBe('20');expect(r[0].text).toBe('');
});
it('recovers explicit numbering for complete historical OCR table rows',()=>{
 const line={page:1,x:10,y:100,size:10,segs:[{text:'3 Kt—QB3 B-Kt5 (a)',x:10,end:150,font:'ocr'}]} as Line;
 recoverMoveTableRows([line]);expect(line.segs[0].text).toBe('3. Kt-QB3 B-Kt5 (a)');expect(line.segs[0].font).toBe('ocr-b');
});
it('splits ascending solutions without treating unrelated prose as a move list',()=>{
 const placement='rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR';
 const boards=[1,2,3].map(n=>({...p(''),diagram:{placement,turn:'w' as const,label:String(n),labelExplicit:true,caption:'',id:n}}));
 const head={...p('Solutions'),heading:true};const r=parseBook([...boards,head,p('1. Play 1.e4. 2. Play 1.d4. 3. Play 1.c4.')],{title:'test',author:'',trusted:()=>true,fixed:()=>true});
 expect(r.games.map(g=>g.root.children[0]?.san)).toEqual(['e4','d4','c4']);
});
it('never strips four numbered OCR game headings as a repeated running header',()=>{
 const ps=[1,2,3,4].flatMap(n=>[{...p('Game '+n),heading:true,ocr:true},{...p('1.e4 e5 2.Nf3 Nc6',true),ocr:true}]);
 expect(parseBook(ps,{title:'test',author:''}).games.filter(g=>g.root.children.length)).toHaveLength(4);
});
it('separates explicitly introduced independent openings instead of making them sibling variations',()=>{
 const a=p('The following short game shows a tactic: 1.e4 c5 2.Nf3 d6 3.d4 cxd4',true);
 const b=p('The next example shows another idea, after 1.e4 e5 2.Nf3 Nc6 3.Bc4 Bc5',true);
 const gs=parseBook([a,b],{title:'test',author:''}).games.filter(g=>g.root.children.length);
 expect(gs).toHaveLength(2);expect(gs.map(g=>g.mainline().slice(0,2).map(n=>n.san).join(' '))).toEqual(['e4 c5','e4 e5']);
});
it('keeps independently numbered games even when their printed openings are identical',async()=>{
 const {mergeStudyGames}=await import('../src/server/books/studymerge.ts');
 const ps=[1,2,3,4].flatMap(n=>[{...p('Game '+n),heading:true,ocr:true},{...p('1.e4 e5 2.Nf3 Nc6',true),ocr:true}]);
 const gs=parseBook(ps,{title:'test',author:''}).games.filter(g=>g.root.children.length);
 expect(mergeStudyGames([],gs).games).toHaveLength(4);
});
it('keeps an independent-game introduction connected to the opening in the next paragraph',()=>{
 const gs=parseBook([p('The following short game: 1.e4 c5 2.Nf3 d6 3.d4 cxd4',true),p('The next example demonstrates an attack.'),p('The critical position arose after 1.e4 e5 2.Nf3 Nc6 3.Bc4 Bc5',true)],{title:'test',author:''}).games.filter(g=>g.root.children.length);
 expect(gs).toHaveLength(2);expect(gs[1].mainline().slice(0,2).map(n=>n.san)).toEqual(['e4','e5']);
});
it('keeps the previous ending before an inline introduction to an independent opening',()=>{
 const gs=parseBook([p('1.e4 c5 2.Nf3 d6',true),p('3.d4 cxd4. The next example illustrates development: 1.e4 e5 2.Nf3 Nc6 3.Bc4 Bc5',true)],{title:'test',author:''}).games.filter(g=>g.root.children.length);
 expect(gs).toHaveLength(2);expect(gs[0].mainline().map(n=>n.san)).toEqual(['e4','c5','Nf3','d6','d4','cxd4']);
});
it('preserves a book-wide bare-numbering convention when an independent game is introduced',()=>{
 const text='The following short game: 1 e4 e5 2 Nf3 Nc6 3 Bb5 a6 4 Ba4 Nf6 5 O-O Be7 6 Re1 b5 7 Bb3 d6 8 c3 O-O 9 h3 Nb8 10 d4 Nbd7 11 c4 c6 12 cxb5 axb5 13 Nc3 Bb7 14 Bg5 b4 15 Nb1 h6 16 Bh4 c5 17 dxe5 Nxe4 18 Bxe7 Qxe7 19 exd6 Qf6 20 Nbd2 Nxd6';
 const gs=parseBook([{...p(text,true),ocr:true}],{title:'test',author:''}).games.filter(g=>g.root.children.length);
 expect(gs[0].mainline()).toHaveLength(40);
});
