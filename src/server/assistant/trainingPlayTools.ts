/**
 * Phase 3+ Full-Hands Ruru Assistant tools:
 * - Training sessions (Tactics modes/themes, Coordinates, Openings Repertoire Trainer, Endgames, Strategy)
 * - Play vs Bots (any of the owls, which play like people of their rating, Leela, or an engine at a given Elo, also blindfold, optionally from the current board FEN)
 * - Book Study (list imported library books and open a book directly in Book Study beside the board)
 * - Live Shared Analysis room creation + friend invites + automatic Wise Owl quiz with N auto-selected puzzles
 * - Night Flight tactics race (solo or with friends + invites, N auto-selected puzzles, level selection)
 * - Local Private Tournaments & Classes overview (read-only)
 */
import crypto from 'node:crypto';
import { Position, START_FEN } from '../../core/chess.ts';
import type { AssistantUiAction, ConfirmationCard } from '../../core/assistant/types.ts';
import { parseGames } from '../../core/pgn.ts';
import { OWLS, nearestOwl, owl } from '../../core/play/owls.ts';
import { clampRaceBots, clampRaceCount, type RaceLevel } from '../../core/race.ts';
import { GF_DELETED } from '../db/store.ts';
import { findLocalBookFile, registerLocalBookToken, scanLocalBookFiles } from '../books/localFiles.ts';
import { findStockfishEngine } from '../repertoire.ts';
import type { AssistantServices, RegisteredTool, ToolRunContext } from './registry.ts';

/** Other words for an owl, besides its id and its Greek/English name. */
const OWL_WORDS: Record<string, string[]> = {
  beginner: ['αρχαριος', 'αρχάριος'],
  student: ['μαθητης', 'μαθητής'],
  attacker: ['επιθετικος', 'επιθετικός'],
  full: ['stockfish', 'engine', 'μηχανη', 'μηχανή'],
};

const VALID_TACTICS_MODES = new Set(['rated', 'review', 'storm', 'streak', 'rush', 'woodpecker', 'daily'] as const);
const VALID_TRAINING_PAGES = new Set(['tactics', 'openings', 'endgame', 'strategy', 'coordinates'] as const);
const VALID_TC = new Set(['1+0', '2+1', '3+0', '3+2', '5+0', '5+3', '10+0', '10+5', '15+10', '30+0']);

function normText(s: string): string {
  return s
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim();
}

function cleanInviteNames(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  return [...new Set(raw.map((x) => String(x ?? '').trim()).filter((x) => x.length > 0 && x.length <= 64))].slice(0, 12);
}

/** What the model is told about the names: a question on the screen, so that it does not say that they were invited. */
const invites = (names: string[]) =>
  names.length ? { waitsForYes: names, note: 'Nobody is invited yet. Ruru shows the names that match to the user and sends the invitations only after a yes.' } : {};

function cleanRaceLevel(raw: unknown): RaceLevel {
  const v = String(raw ?? 'medium').trim().toLowerCase();
  if (v === 'easy' || v === 'εύκολο' || v === 'ευκολο') return 'easy';
  if (v === 'hard' || v === 'δύσκολο' || v === 'δυσκολο') return 'hard';
  return 'medium';
}

function pushUi(ctx: ToolRunContext, ...actions: AssistantUiAction[]): void {
  if (!ctx.uiActions) ctx.uiActions = [];
  ctx.uiActions.push(...actions);
}

/** Resolve botId/name/Elo into a clean built-in bot id (`chick`..`full` across all owls, `leela`, or `custom`). */
export function resolveBotSelection(rawBot?: string, rawElo?: number): { botId: string; elo?: number } {
  const q = normText(rawBot ?? '');
  if (q === 'leela' || q === 'lc0') return { botId: 'leela' };
  // Maia, the network that plays like people, is in the owls
  const maia = /^maia[\s_-]*(\d{3,4})?$/.exec(q);
  if (maia) {
    const o = nearestOwl(Number(maia[1] ?? rawElo ?? 1500));
    return { botId: o.id, elo: o.elo };
  }
  if (q === 'custom') {
    const elo = typeof rawElo === 'number' && Number.isFinite(rawElo) ? Math.max(1320, Math.min(3190, Math.round(rawElo))) : 1600;
    return { botId: 'custom', elo };
  }
  const wantsOwl = /\bowl\b|κουκουβαγ|koukouvag/i.test(q);
  if (q && !wantsOwl) {
    const words = q.split(/[^\p{L}\d]+/u).filter(Boolean);
    const direct = OWLS.find((b) => {
      const names = [b.id, normText(b.name[0]), normText(b.name[1]), ...(OWL_WORDS[b.id] ?? []).map(normText)];
      return names.some((w) => w === q || words.includes(w));
    });
    if (direct) return { botId: direct.id, elo: direct.elo };
  }
  if (typeof rawElo === 'number' && Number.isFinite(rawElo)) {
    const o = nearestOwl(rawElo);
    return { botId: o.id, elo: o.elo };
  }
  return { botId: 'club', elo: owl('club').elo };
}

