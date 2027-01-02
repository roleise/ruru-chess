import { expect, it } from 'vitest';
import { Game } from '../../src/core/game.ts';
import { parseGames, writeGame } from '../../src/core/pgn.ts';
import { finishedBotGame } from '../../src/web/play/session.ts';

it('saves the actual bot line, result and clocks after taking back a move', () => {
  const game = new Game();
  game.headers = { ...game.headers, White: 'Player', Black: 'Lily', Event: 'Bot game', Result: '1-0' };
  const old = game.addMove(game.root, game.root.position().parseSan('e4'));
  game.addMove(old, old.position().parseSan('e5'));
  const current = game.addMove(game.root, game.root.position().parseSan('d4'));
  current.clock = '0:05:00';
  const tip = game.addMove(current, current.position().parseSan('Nf6'));
  const saved = parseGames(writeGame(finishedBotGame(game, tip)));
  expect(saved).toHaveLength(1);
  expect(saved[0].error).toBeFalsy();
  expect(saved[0].game.headers).toMatchObject(game.headers);
  expect(saved[0].game.mainline().map(node => node.san)).toEqual(['d4', 'Nf6']);
  expect(saved[0].game.mainline()[0].clock).toBe(current.clock);
  expect(saved[0].game.mainlineEnd().fen).toBe(tip.fen);
  expect(saved[0].game.root.children).toHaveLength(1);
  expect(game.mainline()[0].san).toBe('e4');
});
