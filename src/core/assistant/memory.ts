import { Position, squareName, to88 } from '../chess.ts';
import type { MemoryCard, MemoryResult, PersonalProfile } from './types.ts';

export const MEMORY_SECONDS = 15;

/** Screen order starts at the top left. The piece array always starts at a1. */
export function memorySquare(offset: number, flipped: boolean) {
  const row = Math.floor(offset / 8);
  const column = offset % 8;
  return flipped ? row * 8 + (7 - column) : (7 - row) * 8 + column;
}

/** An exercise may be incomplete, with missing or multiple kings. It is a
 * placement, so no move generation or check detection is used here. */
export function memoryPieces(fen: string): number[] {
  const pos = Position.fromFen(fen);
  return Array.from({ length: 64 }, (_, i) => pos.board[to88(i)]);
}

export function memoryFen(pieces: number[]): string {
  const board = new Position();
  for (let i = 0; i < 64; i++) board.board[to88(i)] = pieces[i];
  return board.fen();
}

export function compareMemory(fen: string, actual: number[]): MemoryResult {
  if (!Array.isArray(actual) || actual.length !== 64 || !actual.every(p =>
    Number.isInteger(p) && (p === 0 || (p >= 1 && p <= 6) || (p >= 9 && p <= 14))))
    throw Error('Invalid piece placement.');
  const expected = memoryPieces(fen);
  const result: MemoryResult = { total: 0, correct: 0, missing: [], wrong: [], extra: [] };
  for (let i = 0; i < 64; i++) {
    const field = squareName(to88(i));
    if (expected[i]) result.total++;
    if (expected[i] === actual[i]) {
      if (expected[i]) result.correct++;
    } else if (!expected[i]) result.extra.push(field);
    else if (!actual[i]) result.missing.push(field);
    else result.wrong.push(field);
  }
  return result;
}

export function memoryCards(profile: PersonalProfile): MemoryCard[] {
  const positions = new Map<string, MemoryCard>();
  const add = (card: Omit<MemoryCard, 'id' | 'successes' | 'attempts'>) => {
    const id = card.fen.split(' ').slice(0, 4).join(' ');
    const previous = positions.get(id);
    if (!previous) positions.set(id, { ...card, id, attempts: 0, successes: 0 });
    else if (card.difficult) previous.difficult = true;
  };
  for (const item of profile.openings) {
    add({ title: item.title, label: item.fen.split(' ')[5] + (item.color === 'white' ? '.' : '…'),
      fen: item.fen, side: item.color, source: 'opening', difficult: item.bad > 0 && item.box === 0 });
  }
  for (const entry of profile.entries) {
    if (!entry.error && !entry.chance) continue;
    add({ title: entry.title, label: 'Vor ' + entry.label, fen: entry.fen,
      side: entry.side === 'Weiß' ? 'white' : 'black', source: 'profile', difficult: entry.error });
  }
  for (const card of profile.cards) {
    add({ title: card.title, label: card.label, fen: card.fen, side: card.side === 'Weiß' ? 'white' : 'black',
      source: 'collection', difficult: card.review });
  }
  return [...positions.values()];
}
