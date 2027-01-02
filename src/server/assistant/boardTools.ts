/**
 * Phase 1 Full-Hands Ruru Assistant tools: direct, board-verified control over the open BoardWindow
 * and top-level app navigation. Every move, FEN, PGN, square, and NAG symbol is strictly verified
 * against `Position` / `parseGames` / `textToNag` before emitting any `AssistantUiAction`.
 */
import crypto from 'node:crypto';
import { BISHOP, KING, KNIGHT, PAWN, Position, QUEEN, ROOK, START_FEN, WHITE, moveFrom, moveTo } from '../../core/chess.ts';
import { textToNag } from '../../core/nag.ts';
import { parseGames } from '../../core/pgn.ts';
import { parseVideoUrl, pathOf } from '../../core/share.ts';
import { isVariationTarget, navigationTarget, selectedNode } from '../../core/assistant/boardNavigation.ts';
import { numberedMove } from '../../core/assistant/verify.ts';
import { unclearMoves } from '../../core/assistant/voiceChess.ts';
import type {
  AssistantAppTab,
  AssistantShapeColor,
  AssistantUiAction,
  ChatBoardContext,
  ConfirmationCard,
} from '../../core/assistant/types.ts';
import type { Library } from '../library.ts';
import type { RegisteredTool, ToolRunContext } from './registry.ts';
import { picksOwnMoves } from './routing.ts';

/** The board themes of Settings (`BOARD_THEMES` in `web/components/Board.tsx`). */
const BOARD_THEME_IDS = ['wood-grain', 'classic', 'blue', 'green', 'slate', 'wood', 'gray'];

/** Tools that ask an engine about the position. */
const ENGINE_CHECKS = new Set(['verify_with_stockfish', 'compare_moves_deep', 'audit_game_report', 'analyze_last_game_blunder', 'ask_leela_analysis']);

const SHAPE_COLORS: Record<string, AssistantShapeColor> = {
  r: 'R',
  red: 'R',
  κόκκινο: 'R',
  κοκκινο: 'R',
  g: 'G',
  green: 'G',
  πράσινο: 'G',
  πρασινο: 'G',
  y: 'Y',
  yellow: 'Y',
  κίτρινο: 'Y',
  κιτρινο: 'Y',
  b: 'B',
  blue: 'B',
  μπλε: 'B',
};

const NAG_ALIASES: Record<string, number> = {
  good: 1,
  great: 1,
  strong: 1,
  mistake: 2,
  brilliant: 3,
  blunder: 4,
  interesting: 5,
  dubious: 6,
  inaccuracy: 6,
  only: 7,
  onlymove: 7,
  equal: 10,
  unclear: 13,
  compensation: 44,
  novelty: 146,
  καλη: 1,
  δυνατη: 1,
  λαθος: 2,
  εξαιρετικη: 3,
  σοβαρολαθος: 4,
  ενδιαφερουσα: 5,
  αμφιβολη: 6,
  ανακριβεια: 6,
  μοναδικη: 7,
  ιση: 10,
  ασαφης: 13,
  καινοτομια: 146,
};

const APP_TABS = new Set<AssistantAppTab>([
  'library',
  'tactics',
  'bots',
  'tournaments',
  'minigames',
  'books',
  'friend',
  'share',
  'watch',
  'prep',
  'otb',
  'settings',
  'notes',
  'new_board',
]);

const ALLOWED_HEADERS = new Set([
  'White',
  'Black',
  'Event',
  'Site',
  'Date',
  'Round',
  'Result',
  'WhiteElo',
  'BlackElo',
  'ECO',
  'Annotator',
]);

function parseSquare0x88(raw: string): number {
  const s = raw.trim().toLowerCase();
  if (!/^[a-h][1-8]$/.test(s)) return -1;
  const f = s.charCodeAt(0) - 97;
  const r = s.charCodeAt(1) - 49;
  return (r << 4) | f;
}

/** Could the piece on `from` ever go to `to` in one move? Other pieces are not in the way: an arrow may show a plan. */
function canReach(pos: Position, from: number, to: number): boolean {
  const piece = pos.board[from];
  const files = Math.abs((to & 7) - (from & 7));
  const up = (to >> 4) - (from >> 4);
  const ranks = Math.abs(up);
  const straight = files === 0 || ranks === 0;
  const diagonal = files === ranks;
  switch (piece & 7) {
    case PAWN:
      return (piece >> 3 === WHITE ? up > 0 : up < 0) && (files === 0 || (files === 1 && ranks === 1));
    case KNIGHT:
      return files * ranks === 2;
    case BISHOP:
      return diagonal;
    case ROOK:
      return straight;
    case QUEEN:
      return straight || diagonal;
    case KING:
      return ranks <= 1 && files <= 2;
    default:
      return true; // from an empty square: a step of a longer way
  }
}

const PIECE_WORD_TO_LETTER: Record<string, string> = {
  k: 'K',
  king: 'K',
  βασιλιας: 'K',
  q: 'Q',
  queen: 'Q',
  βασιλισσα: 'Q',
  r: 'R',
  rook: 'R',
  πυργος: 'R',
  b: 'B',
  bishop: 'B',
  αξιωματικος: 'B',
  n: 'N',
  knight: 'N',
  ιππος: 'N',
  αλογο: 'N',
  p: 'P',
  pawn: 'P',
  πιονι: 'P',
};

function parsePiecePlacement(raw: unknown): { letter: string; file: number; rank: number } | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  // Standard compact syntax: "Ke5", "Pe6", "Ra1", "e6" (bare square = Pawn), "wKe5", "bRb6"
  const compact = /^(?:[wbWB])?([KQRBNPkqrbnp])?([a-hA-H])([1-8])$/.exec(trimmed);
  if (compact) {
    const letter = (compact[1] ?? 'P').toUpperCase();
    const file = compact[2].toLowerCase().charCodeAt(0) - 97;
    const rank = Number(compact[3]) - 1;
    return { letter, file, rank };
  }
  // Word + square syntax: "King e5", "Rook a1", "Πύργος a1"
  const wordMatch = /^([\p{L}]+)[\s:-]+([a-hA-H])([1-8])$/u.exec(trimmed);
  if (wordMatch) {
    const normWord = wordMatch[1]
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '');
    const letter = PIECE_WORD_TO_LETTER[normWord];
    if (!letter) return null;
    const file = wordMatch[2].toLowerCase().charCodeAt(0) - 97;
    const rank = Number(wordMatch[3]) - 1;
    return { letter, file, rank };
  }
  return null;
}

/**
 * Deterministically build and validate a FEN from explicit White and Black piece lists
 * (e.g. `{ white: ["Ke5", "Pe6", "Ra1"], black: ["Ke7", "Rb6"], turn: "w" }`).
 * Eliminates LLM FEN slash-counting and dropped-piece mistakes completely.
 */
