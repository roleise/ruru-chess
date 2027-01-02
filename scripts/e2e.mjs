// UI end-to-end checks before each release: `npm run e2e` (run `vite build` first, then this).
// Like smoke.mjs: dedicated server on a free port with a temporary home directory (USERPROFILE / APPDATA /
// LOCALAPPDATA on Windows, HOME / XDG_DATA_HOME / XDG_CONFIG_HOME on Linux / macOS), so it never touches the
// user's server (4747), databases, or settings.
// The UI (dist/web) launches headless via playwright-core using an installed browser (no download):
// Microsoft Edge, otherwise Google Chrome, otherwise whatever findChromium finds (Chromium on Linux, etc.).
// Everything in tabs, with no onboarding wizard and no piece animations; no blind sleeps:
// each step waits for a condition (element, board FEN, server response).
// At the end, stops the server and deletes the temporary directory.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { fakeEngine, voiceArgs, voiceChecks } from './e2e-voice.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'knightbase-e2e-'));
const docs = path.join(home, 'Documents');
fs.mkdirSync(docs, { recursive: true });
const scanPack = path.join(home, 'scanpack');

const DB_NAME = 'Δοκιμή e2e';
const PGN = `[Event "Smoke"]
[Site "Moscow"]
[Date "1985.10.15"]
[Round "1"]
[White "Kasparov, Garry"]
[Black "Karpov, Anatoly"]
[Result "1-0"]

1. e4 e5 2. Nf3 (2. f4 exf4) 2... Nc6 {σχόλιο} 3. Bb5 a6! 1-0

[Event "Smoke"]
[Site "Moscow"]
[Date "1985.10.16"]
[Round "2"]
[White "Karpov, Anatoly"]
[Black "Kasparov, Garry"]
[Result "1/2-1/2"]

1. d4 d5 2. c4 1/2-1/2

[Event "Πρωτάθλημα"]
[Site "Αθήνα"]
[Date "2020.01.01"]
[Round "1"]
[White "Μπανίκας, Χρήστος"]
[Black "Kasparov, Garry"]
[Result "*"]
[SetUp "1"]
[FEN "4k3/8/8/8/8/8/8/4K2R w K - 0 1"]

1. O-O Kd7 *

[Event "Ανοιχτό"]
[Site "Θεσσαλονίκη"]
[Date "2021.05.05"]
[Round "3"]
[White "Anand, Viswanathan"]
[Black "Μπανίκας, Χρήστος"]
[Result "1/2-1/2"]

1. e4 e5 2. Nf3 Nf6 1/2-1/2
`;

const FEN = {
  pasted: 'rnbqkbnr/1ppp1ppp/p7/1B2p3/4P3/8/PPPP1PPP/RNBQK1NR w KQkq - 0 3',
  start: 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1',
  e4e5: 'rnbqkbnr/pppp1ppp/8/4p3/4P3/8/PPPP1PPP/RNBQKBNR w KQkq - 0 2',
  nf3: 'rnbqkbnr/pppp1ppp/8/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R b KQkq - 1 2',
  f4: 'rnbqkbnr/pppp1ppp/8/4p3/4PP2/8/PPPP2PP/RNBQKBNR b KQkq - 0 2',
  exf4: 'rnbqkbnr/pppp1ppp/8/8/4Pp2/8/PPPP2PP/RNBQKBNR w KQkq - 0 3',
  nc6: 'r1bqkbnr/pppp1ppp/2n5/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R w KQkq - 2 3',
  end: 'r1bqkbnr/1ppp1ppp/p1n5/1B2p3/4P3/5N2/PPPP1PPP/RNBQK2R w KQkq - 0 4',
  ba4: 'r1bqkbnr/1ppp1ppp/p1n5/4p3/B3P3/5N2/PPPP1PPP/RNBQK2R b KQkq - 1 4',
  nf6: 'r1bqkb1r/1ppp1ppp/p1n2n2/4p3/B3P3/5N2/PPPP1PPP/RNBQK2R w KQkq - 2 5',
  nc3: 'r1bqkb1r/1ppp1ppp/p1n2n2/4p3/B3P3/2N2N2/PPPP1PPP/R1BQK2R b KQkq - 3 5',
};

const results = [];
/** page errors (console, exceptions, 5xx responses) and server errors, checked at the end */
const errors = [];
let base = '';
let server = null;
let serverLog = '';
let serverErr = '';
let browser = null;
let page = null;

function freePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.once('error', reject);
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
  });
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function ok(method, url, body) {
  const res = await fetch(base + url, {
    method,
    headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(30_000),
  });
  const text = await res.text();
  if (res.status !== 200) throw new Error(`${method} ${url} → ${res.status} ${text.slice(0, 200)}`);
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

function assert(cond, message) {
  if (!cond) throw new Error(message);
}

async function check(name, fn) {
  // while working on one part: E2E_ONLY='Εισαγωγή|Φωνή' runs only the checks with these words in their name
  if (process.env.E2E_ONLY && !new RegExp(process.env.E2E_ONLY).test(name)) return;
  const t = Date.now();
  try {
    const note = await fn();
    results.push({ name, ok: true });
    console.log(`  ✓ ${name}${note ? ` — ${note}` : ''} (${Date.now() - t} ms)`);
  } catch (e) {
    results.push({ name, ok: false });
    console.log(`  ✗ ${name}: ${e.message.split('\n').slice(0, 4).join('\n    ')}`);
    if (page) {
      const shot = path.join(os.tmpdir(), `knightbase-e2e-fail-${results.length}.png`);
      await page.screenshot({ path: shot }).then(() => console.log(`    (εικόνα: ${shot})`)).catch(() => {});
    }
  }
}

/** Waits for all database jobs (import, indexing) to finish. */
async function waitJobs(dbId, timeoutMs = 30_000) {
  const until = Date.now() + timeoutMs;
  for (;;) {
    const jobs = await ok('GET', '/api/jobs');
    const mine = jobs.filter((j) => j.dbId === dbId);
    const failed = mine.find((j) => j.status === 'error');
    if (failed) throw new Error(`η εργασία «${failed.title}» απέτυχε: ${failed.error ?? failed.message ?? ''}`);
    if (!mine.some((j) => j.status === 'running')) return;
    if (Date.now() > until) throw new Error('οι εργασίες δεν τελείωσαν εγκαίρως');
    await sleep(100);
  }
}

async function startServer() {
  const port = await freePort();
  base = `http://127.0.0.1:${port}`;
  const env = {
    ...process.env,
    KNIGHTBASE_PORT: String(port),
    USERPROFILE: home,
    HOME: home,
    APPDATA: path.join(home, 'AppData', 'Roaming'),
    LOCALAPPDATA: path.join(home, 'AppData', 'Local'),
    // Linux: local data and user-dirs.dirs scoped to the temporary home directory (ignored on Windows / macOS)
    XDG_DATA_HOME: path.join(home, '.local', 'share'),
    XDG_CONFIG_HOME: path.join(home, '.config'),
    // no Scan Pack, until a check puts a small one here
    KNIGHTBASE_CDN_DIR: path.join(scanPack, 'cdn'),
    KNIGHTBASE_PPOCR_DIR: path.join(scanPack, 'ppocr'),
  };
  server = spawn(process.execPath, [path.join(root, 'src', 'server', 'main.ts')], { cwd: root, env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  server.stdout.on('data', (d) => (serverLog += d));
  server.stderr.on('data', (d) => {
    serverLog += d;
    serverErr += d;
  });
  const until = Date.now() + 30_000;
  for (;;) {
    if (server.exitCode !== null) throw new Error(`ο server σταμάτησε (κωδικός ${server.exitCode}):\n${serverLog}`);
    try {
      return await (await fetch(`${base}/api/version`, { signal: AbortSignal.timeout(1000) })).json();
    } catch {
      if (Date.now() > until) throw new Error(`ο server δεν απάντησε σε 30″:\n${serverLog}`);
      await sleep(250);
    }
  }
}

/** Headless browser without downloading: Edge, otherwise Chrome, otherwise system Chromium-based browser (desktop.ts). */
async function launchBrowser() {
  const tried = [];
  const first = (e) => e.message.split('\n')[0];
  const args = voiceArgs(home);
  for (const [channel, name] of [['msedge', 'Microsoft Edge'], ['chrome', 'Google Chrome']]) {
    try {
      return { browser: await chromium.launch({ channel, args }), name };
    } catch (e) {
      tried.push(`${name} (channel ${channel}): ${first(e)}`);
    }
  }
  const { findChromium } = await import('../src/server/desktop.ts');
  const exe = findChromium();
  if (exe) {
    try {
      return { browser: await chromium.launch({ executablePath: exe, args }), name: exe };
    } catch (e) {
      tried.push(`${exe}: ${first(e)}`);
    }
  } else tried.push('findChromium: δεν βρέθηκε browser τύπου Chromium');
  throw new Error(`δεν άνοιξε κανένας browser (Edge, Chrome ή Chromium):\n    ${tried.join('\n    ')}`);
}

// ---------------------------------------------------------------------------
// page helpers

/** the active window (other tabs remain hidden in the DOM) */
const win = () => page.locator('section.window.active');
const board = () => win().locator('svg.board');
const tabClose = () => page.locator('.tab.active .tab-close');

/** the active window's board displays this position (its aria-label holds the FEN) */
async function waitFen(fen) {
  try {
    await win().locator(`svg.board[aria-label="Σκακιέρα: ${fen}"]`).waitFor();
  } catch {
    throw new Error(`η σκακιέρα δείχνει «${(await board().getAttribute('aria-label').catch(() => null)) ?? '—'}», όχι «${fen}»`);
  }
}

/** the White players in the game list rows of the active window */
const listWhites = () => page.evaluate(() => [...document.querySelectorAll('section.window.active .gl-row')].map((r) => r.children[1]?.textContent ?? ''));

/** the list displays these White players (in this order, or any order when `anyOrder` is set) */
async function waitWhites(want, anyOrder = false) {
  const norm = (a) => JSON.stringify(anyOrder ? [...a].sort() : a);
  try {
    await page.waitForFunction(
      ([w, any]) => {
        const got = [...document.querySelectorAll('section.window.active .gl-row')].map((r) => r.children[1]?.textContent ?? '');
        return JSON.stringify(any ? got.sort() : got) === w;
      },
      [norm(want), anyOrder],
    );
  } catch {
    throw new Error(`η λίστα δείχνει [${(await listWhites()).join(' | ')}], όχι [${want.join(' | ')}]`);
  }
}

/** drag a piece (White at the bottom; viewBox 0 0 8 8) */
async function drag(from, to) {
  const box = await board().boundingBox();
  const at = (sq) => ({ x: box.x + ('abcdefgh'.indexOf(sq[0]) + 0.5) * (box.width / 8), y: box.y + (8.5 - Number(sq[1])) * (box.height / 8) });
  const a = at(from);
  const b = at(to);
  await page.mouse.move(a.x, a.y);
  await page.mouse.down();
  await page.mouse.move(b.x, b.y, { steps: 8 });
  await page.mouse.up();
}

/** two-click move: piece and destination square */
async function clickMove(from, to) {
  const box = await board().boundingBox();
  for (const sq of [from, to]) await page.mouse.click(box.x + ('abcdefgh'.indexOf(sq[0]) + 0.5) * (box.width / 8), box.y + (8.5 - Number(sq[1])) * (box.height / 8));
}

/** send keystrokes to window (not to a hidden list that retained focus) */
async function keys(...list) {
  await page.evaluate(() => document.activeElement instanceof HTMLElement && document.activeElement.blur());
  for (const k of list) await page.keyboard.press(k);
}

/** whether the game tab shows "• " for unsaved changes */
async function waitDirty(dirty) {
  await page.waitForFunction((d) => (document.querySelector('.tab.active .tab-title')?.textContent ?? '').startsWith('• ') === d, dirty);
}

const isGamePut = (dbId, gid) => (r) => r.request().method() === 'PUT' && r.url().endsWith(`/api/db/${dbId}/game/${gid}`);

// ---------------------------------------------------------------------------

async function main() {
  console.log(`KnightBase e2e (προσωρινός φάκελος ${home})`);
  if (!fs.existsSync(path.join(root, 'dist', 'web', 'index.html'))) throw new Error('λείπει το dist/web: τρέξε πρώτα `npx vite build` (το `npm run e2e` το κάνει μόνο του)');
  // its own small engine from the start, so that no installed one is looked for
  fs.mkdirSync(path.join(docs, 'Ruru', '.knightbase'), { recursive: true });
  fs.writeFileSync(path.join(docs, 'Ruru', '.knightbase', 'settings.json'), JSON.stringify({ engines: [fakeEngine(home)], defaultEngine: 'fake' }));
  const version = await startServer();
  // tabs instead of windows, no onboarding wizard / "Welcome", no piece animations, and no Lichess
  await ok('PUT', '/api/settings', {
    language: 'el',
    animationMs: 0,
    onlineLookups: false,
    watchLive: false,
    updateCheck: false,
    ui: { windows: 'tabs', guide: { off: true }, library: { welcomeOff: true }, releaseNotesOff: true },
  });
  const launched = await launchBrowser();
  browser = launched.browser;
  console.log(`  server ${version.version} στη ${base} · ${launched.name} ${browser.version()}`);
  const context = await browser.newContext({ viewport: { width: 1400, height: 900 }, permissions: ['microphone'] });
  page = await context.newPage();
  page.setDefaultTimeout(5000);
  // console "Failed to load resource" messages are caught with their URL by the response checker
  page.on('console', (m) => m.type() === 'error' && !m.text().startsWith('Failed to load resource') && errors.push(`κονσόλα: ${m.text()}`));
  page.on('pageerror', (e) => errors.push(`σελίδα: ${e.message}`));
  // exceptions: 410 on list rows invalidated by a save (the list gets a new key and reloads), 499 on a search the page itself cancelled
  page.on('response', (r) => {
    const url = r.url().replace(base, '');
    if (r.status() >= 400 && r.status() !== 499 && !(r.status() === 410 && /^\/api\/db\/[^/]+\/rows\?/.test(url))) errors.push(`${r.status()} ${r.request().method()} ${url}`);
  });

  const pgnFile = path.join(docs, `${DB_NAME}.pgn`);
  fs.writeFileSync(pgnFile, PGN, 'utf8');
  let dbId = '';
  let gid = 0;
  const pgnOf = async () => (await ok('GET', `/api/db/${dbId}/game/${gid}`)).pgn;
  const openGame = async () => {
    await win().locator('.gl-row').filter({ hasText: 'Kasparov, Garry' }).filter({ hasText: '1-0' }).dblclick();
    await page.locator('.tab.active', { hasText: 'Kasparov – Karpov' }).waitFor();
    await waitFen(FEN.start);
  };

  await check('Εισαγωγή PGN: η βάση φαίνεται στη Βιβλιοθήκη χωρίς ανανέωση', async () => {
    await page.goto(base + '/');
    await win().getByRole('button', { name: 'Νέα βάση' }).waitFor();
    dbId = (await ok('POST', '/api/library/open', { path: pgnFile })).opened[0].entry.id;
    await waitJobs(dbId);
    await win().locator('.db-card').filter({ hasText: DB_NAME }).filter({ hasText: '4 παρτίδες' }).waitFor();
    const v = await ok('POST', `/api/db/${dbId}/view`, {});
    const rows = await ok('GET', `/api/db/${dbId}/rows?key=${encodeURIComponent(v.key)}&offset=0&limit=10`);
    gid = rows.rows.find((r) => r.white === 'Kasparov, Garry').id;
    const heights = await win().locator('.db-card').evaluateAll((cards) => cards.map((c) => Math.round(c.getBoundingClientRect().height)));
    assert(heights.length > 1 && new Set(heights).size === 1, `οι κάρτες των βάσεων δεν έχουν το ίδιο ύψος: ${heights.join(', ')}`);
  });

  await check('Άνοιγμα βάσης: λίστα, ελληνικά ονόματα, ταξινόμηση', async () => {
    await win().locator('.db-card').filter({ hasText: DB_NAME }).getByRole('button', { name: 'Άνοιγμα' }).click();
    await page.locator('.tab.active', { hasText: DB_NAME }).waitFor();
    await waitWhites(['Kasparov, Garry', 'Karpov, Anatoly', 'Μπανίκας, Χρήστος', 'Anand, Viswanathan']);
    const head = win().locator('.gl-head .gl-cell', { hasText: 'Λευκά' });
    await head.click();
    await waitWhites(['Anand, Viswanathan', 'Karpov, Anatoly', 'Kasparov, Garry', 'Μπανίκας, Χρήστος']);
    await head.click();
    await waitWhites(['Μπανίκας, Χρήστος', 'Kasparov, Garry', 'Karpov, Anatoly', 'Anand, Viswanathan']);
  });

  await check('Άνοιγμα παρτίδας: σημειογραφία, βελάκια, επιλογή βαριάντας', async () => {
    await openGame();
    const notation = win().locator('.notation');
    await notation.locator('.variation', { hasText: '2.f4' }).waitFor();
    await notation.locator('.comment', { hasText: 'σχόλιο' }).waitFor();
    await notation.locator('.nag', { hasText: '!' }).waitFor();
    await keys('ArrowRight', 'ArrowRight');
    await waitFen(FEN.e4e5);
    // → at a branch: selection popup, ↓ to the variation, Enter
    await keys('ArrowRight');
    await win().getByRole('listbox', { name: 'Επιλογή βαριάντας' }).waitFor();
    await keys('ArrowDown', 'Enter');
    await waitFen(FEN.f4);
    await notation.locator('.move.current', { hasText: '2.f4' }).waitFor();
    await keys('ArrowRight');
    await waitFen(FEN.exf4);
    // ↑ / ↓: visual navigation to the move directly above / below in the notation (Home / End for start / end)
    await keys('ArrowUp');
    await waitFen(FEN.nf3);
    await keys('ArrowUp');
    await waitFen(FEN.nf3);
    await keys('ArrowDown');
    await waitFen(FEN.exf4);
    await keys('ArrowLeft');
    await waitFen(FEN.f4);
    await keys('ArrowDown');
    await waitFen(FEN.nc6);
    await keys('ArrowDown');
    await waitFen(FEN.nc6);
    await keys('ArrowUp');
    await waitFen(FEN.f4);
    await keys('Home');
    await waitFen(FEN.start);
    await keys('End');
    await waitFen(FEN.end);
  });

  await check('Κίνηση στη σκακιέρα (σύρσιμο και κλικ) και Ctrl+S', async () => {
    await drag('b5', 'a4');
    await waitFen(FEN.ba4);
    await waitDirty(true);
    await clickMove('g8', 'f6');
    await waitFen(FEN.nf6);
    const saved = page.waitForResponse(isGamePut(dbId, gid));
    await keys('Control+s');
    assert((await saved).status() === 200, 'η αποθήκευση απέτυχε');
    await waitDirty(false);
    const pgn = await pgnOf();
    assert(pgn.includes('4. Ba4 Nf6') && pgn.includes('(2. f4 exf4)') && pgn.includes('{σχόλιο}'), `στο PGN λείπει η κίνηση, η βαριάντα ή το σχόλιο:\n${pgn}`);
  });

  await check('Παίξε από εδώ: η μηχανή απαντά σε δική της παρτίδα, και η αποθηκευμένη μένει όπως είναι', async () => {
    await keys('Home', 'ArrowRight');
    await win().getByTitle('Παίξε αυτή τη θέση με τη μηχανή').click();
    await page.locator('.tab.active', { hasText: 'Παίκτης' }).waitFor();
    await waitFen(FEN.e4e5);
    await win().getByTitle('Τέλος παιχνιδιού με μηχανή').click();
    await tabClose().click();
    await win().getByRole('dialog', { name: 'Παρτίδα' }).getByRole('button', { name: 'Όχι' }).click();
    await page.locator('.tab', { hasText: 'Παίκτης' }).waitFor({ state: 'detached' });
    await page.locator('.tab', { hasText: 'Karpov' }).click();
    await waitDirty(false);
    await keys('End');
    await waitFen(FEN.nf6);
  });

  await check('Σκακιέρα: Ctrl+V με παρτίδα ή θέση, και συντομεύσεις με ελληνικό πληκτρολόγιο', async () => {
    const before = page.locator('.tab.active');
    const was = await before.innerText();
    const cdp = await context.newCDPSession(page);
    const greek = async (key, code, windowsVirtualKeyCode, modifiers = 0) => {
      for (const type of ['rawKeyDown', 'keyUp']) await cdp.send('Input.dispatchKeyEvent', { type, key, code, windowsVirtualKeyCode, modifiers });
    };
    const paste = (text) =>
      page.evaluate((t) => {
        const data = new DataTransfer();
        data.setData('text/plain', t);
        document.body.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
      }, text);
    await greek('ν', 'KeyN', 78, 2);
    await page.locator('.tab.active', { hasText: 'Νέα παρτίδα' }).waitFor();
    await paste('1. e4 e5 2. ♗b5 a6');
    await keys('End');
    await waitFen(FEN.pasted);
    // other text leaves the game as it is
    await paste('αυτό δεν είναι παρτίδα');
    await page.locator('.toast', { hasText: 'δεν είναι παρτίδα (PGN)' }).waitFor();
    await waitFen(FEN.pasted);
    // with a small window on top, the keys do not move the game behind it
    await page.getByRole('button', { name: 'Feedback' }).click();
    await page.locator('.win-title').click();
    await page.keyboard.press('ArrowLeft');
    await page.keyboard.press('Escape');
    await page.locator('.win-dialog').waitFor({ state: 'detached' });
    await waitFen(FEN.pasted);
    const files = () => win().locator('svg.board text').allInnerTexts();
    const white = await files();
    await greek('φ', 'KeyF', 70);
    await page.waitForFunction((w) => JSON.stringify([...document.querySelectorAll('section.window.active svg.board text')].map((t) => t.textContent)) !== w, JSON.stringify(white));
    const place = '8/8/4k3/8/8/4K3/4P3/8 w - - 0 1';
    await paste(place);
    await waitFen(place);
    await tabClose().click();
    await page.locator('.tab', { hasText: 'Νέα παρτίδα' }).waitFor({ state: 'detached' });
    await page.locator('.tab', { hasText: was.replace(/\s*×?\s*$/, '') }).click();
    await waitFen(FEN.nf6);
  });

  await check('Κινήσεις με το πληκτρολόγιο: από την «Προβολή», βελάκι όσο γράφω, Enter, λάθος κίνηση, εντολές με /', async () => {
    const viewMenu = async () => {
      await win().getByTitle('Προβολή: ποια παράθυρα φαίνονται').click();
      await page.getByText('Κινήσεις με το πληκτρολόγιο', { exact: true }).click();
    };
    const box = win().getByLabel('Πληκτρολόγηση κίνησης');
    const arrows = win().locator('.bw-board svg polygon');
    await keys('Control+n');
    await waitFen(FEN.start);
    assert((await box.count()) === 0, 'το κουτί φαίνεται χωρίς να το ανοίξω');
    await viewMenu();
    await box.waitFor();
    // (the letters go to the box by themselves)
    await page.keyboard.type('e4');
    await arrows.first().waitFor({ state: 'attached' });
    await page.keyboard.press('Enter');
    await arrows.first().waitFor({ state: 'detached' });
    await page.keyboard.type('E5');
    await page.keyboard.press('Enter');
    await waitFen(FEN.e4e5);
    await page.keyboard.type('Ke4');
    await page.keyboard.press('Enter');
    await win().getByText('Δεν είναι νόμιμη κίνηση εδώ').waitFor();
    await page.keyboard.press('Escape');
    await waitFen(FEN.e4e5);
    await viewMenu();
    await box.waitFor({ state: 'detached' });
    // "/" opens the box for one line, also when it is switched off
    await page.keyboard.press('/');
    await win().getByRole('option', { name: /Σχόλιο/ }).waitFor();
    await page.keyboard.press('Escape');
    await box.waitFor({ state: 'detached' });
    await page.keyboard.press('/');
    await box.fill('/v c5! /c Σικελική');
    await page.keyboard.press('Enter');
    await win().locator('.notation-wrap').getByText('Σικελική').waitFor();
    await box.waitFor({ state: 'detached' });
    await page.keyboard.press('/');
    await page.keyboard.type('m');
    await page.keyboard.press('Enter');
    await waitFen(FEN.e4e5);
    await tabClose().click();
    await win().getByRole('dialog', { name: 'Παρτίδα' }).getByRole('button', { name: 'Όχι' }).click();
  });

  await check('Μηχανή, αναφορά και κινήσεις: μεγαλώνουν με σύρσιμο, και με διπλό κλικ γυρίζουν όπως ήταν', async () => {
    await keys('Control+n');
    await waitFen(FEN.start);
    const tabs = ['Μηχανή', 'Αναφορά'].map((name) => win().locator('.bw-ptabs').getByRole('button', { name, exact: true }));
    const closed = [];
    for (const t of tabs) {
      if ((await t.getAttribute('aria-pressed')) === 'true') continue;
      closed.push(t);
      await t.click();
    }
    const lines = win().locator('.bw-panes > .splitter.horizontal');
    const sizes = async () => {
      await sleep(150);
      const tall = async (sel) => (await win().locator(sel).boundingBox()).height;
      return [await tall('.bw-eng'), await tall('.bw-panes > .bw-panel'), await tall('.bw-panes > .notation-wrap')];
    };
    const pull = async (n, by) => {
      const b = await lines.nth(n).boundingBox();
      await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
      await page.mouse.down();
      await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2 + by, { steps: 4 });
      await page.mouse.up();
      return sizes();
    };
    const same = (now, want) => assert(now.every((h, i) => Math.abs(h - want[i]) <= 2), `ύψη ${now.map(Math.round)} αντί για ${want.map(Math.round)}`);
    const [engine, panel, moves] = await sizes();
    same(await pull(1, -60), [engine, panel - 60, moves + 60]);
    same(await pull(0, 50), [engine + 50, panel - 110, moves + 60]);
    await lines.first().dblclick();
    same(await sizes(), [engine, panel, moves]);
    for (const t of closed) await t.click();
    await tabClose().click();
  });

  await check('Κλείσιμο παρτίδας με αλλαγές: «Αποθήκευση;» Άκυρο / Όχι / Ναι', async () => {
    const prompt = win().getByRole('dialog', { name: 'Παρτίδα' });
    await drag('b1', 'c3');
    await waitFen(FEN.nc3);
    await waitDirty(true);
    await tabClose().click();
    await prompt.filter({ hasText: 'Αποθήκευση;' }).waitFor();
    // Cancel: the game stays open with its unsaved change
    await prompt.getByRole('button', { name: 'Άκυρο' }).click();
    await prompt.waitFor({ state: 'detached' });
    await waitFen(FEN.nc3);
    await waitDirty(true);
    // No: closes without saving
    await tabClose().click();
    await prompt.getByRole('button', { name: 'Όχι' }).click();
    await page.locator('.tab', { hasText: 'Kasparov – Karpov' }).waitFor({ state: 'detached' });
    assert(!(await pgnOf()).includes('Nc3'), 'το «Όχι» αποθήκευσε την παρτίδα');
    // Yes: saves and closes
    await page.locator('.tab.active', { hasText: DB_NAME }).waitFor();
    await openGame();
    await keys('End');
    await waitFen(FEN.nf6);
    await drag('b1', 'c3');
    await waitFen(FEN.nc3);
    await tabClose().click();
    const saved = page.waitForResponse(isGamePut(dbId, gid));
    await prompt.getByRole('button', { name: 'Ναι' }).click();
    assert((await saved).status() === 200, 'η αποθήκευση απέτυχε');
    await page.locator('.tab', { hasText: 'Kasparov – Karpov' }).waitFor({ state: 'detached' });
    assert((await pgnOf()).includes('4. Ba4 Nf6 5. Nc3'), 'το «Ναι» δεν αποθήκευσε την κίνηση');
  });

  await check('Γρήγορη αναζήτηση: παίκτης και θέση (FEN)', async () => {
    await page.locator('[data-guide="tab-library"]').click();
    const q = win().getByRole('textbox', { name: 'Αναζήτηση παρτίδων (παίκτης ή θέση)' });
    await q.fill('Karpov');
    await win().getByRole('option', { name: /Karpov, Anatoly/ }).waitFor();
    await q.press('Enter');
    await page.locator('.tab.active', { hasText: DB_NAME }).waitFor();
    await win().getByText('Παίκτης: Karpov, Anatoly').waitFor();
    await waitWhites(['Kasparov, Garry', 'Karpov, Anatoly'], true);
    await page.locator('[data-guide="tab-library"]').click();
    await q.fill(FEN.e4e5);
    await win().getByRole('button', { name: /Παρτίδες με αυτή τη θέση/ }).click();
    await page.locator('.tab.active', { hasText: DB_NAME }).waitFor();
    await waitWhites(['Kasparov, Garry', 'Anand, Viswanathan'], true);
  });

  await check('Ρυθμίσεις: Εφαρμογή χωρίς αποθήκευση, Ακύρωση αλλαγών, Αποθήκευση', async () => {
    // a new game in another tab, to verify that "Apply" reaches it too
    await page.getByRole('button', { name: 'Νέα παρτίδα (Ctrl+N)' }).click();
    await waitFen(FEN.start);
    /** coordinates on the new game's board (16 or 0); then return to Settings */
    const waitCoords = async (n) => {
      await page.locator('.tab', { hasText: 'Νέα παρτίδα' }).click();
      try {
        await page.waitForFunction((want) => document.querySelectorAll('section.window.active svg.board text').length === want, n);
      } catch {
        throw new Error(`η σκακιέρα της παρτίδας έχει ${await win().locator('svg.board text').count()} συντεταγμένες, όχι ${n}`);
      }
      await page.locator('.tab', { hasText: 'Ρυθμίσεις' }).click();
    };
    await page.getByRole('button', { name: 'Ρυθμίσεις', exact: true }).click();
    const box = win().getByRole('checkbox', { name: 'Συντεταγμένες' });
    const status = (text) => win().locator('.settings-actions', { hasText: text }).waitFor();
    await waitCoords(16);
    await box.uncheck();
    await status('Υπάρχουν αλλαγές που δεν εφαρμόστηκαν');
    await win().getByRole('button', { name: 'Εφαρμογή' }).click();
    await status('Εφαρμόστηκαν χωρίς αποθήκευση');
    await waitCoords(0);
    assert((await ok('GET', '/api/settings')).showCoordinates === true, 'η «Εφαρμογή» αποθήκευσε τη ρύθμιση');
    await win().getByRole('button', { name: 'Ακύρωση αλλαγών' }).click();
    await status('Όλα αποθηκευμένα');
    await waitCoords(16);
    assert(await box.isChecked(), 'το κουτάκι δεν γύρισε πίσω');
    await box.uncheck();
    const saved = page.waitForResponse((r) => r.request().method() === 'PUT' && r.url().endsWith('/api/settings'));
    await win().getByRole('button', { name: 'Αποθήκευση', exact: true }).click();
    assert((await saved).status() === 200, 'η αποθήκευση απέτυχε');
    await status('Όλα αποθηκευμένα');
    await waitCoords(0);
    assert((await ok('GET', '/api/settings')).showCoordinates === false, 'η «Αποθήκευση» δεν κράτησε τη ρύθμιση');
  });

  await check('Στήσε θέση από εικόνα: πρώτα η δωρεάν λήψη, μετά η θέση στη σκακιέρα', async () => {
    await page.getByRole('button', { name: 'Νέα παρτίδα (Ctrl+N)' }).click();
    await waitFen(FEN.start);
    const picture = { name: 'σκακιέρα.jpg', mimeType: 'image/jpeg', buffer: await board().screenshot({ type: 'jpeg' }) };
    await win().getByRole('button', { name: 'Στήσε θέση', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Θέση' });
    const fromImage = dialog.getByRole('button', { name: 'Από εικόνα…' });
    await fromImage.click();
    await dialog.getByRole('button', { name: /Λήψη αναγνώστη σκαναρισμένων/ }).waitFor();
    // a Scan Pack that answers with the same position for every picture
    fs.mkdirSync(path.join(scanPack, 'cdn', 'diagram'), { recursive: true });
    fs.writeFileSync(path.join(scanPack, 'cdn', 'diagram', 'recognize.js'), "export const recognize = () => ({ ok: true, placement: '4k3/8/8/8/8/8/8/R3K2R', confidence: 1 });");
    fs.mkdirSync(path.join(scanPack, 'ppocr'));
    fs.writeFileSync(path.join(scanPack, 'ppocr', 'ppocr.json'), JSON.stringify({ runtime: 'ppocr.json', det: 'ppocr.json', rec: 'ppocr.json', dict: 'ppocr.json' }));
    const chooser = page.waitForEvent('filechooser');
    await fromImage.click();
    await (await chooser).setFiles(picture);
    await dialog.getByText('Έλεγξε τη θέση και διάλεξε ποιος παίζει.').waitFor();
    await dialog.getByRole('button', { name: 'OK' }).click();
    await waitFen('4k3/8/8/8/8/8/8/R3K2R w KQ - 0 1');
    fs.rmSync(scanPack, { recursive: true, force: true });
  });

  await check('Άλλα προγράμματα AI (MCP): κλειστά από την αρχή, και αλλαγή μόνο με άδεια στο παράθυρο', async () => {
    await page.getByRole('button', { name: 'Ρυθμίσεις', exact: true }).click();
    assert((await fetch(`${base}/api/mcp`, { method: 'POST' })).status === 403, 'η σύνδεση ήταν ήδη ανοιχτή');
    await win().locator('summary').filter({ hasText: 'Άλλα προγράμματα AI' }).click();
    await win().getByRole('checkbox', { name: /MCP/ }).click();
    await win().getByRole('button', { name: 'Αντιγραφή κλειδιού' }).waitFor();
    const { key } = await ok('GET', '/api/assistant/mcp');
    const create = async (name) => {
      const res = await fetch(`${base}/api/mcp`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'request_change', arguments: { name: 'create_database', arguments: { name } } } }),
      });
      return JSON.parse((await res.json()).result.content[0].text);
    };
    const names = async () => (await ok('GET', '/api/library')).databases.map((d) => d.name);
    const ask = page.getByRole('dialog', { name: 'Ένα πρόγραμμα AI ζητάει άδεια' });
    for (const [name, button, allowed] of [['Ανεπιθύμητη', 'Όχι', false], ['Από το AI', 'Επιτρέπω', true]]) {
      const reply = create(name);
      await ask.getByText(name).waitFor();
      assert(!(await names()).includes(name), 'η βάση φτιάχτηκε πριν από την άδεια');
      await ask.getByRole('button', { name: button }).click();
      assert((await reply).allowed === allowed, `«${button}»: άλλη απάντηση στο πρόγραμμα`);
      await ask.waitFor({ state: 'detached' });
      assert((await names()).includes(name) === allowed, `«${button}»: λάθος αποτέλεσμα στις βάσεις`);
    }
    await win().getByRole('checkbox', { name: /MCP/ }).click();
    await win().getByRole('button', { name: 'Αντιγραφή κλειδιού' }).waitFor({ state: 'detached' });
  });

  await check('Ο Βοηθός AI δεν φαίνεται πουθενά ώσπου να τον ανοίξω στις Ρυθμίσεις, και φεύγει με ένα κλικ', async () => {
    const dock = page.locator('.ra-launcher');
    // (beside a large board it shows only its icon)
    const onBoard = () => win().getByTitle('Άνοιγμα Βοηθού AI για αυτή τη θέση');
    const onOff = async () => {
      await page.getByRole('button', { name: 'Ρυθμίσεις', exact: true }).click();
      await win().getByRole('checkbox', { name: /Ruru Assistant/ }).click();
    };
    // the import of a book, with a file chosen: does it offer AI?
    const bookOffersAi = async () => {
      await page.locator('.tab .tab-title', { hasText: /^Βιβλία$/ }).click();
      await win().locator('.imp-card, .imp-quick [role=tab]').filter({ hasText: 'Βιβλίο σε βάση' }).first().click();
      await win().locator('input[type=file]').setInputFiles({ name: 'book.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4') });
      await win().getByRole('button', { name: 'Δημιουργία βάσης' }).waitFor();
      return (await win().locator('.books-ai-box').count()) > 0;
    };
    assert(!(await bookOffersAi()), 'η εισαγωγή βιβλίου δείχνει AI χωρίς να τον ανοίξω');
    await keys('Control+n');
    await waitFen(FEN.start);
    assert((await dock.count()) + (await onBoard().count()) === 0, 'ο Βοηθός φαίνεται χωρίς να τον ανοίξω');
    await onOff();
    await dock.waitFor();
    await win().getByText('Πάροχος AI').waitFor();
    await page.locator('.tab', { hasText: 'Νέα παρτίδα' }).last().click();
    await onBoard().waitFor();
    assert(await bookOffersAi(), 'η εισαγωγή βιβλίου δεν δείχνει AI με τον Βοηθό ανοιχτό');
    await onOff();
    await dock.waitFor({ state: 'detached' });
    await page.locator('.tab', { hasText: 'Νέα παρτίδα' }).last().click();
    await onBoard().waitFor({ state: 'detached' });
    await page.locator('.tab.active .tab-close').click();
  });

  await check('Παρτιδόφυλλο από φωτογραφία: μόνο με AI, αμφίβολη κίνηση, διόρθωση, άνοιγμα της παρτίδας', async () => {
    const rows = [[1, 'e4', 'e5'], [2, 'Nf3', 'Nc6'], [3, 'Bb5', 'qx'], [4, 'Ba4', 'Nf6']];
    let pictures = 0;
    const ai = http.createServer((req, res) => {
      let body = '';
      req.on('data', (c) => (body += c));
      req.on('end', () => {
        if (req.url === '/api/chat') pictures = JSON.parse(body).messages.at(-1).images.length;
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify({ message: { role: 'assistant', content: JSON.stringify({ headers: { White: 'Anna', Black: 'Boris' }, moves: rows }) }, models: [] }));
      });
    });
    await new Promise((ok) => ai.listen(0, '127.0.0.1', ok));
    const setAi = (on) => page.evaluate((b) => fetch('/api/assistant/config', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(b) }), { enabled: on, provider: 'ollama', model: 'pretend', baseUrl: `http://127.0.0.1:${ai.address().port}` });
    const more = () => win().getByTitle('Περισσότερα', { exact: true }).click();
    const item = page.getByText('Παρτίδα από φωτογραφία παρτιδόφυλλου…');
    try {
      await keys('Control+n');
      await waitFen(FEN.start);
      await more();
      await page.getByText('Αντιγραφή PGN').waitFor();
      assert((await item.count()) === 0, 'το παρτιδόφυλλο φαίνεται χωρίς AI');
      await page.keyboard.press('Escape');
      await setAi(true);
      await page.locator('.ra-launcher').waitFor();
      await more();
      await item.click();
      const sheet = page.getByRole('dialog', { name: 'Παρτιδόφυλλο' });
      const photo = await page.locator('.tab.active').screenshot();
      await sheet.locator('input[type=file]').setInputFiles({ name: 'sheet.png', mimeType: 'image/png', buffer: photo });
      await sheet.getByRole('button', { name: 'Διάβασε τις κινήσεις' }).click();
      // the box "qx" is no move: marked, and chosen to be looked at
      await sheet.getByText('στο χαρτί: qx').waitFor();
      assert(pictures === 1, `στο AI πήγαν ${pictures} εικόνες`);
      await sheet.getByLabel('Πληκτρολόγηση κίνησης').fill('a6');
      await page.keyboard.press('Enter');
      await sheet.getByText('Όλες οι κινήσεις ταιριάζουν').waitFor();
      await sheet.getByRole('button', { name: 'Άνοιξε την παρτίδα' }).click();
      await page.locator('.tab.active', { hasText: 'Anna' }).waitFor();
      await keys('End');
      await waitFen(FEN.nf6);
    } finally {
      await setAi(false);
      ai.close();
    }
    await tabClose().click();
    const ask = win().getByRole('dialog', { name: 'Παρτίδα' }).getByRole('button', { name: 'Όχι' });
    await Promise.race([ask.click(), page.locator('.tab', { hasText: 'Anna' }).waitFor({ state: 'detached' })]);
    await page.locator('.tab', { hasText: 'Anna' }).waitFor({ state: 'detached' });
    await page.locator('.tab.active .tab-close').click();
  });

  // a choice of «Παίξε» or «Βιβλία»: its card, or its button in the row when another one is open
  const choose = (name) => win().locator('.imp-card, .imp-quick [role=tab]').filter({ hasText: name }).first().click();

  await check('Καρτέλα «Παίξε»: κάρτες για Φίλο, Bots, Τουρνουά και Minigames, επιστροφή, απόκρυψη', async () => {
    const playTab = () => page.locator('.tab .tab-title', { hasText: /^Παίξε$/ });
    const cat = (name) => win().getByRole('tab', { name, exact: true });
    const friend = () => win().locator('[data-guide="friend"]');
    const bots = () => win().locator('[data-guide="bots"]');
    const settled = async (what, fn) => {
      for (let i = 0; i < 50; i++) {
        if (fn((await ok('GET', '/api/settings')).ui ?? {})) return;
        await sleep(100);
      }
      throw new Error(`οι ρυθμίσεις δεν έφτασαν: ${what}`);
    };
    assert((await page.locator('.tab', { hasText: 'Παίξε με bots' }).count()) === 0, 'η παλιά καρτέλα «Παίξε με bots» φαίνεται ακόμα');
    // it opens on the cards, and nothing is loaded before it is chosen
    await playTab().click();
    await win().getByRole('heading', { name: 'Παίξε', exact: true }).waitFor();
    const cards = await win().locator('.imp-card-title').allTextContents();
    assert(cards.join() === 'Φίλος,Bots,Τουρνουά,Minigames', `λάθος κάρτες: ${cards.join()}`);
    assert((await friend().count()) + (await bots().count()) === 0, 'κατηγορίες φόρτωσαν πριν ανοίξουν');
    await win().locator('.imp-card').first().click();
    await friend().waitFor();
    assert((await cat('Φίλος').getAttribute('aria-selected')) === 'true', 'η γραμμή δεν δείχνει τον Φίλο');
    // invitation: Friend, Team, Link; without a Friends account it starts on Link
    const via = (name) => win().getByRole('group', { name: 'Κάλεσε' }).getByRole('button', { name, exact: true });
    assert((await via('Link').getAttribute('aria-pressed')) === 'true', 'η πρόσκληση δεν ξεκίνησε στο Link χωρίς λογαριασμό');
    await win().getByRole('button', { name: 'Φτιάξε link' }).waitFor();
    await via('Ομάδα').click();
    await win().getByText('καλείς φίλους και ομάδες', { exact: false }).waitFor();
    assert((await win().getByRole('button', { name: 'Φτιάξε link' }).count()) === 0, 'το «Φτιάξε link» φαίνεται στην Ομάδα');
    await via('Link').click();
    // Minigames: a card for each game; without the main collection the race offers the download and cannot start
    await cat('Minigames').click();
    for (const name of ['Σοφή κουκουβάγια', 'Τυφλό Σκάκι']) await win().getByRole('button', { name }).waitFor();
    await win().getByRole('button', { name: 'Νυχτερινή πτήση' }).click();
    for (const [mode, begin] of [['Με φίλους', 'Φτιάξε αγώνα με link'], ['Σόλο', 'Ξεκίνα']]) {
      await win().getByRole('group', { name: 'Τρόπος' }).getByRole('button', { name: mode }).click();
      await win().getByRole('button', { name: 'Λήψη puzzles' }).waitFor();
      assert(await win().getByRole('button', { name: begin }).isDisabled(), `το «${begin}» πατιέται χωρίς puzzles`);
    }
    await win().getByRole('button', { name: 'Minigames', exact: true }).click();
    // Tournaments: the private tournaments home, without Friend
    await cat('Τουρνουά').click();
    await win().getByRole('heading', { name: 'Ιδιωτικά τουρνουά' }).waitFor();
    assert(!(await friend().isVisible()), 'ο Φίλος φαίνεται μαζί με τα Τουρνουά');
    await cat('Bots').click();
    await bots().waitFor();
    assert(!(await friend().isVisible()), 'ο Φίλος φαίνεται μαζί με τα Bots');
    assert((await friend().count()) === 1, 'ο Φίλος δεν έμεινε φορτωμένος');
    // the way back, and again on the cards after a restart
    await win().locator('.imp-back').click();
    await win().locator('.imp-card').first().waitFor();
    assert(!(await bots().isVisible()), 'τα Bots φαίνονται μαζί με τις κάρτες');
    await page.reload();
    await page.getByRole('button', { name: 'Νέα βάση' }).waitFor();
    await playTab().click();
    await win().locator('.imp-card').first().waitFor();
    // hiding "Play" in Settings writes both ids and removes the tab; showing it again brings it back
    await page.getByRole('button', { name: 'Ρυθμίσεις', exact: true }).click();
    const box = win().getByRole('checkbox', { name: 'Παίξε', exact: true });
    for (const visible of [false, true]) {
      await (visible ? box.check() : box.uncheck());
      await win().getByRole('button', { name: 'Αποθήκευση', exact: true }).click();
      await settled(visible ? 'hiddenTabs χωρίς Παίξε' : 'hiddenTabs = friend, bots', (ui) =>
        visible ? !ui.hiddenTabs : JSON.stringify(ui.hiddenTabs) === JSON.stringify(['friend', 'bots']),
      );
      await playTab().waitFor({ state: visible ? 'visible' : 'detached' });
    }
  });

  await check('Νυχτερινή πτήση: ως το φεγγάρι με ένα λάθος, και το ρεκόρ στα Minigames', async () => {
    // the main collection is not in the test home: the server's answers get puzzles (mate in one), the record is real
    const puzzle = (i) => ({ id: `race${i}`, fen: '6k1/5ppp/8/8/8/8/5PPP/R5K1 w - - 0 1', moves: ['a1a8'], rating: 1200, color: 'white', themes: [] });
    await page.route('**/api/tactics/sources', async (route) => {
      const r = await (await route.fetch()).json();
      await route.fulfill({ json: { ...r, sources: r.sources.map((x) => (x.key === 'lichess' ? { ...x, count: 1000 } : x)) } });
    });
    await page.route('**/api/tactics/run/race*', async (route) => {
      const stats = await ok('GET', '/api/tactics/runs?mode=race:medium');
      await route.fulfill({ json: { puzzles: Array.from({ length: 12 }, (_, i) => puzzle(i)), spare: [puzzle(12)], stats } });
    });
    try {
      await page.locator('.tab .tab-title', { hasText: /^Παίξε$/ }).click();
      await choose('Minigames');
      const card = win().getByRole('button', { name: 'Νυχτερινή πτήση' });
      await card.click();
      await win().getByRole('button', { name: 'Σόλο' }).click();
      await win().getByRole('button', { name: 'Ξεκίνα' }).click();
      const input = win().getByLabel('Πληκτρολόγηση κίνησης');
      const play = async (id, san) => {
        await win().locator(`.tx-board[data-puzzle="${id}"]`).waitFor();
        await input.fill(san);
        await input.press('Enter');
      };
      await play('race0', 'Ra7');
      await win().getByText('Σωστό ήταν Ra8#').waitFor();
      // another puzzle takes the place of the missed one: 12 more to the moon
      for (const id of [12, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]) await play(`race${id}`, 'Ra8');
      // the script plays much faster than anyone: the owl comes second
      await win().getByRole('heading', { name: 'Πρώτη κουκουβάγια στο φεγγάρι!' }).waitFor();
      await win().getByText('Νέο ρεκόρ!').waitFor();
      await win().getByRole('button', { name: 'Τα λάθη ξανά (1)' }).waitFor();
      await win().getByRole('button', { name: 'Minigames', exact: true }).click();
      const { best } = await ok('GET', '/api/tactics/runs?mode=race:medium');
      assert(best.score === 12 && best.errors === 1 && JSON.parse(best.info).splits.length === 12 && best.ms > 5000, `λάθος ρεκόρ: ${JSON.stringify(best)}`);
      await card.getByText(/^Μεσαίο 0:\d\d\.\d$/).waitFor();
    } finally {
      await page.unroute('**/api/tactics/sources');
      await page.unroute('**/api/tactics/run/race*');
    }
  });

  await check('Κύκλοι με δικές μου ασκήσεις από PGN, χωρίς λήψη puzzles: μόνο το λάθος, και ξανά όλες', async () => {
    const start = '6k1/5ppp/8/8/8/8/5PPP/R5K1 w - - 0 1';
    const side = () => win().locator('.tx-side');
    const solve = async (said) => {
      await waitFen(start);
      await clickMove('a1', 'a8');
      await side().getByText(said).waitFor();
      await side().getByRole('button', { name: /^Επόμενο/ }).click();
    };
    await page.locator('.tab .tab-title', { hasText: /^Βελτίωση$/ }).click();
    await choose('Τακτικά');
    const modes = win().locator('.imp-bar .imp-modes');
    const available = await modes.getByRole('button').allInnerTexts();
    if (available.includes('Λήψη puzzles')) {
      assert(available.join() === 'Λήψη puzzles,Κύκλοι,Συντεταγμένες', 'λάθος τρόποι χωρίς συλλογή');
    } else {
      assert(available.includes('Κύκλοι') && available.includes('Συντεταγμένες'), 'λείπουν οι κύκλοι ή οι συντεταγμένες');
    }
    await modes.getByRole('button', { name: 'Κύκλοι' }).click();
    // only the PGN: there is no collection to choose puzzles from
    if (!available.includes('Λήψη puzzles')) await win().getByText('Εισαγωγή από PGN', { exact: true }).click();
    await win().locator('#wp-pgn-name').fill('Οι ασκήσεις μου');
    await win().locator('#wp-pgn-text').fill(`[SetUp "1"]\n[FEN "${start}"]\n\n1. Ra8# *\n\n`.repeat(2));
    await win().locator('.tx-wp-form button[type=submit]').click();
    await side().getByText('Κύκλος 1: 0 / 2').waitFor();
    await solve('Λύθηκε με την πρώτη');
    // a mistake in the last one does not end the cycle before the solution is found and seen
    await waitFen(start);
    await clickMove('a1', 'a2');
    await side().getByText('Το Ra2 δεν είναι η λύση', { exact: false }).waitFor();
    await solve('Λύθηκε μετά από λάθος (Ra2)');
    // done in a day, and still there to be solved again: first the missed one, then all of them
    await side().getByText('Ο κύκλος 1 τελείωσε').waitFor();
    await side().getByRole('checkbox', { name: 'Επανάληψη μόνο όσων έκανα λάθος (1)' }).check();
    await side().getByRole('button', { name: 'Νέος κύκλος μόνο λαθών (1)' }).click();
    await side().getByText('Κύκλος 2 (μόνο λάθη): 0 / 1').waitFor();
    await solve('Λύθηκε με την πρώτη');
    await side().getByRole('button', { name: 'Νέος κύκλος (στόχος 1 μέρα)' }).click();
    await side().getByText('Κύκλος 3: 0 / 2').waitFor();
    await win().locator('.imp-back').click();
  });

  await check('Βιβλία: το PDF που διάβαζα μένει στο ράφι και ξανανοίγει στη σελίδα του', async () => {
    const objects = ['<</Type/Catalog/Pages 2 0 R>>', `<</Type/Pages/Count 12/Kids[${Array.from({ length: 12 }, (_, i) => `${3 + i} 0 R`).join(' ')}]>>`];
    for (let i = 0; i < 12; i++) objects.push('<</Type/Page/Parent 2 0 R/MediaBox[0 0 420 595]/Resources<<>>>>');
    let pdf = '%PDF-1.4\n';
    const rows = objects.map((o, i) => {
      const row = `${String(pdf.length).padStart(10, '0')} 00000 n \n`;
      pdf += `${i + 1} 0 obj\n${o}\nendobj\n`;
      return row;
    });
    pdf += `xref\n0 ${rows.length + 1}\n0000000000 65535 f \n${rows.join('')}trailer\n<</Size ${rows.length + 1}/Root 1 0 R>>\nstartxref\n${pdf.length}\n%%EOF`;
    const file = path.join(docs, 'Chess', 'Σημειώσεις για φινάλε.pdf');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, pdf);
    const books = () => page.locator('.tab .tab-title', { hasText: /^Βιβλία$/ }).click();
    const onPage = win().locator('.pdf-panel').getByLabel('Σελίδα', { exact: true });

    await books();
    await choose('Μελέτη με βιβλίο');
    await win().getByRole('button', { name: 'Άνοιγμα σκακιέρας με βιβλίο' }).click();
    await win().locator('input[type=file][accept*=pdf]').first().setInputFiles(file);
    await onPage.fill('9');
    await onPage.press('Enter');
    await win().getByLabel('Σελίδα 9 από 12').waitFor();
    await books();
    await win().locator('.imp-back').click();
    await win().locator('.hub-book', { hasText: 'Σημειώσεις για φινάλε' }).getByRole('button').first().click();
    await win().getByLabel('Σελίδα 9 από 12').waitFor();
    // (a board that nobody touched: closes without a question)
    await tabClose().click();
  });

  // the pages of cards are as tall as the window: a tip that goes below its target would fall out of it
  await check('Οδηγός: τα παραθυράκια σε Βελτίωση και Βιβλία μένουν μέσα στην οθόνη', async () => {
    const { ui } = await ok('GET', '/api/settings');
    const { width, height } = page.viewportSize();
    await ok('PUT', '/api/settings', { ui: { ...ui, guide: { seen: ['welcome'] } } });
    try {
      await page.setViewportSize({ width: 1280, height: 640 });
      await page.reload();
      for (const kind of ['tactics', 'books']) {
        await page.locator(`[data-guide="tab-${kind}"]`).click();
        const tip = page.locator('.guide-pop');
        await tip.waitFor();
        const box = await tip.boundingBox();
        assert(box.y >= 0 && box.y + box.height <= 640, `έξω από την οθόνη (${kind}): ${JSON.stringify(box)}`);
        await tip.getByRole('button', { name: 'Κατάλαβα' }).click();
        await tip.waitFor({ state: 'detached' });
      }
    } finally {
      await page.setViewportSize({ width, height });
      await ok('PUT', '/api/settings', { ui: { ...ui, guide: { off: true } } });
      await page.reload();
    }
  });

  await check('Φύλλο απαντήσεων στα Minigames: ποιος απάντησε τι, η βαριάντα του στη σκακιέρα, αρχεία και βάση', async () => {
    const id = 'quiz-abcdefgh-1760000000000';
    const mate = { fen: '6k1/5ppp/8/8/8/8/5PPP/R5K1 w - - 0 1', text: '', options: [], right: ['a1a8'] };
    // what the app of the host sends while the quiz runs (the room itself: relay/test-share.mjs)
    await ok('POST', `/api/answers/${id}`, {
      at: 1760000000000,
      names: { g1: 'Άννα', g2: 'Βασίλης' },
      questions: { 0: { ...mate, answers: { g1: { ok: true, ms: 4200, line: ['a1a8'] }, g2: { ok: false, ms: 9000, line: ['a1a7', 'g8f8', 'a7a8'] } }, notes: { g2: 'Κοίταξα μόνο το a7' } } },
    });
    await page.reload();
    await page.getByRole('button', { name: 'Νέα βάση' }).waitFor();
    await page.locator('.tab .tab-title', { hasText: /^Παίξε$/ }).click();
    await choose('Minigames');
    await win().locator('.ans-list li button').click();
    const sheet = page.getByRole('dialog', { name: /^Σοφή κουκουβάγια/ });
    await sheet.getByRole('row', { name: /Βασίλης.*0\/1/ }).getByRole('button', { name: 'Λάθος' }).click();
    const placed = (white) => sheet.locator(`svg.board[aria-label*="${white}"]`).waitFor();
    await placed('R4k2/5ppp');
    await sheet.locator('.ans-note', { hasText: 'Κοίταξα μόνο το a7' }).waitFor();
    await page.keyboard.press('ArrowLeft');
    await placed('5k2/R4ppp');
    await page.route('**/api/open-folder', (route) => route.fulfill({ json: { ok: true } })); // (no window of Explorer in a test)
    await sheet.getByRole('button', { name: 'Αρχεία στον φάκελο' }).click();
    await page.getByText('Αποθηκεύτηκαν δύο αρχεία').first().waitFor();
    await page.unroute('**/api/open-folder');
    const dir = path.join(docs, 'Ruru', 'Answers');
    const csv = fs.readFileSync(path.join(dir, fs.readdirSync(dir).find((f) => f.endsWith('.csv'))), 'utf8');
    assert(/Βασίλης[;,]0[;,]✗ Ra7 Kf8 Ra8\+ \(9\.0 s\): Κοίταξα μόνο το a7/.test(csv), `λάθος πίνακας: ${csv}`);
    await sheet.getByRole('button', { name: 'Άνοιγμα ως βάση' }).click();
    await win().getByText('1 σωστοί από 2').first().waitFor();
    await tabClose().click();
  });

  await check('Έτοιμο quiz: ασκήσεις από αρχείο και μία δική μου, σειρά, αποθήκευση, άνοιγμα ξανά, διαγραφή', async () => {
    const owl = async () => {
      await page.locator('.tab .tab-title', { hasText: /^Παίξε$/ }).click();
      await choose('Minigames');
      await win().locator('.game-hero.is-quiz').click();
    };
    const press = (box, name) => box.getByRole('button', { name, exact: true }).click();
    const exercise = (rook, text) => `[White "?"]\n[Black "?"]\n[Result "1-0"]\n[SetUp "1"]\n[FEN "6k1/5ppp/8/8/8/8/5PPP/${rook} w - - 0 1"]\n\n${text} 1-0\n\n`;
    await page.reload();
    await page.getByRole('button', { name: 'Νέα βάση' }).waitFor();
    await owl();
    await press(win(), 'Νέο quiz');
    const set = page.getByRole('dialog', { name: 'Νέο quiz' });
    await set.getByLabel('Όνομα').fill('Ματ στην όγδοη');
    // two exercises and a whole game, which is no exercise
    await press(set, 'Πολλές μαζί, από αρχείο ή βάση');
    const many = page.getByRole('dialog', { name: 'Ασκήσεις από αρχείο ή βάση' });
    const chooser = page.waitForEvent('filechooser');
    await press(many, 'Άνοιγμα αρχείου PGN…');
    const pgn = exercise('R5K1', '1. Ra8#') + exercise('1Q4K1', '{Ματ σε μία} 1. Qb8#') + '[White "A"]\n[Black "B"]\n[Result "*"]\n\n1. e4 e5 *\n';
    await (await chooser).setFiles({ name: 'mates.pgn', mimeType: 'application/x-chess-pgn', buffer: Buffer.from(pgn) });
    await many.getByText('«mates.pgn»: βρέθηκαν 2 ασκήσεις.').waitFor();
    await press(many, 'Πρόσθεσε 2');
    // and one with answers to choose from
    await press(set, 'Πρόσθεσε ερώτηση');
    const ask = page.getByRole('dialog', { name: 'Νέα ερώτηση' });
    await ask.getByPlaceholder('Επιλογή A').fill('Πύργος');
    await ask.getByPlaceholder('Επιλογή B').fill('Ίππος');
    await ask.locator('.quiz-ask-check').first().click();
    await press(ask, 'Πρόσθεσε στο quiz');
    const rows = set.locator('.qset-list li');
    await rows.nth(2).getByText('A: Πύργος').waitFor();
    await rows.nth(2).getByRole('button', { name: 'Πιο πάνω' }).click();
    await press(set, 'Αποθήκευση');
    await set.waitFor({ state: 'detached' });
    // it is there after a restart, as it was written
    await page.reload();
    await page.getByRole('button', { name: 'Νέα βάση' }).waitFor();
    await owl();
    await win().getByRole('button', { name: 'Ξεκίνα: Ματ στην όγδοη' }).waitFor();
    await win().locator('.qsets-open', { hasText: '3 ερωτήσεις' }).click();
    const again = page.getByRole('dialog', { name: 'Άλλαξε το quiz' });
    await again.waitFor();
    const said = await again.locator('.qset-txt').allInnerTexts();
    assert(said.length === 3 && /a8#/.test(said[0]) && /A: Πύργος/.test(said[1]) && /Ματ σε μία[^]*b8#/.test(said[2]), `λάθος ερωτήσεις: ${JSON.stringify(said)}`);
    page.once('dialog', (d) => void d.accept());
    await press(again, 'Διαγραφή');
    await win().locator('.qsets-open').waitFor({ state: 'detached' });
    assert(!(await ok('GET', '/api/quizzes')).length, 'το quiz έμεινε');
  });

  await check('Παρτίδα με bot: η κίνηση που γράφω στον Βοηθό παίζεται εκεί, μία κάθε φορά και στη σειρά μου', async () => {
    const say = async (text, answer) => {
      await page.locator('.ra-foot input[type=text]').fill(text);
      await page.locator('.ra-foot input[type=text]').press('Enter');
      await page.locator('.ra-msg.assistant').last().getByText(answer, { exact: true }).waitFor();
    };
    // the pieces of White: the bot answers whatever it likes (and the other categories have boards of their own)
    const shows = (white) => win().locator(`.bots-board svg.board[aria-label*="${white} "]`).waitFor();
    const [start, e4, nf3] = ['8/PPPPPPPP/RNBQKBNR', '4P3/8/PPPP1PPP/RNBQKBNR', '4P3/5N2/PPPP1PPP/RNBQKB1R'];
    const myTurn = () => win().getByText('Σειρά σου', { exact: true }).waitFor();
    await ok('POST', '/api/assistant/config', { enabled: true });
    await page.locator('.tab .tab-title', { hasText: /^Παίξε$/ }).click();
    await choose('Bots');
    const tabs = await page.locator('.tab').count();
    await win().locator('.bots-start').click();
    await shows(start);
    await page.locator('.ra-launcher').click();
    await say('e4 e5 Nf3', 'Στην παρτίδα με το bot παίζεις μία κίνηση τη φορά.');
    await say('e4', 'Παίχτηκε: e4.');
    await shows(e4);
    await say('Nf3', 'Περίμενε: παίζει το bot.');
    await myTurn();
    await keys('Home');
    await shows(start);
    await say('Nf3', 'Κοιτάς μια παλιότερη θέση. Πήγαινε πρώτα στην τελευταία (πλήκτρο End).');
    await keys('End');
    await shows(e4);
    await say('Nf3', 'Παίχτηκε: Nf3.');
    await shows(nf3);
    assert((await page.locator('.tab').count()) === tabs, 'άνοιξε άλλη σκακιέρα');
    // The assistant panel covers the resign button on smaller boards.
    await page.locator('.ra-head button').last().click();
    page.once('dialog', (d) => void d.accept());
    await win().getByRole('button', { name: 'Εγκατάλειψη', exact: true }).click();
    await win().getByText('Έχασες', { exact: true }).waitFor();
    // Dismiss the database-copy prompt before returning to the assistant.
    await page.getByRole('button', { name: 'Όχι', exact: true }).click();
    await page.locator('.ra-launcher').click();
    await say('d4', 'Αυτή η παρτίδα τελείωσε.');
    // the game is left: the chat is about boards for analysis again
    await win().locator('.gl-bar .btn-ghost').click();
    await win().locator('.bots-start').waitFor();
    await say('d4', 'Παίχτηκε: d4.');
    await page.waitForFunction((n) => document.querySelectorAll('.tab').length === n + 1, tabs);
    await page.locator('.ra-head button').last().click();
    await ok('POST', '/api/assistant/config', { enabled: false });
    await page.locator('.ra-launcher').waitFor({ state: 'detached' });
    await tabClose().click();
    await page.getByRole('button', { name: 'Όχι', exact: true }).click();
    await page.waitForFunction((n) => document.querySelectorAll('.tab').length === n, tabs);
  });

  await check('8 παράθυρα μαζί: όλα ανοίγουν και παίρνουν τα γεγονότα', async () => {
    // until 28/11 each window held one SSE connection, and browsers allow up to 6 per origin: from the 6th window
    // onward every request hung forever (the window stayed stuck on "Ruru...")
    const extra = [];
    try {
      for (let i = 0; i < 7; i++) {
        const p = await context.newPage();
        p.setDefaultTimeout(8000);
        await p.goto(base + '/');
        extra.push(p);
      }
      const last = extra.at(-1);
      await last.getByRole('button', { name: 'Νέα βάση' }).waitFor();
      const name = 'e2e οκτώ παράθυρα';
      const file = path.join(docs, `${name}.pgn`);
      fs.writeFileSync(file, PGN, 'utf8');
      const id = (await ok('POST', '/api/library/open', { path: file })).opened[0].entry.id;
      await waitJobs(id);
      await last.locator('.db-card').filter({ hasText: name }).filter({ hasText: '4 παρτίδες' }).waitFor();
    } finally {
      for (const p of extra) await p.close();
    }
  });

  await check('Καρτέλα Ανοίγματα: κινήσεις, βελάκια, ταξινόμηση στηλών, Πίσω/Μπροστά/Αρχή', async () => {
    // from the library, not from its tab: the reload in the «Παίξε» check closes the tabs of databases
    await page.locator('[data-guide="tab-library"]').click();
    await win().locator('.db-card').filter({ hasText: DB_NAME }).getByRole('button', { name: 'Άνοιγμα' }).click();
    await win().locator('.db-side button', { hasText: 'Ανοίγματα' }).click();
    await win().locator('.openings-pane').waitFor();
    // wait for starting tree to load (e4 and d4)
    await win().locator('.op-tree .tree-move', { hasText: 'e4' }).waitFor();
    // sort Opening Moves table by Move ascending (d4 before e4)
    const moveTh = win().locator('.op-tree .tree-table:not(.ref-table) thead th').first();
    await moveTh.click();
    assert((await moveTh.getAttribute('aria-sort')) === 'ascending', 'η στήλη Κίνηση δεν ταξινομήθηκε αύξουσα');
    const firstMoveText = await win().locator('.op-tree .tree-table:not(.ref-table) tbody .tree-move').first().textContent();
    assert(firstMoveText?.trim() === 'd4', `περίμενα d4 πρώτο, βρέθηκε ${firstMoveText}`);
    // click e4 in the tree, then play e5 on the board via drag
    await win().locator('.op-tree .tree-move', { hasText: 'e4' }).click();
    await win().locator('.op-tree .tree-move', { hasText: 'e5' }).waitFor();
    await drag('e7', 'e5');
    await waitFen(FEN.e4e5);
    // reference games for 1.e4 e5 should appear (Kasparov 1-0 1985 / Anand 1/2-1/2 2021)
    await win().locator('.op-tree .ref-table tbody tr').first().waitFor();
    const refCount = await win().locator('.op-tree .ref-table tbody tr').count();
    assert(refCount === 2, `περίμενα 2 παρτίδες στη 1.e4 e5, βρέθηκαν ${refCount}`);
    // sort Reference Games table by White (ascending -> Anand before Kasparov, descending -> Kasparov before Anand, 3rd click -> reset)
    const refWhiteTh = win().locator('.op-tree .ref-table thead th').first();
    await refWhiteTh.click();
    assert((await refWhiteTh.getAttribute('aria-sort')) === 'ascending', 'Λευκά δεν ταξινομήθηκε αύξουσα');
    assert((await win().locator('.op-tree .ref-table tbody tr td').first().textContent())?.trim() === 'Anand', 'περίμενα Anand πρώτο');
    await refWhiteTh.click();
    assert((await refWhiteTh.getAttribute('aria-sort')) === 'descending', 'Λευκά δεν ταξινομήθηκε φθίνουσα');
    assert((await win().locator('.op-tree .ref-table tbody tr td').first().textContent())?.trim() === 'Kasparov', 'περίμενα Kasparov πρώτο');
    await refWhiteTh.click();
    assert((await refWhiteTh.getAttribute('aria-sort')) === 'none', '3ο κλικ δεν επανέφερε την ταξινόμηση');
    // sort by server-backed Result column (descending = 1-0 first -> Kasparov, ascending = 0-1/draw first -> Anand)
    const refResTh = win().locator('.op-tree .ref-table thead th').nth(4);
    await refResTh.click();
    assert((await refResTh.getAttribute('aria-sort')) === 'descending', 'Αποτ. δεν ταξινομήθηκε φθίνουσα');
    await page.waitForFunction(() => document.querySelector('.window.active .op-tree .ref-table tbody tr td')?.textContent?.trim() === 'Kasparov');
    await refResTh.click();
    assert((await refResTh.getAttribute('aria-sort')) === 'ascending', 'Αποτ. δεν ταξινομήθηκε αύξουσα');
    await page.waitForFunction(() => document.querySelector('.window.active .op-tree .ref-table tbody tr td')?.textContent?.trim() === 'Anand');
    // keyboard navigation: ArrowLeft steps back non-destructively, ArrowRight steps forward, Home -> start, End -> end
    await keys('ArrowLeft');
    await win().locator('.op-tree .tree-move', { hasText: 'e5' }).waitFor();
    assert((await win().locator('.op-moves .pv-move.future').count()) === 1, 'η κίνηση e5 χάθηκε με ArrowLeft');
    await keys('ArrowRight');
    await waitFen(FEN.e4e5);
    await keys('Home');
    await waitFen(FEN.start);
    await keys('End');
    await waitFen(FEN.e4e5);
    // switch back to Games tab cleanly
    await win().locator('.db-side button', { hasText: 'Παρτίδες' }).click();
    await win().locator('.gl-row').first().waitFor();
  });

  const expected = await voiceChecks({ page, home, ok, check, assert, win, waitFen, keys, clickMove, openGame, fen: FEN, dbName: DB_NAME });

  await check('Κανένα σφάλμα στην κονσόλα, στη σελίδα ή στον server', async () => {
    const serverErrors = serverErr
      .split(/\r?\n/)
      .filter((l) => l.trim() && !/ExperimentalWarning|--trace-warnings/.test(l));
    const all = [...errors.filter((e) => !expected.includes(e)), ...serverErrors.map((l) => `server: ${l}`)];
    assert(!all.length, all.slice(0, 10).join('\n'));
  });
}

async function stop() {
  await browser?.close().catch(() => {});
  if (server && server.exitCode === null) {
    server.kill();
    for (let i = 0; i < 50 && server.exitCode === null; i++) await sleep(100);
  }
  for (let i = 0; i < 20; i++) {
    try {
      fs.rmSync(home, { recursive: true, force: true });
      return;
    } catch {
      await sleep(250); // database files close shortly after the server exits
    }
  }
  console.log(`  (ο προσωρινός φάκελος δεν σβήστηκε: ${home})`);
}

const started = Date.now();
try {
  await main();
} catch (e) {
  results.push({ name: 'εκκίνηση', ok: false });
  console.log(`  ✗ ${e.message}`);
} finally {
  await stop();
}
const failed = results.filter((r) => !r.ok).length;
const secs = ((Date.now() - started) / 1000).toFixed(1);
console.log(failed ? `\n${failed} από ${results.length} έλεγχοι απέτυχαν (${secs} δευτ.)` : `\nΌλοι οι έλεγχοι πέρασαν (${results.length}, ${secs} δευτ.)`);
process.exit(failed ? 1 : 0);
