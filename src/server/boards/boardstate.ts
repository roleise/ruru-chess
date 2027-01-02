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
  // An accepted physical move can precede the next arm request. Remember its
  // full FEN only within this owner's game, never across a reconnect.
  private confirmedFen = '';
  private pendingBotBase = '';
  private delivered = false;
  private legal = new Map<string, string>();
  private takebacks = new Map<string, number>();
  arm(owner: string, fen: string, revision: string, canMove: boolean, takebackFen = '', takebackFens: string[] = [], botBase = ''): void {
    if (this.owner && this.owner !== owner) throw new Error('The board is in use by another game');
    Position.fromFen(fen);
    if (takebackFen) Position.fromFen(takebackFen);
    if (!Array.isArray(takebackFens) || takebackFens.length > 2000) throw new Error('Invalid takeback history');
    const takebacks = new Map<string, number>();
    takebackFens.forEach((f, i) => {
      Position.fromFen(f);
      // The board may still report the position before the bot's last move.
      // Keep the original ply distances for genuine multi-move takebacks.
      if (f === botBase) return;
      const p = placementOf(f);
      if (!takebacks.has(p)) takebacks.set(p, i + 1);
    });
    if (this.fen !== fen || this.owner !== owner) {
      // Some transports report the next complete placement without a separate
      // sample for the already validated bot move. Only bridge that one gap.
      this.pendingBotBase = owner === this.owner && botBase && botBase === this.confirmedFen ? botBase : '';
      this.synchronized = false;
      this.confirmedFen = '';
      this.delivered = false;
    } else if (botBase !== this.pendingBotBase) this.pendingBotBase = '';
    this.owner = owner; this.fen = fen; this.revision = revision; this.canMove = canMove; this.takebackFen = takebackFen;
    this.legal = canMove ? legalPlacements(fen) : new Map();
    this.takebacks = takebacks;
  }
  release(owner: string): void {
    if (this.owner !== owner) return;
    this.owner = ''; this.fen = ''; this.revision = ''; this.canMove = false;
    this.invalidate(); this.takebackFen = ''; this.legal.clear();
    this.takebacks.clear();
  }
  invalidate(): void {
    this.delivered = false;
    this.synchronized = false;
    this.confirmedFen = '';
    this.pendingBotBase = '';
  }
  knownPlacements(): Set<string> { return new Set([placementOf(this.fen), ...this.legal.keys(), ...this.takebacks.keys(), placementOf(this.takebackFen)]); }
  position(placement: string, commit = true): { kind: 'move'; uci: string } | { kind: 'takeback'; steps?: number } | null {
    // A delayed sample of the old position must not re-arm an input that
    // has already been sent to the game, even during a heartbeat.
    if (!this.owner || this.delivered) return null;
    if (placement === placementOf(this.fen)) {
      this.synchronized = true;
      this.confirmedFen = this.fen;
      this.pendingBotBase = '';
      return null;
    }
    if (!this.synchronized && !this.pendingBotBase) return null;
    const move = this.canMove ? this.legal.get(placement) : undefined;
    if (move) {
      if (!commit) return { kind: 'move', uci: move };
      const position = Position.fromFen(this.fen);
      position.makeMove(position.parseUci(move));
      this.confirmedFen = position.fen();
      this.pendingBotBase = '';
      this.synchronized = false;
      this.delivered = true;
      return { kind: 'move', uci: move };
    }
    if (!this.synchronized) return null;
    const steps = this.takebacks.get(placement);
    if (!steps && (!this.takebackFen || placement !== placementOf(this.takebackFen))) return null;
    if (commit) {
      this.invalidate();
      this.delivered = true;
    }
    return steps ? { kind: 'takeback', steps } : { kind: 'takeback' };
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
