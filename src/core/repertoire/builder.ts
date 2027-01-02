/**
 * Elo-Scaled 6-Signal Repertoire Builder (pure core module).
 * - Phase 1 outputs clean, tournament-grade opening trees: deep verified main lines, multi-move sub-variations,
 *   and accurate NAGs (=, ⩲, ⩱, ±, ∓, ?, ?!, !, and strict non-obvious □) with zero robotic template prose.
 * - `facts.ts` and `audit.ts` remain intact as board-verified inputs & anti-hallucination verifier for Phase 2 LLM notes.
 * - Targeted Stockfish `searchmoves` safety gate ensures popular Explorer/DB/Leela/Specialist theory moves
 *   are evaluated accurately rather than blindly dropped for being #4-#5 by 10cp.
 * - Mistake punishments run 2-4 ply quiescence until tactically settled; low-Elo opponent blunders are demoted
 *   to punishment sidelines so the sound main move remains the chapter mainline.
 * - The lines are for the one who plays our side: a line does not end while our side is worse, and the sign at its end comes
 *   from a longer search and is meant for people of this level.
 */
import { BLACK, F_CAPTURE, Position, START_FEN, WHITE, moveFrom, moveTo } from '../chess.ts';
import { Game, type GameNode, type Shape } from '../game.ts';
import { normalizeSearchText } from '../otb.ts';
import { writeGame } from '../pgn.ts';
import { verifyAnnotationAtNode } from './audit.ts';
import { isPositionUnsettled } from './facts.ts';
import {
  combineOpponentDistribution,
  endsWorse,
  evalToCp,
  lineEndNag,
  scoreCandidateMoves,
  type OpponentReply,
  type Outlook,
} from './scoring.ts';
import { specialistMoveBonus } from './specialists.ts';
import {
  presetForElo,
  type RepertoireBuildRequest,
  type RepertoireBuildResult,
  type RepertoireChapter,
  type RepertoireSide,
  type RepertoireStyle,
  type ScoredCandidate,
  type SignalStockfish,
} from './types.ts';

export interface OpeningCatalogEntry {
  eco: string;
  name: string;
  pgn: string;
  movesSan: string[];
  fen: string;
}

/** Parse a PGN-like move sequence ("1. e4 e5 2. Nf3 Nc6 3. Bb5 Nge7") into verified SAN moves + final FEN. */
export function parseOpeningMoves(pgnMoves: string, startFen = START_FEN): { movesSan: string[]; fen: string } {
  const pos = Position.fromFen(startFen);
  const movesSan: string[] = [];
  const tokens = pgnMoves
    .replace(/\{[^}]*\}/g, ' ')
    .replace(/\([^)]*\)/g, ' ')
    .split(/\s+/)
    .filter(Boolean);
  for (const raw of tokens) {
    if (/^\d+\.+$/.test(raw) || raw === '*' || raw === '1-0' || raw === '0-1' || raw === '1/2-1/2') continue;
    const clean = raw.replace(/^\d+\.+/, '').replace(/[!?]+$/, '');
    if (!clean) continue;
    const m = pos.parseSan(clean) || pos.parseUci(clean);
    if (!m) break;
    movesSan.push(pos.san(m));
    pos.makeMove(m);
  }
  return { movesSan, fen: pos.fen() };
}

/** Words around the name of an opening that say nothing about it ("against the London", "a repertoire for Black"). */
const NOISE = /^(?:the|an?|my|for|with|as|of|on|to|vs|versus|against|repertoire|response|reply|white|black|main|line|theory)$/;
/** What kind of opening it is. People mix these up: "French Opening", "Pirc System". */
const KIND = /^(?:opening|defense|game|variation|system|attack)$/;

/**
 * Other names, and names that more than one opening has: what people mean by them.
 * Compared with the words as `openingWords` writes them (no accents, no apostrophes, no "s" at the end).
 */
const OTHER_NAMES: ReadonlyArray<[RegExp, string]> = [
  [/\bqgd\b/, 'queen gambit declined'],
  [/\bqga\b/, 'queen gambit accepted'],
  [/\bqid\b/, 'queen indian defense'],
  [/\bnid\b|^nimzo(?: defense)?$/, 'nimzo indian defense'],
  [/\bkid\b|^king indian$/, 'king indian defense'],
  [/\bkia\b/, 'king indian attack'],
  [/\bpetroff\b|\brussian(?: game| defense)?\b/, 'petrov defense'],
  [/\bspanish(?: game| opening)?$/, 'ruy lopez'],
  [/^berlin(?: defense| wall)?$/, 'ruy lopez berlin defense'],
  [/^marshall(?: attack| gambit)?$/, 'ruy lopez marshall attack'],
  [/^two knight(?: defense)?$/, 'italian game two knight defense'],
  [/\bblackburne shilling(?: gambit| trap)?\b/, 'blackburne kostic gambit'],
  [/^damiano(?: defense)?$/, 'king pawn game damiano defense'],
  [/\bcenter counter(?: defense| game)?\b/, 'scandinavian defense'],
  [/^(?:alapin|c3 sicilian)(?: variation)?$/, 'sicilian alapin'],
  [/^rossolimo(?: variation| attack)?$/, 'sicilian rossolimo'],
  [/^sveshnikov(?: variation)?$/, 'sicilian sveshnikov'],
  [/^anti sicilian$/, 'sicilian defense'],
  [/\bfantasy(?: variation)?\b/, 'caro kann maroczy'],
  [/\bjobava(?: london)?(?: system)?\b/, 'rapport jobava system'],
  [/^london(?: system)?$/, 'queen pawn accelerated london system'],
  [/^chigorin(?: defense)?$/, 'queen gambit declined chigorin defense'],
  [/\bvolga(?: gambit)?\b/, 'benko gambit'],
  [/\bgruenfeld\b/, 'grunfeld'],
  [/^(?:nimzowitsch )?larsen(?: opening| attack)?$/, 'nimzo larsen attack'],
  [/^(?:orangutan|sokolsky)(?: opening)?$/, 'polish opening'],
];

const openingWords = (text: string): string[] =>
  normalizeSearchText(text)
    .replace(/['\u2019`\u00b4]/g, '')
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean)
    .map((w) => (w === 'defence' ? 'defense' : w === 'centre' ? 'center' : w.length > 3 && !w.endsWith('ss') ? w.replace(/s$/, '') : w));

interface OpeningRow {
  eco: string;
  name: string;
  pgn: string;
  plies: number;
  /** the words of the name, each with its part ("Sicilian Defense: Najdorf Variation, English Attack" has three) */
  words: string[];
  part: number[];
}

let rowsOf: { tsv: string; rows: OpeningRow[] } | null = null;
function openingRows(tsv: string): OpeningRow[] {
  if (rowsOf?.tsv !== tsv) {
    const rows = tsv.split(/\r?\n/).slice(1).flatMap((line) => {
      const [eco, name, pgn] = line.split('\t');
      if (!eco || !name || !pgn) return [];
      const parts = name.split(/[:,]/).map(openingWords);
      const plies = pgn.split(/\s+/).filter((t) => !/^\d+\.+$/.test(t)).length;
      return [{ eco, name, pgn, plies, words: parts.flat(), part: parts.flatMap((words, i) => words.map(() => i)) }];
    });
    rowsOf = { tsv, rows };
  }
  return rowsOf.rows;
}

/** The openings that have all these words in their name, first those whose name says nothing more. */
function openingsNamed(rows: OpeningRow[], asked: string[]): OpeningRow[] {
  const found: Array<{ row: OpeningRow; begun: number; rest: number }> = [];
  for (const row of rows) {
    // a word that is only the beginning of the one in the name ("Scandi", or still being typed)
    let begun = 0;
    const at = asked.map((word) => {
      const whole = row.words.indexOf(word);
      if (whole >= 0) return whole;
      begun = 1;
      return row.words.findIndex((w) => w.startsWith(word));
    });
    if (!asked.length || at.includes(-1)) continue;
    // "Najdorf" is the Sicilian Najdorf, not a line inside it. "Dragon" is not the Accelerated one, but "Caro" is the Caro-Kann
    const parts = new Set(at.map((i) => row.part[i]));
    const last = Math.max(...parts);
    const opens = at.every((i, k) => i === k);
    let rest = 0.4 * (last + 1 - parts.size);
    row.words.forEach((w, i) => {
      if (asked.includes(w) || at.includes(i) || KIND.test(w) || (row.part[i] < last && !parts.has(row.part[i]))) return;
      rest += opens && !row.part[i] ? 0.3 : /gambit$/.test(w) ? 0.5 : 1;
    });
    found.push({ row, begun, rest });
  }
  return found.sort((a, b) => a.begun - b.begun || a.rest - b.rest || a.row.plies - b.row.plies).map((f) => f.row);
}

/** Search `openings.tsv` entries by name, ECO code, or moves written in any way ("1.e4 c5", "e4 c5", "1. e4 c5"). */
export function searchOpeningsTsv(tsv: string, query: string, limit = 15): OpeningCatalogEntry[] {
  const rows = openingRows(tsv);
  const q = query.trim().toLowerCase();
  const tokens = query.trim().split(/\s+/).filter((t) => !NOISE.test(t.toLowerCase()));
  const named = tokens.some((t) => t.length > 3 && !/\d/.test(t) && !/^[O0o-]+$/.test(t));
  const moves = named ? [] : parseOpeningMoves(tokens.join(' ')).movesSan;
  const found: OpeningRow[] = [];
  if (!q) found.push(...rows.slice(0, limit));
  else if (moves.length) {
    // moves: first the openings they have reached, the longest line first, then the ones that go on from there
    const played = moves.map((san, i) => (i % 2 ? san : `${i / 2 + 1}. ${san}`)).join(' ');
    found.push(...rows.filter((r) => played === r.pgn || played.startsWith(`${r.pgn} `)).sort((a, b) => b.plies - a.plies));
    found.push(...rows.filter((r) => r.pgn.startsWith(`${played} `)).sort((a, b) => a.name.length - b.name.length));
  } else if (/^[a-e]\d{1,2}$/.test(q)) found.push(...rows.filter((r) => r.eco.toLowerCase().startsWith(q)).sort((a, b) => a.plies - b.plies));
  else {
    const asked = openingWords(query);
    const plain = asked.filter((w) => !NOISE.test(w));
    const meant = OTHER_NAMES.reduce((text, [name, means]) => text.replace(name, means), plain.join(' ')).split(' ');
    const names = [...(meant.join(' ') === plain.join(' ') ? [] : [meant]), asked];
    // nothing yet: without the words of the sentence and the moves, then without "opening", "defense", "system"
    const bare = plain.filter((w) => !/\d/.test(w));
    if (bare.some((w) => !KIND.test(w))) names.push(bare, ...[bare, meant].map((words) => words.filter((w) => !KIND.test(w))));
    for (const words of names) if (!found.length || words === asked) found.push(...openingsNamed(rows, words));
    if (found.length < limit) found.push(...rows.filter((r) => r.pgn.toLowerCase().includes(q)));
  }
  return [...new Set(found)].slice(0, limit).map(({ eco, name, pgn }) => ({ eco, name, pgn, ...parseOpeningMoves(pgn) }));
}

interface TreeNode {
  fen: string;
  plyFromRoot: number;
  reachProb: number;
  uci?: string;
  san?: string;
  /** whether this move was made by our side */
  isOurs?: boolean;
  chosen?: ScoredCandidate;
  replyMeta?: OpponentReply;
  oppMistake?: 'dubious' | 'mistake';
  children: TreeNode[];
  /** where a line ends: how our side stands there */
  end?: Outlook;
  /** a line that ends here because the same position goes on elsewhere in the chapter */
  transposes?: boolean;
}

const PIECE_VAL = [0, 1, 3, 3, 5, 9, 100];
/** Minimum plies between two □ ($7) NAGs along the same tactical sequence (never back-to-back □). */
const ONLY_MOVE_COOLDOWN_PLIES = 6;

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) {
    const err = new Error('Aborted');
    err.name = 'AbortError';
    throw err;
  }
}

