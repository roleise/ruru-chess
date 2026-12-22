// Διανομή για macOS: release/ruru-mac/Ruru-Chess-macOS-<arch>.dmg με το «Ruru Chess.app» (Electron + ενσωματωμένο
// Node.js), σύνδεσμο προς το /Applications και ΔΙΑΒΑΣΕ ΜΕ / README. Όπως το scripts/make-release.mjs των Windows: μόνο
// η εφαρμογή, όχι βάσεις, ρυθμίσεις, σημειώσεις ανάπτυξης ή το ιστορικό git· όνομα χωρίς έκδοση· χωρίς συμπληρωμένο
// PRIVACY.md / TERMS.md μόνο με --draft (σε release/ruru-mac-draft).
// Τρέχει μόνο σε macOS (ditto, sips, iconutil, codesign, hdiutil). Το Electron του node_modules πρέπει να είναι της ίδιας
// αρχιτεκτονικής με το --arch. Το Node κατεβαίνει μία φορά στο .tools/, με έλεγχο SHA-256.
// Υπογραφή: χωρίς APPLE_SIGN_IDENTITY ad-hoc (ο χρήστης βγάζει την καραντίνα με xattr -cr, βλ. ΔΙΑΒΑΣΕ ΜΕ)· με
// APPLE_SIGN_IDENTITY ("Developer ID Application: …") hardened runtime + installer/entitlements.mac.plist, και
// notarization αν δοθεί APPLE_NOTARY_PROFILE (notarytool store-credentials) ή APPLE_ID + APPLE_TEAM_ID + APPLE_APP_PASSWORD.
// Χρήση: node scripts/make-release-mac.mjs [--draft] [--arch arm64|x64]
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync, execSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  APP_NAME,
  dmgName,
  findBanned,
  helperPlistValues,
  icoPngFrames,
  mainPlistValues,
  nodeTarball,
  patchInfoPlist,
  planIconset,
  pngSize,
  readmeText,
  sha256From,
  thirdPartyNotices,
  walkFiles,
} from './mac-release-lib.mjs';

/** Το Node που συνοδεύει την εφαρμογή (ίδιο με το scripts/make-release.mjs). */
const NODE_VERSION = '24.22.1';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
const shown = pkg.version.replace(/-(\w+)$/, (_m, t) => ` ${t.toUpperCase()}`);
const argv = process.argv.slice(2);
const draft = argv.includes('--draft');
const arch = argv.includes('--arch') ? argv[argv.indexOf('--arch') + 1] : process.arch;
const DMG = dmgName(arch);
if (process.platform !== 'darwin') throw new Error('Το πακέτο macOS φτιάχνεται μόνο σε macOS (ditto, codesign, hdiutil).');
if (!draft && ['PRIVACY.md', 'TERMS.md'].some((f) => /\[(CONTROLLER|EMAIL)\]/.test(fs.readFileSync(path.join(root, f), 'utf8'))))
  throw new Error('Το PRIVACY.md ή το TERMS.md δεν έχει υπεύθυνο / email. Συμπλήρωσέ το, ή --draft για δοκιμή που δεν δημοσιεύεται.');
