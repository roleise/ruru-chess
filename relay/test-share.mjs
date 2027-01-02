// Test the shared analysis on local wrangler with isolated temporary storage: a host and guests over real WebSockets.
//
//   npm run build:web && node test-share.mjs
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { sleep, startRelay, until } from './local.mjs';

let failed = 0;
let passed = 0;
const ok = (cond, text, extra) => {
  if (cond) return void passed++;
  failed++;
  console.error('✗', text, JSON.stringify(extra) ?? '');
};

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ruru-share-test-'));
let relay = null;

async function newRoom() {
  const r = await fetch(`${relay.base}/api/analysis/new`, { method: 'POST', body: JSON.stringify({ name: 'Teacher', pgn: '1. e4 e5 *', rules: true }) });
  return await r.json();
}

/** Someone in the room; `get(type)` gives the last message of a type. */
async function join(room, name, token = '') {
  const ws = new WebSocket(`${relay.base.replace('http', 'ws')}/wa/${room.id}?t=${token}&name=${name}`);
  const c = { msgs: [], code: 0 };
  ws.onmessage = (e) => c.msgs.push(JSON.parse(String(e.data)));
  ws.onclose = (e) => (c.code = e.code || -1);
  await new Promise((resolve, reject) => ((ws.onopen = resolve), (ws.onerror = reject)));
  c.send = (m) => ws.send(JSON.stringify(m));
  c.close = () => ws.close(1000);
  c.get = (t) => c.msgs.findLast((m) => m.t === t);
  c.until = (t, fn, ms) => until(() => c.msgs.findLast((m) => m.t === t && fn(m)), ms);
  const init = await c.until('init', () => true);
  c.init = init;
  c.pid = c.get('welcome').pid;
  c.token = c.get('welcome').token ?? token;
  return c;
}

