// Browser integration test with an in-memory board/engine. No personal files or hardware.
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { Router } from '../src/server/http.ts';
import { registerEBoard } from '../src/server/boards/service.ts';
import { checksum, encodeCommand, ledCommand } from '../src/server/boards/chesslink.ts';
import { chessnutLedCommand } from '../src/server/boards/chessnut.ts';
import { Position, START_FEN } from '../src/core/chess.ts';
import { snipPdf } from '../src/server/books/snip.ts';

import { parseGames } from '../src/core/pgn.ts';
const useAir=false;
const de=process.argv.includes('de');
const saved=[];
const databases=[{id:'ref',kind:'user',name:'Reference',games:3},{id:'mine',kind:'mygames',name:'My Games',games:0},{id:'other',kind:'user',name:'Test library',games:0},{id:'book',kind:'user',origin:'book',name:'Test book',games:10}];
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
function frame(fen) {
  const text = 's' + fen.split(' ')[0].replace(/[1-8]/g, (n) => '.'.repeat(Number(n))).replaceAll('/', '');
  return text + checksum(text);
}
function chessnutFrame(fen) {
  const map={'.':0,q:1,k:2,b:3,p:4,n:5,R:6,P:7,r:8,B:9,N:10,Q:11,K:12};
  const cells=[...fen.split(' ')[0]].flatMap(c=>c==='/'?[]:/[1-8]/.test(c)?Array(Number(c)).fill('.'): [c]);
  const b=Buffer.alloc(34);b[0]=1;b[1]=0x20;
  for(let r=0;r<8;r++)for(let f=0;f<8;f++){const col=7-f,i=2+Math.floor((r*8+col)/2),v=map[cells[r*8+f]];if(col%2===0)b[i]|=v;else b[i]|=v<<4;}
  return b.toString('hex');
}
class FakeBoard {
  boardType = 'chesslink';
  interval = null;
  sent = [];
  physicalFen = START_FEN;
  receive = () => {};
  start(message) { this.receive = message; }
  send(m) {
    this.sent.push(m);
    if (m.op === 'ports') this.receive({ type: 'ports', ports: ['/dev/cu.usbserial-simulated'] });
    if (m.op === 'connect') { this.boardType=m.board??'chesslink'; this.receive({ type: 'connected', name: this.boardType==='chessnut-air'?'Simulated Chessnut Air':'Simulated ChessLink' }); this.position(START_FEN); if(this.boardType==='chessnut-air')this.interval=setInterval(()=>this.position(this.physicalFen),150); }
    if (m.op === 'write' && m.hex === encodeCommand('S').toString('hex')) this.position(this.physicalFen);
    if (m.op === 'scan') this.receive({ type: 'scan', count: 1 });
  }
  close() {if(this.interval)clearInterval(this.interval);this.interval=null;}
  position(fen) { this.physicalFen = fen; this.receive({ type: 'data', hex: this.boardType==='chessnut-air'?chessnutFrame(fen):Buffer.from(frame(fen)).toString('hex') }); }
}
const router = new Router(); router.staticDir = path.join(root, 'dist/web');
const inputEvents = [], broadcast = router.broadcast.bind(router);
router.broadcast = (type, data) => { if (type === 'eboardInput') inputEvents.push(data); broadcast(type, data); };
const fake = new FakeBoard(); const board = registerEBoard(router, () => fake);
const settings = { language: de?'de':'en', databasesDir: '', engines: [{ id: 'test', name: 'Test engine', path: '', options: {} }], defaultEngine: 'test',
  boardTheme: 'classic', pieceSet: 'cburnett', showCoordinates: true, animationMs: 0, onlineLookups: false, watchLive: false, updateCheck: false,
  ui: { referenceDb:'ref', lastSaveDb:'other', windows: 'tabs', guide: { off: true }, library: { welcomeOff: true }, releaseNotesOff: true, sound: { on: false } } };
