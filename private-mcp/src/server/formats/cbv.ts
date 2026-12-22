/**
 * Αρχειοθήκες ChessBase (.cbv): κατάλογος μελών και αποσυμπίεση των μπλοκ τους.
 * Υλοποίηση από την ανοιχτή περιγραφή της μορφής του cbvault (itshak, MIT) — όχι
 * κώδικας της ChessBase.
 *
 * - Κεφαλίδα 8 B: u16 8, u16 πλήθος μελών, u16 μέγεθος εγγραφής (149 στα παλιά
 *   αρχεία, 173 στα νέα), u16 3.
 * - Εγγραφή μέλους: όνομα 128 B (τελειώνει με \0), u32 θέση, u32 συμπιεσμένο και
 *   u32 αρχικό μέγεθος (οι νέες εγγραφές έχουν και 64-bit αντίγραφα).
 * - Δεδομένα μέλους: μπλοκ [u16 μήκος][u16 άγνωστο][μέθοδος u8][σώμα]· η μέθοδος
 *   είναι ανά μπλοκ: 0 αποθηκευμένο, 1 LZ, 2 Huffman, 3 Huffman και μετά LZ.
 * - LZ: ομάδες με λέξη ελέγχου u16 LE και ως 16 tokens (από το bit 15· 0 = byte,
 *   1 = κωδικός). Κωδικός: tag με high / low nibble — 0: low+3 φορές το επόμενο
 *   byte· 1: low + (b1<<4) + 0x13 φορές το b2· 2: b2 + 0x10 bytes από απόσταση
 *   (b1<<4) + low + 3· 3–15: high bytes από την ίδια απόσταση. Οι αποστάσεις
 *   φτάνουν και σε προηγούμενα μπλοκ του ίδιου μέλους.
 * - Huffman: [16 bit μέγεθος εξόδου, big-endian][256 × (4 bit μήκος n, n bit
 *   διαδρομή)][κωδικοί], όλα από το σημαντικότερο bit, χωρίς ευθυγράμμιση.
 */
import fs from 'node:fs';
import path from 'node:path';
import { safeFileName } from '../text.ts';

export interface CbvMember {
  name: string;
  offset: number;
  packed: number;
  size: number;
}

/** Έξοδος που μεγαλώνει (το δηλωμένο μέγεθος δεν είναι πάντα ακριβές). */
class Out {
  buf: Uint8Array;
  len = 0;
  constructor(capacity: number) {
    this.buf = new Uint8Array(Math.max(16, capacity));
  }
  private ensure(n: number): void {
    if (this.len + n <= this.buf.length) return;
    const next = new Uint8Array(Math.max(this.buf.length * 2, this.len + n));
    next.set(this.buf.subarray(0, this.len));
    this.buf = next;
  }
  push(b: number): void {
    this.ensure(1);
    this.buf[this.len++] = b;
  }
  append(bytes: Uint8Array): void {
    this.ensure(bytes.length);
    this.buf.set(bytes, this.len);
    this.len += bytes.length;
  }
  run(b: number, n: number): void {
    this.ensure(n);
    this.buf.fill(b, this.len, this.len + n);
    this.len += n;
  }
  /** `n` bytes από `dist` πίσω (με επικάλυψη: επανάληψη με περίοδο `dist`). */
  copyBack(dist: number, n: number): void {
    const from = this.len - dist;
    if (from < 0) throw new Error('Αναφορά πριν από την αρχή της εξόδου');
    this.ensure(n);
    const b = this.buf;
    for (let i = 0; i < n; i++) b[this.len + i] = b[from + i];
    this.len += n;
  }
  view(): Uint8Array {
    return this.buf.subarray(0, this.len);
  }
}

/** Αποκωδικοποίηση ροής LZ, με προσθήκη στο `out`. */
function lzDecode(input: Uint8Array, out: Out): void {
  let at = 0;
  while (at < input.length) {
    // ένα μόνο byte στο τέλος: τελευταίο κυριολεκτικό
    if (at + 1 >= input.length) {
      out.push(input[at]);
      return;
    }
    const control = input[at] | (input[at + 1] << 8);
    at += 2;
    for (let bit = 15; bit >= 0; bit--) {
      // η ροή τελειώνει όταν τελειώσει η είσοδος (τα υπόλοιπα bits δεν σημαίνουν τίποτα)
      if (at >= input.length) return;
      const t = input[at++];
      if (!(control & (1 << bit))) {
        out.push(t);
        continue;
      }
      const high = t >> 4;
      const low = t & 15;
      if (high === 0) {
        if (at >= input.length) return;
        out.run(input[at++], low + 3);
      } else if (high === 1) {
        if (at + 1 >= input.length) return;
        out.run(input[at + 1], low + (input[at] << 4) + 0x13);
        at += 2;
      } else if (high === 2) {
        if (at + 1 >= input.length) return;
        out.copyBack((input[at] << 4) + low + 3, input[at + 1] + 0x10);
        at += 2;
      } else {
        if (at >= input.length) return;
        out.copyBack((input[at++] << 4) + low + 3, high);
      }
    }
  }
}

