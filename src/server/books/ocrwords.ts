import type {PLine,RecChar} from './figurines.ts';

export type WordRepair={from:number;to:number;choices:string[];literal?:string};
export type GlyphWord={line:number;from:number;to:number;span:number;plain?:boolean;supplemental?:boolean};
const raw=(l:PLine)=>l.chars.map(c=>c.ch).join('').trim();
const suffix=/^[a-h]?[1-8]?x?[a-h][1-8][+#]?[!?]{0,2}$/;
/** Keep only alternatives actually supported by the OCR model, then apply SAN
 * syntax. The legal position resolves any surviving ambiguity in bookparse. */
export function moveSuffixes(chars:RecChar[],whole=false):string[]{
 let beam=[{text:'',score:1}];
 for(const c of chars){
  const normalized=(ch:string)=>ch.replace(/×/g,'x').replace(/[lI|]/g,'1');
  const options=[{ch:normalized(c.ch),p:c.p},...(c.alternatives??[]).filter(a=>a.p>=.01).map(a=>({ch:normalized(a.ch),p:a.p}))];
  const seen=new Set<string>();
  const unique=options.filter(a=>!seen.has(a.ch)&&(seen.add(a.ch),true));
  beam=beam.flatMap(b=>unique.map(a=>({text:b.text+a.ch,score:b.score*a.p}))).sort((a,b)=>b.score-a.score).slice(0,32);
 }
 const candidates=beam.flatMap(b=>whole&&/^[1-8]/.test(b.text)?[b.text.slice(1)]:suffix.test(b.text)?[b.text]:Array.from({length:whole?3:1},(_,n)=>b.text.slice(n))).filter(t=>suffix.test(t));
 return [...new Set(candidates)].slice(0,8);
}

/** Retry figurine words only in rankless-capture scans with aligned score rows
 * or explicitly numbered inline moves, including their wrapped continuation. */
export function scoreGlyphWords(lines:PLine[]):GlyphWord[]{
 if((lines.map(raw).join(' ').match(/\b(?:ab|ba|bc|cb|cd|dc|de|ed|ef|fe|fg|gf|gh|hg)\b/g)??[]).length<1)return [];
 const anchors=lines.flatMap((l,i)=>{const t=raw(l),m=/^(\d{1,3})(?:\s|[.a-h]|$)/.exec(t);return m&&+m[1]<=150&&t.length<65?[{i,x:l.box.x0,y:(l.box.y0+l.box.y1)/2,em:l.em,num:+m[1]}]:[];});
 const columns:typeof anchors[]=[];
 for(const a of anchors){const c=columns.find(c=>Math.abs(c[0].x-a.x)<a.em*.7);if(c)c.push(a);else columns.push([a]);}
 const stable=columns.filter(c=>c.length>=4&&new Set(c.map(a=>a.num)).size>=4).flat();
 const numberedStart=(t:string)=>/^\D{0,2}\d{1,3}(?:[ .]|[a-h])/.test(t);
 const inline=lines.flatMap((l,i)=>{const t=raw(l);return numberedStart(t)||/(?:^|\s)\d{1,3}\s*(?:\.\s*){0,3}\S{0,2}[x×]?[a-h][1-8]/.test(t)||((t.match(/(?:^|\s)\d{1,3}\s/g)??[]).length>=3&&!/[A-Za-z]{4}/.test(t))?[i]:[];});
 const result:GlyphWord[]=[];
 lines.forEach((l,i)=>{
  const y=(l.box.y0+l.box.y1)/2,t=raw(l);
  const table=t.length<65&&stable.some(a=>Math.abs(y-a.y)<Math.max(a.em,l.em)*.65&&l.box.x0>=a.x-l.em&&l.box.x0-a.x<l.em*20);
  const continuation=inline.some(j=>j===i||(l.box.y0>lines[j].box.y0&&l.box.y0-lines[j].box.y1<l.em*1.6&&Math.abs(l.box.x0-lines[j].box.x0)<l.em*2&&t.length<65));
  if(!table&&!continuation)return;
  const runs:number[][]=[];let run:number[]=[];
  for(let k=0;k<l.glyphs.length;k++){if(run.length&&l.glyphs[k].x0-l.glyphs[run.at(-1)!].x1>l.em*.3){runs.push(run);run=[];}run.push(k);}if(run.length)runs.push(run);
  for(const [order,ids] of runs.entries()){
   if(ids.length<2||ids.length>12)continue;
   const first=l.glyphs[ids[0]],tiny=first.y1-first.y0<l.em*.3;
   const span=tiny&&ids.length>=3&&l.glyphs[ids[1]].x0-first.x1<l.em*.12?2:1;
   const gs=ids.slice(0,span).map(k=>l.glyphs[k]);
   const w=Math.max(...gs.map(g=>g.x1))-Math.min(...gs.map(g=>g.x0))+1,h=Math.max(...gs.map(g=>g.y1))-Math.min(...gs.map(g=>g.y0))+1;
   const plain=order<3&&numberedStart(t);
   if(!plain&&(w<l.em*.36||h<l.em*.52||w>l.em*1.5||w<h*.58))continue;
   result.push({line:i,from:ids[0],to:ids.at(-1)!,span,plain});
  }
 });
 return result;
}

export function repairMarker(choices:string[]):string{
 const nag=/[!?]{1,2}$/.exec(choices[0])?.[0]??'';
 return '⟦'+[...new Set(choices.map(c=>c.replace(/[!?]+$/,'')))].join('|')+'⟧'+nag;
}
export function visibleOcrWord(text:string):string{return text.replace(/⟦([^|⟧]+)(?:\|[^⟧]+)*⟧/g,'$1');}

/** Discard detached ink from a neighbouring line without losing a queen's
 * detached crown or a king's cross near the principal connected component. */
export function isolateInlineGlyph(img:import('./vision.ts').Gray):import('./vision.ts').Gray{
 const {w,h,px}=img,seen=new Uint8Array(w*h),components:Array<{points:number[];x0:number;x1:number;y0:number;y1:number}>=[];
 for(let k=0;k<px.length;k++){
  if(seen[k]||px[k]>=200)continue;
  const c={points:[] as number[],x0:w,x1:0,y0:h,y1:0},stack=[k];seen[k]=1;
  while(stack.length){const i=stack.pop()!,x=i%w,y=Math.floor(i/w);c.points.push(i);c.x0=Math.min(c.x0,x);c.x1=Math.max(c.x1,x);c.y0=Math.min(c.y0,y);c.y1=Math.max(c.y1,y);
   for(let dy=-1;dy<=1;dy++)for(let dx=-1;dx<=1;dx++){const xx=x+dx,yy=y+dy;if(xx<0||xx>=w||yy<0||yy>=h)continue;const j=yy*w+xx;if(!seen[j]&&px[j]<200){seen[j]=1;stack.push(j);}}
  }components.push(c);
 }
 components.sort((a,b)=>b.points.length-a.points.length);if(!components.length)return img;
 const main=components[0],margin=Math.max(main.x1-main.x0+1,main.y1-main.y0+1)*.14;
 const kept=components.filter(c=>Math.max(0,main.x0-c.x1,c.x0-main.x1)<=margin&&Math.max(0,main.y0-c.y1,c.y0-main.y1)<=margin);
 const x0=Math.min(...kept.map(c=>c.x0)),x1=Math.max(...kept.map(c=>c.x1)),y0=Math.min(...kept.map(c=>c.y0)),y1=Math.max(...kept.map(c=>c.y1)),out=new Uint8Array((x1-x0+1)*(y1-y0+1)).fill(255);
 for(const c of kept)for(const i of c.points){const x=i%w,y=Math.floor(i/w);out[(y-y0)*(x1-x0+1)+x-x0]=px[i];}
 return {w:x1-x0+1,h:y1-y0+1,px:out};
}

/** Split a detector box which contains neighbouring columns and several text
 * baselines. Cuts pass through empty ink bands; no letters are cut or guessed. */
export function splitInkLines(img:import('./vision.ts').Gray,em:number):Array<{x0:number;x1:number;y0:number;y1:number}>{
 const {w,h,px}=img,columns:Array<[number,number]>=[];let best:[number,number]|null=null;
 for(let x=Math.floor(w*.35);x<w*.65;x++){
  let ink=0;for(let y=0;y<h;y++)if(px[y*w+x]<160)ink++;
  if(ink>1)continue;
  const start=x;
  while(x+1<w*.65){let n=0;for(let y=0;y<h;y++)if(px[y*w+x+1]<160)n++;if(n>1)break;x++;}
  if(!best||x-start>best[1]-best[0])best=[start,x+1];
 }
 if(best&&best[1]-best[0]>=em*.6)columns.push([0,best[0]],[best[1],w]);else columns.push([0,w]);
 const out:Array<{x0:number;x1:number;y0:number;y1:number}>=[];
 for(const [x0,x1]of columns){
  const rows=[] as number[];
  for(let y=0;y<h;y++){let n=0;for(let x=x0;x<x1;x++)if(px[y*w+x]<160)n++;rows.push(n);}
  for(let y=0;y<h;y++){
   if(!rows[y])continue;const start=y;let n=0;while(y<h&&rows[y]){n+=rows[y];y++;}
   if(y-start<em*.35&&n<em*.6)continue;
   out.push({x0,x1,y0:Math.max(0,start-3),y1:Math.min(h,y+3)});
  }
 }
 return out.length>=2?out:[];
}

/** Region retries overlap the original detector's neighbouring boxes. Keep one
 * copy of each physical word, preferring a complete repaired move over a broken
 * reading of the same ink. Never merge spatially separate occurrences. */
export function deduplicateOcrWords(lines:import('./figurines.ts').PWord[][]):import('./figurines.ts').PWord[][]{
 const candidates=lines.flatMap((words,line)=>words.map(word=>({word,line})));
 const area=(w:import('./figurines.ts').PWord)=>(w.x1-w.x0)*(w.y1-w.y0);
 candidates.sort((a,b)=>Number(b.word.text.includes('⟦'))-Number(a.word.text.includes('⟦'))||area(a.word)-area(b.word));
 const kept:typeof candidates=[];
 for(const c of candidates){
  const duplicate=kept.some(k=>{
   const a=c.word,b=k.word,iw=Math.max(0,Math.min(a.x1,b.x1)-Math.max(a.x0,b.x0)),ih=Math.max(0,Math.min(a.y1,b.y1)-Math.max(a.y0,b.y0));
   if(iw/Math.min(a.x1-a.x0,b.x1-b.x0)<.8||ih/Math.min(a.y1-a.y0,b.y1-b.y0)<.75)return false;
   const plain=(s:string)=>visibleOcrWord(s).replace(/[!?.,+#×]/g,'');
   if(plain(a.text)===plain(b.text))return true;
   return b.text.includes('⟦')&&area(b)>=area(a)*.5&&/^[\p{L}0-9×♔-♟\uE000-\uF8FF!?+#.-]{1,14}$/u.test(a.text);
  });
  if(!duplicate)kept.push(c);
 }
 return lines.map((_words,line)=>kept.filter(k=>k.line===line).map(k=>k.word).sort((a,b)=>a.x0-b.x0));
}
