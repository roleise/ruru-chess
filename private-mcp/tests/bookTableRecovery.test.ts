import {expect,it} from 'vitest';
import {normalizeDescriptiveOcr,splitDescriptivePair,reconstructDescriptiveTables} from '../src/server/books/booktables.ts';
import {squeezeDescriptive,descriptiveMoves} from '../src/core/descriptive.ts';
import {Position} from '../src/core/chess.ts';
import type {Line} from '../src/server/books/pdf.ts';
it('preserves capture targets across explicit row numbers and attached footnotes',()=>{
 expect(splitDescriptivePair('13 QxKt P-K4')).toBe('13. QxKt 13... P-K4');
 expect(splitDescriptivePair('7 KxB P-Q4(b)')).toBe('7. KxB 7... P-Q4 (b)');
 expect(squeezeDescriptive('7. KxB 7... P-Q4')).toBe('7. KxB 7... P-Q4');
 expect(normalizeDescriptiveOcr('Kt-QB3 Q-B3ch.')).toBe('Kt-QB3 Q-B3+');
});
it('reorders two score halves by consecutive numbers, using ink baselines and reporting number repairs',()=>{
 const line=(text:string,x:number,y:number):Line=>({page:1,x,y,size:10,segs:[{text,x,end:x+100,font:'ocr'}]});
 const lines=[line('FIRST GAME.',10,500)];
 for(let i=0;i<9;i++)for(let half=0;half<2;half++){
  const n=1+i+half*9,x=10+half*250,y=400-i*15;
  lines.push({page:1,x,y,size:10,segs:[{text:n===18?'i3':String(n),x,end:x+15,font:'ocr',inkY:y},{text:'P-K4',x:x+30,end:x+70,font:'ocr',inkY:y},{text:'P-K4',x:x+100,end:x+140,font:'ocr',inkY:y+.5}]});
 }
 lines.push(line('(a) A prose footnote remains outside the score.',10,200));
 const repairs:string[]=[],out=reconstructDescriptiveTables(lines,(_p,a,b)=>repairs.push(a+'→'+b));
 const rows=out.filter(l=>/^\d+\./.test(l.segs[0]?.text??''));
 expect(rows.map(l=>Number(l.segs[0].text.split('.')[0]))).toEqual(Array.from({length:18},(_,i)=>i+1));
 expect(repairs).toEqual(['i3→18']);expect(out.at(-1)?.segs[0].text).toContain('prose footnote');
});
it('uses a printed check to disambiguate descriptive destinations and honours mate markers',()=>{
 const p=Position.fromFen('3R4/5p1k/1p2q1p1/2p5/P2p3P/3Q2P1/1P3PK1/4r3 b - - 2 37');
 const checked=descriptiveMoves(p,'Q-B3+');
 expect(checked.map(m=>p.san(m))).toEqual(['Qc6+']);
 expect(descriptiveMoves(p,'Q-B3#')).toEqual([]);
});
it('separates mixed full-width prose and repeated columns within a scan',async()=>{
 const {mixedOcrGutter}=await import('../src/server/books/pdf.ts');
 const items=[];
 for(let r=0;r<4;r++)items.push({str:'crossing',x:220,y:500-r*15,w:65,size:10,font:'ocr'});
 for(let r=0;r<4;r++)for(let c=0;c<11;c++)items.push({str:'prose',x:10+c*46,y:500-r*15,w:44,size:10,font:'ocr'});
 for(let r=0;r<20;r++)for(const start of [10,270])for(let c=0;c<5;c++)items.push({str:'column',x:start+c*44,y:420-r*15,w:40,size:10,font:'ocr'});
 expect(mixedOcrGutter(items)).not.toBeNull();
 expect(mixedOcrGutter(items.map(it=>({...it,font:'digital'})))).toBeNull();
});
