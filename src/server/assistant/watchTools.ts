/**
 * Full-Hands Watch Live tools for Ruru Assistant:
 * - `list_live_broadcasts`: inspects active/ongoing Lichess official tournament broadcasts and their live games
 *   (ratings, GM titles, live FENs, tactical/imbalance interest score) so the assistant can genuinely pick
 *   an interesting live game or find a specific player/tournament.
 * - `open_live_game`: opens any live broadcast game (or Lichess game ID) directly in a live Board tab with
 *   real-time SSE moves, clocks, optional engine, or Shared Analysis, or expands a broadcast round in Watch Live.
 */
import { Position, START_FEN } from '../../core/chess.ts';
import type { AssistantUiAction } from '../../core/assistant/types.ts';
import { fetchWatchBroadcasts, fetchWatchRound, type WatchPlayerSummary } from '../watch.ts';
import type { AssistantServices, RegisteredTool, ToolRunContext } from './registry.ts';

const LICHESS_ID_RE = /^[A-Za-z0-9]{8}$/;

function pushUi(ctx: ToolRunContext, ...actions: AssistantUiAction[]): void {
  if (!ctx.uiActions) ctx.uiActions = [];
  ctx.uiActions.push(...actions);
}

function norm(s: string): string {
  return s
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim();
}

function shortSurname(name: string): string {
  return name.split(',')[0].trim() || name.trim() || '?';
}

function formatPlayerLabel(p: WatchPlayerSummary | undefined): string {
  if (!p) return '?';
  const bits = [p.title, p.name, p.rating ? `(${p.rating})` : null].filter(Boolean);
  return bits.join(' ');
}

/**
 * Heuristic score for picking an "interesting" ongoing game:
 * favors live ongoing games (`*`), high GM Elo, active middlegame/endgame progress (not move 1),
 * and non-trivial material/piece imbalances (sacrifices, unbalanced structures).
 */
export function scoreLiveGameInterest(opts: {
  playing: boolean;
  whiteRating: number | null;
  blackRating: number | null;
  whiteTitle: string | null;
  blackTitle: string | null;
  fen: string | null;
  tier: number;
}): { score: number; phase: string; materialDiff: number; fullmove: number } {
  let score = 0;
  if (opts.playing) score += 100;
  score += Math.min(25, Math.max(0, opts.tier * 5));

  const ratings = [opts.whiteRating, opts.blackRating].filter((r): r is number => typeof r === 'number' && r > 0);
  const avgElo = ratings.length ? ratings.reduce((a, b) => a + b, 0) / ratings.length : 0;
  if (avgElo > 0) score += Math.max(0, Math.min(80, Math.round((avgElo - 1800) / 12)));
  if (opts.whiteTitle === 'GM') score += 10;
  if (opts.blackTitle === 'GM') score += 10;

  let fullmove = 1;
  let materialDiff = 0;
  let phase = 'opening';
  if (opts.fen && opts.fen !== START_FEN) {
    try {
      const pos = Position.fromFen(opts.fen);
      fullmove = pos.fullmove;
      const vals = [0, 1, 3, 3, 5, 9, 0];
      let wMat = 0;
      let bMat = 0;
      let nonPawnCount = 0;
      for (let sq = 0; sq < 128; sq++) {
        if (sq & 0x88) continue;
        const pc = pos.board[sq];
        if (!pc) continue;
        const kind = pc & 7;
        const isBlack = (pc & 8) !== 0;
        if (kind >= 2 && kind <= 5) nonPawnCount++;
        if (isBlack) bMat += vals[kind];
        else wMat += vals[kind];
      }
      materialDiff = wMat - bMat;
      if (nonPawnCount <= 6) phase = 'endgame';
      else if (fullmove >= 12) phase = 'middlegame';
      else phase = 'opening';

      // Active games past move 8 are much more interesting than empty move-1 boards
      if (fullmove >= 10 && fullmove <= 45) score += 28;
      else if (fullmove >= 5) score += 14;
      // Material imbalance (exchange sac, pawn sac, queen vs rooks) makes a game exciting to watch!
      const absDiff = Math.abs(materialDiff);
      if (absDiff >= 1 && absDiff <= 5) score += 15;
      else if (absDiff > 5) score += 6;
    } catch {
      // ignore malformed FEN
    }
  }
  return { score, phase, materialDiff, fullmove };
}

