/**
 * A scoresheet (a game written by hand) becomes a game: what was read in each box is matched with the legal moves.
 * One box alone is often unclear ("Nf3" or "Nf5"?), the whole game rarely is: the moves after it must be legal too.
 */
import { F_CASTLE, PAWN, Position, START_FEN, moveFrom, movePromo, moveTo, squareName } from './chess.ts';
import { Game } from './game.ts';
import { writeGame } from './pgn.ts';

/** The readings of one box, the most likely first. Empty: nothing is written there, or nothing can be read. */
export type SheetBox = string[];

export interface SheetMove {
  san: string;
  /** what the box says ('' for nothing) */
  written: string;
  /** the box does not say this move clearly: the player should look at it */
  doubt: boolean;
  /** other legal moves that look like the text of the box, the nearest first */
  others: string[];
}

export interface SheetGame {
  moves: SheetMove[];
  /** the boxes that could not be placed, from the first move that does not fit */
  left: string[];
  /** a result that was written among the moves */
  result: string | null;
  /** the boxes, one for each move: without what was written twice, with an empty one where a move was left out */
  boxes: SheetBox[];
  /** the language of the pieces (its place in the list of letters) */
  letters: number;
}

/** Letters of king, queen, rook, bishop and knight in the languages of scoresheets. */
const LETTERS: ReadonlyArray<readonly [string, string, string, string, string]> = [
  ['K', 'Q', 'R', 'B', 'N'],
  ['K', 'D', 'T', 'L', 'S'], // German, Swedish, Danish, Norwegian, Croatian
  ['R', 'D', 'T', 'A', 'C'], // Spanish, Italian
  ['R', 'D', 'T', 'F', 'C'], // French
  ['R', 'D', 'T', 'B', 'C'], // Portuguese
  ['Ρ', 'Β', 'Π', 'Α', 'Ι'], // Greek
  ['КР', 'Ф', 'Л', 'С', 'К'], // Russian
  ['КР', 'Ф', 'Т', 'С', 'К'], // Ukrainian
  ['К', 'Д', 'Т', 'Л', 'С'], // Serbian
  ['Ц', 'Д', 'Т', 'О', 'К'], // Bulgarian
  ['K', 'D', 'T', 'L', 'P'], // Dutch
  ['K', 'H', 'W', 'G', 'S'], // Polish
  ['K', 'D', 'V', 'S', 'J'], // Czech
  ['K', 'V', 'B', 'F', 'H'], // Hungarian
  ['Ş', 'V', 'K', 'F', 'A'], // Turkish
  ['R', 'D', 'T', 'N', 'C'], // Romanian
];

/** Signs that look alike when written by hand, and how far apart they are (0: the same, 1: another sign). */
const ALIKE = new Map<string, number>();
for (const [cost, pairs] of [
  [0.08, '0o 1i 1l il'],
  [0.25, 'gq 9g 6b 8b 5s 2z 9q nm tf 0q oq'],
  [0.45, '17 38 56 49 ad bh hn ce kr qg nh 35 fj 1t'],
  [0.65, '14 27 23 36 58 68 89 79 13 12 ac ae ag cg bd be ef dg eg nk nr br bp rp kh qa qd ld lt sl 4h 4y a4 a9 fb'],
] as const) {
  for (const [a, b] of pairs.split(' ')) for (const k of [a + b, b + a]) ALIKE.set(k, cost);
}

const GREEK_FILES = 'αβγδεζηθ';
const LOOK_LATIN: Record<string, string> = { а: 'a', с: 'c', е: 'e', о: 'o', х: 'x', ο: 'o', χ: 'x', б: 'b', в: 'b', д: 'd' };

/** The text of a box without what does not help (spaces, checks, praise, dashes), with "x" for a capture taken out. */
function clean(text: string): string {
  let s = text
    .normalize('NFC')
    .replace(/^\s*\d+\s*[.)]\s*/, '')
    .replace(/e\.?\s?p\.?$/i, '')
    .replace(/[^\p{L}\p{N}♔-♟]/gu, '');
  if (/^[0oοо]{2,3}$/iu.test(s)) return s.length === 2 ? 'oo' : 'ooo';
  s = s.replace(/[♔♚]/g, 'K').replace(/[♕♛]/g, 'Q').replace(/[♖♜]/g, 'R').replace(/[♗♝]/g, 'B').replace(/[♘♞]/g, 'N').replace(/[♙♟]/g, '');
  // (the first letter stays as it is: it can be a piece in any alphabet)
  return [...s].map((c, i) => (i === 0 && c !== c.toLowerCase() ? c : GREEK_FILES.includes(c) ? 'abcdefgh'[GREEK_FILES.indexOf(c)] : (LOOK_LATIN[c] ?? c))).filter((c) => !/[x×]/i.test(c)).join('');
}

