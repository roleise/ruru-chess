import fs from 'node:fs';
import path from 'node:path';
const record = (...bytes: Array<number | string>) =>
  Buffer.concat(bytes.map((b) => (typeof b === 'string' ? Buffer.from(`${b}\0`, 'utf8') : Buffer.from([b]))));

/** Unsigned LEB128 varint encoder for .sn5 namebase entries. */
function encodeVarint(v: bigint): Buffer {
  const out: number[] = [];
  let n = v;
  do {
    let byte = Number(n & 0x7fn);
    n >>= 7n;
    if (n > 0n) byte |= 0x80;
    out.push(byte);
  } while (n > 0n);
  return Buffer.from(out);
}

/** Encodes a Scid 5 .sn5 file: headerless stream of varint((len << 3) | nameType) + UTF-8 string. */
function encodeSn5(entries: Array<[number, string]>): Buffer {
  return Buffer.concat(
    entries.map(([nt, str]) => {
      const data = Buffer.from(str, 'utf8');
      const header = encodeVarint((BigInt(data.length) << 3n) | BigInt(nt));
      return Buffer.concat([header, data]);
    }),
  );
}

interface Si5Spec {
  white: number;
  black: number;
  event: number;
  site: number;
  round: number;
  chess960?: boolean;
  whiteElo?: number;
  blackElo?: number;
  date?: number;
  eventDate?: number;
  plies?: number;
  deleted?: boolean;
  offset: number;
  length: number;
  result?: number;
  eco?: number;
  ratings?: [number, number, number];
}

/** Encodes a single 56-byte Scid 5 .si5 index entry (12 little-endian uint32 + 8-byte home_pawn). */
function encodeSi5Entry(e: Si5Spec): Buffer {
  const b = Buffer.alloc(56);
  const [cr, vr, nr] = e.ratings ?? [0, 0, 0];
  const w0 = (((cr & 0xf) << 28) | (e.white & 0x0fffffff)) >>> 0;
  const w1 = (((vr & 0xf) << 28) | (e.black & 0x0fffffff)) >>> 0;
  const w2 = (((nr & 0xf) << 28) | (e.event & 0x0fffffff)) >>> 0;
  const w3 = e.site >>> 0;
  const w4 = (((e.chess960 ? 1 : 0) << 31) | (e.round & 0x7fffffff)) >>> 0;
  const w5 = ((((e.whiteElo ?? 0) & 0xfff) << 20) | ((e.date ?? 0) & 0xfffff)) >>> 0;
  const w6 = ((((e.blackElo ?? 0) & 0xfff) << 20) | ((e.eventDate ?? 0) & 0xfffff)) >>> 0;
  const flags = e.deleted ? 1 << 3 : 0;
  const w7 = ((((e.plies ?? 0) & 0x3ff) << 22) | (flags & 0x3fffff)) >>> 0;
  const offsetHi = Math.floor(e.offset / 4294967296);
  const offsetLo = (e.offset - offsetHi * 4294967296) >>> 0;
  const w8 = (((e.length & 0x1ffff) << 15) | (offsetHi & 0x7fff)) >>> 0;
  const w9 = offsetLo >>> 0;
  const w11 = ((((e.result ?? 0) & 0x03) << 16) | ((e.eco ?? 0) & 0xffff)) >>> 0;
  b.writeUInt32LE(w0, 0);
  b.writeUInt32LE(w1, 4);
  b.writeUInt32LE(w2, 8);
  b.writeUInt32LE(w3, 12);
  b.writeUInt32LE(w4, 16);
  b.writeUInt32LE(w5, 20);
  b.writeUInt32LE(w6, 24);
  b.writeUInt32LE(w7, 28);
  b.writeUInt32LE(w8, 32);
  b.writeUInt32LE(w9, 36);
  b.writeUInt32LE(0, 40);
  b.writeUInt32LE(w11, 44);
  return b;
}

