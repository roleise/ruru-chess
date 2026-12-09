import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const source = path.join(root, '.tools', 'lc0-v0.32.1');
const build = path.join(source, 'build-ruru');
const binary = path.join(build, 'lc0');
if (!fs.existsSync(binary)) {
  fs.mkdirSync(path.dirname(source), { recursive: true });
  if (!fs.existsSync(path.join(source, '.git'))) execFileSync('git', ['clone', '--depth', '1', '--branch', 'v0.32.1', '--recurse-submodules', 'https://github.com/LeelaChessZero/lc0.git', source], { stdio: 'inherit' });
  if (!fs.existsSync(path.join(build, 'build.ninja'))) execFileSync('meson', ['setup', build, source, '--buildtype=release', '-Dblas=true', '-Dispc=false'], { stdio: 'inherit' });
  execFileSync('meson', ['compile', '-C', build], { stdio: 'inherit' });
}
export { source, binary };
