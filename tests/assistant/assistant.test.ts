import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Position, START_FEN } from '../../src/core/chess.ts';
import { moveToToken } from '../../src/core/codec.ts';
import { parseGames, writeGame } from '../../src/core/pgn.ts';
import {
  applyVerifiedAiAnnotations,
  buildAnnotationPromptNodes,
  detectMessageLanguage,
  extractClickableMoves,
  movesInText,
  inferRepertoireSideFromPrompt,
  numberOutsideTag,
  squaresAreNoMoves,
  parseAiAnnotationJson,
  sanitizeAssistantProse,
  validateProviderUrl,
  verifySanMentions,
} from '../../src/core/assistant/index.ts';
import {
  classifyEndgameCategory,
  extractEndgameCandidate,
  resolveUserNames,
  summarizePersonalizedEndgames,
  type EndgameGameRecord,
  type EvaluatedEndgameCandidate,
} from '../../src/core/repertoire/endgames.ts';
import { AssistantConfigStore } from '../../src/server/assistant/config.ts';
import { annotateRepertoireWithAi, runAssistantTurn } from '../../src/server/assistant/agent.ts';
import { listGeminiModels } from '../../src/server/assistant/providers.ts';
import { createToolRegistry, type AssistantServices, type ToolRunContext } from '../../src/server/assistant/registry.ts';
import { PreviewSaveGuard } from '../../src/server/assistant/routes.ts';
import { HttpError } from '../../src/server/library.ts';

function encodeSanMoves(startFen: string, sans: string[]): Uint16Array {
  const pos = Position.fromFen(startFen);
  const out: number[] = [];
  for (const s of sans) {
    const m = pos.parseSan(s);
    if (!m) throw new Error(`Illegal test SAN ${s} in ${pos.fen()}`);
    out.push(moveToToken(m));
    pos.makeMove(m);
  }
  return Uint16Array.from(out);
}

const tempDirs: string[] = [];
function makeTempDir(): string {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'ruru-assistant-test-'));
  tempDirs.push(d);
  return d;
}

afterEach(() => {
  vi.restoreAllMocks();
  while (tempDirs.length) {
    const d = tempDirs.pop()!;
    try {
      fs.rmSync(d, { recursive: true, force: true });
    } catch {
      // ignore cleanup error
    }
  }
});

describe('Assistant URL security validation', () => {
  it('allows only loopback URLs for Ollama and LM Studio', () => {
    expect(validateProviderUrl('ollama', 'http://127.0.0.1:11434').ok).toBe(true);
    expect(validateProviderUrl('ollama', 'http://localhost:11434').ok).toBe(true);
    expect(validateProviderUrl('lmstudio', 'http://127.0.0.1:1234/v1').ok).toBe(true);

    expect(validateProviderUrl('ollama', 'http://192.168.1.25:11434').ok).toBe(false);
    expect(validateProviderUrl('ollama', 'https://remote.example.com').ok).toBe(false);
    expect(validateProviderUrl('ollama', 'http://user:pass@127.0.0.1:11434').ok).toBe(false);
    expect(validateProviderUrl('lmstudio', 'http://10.0.0.2:1234').ok).toBe(false);
  });

  it('requires https or loopback for custom endpoints and enforces official URLs for cloud providers', () => {
    expect(validateProviderUrl('custom', 'https://api.example.com/v1').ok).toBe(true);
    expect(validateProviderUrl('custom', 'http://127.0.0.1:8080/v1').ok).toBe(true);
    expect(validateProviderUrl('custom', 'http://api.example.com/v1').ok).toBe(false);
    expect(validateProviderUrl('custom', 'https://user:secret@api.example.com/v1').ok).toBe(false);

    const gem = validateProviderUrl('gemini', 'http://evil.example.com');
    expect(gem.ok).toBe(true);
    if (gem.ok) expect(gem.url).toBe('https://generativelanguage.googleapis.com');
  });
});

describe('AssistantConfigStore secret isolation & free-form model IDs', () => {
  it('stores API keys only on disk and never exposes raw keys in getPublic()', () => {
    const dir = makeTempDir();
    const store = new AssistantConfigStore(dir);
    expect(store.getPublic().hasKey).toBe(false);
    expect(store.isReady()).toBe(false);

    const saved = store.update({
      enabled: true,
      provider: 'gemini',
      model: 'gemini-3.0-custom-preview',
      apiKey: 'AIzaSyTestSecretKey9876',
    });
    expect(saved.ok).toBe(true);
    if (!saved.ok) return;

    // Public response contains ONLY hasKey + keyLast4, NEVER the raw secret
    expect(saved.config.hasKey).toBe(true);
    expect(saved.config.keyLast4).toBe('9876');
    expect(saved.config.model).toBe('gemini-3.0-custom-preview');
    expect(JSON.stringify(saved.config)).not.toContain('AIzaSyTestSecretKey9876');
    expect(store.isReady()).toBe(true);

    // Secrets file exists in dir; reloading from a fresh store instance preserves masked state
    const secretsFile = path.join(dir, 'assistant-secrets.json');
    expect(fs.existsSync(secretsFile)).toBe(true);

    const reloaded = new AssistantConfigStore(dir);
    expect(reloaded.getPublic().hasKey).toBe(true);
    expect(reloaded.getPublic().keyLast4).toBe('9876');
    expect(reloaded.getResolved().apiKey).toBe('AIzaSyTestSecretKey9876');

    // Switching to Ollama and back preserves the saved Gemini key
    reloaded.update({ provider: 'ollama', baseUrl: 'http://127.0.0.1:11434', model: 'qwen2.5:14b' });
    expect(reloaded.getPublic().provider).toBe('ollama');
    expect(reloaded.isReady()).toBe(true);

    reloaded.update({ provider: 'gemini' });
    expect(reloaded.getPublic().hasKey).toBe(true);
    expect(reloaded.getPublic().keyLast4).toBe('9876');

    // clearKey removes key cleanly
    reloaded.update({ clearKey: true });
    expect(reloaded.getPublic().hasKey).toBe(false);
    expect(reloaded.getPublic().keyLast4).toBe('');
    expect(reloaded.isReady()).toBe(false);
  });

  it('rejects remote Ollama URLs on update', () => {
    const dir = makeTempDir();
    const store = new AssistantConfigStore(dir);
    const res = store.update({ provider: 'ollama', baseUrl: 'http://192.168.0.5:11434' });
    expect(res.ok).toBe(false);
  });
});