/** Builds a sample 3-game Scid 5 database (.si5/.sn5/.sg5) inside dir and returns its base path and expected Chess960 FEN. */
function writeSampleScid5(dir: string): { base: string; c960Fen: string; g0Len: number } {
  const base = path.join(dir, 'sample');
  // Game 0: standard game with variation, NAG, comment
  const g0 = record(0, 0, 0xcf, 0xcf, 11, 1, 12, 13, 0xaf, 14, 0x67, 15, 'καλό');
  // Game 1: deleted short game 1. d4 d5
  const g1 = record(0, 0, 0xbf, 0xbf, 15);
  // Game 2: Chess960 game with extreme castling:
  // White: Kg1 + Rh1 (O-O keeps king on g1, moves rook h1 -> f1); Black: Kb8 + Ra8 (O-O-O moves king b8 -> c8, rook a8 -> d8)
  // White pieces in FEN scan order: a2..e2,g2,h2 (7 pawns -> slots 0..6), g1 King (swaps with slot 0 -> slot 0, a2 -> slot 7), h1 Rook (slot 8)
  // Black pieces in FEN scan order: a8 Rook (slot 0), b8 King (swaps with slot 0 -> slot 0, a8 Rook -> slot 1), a7..c7,e7..h7 pawns (slots 2..8)
  const c960Fen = 'rk6/ppp1pppp/8/8/8/8/PPPPP1PP/6KR w Ha - 0 1';
  // 1. O-O (0x0a) 1... O-O-O (0x09) 2. Rf4 (white rook slot 8, vertical to rank 4: code = 8 + 3 = 11 -> 0x8b) 2... Rd5 (black rook slot 1, vertical to rank 5: code = 8 + 4 = 12 -> 0x1c)
  const g2 = record(0, 1, c960Fen, 0x0a, 0x09, 0x8b, 0x1c, 15);

  const sg5 = Buffer.concat([g0, g1, g2]);
  const sn5 = encodeSn5([
    [4, 'description=Scid 5 test database with UTF-8'],
    [0, 'Μπανίκας, Χρήστος'], // >15 UTF-8 bytes -> multi-byte LEB128 varint
    [0, 'Kasparov, Garry'],
    [1, 'Ελληνικό Πρωτάθλημα Σκακιού 2026'], // multi-byte LEB128 varint
    [2, 'Θεσσαλονίκη'],
    [3, '7.1'],
    [3, '8'],
  ]);
  const si5 = Buffer.concat([
    encodeSi5Entry({
      white: 0,
      black: 1,
      event: 0,
      site: 0,
      round: 0,
      whiteElo: 2610,
      blackElo: 2812,
      date: (2026 << 9) | (11 << 5) | 15,
      eventDate: (2026 << 9) | (11 << 5) | 10,
      plies: 3,
      offset: 0,
      length: g0.length,
      result: 1,
      eco: (1 * 100 + 12) * 131 + 1, // B12
      ratings: [5, 3, 2],
    }),
    encodeSi5Entry({
      white: 1,
      black: 0,
      event: 0,
      site: 0,
      round: 1,
      date: (2026 << 9) | (11 << 5) | 16,
      plies: 2,
      deleted: true,
      offset: g0.length,
      length: g1.length,
      result: 3,
    }),
    encodeSi5Entry({
      white: 0,
      black: 1,
      event: 0,
      site: 0,
      round: 1,
      chess960: true,
      whiteElo: 2610,
      blackElo: 2812,
      date: (2026 << 9) | (11 << 5) | 17,
      plies: 4,
      offset: g0.length + g1.length,
      length: g2.length,
      result: 2,
    }),
  ]);

  fs.writeFileSync(`${base}.si5`, si5);
  fs.writeFileSync(`${base}.sn5`, sn5);
  fs.writeFileSync(`${base}.sg5`, sg5);
  return { base, c960Fen, g0Len: g0.length };
}


writeSampleScid5(process.argv[2]);
