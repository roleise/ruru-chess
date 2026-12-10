import {reconstructDescriptiveTables,normalizeDescriptiveOcr,splitDescriptivePair} from './booktables.ts';
import {DESC_SRC,squeezeDescriptive} from '../../core/descriptive.ts';
import {GlyphNet} from './glyphnet.ts';
import {visibleOcrWord,deduplicateOcrWords} from './ocrwords.ts';
import {corroborateScanPawns} from './scanconsensus.ts';
/**
 * Κείμενο από PDF σκακιστικού βιβλίου (pdf.js της Mozilla, Apache-2.0): γραμμές και παράγραφοι με τη
 * γραμματοσειρά κάθε κομματιού, ώστε να ξεχωρίζουν η κύρια γραμμή (συνήθως έντονα), τα σχόλια και οι
 * βαριάντες, τα γράμματα των κομματιών (συχνά σε δική τους γραμματοσειρά), οι επικεφαλίδες (μεγαλύτερα
 * γράμματα), οι λεζάντες των διαγραμμάτων και οι αριθμοί των σελίδων. Ο ρόλος κάθε γραμματοσειράς βγαίνει
 * από τη χρήση της σε όλο το βιβλίο, όχι από το όνομά της.
 *
 * Σελίδες χωρίς κείμενο (σκαναρισμένες) ή με κείμενο-«σκουπίδια» (γραμματοσειρές χωρίς ToUnicode) διαβάζονται από την
 * εικόνα τους: με τον αναγνώστη `ppocr.ts` αν είναι εγκατεστημένος (τότε και ολόκληρο το βιβλίο, όταν το κείμενό του έχει
 * χαλασμένες κινήσεις), αλλιώς με το OCR των Windows (`ocr.ts`, μόνο στα Windows)· τα διαγράμματα που είναι εικόνες γίνονται θέσεις (`vision.ts`, `pieces.ts`). Όλες
 * οι συντεταγμένες είναι της σελίδας όπως φαίνεται (με την περιστροφή της), με το y προς τα πάνω.
 */
import fs from 'node:fs';
import { Position, START_FEN } from '../../core/chess.ts';
import { germanPieceLetters, hasGermanPieceNotation } from '../../core/booknotation.ts';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { DIGITAL_FIG_BASE, parseBook, tokenize, type BookDiagram, type BookWarning } from '../../core/bookparse.ts';
import { moveTokens, textWarning, type TextScan } from '../../core/bookquality.ts';
import { annotateDiagrams, findDiagrams, turnOf, type Item } from './diagrams.ts';
import { decideFigurines, figChar, lineWords, type Cand, type PLine, type PWord } from './figurines.ts';
import { SystemOcr, ocrRuntimeAvailable, type OcrPage, type OcrWord } from './ocr.ts';
import { findPpocr, PpOcr, type PpPack } from './ppocr.ts';
import { findDiagramNet, readDiagrams } from './diagramnet.ts';
import { retext } from './retext.ts';
import { findVlm, VlmOcr, type VlmPack } from './vlm.ts';
import { placements, readBoards, shapeOf, shapeDistance, pieceTemplates, type BookBoards } from './pieces.ts';
import { symbolOf } from './symbols.ts';
import { boardCells, findBoards, borderlessBoard, readBmp, resize, writeBmp, type BoardBox, type Cell, type Gray } from './vision.ts';

/** 'top': η κύρια γραμμή του κεφαλαίου, όταν το βιβλίο έχει και δεύτερη (των ενοτήτων) σε άλλη γραμματοσειρά */
export type FontRole = 'prose' | 'main' | 'top' | 'piece' | 'caption' | 'other';

export interface Seg {
  /** Baseline from the individual word ink, before line grouping. */
  inkY?: number;
  text: string;
  font: string;
  x: number;
  end: number;
}

export interface Line {
  page: number;
  x: number;
  y: number;
  size: number;
  segs: Seg[];
  /** Explicitly recognized printed move-table row; independent of font weight. */
  moveTable?: boolean;
  systemOcr?: boolean;
  sourceBare?: boolean;
  /** διάγραμμα (γραμματοσειρά σκακιού ή εικόνα) στη θέση αυτής της «γραμμής» */
  diagram?: BookDiagram;
}

/** Κομμάτι παραγράφου με τον ρόλο του (η κύρια γραμμή ή κείμενο/βαριάντες). */
export interface Run {
  bare?: boolean;
  text: string;
  main: boolean;
  /** η κύρια γραμμή του κεφαλαίου (βλ. FontRole 'top'): πάντα και `main` */
  top?: boolean;
}

export interface Paragraph {
  page: number;
  ocr?: boolean;
  /** εσοχή σε σχέση με το αριστερό περιθώριο της σελίδας */
  indent: number;
  /** επικεφαλίδα (μεγαλύτερα γράμματα) */
  heading: boolean;
  /** λεζάντα διαγράμματος («Position after: …») */
  caption: boolean;
  runs: Run[];
  text: string;
  diagram?: BookDiagram;
  /** γραμμή στο κέντρο της σελίδας (π.χ. όνομα ενότητας, ρητό) */
  centered?: boolean;
  /** πού αρχίζει κάθε γραμμή του PDF μετά την πρώτη (θέσεις στο `text`): οι κεφαλίδες παρτίδων σε γραμμές */
  lineStarts?: number[];
}

export interface PdfBook {
  title: string;
  author: string;
  pages: number;
  paragraphs: Paragraph[];
  /** οι ρόλοι των γραμματοσειρών (για το τι αναγνωρίστηκε) */
  fonts: Record<string, FontRole>;
  /** σελίδες που διαβάστηκαν με OCR */
  ocrPages: number;
  warnings?: BookWarning[];
  /** τα διαγράμματα-εικόνες (ο δείκτης είναι το `diagram.id`), για τη διόρθωση από το κείμενο */
  boards: BookBoards | null;
}

export interface ReadOptions {
  signal?: AbortSignal;
  /** πρόοδος της ανάγνωσης (pdf.js) */
  onPage?: (page: number, pages: number) => void;
  /** πρόοδος του OCR: σελίδες που έγιναν από όσες χρειάζονται */
  onOcr?: (done: number, total: number) => void;
  /** κατά την ανάγνωση, ανά σελίδα: πόσο καλό είναι ως τώρα το κείμενο του βιβλίου (βλ. `TextScan`) */
  onText?: (scan: TextScan) => void;
  /** OCR και διαγράμματα-εικόνες (προεπιλογή: ναι) */
  images?: boolean;
  /** μόνο αυτές οι σελίδες (για δοκιμές, και η «Εισαγωγή σελίδων» της προβολής PDF) */
  range?: [number, number];
  /**
   * Τα διαγράμματα-εικόνες σε κάθε σελίδα με κείμενο, χωρίς τις ενδείξεις βιβλίου ασκήσεων στο κείμενο («White to
   * move», συντεταγμένες): η «Εισαγωγή σελίδων» σε λίγες σελίδες ασκήσεων, όπου οι ενδείξεις είναι λίγες ή χαλασμένες.
   */
  pictures?: boolean;
  /** Read image-only diagram labels in Study mode without replacing digital text. */
  captionOcr?: boolean;
  /** Explicit fallback reader; native remains the default on macOS. */
  ocrEngine?: 'native' | 'paddle';
  /** μοντέλο ανάγνωσης για τις σκαναρισμένες σελίδες (`vlm.ts`): προεπιλογή όποιο είναι εγκατεστημένο, `null` κανένα */
  vlm?: VlmPack | null;
  /** ο αναγνώστης σελίδων από την εικόνα τους (`ppocr.ts`): προεπιλογή όποιος είναι εγκατεστημένος, `null` κανένας */
  ppocr?: PpPack | null;
  /**
   * Δοκιμές («ψηφιακό δίδυμο»): κάθε σελίδα διαβάζεται από την εικόνα της όπως τη ζωγραφίζουν τα Windows, σαν να ήταν
   * σκαναρισμένη, και το κείμενο του PDF αγνοείται. Έτσι ένα ψηφιακό βιβλίο δείχνει πόσο σωστά διαβάζει ο αναγνώστης.
   */
  asScan?: boolean;
  /** το πακέτο θέσεων διαγραμμάτων (`diagramnet.ts`, η διαδρομή του `recognize.js`): προεπιλογή όποιο είναι εγκατεστημένο, `null` κανένα */
  diagramNet?: string | null;
}

