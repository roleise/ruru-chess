import * as chess from '../../src/core/chess.ts';
import * as pgn from '../../src/core/pgn.ts';
export { chess, pgn };

export function readPgn(text) {
  const games = pgn.parseGames(text);
  if (games.length !== 1 || games[0].error) throw Error('Genau eine vollständig lesbare PGN-Partie erforderlich.');
  const game = games[0].game;
  if (!game.plyCount()) throw Error('Die Partie enthält noch keine Züge.');
  if (game.root.position().chess960) throw Error('Für Chess960 ist eine eigene Stockfish-Konfiguration nötig.');
  return game;
}
