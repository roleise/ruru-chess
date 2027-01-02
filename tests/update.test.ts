import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { APP_LANGS } from '../src/core/lang.ts';
import {
  INSTALL_NOW_ARGS,
  INSTALL_NOW_FALLBACK_ARGS,
  INSTALL_ON_CLOSE_ARGS,
  newer,
  releaseFiles,
  updateSplashLabels,
} from '../src/server/about.ts';
import { download } from '../src/server/downloads.ts';
import { HOST_CAPS, hasHostCap, runInstaller, setWindowDelegate, stageInstaller, type HostMessage } from '../src/server/window.ts';

const REL = 'https://github.com/RuruChess/ruru-chess/releases/download/';
const SHA = 'a'.repeat(64);
const asset = (name: string, extra: Record<string, unknown> = {}) => ({ name, size: 1000, digest: `sha256:${SHA}`, browser_download_url: `${REL}v9.9.9/${name}`, ...extra });
const url = (name: string) => `${REL}v9.9.9/${name}`;
/** all files of a release, for all platforms */
const ALL = [
  'SHA256SUMS.txt',
  'Ruru-Chess-Setup.exe',
  'Ruru-Chess-Portable.zip',
  'Ruru-Chess-macOS-arm64.dmg',
  'Ruru-Chess-macOS-x64.dmg',
  'Ruru-Chess-Linux-x64.AppImage',
  'Ruru-Chess-Linux-arm64.AppImage',
].map((n) => asset(n));

describe('ενημέρωση με ένα κουμπί: αρχεία της έκδοσης (Windows)', () => {
  it('βρίσκει τον εγκαταστάτη (μέγεθος + SHA-256) και το zip της φορητής', () => {
    const f = releaseFiles([asset('SHA256SUMS.txt'), asset('Ruru-Chess-Setup.exe'), asset('Ruru-Chess-Portable.zip')], REL, '9.9.9', 'win32', 'x64');
    expect(f.setup).toEqual({ url: url('Ruru-Chess-Setup.exe'), bytes: 1000, sha256: SHA });
    expect(f.portable).toBe(url('Ruru-Chess-Portable.zip'));
  });

  it('χωρίς SHA-256 ή μέγεθος: όχι ενημέρωση με ένα κουμπί (μένει η σελίδα της έκδοσης)', () => {
    expect(releaseFiles([asset('Ruru-Chess-Setup.exe', { digest: null })], REL, '9.9.9', 'win32', 'x64').setup).toBeNull();
    expect(releaseFiles([asset('Ruru-Chess-Setup.exe', { digest: 'md5:abc' })], REL, '9.9.9', 'win32', 'x64').setup).toBeNull();
    expect(releaseFiles([asset('Ruru-Chess-Setup.exe', { size: 0 })], REL, '9.9.9', 'win32', 'x64').setup).toBeNull();
  });

  it('ετικέτα που δεν είναι vX.Y.Z (π.χ. beta): όχι ενημέρωση με ένα κουμπί, το zip της φορητής μένει', () => {
    const files = [asset('Ruru-Chess-Setup.exe'), asset('Ruru-Chess-Portable.zip')];
    expect(releaseFiles(files, REL, '3.3.0-beta', 'win32', 'x64').setup).toBeNull();
    expect(releaseFiles(files, REL, '3.3.0-beta', 'win32', 'x64').portable).toBe(url('Ruru-Chess-Portable.zip'));
    expect(releaseFiles(files, REL, null, 'win32', 'x64').setup).toBeNull();
  });

  it('δέχεται μόνο αρχεία από τις εκδόσεις του repo', () => {
    const f = releaseFiles(
      [
        asset('Ruru-Chess-Setup.exe', { browser_download_url: 'https://example.com/Ruru-Chess-Setup.exe' }),
        asset('Ruru-Chess-Portable.zip', { browser_download_url: 'https://github.com/other/repo/releases/download/v1/Ruru-Chess-Portable.zip' }),
      ],
      REL,
      '9.9.9',
      'win32',
      'x64',
    );
    expect(f).toEqual({ setup: null, portable: null });
    expect(releaseFiles(undefined, REL, '9.9.9')).toEqual({ setup: null, portable: null });
  });

  it('η 3.2.1 είναι νεότερη από την 3.2.0 και την 3.1.0', () => {
    expect(newer('3.2.1', '3.2.0')).toBe(true);
    expect(newer('3.2.1', '3.1.0')).toBe(true);
    expect(newer('3.2.0', '3.2.1')).toBe(false);
  });
});

