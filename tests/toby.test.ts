import { afterEach, describe, expect, it, vi } from 'vitest';
import { START_FEN, to64 } from '../src/core/chess.ts';
import { memoryCards, memorySquare } from '../src/core/assistant/memory.ts';
import { clientPointToSquare } from '../src/web/components/boardCoords.ts';
import { planVariation } from '../src/web/assistant/planVariation.ts';
import { annotatePlan, planExercises } from '../src/server/assistant/planAnnotations.ts';
import { parseGames, writeGame } from '../src/core/pgn.ts';
import { Game } from '../src/core/game.ts';
import { pathOf } from '../src/core/share.ts';
import { analyzeToby, planReplies, verifyToby } from '../src/server/assistant/tobyAnalysis.ts';
import type { Report } from '../src/server/assistant/verifiedGame.ts';
import type { TobyAnalysis } from '../src/core/toby.ts';
import { findingProbabilities, rankedFindings } from '../src/core/assistant/tobyFindings.ts';
import type { TrainingEntry } from '../src/core/assistant/types.ts';
import { registerToby, tobyMoves, tobyPlatform, tobyRelease } from '../src/server/toby.ts';
import { tobyDefaults } from '../src/core/toby.ts';
import type { Router } from '../src/server/http.ts';
import type { Library } from '../src/server/library.ts';
import type { AnalysisManager } from '../src/server/analysis.ts';

afterEach(() => vi.unstubAllGlobals());

describe('Personal profile probabilities', () => {
  const pos = new Game().root.position();
  const after = (san: string) => {
    const copy = pos.clone();
    copy.makeMove(copy.parseSan(san));
    return copy.fen();
  };
  const prediction = {
    fen: START_FEN, whiteRating: 1500, blackRating: 2000, source: 'FIDE', timeControl: 'Classical',
    moves: { e2e4: 0.3, d2d4: 0.6 },
  };
  const entry = {
    id: 'one', gameId: 'game', ply: 1, original: 'e4', fen: START_FEN,
    proof: { played: { fen: after('e4') }, alternative: [{ fen: after('d4'), label: '1.d4' }] },
  } as TrainingEntry;
  it('includes a missed chance without an error or collection card once in memory training', () => {
    const chance = { ...entry, error: false, chance: { type: 'mate', hint: '' }, label: '1.e4', side: 'Weiß' };
    const cards = memoryCards({
      count: 1, proven: 1, skipped: 0, players: [], names: [], phases: [], proofGames: [],
      entries: [chance, { ...chance, id: 'second' }], cards: [], openings: [],
    });
    expect(cards).toHaveLength(1);
    expect(cards[0]).toMatchObject({ fen: START_FEN, side: 'white', source: 'profile', attempts: 0 });
  });
  it('maps every memory square to the same field as the pointer for both orientations', () => {
    const rect = { left: 0, top: 0, width: 800, height: 800 };
    for (const flipped of [false, true]) {
      for (let offset = 0; offset < 64; offset++) {
        const x = (offset % 8) * 100 + 50;
        const y = Math.floor(offset / 8) * 100 + 50;
        expect(memorySquare(offset, flipped)).toBe(to64(clientPointToSquare(x, y, rect, flipped).sq));
      }
    }
  });
  it('looks up the played move and the verified alternative on the same board', () => {
    expect(findingProbabilities(entry, prediction)).toEqual({ played: 0.3, alternative: { san: 'd4', probability: 0.6 } });
    expect(findingProbabilities(entry, { ...prediction, fen: after('e4') })).toBeUndefined();
    expect(findingProbabilities({ ...entry, original: 'd4' }, prediction)).toBeUndefined();
  });
  it('ranks a move only once across motifs and omits unreported values', () => {
    const other = { ...entry, id: 'other', gameId: 'second', original: 'd4',
      proof: { ...entry.proof, played: { label: '1.d4', fen: after('d4') }, alternative: [] } };
    const unknown = { ...entry, id: 'unknown', gameId: 'third', original: 'c4',
      proof: { ...entry.proof, played: { label: '1.c4', fen: after('c4') } } };
    const ranked = rankedFindings([entry, { ...entry, id: 'duplicate' }, unknown, other], new Map([[START_FEN, prediction]]));
    expect(ranked.map(r => [r.entry.id, r.probability])).toEqual([['other', 0.6], ['one', 0.3]]);
  });
});

