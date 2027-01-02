import { Position } from '../../core/chess.ts';
import type { CheckedComparison, PlanReplies } from '../../core/assistant/types.ts';
import { notation } from './moveLabel.ts';

type Line = CheckedComparison['lines'][number];
type Branch = PlanReplies['branches'][number];

/** Rebuild the continuation on the branch's own board. Keep the original
 * Stockfish line intact so that the two paths can be compared at equal depth. */
export function planVariation(line: Line, branch: Branch, uci: string) {
  const first = line.steps[0];
  const reply = branch.moves.find(move => move.uci === uci);
  if (!reply || branch.san !== line.san || branch.fen !== first?.fen || reply.score.pv[0] !== reply.san) return;
  const pos = Position.fromFen(first.fen);
  const steps = [first];
  for (const san of reply.score.pv) {
    const move = pos.parseSan(san);
    if (!move || pos.san(move) !== san || (steps.length === 1 && pos.moveToUci(move) !== uci)) return;
    const label = pos.fullmove + (pos.turn === 0 ? '.' : '…') + notation(san);
    pos.makeMove(move);
    steps.push({ label, move, fen: pos.fen() });
  }
  return { steps, reply };
}