export function createWatchTools(services: AssistantServices): RegisteredTool[] {
  const { lib } = services;

  return [
    {
      tier: 'read',
      labelEl: 'Ζωντανά τουρνουά',
      labelEn: 'Watch Live',
      schema: {
        name: 'list_live_broadcasts',
        description:
          'Lists active/ongoing official chess broadcasts from Watch Live (Lichess) and inspects live games (players, titles, Elo, phase, material imbalance, interest score). Use this BEFORE calling open_live_game when the user asks to find or pick an interesting live game or follow a live tournament/player.',
        parameters: {
          type: 'object',
          properties: {
            query: { type: 'string', description: 'Optional tournament name, location, or player surname filter' },
            roundId: { type: 'string', description: 'Optional specific 8-character broadcast round ID to inspect all its games' },
            ongoingOnly: { type: 'boolean', description: 'If true, prioritize only games currently in progress (default true)' },
            maxRoundsToInspect: { type: 'number', description: 'How many top live rounds to inspect for games (1-4, default 3)' },
          },
          required: [],
        },
      },
      execute: async (args) => {
        if (lib.settings.watchLive === false) {
          return {
            ok: false,
            error: 'Watch Live is disabled in Settings. Tell the user they can enable it in the Watch Live tab or Settings.',
          };
        }
        const query = typeof args.query === 'string' ? norm(args.query) : '';
        const explicitRoundId = typeof args.roundId === 'string' && LICHESS_ID_RE.test(args.roundId.trim()) ? args.roundId.trim() : '';
        const ongoingOnly = args.ongoingOnly !== false;
        const maxRounds = typeof args.maxRoundsToInspect === 'number' ? Math.max(1, Math.min(4, Math.round(args.maxRoundsToInspect))) : 3;

        try {
          if (explicitRoundId) {
            const rd = await fetchWatchRound(explicitRoundId);
            const games = rd.games
              .filter((g) => !query || g.players.some((p) => norm(p.name).includes(query)))
              .map((g) => {
                const [w, b] = g.players;
                const playing = g.status === '*';
                const interest = scoreLiveGameInterest({
                  playing,
                  whiteRating: w?.rating ?? null,
                  blackRating: b?.rating ?? null,
                  whiteTitle: w?.title ?? null,
                  blackTitle: b?.title ?? null,
                  fen: g.fen,
                  tier: rd.tour.tier,
                });
                return {
                  roundId: explicitRoundId,
                  gameId: g.id,
                  tournament: rd.tour.name,
                  round: rd.round?.name ?? '',
                  title: `${shortSurname(w?.name ?? '?')} - ${shortSurname(b?.name ?? '?')}`,
                  white: formatPlayerLabel(w),
                  black: formatPlayerLabel(b),
                  playing,
                  status: g.status,
                  phase: interest.phase,
                  fullmove: interest.fullmove,
                  materialDiff: interest.materialDiff,
                  interestScore: interest.score,
                };
              })
              .sort((a, b) => b.interestScore - a.interestScore);

            return {
              ok: true,
              tournament: rd.tour.name,
              roundId: explicitRoundId,
              roundName: rd.round?.name ?? '',
              totalGames: games.length,
              games: games.slice(0, 15),
            };
          }

          const { active, upcoming } = await fetchWatchBroadcasts();
          const sortedActive = [...active].sort(
            (a, b) => Number(Boolean(b.round?.ongoing)) - Number(Boolean(a.round?.ongoing)) || b.tour.tier - a.tour.tier,
          );

          const matchingTours = query
            ? sortedActive.filter(
                (t) =>
                  norm(t.tour.name).includes(query) ||
                  norm(t.tour.info.location ?? '').includes(query) ||
                  norm(t.tour.info.players ?? '').includes(query),
              )
            : sortedActive;

          // Inspect top ongoing rounds (or all top active rounds if query is a player surname)
          const roundsToInspect = (matchingTours.length ? matchingTours : sortedActive)
            .filter((t) => Boolean(t.round?.id))
            .slice(0, maxRounds);

          const topGames: Array<{
            roundId: string;
            gameId: string;
            tournament: string;
            round: string;
            title: string;
            white: string;
            black: string;
            playing: boolean;
            status: string;
            phase: string;
            fullmove: number;
            materialDiff: number;
            interestScore: number;
          }> = [];

          for (const t of roundsToInspect) {
            const rid = t.round!.id;
            try {
              const rd = await fetchWatchRound(rid);
              for (const g of rd.games) {
                const playing = g.status === '*' && Boolean(t.round?.ongoing);
                if (ongoingOnly && !playing && sortedActive.some((x) => x.round?.ongoing)) continue;
                const [w, b] = g.players;
                if (query && !matchingTours.includes(t) && !g.players.some((p) => norm(p.name).includes(query))) continue;
                const interest = scoreLiveGameInterest({
                  playing,
                  whiteRating: w?.rating ?? null,
                  blackRating: b?.rating ?? null,
                  whiteTitle: w?.title ?? null,
                  blackTitle: b?.title ?? null,
                  fen: g.fen,
                  tier: t.tour.tier,
                });
                topGames.push({
                  roundId: rid,
                  gameId: g.id,
                  tournament: t.tour.name,
                  round: t.round?.name ?? '',
                  title: `${shortSurname(w?.name ?? '?')} - ${shortSurname(b?.name ?? '?')}`,
                  white: formatPlayerLabel(w),
                  black: formatPlayerLabel(b),
                  playing,
                  status: g.status,
                  phase: interest.phase,
                  fullmove: interest.fullmove,
                  materialDiff: interest.materialDiff,
                  interestScore: interest.score,
                });
              }
            } catch {
              // Skip single round errors (e.g. auth required on a private round) and continue inspecting others
            }
          }

          topGames.sort((a, b) => b.interestScore - a.interestScore);

          return {
            ok: true,
            activeBroadcasts: sortedActive.slice(0, 12).map((t) => ({
              tournament: t.tour.name,
              roundId: t.round?.id ?? null,
              roundName: t.round?.name ?? null,
              ongoing: Boolean(t.round?.ongoing),
              tier: t.tour.tier,
              tc: t.tour.info.tc ?? null,
              location: t.tour.info.location ?? null,
              players: t.tour.info.players ?? null,
            })),
            upcomingCount: upcoming.length,
            topLiveGames: topGames.slice(0, 12),
          };
        } catch (err) {
          const msg = (err as Error).message;
          if (msg === 'auth') {
            return { ok: false, error: 'Lichess requires connecting a Lichess account in Watch Live for broadcast access.' };
          }
          if (msg === 'rate') {
            return { ok: false, error: 'Lichess rate limit reached. Try again in a minute.' };
          }
          return { ok: false, error: `Could not fetch live broadcasts from Lichess (${msg}).` };
        }
      },
    },
    {
      tier: 'read',
      labelEl: 'Άνοιγμα ζωντανής παρτίδας',
      labelEn: 'Open live game',
      schema: {
        name: 'open_live_game',
        description:
          'Opens a specific live game from Watch Live directly in a live Board tab (with real-time Lichess moves, clocks, and optional local engine or Shared Analysis), OR expands a broadcast round in the Watch Live tab when browseRoundOnly is true.',
        parameters: {
          type: 'object',
          properties: {
            gameId: { type: 'string', description: '8-character Lichess game ID from list_live_broadcasts (omit only if browseRoundOnly is true)' },
            roundId: { type: 'string', description: '8-character broadcast round ID from list_live_broadcasts' },
            title: { type: 'string', description: 'Tab title, e.g. "Carlsen - Nakamura"' },
            orientation: { type: 'string', enum: ['white', 'black'], description: 'Optional board orientation' },
            openEngine: { type: 'boolean', description: 'If true, starts the local chess engine on the live board immediately' },
            shared: { type: 'boolean', description: 'If true, opens the live game in a Shared Analysis room' },
            browseRoundOnly: { type: 'boolean', description: 'If true, opens the Watch Live tab expanded on roundId instead of opening a single board' },
            playerQuery: { type: 'string', description: 'Optional player search filter when browseRoundOnly is true' },
          },
          required: [],
        },
      },
      execute: async (args, ctx) => {
        if (lib.settings.watchLive === false) {
          return { ok: false, error: 'Watch Live is disabled in Settings.' };
        }
        const roundId = typeof args.roundId === 'string' ? args.roundId.trim() : '';
        const gameId = typeof args.gameId === 'string' ? args.gameId.trim() : '';

        if (args.browseRoundOnly === true) {
          if (!LICHESS_ID_RE.test(roundId)) {
            return { ok: false, error: 'Valid 8-character roundId is required when browseRoundOnly is true.' };
          }
          const playerQuery = typeof args.playerQuery === 'string' && args.playerQuery.trim() ? args.playerQuery.trim() : undefined;
          pushUi(ctx, { kind: 'open_watch_round', roundId, ...(playerQuery ? { query: playerQuery } : {}) });
          return { ok: true, openedWatchRound: roundId, ...(playerQuery ? { playerQuery } : {}) };
        }

        if (!LICHESS_ID_RE.test(gameId)) {
          return { ok: false, error: 'Valid 8-character gameId is required (call list_live_broadcasts first to get one).' };
        }
        if (roundId && !LICHESS_ID_RE.test(roundId)) {
          return { ok: false, error: 'Invalid roundId format.' };
        }
        const title = (typeof args.title === 'string' && args.title.trim()) || `Live ${gameId}`;
        const orientation = args.orientation === 'white' || args.orientation === 'black' ? args.orientation : undefined;
        pushUi(ctx, {
          kind: 'open_live_game',
          gameId,
          ...(roundId ? { roundId } : {}),
          title,
          ...(orientation ? { orientation } : {}),
          ...(args.shared === true ? { shared: true } : {}),
          ...(args.openEngine === true ? { engine: true } : {}),
        });
        return { ok: true, openedLiveGame: { gameId, roundId: roundId || null, title, engine: args.openEngine === true, shared: args.shared === true } };
      },
    },
  ];
}