describe('Toby at critical positions', () => {
  it('attaches a marked reply to the selected side line without changing the original game', () => {
    const game = parseGames('1. e4 e5 (1... c5 2. Nf3) 2. Nf3 *')[0].game;
    const start = game.mainline()[0].children[1];
    const node = start.children[0];
    const movePath = pathOf(node);
    const data = {
      initial: start.fen,
      profile: { whiteRating: 2000, blackRating: 1500, source: 'FIDE', timeControl: 'Classical' },
      branches: [{ san: node.san, fen: node.fen, moves: [
        { uci: 'd7d6', san: 'd6', probability: 0.4, score: { type: 'cp' as const, depth: 19, value: 32, pv: ['d6', 'd4'] } },
      ] }],
    };
    const selected = [{ branch: 0, uci: 'd7d6' }];
    const copy = annotatePlan(game, 3, data, selected, 'de', movePath);
    expect(copy.mainline().map(n => n.san)).toEqual(['e4', 'e5', 'Nf3']);
    const reply = copy.mainline()[0].children[1].children[0].children[0];
    expect(reply.san).toBe('d6');
    expect(node.children).toEqual([]);
    expect(planExercises(game, 3, data, selected, movePath)[0].fen).toBe(reply.fen);
    expect(() => planExercises(game, 3, data, selected, movePath.slice(0, -1))).toThrow();
  });

  it('starts training after the marked reply, with the player of the plan to move', () => {
    const game = parseGames('1. e4 e5 2. Nf3 *')[0].game;
    const [white, black] = game.mainline();
    const profile = { whiteRating: 1800, blackRating: 1500, source: 'FIDE', timeControl: 'Classical' };
    const score = { type: 'cp' as const, depth: 19, value: 32 };
    const data = { initial: game.root.fen, profile, branches: [{ san: 'e4', fen: white.fen, moves: [
      { uci: 'e7e5', san: 'e5', probability: 0.6, score: { ...score, pv: ['e5', 'Nf3', 'Nc6'] } },
      { uci: 'c7c5', san: 'c5', probability: 0.3, score: { ...score, pv: ['c5', 'Nf3'] } },
    ] }] };
    const selection = [{ branch: 0, uci: 'e7e5' }];
    const cards = planExercises(game, 1, data, selection);
    expect(cards).toHaveLength(1);
    expect(cards[0]).toMatchObject({ fen: black.fen, side: 'Weiß', label: '1.e4 · 1…e5',
      plan: { rating: 1500, probability: 0.6, reference: ['Nf3', 'Nc6'] } });
    const other = { initial: white.fen, profile, branches: [{ san: 'e5', fen: black.fen, moves: [
      { uci: 'g1f3', san: 'Nf3', probability: 0.7, score: { ...score, pv: ['Nf3', 'Nc6'] } },
    ] }] };
    expect(planExercises(game, 2, other, [{ branch: 0, uci: 'g1f3' }])[0]).toMatchObject({
      fen: game.mainlineEnd().fen, side: 'Schwarz', plan: { rating: 1800, reference: ['Nc6'] },
    });
    expect(() => planExercises(game, 2, data, selection)).toThrow();
    expect(() => planExercises(game, 1, data, [{ branch: 0, uci: 'd7d5' }])).toThrow();
    data.branches[0].moves[0].score.pv = ['e5'];
    expect(() => planExercises(game, 1, data, selection)).toThrow();
  });
  it('saves only marked replies, preserving annotations and merging shared paths in ranking order', () => {
    const game = parseGames('1. e4 e5 {Existing comment} (1... c5 2. Nf3) 2. Nf3 *')[0].game;
    const first = game.mainline()[0];
    const score = { type: 'cp' as const, depth: 19, value: 32 };
    const data = {
      initial: game.root.fen,
      profile: { whiteRating: 2000, blackRating: 1500, source: 'FIDE', timeControl: 'Classical' },
      branches: [{ san: 'e4', fen: first.fen, moves: [
        { uci: 'e7e5', san: 'e5', probability: 0.6, score: { ...score, pv: ['e5', 'Nf3', 'Nc6'] } },
        { uci: 'c7c5', san: 'c5', probability: 0.25, score: { ...score, pv: ['c5', 'Nf3', 'd6'] } },
        { uci: 'e7e6', san: 'e6', probability: 0.1, score: { ...score, pv: ['e6', 'd4'] } },
      ] }],
    };
    const items = [{ branch: 0, uci: 'c7c5' }, { branch: 0, uci: 'e7e5' }];
    const copy = annotatePlan(game, 1, data, items, 'de');
    const pgn = writeGame(copy);
    expect(pgn).toBe(writeGame(annotatePlan(game, 1, data, [...items].reverse(), 'de')));
    const opened = parseGames(pgn)[0].game;
    expect(opened.mainline()[1].comment).toContain('Existing comment Toby 1500 Elo');
    expect(opened.mainline()[1].comment).toContain('60,00 % · Stockfish +0,32');
    expect(opened.mainline()[0].children).toHaveLength(2);
    expect(opened.mainline()[0].children[1].children[0].children[0].san).toBe('d6');
    expect(game.mainline()[1].comment).toBe('Existing comment');
    expect(() => annotatePlan(game, 1, data, [items[0], items[0]], 'de')).toThrow();
    expect(() => annotatePlan(game, 1, data, [{ branch: 1, uci: 'e7e5' }], 'de')).toThrow();
  });
  it('replays the selected reply on its own branch and leaves the original line intact', () => {
    const game = new Game();
    const first = game.addMove(game.root, game.root.position().parseSan('e4'));
    const main = game.addMove(first, first.position().parseSan('e5'));
    const line = { san: 'e4', evaluation: '0.00', steps: [first, main].map(n => ({
      fen: n.fen, move: n.move, label: n.san,
    })) };
    const branch = { san: 'e4', fen: first.fen, moves: [{
      san: 'c5', uci: 'c7c5', probability: 0.4,
      score: { type: 'cp' as const, value: 10, depth: 12, pv: ['c5', 'Nf3'] },
    }] };
    const variation = planVariation(line, branch, 'c7c5');
    const pos = first.position();
    pos.makeMove(pos.parseSan('c5'));
    expect(variation?.steps[1].fen).toBe(pos.fen());
    pos.makeMove(pos.parseSan('Nf3'));
    expect(variation?.steps[2].fen).toBe(pos.fen());
    expect(line.steps[1].fen).toBe(main.fen);
    expect(planVariation(line, { ...branch, fen: START_FEN }, 'c7c5')).toBeUndefined();
    expect(planVariation(line, branch, 'e7e5')).toBeUndefined();
    branch.moves[0].score.pv[1] = 'Qh8';
    expect(planVariation(line, branch, 'c7c5')).toBeUndefined();
  });
  const game = new Game();
  game.addMove(game.root, game.root.position().parseSan('e4'));
  const report = { points: [{ ply: 1 }] } as Report;
  const profile = { whiteRating: 2000, blackRating: 1800, source: 'FIDE', timeControl: 'Classical' };
  it('keeps the two plan positions separate and skips prediction after mate', async () => {
    const game = new Game();
    let node = game.root;
    for (const san of ['f3', 'e5', 'g4']) node = game.addMove(node, node.position().parseSan(san));
    const evaluate = vi.fn().mockRejectedValue(new Error('Engine unavailable'));
    const analysis = { evaluate } as unknown as AnalysisManager;
    const signal = new AbortController().signal;
    const result = await planReplies(game, node, ['Qh4#', 'd5'], analysis, profile, signal);
    expect(result.initial).toEqual(node.fen);
    expect(result.branches[0]).toMatchObject({ san: 'Qh4#', terminal: true, moves: [] });
    expect(result.branches[1]).toMatchObject({ san: 'd5', moves: [] });
    expect(evaluate).toHaveBeenCalledTimes(1);
    expect(evaluate.mock.calls[0][1]).toBe(result.branches[1].fen);
    expect(result.branches[0].fen).not.toEqual(result.branches[1].fen);
    expect(node.children).toHaveLength(0);
    await expect(planReplies(game, node, ['d5', 'd5'], analysis, profile, signal)).rejects.toThrow();
    await expect(planReplies(game, node, ['d5', 'e4'], analysis, profile, AbortSignal.abort())).rejects.toThrow();
  });
  const details: TobyAnalysis = { profile, unavailable: [], moments: [{ ply: 1, fen: START_FEN, moves: [
    { uci: 'd2d4', san: 'd4', probability: 0.6, score: { type: 'cp', value: 30, depth: 14, pv: ['d4', 'd5'] } },
    { uci: 'e2e4', san: 'e4', probability: 0.3, score: { type: 'cp', value: 25, depth: 14, pv: ['e4', 'e5'] } },
  ] }] };
  it('checks the position before the game move and the corresponding Stockfish line', () => {
    verifyToby(game, report, details);
    const wrong = structuredClone(details);
    wrong.moments[0].moves[0].score.pv = ['e4', 'e5'];
    expect(() => verifyToby(game, report, wrong)).toThrow();
    wrong.moments[0].moves[0].score.pv = ['d4', 'd5'];
    wrong.moments[0].fen = game.mainlineEnd().fen;
    expect(() => verifyToby(game, report, wrong)).toThrow();
  });
  it('does not repeat a completed position after resume and preserves a report when Toby fails', async () => {
    const evaluate = vi.fn(async () => { throw Error('Engine unavailable'); });
    const analysis = { evaluate } as unknown as AnalysisManager;
    const signal = new AbortController().signal;
    expect(await analyzeToby(game, report, analysis, profile, () => {}, signal, details)).toEqual(details);
    expect(evaluate).not.toHaveBeenCalled();
    expect((await analyzeToby(game, report, analysis, profile, () => {}, signal)).unavailable).toEqual([1]);
    expect(evaluate).toHaveBeenCalledTimes(1);
  });
});

