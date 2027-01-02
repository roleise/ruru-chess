/**
 * The move a bot plays, the same way everywhere: in a game against a person, in a tournament and in
 * `scripts/calibrate-bots.ts`, which measures the ratings.
 */
import { Position } from '../chess.ts';
import { allowsRepetition, cpOfResult, isLimited, keepAlive, limitNodes, lineScore, pickBotMove, pickHuman, sampleHuman, type BotLine, type BotSpec, type HumanChoice, type Rng } from './bots.ts';
import { bookMoves } from './openings.ts';

/** A question to the server (in the calibration, to the engines directly). */
export type Ask = <T>(url: string, body: Record<string, unknown>) => Promise<T>;

export interface BotMoveInput {
  fen: string;
  /** first position of the game and the moves (UCI) since */
  startFen: string;
  moves: string[];
  /** every position of the game so far (FEN), to avoid repetition */
  fens: string[];
  /** engine for the bots that need one ('' = the default) and Leela's own */
  engineId?: string;
  /** the "Human play" pack is installed */
  human?: boolean;
  /** thinking time (ms): all of it at full strength, at most this much otherwise (a clock that runs out) */
  movetime?: number;
  /** "Play the position": press the opponent and keep the game alive (`/api/engine/pressure`) */
  pressure?: boolean;
}

export interface BotMove {
  uci: string | null;
  /** evaluation from the bot's side (centipawns), if it has one */
  score: number | null;
  /** evaluations of the lines it saw, best first */
  scores?: number[];
  source: 'book' | 'human' | 'engine' | 'blunder';
}

export async function botMove(bot: BotSpec, c: BotMoveInput, ask: Ask, rng: Rng = Math.random): Promise<BotMove> {
  const pos = Position.fromFen(c.fen);
  const white = pos.turn === 0;
  // the engines see the game so far, and therefore repetitions
  const history = c.moves.length ? { startFen: c.startFen, moves: c.moves } : {};

  // Maia-1: one node, and a "human" pick among the probabilities of its network
  if (bot.kind === 'maia') {
    const r = await ask<{ moves: HumanChoice[]; bestmove?: string }>('/api/engine/human', { elo: bot.maiaElo, fen: c.fen, ...history });
    return { uci: sampleHuman(r.moves, rng) ?? r.bestmove ?? null, score: null, source: 'human' };
  }

  const book = bot.openings ? bookMoves(bot.openings, c.fen) : [];
  if (book.length) return { uci: book[Math.floor(rng() * book.length)], score: null, source: 'book' };

  const limited = isLimited(bot);
  // the positions are Stockfish's; an engine of the user's own weakens itself in its own way and gets time
  const nodes = bot.movetime ? 0 : limitNodes(bot.strength) || bot.nodes;
  const engine = async (fen: string, more: Record<string, unknown>): Promise<{ bestmove?: string; lines: BotLine[] }> => {
    const r = await ask<{ bestmove?: string; line: BotLine | null; lines?: BotLine[] }>('/api/engine/move', {
      engineId: c.engineId || undefined,
      fen,
      // four lines: what the engine itself weakens its move with, and alternatives when the first one repeats a position
      multipv: limited || c.fens.length > 1 ? 4 : 1,
      ...(nodes ? { nodes } : {}),
      ...(c.movetime || !nodes ? { movetime: c.movetime ?? bot.movetime ?? 1000 } : {}),
      ...(bot.strength.elo ? { elo: bot.strength.elo } : bot.strength.skill !== undefined ? { skill: bot.strength.skill } : {}),
      // Leela plays with game options (contempt), not analysis options
      ...(bot.kind === 'leela' ? { play: true } : {}),
      ...more,
    });
    return { bestmove: r.bestmove, lines: r.lines ?? (r.line ? [r.line] : []) };
  };

  let slips = bot.blunder;
  if (bot.human && c.human) {
    try {
      const r = await ask<{ moves: HumanChoice[]; winProb: number }>('/api/maia2/moves', { fen: c.fen, elo: bot.human.elo });
      const repeats = allowsRepetition(c.fen, c.fens);
      const { guard } = bot.human;
      const lines = guard && r.moves.length ? (await engine(c.fen, history)).lines : [];
      // winning is winning: mate or ten pawns ahead are the same
      const value = (l: BotLine) => Math.max(-1000, Math.min(1000, lineScore(l, white)));
      const loses = async (uci: string) => {
        if (!guard || !lines.length) return false;
        const known = lines.find((l) => l.uci[0] === uci);
        if (known) return value(lines[0]) - value(known) > guard;
        const after = Position.fromFen(c.fen);
        after.makeMove(after.parseUci(uci));
        if (!after.hasLegalMove()) return !after.inCheck() && value(lines[0]) > guard;
        const reply = (await engine(after.fen(), {})).lines[0];
        return reply !== undefined && value(lines[0]) - value(reply) > guard;
      };
      for (let pool = r.moves; pool.length; ) {
        const uci = pickHuman(pool, bot, c.fen, rng)!;
        // the side that is better does not go round in circles
        if (!(r.winProb > 0.5 && repeats(uci)) && !(await loses(uci))) return { uci, score: cpOfResult(r.winProb), source: 'human' };
        pool = pool.filter((m) => m.uci !== uci);
      }
      // the first moves of a game, which the network does not know: the engine, but no accidents
      slips = 0;
    } catch {
      // the network did not answer: the engine plays
    }
  }
  if (slips > 0 && rng() < slips) {
    const legal = pos.legalMoves();
    if (legal.length) return { uci: pos.moveToUci(legal[Math.floor(rng() * legal.length)]), score: null, source: 'blunder' };
  }

  // at full strength it presses the opponent instead of playing the first of many equal moves
  if (c.pressure && !limited && bot.kind !== 'leela') {
    const r = await ask<{ bestmove: string | null; score: number | null; ranked: Array<{ score: number }> }>('/api/engine/pressure', {
      engineId: c.engineId || undefined,
      fen: c.fen,
      movetime: Math.max(c.movetime ?? 0, 2000),
      ...history,
    });
    return { uci: r.bestmove, score: r.score, scores: r.ranked.map((x) => x.score).sort((a, b) => b - a), source: 'engine' };
  }
  const r = await engine(c.fen, history);
  const lines = c.pressure ? keepAlive(c.fen, r.lines, white) : r.lines;
  const uci = pickBotMove({ bestmove: r.bestmove, lines }, bot, c.fen, c.fens, rng);
  const line = lines.find((l) => l.uci[0] === uci) ?? lines[0];
  return { uci, score: line ? lineScore(line, white) : null, scores: lines.map((l) => lineScore(l, white)).sort((a, b) => b - a), source: 'engine' };
}