const outDir = path.join(root, 'release', draft ? 'ruru-mac-draft' : 'ruru-mac');
/** το περιεχόμενο του .dmg */
const stage = path.join(outDir, APP_NAME);
const appDir = path.join(stage, `${APP_NAME}.app`);
const tools = path.join(root, '.tools');
const identity = process.env.APPLE_SIGN_IDENTITY || '';
const entitlements = path.join(root, 'installer', 'entitlements.mac.plist');
const sha256 = (data) => crypto.createHash('sha256').update(data).digest('hex');
const run = (cmd, args) => execFileSync(cmd, args, { stdio: 'inherit' });
const quiet = (cmd, args) => execFileSync(cmd, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

const electronDist = path.join(root, 'node_modules', 'electron', 'dist');
const electronApp = path.join(electronDist, 'Electron.app');
if (!fs.existsSync(electronApp)) throw new Error('Λείπει το Electron.app (τρέξε npm ci ή node node_modules/electron/install.js).');
const electronArchs = quiet('lipo', ['-archs', path.join(electronApp, 'Contents', 'MacOS', 'Electron')]).split(/\s+/);
if (!electronArchs.includes(arch === 'x64' ? 'x86_64' : 'arm64'))
  throw new Error(`Το Electron του node_modules είναι για ${electronArchs.join(', ')}, όχι για ${arch}. Για άλλη αρχιτεκτονική: rm -rf node_modules/electron/dist && npm_config_arch=${arch} node node_modules/electron/install.js`);

/** Node για macOS από το nodejs.org (μία φορά, με έλεγχο στο SHASUMS256.txt): bin/node και LICENSE. */
async function ensureNode() {
  const file = nodeTarball(NODE_VERSION, arch);
  const name = file.replace(/\.tar\.gz$/, '');
  const dir = path.join(tools, name);
  if (fs.existsSync(path.join(dir, 'bin', 'node'))) return dir;
  const base = `https://nodejs.org/dist/v${NODE_VERSION}/`;
  console.log(`Λήψη του Node ${NODE_VERSION} (${arch})…`);
  const sumsRes = await fetch(base + 'SHASUMS256.txt');
  if (!sumsRes.ok) throw new Error(`Λήψη του SHASUMS256.txt: ${sumsRes.status}`);
  const expected = sha256From(await sumsRes.text(), file);
  if (!expected) throw new Error(`Δεν βρέθηκε το ${file} στο SHASUMS256.txt`);
  const res = await fetch(base + file);
  if (!res.ok) throw new Error(`Λήψη του Node: ${res.status}`);
  const tgz = Buffer.from(await res.arrayBuffer());
  if (sha256(tgz) !== expected) throw new Error(`Λάθος SHA-256 για το ${file}`);
  const dl = path.join(tools, 'dl-node');
  fs.mkdirSync(dl, { recursive: true });
  fs.writeFileSync(path.join(dl, file), tgz);
  run('tar', ['-xzf', path.join(dl, file), '-C', tools, `${name}/bin/node`, `${name}/LICENSE`]);
  return dir;
}

/** Ruru.icns από το installer/icon-1024.png (αλλιώς από τα PNG του Ruru.ico, έως 256 px), με sips + iconutil. */
function makeIcns(dst) {
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'ruru-icns-'));
  try {
    const iconset = path.join(work, 'Ruru.iconset');
    fs.mkdirSync(iconset);
    const logo = path.join(root, 'installer', 'icon-1024.png');
    let sources;
    if (fs.existsSync(logo)) {
      const dim = pngSize(fs.readFileSync(logo));
      if (!dim || dim.width !== dim.height) throw new Error('Το installer/icon-1024.png πρέπει να είναι τετράγωνο PNG.');
      sources = [{ width: dim.width, file: logo }];
    } else {
      console.warn('Λείπει το installer/icon-1024.png: το εικονίδιο βγαίνει από τα PNG του Ruru.ico (έως 256 px).');
      sources = icoPngFrames(fs.readFileSync(path.join(root, 'Ruru.ico'))).map((f) => {
        const file = path.join(work, `ico-${f.width}.png`);
        fs.writeFileSync(file, f.png);
        return { width: f.width, file };
      });
    }
    for (const e of planIconset(sources)) {
      const to = path.join(iconset, e.name);
      if (e.resize) quiet('sips', ['-s', 'format', 'png', '-z', String(e.px), String(e.px), e.from, '--out', to]);
      else fs.copyFileSync(e.from, to);
    }
    run('iconutil', ['-c', 'icns', iconset, '-o', dst]);
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
  }
}

/** Info.plist: πρώτα XML (μπορεί να είναι binary, bplist00), μετά οι αλλαγές και έλεγχος με plutil -lint. */
function patchPlistFile(file, values) {
  run('plutil', ['-convert', 'xml1', file]);
  fs.writeFileSync(file, patchInfoPlist(fs.readFileSync(file, 'utf8'), values));
  run('plutil', ['-lint', file]);
}

const MACHO = new Set(['cffaedfe', 'cefaedfe', 'feedfacf', 'feedface', 'cafebabe']);
function isMachO(file) {
  const fd = fs.openSync(file, 'r');
  try {
    const b = Buffer.alloc(4);
    return fs.readSync(fd, b, 0, 4, 0) === 4 && MACHO.has(b.toString('hex'));
  } finally {
    fs.closeSync(fd);
  }
}

