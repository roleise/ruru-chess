/** The speech model for spoken moves: downloaded from a local server, checked, and put in its place whole or not at all. */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import type { ModelDownload } from '../../src/core/assistant/types.ts';
import { installVoiceModel, modelInstalled, MODEL_FILES, registerVoiceModel, VOICE_MODEL } from '../../src/server/assistant/voiceModel.ts';
import type { PackSource } from '../../src/server/books/scanpack.ts';
import { sevenZipPath } from '../../src/server/db/importer.ts';
import { Router } from '../../src/server/http.ts';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ruru-voice-model-'));
const dest = path.join(root, 'app', 'speech', 'base.en');
const before = process.env.KNIGHTBASE_SPEECH_DIR;
let server: http.Server;
const sources: Record<string, PackSource> = {};

beforeAll(async () => {
  const zips: Record<string, Buffer> = {};
  // as the real archive: the files stand in a folder, with a text next to them
  for (const [name, files] of [['good', [...MODEL_FILES, 'README.txt']], ['half', MODEL_FILES.slice(1)]] as const) {
    const dir = path.join(root, name, 'base.en');
    fs.mkdirSync(dir, { recursive: true });
    for (const f of files) fs.writeFileSync(path.join(dir, f), `${name} ${f}`);
    const zip = path.join(root, `${name}.zip`);
    execFileSync(sevenZipPath(), ['a', '-tzip', zip, dir], { stdio: 'ignore' });
    zips[name] = fs.readFileSync(zip);
  }
  server = http.createServer((req, res) => res.end(zips[path.basename(req.url!, '.zip')]));
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  for (const [name, zip] of Object.entries(zips)) sources[name] = { url: `${base}/${name}.zip`, bytes: zip.length, sha256: crypto.createHash('sha256').update(zip).digest('hex') };
  process.env.KNIGHTBASE_SPEECH_DIR = dest;
});
afterAll(() => {
  if (before === undefined) delete process.env.KNIGHTBASE_SPEECH_DIR;
  else process.env.KNIGHTBASE_SPEECH_DIR = before;
  server.close();
  fs.rmSync(root, { recursive: true, force: true });
});

const app = path.join(root, 'app');
const left = () => fs.readdirSync(path.join(app, '_downloads'));

describe('speech model download', () => {
  it('is pinned by size and SHA-256', () => {
    expect(VOICE_MODEL.url).toMatch(/^https:\/\/github\.com\/RuruChess\/ruru-chess\/releases\/download\/v\d+\.\d+\.\d+\/[\w.-]+\.zip$/);
    expect(VOICE_MODEL.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(VOICE_MODEL.bytes).toBeGreaterThan(100_000_000);
  });

  it('a wrong or incomplete archive changes nothing and leaves nothing behind', async () => {
    fs.mkdirSync(dest, { recursive: true });
    fs.writeFileSync(path.join(dest, 'old.txt'), 'old');
    await expect(installVoiceModel({ ...sources.good, sha256: '0'.repeat(64) }, app, dest, () => {})).rejects.toThrow(/SHA-256/);
    await expect(installVoiceModel(sources.half, app, dest, () => {})).rejects.toThrow(/hear\.onnx/);
    expect(fs.readdirSync(dest)).toEqual(['old.txt']);
    expect(fs.readdirSync(path.dirname(dest))).toEqual(['base.en']);
    expect(left()).toEqual([]);
    expect(modelInstalled()).toBe(false);
  });

  it('starts from the app, tells how far it is, and puts only the files of the model in place', async () => {
    const r = new Router();
    const events: ModelDownload[] = [];
    r.broadcast = (event: string, data: unknown) => void (event === 'voiceModel' && events.push({ ...(data as ModelDownload) }));
    const state = registerVoiceModel(r, sources.good, () => app);
    expect(state()).toBeNull();
    const web = http.createServer((req, res) => void r.handle(req, res));
    await new Promise<void>((ok) => web.listen(0, '127.0.0.1', ok));
    try {
      const post = async () => (await (await fetch(`http://127.0.0.1:${(web.address() as AddressInfo).port}/api/assistant/moves/install`, { method: 'POST' })).json()) as ModelDownload;
      // asked twice: one download
      expect(await Promise.all([post(), post()])).toMatchObject([{ total: sources.good.bytes }, { total: sources.good.bytes }]);
      await expect.poll(() => state()?.status).toBe('done');
    } finally {
      web.close();
    }
    expect(events.filter((e) => e.status === 'done')).toHaveLength(1);
    expect(events.at(-1)).toMatchObject({ status: 'done', got: sources.good.bytes });
    expect(fs.readdirSync(dest).sort()).toEqual([...MODEL_FILES].sort());
    expect(fs.readFileSync(path.join(dest, 'hear.onnx'), 'utf8')).toBe('good hear.onnx');
    expect(modelInstalled()).toBe(true);
    expect(left()).toEqual([]);
  });
});
