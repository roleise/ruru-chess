import { Position } from '../../core/chess.ts';
import type { Game } from '../../core/game.ts';
import { parseGames } from '../../core/pgn.ts';
import type { ComparisonSource, ReferenceGame, ReferenceSearch } from '../../core/assistant/types.ts';
import type { Library } from '../library.ts';
import { referenceGames } from '../db/references.ts';
import { sourcePgn } from './verifiedGame.ts';
import type { AnalysisArchive } from './analysisArchive.ts';

function key(fen: string) {
  return Position.fromFen(fen).fen().split(' ').slice(0, 4).join(' ');
}

function readGame(lib: Library, dbId: string, id: number) {
  const pgn = sourcePgn(lib, dbId, id);
  const [parsed] = parseGames(pgn);
  if (!parsed || parsed.error) throw Error('Invalid game.');
  return { game: parsed.game, pgn };
}

function sameGame(a: Game, b: Game) {
  const left = a.mainline(), right = b.mainline();
  const shorter = left.length <= right.length ? left : right;
  const longer = left.length <= right.length ? right : left;
  if (key(a.startFen) !== key(b.startFen) || !shorter.every((node, i) => node.move === longer[i].move))
    return false;
  if (shorter.length === longer.length) return true;
  // Historical sources can stop at different moves. Require both surnames and the
  // year as well as an identical prefix before excluding a shorter score.
  const year = a.headers.Date?.slice(0, 4);
  if (shorter.length < 12 || !year || !/^\d{4}$/.test(year) || year !== b.headers.Date?.slice(0, 4)) return false;
  const names = (name: string) => name.toLowerCase().split(/[^\p{L}]+/u).filter(word => word.length > 2);
  return ['White', 'Black'].every(color => {
    const other = names(b.headers[color] ?? '');
    return names(a.headers[color] ?? '').some(word => other.includes(word));
  });
}

async function originGame(lib: Library, archive: AnalysisArchive, source?: ComparisonSource) {
  if (!source) return;
  if ('analysisId' in source) return (await archive.load(source.analysisId)).game;
  return readGame(lib, source.dbId, source.gameId).game;
}

export async function findReferences(lib: Library, archive: AnalysisArchive, fen: string, dbId: string,
  source?: ComparisonSource, signal?: AbortSignal): Promise<ReferenceSearch> {
  const position = Position.fromFen(fen);
  if (position.chess960) throw Error('Standard chess required.');
  const db = lib.find(dbId);
  const original = await originGame(lib, archive, source);
  signal?.throwIfAborted();
  const result = await referenceGames(lib, db.id, position.fen(), 40, signal);
  const games: ReferenceGame[] = [];
  const copies: ReferenceGame[] = [];
  const wanted = key(fen);
  for (const hit of result.games) {
    signal?.throwIfAborted();
    const { game } = readGame(lib, db.id, hit.id);
    const line = game.mainline();
    const ply = [game.root, ...line].findIndex(node => node.fen.split(' ').slice(0, 4).join(' ') === wanted);
    if (ply < 0 || line.slice(ply, ply + 4).map(n => n.san).join(' ') !== hit.next.join(' ')) continue;
    const match = { id: hit.id, white: hit.white, black: hit.black, event: hit.event, date: hit.date, ply, next: hit.next };
    if (original && sameGame(original, game)) copies.push(match);
    else games.push(match);
  }
  return {
    dbId, database: db.name, fen, total: result.total, limited: !!result.limited,
    fullScan: !!result.fullScan, sameGame: copies.length, copies, games
  };
}

export function openReference(lib: Library, dbId: string, fen: string, hit: ReferenceGame) {
  if (!hit || !Number.isSafeInteger(hit.id) || !Number.isSafeInteger(hit.ply) || hit.ply < 0 ||
      !Array.isArray(hit.next)) throw Error('Invalid reference.');
  const { game, pgn } = readGame(lib, dbId, hit.id);
  const nodes = game.mainline();
  const node = [game.root, ...nodes][hit.ply];
  if (!node || key(node.fen) !== key(fen) || hit.white !== game.headers.White || hit.black !== game.headers.Black ||
      nodes.slice(hit.ply, hit.ply + 4).map(n => n.san).join(' ') !== hit.next.join(' '))
    throw Error('The game has changed. Search again.');
  return { pgn, ply: hit.ply };
}
