import { beforeEach, expect, it, vi } from 'vitest';
import type { ReadOptions } from '../src/server/books/pdf.ts';

const mock=vi.hoisted(()=>({read:vi.fn()}));
vi.mock('../src/server/books/pdf.ts',async original=>({...await original<typeof import('../src/server/books/pdf.ts')>(),readPdfLines:mock.read}));
vi.mock('../src/server/books/ppocr.ts',async original=>({...await original<typeof import('../src/server/books/ppocr.ts')>(),findPpocr:()=>({})}));
import {readScreenSnips,recoverScreenWeights,recoverScreenNumbers,recoverScreenFigurines} from '../src/server/books/screensnip.ts';
import type { BookParagraph } from '../src/core/bookparse.ts';

const reading=(text:string)=>({title:'',author:'',pages:1,ocrPages:1,boards:null,warnings:[],lines:[{page:1,x:0,y:20,size:10,systemOcr:true,segs:[{text,font:'ocr',x:0,end:80}]}]});
const images=[{img:{w:100,h:100,px:new Uint8Array(10000).fill(255)},dpi:200}];
const opts={title:'Screen test',startFen:'',startMode:'start' as const};
beforeEach(()=>mock.read.mockReset());

it('keeps printed text unchanged when pixels provide no weight evidence',()=>{
 const r=reading('1.e4 e5');const before=structuredClone(r);
 expect(recoverScreenWeights(r,images)).toBe(false);expect(r).toEqual(before);
});

it('chooses a complete legal local reading over an incomplete one',async()=>{
 mock.read.mockResolvedValueOnce(reading('1.e4 e5 2.Nf3 2...Qh5')).mockResolvedValueOnce(reading('1.e4 e5 2.Nf3 Nc6'));
 const r=await readScreenSnips('capture.pdf',images,opts);
 expect(mock.read).toHaveBeenCalledTimes(2);
 expect(r.parsed.res.games[0].mainline().map(n=>n.san)).toEqual(['e4','e5','Nf3','Nc6']);
 expect(r.recognition.reader).toBe('paddle');expect(r.recognition.unplaced).toBe(0);
});

it('preserves the first result and reports review when the retry fails',async()=>{
 mock.read.mockResolvedValueOnce(reading('1.e4 e5 2.Nf3 2...Qh5')).mockRejectedValueOnce(Error('reader unavailable'));
 const r=await readScreenSnips('capture.pdf',images,opts);
 expect(r.parsed.res.games[0].mainline().map(n=>n.san)).toEqual(['e4','e5','Nf3']);
 expect(r.recognition.review).toBe(true);expect(r.recognition.unplaced).toBeGreaterThan(0);
});

it('propagates cancellation instead of silently publishing an older result',async()=>{
 const abort=new AbortController();
 mock.read.mockResolvedValueOnce(reading('1.e4 e5 2.Nf3 2...Qh5')).mockImplementationOnce((_file:string,o:ReadOptions)=>{abort.abort();expect(o.signal?.aborted).toBe(true);throw Error('cancelled');});
 await expect(readScreenSnips('capture.pdf',images,{...opts,signal:abort.signal})).rejects.toThrow('cancelled');
});

it('does not prefer an empty zero-error reading to a partial legal reading',async()=>{
 mock.read.mockResolvedValueOnce(reading('The game is shown below.')).mockResolvedValueOnce(reading('1.e4 e5 2.Nf3 2...Qh5'));
 const r=await readScreenSnips('capture.pdf',images,opts);
 expect(r.parsed.score.plies).toBe(3);expect(r.recognition.review).toBe(true);
});

it('recognizes undotted rows continuing after dotted rows in another capture',()=>{
 const paragraphs:BookParagraph[]=[{page:1,indent:0,heading:false,caption:false,text:'1.e4 c5 2.Nf3 e6 3.d4 cxd4',runs:[{text:'1.e4 c5 2.Nf3 e6 3.d4 cxd4',main:true}]},{page:2,indent:0,heading:false,caption:false,text:'4 Nxd4 a6 5 c4 Qc7',runs:[{text:'4 Nxd4 a6 5 c4 Qc7',main:true}]}];
 expect(recoverScreenNumbers(paragraphs)).toBe(true);
 expect(paragraphs.every(p=>p.runs.every(r=>r.bare))).toBe(true);
 const prose=structuredClone(paragraphs.slice(0,1));prose[0].text='In 2 e4 positions and 7 d4 positions.';prose[0].runs=[{text:prose[0].text,main:false}];
 expect(recoverScreenNumbers(prose)).toBe(false);expect(prose[0].runs[0].bare).toBeUndefined();
});

