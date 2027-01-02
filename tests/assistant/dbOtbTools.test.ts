import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { Position, START_FEN } from '../../src/core/chess.ts';
import { encodeGame } from '../../src/core/codec.ts';
import { parseGames } from '../../src/core/pgn.ts';
import type { AssistantUiAction, ChatBoardContext, ConfirmationCard } from '../../src/core/assistant/types.ts';
import { tryFastPathBoardMoves } from '../../src/server/assistant/agent.ts';
import { createDbAndOtbTools, detectRepertoireDeviations, resolveDb } from '../../src/server/assistant/dbOtbTools.ts';
import { callLlmProvider } from '../../src/server/assistant/providers.ts';
import type { AssistantServices, ToolRunContext } from '../../src/server/assistant/registry.ts';
import { rebuildIndex } from '../../src/server/db/importer.ts';
import { PositionIndex } from '../../src/server/db/posindex.ts';
import { GameDatabase } from '../../src/server/db/store.ts';
import { shutdownTreeWorker } from '../../src/server/db/treePool.ts';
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
      tabId: 'game-1',
    },
    virtualFen: START_FEN,
    ...overrides,
  };
}

const SAMPLE_PGNS = [
  `[Event "Open Test"]
[Site "Athens"]
[Date "2025.05.10"]
[Round "1"]
[White "Alpha, Alex"]
[Black "Beta, Ben"]
[WhiteElo "2150"]
[BlackElo "2080"]
[ECO "B12"]
[Result "1-0"]

1. e4 c6 2. d4 d5 3. e5 Bf5 4. Nf3 e6 1-0`,
  `[Event "Open Test"]
[Site "Athens"]
[Date "2025.05.11"]
[Round "2"]
[White "Gamma, Gus"]
[Black "Alpha, Alex"]
[WhiteElo "2200"]
[BlackElo "2150"]
[ECO "C50"]
[Result "0-1"]

1. e4 e5 2. Nf3 Nc6 3. Bc4 Bc5 0-1`,
  `[Event "Club Rapid"]
[Site "Thessaloniki"]
[Date "2024.11.03"]
[Round "3"]
[White "Alpha, Alex"]
[Black "Delta, Dan"]
[WhiteElo "2140"]
[BlackElo "2120"]
[ECO "B12"]
[Result "1/2-1/2"]

1. e4 c6 2. d4 d5 3. e5 Bf5 1/2-1/2`,
];

const settings: { language: string; engines: []; defaultEngine: null; ui: object; myGames?: object } = { language: 'en', engines: [], defaultEngine: null, ui: {} };

