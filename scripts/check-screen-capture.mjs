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
async function scenario(permission,selection){
 const wins=[],crops=[],errors=[];let sourceCalls=0;
 const main={visible:true,isVisible(){return this.visible;},isDestroyed:()=>false,hide(){this.visible=false;},show(){this.visible=true;},focus(){},isMinimized:()=>false};
 const display={id:1,size:{width:800,height:600},bounds:{x:0,y:0,width:800,height:600},workArea:{x:0,y:0,width:800,height:600},scaleFactor:2};
 class Window extends EventEmitter{
  constructor(){super();this.dead=false;this.webContents=new EventEmitter();this.webContents.setZoomFactor=()=>{};wins.push(this);}
  static getFocusedWindow(){return main;}
  static getAllWindows(){return [main,...wins];}
  isDestroyed(){return this.dead;}isVisible(){return false;}
  destroy(){this.dead=true;this.emit('closed');}
  setBounds(){}setAlwaysOnTop(){}show(){}focus(){}
  async loadFile(){queueMicrotask(()=>{this.emit('ready-to-show');this.emit('page-title-updated',{preventDefault(){}},selection);});}
 }
 const thumb={isEmpty:()=>false,getSize:()=>({width:1600,height:1200}),toPNG:()=>Buffer.from('simulated-screen'),crop(rect){crops.push(rect);return {getSize:()=>({width:rect.width,height:rect.height}),toPNG:()=>Buffer.from(JSON.stringify(rect))};}};
 const context=vm.createContext({BrowserWindow:Window,desktopCapturer:{async getSources(){sourceCalls++;return [{display_id:'1',thumbnail:thumb}];}},screen:{getAllDisplays:()=>[display],getCursorScreenPoint:()=>({x:1,y:1}),getDisplayNearestPoint:()=>display},systemPreferences:{getMediaAccessStatus:()=>permission},session:{fromPartition:()=>({webRequest:{onBeforeRequest(){}}})},process:{platform:'darwin'},fs,os,path,Buffer,setTimeout:fn=>setTimeout(fn,0),logElectronError:(_label,e)=>errors.push(e)});
 vm.runInContext(captureCode+'\nglobalThis.capture=captureScreenSnip;',context);
 let reply;await context.capture({id:'acceptance',lang:'en'},r=>reply=r);
 assert.deepEqual(errors,[]);assert(main.visible,'original window must be restored');assert(wins.every(w=>w.dead),'all overlay windows must close');
 return {reply,crops,sourceCalls};
}
const denied=await scenario('denied','');assert.equal(denied.reply.snip.error,'screen-permission');assert.equal(denied.sourceCalls,0);
const cancelled=await scenario('granted','ruru-snip:cancel');assert(cancelled.reply.snip.cancelled);assert.equal(cancelled.crops.length,0);
const retina=await scenario('granted','ruru-snip:done:0.25,0.1,0.5,0.5');
assert.deepEqual(JSON.parse(JSON.stringify(retina.crops)),[{x:400,y:120,width:800,height:600}]);
assert.equal(retina.reply.snip.width,800);assert.equal(retina.reply.snip.height,600);assert.equal(retina.reply.snip.dpi,288);
console.log('PASS: capture permission denial, cancellation, Retina crop coordinates, DPI and window cleanup (simulated desktop)');
