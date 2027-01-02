/**
 * Bot match helpers for Private Tournaments:
 * - Resolves any `TournamentBot` (an owl, `leela`, `maia-<elo>`, or `custom` at any Elo) to a `BotSpec`.
 * - Plays real Bot-vs-Bot games one move at a time, ending with a tournament result (`1-0`, `0-1`, `1/2`) and a complete
 *   valid PGN to store in Library.
 */
import { Position, START_FEN } from '../../core/chess.ts';
import { Game } from '../../core/game.ts';
import { parseGames, writeGame } from '../../core/pgn.ts';
import { botMove } from '../../core/play/botMove.ts';
import { repetitionKey, type BotSpec } from '../../core/play/bots.ts';
import { LEELA_BOT, OWLS, customBot, maiaBot, owl } from '../../core/play/owls.ts';
import type { Result, TournamentBot } from '../../core/tournament/types.ts';
import { api } from '../api.ts';
import { hasMaia2 } from '../play/maia2.ts';

/** Convert a stored `TournamentBot` descriptor into a playable `BotSpec`. */
export function botSpecFor(bot: TournamentBot, displayName?: string): BotSpec {
  const maiaMatch = /^maia-(\d+)$/i.exec(bot.botId);
  const elo = Math.max(600, Math.min(3190, Math.round(bot.elo)));
  const spec = maiaMatch
    ? maiaBot(Number(maiaMatch[1]))
    : bot.botId === 'leela'
      ? LEELA_BOT
      : (OWLS.find((b) => b.id === bot.botId) ?? customBot({ elo }, [`Bot ${elo}`, `Bot ${elo}`]));
  return displayName ? { ...spec, name: [displayName, displayName] } : spec;
}

/** Patch PGN headers of a played game so the saved tournament DB game carries exact tournament metadata. */
export function patchTournamentPgnHeaders(
  rawPgn: string,
  headers: {
    event: string;
    date: string;
    round: string;
    white: string;
    black: string;
    whiteElo?: number;
    blackElo?: number;
    result: Result;
  },
): string {
  const pgnRes = headers.result === '1/2' ? '1/2-1/2' : headers.result;
  const parsed = parseGames(rawPgn)[0]?.game;
  const game = parsed ?? new Game();
  game.headers = {
    ...game.headers,
    Event: headers.event,
    Site: 'Ruru Chess',
    Date: headers.date.replace(/-/g, '.'),
    Round: headers.round,
    White: headers.white,
    Black: headers.black,
    ...(headers.whiteElo ? { WhiteElo: String(headers.whiteElo) } : {}),
    ...(headers.blackElo ? { BlackElo: String(headers.blackElo) } : {}),
    Result: pgnRes,
  };
  return writeGame(game);
}

/** Single-ply stepper state so multiple Bot-vs-Bot boards can progress simultaneously in Live Grid View. */
export interface StepBotMatch {
  whiteName: string;
  blackName: string;
  whiteBot: TournamentBot;
  blackBot: TournamentBot;
  event: string;
  roundLabel: string;
  date: string;
  wSpec: BotSpec;
  bSpec: BotSpec;
  pos: Position;
  game: Game;
  node: ReturnType<Game['addMove']>;
  moves: string[];
  sans: string[];
  fens: string[];
  repCounts: Map<string, number>;
  wLostStreak: number;
  bLostStreak: number;
  drawStreak: number;
  scoreCp: number | null;
  lastMove?: string;
  result: Result | null;
  pgn: string | null;
}

export function createStepBotMatch(opts: {
  whiteName: string;
  blackName: string;
  whiteBot: TournamentBot;
  blackBot: TournamentBot;
  event: string;
  roundLabel: string;
  date: string;
}): StepBotMatch {
  const game = new Game();
  return {
    ...opts,
    wSpec: botSpecFor(opts.whiteBot, opts.whiteName),
    bSpec: botSpecFor(opts.blackBot, opts.blackName),
    pos: Position.fromFen(START_FEN),
    game,
    node: game.root,
    moves: [],
    sans: [],
    fens: [START_FEN],
    repCounts: new Map([[repetitionKey(START_FEN), 1]]),
    wLostStreak: 0,
    bLostStreak: 0,
    drawStreak: 0,
    scoreCp: 0,
    result: null,
    pgn: null,
  };
}