export function buildFenFromPieces(input: {
  white: unknown;
  black: unknown;
  turn?: unknown;
  castling?: unknown;
  ep?: unknown;
}): { ok: true; fen: string } | { ok: false; error: string } {
  if (!Array.isArray(input.white) || !Array.isArray(input.black)) {
    return { ok: false, error: 'Both white and black piece arrays are required.' };
  }
  const grid: Array<Array<string | null>> = Array.from({ length: 8 }, () => Array<string | null>(8).fill(null));
  let whiteKings = 0;
  let blackKings = 0;

  const placeList = (items: unknown[], isWhite: boolean): string | null => {
    for (const raw of items) {
      const parsed = parsePiecePlacement(raw);
      if (!parsed) return `Invalid piece placement "${String(raw)}". Use formats like "Ke5", "Ra1", "Pe6", or "e6".`;
      if (parsed.letter === 'P' && (parsed.rank === 0 || parsed.rank === 7)) {
        return `Pawn cannot be placed on rank ${parsed.rank + 1} ("${String(raw)}").`;
      }
      if (grid[parsed.rank][parsed.file] !== null) {
        const sq = `${String.fromCharCode(97 + parsed.file)}${parsed.rank + 1}`;
        return `Two pieces cannot occupy the same square (${sq}).`;
      }
      if (parsed.letter === 'K') {
        if (isWhite) whiteKings++;
        else blackKings++;
      }
      grid[parsed.rank][parsed.file] = isWhite ? parsed.letter : parsed.letter.toLowerCase();
    }
    return null;
  };

  const errW = placeList(input.white, true);
  if (errW) return { ok: false, error: errW };
  const errB = placeList(input.black, false);
  if (errB) return { ok: false, error: errB };
  if (whiteKings !== 1 || blackKings !== 1) {
    return { ok: false, error: `Position must have exactly 1 White King and 1 Black King (got W:${whiteKings}, B:${blackKings}).` };
  }

  const ranks: string[] = [];
  for (let r = 7; r >= 0; r--) {
    let row = '';
    let empty = 0;
    for (let f = 0; f < 8; f++) {
      const p = grid[r][f];
      if (!p) {
        empty++;
      } else {
        if (empty > 0) {
          row += String(empty);
          empty = 0;
        }
        row += p;
      }
    }
    if (empty > 0) row += String(empty);
    ranks.push(row);
  }

  const rawTurn = typeof input.turn === 'string' ? input.turn.trim().toLowerCase() : 'w';
  const turn = rawTurn === 'b' || rawTurn === 'black' ? 'b' : 'w';
  const rawCastle = typeof input.castling === 'string' ? input.castling.trim() : '-';
  const castling = /^[KQkq]{1,4}$/.test(rawCastle) ? rawCastle : '-';
  const rawEp = typeof input.ep === 'string' ? input.ep.trim().toLowerCase() : '-';
  const ep = /^[a-h][36]$/.test(rawEp) ? rawEp : '-';
  const rawFen = `${ranks.join('/')} ${turn} ${castling} ${ep} 0 1`;

  try {
    const validated = Position.fromFen(rawFen).fen();
    return { ok: true, fen: validated };
  } catch (err) {
    return { ok: false, error: `Constructed position is illegal: ${(err as Error).message}` };
  }
}

function parseShapeColor(raw: unknown): AssistantShapeColor {
  if (typeof raw !== 'string') return 'G';
  const k = raw.trim().toLowerCase();
  return SHAPE_COLORS[k] ?? 'G';
}

export function resolveNagToken(raw: unknown): number {
  if (typeof raw === 'number' && Number.isInteger(raw) && raw >= 1 && raw <= 200) return raw;
  if (typeof raw !== 'string') return 0;
  const s = raw.trim();
  if (!s) return 0;
  if (/^\$\d{1,3}$/.test(s)) return parseInt(s.slice(1), 10);
  const direct = textToNag(s);
  if (direct) return direct;
  const norm = s
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[\s_-]+/g, '');
  return NAG_ALIASES[norm] ?? 0;
}

/** Tokenize a SAN/UCI list or inline move sequence ("1. e4 c5 2. Nf3 d6" or ["e4", "c5", "Nf3"]). */
export function parseMoveTokens(raw: unknown): string[] {
  const pieces: string[] = [];
  if (Array.isArray(raw)) {
    for (const item of raw) {
      if (typeof item === 'string') pieces.push(item);
    }
  } else if (typeof raw === 'string') {
    pieces.push(raw);
  }
  const out: string[] = [];
  for (const chunk of pieces) {
    const cleaned = chunk
      .replace(/\{[^}]*\}/g, ' ')
      .replace(/\b\d+\.+/g, ' ')
      .replace(/[⟨⟩]/g, ' ');
    for (const tok of cleaned.split(/[\s,;]+/)) {
      const t = tok.trim().replace(/[!?]+$/, '');
      if (!t || /^(1-0|0-1|1\/2-1\/2|\*)$/.test(t)) continue;
      out.push(t);
    }
  }
  return out;
}

function currentFenOf(ctx: ToolRunContext): string {
  return ctx.virtualFen || ctx.board?.fen || START_FEN;
}

function pushUi(ctx: ToolRunContext, ...actions: AssistantUiAction[]): void {
  if (!ctx.uiActions) ctx.uiActions = [];
  ctx.uiActions.push(...actions);
}

function resolvePgnPositionAtPly(pgn: string, targetPly: number): { fen: string; ply: number; totalPlies: number; lastMove: string } | null {
  try {
    const games = parseGames(pgn);
    const g = games[0]?.game;
    if (!g) return null;
    const main = [g.root, ...g.mainline()];
    const clamped = Math.max(0, Math.min(main.length - 1, targetPly));
    const { fen, san } = main[clamped];
    return { fen, ply: clamped, totalPlies: main.length - 1, lastMove: clamped ? numberedMove(fen, san) : '' };
  } catch {
    return null;
  }
}

/** The game against a bot has a result: it stays on the screen, and nothing is played in it any more. */
export const isOver = (board: ChatBoardContext): boolean => Boolean(board.result && board.result !== '*');
const sideToMove = (fen: string): 'white' | 'black' => (fen.split(' ')[1] === 'b' ? 'black' : 'white');

/** Why `count` moves cannot be played now in the game against a bot, in Greek and in English; null when they can. */
export function notNowInGame(board: ChatBoardContext | undefined, count: number): [string, string] | null {
  if (!board?.playing) return null;
  if (isOver(board)) return ['Αυτή η παρτίδα τελείωσε.', 'This game is over.'];
  if ((board.ply ?? 0) < (board.totalPlies ?? 0)) return ['Κοιτάς μια παλιότερη θέση. Πήγαινε πρώτα στην τελευταία (πλήκτρο End).', 'You are looking at an earlier position. Go to the last one first (the End key).'];
  if (sideToMove(board.fen) !== board.playing) return ['Περίμενε: παίζει το bot.', 'Wait: it is the turn of the bot.'];
  return count > 1 ? ['Στην παρτίδα με το bot παίζεις μία κίνηση τη φορά.', 'In the game against the bot you play one move at a time.'] : null;
}

