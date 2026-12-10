import type {Line,Seg} from './pdf.ts';
import {DESC_SRC,squeezeDescriptive} from '../../core/descriptive.ts';

/** Conservative OCR aliases in the syntax of descriptive move tables. */
export function normalizeDescriptiveOcr(text:string):string{
 return squeezeDescriptive(text.replace(/[—–−_]/g,'-').replace(/×/g,'x')
  .replace(/(Kt|[KQRBNP1-8])ch\.?(?=\s|$|[!?])/gi,'$1+')
  .replace(/\bCast[lIi1]es\b/g,'Castles').replace(/\bCastles(\s*[KQ]R)?\.(?=\s|$)/g,'Castles$1')
  .replace(/(^|\s)(OR|O|C|0)(?=-)/g,(_m,a,b)=>a+(b==='OR'?'QR':'Q'))
  .replace(/(^|\s)F(?=-[KQRBN])/g,'$1P').replace(/\(\s*\)R(?=-)/g,'QR')
  .replace(/([x-])[O0](?=(?:kst|Kt|[RBN])?[1-8Iil])/g,'$1Q')
  .replace(/([KQ])kst(?=[1-8])/g,'$1Kt')
  .replace(/(?<![-xA-Za-z])(Kt|[KQRBNP])((?:[KQ](?:Kt|[RBN])?|Kt|[RBN])[1-8])(?=$|[\s+#!?.,;)])/g,'$1-$2')
 ).replace(/(ch|[+†‡])\.(?=\s|$)/gi,'$1');
}

/** A missing OCR gap must not turn "QxKt P-K4" into one greedy capture. */
export function splitDescriptivePair(text:string):string{
 const m=/^(\d{1,3})\s*\.?\s*(.*)$/.exec(text);if(!m)return text;
 const tail=/(?:\s*\([a-z]\))*\s*$/.exec(m[2])![0],body=m[2].slice(0,m[2].length-tail.length).trim();
 const pair=new RegExp('^('+DESC_SRC+'[+#!?]*)(\\s*\\([a-z]\\))?\\s*('+DESC_SRC+'[+#!?]*)$').exec(body);
 return pair?`${m[1]}. ${pair[1]}${pair[2]?' '+pair[2].trim():''} ${m[1]}... ${pair[3]}${tail.trim()?' '+tail.trim():''}`:text;
}

type Word={seg:Seg;line:Line;index:number};
type Anchor={word:Word;raw:string;num:number;tail:string};
const text=(line:Line)=>line.segs.map(s=>s.text).join(' ').trim();
const y=(w:Word)=>w.seg.inkY??w.line.y;
const median=(xs:number[])=>[...xs].sort((a,b)=>a-b)[xs.length>>1]??0;
const gameHead=(s:string)=>/^(?:(?:first|second|third|fourth|fifth|sixth|seventh|eighth|ninth|tenth)\s+game|game\s+\d{1,3})[. ]*$/i.test(s);
const number=(s:string):{raw:string;num:number;tail:string}|null=>{
 const m=/^([\dIlioS]{1,3})(?:[.)]|\s)*(.*)$/.exec(s.trim());if(!m)return null;
 const n=Number(m[1].replace(/[Ili]/g,'1').replace(/o/g,'0').replace(/S/g,'5'));
 if(!Number.isInteger(n)||n<1||n>250||m[2]&&!/^(?:Kt|Cast|[KQRBPNO])/.test(m[2]))return null;
 return {raw:m[1],num:n,tail:m[2]};
};

/** Reconstruct numbered score tables using their number columns and baselines.
 * White/black columns and adjacent table halves may be staggered in a scan.
 * Only repeated, consecutive numeric columns in descriptive score blocks qualify.
 * Footnotes and prose remain in their original lines outside the reconstructed rows.
 */
export function reconstructDescriptiveTables(lines:Line[],onRepair?:(page:number,raw:string,corrected:string)=>void):Line[]{
 const starts=lines.flatMap((l,i)=>gameHead(text(l))?[i]:[]);if(!starts.length)return lines;
 const replacements=new Map<number,Line[]>(),used=new Set<Seg>();
 for(let gi=0;gi<starts.length;gi++){
  const from=starts[gi]+1,to=starts[gi+1]??lines.length,block=lines.slice(from,to);
  if((block.map(text).join(' ').match(new RegExp(DESC_SRC,'g'))??[]).length<12)continue;
  const words:Word[]=block.flatMap((line,j)=>line.diagram?[]:line.segs.filter(s=>s.font.startsWith('ocr')).map(seg=>({seg,line,index:from+j})));
  const anchors:Anchor[]=[];
  for(const word of words){
   const n=number(word.seg.text);if(!n)continue;
   const nearby=words.some(w=>w!==word&&w.line.page===word.line.page&&w.seg.x>=word.seg.end-word.line.size*.3&&w.seg.x<word.seg.end+word.line.size*6&&Math.abs(y(w)-y(word))<word.line.size*.8&&/^(?:[KQ]?(?:Kt|[RBNP])(?:[-x]|$)|[KQ](?:[-x]|$)|Cast)/.test(normalizeDescriptiveOcr(w.seg.text.trim())));
   if(n.tail||nearby)anchors.push({word,...n});
  }
  const clusters:Anchor[][]=[];
  for(const a of anchors){const group=clusters.find(g=>g[0].word.line.page===a.word.line.page&&Math.abs(median(g.map(x=>x.word.seg.x))-a.word.seg.x)<a.word.line.size*1.1);if(group)group.push(a);else clusters.push([a]);}
  const columns:Array<{rows:Anchor[];base:number;pitch:number;x:number}>=[];
  for(const cluster of clusters){
   cluster.sort((a,b)=>y(b.word)-y(a.word));
   const unique=cluster.filter((a,i)=>!i||a.raw!==cluster[i-1].raw||Math.abs(y(a.word)-y(cluster[i-1].word))>1);
   if(unique.length<4)continue;
   const pitch=median(unique.slice(1).map((a,i)=>y(unique[i].word)-y(a.word)));if(pitch<=0)continue;
   const runs:Anchor[][]=[];let run:Anchor[]=[];
   for(const a of unique){if(run.length&&y(run.at(-1)!.word)-y(a.word)>pitch*1.9){runs.push(run);run=[];}run.push(a);}if(run.length)runs.push(run);
   for(const rows of runs){
    if(rows.length<4)continue;
    const votes=new Map<number,number>();rows.forEach((a,i)=>votes.set(a.num-i,(votes.get(a.num-i)??0)+1));
    const [base,count]=[...votes].sort((a,b)=>b[1]-a[1])[0];if(base<1||count/rows.length<.8)continue;
    columns.push({rows,base,pitch,x:median(rows.map(a=>a.word.seg.x))});
   }
  }
  if(!columns.length)continue;
  const recovered:Array<{num:number;line:Line;tokens:Word[];anchor:Anchor}>=[];
  for(const col of columns){
   const page=col.rows[0].word.line.page;
   const right=columns.filter(c=>c!==col&&c.rows[0].word.line.page===page&&c.x>col.x+col.rows[0].word.line.size*5).sort((a,b)=>a.x-b.x)[0];
   const x0=col.x-col.rows[0].word.line.size*.7,x1=right?right.x-col.rows[0].word.line.size*1.3:Infinity;
   const top=y(col.rows[0].word),headers=words.filter(w=>w.line.page===page&&w.seg.x>x0&&w.seg.x<x1&&y(w)>top&&y(w)<top+col.pitch*6);
   const white=headers.find(w=>/^White[.:]?$/i.test(w.seg.text.trim()));
   const black=white?headers.find(w=>/^Black[.:]?$/i.test(w.seg.text.trim())&&w.seg.x>white.seg.x):undefined;
   const measured=white&&black?(y(black)-y(white))/(black.seg.x-white.seg.x):0;
   const slope=Math.abs(measured)<.1?measured:0;
   const buckets=col.rows.map(()=>[] as Word[]);
   for(const w of words){if(w.line.page!==page||w.seg.x<x0||w.seg.x>=x1)continue;
    let best=-1,distance=Infinity;col.rows.forEach((a,i)=>{const d=Math.abs(y(a.word)-(y(w)-slope*(w.seg.x-a.word.seg.x)));if(d<distance){best=i;distance=d;}});
    if(best>=0&&distance<col.pitch*.75)buckets[best].push(w);
   }
   col.rows.forEach((a,i)=>{
    const tokens=buckets[i].sort((a,b)=>a.seg.x-b.seg.x);if(!tokens.includes(a.word))return;
    const rest=tokens.filter(w=>w!==a.word).map(w=>w.seg.text.trim()).join(' ');
    const raw=normalizeDescriptiveOcr((`${a.tail} ${rest}`).trim());
    if((raw.match(new RegExp(DESC_SRC,'g'))??[]).length<1)return;
    const num=col.base+i,line={...a.word.line,x:a.word.seg.x,segs:[{text:num+'. '+raw,x:a.word.seg.x,end:Math.max(...tokens.map(w=>w.seg.end)),font:'ocr-b'}]};
    recovered.push({num,line,tokens,anchor:a});
   });
  }
  const seen=new Set<number>();if(recovered.some(r=>seen.has(r.num)?true:(seen.add(r.num),false)))continue;
  recovered.sort((a,b)=>a.num-b.num);
  if(recovered.length<4||recovered[0].num!==1||recovered.some((r,i)=>r.num!==i+1))continue;
  const at=Math.min(...recovered.flatMap(r=>r.tokens.map(w=>w.index)));
  replacements.set(at,recovered.map(r=>r.line));
  for(const row of recovered){for(const w of row.tokens)used.add(w.seg);if(row.anchor.num!==row.num)onRepair?.(row.line.page,row.anchor.raw,String(row.num));}
 }
 if(!replacements.size)return lines;
 const result:Line[]=[];
 lines.forEach((l,i)=>{if(replacements.has(i))result.push(...replacements.get(i)!);const segs=l.segs.filter(s=>!used.has(s));if(l.diagram||segs.length)result.push(segs.length===l.segs.length?l:{...l,x:segs[0].x,segs});});
 return result;
}