const MOVE_RE = /^(?:\d{1,3}\.(?:\.\.|…)?)?(?:O-O(?:-O)?|0-0(?:-0)?|[KQRBN][a-h]?[1-8]?x?[a-h][1-8]|[a-h](?:x[a-h])?[1-8](?:=?[QRBN])?)[+#]?[!?]*$/;
/** κίνηση από OCR με το σύμβολο του κομματιού «σκουπίδι» («.ig7», «l.d4», «2.�f3», «6..ig5») */
const OCR_MOVE_RE = /^(?:[\dlIOS]{1,3}\.(?:\.\.?)?)?[^\s\d]{0,5}?[a-h]?x?[a-h][1-8][+#]?[!?]*$/;

let pdfjs: typeof import('pdfjs-dist/legacy/build/pdf.mjs') | null = null;

/** Το pdf.js φορτώνεται μόνο όταν χρειαστεί· οι προειδοποιήσεις του για το canvas (δεν το χρειαζόμαστε) σιωπούν. */
async function loadPdfjs() {
  if (pdfjs) return pdfjs;
  const log = console.log;
  const warn = console.warn;
  const quiet = (f: (...a: unknown[]) => void) => (...a: unknown[]) => {
    if (typeof a[0] === 'string' && /^Warning: Cannot (load|polyfill)/.test(a[0])) return;
    f(...a);
  };
  console.log = quiet(log);
  console.warn = quiet(warn);
  try {
    pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  } finally {
    console.log = log;
    console.warn = warn;
  }
  return pdfjs;
}

const toSlash = (p: string) => p.split(path.sep).join('/');

/** Οι φάκελοι του pdf.js με τους χάρτες χαρακτήρων, τις βασικές γραμματοσειρές και τους αποκωδικοποιητές JPX/JBIG2. */
export function pdfjsDir(): string {
  const req = createRequire(import.meta.url);
  return path.dirname(req.resolve('pdfjs-dist/package.json'));
}

/** Τα σφάλματα του pdf.js στο άνοιγμα του αρχείου, με λόγια για τον χρήστη. */
function openError(e: unknown): Error {
  const name = (e as { name?: string } | null)?.name;
  if (name === 'PasswordException') return new Error('Το PDF έχει κωδικό. Άνοιξέ το, αποθήκευσέ το χωρίς κωδικό και δοκίμασε ξανά.');
  if (name === 'InvalidPDFException') return new Error('Το αρχείο δεν είναι έγκυρο PDF ή είναι κατεστραμμένο.');
  return new Error(`Το PDF δεν άνοιξε: ${(e as Error | null)?.message ?? String(e)}`);
}

type Mat = [number, number, number, number, number, number];
const mul = (m: Mat, n: Mat): Mat => [m[0] * n[0] + m[2] * n[1], m[1] * n[0] + m[3] * n[1], m[0] * n[2] + m[2] * n[3], m[1] * n[2] + m[3] * n[3], m[0] * n[4] + m[2] * n[5] + m[4], m[1] * n[4] + m[3] * n[5] + m[5]];

/** Εικόνα στη σελίδα: σε pixel, ευθυγραμμισμένη με τη σελίδα όπως φαίνεται, και το ορθογώνιό της (y προς τα κάτω). */
interface OcrJob {
  page: number;
  view: Mat;
  pw: number;
  ph: number;
  scanned: boolean | 'auto';
  boards?: { items: Item[]; areas: Array<[number, number, number, number]> };
}

interface Frame {
  img: Gray;
  x0: number;
  y0: number;
  w: number;
  h: number;
}

/**
 * Ένδειξη βιβλίου ασκήσεων: λεζάντα διαγράμματος «19. White to move», «Black to play», «Παίζει ο Λευκός» (σύντομο
 * κομμάτι που αρχίζει έτσι· όχι μέσα σε πρόταση, «…allows White to play f4»).
 */
const CUE_RE = /^\s*(?:\(?\d{1,4}[.)]?\s*)?(?:(?:white|black)\s+to\s+(?:move|play)\b|(?:παίζει|παίζουν)\s+(?:ο\s+|τα\s+)?(?:λευκ|μαύρ))[^.]{0,25}$/i;

/** Ποιότητα του κειμένου μιας σελίδας: κανονικό, «σκουπίδια» (γραμματοσειρές χωρίς ToUnicode) ή σχεδόν τίποτα. */
export function textQuality(items: Item[]): 'good' | 'garbage' | 'none' {
  const text = items.map((it) => it.str).join(' ').replace(/[\uE000-\uF8FF]/g, '');
  const chars = text.replace(/\s/g, '').length;
  if (chars < 30) return 'none';
  const control = (text.match(/[\u0000-\u0008\u000e-\u001f\uFFFD]/g) ?? []).length;
  const words = text.split(/\s+/).filter((w) => w.length > 1);
  const good = words.filter((w) => /^[("'“‘[]?(?:[A-Za-zÀ-ÿΑ-Ωα-ωά-ώ][a-zà-ÿα-ωά-ώ'’-]+|\d{1,4}[.,)]?|[KQRBN]?[a-h]?x?[a-h][1-8][+#!?]*)[)"'”’\].,;:!?]*$/.test(w)).length;
  return control > chars * 0.05 || good < words.length * 0.3 ? 'garbage' : 'good';
}

/** Μια εικόνα του pdf.js (αποκωδικοποιημένη) σε γκρι. */
export function grayOf(o: { width: number; height: number; kind?: number; data?: Uint8Array | Uint8ClampedArray }): Gray | null {
  const { width: w, height: h, data } = o;
  if (!data || !w || !h) return null;
  const px = new Uint8Array(w * h);
  if (o.kind === 1) {
    // 1 bit ανά pixel, 1 = λευκό
    const stride = (w + 7) >> 3;
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) px[y * w + x] = (data[y * stride + (x >> 3)] >> (7 - (x & 7))) & 1 ? 255 : 0;
  } else {
    const ch = Math.round(data.length / (w * h));
    if (ch < 1) return null;
    for (let k = 0; k < w * h; k++) {
      const gray=ch>=3?(data[k*ch]*77+data[k*ch+1]*150+data[k*ch+2]*29)>>8:data[k*ch];
      px[k]=ch===4?Math.round(gray*data[k*ch+3]/255+255-data[k*ch+3]):gray;
    }
  }
  return { w, h, px };
}

/**
 * Η εικόνα στη σελίδα όπως φαίνεται: οι άξονές της (από τον πίνακα μετασχηματισμού και την περιστροφή της σελίδας)
 * γίνονται ξανά οριζόντιος/κάθετος, με αναστροφή ή στροφή 90° όπου χρειάζεται.
 */
function frameOf(img: Gray, ctm: Mat, view: Mat): Frame {
  const vec = (x: number, y: number): [number, number] => [view[0] * x + view[2] * y, view[1] * x + view[3] * y];
  const du = vec(ctm[0], ctm[1]);
  const dv = vec(-ctm[2], -ctm[3]);
  const { x0, y0, w, h } = imageRect(ctm, view);
  const horizontal = Math.abs(du[0]) >= Math.abs(du[1]);
  if (horizontal && du[0] > 0 && dv[1] > 0) return { img, x0, y0, w, h };
  const W = horizontal ? img.w : img.h;
  const H = horizontal ? img.h : img.w;
  const px = new Uint8Array(W * H);
  for (let v = 0; v < img.h; v++)
    for (let u = 0; u < img.w; u++) {
      let X: number;
      let Y: number;
      if (horizontal) {
        X = du[0] > 0 ? u : img.w - 1 - u;
        Y = dv[1] > 0 ? v : img.h - 1 - v;
      } else {
        Y = du[1] > 0 ? u : img.w - 1 - u;
        X = dv[0] > 0 ? v : img.h - 1 - v;
      }
      px[Y * W + X] = img.px[v * img.w + u];
    }
  return { img: { w: W, h: H, px }, x0, y0, w, h };
}

/** Το ορθογώνιο μιας εικόνας στη σελίδα όπως φαίνεται (pt, y προς τα κάτω). */
function imageRect(ctm: Mat, view: Mat): { x0: number; y0: number; w: number; h: number } {
  const pt = (s: number, t: number): [number, number] => {
    const x = ctm[0] * s + ctm[2] * t + ctm[4];
    const y = ctm[1] * s + ctm[3] * t + ctm[5];
    return [view[0] * x + view[2] * y + view[4], view[1] * x + view[3] * y + view[5]];
  };
  const corners = [pt(0, 0), pt(1, 0), pt(0, 1), pt(1, 1)];
  const x0 = Math.min(...corners.map((c) => c[0]));
  const y0 = Math.min(...corners.map((c) => c[1]));
  return { x0, y0, w: Math.max(...corners.map((c) => c[0])) - x0, h: Math.max(...corners.map((c) => c[1])) - y0 };
}

/** Οι εικόνες μιας σελίδας (pdf.js) με τον πίνακα μετασχηματισμού τους· οι εικόνες μέσα σε φόρμες (XObject) επίσης. */
async function pageImages(lib: NonNullable<typeof pdfjs>, page: Awaited<ReturnType<Awaited<ReturnType<NonNullable<typeof pdfjs>['getDocument']>['promise']>['getPage']>>): Promise<Array<{ ctm: Mat; get: () => Promise<Gray | null> }>> {
  const ops = await page.getOperatorList();
  const { OPS } = lib;
  const out: Array<{ ctm: Mat; get: () => Promise<Gray | null> }> = [];
  let ctm: Mat = [1, 0, 0, 1, 0, 0];
  const stack: Mat[] = [];
  const obj = (id: string) =>
    new Promise<Gray | null>((resolve) => {
      const store = id.startsWith('g_') ? page.commonObjs : page.objs;
      try {
        store.get(id, (o: unknown) => resolve(o ? grayOf(o as never) : null));
      } catch {
        resolve(null);
      }
      setTimeout(() => resolve(null), 20000).unref();
    });
  for (let i = 0; i < ops.fnArray.length; i++) {
    const f = ops.fnArray[i];
    const a = ops.argsArray[i] as unknown[];
    if (f === OPS.save) stack.push(ctm);
    else if (f === OPS.restore) ctm = stack.pop() ?? ctm;
    else if (f === OPS.transform) ctm = mul(ctm, a as Mat);
    else if (f === OPS.paintFormXObjectBegin) {
      stack.push(ctm);
      if (Array.isArray(a[0]) && a[0].length === 6) ctm = mul(ctm, a[0] as Mat);
    } else if (f === OPS.paintFormXObjectEnd) ctm = stack.pop() ?? ctm;
    else if (f === OPS.paintImageXObject) {
      const id = String(a[0]);
      out.push({ ctm, get: () => obj(id) });
    } else if (f === OPS.paintInlineImageXObject) {
      const o = a[0] as never;
      out.push({ ctm, get: async () => grayOf(o) });
    }
  }
  return out;
}

/** Η «γραμματοσειρά» των συμβόλων-εικόνων: ρόλος κομματιού, παίρνουν τον ρόλο της κίνησης δίπλα τους. */
export const SYMBOL_FONT = '#symbol';

/**
 * Τα σύμβολα αξιολόγησης μιας σελίδας που είναι μικρές εικόνες μέσα στο κείμενο (βλ. symbols.ts), ως κομμάτια
 * κειμένου στη θέση τους (η βάση της εικόνας στη γραμμή βάσης του κειμένου).
 */
async function symbolItems(lib: NonNullable<typeof pdfjs>, page: Parameters<typeof pageImages>[1], view: Mat, pageH: number,net?:GlyphNet): Promise<Item[]> {
  const out: Item[] = [];
  const printed=textItems(lib,await page.getTextContent().catch(()=>null),view,pageH);
  const cache = new Map<string, string | null>();
  for (const im of await pageImages(lib, page)) {
    const m = im.ctm;
    const sx = Math.hypot(m[0], m[1]);
    const sy = Math.hypot(m[2], m[3]);
    // στο μέγεθος γράμματος (όχι διαγράμματα, γραμμές ή φόντο)
    if (sx < 3 || sy < 3 || sx > 30 || sy > 30) continue;
    const g = await im.get();
    if (!g) continue;
    const fr = frameOf(g, m, view);
    const y=pageH-(fr.y0+fr.h);
    const next=printed.find(it=>it.x>=fr.x0+fr.w-fr.h*.3&&it.x<=fr.x0+fr.w+fr.h*1.5&&Math.abs(it.y-y)<Math.max(it.size,fr.h)*.8&&AFTER_FIG_SQ_RE.test(it.str.trimStart()));
    const figurine=Boolean(next);
    const key = `${figurine}:${fr.img.w}x${fr.img.h}:${Buffer.from(fr.img.px).toString('base64')}`;
    let sym = cache.get(key);
    if (sym === undefined) {
      const classification=net?await net.classify(fr.img):null;
      // A confidently recognized piece remains a piece even when a PDF text
      // item spans across the image. Non-piece icons need geometric evidence.
      if(classification&&classification.piece!=='OTHER'&&classification.confidence>=.95&&classification.other<.03)sym=classification.piece;
      else sym=figurine&&(!classification||classification.other<.65)?imagePiece(fr.img):null;
      sym??=symbolOf(fr.img);
      cache.set(key,sym);
    }
    if (!sym) continue;
    out.push({ str: sym, x: fr.x0, y: pageH - (fr.y0 + fr.h), w: fr.w, size: fr.h, font: /^[KQRBN]$/.test(sym)?'#piece':SYMBOL_FONT });
  }
  return out;
}

/** Printed inline figurines may be image XObjects rather than font glyphs. */
export function imagePiece(img:Gray,trim=false):string|null {
  if(img.w<5||img.h<7||img.w>100||img.h>100)return null;
  let x0=trim?img.w:0,y0=trim?img.h:0,x1=trim?-1:img.w-1,y1=trim?-1:img.h-1;
  if(trim)for(let y=0;y<img.h;y++)for(let x=0;x<img.w;x++)if(img.px[y*img.w+x]<220){x0=Math.min(x0,x);y0=Math.min(y0,y);x1=Math.max(x1,x);y1=Math.max(y1,y);}
  if(x1<x0||y1<y0)return null;
  const tight=cropGray(img,x0,y0,x1+1,y1+1);
  const G=64,h=48,w=Math.min(56,Math.round(h*tight.w/tight.h)),scaled=resize(tight,w,h);
  const distances=new Map<string,number>();
  for(const threshold of [160,190,210,230]){
    const mask=new Uint8Array(G*G);
    for(let y=0;y<h;y++)for(let x=0;x<w;x++)if(scaled.px[y*w+x]<threshold)mask[(y+8)*G+x+Math.floor((G-w)/2)]=1;
    const shape=shapeOf(mask,G);if(!shape)continue;
    for(const t of pieceTemplates())distances.set(t.type,Math.min(distances.get(t.type)??Infinity,shapeDistance(shape,t.shape)));
  }
  const ranked=[...distances].sort((a,b)=>a[1]-b[1]);
  return ranked[0]?.[0]!=='P'&&ranked[0]?.[1]<.34&&ranked[1][1]-ranked[0][1]>.02?ranked[0][0]:null;
}

async function repairUnreadableFigureWords(o:OcrPage,img:Gray,ocr:SystemOcr,prefix:string,net?:GlyphNet):Promise<void>{
  const ws=o.lines.flat();let count=0;
  for(const w of ws){
    if(count>=12||!/^\d{2,4}$/.test(w.text)||!ws.some(n=>n!==w&&/^\d{1,3}$/.test(n.text)&&n.x<w.x&&w.x-n.x<n.h*4&&Math.abs(n.y-w.y)<w.h*.5))continue;
    let cut=-1;
    const ink=(x:number)=>{let n=0;for(let y=Math.max(0,Math.floor(w.y));y<Math.min(img.h,w.y+w.h);y++)if(img.px[y*img.w+x]<200)n++;return n;};
    for(let x=Math.floor(w.x+w.h*.55);x<Math.min(img.w-1,w.x+w.w*.8);x++)if(!ink(x)&&!ink(x+1)){cut=x+1;break;}
    if(cut<0||w.x+w.w-cut<w.h*.25)continue;
    let piece=imagePiece(cropGray(img,w.x-2,w.y-2,cut,w.y+w.h+2),true);if(!piece&&net){const c=await net.classify(cropGray(img,w.x-2,w.y-2,cut,w.y+w.h+2));if(c&&c.piece!=='OTHER'&&c.confidence>.92&&c.other<.05)piece=c.piece;}if(!piece)continue;
    const tail=cropGray(img,cut,w.y-3,w.x+w.w+3,w.y+w.h+3),big=resize(tail,tail.w*3,tail.h*3);
    const bmp=prefix+'-figure.bmp';fs.writeFileSync(bmp,writeBmp(big));const r=await ocr.ocr(o.page,bmp);fs.rmSync(bmp,{force:true});count++;
    const text=r.lines.flat().map(n=>n.text).join('').replace(/[lI]$/,'1').replace(/[^a-h1-8x+#]/g,'');
    if(/^[a-h]?[1-8]?x?[a-h][1-8][+#]?$/.test(text))w.text=piece+text;
  }
}

/** Recover an inline figurine that Vision returned as a foreign letter. */
export async function recoverOcrFigurines(o:OcrPage,img:Gray,net?:GlyphNet):Promise<void>{
  for(const row of o.lines)for(const word of row){
    const m=/^([^KQRBN])([a-h]?[1-8]?[x×]?[a-h][1-8][+#†‡!?]*)$/u.exec(word.text);
    if(!m||word.h<7)continue;
    let cut=word.x+Math.min(word.w*.7,word.h*1.35);
    const ink=(x:number)=>{let n=0;for(let y=Math.max(0,Math.floor(word.y));y<Math.min(img.h,word.y+word.h);y++)if(img.px[y*img.w+x]<200)n++;return n;};
    for(let x=Math.floor(word.x+word.h*.55);x<Math.min(img.w-1,word.x+word.w*.85,word.x+word.h*1.6);x++)if(!ink(x)&&!ink(x+1)){cut=x+1;break;}
    const crop=cropGray(img,word.x-2,word.y-2,cut,word.y+word.h+2);
    let piece=imagePiece(crop,true);
    if(!piece&&net){const c=await net.classify(crop);if(c&&c.piece!=='OTHER'&&c.confidence>=.9&&c.other<.08)piece=c.piece;}
    if(piece)word.text=piece+m[2];
  }
}

/** Κινήσεις που έλειψαν στο OCR: διαδοχικοί αριθμοί κινήσεων χωρίς τίποτα ανάμεσα («5 6 Bg5», «8 9 h6»). */
export function missingMoves(o: OcrPage): boolean {
  for (const l of o.lines) {
    const t = l.map((w) => w.text).join(' ');
    for (const m of t.matchAll(/(?:^|\s)(\d{1,3})\s+(\d{1,3})(?=\s|$)/g)) if (Number(m[2]) === Number(m[1]) + 1) return true;
  }
  return false;
}

/** Οι λέξεις του δεύτερου περάσματος OCR που λείπουν από το πρώτο (καμία επικάλυψη στην ίδια γραμμή). */
export function mergeWords(a: Item[], b: Item[]): Item[] {
  const out = [...a];
  for (const w of b) if (!a.some((o) => Math.abs(o.y - w.y) < 0.6 * Math.max(o.size, w.size) && o.x < w.x + w.w && w.x < o.x + o.w)) out.push(w);
  return out;
}

/** κίνηση (ή αριθμός κίνησης) όπως τη δίνει το OCR, για τις λέξεις που ξαναδιαβάζονται στα κενά */
const OCR_MOVE_WORD_RE = /^(?:\d{1,3}\.{0,3}|[^\s\d]{0,3}[a-h]?x?[a-h][1-8lIS?][+#!?]*|[0O]-[0O](?:-[0O])?[+#!?]*)$/;

/**
 * Σημεία με μελάνι που το OCR δεν διάβασε, σε γραμμές με κινήσεις: τα κενά ανάμεσα στις λέξεις (και λίγο πριν από την
 * πρώτη, ως το άκρο της στήλης), στις συντεταγμένες της εικόνας.
 */
export function inkGaps(img: Gray, lines: OcrWord[][]): Array<{ x0: number; y0: number; x1: number; y1: number }> {
  const ink = (x0: number, y0: number, x1: number, y1: number) => {
    let n = 0;
    for (let y = Math.max(0, y0); y < Math.min(img.h, y1); y++) for (let x = Math.max(0, x0); x < Math.min(img.w, x1); x++) if (img.px[y * img.w + x] < 110) n++;
    return n / Math.max(1, (x1 - x0) * (y1 - y0));
  };
  const firsts = lines.map((l) => Math.min(...l.map((w) => w.x)));
  const gaps: Array<{ x0: number; y0: number; x1: number; y1: number }> = [];
  lines.forEach((l, i) => {
    const ws = [...l].sort((a, b) => a.x - b.x);
    if (!ws.length || !/\d|[a-h][1-8]/.test(ws.map((w) => w.text).join(' '))) return;
    const top = Math.min(...ws.map((w) => w.y));
    const bot = Math.max(...ws.map((w) => w.y + w.h));
    const h = bot - top;
    if (h < 4) return;
    const near = firsts.slice(Math.max(0, i - 3), i + 4).filter((x) => x < ws[0].x && ws[0].x - x < 8 * h);
    const spans: Array<[number, number]> = [[near.length ? Math.min(...near) : ws[0].x, ws[0].x]];
    for (let k = 0; k + 1 < ws.length; k++) spans.push([ws[k].x + ws[k].w, ws[k + 1].x]);
    for (const [a, b] of spans) if (b - a >= 0.9 * h && ink(a + 2, top, b - 2, bot) >= 0.04) gaps.push({ x0: Math.round(a), y0: Math.max(0, Math.round(top) - 2), x1: Math.round(b), y1: Math.min(img.h, Math.round(bot) + 2) });
  });
  return gaps;
}

/**
 * Το OCR των Windows παραλείπει ολόκληρες λέξεις (κινήσεις με σύμβολο, ακόμη και «f4», «0-0-0»), αλλά μόνες τους τις
 * διαβάζει συχνά: κάθε κενό με μελάνι (`inkGaps`) κομμένο, μεγεθυμένο ×3, σε δικό του OCR («♘c3 ♘c6», «0-0-0 ♗d7»·
 * στοιβαγμένα σε μία εικόνα το OCR χάνει τα περισσότερα). Κρατιούνται μόνο κινήσεις, στις συντεταγμένες της εικόνας.
 */
async function gapWords(ocr: SystemOcr, page: number, img: Gray, lines: OcrWord[][], prefix: string): Promise<OcrWord[]> {
  const pad = 16;
  const out: OcrWord[] = [];
  const gaps = inkGaps(img, lines).slice(0, 60);
  let n = 0;
  for (const g of gaps) {
    const cw = g.x1 - g.x0;
    const ch = g.y1 - g.y0;
    const c: Gray = { w: cw, h: ch, px: new Uint8Array(cw * ch) };
    for (let y = 0; y < ch; y++) for (let x = 0; x < cw; x++) c.px[y * cw + x] = img.px[(g.y0 + y) * img.w + g.x0 + x];
    // σε άλλη μεγέθυνση, αν δεν βγει τίποτα (το OCR είναι ευαίσθητο στο μέγεθος των γραμμάτων)
    // (και ασπρόμαυρο με κατώφλι, όταν δεν βγει τίποτα: θολά σύμβολα σε σκαναρισμένες σελίδες)
    for (const [k, bin] of [[3, false], [2, false], [4, false], [3, true]] as const) {
      let big = resize(c, cw * k, ch * k);
      if (bin) big = { ...big, px: big.px.map((v) => (v < 150 ? 0 : 255)) };
      const sheet: Gray = { w: big.w + 2 * pad, h: big.h + 2 * pad, px: new Uint8Array((big.w + 2 * pad) * (big.h + 2 * pad)).fill(255) };
      for (let y = 0; y < big.h; y++) sheet.px.set(big.px.subarray(y * big.w, (y + 1) * big.w), (y + pad) * sheet.w + pad);
      // (δικό του αρχείο: το PowerShell μπορεί να κρατά ακόμη ανοιχτό το προηγούμενο)
      const bmp = `${prefix}${n++}.bmp`;
      fs.writeFileSync(bmp, writeBmp(sheet));
      const res = await ocr.ocr(page, bmp);
      fs.rmSync(bmp, { force: true });
      const found = (res.lines ?? []).flat().filter((w) => OCR_MOVE_WORD_RE.test(w.text.replace(/[.,;:)]+$/, '')));
      for (const w of found) out.push({ text: w.text, x: g.x0 + (w.x - pad) / k, y: g.y0 + (w.y - pad) / k, w: w.w / k, h: w.h / k });
      if (found.length) break;
    }
  }
  return out;
}

/** Λέξεις του OCR σε κομμάτια κειμένου: μία γραμμή κοινή βάση, μέγεθος από το ύψος των λέξεων της. */
/** Remove coordinate labels by their grid location, not by their text alone. */
export function isBoardCoordinate(word: Item, boards: Item[]): boolean {
  const text=word.str.trim(),x=word.x+word.w/2,y=word.y+word.size*.35;
  for(const b of boards){
    const cell=b.size,top=b.y,bottom=top-8*cell;
    if(/^[1-8]$/.test(text)&&((x>b.x-cell*1.2&&x<b.x)||(x>b.x+b.w&&x<b.x+b.w+cell*1.2))){
      const row=(top-y)/cell-.5;
      if(row>=-.25&&row<=7.25&&Math.abs(row-Math.round(row))<.3)return true;
    }
    if(/^(?:[a-h]\s*){1,8}$/i.test(text)&&x>b.x-cell*.2&&x<b.x+b.w+cell*.2&&y<bottom&&y>bottom-cell*1.3)return true;
  }
  return false;
}

export function ocrItems(o: OcrPage, fr: Frame, pageH: number, skip: (x: number, y: number) => boolean): Item[] {
  const sx = fr.w / o.w;
  const sy = fr.h / o.h;
  const items: Item[] = [];
  for (const line of o.lines) {
    if (!line.length) continue;
    // Board masks include a coordinate margin. Preserve an explicit short turn
    // caption even when its word boxes fall inside that margin.
    const captionText = line.map((w) => w.text).join(' ').trim();
    const turnCaption = captionText.length <= 100 && /^(?:white|black)\s*(?:\(\s*)?to\s*(?:[-–—]\s*)?(?:move|play)\b/i.test(captionText) && turnOf(captionText) !== null;
    const med = (xs: number[]) => [...xs].sort((a, b) => a - b)[xs.length >> 1];
    const base = med(line.map((w) => w.y + w.h));
    // μέγεθος γραμμάτων: το ύψος της γραμμής (από την κορυφή του ψηλότερου ως τη βάση του χαμηλότερου γράμματος)
    const size = (Math.max(...line.map((w) => w.y + w.h)) - Math.min(...line.map((w) => w.y))) * 0.8 * sy;
    for (const w of line) {
      const x = fr.x0 + w.x * sx;
      const top = fr.y0 + w.y * sy;
      if (!turnCaption && skip(x + (w.w * sx) / 2, top + (w.h * sy) / 2)) continue;
      // System OCR already supplies word boundaries. Vision's boxes include
      // padding, so the geometric gap can be too small to recover those spaces.
      items.push({ str: `${w.text} `, x, y: pageH - (fr.y0 + base * sy), w: w.w * sx, size, font: 'ocr', systemOcr: true });
    }
  }
  return items;
}

/** Μια σελίδα του αναγνώστη εικόνας που περιμένει την απόφαση για τα σύμβολα των κομματιών (όλου του βιβλίου). */
export interface PpHeld {
  job: OcrJob;
  /** η εικόνα της σελίδας στις συντεταγμένες της σελίδας, και οι διαστάσεις της σε pixel */
  fr: { x0: number; y0: number; w: number; h: number };
  iw: number;
  ih: number;
  boards: { items: Item[]; areas: Array<[number, number, number, number]> };
  /** ανά γραμμή: οι λέξεις της και το μέγεθος των γραμμάτων της (pixel) */
  words: PWord[][];
  ems: number[];
  /** γραμμές με υποψήφια σύμβολα κομματιών */
  pending: Array<{ li: number; l: PLine }>;
}

/** ελάχιστες γραμμές κειμένου (έξω από σκακιέρες) ώστε η διάμεσος της σελίδας να είναι αξιόπιστη */
const MIN_BODY_LINES = 8;

/** γραμμή που αποτελείται μόνο από συντεταγμένες σκακιέρας («a c e g», «g», «1 2 3») */
const isCoordLine = (line: PWord[]) => line.length > 0 && line.every((w) => /^(?:[a-h]+|[1-8]+)$/i.test(w.text));

/** Λέξη μέσα στην περιοχή κάποιας σκακιέρας της σελίδας (κομμάτια/συντεταγμένες, όχι κείμενο της σελίδας). */
function wordInBoard(h: PpHeld, w: PWord, coord = false): boolean {
  if (!h.boards.areas.length || !h.iw || !h.ih) return false;
  const sx = h.fr.w / h.iw;
  const sy = h.fr.h / h.ih;
  const x = h.fr.x0 + ((w.x0 + w.x1) / 2) * sx;
  const y = h.fr.y0 + ((w.y0 + w.y1) / 2) * sy;
  // (η περιοχή κάθε σκακιέρας έχει περιθώριο για τις συντεταγμένες της: εκεί φεύγουν μόνο σύντομες λέξεις και σειρές
  // συντεταγμένων. Μια γραμμή κινήσεων κολλητά κάτω από το διάγραμμα, «16.♘f3 ♘e3 17.♕e3 ♘f3», είναι κείμενο: όταν
  // χανόταν, η παρτίδα έμενε χωρίς δύο κινήσεις και σταματούσε εκεί· για καθαρή γραμμή συντεταγμένων «a c e g», λίγο
  // επιπλέον περιθώριο κάτω από τη σκακιέρα για τα γράμματα χωρίς ανιούσα)
  return h.boards.areas.some(([x0, y0, x1, y1]) => {
    const bot = coord ? y1 + (y1 - y0) * 0.045 : y1;
    if (x < x0 || x > x1 || y < y0 || y > bot) return false;
    const mx = (x1 - x0) * 0.065;
    const my = (y1 - y0) * 0.065;
    return (x >= x0 + mx && x <= x1 - mx && y >= y0 + my && y <= y1 - my) || w.text.length <= 2 || /^(?:[a-h]+|[1-8]+)$/i.test(w.text);
  });
}

/** Το συνηθισμένο μέγεθος γραμμάτων όλου του βιβλίου σε PDF points (`em * sy`), από γραμμές έξω από σκακιέρες. */
export function ppBodyPt(pages: PpHeld[]): number {
  const pts: number[] = [];
  for (const h of pages) {
    const sy = h.ih > 0 ? h.fr.h / h.ih : 0;
    if (sy <= 0) continue;
    h.ems.forEach((e, i) => {
      const coord = isCoordLine(h.words[i]);
      if (e > 0 && h.words[i].some((w) => !wordInBoard(h, w, coord))) pts.push(e * sy);
    });
  }
  pts.sort((p, q) => p - q);
  return pts.length ? pts[pts.length >> 1] : 0;
}

/** Το μέγεθος των γραμμάτων κάθε γραμμής μιας σελίδας του αναγνώστη εικόνας (pixel) και το συνηθισμένο της σελίδας. */
export function ppSizes(h: PpHeld, fallbackPt = 0): { em: number[]; body: number } {
  // το μέγεθος κάθε γραμμής βγαίνει χονδρικά (από το ύψος των γλύφων της): οι γραμμές κοντά στο συνηθισμένο μέγεθος της
  // σελίδας παίρνουν όλες το ίδιο· σε αραιή σελίδα (< 8 γραμμές έξω από σκακιέρες), εφεδρεία η διάμεσος του βιβλίου σε pt
  const sizes = h.ems.filter((_, i) => h.words[i].length).sort((p, q) => p - q);
  const real = h.ems.filter((e, i) => e > 0 && h.words[i].some((w) => !wordInBoard(h, w, isCoordLine(h.words[i]))));
  const sy = h.ih > 0 ? h.fr.h / h.ih : 0;
  const body =
    real.length >= MIN_BODY_LINES
      ? sizes[sizes.length >> 1]
      : fallbackPt > 0 && sy > 0
        ? fallbackPt / sy
        : real.length
          ? [...real].sort((p, q) => p - q)[real.length >> 1]
          : sizes.length
            ? sizes[sizes.length >> 1]
            : 0;
  // (γραμμή με λίγα γράμματα, π.χ. «e4?!» ή «3»: το μέγεθός της δεν μετριέται καλά, άρα πιο χαλαρά· αυτόνομος
  // αριθμός ≥ 1,15·body — π.χ. μεγάλος αριθμός άσκησης δίπλα σε σκακιέρα — δεν κατεβαίνει στο `body`)
  const few = (i: number) => h.words[i].reduce((n, w) => n + w.text.length, 0) <= 12;
  const soleNum = (i: number) => h.words[i].length === 1 && /^\d{1,3}$/.test(h.words[i][0].text.trim());
  return {
    em: h.ems.map((e, i) => (e >= (few(i) ? 0.55 : 0.78) * body && e <= (soleNum(i) ? 1.14 : 1.28) * body ? body : e)),
    body,
  };
}

/**
 * Το πάχος γραμμής των κανονικών (όχι έντονων) γραμμάτων του βιβλίου, ως μέρος του μεγέθους τους: η διάμεσος όλων των
 * λέξεων (τα κανονικά είναι τα περισσότερα). Τυπικές τιμές: κανονικά 0,076–0,092, έντονα 0,121–0,156, «βαριά» 0,188.
 * Σε μικρό δείγμα (απόκομμα 1–2 σελίδων ή < 120 λέξεις) όπου τα έντονα υπερτερούν (διάμεσος > 0,11), χρησιμοποιείται
 * χαμηλότερο εκατοστημόριο (15ο, με κατώφλι 0,075) ώστε να ξεχωρίζουν τα έντονα χωρίς να γίνονται όλα έντονα σε
 * καθαρή πρόζα με χοντρό μελάνι.
 */
export function ppWeight(pages: PpHeld[], bodyPt = ppBodyPt(pages)): number {
  const r: number[] = [];
  for (const h of pages) {
    const { em } = ppSizes(h, bodyPt);
    h.words.forEach((line, li) => {
      const coord = isCoordLine(line);
      for (const w of line) if (w.sw > 0 && w.text.length >= 3 && em[li] > 0 && !wordInBoard(h, w, coord)) r.push(w.sw / em[li]);
    });
  }
  r.sort((p, q) => p - q);
  if (!r.length) return 0;
  const med = r[r.length >> 1];
  if ((pages.length <= 2 || r.length < 120) && med > 0.11) return Math.max(0.075, r[Math.floor(r.length * 0.15)]);
  return med;
}

/**
 * Προσαρμοστικό δικορυφικό κατώφλι έντονων (`rho = sw / em / weight`): εντοπίζει την πρώτη καθαρή/σχεδόν άδεια
 * κοιλάδα ανάμεσα στο κανονικό σώμα (`rho ≈ 1,0`) και την πρώτη κορυφή έντονων (`1,25–1,75`), με ασφαλές fallback
 * στο `1,22` όταν το δείγμα είναι μικρό, μονοκορυφικό ή έχει επικάλυψη.
 */
export function ppBoldThreshold(pages: PpHeld[], weight: number, bodyPt = ppBodyPt(pages)): number {
  const DEF = 1.22;
  if (weight <= 0) return DEF;
  const STEP = 0.05;
  const LO = 0.7;
  const N = 26; // [0.70, 2.00)
  const bins = new Int32Array(N);
  let total = 0;
  for (const h of pages) {
    const { em } = ppSizes(h, bodyPt);
    h.words.forEach((line, li) => {
      if (em[li] <= 0) return;
      const coord = isCoordLine(line);
      for (const w of line) {
        if (w.sw <= 0 || w.text.length < 3 || wordInBoard(h, w, coord)) continue;
        const bi = Math.floor((w.sw / em[li] / weight - LO) / STEP);
        if (bi >= 0 && bi < N) (bins[bi]++, total++);
      }
    });
  }
  if (total < 250) return DEF;
  // εντοπισμός της πρώτης σχεδόν άδειας κοιλάδας v ∈ [1.15, 1.35) πριν από την πρώτη γνήσια κορυφή έντονων
  const minPeak = Math.max(12, Math.floor(total * 0.005));
  for (let v = 9; v <= 12; v++) {
    if (bins[v] > bins[v - 1]) continue;
    let vl = v;
    while (vl + 1 <= 13 && bins[vl + 1] <= bins[vl]) vl++;
    let peak = -1;
    let peakVal = 0;
    let above = 0;
    let passedPeak = false;
    for (let p = vl + 1; p < N; p++) {
      above += bins[p];
      if (!passedPeak && p <= 21) {
        if (bins[p] >= peakVal) (peakVal = bins[p]), (peak = p);
        else if (peakVal >= minPeak && bins[p] < peakVal * 0.7) passedPeak = true;
      }
    }
    if (
      peak > vl &&
      peakVal >= minPeak &&
      above >= total * 0.025 &&
      bins[vl] <= Math.max(4, Math.floor(total * 0.0025)) &&
      peakVal >= Math.max(bins[vl] * 8, 15)
    ) {
      const t = LO + (vl + 0.5) * STEP;
      return Math.max(1.2, Math.min(1.25, +t.toFixed(3)));
    }
  }
  return DEF;
}

/** κανονικά / έντονα / βαριά, από το πάχος γραμμής σε σχέση με το κανονικό του βιβλίου (0: άγνωστο) */
const weightOf = (rho: number, thr = 1.22): 0 | 1 | 2 => (rho >= 1.8 ? 2 : rho >= thr ? 1 : 0);

/** ψηλοί χαρακτήρες/ψηφία/σύμβολα κομματιών (όταν ≥ 3 στη γραμμή, το ωμό `em` της μετριέται αξιόπιστα) */
const TALL_CH_RE = /[0-9A-Zbdfhklt!?#\uE000-\uF8FF]/g;
/** τετράγωνο κίνησης πιονιού 2 χαρακτήρων («c5», «e4»): εξαιρείται από το γενικό `digits` για 2-γράμματες λέξεις πρόζας */
const PAWN_SQ_RE = /^[a-h][1-8]$/;
/** λέξη-κίνηση από OCR (μετά την αφαίρεση τελικών σημείων αξιολόγησης/στίξης, χωρίς `)` / `;` υπο-βαριάντας) */
const OCR_BOLD_MOVE_RE = /^(?:\d{1,3}(?:\.{1,3}|…))?(?:[KQRBN\u2654-\u265F\uE000-\uF8FF]?[a-h]?[1-8]?x?[a-h][1-8](?:=[QRBN\uE000-\uF8FF])?|[0O]-[0O](?:-[0O])?)$/;
const OCR_DESC_RE=new RegExp('^(?:'+DESC_SRC+')[+#†‡!?]*$');
const isOcrMove = (t: string): boolean => {
  const text=visibleOcrWord(t).trim().replace(/[+#†‡!?.,:±∓⩲⩱∞]+$/u,'');
  return OCR_BOLD_MOVE_RE.test(text)||OCR_DESC_RE.test(squeezeDescriptive(text.replace(/[—–−]/g,'-')));
};
const isOcrMoveOrNum = (t: string): boolean => isOcrMove(t) || /^\d{1,3}(?:\.{1,3}|…)?$/.test(t.trim());

/**
 * Οι λέξεις του αναγνώστη εικόνας σε κομμάτια κειμένου. Η «γραμματοσειρά» κάθε λέξης βγαίνει από την εικόνα: `ocr`
 * (κανονικά), `ocr-b` (έντονα), `ocr-h` (βαριά), και `-s`/`-l` για γραμμές καθαρά μικρότερες ή μεγαλύτερες από το
 * συνηθισμένο μέγεθος της σελίδας. Από αυτές η `fontRoles` βρίσκει την κύρια γραμμή, όπως στα ψηφιακά βιβλία.
 * `weight`: το κανονικό πάχος του βιβλίου (`ppWeight`).
 */
export function ppItems(h: PpHeld, weight: number, bodyPt = 0, boldThr = 1.22): Item[] {
  const sx = h.fr.w / h.iw;
  const sy = h.fr.h / h.ih;
  const { em, body } = ppSizes(h, bodyPt);
  const sureLo = Math.min(1.1, boldThr - 0.12);
  const sureHi = 1.36;
  const wOf = (r: number) => weightOf(r, boldThr);
  const items: Item[] = [];
  h.words.forEach((line, li) => {
    if (!line.length) return;
    const bottoms = line.map((w) => w.y1).sort((p, q) => p - q);
    const base = bottoms[bottoms.length >> 1];
    // σε βιβλία όπου η κύρια γραμμή τυπώνεται σε μικρότερη έντονη γραμματοσειρά, το `ppSizes` κάνει snap σύντομες
    // γραμμές (≤ 12 χαρ.) στο `body`· για το `rho` μόνο (χωρίς αλλαγή σε `size`/`scale`), κρατάμε το ωμό `h.ems[li]`
    // όταν υπάρχουν ≥ 3 ψηλοί χαρακτήρες, το ύψος είναι ≤ 0,785·body και όλες οι λέξεις είναι ήδη παχύτερες από
    // κανονικό κείμενο (`sw / body / weight ≥ 1,08`, ώστε κανονικές σύντομες γραμμές όπως «8.0-0-0» να μένουν `ocr`)
    const rawEm = h.ems[li];
    let rhoEm = em[li];
    if (body > 0 && weight > 0 && rawEm > 0 && rawEm < em[li] && rawEm <= 0.785 * body) {
      const tall = (line.map((w) => w.text).join('').match(TALL_CH_RE) ?? []).length;
      if (tall >= 3 && line.some((w) => w.sw > 0) && line.every((w) => w.sw <= 0 || w.sw / body / weight >= 1.08)) {
        rhoEm = rawEm;
      }
    }
    // πάχος κάθε λέξης σε σχέση με το κανονικό· όπου είναι στο όριο (ή δεν μετρήθηκε), ό,τι λένε οι διπλανές της γραμμής
    const rho = line.map((w) => (weight > 0 && w.sw > 0 && rhoEm > 0 ? w.sw / rhoEm / weight : 0));
    const sure = (r: number) => r > 0 && (r < sureLo || r >= sureHi);
    // (αριθμός κίνησης: το πάχος ενός-δύο ψηφίων δεν μετριέται καλά· «6» κανονικό πριν από έντονο «♘d4 d5» έκοβε την
    // κύρια γραμμή. Όπου έχει διπλανές λέξεις, παίρνει το είδος τους)
    // (το ίδιο κάθε λέξη ως δύο γράμματα: «If», «It» στην αρχή παραγράφου έβγαιναν έντονα· εξαίρεση 2-γράμματη κίνηση
    // πιονιού «c5» που έχει σίγουρο πάχος)
    const digits = line.map((w) => /^\d{1,3}\.?$/.test(w.text) || (w.text.length <= 2 && !PAWN_SQ_RE.test(w.text)));
    const regSw = line
      .filter((_, i) => rho[i] > 0 && rho[i] < sureLo)
      .map((w) => w.sw)
      .sort((a, b) => a - b);
    const lineRegSw = regSw.length ? regSw[regSw.length >> 1] : 0;
    const cls = rho.map((r, i) => {
      if (sure(r) && !(digits[i] && line.length > 1)) return wOf(r);
      let left = -1;
      let right = -1;
      for (let k = i - 1; k >= 0 && left < 0; k--) if (sure(rho[k])) left = wOf(rho[k]);
      for (let k = i + 1; k < line.length && right < 0; k++) if (sure(rho[k])) right = wOf(rho[k]);
      if (left >= 0 && right >= 0) return left === right ? left : wOf(r);
      // άκρο γραμμής (μόνο ένας σίγουρος γείτονας, κανονικός): κίνηση με ισχυρό πάχος (π.χ. «…prevent 5.d4!:») μένει έντονη
      if ((left === 0 || right === 0) && r >= boldThr + 0.06 && isOcrMove(line[i].text) && (lineRegSw <= 0 || line[i].sw >= lineRegSw * 1.25)) return wOf(r);
      return left >= 0 ? left : right >= 0 ? right : wOf(r);
    });
    // 2ο πέρασμα: σε αμιγώς γραμμή κινήσεων (≥ 3 λέξεις), μεμονωμένη κίνηση που έπεσε κανονική ανάμεσα σε δύο έντονες μένει έντονη
    if (line.length >= 3 && line.every((w) => isOcrMoveOrNum(w.text))) {
      const snap = [...cls];
      for (let i = 1; i < cls.length - 1; i++) {
        if (snap[i] === 0 && snap[i - 1] >= 1 && snap[i + 1] >= 1) cls[i] = Math.min(snap[i - 1], snap[i + 1]) as 0 | 1 | 2;
      }
    }
    // 3ο πέρασμα: σε γραμμή πρόζας (≥ 4 λέξεις, ≥ 65% κανονικές), μεμονωμένες οριακές καθαρά αλφαβητικές λέξεις
    // πρόζας (π.χ. «We could [B]include[p]») ανάμεσα σε κανονικές εξομαλύνονται σε κανονικές — ποτέ κινήσεις/σύμβολα
    const nReg = cls.filter((c) => c === 0).length;
    if (line.length >= 4 && nReg >= Math.ceil(line.length * 0.65) && !line.every((w) => isOcrMoveOrNum(w.text))) {
      const snap = [...cls];
      for (let i = 0; i < cls.length; i++) {
        if (snap[i] !== 1) continue;
        const leftReg = i === 0 || snap[i - 1] === 0;
        const rightReg = i === cls.length - 1 || snap[i + 1] === 0;
        if (!leftReg || !rightReg) continue;
        if (/^[A-Za-z]{4,}[.,;:!?]?$/.test(line[i].text.trim()) && rho[i] < boldThr + 0.24) cls[i] = 0;
      }
    }
    const coord = isCoordLine(line);
    const scale = body > 0 && em[li] < 0.7 * body ? '-s' : body > 0 && em[li] > 1.4 * body ? '-l' : '';
    line.forEach((w, i) => {
      if (wordInBoard(h, w, coord)) return;
      const x = h.fr.x0 + w.x0 * sx;
      items.push({ str: w.text, x, inkY:h.job.ph-(h.fr.y0+w.y1*sy),y: h.job.ph - (h.fr.y0 + base * sy), w: (w.x1 - w.x0) * sx, size: em[li] * sy, font: `ocr${['', '-b', '-h'][cls[i]]}${scale}` });
    });
  });
  return items;
}

/**
 * Οι σκακιέρες μιας εικόνας της σελίδας: «γραμμές» διαγράμματος (με τα τετράγωνα στο `cells`) και η περιοχή τους.
 * `soft`: στις περιοχές μπαίνουν και όσες μοιάζουν με σκακιέρα χωρίς να αναγνωριστούν (χωρίς διάγραμμα): ο αναγνώστης
 * εικόνας διαβάζει τα κομμάτια τους ως «κείμενο» («Q 8», «皇»), που γίνεται και επικεφαλίδα και κόβει τις παρτίδες.
 */
function imageBoards(
  fr: Frame,
  pageH: number,
  cells: Cell[][],
  pageW = Infinity,
  target = 800,
  soft = false,
  crops?: Array<Gray | null>,
  skip?: Array<[number, number, number, number]>,
): { items: Item[]; areas: Array<[number, number, number, number]> } {
  // πολύ μικρές εικόνες (π.χ. συμπιεσμένα σκαναρίσματα): μεγέθυνση, ώστε κάθε τετράγωνο να έχει αρκετά pixel
  let img = fr.img;
  // (μόνο όταν χρειάζεται: η μεγέθυνση μιας μεγάλης εικόνας κοστίζει πολύ χρόνο χωρίς όφελος)
  const k = Math.min(3, Math.max(1, target / Math.max(img.w, img.h)));
  if (k > 1.3) img = resize(img, Math.round(img.w * k), Math.round(img.h * k));
  const sx = fr.w / img.w;
  const sy = fr.h / img.h;
  const items: Item[] = [];
  const areas: Array<[number, number, number, number]> = [];
  const weak: BoardBox[] = [];
  const inArea = (list: Array<[number, number, number, number]>, cx: number, cy: number) => list.some(([x0, y0, x1, y1]) => cx > x0 && cx < x1 && cy > y0 && cy < y1);
  const detected = findBoards(img, Math.max(48, Math.min(img.w, img.h) * 0.08), soft ? weak : undefined);
  if (!detected.length && soft) {const b=borderlessBoard(img);if(b)detected.push(b);}
  // Thin scanned borders can fuse with text at one raster resolution. Accept
  // independently checker-validated boxes from a second scale, without duplicates.
  if (!soft && Math.max(img.w,img.h)>1800) {
    const scale=1400/Math.max(img.w,img.h);
    const smaller=resize(img,Math.round(img.w*scale),Math.round(img.h*scale));
    const extras=findBoards(smaller,Math.max(48,Math.min(smaller.w,smaller.h)*.08));
    for(const box of extras){
      const b={x:box.x/scale,y:box.y/scale,side:box.side/scale,...(box.h?{h:box.h/scale}:{})};
      if(!detected.some(d=>Math.abs((d.x+d.side/2)-(b.x+b.side/2))<Math.max(d.side,b.side)*.3&&Math.abs((d.y+(d.h??d.side)/2)-(b.y+(b.h??b.side)/2))<Math.max(d.side,b.side)*.3))detected.push(b);
    }
  }
  for (const b of detected) {
    const x = fr.x0 + b.x * sx;
    const top = fr.y0 + b.y * sy;
    const side = b.side * sx;
    // έξω από την ορατή σελίδα (περικοπή): δεν είναι διάγραμμα αυτής της σελίδας
    const high = (b.h ?? b.side) * sy;
    if (x + side / 2 < 0 || x + side / 2 > pageW || top + high / 2 < 0 || top + high / 2 > pageH) continue;
    // ήδη εντοπισμένη σκακιέρα σε αυτή την περιοχή (συμπληρωματικό πέρασμα): δεν μπαίνει διπλή σε cells/crops
    if (skip && inArea(skip, x + side / 2, top + high / 2)) continue;
    const id = cells.length;
    cells.push(boardCells(img, b));
    // (το απόκομμα για το πακέτο διαγραμμάτων, με περιθώριο 10% όπως στις δοκιμές του)
    if (crops) crops[id] = cropGray(img, b.x - b.side * 0.1, b.y - b.side * 0.1, b.x + b.side * 1.1, b.y + (b.h ?? b.side) + b.side * 0.1);
    // ως 0,6 τετραγώνου γύρω: οι συντεταγμένες (a–h, 1–8), που δεν είναι κείμενο της σελίδας
    areas.push([x - side * 0.075, top - side * 0.075, x + side * 1.075, top + high * 1.075]);
    const y = pageH - top;
    items.push({ str: '\u0001', x, y, w: side, size: side / 8, font: '#diagram', diagram: { placement: '8/8/8/8/8/8/8/8', turn: null, label: null, caption: '', x, y, id } });
  }
  for (const b of weak) {
    const x = fr.x0 + b.x * sx;
    const top = fr.y0 + b.y * sy;
    const side = b.side * sx;
    const high = (b.h ?? b.side) * sy;
    if (!inArea(areas, x + side / 2, top + high / 2) && !(skip && inArea(skip, x + side / 2, top + high / 2))) {
      areas.push([x - side * 0.03, top - high * 0.03, x + side * 1.03, top + high * 1.03]);
    }
  }
  return { items, areas };
}

/**
 * Αριθμοί ασκήσεων στα διαγράμματα-εικόνες μόνο σε βιβλίο ασκήσεων: εκεί συνεχίζουν ο ένας τον άλλο (19, 20, 21…, σε
 * κάθε σελίδα με όποια σειρά). Σε βιβλίο παρτίδων, ό,τι μοιάζει με αριθμό δίπλα στο διάγραμμα είναι αριθμός κίνησης.
 */
export function dropStrayLabels(diagrams: BookDiagram[], scanned = false): void {
  const labelled = diagrams.filter((d) => d.label && !d.labelExplicit);
  if (!labelled.length) return;
  const nums = labelled.map((d) => Number(d.label));
  const sorted = [...nums].sort((a, b) => a - b);
  let next = 0;
  for (let i = 1; i < sorted.length; i++) if (sorted[i] - sorted[i - 1] === 1) next++;
  // συνεχόμενοι αριθμοί και (σχεδόν) χωρίς επαναλήψεις
  if (labelled.length >= 4 && next >= (labelled.length - 1) * 0.6 && new Set(nums).size >= labelled.length * 0.8) return;
  // σελίδες από εικόνα (`scanned`: όλα τα διαγράμματα με αριθμό είναι σε τέτοιες): η αρίθμηση των ασκήσεων ξαναρχίζει σε κάθε κεφάλαιο (άρα επαναλήψεις) και σε δύο στήλες πάει
  // «25, 28, 26, 29…»· αρκεί με τη σειρά του βιβλίου κάθε αριθμός να είναι κοντά στον προηγούμενο
  if (scanned && labelled.length >= 4 && labelled.every((d) => d.id !== undefined)) {
    let close = 0;
    for (let i = 1; i < nums.length; i++) if (Math.abs(nums[i] - nums[i - 1]) <= 4) close++;
    if (close >= (labelled.length - 1) * 0.6) return;
  }
  for (const d of labelled) d.label = null;
}

/** Τα κομμάτια κειμένου μιας σελίδας στις συντεταγμένες της σελίδας όπως φαίνεται (μόνο οριζόντιο κείμενο). */
function textItems(lib: NonNullable<typeof pdfjs>, tc: { items: unknown[] } | null, view: Mat, pageH: number): Item[] {
  const items: Item[] = [];
  for (const it of (tc?.items ?? []) as Array<{ str: string; transform: number[]; width: number; fontName: string }>) {
    if (!it.str || !it.str.trim()) continue;
    const m = lib.Util.transform(view, it.transform) as Mat;
    // κάθετο ή περιστραμμένο κείμενο (π.χ. στη ράχη): έξω
    if (Math.abs(m[1]) > Math.abs(m[0]) * 0.2 || m[0] <= 0) continue;
    const size = Math.hypot(m[2], m[3]) || Math.hypot(m[0], m[1]) || 10;
    const scale = Math.hypot(view[0], view[1]) || 1;
    items.push({ str: it.str, x: m[4], y: pageH - m[5], w: it.width * scale, size, font: it.fontName });
  }
  return items;
}

/** Το PDF στο pdf.js, χωρίς internet: χάρτες χαρακτήρων, βασικές γραμματοσειρές και αποκωδικοποιητές από τον φάκελό του. */
function openDocument(lib: NonNullable<typeof pdfjs>, file: string) {
  const dir = pdfjsDir();
  const buf = fs.readFileSync(file);
  return lib.getDocument({
    // όψη πάνω στα ίδια bytes, όχι αντίγραφο (ένα μεγάλο PDF δεν χρειάζεται διπλή μνήμη)
    data: new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength),
    disableFontFace: true,
    useSystemFonts: false,
    verbosity: 0,
    // οι εικόνες έρχονται ως pixel (χωρίς canvas)· JPX και JBIG2 με τους αποκωδικοποιητές wasm του pdf.js
    isOffscreenCanvasSupported: false,
    // το pdf.js θέλει «/» στο τέλος (όχι την ανάποδη κάθετο των Windows)
    cMapUrl: `${toSlash(path.join(dir, 'cmaps'))}/`,
    cMapPacked: true,
    standardFontDataUrl: `${toSlash(path.join(dir, 'standard_fonts'))}/`,
    wasmUrl: `${toSlash(path.join(dir, 'wasm'))}/`,
  });
}

/**
 * Τα διαγράμματα-εικόνες μιας σελίδας με κείμενο: μόνο εικόνες στο μέγεθος διαγράμματος (όχι εικονίδια ή γραμμές),
 * μέσα στην ορατή σελίδα (όχι π.χ. η άλλη σελίδα ενός PDF με δύο σελίδες του βιβλίου ανά σελίδα και περικοπή), και η ίδια
 * εικόνα ζωγραφισμένη δύο φορές (π.χ. με μάσκα) μία σκακιέρα.
 */
async function pictureBoards(imgs: Awaited<ReturnType<typeof pageImages>>, view: Mat, pw: number, ph: number, cells: Cell[][], crops?: Array<Gray | null>) {
  const out = { items: [] as Item[], areas: [] as Array<[number, number, number, number]> };
  for (const im of imgs) {
    const m = im.ctm;
    if (Math.min(Math.hypot(m[0], m[1]), Math.hypot(m[2], m[3])) < 50) continue;
    const g = await im.get();
    if (!g || Math.min(g.w, g.h) < 64) continue;
    const fr = frameOf(g, m, view);
    if (fr.x0 > pw || fr.y0 > ph || fr.x0 + fr.w < 0 || fr.y0 + fr.h < 0) continue;
    const found = imageBoards(fr, ph, cells, pw, 800, true, crops);
    found.items.forEach((it, i) => {
      if (out.items.some((o) => Math.abs(o.x - it.x) < it.w / 4 && Math.abs(o.y - it.y) < it.w / 4)) return;
      out.items.push(it);
      out.areas.push(found.areas[i]);
    });
    // και οι «αδύναμες» σκακιέρες του XObject μπαίνουν στα areas ώστε να μασκάρονται από το OCR
    for (const a of found.areas.slice(found.items.length)) {
      const cx = (a[0] + a[2]) / 2;
      const cy = (a[1] + a[3]) / 2;
      if (!out.areas.some(([x0, y0, x1, y1]) => cx > x0 && cx < x1 && cy > y0 && cy < y1)) out.areas.push(a);
    }
  }
  return out;
}

/** Όλα τα διαγράμματα με ετικέτα βρίσκονται σε σελίδες που διαβάστηκαν από εικόνα (OCR), ακόμα κι αν οι λέξεις της σελίδας καταναλώθηκαν από `annotateDiagrams`. */
export function labelsFromImage(lines: Line[], ocrPageSet?: ReadonlySet<number>): boolean {
  const fromImage = new Set<number>(ocrPageSet);
  for (const l of lines) if (l.segs.some((s) => s.font.startsWith('ocr'))) fromImage.add(l.page);
  const labelled = lines.filter((l) => l.diagram?.label);
  return labelled.length > 0 && labelled.every((l) => fromImage.has(l.page));
}

/**
 * Οι θέσεις των διαγραμμάτων-εικόνων (`cells`, με το πακέτο διαγραμμάτων όταν υπάρχει) στα διαγράμματα των γραμμών, και
 * έξω οι αριθμοί δίπλα τους που δεν είναι αριθμοί ασκήσεων.
 */
async function finishBoards(
  lines: Line[],
  cells: Cell[][],
  net: string | null,
  crops: Array<Gray | null> | undefined,
  signal?: AbortSignal,
  ocrPageSet?: ReadonlySet<number>,
  warnings: BookWarning[] = [],
): Promise<BookBoards | null> {
  if (!cells.length) return null;
  const boards = readBoards(cells);
  if (net && crops) {
    const read = await readDiagrams(net, cells.map((_, i) => crops[i] ?? null), signal, (id, message) => {
      const page = lines.find((l) => l.diagram?.id === id)?.page ?? 1;
      warnings.push({ page, text: message });
    });
    boards.fixed = new Map(read.flatMap((r, i) => (r ? [[i, r.placement] as [number, string]] : [])));
    boards.candidates = new Map(read.flatMap((r, i) => r?.candidates ? [[i, r.candidates] as const] : []));
    if (ocrPageSet?.size) corroborateScanPawns(cells,boards.fixed,boards.candidates);
  }
  const pl = placements(boards);
  for (const l of lines) if (l.diagram?.id !== undefined) l.diagram.placement = pl[l.diagram.id];
  // (σελίδες από εικόνα: όσες πέρασαν από OCR ή έχουν κείμενο OCR)
  dropStrayLabels(
    lines.flatMap((l) => (l.diagram?.id !== undefined ? [l.diagram] : [])),
    labelsFromImage(lines, ocrPageSet),
  );
  return boards;
}

/** Διαβάζει όλες τις σελίδες σε γραμμές. */
export async function readPdfLines(file: string, opts: ReadOptions = {}): Promise<{ title: string; author: string; pages: number; lines: Line[]; ocrPages: number; boards: BookBoards | null; warnings: BookWarning[] }> {
  const { signal, onPage, onOcr } = opts;
  const images = opts.images !== false;
  const glyphNet=new GlyphNet();
  const lib = await loadPdfjs();
  const task = openDocument(lib, file);
  const byPage = new Map<number, Line[]>();
  const cells: Cell[][] = [];
  // με το πακέτο διαγραμμάτων: το απόκομμα κάθε σκακιέρας-εικόνας (ίδια θέση με το `cells`)
  const net = images ? (opts.diagramNet === undefined ? findDiagramNet() : opts.diagramNet) : null;
  const crops: Array<Gray | null> | undefined = net ? [] : undefined;
  // σύμβολα αξιολόγησης ως μικρές εικόνες μέσα στο κείμενο (±, ⩲…): δοκιμή στις πρώτες σελίδες
  // με κείμενο, και αν υπάρχουν, σε όλο το βιβλίο (η λίστα εντολών κάθε σελίδας κοστίζει, ~7″ για 300 σελίδες)
  let symbolPages: 'probe' | 'yes' | 'no' = 'probe';
  let probed = 0;
  let symbolsSeen = 0;
  // σελίδες για OCR: από την εικόνα του pdf.js (σκαναρισμένη σελίδα) ή με απόδοση από τα Windows
  // (σελίδα με κείμενο-«σκουπίδια»: τα διαγράμματα-εικόνες της από το pdf.js, στην ανάλυσή τους, όχι από την απόδοση)
  // (της σκαναρισμένης κρατιέται μόνο ο αριθμός: η εικόνα της, ~25 MB, ξαναδιαβάζεται τη στιγμή του OCR· κρατημένες
  // όλες μαζί, 300 σελίδες γέμιζαν ~7 GB μνήμης και η ανάγνωση έσκαγε)
  // (`scanned` 'auto': σελίδα με κείμενο που ξαναδιαβάζεται από την εικόνα της· από τη μεγάλη εικόνα του PDF αν καλύπτει
  // τη σελίδα, αλλιώς όπως τη ζωγραφίζουν τα Windows)
  const ocrJobs: OcrJob[] = [];
  const pack = images && (process.platform!=='darwin'||opts.ocrEngine==='paddle'||opts.ppocr!==undefined) ? (opts.ppocr === undefined ? findPpocr() : opts.ppocr) : null;
  const geo = new Map<number, { view: Mat; pw: number; ph: number }>();
  let ocrPages = 0;
  const warnings: BookWarning[] = [];
  const ocrPageSet = new Set<number>();
  const nativeLayouts: Array<{page: number; items: Item[]}> = [];
  try {
    const doc = await task.promise.catch((e: unknown) => {
      throw openError(e);
    });
    const meta = (await doc.getMetadata().catch(() => null))?.info as { Title?: string; Author?: string } | undefined;
    const [first, last] = opts.range ?? [1, doc.numPages];
    // σελίδες με κανονικό κείμενο που ίσως έχουν διαγράμματα-εικόνες, και ενδείξεις βιβλίου ασκήσεων στο κείμενο
    const later: number[] = [];
    let cues = 0;
    // σελίδες με τις συντεταγμένες διαγράμματος στο κείμενο («a b c d e f g h»: σκαναρισμένο βιβλίο με κείμενο OCR, όπου
    // τα διαγράμματα είναι μέσα στην εικόνα της σελίδας)
    const coords = new Set<number>();
    const scan: TextScan = { read: 0, ocr: 0, squares: 0, clean: 0 };
    for (let p = Math.max(1, first); p <= Math.min(doc.numPages, last); p++) {
      if (signal?.aborted) throw new Error('aborted');
      // μια χαλασμένη σελίδα δεν σταματά το βιβλίο: μένει έξω και η ανάγνωση συνεχίζει
      const page = await doc.getPage(p).catch(() => null);
      if (!page) continue;
      const vp = page.getViewport({ scale: 1 });
      const view = vp.transform as Mat;
      const tc = await page.getTextContent().catch(() => null);
      const items = textItems(lib, tc, view, vp.height);
      const { diagrams, rest } = findDiagrams(items);
      const quality = opts.asScan ? 'garbage' : textQuality(rest);
      const lines: Line[] = [];
      geo.set(p, { view, pw: vp.width, ph: vp.height });
      // οι εικόνες (λίστα εντολών του pdf.js) μόνο όπου χρειάζονται: σελίδα χωρίς κανονικό κείμενο, ή το δεύτερο
      // πέρασμα πιο κάτω· αλλιώς ένα βιβλίο θεωρίας θα αργούσε πολύ χωρίς λόγο
      let imgs: Array<{ ctm: Mat; get: () => Promise<Gray | null> }> = [];
      if (images && quality !== 'good' && !opts.asScan) imgs = await pageImages(lib, page).catch(() => []);
      // η μεγαλύτερη εικόνα: αν καλύπτει τη σελίδα, η σελίδα είναι σκαναρισμένη
      const area = (m: Mat) => Math.abs(m[0] * m[3] - m[1] * m[2]);
      const big = imgs.length ? imgs.reduce((a, b) => (area(b.ctm) > area(a.ctm) ? b : a)) : null;
      const scanned = big !== null && area(big.ctm) > vp.width * vp.height * 0.5;
      if (images && quality !== 'good' && (scanned || quality === 'garbage')) {
        // OCR αργότερα, όλες μαζί
        ocrJobs.push({ page: p, view, pw: vp.width, ph: vp.height, scanned, ...(scanned || opts.asScan ? {} : { boards: await pictureBoards(imgs, view, vp.width, vp.height, cells, crops) }) });
      } else {
        let syms: Item[] = [];
        if (symbolPages !== 'no' && quality === 'good' && rest.length) {
          syms = await symbolItems(lib, page, view, vp.height,glyphNet).catch(() => []);
          symbolsSeen += syms.length;
          if (symbolPages === 'probe' && (symbolsSeen >= 3 ? (symbolPages = 'yes') : ++probed >= 40)) symbolPages = symbolsSeen >= 3 ? 'yes' : 'no';
        }
        lines.push(...pageLines([...rest, ...diagrams, ...syms], p));
        // (σελίδα με διαγράμματα σε γραμματοσειρά σκακιού: τα διαγράμματά της είναι αυτά, όχι εικόνες)
        if (images && !diagrams.length) later.push(p);
        if (/\ba ?b ?c ?d ?e ?f ?g ?h\b/.test(rest.map((it) => it.str).join(' ').replace(/\s+/g, ' '))) coords.add(p);
        for (const it of rest) if (CUE_RE.test(it.str) || /^\s*diagramm?\s+\d{1,3}[a-z]?\s*$/i.test(it.str)) cues++;
        if (/\bdiagramm?\s+\d{1,3}[a-z]?\b/i.test(rest.map((it) => it.str).join(' '))) cues++;
        const mt = moveTokens(rest.map((it) => it.str).join(' '));
        scan.squares += mt.squares;
        scan.clean += mt.clean;
      }
      page.cleanup();
      byPage.set(p, lines);
      scan.read++;
      scan.ocr = ocrJobs.length;
      opts.onText?.({ ...scan });
      onPage?.(p, doc.numPages);
    }
    // δεύτερο πέρασμα: διαγράμματα-εικόνες σε σελίδες με κείμενο, σε βιβλίο ασκήσεων («White to move»)· σε βιβλίο
    // θεωρίας ή παρτίδων οι θέσεις βγαίνουν από τις κινήσεις του κειμένου, εκτός από σελίδες με συντεταγμένες στο κείμενο
    // (σκαναρισμένο βιβλίο με κείμενο OCR: οι γραμμές μετά από διάγραμμα ξεκινούν από τη θέση του)
    // βιβλίο με κείμενο αλλά χαλασμένες κινήσεις (σκαναρισμένο με κρυφό κείμενο OCR, σύμβολα κομματιών χωρίς ToUnicode):
    // με τον αναγνώστη εικόνας διαβάζεται όλο από τις εικόνες των σελίδων· το κείμενο του PDF μένει εφεδρεία ανά σελίδα
    // (και βιβλίο με κείμενο χωρίς καθόλου έντονα από μετατροπή σκαναρίσματος: το κείμενο δεν ξεχωρίζει την κύρια
    // γραμμή, ενώ ο αναγνώστης εικόνας τη βρίσκει από το πάχος)
    const boldless = () => scan.squares >= 300 && !Object.values(fontRoles([...byPage.values()].flat())).some((r) => r === 'main' || r === 'top');
    // (όχι όταν το κείμενο του PDF είναι ήδη καλό: ≥ 10 κινήσεις ανά σελίδα και το 80% στο δέντρο)
    const textGood = () => {
      const all = [...byPage.values()].flat();
      if (!all.length) return false;
      const st = parseBook(toParagraphs(all, fontRoles(all)).filter((q) => !q.diagram), { title: '', author: '' }).stats;
      const found = st.moves + st.unplaced;
      return found >= 10 * byPage.size && st.moves >= 0.8 * found;
    };
    if (pack && !opts.asScan && (textWarning(scan) === 'garbled' || boldless()) && !textGood()) {
      const queued = new Set(ocrJobs.map((j) => j.page));
      for (const [p, g] of geo) if (!queued.has(p)) ocrJobs.push({ page: p, ...g, scanned: 'auto' });
      ocrJobs.sort((a, b) => a.page - b.page);
      later.length = 0;
    }
    const second = opts.pictures || cues >= 3 ? later : later.filter((p) => coords.has(p));
    if (second.length) {
      for (const p of second) {
        if (signal?.aborted) throw new Error('aborted');
        const page = await doc.getPage(p).catch(() => null);
        if (!page) continue;
        const vp = page.getViewport({ scale: 1 });
        const view = vp.transform as Mat;
        const imgs = await pageImages(lib, page).catch(() => []);
        const boards = (await pictureBoards(imgs, view, vp.width, vp.height, cells, crops)).items;
        if (boards.length) {
          const tc = await page.getTextContent().catch(() => null);
          const { diagrams, rest } = findDiagrams(textItems(lib, tc, view, vp.height));
          const syms = symbolPages !== 'no' && rest.length ? await symbolItems(lib, page, view, vp.height,glyphNet).catch(() => []) : [];
          byPage.set(p, pageLines([...annotateDiagrams(boards, rest), ...diagrams, ...boards, ...syms], p));
        }
        page.cleanup();
      }
    }
    /** η εικόνα μιας σκαναρισμένης σελίδας (η μεγαλύτερη του pdf.js), ξανά από το PDF */
    const scanFrame = async (p: number): Promise<Frame | null> => {
      const page = await doc.getPage(p).catch(() => null);
      if (!page) return null;
      try {
        const imgs = await pageImages(lib, page).catch(() => []);
        const area = (m: Mat) => Math.abs(m[0] * m[3] - m[1] * m[2]);
        const big = imgs.length ? imgs.reduce((a, b) => (area(b.ctm) > area(a.ctm) ? b : a)) : null;
        const g = big ? await big.get() : null;
        return g ? frameOf(g, big!.ctm, page.getViewport({ scale: 1 }).transform as Mat) : null;
      } finally {
        page.cleanup();
      }
    };
    // ο αναγνώστης εικόνας (αν είναι εγκατεστημένος) διαβάζει όλες τις σελίδες που χρειάζονται OCR· τα σύμβολα των
    // κομματιών κρίνονται στο τέλος, από όλο το βιβλίο. Αν δεν ξεκινήσει, μένει το OCR των Windows πιο κάτω.
    if (ocrJobs.length && pack) {
      const pp = new PpOcr(pack);
      const started = await pp.ready.then(
        () => true,
        () => false,
      );
      if (!started) pp.close();
      else {
        const win = ocrRuntimeAvailable() && ocrJobs.some((j) => j.scanned !== true) ? new SystemOcr(path.resolve(file)) : null;
        // (αν τα Windows δεν ανοίγουν το PDF, οι σελίδες που θα ζωγράφιζαν μένουν με το κείμενό τους· το ίδιο και εκτός
        // Windows, όπου δεν υπάρχει απόδοση σελίδων: διαβάζονται μόνο όσες έχουν εικόνα σε όλη τη σελίδα)
        win?.ready.catch(() => {});
        // πολλές σελίδες ταυτόχρονα σε περισσότερες διεργασίες αναγνώστη: η εικόνα της σελίδας και η ανάλυση των γλύφων
        // τρέχουν σε έναν πυρήνα, άρα περισσότερα νήματα στο μοντέλο δεν βοηθούν (2–3 διεργασίες επιταχύνουν σημαντικά)
        // ...όσες χωρούν και στην ελεύθερη μνήμη: ~1 GB η καθεμιά (μέτρηση 28/11: η διεργασία ~0,75 GB), με 1 GB περιθώριο
        const cpus = os.cpus().length;
        const byMem = Math.floor(os.freemem() / 2 ** 30) - 1;
        const lanes = Math.max(1, Math.min(3, Number(process.env.KNIGHTBASE_PPOCR_LANES) || Math.min(cpus >= 12 ? 3 : cpus >= 8 ? 2 : 1, byMem)));
        const pps = [pp];
        for (let k = 1; k < lanes; k++) {
          const extra = new PpOcr(pack);
          if (await extra.ready.then(() => true, () => false)) pps.push(extra);
          else extra.close();
        }
        const abort = () => {
          for (const x of pps) x.close();
          win?.kill();
        };
        signal?.addEventListener('abort', abort);
        const root = path.join(os.tmpdir(), 'knightbase-book');
        fs.mkdirSync(root, { recursive: true });
        const tmp = fs.mkdtempSync(path.join(root, 'ocr-'));
        const held: PpHeld[] = [];
        const cands: Cand[] = [];
        // (τα Windows ζωγραφίζουν μία σελίδα κάθε φορά)
        let winQueue: Promise<unknown> = Promise.resolve();
        const render = (page: number, width: number, bmp: string) => {
          const r = winQueue.then(() => win!.render(page, width, bmp, false));
          winQueue = r.catch(() => null);
          return r;
        };
        /** η εικόνα μιας σελίδας και η ανάγνωσή της */
        const readJob = async (job: OcrJob, reader: PpOcr): Promise<{ frame: Frame | null; res: Awaited<ReturnType<PpOcr['read']>> | null }> => {
            let frame: Frame | null = null;
            if (job.scanned !== false) {
              frame = await scanFrame(job.page);
              // (σελίδα με κείμενο: μόνο αν η εικόνα της είναι όλη η σελίδα, δηλαδή σκαναρισμένη με κρυφό κείμενο)
              if (frame && job.scanned === 'auto' && frame.w * frame.h < 0.5 * job.pw * job.ph) frame = null;
              // μικρή εικόνα: μεγέθυνση, ώστε τα γράμματα να έχουν αρκετά pixel για τους γλύφους (ως ×3)
              const k = frame ? Math.min(3, (frame.w > frame.h ? 4000 : 2400) / Math.max(frame.img.w, 1)) : 1;
              if (frame && k > 1.15) frame = { ...frame, img: resize(frame.img, Math.round(frame.img.w * k), Math.round(frame.img.h * k)) };
            }
            if (!frame && win && job.scanned !== true) {
              // όπως τη ζωγραφίζουν τα Windows (2400 pixel η στενή πλευρά μιας κανονικής σελίδας)
              const bmp = path.join(tmp, `p${job.page}.bmp`);
              const width = Math.min(4800, Math.max(2400, Math.round((job.pw / Math.max(1, Math.min(job.pw, job.ph))) * 2400)));
              const r = await render(job.page, width, bmp).catch(() => null);
              if (r && !r.error && fs.existsSync(bmp)) frame = { img: readBmp(fs.readFileSync(bmp)), x0: 0, y0: 0, w: job.pw, h: job.ph };
              fs.rmSync(bmp, { force: true });
            }
            const res = frame ? await reader.read(job.page, frame.img).catch(() => null) : null;
            return { frame, res };
        };
        // κάθε διεργασία παίρνει τις σελίδες της με τη σειρά· τα αποτελέσματα επεξεργάζονται με τη σειρά των σελίδων
        const slots = ocrJobs.map(() => {
          let resolve!: (v: Awaited<ReturnType<typeof readJob>>) => void;
          const p = new Promise<Awaited<ReturnType<typeof readJob>>>((r) => (resolve = r));
          return { p, resolve };
        });
        const laneRuns = pps.map(async (reader, lane) => {
          for (let i = lane; i < ocrJobs.length; i += pps.length) {
            if (signal?.aborted) {
              slots[i].resolve({ frame: null, res: null });
              continue;
            }
            slots[i].resolve(await readJob(ocrJobs[i], reader).catch(() => ({ frame: null, res: null })));
          }
        });
        try {
          let done = 0;
          for (let i = 0; i < ocrJobs.length; i++) {
            const job = ocrJobs[i];
            const { frame, res } = await slots[i].p;
            if (signal?.aborted) throw new Error('aborted');
            if (frame && res) {
              let boards: { items: Item[]; areas: Array<[number, number, number, number]> };
              if (job.boards?.items.length) {
                // συμπληρωματική αναζήτηση στη ζωγραφισμένη σελίδα μόνο έξω από τις ήδη εντοπισμένες σκακιέρες
                const extra = imageBoards(frame, job.ph, cells, job.pw, 1400, true, crops, job.boards.areas);
                boards = extra.items.length || extra.areas.length
                  ? { items: [...job.boards.items, ...extra.items], areas: [...job.boards.areas, ...extra.areas] }
                  : job.boards;
              } else {
                boards = imageBoards(frame, job.ph, cells, job.pw, 1400, true, crops);
              }
              const h: PpHeld = { job, fr: { x0: frame.x0, y0: frame.y0, w: frame.w, h: frame.h }, iw: frame.img.w, ih: frame.img.h, boards, words: [], ems: [], pending: [] };
              const withCand = new Set(res.cands.map((c) => c.line));
              res.lines.forEach((l, li) => {
                h.ems.push(l.em);
                // οι γραμμές χωρίς υποψήφια σύμβολα γίνονται αμέσως λέξεις· οι άλλες περιμένουν την απόφαση
                if (withCand.has(li)) {
                  h.words.push([]);
                  h.pending.push({ li, l });
                } else h.words.push(lineWords(l));
              });
              for (const c of res.cands) cands.push({ ...c, page: held.length });
              held.push(h);
            }
            onOcr?.(++done, ocrJobs.length);
          }
        } finally {
          signal?.removeEventListener('abort', abort);
          await Promise.all(laneRuns).catch(() => {});
          for (const x of pps) x.close();
          win?.close();
          fs.rmSync(tmp, { recursive: true, force: true });
        }
        // ποιοι υποψήφιοι είναι σύμβολα κομματιών, σε όλο το βιβλίο
        const { cluster } = decideFigurines(cands);
        const figs = new Map<string, { figs: Map<number, string>; spans: Map<number, number> }>();
        cands.forEach((c, i) => {
          const probs=c.probs;const best=probs?Math.max(...probs.slice(0,5)):0;const pi=probs?Array.from(probs).indexOf(best):-1;
          const certain=probs&&best>=.95&&probs[5]<.03&&!/^[KQRBN]$/.test(c.ch??'')&&(c.move||best>=.99);
          if (cluster[i] < 0&&!certain) return;
          const key = `${c.page}:${c.line}`;
          const m = figs.get(key) ?? { figs: new Map<number, string>(), spans: new Map<number, number>() };
          m.figs.set(c.glyph,certain?(['♘','♗','♖','♕','♔'][pi]):figChar(cluster[i]));
          if (c.span > 1) m.spans.set(c.glyph, c.span);
          figs.set(key, m);
        });
        held.forEach((h, hi) => {
          for (const { li, l } of h.pending) {
            const m = figs.get(`${hi}:${li}`);
            h.words[li] = lineWords(l, m?.figs, m?.spans);
          }
          h.pending = [];
          if(h.words.some(ws=>ws.some(w=>w.text.includes('⟦'))))h.words=deduplicateOcrWords(h.words);
        });
        const bodyPt = ppBodyPt(held);
        const weight = ppWeight(held, bodyPt);
        const boldThr = ppBoldThreshold(held, weight, bodyPt);
        const laid: Array<{ page: number; items: Item[] }> = [];
        held.forEach((h) => {
          const words = ppItems(h, weight, bodyPt, boldThr);
          // (σελίδα με κείμενο όπου ο αναγνώστης δεν βρήκε τίποτα: μένει το κείμενο του PDF)
          if (!words.length && h.job.scanned === 'auto') return;
          const { diagrams: fontBoards, rest } = findDiagrams(words);
          const text = h.boards.items.length ? annotateDiagrams(h.boards.items, rest) : rest;
          laid.push({ page: h.job.page, items: [...text, ...fontBoards, ...h.boards.items] });
          if (words.length) {
            ocrPages++;
            ocrPageSet.add(h.job.page);
          }
        });
        // το κενό των στηλών του βιβλίου (χωριστά στις μονές και στις ζυγές σελίδες: το σκανάρισμα τις μετατοπίζει
        // διαφορετικά· και στο depth=1 για 4-στηλα δισέλιδα spreads, χωριστά στο αριστερό και στο δεξί μισό): σε σελίδα
        // όπου δεν βρίσκεται μόνο του (λίγες γραμμές σε στήλες κάτω από κείμενο σε όλο το πλάτος) δοκιμάζεται αυτό
        const hints = bookColumnHints(laid);
        for (const p of laid) byPage.set(p.page, pageLines(p.items, p.page, 0, hints[p.page % 2] ?? undefined));
        ocrJobs.length = 0;
      }
    }
    // (χωρίς τον αναγνώστη εικόνας, οι σελίδες με κείμενο κρατούν το κείμενό τους)
    for (let i = ocrJobs.length - 1; i >= 0; i--) if (ocrJobs[i].scanned === 'auto') ocrJobs.splice(i, 1);
    // (εκτός Windows δεν υπάρχει OCR χωρίς τον αναγνώστη εικόνας: οι σελίδες αυτές μένουν χωρίς κείμενο και το
    // `import.ts` λέει τι λείπει)
    if (ocrJobs.length && ocrRuntimeAvailable()) {
      // παράλληλα OCR (ως 3 διεργασίες, ανάλογα με τους πυρήνες): κάθε διεργασία του OCR των Windows δουλεύει σε έναν πυρήνα
      const workers = Math.max(1, Math.min(3, Math.floor(os.cpus().length / 2), Math.ceil(ocrJobs.length / 4)));
      // (με το PDF μόνο όταν τα Windows πρέπει να ζωγραφίσουν σελίδες: ένα PDF που δεν ανοίγουν δεν σταματά τις σκαναρισμένες)
      const nativePdf = process.platform === 'darwin';
      const withPdf = nativePdf || ocrJobs.some((j) => !j.scanned);
      const pool = Array.from({ length: workers }, () => new SystemOcr(withPdf ? path.resolve(file) : null, nativePdf ? 'de-DE,en-US' : 'en-US'));
      // το μοντέλο ανάγνωσης (αν υπάρχει): διαβάζει κάθε σκαναρισμένη σελίδα παράλληλα με το OCR των Windows
      const vpack = opts.vlm === undefined ? findVlm() : opts.vlm;
      const vlm = vpack && ocrJobs.some((j) => j.scanned) ? new VlmOcr(vpack, path.join(vpack.dir, 'cache')) : null;
      const abort = () => {
        pool.forEach((o) => o.kill());
        vlm?.close();
      };
      signal?.addEventListener('abort', abort);
      // (μέσα στο knightbase-book: αν ο server κλείσει στη μέση, τον καθαρίζει η επόμενη εκκίνηση, `removeStale`)
      const root = path.join(os.tmpdir(), 'knightbase-book');
      fs.mkdirSync(root, { recursive: true });
      const tmp = fs.mkdtempSync(path.join(root, 'ocr-'));
      try {
        await Promise.all(pool.map((o) => o.ready));
        let done = 0;
        let next = 0;
        const run = async (ocr: SystemOcr) => {
          while (next < ocrJobs.length) {
            const job = ocrJobs[next++];
            if (signal?.aborted) throw new Error('aborted');
            const bmp = path.join(tmp, `p${job.page}.bmp`);
            let frame = job.scanned && !nativePdf ? await scanFrame(job.page) : null;
            // (σκαναρισμένη σελίδα με εικόνα που δεν διαβάστηκε, χωρίς το PDF στα Windows: μένει έξω)
            if (!frame && !withPdf) {
              onOcr?.(++done, ocrJobs.length);
              continue;
            }
            let res: OcrPage;
            let vtext: Promise<string> | null = null;
            let alt: { res: OcrPage; frame: Frame } | null = null;
            if (frame) {
              // σκαναρισμένη σελίδα: η εικόνα του PDF, μεγεθυμένη όταν τα γράμματα είναι πολύ μικρά για το OCR
              const native = frame.img;
              let img = native;
              const target = (frame.w > frame.h ? 3000 : 1800) / Math.max(img.w, 1);
              if (target > 1.25) img = resize(img, Math.round(img.w * Math.min(3, target)), Math.round(img.h * Math.min(3, target)));
              frame = { ...frame, img };
              // (στο μοντέλο ως ~1,2 MP: τόσο κρατά το PaddleOCR-VL, και η μεταφορά είναι μικρότερη)
              const f = Math.sqrt(1.2e6 / (native.w * native.h));
              vtext = vlm ? vlm.read(f < 1 ? resize(native, Math.round(native.w * f), Math.round(native.h * f)) : native, signal) : null;
              fs.writeFileSync(bmp, writeBmp(img));
              res = await ocr.ocr(job.page, bmp);
              // το OCR των Windows παραλείπει λέξεις (κινήσεις με σύμβολο, ακόμη και «f4», «0-0-0»), άλλες σε κάθε ανάλυση:
              // όπου λείπουν κινήσεις («5 6», «8 9»), δεύτερο πέρασμα σε άλλη ανάλυση και ένωση των λέξεων
              if (!res.error && missingMoves(res)) {
                const img2 = img === native ? resize(native, Math.round(native.w * 1.5), Math.round(native.h * 1.5)) : native;
                // (άλλο αρχείο: το PowerShell μπορεί να κρατά ακόμη ανοιχτό το πρώτο)
                const bmp2 = path.join(tmp, `p${job.page}b.bmp`);
                fs.writeFileSync(bmp2, writeBmp(img2));
                const res2 = await ocr.ocr(job.page, bmp2);
                fs.rmSync(bmp2, { force: true });
                if (!res2.error) alt = { res: res2, frame: { ...frame, img: img2 } };
              }
            } else {
              // κείμενο-«σκουπίδια»: η σελίδα όπως τη ζωγραφίζουν τα Windows
              const width = Math.min(3400, Math.max(nativePdf ? 2400 : 1700, Math.round((job.pw / Math.max(1, Math.min(job.pw, job.ph))) * 1700)));
              res = await ocr.render(job.page, width, bmp, true);
              frame = { img: fs.existsSync(bmp) ? readBmp(fs.readFileSync(bmp)) : { w: 1, h: 1, px: new Uint8Array(1) }, x0: 0, y0: 0, w: job.pw, h: job.ph };
            }
            // Some otherwise readable scan PDFs produce a blank PDFKit page.
            // Retry the decoded PDF image before treating that page as empty.
            if (nativePdf && (res.error || !frame.img.px.some(v=>v<240))) {
              const source = await scanFrame(job.page);
              if (source) {
                const k=Math.min(3,2400/Math.max(1,Math.min(source.img.w,source.img.h)));
                frame={...source,img:k>1?resize(source.img,Math.round(source.img.w*k),Math.round(source.img.h*k)):source.img};
                fs.writeFileSync(bmp,writeBmp(frame.img));
                res=await ocr.ocr(job.page,bmp);
              }
              if (!res.error && !res.lines.length) warnings.push({page:job.page,text:'Η σελίδα δεν διαβάστηκε από το OCR / OCR did not read this page; review the source.'});
            }
            if(nativePdf&&!res.error)await repairUnreadableFigureWords(res,frame.img,ocr,bmp,glyphNet);
            if(!res.error)await recoverOcrFigurines(res,frame.img,glyphNet);
            fs.rmSync(bmp, { force: true });
            if (res.error) warnings.push({ page: job.page, text: res.error });
            const { items: boards, areas } = res.error ? { items: [], areas: [] } : job.boards?.items.length ? job.boards : imageBoards(frame, job.ph, cells, job.pw, 1400, false, crops);
            // A scan's embedded image can omit a board which is visible in the
            // rendered page. Complete that detection without duplicating its boxes.
            if (!res.error && nativePdf && job.boards?.items.length) {
              const extra = imageBoards(frame, job.ph, cells, job.pw, 1400, false, crops, areas);
              boards.push(...extra.items);
              areas.push(...extra.areas);
            }
            const inBoard = (x: number, y: number) => areas.some(([x0,y0,x1,y1])=>x>=x0&&x<=x1&&y>=y0&&y<=y1);
            let words = res.error ? [] : ocrItems(res, frame, job.ph, inBoard);
            if (alt) words = mergeWords(words, ocrItems(alt.res, alt.frame, job.ph, inBoard));
            // λέξεις που έλειψαν και από τα δύο: τα κενά με μελάνι ξαναδιαβάζονται μόνα τους
            if (!res.error && frame.img.w > 1) {
              const extra = await gapWords(ocr, job.page, frame.img, res.lines, path.join(tmp, `p${job.page}g`));
              if (extra.length) words = mergeWords(words, ocrItems({ ...res, lines: extra.map((w) => [w]) }, frame, job.ph, inBoard));
            }
            if (vtext) words = retext(words, await vtext);
            words = words.filter((w)=>!isBoardCoordinate(w,boards));
            const { diagrams: fontBoards, rest } = findDiagrams(words);
            const text = boards.length ? annotateDiagrams(boards, rest) : rest;
            const layout = [...text, ...fontBoards, ...boards];
            nativeLayouts.push({page: job.page, items: layout});
            byPage.set(job.page, pageLines(layout, job.page));
            if (words.length) {
              ocrPages++;
              ocrPageSet.add(job.page);
            }
            onOcr?.(++done, ocrJobs.length);
          }
        };
        await Promise.all(pool.map(run));
      } finally {
        signal?.removeEventListener('abort', abort);
        pool.forEach((o) => o.close());
        vlm?.close();
        fs.rmSync(tmp, { recursive: true, force: true });
      }
    }
    // Reuse independently detected book gutters on sparse/illustrated OCR pages.
    if (nativeLayouts.length >= 3) {
      const hints = bookColumnHints(nativeLayouts);
      for (const p of nativeLayouts) byPage.set(p.page, pageLines(p.items, p.page, 0, hints[p.page % 2] ?? undefined));
    }
    const lines = [...byPage.keys()].sort((a, b) => a - b).flatMap((p) => byPage.get(p)!);
    if (opts.captionOcr && ocrRuntimeAvailable()) {
      const exercisePages = new Set(lines.filter((l)=>!l.diagram && /\b(?:answer|exercise|puzzle|aufgabe)\s*[:\d]/i.test(l.segs.map(s=>s.text).join(' '))).map(l=>l.page));
      const pending = lines.filter((l) => l.diagram?.id !== undefined && !l.diagram.label && exercisePages.has(l.page) && !ocrPageSet.has(l.page));
      if (pending.length) {
        const captions = new SystemOcr(path.resolve(file),process.platform==='darwin'?'de-DE,en-US':'en-US',{timeoutMs:15_000,startupTimeoutMs:10_000});
        const abortCaptions=()=>captions.kill();signal?.addEventListener('abort',abortCaptions);
        try {
          await captions.ready;
          for (const pageNo of new Set(pending.map((l)=>l.page))) {
            if(signal?.aborted)throw new Error('aborted');
            const page=await doc.getPage(pageNo);const vp=page.getViewport({scale:1});
            const words=await captions.render(pageNo,2200,null,true);
            page.cleanup();
            if(words.error){warnings.push({page:pageNo,text:words.error});continue;}
            const fr={img:{w:words.w,h:words.h,px:new Uint8Array(0)},x0:0,y0:0,w:vp.width,h:vp.height};
            const items=ocrItems(words,fr,vp.height,()=>false);
            for(const l of pending.filter((l)=>l.page===pageNo)) {
              const d=l.diagram!;const candidate={...d};
              annotateDiagrams([{str:'\u0001',x:d.x??l.x,y:d.y??l.y,w:l.size*8,size:l.size,font:'#diagram',diagram:candidate}],items);
              if(candidate.label&&candidate.labelExplicit)d.displayLabel=candidate.label;
              if(candidate.turn)d.turn??=candidate.turn;
            }
          }
        } finally {signal?.removeEventListener('abort',abortCaptions);captions.close();}
      }
    }
    const boards = await finishBoards(lines, cells, net, crops, signal, ocrPageSet, warnings);
    const title=(meta?.Title??'').replace(/[\u0000-\u001f]/g,'').trim();
    const author=(meta?.Author??'').replace(/[\u0000-\u001f]/g,'').trim();
    return { title:/^\d+\.(?:jpe?g|png)$/i.test(title)?'':title,author,pages:doc.numPages,lines,ocrPages,boards,warnings };
  } finally {
    await glyphNet.close();
    await task.destroy();
  }
}

/**
 * Σελίδα σε δύο στήλες (σκαναρισμένες διπλές σελίδες ή διάταξη δύο στηλών): το κενό ανάμεσά τους, στο μεσαίο τμήμα
 * της σελίδας, όπου δεν περνά σχεδόν καμία γραμμή (μόνο τίτλοι σε όλο το πλάτος). Χωρίς αυτό οι γραμμές των δύο
 * στηλών ενώνονταν.
 */
export function gutterOf(items: Item[], sparse=false): { left: number; right: number; loose?: boolean; band?: boolean } | null {
  const text = items.filter((it) => it.str.trim() && it.w > 0);
  if (text.length < 20) return null;
  const minX = Math.min(...text.map((it) => it.x));
  const width = Math.max(...text.map((it) => it.x + it.w)) - minX;
  if (width < 200) return null;
  // οι γραμμές της σελίδας (κομμάτια στο ίδιο ύψος· δύο στήλες μοιράζονται τις γραμμές τους όταν είναι στο ίδιο ύψος)
  const byY = [...text].sort((a, b) => b.y - a.y || a.x - b.x);
  const rowOf: number[] = [];
  let rows = 0;
  let rowY = Infinity;
  for (const it of byY) {
    if (Math.abs(rowY - it.y) > Math.max(2, 0.35 * it.size)) {
      rows++;
      rowY = it.y;
    }
    rowOf.push(rows - 1);
  }
  // πόσες γραμμές περνούν από κάθε x: γραμμές, όχι κομμάτια, γιατί μια γραμμή σε πολλά κομμάτια (σύμβολα κομματιών
  // και κινήσεις χωριστά, λέξεις του OCR) μετρούσε πολλές φορές και το όριο ξέφευγε (το «κενό» απλωνόταν σε όλη τη
  // σελίδα των λέξεων του OCR, ή έβρισκε «στήλες» σε σελίδες μίας στήλης με λίγες γραμμές)
  const bins = new Uint16Array(Math.ceil(width) + 1);
  const last = new Int32Array(bins.length).fill(-1);
  byY.forEach((it, i) => {
    for (let x = Math.max(0, Math.floor(it.x - minX)); x <= Math.min(bins.length - 1, Math.ceil(it.x + it.w - minX)); x++) {
      if (last[x] === rowOf[i]) continue;
      last[x] = rowOf[i];
      bins[x]++;
    }
  });
  // τίτλοι που περνούν το κενό (π.χ. η αρχή μιας παρτίδας): ως 8% των γραμμών· αν δεν βρεθεί έτσι, ως 15% (γραμμές
  // της αριστερής στήλης που μπαίνουν λίγο σε στενό κενό)
  // (και ως 30%: σελίδα με ζώνες, όπου ανάμεσα στις ζώνες δύο στηλών υπάρχει κείμενο σε όλο το πλάτος· μόνο με τις
  // αυστηρές ενδείξεις στο τέλος)
  let best: [number, number] | null = null;
  let loose = false;
  for (const share of [0.08, 0.15, 0.3]) {
    const limit = Math.max(2, Math.round(rows * share));
    for (let x = Math.floor(width * 0.3); x <= width * 0.7; x++) {
      if (bins[x] > limit) continue;
      let e = x;
      while (e + 1 < bins.length && bins[e + 1] <= limit) e++;
      if (!best || e - x > best[1] - best[0]) best = [x, e];
      x = e;
    }
    // (με το χαλαρότερο όριο μόνο κενό στη μέση της σελίδας: αλλιώς έβρισκε «στήλες» σε σελίδα με ένα διάγραμμα στο πλάι)
    if (best && best[1] - best[0] >= 6 && (share === 0.08 || Math.abs((best[0] + best[1]) / 2 - width / 2) <= width * 0.1)) {
      loose = share === 0.3;
      break;
    }
    best = null;
  }
  if (!best) return bandGutter(text, byY, rowOf, minX, width);
  const left = minX + best[0];
  const right = minX + best[1];
  const l = text.filter((it) => it.x + it.w <= right).length;
  const r = text.filter((it) => it.x >= right - 1).length;
  if (l < text.length * (sparse ? .12 : .25) || r < text.length * (sparse ? .12 : .25)) return null;
  // λίγες γραμμές περνούν όλο το κενό (σε πραγματικές στήλες μόνο οι τίτλοι)
  const crossing = new Set(byY.flatMap((it, i) => (it.x < right - 1 && it.x + it.w > left + 1 ? [rowOf[i]] : []))).size;
  if (crossing * 2 > rows) return null;
  // το κενό είναι πιο φαρδύ από ένα κενό λέξης: σε μία στήλη με κοντές γραμμές (λύσεις ασκήσεων, ένα διάγραμμα στη
  // μέση) το «κενό» μπορεί να είναι απλώς το διάστημα ανάμεσα σε δύο λέξεις των λίγων μεγάλων γραμμών
  const size = [...text.map((it) => it.size)].sort((a, b) => a - b)[text.length >> 1];
  if(sparse&&crossing===0&&right-left>=size*3&&rows>=16)return {left,right,loose:false};
  const narrow = right - left < 0.75 * size;
  if (right - left < 0.5 * size) return null;
  // η δεξιά στήλη έχει δικό της περιθώριο: οι γραμμές της ξεκινούν στο ίδιο x, στη δεξιά άκρη του κενού. Σε μία στήλη
  // με πολλές κοντές γραμμές κινήσεων και ένα διάγραμμα στη μέση το «κενό» βρισκόταν, αλλά τα «δεξιά» κομμάτια ήταν
  // οι συνέχειες των μεγάλων γραμμών, που ξεκινούν όπου έτυχε
  const starts = new Map<number, number>();
  const rowStart = new Map<number, number>();
  byY.forEach((it, i) => {
    if (it.x >= left - 1) rowStart.set(rowOf[i], Math.min(rowStart.get(rowOf[i]) ?? Infinity, it.x));
  });
  for (const x of rowStart.values()) starts.set(Math.round(x / 4), (starts.get(Math.round(x / 4)) ?? 0) + 1);
  // (±1 κελί των 4 μονάδων γύρω από το πιο συχνό)
  let mode = 0;
  let aligned = 0;
  for (const k of starts.keys()) {
    const n = (starts.get(k - 1) ?? 0) + (starts.get(k) ?? 0) + (starts.get(k + 1) ?? 0);
    if (n > aligned) [mode, aligned] = [k, n];
  }
  // (και οι γραμμές με εσοχή, π.χ. οι κινήσεις: ως 48 μονάδες μέσα από το περιθώριο)
  const near = [...rowStart.values()].filter((x) => x >= right - 4 && x <= right + 48).length;
  // στενό κενό (0,5–0,75 του μεγέθους των γραμμάτων): μόνο όταν οι περισσότερες γραμμές της δεξιάς πλευράς ξεκινούν
  // στο ίδιο x (πραγματική στήλη, όχι κενό λέξης)
  if ((narrow || loose) && !(rowStart.size >= 12 && aligned * 2 >= rowStart.size)) return null;
  // σε σκαναρισμένες σελίδες, όταν η πλειονότητα των γραμμών της δεξιάς στήλης έχει εσοχή (π.χ. κινήσεις/παράγραφοι
  // 10–32 μονάδες μέσα από το περιθώριο, με ≥80% των γραμμών κοντά στο κενό), το mode πέφτει στην εσοχή αντί στο right
  const ocr = text.every((it) => it.font.startsWith('ocr'));
  const indented = ocr && rowStart.size >= 10 && near * 5 >= rowStart.size * 4 && mode * 4 >= right - 10 && mode * 4 <= right + 32;
  return (Math.abs(mode * 4 - right) <= 10 && near * 5 >= rowStart.size * 2) || indented ? { left, right, loose } : null;
}

/**
 * Σελίδα από εικόνα με ζώνες (δύο στήλες, μετά τίτλος και εισαγωγή σε όλο το πλάτος, μετά πάλι δύο στήλες): πάνω από
 * το 30% των γραμμών περνά το κέντρο και το κενό δεν βρίσκεται από την κάλυψη. Οι γραμμές των στηλών όμως έχουν όλες ένα
 * κενό πάνω από κενό λέξης (≥ 0,7 του μεγέθους) στο ίδιο σημείο: το κοινό του διάστημα, αν είναι τουλάχιστον σε 6
 * γραμμές, είναι το κενό (`loose`, ώστε οι γραμμές σε όλο το πλάτος να μένουν ενωμένες, `pageLines`). Χωρίς αυτό οι
 * γραμμές των δύο στηλών ενώνονταν.
 */
function bandGutter(text: Item[], byY: Item[], rowOf: number[], minX: number, width: number): { left: number; right: number; loose: boolean; band: boolean } | null {
  if (!text.every((it) => it.font.startsWith('ocr'))) return null;
  const size = [...text.map((it) => it.size)].sort((a, b) => a - b)[text.length >> 1];
  const rows = new Map<number, Item[]>();
  byY.forEach((it, i) => rows.set(rowOf[i], [...(rows.get(rowOf[i]) ?? []), it]));
  const gaps: Array<[number, number]> = [];
  for (const row of rows.values()) {
    const r = [...row].sort((a, b) => a.x - b.x);
    let best: [number, number] | null = null;
    for (let k = 1; k < r.length; k++) {
      const a = r[k - 1].x + r[k - 1].w;
      const b = r[k].x;
      const c = (a + b) / 2 - minX;
      if (b - a >= 0.7 * size && c >= width * 0.3 && c <= width * 0.7 && (!best || b - a > best[1] - best[0])) best = [a, b];
    }
    if (best) gaps.push(best);
  }
  if (gaps.length < 6) return null;
  // το σημείο που περιέχεται στα περισσότερα κενά, και το κοινό διάστημα αυτών
  let at = 0;
  let most = 0;
  for (const [a, b] of gaps) {
    const x = (a + b) / 2;
    const n = gaps.filter(([p, q]) => p <= x && x <= q).length;
    if (n > most) [at, most] = [x, n];
  }
  if (most < 6 || most < rows.size * 0.2) return null;
  const share = gaps.filter(([p, q]) => p <= at && at <= q);
  const left = Math.max(...share.map(([p]) => p));
  const right = Math.min(...share.map(([, q]) => q));
  if (right - left < 0.5 * size) return null;
  const l = text.filter((it) => it.x + it.w <= right).length;
  const r = text.filter((it) => it.x >= right - 1).length;
  return l >= text.length * 0.25 && r >= text.length * 0.25 ? { left, right, loose: true, band: true } : null;
}

/**
 * Το κενό των στηλών του βιβλίου (`hint`) σε σελίδα όπου δεν βρέθηκε: ισχύει όταν τουλάχιστον τρεις γραμμές της έχουν
 * κείμενο και στις δύο πλευρές του χωρίς τίποτα μέσα του (οι υπόλοιπες είναι κείμενο σε όλο το πλάτος).
 */
function hintedGutter(items: Item[], hint: { left: number; right: number }): { left: number; right: number; loose: boolean } | null {
  const text = items.filter((it) => !it.diagram && it.str.trim() && it.w > 0);
  const left = hint.left + 1;
  const right = hint.right - 1;
  if (right - left < 2) return null;
  const rows: Item[][] = [];
  for (const it of [...text].sort((a, b) => b.y - a.y)) {
    const row = rows.find((r) => Math.abs(r[0].y - it.y) <= Math.max(2, 0.35 * Math.min(r[0].size, it.size)));
    if (row) row.push(it);
    else rows.push([it]);
  }
  let split = 0;
  for (const row of rows) {
    if (row.some((it) => it.x < right && it.x + it.w > left)) continue;
    if (row.some((it) => it.x + it.w <= left) && row.some((it) => it.x >= right)) split++;
  }
  if (split < 3 && text.every((it) => it.systemOcr === true)) {
    // Native word padding may cover the hint. Require repeated right-column
    // margins and text well inside both halves instead of an empty pixel band.
    const mid = (hint.left + hint.right) / 2;
    split = rows.filter((row) => {
      const r = row.filter((it) => it.x + it.w/2 >= mid);
      if (!r.length || !row.some((it) => it.x+it.w < mid)) return false;
      const first = r.reduce((a,b) => a.x < b.x ? a:b);
      return first.x >= mid-first.size*.4 && first.x <= mid+first.size*1.5;
    }).length;
    if (split < 5) return null;
  }
  return split >= 3 ? { left: hint.left, right: hint.right, loose: true } : null;
}

export type GutterHint = { left: number; right: number; sub?: [GutterHint | null, GutterHint | null] };

/**
 * Υπολογίζει το συνηθισμένο κενό των στηλών του βιβλίου ανά ισοτιμία σελίδας (`depth=0`), και — μόνο όταν πρόκειται
 * για 4-στηλα δισέλιδα spreads όπου το αριστερό ή το δεξί μισό έχει δικό του κενό στηλών σε ικανό ποσοστό spreads —
 * ξεχωριστές υποδείξεις `depth=1` πάνω στις ωμές συντεταγμένες `x` κάθε μισού (πριν τη μετατόπιση της δεξιάς σελίδας).
 */
export function bookColumnHints(laid: Array<{ page: number; items: Item[] }>): [GutterHint | null, GutterHint | null] {
  const med = (xs: number[]) => [...xs].sort((a, b) => a - b)[xs.length >> 1];
  const found = laid.map((p) => ({ page: p.page, items: p.items, g: gutterOf(p.items) ?? narrowOcrGutter(p.items) }));
  const usual = (parity: number | null): GutterHint | null => {
    const gs = found.filter((f) => f.g && (parity === null || f.page % 2 === parity)).map((f) => f.g!);
    if (gs.length < Math.max(3, laid.length * (parity === null ? 0.3 : 0.15))) return null;
    return { left: med(gs.map((g) => g.left)), right: med(gs.map((g) => g.right)) };
  };
  const base: [GutterHint | null, GutterHint | null] = [usual(0) ?? usual(null), usual(1) ?? usual(null)];
  const subFound: Array<{ page: number; lg: GutterHint | null; rg: GutterHint | null }> = [];
  for (const f of found) {
    const g0 = f.g ?? (base[f.page % 2] ? hintedGutter(f.items, base[f.page % 2]!) : null);
    if (!g0) continue;
    const mid = (g0.left + g0.right) / 2;
    const rest = f.items.filter((it) => !(it.x < g0.left - 1 && it.x + it.w > g0.right + 1));
    const lg = gutterOf(rest.filter((it) => it.x + it.w / 2 < mid));
    const rg = gutterOf(rest.filter((it) => it.x + it.w / 2 >= mid));
    subFound.push({ page: f.page, lg: lg ? { left: lg.left, right: lg.right } : null, rg: rg ? { left: rg.left, right: rg.right } : null });
  }
  const spreads = subFound.length;
  const usualSub = (side: 'lg' | 'rg', parity: number | null): GutterHint | null => {
    if (!spreads) return null;
    const pool = parity === null ? subFound : subFound.filter((f) => f.page % 2 === parity);
    const gs = pool.map((f) => f[side]).filter((g): g is GutterHint => g !== null);
    if (gs.length < Math.max(3, pool.length * 0.15)) return null;
    return { left: med(gs.map((g) => g.left)), right: med(gs.map((g) => g.right)) };
  };
  const withSub = (parity: 0 | 1): GutterHint | null => {
    const b = base[parity];
    if (!b) return null;
    const sl = usualSub('lg', parity) ?? usualSub('lg', null);
    const sr = usualSub('rg', parity) ?? usualSub('rg', null);
    return sl || sr ? { ...b, sub: [sl, sr] } : b;
  };
  return [withSub(0), withSub(1)];
}

/**
 * Τα κομμάτια μιας σελίδας σε γραμμές (από πάνω προς τα κάτω, από αριστερά προς τα δεξιά). Σε στήλες: οι
 * τίτλοι σε όλο το πλάτος χωρίζουν τη σελίδα σε ζώνες και σε κάθε ζώνη πρώτα η αριστερή στήλη, μετά η δεξιά (με
 * το x της μετατοπισμένο στο περιθώριο της αριστερής, ώστε οι εσοχές να μετρούν το ίδιο).
 */
/** Narrow native-OCR gutters can be closed by padded word boxes. Require an
 * independent right margin recurring across many paired lines. */
function narrowOcrGutter(items: Item[]): {left: number; right: number; loose?: boolean} | null {
  const text = items.filter((it) => !it.diagram && it.str.trim());
  if (text.length < 80 || !text.every((it) => it.systemOcr === true)) return null;
  const sizes = text.map((it) => it.size).sort((a,b) => a-b);
  const size = sizes[sizes.length >> 1];
  const lo = Math.min(...text.map((it) => it.x)), hi = Math.max(...text.map((it) => it.x+it.w));
  if (hi-lo < size*24) return null;
  const rows: Item[][] = [];
  for (const it of [...text].sort((a,b) => b.y-a.y)) {
    const row = rows.find((r) => Math.abs(r[0].y-it.y) < size*.4);
    if(row) row.push(it); else rows.push([it]);
  }
  let best: {x:number; count:number} | null = null;
  for (const item of text) {
    const x=item.x;
    if(x < lo+(hi-lo)*.4 || x > lo+(hi-lo)*.6) continue;
    let paired=0, aligned=0, margin=0, crossing=0;
    for(const row of rows) {
      const l=row.filter((it)=>it.x+it.w/2<x), r=row.filter((it)=>it.x+it.w/2>=x);
      if(row.some((it)=>it.x<x-size*.5 && it.x+it.w>x+size*.5))crossing++;
      if(!l.length||!r.length)continue;
      paired++;
      const start=Math.min(...r.map((it)=>it.x));
      const end=Math.max(...l.map((it)=>it.x+it.w));
      if(Math.abs(start-x)<size*.3)margin++;
      if(start>=x-size*.3 && start<=x+size*1.5 && end<=x+size*.3 && end>=x-size*3)aligned++;
    }
    if(margin>=8 && aligned>=12 && aligned>=paired*.55 && crossing<=rows.length*.15 && (!best||aligned>best.count))best={x,count:aligned};
  }
  return best ? {left:best.x-1,right:best.x+1} : null;
}

/** Mixed full-width introduction and two prose columns within a scanned spread.
 * Require both crossing rows and a repeated independent right margin; ordinary
 * ragged single-column text and score tables must not qualify. */
export function mixedOcrGutter(items:Item[]):{left:number;right:number;loose:boolean;band:boolean}|null{
 const text=items.filter(it=>!it.diagram&&it.str.trim()&&it.w>0);
 if(text.length<80||!text.every(it=>it.font.startsWith('ocr')))return null;
 const byY=[...text].sort((a,b)=>b.y-a.y||a.x-b.x),rowOf:number[]=[];
 let rows=0,last=Infinity;
 for(const it of byY){if(Math.abs(last-it.y)>Math.max(2,.35*it.size)){rows++;last=it.y;}rowOf.push(rows-1);}
 const lo=Math.min(...text.map(it=>it.x)),width=Math.max(...text.map(it=>it.x+it.w))-lo;
 const g=bandGutter(text,byY,rowOf,lo,width);if(!g)return null;
 const crossing=new Set(byY.flatMap((it,i)=>it.x<g.left&&it.x+it.w>g.right?[rowOf[i]]:[])).size;
 if(crossing<1||crossing>rows*.35)return null;
 const starts=new Map<number,number>();byY.forEach((it,i)=>{if(it.x>=g.right-1)starts.set(rowOf[i],Math.min(starts.get(rowOf[i])??Infinity,it.x));});
 const size=[...text.map(it=>it.size)].sort((a,b)=>a-b)[text.length>>1];
 const aligned=[...starts.values()].filter(x=>Math.abs(x-g.right)<size*.6).length;
 return aligned>=8&&aligned>=starts.size*.6?g:null;
}

export function pageLines(items: Item[], page: number, depth = 0, hint?: GutterHint): Line[] {
  // (αναδρομικά, ως δύο φορές: σκαναρισμένες διπλές σελίδες με δύο στήλες η καθεμιά)
  const gutterItems=depth<2&&items.some(it=>it.str.includes('⟦'))?items.filter(it=>!it.diagram):items;
  const g = depth < 2 ? (gutterOf(gutterItems,items.some(it=>it.str.includes('⟦'))) ?? narrowOcrGutter(items) ?? (depth===1?mixedOcrGutter(items):null) ?? (hint ? hintedGutter(items, hint) : null)) : null;
  if (!g) return groupLines(items, page);
  if(depth>0){
    const rows=groupLines(items,page);let pairs=0;
    for(const row of rows){
      const left=row.segs.filter(s=>s.end<=g.right).map(s=>s.text).join(' ').trim();
      const right=row.segs.filter(s=>s.x>=g.left).map(s=>s.text).join(' ').trim();
      if(/^\d{1,3}\s+\S+/.test(left)&&left.split(/\s+/).length<=3&&isOcrMove(right))pairs++;
    }
    if(pairs>=3)return rows;
  }
  const mid = (g.left + g.right) / 2;
  const ocrSizes = items.filter((it) => !it.diagram && it.str.trim()).map((it) => it.size).sort((a,b) => a-b);
  const bodySize = ocrSizes[ocrSizes.length >> 1] ?? 10;
  const tightOcr = g.right - g.left < bodySize * 0.75 && items.filter((it) => !it.diagram).every((it) => it.font.startsWith('ocr'));
  const pad = tightOcr ? bodySize * 0.6 : 1;
  const wide = items.filter((it) => it.x < g.left - pad && it.x + it.w > g.right + pad);
  // λέξη που περνά το κενό των στηλών: όλη η γραμμή της είναι σε όλο το πλάτος (κεφαλίδα σελίδας σε χωριστές λέξεις,
  // «GAME 2: A. | KHALIFMAN | – E. SVESHNIKOV 17»: αλλιώς τα κομμάτια της έμπαιναν στην αρχή κάθε στήλης)
  for (const s of [...wide]) {
    if (s.diagram) continue;
    for (const o of items) if (!o.diagram && !wide.includes(o) && Math.abs(o.y - s.y) <= Math.max(2, 0.35 * Math.min(o.size, s.size))) wide.push(o);
  }
  // επικεφαλίδα σε όλο το πλάτος σε χωριστές λέξεις (OCR: «Wijk aan | Zee 1999», ο τίτλος της παρτίδας πάνω από τις
  // δύο στήλες): καμία λέξη δεν περνά το κενό των στηλών, αλλά οι δύο πλευρές απέχουν όσο ένα διάστημα, και η γραμμή
  // είναι κεντραρισμένη πάνω στο κενό χωρίς να φτάνει στα εξωτερικά περιθώρια. (Δύο γραμμές κειμένου των στηλών στο ίδιο
  // ύψος φτάνουν από άκρη σε άκρη· σε σκαναρίσματα με στενό κενό στηλών, Structures, κολλούσαν.)
  const pageL = Math.min(...items.filter((o) => !o.diagram).map((o) => o.x));
  const pageR = Math.max(...items.filter((o) => !o.diagram).map((o) => o.x + o.w));
  for (const it of items) {
    if (it.diagram || wide.includes(it)) continue;
    const row = items.filter((o) => !o.diagram && Math.abs(o.y - it.y) <= Math.max(2, 0.35 * Math.min(o.size, it.size)));
    const left = row.filter((o) => o.x + o.w / 2 < mid);
    const right = row.filter((o) => o.x + o.w / 2 >= mid);
    if (!left.length || !right.length) continue;
    const gap = Math.min(...right.map((o) => o.x)) - Math.max(...left.map((o) => o.x + o.w));
    const x0 = Math.min(...row.map((o) => o.x));
    const x1 = Math.max(...row.map((o) => o.x + o.w));
    const centered = x0 > pageL + 2 * it.size && x1 < pageR - 2 * it.size && Math.abs((x0 + x1) / 2 - mid) < 3 * it.size;
    // (σελίδα με ζώνες: γραμμή σε όλο το πλάτος έχει στο κενό των στηλών μόνο ένα κενό λέξης)
    // (και όχι πάνω από κενό λέξης, 0,7 του μεγέθους: όταν το κενό των στηλών είναι στενό, οι γραμμές των δύο
    // στηλών δεν πρέπει να ενώνονται)
    const full = !tightOcr && g.loose === true && gap < Math.min(0.8 * (g.right - g.left), 0.7 * it.size);
    // (εκεί και ο κεντραρισμένος τίτλος με αραιά γράμματα, «Game 1»: το κενό του είναι όσο το κενό των στηλών)
    if (full || (centered && (!tightOcr || it.size > bodySize * 1.2 || x1-x0 < (pageR-pageL)*0.45) && (g.loose ? gap < 2 * it.size : gap < 0.6 * it.size && gap < g.right - g.left))) for (const o of row) if (!wide.includes(o)) wide.push(o);
  }
  // (σελίδα με ζώνες που βρέθηκε από το κοινό κενό, `bandGutter`: επικεφαλίδα με μεγάλα γράμματα ανάμεσα στις ζώνες
  // είναι σε όλο το πλάτος και ας πιάνει μόνο το αριστερό μισό· όχι σε άλλες σελίδες με χαλαρό κενό)
  if ('band' in g && g.band) {
    const sizes = items.filter((o) => !o.diagram && o.str.trim()).map((o) => o.size).sort((a, b) => a - b);
    const med = sizes[sizes.length >> 1] ?? 0;
    for (const it of items) if (!it.diagram && !wide.includes(it) && it.str.trim() && it.size >= 1.3 * med) for (const o of items) if (!o.diagram && !wide.includes(o) && Math.abs(o.y - it.y) <= Math.max(2, 0.35 * Math.min(o.size, it.size))) wide.push(o);
  }
  const rest = items.filter((it) => !wide.includes(it));
  const leftX = Math.min(...rest.filter((it) => it.x + it.w / 2 < mid).map((it) => it.x));
  const rightX = Math.min(...rest.filter((it) => it.x + it.w / 2 >= mid).map((it) => it.x));
  const out: Line[] = [];
  let top = Infinity;
  for (const w of [...groupLines(wide, page), null]) {
    const bottom = w ? w.y : -Infinity;
    const band = rest.filter((it) => it.y <= top && it.y > bottom);
    out.push(...pageLines(band.filter((it) => it.x + it.w / 2 < mid), page, depth + 1, depth === 0 ? (hint?.sub?.[0] ?? undefined) : undefined));
    const right = pageLines(band.filter((it) => it.x + it.w / 2 >= mid), page, depth + 1, depth === 0 ? (hint?.sub?.[1] ?? undefined) : undefined);
    if (Number.isFinite(leftX) && Number.isFinite(rightX)) for (const l of right) l.x -= rightX - leftX;
    out.push(...right);
    if (w) out.push(w);
    top = bottom;
  }
  return out;
}

function groupLines(items: Item[], page: number): Line[] {
  const sorted = [...items].sort((p, q) => q.y - p.y || p.x - q.x);
  const out: Line[] = [];
  for (const it of sorted) {
    if (it.diagram) {
      out.push({ page, x: it.x, y: it.y, size: it.size, segs: [], diagram: it.diagram });
      continue;
    }
    const line = out.find((l) => !l.diagram && Math.abs(l.y - it.y) <= Math.max(2, 0.35 * Math.min(l.size, it.size)));
    const seg: Seg = { text: it.str, font: it.font, x: it.x, end: it.x + it.w,...(it.inkY!==undefined?{inkY:it.inkY}:{}) };
    if (line) {
      line.segs.push(seg);
      line.size = Math.max(line.size, it.size);
    } else out.push({ page, x: it.x, y: it.y, size: it.size, segs: [seg],...(it.systemOcr?{systemOcr:true}:{}) });
  }
  // εκθέτες («2nd», «3rd»: μικρά γράμματα λίγο πάνω από τη γραμμή βάσης) στη γραμμή τους, όχι γραμμή μόνοι τους
  // (χώριζαν μια επικεφαλίδα στα δύο: «…the development of the f1-» / «nd rd th» / «bishop (on the 2 , 3 or 4 move)»)
  for (let i = out.length - 1; i >= 0; i--) {
    const s = out[i];
    if (s.diagram) continue;
    const x0 = Math.min(...s.segs.map((g) => g.x));
    const x1 = Math.max(...s.segs.map((g) => g.end));
    const host = out.find(
      (l) => l !== s && !l.diagram && s.size <= 0.7 * l.size && s.y > l.y && s.y - l.y <= 0.55 * l.size && l.segs.some((g) => g.x <= x1 + l.size && g.end >= x0 - l.size),
    );
    if (!host) continue;
    host.segs.push(...s.segs);
    out.splice(i, 1);
  }
  for (const l of out) {
    if (l.diagram) continue;
    l.segs.sort((p, q) => p.x - q.x);
    l.x = l.segs[0].x;
  }
  return out.sort((p, q) => q.y - p.y);
}

const GLYPH_SEG = /^\s*[iIlLtJD:.'’*r1�@%>W]{1,5}$/;

/**
 * Γραμμή του OCR μόνο με αριθμό και μία κίνηση («17 cxb3», «17 ... ♗f6», «20 e5!»): η κύρια γραμμή στα βιβλία όπου
 * κάθε κίνηση της παρτίδας είναι σε δική της γραμμή. Εκεί τα έντονα γράμματα τη χωρίζουν από τα σχόλια, αλλά το OCR
 * δεν τα βλέπει. Μόνο χωρίς τελεία μετά τον αριθμό, όπως γράφουν αυτά τα βιβλία: σε βιβλία με «17.♘xe5» μια τέτοια
 * γραμμή είναι απλώς το τέλος μιας βαριάντας που άλλαξε γραμμή.
 */
// (το κείμενο της γραμμής είναι τα κομμάτια της χωρίς κενά, «17cxb3»: η μία τελεία αποκλείεται, τα αποσιωπητικά όχι)
const OCR_MOVE_LINE_RE = /^\d{1,3}\s*(?:(?:\.\s?){2,3}|…)?\s*(?:[^\s.]{0,5}?[a-h]?[1-8]?x?[a-h][1-8lIS](?:=?[QRBN])?|[O0]-[O0](?:-[O0])?)[+#†‡]?[!?]{0,2}$/u;

/** Γραμμή του αναγνώστη εικόνας μόνο με αριθμό και μία ή δύο κινήσεις: «6 ♘d4 d5», «3 … c6», «12 … 0-0». */
const PP_MOVE = '(?:\\S{0,2}?[a-h]?[1-8]?x?[a-h][1-8](?:=?\\S)?|[O0]-[O0](?:-[O0])?)[+#†‡]?[!?]{0,2}';
const PP_MOVE_ROW_RE = new RegExp(`^\\d{1,3}\\.?\\s*(?:(?:\\.\\s?){2,3}|…)?\\s*${PP_MOVE}(?:\\s+${PP_MOVE})?$`, 'u');
/** μία κίνηση μόνη της */
const PP_MOVE_RE = new RegExp(`^${PP_MOVE}$`, 'u');

/**
 * Γραμμή του αναγνώστη εικόνας «αριθμός, κάτι μικρό, κίνηση» («17 s ♔g7», «12 ●1 ♘xd7») ή «σημάδι, κίνηση»
 * («* exd5»): το μικρό είναι οι κουκκίδες της κίνησης του Μαύρου, που το μοντέλο διάβασε σκουπίδι.
 */
function fixDotRow(segs: Seg[]): void {
  if (segs.length < 2 || segs.length > 3 || !segs.every((s) => s.font.startsWith('ocr'))) return;
  const t = segs.map((s) => s.text.trim());
  const move = /^(?:\S{0,2}?[a-h]?[1-8]?x?[a-h][1-8]|[O0]-[O0])/;
  const last = t[t.length - 1];
  if (!move.test(last) || last.length > 9) return;
  // (ως τέσσερις χαρακτήρες, «0香香»: όχι λέξη, δηλαδή ένα μόνο γράμμα ή κάτι που δεν είναι όλο γράμματα)
  const junk = t[1].length <= 4 && (t[1].length === 1 || /[^\p{L}]/u.test(t[1])) && !/[a-h][1-8]|^\d+$|^…$|[-]|^[O0]-[O0]/.test(t[1]);
  if (segs.length === 3 && /^\d{1,3}$/.test(t[0]) && junk) segs[1].text = '…';
  else if (segs.length === 2 && /^[^\p{L}\p{N}-…]{1,2}…?$/u.test(t[0])) segs[0].text = '…';
}

/** σύμβολα γραμματοσειράς figurine (ίδια με `epub.ts`): ιδιωτικής χρήσης ή Latin-1 σύμβολα (όχι γράμματα, όχι «±») */
const FONT_FIG_RE = /[\p{Co}\xA1-\xAF\xB2-\xBF\xD7\xF7]/gu;
const FIGURINE_FONT_RE = /figurine/i;
/** τετράγωνο ή αιχμαλωσία αμέσως μετά από σύμβολο κομματιού («f3», «xd5», «bd7», «1f3», «a5!») */
const AFTER_FIG_SQ_RE = /^[a-h]?[1-8]?[x×]?[a-h][1-8](?![a-z\d])/;
/** κίνηση στο τέλος του προηγούμενου κομματιού (ώστε «12.e4² d5» να μένει αξιολόγηση και όχι κομμάτι) */
const PREV_MOVE_END_RE = /(?:[a-h][1-8]|O-O(?:-O)?|0-0(?:-0)?)[+#†‡!?]*$/;

function isMappableFig(ch: string): boolean {
  const code = ch.charCodeAt(0);
  return !(code >= 0xe000 && code <= 0xe0ff) && !(code >= DIGITAL_FIG_BASE && code <= DIGITAL_FIG_BASE + 0xff);
}

function isCaptureSign(segs: Seg[], idx: number, offset: number): boolean {
  const before = segs[idx].text.slice(0, offset);
  if (before.trim()) return /[KQRBN♔-♟a-h1-8\uF100-\uF1FF]$/.test(before.trimEnd());
  for (let k = idx - 1; k >= 0; k--) {
    if (segs[k].text.trim()) return /[KQRBN♔-♟a-h1-8\uF100-\uF1FF]$/.test(segs[k].text.trimEnd());
  }
  return false;
}

function isFigPos(segs: Seg[], idx: number, size: number, ch: string, offset: number): boolean {
  const s = segs[idx];
  if (ch === '×' && isCaptureSign(segs, idx, offset)) return false;
  if (ch === '·' && /^[\s•·.…]+$/.test(s.text)) return false;
  const before = s.text.slice(0, offset);
  const after = s.text.slice(offset + ch.length);
  let pi = idx - 1;
  while (pi >= 0 && !segs[pi].text.trim()) pi--;
  const prev = pi >= 0 ? segs[pi] : undefined;
  let ni = idx + 1;
  while (ni < segs.length && !segs[ni].text.trim()) ni++;
  const next = ni < segs.length ? segs[ni] : undefined;
  // προαγωγή («e8=£»)
  if (/[a-h][18]=\s?$/.test(before)) return true;
  if (!before.trim() && prev && s.x - prev.end < 0.5 * size && /[a-h][18]=$/.test(prev.text.trimEnd())) return true;
  // στο ίδιο segment: σύμβολο + προαιρετικό κενό + τετράγωνο («©a5», «© f3»)
  if (after.trim()) {
    if (/^[ \t]?[a-h]?[1-8]?[x×]?[a-h][1-8](?![a-z\d])/.test(after)) {
      if (/^[ \t]/.test(after) && PREV_MOVE_END_RE.test(before.trimEnd())) return false;
      return true;
    }
    return false;
  }
  // στο επόμενο segment: τετράγωνο κοντά δεξιά («©» + «a5», «©» + «f3»)
  if (next && next.x - s.end < 0.8 * size && AFTER_FIG_SQ_RE.test(next.text.trimStart())) {
    // «12.e4² d5»: σύμβολο αξιολόγησης κολλημένο στην προηγούμενη κίνηση, όχι κομμάτι για την επόμενη
    if (!before.trim() && prev && PREV_MOVE_END_RE.test(prev.text.trimEnd()) && s.x - prev.end <= 0.18 * size && next.x - s.end > 0.18 * size) {
      return false;
    }
    return true;
  }
  return false;
}

/** Το κείμενο μιας γραμμής: κενό μόνο όπου τα κομμάτια απέχουν (το γράμμα του κομματιού κολλά στο τετράγωνο). */
function joinSegs(
  segs: Seg[],
  size: number,
  role: (font: string, text: string) => FontRole,
  ocrBoldMain = false,
  figChars?: ReadonlySet<string>,
  mapFig?: (font: string, ch: string) => string,
): Run[] {
  const runs: Run[] = [];
  let prevEnd = -Infinity;
  let prevFig = false;
  // σελίδα από εικόνα: όταν τα `ocr-b` είναι η κύρια γραμμή και τα `ocr-h` έπεσαν σε `prose` (π.χ. επειδή
  // μοιράζονται το ίδιο πάχος με επικεφαλίδες «Game N»), μια πολύ έντονη κίνηση (`rho ≥ 1,8`) ή κομμάτι δίπλα σε
  // `ocr-b` σε γραμμή που περιέχει `ocr-b` μένει κύρια γραμμή (ποτέ αυτόνομη γραμμή `ocr-h` όπως επικεφαλίδα ή
  // κατάλογος κεφαλαίου, καμία επίδραση όταν `ocr-h` είναι `top`)
  const hasOcrBold = ocrBoldMain && segs.some((q) => q.font === 'ocr-b');
  const effRole = (idx: number): FontRole => {
    const q = segs[idx];
    const qr = role(q.font, q.text);
    if (qr === 'prose' && q.font === 'ocr-h' && hasOcrBold && (isOcrMove(q.text) || segs[idx - 1]?.font === 'ocr-b' || segs[idx + 1]?.font === 'ocr-b')) return 'main';
    return qr;
  };
  for (let i = 0; i < segs.length; i++) {
    const s = segs[i];
    // σύμβολο αξιολόγησης από εικόνα («11.cxd4±»): ανήκει στην κίνηση πριν από αυτό, κολλητά, με τον ρόλο της
    if (s.font === SYMBOL_FONT && runs.length && s.x - prevEnd < 0.8 * size) {
      runs[runs.length - 1].text = runs[runs.length - 1].text.replace(/\s+$/, '') + s.text;
      prevEnd = s.end;
      prevFig = false;
      continue;
    }
    let r = effRole(i);
    // σύμβολο κομματιού που βγήκε «σκουπίδι» σε άλλη γραμματοσειρά από το τετράγωνο («'ii'» + «e2»): ανήκει στην
    // κίνηση που ακολουθεί κολλητά
    const nextSeg = segs[i + 1];
    if (r !== 'piece' && nextSeg && GLYPH_SEG.test(s.text) && /[iIlLtJDrW�:*@%>]/.test(s.text) && /^x?[a-h]/.test(nextSeg.text) && nextSeg.x - s.end < 0.3 * size) {
      r = role(nextSeg.font, nextSeg.text);
    }
    // το γράμμα/σύμβολο κομματιού παίρνει τον ρόλο του επόμενου (ή του προηγούμενου) κομματιού της γραμμής
    if (r === 'piece') {
      const next = segs.slice(i + 1).find((q) => role(q.font, q.text) !== 'piece');
      const prev = [...segs.slice(0, i)].reverse().find((q) => role(q.font, q.text) !== 'piece');
      r = next ? role(next.font, next.text) : prev ? role(prev.font, prev.text) : 'prose';
    }
    // αριθμός κίνησης πριν από κίνηση της κύριας γραμμής, σε σελίδα από εικόνα («6» χωριστά από το «♘d4 d5», ή «3» +
    // «…» + «f5»): το πάχος ενός μόνου ψηφίου δεν μετριέται καλά, και χωρίς αυτό η κύρια γραμμή κοβόταν εκεί
    if (r === 'prose' && s.font.startsWith('ocr') && /^\d{1,3}\.?$/.test(s.text.trim())) {
      const afterIdx = segs.findIndex((q, k) => k > i && !/^[\s•·.…]+$/.test(q.text));
      const ar = afterIdx >= 0 ? effRole(afterIdx) : 'prose';
      if (ar === 'main' || ar === 'top') r = ar;
    }
    // «• • •» της κύριας γραμμής σε άλλη γραμματοσειρά (βιβλία από OCR: «8• • •c6»): μένει με την κίνηση
    if (r !== 'main' && r !== 'top' && /^[\s•·.…]+$/.test(s.text) && runs[runs.length - 1]?.main) r = runs[runs.length - 1].top ? 'top' : 'main';
    let rawText = s.text;
    // παλιά figurine γραμματοσειρά με Latin-1 / PUA σύμβολα («©», «®», «£», PUA): χαρτογράφηση σε `DIGITAL_FIG_BASE`
    // ανά `(font, char)` σε όλο το έγγραφο, χωρίς να αγγίζουμε κανονική πρόζα (π.χ. «© 2024»)
    if (mapFig && figChars?.size && s.font !== SYMBOL_FONT && !s.font.startsWith('ocr')) {
      rawText = rawText
        .replace(FONT_FIG_RE, (ch, offset: number) => {
          if (!isMappableFig(ch) || !figChars.has(`${s.font}\0${ch}`)) return ch;
          if (ch === '×' && isCaptureSign(segs, i, offset)) return ch;
          return mapFig(s.font, ch);
        })
        .replace(/([\uF100-\uF1FF])[ \t]+(?=[a-h]?[1-8]?[x×]?[a-h][1-8](?![a-z\d]))/g, '$1');
    }
    const gap = s.x - prevEnd;
    // σαχ/σύμβολο κολλητά μετά από κίνηση, σε άλλη γραμματοσειρά («¦e1» + «†»): μένει με την κίνηση
    const tail = runs.length && gap < 0.3 * size ? /^[†‡+#!?]+/.exec(rawText) : null;
    if (tail) runs[runs.length - 1].text += tail[0];
    const segText = tail ? rawText.slice(tail[0].length) : rawText;
    const trimmedStart = segText.trimStart();
    // σύμβολο figurine κολλητά στο τετράγωνο που ακολουθεί («8 ... © a5» → «8 ... \uF100a5», «2 © f3» → «2 \uF100f3»)
    const glueFig = prevFig && runs.length > 0 && gap < 0.8 * size && AFTER_FIG_SQ_RE.test(trimmedStart);
    const gluePromo =
      !glueFig &&
      runs.length > 0 &&
      gap < 0.5 * size &&
      /[a-h][18]=$/.test(runs[runs.length - 1].text.trimEnd()) &&
      /^[\uF100-\uF1FF]/.test(trimmedStart);
    if (glueFig) {
      while (runs.length > 1 && !runs[runs.length - 1].text.trim()) runs.pop();
      runs[runs.length - 1].text = runs[runs.length - 1].text.replace(/([\uF100-\uF1FF])[ \t]+$/, '$1');
    } else if (gluePromo) {
      runs[runs.length - 1].text = runs[runs.length - 1].text.replace(/[ \t]+$/, '');
    }
    const body = glueFig || gluePromo ? trimmedStart : segText;
    const space = !glueFig && !gluePromo && runs.length > 0 && gap > 0.18 * size && !/\s$/.test(runs[runs.length - 1].text) && !/^\s/.test(body);
    const main = r === 'main' || r === 'top';
    const top = r === 'top';
    const text = (space ? ' ' : '') + body;
    const last = runs[runs.length - 1];
    if (!text) {
      prevEnd = s.end;
      if (tail) prevFig = false;
      continue;
    }
    if (last && last.main === main && Boolean(last.top) === top) last.text += text;
    else runs.push(top ? { text, main, top } : { text, main });
    if (body.trim()) prevFig = /[\uF100-\uF1FF][ \t]*$/.test(body);
    prevEnd = s.end;
  }
  return runs;
}

/**
 * Οι ρόλοι των γραμματοσειρών από τη χρήση τους: η πιο συχνή είναι το κείμενο· όσες έχουν σχεδόν μόνο ένα
 * γράμμα ή σύμβολο ανά κομμάτι είναι τα κομμάτια (figurines)· όσες γράφουν κυρίως κινήσεις είναι η κύρια
 * γραμμή· όσες εμφανίζονται κυρίως σε γραμμές «Position after»/«Diagram» είναι λεζάντες.
 */
export function fontRoles(lines: Line[]): Record<string, FontRole> {
  const st = new Map<string, { chars: number; items: number; single: number; tokens: number; moves: number; caption: number; numbers: number }>();
  for (const l of lines) {
    const lineText = l.segs.map((s) => s.text).join('');
    const isCaption = /^\s*(position after|(analysis )?diagram|θέση μετά|stellung nach|диаграмма)/i.test(lineText);
    for (const s of l.segs) {
      let f = st.get(s.font);
      if (!f) st.set(s.font, (f = { chars: 0, items: 0, single: 0, tokens: 0, moves: 0, caption: 0, numbers: 0 }));
      f.chars += s.text.length;
      f.items++;
      if (s.text.trim().length <= 2 && !/^\d+\.?$/.test(s.text.trim())) f.single++;
      if (/^\s*\d+\s*$/.test(s.text)) f.numbers++;
      if (isCaption) f.caption++;
      for (const t of s.text.split(/\s+/).filter(Boolean)) {
        f.tokens++;
        if (MOVE_RE.test(t.replace(/[.,;:)\]]+$/, '')) || OCR_MOVE_RE.test(t.replace(/[.,;:)\]]+$/, '')) || /^\d{1,3}\.(\.\.)?$/.test(t)) f.moves++;
      }
    }
  }
  // (σε απόκομμα από εικόνα με περισσότερα έντονα από πρόζα, η πρόζα μένει η κανονική `ocr`, όχι η `ocr-b`/`ocr-h`)
  const prose = [...st.entries()].sort((a, b) => Number(/^ocr-[bh]/.test(a[0])) - Number(/^ocr-[bh]/.test(b[0])) || b[1].chars - a[1].chars)[0]?.[0];
  const roles: Record<string, FontRole> = {};
  for (const [font, f] of st) {
    if (font === prose) roles[font] = 'prose';
    else if (f.single / f.items >= 0.8) roles[font] = 'piece';
    else if (f.caption / f.items >= 0.6) roles[font] = 'caption';
    else if (f.numbers / f.items >= 0.8) roles[font] = 'other';
    else if (f.tokens && f.moves / f.tokens >= 0.35) roles[font] = 'main';
    else roles[font] = 'prose';
  }
  topLevelFont(lines, roles);
  return roles;
}

/**
 * Δύο επίπεδα κύριας γραμμής: η γραμμή του κεφαλαίου σε δική της γραμματοσειρά, σε γραμμές
 * μόνο με κινήσεις («1.e4 e5 2.♘f3 ♘c6 3.♗c4», «3…g6», «4.d4»), και οι κύριες γραμμές των ενοτήτων («E5) 5…♘a5!
 * 6.♗e2») μέσα στο κείμενο. Η πρώτη γίνεται 'top': οι κινήσεις της συνεχίζουν τη γραμμή του κεφαλαίου, όχι την
 * τελευταία ενότητα. Μόνο όταν οι δύο ξεχωρίζουν καθαρά (μόνη της στη γραμμή ≥ 60% / ≤ 35%).
 */
function topLevelFont(lines: Line[], roles: Record<string, FontRole>): void {
  const mains = Object.keys(roles).filter((f) => roles[f] === 'main');
  if (mains.length < 2) return;
  const st = new Map<string, { lines: number; alone: number }>();
  for (const l of lines) {
    const segs = l.segs.filter((s) => s.text.trim() && roles[s.font] !== 'piece');
    const fonts = new Set(segs.map((s) => s.font));
    for (const f of fonts) {
      if (roles[f] !== 'main') continue;
      // μόνο γραμμές με κίνηση αυτής της γραμματοσειράς (όχι τίτλοι κεφαλαίων και λεζάντες)
      const text = segs.filter((s) => s.font === f).map((s) => s.text).join(' ');
      if (!text.split(/\s+/).some((t) => MOVE_RE.test(t.replace(/[.,;:)\]!?]+$/, '')) || /^\d{1,3}\.(\.\.)?\S/.test(t))) continue;
      const a = st.get(f) ?? { lines: 0, alone: 0 };
      a.lines++;
      if (fonts.size === 1) a.alone++;
      st.set(f, a);
    }
  }
  const ratio = (f: string) => {
    const a = st.get(f);
    return a && a.lines ? a.alone / a.lines : 0;
  };
  const ranked = mains.filter((f) => (st.get(f)?.lines ?? 0) >= 10).sort((a, b) => ratio(b) - ratio(a));
  if (ranked.length < 2) return;
  const [top, next] = ranked;
  if (ratio(top) >= 0.6 && ratio(next) <= 0.35 && (st.get(top)?.alone ?? 0) >= 20) roles[top] = 'top';
}

/**
 * Γραμμές σε παραγράφους: νέα παράγραφος όταν το κενό από την προηγούμενη γραμμή είναι μεγάλο, όταν αλλάζει
 * η εσοχή, σε επικεφαλίδες και λεζάντες· έξω μένουν οι αριθμοί σελίδων και οι επαναλαμβανόμενες κεφαλίδες.
 */
export function toParagraphs(lines: Line[], roles: Record<string, FontRole>): Paragraph[] {
  if (!lines.length) return [];
  const all = lines;
  lines = lines.filter((l) => !l.diagram);
  if (!lines.length) return [];
  // βασικό μέγεθος γραμμάτων και αριστερό περιθώριο: τα πιο συχνά
  const mode = (xs: number[]) => {
    const c = new Map<number, number>();
    for (const x of xs) c.set(x, (c.get(x) ?? 0) + 1);
    return [...c.entries()].sort((a, b) => b[1] - a[1])[0][0];
  };
  const base = mode(lines.map((l) => Math.round(l.size)));
  const left = mode(lines.map((l) => Math.round(l.x)));
  // το δεξί περιθώριο: το πιο συχνό τέλος γραμμής (γραμμές πλήρους πλάτους)
  const endOf = (l: Line) => l.segs[l.segs.length - 1].end;
  const right = mode(lines.map((l) => Math.round(endOf(l))));
  const centered = (l: Line) => !l.diagram && l.x - left > 3 * base && Math.abs(l.x - left - (right - endOf(l))) < 1.5 * base;
  // κεφαλίδες/υποσέλιδα που επαναλαμβάνονται σε πολλές σελίδες
  const pages = new Set(lines.map((l) => l.page)).size;
  const textOf = (l: Line) => l.segs.map((s) => s.text).join('').trim();
  // μόνο η πάνω και η κάτω γραμμή κάθε σελίδας: αλλιώς γραμμές με μία κίνηση («5 ... d6» → «# ... d#»)
  // μοιάζουν μεταξύ τους και χάνονταν ως κεφαλίδες (βιβλία με μία κίνηση ανά γραμμή)
  const top = new Map<number, number>();
  const bottom = new Map<number, number>();
  for (const l of lines) {
    top.set(l.page, Math.max(top.get(l.page) ?? -Infinity, l.y));
    bottom.set(l.page, Math.min(bottom.get(l.page) ?? Infinity, l.y));
  }
  const edge = (l: Line) => l.y >= top.get(l.page)! - 1 || l.y <= bottom.get(l.page)! + 1;
  const spreadFolios=new Set<Line>();
  if(all.some(l=>l.segs.some(s=>s.text.includes('⟦')))){
    const candidates=lines.flatMap(l=>{
      if(l.y<top.get(l.page)!-3*base||l.segs.some(s=>s.text.includes('⟦')))return [];
      const t=textOf(l),m=/^(\d{1,4})(?=\D)|(?<=\D)(\d{1,4})$/.exec(t);
      if(!m||t.length>=80||!/\p{L}{3}/u.test(t)||/(?:^|\s)[KQRBN]?[a-h][1-8]/.test(l.segs.map(s=>s.text).join(' ')))return [];
      return [{line:l,offset:Number(m[1]??m[2])-2*l.page}];
    });
    const offsets=new Map<number,Set<number>>();
    for(const c of candidates){if(!offsets.has(c.offset))offsets.set(c.offset,new Set());offsets.get(c.offset)!.add(c.line.page);}
    for(const c of candidates)if(offsets.get(c.offset)!.size>=3)spreadFolios.add(c.line);
  }
  const repeated = new Map<string, number>();
  for (const l of lines) if (edge(l)) repeated.set(textOf(l).replace(/\d+/g, '#'), (repeated.get(textOf(l).replace(/\d+/g, '#')) ?? 0) + 1);
  // κεφαλίδα με τον αριθμό της σελίδας, και σε λίγες σελίδες («Solutions to Advanced Exercises 351», «348 Chapter
  // Title» στις ζυγές): ο αριθμός απέχει πάντα το ίδιο από τη σελίδα του PDF
  const folio = (l: Line) => {
    const t = textOf(l);
    const m = /^(\d{1,4})(?=\D)|(?<=\D)(\d{1,4})$/.exec(t);
    const key = t.replace(/\d+/g, '#');
    return m && t.length < 80 && /\p{L}{3}/u.test(key) ? `${key}|${Number(m[1] ?? m[2]) - l.page}` : null;
  };
  const folios = new Map<string, number>();
  for (const l of lines) {
    const k = edge(l) ? folio(l) : null;
    if (k) folios.set(k, (folios.get(k) ?? 0) + 1);
  }
  // κεφαλίδα με κείμενο που αλλάζει (όνομα παρτίδας ή κεφαλαίου: «GAME 2: A. KHALIFMAN – E. SVESHNIKOV 17»): ο αριθμός
  // της απέχει από τη σελίδα του PDF όσο σε όλο το βιβλίο (η ίδια απόσταση στο 30% των σελίδων τουλάχιστον)
  const folioOff = (l: Line): number | null => {
    const t = textOf(l);
    const m = /^(\d{1,4})(?=\D)|(?<=\D)(\d{1,4})$/.exec(t);
    return m && t.length < 80 && (t.match(/\p{L}{3,}/gu)?.length ?? 0) >= 2 ? Number(m[1] ?? m[2]) - l.page : null;
  };
  const offs = new Map<number, Set<number>>();
  for (const l of lines) {
    const o = edge(l) ? folioOff(l) : null;
    if (o === null) continue;
    if (!offs.has(o)) offs.set(o, new Set());
    offs.get(o)!.add(l.page);
  }
  let usualOff: number | null = null;
  for (const [o, ps] of offs) if (ps.size >= Math.max(4, pages * 0.3) && (usualOff === null || ps.size > offs.get(usualOff)!.size)) usualOff = o;
  // και η ίδια κεφαλίδα μισή (ο αναγνώστης εικόνας δεν βρήκε το υπόλοιπο: «GAME 1: A. CHERNIN»)
  const headerKeys = new Set<string>();
  for (const l of lines) {
    if (!edge(l)) continue;
    if ((folios.get(folio(l) ?? '') ?? 0) >= 3 || (usualOff !== null && folioOff(l) === usualOff)) headerKeys.add(textOf(l).replace(/\d+/g, '#'));
  }
  const halfHeader = (t: string) => {
    const key = t.replace(/\d+/g, '#');
    if (key.length < 10 || !/\p{L}{3}/u.test(key)) return false;
    for (const h of headerKeys) if (h.length > key.length && h.startsWith(key)) return true;
    return false;
  };
  // κεφαλίδα που αλλάζει ανά μέρος του βιβλίου, χωρίς αριθμό σελίδας (οι κινήσεις του μέρους, «1.e4 c5
  // 2.♘f3 e6» πάνω από την αριστερή στήλη και «3.d4 cd4 4.♘d4 …» πάνω από τη δεξιά): η ίδια πάνω γραμμή σε τρεις σελίδες
  // τουλάχιστον. Μόνο σε σελίδες από εικόνα (στα ψηφιακά αρκούν οι κανόνες πιο πάνω)· τα σύμβολα κομματιών όλα ίδια,
  // γιατί η ομάδα σχήματος του ίδιου κομματιού αλλάζει από σελίδα σε σελίδα.
  const scannedLine = (l: Line) => l.segs.every((s) => s.font.startsWith('ocr'));
  const topKey = (l: Line) => textOf(l).replace(/[-]/g, '').replace(/\s+/g, '');
  const topPages = new Map<string, Set<number>>();
  for (const l of lines) {
    if (l.y < top.get(l.page)! - 1 || !scannedLine(l)) continue;
    const k = topKey(l);
    // (και σύντομη κεφαλίδα μέρους όπως «1 e4 e5» στις μονές σελίδες: αρκεί που είναι η ίδια στην κορυφή τριών σελίδων)
    if (k.length < 5) continue;
    if (!topPages.has(k)) topPages.set(k, new Set());
    topPages.get(k)!.add(l.page);
  }
  // (μόνο στο ύψος όπου είναι η κεφαλίδα στις περισσότερες σελίδες: ο τίτλος στην αρχή μιας ενότητας, πιο χαμηλά,
  // επαναλαμβάνεται κι αυτός σε κάθε ενότητα του μέρους αλλά είναι κείμενο του βιβλίου)
  const scannedTops = [...top].filter(([p]) => lines.some((l) => l.page === p && scannedLine(l))).map(([, y]) => y).sort((a, b) => a - b);
  const usualTop = scannedTops.length ? scannedTops[scannedTops.length >> 1] : 0;
  // το συνηθισμένο μέγεθος κάθε σελίδας από εικόνα: ο αναγνώστης μετρά τα μεγέθη στην κλίμακα της εικόνας της σελίδας, που
  // αλλάζει από σελίδα σε σελίδα· με τη βάση όλου του βιβλίου, σε μια σελίδα 15% μεγαλύτερη κάθε γραμμή με έντονη λέξη
  // γινόταν επικεφαλίδα και οι λύσεις έσπαγαν σε κομμάτια
  const pageBase = new Map<number, number>();
  {
    const by = new Map<number, number[]>();
    for (const l of lines) if (scannedLine(l)) (by.get(l.page) ?? by.set(l.page, []).get(l.page)!).push(Math.round(l.size * 10) / 10);
    for (const [pg, xs] of by) if (xs.length >= 5) pageBase.set(pg, mode(xs));
  }
  const runningTop = (l: Line) => scannedLine(l) && l.y >= top.get(l.page)! - 1 && l.y >= usualTop - 1.5 * base && (topPages.get(topKey(l))?.size ?? 0) >= 3;
  // (σελίδες από εικόνα με έντονα: η κύρια γραμμή φαίνεται από το πάχος, όχι από το σχήμα της γραμμής)
  const ppBold =Object.keys(roles).some((f) => f.startsWith('ocr-') && (roles[f] === 'main' || roles[f] === 'top'));
  const role = (font: string, text: string): FontRole => (roles[font] === 'piece' && text.trim().length > 2 ? 'prose' : (roles[font] ?? 'prose'));
  // παλιές figurine γραμματοσειρές με Latin-1 / PUA σύμβολα: συλλέγουμε τα (font, char) που εμφανίζονται ως κομμάτια
  // (πριν από τετράγωνο ή σε προαγωγή) και τα χαρτογραφούμε σταθερά σε `DIGITAL_FIG_BASE` (U+F100–U+F1FF) σε όλο το έγγραφο
  const figChars = new Set<string>();
  const repeatedFigPositions=new Map<string,number>();
  for (const l of lines) {
    for (let i = 0; i < l.segs.length; i++) {
      const s = l.segs[i];
      if (s.font === SYMBOL_FONT || s.font.startsWith('ocr')) continue;
      const pieceFont = roles[s.font] === 'piece' || FIGURINE_FONT_RE.test(s.font);
      FONT_FIG_RE.lastIndex = 0;
      for (let m = FONT_FIG_RE.exec(s.text); m; m = FONT_FIG_RE.exec(s.text)) {
        const ch = m[0];
        if (!isMappableFig(ch)) continue;
        if(isFigPos(l.segs,i,l.size,ch,m.index)) {const key=s.font+'\0'+ch;repeatedFigPositions.set(key,(repeatedFigPositions.get(key)??0)+1);}
        if (pieceFont) {
          if (FIGURINE_FONT_RE.test(s.font) || isFigPos(l.segs, i, l.size, ch, m.index)) figChars.add(`${s.font}\0${ch}`);
        } else if (/\p{Co}/u.test(ch) && isFigPos(l.segs, i, l.size, ch, m.index)) {
          figChars.add(`${s.font}\0${ch}`);
        }
      }
    }
  }
  for(const [key,n]of repeatedFigPositions)if(n>=3&&!/[²³¹×÷]/.test(key.slice(-1)))figChars.add(key);
  const figs = new Map<string, string>();
  const mapFig = (font: string, ch: string): string => {
    const key = `${font}\0${ch}`;
    let c = figs.get(key);
    if (!c) {
      if (figs.size >= 256) return ch;
      c = String.fromCharCode(DIGITAL_FIG_BASE + figs.size);
      figs.set(key, c);
    }
    return c;
  };
  // σελίδες από εικόνα, βιβλία με μία κίνηση ανά γραμμή: ο αριθμός, η κίνηση του
  // Λευκού και η κίνηση του Μαύρου είναι πάντα στο ίδιο x. Από εκεί σώζονται: γραμμή-κίνηση που δεν βγήκε έντονη (το
  // πάχος δύο λεπτών γραμμάτων, «♖e1», δεν μετριέται πάντα) και κίνηση του Μαύρου που έμεινε μόνη της («c5» από το
  // «1 … c5»: ο εντοπισμός γραμμών δεν είδε ούτε τον αριθμό ούτε τις κουκκίδες).
  const isMain = (s: Seg) => role(s.font, s.text) === 'main' || role(s.font, s.text) === 'top';
  const rowText = (l: Line) => l.segs.map((s) => s.text.trim()).join(' ');
  const pageLeft = new Map<number, number>();
  let moveIndent: number | null = null;
  let whiteX: number | null = null;
  let blackX: number | null = null;
  if (ppBold) {
    const xs = new Map<number, number[]>();
    for (const l of lines) {
      if (!xs.has(l.page)) xs.set(l.page, []);
      xs.get(l.page)!.push(Math.round(l.x));
    }
    for (const [p, v] of xs) pageLeft.set(p, mode(v));
    const usualOf = (v: number[]): number | null => {
      if (v.length < 20) return null;
      const m = mode(v.map((x) => Math.round(x / 4)));
      return v.filter((x) => Math.abs(Math.round(x / 4) - m) <= 1).length >= v.length * 0.6 ? m * 4 : null;
    };
    const starts: number[] = [];
    const white: number[] = [];
    const black: number[] = [];
    for (const l of lines) {
      if (!l.segs.some(isMain) || !PP_MOVE_ROW_RE.test(rowText(l))) continue;
      const off = pageLeft.get(l.page)!;
      starts.push(l.x - off);
      // (οι θέσεις των κινήσεων από τον αριθμό της γραμμής τους: η σελίδα μπορεί να είναι σκαναρισμένη λοξά)
      // (από το τέλος του αριθμού: ο αριθμός αρχίζει πάντα στο ίδιο x και η κίνηση ακολουθεί, άρα με δύο ψηφία πάει
      // δεξιότερα· και από τα κομμάτια, όχι τη γραμμή: στη δεξιά στήλη μόνο το x της γραμμής είναι μετατοπισμένο)
      if (l.segs.length === 3 && /^[.…\s]+$/.test(l.segs[1].text)) black.push(l.segs[2].x - l.segs[0].end);
      else if (l.segs.length === 2) white.push(l.segs[1].x - l.segs[0].end);
    }
    moveIndent = usualOf(starts);
    if (moveIndent !== null && moveIndent < 2 * base) moveIndent = null;
    whiteX = usualOf(white);
    blackX = usualOf(black);
  }
  /** ο αριθμός της τελευταίας γραμμής-κίνησης της παρτίδας: σελίδα και x */
  let lastNum: { page: number; x: number; end: number; num: string; white: boolean } | null = null;
  // σελίδα από εικόνα: τίτλος με κεφαλαία σε έντονα ή βαριά γράμματα στο μέγεθος του κειμένου («QUICK REPERTOIRE»,
  // «COMPLETE GAMES»: το μέγεθος δεν τον ξεχωρίζει)
  const capsLine = (l: Line) => ppBold && !l.diagram && l.segs.every((s) => /^ocr-[bh]$/.test(s.font)) && /^[\p{Lu}\d\s.,:'’&–-]{4,40}$/u.test(textOf(l)) && /\p{Lu}{4}/u.test(textOf(l));
  // τίτλος ενότητας στην κορυφή σελίδας από εικόνα («1.e4 c5 2.♘f3 e6 3.d4 cd4» / «4.♘d4 ♘c6 5.♘b5 d6
  // 6.♗f4 e5» / «QUICK REPERTOIRE», πάνω δεξιά): οι κινήσεις του μέρους και από κάτω ο τίτλος με κεφαλαία. Η διάταξη σε
  // στήλες τον βάζει στην αρχή της δεξιάς στήλης, δηλαδή μετά από όλο το κείμενο της αριστερής. Πάει στην αρχή της
  // σελίδας, ο τίτλος πρώτος (από αυτόν ξεκινά η νέα ενότητα) και μετά οι κινήσεις της.
  let seq = all;
  if (ppBold) {
    for (let k = 0; k < seq.length; k++) {
      const h = seq[k];
      if (!capsLine(h) || h.y < top.get(h.page)! - 9 * base) continue;
      // οι έντονες γραμμές με κινήσεις ακριβώς από πάνω του (ως 6: «Part 11 1.e4 c5 2.♘f3 e6 rare lines» / «3.b4» /
      // «3.b3» / «3.c4» / «3.♘c3»· ένα διάγραμμα ανάμεσα δεν μετρά)
      const block: number[] = [];
      let below = h;
      for (let j = k - 1; j >= 0 && block.length < 6; j--) {
        const l = seq[j];
        if (l.page !== h.page) break;
        if (l.diagram) continue;
        if (!l.segs.every(isMain) || !/\d\.\s?\S/.test(textOf(l)) || l.y <= below.y || l.y - below.y > 2.6 * base) break;
        block.unshift(j);
        below = l;
      }
      if (!block.length) continue;
      // (όχι το τέλος μιας παρτίδας με την παραπομπή από κάτω: «… 66.a7 ♖g1 0-1» / «ENDING 22», και σε απόκομμα λίγων
      // γραμμών, όπου όλα είναι «στην κορυφή»· οι κινήσεις μιας κεφαλίδας ενότητας δεν έχουν αποτέλεσμα)
      if (block.some((j) => /(?:^|\s)(?:1[-–]0|0[-–]1|½[-–]½|1\/2[-–]1\/2)(?=\s|$)/.test(rowText(seq[j])))) continue;
      const first = seq.findIndex((l) => l.page === h.page);
      const rest = seq.filter((_, j) => j !== k && !block.includes(j));
      rest.splice(first, 0, h, ...block.map((j) => seq[j]));
      seq = rest;
    }
  }
  const out: Paragraph[] = [];
  let cur: Paragraph | null = null;
  let prev: Line | null = null;
  // η εσοχή της τελευταίας γραμμής της παραγράφου (η πρώτη έχει συχνά δική της εσοχή)
  let lastIndent = 0;
  for (const l of seq) {
    if (l.diagram) {
      cur = { page: l.page, indent: 0, heading: false, caption: false, runs: [], text: '', diagram: l.diagram };
      out.push(cur);
      prev = l;
      continue;
    }
    if (ppBold) {
      fixDotRow(l.segs);
      // κίνηση του Μαύρου χωρίς τον αριθμό της, αμέσως μετά από γραμμή με κίνηση του Λευκού μόνο: παίρνει τον αριθμό
      // εκείνης. Μόνη της στη θέση των κινήσεων του Μαύρου («c5» → «1 … c5»), ή με τις κουκκίδες της («… exd5»).
      const before = lastNum && lastNum.page === l.page && lastNum.white ? lastNum : null;
      if (before && l.segs.length === 1 && blackX !== null && isMain(l.segs[0]) && PP_MOVE_RE.test(l.segs[0].text.trim())) {
        const off = l.x - before.end;
        if (Math.abs(off - blackX) <= 4 && (whiteX === null || Math.abs(off - whiteX) > 6)) l.segs[0].text = `${before.num} … ${l.segs[0].text.trim()}`;
      } else if (before && l.segs.length === 2 && l.segs[0].text.trim() === '…' && PP_MOVE_RE.test(l.segs[1].text.trim())) {
        l.segs[0].text = `${before.num} …`;
      }
    }
    const t = textOf(l);
    if (!t) continue;
    if(spreadFolios.has(l))continue;
    // αριθμός σελίδας ή κεφαλίδα που επαναλαμβάνεται
    if (/^\d{1,4}$/.test(t) || (pages > 8 && edge(l) && (repeated.get(t.replace(/\d+/g, '#')) ?? 0) > pages * 0.3 && t.length < 80)) continue;
    if (edge(l) && (folios.get(folio(l) ?? '') ?? 0) >= 3) continue;
    if (usualOff !== null && edge(l) && folioOff(l) === usualOff) continue;
    if (edge(l) && l.y >= top.get(l.page)! - 1 && halfHeader(t)) continue;
    if (runningTop(l)) continue;
    // (στο OCR το μέγεθος βγαίνει από τα πλαίσια των λέξεων, άρα θέλει περισσότερη διαφορά· γραμμή χωρίς γράμματα
    // λατινικού/ελληνικού/κυριλλικού αλφαβήτου ή γραμμή κινήσεων στη μέση παρτίδας δεν γίνεται επικεφαλίδα από ύψος γλύφων)
    const scan = scannedLine(l);
    const rt = scan ? rowText(l) : t;
    const hasLetter = !scan || /[\p{Script=Latin}\p{Script=Greek}\p{Script=Cyrillic}]/u.test(rt);
    const midMove =
      scan &&
      /^(?:(?:[2-9]|\d{2,3})(?:\s?\.(?:\s?\.\.)?|\s+)|1\s?(?:\.\.\.|…))\s?[KQRBNa-h-O0]/.test(rt) &&
      /(?:[a-h][1-8]|[0O][-–][0O])/.test(rt) &&
      !/\b(?!O-O)[A-Za-z]{4,}\b/.test(rt)
        ? (rt.match(/(?:^|\s)\d{1,3}(?:\s?\.(?:\s?\.\.)?\s?|\s+)[KQRBNa-h-O0]/g)?.length ?? 0) >= 2
          ? 'multi'
          : 'single'
        : false;
    const headScale = l.segs.every((s) => s.font === 'ocr') || midMove === 'single' ? 1.35 : 1.12;
    const proseContinuation=l.systemOcr&&scan&&rt.trim().split(/\s+/).length>=10&&l.size<=(pageBase.get(l.page)??base)*1.6&&!capsLine(l)&&!/^(?:chapter|unit|part|section)\b/i.test(rt.trim());
    const heading = !l.moveTable && !proseContinuation && (/^partie(?:\s+\((?:schluß|schluss|fragment|fortsetzung)\))?\s+(?:Nr\.?\s*)?\d{1,3}\.?$/i.test(t.trim()) || hasLetter && midMove !== 'multi' && (capsLine(l) || l.size > (scan ? Math.max(base, pageBase.get(l.page) ?? base) : base) * headScale));
    // γραμμή μόνο με σύμβολα-εικόνες («⩲» που έπεσε στην επόμενη γραμμή μετά το «15.♕xa7»): συνέχεια της παραγράφου
    const symbolsOnly = l.segs.every((s) => s.font === SYMBOL_FONT || !s.text.trim()) && cur !== null && !cur.diagram && !cur.heading;
    const caption = !symbolsOnly && (l.segs.every((s) => role(s.font, s.text) === 'caption' || roles[s.font] === 'piece') || /^(position after|(analysis )?diagram)\b/i.test(t));
    const indent = Math.round(l.x) - left;
    const gap = prev && prev.page === l.page ? prev.y - l.y : Infinity;
    // στην αλλαγή σελίδας η παράγραφος συνεχίζει όταν η προηγούμενη δεν τελείωσε (χωρίς τελεία) με το ίδιο στυλ και την ίδια εσοχή
    const runsHere = joinSegs(l.segs, l.size, role, roles['ocr-b'] === 'main', figChars, mapFig);
    const moveLine = (x: Line | null) => !ppBold && x !== null && !x.diagram && x.segs.every((s) => s.font === 'ocr') && OCR_MOVE_LINE_RE.test(textOf(x));
    // σελίδα από εικόνα: κεφαλίδα παρτίδας («Game 1», «GAME 12 – ...») μένει δική της παράγραφος ώστε οι επόμενες
    // γραμμές (παίκτες, τόπος-χρονιά, κινήσεις) να ξεχωρίζουν και να διαβάζονται από το `gameHeadOf`
    const gameLine = (x: Line | null) =>
      x !== null && !x.diagram && scannedLine(x) && /^game\s*\d{1,3}(?:$|\s*[:–—■-]\s*\S|\s+\p{Lu}\p{Ll}?\.\p{Lu})/iu.test(rowText(x));
    if (moveLine(l)||l.moveTable) for (const r of runsHere){r.main = true;if(l.sourceBare)r.bare=true;}
    // σελίδα από εικόνα: γραμμή μόνο με αριθμό και μία-δύο κινήσεις όπου ένα κομμάτι της βγήκε έντονο είναι όλη κύρια
    // γραμμή (το πάχος μιας μόνης λέξης δύο γραμμάτων, «c6», δεν μετριέται πάντα: «3 … c6» έχανε την κίνηση)
    // (ή καμία έντονη, αλλά με την εσοχή των κινήσεων της παρτίδας)
    const moveRow = ppBold && PP_MOVE_ROW_RE.test(rowText(l));
    const atMoveIndent = moveIndent !== null && (Math.abs(l.x - (pageLeft.get(l.page) ?? left) - moveIndent) <= 5 || (lastNum !== null && lastNum.page === l.page && Math.abs(l.x - lastNum.x) <= 3));
    if (moveRow && (runsHere.some((r) => r.main) || atMoveIndent)) lastNum = { page: l.page, x: l.x, end: l.x + (l.segs[0].end - l.segs[0].x), num: l.segs[0].text.trim(), white: l.segs.length === 2 && /^[0-9]{1,3}$/.test(l.segs[0].text.trim()) };
    if (moveRow && (runsHere.some((r) => r.main) || atMoveIndent) && runsHere.some((r) => !r.main)) {
      const top = runsHere.some((r) => r.top);
      for (const r of runsHere) {
        r.main = true;
        if (top) r.top = true;
      }
    }
    const carry =
      prev !== null &&
      prev.page !== l.page &&
      cur !== null &&
      !cur.heading &&
      !cur.caption &&
      (Math.abs(Math.round(l.x) - left - cur.indent) <= 4 || Math.abs(Math.round(l.x) - left - lastIndent) <= 4) &&
      !/[.:!?\]]\s*$/.test(cur.runs.map((r) => r.text).join('')) &&
      (cur.runs[cur.runs.length - 1]?.main ?? false) === (runsHere.find((r) => r.text.trim())?.main ?? false) &&
      !/^[A-Za-z]{1,2}\d{0,2}(?:\.\d{1,2}){0,3}\)/.test(t);
    const newPara =
      !symbolsOnly &&
      (!cur ||
      Boolean(l.moveTable) || Boolean(prev?.moveTable) ||
      Boolean(cur.diagram) ||
      centered(l) ||
      (prev !== null && centered(prev)) ||
      moveLine(l) ||
      moveLine(prev) ||
      gameLine(l) ||
      gameLine(prev) ||
      // σελίδα από εικόνα: ενότητα με ετικέτα και τελεία («A. 8.a3», «B1. 11.f4»), και οι γραμμές του
      // καταλόγου των ενοτήτων πριν από αυτήν («A. 8.a3 – page 79»)
      (ppBold && /^[A-Z]\d{0,2}[a-z]?\.\s*\d{1,3}\.\S/.test(t)) ||
      // αρχή λύσης ή παρτίδας: «859. Laurent Fressinet – Vladimir Kramnik, Paris 2016»
      /^\d{1,4}[.)]\s+\p{Lu}[^\d]{0,60}?\s[–—-]\s\p{Lu}/u.test(t) ||
      heading ||
      caption ||
      cur.heading ||
      cur.caption ||
      (gap > 1.55 * Math.max(base, prev?.size ?? base) && !carry) ||
      (prev !== null && prev.page !== l.page && /^[A-Za-z]{1,2}\d{0,2}(?:\.\d{1,2}){0,3}\)\s/.test(t)) ||
      (Math.abs(indent - cur.indent) > 4 && /^[A-Za-z]{1,2}\d{0,2}(?:\.\d{1,2}){0,3}\)/.test(t)));
    const runs = runsHere;
    if (newPara) {
      cur = { page: l.page, indent, heading, caption, runs: [], text: '', ...(centered(l) ? { centered: true } : {}) };
      out.push(cur);
    } else if (cur && cur.runs.length) {
      // συνέχεια της παραγράφου στην επόμενη γραμμή: κενό, ή ένωση λέξης που κόπηκε με παύλα
      const last = cur.runs[cur.runs.length - 1];
      const next = runs.find((r) => r.text.trim())?.text.trimStart() ?? '';
      if (/\S-$/.test(last.text) && (/(?:^|[^\p{L}])\p{L}-$|\d-$/u.test(last.text) || /^\p{Lu}/u.test(next) || (/(?:^|[\s.…])[0O]-(?:[0O]-)?$/.test(last.text) && /^[0O]/.test(next)))) {
        // η παύλα μένει, χωρίς κενό: «d-» «pawn», «f1-» «bishop», «e7-» «e5», «Vasiukov-» «Gheorghiu», το ροκέ «10.0-» «0»
      } else if (/[a-zα-ω]-$/i.test(last.text) && /^[a-zα-ω]/.test(next)) last.text = last.text.slice(0, -1);
      else if (/[\uF100-\uF1FF]$/.test(last.text) && AFTER_FIG_SQ_RE.test(next)) {
        // σύμβολο κομματιού στο τέλος γραμμής πριν από τετράγωνο στην επόμενη: χωρίς κενό
      } else if (!/\s$/.test(last.text)) last.text += ' ';
      (cur.lineStarts ??= []).push(cur.runs.reduce((n, r) => n + r.text.length, 0));
    }
    for (const r of runs) {
      const last = cur!.runs[cur!.runs.length - 1];
      if (last && last.main === r.main && Boolean(last.top) === Boolean(r.top)) last.text += r.text;
      else cur!.runs.push({ ...r });
    }
    lastIndent = indent;
    prev = l;
  }
  const ocrPages = new Set(all.filter((l) => l.segs.some((s) => s.font.startsWith('ocr'))).map((l) => l.page));
  for (const p of out) {
    p.text = p.runs.map((r) => r.text).join('');
    if (ocrPages.has(p.page)) p.ocr = true;
  }
  return out;
}

/** Isolated numbered OCR move rows can lose bold styling. Promote only a
 * consecutive legal opening of at least four printed plies from move one. */
export function recoverOcrMoveRows(paragraphs: Paragraph[]): Paragraph[] {
  const candidates = paragraphs.flatMap((p,i) => {
    if (!p.ocr || p.diagram) return [];
    const reversed=/^([KQRBN]?[a-h]?[1-8]?x?[a-h][1-8][+#]?[!?]*|O-O(?:-O)?)\s+(\d{1,3})\s*(?:[.…*]\s*){2,}$/.exec(p.text.trim());
    const source=reversed?`${reversed[2]}...${reversed[1]}`:p.text;
    const ts = tokenize([{text:source,main:true,ocr:true}]);
    const ms = ts.filter((t) => t.k === 'move');
    if (ms.length !== 1 || ms[0].num === null) return [];
    const prose = ts.filter(t=>t.k==='text').map(t=>t.raw).join('').replace(/diagramm?/ig,'');
    if (/[\p{L}\p{N}]/u.test(prose)) return [];
    return [{i,ply:(ms[0].num-1)*2+(ms[0].black?1:0),san:ms[0].san,reordered:reversed?source:null}];
  });
  const promoted = new Set<number>();
  const inside = new Set<number>();
  for (let k=0;k<candidates.length;k++) {
    if(candidates[k].ply!==0)continue;
    const pos=Position.fromFen(START_FEN);const chain:number[]=[];
    for(let j=k;j<candidates.length;j++) {
      const c=candidates[j];if(c.ply!==chain.length)break;
      const move=pos.parseSan(c.san);if(!move||!pos.legalMoves().includes(move))break;
      pos.makeMove(move);chain.push(c.i);
    }
    if(chain.length>=4){for(const i of chain)promoted.add(i);for(let i=chain[0];i<=chain[chain.length-1];i++)inside.add(i);}
  }
  return paragraphs.map((p,i)=>{
    if(promoted.has(i)){
      const reordered=candidates.find(c=>c.i===i)?.reordered;
      return reordered?{...p,heading:false,text:reordered,runs:[{text:reordered,main:true}],lineStarts:undefined}:{...p,heading:false,runs:p.runs.map(r=>({...r,main:true}))};
    }
    if(inside.has(i)&&p.ocr&&p.heading&&p.text.trim().split(/\s+/).length<=6&&/^(?:schwarz|weiß|wenn|dann|einfach|black|white|if|then)\b/i.test(p.text.trim())&&!turnOf(p.text))return {...p,heading:false};
    return p;
  });
}

/** Normalize a consistently German PDF before generic OCR/glyph inference.
 * Conversion keeps character positions and run styling intact. */
export function normalizePdfNotation(paragraphs: Paragraph[]): Paragraph[] {
  if (!hasGermanPieceNotation(paragraphs.map((p) => p.text).join('\n'))) return paragraphs;
  return paragraphs.map((p) => {
    if (!p.runs.length) return p;
    const source = p.runs.map((r) => r.text).join('');
    const text = germanPieceLetters(source);
    let at = 0;
    const runs = p.runs.map((r) => {
      const part = text.slice(at, at + r.text.length);
      at += r.text.length;
      return { ...r, text: part };
    });
    return { ...p, text, runs };
  });
}

export function recoverMoveTableRows(lines:Line[]):void{
  for(const l of lines){
    if(l.diagram||!l.segs.every(s=>s.font.startsWith('ocr')))continue;
    let text=l.segs.map(s=>s.text).join(' ').trim();
    if(!/^\d{1,3}\s*\.?\s*(?:Castles|Kt|[KQRBPO])/.test(text))continue;
    text=splitDescriptivePair(normalizeDescriptiveOcr(text));
    const matches=[...text.matchAll(new RegExp(DESC_SRC,'g'))];
    if(matches.length<2||text.replace(new RegExp(DESC_SRC,'g'),'').replace(/\([a-z]\)|[\d.#!?+,;\s-]/g,'').trim())continue;
    text=text.replace(/^(\d{1,3})\s*\.?\s*/,'$1. ');
    l.segs=[{text,x:l.segs[0].x,end:l.segs.at(-1)!.end,font:'ocr-b'}];
    l.moveTable=true;
  }
  const rows=lines.filter(l=>!l.diagram&&l.segs.every(s=>s.font.startsWith('ocr'))&&/^\d{1,3}\s+/.test(l.segs.map(s=>s.text).join(' '))&&l.segs.length<=4);
  const groups:Line[][]=[];
  for(const row of rows){const g=groups.find(g=>g[0].page===row.page&&Math.abs(g[0].segs[0].x-row.segs[0].x)<row.size*1.5);if(g)g.push(row);else groups.push([row]);}
  for(const group of groups){
    const algebraic=(s:string)=>isOcrMove(s.replace(/×/g,'x'))||/^(?:ab|ba|bc|cb|cd|dc|de|ed|ef|fe|fg|gf|gh|hg)$/.test(s.trim());
    const pairs=group.filter(l=>l.segs.length===3&&l.segs.slice(1).every(s=>algebraic(s.text)));
    if(pairs.length<3)continue;
    const xs=pairs.map(l=>l.segs[1].x).sort((a,b)=>a-b),zs=pairs.map(l=>l.segs.at(-1)!.x).sort((a,b)=>a-b);
    const white=xs[xs.length>>1],black=zs[zs.length>>1];if(black-white<group[0].size*3)continue;
    for(const l of group){
      const moves=l.segs.slice(1).filter(s=>!/^\.{2,3}$/.test(s.text.trim()));
      if(!moves.length||moves.length>2||!moves.every(s=>algebraic(s.text)))continue;
      const n=l.segs[0];if(!/^\d{1,3}$/.test(n.text.trim()))continue;
      l.sourceBare=true;
      n.text=n.text.trim()+(l.segs.some(s=>/^\.{2,3}$/.test(s.text.trim()))||moves[0].x>(white+black)/2?'...':'.');
      for(const s of moves)if(/^(?:ab|ba|bc|cb|cd|dc|de|ed|ef|fe|fg|gf|gh|hg)$/.test(s.text.trim()))s.text=s.text.trim()[0]+'x'+s.text.trim()[1];
      l.segs=[n,...moves];
      for(const s of l.segs)s.font='ocr-b';
      l.moveTable=true;
    }
  }
}

/** Numbered exercise questions can precede a board across a page break. */
export function linkQuestionPrompts(paragraphs:Paragraph[]):Paragraph[]{
  for(let i=0;i<paragraphs.length;i++){
    const p=paragraphs[i];if(p.diagram)continue;
    const m=/^(\d{1,4})[.)]\s+((?:White|Black)\b.*(?:move|play).*)$/i.exec(p.text.trim());if(!m)continue;
    const next=paragraphs.slice(i+1,i+4).find(q=>q.diagram);
    if(!next?.diagram||next.diagram.label||next.page>p.page+1)continue;
    Object.assign(next.diagram,{label:m[1],labelExplicit:true,caption:m[2],turn:turnOf(m[2])});
    p.text='';p.runs=[];
  }
  return paragraphs;
}

/** A printed move number can be separated from its move by a page or column
 * break. Transfer only an explicitly introduced pending number, never a folio. */
export function bridgeOcrMoveNumbers(paragraphs:Paragraph[]):void{
  for(let i=1;i<paragraphs.length;i++){
    const prev=paragraphs[i-1],next=paragraphs[i];
    if(!prev.ocr||!next.ocr||prev.diagram||next.diagram||next.heading||next.page-prev.page>1||!next.runs.length)continue;
    let number=/\b(?:clearly|error|move|played|plays)\s+(\d{1,3})\s*$/i.exec(prev.text)?.[1];
    if(!number){
      const end=prev.text.trimEnd();
      for(let digits=1;digits<=3;digits++){
        const n=end.slice(-digits);if(!/^\d+$/.test(n))continue;
        const prefix=end.slice(0,-digits);
        if(!/(?:⟦[^⟧]+⟧|[KQRBN♔-♟\uE000-\uF8FF][a-h1-8]?[x×]?[a-h][1-8])[+#!?]*\s*$/.test(prefix))continue;
        const last=tokenize([{text:prefix,main:true}],true).filter(t=>t.k==='move').at(-1);
        if(last?.num!==null&&last?.num!==undefined&&last.black&&Number(n)===last.num+1){number=n;break;}
      }
    }
    if(!number||!/^\s*(?:(?:\.\s*){2,3}|…|⟦|[KQRBN♔-♟\uE000-\uF8FF][a-h1-8x×])/.test(next.text))continue;
    const cut=prev.text.lastIndexOf(number);let length=cut;
    prev.runs=prev.runs.flatMap(r=>{const n=Math.min(length,r.text.length);length-=n;return n?[{...r,text:r.text.slice(0,n)}]:[];});
    prev.text=prev.text.slice(0,cut);
    next.runs[0]={...next.runs[0],text:number+' '+next.runs[0].text.trimStart(),bare:true};
    next.text=next.runs.map(r=>r.text).join('');
  }
}

/** Ολόκληρο το βιβλίο σε παραγράφους. */
export async function readPdfBook(file: string, opts: ReadOptions = {}): Promise<PdfBook> {
  return pdfBookFromLines(await readPdfLines(file,opts));
}

/** Deterministic layout/notation stage, also reusable for extraction regressions. */
export function pdfBookFromLines(reading:Awaited<ReturnType<typeof readPdfLines>>):PdfBook {
  const { title, author, pages, ocrPages, boards } = reading;
  const warnings=[...(reading.warnings??[])];
  const lines=reconstructDescriptiveTables(reading.lines,(page,raw,corrected)=>warnings.push({page,text:`Ανάκτηση αριθμού κίνησης ${raw} → ${corrected} / Move number recovered from table order.`}));
  recoverMoveTableRows(lines);
  const fonts = fontRoles(lines);
  const paragraphs=linkQuestionPrompts(recoverOcrMoveRows(normalizePdfNotation(toParagraphs(lines, fonts))));
  if(paragraphs.some(p=>p.text.includes('⟦')))bridgeOcrMoveNumbers(paragraphs);
  if(paragraphs.some(p=>p.text.includes('⟦'))){
    const firstDiagram=paragraphs.findIndex(p=>p.diagram);
    const prefix=paragraphs.slice(0,firstDiagram<0?paragraphs.length:firstDiagram);
    const numbered=prefix.flatMap(p=>tokenize(p.runs,true).flatMap(t=>t.k==='move'&&t.num!==null?[{page:p.page,move:t}]:[]));
    if(numbered.length&&numbered[0].move.num!>1)warnings.push({page:numbered[0].page,text:'Απόσπασμα πριν από το πρώτο διάγραμμα / Opening fragment has no starting position in this page range; review the preceding pages.'});
  }
  // In older books move tables use the same weight as the prose. Geometry and
  // complete descriptive tokens, rather than a font-wide bold guess, identify them.
  for(const p of paragraphs){
    if(!p.ocr||p.diagram)continue;
    const text=squeezeDescriptive(p.text.replace(/[—–−]/g,'-').replace(/×/g,'x'));
    const moves=[...text.matchAll(new RegExp(DESC_SRC,'g'))];
    if(moves.length<2||!/(?:^|\s)\d{1,3}\.\s*/.test(text))continue;
    const rest=text.replace(new RegExp(DESC_SRC,'g'),'').replace(/\([a-z]\)|[\d.#!?+,;\s—–−-]/g,' ').trim().split(/\s+/).filter(Boolean);
    const headers=/^White\s+Black/i.test(text)&&moves.length>=4;
    if(rest.length>(headers?8:Math.min(10,moves.length/2)))continue;
    p.text=text;p.heading=false;p.caption=false;p.runs=[{text,main:true}];
  }
  for(const p of paragraphs){
    if(!p.ocr||p.diagram||!p.text.includes('⟦'))continue;
    const ts=tokenize([{text:p.text,main:true}],true),moves=ts.filter(t=>t.k==='move');
    const prose=ts.filter(t=>t.k==='text').map(t=>t.raw).join('').replace(/[\s\d.,;:!?+−–—…-]/g,'');
    if(moves.length>=4&&moves.filter(t=>t.num!==null).length>=2&&!prose){p.heading=false;p.caption=false;p.runs=[{text:p.text,main:true,bare:true}];}
    else {
      const lead=/^\s*\d{1,3}\s+(?:⟦[^⟧]+⟧[!?]*)/.exec(p.text);
      if(lead){p.heading=false;p.caption=false;p.runs=[{text:lead[0],main:true,bare:true},{text:p.text.slice(lead[0].length),main:false,bare:true}];}
    }
  }
  // Numbered illustrations referenced by the surrounding explanation are not
  // exercise IDs. Keep their display number without splitting the discussion.
  if(paragraphs.some(p=>p.text.includes('⟦'))){
    const labels=new Set(paragraphs.flatMap(p=>p.diagram?.label?[p.diagram.label]:[])),refs=new Set<string>();
    for(const p of paragraphs)for(const m of p.text.matchAll(/\bdiagram\s*(\d{1,4})|\((\d{1,4})\)/gi)){const n=m[1]??m[2];if(labels.has(n))refs.add(n);}
    for(const p of paragraphs)if(p.diagram?.label&&refs.has(p.diagram.label)){p.diagram.displayLabel=p.diagram.label;p.diagram.inlineIllustration=paragraphs.some(q=>q.text.includes('('+p.diagram!.label+')'));p.diagram.illustration=true;p.diagram.label=null;p.diagram.labelExplicit=false;}
    const used=new Set(paragraphs.flatMap(p=>p.diagram?.displayLabel?[p.diagram.displayLabel]:[]));
    for(let i=0;i<paragraphs.length;i++){
      const d=paragraphs[i].diagram;if(!d||d.label||d.displayLabel)continue;
      const nearby=paragraphs.slice(i+1,i+4).filter(p=>p.page===paragraphs[i].page&&!p.diagram).map(p=>p.text).join(' ');
      const m=/\bposition\s*\(\s*(\d{1,4})\s*\)/i.exec(nearby);
      if(m&&!used.has(m[1])){d.displayLabel=m[1];d.illustration=true;d.inlineIllustration=false;used.add(m[1]);}
    }
    for(let i=0;i<paragraphs.length;i++){
      const range=/\bdiagrams?\s+(\d{1,4})\s*[-–—]\s*(\d{1,4})/i.exec(paragraphs[i].text);if(!range)continue;
      const first=+range[1],count=+range[2]-first+1;if(count<4||count>20)continue;
      const grid=paragraphs.slice(i+1).filter(p=>p.diagram&&p.page<=paragraphs[i].page+1).slice(0,count);
      if(grid.length!==count||new Set(grid.map(p=>p.page)).size!==1||grid.some(p=>!p.diagram!.label))continue;
      const xs=grid.map(p=>p.diagram!.x??0),lo=Math.min(...xs),hi=Math.max(...xs);if(hi-lo<30)continue;
      const col=(p:Paragraph)=>Math.round(((p.diagram!.x??0)-lo)/(hi-lo));
      grid.sort((a,b)=>col(a)-col(b)||(b.diagram!.y??0)-(a.diagram!.y??0));
      const matches=grid.filter((p,j)=>Number(p.diagram!.label)===first+j).length;
      if(matches<count-1)continue;
      grid.forEach((p,j)=>{if(Number(p.diagram!.label)!==first+j){const old=p.diagram!.label;p.diagram!.label=String(first+j);warnings.push({page:p.page,text:`Ανάκτηση αριθμού διαγράμματος ${old} → ${first+j} / Diagram number recovered from printed range and grid.`});}});
    }
  }
  const ordinals=['first','second','third','fourth','fifth','sixth','seventh','eighth','ninth','tenth'];
  for(const p of paragraphs){const m=/^(first|second|third|fourth|fifth|sixth|seventh|eighth|ninth|tenth)\s+game[. ]*$/i.exec(p.text.trim());if(m){p.text='Game '+(ordinals.indexOf(m[1].toLowerCase())+1);p.heading=true;p.runs=[{text:p.text,main:false}];}}
  return { title, author, pages, paragraphs, fonts, ocrPages, boards, warnings };
}

/** Ένα ορθογώνιο μιας σελίδας («Απόκομμα»): σε κλάσματα της σελίδας όπως φαίνεται, 0–1 από πάνω αριστερά. */
export interface PdfClip {
  page: number;
  box: { x: number; y: number; w: number; h: number };
}

/**
 * Ένα κομμάτι της σελίδας (`pw` × `ph` pt) μέσα στο ορθογώνιο `box`: το κέντρο του. Το y των κομματιών είναι προς τα πάνω:
 * του κειμένου η γραμμή βάσης, ενός διαγράμματος η πάνω πλευρά του (τετράγωνο πλάτους `w`).
 */
export function insideBox(box: PdfClip['box'], pw: number, ph: number): (it: Item) => boolean {
  return (it) => {
    const cx = (it.x + it.w / 2) / pw;
    const cy = (it.diagram ? ph - it.y + it.w / 2 : ph - it.y - it.size * 0.35) / ph;
    return cx >= box.x && cx <= box.x + box.w && cy >= box.y && cy <= box.y + box.h;
  };
}

/**
 * «Απόκομμα» σε ψηφιακό PDF: το κείμενο του ίδιου του PDF μέσα σε κάθε ορθογώνιο, με τη σειρά τους και χωρίς OCR (τα
 * figurines και τα έντονα της κύριας γραμμής όπως είναι στο PDF), με τα διαγράμματα (γραμματοσειρά ή εικόνα) και τα
 * σύμβολα-εικόνες που είναι μέσα του. Οι ρόλοι των γραμματοσειρών κρίνονται από όλες τις σελίδες των αποκομμάτων, όχι
 * μόνο από τα κομμάτια τους (σε λίγες γραμμές οι κινήσεις σε έντονα μπορεί να είναι περισσότερες από το κείμενο).
 * `null`: κάποιο ορθογώνιο δεν έχει κανονικό κείμενο (σκαναρισμένη σελίδα, κείμενο-«σκουπίδια», τίποτα μέσα του), οπότε
 * τα αποκόμματα διαβάζονται από την εικόνα τους. Με τον αναγνώστη σελίδων (PP-OCR) και όταν οι κινήσεις του κειμένου δεν
 * διαβάζονται (σύμβολα κομματιών χωρίς ToUnicode, κείμενο από OCR του Acrobat/ABBYY): επίσης `null`.
 */
export async function readPdfClips(file: string, clips: PdfClip[], opts: Pick<ReadOptions, 'signal' | 'diagramNet' | 'ppocr'> = {}): Promise<PdfBook | null> {
  const glyphNet=new GlyphNet();
  const lib = await loadPdfjs();
  const task = openDocument(lib, file);
  const net = opts.diagramNet === undefined ? findDiagramNet() : opts.diagramNet;
  const pack = opts.ppocr === undefined ? findPpocr() : opts.ppocr;
  // χαλασμένες κινήσεις: κάτω από το 60% των λέξεων με τετράγωνο είναι καθαρές κινήσεις (όπως στο `textWarning`), από
  // `min` λέξεις και πάνω (σε καθαρά ψηφιακά βιβλία, με 12 στις σελίδες τους, σχεδόν ποτέ)
  const badMoves = (s: { squares: number; clean: number }, min: number) => s.squares >= min && s.clean < s.squares * 0.6;
  const scan = { squares: 0, clean: 0 };
  const crops: Array<Gray | null> | undefined = net ? [] : undefined;
  const cells: Cell[][] = [];
  try {
    const doc = await task.promise.catch((e: unknown) => {
      throw openError(e);
    });
    /** κάθε σελίδα μία φορά (και με πολλά αποκόμματα): τα κομμάτια της και οι γραμμές της για τους ρόλους */
    const pages = new Map<number, { rest: Item[]; diagrams: Item[]; syms: Item[]; boards: Item[]; pics: Array<ReturnType<typeof imageRect>>; pw: number; ph: number }>();
    const whole: Line[] = [];
    const lines: Line[] = [];
    for (const c of clips) {
      if (opts.signal?.aborted) throw new Error('aborted');
      let d = pages.get(c.page);
      if (!d) {
        if (!Number.isInteger(c.page) || c.page < 1 || c.page > doc.numPages) return null;
        const page = await doc.getPage(c.page);
        try {
          const vp = page.getViewport({ scale: 1 });
          const view = vp.transform as Mat;
          const { diagrams, rest } = findDiagrams(textItems(lib, await page.getTextContent().catch(() => null), view, vp.height));
          if (textQuality(rest) !== 'good') return null;
          const imgs = await pageImages(lib, page).catch(() => []);
          // σκαναρισμένη σελίδα με κρυφό κείμενο OCR: μια εικόνα καλύπτει τη σελίδα
          if (imgs.some((im) => Math.abs(im.ctm[0] * im.ctm[3] - im.ctm[1] * im.ctm[2]) > vp.width * vp.height * 0.5)) return null;
          const mt = moveTokens(rest.map((it) => it.str).join(' '));
          scan.squares += mt.squares;
          scan.clean += mt.clean;
          const syms = await symbolItems(lib, page, view, vp.height,glyphNet).catch(() => []);
          const boards = (await pictureBoards(imgs, view, vp.width, vp.height, cells, crops)).items;
          // οι μεγάλες εικόνες (όχι σύμβολα στο μέγεθος γράμματος): σελίδα από σκανάρισμα σε λωρίδες, φόντο, διαγράμματα
          const pics = imgs.map((im) => imageRect(im.ctm, view)).filter((r) => r.w > 40 && r.h > 40);
          d = { rest, diagrams, syms, boards, pics, pw: vp.width, ph: vp.height };
          pages.set(c.page, d);
          whole.push(...pageLines([...rest, ...diagrams, ...syms], c.page));
        } finally {
          page.cleanup();
        }
      }
      const inside = insideBox(c.box, d.pw, d.ph);
      const rest = d.rest.filter(inside);
      const boards = d.boards.filter(inside);
      const diags = d.diagrams.filter(inside);
      if (!rest.length && !boards.length && !diags.length) return null;
      // κείμενο πάνω σε εικόνα (κρυφό στρώμα OCR πάνω από σκανάρισμα): και λίγες χαλασμένες κινήσεις αρκούν (σελίδα
      // ασκήσεων)· με καθαρές κινήσεις μένει το κείμενο (ψηφιακά βιβλία με φόντο-εικόνα κάτω από το κείμενο)
      if (pack && rest.length) {
        const { pics, ph } = d;
        const onPic = rest.filter((it) => {
          const cx = it.x + it.w / 2;
          const cy = ph - it.y - it.size * 0.35;
          return pics.some((r) => cx >= r.x0 && cx <= r.x0 + r.w && cy >= r.y0 && cy <= r.y0 + r.h);
        });
        if (onPic.length * 2 >= rest.length && badMoves(moveTokens(rest.map((it) => it.str).join(' ')), 4)) return null;
      }
      lines.push(...pageLines([...annotateDiagrams(boards, rest), ...diags, ...boards, ...d.syms.filter(inside)], c.page));
    }
    // χαλασμένες κινήσεις στις σελίδες των αποκομμάτων: από την εικόνα, με τον αναγνώστη σελίδων
    if (pack && badMoves(scan, 12)) return null;
    const fonts = fontRoles(whole);
    const boards = await finishBoards(lines, cells, net, crops, opts.signal);
    return { title: '', author: '', pages: doc.numPages, paragraphs: linkQuestionPrompts(recoverOcrMoveRows(normalizePdfNotation(toParagraphs(lines, fonts)))), fonts, ocrPages: 0, boards };
  } finally {
    await glyphNet.close();
    await task.destroy();
  }
}

/** Ένα ορθογώνιο της εικόνας (μέσα στα όριά της). */
export function cropGray(img: Gray, x0: number, y0: number, x1: number, y1: number): Gray {
  const a = Math.max(0, Math.floor(x0));
  const b = Math.max(0, Math.floor(y0));
  const w = Math.max(1, Math.min(img.w, Math.ceil(x1)) - a);
  const h = Math.max(1, Math.min(img.h, Math.ceil(y1)) - b);
  const px = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) px.set(img.px.subarray((b + y) * img.w + a, (b + y) * img.w + a + w), y * w);
  return { w, h, px };
}
