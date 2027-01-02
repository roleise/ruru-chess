import { describe, expect, it } from 'vitest';
import { createDbAndOtbTools } from '../../src/server/assistant/dbOtbTools.ts';
import { selectToolsForTurn } from '../../src/server/assistant/routing.ts';
import { createWatchTools, scoreLiveGameInterest } from '../../src/server/assistant/watchTools.ts';
import type { RegisteredTool, ToolRunContext } from '../../src/server/assistant/registry.ts';

function makeCtx(lang: 'el' | 'en' = 'en'): ToolRunContext {
  return {
    lang,
    seenFens: new Set<string>(),
    confirmations: [],
    badges: [],
    uiActions: [],
  };
}

describe('Watch Live tools & interest scoring', () => {
  it('ranks ongoing GM middlegame with material imbalance above finished or move-1 games', () => {
    const move1 = scoreLiveGameInterest({
      playing: true,
      whiteRating: 2700,
      blackRating: 2680,
      whiteTitle: 'GM',
      blackTitle: 'GM',
      fen: 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1',
      tier: 4,
    });
    const sharpMid = scoreLiveGameInterest({
      playing: true,
      whiteRating: 2750,
      blackRating: 2720,
      whiteTitle: 'GM',
      blackTitle: 'GM',
      // White sacrificed the exchange (down 2 points) on move 24
      fen: '2r2rk1/pp2bppp/2n1pn2/q2p4/3P4/2NB1N2/PPQ2PPP/R4RK1 w - - 0 24',
      tier: 4,
    });
    const finished = scoreLiveGameInterest({
      playing: false,
      whiteRating: 2800,
      blackRating: 2790,
      whiteTitle: 'GM',
      blackTitle: 'GM',
      fen: '2r2rk1/pp2bppp/2n1pn2/q2p4/3P4/2NB1N2/PPQ2PPP/R4RK1 w - - 0 24',
      tier: 4,
    });

    expect(sharpMid.score).toBeGreaterThan(move1.score);
    expect(sharpMid.score).toBeGreaterThan(finished.score);
    expect(sharpMid.phase).toBe('middlegame');
    expect(sharpMid.fullmove).toBe(24);
  });

  it('open_live_game emits open_live_game and open_watch_round actions and validates IDs', async () => {
    const services = { lib: { settings: { watchLive: true } } } as never;
    const tools = createWatchTools(services);
    const openTool = tools.find((t) => t.schema.name === 'open_live_game')!;

    const ctx1 = makeCtx();
    const okLive = await openTool.execute(
      { gameId: 'AbCd1234', roundId: 'XyZw9876', title: 'Carlsen - Caruana', openEngine: true },
      ctx1,
    );
    expect(okLive.ok).toBe(true);
    expect(ctx1.uiActions).toEqual([
      {
        kind: 'open_live_game',
        gameId: 'AbCd1234',
        roundId: 'XyZw9876',
        title: 'Carlsen - Caruana',
        engine: true,
      },
    ]);

    const ctx2 = makeCtx();
    const okRound = await openTool.execute(
      { roundId: 'XyZw9876', browseRoundOnly: true, playerQuery: 'Carlsen' },
      ctx2,
    );
    expect(okRound.ok).toBe(true);
    expect(ctx2.uiActions).toEqual([{ kind: 'open_watch_round', roundId: 'XyZw9876', query: 'Carlsen' }]);

    const bad = await openTool.execute({ gameId: 'bad' }, makeCtx());
    expect(bad.ok).toBe(false);
  });
});

describe('OTB Tournaments live UI filter dispatch & dynamic routing', () => {
  it('search_otb_tournaments emits apply_otb_filters with normalized parameters and preserves omitted profile fields', async () => {
    const services = { lib: { list: () => [], settings: {} } } as never;
    const tools = createDbAndOtbTools(services);
    const otbTool = tools.find((t) => t.schema.name === 'search_otb_tournaments')!;

    const ctx = makeCtx('el');
    const res = await otbTool.execute(
      {
        countries: ['Ελλάδα', 'Cyprus'],
        timeControl: 'classical',
        fideOnly: true,
        normsOnly: true,
        maxFeeEur: 60,
        sort: 'prizes',
      },
      ctx,
    );
    expect(res.ok).toBe(true);
    expect(res.appliedInUi).toBe(true);
    expect(ctx.uiActions?.length).toBe(1);
    const act = ctx.uiActions![0];
    expect(act.kind).toBe('apply_otb_filters');
    if (act.kind === 'apply_otb_filters') {
      expect(act.filters.countries).toEqual(['GR', 'CY']);
      expect(act.filters.timeControl).toBe('classical');
      expect(act.filters.fideOnly).toBe(true);
      expect(act.filters.normsOnly).toBe(true);
      expect(act.filters.maxFeeEur).toBe(60);
      expect(act.filters.sort).toBe('prizes');
      // Profile fields not mentioned by user must NOT overwrite saved OTB profile
      expect('myElo' in act.filters).toBe(false);
      expect('myAge' in act.filters).toBe(false);
      expect('myTitle' in act.filters).toBe(false);
      expect('isWoman' in act.filters).toBe(false);
    }

    const ctxNoTab = makeCtx();
    await otbTool.execute({ countries: ['GR'], openOtbTab: false }, ctxNoTab);
    expect(ctxNoTab.uiActions).toEqual([]);
  });

  it('routes Greek and English Watch Live and OTB filter prompts to the right tool packs', () => {
    const fakeTool = (name: string): RegisteredTool => ({
      tier: 'read',
      labelEl: name,
      labelEn: name,
      schema: { name, description: name, parameters: { type: 'object', properties: {} } },
      execute: async () => ({ ok: true }),
    });
    const all = new Map<string, RegisteredTool>(
      [
        'get_current_position',
        'board_play_moves',
        'board_navigate',
        'board_annotate',
        'board_draw_shapes',
        'board_edit_game',
        'board_controls',
        'open_app_section',
        'list_live_broadcasts',
        'open_live_game',
        'search_otb_tournaments',
        'start_opponent_prep',
      ].map((n) => [n, fakeTool(n)]),
    );

    const watchGreek = selectToolsForTurn('πήγαινε στο watch live και βάλε μια ενδιαφέρουσα παρτίδα', [], all).map((t) => t.schema.name);
    expect(watchGreek).toContain('list_live_broadcasts');
    expect(watchGreek).toContain('open_live_game');

    const watchGreekOnly = selectToolsForTurn('άνοιξε τα ζωντανά και διάλεξε μια ενδιαφέρουσα παρτίδα', [], all).map((t) => t.schema.name);
    expect(watchGreekOnly).toContain('list_live_broadcasts');
    expect(watchGreekOnly).toContain('open_live_game');

    const otbGreek = selectToolsForTurn('πήγαινε στα τουρνουά OTB, βάλε φίλτρο κλασικό στην Ελλάδα κάτω από 50 ευρώ', [], all).map((t) => t.schema.name);
    expect(otbGreek).toContain('search_otb_tournaments');
  });
});
