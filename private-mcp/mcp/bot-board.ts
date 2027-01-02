import { z } from 'zod';
import { Game } from '../src/core/game.ts';
import { writeGame } from '../src/core/pgn.ts';
import { orderedLegalMoves, terminalPositionResult } from './position-response.ts';

// Bot tabs publish only the live path. They never receive board commands.
const message = z.object({
  id: z.string().regex(/^bot:[0-9a-f-]{36}$/),
  revision: z.number().int().nonnegative(),
  board: z.object({
    player: z.enum(['w', 'b']),
    opponent: z.string().min(1).max(200),
    date: z.string().regex(/^\d{4}\.\d{2}\.\d{2}$/).optional(),
    result: z.enum(['*', '1-0', '0-1', '1/2-1/2']).default('*'),
    moves: z.array(z.string().regex(/^[a-h][1-8][a-h][1-8][qrbn]?$/)).max(4096),
    fen: z.string().max(120),
  }).strict().nullable(),
}).strict();

function snapshot({ id, revision, board }: z.infer<typeof message>) {
  if (!board) return null;
  const game = new Game();
  const white = board.player === 'w';
  const headers = {
    White: white ? 'Player' : board.opponent,
    Black: white ? board.opponent : 'Player',
    Event: 'Bot game', Date: board.date ?? game.headers.Date, Result: board.result,
  };
  Object.assign(game.headers, headers);
  let node = game.root;
  const moves = board.moves.map(uci => {
    const pos = node.position();
    const move = pos.parseUci(uci);
    if (!move || !pos.legalMoves().includes(move)) throw new Error('Invalid bot game move');
    node = game.addMove(node, move, pos);
    return { ply: node.ply, san: node.san, pathKey: String(node.ply) };
  });
  const position = node.position();
  const terminal = terminalPositionResult(position);
  if (node.fen !== board.fen || (terminal && board.result !== '*' && terminal !== board.result)) return null;
  // The live tip can arrive one render before the UI announces the result.
  // Keep the final score readable for post-game analysis, but stop coaching.
  game.headers.Result = terminal ?? board.result;
  const finished = game.headers.Result !== '*';
  const session = {
    id, kind: 'bot', readOnly: true, gameMode: 'play', busy: finished ? null : 'play', active: true, finished,
    white: headers.White, black: headers.Black, event: headers.Event,
    gameUri: null, dbId: null, databaseName: null, lastImport: null,
  };
  return {
    session,
    position: {
      sessionId: id, kind: 'bot', revision, gameUri: null, dbId: null, databaseName: null,
      players: { w: white ? 'manual' : 'bot', b: white ? 'bot' : 'manual' },
      fen: node.fen, turn: position.turn === 0 ? 'w' : 'b', ply: node.ply,
      mainlineLength: moves.length, moves, currentPathKey: moves.at(-1)?.pathKey ?? '',
      lastMove: moves.at(-1)?.san ?? null, isGameOver: finished,
      gameInfo: { standard: game.headers, extra: {} },
      legalMoves: finished ? [] : orderedLegalMoves(position).map(move => position.san(move)),
      pgn: writeGame(game, { maxLine: 0 }),
    },
  };
}

export function createBotBoards() {
  const boards = new Map<string, { revision: number; last: number; data: ReturnType<typeof snapshot> }>();
  const current = () => [...boards.values()].filter(entry => entry.data && Date.now() - entry.last < 5000);
  return {
    update(body: unknown) {
      const input = message.parse(body);
      const old = boards.get(input.id);
      if (old && old.revision > input.revision) return;
      if (old && old.revision === input.revision) {
        old.last = Date.now();
        return;
      }
      // Keep the last revision briefly after closing to ignore delayed heartbeats.
      boards.set(input.id, { revision: input.revision, last: Date.now(), data: null });
      const data = snapshot(input);
      if (input.board && !data) throw new Error('Bot board no longer matches the live game');
      boards.set(input.id, { revision: input.revision, last: Date.now(), data });
    },
    reap(cutoff: number) {
      for (const [id, entry] of boards) if (entry.last < cutoff) boards.delete(id);
    },
    list() {
      return current().map(entry => entry.data!.session);
    },
    position(id: string | undefined, includePgn: boolean) {
      const live = current();
      const bot = id ? live.find(entry => entry.data?.session.id === id) : live.length === 1 ? live[0] : undefined;
      if (!bot?.data) return;
      const { pgn, ...position } = bot.data.position;
      return includePgn ? { ...position, pgn } : position;
    },
  };
}