describe('Anti-hallucination verifier & structured JSON repertoire annotator', () => {
  it('sanitizes em-dashes, en-dashes, exclamation marks, and leaked default_api links cleanly', () => {
    const clean = sanitizeAssistantProse('Great idea \u2014 develop Nf3! And keep control \u2013 simple!');
    expect(clean).not.toContain('\u2014');
    expect(clean).not.toContain('\u2013');
    expect(clean).not.toContain('!');

    // Strips leaked markdown/raw default_api:... tool syntax from small LLMs
    const leaked =
      'Try these drills:\n- Rook endgame [Open Drill](default_api:open_endgame_drill{fen:"8/8/8/8/8/8/8/8",goal:"draw"})\n- Pawn endgame default_api:open_endgame_drill{"goal":"win"}';
    const strippedChat = sanitizeAssistantProse(leaked, { preserveNewlines: true });
    expect(strippedChat).not.toContain('default_api:');
    expect(strippedChat).not.toContain('Open Drill');
    // Preserves paragraph / bullet newlines in chat mode
    expect(strippedChat.split('\n').length).toBe(3);

    // Collapses newlines to single line when preserveNewlines is false (PGN comments)
    const singleLine = sanitizeAssistantProse('Line one.\n\n\n- Bullet two.\n- Bullet three.');
    expect(singleLine).not.toContain('\n');
    expect(singleLine).toBe('Line one. - Bullet two. - Bullet three.');

    // Collapses 3+ blank lines to max 2 in preserveNewlines mode
    const multiPara = sanitizeAssistantProse('  First paragraph.  \n\n\n\n  Second   paragraph.  ', { preserveNewlines: true });
    expect(multiPara).toBe('First paragraph.\n\nSecond paragraph.');

    // The dots of a move of Black are not the dots of a sentence
    expect(sanitizeAssistantProse('Black played 13... Nh5! Then ...Qxb7 wins!!')).toBe('Black played 13... Nh5. Then ...Qxb7 wins.');
  });

  it('leaves only the move in the tag that a click plays', () => {
    const black = 'rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1';
    expect(numberOutsideTag('It runs into ⟨... e5⟩ or ⟨1... c5⟩.', black)).toBe('It runs into ...⟨e5⟩ or 1... ⟨c5⟩.');
    // another turn, or a whole line, is not one click
    expect(numberOutsideTag('⟨1. d4⟩, ⟨7... e5⟩ and ⟨1... e5 2. Nf3⟩', black)).toBe('⟨1. d4⟩, ⟨7... e5⟩ and ⟨1... e5 2. Nf3⟩');
    expect(numberOutsideTag('⟨1. d4⟩')).toBe('⟨1. d4⟩');
  });

  it('takes the square of a piece for a square, not for a move', () => {
    expect(squaresAreNoMoves('The bishop on ⟨f4⟩ and the pawn ⟨a4⟩ hang; the knight goes to ⟨d5⟩.')).toBe('The bishop on f4 and the pawn a4 hang; the knight goes to d5.');
    expect(squaresAreNoMoves('Ο αξιωματικός στο ⟨f4⟩')).toBe('Ο αξιωματικός στο f4');
    // these are moves
    expect(squaresAreNoMoves('Play ⟨e4⟩ or ⟨Nf3⟩, then ⟨d4⟩.')).toBe('Play ⟨e4⟩ or ⟨Nf3⟩, then ⟨d4⟩.');
  });

  it('verifies legal SAN mentions and flags illegal moves on the live board', () => {
    const okRes = verifySanMentions('White can play ⟨e4⟩ or ⟨Nf3⟩ right away.', [START_FEN]);
    expect(okRes.ok).toBe(true);
    expect(okRes.violations).toEqual([]);

    const badRes = verifySanMentions('Play ⟨Qh5⟩ immediately to attack f7.', [START_FEN]);
    expect(badRes.ok).toBe(false);
    expect(badRes.violations[0]?.token).toBe('Qh5');

    const clicks = extractClickableMoves('Try ⟨e4⟩, ⟨d4⟩, or ⟨Qh5⟩.', START_FEN);
    expect(clicks.map((c) => c.san)).toEqual(['e4', 'd4']);
  });

  it('lets the chat speak about the open game, the lines of the tools and opening theory', () => {
    const fen = 'r1bq1rk1/2p1bppp/p1np1n2/1p2p3/4P3/1BP2N2/PP1P1PPP/RNBQR1K1 w - - 0 9';
    const known = new Set(movesInText('1. e4 e5 2. Nf3 Nc6 3. Bb5 a6 4. Ba4 Nf6 5. O-O Be7 6. Re1 b5 7. Bb3 d6 8. c3 O-O *'));
    expect(known.has('O-O') && known.has('Bb3') && !known.has('Bxc6')).toBe(true);
    const check = (text: string) => verifySanMentions(text, [fen], undefined, known).violations.map((v) => v.token);
    expect(check('Με το 3. Bb5 πίεσες τον ίππο, και το ⟨Ba4⟩ κράτησε την πίεση. Τώρα παίξε ⟨9. h3⟩.')).toEqual([]);
    expect(check('Η Najdorf είναι 1. e4 c5 2. Nf3 d6 3. d4 cxd4 4. Nxd4 Nf6 5. Nc3 a6, με ιδέα 6... b5.')).toEqual([]);
    // A line that was just checked can be named again
    expect(check('9. h3 Na5 10. Bc2 c5 και μετά από 10... c5 τα μαύρα έχουν χώρο.')).toEqual([]);
    // What cannot be played here is still wrong
    expect(check('Παίξε 9. Qh5 αμέσως.')).toEqual(['9. Qh5']);
    expect(check('Παίξε ⟨Qh5⟩.')).toEqual(['Qh5']);
    // Notes that go into a game stay strict
    expect(verifySanMentions('Με το 3. Bb5 πίεσες τον ίππο.', [fen]).ok).toBe(false);
  });

  it('applies verified JSON coach notes onto Game tree without altering moves, variations, or NAGs', () => {
    const rawPgn = [
      '[Event "Ruy Lopez: Cozio Defense"]',
      '[White "vs O-O"]',
      '[Black "Ruy Lopez: Cozio Defense"]',
      '[Result "*"]',
      '',
      '1. e4 e5 2. Nf3 Nc6 3. Bb5 Nge7 4. O-O g6 $1 (4... Ng6 5. c3 a6 6. Ba4 Be7 =) 5. c3 Bg7 6. d4 exd4 7. cxd4 O-O =',
      '*',
    ].join('\n');

    const parsed = parseGames(rawPgn);
    expect(parsed.length).toBe(1);
    const game = parsed[0].game;
    const { nodes } = buildAnnotationPromptNodes(game, 'black', 10);
    expect(nodes.length).toBeGreaterThan(0);

    // Locate the 4... g6 node and leaf 7... O-O node
    const g6Meta = nodes.find((n) => n.san === 'g6');
    const leafMeta = nodes.find((n) => n.isLeaf && n.isMainline);
    expect(g6Meta).toBeTruthy();
    expect(leafMeta).toBeTruthy();

    const jsonText = [
      '```json',
      JSON.stringify({
        chapterIdea: 'Against early castling, Black fianchettoes on g7 and prepares a solid center \u2014 no rush!',
        notes: [
          {
            nodeId: g6Meta!.nodeId,
            comment: 'Prepares to place the dark-squared bishop on the long diagonal.',
          },
          {
            nodeId: leafMeta!.nodeId,
            comment: 'Play ⟨Bd6⟩ now to attack h2 with 75% win rate.',
          },
        ],
      }),
      '```',
    ].join('\n');

    const aiResult = parseAiAnnotationJson(jsonText);
    expect(aiResult).not.toBeNull();

    const stats = applyVerifiedAiAnnotations(game, aiResult!, 'black');
    // Chapter idea + g6 note should be applied; leaf hallucinated note (illegal ⟨Bd6⟩ + 75% raw percent) must be rejected!
    expect(stats.applied).toBeGreaterThanOrEqual(2);
    expect(stats.rejected).toBeGreaterThanOrEqual(1);

    const outPgn = writeGame(game, { maxLine: 0 });
    // Moves, variation, and NAGs must be 100% preserved!
    expect(outPgn).toContain('4. O-O');
    expect(outPgn).toContain('g6 $1');
    expect(outPgn).toContain('(4... Ng6 5. c3 a6 6. Ba4 Be7 $10)');
    expect(outPgn).toContain('7. cxd4 O-O $10');
    // Sanitized chapter idea has no em-dash and no exclamation mark
    expect(outPgn).not.toContain('\u2014');
    expect(outPgn).not.toContain('!');
    // Hallucinated percentage/Bd6 comment must NOT appear
    expect(outPgn).not.toContain('75%');
    expect(outPgn).not.toContain('Bd6');
  });
});

