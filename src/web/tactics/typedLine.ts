/**
 * A line written in the box of the analysis board: moves with their signs, and after a "/" a command
 * ("Nf3! d5 /c the main line", "/v Bc4 Nf6", "/d"). Only reads it: the board does what it says.
 */
import { Position } from '../../core/chess.ts';
import { textToNag } from '../../core/nag.ts';
import { byPlace, readTypedMove } from './logic.ts';

/** Any beginning of the word calls the command, so one letter is enough. `takes`: what is written after it. */
export const COMMANDS = [
  { id: 'comment', takes: 'text' },
  { id: 'variation', takes: 'line' },
  { id: 'main' },
  { id: 'promote' },
  { id: 'delete' },
  { id: 'undo' },
  { id: 'flip' },
] as const satisfies ReadonlyArray<{ id: string; takes?: 'text' | 'line' }>;
export type CommandId = (typeof COMMANDS)[number]['id'];

/** The keys that moves do not use, on a Greek and on a Cyrillic keyboard. */
const MORE = new Map<string, string>([...'μπθωιλτьзгмшде'].map((c, i) => [c, 'mpuviltmpuvilt'[i]]));

/** The commands a word can mean ("" all of them), in any keyboard language. */
export function commandsFor(word: string) {
  const low = word.toLowerCase();
  const latin = byPlace([...low].map((c) => MORE.get(c) ?? c).join(''));
  return COMMANDS.filter((c) => c.id.startsWith(low) || c.id.startsWith(latin));
}

export interface TypedLine {
  /** signs that belong to the move the board stands on */
  nags: number[];
  moves: Array<{ uci: string; nags: number[] }>;
  command: { id: CommandId; text: string; /** what a variation plays, from the position before */ line: TypedLine | null } | null;
}
export type LineError = { wrong: 'move' | 'command' | 'start' } | { either: string[] };

/** The square a piece or a pawn goes to, written apart from it. */
const ALONE = /^[-x:]?[a-h][1-8](=?[qrbn])?[+#]?[!?]*$/i;
const SIGN = /(!!|\?\?|!\?|\?!|!|\?|\+\/-|-\/\+|\+-|-\+|\+=|=\+|~)$/;

/** `before`: the position before the last move, where a variation begins (null: the board stands at the start). */
export function readTypedLine(fen: string, before: string | null, text: string): TypedLine | LineError {
  const [, written, word, rest] = /^(.*?)(?:(?:^|\s)\/(\S*)(.*))?$/s.exec(text.trim())!;
  const line: TypedLine = { nags: [], moves: [], command: null };
  const fens = [fen];
  /** Plays a written move, or says why not. */
  const add = (san: string, sign: string | undefined): LineError | null => {
    const m = readTypedMove(fens.at(-1)!, san);
    if (!m) return { wrong: 'move' };
    if ('either' in m) return m;
    const pos = Position.fromFen(fens.at(-1)!);
    pos.makeMove(pos.parseUci(m.uci));
    fens.push(pos.fen());
    line.moves.push({ uci: m.uci, nags: sign ? [textToNag(sign)] : [] });
    return null;
  };
  const split = (t: string): [string, string | undefined] => {
    const sign = SIGN.exec(t)?.[1];
    return sign ? [t.slice(0, -sign.length), sign] : [t, undefined];
  };
  // ("N f3" and "e2 e4" are one move, otherwise there is a move or a sign in every word)
  const words = written.replace(/\b\d+\.+/g, ' ').split(/\s+/).filter(Boolean);
  if (words.length > 1 && words[0].length < 3 && ALONE.test(byPlace(words[1])) && !add(...split(words[0] + words[1]))) words.splice(0, 2);
  for (const t of words) {
    const nag = textToNag(t);
    if (nag && t !== 'N') {
      (line.moves.at(-1) ?? line).nags.push(nag);
      continue;
    }
    const error = add(...split(t));
    if (error) return error;
  }
  if (word === undefined) return line;
  const command = word ? commandsFor(word)[0] : undefined;
  if (!command) {
    // (a "/" also opens the box, so moves may follow it: "/e4 e5")
    const moves = !written && (word + rest).trim() ? readTypedLine(fen, before, word + rest) : null;
    return moves && (!('wrong' in moves) || /\d/.test(word)) ? moves : { wrong: 'command' };
  }
  const said = rest.trim();
  line.command = { id: command.id, text: said, line: null };
  if (command.id === 'variation') {
    const from = fens.length > 1 ? fens.at(-2)! : before;
    if (from === null) return { wrong: 'start' };
    const inner = readTypedLine(from, null, said);
    if (!('moves' in inner)) return inner;
    line.command.line = inner;
  }
  return line;
}
