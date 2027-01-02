/**
 * Opening repertoire deviation detection: compares played games against a repertoire
 * database (all mainlines + variations, transposition-aware via 4-field FEN keys),
 * finds the exact first move where a game leaves the repertoire, and merges a new
 * deviating variation back into the repertoire tree.
 */
import { Position, START_FEN, WHITE } from '../chess.ts';
import { Game, type GameNode } from '../game.ts';

export type RepSide = 'white' | 'black';

export interface RepertoirePosition {
  /** Expected SAN moves in the repertoire at this position (deduplicated, repertoire order). */
  expected: string[];
  /** First repertoire game id that contains this position (for 1-click variation merge). */
  repGameId: number;
  /** Full FEN of this repertoire position (from its first occurrence). */
  fen: string;
  /** Minimum ply at which this position appears in the repertoire. */
  ply: number;
}

export interface RepertoireIndex {
  positions: Map<string, RepertoirePosition>;
  detectedSide: RepSide;
  gamesCount: number;
}

export interface GameDeviation {
  /** 1-based half-move (ply) of the deviating move in the played game. */
  ply: number;
  /** Formatted move label of the deviating move, e.g. "4.Bc4" or "2...e6". */
  moveLabel: string;
  /** Which colour played the deviating move. */
  deviator: RepSide;
  /** Expected repertoire move(s) (SAN) at the position before the deviation. */
  expected: string[];
  /** Actual move (SAN) played in the game. */
  played: string;
  /** FEN just before the deviating move. */
  fenBefore: string;
  /** FEN immediately after the deviating move. */
  fenAfter: string;
  /** Formatted moves leading up to the deviation (excluding the deviating move). */
  lineBefore: string;
  /** SAN moves starting with the deviating move (for 1-click addition to the repertoire). */
  continuationSans: string[];
  /** Repertoire game id containing fenBefore, to merge the variation directly in place. */
  repGameId: number;
}

/** Position key ignoring halfmove clock and fullmove counter (transposition-aware). */
export function posKey(fen: string): string {
  const parts = fen.trim().split(/\s+/);
  return parts.length >= 4 ? `${parts[0]} ${parts[1]} ${parts[2]} ${parts[3]}` : fen.trim();
}

function isMistakeNode(n: GameNode): boolean {
  // NAG 2 = ? (mistake), NAG 4 = ?? (blunder)
  return n.nags.includes(2) || n.nags.includes(4);
}

function formatMoveLabel(n: GameNode, game: Game, forceDots: boolean): string {
  const num = n.moveNumber(game.startFullmove, game.startTurn);
  return n.whiteMoved(game.startTurn) ? `${num}.${n.san}` : forceDots ? `${num}...${n.san}` : n.san;
}

/**
 * The player whose games these are, as the name is written in them: the accounts of the user, or the one who plays in
 * most of the games. Empty for a collection of many players, and for a match between two.
 */
export function ownerNames(games: Array<{ white: string; black: string }>, accounts: string[]): string[] {
  const own = new Set(accounts.map((a) => a.trim().toLowerCase()).filter(Boolean));
  const isOwn = (name: string) => own.has(name.trim().toLowerCase());
  const count = new Map<string, number>();
  for (const g of games) for (const name of new Set([g.white, g.black])) if (name && name !== '?') count.set(name, (count.get(name) ?? 0) + 1);
  if (games.filter((g) => isOwn(g.white) || isOwn(g.black)).length > games.length / 2) return [...count.keys()].filter(isOwn);
  const most = [...count].filter(([, n]) => n > games.length / 2).map(([name]) => name);
  return most.length === 1 ? most : [];
}

/**
 * Infers whether a repertoire database is meant for White or Black from headers
 * and branching structure (opponent moves branch more widely than repertoire moves).
 */
export function detectRepertoireSide(
  games: Array<{ game: Game; meta?: { event?: string; white?: string; black?: string } }>,
  positions: Map<string, RepertoirePosition>,
): RepSide {
  let whiteVotes = 0;
  let blackVotes = 0;

  for (const { game, meta } of games) {
    const ev = (meta?.event ?? game.headers.Event ?? '').toLowerCase();
    const w = (meta?.white ?? game.headers.White ?? '').toLowerCase();
    const b = (meta?.black ?? game.headers.Black ?? '').toLowerCase();
    if (/(?<!\p{L})(?:(?:white|blanc|weiß|weiss|blancas)(?!\p{L})|λευκ|бел)/u.test(ev)) whiteVotes += 4;
    if (/(?<!\p{L})(?:(?:black|noir|schwarz|negras)(?!\p{L})|μα[ύυ]ρ|черн|чёрн)/u.test(ev)) blackVotes += 4;
    if (/ρεπερτ|repert/i.test(w) && !/ρεπερτ|repert/i.test(b)) whiteVotes += 3;
    if (/ρεπερτ|repert/i.test(b) && !/ρεπερτ|repert/i.test(w)) blackVotes += 3;
  }

  if (whiteVotes !== blackVotes) return whiteVotes > blackVotes ? 'white' : 'black';

  // Fallback: inspect branching factor. In a White repertoire, White usually plays 1 move
  // while Black has multiple replies; in a Black repertoire, White's moves branch more or ply 0 has a single move from opponent.
  let whiteBranches = 0;
  let blackBranches = 0;
  for (const pos of positions.values()) {
    if (pos.expected.length <= 1) continue;
    const turn = pos.fen.split(/\s+/)[1];
    if (turn === 'w') whiteBranches += pos.expected.length - 1;
    else if (turn === 'b') blackBranches += pos.expected.length - 1;
  }
  if (blackBranches !== whiteBranches) return blackBranches > whiteBranches ? 'white' : 'black';

  // Final tie-breaker: if start position has only 1 White move (e.g. 1. e4) and after it Black has >= 1 reply
  const startEntry = positions.get(posKey(START_FEN));
  if (startEntry && startEntry.expected.length === 1) return 'white';
  return 'white';
}

