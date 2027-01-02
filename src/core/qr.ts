/**
 * QR code encoder (ISO/IEC 18004), only what invitation links need: byte mode (UTF-8), error
 * correction level M, versions 1 to 10 (up to 213 bytes). Output: a module matrix or an SVG that is
 * always dark on white with the standard 4-module quiet zone, so phones can scan it in any app theme.
 */

/** Level M per version 1..10: EC codewords per block, and the data codewords of each block. */
const BLOCKS: ReadonlyArray<{ ec: number; data: number[] }> = [
  { ec: 10, data: [16] },
  { ec: 16, data: [28] },
  { ec: 26, data: [44] },
  { ec: 18, data: [32, 32] },
  { ec: 24, data: [43, 43] },
  { ec: 16, data: [27, 27, 27, 27] },
  { ec: 18, data: [31, 31, 31, 31] },
  { ec: 22, data: [38, 38, 39, 39] },
  { ec: 22, data: [36, 36, 36, 37, 37] },
  { ec: 26, data: [43, 43, 43, 43, 44] },
];

/** Alignment pattern centres per version (rows and columns). */
const ALIGN: ReadonlyArray<number[]> = [[], [6, 18], [6, 22], [6, 26], [6, 30], [6, 34], [6, 22, 38], [6, 24, 42], [6, 26, 46], [6, 28, 50]];

export const QR_MAX_VERSION = 10;

const dataCodewords = (version: number) => BLOCKS[version - 1].data.reduce((a, b) => a + b, 0);
/** Byte mode character count field: 8 bits up to version 9, 16 bits from version 10. */
const countBits = (version: number) => (version < 10 ? 8 : 16);

/** Most bytes that fit in this version (level M, byte mode). */
export function qrCapacity(version: number): number {
  return Math.floor((dataCodewords(version) * 8 - 4 - countBits(version)) / 8);
}

// ---------------------------------------------------------------------------
// Reed-Solomon over GF(256), primitive polynomial x^8 + x^4 + x^3 + x^2 + 1 (0x11d)

const EXP = new Uint8Array(512);
const LOG = new Uint8Array(256);
{
  let x = 1;
  for (let i = 0; i < 255; i++) {
    EXP[i] = x;
    LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i++) EXP[i] = EXP[i - 255];
}
const mul = (a: number, b: number) => (a && b ? EXP[LOG[a] + LOG[b]] : 0);

/** Generator polynomial (x - a^0)(x - a^1)...(x - a^(n-1)), highest degree first, leading 1 left out. */
function generator(n: number): number[] {
  let g = [1];
  for (let i = 0; i < n; i++) {
    const next = new Array<number>(g.length + 1).fill(0);
    for (let j = 0; j < g.length; j++) {
      next[j] ^= g[j];
      next[j + 1] ^= mul(g[j], EXP[i]);
    }
    g = next;
  }
  return g.slice(1);
}

/** The `n` error correction codewords of one data block. */
export function reedSolomon(data: readonly number[], n: number): number[] {
  const g = generator(n);
  const rem = new Array<number>(n).fill(0);
  for (const d of data) {
    const f = d ^ rem.shift()!;
    rem.push(0);
    for (let i = 0; i < n; i++) rem[i] ^= mul(g[i], f);
  }
  return rem;
}

// ---------------------------------------------------------------------------
// format and version information (BCH codes)

/** 15 format bits for level M (bits 00) and this mask, XOR-masked with 0x5412. */
export function formatBits(mask: number): number {
  const data = (0b00 << 3) | mask;
  let rem = data;
  for (let i = 0; i < 10; i++) rem = (rem << 1) ^ ((rem >>> 9) * 0x537);
  return ((data << 10) | rem) ^ 0x5412;
}

/** 18 version bits (versions 7 and up). */
export function versionBits(version: number): number {
  let rem = version;
  for (let i = 0; i < 12; i++) rem = (rem << 1) ^ ((rem >>> 11) * 0x1f25);
  return (version << 12) | rem;
}

// ---------------------------------------------------------------------------
// encoding