describe('Personalized Endgames analyzer accuracy (excludes already-lost middlegames)', () => {
  it('classifies endgame categories accurately and rejects middlegame positions', () => {
    expect(classifyEndgameCategory(Position.fromFen(START_FEN))).toBeNull();
    expect(classifyEndgameCategory(Position.fromFen('8/5pk1/6p1/8/4P3/5P2/6K1/8 w - - 0 40'))?.category).toBe('pawns');
    expect(classifyEndgameCategory(Position.fromFen('4r1k1/5ppp/8/8/8/8/5PPP/4R1K1 w - - 0 35'))?.category).toBe('rook');
    expect(classifyEndgameCategory(Position.fromFen('6k1/5ppp/8/3b4/8/2N5/5PPP/6K1 w - - 0 35'))?.category).toBe('bn');
    expect(classifyEndgameCategory(Position.fromFen('6k1/5ppp/8/8/8/2R5/5PPP/4b1K1 w - - 0 35'))?.category).toBe('exchange');
    expect(classifyEndgameCategory(Position.fromFen('6k1/5ppp/8/3q4/8/3Q4/5PPP/6K1 w - - 0 35'))?.category).toBe('queen');
  });

  it('extracts genuine endgame entry adjusted to the user turn and excludes -8 middlegame losses', () => {
    const rookEndgameStart = '4r1k1/5ppp/8/8/8/8/5PPP/4R1K1 w - - 0 30';
    // At least 12 plies played in the endgame (passes the >= 8 plies after entry real-struggle rule)
    const tokens = encodeSanMoves(rookEndgameStart, [
      'Kf1', 'Kf8', 'Re2', 'Re7', 'Ke1', 'Ke8', 'Kd2', 'Kd7', 'Kd3', 'Kd6', 'Re3', 'Re6',
    ]);
    const rec: EndgameGameRecord = {
      id: 1,
      white: 'MyUser',
      black: 'Opponent1',
      resultCode: 3, // Black won (user lost as White)
      result: '0-1',
      date: 20260401,
      event: 'Lichess Blitz',
      tokens,
      fen: rookEndgameStart,
    };

    const resolved = resolveUserNames([rec], ['MyUser']);
    expect(resolved).toEqual(['myuser']);

    const cand = extractEndgameCandidate(rec, new Set(['myuser']));
    expect(cand).not.toBeNull();
    expect(cand!.category).toBe('rook');
    expect(cand!.userSide).toBe('white');
    expect(cand!.outcome).toBe('loss');
    expect(cand!.entryFen.split(' ')[1]).toBe('w');

    // Now test the 2-stage accuracy filter with 3 evaluated candidates:
    // 1. User entered EQUAL (-20cp) rook endgame and LOST -> MUST become a `draw` drill!
    // 2. User entered ALREADY LOST (-820cp from middlegame) rook endgame and LOST -> MUST BE EXCLUDED!
    // 3. User entered WINNING (+280cp) pawn endgame and DREW -> MUST become a `win` drill!
    const equalLost: EvaluatedEndgameCandidate = {
      ...cand!,
      entryEvalCp: -20,
      bestPvSan: ['Kf1', 'Kf8'],
    };
    const middlegameLost: EvaluatedEndgameCandidate = {
      ...cand!,
      gameId: 2,
      opponent: 'Opponent2',
      entryEvalCp: -820,
      bestPvSan: ['Kf1'],
    };
    const missedWinPawn: EvaluatedEndgameCandidate = {
      gameId: 3,
      userSide: 'white',
      outcome: 'draw',
      category: 'pawns',
      entryPly: 60,
      entryFen: '8/5pk1/6p1/8/3PP3/8/6K1/8 w - - 0 35',
      materialDelta: 1,
      white: 'MyUser',
      black: 'Opponent3',
      opponent: 'Opponent3',
      year: 2026,
      event: 'Lichess Rapid',
      result: '1/2-1/2',
      entryEvalCp: 280,
      bestPvSan: ['Kf3', 'Kf6'],
    };

    const report = summarizePersonalizedEndgames(
      ['MyUser'],
      20,
      [equalLost, middlegameLost, missedWinPawn],
      8,
    );

    expect(report.excludedMiddlegameLosses).toBe(1);
    expect(report.verifiedEndgames).toBe(2);
    expect(report.drills.length).toBe(2);

    const goals = report.drills.map((d) => d.goal).sort();
    expect(goals).toEqual(['draw', 'win']);
    // Must never create a drill for the -820 already-lost game
    expect(report.drills.some((d) => d.source.black === 'Opponent2')).toBe(false);
  });
});

