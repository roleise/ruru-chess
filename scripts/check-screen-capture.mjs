// Exercise the actual Electron capture routine with simulated displays/windows.
// No screen recording permission is requested and no desktop pixels are read.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import {EventEmitter} from 'node:events';

const source=fs.readFileSync(new URL('../electron/main.cjs',import.meta.url),'utf8');
const captureCode=source.slice(source.indexOf('let snipSessionReady ='),source.indexOf('let pdfPrintSessionReady ='));
async function scenario(permission,selection,actions=[],setup={}){
 const selections=Array.isArray(selection)?[...selection]:[selection];let sequence=0;
 const wins=[],crops=[],errors=[];let sourceCalls=0;const requests=[];
 const main={visible:true,isVisible(){return this.visible;},isDestroyed:()=>false,hide(){this.visible=false;},show(){this.visible=true;},focus(){},isMinimized:()=>false};
 const display=setup.display??{id:1,size:{width:800,height:600},bounds:{x:0,y:0,width:800,height:600},workArea:{x:0,y:0,width:800,height:600},scaleFactor:2};
 class Window extends EventEmitter{
  constructor(){super();this.dead=false;this.visible=false;this.webContents=new EventEmitter();this.webContents.setZoomFactor=()=>{};this.webContents.executeJavaScript=async()=>{};wins.push(this);}
  static getFocusedWindow(){return main;}
  static getAllWindows(){return [main,...wins];}
  isDestroyed(){return this.dead;}isVisible(){return this.visible;}
  destroy(){this.dead=true;this.visible=false;this.emit('closed');}
  setBounds(){}setAlwaysOnTop(){}show(){this.visible=true;}focus(){}hide(){this.visible=false;}setVisibleOnAllWorkspaces(){}
  showInactive(){this.visible=true;queueMicrotask(()=>this.emit('page-title-updated',{preventDefault(){}},'ruru-snipbar:'+(actions.shift()??'cancel')+':'+(++sequence)));}
  async loadFile(file){this.bar=file.endsWith('snip-bar.html');queueMicrotask(()=>{this.emit('ready-to-show');this.webContents.emit('did-finish-load');if(!file.endsWith('snip-bar.html'))this.emit('page-title-updated',{preventDefault(){}},selections.shift()??'ruru-snip:cancel');});}
 }
 const thumbnail=setup.thumbnail??{width:1600,height:1200};
 const thumb={isEmpty:()=>false,getSize:()=>thumbnail,toPNG:()=>Buffer.from('simulated-screen'),crop(rect){crops.push(rect);return {getSize:()=>({width:rect.width,height:rect.height}),toPNG:()=>Buffer.from(JSON.stringify(rect))};}};
 const context=vm.createContext({BrowserWindow:Window,desktopCapturer:{async getSources(options){assert(!wins.some(w=>w.bar&&w.visible),'floating toolbar must be hidden before capturing the next frame');requests.push(options.thumbnailSize);sourceCalls++;const frame=sourceCalls;return [{display_id:'1',thumbnail:{...thumb,crop(rect){const result=thumb.crop(rect);return {...result,toPNG:()=>Buffer.from(JSON.stringify({rect,frame}))};}}}];}},screen:{getAllDisplays:()=>[display],getCursorScreenPoint:()=>({x:1,y:1}),getDisplayNearestPoint:()=>display},systemPreferences:{getMediaAccessStatus:()=>permission},session:{fromPartition:()=>({webRequest:{onBeforeRequest(){}}})},process:{platform:'darwin'},fs,os,path,Buffer,setTimeout:fn=>setTimeout(fn,0),logElectronError:(_label,e)=>errors.push(e)});
 vm.runInContext(captureCode+'\nglobalThis.capture=captureScreenSnip;',context);
 let reply;await context.capture({id:'acceptance',lang:'en'},r=>reply=r);
 assert.deepEqual(errors,[]);assert(main.visible,'original window must be restored');assert(wins.every(w=>w.dead),'all overlay windows must close');
 return {reply,crops,sourceCalls,requests};
}
const denied=await scenario('denied','');assert.equal(denied.reply.snip.error,'screen-permission');assert.equal(denied.sourceCalls,0);
const cancelled=await scenario('granted','ruru-snip:cancel');assert(cancelled.reply.snip.cancelled);assert.equal(cancelled.crops.length,0);
const retina=await scenario('granted','ruru-snip:done:0.25,0.1,0.5,0.5');
assert.deepEqual(JSON.parse(JSON.stringify(retina.crops)),[{x:400,y:120,width:800,height:600}]);
assert.equal(retina.reply.snip.width,800);assert.equal(retina.reply.snip.height,600);assert.equal(retina.reply.snip.dpi,288);
console.log('PASS: capture permission denial, cancellation, Retina crop coordinates, DPI and window cleanup (simulated desktop)');

const first='ruru-snip:done:0.1,0.1,0.2,0.2:multi',next='ruru-snip:done:0.2,0.2,0.3,0.3';
const multi=await scenario('granted',[first,next,next],['next','undo','next','done']);
assert.deepEqual(Array.from(multi.reply.snip.snips,s=>JSON.parse(Buffer.from(s.png,'base64').toString()).frame),[1,3]);
const cancelBatch=await scenario('granted',[first],['cancel']);assert(cancelBatch.reply.snip.cancelled);
const eight=await scenario('granted',[first,...Array(7).fill(next)],Array(7).fill('next'));assert.equal(eight.reply.snip.snips.length,8);assert.equal(eight.sourceCalls,8);
console.log('PASS: floating toolbar next, undo, done, cancel, capture order and eight-image limit (simulated desktop)');

for(const [width,height,scaleFactor,physicalWidth,physicalHeight] of [[1920,1080,1,1920,1080],[1920,1080,2,3840,2160],[2560,1440,2,5120,2880],[3840,2160,2,6000,3375]]){
 const display={id:1,size:{width,height},bounds:{x:-width,y:0,width,height},workArea:{x:-width,y:0,width,height},scaleFactor};
 const r=await scenario('granted','ruru-snip:done:0.25,0.25,0.5,0.5',[],{display,thumbnail:{width:physicalWidth,height:physicalHeight}});
 assert.equal(r.reply.snip.width,Math.round(physicalWidth*.5));
 assert.equal(r.reply.snip.dpi,Math.round(Math.min(400,Math.max(100,144*r.reply.snip.width/(width*.5)))));
 assert.equal(r.requests[0].width,Math.min(6000,Math.max(1920,width*scaleFactor)));
}
console.log('PASS: Full HD, Retina 4K, native 5K, bounded 8K, negative monitor origin and DPI from actual captured pixels');
