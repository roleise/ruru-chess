/**
 * How a bot chooses its move: from its own openings, from the moves people of a rating play (Maia-2), or from an engine of
 * limited strength, always bent a little towards what the character likes. Also draws, results and thinking time.
 * The characters are in `owls.ts`; `botMove.ts` puts the pieces together.
 */
import { KING, KNIGHT, PAWN, Position, QUEEN, pieceType } from '../chess.ts';
import { deadLine } from '../pressure.ts';
import type { Repertoire } from './openings.ts';

/**
 * What a character likes. Each number pulls it towards such moves: +1 makes a move it already considers about three times
 * as likely, and for an engine counts as `TASTE_CP` centipawns. Negative: avoids them.
 */
export interface Taste {
  check?: number;
  capture?: number;
  /** captures that swap pieces of the same value, queens above all */
  trade?: number;
  /** a piece that lands next to the enemy king */
  attack?: number;
  /** pawns that run: any pawn move into the enemy half, and the wing pawns */
  storm?: number;
  pawn?: number;
  knight?: number;
  queen?: number;
  castle?: number;
  /** a piece that lands opposite the same enemy piece: 1.e4 e5, 2.Nf3 Nf6 */
  mirror?: number;
}

export interface BotSpec {
  id: string;
  /** UCI engine (Stockfish, etc.), Leela (Lc0 with a network that plays for a win), or Maia (Lc0, one node per move) */
  kind?: 'engine' | 'leela' | 'maia';
  /** for Maia: the Elo of the weights */
  maiaElo?: number;
  /** name [Greek, English] */
  name: [string, string];
  /** its character in a few words */
  blurb: [string, string];
  /** measured strength (`scripts/calibrate-bots.ts`) */
  elo: number;
  taste?: Taste;
  openings?: Repertoire;
  /**
   * With the "Human play" pack: the rating whose moves it plays, and how freely it picks among them
   * (1 = as often as those people, above 1 = more slips, below 1 = more often the usual move).
   * The network ends at about 1600: a stronger owl has the engine take a quick look (`strength`), and thinks again
   * when a move loses more than `guard` centipawns.
   */
  human?: { elo: number; temperature: number; guard?: number };
  /** engine strength: UCI_Elo (from 1320 in Stockfish) or Skill Level 0-20; empty = full strength */
  strength: { elo?: number; skill?: number };
  /** how much worse (in centipawns) than the engine's choice a move of its taste may be */
  window: number;
  /** probability of an entirely random move: the only way below the engine's lowest level (1% costs 20 to 29 points) */
  blunder: number;
  /** thinking time per move (ms), for full strength and for engines other than Stockfish */
  movetime?: number;
  /** positions per move, when `strength` does not set them (Leela) */
  nodes?: number;
  /** its pace; without one it depends on the rating */
  pace?: ThinkStyle;
  /** what it says at the start and at the end [Greek, English] */
  says: { hi: [string, string]; won: [string, string]; lost: [string, string] };
}

/**
 * Positions Stockfish looks at for a limited strength. It picks the weakened move at a depth set by the level
 * (`Skill` in its search.cpp) and only has to get there: with this many it does in nearly every position (measured:
 * 95%), so a bot is as strong on an old laptop as on a new one. Full strength: 0 (it uses its time).
 */
export function limitNodes({ elo, skill }: BotSpec['strength']): number {
  let level = skill ?? 20;
  if (elo !== undefined) {
    const e = (elo - 1320) / (3190 - 1320);
    level = Math.min(19, Math.max(0, ((37.2473 * e - 40.8525) * e + 22.2943) * e - 0.311438));
  }
  return level >= 20 ? 0 : Math.min(5_000_000, Math.round(1500 * 1.6 ** (1 + Math.floor(level))));
}

/** Does the engine weaken this bot? */
export const isLimited = (b: Pick<BotSpec, 'strength'>): boolean => limitNodes(b.strength) > 0;

/** Random number generator 0..1 (deterministic in tests). */
export type Rng = () => number;

export interface BotLine {
  /** evaluation from White's perspective */
  cp: number | null;
  mate: number | null;
  uci: string[];
  san: string[];
}