async function quiz() {
  const FEN = 'r1bqkbnr/pppp1ppp/2n5/4p2Q/2B1P3/8/PPPP1PPP/RNB1K1NR w KQkq - 4 4';
  const room = await newRoom();
  const h = await join(room, 'Teacher', room.token);
  const a = await join(room, 'Anna');
  const b = await join(room, 'Bill');
  ok(h.get('welcome').v >= 4, 'έκδοση του relay', h.get('welcome'));
  h.send({ t: 'engine', info: { fen: FEN, depth: 20, lines: [{ cp: null, mate: 1, san: ['Qxf7#'] }] } });
  await a.until('engine', (m) => m.info);

  // only the host asks
  a.send({ t: 'ask', q: { fen: FEN, text: 'x', options: ['a', 'b'], right: ['0'], seconds: 30 } });
  h.send({ t: 'ask', q: { fen: FEN, text: 'Best move?', options: ['Qxf7#', 'd3', 'Nf3', 'Nc3'], right: ['0'], seconds: 30 } });
  const asked = await a.until('quiz', (m) => m.quiz);
  ok(asked?.quiz.text === 'Best move?' && asked.quiz.n === 1 && asked.quiz.phase === 'open' && asked.quiz.left > 29_000, 'η ερώτηση έφτασε', asked);
  ok((await a.until('engine', (m) => m.info === null)) !== null, 'η μηχανή του οικοδεσπότη κρύβεται');
  h.send({ t: 'engine', info: { fen: FEN, depth: 22, lines: [{ cp: null, mate: 1, san: ['Qxf7#'] }] } });

  // answers: the first one counts, nobody else learns it, the host cannot answer
  h.send({ t: 'answer', n: 1, a: '0' });
  a.send({ t: 'answer', n: 1, a: '0', line: ['h5f7', 'e1e8'] });
  a.send({ t: 'answer', n: 1, a: '1' });
  await b.until('quiz', (m) => m.quiz.answered.length === 1);
  ok(b.get('quiz').quiz.answered.join() === a.pid && a.get('quiz').quiz.mine === '0', 'φαίνεται μόνο ποιος απάντησε', b.get('quiz'));
  // a guest who comes later gets the question too, and so does one who comes back
  const c = await join(room, 'Late');
  ok(c.init.quiz?.phase === 'open' && c.init.quiz.answered.join() === a.pid, 'η ερώτηση σε όποιον έρχεται αργότερα', c.init.quiz);
  const a2 = await join(room, 'Anna', a.token);
  ok(a2.pid === a.pid && a2.init.quiz.mine === '0', 'όποιος ξαναμπαίνει βρίσκει την απάντησή του', a2.init.quiz);
  b.send({ t: 'answer', n: 1, a: '2' });
  c.send({ t: 'answer', n: 1, a: '2' });
  ok(await h.until('quiz', (m) => m.quiz.phase === 'closed'), 'κλείνει όταν απαντήσουν όλοι', h.get('quiz'));
  const seen = h.get('quiz').quiz;
  ok(seen.right.join() === '0' && seen.who[a.pid].line.join() === 'h5f7' && seen.who[a.pid].ms > 0 && seen.who[b.pid].a === '2', 'ο οικοδεσπότης έχει τις απαντήσεις και τις βαριάντες μόλις δοθούν', seen);
  const leaks = [a, a2, b, c].flatMap((x) => x.msgs).filter((m) => (m.t === 'quiz' || m.t === 'init') && m.quiz && (m.quiz.right || m.quiz.counts || m.quiz.who || m.quiz.won));
  ok(!leaks.length && ![a, b, c].some((x) => x.msgs.some((m) => m.t === 'engine' && m.info?.depth === 22)), 'τίποτα δεν διέρρευσε πριν από την απάντηση', leaks);

  // what a player thought: the host reads it as it is written, and only the host
  a.send({ t: 'note', n: 1, text: '  The secret\n thought ' });
  ok((await h.until('quiz', (m) => m.quiz.notes?.[a.pid]))?.quiz.notes[a.pid] === 'The secret thought', 'ο οικοδεσπότης διαβάζει τι σκέφτηκε', h.get('quiz'));
  ok((await a.until('quiz', (m) => m.quiz.note))?.quiz.note === 'The secret thought', 'όποιος το έγραψε το βρίσκει', a.get('quiz'));
  h.send({ t: 'note', n: 1, text: 'from the host' });
  b.send({ t: 'note', n: 2, text: 'for another question' });
  b.send({ t: 'note', n: 1, text: { toString: 5 } });
  b.send({ t: 'note', n: 1, text: 'x'.repeat(5000) });
  ok((await h.until('quiz', (m) => m.quiz.notes?.[b.pid]))?.quiz.notes[b.pid].length === 500 && !h.get('quiz').quiz.notes.h, 'το πολύ μακρύ κείμενο κόβεται', h.get('quiz').quiz.notes);
  await sleep(150);
  const read = [b, c].flatMap((x) => x.msgs).filter((m) => JSON.stringify(m).includes('secret') || m.quiz?.notes);
  ok(!read.length, 'κανείς άλλος δεν διαβάζει τι σκέφτηκε', read);

  a.send({ t: 'quiz', to: 'shown' });
  await sleep(150);
  ok(b.get('quiz').quiz.phase === 'closed', 'μόνο ο οικοδεσπότης δείχνει την απάντηση');
  h.send({ t: 'quiz', to: 'shown' });
  const shown = (await b.until('quiz', (m) => m.quiz.phase === 'shown'))?.quiz;
  ok(shown?.right.join() === '0' && shown.counts[2] === 2 && shown.counts[0] === 1 && !shown.who && shown.scores[a.pid] >= 9 && shown.scores[b.pid] === 0, 'απάντηση και φτερά', shown);
  ok(h.get('quiz').quiz.who?.[b.pid].a === '2', 'ο οικοδεσπότης βλέπει ποιος απάντησε τι', h.get('quiz'));

  // a move to find, with no time limit; the scores go on
  h.send({ t: 'ask', q: { fen: FEN, text: '', options: [], right: ['h5f7'], seconds: 0 } });
  await b.until('quiz', (m) => m.quiz.n === 2);
  b.send({ t: 'answer', n: 1, a: '0' });
  b.send({ t: 'answer', n: 2, a: 'e1e8' });
  b.send({ t: 'answer', n: 2, a: 'h5f7' });
  await h.until('quiz', (m) => m.quiz.n === 2 && m.quiz.answered.includes(b.pid));
  h.send({ t: 'quiz', to: 'shown' });
  ok((await b.until('quiz', (m) => m.quiz.n === 2 && m.quiz.phase === 'shown'))?.quiz.scores[b.pid] === 10, 'η δεύτερη ερώτηση', b.get('quiz'));

  // time is over: a late answer does not count
  h.send({ t: 'ask', q: { fen: FEN, text: '', options: ['a', 'b'], right: ['1'], seconds: 1 } });
  await b.until('quiz', (m) => m.quiz.n === 3);
  await sleep(1600);
  b.send({ t: 'answer', n: 3, a: '1' });
  await sleep(200);
  h.send({ t: 'quiz', to: 'shown' });
  ok((await b.until('quiz', (m) => m.quiz.n === 3 && m.quiz.phase === 'shown'))?.quiz.scores[b.pid] === 10 && !b.get('quiz').quiz.answered.length, 'απάντηση μετά τον χρόνο', b.get('quiz'));

  // the relay restarts (as when it sleeps): the quiz is still there
  const old = room;
  for (const x of [a, b, c, a2]) x.close();
  await sleep(300); // (the host last: otherwise somebody else becomes the host)
  h.close();
  await relay.stop();
  relay = await startRelay(dir);
  const h2 = await join(old, 'Teacher', old.token);
  ok(h2.init.quiz?.n === 3 && h2.init.quiz.scores[b.pid] === 10, 'το quiz μένει μετά από επανεκκίνηση του relay', h2.init.quiz);
  const b2 = await join(old, 'Bill', b.token);
  h2.send({ t: 'quiz', to: 'over' });
  const over = (await b2.until('quiz', (m) => m.quiz?.phase === 'over'))?.quiz;
  ok(over?.scores[b.pid] === 10 && !over.right, 'τελική κατάταξη', over);
  h2.send({ t: 'quiz', to: null });
  ok(await b2.until('quiz', (m) => m.quiz === null), 'το quiz έκλεισε');
  const d = await join(old, 'New');
  ok(!d.init.quiz, 'κλειστό quiz: τίποτα σε όποιον έρχεται');
  for (const x of [h2, b2, d]) x.close();
}

