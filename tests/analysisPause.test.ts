/** The live analysis stands still while a spoken move is recognized, and goes on by itself. */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { AnalysisManager } from '../src/server/analysis.ts';
import type { EngineConfig } from '../src/server/library.ts';

const START = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
const AFTER_E4 = 'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1';
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kb-pause-'));
const script = path.join(dir, 'fake.mjs');
const log = path.join(dir, 'log.txt');
// writes down every "position" and "stop", and searches until it is stopped
fs.writeFileSync(
  script,
  `import fs from 'node:fs';
import readline from 'node:readline';
const out = (s) => process.stdout.write(s + '\\n');
let searching = false;
readline.createInterface({ input: process.stdin }).on('line', (l) => {
  if (l === 'uci') out('id name Fake\\nuciok');
  else if (l === 'isready') out('readyok');
  else if (l.startsWith('position fen ')) fs.appendFileSync(${JSON.stringify(log)}, l.slice(13).split(' ')[1] + ' ');
  else if (l.startsWith('go')) { searching = true; out('info depth 1 multipv 1 score cp 20 nodes 1 nps 1 time 0 pv ' + 'e2e4'); }
  else if (l === 'stop') { fs.appendFileSync(${JSON.stringify(log)}, 'stop '); if (searching) out('bestmove e2e4'); searching = false; }
  else if (l === 'quit') process.exit(0);
});
`,
);
const config = { id: 'fake', name: 'Fake', path: process.execPath, args: [script] } as unknown as EngineConfig;
let m: AnalysisManager;
const make = () => (m = new AnalysisManager(() => [config]));
// on a busy computer "stop" is sent again before the engine has answered the first one; that changes nothing
const steps = () => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().replace(/(stop )+stop/g, 'stop') : '');
const until = async (want: string) => {
  for (let i = 0; i < 100 && steps() !== want; i++) await new Promise((r) => setTimeout(r, 20));
  expect(steps()).toBe(want);
};
afterEach(() => {
  m.closeAll();
  fs.rmSync(log, { force: true });
});
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

describe('pausing the live analysis', () => {
  it('stops, and goes on with the same position', async () => {
    await make().start('board', 'fake', START, 1);
    await until('w');
    const goOn = m.pause();
    await until('w stop');
    goOn();
    await until('w stop w');
    // twice is once
    goOn();
    await until('w stop w');
  });

  it('a new position meanwhile waits, and only that one is searched', async () => {
    await make().start('board', 'fake', START, 1);
    await until('w');
    const [a, b] = [m.pause(), m.pause()];
    await until('w stop');
    await m.start('board', 'fake', AFTER_E4, 1);
    a();
    await new Promise((r) => setTimeout(r, 60));
    expect(steps()).toBe('w stop');
    b();
    await until('w stop b');
  });

  it('an analysis that the user stopped does not come back', async () => {
    await make().start('board', 'fake', START, 1);
    await until('w');
    const goOn = m.pause();
    await until('w stop');
    await m.stop('board');
    goOn();
    await new Promise((r) => setTimeout(r, 80));
    expect(steps()).toBe('w stop');
  });
});

describe('an engine that is still starting', () => {
  it('closes without an error when its window closes or chooses another engine', async () => {
    const other = { ...config, id: 'other' } as EngineConfig;
    m = new AnalysisManager(() => [config, other]);
    const closed = m.start('board', 'fake', START, 1);
    m.close('board');
    await expect(closed).resolves.toEqual({ engine: '' });

    const first = m.start('board', 'fake', START, 1);
    const second = m.start('board', 'other', AFTER_E4, 1);
    await expect(first).resolves.toEqual({ engine: '' });
    await expect(second).resolves.toEqual({ engine: 'Fake' });
    await until('b');
  });

  it('still says when it does not start by itself', async () => {
    m = new AnalysisManager(() => [{ ...config, path: path.join(dir, 'missing.exe') } as EngineConfig]);
    await expect(m.start('board', 'fake', START, 1)).rejects.toThrow('missing.exe');
  });
});
