/** Rasterize the actual Ruru board appearance without window chrome or alpha padding. */
export interface DiagramTheme { light:string; dark:string; boardImg?:string }
function loadImage(src:string):Promise<HTMLImageElement>{
 return new Promise((resolve,reject)=>{const img=new Image();img.onload=()=>resolve(img);img.onerror=()=>reject(new Error('Diagram artwork unavailable'));img.src=src;});
}

const crcTable=Uint32Array.from({length:256},(_,i)=>{let c=i;for(let j=0;j<8;j++)c=(c&1)?0xedb88320^(c>>>1):c>>>1;return c>>>0;});
function pngChunk(type:string,data:Uint8Array):Uint8Array<ArrayBuffer>{
 const result=new Uint8Array(data.length+12),view=new DataView(result.buffer);
 view.setUint32(0,data.length);result.set(new TextEncoder().encode(type),4);result.set(data,8);
 let crc=0xffffffff;for(let i=4;i<8+data.length;i++)crc=crcTable[(crc^result[i])&255]^(crc>>>8);
 view.setUint32(8+data.length,(crc^0xffffffff)>>>0);return result;
}
function paeth(a:number,b:number,c:number):number{
 const p=a+b-c,pa=Math.abs(p-a),pb=Math.abs(p-b),pc=Math.abs(p-c);
 return pa<=pb&&pa<=pc?a:pb<=pc?b:c;
}
/** An opaque 8-bit RGB PNG. Chromium's canvas exporter emits RGBA even for an opaque canvas. */
export async function encodeOpaquePng(width:number,height:number,rgba:Uint8ClampedArray):Promise<Uint8Array<ArrayBuffer>>{
 if(!Number.isInteger(width)||!Number.isInteger(height)||width<1||height<1||rgba.length!==width*height*4)throw new Error('Invalid diagram pixels');
 const stride=width*3,scanlines=new Uint8Array((stride+1)*height),row=new Uint8Array(stride),prev=new Uint8Array(stride);
 const candidate=new Uint8Array(stride),best=new Uint8Array(stride);
 for(let y=0;y<height;y++){
  for(let x=0;x<width;x++){const i=(y*width+x)*4,j=x*3;row[j]=rgba[i];row[j+1]=rgba[i+1];row[j+2]=rgba[i+2];}
  // PNG row filters are reversible. Choose the most compressible row using the standard absolute signed-byte heuristic.
  let bestScore=Infinity,bestFilter=0;
  for(let filter=0;filter<=4;filter++){
   let score=0;
   for(let i=0;i<stride;i++){
    const left=i>=3?row[i-3]:0,up=prev[i],corner=i>=3?prev[i-3]:0;
    const predictor=filter===1?left:filter===2?up:filter===3?Math.floor((left+up)/2):filter===4?paeth(left,up,corner):0;
    const b=(row[i]-predictor)&255;candidate[i]=b;score+=Math.min(b,256-b);
   }
   if(score<bestScore){bestScore=score;bestFilter=filter;best.set(candidate);}
  }
  const offset=y*(stride+1);scanlines[offset]=bestFilter;scanlines.set(best,offset+1);prev.set(row);
 }
 const compressed=new Uint8Array(await new Response(new Blob([scanlines]).stream().pipeThrough(new CompressionStream('deflate'))).arrayBuffer());
 const header=new Uint8Array(13),view=new DataView(header.buffer);view.setUint32(0,width);view.setUint32(4,height);header[8]=8;header[9]=2;
 const chunks=[new Uint8Array([137,80,78,71,13,10,26,10]),pngChunk('IHDR',header),pngChunk('IDAT',compressed),pngChunk('IEND',new Uint8Array())];
 const png=new Uint8Array(chunks.reduce((sum,c)=>sum+c.length,0));let offset=0;for(const chunk of chunks){png.set(chunk,offset);offset+=chunk.length;}return png;
}
export async function renderDiagramPng(fen:string,flip:boolean,theme:DiagramTheme,pieceSet:string,pieceUrl:(set:string,piece:number)=>string):Promise<string>{
 const ranks=fen.split(/\s+/)[0].split('/');
 if(ranks.length!==8||ranks.some(rank=>!/^[1-8pnbrqkPNBRQK]+$/.test(rank)||[...rank].reduce((n,c)=>n+(/[1-8]/.test(c)?Number(c):1),0)!==8))throw new Error('Invalid FEN');
 const canvas=document.createElement('canvas');canvas.width=1600;canvas.height=1600;
 const ctx=canvas.getContext('2d',{alpha:false,willReadFrequently:true});if(!ctx)throw new Error('Canvas unavailable');
 const squareSize=canvas.width/8;const pieces=[...new Set(ranks.join('').replace(/[1-8]/g,'').split(''))];
 const images=new Map(await Promise.all(pieces.map(async piece=>{const type=' PNBRQK'.indexOf(piece.toUpperCase())+(piece===piece.toLowerCase()?8:0);return [piece,await loadImage(pieceUrl(pieceSet,type))] as const;})));
 for(let row=0;row<8;row++)for(let col=0;col<8;col++){ctx.fillStyle=(row+col)%2?theme.dark:theme.light;ctx.fillRect(col*squareSize,row*squareSize,squareSize,squareSize);}
 if(theme.boardImg){try{const texture=await loadImage(theme.boardImg);ctx.save();if(flip){ctx.translate(canvas.width,canvas.height);ctx.rotate(Math.PI);}ctx.drawImage(texture,0,0,canvas.width,canvas.height);ctx.restore();}catch{/* retain the theme's configured solid colours */}}
 for(let row=0;row<8;row++){let col=0;for(const piece of ranks[row]){if(/[1-8]/.test(piece)){col+=Number(piece);continue;}const x=flip?7-col:col,y=flip?7-row:row;const img=images.get(piece);if(!img)throw new Error('Piece artwork unavailable');ctx.drawImage(img,x*squareSize,y*squareSize,squareSize,squareSize);col++;}}
 const png=await encodeOpaquePng(canvas.width,canvas.height,ctx.getImageData(0,0,canvas.width,canvas.height).data);
 let binary='';for(let i=0;i<png.length;i+=0x8000)binary+=String.fromCharCode(...png.subarray(i,i+0x8000));return btoa(binary);
}
