import {expect,it} from 'vitest';
import {annotateDiagrams,type Item} from '../src/server/books/diagrams.ts';
import {pageLines,toParagraphs} from '../src/server/books/pdf.ts';
import {parseBook,gameHeadOf,type BookParagraph} from '../src/core/bookparse.ts';
const board=():Item=>({str:'',x:100,y:500,w:160,size:20,font:'#diagram',diagram:{placement:'7k/8/8/8/8/8/8/K7',id:0,turn:null,label:null,caption:''}});
const item=(str:string,x:number,y:number):Item=>({str,x,y,w:Math.max(14,str.length*5),size:10,font:'body'});
for(const move of ['Sf2-h3','Te7×d7+','Dd3-c2','Lc1-d2!','b×c4','e2-e4','0–0']){
 it(`keeps a numbered move below a diagram: ${move}`,()=>{
  const d=board();const text=[item('26.',110,330),item(move,135,330)];
  expect(annotateDiagrams([d],text)).toEqual(text);
  expect(d.diagram!.caption).toBe('');
  expect(d.diagram!.label).toBeNull();
 });
}
it('retains a genuine numbered side-to-move caption',()=>{
 const d=board();const text=[item('17.',110,330),item('White to move',135,330)];
 expect(annotateDiagrams([d],text)).toEqual([]);
 expect(d.diagram).toMatchObject({label:'17',turn:'w',caption:'White to move'});
});
it('splits a German game heading from preceding prose and following header text',()=>{
 const lines=pageLines([item('Previous explanation.',100,600),item('Partie 17.',100,588),item('Alice Alpha',100,576)],1);
 const ps=toParagraphs(lines,{body:'prose'});
 expect(ps.map(p=>p.text)).toEqual(['Previous explanation.','Partie 17.','Alice Alpha']);
 expect(ps[1].heading).toBe(true);
});
const p=(text:string,heading=false):BookParagraph=>({page:1,indent:0,heading,caption:false,runs:[{text,main:true}],text});
it('starts a new game at an isolated Partie marker, without merging legal openings',()=>{
 const r=parseBook([p('Partie 1.'),p('1.e4 e5 2.Nf3 Nc6'),p('Partie 2.'),p('1.d4 d5 2.c4 e6')],{title:'Synthetic',author:''});
 const openings=r.games.map(g=>g.root.children[0]?.san);
 expect(openings).toEqual(['e4','d4']);
 expect(r.games.every(g=>g.root.children.length===1)).toBe(true);
});
it('reads styled boxed player names with site/year beside White',()=>{
 const text='□Alice Alpha Sampletown 1928 Bob Beta';
 const h:BookParagraph={...p(text),runs:[{text:'□Alice Alpha',main:true},{text:' Sampletown 1928 ',main:false},{text:'Bob Beta',main:true}],lineStarts:[28]};
 expect(gameHeadOf(h)).toMatchObject({white:'Alice Alpha',black:'Bob Beta',site:'Sampletown',year:'1928'});
 expect(gameHeadOf({...h,runs:[{text,main:false}]})).toBeNull();
});

it('keeps German game markers distinct from an inferred repeated section word',()=>{
 const ps:BookParagraph[]=[];
 for(let i=1;i<=5;i++) {
  const text='□Alice Alpha Sampletown 1928 Bob Beta';
  ps.push(p(`Partie ${i}.`,true),{...p(text),runs:[{text:'□Alice Alpha',main:true},{text:' Sampletown 1928 ',main:false},{text:'Bob Beta',main:true}],lineStarts:[28]},p('1.e4 e5 2.Nf3 Nc6'));
 }
 const r=parseBook(ps,{title:'Synthetic',author:''});
 expect(r.games).toHaveLength(5);
 expect(r.games.every(g=>g.headers.White==='Alpha, Alice'&&g.headers.Black==='Beta, Bob')).toBe(true);
 expect(r.games.map(g=>g.headers.Round)).toEqual(['1','2','3','4','5']);
});
it('separates explicitly marked German endgame fragments without treating prose references as headings',()=>{
 const r=parseBook([p('Partie 1.'),p('1.e4 e5 2.Nf3 Nc6'),p('Partie (Schluß) 2.'),p('1.d4 d5 2.c4 e6')],{title:'Synthetic',author:''});
 expect(r.games.map(g=>g.root.children[0]?.san)).toEqual(['e4','d4']);
 const ps=toParagraphs(pageLines([item('See Partie 17. for comparison.',100,600)],1),{body:'prose'});
 expect(ps[0].heading).toBe(false);
});
it('accepts numbered German endgame headings with Nr. and separates a boxed header across pages',()=>{
 const white={...p('□A. Alpha Sampletown 1928'),runs:[{text:'□A. Alpha',main:true},{text:' Sampletown 1928',main:false}]};
 const black={...p('B. Beta'),page:2};
 expect(gameHeadOf(white,black)).toMatchObject({white:'A. Alpha',black:'B. Beta',site:'Sampletown',year:'1928',skip:1});
 expect(gameHeadOf(white,p('An explanation.'))).toBeNull();
 const r=parseBook([p('Partie (Schluß) Nr. 14.'),white,black,p('1.e4 e5')],{title:'Synthetic',author:''});
 expect(r.games[0].headers).toMatchObject({Round:'14',White:'Alpha, A.',Black:'Beta, B.'});
});
it('reads initials-based names in an unstyled boxed player header',()=>{
 const text='□A. Alpha Sampletown 1928 B. Beta';
 expect(gameHeadOf({...p(text),lineStarts:[26]})).toMatchObject({white:'A. Alpha',black:'B. Beta',site:'Sampletown',year:'1928'});
});