console.log('Χτίσιμο περιβάλλοντος…');
execSync('npm run build', { cwd: root, stdio: 'inherit' });
const privateBuild = pkg.version.endsWith('-private');
if (privateBuild) {
  const mcpRoot = path.join(root, 'private-mcp');
  if (!fs.existsSync(path.join(mcpRoot, 'mcp/node_modules/@modelcontextprotocol/server'))) {
    throw new Error('Install the locked private MCP dependencies before building the private app.');
  }
  execSync('npm run build', { cwd: mcpRoot, stdio: 'inherit' });
}

fs.rmSync(stage, { recursive: true, force: true });
for (const f of [DMG, 'SHA256SUMS.txt']) fs.rmSync(path.join(outDir, f), { force: true });
fs.mkdirSync(stage, { recursive: true });

// 1. Electron.app → Ruru Chess.app (το ditto κρατά άθικτους τους συνδέσμους μέσα στα .framework)
run('ditto', [electronApp, appDir]);
const contents = path.join(appDir, 'Contents');
fs.renameSync(path.join(contents, 'MacOS', 'Electron'), path.join(contents, 'MacOS', APP_NAME));
patchPlistFile(path.join(contents, 'Info.plist'), mainPlistValues(pkg.version));
const frameworks = path.join(contents, 'Frameworks');
const helpers = fs.readdirSync(frameworks).filter((n) => /^Electron Helper.*\.app$/.test(n));
if (!helpers.length) throw new Error('Δεν βρέθηκαν τα Electron Helper*.app');
for (const h of helpers) patchPlistFile(path.join(frameworks, h, 'Contents', 'Info.plist'), helperPlistValues(h));
const resources = path.join(contents, 'Resources');
for (const f of ['default_app.asar', 'electron.icns']) fs.rmSync(path.join(resources, f), { force: true });
makeIcns(path.join(resources, 'Ruru.icns'));

// 2. η εφαρμογή στο Contents/Resources/app (= APP_ROOT του server): ο κώδικας ολόκληρος (GPL), με ό,τι χρειάζεται για να ξαναχτιστεί
const app = path.join(resources, 'app');
fs.mkdirSync(app);
const copy = (rel) => {
  const from = path.join(root, rel);
  if (!fs.existsSync(from)) throw new Error(`Λείπει: ${rel}`);
  fs.cpSync(from, path.join(app, rel), { recursive: true });
};
// όλα τα πεδία του package.json (type: module, version, repository, homepage…) + το main του Electron
fs.writeFileSync(path.join(app, 'package.json'), JSON.stringify({ ...pkg, main: 'electron/main.cjs' }, null, 2) + '\n');
for (const f of ['package-lock.json', 'index.html', 'vite.config.ts', 'tsconfig.json', 'CREDITS.md', 'LICENSE', 'PRIVACY.md', 'TERMS.md', 'electron/main.cjs', 'scripts/make-release-mac.mjs', 'scripts/mac-release-lib.mjs', 'installer/entitlements.mac.plist']) copy(f);
for (const d of ['src', 'public', 'dist/web', 'licenses', 'scripts']) copy(d);
if (privateBuild) {
  for (const rel of ['package.json', 'package-lock.json', 'index.html', 'tsconfig.json', 'vite.config.ts', 'src', 'dist/web', 'mcp']) copy(`private-mcp/${rel}`);
  const mcpApp = path.join(app, 'private-mcp');
  for (const rel of ['engines','installer','public','licenses','scripts','PRIVACY.md','TERMS.md']) {
    fs.symlinkSync(`../${rel}`, path.join(mcpApp,rel));
  }
  const modules = path.join(mcpApp,'node_modules');
  fs.mkdirSync(modules);
  fs.cpSync(path.join(root,'node_modules/playwright-core'),path.join(modules,'playwright-core'),{recursive:true});
  for (const rel of ['7zip-bin','onnxruntime-node','onnxruntime-common','pdfjs-dist','ts-fsrs']) {
    fs.symlinkSync(`../../node_modules/${rel}`,path.join(modules,rel));
  }
}
// Native PDFKit/Vision OCR helper, built for the package architecture.
const ocrHelper = path.join(tools, `macos-ocr-${arch}`);
fs.mkdirSync(tools, { recursive: true });
run('xcrun', ['swiftc', '-O', '-target', `${arch === 'arm64' ? 'arm64' : 'x86_64'}-apple-macos12.0`, '-module-cache-path', path.join(os.tmpdir(), 'ruru-swift-cache'), '-framework', 'Vision', '-framework', 'PDFKit', '-framework', 'AppKit', path.join(root, 'src/server/books/macos-ocr.swift'), '-o', ocrHelper]);
const packagedOcr = path.join(app, 'src/server/books/macos-ocr');
fs.copyFileSync(ocrHelper, packagedOcr);
fs.chmodSync(packagedOcr, 0o755);
const boardHelper = path.join(tools, `chesslink-macos-${arch}`);
run('xcrun', ['swiftc', '-O', '-module-cache-path', path.join(os.tmpdir(), 'ruru-swift-cache'), '-framework', 'CoreBluetooth', '-framework', 'IOKit', path.join(root, 'src/server/boards/chesslink-macos.swift'), '-o', boardHelper]);
const packagedBoard = path.join(app, 'src/server/boards/chesslink-macos');
fs.copyFileSync(boardHelper, packagedBoard);
fs.chmodSync(packagedBoard, 0o755);
const lc0Build = await import('./build-macos-lc0.mjs');
const engineDir = path.join(app, 'engines/lc0');
fs.mkdirSync(engineDir, { recursive: true });
fs.copyFileSync(lc0Build.binary, path.join(engineDir, 'lc0'));
fs.chmodSync(path.join(engineDir, 'lc0'), 0o755);
fs.copyFileSync(path.join(lc0Build.source, 'COPYING'), path.join(engineDir, 'COPYING'));

