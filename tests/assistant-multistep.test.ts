import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import type { AssistantStepProgress } from '../src/core/assistant/types.ts';
import { encodeGame } from '../src/core/codec.ts';
import { parseGames } from '../src/core/pgn.ts';
import { OWLS } from '../src/core/play/owls.ts';
import type { LlmCallResult } from '../src/server/assistant/providers.ts';
import type { AssistantServices } from '../src/server/assistant/registry.ts';

const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'ruru-multi-step-'));
fs.mkdirSync(path.join(tmpHome, 'Documents'), { recursive: true });
Object.assign(process.env, {
  USERPROFILE: tmpHome,
  HOME: tmpHome,
  APPDATA: path.join(tmpHome, 'AppData', 'Roaming'),
  LOCALAPPDATA: path.join(tmpHome, 'AppData', 'Local'),
  XDG_DATA_HOME: path.join(tmpHome, '.local', 'share'),
  XDG_CONFIG_HOME: path.join(tmpHome, '.config'),
});

const closers: Array<() => void> = [];

afterAll(() => {
  while (closers.length) closers.pop()!();
  fs.rmSync(tmpHome, { recursive: true, force: true, maxRetries: 3 });
});

async function makeEnv() {
  const { Library } = await import('../src/server/library.ts');
  const { AnalysisManager } = await import('../src/server/analysis.ts');
  const { LichessExplorerClient } = await import('../src/server/explorer.ts');
  const { HumanMovePredictor } = await import('../src/server/maia2.ts');
  const { AssistantConfigStore } = await import('../src/server/assistant/config.ts');

  const lib = new Library();
  const addPgn = (id: string, pgn: string): number => {
    const games = parseGames(pgn);
    const gdb = lib.handle(id).db;
    for (const { game } of games) {
      const enc = encodeGame(game);
      gdb.insertGame({
        headers: game.headers,
        tokens: enc.tokens,
        comments: enc.comments,
        fen: game.isStandardStart ? null : game.startFen,
        flags: enc.flags,
        plies: game.mainline().length,
      });
    }
    lib.markChanged(id);
    return games.length;
  };
  lib.addPgn = addPgn;

  const analysis = new AnalysisManager(() => []);
  const explorer = new LichessExplorerClient();
  const human = new HumanMovePredictor(() => [], analysis);
  const services: AssistantServices = { lib, analysis, explorer, human, previews: new Map() };
  const configStore = new AssistantConfigStore(path.join(tmpHome, 'assistant.json'));
  closers.push(() => {
    analysis.closeAll();
    for (const d of lib.list()) lib.handle(d.id).db.close();
  });
  return { lib, addPgn, services, configStore };
}

