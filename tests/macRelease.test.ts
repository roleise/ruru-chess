import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { releaseFiles } from '../src/server/about.ts';
import {
  APP_NAME,
  BUNDLE_ID,
  ICONSET,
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
} from '../scripts/mac-release-lib.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');

const PLIST = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
\t<key>CFBundleDocumentTypes</key>
\t<array>
\t\t<dict>
\t\t\t<key>CFBundleName</key>
\t\t\t<string>Inner</string>
\t\t</dict>
\t</array>
\t<key>CFBundleExecutable</key>
\t<string>Electron</string>
\t<key>CFBundleName</key>
\t<string>Electron</string>
\t<key>NSSupportsAutomaticGraphicsSwitching</key>
\t<true/>
</dict>
</plist>
`;

describe('πακέτο macOS: εικονίδιο', () => {
  it('βγάζει τα PNG frames του Ruru.ico (έως 256×256)', () => {
    const frames = icoPngFrames(fs.readFileSync(path.join(ROOT, 'Ruru.ico')));
    expect(frames.map((f) => f.width)).toEqual([16, 24, 32, 48, 64, 128, 256]);
    for (const f of frames) expect(pngSize(f.png)).toEqual({ width: f.width, height: f.width });
  });

  it('δεν δέχεται αρχείο που δεν είναι .ico', () => {
    expect(() => icoPngFrames(Buffer.from('not an icon'))).toThrow();
    expect(pngSize(Buffer.from('GIF89a........................'))).toBeNull();
  });

  it('το installer/icon-1024.png είναι τετράγωνο PNG 1024×1024', () => {
    expect(pngSize(fs.readFileSync(path.join(ROOT, 'installer', 'icon-1024.png')))).toEqual({ width: 1024, height: 1024 });
  });

  it('iconset 16…512 px και @2x από το λογότυπο 1024: σμίκρυνση παντού εκτός από το 512@2x', () => {
    const plan = planIconset([{ width: 1024, file: 'logo.png' }]);
    expect(plan.map((e) => e.name)).toEqual(ICONSET.map((e) => e.name));
    expect(plan.map((e) => e.px)).toEqual([16, 32, 32, 64, 128, 256, 256, 512, 512, 1024]);
    expect(plan.every((e) => e.from === 'logo.png')).toBe(true);
    expect(plan.filter((e) => !e.resize).map((e) => e.name)).toEqual(['icon_512x512@2x.png']);
  });

  it('χωρίς λογότυπο: από τα frames του .ico (ίδιο μέγεθος χωρίς αλλαγή, πάνω από 256 μεγέθυνση)', () => {
    const plan = planIconset([16, 24, 32, 48, 64, 128, 256].map((w) => ({ width: w, file: `ico-${w}.png` })));
    const byName = Object.fromEntries(plan.map((e) => [e.name, e]));
    expect(byName['icon_16x16.png']).toMatchObject({ from: 'ico-16.png', resize: false });
    expect(byName['icon_32x32@2x.png']).toMatchObject({ from: 'ico-64.png', resize: false });
    expect(byName['icon_256x256.png']).toMatchObject({ from: 'ico-256.png', resize: false });
    expect(byName['icon_512x512@2x.png']).toMatchObject({ from: 'ico-256.png', resize: true, px: 1024 });
    expect(() => planIconset([])).toThrow();
  });
});

describe('πακέτο macOS: Info.plist', () => {
  it('αλλάζει μόνο τα κλειδιά του ριζικού <dict>, προσθέτει όσα λείπουν', () => {
    const out = patchInfoPlist(PLIST, { CFBundleName: APP_NAME, CFBundleExecutable: APP_NAME, NSSupportsAutomaticGraphicsSwitching: 'x', LSMinimumSystemVersion: '12.0' });
    expect(out).toContain('<key>CFBundleName</key>\n\t\t\t<string>Inner</string>');
    expect(out).toContain('<key>CFBundleExecutable</key>\n\t<string>Ruru Chess</string>');
    expect(out).toContain('<key>CFBundleName</key>\n\t<string>Ruru Chess</string>');
    expect(out).toContain('<key>NSSupportsAutomaticGraphicsSwitching</key>\n\t<string>x</string>');
    expect(out).toContain('\t<key>LSMinimumSystemVersion</key>\n\t<string>12.0</string>\n</dict>\n</plist>');
    expect(out).not.toContain('Electron');
    expect(out.match(/<key>/g)).toHaveLength(PLIST.match(/<key>/g)!.length + 1);
  });

  it('ξαναγράφει χωρίς αλλαγή ό,τι έχει ήδη γραφτεί, και κάνει escape τα & < >', () => {
    const once = patchInfoPlist(PLIST, { CFBundleName: 'A & <B>' });
    expect(once).toContain('<string>A &amp; &lt;B&gt;</string>');
    expect(patchInfoPlist(once, { CFBundleName: 'A & <B>' })).toBe(once);
  });

  it('δεν δέχεται binary plist (πρώτα plutil -convert xml1)', () => {
    expect(() => patchInfoPlist('bplist00\u0000\u0001', { CFBundleName: 'x' })).toThrow(/xml1/);
  });

  it('κύριο Info.plist: όνομα, ταυτότητα, εκτελέσιμο, εικονίδιο, έκδοση, macOS 12, μικρόφωνο / κάμερα', () => {
    const v = mainPlistValues('3.3.0-beta');
    expect(v).toMatchObject({
      CFBundleName: 'Ruru Chess',
      CFBundleDisplayName: 'Ruru Chess',
      CFBundleIdentifier: 'com.ruruchess.ruru',
      CFBundleExecutable: 'Ruru Chess',
      CFBundleIconFile: 'Ruru.icns',
      CFBundleShortVersionString: '3.3.0',
      CFBundleVersion: '3.3.0',
      LSMinimumSystemVersion: '12.0',
    });
    expect(v.NSMicrophoneUsageDescription).toMatch(/microphone/);
    expect(v.NSCameraUsageDescription).toMatch(/camera/);
  });

  it('helpers: μόνο ταυτότητα και όνομα (ο φάκελος μένει «Electron Helper…»)', () => {
    expect(helperPlistValues('Electron Helper.app')).toEqual({ CFBundleIdentifier: `${BUNDLE_ID}.helper`, CFBundleName: 'Ruru Chess Helper', CFBundleDisplayName: 'Ruru Chess Helper' });
    expect(helperPlistValues('Electron Helper (GPU).app').CFBundleIdentifier).toBe(`${BUNDLE_ID}.helper.GPU`);
    expect(helperPlistValues('Electron Helper (Renderer).app').CFBundleName).toBe('Ruru Chess Helper (Renderer)');
    expect(() => helperPlistValues('Other.app')).toThrow();
  });

  it('entitlements.mac.plist: JIT, μνήμη V8, βιβλιοθήκες τρίτων (ScanPack), μικρόφωνο, κάμερα', () => {
    const xml = fs.readFileSync(path.join(ROOT, 'installer', 'entitlements.mac.plist'), 'utf8');
    const keys = [...xml.matchAll(/<key>([^<]+)<\/key>\s*<true\/>/g)].map((m) => m[1]);
    expect(keys).toEqual([
      'com.apple.security.cs.allow-jit',
      'com.apple.security.cs.allow-unsigned-executable-memory',
      'com.apple.security.cs.disable-library-validation',
      'com.apple.security.device.audio-input',
      'com.apple.security.device.camera',
    ]);
  });
});

describe('πακέτο macOS: ονόματα, Node, έλεγχος αρχείων, οδηγίες', () => {
  it('το .dmg ανά αρχιτεκτονική, ίδιο όνομα με αυτό που ψάχνει η ενημέρωση', () => {
    expect(dmgName('arm64')).toBe('Ruru-Chess-macOS-arm64.dmg');
    expect(dmgName('x64')).toBe('Ruru-Chess-macOS-x64.dmg');
    expect(() => dmgName('ia32')).toThrow();
    for (const arch of ['arm64', 'x64']) {
      const name = dmgName(arch);
      const f = releaseFiles([{ name, browser_download_url: `https://x/${name}` }], 'https://x/', '9.9.9', 'darwin', arch);
      expect(f.portable).toBe(`https://x/${name}`);
    }
  });

  it('Node για macOS από το SHASUMS256.txt', () => {
    expect(nodeTarball('24.22.1', 'arm64')).toBe('node-v24.22.1-darwin-arm64.tar.gz');
    expect(nodeTarball('24.22.1', 'x64')).toBe('node-v24.22.1-darwin-x64.tar.gz');
    const sums = `${'b'.repeat(64)}  node-v24.22.1-darwin-arm64.tar.gz\n${'c'.repeat(64)}  node-v24.22.1-darwin-arm64.tar.xz\n`;
    expect(sha256From(sums, 'node-v24.22.1-darwin-arm64.tar.gz')).toBe('b'.repeat(64));
    expect(sha256From(sums, 'node-v24.22.1-darwin-x64.tar.gz')).toBeNull();
  });

  it('κανένα προσωπικό / εσωτερικό αρχείο στο πακέτο', () => {
    const app = '/x/Ruru Chess.app/Contents/Resources/app';
    const bad = [
      `${app}/HANDOFF.md`,
      `${app}/NEXT_CHAT_PROMPT.md`,
      `${app}/FEATURES.md`,
      `${app}/RELEASE.md`,
      `${app}/db/games.kbdb`,
      `${app}/settings.json`,
      `${app}/preset.json`,
      `${app}/.knightbase/library.json`,
      `${app}/.env`,
    ];
    const ok = [`${app}/package.json`, `${app}/src/server/settings.ts`, `${app}/CREDITS.md`, `${app}/PRIVACY.md`, `${app}/src/web/release-notes.ts`, `${app}/node/LICENSE`];
    expect(findBanned([...bad, ...ok])).toEqual(bad);
    expect(findBanned(['C:\\x\\NEXT_CHAT_PROMPT.md'])).toHaveLength(1);
  });

  it('ΔΙΑΒΑΣΕ ΜΕ / README: LF, η εντολή του Gatekeeper, η αρχιτεκτονική', () => {
    for (const lang of ['el', 'en'] as const) {
      const t = readmeText(lang, '3.3.0', 'arm64');
      expect(t).not.toContain('\r');
      expect(t).toContain('xattr -cr "/Applications/Ruru Chess.app"');
      expect(t).toContain('Apple Silicon');
      expect(t).toContain('GPL-3.0-or-later');
    }
    expect(readmeText('en', '3.3.0', 'x64')).toContain('Intel');
  });
});