it('recovers an omitted figurine from disconnected ink rather than from legality',async()=>{
 const img={w:100,h:100,px:new Uint8Array(10000).fill(255)};
 for(let y=60;y<70;y++)for(const [a,b] of [[42,46],[48,50]])for(let x=a;x<b;x++)img.px[y*100+x]=0;
 const r=reading('f3 ');r.lines[0]={...r.lines[0],y:30,size:10,segs:[{text:'f3 ',font:'ocr',x:50,end:65}]};
 const classify=vi.fn().mockResolvedValue({piece:'N',confidence:.99,other:.001});
 expect(await recoverScreenFigurines(r,[{img,dpi:72}],{classify})).toBe(1);
 expect(r.lines[0].segs[0].text).toBe('Nf3 ');
 expect(r.lines[0].segs[0].x).toBe(42);
 const noInk=reading('f3');
 classify.mockClear();expect(await recoverScreenFigurines(noInk,images,{classify})).toBe(0);expect(classify).not.toHaveBeenCalled();
});

it('requests review for an empty result even without parser warnings',async()=>{
 mock.read.mockResolvedValue(reading('No readable score.'));
 const r=await readScreenSnips('capture.pdf',images,opts);
 expect(r.recognition.unplaced).toBe(0);expect(r.recognition.review).toBe(true);
});

it('keeps historical rankless capture notation on the existing contextual path',()=>{
 const paragraphs:BookParagraph[]=[{page:1,indent:0,heading:false,caption:false,text:'14 ed 14 de 15 N3d2 15 cd 16 Qc2 17 Ng3',runs:[{text:'14 ed 14 de 15 N3d2 15 cd 16 Qc2 17 Ng3',main:true}]}];
 const before=structuredClone(paragraphs);
 expect(recoverScreenNumbers(paragraphs)).toBe(false);expect(paragraphs).toEqual(before);
});

it('keeps a glued move number with the main move after a prose parenthesis',()=>{
 const paragraphs:BookParagraph[]=[{page:1,indent:0,heading:false,caption:false,text:'1 e4 e5 2 Nf3 Nc6 3 Bb5 a6 (note)4 Ba4',runs:[{text:'1 e4 e5 2 Nf3 Nc6 3 Bb5 a6 ',main:true},{text:'(note)4',main:false},{text:' Ba4',main:true}]}];
 expect(recoverScreenNumbers(paragraphs)).toBe(true);
 expect(paragraphs[0].runs[1].text).toBe('(note)');expect(paragraphs[0].runs[2].text).toBe(' 4 Ba4');
});

it('requests a larger capture when the actual letter height is small',async()=>{
 mock.read.mockResolvedValue(reading('1.e4 e5 2.Nf3 Nc6'));
 const r=await readScreenSnips('capture.pdf',[{...images[0],dpi:72}],opts);
 expect(r.recognition.lowResolution).toBe(true);expect(r.recognition.review).toBe(true);
});

it('recovers a complete numbered screen score without treating prose as moves',async()=>{
 const {readSimpleScreenScore}=await import('../src/server/books/screensnip.ts');
 const r=reading('4522 1 e4 e5 2 Nf3 Nf6 3 Nxe5 d6 4 Nf3 Ne4 5 d4 d5 6 Bd3 Bd6 7 c4 Bb4+ 8 Kf1 0-0 9 cxd5 Qxd5 10 Qc2 Re8 11 Nc3 Nxc3 12 bxc3');
 const g=readSimpleScreenScore(r,'','start');expect(g?.mainline()).toHaveLength(23);
 expect(g?.mainline()[7].san).toBe('Nxe4');
 for(const t of ['4522 1 e4 e5 2 Nf3 Nc6 3 Bb5 because a6','4522 1 e4 e5 2 Nf3 Nc6 3 Bb5 a6 (3 Bc4)','4522 1 e4 e5 2 Nf3 Nc6 3 Bb5 Qh5','4522 1 e4 e5 2 Nf3 Nc6 3 Bb5 a6 5 Ba4 Nf6']){
  expect(readSimpleScreenScore(reading(t),'','start')).toBeNull();
 }
 expect(readSimpleScreenScore(r,'','board')).toBeNull();
});

