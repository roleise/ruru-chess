import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { START_FEN } from '../../src/core/chess.ts';
import { encodeGame } from '../../src/core/codec.ts';
import type { OtbTournament } from '../../src/core/otb.ts';
import { parseGames } from '../../src/core/pgn.ts';
import type { AssistantUiAction, ConfirmationCard } from '../../src/core/assistant/types.ts';
import {
  buildOpponentScoutingReport,
  createCoachTools,
  findBackToBackTrips,
} from '../../src/server/assistant/coachTools.ts';
import { sideOfUser } from '../../src/server/assistant/dbOtbTools.ts';
import type { AssistantServices, ToolRunContext } from '../../src/server/assistant/registry.ts';
import { GameDatabase } from '../../src/server/db/store.ts';
import type { Library } from '../../src/server/library.ts';

function makeCtx(overrides: Partial<ToolRunContext> = {}): ToolRunContext & { uiActions: AssistantUiAction[] } {
  return {
    lang: 'el',
    seenFens: new Set([START_FEN]),
    confirmations: [] as ConfirmationCard[],
    badges: [],
    uiActions: [] as AssistantUiAction[],
    rejectedMoveTokens: new Set<string>(),
    board: {
      fen: START_FEN,
      tabId: 'game-1',
    },
    virtualFen: START_FEN,
    ...overrides,
  };
}