describe('Toby predictions', () => {
  const block = [
    'info string toby begin stage 3 final 1 moves 2 model network',
    'info string toby move e2e4 san e4 prob 0.42874 maia 0.48 wdl 200 300 500 es 0.35',
    'info string toby move d2d4 san d4 prob 0.32610 maia 0.32 wdl - - - es -',
    'info string toby end stage 3 final 1',
  ];
  it('uses the final probabilities by move without normalizing the displayed candidates', () => {
    const provisional = block.map(line => line.replace('final 1', 'final 0').replace('0.42874', '0.95'));
    expect(tobyMoves(START_FEN, [...provisional, ...block])).toEqual({ e2e4: 0.42874, d2d4: 0.3261 });
    expect(() => tobyMoves(START_FEN, provisional)).toThrow();
  });
  it('rejects partial, illegal and mislabeled lines', () => {
    expect(() => tobyMoves(START_FEN, block.slice(0, -1))).toThrow();
    expect(() => tobyMoves(START_FEN, block.filter(l => !l.includes('e2e4')))).toThrow();
    expect(() => tobyMoves(START_FEN, block.map(l => l.replace('e2e4 san e4', 'e2e4 san e3')))).toThrow();
    expect(() => tobyMoves(START_FEN, block.map(l => l.replace('e2e4 san e4', 'e7e5 san e5')))).toThrow();
  });
});