const signs = new Map<string, number>();
function sign(a: string, b: string): number {
  if (a === b) return 0;
  const key = a + b;
  let c = signs.get(key);
  if (c === undefined) {
    const [x, y] = [a.toLowerCase(), b.toLowerCase()];
    c = x === y ? 0.12 : (ALIKE.get(x + y) ?? (/\d/.test(x) === /\d/.test(y) ? 0.9 : 1.1));
    signs.set(key, c);
  }
  return c;
}

/** How far two short texts are from each other. */
function apart(a: string, b: string): number {
  const [n, m] = [a.length, b.length];
  let prev = Array.from({ length: m + 1 }, (_, j) => j * 0.75);
  for (let i = 1; i <= n; i++) {
    const row = [i * 0.75];
    for (let j = 1; j <= m; j++) row[j] = Math.min(prev[j - 1] + sign(a[i - 1], b[j - 1]), prev[j] + 0.75, row[j - 1] + 0.75);
    prev = row;
  }
  return prev[m];
}

/** The most that a box can count against a move: any legal move is possible where nothing can be read. */
const UNREAD = 2.2;
const EMPTY = 1.8;
/** How many games are kept in mind at each box, and where nothing is written. */
const WIDTH = 200;
const OPEN_WIDTH = 500;

class Matcher {
  /** what each move costs in each box */
  private known = new WeakMap<SheetBox, Map<number, number>>();
  private letters: readonly string[];
  constructor(letters: readonly string[]) {
    this.letters = letters;
  }

  /** How far the text of a box is from a legal move; `alone`: no other piece of the kind can go there. */
  private cost(text: string, piece: number, m: number, alone: boolean): number {
    const to = squareName(moveTo(m));
    if (m & F_CASTLE) return Math.min(apart(text, to[0] === 'g' ? 'oo' : 'ooo'), apart(text, this.letters[0] + to) + 0.2);
    const from = squareName(moveFrom(m));
    if (piece === PAWN) {
      const promo = movePromo(m);
      const ends = promo ? [this.letters[6 - promo], ...(promo === 5 ? [''] : [])] : [''];
      return Math.min(
        ...ends.flatMap((e, i) => {
          const late = i * 0.1;
          return from[0] === to[0]
            ? [apart(text, to + e) + late, apart(text, from + to + e) + late]
            : [apart(text, from[0] + to + e) + late, apart(text, from + to + e) + late, apart(text, to + e) + late + 0.35, apart(text, from[0] + to[0] + e) + late + 0.1];
        }),
      );
    }
    const p = this.letters[6 - piece];
    return Math.min(apart(text, p + to) + (alone ? 0 : 0.15), Math.min(apart(text, p + from[0] + to), apart(text, p + from[1] + to), apart(text, p + from + to)) + (alone ? 0.05 : 0));
  }

  /** Every legal move with its distance from the box, the nearest first. */
  rank(box: SheetBox, pos: Position): Array<{ m: number; cost: number }> {
    const legal = pos.legalMoves();
    if (!box.length) return legal.map((m) => ({ m, cost: EMPTY }));
    let known = this.known.get(box);
    if (!known) this.known.set(box, (known = new Map()));
    const kind = (m: number) => ((pos.board[moveFrom(m)] & 7) << 6) | moveTo(m);
    const kinds = new Uint8Array(512);
    for (const m of legal) kinds[kind(m)]++;
    return legal
      .map((m) => {
        const piece = pos.board[moveFrom(m)] & 7;
        const alone = kinds[kind(m)] === 1;
        const key = m * 16 + piece * 2 + (alone ? 1 : 0);
        let cost = known.get(key);
        if (cost === undefined) known.set(key, (cost = Math.min(UNREAD, ...box.map((t, i) => this.cost(t, piece, m, alone) + i * 0.2))));
        return { m, cost };
      })
      .sort((a, b) => a.cost - b.cost);
  }
}

interface Path {
  pos: Position;
  total: number;
  prev: Path | null;
  m: number;
  cost: number;
}

