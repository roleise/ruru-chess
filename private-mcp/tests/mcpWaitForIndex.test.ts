import {describe,it,expect} from 'vitest';
import {waitForBackgroundIndex} from '../mcp/wait-for-index.ts';
describe('isolated import index coordination',()=>{
 it('waits for the index to finish before proceeding',async()=>{let calls=0;await waitForBackgroundIndex(()=>++calls<=3?{kind:'index'}:undefined,{sleep:async()=>{}});expect(calls).toBe(4);});
 it('rejects concurrent writes rather than waiting or interrupting them',async()=>{let sleeps=0;await expect(waitForBackgroundIndex(()=>({kind:'import'}),{sleep:async()=>{sleeps++;}})).rejects.toThrow('another operation');expect(sleeps).toBe(0);});
 it('times out a stuck index',async()=>{let time=0;await expect(waitForBackgroundIndex(()=>({kind:'index'}),{timeoutMs:100,now:()=>time,sleep:async()=>{time+=50;}})).rejects.toThrow('still running');});
});
