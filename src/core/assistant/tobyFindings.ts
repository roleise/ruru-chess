import { Position } from '../chess.ts';
import type { TobyPrediction } from '../toby.ts';
import type { TrainingEntry } from './types.ts';

/** Match by the position before the played move. A localized label is never
 * used to resolve a move. One position can have several findings. */
export function findingProbabilities(entry: TrainingEntry, prediction: TobyPrediction) {
  if (prediction.fen !== entry.fen) return;
  const pos = Position.fromFen(entry.fen);
  const played = pos.parseSan(entry.original);
  if (!played || !pos.legalMoves().includes(played)) return;
  const after = pos.clone();
  after.makeMove(played);
  if (after.fen() !== entry.proof.played.fen) return;
  const result = {
    played: prediction.moves[pos.moveToUci(played)],
    alternative: undefined as { san: string; probability: number | undefined } | undefined,
  };
  const first = entry.proof.alternative[0];
  if (first) {
    const alternative = pos.legalMoves().find(move => {
      const next = pos.clone();
      next.makeMove(move);
      return next.fen() === first.fen;
    });
    if (alternative && alternative !== played) {
      result.alternative = { san: pos.san(alternative), probability: prediction.moves[pos.moveToUci(alternative)] };
    }
  }
  return result;
}

export function rankedFindings(entries: TrainingEntry[], results: ReadonlyMap<string, TobyPrediction | null>) {
  const seen = new Set<string>();
  const ranked: Array<{ entry: TrainingEntry; probability: number }> = [];
  for (const entry of entries) {
    const prediction = results.get(entry.fen);
    if (!prediction) continue;
    const probability = findingProbabilities(entry, prediction)?.played;
    if (probability === undefined) continue;
    const key = entry.gameId + '/' + entry.ply;
    if (seen.has(key)) continue;
    seen.add(key);
    ranked.push({ entry, probability });
  }
  return ranked.sort((a, b) => b.probability - a.probability || b.entry.loss - a.entry.loss);
}