describe('Platform downloads', () => {
  it('selects the package by operating system and CPU, never by browser identity', () => {
    expect(tobyPlatform('win32', 'x64')).toBe('windows');
    expect(tobyPlatform('linux', 'x64')).toBe('linux');
    expect(tobyPlatform('darwin', 'arm64')).toBe('macos');
    expect(tobyPlatform('darwin', 'x64')).toBeUndefined();
    expect(tobyPlatform('linux', 'arm64')).toBeUndefined();
  });
  const sha256 = 'a'.repeat(64);
  it('resolves both archives against the current manifest, including a future version', async () => {
    const manifest = {
      version: '2.4', date: '2027-01-10',
      linux: { light: { fichier: 'Toby-linux-light-2.4-2027-01-10.zip', sha256 } },
      windows: { light: { fichier: 'Toby-light-2.4-2027-01-10.zip', sha256 } },
    };
    vi.stubGlobal('fetch', async () => Response.json(manifest));
    expect((await tobyRelease('linux')).url).toBe('https://toby.tribychess.org/' + manifest.linux.light.fichier);
    expect((await tobyRelease('windows')).url).toBe('https://toby.tribychess.org/' + manifest.windows.light.fichier);
    manifest.windows.light.fichier = '../unrelated.zip';
    await expect(tobyRelease('windows')).rejects.toThrow();
  });
  it('selects the portable Mac archive from the current macOS release and checks the origin', async () => {
    const name = 'Toby-2.4-macOS-Accurate-arm64.zip';
    const asset = { name, browser_download_url: 'https://github.com/roleise/Toby/releases/download/v2.4-macos.1/' + name, digest: 'sha256:' + sha256 };
    vi.stubGlobal('fetch', async () => Response.json({ tag_name: 'v2.4-macos.1', assets: [asset] }));
    expect(await tobyRelease('macos')).toMatchObject({ version: '2.4-macos.1', url: asset.browser_download_url, sha256 });
    asset.browser_download_url = 'https://example.com/' + name;
    await expect(tobyRelease('macos')).rejects.toThrow();
  });
});