/** Data and EC codewords, interleaved in the order they are placed in the symbol. */
function codewords(bytes: Uint8Array, version: number): number[] {
  const bits: number[] = [];
  const put = (v: number, n: number) => {
    for (let i = n - 1; i >= 0; i--) bits.push((v >>> i) & 1);
  };
  const cap = dataCodewords(version) * 8;
  put(0b0100, 4);
  put(bytes.length, countBits(version));
  for (const b of bytes) put(b, 8);
  put(0, Math.min(4, cap - bits.length));
  while (bits.length % 8) bits.push(0);
  const data: number[] = [];
  for (let i = 0; i < bits.length; i += 8) data.push(bits.slice(i, i + 8).reduce((a, b) => (a << 1) | b, 0));
  for (let pad = 0xec; data.length < cap / 8; pad ^= 0xec ^ 0x11) data.push(pad);

  const { ec, data: sizes } = BLOCKS[version - 1];
  const blocks: number[][] = [];
  let at = 0;
  for (const n of sizes) {
    blocks.push(data.slice(at, at + n));
    at += n;
  }
  const ecs = blocks.map((b) => reedSolomon(b, ec));
  const out: number[] = [];
  for (let i = 0; i < Math.max(...sizes); i++) for (const b of blocks) if (i < b.length) out.push(b[i]);
  for (let i = 0; i < ec; i++) for (const e of ecs) out.push(e[i]);
  return out;
}

