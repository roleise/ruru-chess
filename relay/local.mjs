// The relay on this computer, for the tests (test-social.mjs, test-share.mjs): own port, and storage in `dir` only.
import { spawn, execFileSync } from 'node:child_process';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
export const CONFIG = path.join(here, 'wrangler.jsonc');
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Waits until `fn` gives something (`null` when the time is over). */
export async function until(fn, ms = 10_000) {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > end) return null;
    await sleep(60);
  }
}

const freePort = () =>
  new Promise((resolve) => {
    const s = net.createServer().listen(0, '127.0.0.1', () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
  });

/** `vars`: secrets as "NAME:value". */
export async function startRelay(dir, { config = CONFIG, vars = [] } = {}) {
  const port = await freePort();
  const inspector = await freePort();
  const base = `http://127.0.0.1:${port}`;
  let log = '';
  const proc = spawn(
    process.execPath,
    [path.join(here, 'node_modules/wrangler/bin/wrangler.js'), 'dev', '--config', config, '--local', '--ip', '127.0.0.1', '--port', String(port), '--inspector-port', String(inspector), '--persist-to', dir, ...vars.flatMap((v) => ['--var', v])],
    { cwd: path.dirname(config), env: { ...process.env, WRANGLER_SEND_METRICS: 'false', CLOUDFLARE_CF_FETCH_ENABLED: 'false', CI: '1' } },
  );
  for (const s of [proc.stdout, proc.stderr]) s.on('data', (d) => (log += d));
  const relay = {
    base,
    log: () => log,
    async stop() {
      if (proc.exitCode === null) {
        const done = new Promise((r) => proc.once('exit', r));
        if (process.platform === 'win32') execFileSync('taskkill', ['/pid', String(proc.pid), '/T', '/F'], { stdio: 'ignore' });
        else proc.kill();
        await done;
      }
      await sleep(800);
    },
  };
  if (await until(() => fetch(`${base}/api/new`).then((r) => r.status === 405, () => false), 60_000)) return relay;
  await relay.stop();
  throw new Error(`δεν ξεκίνησε το wrangler\n${log}`);
}
