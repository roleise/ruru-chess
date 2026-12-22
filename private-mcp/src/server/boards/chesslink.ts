/** ChessLink codec, adapted from CARA (Philipp Guntermann, GPL-3.0-or-later).
 * See CREDITS.md and README_EBOARD.md for protocol provenance. */
export { BoardSession, detectOrientation, legalPlacements, placementMismatches, placementOf, setupGuidance } from './boardstate.ts';
const hex = (n: number) => n.toString(16).toUpperCase().padStart(2, '0');
export function checksum(text: string): string {
  let sum = 0;
  for (const ch of text) sum ^= ch.charCodeAt(0);
  return hex(sum);
}
export function encodeCommand(command: string): Buffer {
  return Buffer.from([...command + checksum(command)].map((ch) => {
    let n = ch.charCodeAt(0) & 127;
    if ((n.toString(2).replace(/0/g, '').length & 1) === 0) n |= 128;
    return n;
  }));
}
const lengths: Record<string, number> = { v: 7, s: 67, l: 3, x: 3, w: 7, r: 7 };
export class FrameReader {
  private pending = '';
  feed(data: Uint8Array): string[] {
    this.pending += [...data].map((n) => String.fromCharCode(n & 127)).join('');
    const frames: string[] = [];
    while (this.pending.length) {
      const n = lengths[this.pending[0]];
      if (!n) { this.pending = this.pending.slice(1); continue; }
      if (this.pending.length < n) break;
      const frame = this.pending.slice(0, n);
      if (checksum(frame.slice(0, -2)) === frame.slice(-2)) {
        frames.push(frame); this.pending = this.pending.slice(n);
      } else this.pending = this.pending.slice(1);
    }
    return frames;
  }
}
export function decodePlacement(frame: string, rotated = false): string {
  if (frame.length !== 67 || frame[0] !== 's' || checksum(frame.slice(0, -2)) !== frame.slice(-2)) throw new Error('Invalid ChessLink position frame');
  let raw = frame.slice(1, 65);
  if (!/^[PNBRQKpnbrqk.]{64}$/.test(raw)) throw new Error('Unknown ChessLink piece code');
  if (rotated) raw = [...raw].reverse().join('');
  return Array.from({ length: 8 }, (_, i) => raw.slice(i * 8, i * 8 + 8).replace(/\.+/g, (s) => String(s.length))).join('/');
}
export function ledCommand(fields: string[], rotated: boolean): string {
  const leds = new Array<number>(81).fill(0);
  for (const field of fields) {
    const x = field.charCodeAt(0) - 97, y = Number(field[1]) - 1;
    if (x < 0 || x > 7 || y < 0 || y > 7) throw new Error('Invalid LED square');
    const file = rotated ? 7 - x : x, rank = rotated ? y : 7 - y;
    for (const index of [file * 9 + rank, (file + 1) * 9 + rank, file * 9 + rank + 1, (file + 1) * 9 + rank + 1]) leds[index] = 15;
  }
  return 'L20' + leds.map(hex).join('');
}