const MASKS: ReadonlyArray<(r: number, c: number) => boolean> = [
  (r, c) => (r + c) % 2 === 0,
  (r) => r % 2 === 0,
  (_r, c) => c % 3 === 0,
  (r, c) => (r + c) % 3 === 0,
  (r, c) => (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0,
  (r, c) => ((r * c) % 2) + ((r * c) % 3) === 0,
  (r, c) => (((r * c) % 2) + ((r * c) % 3)) % 2 === 0,
  (r, c) => (((r + c) % 2) + ((r * c) % 3)) % 2 === 0,
];

/** Penalty score of a finished symbol (lower is easier to scan). */
function penalty(m: boolean[][]): number {
  const n = m.length;
  let score = 0;
  const line = (get: (i: number) => boolean) => {
    let run = 1;
    for (let i = 1; i <= n; i++) {
      if (i < n && get(i) === get(i - 1)) run++;
      else {
        if (run >= 5) score += run - 2;
        run = 1;
      }
    }
    // finder-like 1:1:3:1:1 with 4 light modules on one side
    for (let i = 0; i + 11 <= n; i++) {
      const w = Array.from({ length: 11 }, (_, k) => (get(i + k) ? 1 : 0)).join('');
      if (w === '10111010000' || w === '00001011101') score += 40;
    }
  };
  for (let r = 0; r < n; r++) line((c) => m[r][c]);
  for (let c = 0; c < n; c++) line((r) => m[r][c]);
  let dark = 0;
  for (let r = 0; r < n; r++)
    for (let c = 0; c < n; c++) {
      if (m[r][c]) dark++;
      if (r + 1 < n && c + 1 < n && m[r][c] === m[r][c + 1] && m[r][c] === m[r + 1][c] && m[r][c] === m[r + 1][c + 1]) score += 3;
    }
  return score + Math.floor(Math.abs((dark * 100) / (n * n) - 50) / 5) * 10;
}

export interface QrCode {
  version: number;
  mask: number;
  /** modules per side, without the quiet zone */
  size: number;
  /** [row][column], true = dark */
  modules: boolean[][];
}

/**
 * Encodes the text (UTF-8) in the smallest version that fits. `mask` forces a mask pattern (0..7),
 * otherwise the one with the lowest penalty is used. Throws if the text is longer than 213 bytes.
 */
export function qrEncode(text: string, mask?: number): QrCode {
  const bytes = new TextEncoder().encode(text);
  let version = 1;
  while (version <= QR_MAX_VERSION && bytes.length > qrCapacity(version)) version++;
  if (version > QR_MAX_VERSION) throw new Error(`QR: ${bytes.length} bytes do not fit (max ${qrCapacity(QR_MAX_VERSION)})`);
  const size = version * 4 + 17;
  const base: boolean[][] = Array.from({ length: size }, () => new Array<boolean>(size).fill(false));
  const fixed: boolean[][] = Array.from({ length: size }, () => new Array<boolean>(size).fill(false));
  const set = (r: number, c: number, dark: boolean) => {
    base[r][c] = dark;
    fixed[r][c] = true;
  };

  // finder patterns with their separators
  for (const [fr, fc] of [
    [0, 0],
    [0, size - 7],
    [size - 7, 0],
  ])
    for (let dr = -1; dr <= 7; dr++)
      for (let dc = -1; dc <= 7; dc++) {
        const r = fr + dr;
        const c = fc + dc;
        if (r < 0 || c < 0 || r >= size || c >= size) continue;
        const d = Math.max(Math.abs(dr - 3), Math.abs(dc - 3));
        set(r, c, d !== 2 && d !== 4);
      }
  // timing patterns
  for (let i = 8; i < size - 8; i++) {
    set(6, i, i % 2 === 0);
    set(i, 6, i % 2 === 0);
  }
  // alignment patterns (not over the finders)
  const al = ALIGN[version - 1];
  for (const r of al)
    for (const c of al) {
      if ((r === 6 && c === 6) || (r === 6 && c === al[al.length - 1]) || (r === al[al.length - 1] && c === 6)) continue;
      for (let dr = -2; dr <= 2; dr++) for (let dc = -2; dc <= 2; dc++) set(r + dr, c + dc, Math.max(Math.abs(dr), Math.abs(dc)) !== 1);
    }
  // reserve the format areas (filled per mask below) and the dark module
  for (let i = 0; i < 9; i++) {
    if (!fixed[8][i]) set(8, i, false);
    if (!fixed[i][8]) set(i, 8, false);
  }
  for (let i = 0; i < 8; i++) {
    set(8, size - 1 - i, false);
    set(size - 1 - i, 8, false);
  }
  set(size - 8, 8, true);
  // version information
  if (version >= 7) {
    const v = versionBits(version);
    for (let i = 0; i < 18; i++) {
      const dark = ((v >>> i) & 1) === 1;
      const a = size - 11 + (i % 3);
      const b = Math.floor(i / 3);
      set(b, a, dark);
      set(a, b, dark);
    }
  }

  // data, in two-column zigzag from the bottom right
  const cw = codewords(bytes, version);
  let bit = 0;
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    const up = ((right + 1) & 2) === 0;
    for (let v = 0; v < size; v++)
      for (let j = 0; j < 2; j++) {
        const c = right - j;
        const r = up ? size - 1 - v : v;
        if (fixed[r][c] || bit >= cw.length * 8) continue;
        base[r][c] = ((cw[bit >>> 3] >>> (7 - (bit & 7))) & 1) === 1;
        bit++;
      }
  }

  const build = (k: number): boolean[][] => {
    const m = base.map((row, r) => row.map((d, c) => (fixed[r][c] ? d : d !== MASKS[k](r, c))));
    const f = formatBits(k);
    const fb = (i: number) => ((f >>> i) & 1) === 1;
    for (let i = 0; i <= 5; i++) m[i][8] = fb(i);
    m[7][8] = fb(6);
    m[8][8] = fb(7);
    m[8][7] = fb(8);
    for (let i = 9; i < 15; i++) m[8][14 - i] = fb(i);
    for (let i = 0; i < 8; i++) m[8][size - 1 - i] = fb(i);
    for (let i = 8; i < 15; i++) m[size - 15 + i][8] = fb(i);
    return m;
  };
  let best = mask ?? 0;
  let modules = build(best);
  if (mask === undefined)
    for (let k = 1; k < 8; k++) {
      const m = build(k);
      if (penalty(m) < penalty(modules)) {
        best = k;
        modules = m;
      }
    }
  return { version, mask: best, size, modules };
}

/** Quiet zone around the symbol, in modules (the standard minimum). */
export const QR_MARGIN = 4;

/** SVG of the code: dark modules on a white square, with the quiet zone; scales to any size. */
export function qrSvg(text: string, mask?: number): string {
  const { size, modules } = qrEncode(text, mask);
  const w = size + QR_MARGIN * 2;
  let d = '';
  for (let r = 0; r < size; r++) {
    for (let c = 0; c < size; ) {
      if (!modules[r][c]) {
        c++;
        continue;
      }
      let e = c;
      while (e < size && modules[r][e]) e++;
      d += `M${c + QR_MARGIN} ${r + QR_MARGIN}h${e - c}v1h${c - e}z`;
      c = e;
    }
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} ${w}" shape-rendering="crispEdges"><rect width="${w}" height="${w}" fill="#fff"/><path d="${d}" fill="#000"/></svg>`;
}