/** Αποκωδικοποίηση μπλοκ Huffman (πίνακας με ρητές διαδρομές ανά byte). */
function huffmanDecode(input: Uint8Array, out: Out): void {
  let pos = 0;
  const total = input.length * 8;
  const read = (n: number) => {
    let v = 0;
    for (let i = 0; i < n; i++, pos++) v = (v << 1) | (pos < total ? (input[pos >> 3] >> (7 - (pos & 7))) & 1 : 0);
    return v;
  };
  const want = read(16);
  if (!want) return;
  // δέντρο: κόμβος → [αριστερά, δεξιά]· θετικό = κόμβος, αρνητικό = φύλλο −(σύμβολο + 1)
  const kids = new Int32Array(2 * 512);
  let nodes = 1;
  let kraft = 0;
  for (let sym = 0; sym < 256; sym++) {
    const n = read(4);
    if (!n) continue;
    kraft += 1 << (16 - n);
    const code = read(n);
    let node = 0;
    for (let i = n - 1; i > 0; i--) {
      const slot = node * 2 + ((code >> i) & 1);
      if (kids[slot] < 0) throw new Error('Άκυρος πίνακας Huffman');
      if (!kids[slot]) {
        if (nodes >= 512) throw new Error('Άκυρος πίνακας Huffman');
        kids[slot] = nodes++;
      }
      node = kids[slot];
    }
    kids[node * 2 + (code & 1)] = -(sym + 1);
  }
  if (kraft !== 1 << 16) throw new Error('Ο πίνακας Huffman δεν είναι πλήρης');
  for (let k = 0; k < want; k++) {
    let node = 0;
    for (;;) {
      if (pos >= total) return;
      const next = kids[node * 2 + ((input[pos >> 3] >> (7 - (pos & 7))) & 1)];
      pos++;
      if (next < 0) {
        out.push(-next - 1);
        break;
      }
      if (!next) throw new Error('Κωδικός Huffman εκτός πίνακα');
      node = next;
    }
  }
}

/** Αποσυμπίεση της ροής ενός μέλους (όλα τα μπλοκ με τη σειρά). */
export function decodeMember(stream: Uint8Array, size: number): Uint8Array {
  const out = new Out(size);
  let at = 0;
  while (at + 4 <= stream.length) {
    const len = stream[at] | (stream[at + 1] << 8);
    at += 4;
    if (at + len > stream.length) throw new Error('Κομμένο μπλοκ');
    if (!len) continue;
    const mode = stream[at];
    const body = stream.subarray(at + 1, at + len);
    at += len;
    if (mode === 0) out.append(body);
    else if (mode === 1) lzDecode(body, out);
    else if (mode === 2) huffmanDecode(body, out);
    else if (mode === 3) {
      const stage = new Out(1 << 16);
      huffmanDecode(body, stage);
      lzDecode(stage.view(), out);
    } else throw new Error(`Άγνωστη μέθοδος συμπίεσης ${mode}`);
  }
  return out.view();
}

const decodeName = (bytes: Uint8Array) => {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder('windows-1253').decode(bytes);
  }
};

/** Ο κατάλογος των μελών. */
export function readCbvDirectory(fd: number, fileSize: number): CbvMember[] {
  const head = Buffer.alloc(8);
  fs.readSync(fd, head, 0, 8, 0);
  const count = head.readUInt16LE(2);
  const rec = head.readUInt16LE(4);
  if (head.readUInt16LE(0) !== 8 || head.readUInt16LE(6) !== 3 || rec < 140) throw new Error('Δεν είναι αρχείο .cbv της ChessBase');
  if (count * rec > fileSize - 8) throw new Error('Truncated CBV directory');
  const dir = Buffer.alloc(count * rec);
  if (fs.readSync(fd, dir, 0, dir.length, 8) !== dir.length) throw new Error('Κομμένος κατάλογος .cbv');
  const out: CbvMember[] = [];
  for (let i = 0; i < count; i++) {
    const at = i * rec;
    let end = at;
    while (end < at + 128 && dir[end] !== 0) end++;
    const m = { name: decodeName(dir.subarray(at, end)), offset: dir.readUInt32LE(at + 128), packed: dir.readUInt32LE(at + 132), size: dir.readUInt32LE(at + 136) };
    if (m.offset + m.packed > fileSize) throw new Error(`Το μέλος «${m.name}» βγαίνει έξω από το αρχείο`);
    out.push(m);
  }
  return out;
}