describe('ενημέρωση ανά πλατφόρμα: το σωστό πακέτο, ποτέ το zip των Windows εκτός Windows', () => {
  it.each([
    ['win32', 'x64', 'Ruru-Chess-Portable.zip'],
    ['win32', 'arm64', 'Ruru-Chess-Portable.zip'],
    ['darwin', 'arm64', 'Ruru-Chess-macOS-arm64.dmg'],
    ['darwin', 'x64', 'Ruru-Chess-macOS-x64.dmg'],
    ['linux', 'x64', 'Ruru-Chess-Linux-x64.AppImage'],
    ['linux', 'arm64', 'Ruru-Chess-Linux-arm64.AppImage'],
  ])('%s-%s → %s', (platform, arch, name) => {
    const f = releaseFiles(ALL, REL, '9.9.9', platform, arch);
    expect(f.portable).toBe(url(name));
    // the one-click installer is Windows-only
    expect(f.setup === null).toBe(platform !== 'win32');
  });

  it.each(['x64', 'arm64'])('Linux-%s από το .deb: το νέο .deb, όχι το AppImage', (arch) => {
    const deb = `Ruru-Chess-Linux-${arch}.deb`;
    expect(releaseFiles([...ALL, asset(deb)], REL, '9.9.9', 'linux', arch, true).portable).toBe(url(deb));
    expect(releaseFiles([...ALL, asset(deb)], REL, '9.9.9', 'linux', arch, false).portable).toBe(url(`Ruru-Chess-Linux-${arch}.AppImage`));
  });

  it('macOS / Linux χωρίς το δικό τους πακέτο στην έκδοση: κανένα αρχείο (μένει η σελίδα της έκδοσης)', () => {
    const winOnly = [asset('Ruru-Chess-Setup.exe'), asset('Ruru-Chess-Portable.zip')];
    expect(releaseFiles(winOnly, REL, '9.9.9', 'darwin', 'arm64')).toEqual({ setup: null, portable: null });
    expect(releaseFiles(winOnly, REL, '9.9.9', 'linux', 'x64')).toEqual({ setup: null, portable: null });
  });

  it('αρχιτεκτονική ή λειτουργικό χωρίς πακέτο: κανένα αρχείο', () => {
    expect(releaseFiles(ALL, REL, '9.9.9', 'linux', 'ia32').portable).toBeNull();
    expect(releaseFiles(ALL, REL, '9.9.9', 'freebsd', 'x64').portable).toBeNull();
  });

  it('χωρίς πλατφόρμα: αυτή που τρέχει (εκτός Windows ποτέ .zip)', () => {
    const p = releaseFiles(ALL, REL, '9.9.9').portable;
    if (process.platform === 'win32') expect(p).toBe(url('Ruru-Chess-Portable.zip'));
    else expect(p ?? '').not.toMatch(/\.zip$/);
  });
});

