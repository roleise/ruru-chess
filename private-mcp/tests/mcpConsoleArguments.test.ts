import {describe, expect, it} from 'vitest';
import {decodeConsoleArguments,addImageMetadata,positionFacts,addPositionFacts} from '../mcp/stdio.mjs';

describe('MCP console arguments', () => {
  const schema={properties:{moves:{type:'array'},enabled:{type:'boolean'},limit:{type:'integer'},comment:{type:'string'},params:{type:'object'},white:{anyOf:[{type:'string'},{type:'object'}]},black:{anyOf:[{$ref:'#/properties/white/anyOf/0'},{$ref:'#/properties/white/anyOf/1'}]}}};
  it('converts only the advertised non-string types', () => {
    expect(decodeConsoleArguments({moves:'["e4"]',enabled:'false',limit:'12',comment:'123',params:'{"Threads":"1"}',white:'manual',black:'{"engine":"foo"}'},schema)).toEqual({moves:['e4'],enabled:false,limit:12,comment:'123',params:{Threads:'1'},white:'manual',black:{engine:'foo'}});
  });
  it('preserves invalid strings and already typed values for validation', () => {
    expect(decodeConsoleArguments({moves:'e4',enabled:'yes',limit:'1.2',params:'[]',unlisted:'true'},schema)).toEqual({moves:'e4',enabled:'yes',limit:'1.2',params:'[]',unlisted:'true'});
    expect(decodeConsoleArguments({moves:['e4'],enabled:true,params:{Threads:'1'}},schema)).toEqual({moves:['e4'],enabled:true,params:{Threads:'1'}});
  });
});


describe('MCP console PNG metadata', () => {
  it('retains the image and adds dimensions decoded from the PNG header', () => {
    const bytes=Buffer.from('89504e470d0a1a0a0000000d494844520000064000000640','hex');
    const image={type:'image',mimeType:'image/png',data:bytes.toString('base64')};
    const result=addImageMetadata({content:[image]});
    expect(result.content).toEqual([{type:'text',text:JSON.stringify({type:'image',mimeType:'image/png',width:1600,height:1600,bytes:bytes.length})},image]);
    expect(addImageMetadata({content:[{type:'image',mimeType:'image/png',data:'AA=='}]}).content).toHaveLength(1);
  });
  it('uses the real local image preview for a text-only client and retains binary output otherwise',()=>{
    const bytes=Buffer.from('89504e470d0a1a0a0000000d494844520000064000000640','hex');
    const image={type:'image',mimeType:'image/png',data:bytes.toString('base64')};
    const previewUrl='http://127.0.0.1:29173/diagram/'+ 'a'.repeat(48)+'.png';
    const result={content:[image],_meta:{'ruru/diagram':{previewUrl}}};
    const text=addImageMetadata(result,true).content;
    expect(text).toHaveLength(1);expect(JSON.parse((text[0] as unknown as {text:string}).text)).toMatchObject({previewUrl,markdown:`![Schachdiagramm](${previewUrl})`});
    expect(addImageMetadata(result).content).toHaveLength(2);
    expect(addImageMetadata({content:[image]},true).content).toHaveLength(2);
  });

});


describe('Explicit piece-square metadata for model chats',()=>{
 const fen='7k/5Q2/6K1/8/8/8/8/8 w - - 0 1';
 const expected={fen,sideToMove:'white',pieceSquares:{h8:'black king',f7:'white queen',g6:'white king'},pieceSquaresDe:{h8:'schwarzer König',f7:'weiße Dame',g6:'weißer König'}};
 it('derives absolute squares and colors from the actual FEN',()=>{
  expect(positionFacts(fen)).toMatchObject({...expected,inCheck:false,checkmate:false,stalemate:false,status:'ongoing',mateInOneMoves:expect.arrayContaining(['Qe8#','Qf8#','Qg7#','Qh7#']),checkingMoves:expect.arrayContaining(['Qg8+'])});
  expect(positionFacts(fen)?.mateInOneMoves).toHaveLength(4);
  const start=positionFacts('rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1');
  expect(start?.pieceSquaresDe).toMatchObject({d8:'schwarze Dame',d1:'weiße Dame',a8:'schwarzer Turm',b1:'weißer Springer',c1:'weißer Läufer',a2:'weißer Bauer'});
  expect(positionFacts(fen)?.mateInOneMoves).not.toContain('Qg8+');
  expect(positionFacts(fen)?.summaryDe).toContain('Schach: nein. Schachmatt: nein. Patt: nein.');
  expect(positionFacts('8/8/8/8/8/8/8/9 w - - 0 1')).toBeUndefined();
 });
 it('distinguishes actual check, checkmate and stalemate',()=>{
  expect(positionFacts('7k/6Q1/6K1/8/8/8/8/8 b - - 0 1')).toMatchObject({inCheck:true,checkmate:true,stalemate:false,mateInOneMoves:[]});
  expect(positionFacts('7k/5Q2/6K1/8/8/8/8/8 b - - 0 1')).toMatchObject({inCheck:false,checkmate:false,stalemate:true,mateInOneMoves:[]});
  expect(positionFacts('7k/8/6K1/8/8/8/7R/8 b - - 0 1')).toMatchObject({inCheck:true,checkmate:false,stalemate:false});
  expect(positionFacts('8/8/8/8/8/8/8/8 w - - 0 1')?.inCheck).toBeUndefined();
 });
 it('adds facts without changing the existing position fields or error returns',()=>{
  const reply={content:[{type:'text',text:JSON.stringify({fen,ply:3})}]};
  expect(JSON.parse(addPositionFacts(reply).content[0].text)).toMatchObject({fen,ply:3,positionFacts:expected});
  const error={isError:true,content:[{type:'text',text:'Invalid position'}]};
  expect(addPositionFacts(error)).toBe(error);
 });
 it('includes exact squares in text preview without changing normal image metadata',()=>{
  const bytes=Buffer.from('89504e470d0a1a0a0000000d494844520000064000000640','hex');
  const result={content:[{type:'image',mimeType:'image/png',data:bytes.toString('base64')}]};
  expect(JSON.parse((addImageMetadata(result,true,fen).content[0] as unknown as {text:string}).text).positionFacts).toMatchObject(expected);
  expect(JSON.parse((addImageMetadata(result,false,fen).content[0] as unknown as {text:string}).text).positionFacts).toBeUndefined();
 });
});
