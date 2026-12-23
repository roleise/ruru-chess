import {describe,it,expect} from 'vitest';
import {inflateSync} from 'node:zlib';
import {encodeOpaquePng} from '../mcp/diagram-png.ts';
function unfilter(raw:Uint8Array,width:number,height:number):number[]{
 const stride=width*3;const rows=new Uint8Array(stride*height);for(let y=0;y<height;y++){
  const offset=y*(stride+1),filter=raw[offset];for(let i=0;i<stride;i++){
   const k=y*stride+i,a=i>=3?rows[k-3]:0,b=y?rows[k-stride]:0,c=y&&i>=3?rows[k-stride-3]:0;const p=a+b-c,pa=Math.abs(p-a),pb=Math.abs(p-b),pc=Math.abs(p-c);
   const predictor=filter===1?a:filter===2?b:filter===3?Math.floor((a+b)/2):filter===4?(pa<=pb&&pa<=pc?a:pb<=pc?b:c):0;
   rows[k]=(raw[offset+1+i]+predictor)&255;
  }
 }return Array.from(rows);
}
describe('MCP opaque RGB diagram',()=>{
 it('encodes genuine RGB losslessly, without an alpha channel',async()=>{
  const rgba=Uint8ClampedArray.from([240,220,180,255,90,70,20,255,5,8,90,255,9,10,80,255,240,220,180,255,90,70,20,255]);
  const bytes=await encodeOpaquePng(3,2,rgba);const png=Buffer.from(bytes);
  expect(png.subarray(0,8).toString('hex')).toBe('89504e470d0a1a0a');expect(png.readUInt32BE(16)).toBe(3);expect(png.readUInt32BE(20)).toBe(2);expect(png[25]).toBe(2);
  const chunks:Buffer[]=[];for(let p=8;p<png.length;){const len=png.readUInt32BE(p),type=png.toString('ascii',p+4,p+8);if(type==='IDAT')chunks.push(png.subarray(p+8,p+8+len));p+=len+12;}
  expect(unfilter(inflateSync(Buffer.concat(chunks)),3,2)).toEqual([...rgba].filter((_,i)=>i%4!==3));
 });
});
