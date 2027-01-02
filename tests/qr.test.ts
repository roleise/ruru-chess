import { describe, expect, it } from 'vitest';
import { formatBits, qrCapacity, qrEncode, qrSvg, reedSolomon, versionBits, QR_MARGIN } from '../src/core/qr.ts';

// Constants from ISO/IEC 18004 (format information table for level M, version information table,
// and the worked Reed-Solomon examples).
describe('QR: σταθερές του προτύπου', () => {
  it('format info του επιπέδου M για τις 8 μάσκες', () => {
    expect([0, 1, 2, 3, 4, 5, 6, 7].map(formatBits)).toEqual([0x5412, 0x5125, 0x5e7c, 0x5b4b, 0x45f9, 0x40ce, 0x4f97, 0x4aa0]);
  });

  it('version info για τις εκδόσεις 7 έως 10', () => {
    expect([7, 8, 9, 10].map(versionBits)).toEqual([0x07c94, 0x085bc, 0x09a99, 0x0a4d3]);
  });

  it('Reed-Solomon σε γνωστά μπλοκ (1-M, 10 κωδικές λέξεις διόρθωσης)', () => {
    // "01234567" in numeric mode (the standard's annex example)
    expect(reedSolomon([16, 32, 12, 86, 97, 128, 236, 17, 236, 17, 236, 17, 236, 17, 236, 17], 10)).toEqual([165, 36, 212, 193, 237, 54, 199, 135, 44, 85]);
    // "HELLO WORLD" in alphanumeric mode
    expect(reedSolomon([32, 91, 11, 120, 209, 114, 220, 77, 67, 64, 236, 17, 236, 17, 236, 17], 10)).toEqual([196, 35, 39, 119, 235, 215, 231, 226, 93, 23]);
  });

  it('χωρητικότητα σε bytes για τις εκδόσεις 1 έως 10 (M)', () => {
    expect([1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map(qrCapacity)).toEqual([14, 26, 42, 62, 84, 106, 122, 152, 180, 213]);
  });
});

describe('QR: κωδικοποίηση', () => {
  it('διαλέγει τη μικρότερη έκδοση που χωρά, με bytes UTF-8', () => {
    expect(qrEncode('a'.repeat(14)).version).toBe(1);
    expect(qrEncode('a'.repeat(15)).version).toBe(2);
    expect(qrEncode('a'.repeat(213)).version).toBe(10);
    expect(() => qrEncode('a'.repeat(214))).toThrow();
    // Greek letters are 2 bytes each
    expect(qrEncode('α'.repeat(7)).version).toBe(1);
    expect(qrEncode('α'.repeat(8)).version).toBe(2);
    expect(qrEncode('https://play.ruruchess.com/g/abcd2345')).toMatchObject({ version: 3, size: 29 });
  });

  it('finder, timing, σκούρο module και οι δύο κόπιες format/version info στη θέση τους', () => {
    for (let v = 1; v <= 10; v++) {
      const text = 'x'.repeat(qrCapacity(v));
      for (let mask = 0; mask < 8; mask++) {
        const { size, modules: m, version } = qrEncode(text, mask);
        expect(version).toBe(v);
        expect(size).toBe(4 * v + 17);
        // finders: dark ring, light ring, dark 3x3 centre, light separator
        for (const [r0, c0] of [
          [0, 0],
          [0, size - 7],
          [size - 7, 0],
        ]) {
          expect(m[r0][c0] && m[r0 + 6][c0 + 6] && m[r0 + 3][c0 + 3]).toBe(true);
          expect(m[r0 + 1][c0 + 1] || m[r0 + 5][c0 + 1]).toBe(false);
        }
        expect(m[7][7] || m[7][size - 8] || m[size - 8][7]).toBe(false);
        for (let i = 8; i < size - 8; i++) expect(m[6][i] === (i % 2 === 0) && m[i][6] === (i % 2 === 0)).toBe(true);
        expect(m[size - 8][8]).toBe(true);
        // format info: first copy around the top-left finder, second split under/right of the others
        const a = [0, 1, 2, 3, 4, 5, 7, 8].map((r) => m[r][8]).concat([7, 5, 4, 3, 2, 1, 0].map((c) => m[8][c]));
        const b = [0, 1, 2, 3, 4, 5, 6, 7].map((i) => m[8][size - 1 - i]).concat([8, 9, 10, 11, 12, 13, 14].map((i) => m[size - 15 + i][8]));
        const want = Array.from({ length: 15 }, (_, i) => ((formatBits(mask) >>> i) & 1) === 1);
        expect(a).toEqual(want);
        expect(b).toEqual(want);
        if (v >= 7) {
          const vb = Array.from({ length: 18 }, (_, i) => ((versionBits(v) >>> i) & 1) === 1);
          expect(vb.map((_, i) => m[Math.floor(i / 3)][size - 11 + (i % 3)])).toEqual(vb);
          expect(vb.map((_, i) => m[size - 11 + (i % 3)][Math.floor(i / 3)])).toEqual(vb);
        }
      }
    }
  });

  it('χωρίς μάσκα: διαλέγει μία από τις 8 και δίνει ίδιο αποτέλεσμα με αυτή', () => {
    const auto = qrEncode('https://play.ruruchess.com/g/abcd2345');
    expect(auto.mask).toBeGreaterThanOrEqual(0);
    expect(auto.mask).toBeLessThan(8);
    expect(qrEncode('https://play.ruruchess.com/g/abcd2345', auto.mask).modules).toEqual(auto.modules);
  });
});

describe('QR: SVG', () => {
  it('πάντα σκούρο σε άσπρο, με περιθώριο 4 modules', () => {
    const svg = qrSvg('https://play.ruruchess.com/g/abcd2345');
    const w = 29 + 2 * QR_MARGIN;
    expect(QR_MARGIN).toBe(4);
    expect(svg).toContain(`viewBox="0 0 ${w} ${w}"`);
    expect(svg).toContain(`<rect width="${w}" height="${w}" fill="#fff"/>`);
    expect([...svg.matchAll(/fill="([^"]+)"/g)].map((x) => x[1])).toEqual(['#fff', '#000']);
    expect(svg).not.toMatch(/currentColor|var\(/);
    // the first dark module is the top-left finder corner, inside the quiet zone
    expect(svg).toContain(`d="M${QR_MARGIN} ${QR_MARGIN}h7v1h-7z`);
  });
});