describe('αθόρυβη ενημέρωση Windows στο κλείσιμο (/VERYSILENT)', () => {
  it('ξεχωρίζει σωστά τα flags για άμεση εγκατάσταση (με splash ή fallback) vs εγκατάσταση στο κλείσιμο', () => {
    expect(INSTALL_NOW_ARGS).toEqual(['/VERYSILENT', '/CLOSEAPPLICATIONS', '/SUPPRESSMSGBOXES', '/NORESTART', '/NORELAUNCH']);
    expect(INSTALL_NOW_FALLBACK_ARGS).toEqual(['/SILENT', '/CLOSEAPPLICATIONS', '/SUPPRESSMSGBOXES', '/NORESTART']);
    expect(INSTALL_NOW_FALLBACK_ARGS).not.toContain('/NORELAUNCH');
    expect(INSTALL_ON_CLOSE_ARGS).toEqual(['/VERYSILENT', '/CLOSEAPPLICATIONS', '/SUPPRESSMSGBOXES', '/NORESTART', '/NORELAUNCH']);
    expect(HOST_CAPS).toContain('stage-update');
    expect(HOST_CAPS).toContain('update-splash');
  });

  it('updateSplashLabels καλύπτει και τις 11 γλώσσες χωρίς κενά και χωρίς em/en-dashes', () => {
    expect(APP_LANGS).toHaveLength(11);
    for (const l of APP_LANGS) {
      const meta = updateSplashLabels(l.code, '4.2.0');
      expect(meta.version).toBe('4.2.0');
      for (const val of Object.values(meta.labels)) {
        expect(typeof val).toBe('string');
        expect(val.trim().length).toBeGreaterThan(0);
        expect(/[\u2013\u2014]/.test(val)).toBe(false);
      }
    }
  });

  it('runInstaller: περνάει meta όταν ο host δηλώνει update-splash', () => {
    const sent: HostMessage[] = [];
    const off = setWindowDelegate((m) => {
      sent.push(m);
      return true;
    }, ['stage-update', 'update-splash']);
    try {
      expect(hasHostCap('update-splash')).toBe(true);
      const meta = updateSplashLabels('el', '4.2.0');
      runInstaller('C:\\tmp\\Ruru-Chess-Setup-4.2.0.exe', INSTALL_NOW_ARGS, meta);
      expect(sent).toEqual([{ type: 'run-update', url: 'C:\\tmp\\Ruru-Chess-Setup-4.2.0.exe', args: INSTALL_NOW_ARGS, meta }]);
    } finally {
      off();
    }
  });

  it('runInstaller χωρίς Electron: αν το αρχείο δεν ξεκινήσει (Smart App Control), το μαθαίνει όποιος το ζήτησε', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ruru-update-'));
    const file = path.join(dir, 'Ruru-Chess-Setup-9.9.9.exe');
    fs.writeFileSync(file, 'not a program');
    try {
      await new Promise<void>((resolve) => runInstaller(file, INSTALL_NOW_FALLBACK_ARGS, undefined, resolve));
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('το σημάδι «δεν ξεκίνησε» έχει το ίδιο όνομα σε όσους το γράφουν και σε όποιον το διαβάζει', () => {
    for (const f of ['electron/main.cjs', 'electron/updater-splash.ps1', 'src/server/about.ts']) expect(fs.readFileSync(path.resolve(f), 'utf8')).toContain('.blocked');
  });

  it('electron/updater-splash.ps1: υπάρχει, είναι pure ASCII + LF, έγκυρο PowerShell syntax και στο make-release.mjs', () => {
    const ps1Path = path.resolve('electron', 'updater-splash.ps1');
    const raw = fs.readFileSync(ps1Path);
    expect(raw.includes(0x0d)).toBe(false);
    for (let i = 0; i < raw.length; i++) {
      expect(raw[i]).toBeLessThan(0x80);
    }
    const relScript = fs.readFileSync(path.resolve('scripts', 'make-release.mjs'), 'utf8');
    expect(relScript).toContain("copy('electron/updater-splash.ps1')");

    if (process.platform === 'win32') {
      const cmd = `$e=$null; [void][System.Management.Automation.Language.Parser]::ParseFile('${ps1Path.replace(/'/g, "''")}', [ref]$null, [ref]$e); if ($e.Count -gt 0) { $e | ForEach-Object { Write-Error $_.Message }; exit 1 }`;
      execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', cmd], { stdio: 'pipe' });
    }
  });

  it('stageInstaller: στέλνει μήνυμα μόνο σε host με capability stage-update και αφοπλίζει με null', () => {
    const sent: HostMessage[] = [];
    // without any host
    expect(stageInstaller('C:\\tmp\\Ruru-Chess-Setup-4.2.0.exe', INSTALL_ON_CLOSE_ARGS)).toBe(false);

    // host without stage-update capability
    const offOld = setWindowDelegate((m) => {
      sent.push(m);
      return true;
    }, ['file-dialog']);
    try {
      expect(stageInstaller('C:\\tmp\\Ruru-Chess-Setup-4.2.0.exe', INSTALL_ON_CLOSE_ARGS)).toBe(false);
      expect(sent).toHaveLength(0);
    } finally {
      offOld();
    }

    // host with stage-update capability
    const offNew = setWindowDelegate((m) => {
      sent.push(m);
      return true;
    }, ['stage-update']);
    try {
      expect(stageInstaller('C:\\tmp\\Ruru-Chess-Setup-4.2.0.exe', INSTALL_ON_CLOSE_ARGS)).toBe(true);
      expect(stageInstaller(null)).toBe(true);
      expect(sent).toEqual([
        { type: 'stage-update', url: 'C:\\tmp\\Ruru-Chess-Setup-4.2.0.exe', args: INSTALL_ON_CLOSE_ARGS },
        { type: 'stage-update', url: null, args: [] },
      ]);
    } finally {
      offNew();
    }
  });

  it('installer/Ruru.iss: κρατά UTF-8 BOM + LF και υποστηρίζει /NORELAUNCH στο [Run]', () => {
    const issPath = path.resolve('installer', 'Ruru.iss');
    const raw = fs.readFileSync(issPath);
    expect(raw[0]).toBe(0xef);
    expect(raw[1]).toBe(0xbb);
    expect(raw[2]).toBe(0xbf);
    expect(raw.includes(0x0d)).toBe(false);
    const text = raw.toString('utf8');
    expect(text).toContain('Check: ShouldLaunchAfterInstall');
    expect(text).toContain("CompareText(ParamStr(I), '/NORELAUNCH') = 0");
  });

  // Από αυτά φτιάχνεται το Ruru.exe. Αν αλλάξει κάτι, γίνεται νέο αρχείο που τα Windows δεν ξέρουν: τότε ανεβαίνει και το
  // EXE_VERSION στην έκδοση που θα το φέρει, και ύστερα μένει πάλι ίδιο.
  it('scripts/make-release.mjs: το Ruru.exe μένει το ίδιο αρχείο με της 4.2.0', () => {
    const lock = JSON.parse(fs.readFileSync(path.resolve('package-lock.json'), 'utf8')) as { packages: Record<string, { version: string }> };
    const icon = createHash('sha256').update(fs.readFileSync(path.resolve('Ruru.ico'))).digest('hex').slice(0, 16);
    const exe = /const EXE_VERSION = '([\d.]+)'/.exec(fs.readFileSync(path.resolve('scripts', 'make-release.mjs'), 'utf8'))?.[1];
    expect({ electron: lock.packages['node_modules/electron']?.version, rcedit: lock.packages['node_modules/rcedit']?.version, icon, exe }).toEqual({
      electron: '45.4.1',
      rcedit: '5.0.2',
      icon: '4fa2b4978a6b7d9a',
      exe: '4.2.0.0',
    });
  });

  it('electron/main.cjs: δηλώνει stage-update + update-splash και τηρεί silentOnly + windowsHide στο will-quit', () => {
    const mainJs = fs.readFileSync(path.resolve('electron', 'main.cjs'), 'utf8');
    expect(mainJs).toContain('stage-update');
    expect(mainJs).toContain('update-splash');
    expect(mainJs).toContain('updater-splash.ps1');
    expect(mainJs).toContain("'/VERYSILENT'");
    expect(mainJs).toContain("'/NORELAUNCH'");
    expect(mainJs).toContain('if (upd.silentOnly && !silent) return;');
    expect(mainJs).toContain('windowsHide: true');
  });
});

describe('λήψη που είχε μείνει στη μέση', () => {
  const FILE = Buffer.from('Ruru '.repeat(5000));
  /** answers Range like GitHub: 416 when nothing is left after the asked byte */
  const serve = async (run: (base: string, asked: Array<string | undefined>) => Promise<void>) => {
    const asked: Array<string | undefined> = [];
    const server = http.createServer((req, res) => {
      const range = req.headers.range;
      asked.push(range);
      const from = Number(/^bytes=(\d+)-$/.exec(range ?? '')?.[1] ?? 0);
      if (range && from >= FILE.length) return void res.writeHead(416).end();
      res.writeHead(range ? 206 : 200, { 'content-length': FILE.length - from, 'content-type': 'application/octet-stream' }).end(FILE.subarray(from));
    });
    await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
    try {
      await run(`http://127.0.0.1:${(server.address() as AddressInfo).port}/f`, asked);
    } finally {
      server.close();
    }
  };
  it.each([
    ['ολόκληρο .part που δεν μετονομάστηκε: ξαναρχίζει από την αρχή', FILE.length, [`bytes=${FILE.length}-`, undefined]],
    ['μισό .part: συνεχίζει από εκεί', 1234, ['bytes=1234-']],
    ['χωρίς .part: από την αρχή', 0, [undefined]],
  ])('%s', async (_, have, want) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ruru-dl-'));
    try {
      const file = path.join(dir, 'pack.zip');
      if (have) fs.writeFileSync(`${file}.part`, FILE.subarray(0, have));
      await serve(async (base, asked) => {
        await download(base, file, new AbortController().signal, () => {});
        expect(asked).toEqual(want);
      });
      expect(fs.readFileSync(file).equals(FILE)).toBe(true);
      expect(fs.existsSync(`${file}.part`)).toBe(false);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
