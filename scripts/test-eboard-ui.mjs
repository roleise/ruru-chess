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

const useAir=process.argv.includes('--chessnut');
const bluetooth = process.argv.includes('--bluetooth');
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
const settings = { language: 'en', databasesDir: '', engines: [{ id: 'test', name: 'Test engine', path: '', options: {} }], defaultEngine: 'test',
  boardTheme: 'classic', pieceSet: 'cburnett', showCoordinates: true, animationMs: 0, onlineLookups: false, watchLive: false, updateCheck: false,
  ui: { windows: 'tabs', guide: { off: true }, library: { welcomeOff: true }, releaseNotesOff: true, sound: { on: false } } };
router.get('/api/settings', () => settings);
router.put('/api/settings', (r) => Object.assign(settings, r.body));
router.put('/api/settings/ui', (r) => { Object.assign(settings.ui, r.body); return settings; });
router.get('/api/library', () => ({ databases: [], jobs: [] }));
router.get('/api/version', () => ({ name: 'KnightBase', version: '3.3.0', node: process.version, links: {} }));
router.get('/api/lc0', () => ({ state: null, leela: 'test', maia: [{ id: 'test', elo: 1100 }], bytes: 0, version: 'test', net: 'test' }));
router.get('/api/engines/:id/options', () => ({ options: [] }));
let pendingEngine;
router.post('/api/engine/move', () => new Promise((resolve) => { pendingEngine = resolve; }));
router.post('/api/window/asked', () => ({}));
router.post('/api/game-number', () => ({ n: 1 }));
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
  await page.locator('[data-guide="tab-friend"]').click();
  await page.locator('.imp-card.is-bots').click();
  // The connection control is on the playing board in 5.0.
  await page.locator('.bots-engines button').last().click();
  await page.locator('.bots-setup').getByRole('button', { name: 'White', exact: true }).click();
  await page.locator('.bots-start').click();
  await page.getByRole('button', { name: 'Connect board', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Connect board', exact: true });
  await dialog.getByLabel('Board', {exact:true}).selectOption('chessnut-air');
  assert.equal(await dialog.getByLabel('Connection', {exact:true}).inputValue(),'bluetooth');
  assert(await dialog.getByLabel('Connection', {exact:true}).locator('option[value="usb"]').isDisabled());
  await dialog.getByRole('button',{name:'Scan Bluetooth for diagnostics',exact:true}).click();
  assert(fake.sent.some(m=>m.op==='scan'&&m.board==='chessnut-air'));
  await dialog.getByRole('button', {name:'Connect',exact:true}).click();
  await dialog.getByText('Connected: Simulated Chessnut Air').waitFor();
  assert(fake.sent.some(m=>m.op==='write'&&m.hex==='210100'),'Air init must use Chessnut protocol');
  await dialog.getByRole('button', {name:'Disconnect',exact:true}).click();
  await dialog.getByRole('button', {name:'Close',exact:true}).last().click();
  await page.getByRole('button',{name:'Connect board',exact:true}).click();
  assert.equal(await dialog.getByLabel('Board',{exact:true}).inputValue(),'chessnut-air');
  assert.equal(await dialog.getByLabel('Connection',{exact:true}).inputValue(),'bluetooth');
  await dialog.getByLabel('Board', {exact:true}).selectOption(useAir?'chessnut-air':'chesslink');
  if(!useAir)await dialog.getByLabel('Connection', {exact:true}).selectOption(bluetooth ? 'bluetooth' : 'usb');
  await dialog.getByRole('button', { name: 'Connect', exact: true }).click();
  await dialog.getByText(useAir?'Connected: Simulated Chessnut Air':'Connected: Simulated ChessLink').waitFor();
  const screenshot = process.argv.find((arg) => arg.startsWith('--screenshot='))?.slice('--screenshot='.length);
  if (screenshot) await page.screenshot({ path: screenshot });
  await dialog.getByRole('button', { name: 'Close', exact: true }).last().click();
  await page.getByRole('button', { name: 'All opponents', exact: true }).click();
  await page.locator('.bots-setup').waitFor();
  await wait(() => !board.session.owner, 'previous game released the board');
  await page.locator('.bots-engines button').last().click();
  await page.locator('.bots-setup').getByRole('button', { name: 'Black', exact: true }).click();
  const misplacedStart = Position.fromFen(START_FEN); misplacedStart.makeMove(misplacedStart.parseUci('b1c3'));
  fake.position(misplacedStart.fen());
  const setupLeds = Buffer.from(useAir?chessnutLedCommand(['c3','b1'],false):encodeCommand(ledCommand(['c3', 'b1'], false))).toString('hex');
  const setupWrites = () => fake.sent.filter((m) => m.op === 'write' && m.hex === setupLeds).length;
  const beforeSetup = setupWrites();
  await page.locator('.bots-start').click();
  await wait(() => setupWrites() > beforeSetup, 'initial setup guidance while bot waits');
  assert.equal(pendingEngine, undefined, 'bot must wait for correct physical starting setup');
  fake.position(START_FEN);
  await wait(() => Boolean(pendingEngine), 'first bot move starts after setup matches');
  pendingEngine({ bestmove: 'e2e4', line: null });
  await wait(() => board.session.fen === (() => { const p = Position.fromFen(START_FEN); p.makeMove(p.parseUci('e2e4')); return p.fen(); })(), 'first bot move accepted');
  await page.getByRole('button', { name: 'All opponents', exact: true }).click();
  await page.locator('.bots-setup').waitFor();
  pendingEngine = undefined; fake.position(START_FEN);
  await page.locator('.bots-setup').getByRole('button', { name: 'White', exact: true }).click();
  await page.locator('.bots-start').click();
  await page.locator('.bots-main').waitFor();
  await wait(() => board.session.owner && board.session.canMove, 'game owns board');
  const pos = Position.fromFen(START_FEN); pos.makeMove(pos.parseUci('e2e4')); const e4 = pos.fen();
  if (bluetooth) {
    const intermediate = Position.fromFen(START_FEN);
    intermediate.makeMove(intermediate.parseUci('e2e3'));
    fake.position(intermediate.fen());
    fake.position(intermediate.fen());
    assert.equal(pendingEngine, undefined, 'an intermediate square must not start the engine');
  }
  fake.position(e4);
  await wait(() => board.session.fen === e4 && pendingEngine, 'physical e4 updates game and requests engine');
  const enginePos = Position.fromFen(e4), move = enginePos.legalMoves()[0], uci = enginePos.moveToUci(move);
  enginePos.makeMove(move);
  pendingEngine({ bestmove: uci, line: null });
  await wait(() => board.session.fen === enginePos.fen() && board.session.canMove, 'bot reply updates expected physical position');
  const botLeds = Buffer.from(useAir?chessnutLedCommand([uci.slice(0,2),uci.slice(2,4)],false):encodeCommand(ledCommand([uci.slice(0, 2), uci.slice(2, 4)], false))).toString('hex');
  assert(fake.sent.some((m) => m.op === 'write' && m.hex === botLeds), 'bot origin and destination LEDs');
  if (!process.argv.includes('--skip-bot-frame')) {
    fake.position(enginePos.fen());
    await wait(() => board.session.synchronized, 'physical bot reply only synchronizes');
    assert.equal(fake.sent.at(-1).hex, Buffer.from(useAir?chessnutLedCommand([],false):encodeCommand('X')).toString('hex'), 'matching bot reply clears LEDs');
  }
  const another = Position.fromFen(enginePos.fen()); another.makeMove(another.legalMoves()[0]);
  const beforeReply = inputEvents.length;
  fake.position(another.fen());
  await wait(() => board.session.fen === another.fen(), 'second physical user move');
  assert.equal(inputEvents.length, beforeReply + 1, 'one user move, never a second bot move');
  fake.position(START_FEN);
  await wait(() => board.session.fen === START_FEN, 'physical takeback follows game undo policy');
  assert.equal(inputEvents.at(-1).steps, 3, 'multi-ply physical takeback');
  const nextButton = page.locator('.bots-nav button').nth(2);
  await nextButton.click();
  const gameBoard = page.locator('.bots-game svg.board:visible, .bots svg.board:visible').first();
  assert((await gameBoard.getAttribute('aria-label')).includes(START_FEN), 'forward replayed a withdrawn move');
  await page.locator('[data-guide="tab-library"]').click();
  await wait(() => !board.session.owner, 'hidden game releases board');
  assert.equal(board.state.phase, 'connected');
  await page.locator('[data-guide="tab-friend"]').click();
  await wait(() => Boolean(board.session.owner), 'game reattaches');
  await page.getByRole('button', { name: 'Board connected', exact: true }).click();
  await dialog.getByRole('button', { name: 'Copy diagnostic report', exact: true }).click();
  assert.match(await dialog.getByRole('textbox', { name: 'Diagnostic report' }).inputValue(), /"verification": "none"/);
  await dialog.getByRole('button', { name: 'Synchronize current position', exact: true }).click();
  const imported = '4k3/8/8/8/8/8/8/R3K2R w - - 0 1';
  fake.position(imported);
  await dialog.getByRole('button', { name: 'Import physical position', exact: true }).click();
  await wait(() => board.session.fen.split(' ')[0] === imported.split(' ')[0], 'physical setup opens separate analysis board');
  assert.equal(board.session.fen.split(' ')[2], 'KQ', 'possible castling rights retained');
  const analysisFen = board.session.fen;
  const manual = Position.fromFen(analysisFen); manual.makeMove(manual.parseUci('a1a2'));
  fake.position(manual.fen());
  await wait(() => board.session.fen === manual.fen(), 'physical move enters analysis PGN');
  fake.position(analysisFen);
  await wait(() => board.session.fen === analysisFen, 'physical analysis takeback preserves continuation');

  const analysisOwner = board.session.owner;
  await page.getByTitle('PDF book next to the board (digital or scanned)', { exact: true }).click();
  const pdfPanel = page.locator('.bw-pdf');
  const pdf = snipPdf([{ img: { w: 400, h: 400, px: new Uint8Array(400 * 400).fill(255) }, dpi: 100 }]);
  await pdfPanel.locator('input[type="file"]').setInputFiles({ name: 'board-sync.pdf', mimeType: 'application/pdf', buffer: pdf });
  await pdfPanel.locator('canvas[aria-label="Page 1 of 1"]').waitFor();
  await pdfPanel.getByRole('button', { name: 'Diagrams', exact: true }).click();
  await pdfPanel.getByTitle('Set up this position on the board', { exact: true }).click();
  await pdfPanel.getByRole('menuitem', { name: 'White to move', exact: true }).click();
  await wait(() => board.session.fen === pdfFen, 'PDF diagram resets expected physical position');
  assert.equal(board.session.owner, analysisOwner, 'PDF study keeps the active analysis board owner');
  assert.equal(board.session.synchronized, false, 'old physical setup cannot count as a PDF move');
  fake.position(pdfFen);
  await wait(() => board.session.synchronized, 'physical board synchronizes to PDF setup');
  const pdfMove = Position.fromFen(pdfFen); pdfMove.makeMove(pdfMove.parseUci('h1h2'));
  fake.position(pdfMove.fen());
  await wait(() => board.session.fen === pdfMove.fen(), 'physical move enters PDF study position');
  fake.position(pdfFen);
  await wait(() => board.session.fen === pdfFen, 'physical takeback works in PDF study');
  await pdfPanel.getByTitle('Close the book', { exact: true }).click();
  await page.getByRole('button', { name: 'Board connected', exact: true }).filter({ visible: true }).click();
  await dialog.getByRole('button', { name: 'Disconnect', exact: true }).click();
  await wait(() => board.state.phase === 'disconnected', 'dialog disconnects shared transport');
  await page.keyboard.press('Escape');
  await dialog.waitFor({ state: 'hidden' });
  assert.deepEqual(errors, []);
  console.log(`PASS ${useAir?'Chessnut Air':'ChessLink'}: board selection, bots, LEDs, takebacks, ownership, setup import, PDF worker rendering and PDF-study board synchronization (simulated)`);
} finally {
  board.disconnect(); await browser?.close(); server.closeAllConnections(); server.close();
}