/** "Take back my last move", and not "take me back to move 5". */
const TAKE_BACK = /\btake\s+(?!me\b)(?:[\w']+\s+){0,4}back\b|\btakeback\b|\bundo\b|π[άα]ρε\s+(?:\S+\s+){0,4}π[ίι]σω|αν[αά][ίι]ρεσ/iu;

/** In a game against a bot, like the button of the page: the last move of the user goes, and the answer of the bot to it. */
function takeBack(ctx: ToolRunContext): Record<string, unknown> {
  const { pgn = '', totalPlies = 0, playing } = ctx.board!;
  if (isOver(ctx.board!)) return { ok: false, error: 'This game is over.' };
  const now = resolvePgnPositionAtPly(pgn, totalPlies);
  const answered = now !== null && sideToMove(now.fen) === playing;
  const count = answered ? 2 : 1;
  const before = resolvePgnPositionAtPly(pgn, totalPlies - count);
  if (!before || totalPlies < count) return { ok: false, error: 'The user has not played a move yet.' };
  pushUi(ctx, { kind: 'remove_last', count });
  ctx.virtualFen = before.fen;
  ctx.seenFens.add(before.fen);
  return { ok: true, tookBack: `the last move of the user${answered ? ' and the answer of the bot' : ''}`, resultingFen: before.fen, lastMove: before.lastMove };
}

export function createBoardTools(lib?: Library): RegisteredTool[] {
  return [
    {
      tier: 'read',
      labelEl: 'Κινήσεις σκακιέρας',
      labelEn: 'Play moves',
      schema: {
        name: 'board_play_moves',
        description:
          'Plays one or more verified chess moves on the active board (mainline or sideline variation), with optional comment and NAG symbols on the final move. Opens a new board if none is open. Every move is strictly verified for legality.',
        parameters: {
          type: 'object',
          properties: {
            moves: {
              type: 'array',
              items: { type: 'string' },
              description: 'Ordered SAN or UCI moves from the active position (e.g. ["e4", "c5", "Nf3"])',
            },
            fromStart: {
              type: 'boolean',
              description: 'If true, plays the moves from the starting position, on a new board: to show an opening or a line from move 1',
            },
            asVariation: {
              type: 'boolean',
              description: 'If true, adds the sequence as a variation instead of following the mainline',
            },
            comment: {
              type: 'string',
              description: 'Optional comment to attach to the last played move',
            },
            symbols: {
              type: 'array',
              items: { type: 'string' },
              description: 'Optional NAG symbols for the last played move (e.g. ["!", "+="])',
            },
          },
          required: ['moves'],
        },
      },
      execute: async (args, ctx) => {
        const tokens = parseMoveTokens(args.moves);
        if (!tokens.length) return { ok: false, error: 'No moves provided.' };
        const fromStart = args.fromStart === true;
        const notNow = fromStart ? null : notNowInGame(ctx.board, tokens.length);
        if (notNow) return { ok: false, error: `${notNow[1]} Nothing was played.` };
        const pos = Position.fromFen(fromStart ? START_FEN : currentFenOf(ctx));
        const ucis: string[] = [];
        const sans: string[] = [];
        for (const tok of tokens.slice(0, 40)) {
          const mv = pos.parseSan(tok) || pos.parseUci(tok);
          if (!mv) {
            ctx.rejectedMoveTokens?.add(tok.replace(/[+#!?]+$/, ''));
            const sample = pos.legalMoves().slice(0, 24).map((m) => pos.san(m));
            return {
              ok: false,
              illegalMove: tok,
              illegalFen: pos.fen(),
              error: `Illegal move "${tok}" at ply ${ucis.length} from ${pos.fen()}. Nothing was played.`,
              legalUpTo: sans,
              legalMovesSample: sample,
            };
          }
          const which = unclearMoves(pos, mv, tok);
          if (which.length) return { ok: false, error: `"${tok}" can be ${which.join(' or ')}. Nothing was played.` };
          sans.push(pos.san(mv));
          ucis.push(pos.moveToUci(mv));
          pos.makeMove(mv);
          ctx.seenFens.add(pos.fen());
        }
        ctx.virtualFen = pos.fen();
        const path = ctx.virtualPath ?? ctx.board?.movePath;
        ctx.virtualPath = !fromStart && path ? [...path, ...ucis] : undefined;
        const asVariation = Boolean(args.asVariation) && !fromStart;
        const actions: AssistantUiAction[] = [
          ...(fromStart ? [{ kind: 'load_game' as const, fen: START_FEN, newTab: true }] : []),
          { kind: 'play_moves', ucis, ...(asVariation ? { asVariation: true } : {}) },
        ];
        if (typeof args.comment === 'string' && args.comment.trim()) {
          actions.push({ kind: 'set_comment', text: args.comment.trim(), mode: 'replace' });
        }
        if (Array.isArray(args.symbols) && args.symbols.length) {
          const nags = args.symbols.map(resolveNagToken).filter((n) => n > 0);
          if (nags.length) actions.push({ kind: 'set_nags', nags, mode: 'add' });
        }
        pushUi(ctx, ...actions);
        // "The first 8 moves" are 16 of these, and small models stop at 8
        const asked = fromStart ? Number(/\b(\d{1,2})\s+moves\b/i.exec(ctx.userMessage ?? '')?.[1] ?? 0) : 0;
        return {
          ok: true,
          playedSan: sans,
          playedUci: ucis,
          resultingFen: pos.fen(),
          sideToMove: pos.turn === 0 ? 'white' : 'black',
          ...(sans.length <= asked && asked > 2 ? { note: `The board is only at move ${Math.ceil(sans.length / 2)} and the user asked for ${asked} moves, ${asked} of each side: play the rest from here now, without fromStart.` } : {}),
        };
      },
    },
    {
      tier: 'read',
      labelEl: 'Πλοήγηση σκακιέρας',
      labelEn: 'Navigate board',
      schema: {
        name: 'board_navigate',
        description: 'Navigates the active game board. Use mainline to return to the main move at the fork, nextVariation to select the next alternative, or start, end, back, forward, moveNumber or ply.',
        parameters: {
          type: 'object',
          properties: {
            target: {
              type: 'string',
              enum: ['start', 'end', 'back', 'forward', 'moveNumber', 'ply', 'mainline', 'nextVariation'],
              description: 'Where to move on the game tree',
            },
            ply: {
              type: 'number',
              description: 'Half-move index when target is "ply" (0 = start, 1 = 1.White, 2 = 1...Black, etc.)',
            },
            moveNumber: {
              type: 'number',
              description: 'Fullmove number when target is "moveNumber"',
            },
            side: {
              type: 'string',
              enum: ['white', 'black'],
              description: 'Side for moveNumber (default white)',
            },
            steps: {
              type: 'number',
              description: 'Number of half-moves for "back" or "forward" (default 1)',
            },
          },
          required: ['target'],
        },
      },
      execute: async (args, ctx) => {
        const target = args.target === 'moveNumber' ? 'ply' : String(args.target ?? '');
        if (!['start', 'end', 'back', 'forward', 'ply', 'mainline', 'nextVariation'].includes(target)) {
          return { ok: false, error: 'Invalid navigation target.' };
        }
        if (target === 'back' && ctx.board?.playing && TAKE_BACK.test(ctx.userMessage ?? '')) return takeBack(ctx);
        const steps = typeof args.steps === 'number' ? Math.max(1, Math.min(200, Math.round(args.steps))) : 1;
        let ply: number | undefined;
        if (target === 'ply') {
          const byPly = typeof args.ply === 'number' && Number.isFinite(args.ply);
          const byNumber = typeof args.moveNumber === 'number' && Number.isFinite(args.moveNumber);
          if (byNumber && (!byPly || args.target === 'moveNumber')) {
            const mn = Math.max(1, Math.round(args.moveNumber as number));
            ply = args.side === 'black' ? mn * 2 : mn * 2 - 1;
          } else if (byPly) {
            ply = Math.max(0, Math.round(args.ply as number));
          } else {
            return { ok: false, error: 'Give moveNumber when target is "moveNumber", or ply when it is "ply".' };
          }
        }

        const action: Extract<AssistantUiAction, { kind: 'navigate' }> = {
          kind: 'navigate',
          target: target as Extract<AssistantUiAction, { kind: 'navigate' }>['target'],
          ...(ply !== undefined ? { ply } : {}),
          ...(target === 'back' || target === 'forward' ? { steps } : {}),
        };

        const board = ctx.board;
        if (isVariationTarget(target) && (!board?.pgn || board.playing || board.variationNavigationBlocked)) {
          return { ok: false, error: 'Open a game for analysis before switching variations.' };
        }
        if (!board?.pgn) {
          pushUi(ctx, action);
          return { ok: true, target, ...(ply !== undefined ? { ply } : {}) };
        }
        const parsed = parseGames(board.pgn)[0];
        if (!parsed || parsed.error) return { ok: false, error: 'The game notation is incomplete.' };
        const game = parsed.game;
        const current = selectedNode(game, ctx.virtualPath || currentFenOf(ctx) !== board.fen
          ? { fen: currentFenOf(ctx), movePath: ctx.virtualPath }
          : board);
        if (!current) return { ok: false, error: 'The current position is not uniquely identified in the game.' };
        const choose = board.variationDialog && target === 'forward' && steps === 1 && current.children.length > 1;
        const node = choose ? current : navigationTarget(game, current, action);
        const atEnd = node.children.length === 0;
        const inVariation = !node.isMainline();
        const lastMove = node.parent ? numberedMove(node.fen, node.san) : '';
        const moved = node !== current;
        if (moved || choose) pushUi(ctx, action);
        ctx.virtualFen = node.fen;
        ctx.virtualPath = pathOf(node);
        ctx.seenFens.add(node.fen);
        return {
          ok: true,
          target,
          ...(ply !== undefined ? { ply } : {}),
          resultingFen: node.fen,
          lastMove,
          currentPly: node.ply,
          totalPlies: game.mainlineEnd().ply,
          moved,
          ...(choose ? { variationChoices: node.children.map(child => child.san) } : {}),
          atEnd,
          inVariation,
          ...(atEnd ? { note: inVariation ? 'End of the recorded variation.' : 'End of the recorded game.' } : {}),
        };
      },
    },
    {
      tier: 'read',
      labelEl: 'Σχολιασμός κίνησης',
      labelEn: 'Annotate move',
      schema: {
        name: 'board_annotate',
        description:
          'Adds, appends, replaces, or clears comments and/or NAG symbols (!, !!, ?, ??, !?, ?!, □, =, +=, =+, +/-, -/+, +-, -+, ∞, N) on the current move of the active board.',
        parameters: {
          type: 'object',
          properties: {
            comment: { type: 'string', description: 'Comment text to set or append (empty string clears when commentMode is "replace")' },
            commentMode: { type: 'string', enum: ['replace', 'append'], description: 'Whether to replace or append to existing comment (default replace)' },
            beforeMove: { type: 'boolean', description: 'If true, writes a pre-move comment before the move instead of after' },
            symbols: {
              type: 'array',
              items: { type: 'string' },
              description: 'Symbols or names to apply, e.g. ["!", "+="] or ["blunder"] or ["□"]',
            },
            nagMode: {
              type: 'string',
              enum: ['add', 'replace', 'clear'],
              description: 'How to update NAG symbols (default add; use "clear" to remove all NAGs on current move)',
            },
          },
          required: [],
        },
      },
      execute: async (args, ctx) => {
        let didAny = false;
        const appliedNags: number[] = [];
        if (typeof args.comment === 'string') {
          const mode = args.commentMode === 'append' ? 'append' : 'replace';
          pushUi(ctx, {
            kind: 'set_comment',
            text: args.comment.trim(),
            mode,
            ...(args.beforeMove === true ? { before: true } : {}),
          });
          didAny = true;
        }
        const nagMode = args.nagMode === 'clear' || args.nagMode === 'replace' ? args.nagMode : 'add';
        if (nagMode === 'clear') {
          pushUi(ctx, { kind: 'set_nags', nags: [], mode: 'clear' });
          didAny = true;
        } else if (Array.isArray(args.symbols) && args.symbols.length) {
          for (const raw of args.symbols) {
            const n = resolveNagToken(raw);
            if (n > 0) appliedNags.push(n);
          }
          if (!appliedNags.length) {
            return { ok: false, error: 'None of the provided NAG symbols were recognized.' };
          }
          pushUi(ctx, { kind: 'set_nags', nags: appliedNags, mode: nagMode });
          didAny = true;
        }
        if (!didAny) return { ok: false, error: 'Provide comment, symbols, or nagMode="clear".' };
        return {
          ok: true,
          commentUpdated: typeof args.comment === 'string',
          nags: appliedNags,
          nagMode,
        };
      },
    },
    {
      tier: 'read',
      labelEl: 'Βέλη & τετράγωνα',
      labelEn: 'Board graphics',
      schema: {
        name: 'board_draw_shapes',
        description:
          'Draws colored arrows and/or highlighted squares on the active board, or clears existing graphics (set clearFirst: true with empty arrays).',
        parameters: {
          type: 'object',
          properties: {
            arrows: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  move: { type: 'string', description: 'A legal move on the board now, like "Bxh3": its squares are found on their own' },
                  from: { type: 'string', description: 'Origin square (a1-h8), for an arrow that is not such a move' },
                  to: { type: 'string', description: 'Target square (a1-h8)' },
                  color: { type: 'string', enum: ['green', 'red', 'yellow', 'blue'], description: 'Arrow color (default green)' },
                },
                required: [],
              },
              description: 'Arrows to draw on the board',
            },
            squares: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  square: { type: 'string', description: 'Square to highlight (a1-h8)' },
                  color: { type: 'string', enum: ['green', 'red', 'yellow', 'blue'], description: 'Highlight color (default green)' },
                },
                required: ['square'],
              },
              description: 'Squares to highlight on the board',
            },
            clearFirst: {
              type: 'boolean',
              description: 'If true, clears existing arrows and highlights before drawing',
            },
          },
          required: [],
        },
      },
      execute: async (args, ctx) => {
        const shapes: Array<{ color: AssistantShapeColor; from: number; to: number }> = [];
        const invalid: string[] = [];
        const pos = Position.fromFen(currentFenOf(ctx));
        const ownIdea = Boolean(ctx.userMessage && picksOwnMoves(ctx.userMessage));
        if (Array.isArray(args.arrows)) {
          for (const a of args.arrows.slice(0, 20)) {
            if (!a || typeof a !== 'object') continue;
            const rec = a as Record<string, unknown>;
            const named = typeof rec.move === 'string' && rec.move.trim();
            const mv = named ? pos.parseSan(named) || pos.parseUci(named) : 0;
            const from = mv ? moveFrom(mv) : parseSquare0x88(String(rec.from ?? ''));
            const to = mv ? moveTo(mv) : parseSquare0x88(String(rec.to ?? ''));
            if (from < 0 || to < 0) {
              invalid.push(named ? `${named} is not a legal move here` : `${rec.from}->${rec.to}`);
              continue;
            }
            if (!mv && ownIdea && !canReach(pos, from, to)) {
              return { ok: false, error: `Nothing was drawn: the piece on ${rec.from} does not move to ${rec.to}. For a move give its name, like {"move": "Bxh3"}.` };
            }
            shapes.push({ color: parseShapeColor(rec.color), from, to });
          }
        }
        if (Array.isArray(args.squares)) {
          for (const s of args.squares.slice(0, 20)) {
            if (!s || typeof s !== 'object') continue;
            const rec = s as Record<string, unknown>;
            const sq = parseSquare0x88(String(rec.square ?? ''));
            if (sq < 0) {
              invalid.push(String(rec.square ?? ''));
              continue;
            }
            shapes.push({ color: parseShapeColor(rec.color), from: sq, to: sq });
          }
        }
        const clearFirst = Boolean(args.clearFirst);
        if (!shapes.length && !clearFirst) {
          return { ok: false, error: 'No valid arrows or squares provided.', invalid };
        }
        // Arrows the user did not spell out are the assistant's own ideas: an engine has to look at the position first
        if (ownIdea && shapes.some((s) => s.from !== s.to) && !ctx.badges.some((b) => ENGINE_CHECKS.has(b.name))) {
          return {
            ok: false,
            needsEngineCheck: true,
            instruction: 'Nothing was drawn yet. Call `verify_with_stockfish` for this position first, then call `board_draw_shapes` again with moves from its lines.',
          };
        }
        pushUi(ctx, { kind: 'draw_shapes', shapes, ...(clearFirst ? { clearFirst: true } : {}) });
        return { ok: true, drawn: shapes.length, clearedFirst: clearFirst, ...(invalid.length ? { invalid } : {}) };
      },
    },
    {
      tier: 'read',
      labelEl: 'Επεξεργασία παρτίδας',
      labelEn: 'Edit game',
      schema: {
        name: 'board_edit_game',
        description:
          'Edits the active game tree (promote variation, make mainline, delete variation/remaining moves, strip_comments, strip_variations, strip_all, undo/redo), updates PGN headers (White, Black, Event, Result, etc.), or sets up a custom position via exact piece lists (`pieces`, PREFERRED over raw FEN!) or FEN / PGN.',
        parameters: {
          type: 'object',
          properties: {
            treeOp: {
              type: 'string',
              enum: [
                'promote',
                'make_mainline',
                'delete_variation',
                'delete_remaining',
                'undo',
                'redo',
                'strip_comments',
                'strip_variations',
                'strip_all',
              ],
              description:
                'Tree edit or cleanup operation: "strip_comments" removes all comments/NAGs/arrows, "strip_variations" removes all sidelines, "strip_all" leaves only a clean mainline with zero comments/variations/clocks/evals (undoable)',
            },
            removeLast: {
              type: 'number',
              description:
                'Removes the last N moves of the open game, as in "remove the last two moves" (each move of one side counts as one). Going back with board_navigate removes nothing.',
            },
            headers: {
              type: 'object',
              description: 'Header fields to update',
              // spelled out: some services refuse an object without properties
              properties: Object.fromEntries([...ALLOWED_HEADERS].map((h) => [h, { type: 'string' }])),
            },
            pieces: {
              type: 'object',
              description:
                'PREFERRED way to set up any custom position (endgame study, Lucena, Philidor, or user-listed pieces): pass white and black piece coordinate lists so the server builds the exact FEN with zero counting errors!',
              properties: {
                white: {
                  type: 'array',
                  items: { type: 'string' },
                  description: 'White pieces with squares, e.g. ["Ke5", "Pe6", "Ra1"] (bare square like "e6" = pawn)',
                },
                black: {
                  type: 'array',
                  items: { type: 'string' },
                  description: 'Black pieces with squares, e.g. ["Ke7", "Rb6"]',
                },
                turn: { type: 'string', enum: ['w', 'b', 'white', 'black'], description: 'Side to move (default "w")' },
                castling: { type: 'string', description: 'Optional castling rights (default "-")' },
                ep: { type: 'string', description: 'Optional en passant square (default "-")' },
              },
              required: ['white', 'black'],
            },
            loadFen: { type: 'string', description: 'Valid FEN string to set up on the board (use `pieces` instead whenever pieces are listed by square!)' },
            loadPgn: { type: 'string', description: 'Valid PGN game to load on the board' },
            orientation: { type: 'string', enum: ['white', 'black'], description: 'Board orientation when loading FEN/PGN/pieces' },
            newTab: { type: 'boolean', description: 'If true when loading FEN/PGN/pieces, opens in a new board tab instead of replacing the current one' },
            title: { type: 'string', description: 'Optional tab title when opening a new board tab' },
          },
          required: [],
        },
      },
      execute: async (args, ctx) => {
        let didAny = false;
        if (args.pieces && typeof args.pieces === 'object' && !Array.isArray(args.pieces)) {
          const p = args.pieces as Record<string, unknown>;
          const built = buildFenFromPieces({
            white: p.white,
            black: p.black,
            turn: p.turn,
            castling: p.castling,
            ep: p.ep,
          });
          if (!built.ok) return { ok: false, error: built.error };
          ctx.virtualFen = built.fen;
          ctx.seenFens.add(built.fen);
          pushUi(ctx, {
            kind: 'load_game',
            fen: built.fen,
            ...(args.orientation === 'white' || args.orientation === 'black' ? { orientation: args.orientation } : {}),
            ...(args.newTab === true ? { newTab: true } : {}),
            ...(typeof args.title === 'string' && args.title.trim() ? { title: args.title.trim() } : {}),
          });
          didAny = true;
        } else if (typeof args.loadFen === 'string' && args.loadFen.trim()) {
          const fen = args.loadFen.trim();
          let normFen: string;
          try {
            normFen = Position.fromFen(fen).fen();
          } catch {
            return { ok: false, error: `Invalid FEN: ${fen}` };
          }
          ctx.virtualFen = normFen;
          ctx.seenFens.add(normFen);
          pushUi(ctx, {
            kind: 'load_game',
            fen: normFen,
            ...(args.orientation === 'white' || args.orientation === 'black' ? { orientation: args.orientation } : {}),
            ...(args.newTab === true ? { newTab: true } : {}),
            ...(typeof args.title === 'string' && args.title.trim() ? { title: args.title.trim() } : {}),
          });
          didAny = true;
        } else if (typeof args.loadPgn === 'string' && args.loadPgn.trim()) {
          const pgn = args.loadPgn.trim();
          const parsed = parseGames(pgn);
          const g = parsed[0]?.game;
          if (!g) return { ok: false, error: 'Could not parse any valid game from PGN.' };
          const main = g.mainline();
          const endFen = main.length ? main[main.length - 1].fen : g.root.fen;
          ctx.virtualFen = g.root.fen;
          ctx.seenFens.add(g.root.fen);
          ctx.seenFens.add(endFen);
          pushUi(ctx, {
            kind: 'load_game',
            pgn,
            ...(args.orientation === 'white' || args.orientation === 'black' ? { orientation: args.orientation } : {}),
            ...(args.newTab === true ? { newTab: true } : {}),
            ...(typeof args.title === 'string' && args.title.trim() ? { title: args.title.trim() } : {}),
          });
          didAny = true;
        }
        if (args.headers && typeof args.headers === 'object' && !Array.isArray(args.headers)) {
          const clean: Record<string, string> = {};
          for (const [k, v] of Object.entries(args.headers as Record<string, unknown>)) {
            if (ALLOWED_HEADERS.has(k) && typeof v === 'string') clean[k] = v.trim();
          }
          if (Object.keys(clean).length) {
            pushUi(ctx, { kind: 'set_headers', headers: clean });
            didAny = true;
          }
        }
        if (
          typeof args.treeOp === 'string' &&
          [
            'promote',
            'make_mainline',
            'delete_variation',
            'delete_remaining',
            'undo',
            'redo',
            'strip_comments',
            'strip_variations',
            'strip_all',
          ].includes(args.treeOp)
        ) {
          pushUi(ctx, {
            kind: 'edit_tree',
            op: args.treeOp as
              | 'promote'
              | 'make_mainline'
              | 'delete_variation'
              | 'delete_remaining'
              | 'undo'
              | 'redo'
              | 'strip_comments'
              | 'strip_variations'
              | 'strip_all',
          });
          didAny = true;
        }
        const count = typeof args.removeLast === 'number' ? Math.min(400, Math.round(args.removeLast)) : 0;
        if (count > 0) {
          pushUi(ctx, { kind: 'remove_last', count });
          const left = ctx.board?.pgn ? resolvePgnPositionAtPly(ctx.board.pgn, (ctx.board.totalPlies ?? 0) - count) : null;
          if (!left) return { ok: true, removed: count };
          ctx.virtualFen = left.fen;
          ctx.seenFens.add(left.fen);
          return { ok: true, removed: left.totalPlies - left.ply, lastMoveNow: left.lastMove || 'none, the board is at the start', resultingFen: left.fen };
        }
        if (!didAny) return { ok: false, error: 'No valid edit operation provided.' };
        return { ok: true, ...(ctx.virtualFen ? { resultingFen: ctx.virtualFen } : {}) };
      },
    },
    {
      tier: 'read',
      labelEl: 'Έλεγχος σκακιέρας',
      labelEn: 'Board controls',
      schema: {
        name: 'board_controls',
        description:
          'Controls the active board layout, size, panels, visibility options, and voice mode directly (never send the user to Settings for these): flip board, change layoutMode ("below" puts moves below the board and with PDF open stacks PDF left + big board with moves below on right; "board" is board-only; "moves" is board+moves; "columns" is 2 columns; "full" is default), resize boardSize ("max"|"large"|"default"|"compact"), show/hide gameHeader (White & Black player names and opening header), toggle pdfPanel, bookView, videoPanel, Engine/Reference/Full Analysis/Symbols panels, evalGraph, engineArrows, badges, reviewArrows, showClocks, showEvals, start Full Game Analysis, or stop live voice listening (stopVoice: true).',
        parameters: {
          type: 'object',
          properties: {
            flip: { type: 'boolean', description: 'Toggle board orientation' },
            orientation: { type: 'string', enum: ['white', 'black'], description: 'Set explicit board orientation' },
            layoutMode: {
              type: 'string',
              enum: ['full', 'columns', 'below', 'moves', 'board'],
              description: 'Board layout: "below" puts moves under the board (ideal with PDF side-by-side!), "board" shows board only, "moves" shows board + moves, "columns" uses 2 columns, "full" is default',
            },
            boardSize: {
              type: 'string',
              enum: ['max', 'large', 'default', 'compact'],
              description: 'Set board size: "max" makes the board as large as possible, "large" enlarges it, "default" resets sizes, "compact" shrinks it',
            },
            gameHeader: {
              type: 'boolean',
              description: 'Show (true) or hide/close (false) the White & Black player names and opening header bar above the moves',
            },
            pdfPanel: { type: 'boolean', description: 'Open (true) or close (false) the PDF/EPUB book panel beside the board' },
            pdfPage: { type: 'number', description: 'Jump directly to this 1-based page number inside the PDF book panel (automatically opens the PDF panel)' },
            pdfSearch: {
              type: 'string',
              description: 'Search text (chapter name, player, endgame term like "Lucena" or "Philidor") inside the open PDF book and jump directly to the matching page (automatically opens the PDF panel)',
            },
            bookView: { type: 'boolean', description: 'Toggle clean Book View notation layout (true/false)' },
            videoPanel: { type: 'boolean', description: 'Open (true) or close (false) the YouTube/Twitch/Kick video panel' },
            videoUrl: { type: 'string', description: 'YouTube, Twitch, or Kick URL to load and play directly inside the board video panel' },
            copyClipboard: {
              type: 'string',
              enum: ['fen', 'pgn'],
              description: 'Copy the current board position ("fen") or full game ("pgn") directly to the user\'s clipboard',
            },
            evalGraph: { type: 'boolean', description: 'Show (true) or hide (false) the evaluation graph' },
            engineArrows: { type: 'boolean', description: 'Show (true) or hide (false) engine best-move arrows on the board' },
            badges: { type: 'boolean', description: 'Show (true) or hide (false) move quality badges on the board' },
            reviewArrows: { type: 'boolean', description: 'Show (true) or hide (false) analysis arrows on the board' },
            showClocks: { type: 'boolean', description: 'Show (true) or hide (false) clock times ([%clk]) in the notation' },
            showEvals: { type: 'boolean', description: 'Show (true) or hide (false) evaluations ([%eval]) in the notation' },
            openEngine: { type: 'boolean', description: 'Open (true) or close (false) the local Engine panel' },
            openReference: { type: 'boolean', description: 'Open (true) or close (false) the Reference opening tree panel' },
            openFullAnalysis: { type: 'boolean', description: 'Open (true) or close (false) the Full Analysis panel' },
            openSymbols: { type: 'boolean', description: 'Open (true) or close (false) the Symbols & graphics panel' },
            startFullAnalysis: { type: 'boolean', description: 'Immediately start Full Game Analysis on the open game' },
            analysisPreset: { type: 'string', enum: ['fast', 'normal', 'deep'], description: 'Depth preset when starting Full Analysis (default fast)' },
            analysisSides: { type: 'string', enum: ['both', 'white', 'black'], description: 'Which sides to analyze (default both)' },
            stopVoice: { type: 'boolean', description: 'Set true to immediately turn off live microphone voice listening' },
          },
          required: [],
        },
      },
      execute: async (args, ctx) => {
        const panes: Partial<Record<'engine' | 'tree' | 'review' | 'symbols', boolean>> = {};
        if (typeof args.openEngine === 'boolean') panes.engine = args.openEngine;
        if (typeof args.openReference === 'boolean') panes.tree = args.openReference;
        if (typeof args.openFullAnalysis === 'boolean') panes.review = args.openFullAnalysis;
        if (typeof args.openSymbols === 'boolean') panes.symbols = args.openSymbols;
        const startFullAnalysis =
          args.startFullAnalysis === true
            ? {
                preset:
                  args.analysisPreset === 'normal' || args.analysisPreset === 'deep'
                    ? (args.analysisPreset as 'normal' | 'deep')
                    : ('fast' as const),
                sides:
                  args.analysisSides === 'white' || args.analysisSides === 'black'
                    ? (args.analysisSides as 'white' | 'black')
                    : ('both' as const),
              }
            : undefined;
        if (startFullAnalysis) panes.review = true;
        const flip = args.flip === true;
        const stopVoice = args.stopVoice === true;
        const orientation = args.orientation === 'white' || args.orientation === 'black' ? args.orientation : undefined;
        const layoutMode =
          typeof args.layoutMode === 'string' && ['full', 'columns', 'below', 'moves', 'board'].includes(args.layoutMode)
            ? (args.layoutMode as 'full' | 'columns' | 'below' | 'moves' | 'board')
            : undefined;
        const boardSize =
          typeof args.boardSize === 'string' && ['max', 'large', 'default', 'compact'].includes(args.boardSize)
            ? (args.boardSize as 'max' | 'large' | 'default' | 'compact')
            : undefined;
        const pdfPanel = typeof args.pdfPanel === 'boolean' ? args.pdfPanel : undefined;
        const rawPdfPage = Number(args.pdfPage);
        const pdfPage = Number.isFinite(rawPdfPage) && rawPdfPage >= 1 ? Math.round(rawPdfPage) : undefined;
        const pdfSearch = typeof args.pdfSearch === 'string' && args.pdfSearch.trim() ? args.pdfSearch.trim().slice(0, 120) : undefined;
        const bookView = typeof args.bookView === 'boolean' ? args.bookView : undefined;
        const videoPanel = typeof args.videoPanel === 'boolean' ? args.videoPanel : undefined;
        const rawVideoUrl = typeof args.videoUrl === 'string' && args.videoUrl.trim() ? args.videoUrl.trim() : undefined;
        const parsedVideoId = rawVideoUrl ? parseVideoUrl(rawVideoUrl) : null;
        if (rawVideoUrl && !parsedVideoId) {
          return { ok: false, error: 'Unsupported video link. Provide a valid YouTube, Twitch, or Kick URL.' };
        }
        const copyClipboard =
          args.copyClipboard === 'fen' || args.copyClipboard === 'pgn' ? (args.copyClipboard as 'fen' | 'pgn') : undefined;

        const uiPatch: Record<string, unknown> = {};
        if (typeof args.gameHeader === 'boolean') uiPatch.gameHeader = args.gameHeader;
        if (typeof args.evalGraph === 'boolean') uiPatch.evalGraph = args.evalGraph;
        if (typeof args.engineArrows === 'boolean') uiPatch.engineArrows = args.engineArrows;
        if (typeof args.badges === 'boolean') uiPatch.reviewBadges = args.badges;
        if (typeof args.reviewArrows === 'boolean') uiPatch.reviewArrows = args.reviewArrows;
        if (typeof args.showClocks === 'boolean') uiPatch.showClocks = args.showClocks;
        if (typeof args.showEvals === 'boolean') uiPatch.showEvals = args.showEvals;

        const onlyInAnalysis =
          Object.keys(panes).length > 0 ||
          Boolean(startFullAnalysis) ||
          Boolean(layoutMode) ||
          Boolean(boardSize) ||
          pdfPanel !== undefined ||
          pdfPage !== undefined ||
          Boolean(pdfSearch) ||
          bookView !== undefined ||
          videoPanel !== undefined ||
          Boolean(rawVideoUrl) ||
          Object.keys(uiPatch).length > 0;
        const hasBoardView = flip || Boolean(orientation) || onlyInAnalysis;

        if (ctx.board?.playing && onlyInAnalysis) {
          if (!isOver(ctx.board)) return { ok: false, error: 'The game against the bot goes on: only flip, orientation, copyClipboard and stopVoice work there. The engine, the books and the other panels open when it is over.' };
          // as the button "Analyse the game" of the page: on a board of its own
          pushUi(ctx, { kind: 'load_game', pgn: ctx.board.pgn, newTab: true });
        }
        if (!hasBoardView && !stopVoice && !copyClipboard) {
          return { ok: false, error: 'No board control action specified.' };
        }
        if (hasBoardView) {
          pushUi(ctx, {
            kind: 'board_view',
            ...(flip ? { flip: true } : {}),
            ...(orientation ? { orientation } : {}),
            ...(Object.keys(panes).length ? { panes } : {}),
            ...(layoutMode ? { layoutMode } : {}),
            ...(boardSize ? { boardSize } : {}),
            ...(pdfPanel !== undefined ? { pdfPanel } : pdfPage !== undefined || pdfSearch ? { pdfPanel: true } : {}),
            ...(pdfPage !== undefined ? { pdfPage } : {}),
            ...(pdfSearch ? { pdfSearch } : {}),
            ...(bookView !== undefined ? { bookView } : {}),
            ...(videoPanel !== undefined ? { videoPanel } : rawVideoUrl ? { videoPanel: true } : {}),
            ...(rawVideoUrl ? { videoUrl: rawVideoUrl } : {}),
            ...(Object.keys(uiPatch).length ? { uiPatch } : {}),
            ...(startFullAnalysis ? { startFullAnalysis } : {}),
          });
        }
        if (copyClipboard) {
          pushUi(ctx, { kind: 'copy_clipboard', format: copyClipboard });
        }
        if (stopVoice) {
          pushUi(ctx, { kind: 'stop_voice' });
        }
        return {
          ok: true,
          flip,
          orientation: orientation ?? null,
          layoutMode: layoutMode ?? null,
          boardSize: boardSize ?? null,
          pdfPanel: pdfPanel ?? (pdfPage !== undefined || pdfSearch ? true : null),
          pdfPage: pdfPage ?? null,
          pdfSearch: pdfSearch ?? null,
          videoPanel: videoPanel ?? (rawVideoUrl ? true : null),
          videoLoaded: Boolean(rawVideoUrl),
          copiedClipboard: copyClipboard ?? null,
          bookView: bookView ?? null,
          uiPatch,
          panes,
          startedFullAnalysis: Boolean(startFullAnalysis),
          stoppedVoice: stopVoice,
        };
      },
    },
    {
      tier: 'read',
      labelEl: 'Αλλαγή ρυθμίσεων',
      labelEn: 'Update settings',
      schema: {
        name: 'change_app_settings',
        description:
          'Directly changes Ruru Chess visual, board, notation, sound, voice, or language settings immediately (do NOT tell the user to open Settings when you can apply their preference directly here).',
        parameters: {
          type: 'object',
          properties: {
            theme: {
              type: 'string',
              enum: ['light', 'dark', 'black', 'christmas', 'velvet', 'baroque', 'chesterfield', 'tartan', 'argyle'],
              description: 'App color theme ("black": pure black for AMOLED screens)',
            },
            boardTheme: {
              type: 'string',
              enum: BOARD_THEME_IDS,
              description:
                'Colors of the board squares: "wood-grain" (textured wood, the default), "wood" (flat wood), "classic" (plain brown), "blue", "green", "slate" (blue-gray), "gray". For a dark or light app use `theme`.',
            },
            pieceSet: { type: 'string', enum: ['cburnett', 'merida'], description: 'Chess piece set' },
            boardFrame: { type: 'string', enum: ['none', 'wood', 'evergreen'], description: 'Board border frame' },
            showCoordinates: { type: 'boolean', description: 'Show rank/file coordinates on the board' },
            legalDots: { type: 'boolean', description: 'Show legal move dots' },
            lastMoveHighlight: { type: 'boolean', description: 'Highlight the last move played' },
            oneClick: { type: 'boolean', description: 'Enable one-click move on target square' },
            typeMoves: { type: 'boolean', description: 'Show a box under the board where moves are typed with the keyboard (Nf3 + Enter)' },
            notation: { type: 'string', enum: ['figurine', 'letters', 'greek'], description: 'Move notation style' },
            notationSize: { type: 'number', description: 'Notation font size in px (13, 14.5, 16, or 18)' },
            language: {
              type: 'string',
              enum: ['el', 'en', 'fr', 'de', 'es', 'ru', 'uk', 'tr', 'uz', 'pt', 'zh'],
              description: 'App interface language',
            },
            sound: { type: 'boolean', description: 'Enable (true) or mute (false) move sounds' },
            snow: { type: 'boolean', description: 'Toggle gentle falling snow' },
            zoom: { type: 'number', description: 'Interface zoom percent (80 to 160, e.g. 90, 100, 110, 125; also accepts 0.9..1.5 scale)' },
            animationMs: { type: 'number', description: 'Piece move animation duration in milliseconds (0 = instant/off, up to 600)' },
            voiceHandsFree: { type: 'boolean', description: 'Toggle hands-free voice listening when opening a board' },
            voicePushToTalk: { type: 'boolean', description: 'Toggle push-to-talk voice mode (hold Space)' },
            voiceSpeakOpponent: { type: 'boolean', description: 'Toggle speaking opponent moves aloud' },
          },
          required: [],
        },
      },
      execute: async (args, ctx) => {
        const patch: Record<string, unknown> = {};
        const uiPatch: Record<string, unknown> = {};
        const validThemes = new Set(['light', 'dark', 'black', 'christmas', 'velvet', 'baroque', 'chesterfield', 'tartan', 'argyle']);
        const validLangs = new Set(['el', 'en', 'fr', 'de', 'es', 'ru', 'uk', 'tr', 'uz', 'pt', 'zh']);

        if (typeof args.theme === 'string' && validThemes.has(args.theme)) uiPatch.theme = args.theme;
        if (typeof args.boardTheme === 'string' && args.boardTheme.trim()) {
          const board = args.boardTheme.trim().toLowerCase();
          if (BOARD_THEME_IDS.includes(board)) patch.boardTheme = board;
          // "dark", "light", "velvet"... are themes of the whole app
          else if (validThemes.has(board)) uiPatch.theme ??= board;
          else return { ok: false, error: `Unknown boardTheme "${board}". Choose one of: ${BOARD_THEME_IDS.join(', ')}.` };
        }
        if (args.pieceSet === 'cburnett' || args.pieceSet === 'merida') patch.pieceSet = args.pieceSet;
        if (args.boardFrame === 'none' || args.boardFrame === 'wood' || args.boardFrame === 'evergreen') uiPatch.boardFrame = args.boardFrame;
        if (typeof args.showCoordinates === 'boolean') patch.showCoordinates = args.showCoordinates;
        if (typeof args.legalDots === 'boolean') uiPatch.legalDots = args.legalDots;
        if (typeof args.lastMoveHighlight === 'boolean') uiPatch.lastMoveHighlight = args.lastMoveHighlight;
        if (typeof args.oneClick === 'boolean') uiPatch.oneClick = args.oneClick;
        if (typeof args.typeMoves === 'boolean') uiPatch.typeMoves = args.typeMoves;
        if (args.notation === 'figurine' || args.notation === 'letters' || args.notation === 'greek') uiPatch.notation = args.notation;
        if (typeof args.notationSize === 'number' && [13, 14.5, 16, 18].includes(args.notationSize)) uiPatch.notationSize = args.notationSize;
        if (typeof args.language === 'string' && validLangs.has(args.language)) patch.language = args.language;
        if (typeof args.sound === 'boolean') uiPatch.sound = args.sound;
        if (typeof args.snow === 'boolean') uiPatch.snow = args.snow;
        if (typeof args.zoom === 'number' && Number.isFinite(args.zoom)) {
          const pct = args.zoom <= 3 ? Math.round(args.zoom * 100) : Math.round(args.zoom);
          uiPatch.uiZoom = Math.max(80, Math.min(160, pct));
        }
        if (typeof args.animationMs === 'number' && Number.isFinite(args.animationMs)) {
          patch.animationMs = Math.max(0, Math.min(600, Math.round(args.animationMs)));
        }
        if (typeof args.voiceHandsFree === 'boolean') uiPatch.voiceHandsFree = args.voiceHandsFree;
        if (typeof args.voicePushToTalk === 'boolean') uiPatch.voicePushToTalk = args.voicePushToTalk;
        if (typeof args.voiceSpeakOpponent === 'boolean') uiPatch.voiceSpeakOpponent = args.voiceSpeakOpponent;

        if (!Object.keys(patch).length && !Object.keys(uiPatch).length) {
          return { ok: false, error: 'No valid settings were specified.' };
        }
        pushUi(ctx, {
          kind: 'update_settings',
          ...(Object.keys(patch).length ? { patch } : {}),
          ...(Object.keys(uiPatch).length ? { uiPatch } : {}),
        });
        return { ok: true, applied: { ...patch, ...uiPatch } };
      },
    },
    {
      tier: 'read',
      labelEl: 'Άνοιγμα ενότητας',
      labelEn: 'Open section',
      schema: {
        name: 'open_app_section',
        description:
          'Opens or switches to any top-level section of Ruru Chess: Databases (library), Improve/Tactics (tactics), Play with Bots (bots), Private Tournaments & Classes (tournaments), Minigames with puzzles (minigames), Books (books), Play a Friend (friend), Shared Analysis (share), Watch Live (watch), Opponent Prep (prep), OTB Tournaments (otb), Settings (settings), Patch Notes (notes), or a fresh Board tab (new_board).',
        parameters: {
          type: 'object',
          properties: {
            section: {
              type: 'string',
              enum: ['library', 'tactics', 'bots', 'tournaments', 'minigames', 'books', 'friend', 'share', 'watch', 'prep', 'otb', 'settings', 'notes', 'new_board'],
              description: 'Target screen/tab to open',
            },
            fen: { type: 'string', description: 'Optional FEN when section is "new_board"' },
            pgn: { type: 'string', description: 'Optional PGN when section is "new_board"' },
            engine: { type: 'boolean', description: 'Start engine immediately when section is "new_board"' },
            title: { type: 'string', description: 'Optional tab title for "new_board"' },
            booksView: {
              type: 'string',
              enum: ['study', 'db'],
              description: 'Optional sub-tab when section is "books": "db" opens "Book to database (PDF / EPUB)" converter directly; "study" opens "Study a book"',
            },
          },
          required: ['section'],
        },
      },
      execute: async (args, ctx) => {
        const sec = String(args.section ?? '').trim() as AssistantAppTab;
        if (!APP_TABS.has(sec)) return { ok: false, error: `Unknown section: ${sec}` };
        let normFen: string | undefined;
        if (typeof args.fen === 'string' && args.fen.trim()) {
          try {
            normFen = Position.fromFen(args.fen.trim()).fen();
            ctx.virtualFen = normFen;
            ctx.seenFens.add(normFen);
          } catch {
            return { ok: false, error: `Invalid FEN: ${args.fen}` };
          }
        }
        const pgn = typeof args.pgn === 'string' && args.pgn.trim() ? args.pgn.trim() : undefined;
        if (pgn && !parseGames(pgn).length) return { ok: false, error: 'Invalid PGN.' };
        const booksView =
          sec === 'books' && (args.booksView === 'db' || args.booksView === 'study')
            ? (args.booksView as 'study' | 'db')
            : undefined;
        pushUi(ctx, {
          kind: 'open_app_tab',
          tab: sec,
          ...(normFen ? { fen: normFen } : {}),
          ...(pgn ? { pgn } : {}),
          ...(args.engine === true ? { engine: true } : {}),
          ...(typeof args.title === 'string' && args.title.trim() ? { title: args.title.trim() } : {}),
          ...(booksView ? { booksView } : {}),
        });
        return { ok: true, opened: sec, ...(booksView ? { booksView } : {}) };
      },
    },
    {
      tier: 'confirm',
      labelEl: 'Αποθήκευση παρτίδας',
      labelEn: 'Save game',
      schema: {
        name: 'save_active_game',
        description:
          'Proposes saving the currently open game in the active board tab to its database (or opening the database picker). Never writes to disk without user confirmation.',
        parameters: {
          type: 'object',
          properties: {
            note: { type: 'string', description: 'Short label describing what is being saved' },
          },
          required: [],
        },
      },
      execute: async (args, ctx) => {
        if (!ctx.board) {
          return { ok: false, error: 'No active board tab is currently open.' };
        }
        const board = ctx.board;
        const database = lib?.entries?.find(db => db.id === board.sourceDbId);
        const title = [board.white, board.black].filter(Boolean).join(' – ') ||
          (ctx.lang === 'el' ? 'Ενεργή παρτίδα' : 'Active game');
        const label = [title, database?.name, board.sourceGameId ? '#' + board.sourceGameId : '',
          board.ply !== undefined ? 'Ply ' + board.ply : '', board.fen].filter(Boolean).join(' · ');
        const card: ConfirmationCard = {
          id: crypto.randomUUID().slice(0, 10),
          kind: 'save_active_game',
          titleEl: 'Αποθήκευση παρτίδας',
          titleEn: 'Save game',
          summaryEl: label,
          summaryEn: label,
          payload: { tabId: board.tabId ?? '', label, fen: board.fen, ply: board.ply,
            sourceDbId: board.sourceDbId, sourceGameId: board.sourceGameId, pgn: board.pgn },
          status: 'pending',
        };
        ctx.confirmations.push(card);
        return { queuedForConfirmation: true, cardId: card.id };
      },
    },
  ];
}
