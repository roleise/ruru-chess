import {describe,it,expect} from 'vitest';
import {TestKibitzers} from '../mcp/kibitzers.ts';
import type {Library} from '../src/server/library.ts';
import type {AnalysisManager} from '../src/server/analysis.ts';
const fen='rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
function fixture(start:(id:string)=>Promise<unknown>=async()=>({engine:'test'})){
 const settings:any={engines:[{id:'one',name:'Engine One',path:'/test',options:{}},{id:'two',name:'Engine Two',path:'/test',options:{}}],ui:{}};
 const lib={settings,saveSettings:(patch:any)=>{Object.assign(settings,patch);return settings;}} as unknown as Library;
 const stops:string[]=[];const analysis={start,stop:async(id:string)=>{stops.push(id);},close:()=>{}} as unknown as AnalysisManager;
 return {k:new TestKibitzers(lib,analysis,()=> 'one'),stops};
}
describe('isolated MCP kibitzers',()=>{
 it('carries engines and primary to another window but does not carry pause',async()=>{const {k}=fixture();await k.add('one-window','two',fen);k.role('one-window','two');await k.enabled('one-window','one',false,fen);const next=k.list('other-window').kibitzers;expect(next).toHaveLength(2);expect(next.find(x=>x.engineKey==='two')?.roles).toEqual(['primary']);expect(next.find(x=>x.engineKey==='one')?.enabled).toBe(true);await expect(k.remove('one-window','two')).rejects.toThrow('primary');});
 it('does not start the next engine after the group is stopped during startup',async()=>{let release!:()=>void;const gate=new Promise<void>(r=>release=r);const starts:string[]=[];const {k,stops}=fixture(async id=>{starts.push(id);await gate;return {engine:'test'};});await k.add('window','two',fen);const pending=k.start('window',fen);await Promise.resolve();await k.stop('window');release();await pending;expect(starts).toHaveLength(1);expect(stops.length).toBeGreaterThan(0);expect(k.list('window').kibitzer).toBe('stopped');});
});