/** Line evaluation from the side to move's perspective, in centipawns (checkmate: ±10000). */
export function lineScore(l: { cp: number | null; mate: number | null }, whiteToMove: boolean): number {
  const sign = whiteToMove ? 1 : -1;
  if (l.mate !== null && l.mate !== undefined && l.mate !== 0) return sign * (l.mate > 0 ? 10000 - l.mate : -10000 - l.mate);
  return sign * (l.cp ?? 0);
}

/** Centipawns that one unit of taste is worth when the choice is among the lines of an engine. */
const TASTE_CP = 30;
const VALUE = [0, 1, 3, 3, 5, 9, 0];

/** How much a character likes a move (0 = nothing special). */
export function liking(taste: Taste, pos: Position, uci: string, san: string): number {
  const m = pos.parseUci(uci);
  if (!m) return 0;
  const from = m & 0x7f;
  const to = (m >> 7) & 0x7f;
  const piece = pieceType(pos.board[from]);
  const taken = san.includes('x') ? pieceType(pos.board[to]) || PAWN : 0;
  const rank = pos.turn === 0 ? to >> 4 : 7 - (to >> 4);
  const file = to & 7;
  const king = pos.board.findIndex((p, sq) => !(sq & 0x88) && p !== 0 && pieceType(p) === KING && p >> 3 !== pos.turn);
  const near = Math.max(Math.abs((king >> 4) - (to >> 4)), Math.abs((king & 7) - file)) <= 2;
  let v = 0;
  if (/[+#]/.test(san)) v += taste.check ?? 0;
  if (taken) v += taste.capture ?? 0;
  if (taken && VALUE[taken] === VALUE[piece] && piece !== PAWN) v += (taste.trade ?? 0) * (piece === QUEEN ? 2 : 1);
  if (near && piece !== PAWN && piece !== KING) v += taste.attack ?? 0;
  if (piece === PAWN) v += (taste.pawn ?? 0) + (rank >= 4 || file < 2 || file > 5 ? (taste.storm ?? 0) : 0);
  if (piece === KNIGHT) v += taste.knight ?? 0;
  if (piece === QUEEN) v += taste.queen ?? 0;
  if (san.startsWith('O-O')) v += taste.castle ?? 0;
  const opposite = pos.board[to ^ 0x70];
  if (opposite && pieceType(opposite) === piece && opposite >> 3 !== pos.turn) v += taste.mirror ?? 0;
  return v;
}

/**
 * Taste of a bot with limited strength: it may swap the engine's own move for a line it likes more, but only for one that is
 * no better (up to `window` centipawns worse), so its strength stays where it was set.
 */
export function styledMove(own: string, lines: BotLine[], spec: Pick<BotSpec, 'taste' | 'window'>, pos: Position, rng: Rng = Math.random): string {
  if (!spec.taste) return own;
  const whiteToMove = pos.turn === 0;
  const mine = lines.find((l) => l.uci[0] === own);
  const score = mine ? lineScore(mine, whiteToMove) : null;
  // not among the lines, or a mate (for or against): nothing to compare
  if (score === null || Math.abs(score) >= 9000) return own;
  let pick = own;
  let top = -Infinity;
  for (const l of lines) {
    const s = lineScore(l, whiteToMove);
    if (!l.uci.length || s > score || score - s > spec.window) continue;
    const v = s + TASTE_CP * liking(spec.taste, pos, l.uci[0], l.san[0] ?? '') + rng() * 8;
    if (v > top) {
      top = v;
      pick = l.uci[0];
    }
  }
  return pick;
}

/**
 * Avoid pointless simplification: while the bot is not worse, drop lines that immediately lead to a dead
 * draw (e.g. rook for knight at 0.00), provided another line remains within 0.6 pawns. Otherwise keep lines as-is.
 */
export function keepAlive<T extends BotLine>(fen: string, lines: T[], whiteToMove: boolean): T[] {
  const cands = lines.filter((l) => l.uci.length > 0);
  if (cands.length < 2) return lines;
  const best = Math.max(...cands.map((l) => lineScore(l, whiteToMove)));
  if (best < -30 || best >= 9000) return lines;
  const dead = cands.map((l) => deadLine(fen, l.uci));
  if (!dead.some(Boolean)) return lines;
  const alive = cands.filter((l, i) => !dead[i]);
  return alive.some((l) => best - lineScore(l, whiteToMove) <= 60) ? alive : lines;
}

/** A candidate bot move: evaluation from its own perspective and how many times the resulting position has already occurred. */
export interface RepCandidate {
  uci: string;
  score: number;
  seen: number;
  /** its line immediately ends in a dead draw (avoided while another comparable move exists) */
  dead?: boolean;
}

/**
 * Repetition avoidance: when the bot is not worse (>= -0.2), among moves within `tol` centipawns of the
 * best it picks one leading to an unseen position, weighted toward stronger moves (so in equal
 * positions it tries other ideas instead of always repeating the first); if none exists, the one with fewest
 * repetitions. When worse or seeing mate: null (keeps its own choice).
 */
export function avoidRepetition(cands: RepCandidate[], tol: number, rng: Rng = Math.random): string | null {
  if (!cands.length) return null;
  const best = Math.max(...cands.map((c) => c.score));
  if (best < -20 || best >= 9000) return null;
  const near = cands.filter((c) => best - c.score <= tol);
  // avoid dead draw when another comparable move exists
  const pool = near.some((c) => !c.dead) ? near.filter((c) => !c.dead) : near;
  const fewest = Math.min(...pool.map((c) => c.seen));
  const list = pool.filter((c) => c.seen === fewest);
  const k = Math.max(4, tol / 2);
  return list[weighted(list.map((c) => Math.exp(-(best - c.score) / k)), rng)].uci;
}

/**
 * The move a bot plays from the engine's answer, against a person and in tournaments alike. With limited strength
 * (`UCI_Elo`, `Skill Level`) it is `bestmove`: that is the only thing the engine weakens. Its lines keep full strength,
 * so a bot that chooses the best among them plays far above its rating.
 * A bot that is not worse avoids repeating a position, or a dead draw, while another line is comparable. The engine at
 * full strength also varies among equal moves.
 */
export function pickBotMove(answer: { bestmove?: string | null; lines: BotLine[] }, bot: BotSpec, fen: string, fens: string[], rng: Rng = Math.random): string | null {
  const whiteToMove = fen.split(' ')[1] !== 'b';
  const lines = answer.lines.filter((l) => l.uci.length > 0);
  const limited = isLimited(bot);
  const best = answer.bestmove ?? lines[0]?.uci[0] ?? null;
  const own = best && limited ? styledMove(best, lines, bot, Position.fromFen(fen), rng) : best;
  if (!own || lines.length < 2 || fens.length < 2) return own;
  const seen = timesSeen(fen, fens);
  const cands = lines.map((l) => ({ uci: l.uci[0], score: lineScore(l, whiteToMove), seen: seen(l.uci[0]), dead: deadLine(fen, l.uci) })).filter((c) => c.seen >= 0);
  // tolerance: strong bots stick nearly to equal moves, weaker bots play slightly wider
  const other = avoidRepetition(cands, Math.max(12, Math.min(40, bot.window / 2)), rng);
  const keeps = limited && seen(own) <= 0 && !cands.some((c) => c.uci === own && c.dead);
  return other && !keeps ? other : own;
}

/** Index chosen with probability proportional to weight. */
export function weighted(weights: number[], rng: Rng = Math.random): number {
  const sum = weights.reduce((a, b) => a + Math.max(0, b), 0);
  if (!(sum > 0)) return 0;
  let r = rng() * sum;
  for (let i = 0; i < weights.length; i++) {
    r -= Math.max(0, weights[i]);
    if (r < 0) return i;
  }
  return weights.length - 1;
}

export interface HumanChoice {
  uci: string;
  san: string;
  /** how often people play it here (0 to 1) */
  p: number;
}

/**
 * Maia move from network probabilities: like a human, usually the most likely move, but not always.
 * Probabilities are sharpened (temperature 0.5) and moves below 3% are ignored.
 */
export function sampleHuman(moves: Array<{ uci: string; p: number }>, rng: Rng = Math.random, temperature = 0.5): string | null {
  if (!moves.length) return null;
  const top = Math.max(...moves.map((m) => m.p));
  const pool = moves.filter((m) => m.p >= 0.03 || m.p === top);
  return pool[weighted(pool.map((m) => Math.pow(m.p, 1 / temperature)), rng)].uci;
}

/** The move of an owl among those that people of its rating play: as often as they do, but more often the ones it likes. */
export function pickHuman(moves: HumanChoice[], bot: Pick<BotSpec, 'taste' | 'human'>, fen: string, rng: Rng = Math.random): string | null {
  // a move that one person in two hundred plays is an accident, not a habit
  const pool = moves.filter((m, i) => m.p >= 0.005 || i === 0);
  if (!pool.length) return null;
  const pos = Position.fromFen(fen);
  const t = bot.human?.temperature ?? 1;
  return pool[weighted(pool.map((m) => Math.pow(m.p, 1 / t) * Math.exp(bot.taste ? liking(bot.taste, pos, m.uci, m.san) : 0)), rng)].uci;
}

/** Evaluation in centipawns that corresponds to an expected result of 0 to 1. */
export const cpOfResult = (p: number): number => Math.round(Math.log(Math.min(0.98, Math.max(0.02, p)) / (1 - Math.min(0.98, Math.max(0.02, p)))) / 0.00368);

/**
 * Does the bot accept a draw? In the first 20 moves only when it is clearly worse; then yes when not better
 * (evaluation from its perspective <= 0.3), and the full engine only when worse or the position is dead.
 */
export function acceptsDraw(botScore: number | null, plies: number, full = false): boolean {
  if (botScore === null) return false;
  if (plies < 40) return botScore <= -150;
  if (full) return botScore <= 0 || Math.abs(botScore) < 15;
  return botScore <= 30;
}

export type GameOutcome = 'win' | 'loss' | 'draw';

/** Game result for the user from PGN "1-0" / "0-1" / "1/2-1/2". */
export function outcomeFor(result: string, color: 'white' | 'black'): GameOutcome | null {
  if (result === '1/2-1/2') return 'draw';
  if (result === '1-0') return color === 'white' ? 'win' : 'loss';
  if (result === '0-1') return color === 'black' ? 'win' : 'loss';
  return null;
}

/** Was the position target achieved? "Win": win only. "Hold the draw": draw or win. */
export function practiceSuccess(target: 'win' | 'draw', outcome: GameOutcome): boolean {
  return target === 'win' ? outcome === 'win' : outcome !== 'loss';
}

/** User's results against a bot. */
export interface BotRecord {
  w: number;
  d: number;
  l: number;
}

/** Updated results summary after a game. */
export function addOutcome(r: BotRecord | undefined, o: GameOutcome): BotRecord {
  const x = { w: r?.w ?? 0, d: r?.d ?? 0, l: r?.l ?? 0 };
  if (o === 'win') x.w++;
  else if (o === 'draw') x.d++;
  else x.l++;
  return x;
}

/** Position key for threefold repetition: piece placement, turn, castling, en passant (without move counters). */
export function repetitionKey(fen: string): string {
  return fen.split(' ').slice(0, 4).join(' ');
}

function countPositions(fens: string[]): Map<string, number> {
  const n = new Map<string, number>();
  for (const f of fens) n.set(repetitionKey(f), (n.get(repetitionKey(f)) ?? 0) + 1);
  return n;
}

/** For a move (UCI) from `fen`: how many times the game (`fens`) has been in the position it leads to; -1: illegal. */
export function timesSeen(fen: string, fens: string[]): (uci: string) => number {
  const before = countPositions(fens);
  return (uci) => {
    const p = Position.fromFen(fen);
    const m = p.parseUci(uci);
    if (!m) return -1;
    p.makeMove(m);
    return before.get(repetitionKey(p.fen())) ?? 0;
  };
}

/**
 * For a move (UCI) from `fen`: can the game (`fens`) end in a draw by threefold repetition, with this move or with the
 * reply to it? The side that gives check after check seldom repeats the position itself: the king that goes back does.
 */
export function allowsRepetition(fen: string, fens: string[]): (uci: string) => boolean {
  const before = countPositions(fens);
  const third = (p: Position) => (before.get(repetitionKey(p.fen())) ?? 0) > 1;
  const possible = [...before.values()].some((n) => n > 1);
  return (uci) => {
    const p = Position.fromFen(fen);
    const m = possible ? p.parseUci(uci) : 0;
    if (!m) return false;
    p.makeMove(m);
    return (
      third(p) ||
      p.legalMoves().some((reply) => {
        p.makeMove(reply);
        const drawn = third(p);
        p.unmakeMove();
        return drawn;
      })
    );
  };
}

/** How many times the last position in the sequence occurred (FENs from start to end). */
export function repetitions(fens: string[]): number {
  if (!fens.length) return 0;
  const last = repetitionKey(fens[fens.length - 1]);
  return fens.filter((f) => repetitionKey(f) === last).length;
}

// ---------------------------------------------------------------------------
// human pacing: how long each opponent "thinks" before playing

export interface ThinkStyle {
  /** average time per move (ms) */
  avg: number;
  /** bounds (ms) */
  min: number;
  max: number;
  /** how much extra time to think in difficult positions (0 = none, 1 = normal, 2 = a lot) */
  depth: number;
}

export function thinkStyle(bot: Pick<BotSpec, 'pace' | 'elo'>): ThinkStyle {
  if (bot.pace) return bot.pace;
  // stronger, more thoughtful
  const avg = Math.round(Math.min(3500, Math.max(1000, bot.elo * 1.3)));
  return { avg, min: 400, max: avg * 3, depth: 1 };
}

export interface ThinkContext {
  /** number of legal moves */
  legal: number;
  /** plies played in the game so far */
  ply: number;
  /** book move (theory) */
  book?: boolean;
  /** side to move is in check */
  inCheck?: boolean;
  /** recaptures the piece that was just captured */
  recapture?: boolean;
  /** engine line evaluations from its perspective (centipawns), best first */
  scores?: number[];
  /** evaluation of its previous move (for detecting sharp swings) */
  prevScore?: number | null;
  /** with clock: remaining time and increment (ms) */
  clock?: { left: number; inc: number };
}

/**
 * Thinking time (ms) in this position: fast in theory, forced moves, and recaptures;
 * longer when there are many comparable options, when only one move holds the position, or when something
 * shifted sharply. With a clock, never long enough to risk flagging.
 */
export function thinkMs(style: ThinkStyle, c: ThinkContext, rng: () => number = Math.random): number {
  // most thinks cluster near the mean, with occasional much faster or slower moves
  const noise = Math.exp((rng() + rng() + rng() - 1.5) * 0.7);
  let t: number;
  if (c.legal <= 1) t = style.min * 0.6 + rng() * 300;
  else if (c.book) t = style.avg * (0.25 + rng() * 0.35);
  else {
    let k = c.ply < 12 ? 0.6 : c.ply < 50 ? 1.1 : 1;
    const best = c.scores?.[0];
    if (best !== undefined && c.scores!.length > 1) {
      if (c.scores!.filter((s) => best - s <= 35).length >= 3) k *= 1 + 0.35 * style.depth;
      if (best - c.scores![1] >= 150 && Math.abs(best) < 600) k *= 1 + 0.5 * style.depth;
    }
    if (best !== undefined && c.prevScore != null && Math.abs(best - c.prevScore) >= 120) k *= 1 + 0.6 * style.depth;
    // clear position (winning or losing): play faster
    if (best !== undefined && Math.abs(best) >= 700) k *= 0.7;
    if (c.inCheck) k *= 0.8;
    if (c.recapture) k *= 0.45;
    t = style.avg * k * noise;
  }
  t = Math.max(c.legal <= 1 ? style.min * 0.5 : style.min, Math.min(style.max, t));
  if (c.clock) t = Math.min(t, c.clock.left / 25 + c.clock.inc * 0.8, c.clock.left * 0.2);
  return Math.max(150, Math.round(t));
}
