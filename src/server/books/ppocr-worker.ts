/**
 * Η διεργασία του αναγνώστη (βλ. `ppocr.ts`): φορτώνει το onnxruntime και τα δύο μοντέλα του PP-OCRv6 από το πακέτο και
 * διαβάζει μία σελίδα ανά μήνυμα: εντοπισμός γραμμών (det), ανάγνωση κάθε γραμμής (rec) με θέση και σιγουριά ανά
 * χαρακτήρα, και οι γλύφοι και τα υποψήφια σύμβολα κομματιών της (`figurines.ts`).
 *
 * Προεπεξεργασία όπως στο PaddleX (inference.yml): rec ύψος 48, (x/255 − 0,5)/0,5, γέμισμα δεξιά· det πλευρές
 * πολλαπλάσια του 32, μέσος/απόκλιση του ImageNet, κατώφλι χάρτη 0,2, πλαισίου 0,45, διεύρυνση 1,4. Τα βιβλία είναι
 * ίσια, άρα τα πλαίσια των γραμμών είναι παράλληλα στους άξονες.
 *
 * Τελειώνει μόνο όταν τη σκοτώσει ο server (ή όταν χαθεί η σύνδεση μαζί του): ΠΟΤΕ με process.exit, γιατί με φορτωμένο
 * το onnxruntime η έξοδος κόλλησε τη διεργασία (έμεινε με ένα νήμα σε αναμονή και δεν τερματιζόταν ούτε με taskkill).
 */
import fs from 'node:fs';
import { createRequire } from 'node:module';
import { analyseLine, glyphRaw, blurVec, isDotLine, moveDots, V, type Box, type Cand, type PLine, type RecChar } from './figurines.ts';
import {scoreGlyphWords,moveSuffixes,isolateInlineGlyph,splitInkLines} from './ocrwords.ts';
import { resize, type Gray } from './vision.ts';

/* eslint-disable @typescript-eslint/no-explicit-any */
type Ort = any;

interface Init {
  runtime: string;
  det: string;
  rec: string;
  dict: string;
  fig?: string;
  wordRec?: string;
  wordDict?: string;
  threads: number;
  /** η μεγαλύτερη πλευρά της εικόνας στον εντοπισμό γραμμών */
  detSide: number;
}

const die = (): never => {
  process.kill(process.pid, 'SIGKILL');
  throw new Error('unreachable');
};

/** Το λεξικό χαρακτήρων από το inference.yml του μοντέλου (λίστα YAML `character_dict`). */
export function loadDict(yml: string): string[] {
  const lines = fs.readFileSync(yml, 'utf8').split(/\r?\n/);
  const i0 = lines.findIndex((l) => /^\s*character_dict:/.test(l));
  const out: string[] = [];
  for (let i = i0 + 1; i < lines.length; i++) {
    const m = /^\s*-(?: (.*))?$/.exec(lines[i]);
    if (!m) break;
    let s = m[1] ?? '';
    if (s.startsWith("'") && s.endsWith("'") && s.length >= 2) s = s.slice(1, -1).replace(/''/g, "'");
    else if (s.startsWith('"') && s.endsWith('"') && s.length >= 2) {
      s = JSON.parse(
        s
          .replace(/\\x([0-9a-fA-F]{2})/g, '\\u00$1')
          .replace(/\\U([0-9a-fA-F]{8})/g, (_, h: string) => String.fromCodePoint(parseInt(h, 16)))
          .replace(/\\N/g, '\\u0085')
          .replace(/\\_/g, '\\u00a0')
          .replace(/\\L/g, '\\u2028')
          .replace(/\\P/g, '\\u2029')
          .replace(/\\e/g, '\\u001b')
          .replace(/\\a/g, '\\u0007')
          .replace(/\\0/g, '\\u0000')
          .replace(/\\v/g, '\\u000b'),
      ) as string;
    }
    out.push(s);
  }
  // (θέση 0: το «κενό» του CTC· στο τέλος το διάστημα)
  return ['', ...out, ' '];
}

function crop(img: Gray, b: Box): Gray {
  const w = Math.max(1, b.x1 - b.x0);
  const h = Math.max(1, b.y1 - b.y0);
  const px = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) px.set(img.px.subarray((b.y0 + y) * img.w + b.x0, (b.y0 + y) * img.w + b.x0 + w), y * w);
  return { w, h, px };
}

