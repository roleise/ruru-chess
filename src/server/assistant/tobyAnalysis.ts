import { Game, type GameNode } from '../../core/game.ts';
import type { TobyAnalysis, TobyMoment, TobyProfile } from '../../core/toby.ts';
import type { PlanReplies } from '../../core/assistant/types.ts';
import type { AnalysisManager } from '../analysis.ts';
import { predictToby } from '../toby.ts';
import type { Report } from './verifiedGame.ts';

type Score = TobyMoment['moves'][number]['score'];
type Search = (game: Game, start: Game['root'], moves: number[], progress: undefined, requireAlternative: boolean, signal?: AbortSignal) => Promise<Score[]>;
const engineUrl = new URL('../../../private-mcp/mcp/verified/stockfish.mjs', import.meta.url).href;

/** Recheck the exact pre-move position and the complete Stockfish line after
 * loading either a saved analysis or an interrupted queue checkpoint. */
export function verifyToby(game: Game, report: Report, details: TobyAnalysis, partial = false) {
  const { profile, moments, unavailable } = details;
  const valid = [profile.whiteRating, profile.blackRating].every(n => Number.isInteger(n) && n >= 0 && n <= 3600);
  const plies = [...moments.map(m => m.ply), ...unavailable];
  if (!valid || !profile.source || !profile.timeControl || new Set(plies).size !== plies.length ||
      plies.some(ply => !report.points.some(p => p.ply === ply)) ||
      (!partial && plies.length !== report.points.length)) throw Error('Invalid Toby analysis.');
  const nodes = game.mainline();
  for (const moment of moments) {
    const start = nodes[moment.ply - 1]?.parent;
    if (!start || start.fen !== moment.fen || !moment.moves.length || moment.moves.length > 3)
      throw Error('Toby position mismatch.');
    const seen = new Set<string>();
    let previous = 1;
    for (const { uci, san, probability, score } of moment.moves) {
      const pos = start.position();
      const move = pos.parseUci(uci);
      if (!move || pos.san(move) !== san || seen.has(uci) || !Number.isFinite(probability) ||
          probability < 0 || probability > previous || !['cp', 'mate'].includes(score.type) ||
          !Number.isSafeInteger(score.value) || !Number.isSafeInteger(score.depth) || score.depth < 1 ||
          !Array.isArray(score.pv) || score.pv[0] !== san || score.pv.length > 20)
        throw Error('Invalid Toby candidate or Stockfish evaluation.');
      for (const step of score.pv) {
        const next = pos.parseSan(step);
        if (!next || pos.san(next) !== step) throw Error('Invalid Stockfish line.');
        pos.makeMove(next);
      }
      seen.add(uci);
      previous = probability;
    }
  }
}

async function scoreTobyMoves(game: Game, start: GameNode, analysis: AnalysisManager, profile: TobyProfile, signal: AbortSignal) {
  const { compareMoves }: { compareMoves: Search } = await import(engineUrl);
  const pos = start.position();
  signal.throwIfAborted();
  const prediction = await predictToby(analysis, start.fen, profile);
  signal.throwIfAborted();
  if (prediction.fen !== start.fen) throw Error('Toby position mismatch.');
  const top = Object.entries(prediction.moves).sort((a, b) => b[1] - a[1]).slice(0, 3);
  const candidates = top.map(([uci]) => pos.parseUci(uci));
  const scores = await compareMoves(game, start, candidates, undefined, false, signal);
  signal.throwIfAborted();
  return top.map(([uci, probability], i) => {
    const { type, value, pv, depth } = scores[i];
    const san = pos.san(candidates[i]);
    if (pv[0] !== san) throw Error('Invalid Toby candidate or Stockfish evaluation.');
    return { uci, probability, san, score: { type, value, pv, depth } };
  });
}

export async function planReplies(game: Game, start: GameNode, candidates: string[], analysis: AnalysisManager,
    profile: TobyProfile, signal: AbortSignal): Promise<PlanReplies> {
  const pos = start.position();
  const legal = pos.legalMoves();
  const moves = candidates.map(san => {
    const move = legal.find(m => pos.san(m) === san);
    if (!move) throw Error('Invalid candidate for this position.');
    return move;
  });
  if (moves.length !== 2 || moves[0] === moves[1])
    throw Error('Choose two different moves.');
  // Keep the game history for repetition checks and isolate both branches from the saved game.
  const line = new Game(game.startFen);
  let parent = line.root;
  for (const node of game.pathTo(start)) parent = line.addMove(parent, node.move);
  if (parent.fen !== start.fen) throw Error('The position has changed.');
  const branches: PlanReplies['branches'] = [];
  for (const move of moves) {
    signal.throwIfAborted();
    const after = line.addMove(parent, move);
    const branch: PlanReplies['branches'][number] = { san: after.san, fen: after.fen, moves: [] };
    if (after.position().status() !== 'ongoing') branch.terminal = true;
    else {
      try {
        branch.moves = await scoreTobyMoves(line, after, analysis, profile, signal);
      } catch {
        signal.throwIfAborted();
      }
    }
    branches.push(branch);
  }
  return { initial: start.fen, profile, branches };
}

export async function analyzeToby(game: Game, report: Report, analysis: AnalysisManager, profile: TobyProfile,
    progress: (stage: string, done: number, total: number) => void, signal: AbortSignal, saved?: TobyAnalysis) {
  const details: TobyAnalysis = saved ?? { profile, moments: [], unavailable: [] };
  verifyToby(game, report, details, true);
  const nodes = game.mainline();
  const total = report.points.length;
  const done = () => details.moments.length + details.unavailable.length;
  progress('Toby', done(), total);
  for (const point of report.points) {
    signal.throwIfAborted();
    if (details.moments.some(m => m.ply === point.ply) || details.unavailable.includes(point.ply)) continue;
    const start = nodes[point.ply - 1].parent!;
    try {
      const moves = await scoreTobyMoves(game, start, analysis, details.profile, signal);
      const moment = { ply: point.ply, fen: start.fen, moves };
      verifyToby(game, report, { profile: details.profile, moments: [moment], unavailable: [] }, true);
      details.moments.push(moment);
    } catch (error) {
      signal.throwIfAborted();
      // The independent Stockfish report is still useful if Toby is unavailable.
      details.unavailable.push(point.ply);
    }
    progress('Toby', done(), total);
  }
  verifyToby(game, report, details);
  return details;
}