function fen4(fen: string): string {
  return fen.split(/\s+/).slice(0, 4).join(' ');
}

function parseSqUci(uci?: string): number {
  if (!uci || uci.length < 4) return -1;
  return ((Number(uci[3]) - 1) << 4) | (uci.charCodeAt(2) - 97);
}

function isObviousCaptureMove(pos: Position, move: number, lastOppUci?: string): boolean {
  if (!(move & F_CAPTURE)) return false;
  const to = moveTo(move);
  if (to === parseSqUci(lastOppUci)) return true;
  const movedVal = PIECE_VAL[pos.board[moveFrom(move)] & 7] ?? 0;
  const capVal = PIECE_VAL[pos.board[to] & 7] ?? 0;
  return movedVal <= 1 || capVal >= movedVal;
}

function styleLabel(style: RepertoireStyle, lang: 'el' | 'en'): string {
  const labels: Record<RepertoireStyle, { el: string; en: string }> = {
    solid: { el: 'Συμπαγές', en: 'Solid' },
    aggressive: { el: 'Επιθετικό', en: 'Aggressive' },
    simple: { el: 'Πρακτικό', en: 'Practical' },
    gm: { el: 'GM', en: 'GM' },
  };
  return labels[style][lang];
}

/**
 * Clean Phase 1 annotation for our move: accurate NAGs and optional verified red trap arrow,
 * with zero robotic template prose (natural human explanations belong to optional Phase 2 AI Coach notes).
 */
function annotateOurMoveClean(
  node: TreeNode,
  side: RepertoireSide,
  elo: number,
  lang: 'el' | 'en',
  isLeaf: boolean,
  parentWasMistake: boolean,
  ply: number,
  lastOnlyMovePly: number,
): { nags: number[]; shapes: Shape[]; comment: string; emittedOnlyMove: boolean } {
  const c = node.chosen;
  const nags: number[] = [];
  const shapes: Shape[] = [];
  let emittedOnlyMove = false;
  let comment = '';

  if (c) {
    // Strict □ ($7): only when Stockfish gap >= 120cp, non-obvious capture, low human prior (<35%), AND outside cooldown
    if (c.isOnlyMove && !c.isRecapture && ply - lastOnlyMovePly >= ONLY_MOVE_COOLDOWN_PLIES) {
      nags.push(7); // □
      emittedOnlyMove = true;
    } else if (parentWasMistake) {
      nags.push(1); // !
    }

    // Subtle verified red trap arrow when a popular opponent reply is a confirmed blunder
    if (c.trap) {
      const posAfter = Position.fromFen(node.fen);
      const trapMove = posAfter.parseUci(c.trap.replyUci);
      if (trapMove && posAfter.parseSan(c.trap.replySan)) {
        shapes.push({ color: 'R', from: moveFrom(trapMove), to: moveTo(trapMove) });
      }
    }

    // Clean leaf evaluation NAG (=, ⩲, ⩱, ±, ∓, ∞)
    if (node.transposes) {
      comment = lang === 'el' ? 'Μεταπίπτει σε άλλη γραμμή του κεφαλαίου.' : 'Transposes to another line of this chapter.';
    } else if (isLeaf) {
      const evalNag = lineEndNag(node.end ?? { cp: c.evalCp, sharpness: c.sharpness }, side, elo);
      if (evalNag) nags.push(evalNag);
    }
  }

  return { nags, shapes, comment, emittedOnlyMove };
}

/**
 * Runtime Board-Verification Safety Gate: verifies comments, NAGs, and shapes against `verifyAnnotationAtNode`.
 */
function applyVerifiedAnnotation(
  node: GameNode,
  fenBefore: string,
  moveUci: string,
  prevMoveUci: string | undefined,
  nags: number[],
  shapes: Shape[],
  comment: string,
  stats: { auditStripped: number },
): void {
  const cleanNags = [...nags];
  const cleanShapes: Shape[] = [];
  for (const s of shapes) {
    const si = verifyAnnotationAtNode({
      fenBefore,
      moveUci,
      fenAfter: node.fen,
      ply: node.ply,
      san: node.san,
      prevMoveUci,
      comment: '',
      nags: [],
      shapes: [s],
    });
    if (si.length === 0) cleanShapes.push(s);
    else stats.auditStripped++;
  }

  let cleanComment = comment.trim();
  if (cleanComment) {
    const ci = verifyAnnotationAtNode({
      fenBefore,
      moveUci,
      fenAfter: node.fen,
      ply: node.ply,
      san: node.san,
      prevMoveUci,
      comment: cleanComment,
      nags: [],
      shapes: [],
    });
    if (ci.length > 0) {
      cleanComment = '';
      stats.auditStripped++;
    }
  }

  const check = verifyAnnotationAtNode({
    fenBefore,
    moveUci,
    fenAfter: node.fen,
    ply: node.ply,
    san: node.san,
    prevMoveUci,
    comment: cleanComment,
    nags: cleanNags,
    shapes: cleanShapes,
  });

  for (const iss of check) {
    if (iss.code === 'recapture_only_move') {
      const idx = cleanNags.indexOf(7);
      if (idx >= 0) {
        cleanNags.splice(idx, 1);
        stats.auditStripped++;
      }
    }
  }

  if (cleanNags.length) node.nags.push(...cleanNags);
  if (cleanShapes.length) node.shapes.push(...cleanShapes);
  if (cleanComment) node.comment = cleanComment;
}

/** Remove unanswered opponent-turn leaf nodes so every repertoire line ends cleanly on our move. */
function pruneUnansweredOpponentLeaves(node: TreeNode, isChapterRoot: boolean): void {
  for (const ch of node.children) pruneUnansweredOpponentLeaves(ch, false);
  if (!isChapterRoot) {
    node.children = node.children.filter((ch) => ch.isOurs || ch.children.length > 0);
  }
}

/** Copy a TreeNode subtree into a Game starting at `parent` with clean, verified NAGs, refutation comments & trap arrows. */
function populateGameTree(
  game: Game,
  parent: GameNode,
  tree: TreeNode,
  side: RepertoireSide,
  elo: number,
  lang: 'el' | 'en',
  lastOnlyMovePly: number,
  mistakeOriginFen: string | undefined,
  stats: { lines: number; positions: number; maxFullMove: number; auditStripped: number },
): void {
  if (!tree.children.length) {
    stats.lines++;
    const full = Math.ceil(parent.ply / 2);
    if (full > stats.maxFullMove) stats.maxFullMove = full;
    return;
  }

  for (let i = 0; i < tree.children.length; i++) {
    const child = tree.children[i];
    if (!child.uci) continue;
    const pos = parent.position();
    const m = pos.parseUci(child.uci);
    if (!m) continue;
    const node = game.addMove(parent, m, pos);
    stats.positions++;
    const isLeaf = child.children.length === 0;
    let nextOnlyMovePly = lastOnlyMovePly;
    const nextMistakeOrigin = child.oppMistake === 'mistake' ? parent.fen : mistakeOriginFen;

    if (child.isOurs) {
      const ann = annotateOurMoveClean(
        child,
        side,
        elo,
        lang,
        isLeaf,
        tree.oppMistake === 'mistake',
        node.ply,
        lastOnlyMovePly,
      );
      if (ann.emittedOnlyMove) nextOnlyMovePly = node.ply;
      applyVerifiedAnnotation(node, parent.fen, child.uci, tree.uci, ann.nags, ann.shapes, ann.comment, stats);
    } else {
      const oppNags: number[] = [];
      if (child.oppMistake === 'mistake') oppNags.push(2);
      else if (child.oppMistake === 'dubious') oppNags.push(6);
      applyVerifiedAnnotation(node, parent.fen, child.uci, tree.uci, oppNags, [], '', stats);
    }

    populateGameTree(game, node, child, side, elo, lang, nextOnlyMovePly, nextMistakeOrigin, stats);
  }
}

