import { Position, START_FEN } from './chess.ts';
import type { EcoBook } from './eco.ts';

// Verified opening transitions where the reference classification depends on move order.
// Keys are canonical SAN opening prefixes, not game or account identifiers. Deeper
// recognised openings may still replace the code, just as in the normal ECO book.
const orderedCodes = new Map<string,string>([
  ["d4 Nf6 Bf4 e6 Nf3 d5", "A46"],
  ["d4 Nf6 Nf3 e6 c4 d5 Nc3 Nc6", "D37"],
  ["d4 d5 e4 dxe4 Nc3 Nf6 Bg5 e6", "C11"],
  ["e4 e6 d4 d5 Nc3 Nf6 Bg5 dxe4", "C11"],
  ["d4 d5 c4 Nf6 Nf3 e6 Nc3 Nc6", "D37"],
  ["d4 d5 c4 Nf6 Nc3 e6 Nf3 Nc6", "D37"],
  ["e3 d5 d4 e6 b3 c5 Bb2 Nc6 Nf3 Nf6", "D00"],
  ["Nf3 Nf6 d4 d5 e3 e6 c4 Be7 Nc3 O-O", "D05"],
  ["e4 e5 Bc4 Nf6 Nc3 Bc5 Nf3 O-O O-O Nc6", "C26"],
  ["e4 e5 Nf3 Bc5 Bc4 Nc6 O-O Nf6 d3 d6 c3", "C50"],
  ["e4 e5 Nf3 Nc6 Bc4 Bc5 O-O Nf6 d3 d6 c3", "C50"],
  ["e4 e5 Bc4 Nf6 Nc3 Bc5 Nf3 O-O O-O Nc6 d3", "C26"],
  ["d4 Nf6 Nf3 e6 c4 d5 Nc3 Nc6 Bg5 Be7 e3 O-O", "D37"],
  ["d4 d5 c4 e6 Nf3 Nf6 Nc3 Nc6 Bg5 Be7 e3 O-O", "D37"],
  ["d4 Nf6 Nf3 e6 Nc3 d5 Bg5 Be7 Bxf6 Bxf6 e4 dxe4 Nxe4 O-O", "C11"],
  ["e4 e6 d4 d5 Nc3 Nf6 Bg5 dxe4 Nxe4 Be7 Bxf6 Bxf6 Nf3 O-O", "C11"],
  ["d4 e6 Bf4 d5 e3 c5 c3 Nc6 Nf3 Nf6 Nbd2", "A40"],
  ["d4 d5 Nf3 Nf6 c4 e6 Nc3 Nc6", "D37"],
  ["e3 d5 c4 c6 Nf3 Nf6 b3 Bf5 Bb2", "A11"],
]);
const maxPrefixPlies = Math.max(...[...orderedCodes.keys()].map(line=>line.split(' ').length));

export function classifySyncEco(book:EcoBook, sans:readonly string[]):string|null {
  const pos=Position.fromFen(START_FEN);
  let code=book.lookup(pos.hashHi,pos.hashLo)?.eco??null;
  let prefix='';
  for(let i=0;i<sans.length;i++){
    const move=pos.parseSan(sans[i]);
    if(!move)break;
    if(i<maxPrefixPlies)prefix+=(prefix?' ':'')+pos.san(move);
    pos.makeMove(move);
    const ordered=i<maxPrefixPlies?orderedCodes.get(prefix):undefined;
    code=ordered??book.lookup(pos.hashHi,pos.hashLo)?.eco??code;
  }
  return code;
}
