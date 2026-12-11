// Isolated 4.1 acceptance: real database indexing and settings; simulated screen
// captures exercise the UI transport without reading the user's desktop.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

const option=(name,fallback)=>{const i=process.argv.indexOf(name);return i<0?fallback:process.argv[i+1];};
const root=path.resolve(option('--app-root',path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..')));
const nodeBin=option('--node-bin',process.execPath);
const home=fs.mkdtempSync(path.join(os.tmpdir(),'ruru-41-check-'));
fs.mkdirSync(path.join(home,'Documents'));
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
const port=await new Promise(resolve=>{const s=net.createServer();s.listen(0,'127.0.0.1',()=>{const p=s.address().port;s.close(()=>resolve(p));});});
const base=`http://127.0.0.1:${port}`;
const server=spawn(nodeBin,[path.join(root,'src/server/main.ts')],{cwd:root,env:{...process.env,HOME:home,USERPROFILE:home,LOCALAPPDATA:path.join(home,'Local'),APPDATA:path.join(home,'Roaming'),KNIGHTBASE_PORT:String(port)},stdio:['ignore','pipe','pipe']});
let serverLog='',browser;
server.stdout.on('data',d=>serverLog+=d);server.stderr.on('data',d=>serverLog+=d);
async function req(method,url,body){const r=await fetch(base+url,{method,headers:body?{'Content-Type':'application/json'}:{},body:body?JSON.stringify(body):undefined,signal:AbortSignal.timeout(20000)});assert(r.ok,`${method} ${url}: ${await (!r.ok?r.text():Promise.resolve(''))}`);return r.json();}
async function until(fn,label){const end=Date.now()+20000;while(Date.now()<end){if(await fn())return;await sleep(50);}throw Error('Timed out: '+label);}
async function jobs(){await until(async()=>{const l=await req('GET','/api/library');const bad=l.jobs.find(j=>j.status==='error');assert(!bad,JSON.stringify(bad));return !l.jobs.some(j=>j.status==='running');},'database jobs');}
try{
 await until(async()=>{try{return Boolean(await req('GET','/api/version'));}catch{return false;}},'server');
 await req('PUT','/api/settings',{language:'en',onlineLookups:false,watchLive:false,updateCheck:false,animationMs:0,ui:{windows:'tabs',guide:{off:true},library:{welcomeOff:true},releaseNotesOff:true}});
 const pgn=path.join(home,'index-check.pgn');
 fs.writeFileSync(pgn,'[Event "Index acceptance"]\n[White "Alpha"]\n[Black "Beta"]\n[Result "*"]\n\n1.e4 e5 2.Nf3 Nc6 3.Bb5 a6 *\n');
 const id=(await req('POST','/api/library/open',{path:pgn})).opened[0].entry.id;
 await jobs();
 for(const maxPly of [24,120,400]){
  await req('POST',`/api/library/${id}/reindex`,{maxPly});await jobs();
  const info=await req('GET',`/api/db/${id}/info`);assert.equal(info.index.maxPly,maxPly);assert(info.index.entries>0);
 }
 console.log('PASS: real temporary database reindexes at 24, 120 and 400 plies');
 browser=await chromium.launch({channel:'chrome',headless:true});
 const page=await browser.newPage({viewport:{width:1440,height:1000}});page.setDefaultTimeout(8000);
 const errors=[];page.on('pageerror',e=>errors.push(e.message));
 await page.route('**/api/window/caps',r=>r.fulfill({json:{caps:['screen-snip']}}));
 let captures=[],uploaded,hold=false,release,delivered=false,needsReview=false,lowResolution=false,scoreRecovered=false,needsPosition=false,commentMoveReferences=0;
 await page.route('**/api/window/screen-snip',r=>r.fulfill({json:{snips:captures}}));
 let resultGame={title:'Screen acceptance',white:'Alpha',black:'Beta',moves:3,pgn:'[Event \"Screen acceptance\"]\n[Result \"*\"]\n\n1.e4 e5 2.Nf3 *'};
 await page.route('**/api/book/snip-import',async r=>{uploaded=r.request().postDataJSON();if(hold)await new Promise(resolve=>release=resolve);await r.fulfill({json:{games:needsPosition?[]:[resultGame,{...resultGame,title:'Second capture'}],recognition:{review:needsReview,unplaced:needsReview?2:0,lowResolution,scoreRecovered,needsPosition,commentMoveReferences}}});delivered=true;});
 await page.goto(base);
 captures=await page.evaluate(()=>['#fff','#ddd'].map(color=>{const c=document.createElement('canvas');c.width=320;c.height=200;const x=c.getContext('2d');x.fillStyle=color;x.fillRect(0,0,320,200);return {png:c.toDataURL('image/png').split(',')[1],width:320,height:200,dpi:144};}));
 await page.getByRole('button',{name:'Settings',exact:true}).click();
 await page.locator('.settings-nav').waitFor();
 assert.equal(await page.locator('.settings-nav button').count(),9);
 const zoom=page.locator('#set-appearance select').filter({has:page.locator('option[value="125"]')});
 await zoom.selectOption('125');
 await page.locator('section.window.active').getByRole('button',{name:'Save',exact:true}).click();
 await until(async()=>(await req('GET','/api/settings')).ui.uiZoom===125,'saved UI zoom');
 const shots=process.argv.find(a=>a.startsWith('--screenshots='))?.slice(14);
 if(shots){fs.mkdirSync(shots,{recursive:true});await page.screenshot({path:path.join(shots,'settings.png')});}
 console.log('PASS: nine settings categories and persistent UI zoom');
 await page.getByRole('button',{name:'Screen snip',exact:true}).click();
 const modal=page.locator('.screen-snip-modal');await modal.waitFor();
 assert.equal(await modal.locator('.screen-snip-thumb').count(),2);
 await modal.getByRole('button',{name:'Moves -> Board',exact:true}).click();
 await modal.locator('.screen-snip-games').waitFor();
 assert.equal(uploaded.source,'screen');assert.equal(uploaded.movesOnly,undefined);
 assert.deepEqual(uploaded.snips,captures.map((s,i)=>({page:i+1,png:s.png,dpi:s.dpi})),'capture bytes, order and DPI must reach the unchanged reader');
 if(shots)await page.screenshot({path:path.join(shots,'screen-snip.png')});
 await modal.locator('.screen-snip-game-row').first().getByRole('button',{name:'Open',exact:true}).click();
 await page.locator('section.window.active svg.board').waitFor();
 assert.deepEqual(errors,[]);
 console.log('PASS: two captured images pass unchanged to the existing reader and its PGN opens on the board');
 // A response arriving after cancellation must never overwrite a later capture.
 hold=true;delivered=false;
 await page.getByRole('button',{name:'Screen snip',exact:true}).click();await modal.waitFor();
 await modal.getByRole('checkbox',{name:'Moves only (no comments)',exact:true}).check();
 await modal.getByRole('button',{name:'Moves -> Board',exact:true}).click();
 await until(()=>Boolean(release),'deferred import');assert.equal(uploaded.movesOnly,true);
 await page.getByRole('dialog').filter({has:modal}).getByRole('button',{name:'Close',exact:true}).first().click();
 await page.getByRole('button',{name:'Screen snip',exact:true}).click();await modal.waitFor();
 release();await until(()=>delivered,'late response delivered');
 await page.waitForTimeout(100);
 assert(await modal.isVisible(),'late import must not close the new capture');
 assert.equal(await modal.locator('.screen-snip-games').count(),0,'late results must not populate the new capture');
 hold=false;needsReview=true;
 await modal.getByRole('button',{name:'Moves -> Board',exact:true}).click();
 await modal.getByText('Recognition needs review', {exact:false}).waitFor();
 assert(await modal.locator('.screen-snip-games').isVisible());assert.deepEqual(errors,[]);
 console.log('PASS: both checkbox states, cancelled/late response isolation and explicit review for incomplete recognition');
 lowResolution=true;
 await modal.getByRole('button',{name:'Moves -> Board',exact:true}).click();
 await modal.getByText('The captured text is very small.',{exact:false}).waitFor();
 assert(await modal.locator('.screen-snip-games').isVisible());
 console.log('PASS: low-resolution recognition stays in review and recommends zooming the source document');
 lowResolution=false;scoreRecovered=true;
 await modal.getByRole('button',{name:'Moves -> Board',exact:true}).click();
 await modal.getByText('The score was recovered from the capture.',{exact:false}).waitFor();
 assert(await modal.locator('.screen-snip-games').isVisible());
 console.log('PASS: recovered score requires checking moves and captures against the source');
 scoreRecovered=false;needsPosition=true;
 await modal.getByRole('button',{name:'Moves -> Board',exact:true}).click();
 await modal.getByText('The snip starts in the middle of a game.',{exact:false}).waitFor();
 console.log('PASS: missing position prompts for the preceding diagram or board position');
 needsPosition=false;lowResolution=true;
 await modal.getByRole('button',{name:'Moves -> Board',exact:true}).click();
 await modal.getByText('The captured text is very small.',{exact:false}).waitFor();
 console.log('PASS: low-resolution results remain visibly reviewable');
 lowResolution=false;commentMoveReferences=2;
 await modal.getByRole('checkbox',{name:'Moves only (no comments)',exact:true}).uncheck();
 await modal.getByRole('button',{name:'Moves -> Board',exact:true}).click();
 await modal.getByText('Some moves remain in comments.',{exact:false}).waitFor();
 await modal.getByRole('checkbox',{name:'Moves only (no comments)',exact:true}).check();
 await modal.getByRole('button',{name:'Moves -> Board',exact:true}).click();
 await modal.getByText('Some move references were in comments',{exact:false}).waitFor();
 console.log('PASS: non-clickable comment moves are explicitly identified in both checkbox states');
 // A numbered comment line is playable only from its actual position.
 resultGame={title:'Comment interaction',white:'Alpha',black:'Beta',moves:2,pgn:option('--comment-pgn','') ? fs.readFileSync(option('--comment-pgn',''),'utf8') : '[Event \"Comment interaction\"]\n[Result \"*\"]\n\n1.e4 e5 2.Nf3 Nc6 {Falls Weiß mit 3. Sxe5erobern will, folgt 3...., Sxe5.} *'};
 await modal.getByRole('checkbox',{name:'Moves only (no comments)',exact:true}).uncheck();
 await modal.getByRole('button',{name:'Moves -> Board',exact:true}).click();
 await modal.locator('.screen-snip-game-row').first().getByRole('button',{name:'Open',exact:true}).click();
 const notation=page.locator('section.window.active .notation');
 const firstRef=notation.locator('.comment-move-ref').filter({hasText:'3. Sxe5'});await firstRef.waitFor();
 assert.equal(await notation.locator('.comment-move-ref').count(),1);
 assert.equal(await notation.locator('.move[data-node-id]').count(),4);
 await firstRef.click();
 await until(async()=>(await page.locator('section.window.active svg.board').getAttribute('aria-label'))?.includes('r1bqkbnr/pppp1ppp/2n5/4N3/4P3/8/PPPP1PPP/RNBQKB1R b KQkq - 0 3'),'white comment move on board');
 const whiteId=await notation.locator('.move.current').getAttribute('data-node-id');
 assert((await notation.locator('.move.current .san').innerText()).includes('xe5'));
 const secondRef=notation.locator('.comment-move-ref').filter({hasText:'3...., Sxe5'});await secondRef.waitFor();
 await secondRef.click();
 await until(async()=>(await page.locator('section.window.active svg.board').getAttribute('aria-label'))?.includes('r1bqkbnr/pppp1ppp/8/4n3/4P3/8/PPPP1PPP/RNBQKB1R w KQkq - 0 4'),'black comment move on board');
 const blackId=await notation.locator('.move.current').getAttribute('data-node-id');
 assert(whiteId&&blackId&&whiteId!==blackId);
 assert((await notation.locator('.move.current .san').innerText()).includes('xe5'));
 assert.deepEqual(errors,[]);
 console.log('PASS: numbered German comment moves become playable in sequence without guessing missing moves');


}catch(e){console.error(serverLog);throw e;}finally{
 await browser?.close();server.kill();
 await new Promise(resolve=>server.exitCode!==null?resolve():server.once('exit',resolve));
 fs.rmSync(home,{recursive:true,force:true});
}
