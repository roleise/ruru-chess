import {expect,it} from 'vitest';
import {germanPieceLetters,hasGermanPieceNotation} from '../src/core/booknotation.ts';
import {normalizePdfNotation,type Paragraph} from '../src/server/books/pdf.ts';
import {parseBook} from '../src/core/bookparse.ts';
const para=(text:string,ocr=false):Paragraph=>({page:1,indent:0,heading:false,caption:false,runs:[{text,main:true}],text,ocr});
const source='1.e2-e4 e7-e5 2.Sg1-f3 Sb8-c6 3.Dd1-e2 Sg8-f6';
it('maps German queen and knight deterministically in native PDF text',()=>{
 const p=normalizePdfNotation([para(source)]);
 expect(p[0].text).toBe('1.e2-e4 e7-e5 2.Ng1-f3 Nb8-c6 3.Qd1-e2 Ng8-f6');
 const result=parseBook(p,{title:'Synthetic',author:''});
 expect(result.stats.moves).toBe(6);
 expect(result.stats.unplaced).toBe(0);
 expect(result.pgn).toContain('Qe2');
});
it('uses the same mapping for OCR text before generic glyph inference',()=>{
 const p=normalizePdfNotation([para(source,true)]);
 expect(p[0].ocr).toBe(true);
 expect(parseBook(p,{title:'Synthetic',author:''}).stats.moves).toBe(6);
 expect(p[0].text).toContain('Qd1-e2');
});
it('preserves styling and offsets when a piece letter is split across runs',()=>{
 const p=para(source);p.runs=[{text:source.slice(0,source.indexOf('D')+1),main:true},{text:source.slice(source.indexOf('D')+1),main:false}];
 p.lineStarts=[12,25];
 const out=normalizePdfNotation([p])[0];
 expect(out.runs[0].text.endsWith('Q')).toBe(true);
 expect(out.runs[1].main).toBe(false);
 expect(out.runs.map(r=>r.text).join('')).toBe(out.text);
 expect(out.lineStarts).toEqual([12,25]);
});
it('does not select German notation from isolated ambiguous letters or prose',()=>{
 for(const text of ['Dame und Springer sind Figuren.','A reference to Dd4.','1.Sf3 d5']){
 expect(hasGermanPieceNotation(text)).toBe(false);
 expect(normalizePdfNotation([para(text)])[0].text).toBe(text);
 }
});
it('retains English book notation and rejects competing mixed conventions',()=>{
 const text='1.Nf3 Nf6 2.e4 e5 3.Bb5 Nc6 4.Qe2 Qe7 Rd1 Re8 Qd3 Qd7 Sf3 Dd4';
 expect(hasGermanPieceNotation(text)).toBe(false);
 expect(normalizePdfNotation([para(text)])[0].text).toBe(text);
});
it('keeps German prose intact and converts promotions only at move boundaries',()=>{
 expect(germanPieceLetters('Die Dame und das System. 1.Sf3 Td8 Lb5 Dd4 e8=D')).toBe('Die Dame und das System. 1.Nf3 Rd8 Bb5 Qd4 e8=Q');
});