/** Πλαίσια γραμμών κειμένου: συνδεδεμένες περιοχές του χάρτη πιθανότητας, διευρυμένες. */
async function findLines(ort: Ort, s: Ort, img: Gray, side: number): Promise<Box[]> {
  const k = Math.min(1, side / Math.max(img.w, img.h));
  const W = Math.max(32, Math.round((img.w * k) / 32) * 32);
  const H = Math.max(32, Math.round((img.h * k) / 32) * 32);
  const r = W === img.w && H === img.h ? img : resize(img, W, H);
  const mean = [0.485, 0.456, 0.406];
  const std = [0.229, 0.224, 0.225];
  const data = new Float32Array(3 * H * W);
  for (let c = 0; c < 3; c++) for (let i = 0; i < H * W; i++) data[c * H * W + i] = (r.px[i] / 255 - mean[c]) / std[c];
  const out = await s.run({ [s.inputNames[0]]: new ort.Tensor('float32', data, [1, 3, H, W]) });
  const pr = out[s.outputNames[0]].data as Float32Array;
  const thresh = 0.2;
  const lab = new Uint8Array(H * W);
  const boxes: Box[] = [];
  const stack: number[] = [];
  for (let i = 0; i < H * W; i++) {
    if (lab[i] || pr[i] <= thresh) continue;
    let x0 = W;
    let y0 = H;
    let x1 = 0;
    let y1 = 0;
    let sum = 0;
    let n = 0;
    lab[i] = 1;
    stack.push(i);
    while (stack.length) {
      const j = stack.pop()!;
      const x = j % W;
      const y = (j - x) / W;
      sum += pr[j];
      n++;
      if (x < x0) x0 = x;
      if (x > x1) x1 = x;
      if (y < y0) y0 = y;
      if (y > y1) y1 = y;
      if (x > 0 && !lab[j - 1] && pr[j - 1] > thresh) (lab[j - 1] = 1), stack.push(j - 1);
      if (x < W - 1 && !lab[j + 1] && pr[j + 1] > thresh) (lab[j + 1] = 1), stack.push(j + 1);
      if (y > 0 && !lab[j - W] && pr[j - W] > thresh) (lab[j - W] = 1), stack.push(j - W);
      if (y < H - 1 && !lab[j + W] && pr[j + W] > thresh) (lab[j + W] = 1), stack.push(j + W);
    }
    const bw = x1 - x0 + 1;
    const bh = y1 - y0 + 1;
    if (Math.min(bw, bh) < 3 || sum / n < 0.45) continue;
    const grow = (bw * bh * 1.4) / (2 * (bw + bh));
    const sx = img.w / W;
    const sy = img.h / H;
    boxes.push({
      x0: Math.max(0, Math.floor((x0 - grow) * sx)),
      y0: Math.max(0, Math.floor((y0 - grow) * sy)),
      x1: Math.min(img.w, Math.ceil((x1 + 1 + grow) * sx)),
      y1: Math.min(img.h, Math.ceil((y1 + 1 + grow) * sy)),
    });
  }
  return boxes;
}

