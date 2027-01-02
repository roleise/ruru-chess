import { randomUUID } from 'node:crypto';
import type { CoachAdvice, QualityCase } from '../../core/assistant/types.ts';
import { parseGames } from '../../core/pgn.ts';
import type { Game, GameNode } from '../../core/game.ts';
import type { PrivateMcp } from './privateMcp.ts';

type Request = { sessionId: string; side: 'white' | 'black'; fen: string; ply: number; lang: string };
type Advice = { hint: string; focus: string; advice: CoachAdvice };
type Pending = { translations: Record<string, Advice>; request: Request; proof: string; focus: string; advice: CoachAdvice; expires: number };
type Analysis = {
  recommend: (game: Game, node: GameNode, language: string, signal: AbortSignal) =>
    Promise<Advice & { translations: Record<string, Advice> }>;
  qualityOverview: (language: string) => QualityCase[];
};
const url = new URL('../../../private-mcp/mcp/verified/coach.mjs', import.meta.url).href;
const analysis = (): Promise<Analysis> => import(url);

export async function qualityOverview(lang: string) {
  return (await analysis()).qualityOverview(lang);
}

export class LiveCoach {
  private readonly pending = new Map<string, Pending>();
  private readonly mcp: PrivateMcp;
  constructor(mcp: PrivateMcp) {
    this.mcp = mcp;
  }

  private async position(request: Request, signal: AbortSignal) {
    if (!request || typeof request.sessionId !== 'string' || !request.sessionId ||
        !['white', 'black'].includes(request.side) || !Number.isSafeInteger(request.ply))
      throw Error('Invalid coach request.');
    const { client } = await this.mcp.catalogue(signal);
    const sessions = await client.call('list_sessions', {});
    const active = Array.isArray(sessions) && sessions.find(s => s.id === request.sessionId);
    if (!active || active.gameMode !== 'play' || active.busy !== 'play' || active.finished)
      throw Error('The game has ended or the board has changed.');
    const data = await client.call('get_position', { sessionId: active.id, includePgn: true, allMoves: true }) as {
      sessionId: string; gameUri: string | null; kind?: string; revision?: number; coachPlayer?: string;
      players: { w: string; b: string }; fen: string; ply: number; mainlineLength: number;
      currentPathKey: string; lastMove: string | null; moves: Array<{ san: string; pathKey: string }>;
      isGameOver: boolean; pgn: string; turn: string;
    };
    const side = request.side === 'white' ? 'w' : 'b';
    const other = side === 'w' ? 'b' : 'w';
    const bot = active.kind === 'bot';
    const validRoles = bot
      ? data.kind === 'bot' && Number.isSafeInteger(data.revision) && data.players[side] === 'manual' && data.players[other] === 'bot'
      : data.coachPlayer === request.side;
    if (!validRoles || data.sessionId !== active.id || data.gameUri !== active.gameUri || data.isGameOver ||
        data.ply !== request.ply || data.ply !== data.mainlineLength || data.fen !== request.fen)
      throw Error('The board or player has changed.');
    const games = parseGames(data.pgn);
    if (games.length !== 1 || games[0].error) throw Error('Invalid game.');
    const game = games[0].game;
    const node = game.mainlineEnd();
    const last = data.moves.at(-1);
    if (game.headers.Result !== '*' || node.fen !== data.fen || node.ply !== data.ply ||
        node.fen.split(' ')[1] !== data.turn || node.position().chess960 ||
        (node.ply && (last?.pathKey !== data.currentPathKey || last?.san !== node.san || data.lastMove !== node.san)) ||
        !node.position().hasLegalMove()) throw Error('Please return to the last move of the game.');
    const proof = JSON.stringify([active.id, active.gameUri, data.revision, data.currentPathKey, data.fen, data.pgn]);
    return { game, node, proof, ready: data.turn === side };
  }

  async hint(request: Request, signal: AbortSignal) {
    const now = Date.now();
    for (const [id, item] of this.pending) {
      if (item.expires <= now || item.request.sessionId === request?.sessionId) this.pending.delete(id);
    }
    const before = await this.position(request, signal);
    if (!before.ready) return { waiting: true };
    const { hint, focus, advice, translations } = await (await analysis()).recommend(before.game, before.node, request.lang, signal);
    signal.throwIfAborted();
    const after = await this.position(request, signal);
    if (before.proof !== after.proof) throw Error('The board has changed.');
    const id = randomUUID();
    this.pending.set(id, { request, proof: after.proof, focus, advice, translations, expires: Date.now() + 600000 });
    return { id, hint, translations: Object.fromEntries(Object.entries(translations).map(([lang, value]) => [lang, value.hint])) };
  }

  async reveal(id: string, signal: AbortSignal, focusOnly = false) {
    const pending = this.pending.get(id);
    if (!pending || pending.expires <= Date.now()) throw Error('Request a new hint.');
    if (!focusOnly) this.pending.delete(id);
    const current = await this.position(pending.request, signal);
    if (current.proof !== pending.proof || !current.ready || (focusOnly && this.pending.get(id) !== pending))
      throw Error('The board has changed.');
    if (focusOnly) return { focus: pending.focus, translations: Object.fromEntries(
      Object.entries(pending.translations).map(([lang, value]) => [lang, value.focus])) };
    return { ...pending.advice, translations: Object.fromEntries(
      Object.entries(pending.translations).map(([lang, value]) => [lang, value.advice])) };
  }

  close() {
    this.pending.clear();
  }
}
