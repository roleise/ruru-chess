/** Protocol boundary between a board's wire format and the shared game service. */
import { FrameReader, decodePlacement, encodeCommand, ledCommand } from './chesslink.ts';
import { ChessnutFrameReader, chessnutLedCommand } from './chessnut.ts';

export type BoardKind = 'chesslink' | 'chessnut-air';
export type DriverEvent = { type:'placement'; placement:string } | { type:'firmware'; version:string };
export interface BoardDriver {
  readonly kind:BoardKind;
  connected():Uint8Array[];
  request():Uint8Array|null;
  clear():Uint8Array;
  leds(fields:string[],rotated:boolean):Uint8Array;
  feed(bytes:Uint8Array):DriverEvent[];
}

class ChessLinkDriver implements BoardDriver {
  readonly kind='chesslink' as const;
  private reader=new FrameReader();
  connected(){return [encodeCommand('V'),encodeCommand('S')];}
  request(){return encodeCommand('S');}
  clear(){return encodeCommand('X');}
  leds(fields:string[],rotated:boolean){return encodeCommand(ledCommand(fields,rotated));}
  feed(bytes:Uint8Array):DriverEvent[]{
    const events:DriverEvent[]=[];
    for(const frame of this.reader.feed(bytes)){
      if(frame[0]==='v')events.push({type:'firmware',version:`${frame.slice(1,3)}.${frame.slice(3,5)}`});
      if(frame[0]==='s'){try{events.push({type:'placement',placement:decodePlacement(frame)});}catch{/* Ignore an invalid frame and keep later frames. */}}
    }
    return events;
  }
}
class ChessnutAirDriver implements BoardDriver {
  readonly kind='chessnut-air' as const;
  private reader=new ChessnutFrameReader();
  connected(){return [Uint8Array.from([0x21,0x01,0x00])];}
  // The Air sends positions as notifications; wait for the next fresh frame.
  request(){return null;}
  clear(){return chessnutLedCommand([],false);}
  leds(fields:string[],rotated:boolean){return chessnutLedCommand(fields,rotated);}
  feed(bytes:Uint8Array):DriverEvent[]{return this.reader.feed(bytes).map(placement=>({type:'placement',placement}));}
}
export function boardDriver(kind:BoardKind):BoardDriver{return kind==='chessnut-air'?new ChessnutAirDriver():new ChessLinkDriver();}
/** Rotate only the piece-placement field, not turn or castling metadata. */
export function rotatePlacement(placement:string):string{
  const squares=[...placement].flatMap(c=>c==='/'?[]:/[1-8]/.test(c)?Array(Number(c)).fill('.'): [c]);
  if(squares.length!==64||squares.some(c=>!/[PNBRQKpnbrqk.]/.test(c)))throw Error('Invalid board placement');
  squares.reverse();return Array.from({length:8},(_,i)=>squares.slice(i*8,i*8+8).join('').replace(/\.+/g,s=>String(s.length))).join('/');
}
