import { execFile, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { sha256 } from '../about.ts';
import { download, extractArchive } from '../downloads.ts';

const release = '1.9.6';
const sourceUrl = 'https://github.com/ggml-org/whisper.cpp/archive/refs/tags/v' + release + '.tar.gz';
const sourceHash = '7ab15dc88022d2425ad94dcffd8abbf1b6d7018089b4e48d6b40780738e0b445';
const run = promisify(execFile);

// A desktop process may have a shorter PATH than a terminal session.
export function macCmake() {
  const paths = ['/opt/homebrew/bin/cmake', '/usr/local/bin/cmake', '/Applications/CMake.app/Contents/bin/cmake',
    ...(process.env.PATH ?? '').split(path.delimiter).filter(path.isAbsolute).map(dir => path.join(dir, 'cmake'))];
  return paths.find(file => {
    try { fs.accessSync(file, fs.constants.X_OK); return fs.statSync(file).isFile(); }
    catch { return false; }
  });
}

export function macBuildWarnings() {
  const warnings: string[] = [];
  if (!macCmake()) warnings.push('CMake is missing. Install CMake to build whisper-server.');
  try {
    const developer = process.env.DEVELOPER_DIR || execFileSync('/usr/bin/xcode-select', ['-p'],
      { encoding: 'utf8', timeout: 3000, stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    const clang = ['usr/bin/clang++', 'Toolchains/XcodeDefault.xctoolchain/usr/bin/clang++'];
    if (!clang.some(file => fs.existsSync(path.join(developer, file)))) throw Error('clang++');
  } catch {
    warnings.push('Apple Command Line Tools are missing. Run xcode-select --install.');
  }
  return warnings;
}

export async function buildMacWhisper(work: string, signal: AbortSignal,
    progress: (got: number, total: number) => void, building: () => void) {
  const cmake = macCmake();
  if (!cmake) throw Error('CMake is required to build whisper-server on Apple Silicon.');
  const archive = path.join(work, 'whisper.cpp.tar.gz');
  const source = path.join(work, 'whisper.cpp-' + release);
  const build = path.join(work, 'build');
  const options = { cwd: work, signal, maxBuffer: 8 * 1024 * 1024 };
  try {
    await run('/usr/bin/xcrun', ['--find', 'clang++'], options);
    await run('/usr/bin/xcrun', ['--show-sdk-path'], options);
  } catch (error) {
    signal.throwIfAborted();
    throw Error('Apple Command Line Tools or the macOS SDK are unavailable. Check xcode-select.');
  }
  await download(sourceUrl, archive, signal, progress);
  if (await sha256(archive) !== sourceHash) throw Error('Whisper source verification failed.');
  signal.throwIfAborted();
  building();
  await extractArchive(archive, work);
  // Static libraries and embedded Metal kernels allow the executable to be
  // moved into the profile without depending on the temporary build folder.
  await run(cmake, [
    '-S', source, '-B', build, '-G', 'Unix Makefiles',
    '-DCMAKE_BUILD_TYPE=Release', '-DCMAKE_OSX_ARCHITECTURES=arm64',
    '-DBUILD_SHARED_LIBS=OFF', '-DGGML_NATIVE=OFF', '-DGGML_OPENMP=OFF',
    '-DGGML_CCACHE=OFF', '-DGGML_METAL=ON', '-DGGML_METAL_EMBED_LIBRARY=ON',
    '-DWHISPER_BUILD_TESTS=OFF', '-DWHISPER_BUILD_EXAMPLES=ON',
    '-DWHISPER_BUILD_SERVER=ON', '-DWHISPER_BUILD_IS_DEV=OFF',
  ], options);
  await run(cmake, ['--build', build, '--target', 'whisper-server', '--parallel', '4'], options);
  const executable = path.join(build, 'bin', 'whisper-server');
  const { stdout } = await run('/usr/bin/lipo', ['-archs', executable], options);
  if (stdout.trim() !== 'arm64') throw Error('Expected an ARM64 whisper-server.');
  await run(executable, ['--help'], options);
  signal.throwIfAborted();
  return executable;
}
