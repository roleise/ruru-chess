import {describe,it,expect} from 'vitest';
import {referencePathKey,pathIndices} from '../mcp/path-keys.ts';

describe('reference variation paths',()=>{
 it.each([
  [[], ''],[[0], '1'],[[0,0,0],'3'],[[1],'-1'],[[1,0,0],'-1,2'],[[0,0,1,1],'2,-1,-1'],[[2,0],'-2,1'],[[0,0,1,0],'2,-1,1'],[[1,1,0],'-1,-1,1'],
 ] as Array<[number[],string]>)('round-trips %j as %s',(indices,key)=>{
  expect(referencePathKey(indices)).toBe(key);expect(pathIndices(key)).toEqual(indices);
 });
 it.each(['0','1.0','1,0','01','-0','1,','99999999999999','4097'])('rejects invalid path %s',(key)=>expect(()=>pathIndices(key)).toThrow());
});
