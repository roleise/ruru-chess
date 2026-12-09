// Development helper. Release builds compile their own copy into the app.
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
if (process.platform !== 'darwin') throw new Error('The native ChessLink helper requires macOS.');
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const source = path.join(root, 'src/server/boards/chesslink-macos.swift');
const target = source.slice(0, -6);
execFileSync('xcrun', ['swiftc', '-O', '-module-cache-path', path.join(os.tmpdir(), 'ruru-swift-cache'), '-framework', 'CoreBluetooth', '-framework', 'IOKit', source, '-o', target], { stdio: 'inherit' });
console.log(`Built ${target}`);
