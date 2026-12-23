import {describe,it,expect,vi} from 'vitest';
import {compactChatResult,compactEngineInventory} from '../mcp/chat-compact.mjs';
import {TestKibitzers} from '../mcp/kibitzers.ts';
import type {Library} from '../src/server/library.ts';
import {probeEngine,type AnalysisManager} from '../src/server/analysis.ts';
vi.mock('../src/server/analysis.ts',()=>({probeEngine:vi.fn(async(exe:string)=>{
 if(exe==='/unavailable')throw new Error('Engine unavailable');
 return {name:'UCI '+exe,author:'Synthetic',options:[{name:'UCI_ShowWDL',type:'check',default:'false'}]};
})}));
describe('bounded MCP engine catalogue',()=>{
 it('retains the compatible engine array and provides the authoritative count to model chats',()=>{
  const engines=Array.from({length:14},(_,i)=>({key:String(i),name:'Engine '+i}));
  const compact=compactChatResult('list_engines',{content:[{type:'text',text:JSON.stringify(engines)}]});
  expect(JSON.parse(compact.content[0].text)).toEqual(engines);
  expect(JSON.parse(compact.content[1].text)).toMatchObject({engineCount:14});
  const detailed=compactChatResult('list_engines',{content:[{type:'text',text:JSON.stringify([{key:'a',name:'A',options:[]},{key:'b',name:'B',options:[],optionsAvailable:false}])}]});
  expect(JSON.parse(detailed.content[1].text)).toMatchObject({engineCount:2,optionsAvailableCount:1,optionsMissingCount:1,optionsMissingEngines:['B']});
 });
 it('shares duplicate option rows losslessly across the detailed engine inventory',()=>{
  const engines=Array.from({length:14},(_,i)=>({key:String(i),name:'Engine '+i,options:Array.from({length:12},(_,j)=>({name:'Option '+j,type:'spin',default:j===0?String(i):'1',min:'0',max:'20',vars:null}))}));
  const v=compactEngineInventory(engines);expect(v.engineOptionRows).toBeDefined();
  for(let i=0;i<engines.length;i++){
   const compact=v.engines[i].options;if(!compact||Array.isArray(compact)||!('rowRefs' in compact))throw new Error('Expected shared option references');expect(compact.sharedRows).toBe('engineOptionRows');
   const reconstructed=compact.rowRefs.map(ref=>Object.fromEntries(compact.columns.map((key,j)=>[key,v.engineOptionRows!.rows[ref][j]])));
   expect(reconstructed).toEqual(engines[i].options);
  }
  expect(JSON.stringify(v).length).toBeLessThan(JSON.stringify(engines).length);
 });
 it('lists every configured engine without starting any process, and caches detailed identities',async()=>{
  const engines=Array.from({length:14},(_,i)=>({id:String(i),name:'Engine '+i,path:'/engine'+i,args:[],options:{Threads:1}}));engines[13].path='/unavailable';
  const lib={settings:{engines,ui:{}},saveSettings:vi.fn()} as unknown as Library;
  const k=new TestKibitzers(lib,{} as AnalysisManager,()=> '0');
  const summary=await k.engineCatalogue(false);expect(summary).toHaveLength(14);expect(probeEngine).not.toHaveBeenCalled();
  const detailed=await k.engineCatalogue(true);expect(detailed).toHaveLength(14);expect(detailed[0]).toMatchObject({key:'0',uciName:'UCI /engine0',options:[{name:'UCI_ShowWDL'}]});expect(detailed[13]).toMatchObject({key:'13',options:[],optionsAvailable:false});expect(probeEngine).toHaveBeenCalledTimes(15);
  expect((await k.engineCatalogue(false))[0].uciName).toBe('UCI /engine0');expect(probeEngine).toHaveBeenCalledTimes(15);
 });
});