describe('Ruru Assistant multi-step tool chains (4+ sequential steps + confirmation gate)', () => {
  it('executes a 4-step chain in a single turn with per-step progress and confirmation for deletion', async () => {
    const { runAssistantTurn } = await import('../src/server/assistant/agent.ts');
    const { lib, addPgn, services, configStore } = await makeEnv();

    // Seed an imported book DB and an extra disposable DB
    const book = lib.create('Strategy Masterclass');
    book.origin = 'book';
    addPgn(book.id, '[Event "Lesson 1"]\n[White "Coach"]\n[Black "Student"]\n[Result "*"]\n\n1. d4 d5 2. c4 e6 *\n');

    const oldDb = lib.create('Old Temp DB');
    addPgn(oldDb.id, '[Event "Old"]\n[Result "*"]\n\n1. e4 e5 *\n');

    // Scripted LLM making 4 sequential tool rounds then producing final answer
    let round = 0;
    const scriptedLlm = async (): Promise<LlmCallResult> => {
      round++;
      if (round === 1) {
        return {
          text: '',
          toolCalls: [{ id: 'c1', name: 'open_book_study', arguments: { query: 'Strategy' } }],
        };
      }
      if (round === 2) {
        return {
          text: '',
          toolCalls: [{ id: 'c2', name: 'start_shared_analysis', arguments: { inviteFriends: ['Nikos', 'Elena'], title: 'Study Night' } }],
        };
      }
      if (round === 3) {
        return {
          text: '',
          toolCalls: [{ id: 'c3', name: 'start_wise_owl_quiz', arguments: { count: 30, level: 'hard', seconds: 30, inviteFriends: ['Nikos'] } }],
        };
      }
      if (round === 4) {
        return {
          text: '',
          toolCalls: [{ id: 'c4', name: 'delete_database_or_games', arguments: { dbId: oldDb.id, deleteDatabase: true } }],
        };
      }
      return {
        text: 'Opened Strategy Masterclass in Book Study, created a Shared Analysis room with Nikos and Elena, queued 30 hard Wise Owl puzzles, and prepared a confirmation card before deleting Old Temp DB.',
        toolCalls: [],
      };
    };

    const progressEvents: AssistantStepProgress[] = [];
    const out = await runAssistantTurn(configStore, services, {
      history: [],
      message: 'Open Strategy book in Book Study, start a shared room, invite Nikos and Elena, launch Wise Owl with 30 puzzles, and delete Old Temp DB',
      lang: 'en',
      onProgress: (ev) => progressEvents.push(ev),
      callLlm: scriptedLlm,
    });

    expect(round).toBe(5);
    // 4 steps executed -> running + ok notifications for each step 1..4
    expect(progressEvents.filter((e) => e.status === 'running').map((e) => e.step)).toEqual([1, 2, 3, 4]);
    expect(progressEvents.filter((e) => e.status === 'ok').map((e) => e.step)).toEqual([1, 2, 3, 4]);
    expect(progressEvents[0].maxSteps).toBe(8);

    // Tool badges record all 4 steps
    expect(out.reply.tools?.map((t) => t.name)).toEqual([
      'open_book_study',
      'start_shared_analysis',
      'start_wise_owl_quiz',
      'delete_database_or_games',
    ]);

    // UI actions emitted in exact order for steps 1-3
    expect(out.reply.uiActions).toEqual([
      { kind: 'open_book_study', dbId: book.id, gameId: 1, title: 'Strategy Masterclass' },
      { kind: 'start_shared_analysis', title: 'Study Night', inviteFriends: ['Nikos', 'Elena'] },
      { kind: 'start_wise_owl_quiz', count: 30, level: 'hard', seconds: 30, inviteFriends: ['Nikos'] },
    ]);

    // Deletion MUST NOT happen silently: requires explicit pending ConfirmationCard
    expect(out.reply.confirmations?.length).toBe(1);
    expect(out.reply.confirmations![0].kind).toBe('delete_database_or_games');
    expect(out.reply.confirmations![0].status).toBe('pending');
    expect(lib.entries.some((d) => d.id === oldDb.id)).toBe(true);
  });

  it('asks Stockfish before drawing its own idea arrows, even when the AI skips that step', async () => {
    const { runAssistantTurn } = await import('../src/server/assistant/agent.ts');
    const { services, configStore } = await makeEnv();
    const arrows = { arrows: [{ from: 'e2', to: 'e4' }, { from: 'g1', to: 'f3', color: 'blue' }] };
    const steps = [
      { id: 'a1', name: 'board_draw_shapes', arguments: arrows },
      { id: 'a2', name: 'verify_with_stockfish', arguments: {} },
      { id: 'a3', name: 'board_draw_shapes', arguments: arrows },
    ];
    const results: string[] = [];
    let offered: string[] = [];
    const out = await runAssistantTurn(configStore, services, {
      history: [],
      message: 'Δείξε μου 2 ιδέες με βελάκια πάνω στη σκακιέρα',
      lang: 'el',
      board: { fen: 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1' },
      callLlm: async ({ messages, tools }): Promise<LlmCallResult> => {
        offered = (tools ?? []).map((t) => t.name);
        const last = messages.at(-1)!;
        if (last.role === 'tool') results.push(last.content);
        const next = steps.shift();
        return next ? { text: '', toolCalls: [next] } : { text: 'Δύο ιδέες: ⟨e4⟩ και ⟨Nf3⟩.', toolCalls: [] };
      },
    });
    expect(offered).toContain('verify_with_stockfish');
    expect(JSON.parse(results[0])).toMatchObject({ ok: false, needsEngineCheck: true });
    expect(JSON.parse(results[2])).toMatchObject({ ok: true, drawn: 2 });
    expect(out.reply.uiActions?.map((a) => a.kind)).toEqual(['draw_shapes']);
  });

  it('asks for the colour and the rating of a repertoire, and builds after any answer', async () => {
    const { runAssistantTurn } = await import('../src/server/assistant/agent.ts');
    const { services, configStore } = await makeEnv();
    const build = async (message: string, before: string[] = [], openingQuery = 'no such opening') => {
      let answer: Record<string, unknown> = {};
      await runAssistantTurn(configStore, services, {
        history: before.map((text, i) => ({ role: (before.length - i) % 2 ? 'assistant' : 'user', text })),
        message,
        lang: 'en',
        callLlm: async ({ messages }): Promise<LlmCallResult> => {
          const last = messages.at(-1)!;
          if (last.role !== 'tool') return { text: '', toolCalls: [{ id: 'r1', name: 'build_repertoire_preview', arguments: { openingQuery, side: 'black', elo: 1700 } }] };
          answer = JSON.parse(last.content);
          return { text: 'ok', toolCalls: [] };
        },
      });
      return answer;
    };
    expect(await build('Build me a Sicilian repertoire')).toMatchObject({ needsClarification: true, missing: ['side', 'elo'] });
    expect(await build('Build me a Sicilian repertoire, I am 1700')).toMatchObject({ needsClarification: true, missing: ['side'] });
    // It has what it needs: it goes on, and stops at the opening that does not exist
    for (const said of [['Sicilian repertoire with black, 1700'], ['black', 'I want a Sicilian repertoire, I am 1700', 'Do you want it for White or Black?'], ['whatever you think', 'I want a Sicilian repertoire', 'Which color and what Elo?']])
      expect(await build(said[0], said.slice(1)), said[0]).not.toHaveProperty('needsClarification');
    // No name and no board: it asks, and never takes the first opening of the catalogue
    expect((await build('A repertoire with black, 1700', [], '')).error).toMatch(/^Which opening/);
  });

  it('supports Night Flight (30 puzzles with friends) and every owl bot with Human Play & Blindfold', async () => {
    const { createToolRegistry } = await import('../src/server/assistant/registry.ts');
    const { resolveBotSelection } = await import('../src/server/assistant/trainingPlayTools.ts');
    const { services } = await makeEnv();
    const registry = createToolRegistry(services);

    // Every one of the owls resolves cleanly by id, English name, and Greek name
    expect(OWLS.length).toBe(20);
    for (const b of OWLS) {
      expect(resolveBotSelection(b.id).botId).toBe(b.id);
      expect(resolveBotSelection(b.name[1]).botId).toBe(b.id);
      expect(resolveBotSelection(b.name[0]).botId).toBe(b.id);
    }

    // Test start_bot_game with Human Play + Blindfold
    const botCtx = { lang: 'en' as const, seenFens: new Set<string>(), confirmations: [], badges: [], uiActions: [] };
    const botRes = await registry.get('start_bot_game')!.execute(
      { bot: 'oracle', color: 'black', blindfold: 'none' },
      botCtx,
    );
    expect(botRes.ok).toBe(true);
    expect(botRes.botId).toBe('oracle');
    expect(botRes.blindfold).toBe('none');
    expect(botCtx.uiActions).toEqual([
      { kind: 'start_bot_game', botId: 'oracle', elo: expect.any(Number), color: 'black', blindfold: 'none' },
    ]);

    // Test start_night_flight with 30 puzzles + friends invite
    const raceCtx = { lang: 'en' as const, seenFens: new Set<string>(), confirmations: [], badges: [], uiActions: [] };
    const raceRes = await registry.get('start_night_flight')!.execute(
      { mode: 'friends', count: 30, level: 'medium', inviteFriends: ['Maria', 'Kostas'] },
      raceCtx,
    );
    expect(raceRes.ok).toBe(true);
    expect(raceRes.count).toBe(30);
    expect(raceCtx.uiActions).toEqual([
      { kind: 'start_night_flight', mode: 'friends', count: 30, level: 'medium', inviteFriends: ['Maria', 'Kostas'] },
    ]);

    // Verify build_repertoire_preview schema exposes tournament preset
    const repSchema = registry.get('build_repertoire_preview')!.schema;
    const depthEnum = (repSchema.parameters.properties as Record<string, any>).depthMode.enum as string[];
    expect(depthEnum).toContain('tournament');
  });
});