/** The host hides the names: a guest does not get the names of the other guests at all, in no message. */
async function names() {
  const room = await newRoom();
  const h = await join(room, 'Teacher', room.token);
  const a = await join(room, 'Anna');
  ok(h.get('welcome').v >= 5 && h.init.rules && a.init.presence.names.h === 'Teacher', 'έκδοση του relay για τα ονόματα', h.get('welcome'));
  a.send({ t: 'chat', text: 'first' });
  await h.until('chat', (m) => m.msg.text === 'first');
  a.send({ t: 'hideNames', on: true }); // (only the host may)
  a.send({ t: 'chat', text: 'second' });
  await h.until('chat', (m) => m.msg.text === 'second');
  ok(!h.get('rules'), 'μόνο ο οικοδεσπότης κρύβει τα ονόματα', h.get('rules'));
  h.send({ t: 'hideNames', on: true });
  await a.until('rules', (m) => m.rules.hideNames === true);
  a.msgs.length = 0;

  const b = await join(room, 'Bill');
  const c = await join(room, 'Cleo');
  ok(b.init.presence.names.h === 'Teacher' && b.init.presence.names[b.pid] === 'Bill' && b.init.presence.names[a.pid] === 'Guest 1' && b.init.chat[0].name === 'Guest 1', 'όποιος έρχεται βλέπει μόνο τον οικοδεσπότη και τον εαυτό του', b.init);
  b.send({ t: 'chat', text: 'hello' });
  c.send({ t: 'emote', id: 'gg' });
  c.send({ t: 'hand', up: true });
  c.send({ t: 'name', name: 'Cleopatra' });
  a.send({ t: 'chat', text: 'bye' });
  const FEN = 'r1bqkbnr/pppp1ppp/2n5/4p2Q/2B1P3/8/PPPP1PPP/RNB1K1NR w KQkq - 4 4';
  h.send({ t: 'ask', q: { fen: FEN, text: '', options: ['a', 'b'], right: ['0'], seconds: 0 } });
  await b.until('quiz', (m) => m.quiz);
  for (const x of [a, b, c]) x.send({ t: 'answer', n: 1, a: '0' });
  await h.until('quiz', (m) => m.quiz.answered.length === 3);
  h.send({ t: 'quiz', to: 'over' });
  for (const x of [a, b, c]) await x.until('quiz', (m) => m.quiz.phase === 'over');
  const all = h.get('presence').presence.names;
  ok(all[a.pid] === 'Anna' && all[b.pid] === 'Bill' && all[c.pid] === 'Cleopatra' && h.msgs.some((m) => m.msg?.name === 'Bill') && h.get('emote').name === 'Cleo', 'ο οικοδεσπότης τα βλέπει όλα', all);
  ok(a.get('presence').presence.online.length === 4 && a.get('hands').hands.join() === c.pid && a.get('emote').name === '', 'οι άλλοι βλέπουν πόσοι είναι', a.get('presence'));
  const known = { Anna: a, Bill: b, Cleo: c };
  const leaks = Object.entries(known).flatMap(([name, me]) => [a, b, c].filter((x) => x !== me && JSON.stringify(x.msgs).includes(name)).map((x) => [name, x.pid]));
  ok(!leaks.length, 'κανένα μήνυμα δεν έχει όνομα άλλου μαθητή', leaks);

  // another host: sees them all, and everyone sees who it is
  h.send({ t: 'transfer', pid: b.pid });
  await c.until('host', (m) => m.pid === b.pid);
  ok(b.get('presence').presence.names[a.pid] === 'Anna' && c.get('presence').presence.names[b.pid] === 'Bill' && c.get('presence').presence.names[a.pid] === 'Guest 1', 'νέος οικοδεσπότης', c.get('presence'));
  ok(h.get('presence').presence.names[a.pid] === 'Guest 1', 'ο παλιός οικοδεσπότης είναι τώρα όπως οι άλλοι', h.get('presence'));
  b.send({ t: 'hideNames', on: false });
  ok(await c.until('presence', (m) => m.presence.names[a.pid] === 'Anna'), 'τα ονόματα φαίνονται ξανά', c.get('presence'));
  for (const x of [a, c, h, b]) x.close();
}