/** Μία γραμμή κειμένου (απόκομμα): οι χαρακτήρες με τη θέση (0..1 του πλάτους) και τη σιγουριά τους. */
async function readLine(ort: Ort, s: Ort, dict: string[], img: Gray, alternatives=false): Promise<RecChar[]> {
  const H = 48;
  const rw = Math.min(3200, Math.max(1, Math.ceil((H * img.w) / img.h)));
  const W = Math.max(320, rw);
  const r = img.h === H && img.w === rw ? img : resize(img, rw, H);
  const data = new Float32Array(3 * H * W);
  for (let y = 0; y < H; y++)
    for (let x = 0; x < rw; x++) {
      const v = (r.px[y * rw + x] / 255 - 0.5) / 0.5;
      data[y * W + x] = v;
      data[H * W + y * W + x] = v;
      data[2 * H * W + y * W + x] = v;
    }
  const out = await s.run({ [s.inputNames[0]]: new ort.Tensor('float32', data, [1, 3, H, W]) });
  const o = out[s.outputNames[0]];
  const [, T, C] = o.dims as number[];
  if (C !== dict.length) throw new Error(`Το λεξικό του μοντέλου δεν ταιριάζει (${dict.length} ≠ ${C})`);
  const d = o.data as Float32Array;
  const chars: RecChar[] = [];
  let prev = 0;
  for (let t = 0; t < T; t++) {
    let best = 0;
    let bp = -1;
    const off = t * C;
    for (let c = 0; c < C; c++) {
      if (d[off + c] > bp) {
        bp = d[off + c];
        best = c;
      }
    }
    if (best !== 0 && best !== prev) {
      const alts=alternatives?dict.flatMap((ch,c)=>/^[a-h1-8x+#!?]$/.test(ch)?[{ch,p:d[off+c]}]:[]).sort((a,b)=>b.p-a.p).slice(0,5):undefined;
      chars.push({ ch: dict[best], x: Math.min(1, ((t + 0.5) / T) * (W / rw)), p: bp,...(alts?{alternatives:alts}:{}) });
    }
    prev = best;
  }
  return chars;
}

let ort: Ort = null;
let det: Ort = null;
let rec: Ort = null;
let fig: Ort = null;
let dict: string[] = [];
let detSide = 1600;
let alternate:Promise<{rec:Ort;dict:string[]}>|null=null;
let alternatePaths:Pick<Init,'wordRec'|'wordDict'>={};
let sessionOptions:object={};

/** Ομαδική ταξινόμηση όλων των υποψήφιων συμβόλων της σελίδας σε μία κλήση ONNX (`[N,1,32,32]` -> softmax `[N,6]`). */
async function classifyCands(o: Ort, s: Ort, cands: Cand[]): Promise<void> {
  const n = cands.length;
  if (!n) return;
  const side = V * V;
  const data = new Float32Array(n * side);
  for (let i = 0; i < n; i++) {
    const src = cands[i].raw ?? cands[i].vec;
    const off = i * side;
    for (let j = 0; j < side; j++) data[off + j] = (255 - src[j]) / 255;
  }
  const out = await s.run({ [s.inputNames[0]]: new o.Tensor('float32', data, [n, 1, V, V]) });
  const logits = out[s.outputNames[0]].data as Float32Array;
  for (let i = 0; i < n; i++) {
    const off = i * 6;
    let mx = -Infinity;
    for (let k = 0; k < 6; k++) if (logits[off + k] > mx) mx = logits[off + k];
    const probs = new Float32Array(6);
    let sum = 0;
    for (let k = 0; k < 6; k++) {
      probs[k] = Math.exp(logits[off + k] - mx);
      sum += probs[k];
    }
    for (let k = 0; k < 6; k++) probs[k] /= sum;
    cands[i].probs = probs;
  }
}

async function init(m: Init): Promise<void> {
  ort = createRequire(import.meta.url)(m.runtime);
  const opts = { intraOpNumThreads: m.threads, interOpNumThreads: 1, logSeverityLevel: 3 };
  sessionOptions=opts;alternatePaths={wordRec:m.wordRec,wordDict:m.wordDict};
  det = await ort.InferenceSession.create(m.det, opts);
  rec = await ort.InferenceSession.create(m.rec, opts);
  fig = null;
  if (m.fig && fs.existsSync(m.fig)) {
    try {
      fig = await ort.InferenceSession.create(m.fig, opts);
    } catch {
      fig = null;
    }
  }
  dict = loadDict(m.dict);
  detSide = m.detSide;
}

async function readPage(page: number, img: Gray): Promise<{ lines: PLine[]; cands: Cand[] }> {
  const lines: PLine[] = [];
  const cands: Cand[] = [];
  for (const box of await findLines(ort, det, img, detSide)) {
    if (box.y1 - box.y0 < 12 || box.x1 - box.x0 < 4) continue;
    const c = crop(img, box);
    const chars = await readLine(ort, rec, dict, c);
    if (!chars.length) continue;
    const res = analyseLine(c, chars, box, c.h / 1.05, page, lines.length);
    // κουκκίδες μόνες τους («3 … f5»): το μοντέλο τις διαβάζει «..», «●» ή «…»
    if (isDotLine(res.l)) res.l.chars.splice(0, res.l.chars.length, { ch: '…', x: 0.5, p: 1 });
    lines.push(res.l);
    cands.push(...res.cands);
  }
  if((lines.map(l=>l.chars.map(c=>c.ch).join('')).join(' ').match(/\b(?:ab|ba|bc|cb|cd|dc|de|ed|ef|fe|fg|gf|gh|hg)\b/g)??[]).length>=2){
    const records=lines.map((l,i)=>({l,cands:cands.filter(c=>c.line===i)}));
    lines.length=0;cands.length=0;
    for(const record of records){
      const {l}=record,c=crop(img,l.box);let replacements:Array<{l:PLine;cands:Cand[]}>|null=null;
      // Low-resolution detection may join several skewed rows/columns into one
      // tall box. Retry that small region at its original raster resolution.
      if(c.h>l.em*1.7&&c.w>l.em*7&&l.glyphs.length>20){
        const cuts=splitInkLines(c,l.em);
        const boxes=cuts.length?cuts:(await findLines(ort,det,c,Math.min(1800,detSide))).filter(b=>b.y1-b.y0<c.h*.8&&b.x1-b.x0>l.em*1.5);
        let ink=0,covered=0;
        for(let y=0;y<c.h;y++)for(let x=0;x<c.w;x++)if(c.px[y*c.w+x]<160){ink++;if(boxes.some(b=>x>=b.x0&&x<b.x1&&y>=b.y0&&y<b.y1))covered++;}
        if(boxes.length>=2&&ink&&covered/ink>=.98){
          replacements=[];
          for(const b of boxes){const patch=crop(c,b),chars=await readLine(ort,rec,dict,patch);if(!chars.length){replacements=null;break;}
            const box={x0:l.box.x0+b.x0,x1:l.box.x0+b.x1,y0:l.box.y0+b.y0,y1:l.box.y0+b.y1};
            replacements.push(analyseLine(patch,chars,box,patch.h/1.05,page,0));
          }
        }
      }
      for(const r of replacements??[record]){for(const cand of r.cands)cand.line=lines.length;lines.push(r.l);cands.push(...r.cands);}
    }
  }
  if (fig && cands.length) await classifyCands(ort, fig, cands);
  if(fig)await repairScoreWords(page,img,lines,cands);
  // το unblurred patch χρειάζεται μόνο στον ταξινομητή· δεν περνά στο IPC
  for (const c of cands) delete c.raw;
  // και όσες δεν βρήκε καθόλου ο εντοπισμός
  lines.push(...moveDots(img, lines, page));
  return { lines, cands };
}

/** Local word retries keep the figurine out of the text reader's input. Neither
 * a missing rank nor a confused file is invented: alternatives come from pixel
 * recognition and are retained until the legal game position is available. */
async function repairScoreWords(page:number,img:Gray,lines:PLine[],detected:Cand[]):Promise<void>{
  const words=scoreGlyphWords(lines),eligible=new Set(words.map(w=>w.line));
  // A move may share an OCR word with the next move number. The detector's
  // figurine candidates still locate its prefix; its recognized destination
  // rank locates the end without consuming the following number or move.
  for(const cand of detected){
    if(!eligible.has(cand.line))continue;
    const l=lines[cand.line],indices=l.chars.map((_c,i)=>i).filter(i=>l.assign[i]>=cand.glyph+cand.span);
    const after=indices.slice(0,10).map(i=>l.chars[i].ch).join('');
    const m=/^\s*[a-h]??[1-8]??[x×]?[a-h][1-8lI]/.exec(after);if(!m)continue;
    const to=l.assign[indices[m[0].length-1]];
    if(to<cand.glyph+cand.span||l.glyphs[to].x1-l.glyphs[cand.glyph].x0>l.em*6)continue;
    if(!words.some(w=>w.line===cand.line&&w.from===cand.glyph&&w.to===to&&w.span===cand.span))words.push({line:cand.line,from:cand.glyph,to,span:cand.span,supplemental:true});
  }
  words.splice(1000);
  const boxes=words.map(w=>{
    const l=lines[w.line],gs=l.glyphs.slice(w.from,w.from+w.span);
    return {x0:l.box.x0+Math.min(...gs.map(g=>g.x0)),x1:l.box.x0+Math.max(...gs.map(g=>g.x1))+1,y0:l.box.y0+Math.min(...gs.map(g=>g.y0)),y1:l.box.y0+Math.max(...gs.map(g=>g.y1))+1};
  });
  const cands:Cand[]=boxes.map((b,i)=>{const clean=isolateInlineGlyph(crop(img,b)),raw=glyphRaw(clean,{x0:0,y0:0,x1:clean.w-1,y1:clean.h-1});return {page,line:words[i].line,glyph:words[i].from,span:words[i].span,vec:blurVec(raw),raw,ch:'',p:0,move:true};});
  await classifyCands(ort,fig,cands);
  for(let i=0;i<words.length;i++){
    const w=words[i],l=lines[w.line],ps=cands[i].probs!;
    if(w.supplemental&&l.wordRepairs?.some(r=>r.from<w.from+w.span&&r.to>=w.from))continue;
    const retryPlain=async()=>{
      if(!w.plain)return;
      const gs=l.glyphs.slice(w.from,w.to+1),b={x0:l.box.x0+Math.min(...gs.map(g=>g.x0)),x1:l.box.x0+Math.max(...gs.map(g=>g.x1))+1,y0:l.box.y0+Math.min(...gs.map(g=>g.y0)),y1:l.box.y0+Math.max(...gs.map(g=>g.y1))+1};
      const texts:string[]=[];
      for(const pad of [2,5]){const box={x0:Math.max(0,b.x0-pad),y0:Math.max(0,b.y0-pad),x1:Math.min(img.w,b.x1+pad),y1:Math.min(img.h,b.y1+pad)};
        const cs=await readLine(ort,rec,dict,crop(img,box));
        if(cs.some(c=>c.p<.85))return;
        texts.push(cs.map(c=>c.ch).join(''));
      }
      if(texts[0]!==texts[1]||!(/^[a-h][1-8]$/.test(texts[0])||/^\d{1,3}$/.test(texts[0])))return;
      (l.wordRepairs??=[]).push({from:w.from,to:w.to,choices:[],literal:texts[0]});
    };
    const best=Math.max(...ps.slice(0,5));if(best<.5||ps[5]>=.35){await retryPlain();continue;}
    const pieces=['N','B','R','Q','K'].filter((_p,j)=>ps[j]>=Math.max(.1,best*.25));
    const tail=l.glyphs.slice(w.from+w.span,w.to+1);if(!tail.length)continue;
    const b={x0:l.box.x0+Math.min(...tail.map(g=>g.x0)),x1:l.box.x0+Math.max(...tail.map(g=>g.x1))+1,y0:l.box.y0+Math.min(...tail.map(g=>g.y0)),y1:l.box.y0+Math.max(...tail.map(g=>g.y1))+1};
    const padded=(b:Box,n:number):Box=>({x0:Math.max(0,b.x0-n),y0:Math.max(0,b.y0-n),x1:Math.min(img.w,b.x1+n),y1:Math.min(img.h,b.y1+n)});
    const whole={x0:boxes[i].x0,x1:b.x1,y0:Math.min(boxes[i].y0,b.y0),y1:Math.max(boxes[i].y1,b.y1)};
    const suffixes=new Set<string>();
    for(const [box,isWhole]of [[padded(b,3),false],[padded(whole,2),true]] as const){
      const cs=await readLine(ort,rec,dict,crop(img,box),true);
      for(const s of moveSuffixes(cs,isWhole))suffixes.add(s);
    }
    if(!suffixes.size&&alternatePaths.wordRec&&alternatePaths.wordDict&&fs.existsSync(alternatePaths.wordRec)&&fs.existsSync(alternatePaths.wordDict)){
      alternate??=(async()=>({rec:await ort.InferenceSession.create(alternatePaths.wordRec,sessionOptions),dict:loadDict(alternatePaths.wordDict!)}))();
      const alt=await alternate;
      for(const [box,isWhole]of [[padded(b,3),false],[padded(whole,2),true],[padded(whole,5),true]] as const){
        const cs=await readLine(ort,alt.rec,alt.dict,crop(img,box),true);
        for(const s of moveSuffixes(cs,isWhole))suffixes.add(s);
      }
    }
    if(!suffixes.size){await retryPlain();continue;}
    const choices=pieces.flatMap(p=>[...suffixes].map(s=>p+s));
    (l.wordRepairs??=[]).push({from:w.from,to:w.to,choices});
  }
}

if (process.send) {
  let queue: Promise<void> = Promise.resolve();
  process.on('message', (m: { id: number; init?: Init; recognize?: boolean; page?: number; w?: number; h?: number; px?: Uint8Array }) => {
    queue = queue.then(async () => {
      try {
        if (m.init) {
          await init(m.init);
          process.send!({ id: m.id });
        } else if (m.recognize) {
          const chars = await readLine(ort, rec, dict, { w: m.w!, h: m.h!, px: m.px! },true);
          process.send!({ id: m.id, chars });
        } else {
          const t0 = Date.now();
          const res = await readPage(m.page!, { w: m.w!, h: m.h!, px: m.px! });
          process.send!({ id: m.id, ...res, ms: Date.now() - t0 });
        }
      } catch (e) {
        process.send!({ id: m.id, error: (e as Error).message });
      }
    });
  });
  // ο server έκλεισε: άμεσος τερματισμός (όχι έξοδος, βλ. πάνω)
  process.on('disconnect', die);
}