it('retries equal-width score captures together and keeps the result for review',async()=>{
 const fs=await import('node:fs');const os=await import('node:os');const path=await import('node:path');
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'ruru-screen-score-test-'));const file=path.join(dir,'source.pdf');
 try{
  const bad=reading('4522 1 e4 e5 2 Nf3 Nf6 3 Nxe5 d6 4 Nf3 Qxe4 5 d4 d5 6 Bd3 Bd6 7 c4');
  const good=reading('4522 1 e4 e5 2 Nf3 Nc6 3 Bb5 a6 4 Ba4 Nf6');
  mock.read.mockResolvedValueOnce(bad).mockResolvedValueOnce(bad).mockResolvedValueOnce(good);
  const r=await readScreenSnips(file,[images[0],images[0]],opts);
  expect(r.recognition.scoreRecovered).toBe(true);expect(r.recognition.review).toBe(true);
  expect(r.parsed.res.games[0].mainline().map(n=>n.san)).toEqual(['e4','e5','Nf3','Nc6','Bb5','a6','Ba4','Nf6']);
  expect(fs.existsSync(file+'.score.pdf')).toBe(false);
 }finally{fs.rmSync(dir,{recursive:true,force:true});}
});

it('flags the missing start position for a mid-game score with no diagram',async()=>{
 mock.read.mockResolvedValue(reading('23. Rf1-f2 Ra8-c8 24. Bc1-d2 Rh8-h6'));
 const r=await readScreenSnips('capture.pdf',images,opts);
 expect(r.parsed.score.plies).toBe(0);expect(r.recognition.needsPosition).toBe(true);
});

it('separates joined castling and move numbers only in numbered score readings',async()=>{
 const {splitScreenScoreNumbers}=await import('../src/server/books/screensnip.ts');
 const r=reading('4522 1 e4 e5');r.lines.push({...r.lines[0],segs:[{text:'魚b4+8 ',font:'ocr',x:0,end:30},{text:'0-09 ',font:'ocr',x:31,end:50}]});
 expect(splitScreenScoreNumbers(r)).toBe(2);
 expect(r.lines[1].segs.map(s=>s.text)).toEqual(['魚b4+ ','8 ','0-0 ','9 ']);
 const other=reading('The book mentions 魚b4+8');expect(splitScreenScoreNumbers(other)).toBe(0);
});

it('reads figurine notation and rejects unsupported move-number patterns',async()=>{
 const {readSimpleScreenScore,splitScreenScoreNumbers}=await import('../src/server/books/screensnip.ts');
 const r=reading('4522 1 e4 e5 2 ♘f3 ♘f6 3 ♘xe5 d6 4 ♘f3 ♘xe4');
 const g=readSimpleScreenScore(r,'','start');expect(g?.mainline().map(n=>n.san)).toEqual(['e4','e5','Nf3','Nf6','Nxe5','d6','Nf3','Nxe4']);
 const s=reading('4522 1 e4 e5');s.lines.push({...s.lines[0],segs:[{text:'♘f63',font:'ocr',x:0,end:20},{text:'♗d67',font:'ocr',x:21,end:40}]});
 expect(splitScreenScoreNumbers(s)).toBe(2);expect(s.lines[1].segs.map(x=>x.text)).toEqual(['♘f6 ','3 ','♗d6 ','7 ']);
});

it('flags numbered moves left in comments instead of silently treating them as playable',async()=>{
 const {countCommentMoveReferences}=await import('../src/server/books/screensnip.ts');
 const {parseGames}=await import('../src/core/pgn.ts');
 const parsed=parseGames('[Event "review"]\n\n1.e4 {A plan: 1...c5, then 2.Nf3.} e5 2.Nf3 Nc6 *');
 expect(countCommentMoveReferences([parsed[0].game])).toBe(2);
 const plain=parseGames('[Event "ordinary"]\n\n1.e4 {The game continued on page 25.} e5 *');
 expect(countCommentMoveReferences([plain[0].game])).toBe(0);
});