/** Whoever sends without a stop goes out and the room goes on. A busy hand is never taken for one. */
async function flood() {
  const room = await newRoom();
  const h = await join(room, 'Teacher', room.token);
  const a = await join(room, 'Anna');
  const bad = await join(room, 'Bad');
  // the arrow key held down, and a comment that is saved with every letter
  for (let i = 0; i < 400; i++) h.send({ t: 'cursor', path: i % 2 ? ['e2e4'] : [] });
  for (let i = 1; i <= 100; i++) h.send({ t: 'pgn', pgn: `1. e4 {${'x'.repeat(i)}} e5 *` });
  ok((await a.until('pgn', (m) => m.pgn.includes('x'.repeat(100)))) && h.code === 0, 'πολλές κινήσεις και γράμματα μαζί περνούν', h.code);
  for (let i = 0; i < 3000; i++) bad.send({ t: 'chat', text: `spam ${i}` });
  ok(await until(() => bad.code === 4408), 'όποιος στέλνει χωρίς σταματημό βγαίνει', bad.code);
  h.send({ t: 'chat', text: 'still here' });
  ok(await a.until('chat', (m) => m.msg.text === 'still here'), 'το δωμάτιο συνεχίζει για τους άλλους');
  const back = await join(room, 'Bad', bad.token);
  ok(back.pid === bad.pid && back.code === 0, 'μπορεί να ξαναμπεί', back.code);
  for (const x of [back, a, h]) x.close();
}

/** Knocking at rooms without a stop, from one address. */
async function knocks() {
  const codes = [];
  while (codes.length < 140) codes.push(...(await Promise.all(Array.from({ length: 10 }, () => fetch(`${relay.base}/wa/aaaaaaaa`).then((r) => r.status)))));
  ok(!codes.slice(0, 60).includes(429) && codes.includes(429), 'όριο εισόδων ανά διεύθυνση', codes.indexOf(429));
}

try {
  relay = await startRelay(dir);
  await quiz();
  await names();
  await flood();
  await knocks();
} catch (e) {
  failed++;
  console.error('✗', e, '\n', relay?.log().slice(-3000));
} finally {
  await relay?.stop();
  await fs.promises.rm(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
}
console.log(`${passed} έλεγχοι εντάξει, ${failed} απέτυχαν`);
process.exitCode = failed ? 1 : 0;