/** The cheapest way through the boxes from `start`; every box gets one legal move, until the game ends. */
function through(match: Matcher, start: Position, boxes: readonly SheetBox[], width: number, fixed?: (i: number) => string | undefined): Path | null {
  let beam: Path[] = [{ pos: start, total: 0, prev: null, m: 0, cost: 0 }];
  let open = 0;
  for (let i = 0; i < boxes.length; i++) {
    const next = new Map<number, Omit<Path, 'pos'> & { prev: Path }>();
    const chosen = fixed?.(i);
    // (where nothing is written every move is kept, until the next boxes tell them apart)
    if (!boxes[i].length && !chosen) open = 2;
    for (const p of beam) {
      const ranked = chosen ? [{ m: p.pos.parseSan(chosen), cost: 0 }].filter((x) => x.m) : match.rank(boxes[i], p.pos);
      const keep = open === 2 || (ranked[0]?.cost ?? 0) > 1 ? ranked.length : 10;
      for (const { m, cost } of ranked.slice(0, keep)) {
        const total = p.total + cost;
        p.pos.makeMove(m);
        const key = p.pos.hashHi * 0x200000 + (p.pos.hashLo >>> 11);
        p.pos.unmakeMove();
        const old = next.get(key);
        if (!old || total < old.total) next.set(key, { total, prev: p, m, cost });
      }
    }
    if (!next.size) break;
    beam = [...next.values()]
      .sort((x, y) => x.total - y.total)
      .slice(0, open > 0 ? OPEN_WIDTH : width)
      .map((n) => {
        const pos = n.prev.pos.clone();
        pos.makeMove(n.m);
        return { ...n, pos };
      });
    open--;
  }
  return beam[0].prev ? beam[0] : null;
}

function steps(end: Path | null): Path[] {
  const out: Path[] = [];
  for (let p = end; p?.prev; p = p.prev) out.unshift(p);
  return out;
}

const RESULTS: Array<[RegExp, string]> = [
  [/^1\s*[-:]\s*0$/, '1-0'],
  [/^0\s*[-:]\s*1$/, '0-1'],
  [/^(1\/2|½|0[.,]5)(\s*[-:]\s*(1\/2|½|0[.,]5))?$/, '1/2-1/2'],
];
export function sheetResult(text: string): string | null {
  const t = text.trim().replace(/[\u2010-\u2015\u2212]/g, '-');
  return RESULTS.find(([re]) => re.test(t))?.[1] ?? null;
}

/**
 * The game of a scoresheet. `input`: White's first move, Black's first move, White's second… `fixed`: moves that the
 * user chose, by their place. The boxes and the letters of an answer can go in again, with one more move chosen.
 */