router.get('/api/settings', () => settings);
router.put('/api/settings', (r) => Object.assign(settings, r.body));
router.put('/api/settings/ui', (r) => { Object.assign(settings.ui, r.body); return settings; });
router.get('/api/library', () => ({ databases, jobs: [] }));
router.get('/api/version', () => ({ name: 'KnightBase', version: '3.3.0', node: process.version, links: {} }));
router.get('/api/lc0', () => ({ state: null, leela: 'test', maia: [{ id: 'test', elo: 1100 }], bytes: 0, version: 'test', net: 'test' }));
router.get('/api/engines/:id/options', () => ({ options: [] }));
let pendingEngine;
router.post('/api/engine/move', () => new Promise((resolve) => { pendingEngine = resolve; }));
router.post('/api/window/asked', () => ({}));
router.post('/api/game-number', () => ({ n: 1 }));
router.post('/api/db/:id/games',req=>{
  const parsed=parseGames(req.body.pgn);
  assert.equal(parsed.length,1);assert.ok(!parsed[0].error);
  saved.push({db:req.params.id,game:parsed[0].game});
  return {ids:[saved.length]};
});
const pdfFen = '4k3/8/8/8/8/8/8/4K2R w K - 0 1';
router.post('/api/book/page-diagrams', async (req) => {
  const chunks = [];
  for await (const chunk of req.raw) chunks.push(chunk);
  const png = Buffer.concat(chunks), w = png.readUInt32BE(16), h = png.readUInt32BE(20);
  // Recognition is simulated; the browser renders the actual PDF through its packaged worker.
  return { w, h, diagrams: [{ box: { x: w / 8, y: h / 8, w: w / 2, h: h / 2 }, fen: pdfFen, valid: true, source: 'shapes' }] };
}, { stream: true });
const server = await router.listen(0, '127.0.0.1');
const base = `http://127.0.0.1:${server.address().port}`;
let browser;
const wait = async (predicate, label) => {
  const end = Date.now() + 8000;
  while (!predicate()) { if (Date.now() > end) throw new Error(`Timed out: ${label}`); await new Promise((resolve) => setTimeout(resolve, 25)); }
};
try {
  browser = await chromium.launch({ channel: process.env.EBOARD_BROWSER ?? 'chrome', headless: true });
  const page = await browser.newPage({ viewport: { width: 1400, height: 1000 } });
  const errors = []; page.on('pageerror', (e) => errors.push(e.message)); page.on('dialog', (d) => d.accept());
  page.setDefaultTimeout(8000);
  await page.goto(base);
  await page.locator('[data-guide="tab-bots"]').click();

  const button = name => page.getByRole('button',{name,exact:true}).filter({visible:true});
  await page.locator('.bot-card').filter({ hasText: de?'Eigene Einstellungen':'Custom settings' }).click();
  await page.locator('.bots-start').click();
  const question=page.getByRole('dialog',{name:de?'Partie speichern?':'Save this game?'});
  const resign=async()=>{await page.locator('.play-actions .btn-danger').click();await question.waitFor()};
  await resign();
  assert.equal(saved.length,0);
  assert.equal(await question.locator('[aria-selected="true"]').innerText().then(x=>x.split('\n')[0]),'My Games');
  assert.equal(await question.getByRole('option').count(),2);
  await question.getByRole('button',{name:de?'Nein':'No',exact:true}).click();
  await question.waitFor({state:'hidden'});
  assert.equal(saved.length,0);
  await button(de?'In Datenbank speichern':'Save to database').click();
  await question.getByRole('option').filter({hasText:'Test library'}).click();
  await question.getByRole('button',{name:de?'Speichern':'Save',exact:true}).click();
  await question.waitFor({state:'hidden'});
  assert.equal(saved.length,1);
  assert.equal(saved[0].db,'other');
  assert.equal(saved[0].game.headers.Result,'0-1');
  await page.locator('.play-over').getByText(/Test library/).waitFor();
  assert.equal(await button(de?'In Datenbank speichern':'Save to database').count(),0);
  await page.locator('.play-over-actions button').nth(1).click();
  await page.locator('.bots-main').waitFor();
  await resign();
  assert.equal(await question.locator('[aria-selected="true"]').innerText().then(x=>x.split('\n')[0]),'My Games');
  await question.getByRole('button',{name:de?'Speichern':'Save',exact:true}).click();
  await question.waitFor({state:'hidden'});
  assert.equal(saved.length,2);
  assert.equal(saved[1].db,'mine');
  assert.deepEqual(errors,[]);
  console.log('PASS',de?'DE':'EN','offer, decline, reopen, choose database, save exactly once, fresh prompt after rematch');
}finally{board.disconnect();await browser?.close();server.closeAllConnections();server.close();}
