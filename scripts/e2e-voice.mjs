// Spoken moves in the browser, part of `npm run e2e`: a tone stands in for the voice, and the answers of the model are
// ready scores. What is checked is the board: the same rules as with the mouse, in every mode.
import fs from 'node:fs';
import path from 'node:path';
import { applyMove, newRoom } from '../src/core/online.ts';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** A microphone that "speaks" for 0.16 s and is quiet for 0.68 s, again and again. */
export function voiceArgs(dir) {
  const rate = 48_000;
  const wav = Buffer.alloc(44 + Math.round(rate * 0.84) * 2);
  wav.write('RIFF', 0);
  wav.writeUInt32LE(wav.length - 8, 4);
  wav.write('WAVEfmt ', 8);
  [16, 1 | (1 << 16), rate, rate * 2, 2 | (16 << 16)].forEach((v, i) => wav.writeUInt32LE(v, 16 + i * 4));
  wav.write('data', 36);
  wav.writeUInt32LE(wav.length - 44, 40);
  for (let i = 0; i < rate * 0.16; i++) wav.writeInt16LE(Math.round(9000 * Math.sin((2 * Math.PI * 220 * i) / rate)), 44 + i * 2);
  const file = path.join(dir, 'tone.wav');
  fs.writeFileSync(file, wav);
  return ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', `--use-file-for-fake-audio-capture=${file}`];
}

/** A chess engine that knows two things: 1. f3 e5 2. g4 was a blunder (2. d4 was best), and to answer 1. e4 with e5 after a while. */
export function fakeEngine(dir) {
  const file = path.join(dir, 'engine.mjs');
  fs.writeFileSync(
    file,
    `import readline from 'node:readline';
const out = (s) => process.stdout.write(s + '\\n');
let at = '';
let timer;
readline.createInterface({ input: process.stdin }).on('line', (l) => {
  if (l === 'uci') out('id name Fake\\nuciok');
  else if (l === 'isready') out('readyok');
  else if (l.startsWith('position ')) at = l;
  else if (l.startsWith('go')) {
    const lost = /\\/6P1\\/|g2g4/.test(at);
    const e4 = /\\/4P3\\/|e2e4/.test(at);
    const white = (at.split(' moves ')[1] ?? '').split(' ').filter(Boolean).length % 2 === (at.includes(' b ') ? 1 : 0);
    const best = lost ? 'd8h4' : white ? 'd2d4' : 'e7e5';
    const answer = () => { out('info depth 12 multipv 1 score cp ' + (lost ? 900 : 10) + ' nodes 9 nps 9 time 1 pv ' + best); out('bestmove ' + best); };
    clearTimeout(timer);
    if (l.includes('infinite')) return;
    timer = setTimeout(answer, e4 ? 2500 : 5);
  } else if (l === 'stop') { clearTimeout(timer); out('bestmove 0000'); }
  else if (l === 'quit') process.exit(0);
});
`,
  );
  return { id: 'fake', name: 'Fake', path: process.execPath, options: {}, args: [file] };
}

const START = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
const E4 = 'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1';
const D4 = 'rnbqkbnr/pppppppp/8/8/3P4/8/PPP1PPPP/RNBQKBNR b KQkq - 0 1';
const C4 = 'rnbqkbnr/pppppppp/8/8/2P5/8/PP1PPPPP/RNBQKBNR b KQkq - 0 1';
const E4E5 = 'rnbqkbnr/pppp1ppp/8/4p3/4P3/8/PPPP1PPP/RNBQKBNR w KQkq - 0 2';
const F3E5 = 'rnbqkbnr/pppp1ppp/8/4p3/8/5P2/PPPPP1PP/RNBQKBNR w KQkq - 0 2';

const move = (uci, san, score = -1) => ({ kind: 'move', uci, san, score });
const command = (c) => ({ kind: 'command', command: c, score: -1 });
const [e4, d4] = [move('e2e4', 'e4'), move('d2d4', 'd4', -1.3)];