/**
 * Indexes every position and its expected repertoire moves across all games and variations
 * of a repertoire database.
 */
export function buildRepertoireIndex(
  games: Array<{ id: number; game: Game; meta?: { event?: string; white?: string; black?: string } }>,
): RepertoireIndex {
  const positions = new Map<string, RepertoirePosition>();
  const goodMoves = new Map<string, Set<string>>();
  const allMoves = new Map<string, Set<string>>();

  for (const { id, game } of games) {
    const walk = (n: GameNode): void => {
      if (!n.children.length) return;
      const key = posKey(n.fen);
      let entry = positions.get(key);
      if (!entry) {
        entry = { expected: [], repGameId: id, fen: n.fen, ply: n.ply };
        positions.set(key, entry);
        goodMoves.set(key, new Set());
        allMoves.set(key, new Set());
      } else if (n.ply < entry.ply) {
        entry.ply = n.ply;
      }
      const gSet = goodMoves.get(key)!;
      const aSet = allMoves.get(key)!;
      for (const c of n.children) {
        if (!c.san || c.san === '--') continue;
        aSet.add(c.san);
        if (!isMistakeNode(c)) gSet.add(c.san);
        walk(c);
      }
    };
    walk(game.root);
  }

  for (const [key, entry] of positions) {
    const gSet = goodMoves.get(key)!;
    const aSet = allMoves.get(key)!;
    entry.expected = [...(gSet.size > 0 ? gSet : aSet)];
  }

  const detectedSide = detectRepertoireSide(games, positions);
  return { positions, detectedSide, gamesCount: games.length };
}

/**
 * Finds the exact first mainline move where `game` leaves the repertoire index.
 * Returns `null` if the game never enters the repertoire (or matches fewer than `minMatchPly`
 * plies before diverging), or if it stays inside the repertoire until the end of the book line.
 */
export function findGameDeviation(
  index: RepertoireIndex,
  game: Game,
  opts?: { minMatchPly?: number; maxPly?: number; continuationPlies?: number },
): GameDeviation | null {
  const minMatchPly = Math.max(0, opts?.minMatchPly ?? 2);
  const maxPly = Math.max(1, opts?.maxPly ?? 60);
  const continuationPlies = Math.max(1, Math.min(12, opts?.continuationPlies ?? 4));

  const main = game.mainline();
  if (!main.length) return null;

  let cur: GameNode = game.root;
  let matchedPlies = 0;
  const lineParts: string[] = [];

  for (let i = 0; i < main.length && i < maxPly; i++) {
    const next = main[i];
    if (!next.san || next.san === '--') break;
    const entry = index.positions.get(posKey(cur.fen));
    if (!entry || !entry.expected.length) {
      // Reached the end of our repertoire book (or never started in it) without a deviation.
      return null;
    }

    if (entry.expected.includes(next.san)) {
      matchedPlies++;
      lineParts.push(formatMoveLabel(next, game, lineParts.length === 0));
      cur = next;
      continue;
    }

    // Found a move not in the repertoire at a position covered by the repertoire!
    if (matchedPlies < minMatchPly) return null;

    const posBefore = Position.fromFen(cur.fen);
    const deviator: RepSide = posBefore.turn === WHITE ? 'white' : 'black';
    const continuationSans: string[] = [];
    for (let j = i; j < main.length && continuationSans.length < continuationPlies; j++) {
      const m = main[j];
      if (!m.san || m.san === '--') break;
      continuationSans.push(m.san);
    }

    return {
      ply: next.ply,
      moveLabel: formatMoveLabel(next, game, true),
      deviator,
      expected: entry.expected,
      played: next.san,
      fenBefore: cur.fen,
      fenAfter: next.fen,
      lineBefore: lineParts.join(' '),
      continuationSans,
      repGameId: entry.repGameId,
    };
  }

  return null;
}

/**
 * Merges a deviating move sequence (`sans`) into an existing repertoire `Game` at the first node
 * matching `fenBefore`, preserving all existing lines and adding the deviation as a variation.
 */
export function addDeviationToGame(repGame: Game, fenBefore: string, sans: string[]): boolean {
  if (!sans.length) return false;
  const targetKey = posKey(fenBefore);
  let anchor: GameNode | null = null;

  const find = (n: GameNode): void => {
    if (anchor) return;
    if (posKey(n.fen) === targetKey) {
      anchor = n;
      return;
    }
    for (const c of n.children) find(c);
  };
  find(repGame.root);
  if (!anchor) return false;

  let cur: GameNode = anchor;
  let pos = Position.fromFen(cur.fen);
  let addedAny = false;
  for (const san of sans) {
    const move = pos.parseSan(san);
    if (!move) break;
    const existed = cur.children.some((c) => c.move === move);
    cur = repGame.addMove(cur, move, pos);
    pos.makeMove(move);
    if (!existed) addedAny = true;
  }
  return addedAny || cur !== anchor;
}
