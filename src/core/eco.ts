/**
 * Opening classification (ECO) via position lookup, catching transpositions.
 * Data source: lichess-org/chess-openings (CC0).
 */
import { Position, START_FEN } from './chess.ts';

export interface OpeningInfo {
  eco: string;
  name: string;
  /** moves of the reference line (SAN, "1. e4 e5 ...") */
  pgn: string;
  /** the name in Portuguese, when the UI has it (for the coach's comment) */
  pt?: string;
}

export class EcoBook {
  readonly entries: OpeningInfo[] = [];
  private keysHi: Int32Array;
  private keysLo: Int32Array;
  private vals: Int32Array;
  private mask: number;

  constructor(tsv: string) {
    const lines = tsv.split(/\r?\n/);
    const tmp: Array<[number, number, number]> = [];
    const pos = new Position();
    // (a list with keys, see withKeys: only when they are made the way this program makes them)
    pos.setFen(START_FEN);
    const [, , , startHi, startLo] = lines[0].split('\t');
    const keyed = Number(startHi) === pos.hashHi && Number(startLo) === pos.hashLo;
    for (const line of lines.slice(1)) {
      if (!line.trim()) continue;
      const [eco, name, pgn, hi, lo] = line.split('\t');
      if (!eco || !pgn) continue;
      if (keyed && lo) {
        this.entries.push({ eco, name, pgn });
        tmp.push([Number(hi), Number(lo), this.entries.length - 1]);
        continue;
      }
      pos.setFen(START_FEN);
      let ok = true;
      for (const tok of pgn.split(/\s+/)) {
        if (!tok || /^\d+\.+$/.test(tok)) continue;
        const m = pos.parseSan(tok);
        if (!m) {
          ok = false;
          break;
        }
        pos.makeMove(m);
      }
      if (!ok) continue;
      this.entries.push({ eco, name, pgn });
      tmp.push([pos.hashHi, pos.hashLo, this.entries.length - 1]);
    }
    let size = 1;
    while (size < tmp.length * 2) size <<= 1;
    this.mask = size - 1;
    this.keysHi = new Int32Array(size);
    this.keysLo = new Int32Array(size);
    this.vals = new Int32Array(size).fill(-1);
    for (const [hi, lo, v] of tmp) {
      let s = lo & this.mask;
      while (this.vals[s] >= 0) {
        if (this.keysHi[s] === hi && this.keysLo[s] === lo) break;
        s = (s + 1) & this.mask;
      }
      if (this.vals[s] >= 0) continue; // first entry wins
      this.keysHi[s] = hi;
      this.keysLo[s] = lo;
      this.vals[s] = v;
    }
  }

  /**
   * The same list with the key of each final position beside its moves, and the key of the first position in the
   * first line. A window that reads it does not play thousands of openings through while it is being opened.
   */
  static withKeys(tsv: string): string {
    const book = new EcoBook(tsv);
    const pos = new Position();
    pos.setFen(START_FEN);
    const out = [`eco\tname\tpgn\t${pos.hashHi}\t${pos.hashLo}`];
    for (const e of book.entries) {
      pos.setFen(START_FEN);
      for (const tok of e.pgn.split(/\s+/)) if (tok && !/^\d+\.+$/.test(tok)) pos.makeMove(pos.parseSan(tok)!);
      out.push(`${e.eco}\t${e.name}\t${e.pgn}\t${pos.hashHi}\t${pos.hashLo}`);
    }
    return out.join('\n') + '\n';
  }

  /** Looks up the opening for a position (or null). */
  lookup(hi: number, lo: number): OpeningInfo | null {
    let s = lo & this.mask;
    while (this.vals[s] >= 0) {
      if (this.keysHi[s] === hi && this.keysLo[s] === lo) return this.entries[this.vals[s]];
      s = (s + 1) & this.mask;
    }
    return null;
  }

  /** Deepest opening matched across a sequence of position hashes. */
  classifyHashes(hi: Int32Array, lo: Int32Array, count: number): OpeningInfo | null {
    let best: OpeningInfo | null = null;
    for (let i = 0; i < count; i++) {
      const o = this.lookup(hi[i], lo[i]);
      if (o) best = o;
    }
    return best;
  }

  /** Classifies an opening from a SAN move list. */
  classifySan(sans: string[], startFen = START_FEN): OpeningInfo | null {
    const pos = Position.fromFen(startFen);
    let best = this.lookup(pos.hashHi, pos.hashLo);
    for (const s of sans) {
      const m = pos.parseSan(s);
      if (!m) break;
      pos.makeMove(m);
      best = this.lookup(pos.hashHi, pos.hashLo) ?? best;
    }
    return best;
  }
}
