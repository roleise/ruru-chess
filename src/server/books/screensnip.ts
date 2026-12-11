/** Screen captures have no PDF font metadata. Recover a printed weight contrast
 * only for this endpoint; the normal book and PDF-snip readers stay unchanged. */
import { pdfBookFromLines, readPdfLines, normalizePdfNotation, recoverOcrMoveRows, toParagraphs, type Line, type ReadOptions, type Seg } from './pdf.ts';
import { findPpocr } from './ppocr.ts';
import { resolveStartParse, type StartMode } from './snip.ts';
import { resize, type Gray } from './vision.ts';

type Reading = Awaited<ReturnType<typeof readPdfLines>>;
type Image = { img: Gray; dpi: number };
const median = (xs: number[]) => [...xs].sort((a,b)=>a-b)[xs.length >> 1] ?? 0;
const moveWord = (s: string) => /^(?:\d{1,3}[.…]+)?(?:[KQRBNDTSL♔-♟]?[a-h]?[1-8]?[-x×]?[a-h][1-8]|[0O][-–][0O])/.test(s.trim());

/** Stroke width from ink area / perimeter. Measuring the same printed font
 * avoids treating a wide letter or a long word as bold merely for its area. */
function stroke(image: Image, line: Line, seg: Seg, body: number): number {
  const {img,dpi}=image, scale=dpi/72;
  const x0=Math.max(0,Math.floor(seg.x*scale)),x1=Math.min(img.w,Math.ceil(seg.end*scale));
  const baseline=img.h-(seg.inkY??line.y)*scale;
  const y0=Math.max(0,Math.floor(baseline-line.size*scale*1.4));
  const y1=Math.min(img.h,Math.ceil(baseline+line.size*scale*.1));
  const dark=(x:number,y:number)=>x>=x0&&x<x1&&y>=y0&&y<y1&&img.px[y*img.w+x]<128;
  let ink=0,edge=0;
  for(let y=y0;y<y1;y++)for(let x=x0;x<x1;x++)if(dark(x,y)){
    ink++;
    if(!dark(x-1,y))edge++;if(!dark(x+1,y))edge++;
    if(!dark(x,y-1))edge++;if(!dark(x,y+1))edge++;
  }
  return ink>=20&&edge&&body>0?ink/edge/(body*scale):0;
}

export function recoverScreenWeights(reading: Reading, images: Image[]): boolean {
  // Measure antialiased small glyphs at a common sampling scale. Only the
  // weight measurement uses this copy; captured pixels sent to OCR stay intact.
  const samples=images.map(image=>image.dpi<200&&image.img.w<1200
    ? {img:resize(image.img,image.img.w*2,image.img.h*2),dpi:image.dpi*2}:image);
  const bodies=images.map((_,i)=>median(reading.lines.filter(l=>l.page===i+1&&!l.diagram).map(l=>l.size)));
  const records: Array<{seg:Seg;line:Line;value:number}>=[];
  for(const line of reading.lines){
    const image=samples[line.page-1],body=bodies[line.page-1];
    if(!image||!body||line.diagram||line.size<body*.7||line.size>body*1.4)continue;
    for(const seg of line.segs){
      // Only OCR coordinates refer to these screenshot pixels.
      if(!seg.font.startsWith('ocr'))continue;
      const value=stroke(image,line,seg,body);
      if(value>0)records.push({seg,line,value});
    }
  }
  if(records.length<24)return false;
  const values=records.map(r=>r.value).sort((a,b)=>a-b);
  let lo=values[Math.floor(values.length*.25)],hi=values[Math.floor(values.length*.75)];
  for(let i=0;i<20;i++){
    const low=records.filter(r=>r.value<=(lo+hi)/2),high=records.filter(r=>r.value>(lo+hi)/2);
    if(low.length<8||high.length<8)return false;
    lo=low.reduce((n,r)=>n+r.value,0)/low.length;hi=high.reduce((n,r)=>n+r.value,0)/high.length;
  }
  if(hi<lo*1.25)return false;
  const threshold=(lo+hi)/2,high=records.filter(r=>r.value>threshold),low=records.filter(r=>r.value<=threshold);
  const words=(rs:typeof records)=>rs.filter(r=>!/^\d+[.…]*$/.test(r.seg.text.trim()));
  const proportion=(rs:typeof records)=>rs.filter(r=>moveWord(r.seg.text)).length/Math.max(1,rs.length);
  const highWords=words(high),lowWords=words(low);
  // Two stroke populations alone are insufficient: the heavier one must be
  // predominantly moves and the lighter one must contain actual prose.
  if(highWords.length<8||proportion(highWords)<.6||proportion(highWords)-proportion(lowWords)<.2||lowWords.filter(r=>/\p{L}{4}/u.test(r.seg.text)).length<8)return false;
  for(const r of records)r.seg.font=r.value>threshold&&moveWord(r.seg.text)?'ocr-snip-bold':'ocr';
  for(let i=0;i<records.length-1;i++){
    const a=records[i],b=records[i+1];
    if(a.line.page!==b.line.page)continue;
    // A move number separated by a line break belongs to the following move,
    // regardless of the noisy stroke measurement of its dots.
    if(/^\d{1,3}[.…]+\s*$/.test(a.seg.text.trim())&&moveWord(b.seg.text))a.seg.font=b.seg.font;
    // Keep an explicitly printed long move split at the line boundary in one
    // style, so the existing reader can join e.g. "a5-" and "a4!".
    if(/[a-h][1-8][-x×]\s*$/.test(a.seg.text)&&/^[a-h][1-8]/.test(b.seg.text.trim()))
      a.seg.font=b.seg.font=(a.value+b.value)/2>threshold?'ocr-snip-bold':'ocr';
  }
  return true;
}