/** Format a sequence of moves from their exact `fenBefore` fullmove & turn (e.g. "3. e3 c5 4. c3" or "4... a6"). */
export function formatMovePath(steps: Array<{ fenBefore: string; san: string }>): string {
  const parts: string[] = [];
  let prevWasWhite = false;
  for (let i = 0; i < steps.length; i++) {
    const { fenBefore, san } = steps[i];
    const fenParts = fenBefore.split(' ');
    const isBlack = fenParts[1] === 'b';
    const full = Number(fenParts[5]) || 1;
    if (!isBlack) {
      parts.push(`${full}. ${san}`);
      prevWasWhite = true;
    } else {
      parts.push(i === 0 || !prevWasWhite ? `${full}... ${san}` : san);
      prevWasWhite = false;
    }
  }
  return parts.join(' ');
}

/**
 * Allocate total position budget across chapters proportionally to `reachProb^0.55`,
 * guaranteeing every chapter (and every sideline branch) a sensible floor while giving major systems the deepest trees.
 */
export function allocateChapterBudgets(
  items: Array<{ reachProb: number; isSidelines: boolean; branchCount: number }>,
  totalBudget: number,
): number[] {
  if (!items.length) return [];
  const safeTotal = Math.max(items.length * 3, Math.round(totalBudget));
  const rawFloors = items.map((x) => (x.isSidelines ? Math.max(6, x.branchCount * 3) : 8));
  const floorSum = rawFloors.reduce((s, v) => s + v, 0);
  const floors =
    floorSum <= safeTotal
      ? rawFloors
      : rawFloors.map((f) => Math.max(2, Math.floor((f / floorSum) * safeTotal)));

  const usedFloors = floors.reduce((s, v) => s + v, 0);
  const remaining = Math.max(0, safeTotal - usedFloors);
  const weights = items.map((x) => Math.pow(Math.max(0.02, x.reachProb), 0.55));
  const weightSum = weights.reduce((s, v) => s + v, 0) || 1;

  return floors.map((fl, i) => fl + Math.round(remaining * (weights[i] / weightSum)));
}

/**
 * Main entry point: builds an Elo-scaled, deep, style-aware, verified opening repertoire (clean PGN + NAGs).
 */