export async function voiceChecks({ page, ok, check: run, assert, win, waitFen, keys, clickMove, openGame, fen: FEN, dbName }) {
  /** what became of the last phrases, for a check that fails */
  const trace = [];
  const note = (what) => trace.push(`${(performance.now() / 1000).toFixed(2)} ${what}`);
  const check = (name, fn) =>
    run(name, () =>
      fn().catch((e) => {
        console.log(`    ${trace.slice(-24).join('\n    ')}`);
        throw e;
      }),
    );
  const mic = (state) => win().locator(`.voice-mic${state ? `.${state}` : ''}`);
  const line = (text) => win().locator('.voice-line', { hasText: text }).waitFor();
  const moves = () => win().locator('.notation .move').count();
  /** the model's next answers; without one, it heard only a noise */
  const answers = [];
  /** errors these checks cause on purpose */
  const expected = [];
  const learned = [];
  let asked = null;
  const heard = async (said, more = {}) => {
    const a = { said, ...more };
    a.sent = new Promise((r) => (a.took = r));
    answers.push(a);
    let late;
    await Promise.race([a.sent, new Promise((_, no) => (late = setTimeout(() => no(new Error('το μικρόφωνο δεν έστειλε φράση')), 6000)))]).finally(() => clearTimeout(late));
  };
  const openMic = async () => {
    await mic().click();
    await mic('on').waitFor();
  };
  const newBoard = async () => {
    await keys('Control+n');
    await waitFen(START);
  };
  /** leaves the tab without saving */
  const leave = async () => {
    await page.locator('.tab.active .tab-close').click();
    const no = win().getByRole('dialog', { name: 'Παρτίδα' }).getByRole('button', { name: 'Όχι' });
    await no.click({ timeout: 700 }).catch(() => {});
  };

  await check('Φωνή: χωρίς το μοντέλο λέει τι λείπει και πόσο είναι, και δεν ανοίγει τίποτα άλλο', async () => {
    const sent = [];
    const note = (r) => r.method() === 'POST' && sent.push(r.url());
    await newBoard();
    page.on('request', note);
    await mic().click();
    const box = page.getByRole('dialog', { name: 'Κινήσεις με τη φωνή' });
    await box.getByText('Πακέτο σκαναρισμένων βιβλίων').waitFor();
    await box.getByRole('button', { name: /^Λήψη \(1\d\d(\.\d)? MB\)$/ }).waitFor();
    await mic('off').waitFor();
    await box.getByRole('button', { name: 'Όχι τώρα' }).click();
    await box.waitFor({ state: 'detached' });
    page.off('request', note);
    assert(!sent.some((u) => /transcribe|moves|install/.test(u)), `στάλθηκε ήχος ή ξεκίνησε λήψη: ${sent.join(', ')}`);
  });

  await page.route('**/api/assistant/moves', (r) => r.fulfill({ json: { ready: true, missingModelBytes: 0, missingRuntime: false, learned: false } }));
  await page.route('**/api/assistant/moves/open', (r) => r.fulfill({ json: {} }));
  await page.route('**/api/assistant/moves/learn', (r) => {
    learned.push(r.request().postDataJSON().uci);
    return r.fulfill({ json: {} });
  });
  const given = new Map();
  const phrase = (r) => r.headers()['x-phrase'];
  // When more sound comes before the page has used an answer (the next tone on a busy computer, what the noise filter of
  // a Mac leaves behind), the page drops it and asks again about all of it: a real model would find the same move again.
  const dropped = (id) => {
    const a = given.get(id);
    given.delete(id);
    if (a && !a.until) answers.unshift(a);
  };
  const watchPage = () => {
    const { fetch } = window;
    window.fetch = (url, init) => {
      if (!String(url).endsWith('/api/assistant/moves/hear')) return fetch(url, init);
      const id = crypto.randomUUID();
      init.signal?.addEventListener('abort', () => window.phraseDropped(id));
      return fetch(url, { ...init, headers: { ...init.headers, 'x-phrase': id } });
    };
    let last = '';
    setInterval(() => {
      const text = document.querySelector('section.window.active .voice-line')?.textContent ?? '';
      if (text !== last) window.voiceLine((last = text));
    }, 50);
  };
  await page.exposeFunction('phraseDropped', (id) => {
    note(`dropped ${id.slice(0, 4)}`);
    dropped(id);
  });
  await page.exposeFunction('voiceLine', (text) => note(`the page says «${text}»`));
  await page.addInitScript(watchPage);
  await page.evaluate(watchPage);
  page.on('requestfailed', (r) => dropped(phrase(r)));
  page.on('requestfinished', (r) => given.get(phrase(r))?.took());
  await page.route('**/api/assistant/moves/hear', async (r) => {
    const a = answers.shift();
    const id = phrase(r.request()) ?? '';
    note(`phrase ${id.slice(0, 4)}: ${a ? JSON.stringify([a.said, a.maybe]) : 'noise'}`);
    if (a) {
      asked = r.request().postDataJSON();
      given.set(id, a);
    }
    if (a?.until) a.took();
    await a?.until;
    await r.fulfill(a?.error ? { status: 503, json: { error: a.error } } : { json: { said: a?.said ?? [], maybe: a?.maybe ?? [], half: false, noise: a?.noise ?? !a } }).catch(() => {});
  });

  await check('Φωνή στην ανάλυση: δεν ρωτάει, το «no» παίζει τη δεύτερη, το «no, c4» ό,τι είπα', async () => {
    await keys('Alt+m');
    await mic('on').waitFor();
    await heard([e4, d4]);
    await waitFen(E4);
    await line('πες no για d4');
    await heard([command('no')]);
    await waitFen(D4);
    assert(asked.before === START, '«no» χωρίς την προηγούμενη θέση');
    await heard([{ ...move('c2c4', 'c4'), kind: 'fix' }]);
    await waitFen(C4);
    assert((await moves()) === 1, 'έμεινε κίνηση που πήρα πίσω');
    await heard([move('e7e5', 'e5')]);
    await page.waitForFunction(() => document.querySelectorAll('section.window.active .notation .move').length === 2);
    assert(learned.at(-1) === 'c2c4', `έμαθε ${learned.join(', ')}, όχι την κίνηση που έμεινε`);
    await heard([command('undo')]);
    await waitFen(C4);
    await heard([command('back')]);
    await waitFen(START);
    await heard([command('forward')]);
    await waitFen(C4);
  });

  await check('Φωνή: όταν δεν καταλαβαίνει το δείχνει και το λέει με ήχο, ως τρεις φορές στη σειρά, και ποτέ για θόρυβο ή «yes»', async () => {
    await page.evaluate(() => {
      const { start } = OscillatorNode.prototype;
      window.tones = 0;
      OscillatorNode.prototype.start = function (...a) {
        window.tones++;
        return start.apply(this, a);
      };
    });
    const tones = async (n, what) => {
      await sleep(900);
      const now = await page.evaluate(() => window.tones);
      assert(now === n, `${what}: ${now} τόνοι, όχι ${n}`);
    };
    await heard([command('yes')]);
    await heard([], { noise: true });
    await tones(0, 'θόρυβος και «yes»');
    await heard([]);
    await line('Δεν το κατάλαβα. Πες το ξανά');
    await mic('again').waitFor();
    for (let i = 0; i < 4; i++) await heard([]);
    await tones(6, 'πέντε φορές στη σειρά');
    await waitFen(C4);
    // refused, with nothing else to play: back, and not again
    await heard([move('b7b5', 'b5', -6), move('f7f6', 'f6', -12)]);
    await page.waitForFunction(() => document.querySelectorAll('section.window.active .notation .move').length === 2);
    await heard([command('no')]);
    await line('Πες την ξανά');
    await waitFen(C4);
    await heard([move('b7b5', 'b5', -6)]);
    await tones(10, 'μετά το «no»');
    await waitFen(C4);
  });

  await check('Φωνή: κίνηση που δεν ακούστηκε καθαρά τη ρωτάει· «yes» ή ξανά η ίδια την παίζει, «no» ρωτάει την επόμενη', async () => {
    const maybe = [{ ...d4, score: -15 }, { ...e4, score: -16 }];
    const confirm = (text) => win().locator('.voice-line.confirm', { hasText: text }).waitFor();
    const back = async () => {
      await heard([command('back')]);
      await waitFen(START);
    };
    await back();
    await heard([], { maybe });
    await confirm('d4;');
    await waitFen(START);
    await heard([command('yes')]);
    await waitFen(D4);
    assert(asked.confirming && asked.question === null, 'όσο ρωτάει πρέπει να ακούει και τις άλλες κινήσεις');
    assert(learned.at(-1) === 'd2d4', `έμαθε ${learned.join(', ')}, όχι την κίνηση που επιβεβαίωσα`);
    await back();
    await heard([], { maybe });
    await confirm('d4;');
    await heard([], { maybe: maybe.slice(0, 1) });
    await waitFen(D4);
    await back();
    await heard([], { maybe });
    await heard([command('no')]);
    await confirm('e4;');
    await win().locator('.voice-line.confirm').getByRole('button', { name: 'yes' }).click();
    await waitFen(E4);
    await back();
    await heard([], { maybe });
    await confirm('d4;');
    await win().locator('.voice-line.confirm').getByRole('button', { name: 'no' }).click();
    await confirm('e4;');
    await heard([command('no')]);
    await line('Δεν το κατάλαβα. Πες το ξανά');
    await waitFen(START);
  });

  await check('Φωνή: το «no» δεν αγγίζει ό,τι άλλαξε με το ποντίκι, και η καθυστερημένη απάντηση πετιέται', async () => {
    await waitFen(START);
    await clickMove('e2', 'e4');
    await waitFen(E4);
    await heard([command('no')]);
    await heard([]);
    await waitFen(E4);
    let free;
    const until = new Promise((r) => (free = r));
    await heard([move('c7c5', 'c5')], { until });
    await clickMove('e7', 'e5');
    await waitFen(E4E5);
    free();
    await heard([]);
    await waitFen(E4E5);
  });

  // (the chat of the Assistant is one more place with a microphone)
  await ok('POST', '/api/assistant/config', { enabled: true });
  await check('Φωνή: μία δουλειά κάθε μικρόφωνο, Alt+M κατά το πεδίο, κλείσιμο με την καρτέλα', async () => {
    // (the chat may use the browser's own recognition: here an empty one)
    await page.evaluate(() => {
      window.SpeechRecognition = window.webkitSpeechRecognition = class {
        start() {}
        stop() {}
        abort() {}
      };
    });
    await page.locator('.ra-launcher').dispatchEvent('click'); // (a message may stand in front of it)
    await page.locator('.ra-foot input[type=text]').click();
    await page.keyboard.press('Alt+m');
    await mic('off').waitFor();
    await keys('Alt+m');
    await mic('on').waitFor();
    await page.locator('.ra-head button').last().click();
    await page.locator('[data-guide="tab-library"]').click();
    await page.locator('.tab', { hasText: 'Νέα παρτίδα' }).last().click();
    await mic('off').waitFor();
    await leave();
  });

  await check('Φωνή στην Εκπαίδευση: ίδιοι κανόνες με το ποντίκι, ρωτάει όταν δύο είναι κοντά', async () => {
    await page.locator('[data-guide="tab-library"]').click();
    await win().locator('.db-card').filter({ hasText: dbName }).getByRole('button', { name: 'Άνοιγμα' }).click();
    await openGame();
    const before = await moves();
    await win().locator('.bw-tb', { hasText: 'Εκπαίδευση' }).click();
    await openMic();
    await heard([move('a2a3', 'a3')]);
    await line('Όχι αυτή');
    await waitFen(FEN.start);
    // the chat goes through the same door
    const chat = async (text) => {
      await page.locator('.ra-foot input[type=text]').fill(text);
      await page.locator('.ra-foot input[type=text]').press('Enter');
    };
    await page.locator('.ra-launcher').dispatchEvent('click');
    await chat('h3 h6');
    await sleep(300);
    await waitFen(FEN.start);
    await page.locator('.ra-launcher').dispatchEvent('click');
    await heard([d4, e4]);
    await win().locator('.voice-line.ask button').nth(1).waitFor();
    assert((await win().locator('svg.board .voice-number').count()) === 2, 'λείπουν τα νούμερα από τη σκακιέρα');
    await keys('2');
    await waitFen(E4);
    await win().locator('.bw-tb', { hasText: 'Τέλος εκπαίδευσης' }).click();
    assert((await moves()) === before, 'μπήκε κίνηση στην παρτίδα');
  });

  await check('Φωνή: το forward σε διακλάδωση ανοίγει τη λίστα και διαλέγω με νούμερο', async () => {
    await heard([command('forward')]);
    await waitFen(FEN.e4e5);
    await heard([command('forward')]);
    await win().getByRole('listbox', { name: 'Επιλογή βαριάντας' }).waitFor();
    await heard([{ kind: 'answer', index: 1, score: -1 }]);
    await waitFen(FEN.f4);
    assert(asked.question?.length === 2, 'δεν στάλθηκαν οι βαριάντες');
    await leave();
  });

  await check('Φωνή σε παρτίδα με τη μηχανή: δεν παίζει για τη μηχανή, και λέει τις κινήσεις της', async () => {
    const { ui } = await ok('GET', '/api/settings');
    await ok('PUT', '/api/settings', { ui: { ...ui, voiceSpeakOpponent: true } });
    await page.reload();
    await win().waitFor();
    // only the phrases of the voice are started with a place and a length
    await page.evaluate(() => {
      const { start } = AudioBufferSourceNode.prototype;
      window.phrases = [];
      AudioBufferSourceNode.prototype.start = function (...when) {
        if (when.length === 3) window.phrases.push(when[2]);
        return start.apply(this, when);
      };
    });
    await newBoard();
    await win().locator('.bw-tb:has(.lucide-ellipsis)').click();
    await page.locator('.context-menu button', { hasText: 'Παίξε με μηχανή' }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Έναρξη' }).click();
    await openMic();
    await heard([e4]);
    await waitFen(E4);
    await heard([move('c7c5', 'c5')]);
    await line('Δεν παίζεις εσύ τώρα');
    await waitFen(E4);
    await waitFen(E4E5);
    // "it is not your move now", "e5"
    await page.waitForFunction(() => window.phrases.length === 2);
    const seconds = await page.evaluate(() => window.phrases);
    assert(seconds[0] > 1 && seconds[1] > 0.4 && seconds[1] < 1, `οι φράσεις κράτησαν ${seconds.join(' και ')} δευτερόλεπτα`);
    await heard([move('g1f3', 'Nf3')]);
    await waitFen(FEN.nf3);
    await leave();
    await ok('PUT', '/api/settings', { ui });
    await page.reload();
    await win().waitFor();
  });

  await check('Φωνή στην εξάσκηση στα λάθη: ίδια με το ποντίκι, τα βελάκια δεν κάνουν τίποτα', async () => {
    await newBoard();
    for (const [a, b] of [['f2', 'f3'], ['e7', 'e5'], ['g2', 'g4']]) await clickMove(a, b);
    await page.waitForFunction(() => document.querySelectorAll('section.window.active .notation .move').length === 3);
    await win().getByRole('button', { name: 'Πλήρης ανάλυση' }).click();
    await win().getByRole('button', { name: 'Έναρξη' }).click();
    await win().getByRole('button', { name: /^Εξάσκηση στα λάθη/ }).click({ timeout: 15_000 });
    await win().locator('.mode-banner.practice').waitFor();
    await waitFen(F3E5);
    await openMic();
    for (const c of ['back', 'undo', 'forward']) await heard([command(c)]);
    await heard([move('c2c4', 'c4'), { ...d4, score: -1.2 }]);
    await waitFen(F3E5);
    await win().locator('.voice-line.ask button').nth(1).waitFor();
    await heard([{ kind: 'answer', index: 1, score: -1 }]);
    await win().locator('.mode-banner.practice.ok').waitFor();
    await win().locator('.mode-banner.practice').getByRole('button', { name: 'Έξοδος' }).click();
    await waitFen(F3E5);
    assert((await moves()) === 3, 'μπήκε κίνηση στην παρτίδα');
    await leave();
  });

  await check('Φωνή σε κοινή ανάλυση: ούτε κρυμμένες κινήσεις ανοίγει, ούτε κλειδωμένη σκακιέρα παίζει', async () => {
    // a guest in a room of a made-up relay: the host hides the moves, later also locks the board
    let relay = null;
    const rules = (editors, hideMoves) => relay.send(JSON.stringify({ t: 'rules', rules: { editors, silenced: [], hideMoves } }));
    await page.routeWebSocket('ws://relay.test/**', (ws) => {
      relay = ws;
      ws.send(JSON.stringify({ t: 'welcome', pid: 'g1', role: 'guest', v: 3 }));
      ws.send(JSON.stringify({ t: 'init', pgn: '1. e4 e5 *', seq: 1, chat: [], presence: { online: ['h', 'g1'], names: { h: 'A', g1: 'B' } }, cursors: {}, engine: null, host: 'h', rules: { editors: ['g1'], silenced: [], hideMoves: true } }));
    });
    await page.evaluate(() => localStorage.setItem('kb.share.last', JSON.stringify({ server: 'http://relay.test', id: 'room', token: 't', title: 'Δωμάτιο', at: Date.now() })));
    await page.locator('.tab', { hasText: 'Κοινή ανάλυση' }).click();
    await win().getByRole('button', { name: /Δωμάτιο|Συνέχισε|Συνέχεια|Επιστροφή/ }).first().click();
    await win().locator('.voice-mic').waitFor();
    await page.waitForFunction(() => document.querySelector('section.window.active .nav-bar button[title^="Μπροστά"]')?.disabled);
    await waitFen(START);
    await openMic();
    await heard([command('forward')]);
    await heard([]);
    await waitFen(START);
    rules([], false);
    await page.waitForFunction(() => !document.querySelector('section.window.active .nav-bar button[title^="Μπροστά"]')?.disabled);
    await heard([d4]);
    await line('Δεν παίζεις εσύ τώρα');
    await waitFen(START);
    await heard([command('forward')]);
    await waitFen(E4);
  });

  await check('Φωνή σε τυφλή παρτίδα με φίλο: φαίνεται από την αναμονή, γράφω ή λέω την κίνηση, κάθε κίνηση ακούγεται μία φορά, το undo ρωτά τον φίλο', async () => {
    // a made-up relay, and a friend who plays what the test says
    const sent = [];
    let relay = null;
    let room = null;
    const state = () => relay.send(JSON.stringify({ t: 'state', state: room, online: { host: true, guest: room.guestJoined }, now: Date.now() }));
    const play = (by, uci) => {
      const out = applyMove(room, by, uci, room.moves.length, Date.now());
      assert(out.ok, out.error);
      room = out.state;
      state();
    };
    await page.route('http://friend.test/api/new', (r) => {
      room = newRoom({ id: 'abcd2345', tc: null, hostColor: 'w', hostName: 'A' }, Date.now());
      return r.fulfill({ json: { id: room.id, token: 't' }, headers: { 'access-control-allow-origin': '*' } });
    });
    await page.routeWebSocket('ws://friend.test/**', (ws) => {
      relay = ws;
      ws.onMessage((text) => {
        const m = JSON.parse(text);
        sent.push(m.t);
        if (m.t === 'move') play('w', m.uci);
      });
      ws.send(JSON.stringify({ t: 'welcome', role: 'host' }));
      state();
    });
    const { ui } = await ok('GET', '/api/settings');
    await ok('PUT', '/api/settings', { ui: { ...ui, playServer: 'http://friend.test', friend: { name: 'A', color: 'white', tc: '', via: 'link' } } });
    await page.reload();
    await win().waitFor();
    // the phrases of the voice are started with a place and a length, the sound of a move is not
    await page.evaluate(() => {
      const { start } = AudioBufferSourceNode.prototype;
      window.heard = { moves: 0, phrases: 0 };
      AudioBufferSourceNode.prototype.start = function (...when) {
        window.heard[when.length === 3 ? 'phrases' : 'moves']++;
        return start.apply(this, when);
      };
    });
    const sounds = async (moves, phrases, what) => {
      await sleep(500);
      const h = await page.evaluate(() => window.heard);
      assert(h.moves === moves && h.phrases === phrases, `${what}: ${h.moves} ήχοι και ${h.phrases} φράσεις, όχι ${moves} και ${phrases}`);
    };
    await page.locator('.tab', { hasText: 'Παίξε' }).first().click();
    await page.locator('.imp-card', { hasText: 'Φίλος' }).first().click();
    const on = page.locator('.improve-page.on');
    const list = (san) => on.locator('.bots-moves', { hasText: san }).waitFor();
    await on.getByRole('button', { name: 'Άδεια σκακιέρα' }).click();
    await on.getByRole('button', { name: 'Φτιάξε link' }).click();
    // the friend is awaited: what was chosen shows already, and the microphone stands in its place
    const pieces = () => on.locator('.bots-boardbox image[data-sq]').count();
    await on.locator('.play-blind-bar').waitFor();
    assert((await pieces()) === 0, 'φαίνονται κομμάτια στην αναμονή');
    assert(await mic().isDisabled(), 'το μικρόφωνο ανοίγει χωρίς τον φίλο');
    await on.getByRole('button', { name: 'Ματιά στη σκακιέρα' }).click();
    assert((await pieces()) === 32, 'η ματιά δεν δείχνει τα κομμάτια');
    room = { ...room, guestJoined: true, names: { host: 'A', guest: 'B' } };
    state();
    await on.getByText('Σειρά σου', { exact: true }).waitFor();
    assert((await pieces()) === 0, 'φαίνονται κομμάτια');
    await on.locator('.tx-type input').fill('e4');
    await on.locator('.tx-type input').press('Enter');
    await list('e4');
    await sounds(1, 0, 'η δική μου κίνηση');
    play('b', 'e7e5');
    await list('e5');
    await sounds(2, 1, 'η κίνηση του φίλου');
    await openMic();
    await heard([move('g1f3', 'Nf3')]);
    await list('f3');
    await heard([command('undo')]);
    for (let i = 0; i < 40 && !sent.includes('takeback'); i++) await sleep(50);
    assert(sent.includes('takeback'), 'το undo δεν ρώτησε τον φίλο');
    assert(room.moves.join(' ') === 'e2e4 e7e5 g1f3', `παίχτηκε ${room.moves.join(' ')}`);
    await page.evaluate(() => localStorage.removeItem('kb.friend.room'));
    await ok('PUT', '/api/settings', { ui });
    await page.reload();
    await win().waitFor();
  });

  await check('Φωνή «Χωρίς χέρια»: ανοίγει με τη σκακιέρα, το stop μόνο κοιμίζει, ξυπνά με wake up', async () => {
    const { ui } = await ok('GET', '/api/settings');
    await ok('PUT', '/api/settings', { ui: { ...ui, voiceHandsFree: true } });
    await page.reload();
    await win().waitFor();
    await newBoard();
    await mic('on').waitFor();
    await heard([command('stop')]);
    await mic('asleep').waitFor();
    await heard([e4]);
    await heard([]);
    await waitFen(START);
    await heard([command('wake')]);
    await mic('on').waitFor();
    // an error passes: nobody could open the microphone again
    expected.push('503 POST /api/assistant/moves/hear');
    await heard([], { error: 'Σφάλμα δοκιμής' });
    await line('Σφάλμα δοκιμής');
    await heard([e4]);
    await waitFen(E4);
    await leave();
    await ok('PUT', '/api/settings', { ui });
    await page.reload();
    await win().waitFor();
  });

  await check('Ρύθμιση φωνής: μαθαίνει μόνο την κίνηση που ζήτησε, και στο τέλος κλείνει το μικρόφωνο', async () => {
    learned.length = 0;
    await page.evaluate(() => {
      const { stop } = MediaStreamTrack.prototype;
      window.stopped = 0;
      MediaStreamTrack.prototype.stop = function () {
        window.stopped++;
        return stop.call(this);
      };
    });
    await page.getByRole('button', { name: 'Ρυθμίσεις', exact: true }).click();
    await win().getByRole('button', { name: /^Ρύθμιση φωνής/ }).click();
    const box = page.getByRole('dialog', { name: /^Ρύθμιση φωνής/ });
    const asks = (san) => box.locator('.voice-cal-say', { hasText: san }).waitFor();
    await asks('a4');
    // the letter may be heard wrong, another move is not what it asked for
    await heard([move('g1f3', 'Nf3')]);
    await box.getByText('Δεν ακούστηκε καθαρά').waitFor();
    assert(!learned.length, `έμαθε από άλλη κίνηση: ${learned.join(', ')}`);
    await heard([move('h2h4', 'h4'), move('a2a4', 'a4', -1.4)]);
    for (const f of 'bcdefg') {
      await asks(`${f}4`);
      await heard([move(`${f}2${f}4`, `${f}4`)]);
    }
    await asks('h4');
    await box.getByRole('button', { name: 'Παράλειψη' }).click();
    await box.getByText('Η φωνή σου ρυθμίστηκε').waitFor();
    assert(learned.join(' ') === 'a2a4 b2b4 c2c4 d2d4 e2e4 f2f4 g2g4', `έμαθε ${learned.join(', ')}`);
    assert((await page.evaluate(() => window.stopped)) === 1, 'το μικρόφωνο έμεινε ανοιχτό');
    await box.getByRole('button', { name: 'Τέλος' }).click();
    await leave();
  });

  await check('Φωνή «Πάτα και μίλα»: ακούει μόνο όσο κρατάω το Space, και το Space μένει για τα κείμενα', async () => {
    const { ui, showCoordinates } = await ok('GET', '/api/settings');
    // (the coordinates show which side is below)
    await ok('PUT', '/api/settings', { showCoordinates: true, ui: { ...ui, voicePushToTalk: true } });
    await page.reload();
    await win().waitFor();
    await newBoard();
    let asks = 0;
    const note = (r) => r.url().endsWith('/api/assistant/moves/hear') && asks++;
    page.on('request', note);
    const hold = async (...said) => {
      const sent = heard(...said);
      await page.keyboard.down('Space');
      await sleep(900);
      await page.keyboard.up('Space');
      await sent;
    };
    // the first press opens the microphone, and what was said meanwhile counts
    await mic('off').waitFor();
    await hold([e4]);
    await waitFen(E4);
    await mic('standby').waitFor();
    // the room is loud all the time, the key is up
    await sleep(1800);
    assert(asks === 1, `στάλθηκαν ${asks} φράσεις χωρίς να κρατάω το πλήκτρο`);
    // the button of the last click does not take the key, a text field does
    const side = () => win().locator('svg.board text').first().textContent();
    const was = await side();
    await win().locator('.nav-bar button[title^="Γύρισμα"]').click();
    const turned = await side();
    assert(turned !== was, 'δεν γύρισε η σκακιέρα');
    await hold([move('e7e5', 'e5')]);
    await waitFen(E4E5);
    assert((await side()) === turned, 'το Space πάτησε ξανά το κουμπί');
    await page.evaluate(() => {
      const box = document.createElement('textarea');
      box.id = 'e2e-text';
      document.querySelector('section.window.active').append(box);
      box.focus();
    });
    await page.keyboard.type('a b');
    assert((await page.locator('#e2e-text').inputValue()) === 'a b', 'το Space δεν έγραψε κενό');
    await sleep(600);
    assert(asks === 2, `στάλθηκαν ${asks} φράσεις, όχι 2`);
    page.off('request', note);
    await page.locator('#e2e-text').evaluate((el) => el.remove());
    await leave();
    await ok('PUT', '/api/settings', { showCoordinates, ui });
    await page.reload();
    await win().waitFor();
  });
  await page.unrouteAll({ behavior: 'ignoreErrors' });
  return expected;
}
