import {expect,it} from 'vitest';
import {ocrItems,pageLines} from '../src/server/books/pdf.ts';
import {annotateDiagrams,turnOf,type Item} from '../src/server/books/diagrams.ts';

const word=(str:string,x:number,y:number,w:number):Item=>({str,x,y,w,size:10,font:'ocr',systemOcr:true});
it('reads narrow native OCR columns in column order despite padded word boxes',()=>{
 const items:Item[]=[];
 for(let r=0;r<24;r++){
  const y=600-r*12;
  items.push(word(`L${r}a`,30,y,42),word(`L${r}b`,74,y,42),word(`L${r}c`,118,y,42),word(`L${r}d`,162,y,31+(r%3)*.4));
  items.push(word(`R${r}a`,200+(r%3)*.4,y,40),word(`R${r}b`,244,y,40),word(`R${r}c`,288,y,40));
 }
 const lines=pageLines(items,1);
 expect(lines.slice(0,24).every(l=>l.segs.every(s=>s.text.startsWith('L')))).toBe(true);
 expect(lines.slice(24).every(l=>l.segs.every(s=>s.text.startsWith('R')))).toBe(true);
});
it('does not split ordinary native OCR text without a recurring right margin',()=>{
 const items:Item[]=[];
 for(let r=0;r<24;r++)for(let c=0;c<5;c++)items.push(word(`word${r}_${c}`,30+c*65+(r%7)*3,600-r*12,60));
 expect(pageLines(items,1)).toHaveLength(24);
});
it('retains explicit turn captions in coordinate masks but excludes ordinary board text',()=>{
 const line=(texts:string[])=>texts.map((text,i)=>({text,x:20+i*30,y:20,w:28,h:10}));
 const frame={img:{w:200,h:200,px:new Uint8Array(0)},x0:0,y0:0,w:200,h:200};
 expect(ocrItems({page:1,w:200,h:200,lines:[line(['Black','(to','move—1200)'])]},frame,200,()=>true).map(i=>i.str.trim())).toEqual(['Black','(to','move—1200)']);
 expect(ocrItems({page:1,w:200,h:200,lines:[line(['ordinary','prose'])]},frame,200,()=>true)).toEqual([]);
});
it('associates a rating-bearing black-to-move caption above an image board',()=>{
 const board:Item={str:'',x:200,y:400,w:160,size:20,font:'#diagram',diagram:{placement:'7k/8/8/8/8/8/8/K7',turn:null,label:null,caption:'',id:0}};
 const words=[word('Black',205,415,30),word('(to',238,415,20),word('move—1200)',260,415,65)];
 annotateDiagrams([board],words);
 expect(board.diagram!.turn).toBe('b');
 expect(turnOf('White to-play')).toBe('w');
});
