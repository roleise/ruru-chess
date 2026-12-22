/** Screen captures have no PDF font metadata. Recover a printed weight contrast
 * only for this endpoint; the normal book and PDF-snip readers stay unchanged. */
import fs from 'node:fs';
import { cropGray, pdfBookFromLines, readPdfLines, normalizePdfNotation, recoverOcrMoveRows, toParagraphs, type Line, type ReadOptions, type Seg } from './pdf.ts';
import { GlyphNet } from './glyphnet.ts';
import type { BookParagraph } from '../../core/bookparse.ts';
import { parseGames, writeGame } from '../../core/pgn.ts';
import type { Game, GameNode } from '../../core/game.ts';
import { findPpocr } from './ppocr.ts';
import { isStartFen, resolveStartParse, snipPdf, type StartMode } from './snip.ts';
import { resize, type Gray } from './vision.ts';

type Reading = Awaited<ReturnType<typeof readPdfLines>>;
type Image = { img: Gray; dpi: number };

/** Numbered moves still inside prose are not playable PGN nodes. They may be
 * incomplete plans rather than full variations, so surface them for review
 * instead of guessing the missing intervening moves or their parent. */
export function countCommentMoveReferences(games: Game[]): number {
  let count=0;
  const walk=(node:GameNode)=>{
    for(const text of [node.preComment,node.comment]){
      count+=(text.match(/(?:^|[^\p{L}\d])(\d{1,3})\s*(?:\.{1,3}|…|\u2026)\s*(?:[O0][-–][O0](?:[-–][O0])?|[KQRBNDTSL♔-♟]?[a-h]?[1-8]?[-x×]?[a-h][1-8])(?:[+#?!])?/gu)??[]).length;
    }
    node.children.forEach(walk);
  };
  games.forEach(g=>walk(g.root));return count;
}
const scoreLineText=(line:Line)=>line.segs.reduce((out,seg,i)=>{
  const prev=line.segs[i-1];return out+(prev&&seg.x-prev.end>line.size*.13&&!/\s$/.test(out)?' ':'')+seg.text;
},'');

/** A numbered, uninterrupted score has no prose or variation to reassign.
 * Keep this as an explicitly reviewable screen-only fallback: OCR can read a
 * different but legal piece or miss a capture, so legality is not verification. */
export function readSimpleScreenScore(reading: Reading, startFen: string, startMode: StartMode) {
  if(startMode==='board'||(startFen.trim()&&!isStartFen(startFen))||reading.lines.some(l=>l.diagram||!l.segs.every(s=>s.font.startsWith('ocr'))))return null;
  const pieces:Record<string,string>={'♔':'K','♚':'K','♕':'Q','♛':'Q','♖':'R','♜':'R','♗':'B','♝':'B','♘':'N','♞':'N'};
  let text=reading.lines.map(scoreLineText).join(' ').replace(/[♔♚♕♛♖♜♗♝♘♞]/g,c=>pieces[c]).replace(/×/g,'x').replace(/\s+/g,' ').trim();
  const head=/^(\d{4})\s+1\s+/.exec(text);if(!head)return null;
  text=text.slice(head[1].length).trim().replace(/([O0]-)\s+([O0])/g,'$1$2');
  const tokens=text.split(/\s+/);let moveCount=0,nextNumber=1,expectMove=false;
  for(const token of tokens){
    if(/^[1-9]\d?$/.test(token)){
      if(Number(token)!==nextNumber||expectMove||moveCount!==(nextNumber-1)*2)return null;
      nextNumber++;expectMove=true;continue;
    }
    if(!/^(?:[KQRBN]?[a-h]?[1-8]?x?[a-h][1-8](?:=?[QRBN])?|[O0]-[O0](?:-[O0])?)[+#?!]*$/.test(token))return null;
    if(moveCount===0&&!expectMove||moveCount>=(nextNumber-1)*2)return null;
    expectMove=false;moveCount++;
  }
  if(expectMove||nextNumber<4||moveCount<6)return null;
  const pgn=text.replace(/(?<![\w-])([1-9]\d?)\s+/g,'$1. ');
  const parsed=parseGames(`[Event "Screen snip"]\n[Round "${head[1]}"]\n[Result "*"]\n\n${pgn} *`);
  if(parsed.length!==1||parsed[0].error||parsed[0].game.mainline().length!==moveCount)return null;
  return parsed[0].game;
}

/** Only for a score retry, separate a move number glued to a checked move or
 * a castling move. The score reader subsequently requires a complete sequence. */
export function splitScreenScoreNumbers(reading: Reading): number {
  const first=reading.lines[0]?scoreLineText(reading.lines[0]):'';
  if(!/^\s*\d{4}\s+1\s+/.test(first))return 0;
  let count=0;
  for(const line of reading.lines)for(let i=0;i<line.segs.length;i++){
    const seg=line.segs[i];
    const m=/^((?:[KQRBN♔♚♕♛♖♜♗♝♘♞][a-h]?[1-8]?[x×]?[a-h][1-8][+#?!]*|[^KQRBN0Oa-h0-9\s][a-h]?[1-8]?[x×]?[a-h][1-8][+#?!]+))([1-9]\d?)\s*$|^([O0]-[O0](?:-[O0])?)([1-9]\d?)\s*$/u.exec(seg.text);
    if(!m)continue;
    const move=m[1]??m[3],number=m[2]??m[4];seg.text=move+' ';
    line.segs.splice(++i,0,{...seg,text:number+' '});count++;
  }
  return count;
}
const median = (xs: number[]) => [...xs].sort((a,b)=>a-b)[xs.length >> 1] ?? 0;
const moveWord = (s: string) => /^(?:\d{1,3}[.…]+)?(?:[KQRBNDTSL♔-♟]?[a-h]?[1-8]?[-x×]?[a-h][1-8]|[0O][-–][0O])/.test(s.trim());

/** A short capture may not contain the chapter-level evidence that the book
 * reader uses for undotted notation. Require three consecutive printed numbers
 * before enabling its existing bare-number tokenizer for this excerpt. */
export function recoverScreenNumbers(paragraphs: BookParagraph[]): boolean {
  const text=paragraphs.map(p=>p.text).join(' ');
  // Rankless historical pawn captures have their own contextual tokenizer.
  // Enabling the algebraic shortcut here can change their starting move/side.
  if((text.match(/\b(?:ab|ba|bc|cb|cd|dc|de|ed|ef|fe|fg|gf|gh|hg)\b/g)??[]).length>=3)return false;
  const numbers=[...text.matchAll(/(?:^|\s)(\d{1,3})(\.\s*|\s+)(?=[KQRBN]?[a-h]?[1-8]?x?[a-h][1-8](?!\p{L}))/gu)];
  if(numbers.filter(m=>!m[2].includes('.')).length<2||!numbers.some((m,i)=>Number(numbers[i+1]?.[1])===Number(m[1])+1&&Number(numbers[i+2]?.[1])===Number(m[1])+2))return false;
  for (const p of paragraphs) {
    for(let i=0;i<p.runs.length-1;i++){
      const a=p.runs[i],b=p.runs[i+1],m=/\)(\d{1,3})\s*$/.exec(a.text);
      // OCR sometimes joins a closing prose parenthesis to the next printed
      // move number. Its main-font move is in the following run, not the prose.
      if(m&&!a.main&&b.main&&moveWord(b.text.trim())){
        a.text=a.text.replace(/\d{1,3}\s*$/,'');b.text=' '+m[1]+b.text;
      }
    }
    for (const run of p.runs) run.bare=true;
    p.text=p.runs.map(r=>r.text).join('');
  }
  return true;
}

/** OCR can omit a figurine completely while recognizing the square beside it.
 * Read the actual ink just before that square with the existing bundled model;
 * legality alone cannot distinguish e.g. f3 from Nf3 in the initial position. */
export async function recoverScreenFigurines(reading: Reading, images: Image[], net: Pick<GlyphNet,'classify'>, signal?: AbortSignal): Promise<number> {
  let recovered=0;
  for (const line of reading.lines) for (const seg of line.segs) {
    if(signal?.aborted)throw new Error('aborted');
    if(line.diagram||!seg.font.startsWith('ocr'))continue;
    const m=/^([^a-hxKQRBN♔-♟]?)([a-h]?[1-8]?[x×]?[a-h][1-8][+#†‡!?]*)$/u.exec(seg.text.trim());
    const image=images[line.page-1];
    if(!m||!image)continue;
    const {img,dpi}=image,scale=dpi/72,h=line.size*scale,base=img.h-(seg.inkY??line.y)*scale;
    const left=Math.max(0,Math.floor((seg.x-line.size*1.4)*scale));
    const right=Math.min(img.w,Math.ceil((m[1]?seg.x+line.size*.9:seg.x)*scale));
    const top=Math.max(0,Math.floor(base-h*1.5)),bottom=Math.min(img.h,Math.ceil(base+h*.15));
    const spans:Array<[number,number]>=[];let start=-1;
    for(let x=left;x<right;x++){
      let ink=false;for(let y=top;y<bottom;y++)if(img.px[y*img.w+x]<180){ink=true;break;}
      if(ink&&start<0)start=x;
      if(!ink&&start>=0){spans.push([start,x]);start=-1;}
    }
    if(start>=0)spans.push([start,right]);
    // At small screen sizes a single outlined figurine has several disconnected
    // ink spans. Try their local union as well as each span, without crossing a
    // word boundary or substituting a piece from chess legality.
    const groups=spans.flatMap(([a],i)=>spans.slice(i,i+3).map(([,b])=>[a,b]));
    for(const [a,b] of groups){
      if(b-a<h*.32||b-a>h*1.5||(!m[1]&&right-b>h*.25))continue;
      const result=await net.classify(cropGray(img,a,top,b,bottom));
      if(result&&/^[KQRBN]$/.test(result.piece)&&result.confidence>.95&&result.other<.02){
        seg.text=result.piece+m[2]+(/\s$/.test(seg.text)?' ':'');
        seg.x=Math.min(seg.x,a/scale);recovered++;break;
      }
    }
  }
  return recovered;
}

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
    recoverScreenNumbers(book.paragraphs);
    return {book,parsed:resolveStartParse(book.paragraphs,book.boards,parseOpts),styled,reader};
  };
  type Candidate=ReturnType<typeof candidate>;
  const preferable=(a:Candidate,b:Candidate)=>{
    const ap=a.parsed.score,bp=b.parsed.score,aw=a.parsed.res.stats.unplaced,bw=b.parsed.res.stats.unplaced;
    // An empty reading has zero parser errors too. Do not let that apparent
    // perfection discard a usable, explicitly reviewable partial reading.
    if(!bp.plies&&ap.plies)return true;
    if(ap.plies<bp.plies*.8||aw>bw)return false;
    return ap.plies>bp.plies||aw<bw||(a.styled&&!b.styled&&ap.plies>=bp.plies);
  };
  const net=new GlyphNet();
  const read=async (extra:ReadOptions={})=>{
    const reading=await readPdfLines(file,{...readOpts,pictures:true,captionOcr:true,...extra});
    await recoverScreenFigurines(reading,images,net,readOpts.signal);
    return reading;
  };
  try {
  const native=await read();
  let best=candidate(native,false,'native');
  const withWeight=(reading:Reading,reader:'native'|'paddle')=>{
    const copy=structuredClone(reading);
    if(!recoverScreenWeights(copy,images))return;
    const next=candidate(copy,true,reader);if(preferable(next,best))best=next;
  };
  withWeight(native,'native');
  // Reuse the bundled local alternative reader only when the first reading
  // is incomplete. No model downloads or upstream parser code are involved.
  const pack=findPpocr();let alternate:Reading|null=null;
  if(pack&&(best.parsed.res.stats.unplaced>0||(!best.styled&&best.parsed.score.stray>=4)||!best.parsed.score.plies)){
    const reading=await read({ocrEngine:'paddle',ppocr:pack}).catch(e=>{if(readOpts.signal?.aborted)throw e;return null;});
    if(reading){alternate=reading;const next=candidate(reading,false,'paddle');if(preferable(next,best))best=next;withWeight(reading,'paddle');}
  }
  // Only for a complete score without prose, comments, diagrams or variants.
  // When OCR has placed fewer moves, retain the longer reading for review.
  let score=best.parsed.res.stats.unplaced>0?readSimpleScreenScore(native,startFen,startMode):null;
  let scoreReader:'native'|'paddle'='native';
  if(!score&&best.parsed.res.stats.unplaced>0){
    const separated=structuredClone(native);
    if(splitScreenScoreNumbers(separated)){
      await recoverScreenFigurines(separated,images,net,readOpts.signal);
      score=readSimpleScreenScore(separated,startFen,startMode);
    }
  }
  if(!score&&alternate&&best.parsed.res.stats.unplaced>0){
    const separated=structuredClone(alternate);splitScreenScoreNumbers(separated);
    await recoverScreenFigurines(separated,images,net,readOpts.signal);
    score=readSimpleScreenScore(separated,startFen,startMode);
    if(score)scoreReader='paddle';
  }
  // Equal-width consecutive captures can be a single printed score cut into
  // parts. Retry their original pixels as one page; the strict score-only
  // parser below still rejects prose, broken sequences and illegal moves.
  const first=native.lines[0]?.segs.map(s=>s.text).join('')??'';
  const width=images[0]?.img.w??0,height=images.reduce((n,i)=>n+i.img.h,0);
  if(!score&&best.parsed.res.stats.unplaced>0&&/^\s*\d{4}\s+1\s+/.test(first)&&images.length>1&&images.length<=8&&width>0&&height<=6000&&width*height<=12_000_000&&images.every(i=>i.img.w===width&&i.dpi===images[0].dpi)){
    const px=new Uint8Array(width*height);let y=0;
    for(const image of images){px.set(image.img.px,y*width);y+=image.img.h;}
    const combined={img:{w:width,h:height,px},dpi:images[0].dpi},joined=file+'.score.pdf';
    try{
      fs.writeFileSync(joined,snipPdf([combined]));
      const reread=await readPdfLines(joined,{...readOpts,pictures:true,captionOcr:true});
      await recoverScreenFigurines(reread,[combined],net,readOpts.signal);
      score=readSimpleScreenScore(reread,startFen,startMode);
    }catch(e){if(readOpts.signal?.aborted)throw e;}finally{fs.rmSync(joined,{force:true});}
  }
  const recovered=score&&score.mainline().length>best.parsed.score.plies?score:null;
  if(recovered){
    const moves=recovered.mainline().length;
    const res={...best.parsed.res,games:[recovered],pgn:writeGame(recovered),stats:{...best.parsed.res.stats,games:1,moves,variations:0,comments:0,unplaced:0},warnings:[]};
    best={...best,reader:scoreReader,parsed:{...best.parsed,res,score:{plies:moves,stray:0}}};
  }
  const unplaced=best.parsed.res.stats.unplaced;
  const hasMainStyle=best.styled||best.book.paragraphs.some(p=>p.runs.some(r=>r.main));
  const stray=best.parsed.score.stray;
  const textPixels=median(best.book.paragraphs.length?native.lines.filter(l=>!l.diagram&&l.segs.some(s=>/\p{L}/u.test(s.text))).map(l=>l.size*(images[l.page-1]?.dpi??144)/72):[]);
  const lowResolution=textPixels>0&&textPixels<12;
  const unresolvedNotation=(best.parsed.res.pgn.match(/\b\d+\.(?:\s*\.)*\s*,?\s*[DSTL][a-h]?[1-8]?x?[a-h][1-8]/g)??[]).length;
  const commentMoveReferences=countCommentMoveReferences(best.parsed.res.games);
  const printed=native.lines.map(l=>l.segs.map(s=>s.text).join(' ')).join(' ');
  const firstNumber=/(?:^|\s)(\d{1,3})\s*[.…]+\s*(?:[KQRBNDTSL♔-♟]?[a-h]?[1-8]?[-x×]?[a-h][1-8]|[0O][-–][0O])/u.exec(printed);
  const needsPosition=!best.parsed.score.plies&&(!startFen||isStartFen(startFen))&&Number(firstNumber?.[1]??0)>1&&!best.book.paragraphs.some(p=>p.diagram);
  return {...best,recognition:{reader:best.reader,styleRecovered:hasMainStyle,unplaced,stray,unresolvedNotation,commentMoveReferences,textPixels:Math.round(textPixels*10)/10,lowResolution,needsPosition,scoreRecovered:Boolean(recovered),review:Boolean(recovered)||lowResolution||unresolvedNotation>0||commentMoveReferences>0||unplaced>0||!best.parsed.score.plies||stray>=Math.max(4,best.parsed.score.plies*.2),warnings:best.parsed.res.warnings}};
  } finally { await net.close(); }
}
