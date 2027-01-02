// "Human play" pack: the optional download that lets the owls play like people (src/server/maia2Pack.ts).
// Maia-2 (the .onnx of scripts/export-maia2.py) with onnxruntime-web, which runs it as WebAssembly: one archive for every
// system. Writes release/maia2-pack/Ruru-Chess-Human-Play-Pack.zip and prints size and SHA-256 for MAIA2_PACK.
// Usage: node scripts/make-maia2-pack.mjs <maia2_rapid.onnx>
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { sevenZipPath } from '../src/server/db/importer.ts';

const ORT = '1.31.1';
const model = process.argv[2];
if (!model) throw new Error('Δώσε το maia2_rapid.onnx (scripts/export-maia2.py)');
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const out = path.join(root, 'release', 'maia2-pack');
const stage = path.join(out, 'stage');
const npm = path.join(out, 'npm');
fs.rmSync(stage, { recursive: true, force: true });
fs.rmSync(npm, { recursive: true, force: true });
fs.mkdirSync(npm, { recursive: true });
fs.writeFileSync(path.join(npm, 'package.json'), '{ "private": true }');
execFileSync('npm', ['install', '--no-audit', '--no-fund', '--ignore-scripts', '--silent', `onnxruntime-web@${ORT}`], { cwd: npm, stdio: 'inherit', shell: process.platform === 'win32' });

const put = (src, rel) => {
  const dst = path.join(stage, rel);
  fs.mkdirSync(path.dirname(dst), { recursive: true });
  fs.cpSync(src, dst, { recursive: true });
};
const text = async (url, rel) => {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${url}: ${res.status}`);
  fs.writeFileSync(path.join(stage, rel), Buffer.from(await res.arrayBuffer()));
};
put(path.resolve(model), 'maia2_rapid.onnx');
for (const f of ['package.json', 'dist/ort.node.min.js', 'dist/ort-wasm-simd-threaded.mjs', 'dist/ort-wasm-simd-threaded.wasm']) put(path.join(npm, 'node_modules/onnxruntime-web', f), `node_modules/onnxruntime-web/${f}`);
for (const f of ['package.json', 'dist/cjs']) put(path.join(npm, 'node_modules/onnxruntime-common', f), `node_modules/onnxruntime-common/${f}`);
for (const f of fs.readdirSync(path.join(stage, 'node_modules/onnxruntime-common/dist/cjs'))) if (!/\.js$|^package\.json$/.test(f)) fs.rmSync(path.join(stage, 'node_modules/onnxruntime-common/dist/cjs', f));
await text('https://raw.githubusercontent.com/CSSLab/maia2/main/LICENSE', 'LICENSE-maia2.txt');
await text(`https://cdn.jsdelivr.net/gh/microsoft/onnxruntime@v${ORT}/LICENSE`, 'LICENSE-onnxruntime.txt');
await text(`https://cdn.jsdelivr.net/gh/microsoft/onnxruntime@v${ORT}/ThirdPartyNotices.txt`, 'ThirdPartyNotices-onnxruntime.txt');
fs.writeFileSync(
  path.join(stage, 'README.txt'),
  [
    'Ruru Chess - Ανθρώπινο παίξιμο / Human play pack',
    '',
    'Προαιρετικό πακέτο που κατεβάζει το Ruru Chess, για να παίζουν οι κουκουβάγιες όπως οι άνθρωποι στο επίπεδό τους.',
    'Αφαιρείται μέσα από την εφαρμογή ή σβήνοντας αυτόν τον φάκελο.',
    '',
    'Optional pack downloaded by Ruru Chess, so that the owls play like people of their rating.',
    'Remove it inside the app, or delete this folder.',
    '',
    'Contents:',
    '- maia2_rapid.onnx: Maia-2 (rapid), Computational Social Science Lab, University of Toronto, MIT License',
    '  (LICENSE-maia2.txt). https://github.com/CSSLab/maia2',
    '  Converted from the official checkpoint with scripts/export-maia2.py of Ruru Chess; the weights are kept as 16-bit numbers.',
    `- node_modules: onnxruntime-web and onnxruntime-common ${ORT} (Microsoft), unmodified files, MIT License`,
    '  (LICENSE-onnxruntime.txt, ThirdPartyNotices-onnxruntime.txt). https://github.com/microsoft/onnxruntime',
    '',
  ].join('\r\n'),
);

const zip = path.join(out, 'Ruru-Chess-Human-Play-Pack.zip');
fs.rmSync(zip, { force: true });
execFileSync(sevenZipPath(), ['a', '-tzip', '-mx=9', zip, '*'], { cwd: stage, stdio: 'ignore', windowsHide: true });
fs.rmSync(stage, { recursive: true, force: true });
fs.rmSync(npm, { recursive: true, force: true });
const data = fs.readFileSync(zip);
console.log(`${path.relative(root, zip)}\n  bytes:  ${data.length}\n  sha256: ${crypto.createHash('sha256').update(data).digest('hex')}`);
