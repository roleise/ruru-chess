import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import {fileURLToPath} from 'node:url';
const root=fileURLToPath(new URL('../',import.meta.url));
const sha=b=>crypto.createHash('sha256').update(b).digest('hex');
export async function prepareBookOcr(){
 const dir=path.join(root,'.tools/ppocr');
 const manifest=JSON.parse(fs.readFileSync(new URL('./book-ocr-models.json',import.meta.url),'utf8'));
 await Promise.all(manifest.map(async entry=>{
  const file=path.join(dir,entry.path);if(fs.existsSync(file)&&sha(fs.readFileSync(file))===entry.sha256)return;
  const response=await fetch(entry.url);if(!response.ok)throw Error(`OCR model download: ${response.status}`);
  const data=Buffer.from(await response.arrayBuffer());if(sha(data)!==entry.sha256)throw Error(`OCR model checksum mismatch: ${entry.path}`);
  fs.mkdirSync(path.dirname(file),{recursive:true});fs.writeFileSync(file+'.tmp',data);fs.renameSync(file+'.tmp',file);
 }));
 fs.writeFileSync(path.join(dir,'ppocr.json'),JSON.stringify({runtime:'../../node_modules/onnxruntime-node',det:'models/small_det/inference.onnx',rec:'models/small_rec/inference.onnx',dict:'models/small_rec/inference.yml',englishRec:'models/english_rec/inference.onnx',englishDict:'models/english_rec/inference.yml'},null,2));
 fs.writeFileSync(path.join(dir,'SOURCE.json'),JSON.stringify(manifest,null,2));
 return dir;
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url))console.log(await prepareBookOcr());
