/** Shared physical-board synchronization, independent of any wire protocol. */
import { Position, START_FEN } from '../../core/chess.ts';
export const placementOf = (fen:string) => fen.split(' ')[0];
export function legalPlacements(fen: string): Map<string, string> {
  const pos = Position.fromFen(fen);
  const result = new Map<string, string>();
  for (const move of pos.legalMoves()) {
    const uci = pos.moveToUci(move);
    pos.makeMove(move);
    result.set(placementOf(pos.fen()), uci);
    pos.unmakeMove();
  }
  return result;
}
function squares(fen: string): string[] {
  return [...placementOf(fen)].flatMap((ch) => ch === '/' ? [] : /[1-8]/.test(ch) ? Array(Number(ch)).fill('.') : [ch]);
}
const square = (n: number) => 'abcdefgh'[n % 8] + (8 - Math.floor(n / 8));
export function placementMismatches(expected: string, actual: string): string[] {
  const want = squares(expected), have = squares(actual);
  return want.flatMap((c, i) => c === have[i] ? [] : [square(i)]);
}
export function setupGuidance(expected: string, actual: string): { message: string; squares: string[] } {
  const want = squares(expected), have = squares(actual);
  const different = want.map((_, i) => i).filter((i) => want[i] !== have[i]);
  if (!different.length) return { message: 'Physical board matches the game', squares: [] };
  const name = (ch: string) => `${ch === ch.toUpperCase() ? 'white' : 'black'} ${({ p: 'pawn', n: 'knight', b: 'bishop', r: 'rook', q: 'queen', k: 'king' } as Record<string, string>)[ch.toLowerCase()]}`;
  for (const piece of 'KQRBNPkqrbnp') {
    const extras = different.filter((i) => have[i] === piece);
    const missing = different.filter((i) => want[i] === piece);
    if (extras.length && missing.length) {
      const pairs = extras.flatMap((a) => missing.map((b) => ({ a, b, d: Math.max(Math.abs(a % 8 - b % 8), Math.abs(Math.floor(a / 8) - Math.floor(b / 8))) })));
      pairs.sort((a, b) => a.d - b.d || a.a - b.a || a.b - b.b);
      const { a, b } = pairs[0];
      return { message: `Move ${name(piece)} from ${square(a)} to ${square(b)}`, squares: [square(a), square(b)] };
    }
  }
  const n = different[0], field = square(n);
  return { message: want[n] === '.' ? `Remove ${name(have[n])} from ${field}` : have[n] === '.' ? `Place ${name(want[n])} on ${field}` : `Replace ${name(have[n])} on ${field} with ${name(want[n])}`, squares: [field] };
}

/** One game owns input at a time; a changed FEN must match physically before new moves. */
export class BoardSession {
  owner = '';
  fen = '';
  revision = '';
  canMove = false;
  takebackFen = '';
  synchronized = false;
  private legal = new Map<string, string>();
  private takebacks = new Map<string, number>();
  arm(owner: string, fen: string, revision: string, canMove: boolean, takebackFen = '', takebackFens: string[] = []): void {
    if (this.owner && this.owner !== owner) throw new Error('The board is in use by another game');
    Position.fromFen(fen);
    if (takebackFen) Position.fromFen(takebackFen);
    if (!Array.isArray(takebackFens) || takebackFens.length > 2000) throw new Error('Invalid takeback history');
    const takebacks = new Map<string, number>();
    takebackFens.forEach((f, i) => { Position.fromFen(f); const p = placementOf(f); if (!takebacks.has(p)) takebacks.set(p, i + 1); });
    if (this.fen !== fen || this.owner !== owner) this.synchronized = false;
    this.owner = owner; this.fen = fen; this.revision = revision; this.canMove = canMove; this.takebackFen = takebackFen;
    this.legal = canMove ? legalPlacements(fen) : new Map();
    this.takebacks = takebacks;
  }
  release(owner: string): void {
    if (this.owner !== owner) return;
    this.owner = ''; this.fen = ''; this.revision = ''; this.canMove = false;
    this.synchronized = false; this.takebackFen = ''; this.legal.clear();
    this.takebacks.clear();
  }
  knownPlacements(): Set<string> { return new Set([placementOf(this.fen), ...this.legal.keys(), ...this.takebacks.keys(), placementOf(this.takebackFen)]); }
  position(placement: string): { kind: 'move'; uci: string } | { kind: 'takeback'; steps?: number } | null {
    if (!this.owner) return null;
    if (placement === placementOf(this.fen)) { this.synchronized = true; return null; }
    if (!this.synchronized) return null;
    const move = this.canMove ? this.legal.get(placement) : undefined;
    if (move) { this.synchronized = false; return { kind: 'move', uci: move }; }
    const steps = this.takebacks.get(placement);
    if (steps) { this.synchronized = false; return { kind: 'takeback', steps }; }
    if (this.takebackFen && placement === placementOf(this.takebackFen)) { this.synchronized = false; return { kind: 'takeback' }; }
    return null;
  }
}

export function detectOrientation(normal: string, rotated: string, reference = START_FEN, known = new Set<string>()): boolean | null {
  const initial = placementOf(START_FEN), ref = placementOf(reference);
  if (normal === initial) return false;
  if (rotated === initial) return true;
  const choices = new Set([ref, ...known]);
  if (choices.has(normal) !== choices.has(rotated)) return choices.has(rotated);
  const expected = squares(ref);
  const score = (s: string) => squares(s).reduce((n, c, i) => n + Number(c === expected[i]), 0);
  const difference = score(rotated) - score(normal);
  return Math.abs(difference) >= 4 ? difference > 0 : null;
}
