import { beforeEach, expect, it, vi } from 'vitest';
import type { ReadOptions } from '../src/server/books/pdf.ts';

const mock=vi.hoisted(()=>({read:vi.fn()}));
vi.mock('../src/server/books/pdf.ts',async original=>({...await original<typeof import('../src/server/books/pdf.ts')>(),readPdfLines:mock.read}));
vi.mock('../src/server/books/ppocr.ts',async original=>({...await original<typeof import('../src/server/books/ppocr.ts')>(),findPpocr:()=>({})}));
import {readScreenSnips,recoverScreenWeights} from '../src/server/books/screensnip.ts';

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
