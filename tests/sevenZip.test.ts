/**
 * The 7-Zip that comes with Ruru (vendor/7zip): the files are the official ones, the one of this system runs, and
 * outside Windows it has execute permission (sevenZipPath gives it).
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import { spawnSync } from 'node:child_process';
import { expect, it } from 'vitest';
import { sevenZipPath } from '../src/server/db/importer.ts';

const dir = new URL('../vendor/7zip/', import.meta.url);
const readme = fs.readFileSync(new URL('README.md', dir), 'utf8');

it('sevenZipPath: υπαρκτό αρχείο, εκτελέσιμο εκτός Windows', () => {
  const p = sevenZipPath();
  expect(fs.statSync(p).isFile()).toBe(true);
  if (process.platform !== 'win32') expect(() => fs.accessSync(p, fs.constants.X_OK)).not.toThrow();
});

it('τρέχει, και είναι η έκδοση που γράφει το README', () => {
  const version = /^# 7-Zip ([\d.]+)$/m.exec(readme)![1];
  expect(spawnSync(sevenZipPath(), ['i'], { encoding: 'utf8', windowsHide: true }).stdout).toContain(` ${version} `);
  expect(fs.readFileSync(new URL('../licenses/NOTICES.txt', import.meta.url), 'utf8')).toContain(`== 7-Zip ${version} (`);
});

it('τα αρχεία για όλα τα συστήματα είναι τα επίσημα (SHA-256)', () => {
  const rows = [...readme.matchAll(/^\| `([\w/.-]+)` \| `[\w.-]+` \| `([0-9a-f]{64})` \|$/gm)];
  expect(rows.map((r) => r[1]).sort()).toEqual(['linux-arm64/7zzs', 'linux-x64/7zzs', 'mac-arm64/7zz', 'mac-x64/7zz', 'win-x64/7za.exe']);
  for (const [, file, sum] of rows) {
    expect(crypto.createHash('sha256').update(fs.readFileSync(new URL(file, dir))).digest('hex'), file).toBe(sum);
    expect(fs.existsSync(new URL(file.replace(/[^/]+$/, 'License.txt'), dir)), file).toBe(true);
  }
});