describe('Wave 3 Grandmaster Coach & Trip Superpowers', () => {
  let tmpDir = '';

  beforeAll(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ruru-w3-coach-'));
  });

  afterAll(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('scout_opponent_weaknesses builds exact White/Black ECO stats, weakest lines, and launches Prep + recent loss', async () => {
    const dbFile = path.join(tmpDir, 'ScoutRef.kbdb');
    const db = new GameDatabase(dbFile, { create: true });
    try {
      const pgns = [
        `[Event "Open"]\n[Date "2025.06.01"]\n[White "Target, Tim"]\n[Black "Opp1"]\n[ECO "C50"]\n[Result "1-0"]\n\n1. e4 e5 2. Nf3 Nc6 3. Bc4 Bc5 1-0`,
        `[Event "Open"]\n[Date "2025.06.02"]\n[White "Target, Tim"]\n[Black "Opp2"]\n[ECO "C50"]\n[Result "1-0"]\n\n1. e4 e5 2. Nf3 Nc6 3. Bc4 Nf6 1-0`,
        `[Event "Open"]\n[Date "2025.06.03"]\n[White "Opp3"]\n[Black "Target, Tim"]\n[ECO "B12"]\n[Result "1-0"]\n\n1. e4 c6 2. d4 d5 3. e5 Bf5 1-0`,
        `[Event "Open"]\n[Date "2025.06.04"]\n[White "Opp4"]\n[Black "Target, Tim"]\n[ECO "B12"]\n[Result "1-0"]\n\n1. e4 c6 2. d4 d5 3. e5 c5 1-0`,
        `[Event "Open"]\n[Date "2025.06.05"]\n[White "Opp5"]\n[Black "Target, Tim"]\n[ECO "D30"]\n[Result "0-1"]\n\n1. d4 d5 2. c4 e6 0-1`,
      ];
      for (const p of pgns) {
        const g = parseGames(p)[0]!.game;
        const enc = encodeGame(g);
        db.insertGame({ headers: g.headers, tokens: enc.tokens, comments: null, fen: null, flags: enc.flags, plies: g.plyCount() });
      }

      const fakeLib = {
        settings: { language: 'en', engines: [], defaultEngine: null, ui: {} },
        list: () => [
          { id: 'ref-1', name: 'Reference DB', file: dbFile, kind: 'normal', created: 1, games: 5, size: 4096, busy: null, indexStale: false, format: 2 },
        ],
        handle: () => ({ db, index: null }),
      } as unknown as Library;

      // "First Last" natural query must automatically resolve "Last, First" in chess DBs!
      const repNatural = buildOpponentScoutingReport(fakeLib, { playerName: 'Tim Target' });
      expect(repNatural).not.toBeNull();
      expect(repNatural!.canonicalName).toBe('Target, Tim');

      const rep = buildOpponentScoutingReport(fakeLib, { playerName: 'Target' });
      expect(rep).not.toBeNull();
      expect(rep!.canonicalName).toBe('Target, Tim');
      expect(rep!.asWhite.scorePct).toBe(100);
      expect(rep!.asWhite.firstMoves[0].move).toBe('1.e4');
      expect(rep!.asBlack.weakestEcos[0].eco).toBe('B12');
      expect(rep!.asBlack.weakestEcos[0].scorePct).toBe(0);
      expect(rep!.recentLosses.length).toBe(2);

      const tools = new Map(
        createCoachTools({
          lib: fakeLib,
          analysis: {} as AssistantServices['analysis'],
          explorer: {} as AssistantServices['explorer'],
          human: {} as AssistantServices['human'],
          previews: new Map(),
        }).map((t) => [t.schema.name, t]),
      );

      const ctx = makeCtx();
      const res = await tools.get('scout_opponent_weaknesses')!.execute(
        { playerName: 'Target', openPrepTab: true, openRecentLoss: true },
        ctx,
      );
      expect(res.ok).toBe(true);
      expect(ctx.uiActions.some((a) => a.kind === 'start_prep' && a.name === 'Target, Tim')).toBe(true);
      expect(ctx.uiActions.some((a) => a.kind === 'open_db_game' && a.dbId === 'ref-1')).toBe(true);
    } finally {
      db.close();
    }
  });

  it('build_mistake_puzzle_deck extracts personal blunders into a valid multi-game PGN confirmation card without writing disk', async () => {
    const dbFile = path.join(tmpDir, 'DeckMyGames.kbdb');
    const db = new GameDatabase(dbFile, { create: true });
    try {
      const lossPgn = `[Event "Rapid"]\n[Date "2026.05.01"]\n[White "HeroPlayer"]\n[Black "Rival"]\n[Result "0-1"]\n\n1. e4 e5 2. Nf3 Nc6 3. Bc4 Bc5 4. Ng5 Qxg5 5. d4 Qxg2 6. Rf1 exd4 0-1`;
      const g = parseGames(lossPgn)[0]!.game;
      const enc = encodeGame(g);
      db.insertGame({ headers: g.headers, tokens: enc.tokens, comments: null, fen: null, flags: enc.flags, plies: g.plyCount() });

      const main = g.mainline();
      const fenBefore = main[5].fen; // before 4. Ng5
      const fenAfter = main[6].fen; // after 4. Ng5

      const fakeLib = {
        settings: {
          language: 'en',
          engines: [{ id: 'sf-1', name: 'Stockfish', path: 'sf', options: {} }],
          defaultEngine: 'sf-1',
          ui: {},
          myGames: { lichess: 'HeroPlayer' },
        },
        list: () => [
          { id: 'mg-deck', name: 'My Games', file: dbFile, kind: 'mygames', created: 1, games: 1, size: 4096, busy: null, indexStale: false, format: 2 },
        ],
        handle: () => ({ db, index: null }),
      } as unknown as Library;

      const mockAnalysis = {
        evaluate: vi.fn(async (_id: string, fen: string) => {
          if (fen === fenBefore) return { lines: [{ cp: 50, mate: null, san: ['c3', 'Nf6', 'O-O'], uci: ['c2c3', 'g8f6', 'e1g1'] }] };
          if (fen === fenAfter) return { lines: [{ cp: -340, mate: null, san: ['Qxg5', 'd4'], uci: ['d8g5', 'd2d4'] }] };
          return { lines: [{ cp: 0, mate: null, san: ['Nf3'], uci: ['g1f3'] }] };
        }),
      } as unknown as AssistantServices['analysis'];

      const tools = new Map(
        createCoachTools({
          lib: fakeLib,
          analysis: mockAnalysis,
          explorer: {} as AssistantServices['explorer'],
          human: {} as AssistantServices['human'],
          previews: new Map(),
        }).map((t) => [t.schema.name, t]),
      );

      const ctx = makeCtx();
      const res = await tools.get('build_mistake_puzzle_deck')!.execute({ count: 3, openFirstOnBoard: true }, ctx);
      expect(res.ok).toBe(true);
      expect(res.queuedForConfirmation).toBe(true);
      expect(res).toMatchObject({ puzzleCount: 1, note: expect.stringContaining('Only 1 of the 3 asked for') });
      expect(ctx.confirmations.length).toBe(1);
      expect(ctx.confirmations[0].kind).toBe('create_database');
      const deckPgn = String(ctx.confirmations[0].payload.pgn ?? '');
      const parsedDeck = parseGames(deckPgn);
      expect(parsedDeck.length).toBe(1);
      expect(parsedDeck[0].game.root.fen).toBe(fenBefore);
      expect(parsedDeck[0].game.mainline()[0]?.san).toBe('c3');
      expect(ctx.uiActions.some((a) => a.kind === 'load_game' && a.fen === fenBefore)).toBe(true);
    } finally {
      db.close();
    }
  });

  it('findBackToBackTrips prioritizes same-country 0-4 day gap tournament pairs', () => {
    const mk = (id: string, country: string, start: string, end: string, fee: number): OtbTournament =>
      ({
        id,
        title: `Open ${id}`,
        title_en: `Open ${id}`,
        location: { country_code: country, city: id, venue: null, transit_note: null, google_maps_url: null },
        dates: { start_date: start, end_date: end, rounds: 9, max_rounds_per_day: 1, base_minutes: 90, increment_seconds: 30, time_control_category: 'classical', time_control_text: null },
        rating: { fide_rated: true, national_systems: [], norms_possible: true },
        sections: [],
        entry_fee_summary: { is_free_for_all: false, min_eur: fee, max_eur: fee, early_bird_deadline: null, titled_conditions: null, original_text: null },
        offers: { free_entry_titles: [], free_entry_min_elo: null, free_entry_women_min_elo: null, discount_categories: [], discount_min_elo: null, has_accommodation_offers: false, free_accommodation_titles: [], free_accommodation_min_elo: null, free_accommodation_women_min_elo: null, has_hotel_discounts_for_all: false, has_travel_stipend: false, summary: null, original_text: null, rules: [] },
      }) as unknown as OtbTournament;

    const pairs = findBackToBackTrips([
      mk('A', 'GR', '2027-07-01', '2027-07-09', 60),
      mk('B', 'GR', '2027-07-11', '2027-07-19', 50), // 2 days gap, same country!
      mk('C', 'RS', '2027-07-10', '2027-07-18', 40), // 1 day gap, different country
      mk('D', 'GR', '2027-08-01', '2027-08-09', 70), // too far (>4 days)
    ]);

    expect(pairs.length).toBe(2);
    expect(pairs[0].sameCountry).toBe(true);
    expect(pairs[0].first.id).toBe('A');
    expect(pairs[0].second.id).toBe('B');
    expect(pairs[0].gapDays).toBe(2);
    expect(pairs[0].combinedFeeEur).toBe(110);
  });

  it('compare_moves_deep ranks candidates across Stockfish + Leela + Maia and draws color-coded arrows', async () => {
    const fen = 'r1bqkbnr/pppp1ppp/2n5/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R w KQkq - 2 3';
    const fakeLib = {
      settings: {
        language: 'en',
        engines: [
          { id: 'sf-1', name: 'Stockfish', path: 'sf', options: {} },
          { id: 'lc0-1', name: 'Lc0', path: 'lc0', leela: true, options: {} },
        ],
        defaultEngine: 'sf-1',
        ui: {},
      },
      list: () => [],
    } as unknown as Library;

    const mockAnalysis = {
      evaluate: vi.fn(async () => ({
        lines: [
          { cp: 35, mate: null, san: ['Bb5', 'a6', 'Ba4'], uci: ['f1b5', 'a7a6', 'b5a4'] },
          { cp: 20, mate: null, san: ['Bc4', 'Bc5', 'c3'], uci: ['f1c4', 'f8c5', 'c2c3'] },
          { cp: -180, mate: null, san: ['Nxe5', 'Nxe5', 'd4'], uci: ['f3e5', 'c6e5', 'd2d4'] },
        ],
      })),
      leelaAnalysis: vi.fn(async () => ({
        moves: [
          { san: 'Bb5', uci: 'f1b5', p: 0.42 },
          { san: 'Bc4', uci: 'f1c4', p: 0.35 },
        ],
      })),
    } as unknown as AssistantServices['analysis'];

    const mockHuman = {
      predict: vi.fn(async () => ({
        source: 'maia2',
        moves: [
          { san: 'Bc4', uci: 'f1c4', p: 0.51 },
          { san: 'Bb5', uci: 'f1b5', p: 0.28 },
        ],
      })),
    } as unknown as AssistantServices['human'];

    const tools = new Map(
      createCoachTools({
        lib: fakeLib,
        analysis: mockAnalysis,
        explorer: {} as AssistantServices['explorer'],
        human: mockHuman,
        previews: new Map(),
      }).map((t) => [t.schema.name, t]),
    );

    const ctx = makeCtx({ virtualFen: fen, board: { fen } });
    const res = await tools.get('compare_moves_deep')!.execute({ moves: ['Bc4', 'Bb5', 'Nxe5', 'Rxh8'], elo: 1600 }, ctx);
    expect(res.ok).toBe(true);
    const ranked = res.rankedCandidates as Array<{ san: string; maiaHumanPct: number | null; leelaPolicyPct: number | null }>;
    expect(ranked[0].san).toBe('Bb5');
    expect(ranked[0].leelaPolicyPct).toBe(42);
    expect(ranked[1].san).toBe('Bc4');
    expect(ranked[1].maiaHumanPct).toBe(51);
    expect(ranked[2].san).toBe('Nxe5');
    expect(res.illegalIgnored).toEqual(['Rxh8']);
    expect(ctx.rejectedMoveTokens?.has('Rxh8')).toBe(true);

    const shapeAction = ctx.uiActions.find((a) => a.kind === 'draw_shapes');
    expect(shapeAction).toBeDefined();
    if (shapeAction?.kind === 'draw_shapes') {
      // #1 green, #2 blue, blunder >=150cp drop red!
      expect(shapeAction.shapes.map((s) => s.color)).toEqual(['G', 'B', 'R']);
    }
  });

  it('audit_game_report computes phase ACPL, navigates to #1 turning point, and draws best/mistake arrows', async () => {
    const pgn = `1. e4 e5 2. Nf3 Nc6 3. Bc4 Bc5 4. Ng5 Qxg5 5. d4 Qxg2 *`;
    const g = parseGames(pgn)[0]!.game;
    const main = g.mainline();
    const fenBefore = main[5].fen; // before 4. Ng5 (ply 7)
    const fenAfter = main[6].fen; // after 4. Ng5

    const fakeLib = {
      settings: {
        language: 'en',
        engines: [{ id: 'sf-1', name: 'Stockfish', path: 'sf', options: {} }],
        defaultEngine: 'sf-1',
        ui: {},
      },
      list: () => [],
    } as unknown as Library;

    const mockAnalysis = {
      evaluate: vi.fn(async (_id: string, fen: string) => {
        if (fen === fenBefore) return { lines: [{ cp: 45, mate: null, san: ['c3', 'Nf6'], uci: ['c2c3', 'g8f6'] }] };
        if (fen === fenAfter) return { lines: [{ cp: -350, mate: null, san: ['Qxg5', 'd4'], uci: ['d8g5', 'd2d4'] }] };
        return { lines: [{ cp: 20, mate: null, san: ['e4'], uci: ['e2e4'] }] };
      }),
    } as unknown as AssistantServices['analysis'];

    const tools = new Map(
      createCoachTools({
        lib: fakeLib,
        analysis: mockAnalysis,
        explorer: {} as AssistantServices['explorer'],
        human: {} as AssistantServices['human'],
        previews: new Map(),
      }).map((t) => [t.schema.name, t]),
    );

    const ctx = makeCtx({ board: { fen: main[main.length - 1].fen, pgn, ply: main.length, totalPlies: main.length } });
    const res = await tools.get('audit_game_report')!.execute({}, ctx);
    expect(res.ok).toBe(true);
    expect(res.boardShows).toBe('the position before 4. Ng5');
    const crit = (res.criticalMoments as Array<{ movePlayed: string; bestMove: string }>)[0];
    expect(crit.movePlayed).toBe('4. Ng5');
    expect(crit.bestMove).toBe('c3');
    expect(ctx.uiActions.some((a) => a.kind === 'navigate' && a.target === 'ply' && a.ply === 6)).toBe(true);
    const draw = ctx.uiActions.find((a) => a.kind === 'draw_shapes');
    expect(draw).toBeDefined();
    if (draw?.kind === 'draw_shapes') {
      expect(draw.shapes.map((s) => s.color)).toEqual(['G', 'R']);
    }

    // a copy that the model wrote is not the open game, one that the user pasted is
    const short = { pgn: '1. d4 d5' };
    const audit = (userMessage: string) => tools.get('audit_game_report')!.execute(short, makeCtx({ board: ctx.board, userMessage }));
    expect(await audit('how did I play?')).toMatchObject({ ok: true, boardShows: 'the position before 4. Ng5' });
    expect(await audit('check this: 1. d4 d5')).toMatchObject({ ok: false, error: expect.stringContaining('at least 4 half-moves') });

    // only the mistakes of one side, which is the user's in "where did I go wrong?"
    const sides = async (args: Record<string, unknown>) => {
      const r = await tools.get('audit_game_report')!.execute(args, makeCtx({ board: ctx.board }));
      return [r.mistakesOf, (r.criticalMoments as Array<{ side: string }>).map((c) => c.side)];
    };
    expect((await sides({}))[0]).toBeUndefined();
    expect(await sides({ side: 'white' })).toEqual(['white', ['white']]);
    // in a game against a bot the user is the one who plays it
    const asPlayer = await tools.get('audit_game_report')!.execute({}, makeCtx({ board: { ...ctx.board!, playing: 'black' }, userMessage: 'where did I go wrong?' }));
    expect(asPlayer.mistakesOf).toBe('the user, who had black');
    expect((await sides({ side: 'black' }))[1]).not.toContain('white');
    expect(sideOfUser({ settings: { myGames: { lichess: 'Hero' } }, list: () => [{ id: 'm', kind: 'mygames' }], handle: () => ({ db: { search: () => [], rows: () => [] } }) } as unknown as Library, 'Other', 'hero')).toBe('black');
  });
});
