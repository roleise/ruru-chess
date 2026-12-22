/** Chessnut Air BLE placement and LED codec. Piece nibble mapping and classic
 * LED command verified against EasyLinkSwiftSDK, MIT, copyright (c) 2026 Omar;
 * see chessnut-license.txt and CREDITS.md. No stored-game or motor commands are used. */
const pieceByCode=['.','q','k','b','p','n','R','P','r','B','N','Q','K'];
export function decodeChessnutPlacement(packet:Uint8Array):string{
  if(packet.length<34||packet[0]!==1||![0x20,0x24].includes(packet[1])||packet.length!==packet[1]+2)throw Error('Invalid Chessnut position packet');
  const cells:string[]=[];
  for(let row=0;row<8;row++)for(let col=7;col>=0;col--){
    const byte=packet[2+Math.floor((row*8+col)/2)],code=col%2===0?byte&15:byte>>4;
    if(code>=pieceByCode.length)throw Error('Unknown Chessnut piece code');cells.push(pieceByCode[code]);
  }
  return Array.from({length:8},(_,i)=>cells.slice(i*8,i*8+8).join('').replace(/\.+/g,s=>String(s.length))).join('/');
}
export class ChessnutFrameReader {
  private pending:number[]=[];
  feed(data:Uint8Array):string[]{
    this.pending.push(...data);if(this.pending.length>1024)this.pending=this.pending.slice(-256);
    const results:string[]=[];
    while(this.pending.length>=2){
      if(this.pending[0]!==1||![0x20,0x24].includes(this.pending[1])){this.pending.shift();continue;}
      const length=2+this.pending[1];if(this.pending.length<length)break;
      const packet=Uint8Array.from(this.pending.splice(0,length));
      try{results.push(decodeChessnutPlacement(packet));}catch{/* Drop malformed notifications. */}
    }
    return results;
  }
}
export function chessnutLedCommand(fields:string[],rotated:boolean):Uint8Array{
  const rows=new Uint8Array(8);
  for(const field of fields){
    if(!/^[a-h][1-8]$/.test(field))throw Error('Invalid LED square');
    let file=field.charCodeAt(0)-97,rank=Number(field[1])-1;
    if(rotated){file=7-file;rank=7-rank;}
    rows[7-rank]|=1<<(7-file);
  }
  return Uint8Array.from([0x0a,0x08,...rows]);
}
