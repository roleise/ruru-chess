/** Small opening repertoires: lines of moves (SAN) for each colour, looked up by position so that transpositions count. */
import { Position, START_FEN } from '../chess.ts';

export interface Repertoire {
  white: string[];
  black: string[];
}

/** position (without move counters) → the bot's moves there, with the number of its lines that go through each */
type Book = Map<string, Map<string, number>>;
const books = new WeakMap<Repertoire, Record<'white' | 'black', Book>>();
const keyOf = (fen: string): string => fen.split(' ').slice(0, 3).join(' ');

function build(lines: string[], side: 0 | 1): Book {
  const book: Book = new Map();
  for (const line of lines) {
    const p = Position.fromFen(START_FEN);
    for (const san of line.split(' ')) {
      const m = p.parseSan(san);
      if (!m) throw new Error(`${line}: ${san}`);
      if (p.turn === side) {
        const key = keyOf(p.fen());
        const moves = book.get(key) ?? new Map<string, number>();
        const uci = p.moveToUci(m);
        book.set(key, moves.set(uci, (moves.get(uci) ?? 0) + 1));
      }
      p.makeMove(m);
    }
  }
  return book;
}

/** The moves of the repertoire in this position (UCI), one entry per line: pick any. Empty: out of book. */
export function bookMoves(rep: Repertoire, fen: string): string[] {
  let b = books.get(rep);
  if (!b) books.set(rep, (b = { white: build(rep.white, 0), black: build(rep.black, 1) }));
  const moves = b[fen.split(' ')[1] === 'b' ? 'black' : 'white'].get(keyOf(fen));
  return moves ? [...moves].flatMap(([uci, n]) => Array<string>(n).fill(uci)) : [];
}
