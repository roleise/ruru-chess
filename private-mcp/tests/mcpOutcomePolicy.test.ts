import {describe,it,expect} from 'vitest';
import {likelyEngineLoss} from '../mcp/outcome-policy.ts';
const line={cp:20000,mate:null,tbhits:10,depth:8,bound:''};
describe('isolated conservative engine outcome policy',()=>{
 it('recognizes clearly losing tablebase scores from the engine side',()=>{expect(likelyEngineLoss(line,'black')).toBe(true);expect(likelyEngineLoss(line,'white')).toBe(false);expect(likelyEngineLoss({...line,cp:-20000},'white')).toBe(true);});
 it('refuses decisions with insufficient, bounded or invalid search data',()=>{expect(likelyEngineLoss({...line,tbhits:0},'black')).toBe(false);expect(likelyEngineLoss({...line,bound:'lower'},'black')).toBe(false);expect(likelyEngineLoss({...line,cp:30},'black')).toBe(false);expect(likelyEngineLoss({...line,cp:Infinity},'black')).toBe(false);expect(likelyEngineLoss({...line,mate:NaN},'black')).toBe(false);expect(likelyEngineLoss({...line,depth:NaN},'black')).toBe(false);expect(likelyEngineLoss(null,'white')).toBe(false);});
});
