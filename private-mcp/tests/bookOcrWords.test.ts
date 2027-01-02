import {expect,it} from 'vitest';
import {parseBook,tokenize,type BookParagraph} from '../src/core/bookparse.ts';
import {moveSuffixes,isolateInlineGlyph,scoreGlyphWords} from '../src/server/books/ocrwords.ts';
import {lineWords,type PLine} from '../src/server/books/figurines.ts';
const p=(text:string,main=true):BookParagraph=>({page:1,indent:0,heading:false,caption:false,runs:[{text,main,ocr:true}],text,ocr:true});
const board=(placement:string,turn:'w'|'b')=>({...p(''),diagram:{placement,turn,label:null,caption:'',id:0}});
it('resolves pixel-supported file alternatives using the legal source position',()=>{
 const position='r1br2k1/2q1bppp/p7/nppn4/3P4/5N1P/PPB2PP1/R1BQR1K1';
 const r=parseBook([board(position,'w'),p('16.⟦Qc2|Qe2⟧')],{title:'t',author:'',trusted:()=>true,fixed:()=>true});
 expect(r.games[0]?.mainline().map(n=>n.san)).toEqual(['Qe2']);
 expect(r.pgn).not.toContain('⟦');
});
it('does not arbitrarily choose between two legal OCR alternatives',()=>{
 const r=parseBook([p('1.⟦Nf3|Nc3⟧')],{title:'t',author:''});
 expect(r.games.every(g=>!g.root.children.length)).toBe(true);expect(r.warnings.length).toBeGreaterThan(0);
});
it('preserves a readable knight disambiguator instead of a crop that dropped it',()=>{
 const position='r2r2k1/7p/p5pB/1p3p2/2n1nP2/2qN3P/P1B3PK/RQ6';
 const r=parseBook([board(position,'b'),p('30...⟦Ncd2|Nd2⟧ 31.Qc1')],{title:'t',author:'',trusted:()=>true,fixed:()=>true});
 expect(r.games[0]?.mainline().slice(0,2).map(n=>n.san)).toEqual(['Ncd2','Qc1']);
});
it('rejects an OCR alternative inconsistent with its printed check sign',()=>{
 const r=parseBook([p('1.⟦Nf3+⟧')],{title:'t',author:''});
 expect(r.games.every(g=>!g.root.children.length)).toBe(true);
});
it('keeps bare numbering local to a recovered score row',()=>{
 const t=tokenize([{text:'29 ⟦Kh2⟧ ⟦Qc3⟧ 30 ⟦Qb1⟧ ⟦Ncd2⟧',main:true,bare:true}],false).filter(t=>t.k==='move');
 expect(t.map(t=>t.num)).toEqual([29,null,30,null]);
 expect(tokenize([{text:'29 Kg2',main:false}],false).some(t=>t.k==='move'&&t.num===29)).toBe(false);
});
it('retains a low-probability file only when the OCR actually supplied it',()=>{
 const chars=[{ch:'1',x:.3,p:.95,alternatives:[{ch:'f',p:.04}]},{ch:'3',x:.6,p:.99},{ch:'+',x:.8,p:.99}];
 expect(moveSuffixes(chars)).toEqual(['f3+']);
 expect(moveSuffixes(chars.map(c=>({...c,alternatives:[]})))).toEqual([]);
});
it('does not lose a move number when replacing a word whose figure was omitted',()=>{
 const l:PLine={box:{x0:0,y0:0,x1:100,y1:30},em:20,chars:[{ch:'1',x:.1,p:1},{ch:'6',x:.2,p:1},{ch:'2',x:.8,p:1}],cx:Float32Array.of(10,20,80),assign:Int32Array.of(0,1,5),glyphs:Array.from({length:6},(_,i)=>({x0:i*15,y0:0,x1:i*15+8,y1:20,n:20,sw:2,chars:[]})),wordRepairs:[{from:2,to:5,choices:['Qe2','Qc2']}]};
 expect(lineWords(l).map(w=>w.text)).toEqual(['16','⟦Qe2|Qc2⟧']);
});
it('removes detached neighbouring-line ink while preserving a nearby crown',()=>{
 const w=30,h=40,px=new Uint8Array(w*h).fill(255);
 for(let y=15;y<38;y++)for(let x=8;x<23;x++)px[y*w+x]=0;
 for(let y=14;y<18;y++)for(let x=5;x<8;x++)px[y*w+x]=0;
 for(let y=1;y<4;y++)for(let x=8;x<15;x++)px[y*w+x]=0;
 const r=isolateInlineGlyph({w,h,px});expect(r.w).toBe(18);expect(r.h).toBe(24);
});
it('leaves ordinary unaligned prose outside the word-retry path',()=>{
 expect(scoreGlyphWords([{box:{x0:0,y0:0,x1:200,y1:20},em:15,chars:[..."The reader can consider this position."].map((ch,i)=>({ch,x:i/40,p:1})),cx:new Float32Array(),assign:new Int32Array(),glyphs:[]}])).toEqual([]);
});
it('keeps a rankless capture and the following pawn move as two tokens',()=>{
 const t=tokenize([{text:'21 ⟦Nc5+⟧ ⟦Kb8⟧ 22 gxh e4 23 ⟦Nxe4⟧',main:true,bare:true,ocr:true}],true).filter(t=>t.k==='move');
 expect(t.find(t=>t.num===22)?.san).toBe('gxh');expect(t.some(t=>t.san==='e4')).toBe(true);
});
it('does not turn a figure read as 2 into an invented origin rank',()=>{
 expect(moveSuffixes([{ch:'2',x:.2,p:.9},{ch:'d',x:.5,p:.99},{ch:'1',x:.8,p:.99}],true)).toEqual(['d1']);
});
it('retains the printed reply when its number and annotations touch a repaired word',()=>{
 const t=tokenize([{text:'After 22. . . ⟦Re8⟧!23 ⟦Ne4⟧ ⟦Nxe4⟧',main:false,bare:true,ocr:true}],true).filter(t=>t.k==='move');
 expect(t.map(t=>[t.num,t.black])).toEqual([[22,true],[23,false],[null,false]]);expect(t[0].nags).toBe('!');
});
it('bridges a pending number over a column break without taking a diagram number',async()=>{
 const {bridgeOcrMoveNumbers}=await import('../src/server/books/pdf.ts');
 const ps=[p('The game continued, and after the error 17',false),p('...⟦Ka7⟧ White won by 18.⟦Nxa6⟧',false)];
 bridgeOcrMoveNumbers(ps);expect(ps[1].text.startsWith('17 ...')).toBe(true);expect(ps[0].text.trim().endsWith('error')).toBe(true);
 const negative=[p('See diagram 173',false),p('⟦Qg5⟧ is best',false)];bridgeOcrMoveNumbers(negative);expect(negative[1].text.startsWith('173')).toBe(false);
});
it('keeps physically repeated words but removes overlapping reread duplicates',async()=>{
 const {deduplicateOcrWords}=await import('../src/server/books/ocrwords.ts');
 const word=(text:string,x0:number)=>({text,x0,x1:x0+30,y0:10,y1:30,sw:2});
 const r=deduplicateOcrWords([[word('57',10),word('57',100)],[word('57',11)]]);
 expect(r.flat().filter(w=>w.text==='57')).toHaveLength(2);
});