export async function readScreenSnips(file: string, images: Image[], opts: ReadOptions & {title:string;startFen:string;startMode:StartMode}) {
  const {title,startFen,startMode,...readOpts}=opts;
  const parseOpts={title,author:'',shapes:false,startFen,startMode};
  const candidate=(reading:Reading,styled:boolean,reader:'native'|'paddle')=>{
    const copy=structuredClone(reading),book=pdfBookFromLines(copy);
    if(styled){
      book.fonts={...book.fonts,ocr:'prose','ocr-snip-bold':'main'};
      book.paragraphs=recoverOcrMoveRows(normalizePdfNotation(toParagraphs(copy.lines,book.fonts)));
    }
    return {book,parsed:resolveStartParse(book.paragraphs,book.boards,parseOpts),styled,reader};
  };
  type Candidate=ReturnType<typeof candidate>;
  const preferable=(a:Candidate,b:Candidate)=>{
    const ap=a.parsed.score,bp=b.parsed.score,aw=a.parsed.res.stats.unplaced,bw=b.parsed.res.stats.unplaced;
    if(ap.plies<bp.plies*.8||aw>bw)return false;
    return ap.plies>bp.plies||aw<bw||(a.styled&&!b.styled&&ap.plies>=bp.plies);
  };
  const native=await readPdfLines(file,{...readOpts,pictures:true,captionOcr:true});
  let best=candidate(native,false,'native');
  const withWeight=(reading:Reading,reader:'native'|'paddle')=>{
    const copy=structuredClone(reading);
    if(!recoverScreenWeights(copy,images))return;
    const next=candidate(copy,true,reader);if(preferable(next,best))best=next;
  };
  withWeight(native,'native');
  // Reuse the bundled local alternative reader only when the first reading
  // is incomplete. No model downloads or upstream parser code are involved.
  const pack=findPpocr();
  if(pack&&(best.parsed.res.stats.unplaced>0||(!best.styled&&best.parsed.score.stray>=4)||!best.parsed.score.plies)){
    const reading=await readPdfLines(file,{...readOpts,pictures:true,captionOcr:true,ocrEngine:'paddle',ppocr:pack}).catch(e=>{if(readOpts.signal?.aborted)throw e;return null;});
    if(reading){const next=candidate(reading,false,'paddle');if(preferable(next,best))best=next;withWeight(reading,'paddle');}
  }
  const unplaced=best.parsed.res.stats.unplaced;
  const hasMainStyle=best.styled||best.book.paragraphs.some(p=>p.runs.some(r=>r.main));
  return {...best,recognition:{reader:best.reader,styleRecovered:hasMainStyle,unplaced,review:unplaced>0||(!hasMainStyle&&best.parsed.score.stray>=4),warnings:best.parsed.res.warnings}};
}
