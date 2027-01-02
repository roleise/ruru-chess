import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';

const fixture = await vi.hoisted(async () => {
  const { mkdtempSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  return { dir: mkdtempSync(join(tmpdir(), 'ruru-startup-catalog-')), relocation: false };
});
vi.mock('../src/server/paths.ts', async (getOriginal) => {
  const original = await getOriginal<typeof import('../src/server/paths.ts')>();
  return {
    ...original,
    APP_DIR: fixture.dir,
    defaultDatabasesDir: () => path.join(fixture.dir, 'db'),
    migrateAppDir: () => {},
    readPreset: () => ({}),
    relocateLegacy: <T>(value: T) => {
      if (!fixture.relocation || !Array.isArray(value)) return { value, changed: false };
      return { value: value.map((e: { file: string }) => ({ ...e, file: path.join(fixture.dir, path.basename(e.file)) })) as T, changed: true };
    },
  };
});
import { Library, type DbEntry } from '../src/server/library.ts';
import { GameDatabase } from '../src/server/db/store.ts';

const catalog = () => path.join(fixture.dir, 'library.json');
const entry = (file: string, kind: DbEntry['kind'] = 'user'): DbEntry => ({ id: 'fixture', name: 'Test', file, kind, created: 1 });
const dbFile = () => path.join(fixture.dir, 'fixture.kbdb');
function makeDb() { new GameDatabase(dbFile(), { create: true }).close(); }
function setCatalog(entries: DbEntry[]) {
  // Deliberately retain unusual formatting to detect an unnecessary rewrite.
  const raw = JSON.stringify(entries) + '\n'; fs.writeFileSync(catalog(), raw);
  fs.utimesSync(catalog(), new Date('2001-01-01T00:00:00Z'), new Date('2001-01-01T00:00:00Z'));
  return { raw, mtime: fs.statSync(catalog()).mtimeMs };
}
beforeEach(() => {
  fixture.relocation = false;
  fs.rmSync(fixture.dir, { recursive: true, force: true }); fs.mkdirSync(fixture.dir, { recursive: true });
  fs.writeFileSync(path.join(fixture.dir, 'settings.json'), JSON.stringify({ myGamesDismissed: true }));
});
afterAll(() => fs.rmSync(fixture.dir, { recursive: true, force: true }));

describe('library startup catalog persistence', () => {
  it('does not rewrite an unchanged catalog', () => {
    makeDb(); const before = setCatalog([entry(dbFile())]);
    const lib = new Library(); expect(lib.entries).toHaveLength(1);
    expect(fs.readFileSync(catalog(), 'utf8')).toBe(before.raw);
    expect(fs.statSync(catalog()).mtimeMs).toBe(before.mtime);
  });
  it('does not rewrite when the existing My Games entry is already present', () => {
    makeDb(); fs.writeFileSync(path.join(fixture.dir, 'settings.json'), '{}');
    const before = setCatalog([entry(dbFile(), 'mygames')]);
    expect(new Library().entries[0].kind).toBe('mygames');
    expect(fs.readFileSync(catalog(), 'utf8')).toBe(before.raw);
    expect(fs.statSync(catalog()).mtimeMs).toBe(before.mtime);
  });
  it('persists removal of entries whose files are missing', () => {
    makeDb(); setCatalog([entry(dbFile()), { ...entry(path.join(fixture.dir, 'missing.kbdb')), id: 'missing' }]);
    const lib = new Library(); expect(lib.entries.map((e) => e.id)).toEqual(['fixture']);
    expect(JSON.parse(fs.readFileSync(catalog(), 'utf8')).map((e: DbEntry) => e.id)).toEqual(['fixture']);
  });
  it('persists migrated paths', () => {
    makeDb(); setCatalog([entry('/legacy-root/fixture.kbdb')]); fixture.relocation = true;
    expect(new Library().entries[0].file).toBe(dbFile());
    expect(JSON.parse(fs.readFileSync(catalog(), 'utf8'))[0].file).toBe(dbFile());
  });
  it('saves a previously reopened My Games database when reattaching it at startup', () => {
    const dir = path.join(fixture.dir, 'db'); fs.mkdirSync(dir, { recursive: true });
    const f = path.join(dir, 'My Games.kbdb'); new GameDatabase(f, { create: true }).close();
    fs.writeFileSync(path.join(fixture.dir, 'settings.json'), JSON.stringify({ language: 'en' }));
    setCatalog([entry(f)]);
    const lib = new Library();
    expect(lib.entries[0].kind).toBe('mygames');
    expect(JSON.parse(fs.readFileSync(catalog(), 'utf8'))[0].kind).toBe('mygames');
  });
  it('creates an empty catalog on first start if My Games was dismissed', () => {
    expect(new Library().entries).toEqual([]);
    expect(JSON.parse(fs.readFileSync(catalog(), 'utf8'))).toEqual([]);
  });
  it('creates a first catalog and keeps the default My Games entry', () => {
    fs.writeFileSync(path.join(fixture.dir, 'settings.json'), '{}');
    const lib = new Library(); const saved = JSON.parse(fs.readFileSync(catalog(), 'utf8')) as DbEntry[];
    expect(lib.entries.some((e) => e.kind === 'mygames')).toBe(true);
    expect(saved).toEqual(lib.entries);
    expect(fs.existsSync(saved.find((e) => e.kind === 'mygames')!.file)).toBe(true);
  });
});