function finalizeStepMatch(m: StepBotMatch, result: Result): void {
  m.result = result;
  const pgnRes = result === '1/2' ? '1/2-1/2' : result;
  m.game.headers = {
    Event: m.event,
    Site: 'Ruru Chess',
    Date: m.date.replace(/-/g, '.'),
    Round: m.roundLabel,
    White: m.whiteName,
    Black: m.blackName,
    WhiteElo: String(m.whiteBot.elo),
    BlackElo: String(m.blackBot.elo),
    Result: pgnRes,
  };
  m.pgn = writeGame(m.game);
}

/** Advance a live Bot-vs-Bot match by 1 ply; returns true if the match just finished. */
export async function stepBotVsBotMatch(
  m: StepBotMatch,
  engineId: string,
  leelaId = '',
  signal?: AbortSignal,
): Promise<boolean> {
  if (m.result) return true;
  if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
  const legal = m.pos.legalMoves();
  if (!legal.length) {
    finalizeStepMatch(m, m.pos.inCheck() ? (m.pos.turn === 0 ? '0-1' : '1-0') : '1/2');
    return true;
  }
  if (m.pos.insufficientMaterial() || m.pos.halfmove >= 100 || m.moves.length >= 200) {
    finalizeStepMatch(m, '1/2');
    return true;
  }

  const isWhite = m.pos.turn === 0;
  const spec = isWhite ? m.wSpec : m.bSpec;
  const picked = await botMove(
    // a bot without openings of its own borrows some, so that two of them do not play the same game every round
    spec.kind === 'maia' || spec.openings ? spec : { ...spec, openings: owl('oracle').openings },
    { fen: m.pos.fen(), startFen: START_FEN, moves: m.moves, fens: m.fens, engineId: spec.kind === 'leela' ? leelaId : engineId, human: await hasMaia2(), movetime: spec.movetime && 85 },
    (url, body) => api.post(url, body, { signal }),
  );
  const mv = (picked.uci ? m.pos.parseUci(picked.uci) : null) ?? legal[0];
  const uci = m.pos.moveToUci(mv);
  m.node = m.game.addMove(m.node, mv, m.pos);
  m.pos.makeMove(mv);
  const nextFen = m.pos.fen();
  m.moves.push(uci);
  m.sans.push(m.node.san);
  m.fens.push(nextFen);
  m.lastMove = uci;
  m.scoreCp = picked.score === null ? null : isWhite ? picked.score : -picked.score;

  const rk = repetitionKey(nextFen);
  const cnt = (m.repCounts.get(rk) ?? 0) + 1;
  m.repCounts.set(rk, cnt);
  if (cnt >= 3) {
    finalizeStepMatch(m, '1/2');
    return true;
  }

  if (picked.score !== null) {
    if (isWhite) m.wLostStreak = picked.score <= -900 ? m.wLostStreak + 1 : 0;
    else m.bLostStreak = picked.score <= -900 ? m.bLostStreak + 1 : 0;
    if (m.moves.length >= 30 && m.wLostStreak >= 4) {
      finalizeStepMatch(m, '0-1');
      return true;
    }
    if (m.moves.length >= 30 && m.bLostStreak >= 4) {
      finalizeStepMatch(m, '1-0');
      return true;
    }
    if (m.moves.length >= 90 && Math.abs(picked.score) <= 18) {
      m.drawStreak++;
      if (m.drawStreak >= 14) {
        finalizeStepMatch(m, '1/2');
        return true;
      }
    } else {
      m.drawStreak = 0;
    }
  }

  // Check if the move just delivered checkmate / stalemate
  if (!m.pos.legalMoves().length) {
    finalizeStepMatch(m, m.pos.inCheck() ? (m.pos.turn === 0 ? '0-1' : '1-0') : '1/2');
    return true;
  }
  return false;
}
