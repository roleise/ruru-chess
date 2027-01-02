import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Position, START_FEN } from '../../src/core/chess.ts';
import type { AssistantUiAction, ConfirmationCard } from '../../src/core/assistant/types.ts';
import { createToolRegistry, type AssistantServices, type ToolRunContext } from '../../src/server/assistant/registry.ts';
import { selectToolsForTurn } from '../../src/server/assistant/routing.ts';
import { createTrainingPlayTools, resolveBotSelection } from '../../src/server/assistant/trainingPlayTools.ts';
import { TournamentStore } from '../../src/server/tournaments.ts';
import type { Library } from '../../src/server/library.ts';

function makeCtx(overrides: Partial<ToolRunContext> = {}): ToolRunContext & { uiActions: AssistantUiAction[] } {
  return {
    lang: 'el',
    seenFens: new Set([START_FEN]),
    confirmations: [] as ConfirmationCard[],
    badges: [],
    uiActions: [] as AssistantUiAction[],
    board: {
      fen: START_FEN,
      pgn: '1. e4 e5 2. Nf3 Nc6 *',
      ply: 4,
      totalPlies: 4,
      tabId: 'game-1',
    },
    virtualFen: START_FEN,
    ...overrides,
  };
}

describe('Phase 3 Full-Hands Assistant: Training, Bots, Shared Analysis, Tournaments & Dynamic Tool Routing Benchmark', () => {
  let tmpDir = '';
  let tournaments: TournamentStore;
  let services: AssistantServices;
  let registry: ReturnType<typeof createToolRegistry>;

  beforeAll(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ruru-p3-'));
    tournaments = new TournamentStore({
      dir: path.join(tmpDir, 'tournaments'),
      classesFile: path.join(tmpDir, 'classes.json'),
    });
    tournaments.changeClass(undefined, { rev: 0, name: 'Group A', kids: ['Alex', 'Maria', 'Nikos', 'Eleni'] });
    tournaments.create({
      name: 'Friday Swiss',
      format: 'swiss',
      players: [{ name: 'Alex' }, { name: 'Maria' }, { name: 'Nikos' }, { name: 'Eleni' }],
      settings: { rounds: 3 },
      clock: { minutes: 10, increment: 5 },
    });

    const fakeLib = {
      settings: { language: 'en', engines: [], defaultEngine: null, ui: {} },
      list: () => [],
    } as unknown as Library;

    services = {
      lib: fakeLib,
      analysis: {} as AssistantServices['analysis'],
      explorer: {} as AssistantServices['explorer'],
      human: {} as AssistantServices['human'],
      previews: new Map(),
      tournaments,
    };
    registry = createToolRegistry(services);
  });

  afterAll(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('resolveBotSelection maps bot names, Leela, and target Elos cleanly', () => {
    expect(resolveBotSelection('leela')).toEqual({ botId: 'leela' });
    // Maia plays inside the owls
    expect(resolveBotSelection('maia 1520')).toEqual({ botId: 'club', elo: 1550 });
    expect(resolveBotSelection('maia', 1800)).toEqual({ botId: 'wall', elo: 1850 });
    expect(resolveBotSelection('Ziggy')).toEqual({ botId: 'attacker', elo: 1700 });
    expect(resolveBotSelection('τον Ruru')).toEqual({ botId: 'full', elo: 3500 });
    expect(resolveBotSelection('Stockfish')).toEqual({ botId: 'full', elo: 3500 });
    expect(resolveBotSelection(undefined, 1550)).toEqual({ botId: 'club', elo: 1550 });
    expect(resolveBotSelection(undefined, 1850)).toEqual({ botId: 'wall', elo: 1850 });
    expect(resolveBotSelection(undefined, 1470)).toEqual({ botId: 'student', elo: 1400 });
    expect(resolveBotSelection('custom', 1480)).toEqual({ botId: 'custom', elo: 1480 });
    expect(resolveBotSelection('owl', 1500)).toEqual({ botId: 'club', elo: 1550 });
    expect(resolveBotSelection(undefined, 760)).toEqual({ botId: 'beginner', elo: 800 });
  });

  it('start_training_session emits clean training UI actions for tactics, coordinates, openings, endgames, and strategy', async () => {
    const tools = new Map(createTrainingPlayTools(services).map((t) => [t.schema.name, t]));
    const ctx = makeCtx();
    const r1 = await tools.get('start_training_session')!.execute(
      { page: 'tactics', mode: 'storm', theme: 'fork', difficulty: 'harder' },
      ctx,
    );
    expect(r1.ok).toBe(true);
    expect(ctx.uiActions[0]).toEqual({
      kind: 'start_training',
      page: 'tactics',
      mode: 'storm',
      theme: 'fork',
      difficulty: 'harder',
    });

    const r2 = await tools.get('start_training_session')!.execute({ page: 'coordinates' }, ctx);
    expect(r2.ok).toBe(true);
    expect(ctx.uiActions[1]).toEqual({ kind: 'start_training', page: 'coordinates' });
  });

  it('start_bot_game supports starting from the active board FEN and rejects invalid FEN', async () => {
    const tools = new Map(createTrainingPlayTools(services).map((t) => [t.schema.name, t]));
    const pos = Position.fromFen(START_FEN);
    pos.makeMove(pos.parseSan('e4')!);
    const afterE4 = pos.fen();
    const ctx = makeCtx({ virtualFen: afterE4, board: { fen: afterE4 } });

    const r = await tools.get('start_bot_game')!.execute(
      { elo: 1700, color: 'black', timeControl: '5+3', fromCurrentPosition: true },
      ctx,
    );
    expect(r.ok).toBe(true);
    expect(r.fromCustomFen).toBe(true);
    expect(ctx.uiActions).toEqual([
      { kind: 'start_bot_game', botId: 'attacker', elo: 1700, color: 'black', tc: '5+3', fen: afterE4 },
    ]);

    const badCtx = makeCtx();
    const bad = await tools.get('start_bot_game')!.execute({ fen: 'invalid-fen' }, badCtx);
    expect(bad.ok).toBe(false);
    expect(badCtx.uiActions).toEqual([]);
  });

  it('start_bot_game keeps the opponent and the side of the game that goes on, when the user names no other', async () => {
    const tools = new Map(createTrainingPlayTools(services).map((t) => [t.schema.name, t]));
    const again = async (args: object, board: object = { white: 'Player', black: 'Ziggy', playing: 'white' }) => {
      const ctx = makeCtx({ board: { fen: START_FEN, ...board } });
      await tools.get('start_bot_game')!.execute({ ...args }, ctx);
      const [a] = ctx.uiActions;
      return a?.kind === 'start_bot_game' ? [a.botId, a.color, a.tc] : a;
    };
    const [ziggy, club] = ['Ziggy', 'club'].map((name) => resolveBotSelection(name).botId);
    expect(ziggy).not.toBe(club);
    expect(await again({ timeControl: '10+0' })).toEqual([ziggy, 'white', '10+0']);
    expect(await again({ color: 'black' })).toEqual([ziggy, 'black', undefined]);
    expect(await again({}, { white: 'Ziggy', black: 'Player', playing: 'black' })).toEqual([ziggy, 'black', undefined]);
    expect(await again({ bot: 'club' })).toEqual([club, 'white', undefined]);
    expect((await again({ elo: 2000 })) as string[]).not.toContain(ziggy);
    // the players of a game that is only open are not opponents
    expect(await again({ timeControl: '10+0' }, { white: 'Player', black: 'Ziggy' })).toEqual([club, 'white', '10+0']);
  });

  it('start_shared_analysis preloads the current board PGN and list_private_tournaments reads local tournaments & classes', async () => {
    const tools = new Map(createTrainingPlayTools(services).map((t) => [t.schema.name, t]));
    const ctx = makeCtx();
    const rShare = await tools.get('start_shared_analysis')!.execute({ fromCurrentBoard: true }, ctx);
    expect(rShare.ok).toBe(true);
    expect(rShare.preloaded).toBe(true);
    expect(ctx.uiActions[0]).toEqual({ kind: 'start_shared_analysis', pgn: '1. e4 e5 2. Nf3 Nc6 *', ply: 4 });

    const rTours = await tools.get('list_private_tournaments')!.execute({ openTab: true }, ctx);
    expect(rTours.ok).toBe(true);
    expect((rTours.tournaments as Array<{ name: string }>)[0].name).toBe('Friday Swiss');
    expect((rTours.classes as Array<{ name: string }>)[0].name).toBe('Group A');
    expect(ctx.uiActions[1]).toEqual({ kind: 'open_app_tab', tab: 'tournaments' });
  });

  it('Automated Tool Routing & Safety Benchmark (25 Greek/English prompts: 100% recall + >35% schema reduction + 100% confirm-tier isolation)', () => {
    const BENCHMARK: Array<{ prompt: string; expected: string[]; history?: Array<{ role: 'user' | 'assistant'; text: string }> }> = [
      // Pure board commands (should stay ultra-compact: 8 tools!)
      { prompt: 'Flip the board', expected: ['board_controls'] },
      { prompt: 'Γύρνα τη σκακιέρα ανάποδα', expected: ['board_controls'] },
      { prompt: 'Πήγαινε πίσω 2 κινήσεις', expected: ['board_navigate'] },
      { prompt: 'Βάλε πράσινο βελάκι από e4 στο d5', expected: ['board_draw_shapes'] },
      { prompt: 'Βάλε θαυμαστικό και σχόλιο δυνατή κίνηση', expected: ['board_annotate'] },
      // Engine / Position analysis
      { prompt: 'Εξήγησε τα κύρια πλάνα σε αυτή τη θέση με Stockfish', expected: ['verify_with_stockfish', 'get_position_facts'] },
      { prompt: 'What does Leela think about this position?', expected: ['ask_leela_analysis'] },
      { prompt: 'What move would a 1600 human play here?', expected: ['ask_maia_prediction'] },
      // Database & Stats
      { prompt: 'Ψάξε τις παρτίδες μου με Καρο Καν στη βάση', expected: ['search_games', 'list_databases'] },
      { prompt: 'Show my winrate stats as Black in My Games', expected: ['get_player_stats'] },
      { prompt: 'Check the opening tree for this position', expected: ['query_opening_tree'] },
      { prompt: 'Συγχρόνισε τις παρτίδες μου από Lichess', expected: ['sync_my_games'] },
      { prompt: 'Δημιούργησε μια νέα βάση με όνομα Σικελική', expected: ['create_database'] },
      { prompt: 'Μετάφρασε τα σχόλια του βιβλίου στα ελληνικά', expected: ['translate_database_comments'] },
      { prompt: 'Αποθήκευσε αυτή την παρτίδα', expected: ['save_active_game'] },
      // Repertoire & Endgames
      { prompt: 'Χτίσε ρεπερτόριο κατά του London για 1800 Elo', expected: ['build_repertoire_preview', 'save_repertoire_to_db'] },
      { prompt: 'Βρες τα αδύναμα φινάλε από τις παρτίδες μου', expected: ['analyze_my_endgames', 'open_endgame_drill'] },
      {
        prompt: 'Αποθήκευσέ το τώρα',
        history: [{ role: 'assistant', text: 'Έφτιαξα το ρεπερτόριο Cozio με previewId abc123.' }],
        expected: ['save_repertoire_to_db', 'save_active_game'],
      },
      // OTB & Opponent Prep
      { prompt: 'Βρες FIDE τουρνουά στην Ελλάδα με νόρμες', expected: ['search_otb_tournaments'] },
      { prompt: 'Κάνε προετοιμασία για τον αντίπαλο Carlsen', expected: ['start_opponent_prep'] },
      // Phase 3: Training, Bots, Shared Analysis, Private Tournaments
      { prompt: 'Ξεκίνα τακτικά 3 λεπτών με θέμα fork', expected: ['start_training_session'] },
      { prompt: 'Άνοιξε το coordinate trainer', expected: ['start_training_session'] },
      { prompt: 'Θέλω να παίξω αυτή τη θέση με ένα bot 1700 Elo', expected: ['start_bot_game'] },
      { prompt: 'Start a shared analysis room with this game', expected: ['start_shared_analysis'] },
      { prompt: 'Δείξε μου τα ιδιωτικά τουρνουά της τάξης μου', expected: ['list_private_tournaments'] },
    ];

    const totalTools = registry.size;
    expect(totalTools).toBeGreaterThanOrEqual(28);

    let sumSelected = 0;
    for (const c of BENCHMARK) {
      const picked = selectToolsForTurn(c.prompt, c.history ?? [], registry);
      const names = new Set(picked.map((t) => t.schema.name));
      sumSelected += picked.length;
      for (const exp of c.expected) {
        expect(names.has(exp), `Expected tool "${exp}" for prompt "${c.prompt}"`).toBe(true);
      }
    }

    const avgSelected = sumSelected / BENCHMARK.length;
    // Must meaningfully trim schema overhead vs full registry (35%+ reduction on average)
    expect(avgSelected).toBeLessThan(totalTools * 0.65);

    // Pure board commands must be super compact (8 tools)
    const pureFlip = selectToolsForTurn('Flip the board', [], registry);
    expect(pureFlip.length).toBe(8);

    // A question for a move always gets Stockfish, a colour for the board always gets the settings
    const offered = (prompt: string) => selectToolsForTurn(prompt, [], registry).map((t) => t.schema.name);
    for (const prompt of ['τι να παίξω εδώ;', 'δείξε μου με βελάκια τι να παίξω', 'δείξε μου 2 κινήσεις με βελάκια', 'what should I play here?', 'show me two moves on the board', 'arrows for what black should do'])
      expect(offered(prompt), prompt).toContain('verify_with_stockfish');
    for (const prompt of ['Κάνε τη σκακιέρα καφέ', 'θέλω πράσινη σκακιέρα', 'make the board green', 'dark mode please'])
      expect(offered(prompt), prompt).toContain('change_app_settings');

    // Safety invariant: every destructive/write DB/game tool MUST be strictly confirm-tier
    const mustBeConfirm = [
      'save_active_game',
      'save_repertoire_to_db',
      'translate_database_comments',
      'create_database',
      'rename_database',
      'delete_database_or_games',
      'open_endgame_drill',
    ];
    for (const name of mustBeConfirm) {
      const t = registry.get(name);
      expect(t, `Missing tool ${name}`).toBeDefined();
      expect(t!.tier, `Tool ${name} MUST be confirm-tier`).toBe('confirm');
    }
  });
});
