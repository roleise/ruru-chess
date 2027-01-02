import { useEffect, useRef } from 'react';
import { type GameNode } from '../../core/game.ts';
import { api } from '../api.ts';

// A new BotGame is mounted for each rematch. The cursor may be browsing an
// earlier move, so the caller supplies the live tip rather than the cursor.
export function useBotBoard(active: boolean, tip: GameNode, player: 'w' | 'b', opponent: string, date: string, result: string) {
  const id = useRef('bot:' + crypto.randomUUID());
  const revision = useRef(0);
  const publish = (msg: object) => {
    void api.post('/api/mcp-board/bot', msg).catch(() => { /* MCP may be stopped. */ });
  };
  useEffect(() => {
    if (!active) return;
    const gameId = id.current;
    return () => publish({ id: gameId, revision: ++revision.current, board: null });
  }, [active]);
  useEffect(() => {
    if (!active || !id.current) return;
    const moves: string[] = [];
    for (let node = tip; node.parent; node = node.parent)
      moves.unshift(node.parent.position().moveToUci(node.move));
    const board = { player, opponent, moves, fen: tip.fen, date, result };
    const message = { id: id.current, revision: ++revision.current, board };
    publish(message);
    const timer = setInterval(() => publish(message), 1000);
    return () => clearInterval(timer);
  }, [active, tip, player, opponent, date, result]);
  return id.current;
}
