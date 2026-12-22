import { Position, F_CAPTURE, moveTo } from '../../core/chess.ts';
import { diagramFen, normalizeBookText, tokenize } from '../../core/bookparse.ts';
import { validPlacement } from './diagrams.ts';
import type { SquareCandidates } from './netorient.ts';

export interface DiagramCorrection {
  placement: string;
  legalMoves: number;
  originalLegalMoves: number;
  score: number;
  tested: number;
  changes: Array<{ square: string; from: string; to: string }>;
}

/** Preserve printed check/mate marks; alternatives are separate lines, never replies. */
export function solutionMainLine(text: string): string[] {
  const out: string[] = [];
  let depth = 0;
  for (const t of tokenize([{ text: normalizeBookText(text), main: true }])) {
    if (t.k === 'open') depth++;
    else if (t.k === 'close') depth = Math.max(0, depth - 1);
    else if (t.k === 'move' && !depth) {
      const mark = /([+#]+)[!?]*$/.exec(t.raw)?.[1] ?? '';
      out.push(t.san + mark);
    }
  }
  return out;
}

export function solutionTurn(text: string): 'w' | 'b' | null {
  const first = tokenize([{ text: normalizeBookText(text), main: true }]).find((t) => t.k === 'move');
  return first?.k === 'move' && first.num !== null ? first.black ? 'b' : 'w' : null;
}

/** Count a strictly valid SAN prefix without any parser repairs or guessed replies. */
export function strictSolutionPrefix(fen: string, moves: string[]): number {
  let pos: Position;
  try { pos = Position.fromFen(fen); } catch { return 0; }
  const previous = pos.clone();
  previous.turn = pos.turn === 0 ? 1 : 0;
  if (previous.inCheck()) return 0;
  let count = 0;
  for (const printed of moves) {
    const san = printed.trim().replace(/^[SLTD]/, (p) => ({ S: 'N', L: 'B', T: 'R', D: 'Q' })[p]!).replace(/0/g, 'O').replace(/[!?]+$/, '');
    const body = san.replace(/[+#]+$/, '').replace(/([a-h][18])([QRBN])$/, '$1=$2');
    const move = pos.parseSan(san);
    if (!move || !pos.legalMoves().includes(move)) break;
    // Canonical SAN enforces capture notation and necessary source disambiguation.
    if (pos.san(move).replace(/[+#]+$/, '') !== body) break;
    if (body.includes('x')) {
      const target = pos.board[moveTo(move)];
      if (!(move & F_CAPTURE) || !target || target >> 3 === pos.turn) break;
    }
    pos.makeMove(move);
    if (san.endsWith('#') ? !pos.isCheckmate() : /\+$/.test(san) && !pos.inCheck()) break;
    count++;
  }
  return count;
}

const expand = (p: string) => [...p.replace(/\//g, '')].flatMap((c) => /[1-8]/.test(c) ? Array<string>(Number(c)).fill('.') : [c]);
const pack = (cells: string[]) => Array.from({ length: 8 }, (_, r) => cells.slice(r * 8, r * 8 + 8).join('').replace(/\.+/g, (s) => String(s.length))).join('/');

/** At most 3^5 combinations (243). Keep the original decoder position as a baseline. */
export function validateDiagramMoves(placement: string, candidates: SquareCandidates, moves: string[], turn: 'w' | 'b' | null): DiagramCorrection | null {
  if (!moves.length || candidates.length !== 8 || candidates.some((row) => row.length !== 8)) return null;
  const probs = candidates.flat();
  if (probs.some((cs) => cs.length !== 3 || new Set(cs.map((c) => c.piece)).size !== 3 || cs.some((c) => !/^[.PNBRQKpnbrqk]$/.test(c.piece) || !Number.isFinite(c.probability) || c.probability < 0 || c.probability > 1))) return null;
  const original = expand(placement);
  if (original.length !== 64 || original.some((p) => !/^[.PNBRQKpnbrqk]$/.test(p))) return null;
  const uncertain = probs.map((cs, i) => ({ i, confidence: cs[0].probability })).filter((s) => s.confidence < 0.90).sort((a, b) => a.confidence - b.confidence || a.i - b.i).slice(0, 5);
  if (!uncertain.length) return null;
  const likelihood = (cells: string[]) => cells.reduce((sum, p, i) => sum + Math.log(Math.max(1e-12, probs[i].find((c) => c.piece === p)?.probability ?? 1e-12)), 0) / 64;
  const sides: Array<'w' | 'b'> = turn ? [turn] : ['w', 'b'];
  const fits = (p: string) => Math.max(...sides.map((side) => strictSolutionPrefix(diagramFen(p, side), moves)));
  const originalLegalMoves = validPlacement(placement) ? fits(placement) : 0;
  let best = { placement, legalMoves: originalLegalMoves, score: 4 * originalLegalMoves + likelihood(original), cells: original };
  let beam = [original];
  for (const { i } of uncertain) {
    beam = beam.flatMap((cells) => probs[i].map((c) => { const next = cells.slice(); next[i] = c.piece; return next; }));
    beam.sort((a, b) => likelihood(b) - likelihood(a));
  }
  let tested = 1;
  const fitsByPlacement = new Map<string, number>([[placement, originalLegalMoves]]);
  for (const cells of beam) {
    const p = pack(cells);
    if (p === placement || !validPlacement(p)) continue;
    const legalMoves = fits(p), score = 4 * legalMoves + likelihood(cells);
    tested++;
    fitsByPlacement.set(p, legalMoves);
    if (legalMoves > 0 && score > best.score + 1e-9) best = { placement: p, legalMoves, score, cells };
  }
  // Never trade one already legal reading for a more likely image class.
  // Every changed field must be constrained by a uniquely best printed line.
  if (best.placement === placement || best.legalMoves <= originalLegalMoves) return null;
  if ([...fitsByPlacement.values()].filter((n) => n === best.legalMoves).length !== 1) return null;
  return { placement: best.placement, legalMoves: best.legalMoves, originalLegalMoves, score: best.score, tested,
    changes: best.cells.flatMap((p, i) => p === original[i] ? [] : [{ square: 'abcdefgh'[i % 8] + (8 - (i >> 3)), from: original[i], to: p }]) };
}