describe('Phase 2 Full-Hands Assistant: DB, Tree, Stats, Prep, OTB, Fast-Path & Retry', () => {
  let tmpDir = '';
  let dbFile = '';
  let db: GameDatabase;
  let posIndex: PositionIndex;
  let tools: Map<string, ReturnType<typeof createDbAndOtbTools>[number]>;

  beforeAll(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ruru-p2-tools-'));
    dbFile = path.join(tmpDir, 'MyGames.kbdb');
    db = new GameDatabase(dbFile, { create: true });
    for (const pgn of SAMPLE_PGNS) {
      const parsed = parseGames(pgn)[0]!.game;
      const enc = encodeGame(parsed);
      db.insertGame({
        headers: parsed.headers,
        tokens: enc.tokens,
        comments: enc.comments.length ? enc.comments : null,
        fen: null,
        flags: enc.flags,
        plies: parsed.plyCount(),
      });
    }
    const base = dbFile.replace(/\.kbdb$/i, '');
    await rebuildIndex(db, base, { maxPly: 20 });
    posIndex = new PositionIndex(base);

    const fakeLib = {
      settings,
      list: () => [
        {
          id: 'mygames-id',
          name: 'My Games',
          file: dbFile,
          kind: 'mygames' as const,
          created: Date.now(),
          games: db.count(),
          size: 4096,
          busy: null,
          indexStale: false,
          format: 2,
        },
      ],
      handle: (id: string) => {
        if (id !== 'mygames-id') throw new Error('Not found');
        return { db, index: posIndex };
      },
    } as unknown as Library;

    const services = {
      lib: fakeLib,
      analysis: {} as AssistantServices['analysis'],
      explorer: {} as AssistantServices['explorer'],
      human: {} as AssistantServices['human'],
      previews: new Map(),
    };
    tools = new Map(createDbAndOtbTools(services).map((t) => [t.schema.name, t]));
  });

  afterAll(async () => {
    await shutdownTreeWorker();
    posIndex?.close();
    db?.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('finds a database while its index is built again, and says when it cannot be read yet', () => {
    const list = (busy: { kind: string } | null) =>
      ({
        settings: { ui: {} },
        list: () => [
          { id: 'mine', name: 'My Games', file: dbFile, kind: 'mygames', games: 3, busy },
          { id: 'big', name: 'Big Reference', file: dbFile, kind: 'normal', games: 9000, busy: null },
        ],
      }) as unknown as Library;
    for (const busy of [null, { kind: 'index' }, { kind: 'edit' }]) {
      // never the largest one in its place
      expect(resolveDb(list(busy), { preferMyGames: true })?.id).toBe('mine');
      expect(resolveDb(list(busy), { dbName: 'my games' })?.id).toBe('mine');
    }
    expect(() => resolveDb(list({ kind: 'import' }), { dbName: 'My Games' })).toThrow('"My Games" is still being imported. Try again when it is finished.');
    expect(resolveDb(list({ kind: 'import' }), {})?.id).toBe('big');
  });

  it('list_databases reports indexed local DBs with kind and game counts', async () => {
    const ctx = makeCtx();
    const res = await tools.get('list_databases')!.execute({}, ctx);
    expect(res.total).toBe(1);
    const dbs = res.databases as Array<Record<string, unknown>>;
    expect(dbs[0].id).toBe('mygames-id');
    expect(dbs[0].games).toBe(3);
    expect(dbs[0].kind).toBe('mygames');
    expect(dbs[0].indexed).toBe(true);
  });

  it('search_games filters by ECO, player, and indexed FEN, and emits open_db_tab when requested', async () => {
    const ctx = makeCtx();
    const rEco = await tools.get('search_games')!.execute({ ecoFrom: 'B12', ecoTo: 'B12', openInDbTab: true }, ctx);
    expect(rEco.ok).toBe(true);
    expect(rEco.totalMatches).toBe(2);
    expect(ctx.uiActions).toEqual([
      {
        kind: 'open_db_tab',
        dbId: 'mygames-id',
        title: 'My Games',
        filter: { deleted: false, ecoFrom: 'B12', ecoTo: 'B12' },
      },
    ]);

    // Position search after 1. e4 c6
    const p = Position.fromFen(START_FEN);
    p.makeMove(p.parseSan('e4')!);
    p.makeMove(p.parseSan('c6')!);
    const ctxFen = makeCtx();
    const rFen = await tools.get('search_games')!.execute({ fen: p.fen() }, ctxFen);
    expect(rFen.ok).toBe(true);
    expect(rFen.totalMatches).toBe(2);
  });

  it('open_game_from_db validates game existence and emits open_db_game with optional ply', async () => {
    const ctx = makeCtx();
    const ok = await tools.get('open_game_from_db')!.execute({ gameId: 1, ply: 4 }, ctx);
    expect(ok.ok).toBe(true);
    expect(ok.title).toBe('Alpha, Alex - Beta, Ben');
    expect(ctx.uiActions).toEqual([
      { kind: 'open_db_game', dbId: 'mygames-id', gameId: 1, title: 'Alpha, Alex - Beta, Ben', ply: 4 },
    ]);

    const ctxMissing = makeCtx();
    const bad = await tools.get('open_game_from_db')!.execute({ gameId: 999 }, ctxMissing);
    expect(bad.ok).toBe(false);
    expect(ctxMissing.uiActions).toEqual([]);
  });

  it('query_opening_tree returns verified local move stats from the indexed DB', async () => {
    const ctx = makeCtx();
    const res = await tools.get('query_opening_tree')!.execute({ fen: START_FEN }, ctx);
    expect(res.ok).toBe(true);
    expect(res.totalGames).toBe(3);
    const moves = res.moves as Array<Record<string, unknown>>;
    expect(moves[0].san).toBe('e4');
    expect(moves[0].games).toBe(3);
  });

  it('get_player_stats computes White/Black score and top ECO openings', async () => {
    const ctx = makeCtx();
    const res = await tools.get('get_player_stats')!.execute({ player: 'Alpha' }, ctx);
    expect(res.ok).toBe(true);
    expect(res.totalGames).toBe(3);
    expect((res.asWhite as { games: number; wins: number; draws: number }).games).toBe(2);
    expect((res.asWhite as { wins: number }).wins).toBe(1);
    expect((res.asWhite as { draws: number }).draws).toBe(1);
    expect((res.asBlack as { games: number; wins: number }).wins).toBe(1);

    // Result filter codes: 1/2-1/2 -> 2, 0-1 -> 3
    const rDraw = await tools.get('search_games')!.execute({ result: '1/2-1/2' }, makeCtx());
    expect(rDraw.totalMatches).toBe(1);
    const rBlack = await tools.get('search_games')!.execute({ result: '0-1' }, makeCtx());
    expect(rBlack.totalMatches).toBe(1);
  });

  it('search_otb_tournaments normalizes Greek/English countries and includes official brochure reminder', async () => {
    const nextYear = new Date().getFullYear() + 1;
    const otbFile = path.join(tmpDir, 'otb-sample.json');
    fs.writeFileSync(
      otbFile,
      JSON.stringify({
        schema_version: '2.4',
        generated_at: `${nextYear - 1}-01-01T00:00:00Z`,
        tournaments: [
          {
            id: 'gr-test-1',
            title: `Athens Open ${nextYear}`,
            title_en: `Athens Open ${nextYear}`,
            eligibility: { open_to_public: true },
            location: { country_code: 'GR', city: 'Athens' },
            dates: { start_date: `${nextYear}-08-10`, end_date: `${nextYear}-08-18`, rounds: 9, time_control_category: 'classical' },
            rating: { fide_rated: true, norms_possible: true },
            entry_fee_summary: { standard_eur: 60 },
            prizes_summary: { total_eur: 5000 },
            links: { official_source_url: 'https://example.org/athens-open' },
          },
          {
            id: 'de-test-1',
            title: `Berlin Rapid ${nextYear}`,
            title_en: `Berlin Rapid ${nextYear}`,
            eligibility: { open_to_public: true },
            location: { country_code: 'DE', city: 'Berlin' },
            dates: { start_date: `${nextYear}-09-01`, end_date: `${nextYear}-09-02`, rounds: 7, time_control_category: 'rapid' },
            rating: { fide_rated: true, norms_possible: false },
            entry_fee_summary: { standard_eur: 35 },
            prizes_summary: { total_eur: 1500 },
            links: { official_source_url: 'https://example.org/berlin-rapid' },
          },
        ],
      }),
    );
    const prevEnv = process.env.RURU_OTB_INDEX_FILE;
    process.env.RURU_OTB_INDEX_FILE = otbFile;
    try {
      const ctx = makeCtx();
      const res = await tools.get('search_otb_tournaments')!.execute(
        { countries: ['Ελλάδα'], fideOnly: true, normsOnly: true, openOtbTab: true },
        ctx,
      );
      expect(res.ok).toBe(true);
      expect(res.totalMatches).toBe(1);
      expect(String(res.note)).toContain('official');
      const items = res.tournaments as Array<Record<string, unknown>>;
      expect(items[0].id).toBe('gr-test-1');
      expect(ctx.uiActions?.[0]).toMatchObject({
        kind: 'apply_otb_filters',
        selectedId: 'gr-test-1',
        resetFirst: true,
        showOngoing: false,
        filters: expect.objectContaining({
          countries: ['GR'],
          fideOnly: true,
          normsOnly: true,
        }),
      });
    } finally {
      if (prevEnv === undefined) delete process.env.RURU_OTB_INDEX_FILE;
      else process.env.RURU_OTB_INDEX_FILE = prevEnv;
    }
  });

  it('start_opponent_prep and sync_my_games emit safe UI actions immediately', async () => {
    const ctx = makeCtx();
    const rPrep = await tools.get('start_opponent_prep')!.execute({ opponent: 'Alpha, Alex' }, ctx);
    expect(rPrep.ok).toBe(true);
    // without an account the AI says so, instead of "done"
    expect(await tools.get('sync_my_games')!.execute({}, ctx)).toMatchObject({ ok: false, error: expect.stringContaining('No Lichess or Chess.com account is connected') });
    settings.myGames = { lichess: 'someone' };
    const rSync = await tools.get('sync_my_games')!.execute({}, ctx);
    settings.myGames = undefined;
    expect(rSync.ok).toBe(true);
    expect(ctx.uiActions).toEqual([
      { kind: 'start_prep', name: 'Alpha, Alex' },
      { kind: 'sync_my_games' },
    ]);
  });

  it('confirm-tier DB tools (create/rename/delete) NEVER auto-execute and always emit pending ConfirmationCards', async () => {
    const ctx = makeCtx();
    const rCreate = await tools.get('create_database')!.execute({ name: 'My Sicilian', pgn: '1. e4 c5 *' }, ctx);
    expect(rCreate.queuedForConfirmation).toBe(true);
    const rRename = await tools.get('rename_database')!.execute({ dbId: 'mygames-id', newName: 'Archive' }, ctx);
    expect(rRename.queuedForConfirmation).toBe(true);
    const rDelGames = await tools.get('delete_database_or_games')!.execute({ dbId: 'mygames-id', gameIds: [1, 2] }, ctx);
    expect(rDelGames.queuedForConfirmation).toBe(true);
    const rDelDb = await tools.get('delete_database_or_games')!.execute({ dbId: 'mygames-id', deleteDatabase: true }, ctx);
    expect(rDelDb.queuedForConfirmation).toBe(true);

    expect(ctx.uiActions).toEqual([]);
    expect(ctx.confirmations.map((c) => c.kind)).toEqual([
      'create_database',
      'rename_database',
      'delete_database_or_games',
      'delete_database_or_games',
    ]);
    expect(ctx.confirmations.every((c) => c.status === 'pending')).toBe(true);
    expect(db.count()).toBe(3);
  });

  it('never takes another database for one that is not there, or for one of many with that name', async () => {
    const run = (name: string, args: object) => {
      const ctx = makeCtx();
      return tools.get(name)!.execute({ ...args }, ctx).then((r) => ({ ...r, cards: ctx.confirmations.length }));
    };
    const none = { ok: false, error: 'No database is called "Old club".', databases: ['My Games'], cards: 0 };
    for (const [name, args] of [
      ['search_games', {}],
      ['open_game_from_db', { gameId: 1 }],
      ['query_opening_tree', {}],
      ['get_player_stats', { player: 'Alpha' }],
      ['rename_database', { newName: 'New' }],
      ['delete_database_or_games', { deleteDatabase: true }],
    ] as const) {
      expect(await run(name, { ...args, dbName: 'Old club' }), name).toEqual(none);
    }
    // to rename or to delete, one must be named
    expect(await run('delete_database_or_games', { deleteDatabase: true })).toMatchObject({ ok: false, cards: 0 });
    expect(await run('rename_database', { newName: 'New' })).toMatchObject({ ok: false, cards: 0 });
    expect(await run('rename_database', { dbName: 'my games', newName: 'New' })).toMatchObject({ dbId: 'mygames-id', cards: 1 });
  });

  it('search_games reads "win" and "loss" as the player sees them', async () => {
    const search = async (args: object) => {
      const r = (await tools.get('search_games')!.execute({ ...args }, makeCtx())) as { totalMatches?: number; error?: string };
      return r.error ?? r.totalMatches;
    };
    expect(await search({ player: 'Alpha', result: 'win' })).toBe(2);
    expect(await search({ player: 'Alpha', result: 'loss' })).toBe(0);
    expect(await search({ player: 'Gamma', result: 'lost' })).toBe(1);
    expect(await search({ player: 'Alpha', result: 'great' })).toContain('Unknown result');
    // "my wins with Black": without a player the color is the user's
    expect(await search({ color: 'black', result: 'win' })).toBe(1);
    expect(await search({ color: 'white', result: 'win' })).toBe(1);
    expect(await search({ player: 'Alpha', color: 'white' })).toBe(2);
    // and its score too: the wins of White are not the wins of the player
    expect(await tools.get('search_games')!.execute({ player: 'Alex Alpha' }, makeCtx())).toMatchObject({
      summarySampled: { whiteWins: 1, draws: 1, blackWins: 1 },
      scoreOfPlayer: { player: 'Alex Alpha', wins: 2, draws: 1, losses: 0, scorePct: 83.3 },
    });
  });

  it('search_games knows days, the length of a game and the Elo of the opponent', async () => {
    const search = async (args: object) => {
      const ctx = makeCtx();
      const r = (await tools.get('search_games')!.execute({ openInDbTab: true, ...args }, ctx)) as { newestGameId?: number; games: Array<{ gameId: number }> };
      const shown = ctx.uiActions[0] as { filter: { ids?: number[] } } | undefined;
      expect(r.newestGameId).toBe(r.games.length > 1 ? r.games[0].gameId : undefined);
      return [r.games.map((g) => g.gameId), shown?.filter.ids];
    };
    // the newest first
    expect(await search({})).toEqual([[2, 1, 3], undefined]);
    expect(await search({ dateFrom: '2025-05-11' })).toEqual([[2], [2]]);
    expect(await search({ dateFrom: '2024-11-01', dateTo: '2024-11-30' })).toEqual([[3], [3]]);
    expect(await search({ maxMoves: 3 })).toEqual([[2, 3], undefined]);
    expect(await search({ minMoves: 4 })).toEqual([[1], undefined]);
    expect(await search({ player: 'Alpha', opponentEloFrom: 2100, opponentEloTo: 2199 })).toEqual([[3], [3]]);
    expect(await search({ player: 'Alpha', opponentEloFrom: 2100, result: 'win' })).toEqual([[2], [2]]);
    // nothing found: no empty list opens, and the model hears that there is none
    expect(await search({ player: 'Carlsen' })).toEqual([[], undefined]);
    expect((await tools.get('search_games')!.execute({ player: 'Carlsen' }, makeCtx())).note).toContain('no such game in "My Games", which has 3 games');
  });

  it('open_game_from_db opens the last game without a number, and never guesses one', async () => {
    const open = (args: object, chat = {}) => tools.get('open_game_from_db')!.execute({ ...args }, makeCtx(chat));
    expect(await open({ pick: 'latest' })).toMatchObject({ ok: true, gameId: 2, date: '2025.05.11' });
    expect(await open({ pick: 'random' })).toMatchObject({ ok: true });
    expect(await open({})).toMatchObject({ ok: false });

    // "the last one" after a list is its newest game, whatever row a small model takes
    const list = async (args: object) => JSON.stringify({ search_games: await tools.get('search_games')!.execute({ ...args }, makeCtx()) });
    const found = await list({ player: 'Alpha' });
    expect(await open({ gameId: 3 }, { found, userMessage: 'open the last one' })).toMatchObject({ gameId: 2 });
    expect(await open({ pick: 'latest' }, { found: await list({ dateTo: '2025-05-10' }), userMessage: 'open the last one' })).toMatchObject({ gameId: 1 });
    expect(await open({ gameId: 3 }, { found, userMessage: 'άνοιξε την τελευταία' })).toMatchObject({ gameId: 2 });
    expect(await open({ gameId: 3 }, { found, userMessage: 'open the third one' })).toMatchObject({ gameId: 3 });
    expect(await open({ gameId: 3 }, { userMessage: 'open the last one' })).toMatchObject({ gameId: 3 });
  });

  it('get_player_stats counts only the opponents and the days that were asked for', async () => {
    const stats = (args: object) => tools.get('get_player_stats')!.execute({ player: 'Alpha', ...args }, makeCtx());
    expect(await stats({})).toMatchObject({ sampledGames: 3, score: { wins: 2, draws: 1, losses: 0 } });
    expect(await stats({ opponentEloFrom: 2100, opponentEloTo: 2199 })).toMatchObject({ sampledGames: 1, score: { wins: 0, draws: 1, losses: 0 } });
    expect(await stats({ dateFrom: '2025-01-01' })).toMatchObject({ sampledGames: 2, score: { wins: 2 } });
    expect(await stats({ opponentEloFrom: 2700 })).toMatchObject({ totalGames: 0 });
  });

  it('renames and deletes only a database that the user spoke of', async () => {
    const rename = async (userTranscript: string, lastAnswer = '') => {
      const ctx = makeCtx({ userTranscript, lastAnswer });
      const r = await tools.get('rename_database')!.execute({ dbId: 'mygames-id', newName: 'Training' }, ctx);
      return r.error ?? ctx.confirmations.length;
    };
    expect(await rename('the database Test should be called Training')).toContain('did not speak of "My Games"');
    expect(await rename('call my games Training')).toBe(1);
    expect(await rename('the first one', 'You have one database: My Games.')).toBe(1);
  });

  it('tryFastPathBoardMoves plays bare legal chess sequences instantly and rejects questions or illegal moves', () => {
    const r1 = tryFastPathBoardMoves('e4', { fen: START_FEN }, 'en');
    expect(r1).not.toBeNull();
    expect(r1!.reply.uiActions).toEqual([{ kind: 'play_moves', ucis: ['e2e4'] }]);

    const afterE4 = Position.fromFen(START_FEN);
    afterE4.makeMove(afterE4.parseSan('e4')!);
    const r2 = tryFastPathBoardMoves('e5 nf3 Nc6!', { fen: afterE4.fen() }, 'el');
    expect(r2).not.toBeNull();
    expect(r2!.reply.uiActions).toEqual([
      { kind: 'play_moves', ucis: ['e7e5', 'g1f3', 'b8c6'] },
      { kind: 'set_nags', nags: [1], mode: 'add' },
    ]);
    expect(r2!.reply.text).toContain('e5 Nf3 Nc6!');

    // Numbered PGN snippet works too
    const r3 = tryFastPathBoardMoves('1. e4 c5 2. Nf3', { fen: START_FEN }, 'en');
    expect(r3).not.toBeNull();
    expect(r3!.reply.uiActions).toEqual([{ kind: 'play_moves', ucis: ['e2e4', 'c7c5', 'g1f3'] }]);

    // Single move with `?` (asking coach "what about e4?") MUST NOT hijack fast-path
    expect(tryFastPathBoardMoves('e4?', { fen: START_FEN }, 'en')).toBeNull();
    // Prose question or illegal move MUST fall back to LLM
    expect(tryFastPathBoardMoves('Play e4 and explain why', { fen: START_FEN }, 'en')).toBeNull();
    expect(tryFastPathBoardMoves('e4 Ke2', { fen: START_FEN }, 'en')).toBeNull();
  });

  it('a move written during a game against a bot is one move, at the turn of the user, in the position of now', () => {
    const afterE4 = 'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1';
    const say = (text: string, board: Partial<ChatBoardContext> = {}, lang: 'el' | 'en' = 'en') =>
      tryFastPathBoardMoves(text, { fen: START_FEN, playing: 'white', ply: 0, totalPlies: 0, ...board }, lang)?.reply;
    for (const text of ['e4', '1. e4', 'e2e4', 'pawn to e4']) expect(say(text)?.uiActions, text).toEqual([{ kind: 'play_moves', ucis: ['e2e4'] }]);
    expect(say('knight f3')?.text).toBe('Played: Nf3.');

    const refused: Array<[string, Partial<ChatBoardContext>, string]> = [
      ['e4 e5 Nf3', {}, 'one move at a time'],
      ['pawn to e4 and pawn to e5', {}, 'one move at a time'],
      ['Nf3', { fen: afterE4 }, 'turn of the bot'],
      ['e5', { fen: afterE4 }, 'turn of the bot'],
      ['e4', { totalPlies: 6 }, 'earlier position'],
      ['e4', { result: '0-1' }, 'game is over'],
    ];
    for (const [text, board, why] of refused) {
      expect(say(text, board)?.text, text).toContain(why);
      expect(say(text, board)?.uiActions, text).toBeUndefined();
    }
    expect(say('Nf3', { fen: afterE4 }, 'el')?.text).toBe('Περίμενε: παίζει το bot.');
    expect(say('e5', { fen: afterE4, playing: 'black' })?.uiActions).toEqual([{ kind: 'play_moves', ucis: ['e7e5'] }]);
    // a question and a move that the rules forbid go to the AI, as on every board
    for (const text of ['e4?', 'what should I play', 'Ke2']) expect(say(text), text).toBeUndefined();
  });

  it('callLlmProvider automatically retries transient HTTP 503 spikes before succeeding', async () => {
    let calls = 0;
    const origFetch = globalThis.fetch;
    globalThis.fetch = vi.fn(async () => {
      calls++;
      if (calls < 3) {
        return new Response(JSON.stringify({ error: { message: 'High demand' } }), { status: 503 });
      }
      return new Response(
        JSON.stringify({
          candidates: [{ content: { parts: [{ text: 'Recovered cleanly.' }] } }],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }) as unknown as typeof fetch;

    try {
      const res = await callLlmProvider({
        provider: 'gemini',
        model: 'gemini-2.5-flash',
        baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
        apiKey: 'AIzaTestKey1234567890',
        messages: [{ role: 'user', content: 'Hi' }],
      });
      expect(calls).toBe(3);
      expect(res.text).toBe('Recovered cleanly.');
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  it('find_repertoire_deviations compares My Games against mainlines & variations of a repertoire DB and opens the top deviation', async () => {
    const repFile = path.join(tmpDir, 'CaroRep.kbdb');
    const gamesFile = path.join(tmpDir, 'UserGames.kbdb');
    const repDb = new GameDatabase(repFile, { create: true });
    const gamesDb = new GameDatabase(gamesFile, { create: true });

    try {
      // Repertoire DB (White vs Caro-Kann) with mainline + sideline variation
      const repPgn = `[Event "Caro Rep"]\n[White "Repertoire"]\n[Black "Caro"]\n[Result "*"]\n\n1. e4 c6 2. d4 d5 3. e5 (3. Nc3 dxe4 4. Nxe4 Bf5) 3... Bf5 4. Nf3 e6 *`;
      const repGame = parseGames(repPgn)[0]!.game;
      const repEnc = encodeGame(repGame);
      repDb.insertGame({
        headers: repGame.headers,
        tokens: repEnc.tokens,
        comments: null,
        fen: null,
        flags: repEnc.flags,
        plies: repGame.plyCount(),
      });

      // Game 1: Hero deviates as White on move 3 (3. exd5 instead of 3. e5 or 3. Nc3)
      // Game 2: Opponent deviates as Black on move 3... c5 (instead of 3... Bf5)
      // Game 3: Follows the sideline variation 3. Nc3 dxe4 4. Nxe4 Bf5 completely in book!
      const userPgns = [
        `[Event "Blitz"]\n[Date "2026.03.10"]\n[White "HeroPlayer"]\n[Black "OppA"]\n[Result "0-1"]\n\n1. e4 c6 2. d4 d5 3. exd5 cxd5 4. c4 Nf6 0-1`,
        `[Event "Blitz"]\n[Date "2026.03.11"]\n[White "HeroPlayer"]\n[Black "OppB"]\n[Result "1-0"]\n\n1. e4 c6 2. d4 d5 3. e5 c5 4. dxc5 e6 1-0`,
        `[Event "Blitz"]\n[Date "2026.03.12"]\n[White "HeroPlayer"]\n[Black "OppC"]\n[Result "1-0"]\n\n1. e4 c6 2. d4 d5 3. Nc3 dxe4 4. Nxe4 Bf5 5. Ng3 Bg6 1-0`,
      ];
      for (const p of userPgns) {
        const g = parseGames(p)[0]!.game;
        const enc = encodeGame(g);
        gamesDb.insertGame({
          headers: g.headers,
          tokens: enc.tokens,
          comments: null,
          fen: null,
          flags: enc.flags,
          plies: g.plyCount(),
        });
      }

      const mockLib = {
        settings: { language: 'en', engines: [], defaultEngine: null, ui: {}, myGames: { lichess: 'HeroPlayer' } },
        list: () => [
          { id: 'rep-1', name: 'Caro-Kann White Repertoire', file: repFile, kind: 'normal', created: 1, games: 1, size: 4096, busy: null, indexStale: false, format: 2 },
          { id: 'mg-1', name: 'My Games', file: gamesFile, kind: 'mygames', created: 2, games: 3, size: 4096, busy: null, indexStale: false, format: 2 },
        ],
        handle: (id: string) => ({ db: id === 'rep-1' ? repDb : gamesDb, index: null }),
      } as unknown as Library;

      const report = detectRepertoireDeviations(mockLib, { repertoireDbId: 'rep-1', gamesDbId: 'mg-1', side: 'white' });
      expect(report).not.toBeNull();
      expect(report!.matchedGames).toBe(3);
      expect(report!.fullyInBookGames).toBe(1);
      expect(report!.userDeviations).toBe(1);
      expect(report!.opponentDeviations).toBe(1);
      // Our deviation is prioritized first!
      expect(report!.deviations[0].whoDeviated).toBe('us');
      expect(report!.deviations[0].playedSan).toBe('exd5');
      expect(report!.deviations[0].expectedSans).toContain('e5');
      expect(report!.deviations[0].expectedSans).toContain('Nc3');
      expect(report!.deviations[0].deviationPly).toBe(5);

      const devTools = new Map(
        createDbAndOtbTools({
          lib: mockLib,
          analysis: {} as AssistantServices['analysis'],
          explorer: {} as AssistantServices['explorer'],
          human: {} as AssistantServices['human'],
          previews: new Map(),
        }).map((t) => [t.schema.name, t]),
      );
      const ctx = makeCtx();
      const res = await devTools.get('find_repertoire_deviations')!.execute({ repertoireDbName: 'Caro-Kann' }, ctx);
      expect(res.ok).toBe(true);
      expect(res.openedTopDeviation).toBe(true);
      expect(ctx.uiActions[0]).toEqual({
        kind: 'open_db_game',
        dbId: 'mg-1',
        gameId: report!.deviations[0].gameId,
        title: 'HeroPlayer - OppA',
        ply: 4,
      });
    } finally {
      repDb.close();
      gamesDb.close();
    }
  });

  it('analyze_last_game_blunder picks latest loss, detects turning-point blunder via Stockfish, and opens board right before blunder', async () => {
    const gamesFile = path.join(tmpDir, 'BlunderGames.kbdb');
    const gDb = new GameDatabase(gamesFile, { create: true });

    try {
      // Newer game is a WIN (should be skipped when outcome="loss")
      const winGame = parseGames(
        `[Event "Rapid"]\n[Date "2026.04.02"]\n[White "HeroPlayer"]\n[Black "OppW"]\n[Result "1-0"]\n\n1. e4 e5 2. Nf3 Nc6 3. Bc4 Nf6 4. Ng5 d5 5. exd5 Na5 6. Bb5+ c6 1-0`,
      )[0]!.game;
      const winEnc = encodeGame(winGame);
      gDb.insertGame({ headers: winGame.headers, tokens: winEnc.tokens, comments: null, fen: null, flags: winEnc.flags, plies: winGame.plyCount() });

      // Latest LOSS: Hero blunders a knight on move 4 (4. Ng5?? instead of 4. c3)
      const lossGame = parseGames(
        `[Event "Rapid"]\n[Date "2026.04.01"]\n[White "HeroPlayer"]\n[Black "OppL"]\n[Result "0-1"]\n\n1. e4 e5 2. Nf3 Nc6 3. Bc4 Bc5 4. Ng5 Qxg5 5. d4 Qxg2 6. Rf1 exd4 0-1`,
      )[0]!.game;
      const lossEnc = encodeGame(lossGame);
      const lossId = gDb.insertGame({ headers: lossGame.headers, tokens: lossEnc.tokens, comments: null, fen: null, flags: lossEnc.flags, plies: lossGame.plyCount() });

      const mockLib = {
        settings: {
          language: 'en',
          engines: [{ id: 'sf-1', name: 'Stockfish', path: 'stockfish', options: {} }],
          defaultEngine: 'sf-1',
          ui: {},
          myGames: { lichess: 'HeroPlayer' },
        },
        list: () => [
          { id: 'mg-b', name: 'My Games', file: gamesFile, kind: 'mygames', created: 1, games: 2, size: 4096, busy: null, indexStale: false, format: 2 },
        ],
        handle: () => ({ db: gDb, index: null }),
      } as unknown as Library;

      // Mock Stockfish: ply 6 (before 4. Ng5) is +40cp with best c3; after 4. Ng5 is -320cp!
      const mainLoss = lossGame.mainline();
      const fenBeforeBlunder = mainLoss[5].fen; // after 3... Bc5 (before 4. Ng5, ply 7)
      const fenAfterBlunder = mainLoss[6].fen; // after 4. Ng5

      const mockAnalysis = {
        evaluate: vi.fn(async (_id: string, fen: string) => {
          if (fen === fenBeforeBlunder) return { lines: [{ cp: 40, mate: null, san: ['c3', 'Nf6', 'O-O'] }] };
          if (fen === fenAfterBlunder) return { lines: [{ cp: -320, mate: null, san: ['Qxg5', 'd4'] }] };
          return { lines: [{ cp: 0, mate: null, san: ['Nf3'] }] };
        }),
      } as unknown as AssistantServices['analysis'];

      const bTools = new Map(
        createDbAndOtbTools({
          lib: mockLib,
          analysis: mockAnalysis,
          explorer: {} as AssistantServices['explorer'],
          human: {} as AssistantServices['human'],
          previews: new Map(),
        }).map((t) => [t.schema.name, t]),
      );
      const ctx = makeCtx();
      const res = await bTools.get('analyze_last_game_blunder')!.execute({ outcome: 'loss' }, ctx);
      expect(res.ok).toBe(true);
      expect((res.game as { gameId: number }).gameId).toBe(lossId);
      expect(res.boardShows).toBe('the position before 4. Ng5');
      const bl = res.biggestBlunder as { moveLabel: string; playedSan: string; bestMoveSan: string; dropCp: number };
      expect(bl.moveLabel).toBe('4. Ng5');
      expect(bl.playedSan).toBe('Ng5');
      expect(bl.bestMoveSan).toBe('c3');
      expect(bl.dropCp).toBe(360);
      expect(ctx.uiActions[0]).toEqual({
        kind: 'open_db_game',
        dbId: 'mg-b',
        gameId: lossId,
        title: 'HeroPlayer - OppL',
        ply: 6,
      });
      // "my last game" is the last one, whatever its result
      expect(await bTools.get('analyze_last_game_blunder')!.execute({}, makeCtx())).toMatchObject({ ok: true, game: { black: 'OppW', outcome: 'win' }, boardShows: 'the start of the game' });
    } finally {
      gDb.close();
    }
  });
});