describe('Agent loop: anti-hallucination retry, confirmation cards & JSON repertoire annotation', () => {
  it('auto-retries on illegal SAN mention and never auto-executes confirm tools', async () => {
    const dir = makeTempDir();
    const store = new AssistantConfigStore(dir);
    store.update({
      enabled: true,
      provider: 'lmstudio',
      baseUrl: 'http://127.0.0.1:1234/v1',
      model: 'local-model',
    });

    let callCount = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        callCount++;
        // Call 1: LLM calls read tool `get_position_facts` AND confirm tool `open_endgame_drill`
        if (callCount === 1) {
          return new Response(
            JSON.stringify({
              choices: [
                {
                  message: {
                    content: '',
                    tool_calls: [
                      {
                        id: 'tc_1',
                        type: 'function',
                        function: { name: 'get_position_facts', arguments: JSON.stringify({ fen: START_FEN }) },
                      },
                      {
                        id: 'tc_2',
                        type: 'function',
                        function: {
                          name: 'open_endgame_drill',
                          arguments: JSON.stringify({
                            fen: '4r1k1/5ppp/8/8/8/8/5PPP/4R1K1 w - - 0 30',
                            goal: 'draw',
                            title: 'Rook endgame drill',
                          }),
                        },
                      },
                    ],
                  },
                },
              ],
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        // Call 2: LLM hallucinates illegal move ⟨Qh5⟩ from START_FEN
        if (callCount === 2) {
          return new Response(
            JSON.stringify({
              choices: [{ message: { content: 'Start with ⟨Qh5⟩ to attack immediately!' } }],
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        // Call 3: Automatic anti-hallucination retry fixes it to legal ⟨e4⟩
        return new Response(
          JSON.stringify({
            choices: [{ message: { content: 'Start with ⟨e4⟩ to claim the center cleanly.' } }],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }),
    );

    const mockServices = {
      lib: { settings: { engines: [] }, list: () => [] },
      analysis: {},
      explorer: {},
      human: {},
      previews: new Map(),
    } as unknown as AssistantServices;

    const { reply } = await runAssistantTurn(store, mockServices, {
      history: [],
      message: 'Analyze this position and open the rook drill.',
      board: { fen: START_FEN },
      lang: 'en',
    });

    expect(callCount).toBe(3);
    expect(reply.text).toContain('⟨e4⟩');
    expect(reply.text).not.toContain('Qh5');
    expect(reply.verifiedMoves?.map((m) => m.san)).toEqual(['e4']);
    // Confirm tool MUST emit a pending ConfirmationCard (never auto-execute!)
    expect(reply.confirmations?.length).toBe(1);
    expect(reply.confirmations?.[0]?.kind).toBe('open_endgame_drill');
    expect(reply.confirmations?.[0]?.status).toBe('pending');
  });

  it('verify_with_stockfish judges the move that led to a position of the open game', async () => {
    const pgn = '1. f3 e5 2. g4 Nc6 *';
    const [afterF3, afterE5, afterG4, afterNc6] = parseGames(pgn)[0].game.mainline().map((n) => n.fen);
    const lines: Record<string, unknown> = {
      [START_FEN]: { cp: 30, mate: null, san: ['e4'] },
      [afterF3]: { cp: -40, mate: null, san: ['e5'] },
      [afterE5]: { cp: -45, mate: null, san: ['Nc3'] },
      [afterG4]: { cp: null, mate: -1, san: ['Qh4#'] },
      [afterNc6]: { cp: -60, mate: null, san: ['Nc3'] },
    };
    const services = {
      lib: { settings: { engines: [{ id: 'sf', name: 'Stockfish', path: 'sf' }], defaultEngine: 'sf' }, list: () => [] },
      analysis: { evaluate: async (_id: string, fen: string) => ({ lines: [{ uci: [], cp: 0, mate: null, san: ['Ke2'], ...(lines[fen] as object) }] }) },
      explorer: {},
      human: {},
      previews: new Map(),
    } as unknown as AssistantServices;
    const tool = createToolRegistry(services).get('verify_with_stockfish')!;
    const last = async (fen: string, args = {}) => (await tool.execute({ fen, ...args }, { lang: 'en', seenFens: new Set(), confirmations: [], badges: [], board: { fen, pgn } } as ToolRunContext)).lastMove;
    expect(await last(afterG4)).toEqual({ played: '2. g4', verdict: 'blunder', bestWas: 'Nc3', evalWhiteCpWithBest: -45, mateWhiteWithBest: null });
    expect(await last(afterE5)).toEqual({ played: '1... e5', verdict: 'the best move' });
    expect(await last(afterF3)).toMatchObject({ played: '1. f3', verdict: 'a good move', bestWas: 'e4' });
    expect(await last(afterNc6)).toMatchObject({ played: '2... Nc6', verdict: 'blunder', bestWas: 'Qh4#' });
    // the start, a position of another game, and a question about one move
    expect(await last(START_FEN)).toBeUndefined();
    expect(await last('4k3/8/8/8/8/8/4P3/4K3 w - - 0 1')).toBeUndefined();
    expect(await last(afterG4, { searchmoves: ['Qh4'] })).toBeUndefined();
  });

  it('annotates a repertoire chapter via strict JSON without altering moves', async () => {
    const dir = makeTempDir();
    const store = new AssistantConfigStore(dir);
    store.update({
      enabled: true,
      provider: 'lmstudio',
      baseUrl: 'http://127.0.0.1:1234/v1',
      model: 'local-model',
    });

    const pgn = [
      '[Event "Test Repertoire"]',
      '[White "vs O-O"]',
      '[Black "Test Repertoire"]',
      '[Result "*"]',
      '',
      '1. e4 e5 2. Nf3 Nc6 3. Bb5 Nge7 4. O-O g6 $1 5. c3 Bg7 =',
      '*',
    ].join('\n');

    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url, init) => {
        const parsedBody = JSON.parse(String(init?.body ?? '{}')) as { messages?: Array<{ content: string }> };
        const userMsg = parsedBody.messages?.find((m) => m.content.includes('"nodeId"'))?.content ?? '';
        const match = userMsg.match(/"nodeId":\s*"(n\d+)"/);
        const firstId = match?.[1] ?? 'n1';
        return new Response(
          JSON.stringify({
            choices: [
              {
                message: {
                  content: JSON.stringify({
                    chapterIdea: 'Solid setup with fianchetto on g7.',
                    notes: [{ nodeId: firstId, comment: 'Develops smoothly and prepares castling.' }],
                  }),
                },
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }),
    );

    const res = await annotateRepertoireWithAi(store, {
      combinedPgn: pgn,
      openingName: 'Test Repertoire',
      side: 'black',
      elo: 1800,
      lang: 'en',
    });

    expect(res.chapters).toBe(1);
    expect(res.appliedNotes).toBeGreaterThanOrEqual(1);
    expect(res.combinedPgn).toContain('4. O-O g6 $1');
    expect(res.combinedPgn).toContain('5. c3 Bg7 $10');
    expect(res.combinedPgn).toContain('Solid setup with fianchetto on g7.');
  });

  it('preserves Gemini 3.x thoughtSignature verbatim on round 2 without fabricating parallel signatures', async () => {
    const dir = makeTempDir();
    const store = new AssistantConfigStore(dir);
    store.update({
      enabled: true,
      provider: 'gemini',
      model: 'gemini-3.5-flash-lite',
      apiKey: 'AIzaTestGeminiKey1234',
    });

    const capturedBodies: Array<Record<string, unknown>> = [];
    const capturedHeaders: Array<Record<string, string>> = [];
    const capturedUrls: string[] = [];

    vi.stubGlobal(
      'fetch',
      vi.fn(async (url, init) => {
        capturedUrls.push(String(url));
        capturedHeaders.push((init?.headers ?? {}) as Record<string, string>);
        capturedBodies.push(JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>);

        // Round 1: Gemini 3.x returns a thought part + parallel functionCalls where ONLY the first carries thoughtSignature
        if (capturedBodies.length === 1) {
          return new Response(
            JSON.stringify({
              candidates: [
                {
                  content: {
                    role: 'model',
                    parts: [
                      { thought: true, text: 'Internal reasoning should stay out of visible text.' },
                      {
                        functionCall: { name: 'get_position_facts', args: { fen: START_FEN } },
                        thoughtSignature: 'sig_gemini35_exact_token_abc123',
                      },
                      {
                        functionCall: {
                          name: 'open_endgame_drill',
                          args: { fen: '4r1k1/5ppp/8/8/8/8/5PPP/4R1K1 w - - 0 30', goal: 'draw', title: 'Rook drill' },
                        },
                      },
                    ],
                  },
                },
              ],
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }

        // Round 2: Final visible answer after receiving tool outputs
        return new Response(
          JSON.stringify({
            candidates: [
              {
                content: {
                  role: 'model',
                  parts: [{ text: 'Try ⟨e4⟩ as a classical central opening.' }],
                },
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }),
    );

    const mockServices = {
      lib: { settings: { engines: [] }, list: () => [] },
      analysis: {},
      explorer: {},
      human: {},
      previews: new Map(),
    } as unknown as AssistantServices;

    const { reply } = await runAssistantTurn(store, mockServices, {
      history: [],
      message: 'Check this position and suggest the drill.',
      board: { fen: START_FEN },
      lang: 'en',
    });

    expect(capturedBodies.length).toBe(2);
    // API key sent strictly via header, NEVER in URL
    expect(capturedUrls[0]).not.toContain('AIzaTestGeminiKey1234');
    expect(capturedHeaders[0]['x-goog-api-key']).toBe('AIzaTestGeminiKey1234');

    // Inspect Round 2 contents: model turn MUST echo raw parts verbatim with thoughtSignature preserved and NO fake signature on parallel call
    const round2Contents = capturedBodies[1].contents as Array<{ role: string; parts: Array<Record<string, unknown>> }>;
    const modelTurn = round2Contents.find((c) => c.role === 'model');
    expect(modelTurn).toBeTruthy();
    const fcParts = modelTurn!.parts.filter((p) => 'functionCall' in p);
    expect(fcParts.length).toBe(2);
    expect(fcParts[0].thoughtSignature).toBe('sig_gemini35_exact_token_abc123');
    expect('thoughtSignature' in fcParts[1]).toBe(false);

    // Parallel functionResponses must be grouped into a single user turn
    const funcRespTurns = round2Contents.filter((c) => c.role === 'user' && c.parts.some((p) => 'functionResponse' in p));
    expect(funcRespTurns.length).toBe(1);
    expect(funcRespTurns[0].parts.length).toBe(2);

    // Internal thought text must not leak into reply
    expect(reply.text).toContain('⟨e4⟩');
    expect(reply.text).not.toContain('Internal reasoning');
  });

  it('auto-fetches Gemini generateContent models via x-goog-api-key header only', async () => {
    let seenUrl = '';
    let seenKeyHeader = '';
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url, init) => {
        seenUrl = String(url);
        seenKeyHeader = ((init?.headers ?? {}) as Record<string, string>)['x-goog-api-key'] ?? '';
        return new Response(
          JSON.stringify({
            models: [
              { name: 'models/gemini-3.5-flash-lite', supportedGenerationMethods: ['generateContent'] },
              { name: 'models/gemini-3.5-pro', supportedGenerationMethods: ['generateContent', 'countTokens'] },
              { name: 'models/text-embedding-004', supportedGenerationMethods: ['embedContent'] },
              { name: 'models/gemini-embedding-001', supportedGenerationMethods: ['generateContent'] },
              { name: 'models/gemini-3-pro-image', supportedGenerationMethods: ['generateContent'] },
              { name: 'models/gemini-3.5-transcribe', supportedGenerationMethods: ['generateContent'] },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }),
    );

    const res = await listGeminiModels('AIzaListModelsSecret99');
    expect(res.ok).toBe(true);
    expect(seenUrl).not.toContain('AIzaListModelsSecret99');
    expect(seenKeyHeader).toBe('AIzaListModelsSecret99');
    // only the ones that can hold a conversation
    expect(res.models).toEqual(['gemini-3.5-pro', 'gemini-3.5-flash-lite']);
  });

  it('auto-emits up to 3 endgame drill cards from analyze_my_endgames and deduplicates open_endgame_drill', async () => {
    const fens = [
      '4r1k1/5ppp/8/8/8/8/5PPP/4R1K1 w - - 0 30',
      '8/5pk1/6p1/8/4P3/5P2/6K1/8 w - - 0 40',
      '6k1/5ppp/8/3b4/8/2N5/5PPP/6K1 w - - 0 35',
      '6k1/5ppp/8/8/8/2R5/5PPP/4b1K1 w - - 0 35',
    ];
    const moveSeqs = [
      ['Kf1', 'Kf8', 'Re2', 'Re7', 'Ke1', 'Ke8', 'Kd2', 'Kd7', 'Kd3', 'Kd6', 'Re3', 'Re6'],
      ['Kf2', 'Kf6', 'Ke3', 'Ke6', 'Kd4', 'Kd6', 'f4', 'Ke6', 'Kc4', 'Kd6', 'Kd4', 'Ke6'],
      ['Kf1', 'Kf8', 'Ke2', 'Ke7', 'Kd3', 'Kd6', 'Kd4', 'Bc6', 'Ne4+', 'Ke6', 'Nc5+', 'Kd6'],
      ['Kf1', 'Kf8', 'Ke2', 'Ke7', 'Kd3', 'Kd6', 'Rc4', 'Kd5', 'Rd4+', 'Ke5', 'Re4+', 'Kd5'],
    ];
    const encoded = fens.map((f, i) => ({ fen: f, tokens: encodeSanMoves(f, moveSeqs[i]) }));
    const rows = fens.map((_, i) => ({
      id: i + 1,
      white: 'TestPlayer',
      black: `Opp${i + 1}`,
      result: 3, // Black won (TestPlayer lost from equal entry)
      date: 20260401 + i,
      event: 'My Games',
    }));

    const mockServices = {
      lib: {
        settings: { engines: [], myGames: { dbId: 'mygames', lichess: 'TestPlayer' } },
        list: () => [{ id: 'mygames', name: 'My Games', games: rows.length }],
        handle: () => ({
          db: {
            db: { prepare: () => ({ all: () => rows }) },
            moveData: (id: number) => encoded[id - 1] ?? null,
          },
        }),
      },
      analysis: {},
      explorer: {},
      human: {},
      previews: new Map(),
    } as unknown as AssistantServices;

    const registry = createToolRegistry(mockServices);
    const analyzeTool = registry.get('analyze_my_endgames')!;
    const openDrillTool = registry.get('open_endgame_drill')!;
    const ctx: ToolRunContext = {
      lang: 'en',
      seenFens: new Set(),
      confirmations: [],
      badges: [],
    };

    const out = (await analyzeTool.execute({}, ctx)) as Record<string, unknown>;
    // Automatically emits up to 3 verified 1-click drill cards!
    expect(out.emittedDrillCards).toBe(3);
    expect(ctx.confirmations.length).toBe(3);
    expect(ctx.confirmations.every((c) => c.kind === 'open_endgame_drill' && c.status === 'pending')).toBe(true);
    // Tool JSON omits raw FENs so small models cannot echo raw FEN links into chat
    const outDrills = out.drills as Array<Record<string, unknown>>;
    expect(outDrills.length).toBe(3);
    expect(outDrills.every((d) => !('fen' in d))).toBe(true);

    // Calling open_endgame_drill again with an already-emitted FEN deduplicates cleanly
    const dupFen = String(ctx.confirmations[0].payload.fen);
    const dupRes = (await openDrillTool.execute({ fen: dupFen, goal: 'draw' }, ctx)) as Record<string, unknown>;
    expect(dupRes.alreadyQueued).toBe(true);
    expect(ctx.confirmations.length).toBe(3);
  });

  it('guards repertoire preview saves against concurrent double-clicks (409) and repeat saves (idempotent)', async () => {
    const guard = new PreviewSaveGuard();
    let createCalls = 0;
    let releaseFirst!: () => void;
    const firstGate = new Promise<void>((r) => {
      releaseFirst = r;
    });

    const firstPromise = guard.run('prev_1', async () => {
      createCalls++;
      await firstGate;
      return { ok: true, entry: { id: 'db_42', name: 'Cozio' }, side: 'black', games: 4, appliedNotes: 0 };
    });

    // Second concurrent click while first is in-flight MUST fail with HTTP 409 Conflict!
    await expect(
      guard.run('prev_1', async () => {
        createCalls++;
        return { ok: true, entry: { id: 'db_99', name: 'Dup' }, side: 'black', games: 4, appliedNotes: 0 };
      }),
    ).rejects.toSatisfy((err: unknown) => err instanceof HttpError && err.status === 409);

    releaseFirst();
    const firstRes = await firstPromise;
    expect((firstRes.entry as { id: string }).id).toBe('db_42');
    expect(createCalls).toBe(1);

    // Repeat call AFTER completion returns the already-saved entry idempotently without creating a 2nd DB!
    const secondRes = await guard.run('prev_1', async () => {
      createCalls++;
      return { ok: true, entry: { id: 'db_99', name: 'Dup' }, side: 'black', games: 4, appliedNotes: 0 };
    });
    expect(secondRes.alreadySaved).toBe(true);
    expect((secondRes.entry as { id: string }).id).toBe('db_42');
    expect(createCalls).toBe(1);
  });

  it('detects user message language independently of UI language and infers repertoire color for "against" prompts', () => {
    // Language detection: user writes Greek while UI is English -> 'el'; English while UI is Greek -> 'en'
    expect(detectMessageLanguage('Θέλω ρεπερτόριο κατά του London System για 1900 Elo', 'en')).toBe('el');
    expect(detectMessageLanguage('Build a solid repertoire against the London System', 'el')).toBe('en');
    // Bare moves / numbers keep UI fallback
    expect(detectMessageLanguage('1. d4 d5 2. Bf4', 'el')).toBe('el');
    expect(detectMessageLanguage('1. d4 d5 2. Bf4', 'en')).toBe('en');

    // Side inference: "against" White opening -> Black; "against" Black defense -> White; ambiguous -> null
    expect(inferRepertoireSideFromPrompt('Build a repertoire against London System for 1900 Elo')).toBe('black');
    expect(inferRepertoireSideFromPrompt('Θέλω ρεπερτόριο κατά του Ισπανικού ανοίγματος')).toBe('black');
    expect(inferRepertoireSideFromPrompt('Repertoire against the Sicilian Najdorf')).toBe('white');
    expect(inferRepertoireSideFromPrompt('Φτιάξε ρεπερτόριο κατά της Γαλλικής άμυνας')).toBe('white');
    expect(inferRepertoireSideFromPrompt('Θέλω ρεπερτόριο Σικελικής για 1800')).toBeNull();
    expect(inferRepertoireSideFromPrompt('Repertoire as Black in the Caro-Kann')).toBe('black');
  });

  it('asks for the language of the message and injects the inferred Black side even when UI is English', async () => {
    const dir = makeTempDir();
    const store = new AssistantConfigStore(dir);
    store.update({
      enabled: true,
      provider: 'lmstudio',
      baseUrl: 'http://127.0.0.1:1234/v1',
      model: 'local-model',
    });

    let seenSystemPrompt = '';
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url, init) => {
        const body = JSON.parse(String(init?.body ?? '{}')) as { messages?: Array<{ role: string; content: string }> };
        seenSystemPrompt = body.messages?.find((m) => m.role === 'system')?.content ?? '';
        return new Response(
          JSON.stringify({
            choices: [{ message: { content: 'Τι Elo και τι στυλ προτιμάς κατά του London System;' } }],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }),
    );

    const mockServices = {
      lib: { settings: { engines: [] }, list: () => [] },
      analysis: {},
      explorer: {},
      human: {},
      previews: new Map(),
    } as unknown as AssistantServices;

    await runAssistantTurn(store, mockServices, {
      history: [],
      message: 'Θέλω ρεπερτόριο κατά του London System',
      lang: 'en', // UI is in English, user wrote Greek!
    });

    expect(seenSystemPrompt).toContain("in the language of the user's latest message");
    expect(seenSystemPrompt).toContain('Inferred repertoire side from the user\'s phrasing: black');
  });

  it('handles grouped Sidelines chapters and partial failures cleanly in annotateRepertoireWithAi', async () => {
    const dir = makeTempDir();
    const store = new AssistantConfigStore(dir);
    store.update({
      enabled: true,
      provider: 'lmstudio',
      baseUrl: 'http://127.0.0.1:1234/v1',
      model: 'local-model',
    });

    const twoChaptersPgn = [
      '[Event "London System (1900 Elo · Solid)"]',
      '[White "vs 3. e3 c5 4. c3"]',
      '[Black "London System"]',
      '[Result "*"]',
      '',
      '1. d4 d5 2. Bf4 Nf6 3. e3 c5 4. c3 Nc6 5. Nf3 Qb6 =',
      '*',
      '',
      '[Event "London System (1900 Elo · Solid)"]',
      '[White "Sidelines (3. Nc3, 3. Nd2)"]',
      '[Black "London System"]',
      '[Result "*"]',
      '',
      '1. d4 d5 2. Bf4 Nf6 3. Nc3 (3. Nd2 c5 4. e3 Nc6 =) 3... c5 4. e3 Nc6 =',
      '*',
    ].join('\n');

    let callIdx = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        callIdx++;
        // First chapter fails transiently -> MUST gracefully preserve clean Phase 1 chapter without crashing!
        if (callIdx === 1) {
          return new Response('Internal server error', { status: 500 });
        }
        // Second chapter (Sidelines) succeeds
        return new Response(
          JSON.stringify({
            choices: [
              {
                message: {
                  content: JSON.stringify({
                    chapterIdea: 'Against minor third moves, strike in the center with c5 right away.',
                    notes: [],
                  }),
                },
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }),
    );

    const res = await annotateRepertoireWithAi(store, {
      combinedPgn: twoChaptersPgn,
      openingName: 'London System',
      side: 'black',
      elo: 1900,
      lang: 'en',
    });

    expect(res.chapters).toBe(2);
    expect(res.appliedNotes).toBe(1);
    // Both chapters preserved intact including sibling sideline variation!
    expect(res.combinedPgn).toContain('4. c3 Nc6 5. Nf3 Qb6 $10');
    expect(res.combinedPgn).toContain('(3. Nd2 c5 4. e3 Nc6 $10)');
    expect(res.combinedPgn).toContain('strike in the center with c5');
  });
});
