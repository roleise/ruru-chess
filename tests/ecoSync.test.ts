import fs from 'node:fs';
import {describe,it,expect} from 'vitest';
import {EcoBook} from '../src/core/eco.ts';
import {classifySyncEco} from '../src/core/ecoSync.ts';

const book=new EcoBook(fs.readFileSync(new URL('../src/data/openings.tsv',import.meta.url),'utf8'));
const cases=[
  [
    "e3 d5 d4 e6 b3 c5 Bb2 Nc6 Nf3 Nf6 Bb5 Bd7",
    "D00"
  ],
  [
    "d4 Nf6 Nf3 e6 c4 d5 Nc3 Nc6 Bg5 Be7 e3 O-O Bd3 h6",
    "D37"
  ],
  [
    "d4 d5 e4 dxe4 Nc3 Nf6 Bg5 e6 Bxf6 Qxf6",
    "C11"
  ],
  [
    "d4 d5 c4 Nf6 Nf3 e6 Nc3 Nc6 e3 g6",
    "D37"
  ],
  [
    "d4 d5 c4 Nf6 Nc3 e6 Nf3 Nc6 e3 a6",
    "D37"
  ],
  [
    "Nf3 Nf6 d4 d5 e3 e6 c4 Be7 Nc3 O-O Bd3 dxc4",
    "D05"
  ],
  [
    "d4 Nf6 Bf4 e6 Nf3 d5 e3 a6",
    "A46"
  ],
  [
    "d4 Nf6 Bf4 e6 Nf3 d5 e3 Nc6",
    "A46"
  ],
  [
    "e4 e5 Nf3 Bc5 Bc4 Nc6 O-O Nf6 d3 d6 c3 Bg4 d4",
    "C50"
  ],
  [
    "e4 e5 Bc4 Nf6 Nc3 Bc5 Nf3 O-O O-O Nc6 d3 d6 Bg5",
    "C26"
  ],
  [
    "d4 Nf6 Nf3 e6 Nc3 d5 Bg5 Be7 Bxf6 Bxf6 e4 dxe4 Nxe4 O-O Nxf6+ Qxf6",
    "C11"
  ],
  ["d4 e6 Bf4 d5 e3 c5 c3 Nc6 Nf3 Nf6 Nbd2 Bd6 Bg3", "A40"],
  ["d4 d5 Nf3 Nf6 c4 e6 Nc3 Nc6 Bg5 h6", "D37"],
  ["e3 d5 c4 c6 Nf3 Nf6 b3 Bf5 Bb2 e6 Nc3", "A11"]
];
describe('move-order sensitive online ECO classification',()=>{
  it.each(cases)('classifies %s as %s',(line,eco)=>expect(classifySyncEco(book,line.split(' '))).toBe(eco));
  it('uses the ordinary opening book for other positions',()=>expect(classifySyncEco(book,['e4','c5','Nf3','d6'])).toBe(book.classifySan(['e4','c5','Nf3','d6'])?.eco));
});