fs.writeFileSync(path.join(app, 'THIRD-PARTY-LICENSES.txt'), thirdPartyNotices(root, pkg, electronDist));
fs.copyFileSync(path.join(electronDist, 'LICENSE'), path.join(app, 'LICENSE.electron.txt'));
fs.copyFileSync(path.join(electronDist, 'LICENSES.chromium.html'), path.join(app, 'LICENSES.chromium.html'));
// μόνο ό,τι χρειάζεται ο server στο macOS: το 7za της αρχιτεκτονικής (εκτελέσιμο: το /Applications είναι μόνο για ανάγνωση) …
for (const f of ['index.js', 'index.d.ts', 'package.json', 'LICENSE.txt', `mac/${arch}`]) copy(`node_modules/7zip-bin/${f}`);
const sevenZa = path.join(app, 'node_modules', '7zip-bin', 'mac', arch, '7za');
fs.chmodSync(sevenZa, 0o755);
// … το ts-fsrs της Τακτικής και το pdf.js (όπως στα Windows)
for (const f of ['package.json', 'LICENSE', 'dist/index.mjs', 'dist/index.cjs', 'dist/index.d.ts']) copy(`node_modules/ts-fsrs/${f}`);
for (const f of ['package.json', 'LICENSE', 'legacy/build/pdf.mjs', 'legacy/build/pdf.worker.mjs', 'legacy/image_decoders/pdf.image_decoders.mjs', 'cmaps', 'standard_fonts', 'wasm']) copy(`node_modules/pdfjs-dist/${f}`);

// The fallback reader runs offline; ship only this architecture's CPU runtime.
for(const name of ['onnxruntime-node','onnxruntime-common'])for(const f of ['package.json','dist'])copy(`node_modules/${name}/${f}`);
copy(`node_modules/onnxruntime-node/bin/napi-v6/darwin/${arch}`);
const {prepareBookOcr}=await import('./prepare-book-ocr.mjs');
const bookOcr=await prepareBookOcr();
fs.cpSync(bookOcr,path.join(app,'ocr/ppocr'),{recursive:true,filter:f=>!f.endsWith('.tmp')});

const nodeDir = await ensureNode();
const nodeBin = path.join(app, 'node', 'bin', 'node');
fs.mkdirSync(path.dirname(nodeBin), { recursive: true });
fs.copyFileSync(path.join(nodeDir, 'bin', 'node'), nodeBin);
fs.chmodSync(nodeBin, 0o755);
fs.copyFileSync(path.join(nodeDir, 'LICENSE'), path.join(app, 'node', 'LICENSE'));

// έλεγχος: τίποτα προσωπικό στο πακέτο
const files = walkFiles(appDir);
const bad = findBanned(files);
if (bad.length) throw new Error(`Προσωπικά αρχεία στο πακέτο: ${bad.join(', ')}`);