export async function buildRepertoire(req: RepertoireBuildRequest): Promise<RepertoireBuildResult> {
  throwIfAborted(req.signal);
  const lang = req.lang ?? 'el';
  const isTournament = req.depthMode === 'tournament';
  const preset = presetForElo(req.elo, req.depthMode ?? 'standard');
  const extraFullMoves = Math.max(2, Math.min(28, req.maxExtraFullMoves ?? preset.extraFullMoves));
  const maxPlyFromRoot = extraFullMoves * 2;
  const ourColor = req.side === 'white' ? WHITE : BLACK;

  // 1. Resolve opening root position & moves
  let rootMovesSan: string[] = [];
  let rootFen = START_FEN;
  if (req.rootMovesSan && req.rootMovesSan.length) {
    const p = Position.fromFen(START_FEN);
    for (const raw of req.rootMovesSan) {
      const m = p.parseSan(raw) || p.parseUci(raw);
      if (!m) break;
      rootMovesSan.push(p.san(m));
      p.makeMove(m);
    }
    rootFen = p.fen();
  } else if (req.rootFen) {
    rootFen = Position.fromFen(req.rootFen).fen();
  }

  const rootPos = Position.fromFen(rootFen);
  const specialists = req.specialists ?? [];
  const selectedNames = req.selectedSpecialists?.length ? req.selectedSpecialists : specialists.map((s) => s.name);
  const rootSpecBonus = specialistMoveBonus(specialists, selectedNames);

  const signalsUsedSet = new Set<string>(['board-facts']);
  const rootNode: TreeNode = { fen: rootFen, plyFromRoot: 0, reachProb: 1, children: [] };

  // Transposition-consistent caches + in-flight deduplication so parallel chapters share evaluations cleanly
  const ourDecisionCache = new Map<string, ScoredCandidate>();
  const ourDecisionPending = new Map<string, Promise<ScoredCandidate | null>>();
  const oppReplyCache = new Map<string, OpponentReply[]>();
  const oppReplyPending = new Map<string, Promise<OpponentReply[]>>();

  /** Evaluate one position on our turn with targeted Stockfish searchmoves & full human-prior check for strict □. */
  const chooseOurMove = async (node: TreeNode, isRootLevel: boolean, lastOppUci?: string): Promise<TreeNode | null> => {
    throwIfAborted(req.signal);
    const pos = Position.fromFen(node.fen);
    const legal = pos.legalMoves();
    if (!legal.length) return null;

    // Trivial forced single legal move (0ms, 0 engine calls)
    if (legal.length === 1) {
      const uci = pos.moveToUci(legal[0]);
      const san = pos.san(legal[0]);
      pos.makeMove(legal[0]);
      const child: TreeNode = {
        fen: pos.fen(),
        plyFromRoot: node.plyFromRoot + 1,
        reachProb: node.reachProb,
        uci,
        san,
        isOurs: true,
        chosen: {
          uci,
          san,
          totalScore: 1,
          safetyCpLoss: 0,
          evalCp: null,
          evalMate: null,
          practicalScore: 0.5,
          naturalness: 1,
          sharpness: 0.4,
          styleScore: 0.5,
          specialistScore: 0,
          wdl: null,
          explorerFreq: 0,
          explorerScore: null,
          humanProb: 1,
          dbCount: 0,
          specialistCount: 0,
          isOnlyMove: false,
          isRecapture: Boolean(legal[0] & F_CAPTURE),
        },
        children: [],
      };
      node.children.push(child);
      return child;
    }

    const key = fen4(node.fen);
    let best: ScoredCandidate | null | undefined = ourDecisionCache.get(key);

    if (!best) {
      let pending = ourDecisionPending.get(key);
      if (!pending) {
        pending = (async (): Promise<ScoredCandidate | null> => {
          const specsForNode = node.plyFromRoot <= 4 ? selectedNames : [];
          // Local reference DB first (sub-ms SQLite): when rich, skip slow online Lichess Explorer HTTP calls!
          const dbTree = req.signals.refTree
            ? await req.signals.refTree(node.fen, specsForNode, req.signal).catch(() => null)
            : null;
          throwIfAborted(req.signal);
          const dbRichEnough = Boolean(dbTree && dbTree.total >= (isRootLevel ? 100 : 35));
          const useExpHere = Boolean(req.signals.explorer) && node.plyFromRoot <= 14 && !dbRichEnough;
          // Wider MultiPV at opening crossroads so valid theoretical moves are evaluated directly
          const sfMultiPv = node.plyFromRoot <= 6 ? 5 : 4;

          // Stage 1: Stockfish MultiPV + Explorer (only if local DB did not already cover this position)
          const [explorer, rawStockfish] = await Promise.all([
            useExpHere ? req.signals.explorer!(node.fen, req.elo, req.signal).catch(() => null) : Promise.resolve(null),
            req.signals.stockfish ? req.signals.stockfish(node.fen, sfMultiPv, req.signal).catch(() => null) : Promise.resolve(null),
          ]);
          throwIfAborted(req.signal);

          if (explorer && explorer.total > 0) signalsUsedSet.add('lichess-explorer');
          if (rawStockfish && rawStockfish.lines.length > 0) signalsUsedSet.add('stockfish');
          if (dbTree && dbTree.total > 0) signalsUsedSet.add('reference-db');

          let sfGap = 0;
          let topSfUci: string | undefined;
          if (rawStockfish && rawStockfish.lines.length >= 2) {
            const sortedSf = [...rawStockfish.lines].sort((a, b) => evalToCp(b.cp, b.mate) - evalToCp(a.cp, a.mate));
            sfGap = evalToCp(sortedSf[0].cp, sortedSf[0].mate) - evalToCp(sortedSf[1].cp, sortedSf[1].mate);
            topSfUci = sortedSf[0].uci;
          } else if (rawStockfish?.lines.length === 1) {
            topSfUci = rawStockfish.lines[0].uci;
          }

          const isGenuineChoicePoint = !rawStockfish || rawStockfish.lines.length < 2 || sfGap < 50 || isRootLevel;

          // NEVER skip human-prior check when sfGap >= 120 on a non-obvious move so strict □ (<35% prior) is accurate!
          const topSfMove = topSfUci ? pos.parseUci(topSfUci) : 0;
          const topExpFreq = topSfUci ? (explorer?.moves.find((m) => m.uci === topSfUci)?.freq ?? 0) : 0;
          const topDbFreq =
            topSfUci && dbTree && dbTree.total > 0
              ? (dbTree.moves.find((m) => m.uci === topSfUci)?.count ?? 0) / dbTree.total
              : 0;
          const needOnlyMoveHumanCheck =
            sfGap >= 120 &&
            topSfMove !== 0 &&
            !isObviousCaptureMove(pos, topSfMove, lastOppUci) &&
            !((explorer?.total ?? 0) >= 20 && topExpFreq >= 0.35) &&
            !((dbTree?.total ?? 0) >= 20 && topDbFreq >= 0.35);

          // Stage 2: Leela at genuine choice points (or as fallback intuition check when Maia unavailable) + Maia
          const needLeela = Boolean(req.signals.leela) && (isGenuineChoicePoint || (needOnlyMoveHumanCheck && !req.signals.human));
          const needHuman =
            Boolean(req.signals.human) &&
            (needOnlyMoveHumanCheck ||
              (isGenuineChoicePoint && (req.elo <= 1850 || !req.signals.leela) && (explorer?.total ?? 0) < 120 && (dbTree?.total ?? 0) < 120));

          const [leela, human] = await Promise.all([
            needLeela ? req.signals.leela!(node.fen, req.signal).catch(() => null) : Promise.resolve(null),
            needHuman ? req.signals.human!(node.fen, req.elo, req.elo, req.signal).catch(() => null) : Promise.resolve(null),
          ]);
          throwIfAborted(req.signal);

          if (leela && leela.moves.length > 0) signalsUsedSet.add('leela');
          if (human && human.source !== 'none' && human.moves.length > 0) signalsUsedSet.add(human.source);

          // Stage 2b: Targeted Stockfish `searchmoves` Safety Gate for popular Explorer/DB/Leela/Specialist moves
          // that happened to fall just outside MultiPV (so solid 0.10-pawn theory moves are never blindly dropped!)
          let stockfish: SignalStockfish | null = rawStockfish;
          if (stockfish && stockfish.lines.length > 0 && req.signals.stockfish) {
            const covered = new Set(stockfish.lines.map((l) => l.uci));
            const legalSet = new Set(legal.map((m) => pos.moveToUci(m)));
            const missing = new Set<string>();
            const consider = (uci: string) => {
              if (missing.size < 4 && legalSet.has(uci) && !covered.has(uci)) missing.add(uci);
            };
            if (explorer && explorer.total >= 15) {
              for (const m of explorer.moves.slice(0, 4)) if (m.freq >= 0.08 && m.total >= 10) consider(m.uci);
            }
            if (dbTree && dbTree.total >= 10) {
              for (const m of dbTree.moves.slice(0, 4)) {
                if ((m.count >= 5 && m.count / dbTree.total >= 0.08) || (m.specialistCount ?? 0) >= 2) consider(m.uci);
              }
            }
            if (leela) {
              for (const m of leela.moves.slice(0, 4)) if (m.p >= 0.12) consider(m.uci);
            }
            if (isRootLevel) {
              for (const [uci, sp] of rootSpecBonus) if (sp.weight >= 0.25) consider(uci);
            }
            if (missing.size > 0) {
              const targets = [...missing];
              const extra = await req.signals.stockfish(node.fen, targets.length, req.signal, targets).catch(() => null);
              throwIfAborted(req.signal);
              if (extra?.lines.length) {
                const mergedLines = [...stockfish.lines];
                for (const l of extra.lines) {
                  if (missing.has(l.uci) && !covered.has(l.uci)) {
                    covered.add(l.uci);
                    mergedLines.push(l);
                  }
                }
                stockfish = { lines: mergedLines };
              }
            }
          }

          const ranked = scoreCandidateMoves({
            fen: node.fen,
            elo: req.elo,
            style: req.style,
            preset,
            explorer,
            human,
            leela,
            stockfish,
            dbTree,
            specialistBonus: isRootLevel ? rootSpecBonus : undefined,
            lastOppUci,
          });
          const picked = ranked[0] ?? null;
          if (picked) ourDecisionCache.set(key, picked);
          return picked;
        })();
        ourDecisionPending.set(key, pending);
        try {
          best = await pending;
        } finally {
          ourDecisionPending.delete(key);
        }
      } else {
        best = await pending;
      }
      if (!best) return null;
    }

    const m = pos.parseUci(best.uci);
    if (!m) return null;
    // Recompute branch-local recapture flag without altering the transposition-consistent move choice
    const branchRecapture = Boolean(m & F_CAPTURE) && moveTo(m) === parseSqUci(lastOppUci);
    const branchObviousCap = isObviousCaptureMove(pos, m, lastOppUci);
    const chosenForBranch: ScoredCandidate = {
      ...best,
      isRecapture: branchRecapture,
      isOnlyMove: best.isOnlyMove && !branchObviousCap,
    };

    pos.makeMove(m);
    const child: TreeNode = {
      fen: pos.fen(),
      plyFromRoot: node.plyFromRoot + 1,
      reachProb: node.reachProb,
      uci: best.uci,
      san: best.san,
      isOurs: true,
      chosen: chosenForBranch,
      children: [],
    };
    node.children.push(child);
    return child;
  };

  // Helper to get ranked opponent replies at an opponent-turn node (cached by FEN)
  const getOpponentReplies = async (node: TreeNode, isChapterSplit: boolean, maxRepliesOverride?: number): Promise<OpponentReply[]> => {
    throwIfAborted(req.signal);
    const pos = Position.fromFen(node.fen);
    if (!pos.legalMoves().length) return [];

    const cacheKey = `${fen4(node.fen)}|${isChapterSplit ? 'root' : 'sub'}|${maxRepliesOverride ?? ''}`;
    const hit = oppReplyCache.get(cacheKey);
    if (hit) return hit;

    const inflight = oppReplyPending.get(cacheKey);
    if (inflight) return inflight;

    const job = (async (): Promise<OpponentReply[]> => {
      // Local reference DB first: skip online Explorer HTTP round-trip when local DB already has rich coverage
      const dbTree = req.signals.refTree ? await req.signals.refTree(node.fen, [], req.signal).catch(() => null) : null;
      throwIfAborted(req.signal);
      const dbRichThreshold = isChapterSplit ? 120 : node.plyFromRoot >= 8 ? 20 : 40;
      const dbRichEnough = Boolean(dbTree && dbTree.total >= dbRichThreshold);
      const useExpHere = Boolean(req.signals.explorer) && node.plyFromRoot <= 14 && !dbRichEnough;

      const explorer = useExpHere ? await req.signals.explorer!(node.fen, req.elo, req.signal).catch(() => null) : null;
      throwIfAborted(req.signal);

      const expN = explorer?.total ?? 0;
      const dbN = dbTree?.total ?? 0;
      const needMaia = Boolean(req.signals.human) && (isChapterSplit || (expN < 150 && dbN < 150));
      const human = needMaia ? await req.signals.human!(node.fen, req.elo, req.elo, req.signal).catch(() => null) : null;
      throwIfAborted(req.signal);

      if (explorer && explorer.total > 0) signalsUsedSet.add('lichess-explorer');
      if (human && human.source !== 'none' && human.moves.length > 0) signalsUsedSet.add(human.source);
      if (dbTree && dbTree.total > 0) signalsUsedSet.add('reference-db');

      const maxReplies = maxRepliesOverride ?? (isChapterSplit ? preset.maxChapters : preset.maxRepliesPerNode);
      const replies = combineOpponentDistribution(node.fen, explorer, human, dbTree, preset, { isRoot: isChapterSplit, maxReplies });
      oppReplyCache.set(cacheKey, replies);
      return replies;
    })();

    oppReplyPending.set(cacheKey, job);
    try {
      return await job;
    } finally {
      oppReplyPending.delete(cacheKey);
    }
  };

  /** Create a detached opponent reply node (used when planning independent split chapters without tree aliasing). */
  const makeReplyNode = (parent: TreeNode, r: OpponentReply): TreeNode | null => {
    const pos = Position.fromFen(parent.fen);
    const m = pos.parseUci(r.uci);
    if (!m) return null;
    pos.makeMove(m);
    return {
      fen: pos.fen(),
      plyFromRoot: parent.plyFromRoot + 1,
      reachProb: parent.reachProb * r.prob,
      uci: r.uci,
      san: r.san,
      isOurs: false,
      replyMeta: r,
      children: [],
    };
  };

  /** Attach an opponent reply child node onto `parent` cleanly. */
  const attachReply = (parent: TreeNode, r: OpponentReply): TreeNode | null => {
    const child = makeReplyNode(parent, r);
    if (!child) return null;
    parent.children.push(child);
    return child;
  };

  // 2. Root setup + chess-aware dynamic chapter planning (dominant-branch split + grouped sidelines + proportional budgets)
  let totalExpandedOur = 0;
  let totalTargetOur = req.maxPositions ?? preset.maxPositions;
  const emitProgress = (stage: 'specialists' | 'building' | 'formatting' | 'done', currentLine?: string) => {
    req.onProgress?.({ done: totalExpandedOur, total: Math.max(totalExpandedOur, totalTargetOur), stage, currentLine });
  };
  emitProgress('building', req.openingName);

  let chapterParent = rootNode;
  if (rootPos.turn === ourColor) {
    const first = await chooseOurMove(rootNode, true);
    totalExpandedOur++;
    emitProgress('building', first?.san);
    if (first) chapterParent = first;
  }

  interface SidelineSeed {
    parentOur: TreeNode;
    reply: OpponentReply;
    preview: string;
    priority: number;
    depth?: number;
  }

  interface ChapterPrefixStep {
    fenBefore: string;
    node: TreeNode;
    isOurs: boolean;
  }

  interface ChapterPlan {
    kind: 'main' | 'split' | 'sidelines';
    prefixKey: string;
    prefixSteps: ChapterPrefixStep[];
    branchParentFen: string;
    branchParentOur?: TreeNode;
    oppNodes: TreeNode[];
    precomputedFirstOur?: TreeNode | null;
    reachProb: number;
    pathLabel: string;
    replySan: string;
    budget: number;
    targetMaxPly: number;
  }

  /** Helper: tag opponent mistake + practical trap after answering `oppNode`. */
  const evaluateMistakeAndTrap = (oppNode: TreeNode, ourChild: TreeNode, parentOur?: TreeNode): void => {
    const prevOurCp = parentOur?.chosen?.evalCp ?? 0;
    const nowOurCp = ourChild.chosen?.evalCp ?? null;
    if (nowOurCp !== null) {
      const gain = nowOurCp - prevOurCp;
      if (nowOurCp >= 135 && gain >= 95) oppNode.oppMistake = 'mistake';
      else if (nowOurCp >= 80 && gain >= 65) oppNode.oppMistake = 'dubious';
    }
    if (
      parentOur?.chosen &&
      !parentOur.chosen.trap &&
      oppNode.oppMistake === 'mistake' &&
      oppNode.replyMeta &&
      oppNode.replyMeta.prob >= 0.2 &&
      oppNode.uci &&
      oppNode.san &&
      nowOurCp !== null
    ) {
      const punishPvUci = ourChild.chosen?.pvUci?.length
        ? ourChild.chosen.pvUci
        : ourChild.uci
          ? [ourChild.uci]
          : undefined;
      parentOur.chosen.trap = {
        replySan: oppNode.san,
        replyUci: oppNode.uci,
        replyProb: oppNode.replyMeta.prob,
        punishCp: nowOurCp,
        ...(punishPvUci ? { punishPvUci } : {}),
        ...(ourChild.chosen?.evalMate !== undefined ? { punishMate: ourChild.chosen.evalMate } : {}),
      };
    }
  };

  // Dynamic root scan: wider at higher Elo and uncapped-tournament mode so rich openings keep all major systems
  const MAX_DYNAMIC_CHAPTERS = isTournament ? 16 : req.elo <= 1100 ? 5 : 10;
  const DOMINANT_SPLIT_PROB = isTournament ? 0.16 : 0.36;
  const FORCED_REPLY_PROB = 0.7;
  const SUBSYSTEM_MIN_COND_PROB = isTournament ? 0.08 : 0.12;
  const SIDELINE_REACH_THRESHOLD = isTournament ? 0.04 : 0.08;
  const maxRootScan = isTournament ? 14 : req.elo >= 1600 ? 10 : req.elo >= 1200 ? 8 : 6;

  const rootReplySpecs = await getOpponentReplies(chapterParent, true, maxRootScan);
  const plans: ChapterPlan[] = [];
  const rootMinorNodes: TreeNode[] = [];
  const baseParentOur = chapterParent !== rootNode ? chapterParent : undefined;

  for (const r of rootReplySpecs) {
    throwIfAborted(req.signal);
    const rootOpp = makeReplyNode(chapterParent, r);
    if (!rootOpp) continue;

    // Dominant Branch Split: when a single root reply dominates (>= 36% at >= 1200 Elo), look inside for >= 2 subsystems
    if (r.prob >= DOMINANT_SPLIT_PROB && req.elo >= 1200 && rootOpp.plyFromRoot + 4 < maxPlyFromRoot) {
      const ourReply = await chooseOurMove(rootOpp, true, rootOpp.uci);
      totalExpandedOur++;
      emitProgress('building', `${rootOpp.san ?? ''} ${ourReply?.san ?? ''}`.trim());

      if (ourReply) {
        evaluateMistakeAndTrap(rootOpp, ourReply, baseParentOur);
        if (rootOpp.oppMistake !== 'mistake') {
          const prefix: ChapterPrefixStep[] = [
            { fenBefore: chapterParent.fen, node: rootOpp, isOurs: false },
            { fenBefore: rootOpp.fen, node: ourReply, isOurs: true },
          ];
          let curOur = ourReply;
          let subReplies = await getOpponentReplies(curOur, true, 8);

          // Automatically walk through forced opponent continuations (> 70%, e.g. obvious recaptures) before splitting
          for (let hop = 0; hop < 2; hop++) {
            if (!subReplies.length || subReplies[0].prob <= FORCED_REPLY_PROB) break;
            if (curOur.plyFromRoot + 4 >= maxPlyFromRoot) break;
            const forcedOpp = makeReplyNode(curOur, subReplies[0]);
            if (!forcedOpp) break;
            const nextOur = await chooseOurMove(forcedOpp, false, forcedOpp.uci);
            totalExpandedOur++;
            emitProgress('building', `${forcedOpp.san ?? ''} ${nextOur?.san ?? ''}`.trim());
            if (!nextOur) break;
            evaluateMistakeAndTrap(forcedOpp, nextOur, curOur);
            if (forcedOpp.oppMistake === 'mistake') break;
            prefix.push({ fenBefore: curOur.fen, node: forcedOpp, isOurs: false });
            prefix.push({ fenBefore: forcedOpp.fen, node: nextOur, isOurs: true });
            curOur = nextOur;
            subReplies = await getOpponentReplies(curOur, true, 8);
          }

          const substantial = subReplies.filter((sr) => sr.prob >= SUBSYSTEM_MIN_COND_PROB);
          if (substantial.length >= 2) {
            const prefixKey = prefix.map((s) => s.node.uci ?? '').join(' ');
            const splitMinors: TreeNode[] = [];
            let majorCount = 0;

            for (const sr of subReplies) {
              const subNode = makeReplyNode(curOur, sr);
              if (!subNode) continue;
              const isMajorSub =
                sr.prob >= SUBSYSTEM_MIN_COND_PROB &&
                (subNode.reachProb >= SIDELINE_REACH_THRESHOLD || majorCount < 2);
              if (isMajorSub) {
                majorCount++;
                const fullSteps = [
                  ...prefix.map((s) => ({ fenBefore: s.fenBefore, san: s.node.san ?? '' })),
                  { fenBefore: curOur.fen, san: subNode.san ?? '' },
                ];
                plans.push({
                  kind: 'split',
                  prefixKey,
                  prefixSteps: [...prefix],
                  branchParentFen: curOur.fen,
                  branchParentOur: curOur,
                  oppNodes: [subNode],
                  reachProb: subNode.reachProb,
                  pathLabel: formatMovePath(fullSteps),
                  replySan: subNode.san ?? '',
                  budget: 0,
                  targetMaxPly: maxPlyFromRoot,
                });
              } else {
                splitMinors.push(subNode);
              }
            }

            if (splitMinors.length >= 2) {
              const grouped = splitMinors.slice(0, 5);
              const prefixLabel = formatMovePath(prefix.map((s) => ({ fenBefore: s.fenBefore, san: s.node.san ?? '' })));
              const movesList = grouped
                .map((n) => formatMovePath([{ fenBefore: curOur.fen, san: n.san ?? '' }]))
                .join(', ');
              plans.push({
                kind: 'sidelines',
                prefixKey,
                prefixSteps: [...prefix],
                branchParentFen: curOur.fen,
                branchParentOur: curOur,
                oppNodes: grouped,
                reachProb: grouped.reduce((s, n) => s + n.reachProb, 0),
                pathLabel:
                  lang === 'el'
                    ? `${prefixLabel} · Πλαϊνές γραμμές (${movesList})`
                    : `${prefixLabel} · Sidelines (${movesList})`,
                replySan: grouped[0]?.san ?? '',
                budget: 0,
                targetMaxPly: maxPlyFromRoot,
              });
            } else if (splitMinors.length === 1 && splitMinors[0].reachProb >= 0.045) {
              const subNode = splitMinors[0];
              const fullSteps = [
                ...prefix.map((s) => ({ fenBefore: s.fenBefore, san: s.node.san ?? '' })),
                { fenBefore: curOur.fen, san: subNode.san ?? '' },
              ];
              plans.push({
                kind: 'split',
                prefixKey,
                prefixSteps: [...prefix],
                branchParentFen: curOur.fen,
                branchParentOur: curOur,
                oppNodes: [subNode],
                reachProb: subNode.reachProb,
                pathLabel: formatMovePath(fullSteps),
                replySan: subNode.san ?? '',
                budget: 0,
                targetMaxPly: maxPlyFromRoot,
              });
            }
            continue;
          }
        }

        // Dominant line had < 2 substantial subsystems (or was a blunder) -> keep as 1 crisp main chapter reusing ourReply
        const singleLabel = formatMovePath([{ fenBefore: chapterParent.fen, san: rootOpp.san ?? '' }]);
        plans.push({
          kind: 'main',
          prefixKey: '',
          prefixSteps: [],
          branchParentFen: chapterParent.fen,
          branchParentOur: baseParentOur,
          oppNodes: [rootOpp],
          precomputedFirstOur: ourReply,
          reachProb: rootOpp.reachProb,
          pathLabel: singleLabel,
          replySan: rootOpp.san ?? '',
          budget: 0,
          targetMaxPly: maxPlyFromRoot,
        });
        continue;
      }
    }

    // Regular root reply: major (>= 8%) gets its own chapter; minor (< 8%) gets collected for Sidelines grouping
    if (rootOpp.reachProb < SIDELINE_REACH_THRESHOLD && rootReplySpecs.length >= 3) {
      rootMinorNodes.push(rootOpp);
    } else {
      const singleLabel = formatMovePath([{ fenBefore: chapterParent.fen, san: rootOpp.san ?? '' }]);
      plans.push({
        kind: 'main',
        prefixKey: '',
        prefixSteps: [],
        branchParentFen: chapterParent.fen,
        branchParentOur: baseParentOur,
        oppNodes: [rootOpp],
        reachProb: rootOpp.reachProb,
        pathLabel: singleLabel,
        replySan: rootOpp.san ?? '',
        budget: 0,
        targetMaxPly: maxPlyFromRoot,
      });
    }
  }

  // Group 2+ minor root replies (< 8%) into ONE clean Sidelines chapter; keep 1 minor reply standalone if it's alone
  if (rootMinorNodes.length >= 2) {
    const grouped = rootMinorNodes.slice(0, 5);
    const movesList = grouped
      .map((n) => formatMovePath([{ fenBefore: chapterParent.fen, san: n.san ?? '' }]))
      .join(', ');
    plans.push({
      kind: 'sidelines',
      prefixKey: '',
      prefixSteps: [],
      branchParentFen: chapterParent.fen,
      branchParentOur: baseParentOur,
      oppNodes: grouped,
      reachProb: grouped.reduce((s, n) => s + n.reachProb, 0),
      pathLabel:
        lang === 'el' ? `Πλαϊνές γραμμές (${movesList})` : `Sidelines (${movesList})`,
      replySan: grouped[0]?.san ?? '',
      budget: 0,
      targetMaxPly: maxPlyFromRoot,
    });
  } else if (rootMinorNodes.length === 1) {
    const minor = rootMinorNodes[0];
    plans.push({
      kind: 'main',
      prefixKey: '',
      prefixSteps: [],
      branchParentFen: chapterParent.fen,
      branchParentOur: baseParentOur,
      oppNodes: [minor],
      reachProb: minor.reachProb,
      pathLabel: formatMovePath([{ fenBefore: chapterParent.fen, san: minor.san ?? '' }]),
      replySan: minor.san ?? '',
      budget: 0,
      targetMaxPly: maxPlyFromRoot,
    });
  }

  // Enforce safe dynamic chapter ceiling (10 max, 5 at beginner Elo) by folding lowest-prob tails into Sidelines first
  const refreshSidelinesLabel = (p: ChapterPlan): void => {
    const movesList = p.oppNodes
      .map((n) => formatMovePath([{ fenBefore: p.branchParentFen, san: n.san ?? '' }]))
      .join(', ');
    if (!p.prefixSteps.length) {
      p.pathLabel = lang === 'el' ? `Πλαϊνές γραμμές (${movesList})` : `Sidelines (${movesList})`;
    } else {
      const prefixLabel = formatMovePath(p.prefixSteps.map((s) => ({ fenBefore: s.fenBefore, san: s.node.san ?? '' })));
      p.pathLabel =
        lang === 'el'
          ? `${prefixLabel} · Πλαϊνές γραμμές (${movesList})`
          : `${prefixLabel} · Sidelines (${movesList})`;
    }
  };

  while (plans.length > MAX_DYNAMIC_CHAPTERS) {
    // Pick lowest-reachProb non-sidelines chapter to fold into a matching sidelines chapter (same prefixKey)
    let lowestIdx = -1;
    let lowestProb = Infinity;
    for (let i = 0; i < plans.length; i++) {
      if (plans[i].kind !== 'sidelines' && plans[i].reachProb < lowestProb) {
        lowestProb = plans[i].reachProb;
        lowestIdx = i;
      }
    }
    if (lowestIdx < 0) {
      plans.pop();
      continue;
    }
    const [removed] = plans.splice(lowestIdx, 1);
    const matchingSide = plans.find((p) => p.kind === 'sidelines' && p.prefixKey === removed.prefixKey);
    if (matchingSide && matchingSide.oppNodes.length < 5) {
      matchingSide.oppNodes.push(...removed.oppNodes);
      matchingSide.reachProb += removed.reachProb;
      refreshSidelinesLabel(matchingSide);
    } else {
      // Or merge with the next lowest non-sidelines chapter sharing the exact same prefixKey
      let peerIdx = -1;
      let peerProb = Infinity;
      for (let i = 0; i < plans.length; i++) {
        if (plans[i].kind !== 'sidelines' && plans[i].prefixKey === removed.prefixKey && plans[i].reachProb < peerProb) {
          peerProb = plans[i].reachProb;
          peerIdx = i;
        }
      }
      if (peerIdx >= 0 && plans.length >= MAX_DYNAMIC_CHAPTERS) {
        const peer = plans[peerIdx];
        peer.kind = 'sidelines';
        peer.oppNodes = [...peer.oppNodes, ...removed.oppNodes];
        peer.precomputedFirstOur = undefined;
        peer.reachProb += removed.reachProb;
        refreshSidelinesLabel(peer);
      }
    }
  }

  // Allocate proportional budgets (reachProb^0.55) and depths (full for main systems, ~65% for rare/sidelines)
  const chapterCount = Math.max(1, plans.length);
  const maxDynScale = isTournament ? 1.85 : 1.38;
  const dynamicScale =
    chapterCount > preset.maxChapters
      ? Math.min(maxDynScale, 1 + 0.08 * (chapterCount - preset.maxChapters))
      : isTournament
        ? 1.0
        : Math.max(0.78, chapterCount / Math.max(1, preset.maxChapters));
  const totalBudgetPool = req.maxPositions
    ? Math.max(chapterCount * 4, req.maxPositions - totalExpandedOur)
    : Math.round(preset.maxPositions * dynamicScale);

  const budgets = allocateChapterBudgets(
    plans.map((p) => ({
      reachProb: p.reachProb,
      isSidelines: p.kind === 'sidelines',
      branchCount: p.oppNodes.length,
    })),
    totalBudgetPool,
  );

  const topReachProb = plans.reduce((m, p) => Math.max(m, p.reachProb), 0);
  for (let i = 0; i < plans.length; i++) {
    const plan = plans[i];
    plan.budget = budgets[i] ?? 8;
    const startPly = plan.oppNodes[0]?.plyFromRoot ?? 1;
    if (plan.kind === 'sidelines' || (plan.reachProb < SIDELINE_REACH_THRESHOLD && plan.reachProb < topReachProb)) {
      plan.targetMaxPly = Math.max(startPly + 5, Math.round(maxPlyFromRoot * 0.65));
    } else if (plan.reachProb < 0.12 && plan.reachProb < topReachProb) {
      plan.targetMaxPly = Math.max(startPly + 6, Math.round(maxPlyFromRoot * 0.85));
    } else {
      plan.targetMaxPly = Math.max(maxPlyFromRoot, startPly + 8);
    }
  }
  totalTargetOur = totalExpandedOur + plans.reduce((s, p) => s + p.budget, 0);

  /**
   * Expand a tactical punishment refutation for 2-4 plies until the position settles so the concrete gain is clear.
   */
  const finishPunishmentQuiescence = async (
    firstOur: TreeNode,
    budgetState: { used: number; limit: number },
    label: string,
  ): Promise<void> => {
    const minStopPly = firstOur.plyFromRoot + 2; // at least 1 opponent defense + 1 our follow-up
    const hardStopPly = firstOur.plyFromRoot + 4; // up to 2 full moves if still mid-capture/check
    let curOur = firstOur;
    let preview = label;
    let emergencyExtra = 0;

    while (curOur.plyFromRoot < hardStopPly) {
      if (curOur.plyFromRoot >= minStopPly && !isPositionUnsettled(curOur.fen, curOur.uci)) break;
      if (budgetState.used >= budgetState.limit) {
        if (!isPositionUnsettled(curOur.fen, curOur.uci) || emergencyExtra >= 2) break;
        emergencyExtra++;
      }
      throwIfAborted(req.signal);
      const replies = await getOpponentReplies(curOur, false, 1);
      if (!replies.length) break;
      const oppDef = attachReply(curOur, replies[0]);
      if (!oppDef) break;
      const followOur = await chooseOurMove(oppDef, false, oppDef.uci);
      budgetState.used++;
      totalExpandedOur++;
      preview = `${preview} ${oppDef.san ?? ''} ${followOur?.san ?? ''}`.trim();
      emitProgress('building', preview);
      if (!followOur) break;
      curOur = followOur;
    }
  };

  /** Look at the end of a line, once and with a longer search: does our side stand worse there? */
  const isWorseAt = async (our: TreeNode): Promise<boolean> => {
    if (!our.end) {
      const c = our.chosen;
      const top = (await req.signals.stockfish?.(our.fen, 1, req.signal, undefined, true).catch(() => null))?.lines[0];
      throwIfAborted(req.signal);
      our.end = { cp: top ? -evalToCp(top.cp, top.mate) : (c?.evalCp ?? null), sharpness: c?.sharpness ?? 0.4 };
    }
    return endsWorse(our.end, req.elo);
  };

  /**
   * Expand a single spine down to `targetMaxPly`, with:
   * - 2-4 ply punishment quiescence on opponent mistakes (never abrupt mid-tactic break),
   * - quiescence extension (+6 plies max) when a normal line ends mid-tactic, or while our side is worse,
   * - automatic demotion of low-Elo top-frequency opponent blunders to punishment sidelines so the sound move stays mainline,
   * - an end where another move order reaches a position that goes on elsewhere in the chapter (`known`: positions after our moves).
   */
  const expandSpine = async (
    startOppNode: TreeNode,
    parentOurStart: TreeNode | undefined,
    targetMaxPly: number,
    known: Map<string, TreeNode>,
    budgetState: { used: number; limit: number },
    collectSidelines: SidelineSeed[] | null,
    lineLabel: string,
    precomputedFirstOur?: TreeNode | null,
  ): Promise<TreeNode | null> => {
    let curOpp: TreeNode | null = startOppNode;
    let prevOur: TreeNode | undefined = parentOurStart;
    let nextPrecomputed: TreeNode | null | undefined = precomputedFirstOur;
    let lastOur: TreeNode | null = null;
    let preview = lineLabel;
    const hardQuiescePly = targetMaxPly + 6;
    let emergencyQuiesce = 0;
    let goesOn = false;

    while (curOpp) {
      if (budgetState.used >= budgetState.limit && !nextPrecomputed) {
        if (!goesOn || emergencyQuiesce >= 3) break;
        emergencyQuiesce++;
      }
      throwIfAborted(req.signal);
      let ourChild: TreeNode | null;
      if (nextPrecomputed) {
        ourChild = nextPrecomputed;
        nextPrecomputed = undefined;
      } else {
        ourChild = await chooseOurMove(curOpp, curOpp.plyFromRoot <= 2, curOpp.uci);
        budgetState.used++;
        totalExpandedOur++;
        preview = `${preview} ${ourChild?.san ?? ''}`.trim();
        emitProgress('building', preview);
      }
      if (!ourChild) break;
      lastOur = ourChild;

      if (!curOpp.oppMistake) {
        evaluateMistakeAndTrap(curOpp, ourChild, prevOur);
      }
      if (curOpp.oppMistake === 'mistake') {
        await finishPunishmentQuiescence(ourChild, budgetState, preview);
        break;
      }

      const position = fen4(ourChild.fen);
      if (known.get(position)?.children.length) {
        ourChild.transposes = true;
        break;
      }
      known.set(position, ourChild);

      // Check whether to stop or extend: never mid-tactic or with a hanging capture, and not while our side is worse
      const mayEnd = ourChild.plyFromRoot >= targetMaxPly || budgetState.used >= budgetState.limit;
      if (mayEnd) {
        goesOn = ourChild.plyFromRoot < hardQuiescePly && (isPositionUnsettled(ourChild.fen, ourChild.uci) || (await isWorseAt(ourChild)));
        if (!goesOn) break;
      }

      const wantBranches = collectSidelines !== null && !mayEnd ? preset.maxRepliesPerNode : 1;
      const replies = await getOpponentReplies(ourChild, false, wantBranches);
      if (!replies.length) break;

      // Demote low-Elo top-frequency opponent blunders to punishment sidelines so the sound move remains mainline!
      if (collectSidelines && !mayEnd && replies.length > 1) {
        const blunderNodes: TreeNode[] = [];
        let mainOpp: TreeNode | null = null;
        let mainOur: TreeNode | null = null;
        let mainIdx = -1;

        for (let ri = 0; ri < replies.length; ri++) {
          if (budgetState.used >= budgetState.limit) break;
          const candOpp = attachReply(ourChild, replies[ri]);
          if (!candOpp) continue;
          const candOur = await chooseOurMove(candOpp, candOpp.plyFromRoot <= 2, candOpp.uci);
          budgetState.used++;
          totalExpandedOur++;
          emitProgress('building', `${preview} ${candOpp.san ?? ''} ${candOur?.san ?? ''}`.trim());
          if (!candOur) continue;
          evaluateMistakeAndTrap(candOpp, candOur, ourChild);

          if (candOpp.oppMistake === 'mistake' && ri < replies.length - 1) {
            // Complete crisp 2-4 ply refutation for this blunder, then keep scanning for the sound mainline!
            await finishPunishmentQuiescence(candOur, budgetState, `${preview} ${candOpp.san ?? ''} ${candOur.san ?? ''}`.trim());
            blunderNodes.push(candOpp);
            continue;
          }
          mainOpp = candOpp;
          mainOur = candOur;
          mainIdx = ri;
          break;
        }

        if (!mainOpp) {
          if (blunderNodes.length > 0) {
            // Every tested reply was a blunder; keep the most frequent one cleanly
            ourChild.children = blunderNodes;
          }
          break;
        }

        // Place sound mainline FIRST (index 0), followed immediately by any demoted blunder punishments
        ourChild.children = [mainOpp, ...blunderNodes];

        // Queue remaining untested sound replies as regular multi-move sidelines
        for (let ri = mainIdx + 1; ri < replies.length; ri++) {
          collectSidelines.push({
            parentOur: ourChild,
            reply: replies[ri],
            preview: `${preview} ${replies[ri].san}`.trim(),
            priority: ourChild.reachProb * replies[ri].prob,
          });
        }

        prevOur = ourChild;
        curOpp = mainOpp;
        nextPrecomputed = mainOur;
        preview = `${preview} ${mainOpp.san ?? ''} ${mainOur?.san ?? ''}`.trim();
        continue;
      }

      // Single-branch continuation (sideline or quiescence tail)
      const nextOpp = attachReply(ourChild, replies[0]);
      if (!nextOpp) break;

      prevOur = ourChild;
      curOpp = nextOpp;
      preview = `${preview} ${nextOpp.san ?? ''}`.trim();
    }

    return lastOur;
  };

  // Expand each dynamically planned chapter (in parallel across chapters when backed by a parallel Stockfish pool)
  const expandChapterPlan = async (plan: ChapterPlan): Promise<void> => {
    throwIfAborted(req.signal);
    const known = new Map<string, TreeNode>();

    if (plan.kind === 'sidelines' && plan.oppNodes.length > 1) {
      // Split the Sidelines chapter budget across its grouped minor moves proportionally to prob^0.55
      const subBudgets = allocateChapterBudgets(
        plan.oppNodes.map((n) => ({ reachProb: n.reachProb, isSidelines: false, branchCount: 1 })),
        plan.budget,
      );
      for (let bi = 0; bi < plan.oppNodes.length; bi++) {
        throwIfAborted(req.signal);
        const oppNode = plan.oppNodes[bi];
        const branchBudget = { used: 0, limit: Math.max(3, subBudgets[bi] ?? 4) };
        const branchSidelines: SidelineSeed[] = [];
        await expandSpine(
          oppNode,
          plan.branchParentOur,
          plan.targetMaxPly,
          known,
          branchBudget,
          branchSidelines,
          oppNode.san ?? plan.pathLabel,
        );
        // Expand top sub-variations if budget remains
        if (branchSidelines.length && branchBudget.limit - branchBudget.used >= 2) {
          branchSidelines.sort((a, b) => b.priority - a.priority);
          const maxBranchSubs = isTournament ? 3 : 1;
          for (const topSeed of branchSidelines.slice(0, maxBranchSubs)) {
            if (branchBudget.limit - branchBudget.used < 2) break;
            const sideOpp = attachReply(topSeed.parentOur, topSeed.reply);
            if (sideOpp) {
              const sideTarget = Math.min(plan.targetMaxPly, topSeed.parentOur.plyFromRoot + Math.max(4, preset.minSidelinePlies - 2));
              await expandSpine(sideOpp, topSeed.parentOur, sideTarget, known, branchBudget, null, topSeed.preview);
            }
          }
        }
      }
      return;
    }

    const repNode = plan.oppNodes[0];
    if (!repNode) return;
    const budgetState = { used: 0, limit: plan.budget };
    const queue: SidelineSeed[] = [];
    const seenBranches = new Set<string>();

    // Pass A: Full-depth chapter main line + quiescence + blunder demotion
    await expandSpine(
      repNode,
      plan.branchParentOur,
      plan.targetMaxPly,
      known,
      budgetState,
      queue,
      plan.pathLabel,
      plan.precomputedFirstOur,
    );

    // Pass B: Best-first priority queue across multiple nesting levels until the chapter budget is genuinely used
    const minNeededForSideline = Math.max(2, Math.floor(preset.minSidelinePlies / 2));
    const maxNestDepth = isTournament ? 4 : req.elo >= 1800 ? 2 : 1;

    while (queue.length > 0) {
      throwIfAborted(req.signal);
      const remaining = budgetState.limit - budgetState.used;
      if (remaining < minNeededForSideline) break;

      queue.sort((a, b) => b.priority - a.priority);
      const seed = queue.shift()!;
      const depth = seed.depth ?? 1;
      const bKey = `${fen4(seed.parentOur.fen)}|${seed.reply.uci}`;
      if (seenBranches.has(bKey)) continue;
      seenBranches.add(bKey);

      const sidePlies = depth <= 1 ? preset.minSidelinePlies : Math.max(4, preset.minSidelinePlies - (depth - 1) * 2);
      const sideTargetPly = Math.min(plan.targetMaxPly, seed.parentOur.plyFromRoot + sidePlies);
      const sideOpp = attachReply(seed.parentOur, seed.reply);
      if (!sideOpp) continue;

      const nextCollect: SidelineSeed[] | null =
        depth < maxNestDepth && remaining >= minNeededForSideline * 2 ? [] : null;
      await expandSpine(sideOpp, seed.parentOur, sideTargetPly, known, budgetState, nextCollect, seed.preview);
      if (nextCollect?.length) {
        const capPerSub = isTournament ? 3 : 1;
        nextCollect.sort((a, b) => b.priority - a.priority);
        for (const sub of nextCollect.slice(0, capPerSub)) {
          queue.push({ ...sub, depth: depth + 1 });
        }
      }
    }
  };

  const workerCount = Math.max(1, Math.min(4, Math.round(req.concurrency ?? 1), plans.length));
  if (workerCount <= 1) {
    for (const plan of plans) await expandChapterPlan(plan);
  } else {
    let nextIdx = 0;
    const workers = Array.from({ length: workerCount }, async () => {
      while (true) {
        throwIfAborted(req.signal);
        const idx = nextIdx++;
        if (idx >= plans.length) break;
        await expandChapterPlan(plans[idx]);
      }
    });
    await Promise.all(workers);
  }

  emitProgress('formatting');

  for (const plan of plans) {
    for (const oppNode of plan.oppNodes) pruneUnansweredOpponentLeaves(oppNode, true);
    plan.oppNodes = plan.oppNodes.filter((n) => n.children.length > 0);
  }

  // The sign at the end of every line comes from a longer search, not from the one that chose the move
  const lineEnds = (node: TreeNode): TreeNode[] => (node.children.length ? node.children.flatMap(lineEnds) : node.isOurs && !node.transposes ? [node] : []);
  await Promise.all(plans.flatMap((p) => p.oppNodes.flatMap(lineEnds)).map(isWorseAt));

  const validPlans = plans.filter((p) => p.oppNodes.length > 0);
  const isBlunderPlan = (p: ChapterPlan) => p.oppNodes.every((n) => n.oppMistake === 'mistake');

  // Order cleanly: sound main/split chapters (by reachProb desc) -> grouped Sidelines -> blunder punishment chapters
  const orderedPlans = [
    ...validPlans.filter((p) => p.kind !== 'sidelines' && !isBlunderPlan(p)).sort((a, b) => b.reachProb - a.reachProb),
    ...validPlans.filter((p) => p.kind === 'sidelines' && !isBlunderPlan(p)).sort((a, b) => b.reachProb - a.reachProb),
    ...validPlans.filter((p) => isBlunderPlan(p)).sort((a, b) => b.reachProb - a.reachProb),
  ];

  // 3. Build 1 clean PGN chapter per planned system (with descriptive move-path headers & grouped Sidelines!)
  const chapters: RepertoireChapter[] = [];
  const eco = req.eco || '';
  const title = `${req.openingName} (${req.elo} Elo · ${styleLabel(req.style, lang)})`;

  let totalAuditStripped = 0;

  if (!orderedPlans.length) {
    // Edge case (terminal/empty root): emit 1 minimal chapter cleanly
    const useStandardStart = rootMovesSan.length > 0 || rootFen === START_FEN;
    const game = new Game(useStandardStart ? START_FEN : rootFen);
    game.headers.Event = title;
    game.headers.Site = 'Ruru Chess Repertoire';
    game.headers.Round = '1';
    game.headers.White = req.side === 'white' ? req.openingName : `vs ${req.openingName}`;
    game.headers.Black = req.side === 'white' ? `vs ${req.openingName}` : req.openingName;
    if (eco) game.headers.ECO = eco;
    game.headers.Result = '*';
    let cursor = game.root;
    if (useStandardStart && rootMovesSan.length) {
      const p = Position.fromFen(START_FEN);
      for (const s of rootMovesSan) {
        const m = p.parseSan(s);
        if (!m) break;
        cursor = game.addMove(cursor, m, p);
        p.makeMove(m);
      }
    }
    const pgn = writeGame(game, { maxLine: 90 }).trim();
    chapters.push({
      index: 1,
      title: `1. ${req.openingName}`,
      replySan: '',
      replyFreq: 0,
      kind: 'main',
      pathLabel: req.openingName,
      lineCount: 1,
      positionCount: 1,
      maxFullMove: Math.max(1, Math.ceil(cursor.ply / 2)),
      pgn,
    });
  }

  for (let idx = 0; idx < orderedPlans.length; idx++) {
    const plan = orderedPlans[idx];
    const useStandardStart = rootMovesSan.length > 0 || rootFen === START_FEN;
    const game = new Game(useStandardStart ? START_FEN : rootFen);
    const freqPct = Math.round(plan.reachProb * 100);
    const headerOpponent = plan.kind === 'sidelines' ? plan.pathLabel : `vs ${plan.pathLabel}`;

    game.headers.Event = title;
    game.headers.Site = 'Ruru Chess Repertoire';
    game.headers.Round = String(chapters.length + 1);
    if (req.side === 'white') {
      game.headers.White = req.openingName;
      game.headers.Black = headerOpponent;
    } else {
      game.headers.White = headerOpponent;
      game.headers.Black = req.openingName;
    }
    if (eco) game.headers.ECO = eco;
    game.headers.Result = '*';

    let cursor = game.root;
    if (useStandardStart && rootMovesSan.length) {
      const p = Position.fromFen(START_FEN);
      for (const s of rootMovesSan) {
        const m = p.parseSan(s);
        if (!m) break;
        cursor = game.addMove(cursor, m, p);
        p.makeMove(m);
      }
    }

    const chStats = { lines: 0, positions: 1, maxFullMove: Math.ceil(cursor.ply / 2), auditStripped: 0 };
    let lastOnlyMovePly = -99;
    let lastUci: string | undefined;

    if (chapterParent !== rootNode && chapterParent.uci) {
      const p = cursor.position();
      const parentFen = cursor.fen;
      const m = p.parseUci(chapterParent.uci);
      if (m) {
        cursor = game.addMove(cursor, m, p);
        if (chapterParent.chosen) {
          const ann = annotateOurMoveClean(chapterParent, req.side, req.elo, lang, false, false, cursor.ply, lastOnlyMovePly);
          if (ann.emittedOnlyMove) lastOnlyMovePly = cursor.ply;
          applyVerifiedAnnotation(cursor, parentFen, chapterParent.uci, undefined, ann.nags, ann.shapes, ann.comment, chStats);
        }
        lastUci = chapterParent.uci;
      }
    }

    // Walk any shared dominant-branch prefix steps (e.g. 3. e3 c5) cleanly before the chapter's branching point
    let prefixMistakeOrigin: string | undefined;
    for (const step of plan.prefixSteps) {
      if (!step.node.uci) continue;
      const p = cursor.position();
      const parentFen = cursor.fen;
      const m = p.parseUci(step.node.uci);
      if (!m) break;
      cursor = game.addMove(cursor, m, p);
      chStats.positions++;
      if (step.isOurs) {
        const ann = annotateOurMoveClean(step.node, req.side, req.elo, lang, false, false, cursor.ply, lastOnlyMovePly);
        if (ann.emittedOnlyMove) lastOnlyMovePly = cursor.ply;
        applyVerifiedAnnotation(cursor, parentFen, step.node.uci, lastUci, ann.nags, ann.shapes, ann.comment, chStats);
      } else {
        const oppNags: number[] = [];
        if (step.node.oppMistake === 'mistake') {
          oppNags.push(2);
          prefixMistakeOrigin = parentFen;
        } else if (step.node.oppMistake === 'dubious') oppNags.push(6);
        applyVerifiedAnnotation(cursor, parentFen, step.node.uci, lastUci, oppNags, [], '', chStats);
      }
      lastUci = step.node.uci;
    }

    if (plan.kind === 'sidelines' && plan.oppNodes.length > 1) {
      // Grouped Sidelines chapter: render all minor opponent replies as clean sibling variations at `cursor`!
      const wrapper: TreeNode = {
        fen: cursor.fen,
        plyFromRoot: cursor.ply,
        reachProb: plan.reachProb,
        uci: lastUci,
        children: plan.oppNodes,
      };
      chStats.maxFullMove = Math.max(chStats.maxFullMove, Math.ceil(cursor.ply / 2));
      populateGameTree(game, cursor, wrapper, req.side, req.elo, lang, lastOnlyMovePly, prefixMistakeOrigin, chStats);
    } else {
      const repNode = plan.oppNodes[0];
      let repMistakeOrigin = prefixMistakeOrigin;
      if (repNode && repNode.uci) {
        const p = cursor.position();
        const parentFen = cursor.fen;
        const m = p.parseUci(repNode.uci);
        if (m) {
          cursor = game.addMove(cursor, m, p);
          const oppNags: number[] = [];
          if (repNode.oppMistake === 'mistake') {
            oppNags.push(2);
            repMistakeOrigin = parentFen;
          } else if (repNode.oppMistake === 'dubious') oppNags.push(6);
          applyVerifiedAnnotation(cursor, parentFen, repNode.uci, lastUci, oppNags, [], '', chStats);
        }
      }
      chStats.maxFullMove = Math.max(chStats.maxFullMove, Math.ceil(cursor.ply / 2));
      populateGameTree(game, cursor, repNode, req.side, req.elo, lang, lastOnlyMovePly, repMistakeOrigin, chStats);
    }

    totalAuditStripped += chStats.auditStripped;

    const pgn = writeGame(game, { maxLine: 90 }).trim();
    const displayTitle =
      plan.kind === 'sidelines'
        ? `${chapters.length + 1}. ${plan.pathLabel}${freqPct > 0 ? ` (${freqPct}%)` : ''}`
        : `${chapters.length + 1}. vs ${plan.pathLabel}${freqPct > 0 ? ` (${freqPct}%)` : ''}`;

    chapters.push({
      index: chapters.length + 1,
      title: displayTitle,
      replySan: plan.replySan,
      replyFreq: Math.round(plan.reachProb * 10000) / 10000,
      kind: plan.kind,
      pathLabel: plan.pathLabel,
      budgetPositions: plan.budget,
      lineCount: Math.max(1, chStats.lines),
      positionCount: chStats.positions,
      maxFullMove: chStats.maxFullMove,
      pgn,
    });
  }

  emitProgress('done');

  const pgns = chapters.map((c) => c.pgn);
  const totalLines = chapters.reduce((s, c) => s + c.lineCount, 0);
  const totalPositions = chapters.reduce((s, c) => s + c.positionCount, 0);
  const maxFullMove = chapters.reduce((m, c) => Math.max(m, c.maxFullMove), 0);

  return {
    title,
    eco,
    side: req.side,
    elo: req.elo,
    style: req.style,
    rootFen,
    rootMovesSan,
    chapters,
    pgns,
    combinedPgn: pgns.join('\n\n') + '\n',
    specialists,
    stats: {
      chapters: chapters.length,
      positions: totalPositions,
      totalLines,
      maxFullMove,
      signalsUsed: [...signalsUsedSet],
      specialistsUsed: selectedNames.slice(0, 5),
      auditStripped: totalAuditStripped,
    },
  };
}
