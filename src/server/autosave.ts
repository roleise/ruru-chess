/**
 * Which database game each automatic-save key points to (core/autosave.ts), in APP_DIR/autosave.json.
 * The routes live in api.ts, next to the other database writes.
 */
import fs from 'node:fs';
import path from 'node:path';
import { cleanAutoSaves, pruneAutoSaves, type AutoSaveMap, type AutoSaved } from '../core/autosave.ts';
import { APP_DIR } from './paths.ts';

export class AutoSaves {
  private map: AutoSaveMap | null = null;
  private readonly file: string;
  constructor(file = path.join(APP_DIR, 'autosave.json')) {
    this.file = file;
  }

  private load(): AutoSaveMap {
    if (this.map) return this.map;
    try {
      this.map = cleanAutoSaves(JSON.parse(fs.readFileSync(this.file, 'utf8')));
    } catch {
      this.map = {};
    }
    return this.map;
  }

  get(key: string): AutoSaved | null {
    return this.load()[key] ?? null;
  }

  set(key: string, rec: AutoSaved): void {
    this.map = pruneAutoSaves({ ...this.load(), [key]: rec });
    this.write();
  }

  /** The keys that start with `prefix`. */
  keys(prefix: string): string[] {
    return Object.keys(this.load()).filter((k) => k.startsWith(prefix));
  }

  /** Drops the keys whose game is gone (permanently deleted games, a removed database, a deleted tournament). */
  forget(gone: (rec: AutoSaved, key: string) => boolean): void {
    const map = this.load();
    const keep = Object.fromEntries(Object.entries(map).filter(([k, r]) => !gone(r, k)));
    if (Object.keys(keep).length === Object.keys(map).length) return;
    this.map = keep;
    this.write();
  }

  private write(): void {
    // write to a temporary file first, so a crash never leaves half a file
    const tmp = `${this.file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(this.map));
    fs.renameSync(tmp, this.file);
  }
}