describe('Opponent strength', () => {
  it('overrides only the side replying without modifying the saved profile', async () => {
    const options = { ...tobyDefaults, 'White Rating': 1700, 'Black Rating': 1900 };
    const lib = { settings: { engines: [{ id: 'toby', options }] } } as unknown as Library;
    const pos = (await import('../src/core/chess.ts')).Position.fromFen(START_FEN);
    pos.makeMove(pos.parseSan('e4'));
    const evaluate = vi.fn(async (_id, _fen, _limits, _options, _play, _count, _history, onLine) => {
      onLine('info string toby begin stage 3 final 1 moves 1 model network');
      onLine('info string toby move e7e5 san e5 prob 0.61');
      onLine('info string toby end stage 3 final 1');
    });
    const routes = new Map<string, (req: { body: unknown }) => Promise<unknown>>();
    const router = { get: () => {}, post: (path: string, handler: (req: { body: unknown }) => Promise<unknown>) => routes.set(path, handler) } as unknown as Router;
    registerToby(router, lib, { evaluate } as unknown as AnalysisManager);
    const predict = routes.get('/api/toby/position')!;
    const result = await predict({ body: { fen: pos.fen(), replyRating: 1500 } });
    expect(result).toMatchObject({ whiteRating: 1700, blackRating: 1500, moves: { e7e5: 0.61 } });
    expect(options['Black Rating']).toBe(1900);
    await expect(predict({ body: { fen: pos.fen(), replyRating: -1 } })).rejects.toThrow();
    expect(evaluate).toHaveBeenCalledTimes(1);
  });
});

describe('Opening evaluations', () => {
  it('uses the last complete Stockfish depth for Black and rejects illegal moves', async () => {
    const lib = { settings: { engines: [{ id: 'toby', name: 'Toby' }, { id: 'sf', name: 'Stockfish 19' }],
      defaultEngine: 'toby' } } as unknown as Library;
    const evaluate = vi.fn(async (_id, _fen, _limits, _options, _play, _count, _history, onLine) => {
      onLine('info depth 9 multipv 1 score cp 35 pv c7c5');
      onLine('info depth 9 multipv 2 score cp -15 pv e7e5');
      onLine('info depth 10 multipv 1 score cp 40 pv c7c5');
      onLine('info depth 10 multipv 2 score cp -5 upperbound pv e7e5');
    });
    const routes = new Map<string, (req: { body: unknown }) => Promise<unknown>>();
    const router = { get: () => {}, post: (path: string, handler: (req: { body: unknown }) => Promise<unknown>) => routes.set(path, handler) } as unknown as Router;
    registerToby(router, lib, { evaluate } as unknown as AnalysisManager);
    const request = routes.get('/api/opening/stockfish')!;
    const fen = 'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1';
    const moves = ['e7e5', 'c7c5'];
    expect(await request({ body: { fen, moves } })).toEqual({ fen, scores: {
      c7c5: { type: 'cp', value: -35, depth: 9 },
      e7e5: { type: 'cp', value: 15, depth: 9 },
    } });
    expect(evaluate.mock.calls[0][0]).toBe('sf');
    expect(evaluate.mock.calls[0][2]).toMatchObject({ searchmoves: moves });
    for (const invalid of ['0000', 'd2d4', 'c7c5']) {
      await expect(request({ body: { fen, moves: [...moves, invalid] } })).rejects.toThrow();
    }
    expect(evaluate).toHaveBeenCalledTimes(1);
  });
});
