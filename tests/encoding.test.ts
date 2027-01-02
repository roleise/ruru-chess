// PGN encoding detection from sample: the 1 MB sample often splits a character mid-sequence and must not alter the result.
import { describe, expect, it } from 'vitest';
import { detectEncoding } from '../src/server/db/importer.ts';

const utf8 = (s: string) => new TextEncoder().encode(s);
/** Greek in windows-1253: letters Ά-ώ are offset by 0x2d0 from their byte value. */
const greek = (s: string) => Uint8Array.from(s, (c) => (c.charCodeAt(0) < 128 ? c.charCodeAt(0) : c.charCodeAt(0) - 0x2d0));
const latin1 = (s: string) => Uint8Array.from(s, (c) => c.charCodeAt(0));
/** Result for every split point from `from` to the end. */
const atEveryCut = (bytes: Uint8Array, from = 0) =>
  new Set(Array.from({ length: bytes.length - from + 1 }, (_, i) => detectEncoding(bytes.subarray(0, from + i))));

describe('detectEncoding', () => {
  it('UTF-8: κάθε σημείο κοπής (χαρακτήρες 1, 2, 3 και 4 bytes, και BOM)', () => {
    const text = utf8('﻿[White "Παπαδόπουλος, Γιώργος"]\n[Black "Müller"]\n\n1. e4 {καλή ♘ ιδέα 🙂} e5 *\n');
    expect([...atEveryCut(text)]).toEqual(['utf-8']);
  });

  it('UTF-8: δείγμα 1 MB που κόβεται μέσα σε ελληνικό γράμμα', () => {
    const word = utf8('αβγδεζ');
    for (let shift = 0; shift < word.length; shift++) {
      const sample = new Uint8Array(1 << 20).fill(32);
      const start = sample.length - 60 - shift;
      for (let i = start; i < sample.length; i++) sample[i] = word[(i - start) % word.length];
      expect(detectEncoding(sample), `μετατόπιση ${shift}`).toBe('utf-8');
    }
  });

  it('UTF-8: μικρό αρχείο που τελειώνει κοντά σε ελληνικό γράμμα', () => {
    for (const end of ['α', 'α}', 'α} ', 'α} *', 'α} *\n', '♘', '♘}']) expect(detectEncoding(utf8(`1. e4 {ιδέ${end}`)), end).toBe('utf-8');
  });

  it('windows-1253: μένει ελληνικό σε κάθε σημείο κοπής', () => {
    const text = greek('[White "Παπαδόπουλος, Γιώργος"]\n');
    expect([...atEveryCut(text, '[White "Πα'.length)]).toEqual(['windows-1253']);
  });

  it('windows-1253: ελληνικά μόνο στα 4 τελευταία bytes', () => {
    expect(detectEncoding(greek('1. e4 {ιδέα'))).toBe('windows-1253');
    expect(detectEncoding(greek('{ναι'))).toBe('windows-1253');
  });

  it('windows-1252: μένει δυτικό', () => {
    expect(detectEncoding(latin1('[Event "Championship of the city"]\n[White "Müller, Karsten"]\n[Black "Anderssen, Adolf"]\n\n1. e4 e5 *\n'))).toBe('windows-1252');
  });

  it('windows-1252: a few accented letters are enough, in a small file too', () => {
    for (const text of ['[White "M\u00fcller"]\n[Black "Nu\u00f1ez"]\n\n1. e4 {sch\u00f6n} *\n', '1. e4 {\u00e0 c\u00f4t\u00e9, d\u00e9j\u00e0 vu} *', '{M\u00e4ki-Uuro, H\u00e4m\u00e4l\u00e4inen}', '{\u00e9 bom, n\u00e3o \u00e9?}'])
      expect(detectEncoding(latin1(text)), text).toBe('windows-1252');
  });

  it('windows-1253: Greek comments between English tags', () => {
    expect(detectEncoding(greek('[Event "Open tournament of the city"]\n[White "Smith, John"]\n\n1. e4 e5 2. Nf3 Nc6 {καλή κίνηση} *\n'))).toBe('windows-1253');
  });

  it('windows-1251: Russian and Ukrainian', () => {
    // letters А-я are offset by 0x350 from their byte value; і and ї have their own
    const cyrillic = (s: string) => Uint8Array.from(s, (c) => (c === '\u0456' ? 0xb3 : c === '\u0457' ? 0xbf : c.charCodeAt(0) < 128 ? c.charCodeAt(0) : c.charCodeAt(0) - 0x350));
    const words = (codes: number[][]) => codes.map((w) => String.fromCharCode(...w)).join(' ');
    // Карпов Анатолий, белые выиграли / Іванчук Василь, гарна партія
    const russian = words([[0x41a, 0x430, 0x440, 0x43f, 0x43e, 0x432], [0x410, 0x43d, 0x430, 0x442, 0x43e, 0x43b, 0x438, 0x439], [0x431, 0x435, 0x43b, 0x44b, 0x435], [0x432, 0x44b, 0x438, 0x433, 0x440, 0x430, 0x43b, 0x438]]);
    const ukrainian = words([[0x432, 0x430, 0x43d, 0x447, 0x443, 0x43a], [0x412, 0x430, 0x441, 0x438, 0x43b, 0x44c], [0x433, 0x430, 0x440, 0x43d, 0x430], [0x43f, 0x430, 0x440, 0x442, 0x456, 0x44f]]);
    for (const text of [russian, ukrainian]) expect(detectEncoding(cyrillic(`[White "${text}"]\n\n1. e4 *\n`))).toBe('windows-1251');
  });

  it('σκέτο ASCII και κενό: UTF-8', () => {
    expect([...atEveryCut(utf8('1. e4 e5 *\n'))]).toEqual(['utf-8']);
  });
});