/** Αποσυμπιέζει όλα τα μέλη ενός .cbv στον φάκελο `dir`· επιστρέφει τις διαδρομές. */
export function selectCbvDatabase(members: CbvMember[]): CbvMember[] {
  const cbh = members.find((m) => /\.cbh$/i.test(m.name));
  if (!cbh) {
    const pgn = members.find((m) => /\.pgn$/i.test(m.name));
    if (!pgn) throw new Error('Archive contains no database (.cbh or .pgn)');
    return [pgn];
  }
  const stem = cbh.name.slice(0, -4).toLowerCase();
  const selected = members.filter((m) => m.name.slice(0, -4).toLowerCase() === stem && /\.(cbh|cbg|cba|cbp|cbt|cbc|cbs)$/i.test(m.name));
  for (const ext of ['.cbg', '.cbp']) {
    if (!selected.some((m) => m.name.toLowerCase() === stem + ext)) throw new Error(`Incomplete ChessBase database: missing ${ext}`);
  }
  return selected;
}

export interface CbvExtractOptions {
  databaseOnly?: boolean;
  maxExpandedBytes?: number;
  onProgress?: (progress: { bytes: number; totalBytes: number; member: string }) => void;
}

export function extractCbv(file: string, dir: string, options: CbvExtractOptions = {}): string[] {
  const fd = fs.openSync(file, 'r');
  try {
    const directory = readCbvDirectory(fd, fs.fstatSync(fd).size);
    const members = options.databaseOnly ? selectCbvDatabase(directory) : directory;
    const totalBytes = members.reduce((sum, m) => sum + m.packed, 0);
    const limit = options.maxExpandedBytes ?? Infinity;
    if (members.reduce((sum, m) => sum + m.size, 0) > limit) throw new Error('CBV expansion exceeds import limit');
    let expanded = 0;
    let completed = 0;
    fs.mkdirSync(dir, { recursive: true });
    const out: string[] = [];
    for (const m of members) {
      const target = path.join(dir, safeFileName(path.win32.basename(m.name)));
      const output = fs.openSync(target, 'w');
      try {
        // LZ references reach back at most 4098 bytes, including across block boundaries.
        // Keep only that history rather than both the full compressed and decoded member.
        let history = new Uint8Array(0);
        let at = 0;
        while (at < m.packed) {
          const header = Buffer.alloc(4);
          if (m.packed - at < 4 || fs.readSync(fd, header, 0, 4, m.offset + at) !== 4) throw new Error('Truncated block header');
          const len = header.readUInt16LE(0);
          at += 4;
          if (len > m.packed - at) throw new Error('Truncated block');
          if (len) {
            const body = Buffer.alloc(len);
            if (fs.readSync(fd, body, 0, len, m.offset + at) !== len) throw new Error('Truncated block');
            const out = new Out(history.length + 65536);
            out.append(history);
            const mode = body[0];
            if (mode === 0) out.append(body.subarray(1));
            else if (mode === 1) lzDecode(body.subarray(1), out);
            else if (mode === 2) huffmanDecode(body.subarray(1), out);
            else if (mode === 3) {
              const stage = new Out(65536);
              huffmanDecode(body.subarray(1), stage);
              lzDecode(stage.view(), out);
            } else throw new Error(`Unknown compression method ${mode}`);
            const bytes = out.view().subarray(history.length);
            expanded += bytes.length;
            if (expanded > limit) throw new Error('CBV expansion exceeds import limit');
            fs.writeFileSync(output, bytes);
            history = out.view().slice(Math.max(0, out.len - 4098));
          }
          at += len;
          options.onProgress?.({ bytes: completed + at, totalBytes, member: m.name });
        }
      } catch (e) {
        throw new Error(`${path.basename(file)} → ${m.name}: ${(e as Error).message}`);
      } finally { fs.closeSync(output); }
      completed += m.packed;
      out.push(target);
    }
    return out;
  } finally {
    fs.closeSync(fd);
  }
}
