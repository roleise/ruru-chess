import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, afterEach, beforeEach, expect, it, vi } from 'vitest';
import { findDiagramNet } from '../src/server/books/diagramnet.ts';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ruru-bundled-diagrams-'));
const bundled = fileURLToPath(new URL('../src/server/books/vendor/chess-diagram-net/diagram/recognize.js', import.meta.url));
beforeEach(() => {
  vi.stubEnv('LOCALAPPDATA', root);
  vi.stubEnv('KNIGHTBASE_CDN_DIR', undefined);
});
afterEach(() => vi.unstubAllEnvs());
afterAll(() => fs.rmSync(root, { recursive: true, force: true }));

it('provides offline diagram recognition on macOS without enabling the Windows scan pack', () => {
  expect(findDiagramNet('darwin')).toBe(bundled);
  expect(findDiagramNet('win32')).toBeNull();
  expect(findDiagramNet('linux')).toBeNull();
});

it('prefers an explicitly selected recognizer and lets a missing override disable the bundled fallback', () => {
  const dir = path.join(root, 'custom');
  fs.mkdirSync(path.join(dir, 'diagram'), { recursive: true });
  const entry = path.join(dir, 'diagram', 'recognize.js');
  fs.writeFileSync(entry, 'export function recognize() {}');
  vi.stubEnv('KNIGHTBASE_CDN_DIR', dir);
  expect(findDiagramNet('darwin')).toBe(entry);
  expect(findDiagramNet('win32')).toBe(entry);
  vi.stubEnv('KNIGHTBASE_CDN_DIR', path.join(root, 'disabled'));
  expect(findDiagramNet('darwin')).toBeNull();
});

it('loads the real bundled JavaScript model without native dependencies and rejects a blank page', async () => {
  const spec = new URL('../src/server/books/vendor/chess-diagram-net/diagram/recognize.js', import.meta.url).href;
  const { recognize } = await import(spec);
  const result = recognize({ w: 200, h: 200, d: new Float32Array(200 * 200).fill(1) });
  expect(result.ok).toBe(false);
});
