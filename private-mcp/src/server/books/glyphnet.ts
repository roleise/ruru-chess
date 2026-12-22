import {fileURLToPath} from 'node:url';
import type {Gray} from './vision.ts';
import {glyphRaw,FIG_CLASSES,V} from './figurines.ts';
import type * as Ort from 'onnxruntime-node';

/** The bundled figurine model also serves native OCR and inline PDF images. */
export class GlyphNet {
  private session:Promise<{ort:typeof Ort;s:Ort.InferenceSession}>|null=null;
  async classify(img:Gray):Promise<{piece:string;confidence:number;other:number}|null>{
    if(process.env.KNIGHTBASE_FIG_MODEL==='off'||process.env.KNIGHTBASE_FIG_MODEL==='0')return null;
    try{
      this.session??=(async()=>{const ort=await import('onnxruntime-node');const s=await ort.InferenceSession.create(fileURLToPath(new URL('./figurines.onnx',import.meta.url)),{intraOpNumThreads:1,interOpNumThreads:1,executionProviders:['cpu'],logSeverityLevel:3});return {ort,s};})();
      const {ort,s}=await this.session;
      let x0=img.w,y0=img.h,x1=-1,y1=-1;
      for(let y=0;y<img.h;y++)for(let x=0;x<img.w;x++)if(img.px[y*img.w+x]<220){x0=Math.min(x0,x);y0=Math.min(y0,y);x1=Math.max(x1,x);y1=Math.max(y1,y);}
      if(x1<x0||y1<y0)return null;
      const raw=glyphRaw(img,{x0,y0,x1,y1}),data=Float32Array.from(raw,v=>(255-v)/255);
      const r=await s.run({[s.inputNames[0]]:new ort.Tensor('float32',data,[1,1,V,V])});
      const logits=Array.from(r[s.outputNames[0]].data as Float32Array),m=Math.max(...logits),ps=logits.map(x=>Math.exp(x-m)),sum=ps.reduce((a,b)=>a+b,0);const best=ps.indexOf(Math.max(...ps));
      return {piece:FIG_CLASSES[best],confidence:ps[best]/sum,other:ps[5]/sum};
    }catch{return null;}
  }
  async close():Promise<void>{if(this.session)await this.session.then(({s})=>s.release()).catch(()=>{});}
}