// 3. υπογραφή από μέσα προς τα έξω (χωρίς --deep, που χαλά τα entitlements των εσωτερικών)
const signArgs = identity ? ['--force', '--sign', identity, '--timestamp', '--options', 'runtime', '--entitlements', entitlements] : ['--force', '--sign', '-'];
const sign = (target) => run('codesign', [...signArgs, target]);
const signedOk = (target) => {
  try {
    quiet('codesign', ['--verify', '--strict', target]);
    return true;
  } catch {
    return false;
  }
};
run('xattr', ['-cr', appDir]);
sign(sevenZa);
sign(packagedOcr);
sign(packagedBoard);
sign(path.join(engineDir, 'lc0'));
// το node έχει την υπογραφή του Node.js: ad-hoc μένει, με Developer ID (notarization) δική μας με hardened runtime
if (identity) sign(nodeBin);
// τα .framework δεν αλλάζουν: με Developer ID υπογράφονται ξανά (το ζητά το notarization), ad-hoc μόνο αν η υπογραφή τους δεν στέκει
for (const fw of fs.readdirSync(frameworks).filter((n) => n.endsWith('.framework'))) {
  const fwDir = path.join(frameworks, fw);
  if (!identity && signedOk(fwDir)) continue;
  const mainBin = path.basename(fw, '.framework');
  const inner = walkFiles(fwDir)
    .filter((f) => fs.lstatSync(f).isFile() && isMachO(f) && !(path.basename(f) === mainBin && path.basename(path.dirname(path.dirname(f))) === 'Versions'))
    .sort((a, b) => b.split(path.sep).length - a.split(path.sep).length);
  for (const f of inner) sign(f);
  sign(fwDir);
}
for (const h of helpers) sign(path.join(frameworks, h));
sign(appDir);
run('codesign', ['--verify', '--deep', '--strict', '--verbose=2', appDir]);

// 4. .dmg: η εφαρμογή, σύνδεσμος προς το /Applications και οδηγίες
fs.writeFileSync(path.join(stage, 'ΔΙΑΒΑΣΕ ΜΕ.txt'), readmeText('el', shown, arch));
fs.writeFileSync(path.join(stage, 'README.txt'), readmeText('en', shown, arch));
fs.symlinkSync('/Applications', path.join(stage, 'Applications'));
const dmg = path.join(outDir, DMG);
// το hdiutil αποτυγχάνει πού και πού με «Resource busy» (π.χ. στους runners του GitHub): έως τρεις προσπάθειες
for (let i = 1; ; i++) {
  try {
    run('hdiutil', ['create', '-volname', APP_NAME, '-srcfolder', stage, '-fs', 'HFS+', '-format', 'UDZO', '-ov', dmg]);
    break;
  } catch (e) {
    if (i >= 3) throw e;
    console.warn('hdiutil: νέα προσπάθεια…');
    execFileSync('sleep', ['5']);
  }
}
if (identity) {
  run('codesign', ['--force', '--sign', identity, '--timestamp', dmg]);
  const { APPLE_NOTARY_PROFILE: profile, APPLE_ID: id, APPLE_TEAM_ID: team, APPLE_APP_PASSWORD: password } = process.env;
  if (profile || (id && team && password)) {
    console.log('Notarization (περιμένει την Apple)…');
    const auth = profile ? ['--keychain-profile', profile] : ['--apple-id', id, '--team-id', team, '--password', password];
    run('xcrun', ['notarytool', 'submit', dmg, ...auth, '--wait']);
    run('xcrun', ['stapler', 'staple', dmg]);
  } else {
    console.warn('Χωρίς APPLE_NOTARY_PROFILE ή APPLE_ID / APPLE_TEAM_ID / APPLE_APP_PASSWORD: υπογραφή χωρίς notarization.');
  }
}

const dmgs = fs.readdirSync(outDir).filter((f) => /^Ruru-Chess-macOS-(arm64|x64)\.dmg$/.test(f));
fs.writeFileSync(path.join(outDir, 'SHA256SUMS.txt'), dmgs.map((f) => `${sha256(fs.readFileSync(path.join(outDir, f)))}  ${f}`).join('\n') + '\n');
console.log(`Έτοιμο: ${path.relative(root, dmg)} (${(fs.statSync(dmg).size / 1e6).toFixed(1)} MB, ${files.length} αρχεία, ${identity ? 'Developer ID' : 'ad-hoc'})`);