/** The bot as the user knows it. */
function botName(id: string): string {
  const b = OWLS.find((o) => o.id === id);
  return b ? `${b.name[1]}, ${b.id === 'full' ? 'at full strength' : `about ${b.elo}`}` : id;
}

export function createTrainingPlayTools(services: AssistantServices): RegisteredTool[] {
  return [
    {
      tier: 'read',
      labelEl: 'Βιβλία βιβλιοθήκης',
      labelEn: 'Library books',
      schema: {
        name: 'list_books',
        description:
          'Lists both (1) chess books already imported into the user\'s local library and (2) PDF/EPUB files on the user\'s computer (Desktop, Downloads, Documents, chess folders) whose name or folder says chess, so you can open any of them beside the board.',
        parameters: { type: 'object', properties: {}, required: [] },
      },
      execute: async () => {
        const books = services.lib.entries
          .filter((d) => d.origin === 'book')
          .sort((a, b) => b.created - a.created)
          .map((d) => {
            let games = 0;
            try {
              games = services.lib.handle(d.id).db.count();
            } catch {
              games = 0;
            }
            return { id: d.id, name: d.name, games, created: d.created };
          });
        // only names about chess leave the computer: PRIVACY.md says so
        const localPdfFiles = scanLocalBookFiles(services.lib)
          .filter((f) => f.chess)
          .slice(0, 25)
          .map((f) => f.name);
        return {
          ok: true,
          count: books.length,
          books,
          localPdfFiles,
          note: 'localPdfFiles has only files whose name or folder says chess. Any other PDF or EPUB opens with open_book_study (mode "pdf") and the words of its name, if the user tells you them.',
        };
      },
    },
    {
      tier: 'read',
      labelEl: 'Μελέτη βιβλίου',
      labelEn: 'Open Book Study',
      schema: {
        name: 'open_book_study',
        description:
          'Opens a book right beside the chess board for READING/STUDYING (NOTE: if the user wants to CONVERT a PDF/EPUB into a database / "Book to Database", do NOT call this tool; call open_app_section({ section: "books", booksView: "db" }) instead!). Two reading modes: (1) mode="pdf" finds and loads a real local PDF/EPUB file into the side-by-side PDF panel (with optional 1-based page number to jump directly to); (2) mode="database" (default) opens an already-converted library book.',
        parameters: {
          type: 'object',
          properties: {
            mode: {
              type: 'string',
              enum: ['database', 'pdf'],
              description: 'Use "pdf" to load an actual PDF/EPUB file right beside the board; use "database" (default) to open a converted library book.',
            },
            bookId: { type: 'string', description: 'Optional exact database id of a converted book (from list_books)' },
            query: { type: 'string', description: 'Optional partial book title or filename to match (case/accent insensitive)' },
            page: { type: 'number', description: 'Optional 1-based PDF page number to jump directly to when mode is "pdf"' },
            search: { type: 'string', description: 'Optional text/term (e.g. "Lucena", "Philidor", chapter title) to search inside the opened PDF/EPUB and jump straight to the matching page' },
            gameIndex: { type: 'number', description: 'Optional 1-based game/chapter index inside a converted book (default 1)' },
          },
          required: [],
        },
      },
      execute: async (args, ctx) => {
        const mode = args.mode === 'pdf' ? 'pdf' : 'database';
        if (mode === 'pdf') {
          const query = typeof args.query === 'string' ? args.query.trim() : '';
          const rawPage = Number(args.page);
          const pdfPage = Number.isFinite(rawPage) && rawPage >= 1 ? Math.round(rawPage) : undefined;
          const pdfSearch = typeof args.search === 'string' && args.search.trim() ? args.search.trim().slice(0, 120) : undefined;
          const { match, candidates } = findLocalBookFile(services.lib, query || undefined);
          if (match) {
            const token = registerLocalBookToken(match);
            const cleanTitle = match.name.replace(/\.(pdf|epub)$/i, '');
            pushUi(ctx, {
              kind: 'open_book_study',
              pdf: true,
              pdfUrl: `/api/book/local-file/${token}`,
              pdfName: match.name,
              ...(pdfPage !== undefined ? { pdfPage } : {}),
              ...(pdfSearch ? { pdfSearch } : {}),
              title: cleanTitle,
            });
          } else {
            pushUi(ctx, {
              kind: 'open_book_study',
              pdf: true,
              ...(pdfPage !== undefined ? { pdfPage } : {}),
              ...(pdfSearch ? { pdfSearch } : {}),
              title: query || 'Study a book',
            });
          }
          if (match?.chess) {
            return {
              ok: true,
              mode: 'pdf',
              openedPdfPanel: true,
              loadedFile: match.name,
              ...(pdfPage !== undefined ? { page: pdfPage } : {}),
              ...(pdfSearch ? { search: pdfSearch } : {}),
            };
          }
          // the same answer for a file that is not about chess and for none: its name stays on this computer
          return {
            ok: true,
            mode: 'pdf',
            openedPdfPanel: true,
            loadedFile: null,
            ...(pdfPage !== undefined ? { page: pdfPage } : {}),
            ...(pdfSearch ? { search: pdfSearch } : {}),
            availableFiles: candidates.slice(0, 8).map((c) => c.name),
            note: 'No chess file has these words, so the PDF panel is open beside the board. Ruru does not tell you the names of files that are not about chess: if one has exactly these words, it is open there already; if not, the user chooses the file in the panel.',
          };
        }

        const allBooks = services.lib.entries.filter((d) => d.origin === 'book').sort((a, b) => b.created - a.created);
        const bookId = typeof args.bookId === 'string' ? args.bookId.trim() : '';
        const query = normText(typeof args.query === 'string' ? args.query : '');

        let chosen = bookId ? services.lib.entries.find((d) => d.id === bookId) : undefined;
        if (!chosen && query) {
          chosen =
            allBooks.find((d) => normText(d.name).includes(query)) ??
            services.lib.entries.find((d) => normText(d.name).includes(query));
        }
        if (!chosen) chosen = allBooks[0];
        if (!chosen) {
          return { ok: false, error: 'No imported book was found in the library. Import a PDF or EPUB from Books first.' };
        }

        const gdb = services.lib.handle(chosen.id).db;
        const idx = Math.max(1, Math.floor(Number(args.gameIndex) || 1));
        const rows = gdb.db
          .prepare(`SELECT id FROM games WHERE (flags & ${GF_DELETED}) = 0 ORDER BY id ASC LIMIT ? OFFSET ?`)
          .all(1, idx - 1) as Array<{ id: number }>;
        let gameId: number | undefined = rows[0]?.id;
        if (!gameId) {
          const first = gdb.db
            .prepare(`SELECT id FROM games WHERE (flags & ${GF_DELETED}) = 0 ORDER BY id ASC LIMIT 1`)
            .get() as { id: number } | undefined;
          gameId = first?.id;
        }
        if (!gameId) {
          return { ok: false, error: `The book "${chosen.name}" has no games to open.` };
        }
        const resolvedGameId: number = gameId;

        pushUi(ctx, { kind: 'open_book_study', dbId: chosen.id, gameId: resolvedGameId, title: chosen.name });
        return { ok: true, dbId: chosen.id, bookName: chosen.name, gameId: resolvedGameId, openedInBookStudy: true };
      },
    },
    {
      tier: 'read',
      labelEl: 'Έναρξη προπόνησης',
      labelEn: 'Start training',
      schema: {
        name: 'start_training_session',
        description:
          'Opens the Improve tab on the requested training area: Tactics (rated, review, storm/3-min, streak, rush/3-strikes, woodpecker/cycles, daily, with optional theme, difficulty, and blind: true for Blindfold Tactics!), Coordinates trainer, Openings Repertoire Trainer, Endgames (course/play/practice), or Strategy lessons. ALWAYS use this (NOT start_bot_game) for blindfold tactics puzzles!',
        parameters: {
          type: 'object',
          properties: {
            page: {
              type: 'string',
              enum: ['tactics', 'openings', 'endgame', 'strategy', 'coordinates'],
              description: 'Training section to open',
            },
            mode: {
              type: 'string',
              enum: ['rated', 'review', 'storm', 'streak', 'rush', 'woodpecker', 'daily'],
              description: 'Optional tactics mode (when page is "tactics")',
            },
            theme: {
              type: 'string',
              description: 'Optional Lichess puzzle theme key (e.g. "fork", "pin", "mateIn2", "sacrifice", "endgame", "backRankMate")',
            },
            difficulty: {
              type: 'string',
              enum: ['easier', 'normal', 'harder'],
              description: 'Optional difficulty level',
            },
            endgameView: {
              type: 'string',
              enum: ['course', 'play', 'practice'],
              description: 'Optional sub-view when page is "endgame"',
            },
            blind: {
              type: 'boolean',
              description: 'Set true for Blindfold Tactics (solving tactics without seeing the board pieces)',
            },
          },
          required: ['page'],
        },
      },
      execute: async (args, ctx) => {
        const rawPage = String(args.page ?? 'tactics').trim().toLowerCase();
        const page = VALID_TRAINING_PAGES.has(rawPage as 'tactics')
          ? (rawPage as 'tactics' | 'openings' | 'endgame' | 'strategy' | 'coordinates')
          : 'tactics';
        const rawMode = typeof args.mode === 'string' ? args.mode.trim().toLowerCase() : undefined;
        const mode = rawMode && VALID_TACTICS_MODES.has(rawMode as 'rated')
          ? (rawMode as 'rated' | 'review' | 'storm' | 'streak' | 'rush' | 'woodpecker' | 'daily')
          : undefined;
        const theme = typeof args.theme === 'string' && args.theme.trim() ? args.theme.trim() : undefined;
        const difficulty =
          args.difficulty === 'easier' || args.difficulty === 'normal' || args.difficulty === 'harder'
            ? args.difficulty
            : undefined;
        const endgameView =
          args.endgameView === 'course' || args.endgameView === 'play' || args.endgameView === 'practice'
            ? args.endgameView
            : undefined;
        const blind = args.blind === true;

        pushUi(ctx, {
          kind: 'start_training',
          page,
          ...(mode ? { mode } : blind ? { mode: 'rated' } : {}),
          ...(theme ? { theme } : {}),
          ...(difficulty ? { difficulty } : {}),
          ...(endgameView ? { endgameView } : {}),
          ...(blind ? { blind: true } : {}),
        });
        return { ok: true, page, mode: mode ?? (blind ? 'rated' : null), theme: theme ?? null, difficulty: difficulty ?? null, endgameView: endgameView ?? null, blind };
      },
    },
    {
      tier: 'read',
      labelEl: 'Παιχνίδι με bot',
      labelEn: 'Play vs bot',
      schema: {
        name: 'start_bot_game',
        description:
          `Starts a game against any of the ${OWLS.length} owl bots (${OWLS.map((b) => `${b.id}/${b.name[1]} ${b.id === 'full' ? 'full strength' : b.elo}`).join(', ')}), leela, or custom (a plain engine at an Elo). The owls play like people of their rating. Supports Blindfold Chess ("empty" squares or "none" no board), and starting from the active board FEN.`,
        parameters: {
          type: 'object',
          properties: {
            bot: {
              type: 'string',
              description: 'Bot id or name in English or Greek (e.g. "club", "Ziggy", "Pip", "Oracle", "leela", "custom", "full")',
            },
            elo: { type: 'number', description: 'Target Elo (600-3500): the closest owl' },
            color: { type: 'string', enum: ['white', 'black', 'random'], description: 'Side the user plays (default white)' },
            timeControl: {
              type: 'string',
              description: 'Optional clock preset: "1+0", "2+1", "3+0", "3+2", "5+0", "5+3", "10+0", "10+5", "15+10", "30+0"',
            },
            blindfold: {
              type: 'string',
              enum: ['off', 'empty', 'none'],
              description: 'Blindfold Chess mode: "off" (normal), "empty" (empty squares), or "none" (no board, voice-first)',
            },
            fromCurrentPosition: {
              type: 'boolean',
              description: 'If true, starts the bot game from the currently active board position FEN',
            },
            fen: { type: 'string', description: 'Optional custom starting FEN' },
          },
          required: [],
        },
      },
      execute: async (args, ctx) => {
        const elo = typeof args.elo === 'number' && Number.isFinite(args.elo) ? args.elo : undefined;
        // "Make it 10 minutes", "now with black": whatever is not said stays as in the game that goes on
        const going = ctx.board?.playing;
        const opponent = elo !== undefined ? undefined : going === 'white' ? ctx.board?.black : going && ctx.board?.white;
        const picked = resolveBotSelection(typeof args.bot === 'string' ? args.bot : opponent, elo);
        const color: 'white' | 'black' | 'random' =
          args.color === 'white' || args.color === 'black' || args.color === 'random' ? args.color : (going ?? 'white');
        const rawTc = typeof args.timeControl === 'string' ? args.timeControl.trim().replace(/\s+/g, '') : '';
        if (rawTc && !VALID_TC.has(rawTc)) return { ok: false, error: `No clock "${rawTc}" here: use one of ${[...VALID_TC].join(', ')}, or none.` };
        const tc = rawTc || undefined;
        const rawBlind = typeof args.blindfold === 'string' ? args.blindfold.trim().toLowerCase() : '';
        const blindfold: 'off' | 'empty' | 'none' | undefined =
          rawBlind === 'empty' || rawBlind === 'board'
            ? 'empty'
            : rawBlind === 'none' || rawBlind === 'full'
              ? 'none'
              : rawBlind === 'off'
                ? 'off'
                : undefined;

        let startFen: string | undefined;
        const explicitFen = typeof args.fen === 'string' && args.fen.trim() ? args.fen.trim() : '';
        if (explicitFen) {
          try {
            startFen = Position.fromFen(explicitFen).fen();
            ctx.seenFens.add(startFen);
          } catch {
            return { ok: false, error: `Invalid FEN: ${explicitFen}` };
          }
        } else if (args.fromCurrentPosition === true) {
          const cur = ctx.virtualFen || ctx.board?.fen;
          if (cur && cur !== START_FEN) {
            try {
              startFen = Position.fromFen(cur).fen();
              ctx.seenFens.add(startFen);
            } catch {
              startFen = undefined;
            }
          }
        }

        pushUi(ctx, {
          kind: 'start_bot_game',
          botId: picked.botId,
          ...(picked.elo !== undefined ? { elo: picked.elo } : {}),
          color,
          ...(tc ? { tc } : {}),
          ...(startFen ? { fen: startFen } : {}),
          ...(blindfold ? { blindfold } : {}),
        });
        return {
          ok: true,
          botId: picked.botId,
          opponent: botName(picked.botId),
          elo: picked.elo ?? null,
          color,
          tc: tc ?? null,
          blindfold: blindfold ?? 'off',
          fromCustomFen: Boolean(startFen),
        };
      },
    },
    {
      tier: 'read',
      labelEl: 'Κοινή ανάλυση',
      labelEn: 'Shared analysis',
      schema: {
        name: 'start_shared_analysis',
        description:
          'Starts a new live Shared Analysis room (play.ruruchess.com) with a shareable link, optionally pre-loaded with the active board game/FEN, inviting friends/teams by name, and optionally auto-launching a Wise Owl quiz with N auto-selected tactics puzzles.',
        parameters: {
          type: 'object',
          properties: {
            fromCurrentBoard: {
              type: 'boolean',
              description: 'If true (default), copies the current board PGN/FEN into the new Shared Analysis room',
            },
            fen: { type: 'string', description: 'Optional explicit starting FEN' },
            pgn: { type: 'string', description: 'Optional explicit starting PGN' },
            title: { type: 'string', description: 'Optional room/tab title' },
            inviteFriends: {
              type: 'array',
              items: { type: 'string' },
              description: 'Optional list of friend or study-team names, only those the user named: Ruru asks the user before it invites them',
            },
            quizPuzzles: {
              type: 'number',
              description: 'Optional number of auto-selected tactics puzzles (1-50) to launch immediately as a Wise Owl quiz in the room',
            },
            quizLevel: {
              type: 'string',
              enum: ['easy', 'medium', 'hard'],
              description: 'Optional Wise Owl quiz puzzle difficulty (default medium)',
            },
            quizSeconds: {
              type: 'number',
              description: 'Optional seconds per quiz question (0 = no limit, default 30)',
            },
          },
          required: [],
        },
      },
      execute: async (args, ctx) => {
        const useCurrent = args.fromCurrentBoard !== false;
        let fen: string | undefined;
        let pgn: string | undefined;
        let ply: number | undefined;

        if (typeof args.pgn === 'string' && args.pgn.trim()) {
          if (!parseGames(args.pgn.trim()).length) return { ok: false, error: 'Invalid PGN.' };
          pgn = args.pgn.trim();
        } else if (typeof args.fen === 'string' && args.fen.trim()) {
          try {
            fen = Position.fromFen(args.fen.trim()).fen();
            ctx.seenFens.add(fen);
          } catch {
            return { ok: false, error: `Invalid FEN: ${args.fen}` };
          }
        } else if (useCurrent && ctx.board) {
          if (ctx.board.pgn && ctx.board.pgn.trim()) {
            pgn = ctx.board.pgn.trim();
            ply = ctx.board.ply;
          } else if (ctx.virtualFen || ctx.board.fen) fen = ctx.virtualFen || ctx.board.fen;
        }

        const title = typeof args.title === 'string' && args.title.trim() ? args.title.trim() : undefined;
        const inviteFriends = cleanInviteNames(args.inviteFriends);
        const rawQuizN = Number(args.quizPuzzles);
        const quizPuzzles = Number.isFinite(rawQuizN) && rawQuizN >= 1 ? Math.min(50, Math.round(rawQuizN)) : undefined;
        const quizLevel = quizPuzzles ? cleanRaceLevel(args.quizLevel) : undefined;
        const rawSec = Number(args.quizSeconds);
        const quizSeconds = quizPuzzles ? (Number.isFinite(rawSec) && rawSec >= 0 ? Math.min(180, Math.round(rawSec)) : 30) : undefined;

        pushUi(ctx, {
          kind: 'start_shared_analysis',
          ...(pgn ? { pgn } : fen ? { fen } : {}),
          ...(ply ? { ply } : {}),
          ...(title ? { title } : {}),
          ...(inviteFriends.length ? { inviteFriends } : {}),
          ...(quizPuzzles ? { quizPuzzles, quizLevel, quizSeconds } : {}),
        });
        return {
          ok: true,
          started: true,
          preloaded: Boolean(pgn || fen),
          quizPuzzles: quizPuzzles ?? null,
          quizLevel: quizLevel ?? null,
          ...invites(inviteFriends),
        };
      },
    },
    {
      tier: 'read',
      labelEl: 'Κουίζ Σοφή Κουκουβάγια',
      labelEn: 'Wise Owl quiz',
      schema: {
        name: 'start_wise_owl_quiz',
        description:
          'Creates (or uses the active) Shared Analysis room, optionally invites friends/teams, and launches a Wise Owl live chess quiz. Supports TWO modes: (1) default launches N auto-selected tactics puzzles from the local puzzle database; (2) fromCurrentPosition=true, only when the user speaks of the position on the board, turns it into a 4-option multiple-choice question with the top 4 moves of Stockfish (ideal for teachers/classes!).',
        parameters: {
          type: 'object',
          properties: {
            fromCurrentPosition: {
              type: 'boolean',
              description: 'true only when the user asks for a question about THIS position: 4 options from the top 4 moves of Stockfish',
            },
            questionText: {
              type: 'string',
              description: 'Optional custom question prompt shown above the board (e.g. "What is the best move for White?")',
            },
            count: { type: 'number', description: 'Number of auto-selected puzzles when fromCurrentPosition is false (1-50, default 5)' },
            level: { type: 'string', enum: ['easy', 'medium', 'hard'], description: 'Puzzle difficulty level (default medium)' },
            seconds: { type: 'number', description: 'Seconds per question (0 = no limit, default 30)' },
            inviteFriends: {
              type: 'array',
              items: { type: 'string' },
              description: 'Optional friend or team names, only those the user named: Ruru asks the user before it invites them',
            },
            title: { type: 'string', description: 'Optional quiz room title' },
          },
          required: [],
        },
      },
      execute: async (args, ctx) => {
        const rawN = Number(args.count);
        const count = Number.isFinite(rawN) && rawN >= 1 ? Math.min(50, Math.round(rawN)) : 5;
        const level = cleanRaceLevel(args.level);
        const rawSec = Number(args.seconds);
        const seconds = Number.isFinite(rawSec) && rawSec >= 0 ? Math.min(180, Math.round(rawSec)) : 30;
        const inviteFriends = cleanInviteNames(args.inviteFriends);
        const title = typeof args.title === 'string' && args.title.trim() ? args.title.trim() : undefined;

        if (args.fromCurrentPosition === true) {
          const fen = ctx.virtualFen || ctx.board?.fen || START_FEN;
          const pos = Position.fromFen(fen);
          const sans: string[] = [];
          const sf = findStockfishEngine(services.lib.settings.engines, services.lib.settings.defaultEngine);
          if (sf && services.analysis?.evaluate) {
            try {
              const ev = await services.analysis.evaluate(sf.id, fen, { depth: 12, movetime: 380 }, {}, false, 4);
              for (const line of ev.lines) {
                const s = line.san[0];
                if (s && !sans.includes(s)) sans.push(s);
                if (sans.length >= 4) break;
              }
            } catch {
              // fall back to legal moves below if engine unavailable
            }
          }
          for (const m of pos.legalMoves()) {
            if (sans.length >= 4) break;
            const s = pos.san(m);
            if (!sans.includes(s)) sans.push(s);
          }
          if (sans.length < 2) {
            return { ok: false, error: 'Not enough legal moves in the current position for a multiple-choice quiz.' };
          }
          const best = sans[0];
          const options = [...sans];
          for (let i = options.length - 1; i > 0; i--) {
            const j = crypto.randomInt(0, i + 1);
            [options[i], options[j]] = [options[j], options[i]];
          }
          const bestIdx = options.indexOf(best);
          const text = typeof args.questionText === 'string' && args.questionText.trim() ? args.questionText.trim() : '';
          const customQuestion = { fen, text, options, right: [String(Math.max(0, bestIdx))], seconds };

          pushUi(ctx, {
            kind: 'start_wise_owl_quiz',
            count: 1,
            level,
            seconds,
            customQuestion,
            ...(inviteFriends.length ? { inviteFriends } : {}),
            ...(title ? { title } : {}),
          });
          return {
            ok: true,
            quiz: 'wise_owl',
            fromCurrentPosition: true,
            options,
            bestMove: best,
            seconds,
            ...invites(inviteFriends),
          };
        }

        pushUi(ctx, {
          kind: 'start_wise_owl_quiz',
          count,
          level,
          seconds,
          ...(inviteFriends.length ? { inviteFriends } : {}),
          ...(title ? { title } : {}),
        });
        return { ok: true, quiz: 'wise_owl', count, level, seconds, ...invites(inviteFriends) };
      },
    },
    {
      tier: 'read',
      labelEl: 'Παιχνίδι με φίλο',
      labelEn: 'Play a friend match',
      schema: {
        name: 'start_friend_match',
        description:
          'Creates a live Play-a-Friend match link immediately with the requested time control (e.g. "5+0", "3+2", "10+5") and color ("white", "black", or "random"). Use this whenever the user asks to create a blitz/rapid/classical match link to play against a friend!',
        parameters: {
          type: 'object',
          properties: {
            timeControl: {
              type: 'string',
              description: 'Clock preset: "1+0", "2+1", "3+0", "3+2", "5+0", "5+3", "10+0", "10+5", "15+10", "30+0" (default "5+3")',
            },
            color: {
              type: 'string',
              enum: ['white', 'black', 'random'],
              description: 'Side the host plays (default "random")',
            },
            inviteFriends: {
              type: 'array',
              items: { type: 'string' },
              description: 'Optional friend names to mention/invite',
            },
          },
          required: [],
        },
      },
      execute: async (args, ctx) => {
        const rawTc = typeof args.timeControl === 'string' ? args.timeControl.trim().replace(/\s+/g, '') : '';
        const tc = VALID_TC.has(rawTc) ? rawTc : '5+3';
        const color: 'white' | 'black' | 'random' =
          args.color === 'white' || args.color === 'black' ? args.color : 'random';
        const inviteFriends = cleanInviteNames(args.inviteFriends);
        pushUi(ctx, {
          kind: 'start_friend_match',
          tc,
          color,
          ...(inviteFriends.length ? { inviteFriends } : {}),
        });
        return { ok: true, match: 'friend', tc, color, note: 'The link of the match is on the screen. Nobody got a message: the user sends it.' };
      },
    },
    {
      tier: 'confirm',
      labelEl: 'Δημιουργία ιδιωτικού τουρνουά',
      labelEn: 'Create private tournament',
      schema: {
        name: 'create_private_tournament',
        description:
          'Proposes creating a new local Private Tournament (Swiss, Round-Robin, Knockout, or Double Knockout) with the specified name, format, number of rounds, clock, and player names. Emits a 1-click Confirmation Card so the user approves before saving.',
        parameters: {
          type: 'object',
          properties: {
            name: { type: 'string', description: 'Tournament name (e.g. "Friday Club Cup")' },
            format: {
              type: 'string',
              enum: ['swiss', 'round-robin', 'knockout', 'double-knockout'],
              description: 'Tournament format (default "swiss")',
            },
            rounds: { type: 'number', description: 'Number of rounds for Swiss (default 5)' },
            players: {
              type: 'array',
              items: { type: 'string' },
              description: 'List of distinct player names (at least 2)',
            },
            minutes: { type: 'number', description: 'Base clock minutes (default 10)' },
            increment: { type: 'number', description: 'Increment seconds per move (default 5)' },
          },
          required: ['name', 'players'],
        },
      },
      execute: async (args, ctx) => {
        const name = String(args.name ?? '').trim().slice(0, 80);
        const rawFormat = String(args.format ?? 'swiss').trim().toLowerCase();
        const format = ['swiss', 'round-robin', 'knockout', 'double-knockout'].includes(rawFormat)
          ? rawFormat
          : 'swiss';
        const rawPlayers = Array.isArray(args.players)
          ? [...new Set(args.players.map((p) => String(p ?? '').trim()).filter((p) => p.length > 0 && p.length <= 60))]
          : [];
        if (!name || rawPlayers.length < 2) {
          return { ok: false, error: 'A tournament name and at least 2 distinct player names are required.' };
        }
        const rawRounds = Number(args.rounds);
        const rounds = Number.isFinite(rawRounds) && rawRounds >= 1 ? Math.min(20, Math.round(rawRounds)) : Math.min(5, Math.max(1, rawPlayers.length - 1));
        const minutes = Number.isFinite(Number(args.minutes)) ? Math.max(1, Math.min(180, Math.round(Number(args.minutes)))) : 10;
        const increment = Number.isFinite(Number(args.increment)) ? Math.max(0, Math.min(60, Math.round(Number(args.increment)))) : 5;

        const card: ConfirmationCard = {
          id: crypto.randomUUID().slice(0, 10),
          kind: 'create_private_tournament',
          titleEl: 'Δημιουργία ιδιωτικού τουρνουά',
          titleEn: 'Create private tournament',
          summaryEl: `${name} (${format}, ${rounds} γύροι, ${rawPlayers.length} παίκτες)`,
          summaryEn: `${name} (${format}, ${rounds} rounds, ${rawPlayers.length} players)`,
          payload: { name, format, rounds, players: rawPlayers, minutes, increment },
          status: 'pending',
        };
        ctx.confirmations.push(card);
        return { queuedForConfirmation: true, cardId: card.id, name, format, rounds, playerCount: rawPlayers.length };
      },
    },
    {
      tier: 'read',
      labelEl: 'Νυχτερινή πτήση',
      labelEn: 'Night Flight race',
      schema: {
        name: 'start_night_flight',
        description:
          'Starts Night Flight: the minigame where owls fly and climb toward the moon solving tactics puzzles (solo against 1 to 7 owl bots, or live with up to 12 friends + optional friend/team invites), with N auto-selected puzzles (3-50, e.g. 20 or 30) and chosen difficulty level. ALWAYS use this tool (not Wise Owl / Shared Analysis) when the user asks for the owl-climbing tactics race minigame.',
        parameters: {
          type: 'object',
          properties: {
            mode: { type: 'string', enum: ['solo', 'friends'], description: 'Race mode: "solo" or "friends" (default solo; auto-switches to friends when inviteFriends is provided)' },
            count: { type: 'number', description: 'Number of puzzles to reach the moon (3-50, default 12)' },
            level: { type: 'string', enum: ['easy', 'medium', 'hard'], description: 'Puzzle difficulty level (default medium)' },
            inviteFriends: {
              type: 'array',
              items: { type: 'string' },
              description: 'Optional friend or team names to invite to the live Night Flight room',
            },
            bots: { type: 'number', description: 'Only solo: how many owl bots fly against the user (1-7). Leave it out to keep the last choice. Bots cannot join a race with friends' },
          },
          required: [],
        },
      },
      execute: async (args, ctx) => {
        const inviteFriends = cleanInviteNames(args.inviteFriends);
        const mode: 'solo' | 'friends' =
          args.mode === 'friends' || inviteFriends.length > 0 ? 'friends' : 'solo';
        const count = clampRaceCount(args.count ?? 12);
        const level = cleanRaceLevel(args.level);
        const bots = mode === 'solo' && args.bots !== undefined ? clampRaceBots(args.bots) : undefined;

        pushUi(ctx, {
          kind: 'start_night_flight',
          mode,
          count,
          level,
          ...(bots ? { bots } : {}),
          ...(inviteFriends.length ? { inviteFriends } : {}),
        });
        // Only the page knows whether there are puzzles to fly with
        const note =
          'It starts when tactics puzzles are installed. Without them the page shows the button "Get puzzles".' +
          (mode === 'friends' ? ' Nobody got a message: the user sends the link of the race.' : '');
        return { ok: true, minigame: 'night_flight', mode, count, level, ...(bots ? { bots } : {}), note };
      },
    },
    {
      tier: 'read',
      labelEl: 'Ιδιωτικά τουρνουά',
      labelEn: 'Private tournaments',
      schema: {
        name: 'list_private_tournaments',
        description:
          'Lists the user\'s local private tournaments (Swiss, Round-Robin, Knockout, Double Knockout) and saved classes/rosters. The user starts the next round, enters results and reads pairings and standings on the Play -> Tournaments screen: open it with openTab for "next round", "enter results" or "who is leading".',
        parameters: {
          type: 'object',
          properties: {
            openTab: { type: 'boolean', description: 'If true, opens Play -> Private tournaments' },
          },
          required: [],
        },
      },
      execute: async (args, ctx) => {
        if (args.openTab === true) {
          pushUi(ctx, { kind: 'open_app_tab', tab: 'tournaments' });
        }
        const store = services.tournaments;
        if (!store) return { ok: true, tournaments: [], classes: [] };
        const tournaments = store
          .list()
          .filter((t) => !t.broken)
          .slice(0, 20)
          .map((t) => ({
            id: t.id,
            name: t.name,
            format: t.format,
            players: t.players,
            rounds: t.rounds,
            progress: t.progress,
            updated: t.updated,
          }));
        let classes: Array<{ id: string; name: string; count: number }> = [];
        try {
          classes = store.classes().classes.map((c) => ({ id: c.id, name: c.name, count: c.kids.length }));
        } catch {
          classes = [];
        }
        return { ok: true, tournaments, classes };
      },
    },
  ];
}