export function decodeSheet(input: readonly SheetBox[], fixed: Readonly<Record<number, string>> = {}, language?: number): SheetGame {
  const chosen = Object.keys(fixed).map(Number);
  let result: string | null = null;
  let boxes = input.map((b) => b.map((t) => t.trim()).filter(Boolean));
  const end = boxes.findIndex((b) => b.length > 0 && sheetResult(b[0]) !== null);
  if (end >= 0) {
    result = sheetResult(boxes[end][0]);
    boxes = boxes.slice(0, end);
  }
  boxes = Array.from({ length: Math.max(boxes.findLastIndex((b) => b.length > 0), ...chosen, -1) + 1 }, (_, i) => boxes[i] ?? []);
  let texts = boxes.map((b) => [...new Set(b.map(clean).filter(Boolean))]);

  // the language of the pieces: the one whose letters fit the first moves best
  const start = Position.fromFen(START_FEN);
  let letters = language ?? 0;
  if (language === undefined) {
    let best = Infinity;
    LETTERS.forEach((l, i) => {
      const t = through(new Matcher(l), start, texts.slice(0, 30), 8)?.total ?? Infinity;
      if (t < best - 0.01) [letters, best] = [i, t];
    });
  }
  const match = new Matcher(LETTERS[letters]);

  let path = steps(through(match, start, texts, WIDTH, (i) => fixed[i]));
  // the boxes stop fitting the game: was a move left out, or written twice?
  for (let tries = 0; tries < 3; tries++) {
    const at = strays(path, 0.5);
    if (at < 0 || chosen.some((k) => k >= at)) break;
    const from = Math.max(0, at - 3);
    const before = from ? path[from - 1].pos : start;
    const near = texts.slice(from, at + 14);
    // (a box that is thrown away counts like an empty one, unless the one before it says the same)
    const ways = near.slice(0, at - from + 1).flatMap((box, i) => {
      const same = (k: number) => i >= k && near.slice(i, i + k).every((b, j) => b[0] === near[i - k + j][0]);
      return [[from + i, 1, 0, 0], [from + i, 2, 0, 0], [from + i, 0, 1, same(1) ? 0.3 : EMPTY], [from + i, 0, 2, same(2) ? 0.6 : 2 * EMPTY]];
    });
    const edit = (list: readonly SheetBox[], [i, add, drop]: readonly number[]) => [...list.slice(0, i), ...Array.from({ length: add }, () => []), ...list.slice(i + drop)];
    const total = (list: SheetBox[]) => (list.length ? (through(match, before, list, 40)?.total ?? Infinity) : 0);
    const [best] = ways.map((w) => ({ w, cost: total(edit(near, [w[0] - from, w[1], w[2]])) + w[3] })).sort((x, y) => x.cost - y.cost);
    if (best.cost > total(near) - 1) break;
    [boxes, texts] = [edit(boxes, best.w), edit(texts, best.w)];
    path = steps(through(match, start, texts, WIDTH));
  }
  // from here on nothing fits: the rest stays for the player
  const cut = strays(path, 1.2);
  const placed = cut >= 0 ? path.slice(0, cut) : path;

  const moves: SheetMove[] = [];
  let pos = start;
  placed.forEach((p, i) => {
    const { m } = p;
    const san = pos.san(m);
    const ranked = match.rank(texts[i], pos);
    const near = ranked.filter((r) => r.m !== m && r.cost < p.cost + 1.1).slice(0, 5);
    // as near as the chosen one: do the next moves tell them apart?
    const rival = near.find((r) => r.cost < p.cost + 0.2);
    const twin = Boolean(rival) && !fixed[i] && ahead(match, pos, rival!.m, texts.slice(i + 1, i + 9)) + rival!.cost < ahead(match, pos, m, texts.slice(i + 1, i + 9)) + p.cost + 0.5;
    moves.push({ san, written: boxes[i][0] ?? '', doubt: !fixed[i] && (p.cost >= 0.6 || twin), others: near.map((r) => pos.san(r.m)) });
    pos = p.pos;
  });
  return { moves, left: boxes.slice(placed.length).map((b) => b[0] ?? '').filter(Boolean), result, boxes, letters };
}

/** What the next boxes cost after a move. */
function ahead(match: Matcher, pos: Position, m: number, boxes: readonly SheetBox[]): number {
  const p = pos.clone();
  p.makeMove(m);
  return boxes.length ? (through(match, p, boxes, 12)?.total ?? 0) : 0;
}

/** The first of the moves from which on the boxes do not fit the game: they are this far from it (-1: they all fit). */
function strays(path: readonly Path[], far: number): number {
  return path.findIndex((p, i) => {
    const next = path.slice(i, i + 6);
    return p.cost >= far && next.reduce((n, q) => n + q.cost, 0) / Math.max(next.length, 2) >= far;
  });
}

const TAGS = ['Event', 'Site', 'Date', 'Round', 'White', 'Black', 'Result', 'WhiteElo', 'BlackElo'];

/** The game as PGN; what could not be placed stays as a comment after the last move. */
export function sheetPgn(headers: Readonly<Record<string, string>>, sheet: Pick<SheetGame, 'moves' | 'left' | 'result'>, note: (left: string) => string): string {
  const game = new Game();
  for (const t of TAGS) {
    const v = (headers[t] ?? '').replace(/\s+/g, ' ').trim();
    if (v) game.headers[t] = v;
  }
  if (!/^(1-0|0-1|1\/2-1\/2)$/.test(game.headers.Result ?? '')) game.headers.Result = sheet.result ?? '*';
  if (game.headers.Date && !/^[\d?]{4}\.[\d?]{2}\.[\d?]{2}$/.test(game.headers.Date)) delete game.headers.Date;
  for (const k of ['WhiteElo', 'BlackElo']) if (game.headers[k] && !/^\d{3,4}$/.test(game.headers[k])) delete game.headers[k];
  const pos = Position.fromFen(START_FEN);
  let node = game.root;
  for (const { san } of sheet.moves) {
    const m = pos.parseSan(san);
    if (!m) break;
    node = game.addMove(node, m, pos);
    pos.makeMove(m);
  }
  if (sheet.left.length) node.comment = note(sheet.left.join(' '));
  return writeGame(game);
}
