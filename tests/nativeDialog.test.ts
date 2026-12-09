import { fork } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';

it('routes a desktop dialog over IPC and preserves selected Unicode paths', async () => {
  const entry = new URL('../src/server/nativeDialog.ts', import.meta.url).href;
  const script = `import { electronDialog } from ${JSON.stringify(entry)};
    const paths = await electronDialog({kind:'open',initialDir:'',name:''});
    process.send({type:'finished',paths}); process.disconnect();`;
  const child = fork(fileURLToPath(new URL('../src/server/nativeDialog.ts', import.meta.url)), [], {
    execArgv: ['--input-type=module', '-e', script],
    env: { ...process.env, RURU_ELECTRON: '1' },
    stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
  });
  try {
    const paths = await new Promise<unknown>((resolve, reject) => {
      child.on('error', reject);
      child.on('exit', (code) => { if (code) reject(new Error(`Dialog child exited ${code}`)); });
      child.on('message', (value: unknown) => {
        const msg = value as { type: string; id: string; paths?: unknown };
        if (msg.type === 'native-dialog') {
          child.send({ type: 'native-dialog-result', id: 'unrelated', paths: [] });
          child.send({ type: 'native-dialog-result', id: msg.id, paths: ['/tmp/Chess books/Spiele α.pgn'] });
        } else if (msg.type === 'finished') resolve(msg.paths);
      });
    });
    expect(paths).toEqual(['/tmp/Chess books/Spiele α.pgn']);
  } finally { child.kill(); }
});
