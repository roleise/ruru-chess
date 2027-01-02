/** Play vs bot: settings, the bot's move at a human pace, hints, and result. */
import { Position } from '../../core/chess.ts';
import { botMove, type BotMove, type BotMoveInput } from '../../core/play/botMove.ts';
import { thinkMs, thinkStyle, type BotSpec, type GameOutcome } from '../../core/play/bots.ts';
import { api } from '../api.ts';
import { L } from '../i18n.ts';
import { hasMaia2 } from './maia2.ts';

import { Game, type GameNode } from '../../core/game.ts';
// A takeback can leave the actual game on a variation. Build the saved main
// line from the live tip, independent of the current cursor and old branches.
export function finishedBotGame(game: Game, tip: GameNode): Game {
  const played = new Game(game.startFen);
  played.headers = { ...game.headers };
  let node = played.root;
  for (const step of game.pathTo(tip)) {
    node = played.addMove(node, step.move);
    node.clock = step.clock;
    node.emt = step.emt;
  }
  return played;
}

export interface PlayHints {
  /** best-move arrow */
  best: boolean;
  /** opponent-threat arrow */
  threat: boolean;
  /** evaluation bar */
  evalBar: boolean;
}

export const NO_HINTS: PlayHints = { best: false, threat: false, evalBar: false };

export type BlindfoldMode = 'off' | 'board' | 'full';

export interface PlaySettings {
  color: 'white' | 'black';
  bot: BotSpec;
  /** engine ('' = default) */
  engineId: string;
  /** clock in seconds (base + increment); without a clock, the bot uses its own think time */
  clock: { base: number; inc: number } | null;
  hints: PlayHints;
  /** blindfold mode: normal board, empty squares only, or no board */
  blindfold?: BlindfoldMode;
  /** announce opponent moves aloud (auto-mutes microphone) */
  speakMoves?: boolean;
  /** also confirm the user's own spoken move aloud in Blindfold (default false) */
  confirmOwnMove?: boolean;
  /**
   * "Motivated" (Play the position): the full-strength engine picks from equal moves the one that puts
   * the most pressure on the opponent (`/api/engine/pressure`), and no bot simplifies into a dead draw.
   */
  pressure?: boolean;
}

export type EndReason = 'checkmate' | 'stalemate' | 'insufficient' | 'repetition' | 'fifty' | 'resign' | 'agreement' | 'flag';

export interface PlayResult {
  /** «1-0», «0-1», «1/2-1/2» */
  result: string;
  reason: EndReason;
  outcome: GameOutcome;
  /** plies played */
  plies: number;
  takebacks: number;
  /** user moves made with hints enabled */
  hinted: number;
  /** achieved the position goal (null: game without a goal) */
  success: boolean | null;
  /** moves that missed the goal (from per-move verification) */
  mistakes: number;
  /** blindfold peeks used during the game */
  peeks?: number;
}

/** Result text ("Checkmate", "Resignation"...). */
export function reasonText(r: EndReason, loserIsUser: boolean): string {
  switch (r) {
    case 'checkmate':
      return L('Ματ', 'Checkmate');
    case 'stalemate':
      return L('Πατ', 'Stalemate');
    case 'insufficient':
      return L('Ανεπαρκές υλικό', 'Insufficient material');
    case 'repetition':
      return L('Τριπλή επανάληψη', 'Threefold repetition');
    case 'fifty':
      return L('Κανόνας των 50 κινήσεων', 'Fifty-move rule');
    case 'resign':
      return loserIsUser ? L('Εγκατέλειψες', 'You resigned') : L('Το bot εγκατέλειψε', 'The bot resigned');
    case 'agreement':
      return L('Ισοπαλία με συμφωνία', 'Draw by agreement');
    case 'flag':
      return loserIsUser ? L('Έπεσε η σημαία σου', 'Your flag fell') : L('Έπεσε η σημαία του bot', 'The bot’s flag fell');
  }
}

export interface BotMoveContext extends Pick<BotMoveInput, 'fen' | 'startFen' | 'moves' | 'fens' | 'movetime'> {
  /** evaluation of the bot's previous move (for think time) */
  prevScore?: number | null;
  /** with clock: bot's remaining time and increment (ms) */
  clock?: { left: number; inc: number };
}

/** The bot's move (`botMove`), at a human pace: it is played once its character would have thought enough in this position (`thinkMs`). */
export async function requestBotMove(s: PlaySettings, ctx: BotMoveContext): Promise<BotMove> {
  const started = Date.now();
  const r = await botMove(s.bot, { ...ctx, engineId: s.engineId, human: await hasMaia2(), pressure: s.pressure }, (url, body) => api.post(url, body));
  const pos = Position.fromFen(ctx.fen);
  const pieces = (f: string) => f.split(' ')[0].replace(/[^a-zA-Z]/g, '').length;
  const captured = ctx.fens.length > 1 && pieces(ctx.fens[ctx.fens.length - 2]) > pieces(ctx.fen);
  const ms = thinkMs(thinkStyle(s.bot), {
    legal: pos.legalMoves().length,
    ply: ctx.moves.length,
    book: r.source === 'book',
    inCheck: pos.inCheck(),
    recapture: captured && r.uci?.slice(2, 4) === ctx.moves[ctx.moves.length - 1]?.slice(2, 4),
    scores: r.scores,
    prevScore: ctx.prevScore ?? null,
    clock: ctx.clock,
  });
  await new Promise((done) => setTimeout(done, Math.max(0, ms - (Date.now() - started))));
  return r;
}

/** Position with the opponent moving again (for the "threat"); null if the side to move is in check. */
export function threatFen(fen: string): string | null {
  try {
    const p = Position.fromFen(fen);
    if (p.inCheck()) return null;
    const parts = p.fen().split(' ');
    parts[1] = parts[1] === 'w' ? 'b' : 'w';
    parts[3] = '-';
    const out = parts.join(' ');
    Position.fromFen(out);
    return out;
  } catch {
    return null;
  }
}

/** Bot think time with clock: a fraction of its remaining time, plus the increment. */
export function clockMovetime(leftMs: number, incMs: number, own: number): number {
  return Math.round(Math.max(100, Math.min(own * 1.5, leftMs * 0.3, leftMs / 30 + incMs * 0.8)));
}
