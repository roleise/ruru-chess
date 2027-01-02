import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { parseBook, sanitizePdfHeader, type BookDiagram, type BookParagraph } from '../../src/core/bookparse.ts';
import { Position, START_FEN } from '../../src/core/chess.ts';
import { decodeGame, encodeGame } from '../../src/core/codec.ts';
import { Game } from '../../src/core/game.ts';
import { parseGames, writeGame } from '../../src/core/pgn.ts';
import {
  buildEndnoteChapterMap,
  buildRewindCandidates,
  buildSolutionParagraphIndex,
  collectTranslatableSlots,
  detectTextLanguage,
  extractBridgeMoveContext,
  extractMetadataFromRootComment,
  extractPlayerSurname,
  filterAndClusterBookWarnings,
  findBestGameAndPlyAnchor,
  findSplitGamePairs,
  findUnscrambledDiagramTargets,
  findUnsolvedExercises,
  findVisionRecoveryCandidates,
  isRealPlayerName,
  levenshteinDistance,
  moveTreeSignature,
  parseBookMetadataJson,
  parseEndnoteLinksJson,
  parseExerciseMatchesJson,
  parseGameBridgesJson,
  parseMoveRepairsJson,
  parsePageUnscrambleJson,
  parseTranslationsJson,
  parseVisionFenJson,
  placementDiffSquares,
  sanitizeBookFilenameTitle,
  shouldSkipSameLanguageTranslation,
  surnamesFuzzyMatch,
  validChessPlacement,
  verifyAndApplyVisionFen,
  verifyAndAttachEndnote,
  verifyAndAttachExerciseSolution,
  verifyAndAttachRepairedMoves,
  verifyAndAttachUnscrambledDiagram,
  verifyAndStitchGameParts,
  verifyMoveTreeIdentical,
} from '../../src/core/assistant/bookAi.ts';
import {
  enhanceBookWithAi,
  getBookReaderToc,
  repairSingleMoveOcrWithRefDb,
  stitchSplitGamesWithRefDb,
  translateDatabaseComments,
  translateGamesCommentsInPlace,
} from '../../src/server/assistant/bookAi.ts';
import { AssistantConfigStore } from '../../src/server/assistant/config.ts';
import {
  buildAnthropicUserBlocks,
  buildGeminiUserParts,
  buildOpenAiUserContent,
  callLlmProvider,
} from '../../src/server/assistant/providers.ts';
import { createToolRegistry, type AssistantServices, type ToolRunContext } from '../../src/server/assistant/registry.ts';
import { encodeBoardPngs } from '../../src/server/books/pdf.ts';
import { rebuildIndex } from '../../src/server/db/importer.ts';
import { PositionIndex } from '../../src/server/db/posindex.ts';
import { GameDatabase } from '../../src/server/db/store.ts';
import type { Library } from '../../src/server/library.ts';

const tempDirs: string[] = [];
const openDbs: GameDatabase[] = [];
const openIndexes: PositionIndex[] = [];

const para = (text: string, page = 1, main = false): BookParagraph => ({
  page,
  indent: 0,
  heading: false,
  caption: false,
  runs: [{ text, main }],
  text,
});
const heading = (text: string, page = 1): BookParagraph => ({ ...para(text, page), heading: true });
const diagramPara = (d: Partial<BookDiagram> & { placement: string }, page = 1): BookParagraph => ({
  page,
  indent: 0,
  heading: false,
  caption: false,
  runs: [],
  text: '',
  diagram: { turn: 'w', label: null, caption: '', ...d },
});

function parseFirstGame(pgn: string): Game {
  const list = parseGames(pgn);
  if (!list.length) throw new Error(`Failed to parse test PGN: ${pgn}`);
  return list[0].game;
}

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ruru-bookai-test-'));
  tempDirs.push(dir);
  return dir;
}

function makeReadyConfigStore(dir: string): AssistantConfigStore {
  const store = new AssistantConfigStore(dir);
  const res = store.update({
    enabled: true,
    provider: 'custom',
    model: 'test-model',
    baseUrl: 'http://127.0.0.1:9999/v1',
    apiKey: 'sk-test-12345678',
  });
  if (!res.ok) throw new Error(res.error);
  return store;
}

function makeDbFacade(db: GameDatabase, dbId = 'book-db-1', name = 'Synthetic Chess Manual'): Library {
  return {
    list: () => [
      {
        id: dbId,
        name,
        file: path.join(os.tmpdir(), `${dbId}.kbdb`),
        kind: 'user' as const,
        origin: 'book' as const,
        created: Date.now(),
      },
    ],
    handle: (id: string) => {
      if (id !== dbId) throw new Error(`Unknown db ${id}`);
      return { db, index: null };
    },
  } as unknown as Library;
}

afterEach(() => {
  vi.restoreAllMocks();
  while (openIndexes.length) {
    try {
      openIndexes.pop()!.close();
    } catch {
      // ignore close error
    }
  }
  while (openDbs.length) {
    try {
      openDbs.pop()!.close();
    } catch {
      // ignore close error
    }
  }
  while (tempDirs.length) {
    const dir = tempDirs.pop()!;
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      // ignore cleanup error
    }
  }
});

describe('Phase 4: fullBook preservation & PGN/.kbdb paragraph roundtrip', () => {
  const syntheticBook: BookParagraph[] = [
    heading('Preface', 1),
    para('Welcome to this synthetic training guide. Read every position carefully before moving pieces.', 1),
    para('Second paragraph of the preface explains how chapters and exercises are organized.', 1),
    heading('Chapter 1: Central Control', 2),
    para('Controlling the four central squares gives your pieces maximum activity across both wings.', 2),
    para('Before launching a flank attack, ensure your king is safe and the center is stable.', 2),
    heading('Chapter 2: Classical Opening Example', 3),
    para('Here is a clean opening sequence illustrating rapid development.', 3),
    para('1. e4 e5 2. Nf3 Nc6 3. Bb5 a6 (3... Nf6 4. O-O) 4. Ba4 Nf6 5. O-O', 3, true),
    heading('Exercises', 4),
    diagramPara({ placement: '6k1/5ppp/8/8/8/8/5PPP/3R2K1', turn: 'w', label: '1', caption: 'Back Rank Tactic' }, 4),
  ];

  it('preserves text chapters, games, and unsolved exercises in BookOrder when fullBook=true', () => {
    const res = parseBook(syntheticBook, { title: 'Synthetic Guide', author: '', fullBook: true });
    expect(res.games.length).toBeGreaterThanOrEqual(4);
    expect(res.stats.textSections).toBeGreaterThanOrEqual(2);

    // BookOrder must be strictly sequential 1..N
    const orders = res.games.map((g) => Number(g.headers.BookOrder));
    expect(orders).toEqual(res.games.map((_, i) => i + 1));

    const preface = res.games.find((g) => g.headers.BookChapter === 'Preface');
    expect(preface).toBeDefined();
    expect(preface!.headers.BookKind).toBe('text');
    expect(preface!.root.children.length).toBe(0);
    expect(preface!.root.comment).toContain('Welcome to this synthetic training guide');
    expect(preface!.root.comment).toContain('\n\n');
    expect(preface!.root.comment).toContain('Second paragraph of the preface');

    const theory = res.games.find((g) => (g.headers.BookChapter ?? '').includes('Central Control'));
    expect(theory).toBeDefined();
    expect(theory!.headers.BookKind).toBe('text');
    expect(theory!.root.comment).toContain('Controlling the four central squares');
    expect(theory!.root.comment).toContain('\n\n');

    const gameEntry = res.games.find((g) => g.headers.BookKind === 'game');
    expect(gameEntry).toBeDefined();
    expect(gameEntry!.mainline().map((n) => n.san)).toEqual(['e4', 'e5', 'Nf3', 'Nc6', 'Bb5', 'a6', 'Ba4', 'Nf6', 'O-O']);

    const exercise = res.games.find((g) => g.headers.BookKind === 'exercise');
    expect(exercise).toBeDefined();
    expect(exercise!.isStandardStart).toBe(false);
    expect(exercise!.startFen.startsWith('6k1/5ppp/8/8/8/8/5PPP/3R2K1')).toBe(true);
    expect(exercise!.root.children.length).toBe(0);
  });

  it('keeps fullBook=false backwards-compatible without emitting moveless prose chapters', () => {
    const legacy = parseBook(syntheticBook, { title: 'Synthetic Guide', author: '' });
    const textEntries = legacy.games.filter((g) => g.headers.BookKind === 'text');
    expect(textEntries.length).toBe(0);
    expect(legacy.stats.textSections ?? 0).toBe(0);
  });

  it('roundtrips blank-line paragraphs and Book* headers cleanly through PGN and .kbdb codec', () => {
    const res = parseBook(syntheticBook, { title: 'Synthetic Guide', author: '', fullBook: true });
    const preface = res.games.find((g) => g.headers.BookChapter === 'Preface')!;

    // PGN roundtrip
    const pgn = writeGame(preface, { maxLine: 80 });
    expect(pgn).toContain('[BookOrder "1"]');
    expect(pgn).toContain('[BookChapter "Preface"]');
    expect(pgn).toContain('[BookKind "text"]');
    const reparsed = parseFirstGame(pgn);
    expect(reparsed.headers.BookOrder).toBe('1');
    expect(reparsed.headers.BookKind).toBe('text');
    expect(reparsed.root.comment).toContain('\n\n');

    // Binary .kbdb codec roundtrip
    const enc = encodeGame(preface);
    const decoded = decodeGame(enc.tokens, enc.comments, preface.startFen);
    expect(decoded.root.comment).toBe(preface.root.comment);
    expect(verifyMoveTreeIdentical(preface, decoded)).toBe(true);
  });
});

describe('Phase 4 Stage 1: Board-verified cross-page Exercise-Solution matching (0 hallucinations)', () => {
  it('finds unsolved exercises and builds a prioritized solution paragraph index', () => {
    const ex = new Game('6k1/5ppp/8/8/8/8/5PPP/3R2K1 w - - 0 1');
    ex.headers = { BookKind: 'exercise', BookChapter: 'Exercise 1', Exercise: '1', White: 'Exercise 1', Black: '?' };
    ex.root.comment = 'Find the winning move.';

    const solved = parseFirstGame('[Event "Ch 1"]\n\n1. e4 e5 *');
    solved.headers.BookKind = 'game';

    const unsolved = findUnsolvedExercises([solved, ex]);
    expect(unsolved).toHaveLength(1);
    expect(unsolved[0].exerciseIdx).toBe(1);
    expect(unsolved[0].label).toBe('1');

    const paras: BookParagraph[] = [
      heading('Chapter 1', 1),
      para('General prose paragraph already used.', 1),
      heading('Solutions', 20),
      para('1) 1. Rd8# checkmate on the back rank.', 20),
    ];
    const index = buildSolutionParagraphIndex(paras, new Set([1]));
    expect(index.map((x) => x.paraIdx)).toEqual([3]);
    expect(index[0].heading).toBe('Solutions');
  });

  it('attaches valid cross-page solutions and detects flipped side-to-move cleanly', () => {
    // White to move back-rank mate
    const exW = new Game('6k1/5ppp/8/8/8/8/5PPP/3R2K1 w - - 0 1');
    exW.headers = { BookKind: 'exercise', Exercise: '1' };
    exW.root.comment = 'White to move.';

    const resW = verifyAndAttachExerciseSolution(exW, [
      para('1. Rd8# wins immediately on the back rank.', 25),
    ]);
    expect(resW.attached).toBe(true);
    expect(resW.placedMoves).toBe(1);
    expect(resW.usedFlippedTurn).toBe(false);
    expect(exW.mainline().map((n) => n.san)).toEqual(['Rd8#']);

    // Diagram defaulted to White turn ("w"), but actual solution starts with Black: 1... Ra1 2. Rxa1
    const exB = new Game('r5k1/5ppp/8/8/8/8/5PPP/4R1K1 w - - 0 1');
    exB.headers = { BookKind: 'exercise', Exercise: '2' };
    const resB = verifyAndAttachExerciseSolution(exB, [
      para('1... Ra1 2. Rxa1 winning material.', 26),
    ]);
    expect(resB.attached).toBe(true);
    expect(resB.placedMoves).toBe(2);
    expect(resB.usedFlippedTurn).toBe(true);
    expect(exB.startTurn).toBe(1);
    expect(exB.headers.FEN).toContain(' b ');
    expect(exB.mainline().map((n) => n.san)).toEqual(['Ra1', 'Rxa1']);
  });

  it('strictly rejects hallucinated or illegal solutions leaving the exercise 100% untouched', () => {
    const startFen = '6k1/5ppp/8/8/8/8/5PPP/3R2K1 w - - 0 1';
    const ex = new Game(startFen);
    ex.headers = { BookKind: 'exercise', Exercise: '3' };
    ex.root.comment = 'Original prompt.';

    // There is no queen on the board; 1. Qa8# is completely illegal
    const bad = verifyAndAttachExerciseSolution(ex, [
      para('1. Qa8# Qh5+ 2. Bg7', 30),
    ]);
    expect(bad).toEqual({ attached: false, placedMoves: 0, usedFlippedTurn: false });
    expect(ex.root.children.length).toBe(0);
    expect(ex.startFen).toBe(startFen);
    expect(ex.root.comment).toBe('Original prompt.');
  });

  it('parses strict JSON exercise matches cleanly including fenced JSON', () => {
    const matches = parseExerciseMatchesJson('```json\n{"matches":[{"exerciseIdx":2,"solutionParaStart":10,"solutionParaEnd":12}]}\n```');
    expect(matches).toEqual([{ exerciseIdx: 2, solutionParaStart: 10, solutionParaEnd: 12 }]);
    expect(parseExerciseMatchesJson('not json at all')).toEqual([]);
  });
});

describe('Phase 4 Stage 2: Board-verified OCR move repair', () => {
  it('verifies every repaired SAN with Position.parseSan and stops strictly at illegal moves', () => {
    const game = parseFirstGame('[Event "Repair"]\n\n1. e4 e5 2. Nf3 Nc6 *');
    const anchorFen = game.mainline()[3].fen;

    // Valid repair including 0-0 -> O-O normalization
    const ok = verifyAndAttachRepairedMoves(game, anchorFen, '3. Bb5 a6 4. Ba4 Nf6 5. 0-0');
    expect(ok).toEqual({ attached: true, placedMoves: 5 });
    expect(game.mainline().map((n) => n.san)).toEqual(['e4', 'e5', 'Nf3', 'Nc6', 'Bb5', 'a6', 'Ba4', 'Nf6', 'O-O']);

    // Mix of 1 legal variation move + illegal hallucination -> stops strictly before illegal move
    const partial = verifyAndAttachRepairedMoves(game, anchorFen, '3. Bc4 Qxh8+ 4. Kf7');
    expect(partial).toEqual({ attached: true, placedMoves: 1 });
    const afterNc6 = game.mainline()[3];
    expect(afterNc6.children.map((c) => c.san)).toEqual(['Bb5', 'Bc4']);
    expect(afterNc6.children[1].children.length).toBe(0);

    // Completely illegal move -> rejected cleanly
    const rejected = verifyAndAttachRepairedMoves(game, anchorFen, '3. Qxh8#');
    expect(rejected).toEqual({ attached: false, placedMoves: 0 });
  });

  it('parses strict JSON repair suggestions', () => {
    const repairs = parseMoveRepairsJson('{"repairs":[{"warningIdx":0,"repairedText":"3. Bb5 a6"}]}');
    expect(repairs).toEqual([{ warningIdx: 0, repairedText: '3. Bb5 a6' }]);
  });
});

describe('Phase 4 Stage 3: Mathematical Tree-Integrity Guard & Translation', () => {
  const samplePgn = [
    '[Event "Study"]',
    '[White "Smith, John"]',
    '[Black "Doe, Jane"]',
    '[BookChapter "Chapter 1: Central Control"]',
    '[BookKind "game"]',
    '',
    '{First intro paragraph.\n\nSecond intro paragraph.} 1. e4! {[%cal Ge2e4] Strong central advance.} 1... e5 ({Pre-note before c5} 1... c5 {Sharp reply.}) 2. Nf3 {Developing with tempo.} 2... Nc6 $14 *',
  ].join('\n');

  it('detects any structural change in moves, variations, NAGs, or shapes via verifyMoveTreeIdentical', () => {
    const a = parseFirstGame(samplePgn);
    const b = parseFirstGame(samplePgn);
    expect(verifyMoveTreeIdentical(a, b)).toBe(true);

    // Changing only prose comments keeps signature 100% identical
    b.root.comment = 'Translated intro';
    b.mainline()[0].comment = 'Translated move comment';
    expect(verifyMoveTreeIdentical(a, b)).toBe(true);

    // Changing a NAG breaks tree identity
    b.mainline()[0].nags.push(3);
    expect(verifyMoveTreeIdentical(a, b)).toBe(false);
  });

  it('collects comments, preComments, and chapter headers while skipping player names and sanitizing braces/dashes', () => {
    const g = parseFirstGame(samplePgn);
    const sigBefore = moveTreeSignature(g);
    const { slots, apply } = collectTranslatableSlots([g]);

    // Must not translate player names "Smith, John" or "Doe, Jane"
    expect(slots.some((s) => s.text.includes('Smith, John'))).toBe(false);
    expect(slots.some((s) => s.text.includes('Doe, Jane'))).toBe(false);
    // Must include BookChapter, root comment, move comments, variation comment, preComment
    expect(slots.some((s) => s.kind === 'header' && s.headerKey === 'BookChapter')).toBe(true);
    expect(slots.some((s) => s.kind === 'preComment')).toBe(true);
    expect(slots.length).toBeGreaterThanOrEqual(5);

    const map = new Map<string, string>();
    for (const s of slots) {
      if (s.kind === 'header') {
        map.set(s.slotId, 'Κεφάλαιο 1: Έλεγχος Κέντρου');
      } else if (s.text.includes('First intro')) {
        map.set(s.slotId, 'Πρώτη παράγραφος.\n\nΔεύτερη παράγραφος.');
      } else {
        map.set(s.slotId, `Μετάφραση {με αγκύλες} \u2014 ${s.slotId}`);
      }
    }

    const res = apply(map);
    expect(res.applied).toBe(slots.length);
    expect(res.rolledBackGames).toBe(0);
    expect(moveTreeSignature(g)).toBe(sigBefore);
    expect(g.headers.BookChapter).toBe('Κεφάλαιο 1: Έλεγχος Κέντρου');
    expect(g.root.comment).toBe('Πρώτη παράγραφος.\n\nΔεύτερη παράγραφος.');
    // Curly braces and em-dashes sanitized cleanly
    expect(g.mainline()[0].comment).not.toContain('{');
    expect(g.mainline()[0].comment).not.toContain('\u2014');
  });

  it('rolls back a game automatically if its move tree is modified before apply finishes', () => {
    const g = parseFirstGame(samplePgn);
    const origComment = g.mainline()[0].comment;
    const { slots, apply } = collectTranslatableSlots([g]);
    const targetSlot = slots.find((s) => s.text.includes('Strong central advance'))!;

    // Simulate structural corruption before apply verifies signature
    g.mainline()[0].nags.push(99);
    const res = apply(new Map([[targetSlot.slotId, 'Should roll back']]));
    expect(res.rolledBackGames).toBe(1);
    expect(res.applied).toBe(0);
    expect(g.mainline()[0].comment).toBe(origComment);
  });

  it('parses translation JSON payloads in both array and object formats', () => {
    const m1 = parseTranslationsJson('{"translations":[{"id":"s1","text":"Κείμενο 1"}]}');
    expect(m1.get('s1')).toBe('Κείμενο 1');
    const m2 = parseTranslationsJson('{"s2":"Κείμενο 2"}');
    expect(m2.get('s2')).toBe('Κείμενο 2');
  });
});

describe('Phase 4 End-to-End: 3-stage enhanceBookWithAi, translateDatabaseComments, TOC & confirm tool', () => {
  it('runs all 3 stages with mocked LLM, handles batch error gracefully, and keeps move trees identical', async () => {
    const dir = makeTempDir();
    const store = makeReadyConfigStore(dir);

    const game1 = parseFirstGame('[Event "Book"]\n[BookOrder "1"]\n[BookChapter "Chapter 1: Opening"]\n[BookKind "game"]\n\n{Opening intro.} 1. e4 e5 {Classical reply.} 2. Nf3 Nc6 *');
    const ex = new Game('6k1/5ppp/8/8/8/8/5PPP/3R2K1 w - - 0 1');
    ex.headers = { BookOrder: '2', BookChapter: 'Exercise 1', BookKind: 'exercise', Exercise: '1', White: 'Exercise 1', Black: '?' };
    ex.root.comment = 'White to move.';

    const paragraphs: BookParagraph[] = [
      heading('Chapter 1: Opening', 1),
      heading('Exercise 1', 2),
      heading('Solutions', 10),
      para('1) 1. Rd8# mates immediately.', 10),
    ];
    const warnings = [{ page: 1, text: '3. Bb5 a6 4. Ba4' }];

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (_url, init) => {
      const body = JSON.parse(String(init?.body ?? '{}')) as {
        messages?: Array<{ role: string; content: string }>;
      };
      const sys = body.messages?.[0]?.content ?? '';
      const usr = JSON.parse(body.messages?.[1]?.content ?? '{}') as Record<string, unknown>;

      let content = '{}';
      if (sys.includes('cross-page solution paragraphs')) {
        content = JSON.stringify({
          matches: [{ exerciseIdx: 1, solutionParaStart: 3, solutionParaEnd: 3 }],
        });
      } else if (sys.includes('repair broken chess move sequences')) {
        content = JSON.stringify({
          repairs: [{ warningIdx: 0, repairedText: '3. Bb5 a6 4. Ba4' }],
        });
      } else if (sys.includes('translate chess book commentary')) {
        const items = (usr.items as Array<{ id: string; text: string }>) ?? [];
        content = JSON.stringify({
          translations: items.map((it) => ({ id: it.id, text: `[EL] ${it.text}` })),
        });
      }

      return new Response(
        JSON.stringify({
          choices: [{ message: { role: 'assistant', content } }],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    });

    const stats = await enhanceBookWithAi(store, {
      games: [game1, ex],
      paragraphs,
      warnings,
      consumedIndices: new Set([0, 1]),
      enhance: true,
      translateTo: 'el',
    });

    expect(stats.aiSolvedExercises).toBe(1);
    expect(stats.aiRepairedMoves).toBe(3);
    expect(stats.aiTranslatedComments).toBeGreaterThanOrEqual(4);
    expect(ex.mainline().map((n) => n.san)).toEqual(['Rd8#']);
    expect(game1.mainline().map((n) => n.san)).toEqual(['e4', 'e5', 'Nf3', 'Nc6', 'Bb5', 'a6', 'Ba4']);
    expect(game1.headers.BookChapter).toBe('[EL] Chapter 1: Opening');
    expect(game1.mainline()[1].comment).toBe('[EL] Classical reply.');
  });

  it('persists move-safe DB translation in SQLite .kbdb, builds ordered TOC, and emits confirm card in tool registry', async () => {
    const dir = makeTempDir();
    const store = makeReadyConfigStore(dir);
    const db = new GameDatabase(path.join(dir, 'book.kbdb'), { create: true });
    openDbs.push(db);

    const preface = new Game(START_FEN);
    preface.headers = { BookOrder: '1', BookChapter: 'Preface', BookKind: 'text', White: 'Preface', Black: '?' };
    preface.root.comment = 'First paragraph.\n\nSecond paragraph.';

    const ch1 = parseFirstGame('[BookOrder "2"]\n[BookChapter "Chapter 1"]\n[BookKind "game"]\n[White "Alpha"]\n[Black "Beta"]\n\n1. d4 d5 {Solid central claim.} 2. c4 e6 *');
    const ex1 = new Game('6k1/5ppp/8/8/8/8/5PPP/3R2K1 w - - 0 1');
    ex1.headers = { BookOrder: '3', BookChapter: 'Exercise 1', BookKind: 'exercise', Exercise: '1', White: 'Exercise 1', Black: '?' };
    ex1.root.comment = 'Find mate in one.';

    for (const g of [ex1, preface, ch1]) {
      const enc = encodeGame(g);
      db.insertGame({
        headers: g.headers,
        tokens: enc.tokens,
        comments: enc.comments.length ? enc.comments : null,
        plies: g.plyCount(),
        flags: enc.flags,
        fen: g.isStandardStart ? null : g.startFen,
      });
    }

    const lib = makeDbFacade(db, 'book-db-1', 'My Study Book');

    // TOC must sort strictly by BookOrder (1: Preface text, 2: Chapter 1 game, 3: Exercise 1)
    const toc = getBookReaderToc(lib, 'book-db-1');
    expect(toc.title).toBe('My Study Book');
    expect(toc.items.map((it) => ({ order: it.order, kind: it.kind, chapter: it.chapter }))).toEqual([
      { order: 1, kind: 'text', chapter: 'Preface' },
      { order: 2, kind: 'game', chapter: 'Chapter 1' },
      { order: 3, kind: 'exercise', chapter: 'Exercise 1' },
    ]);

    // Confirm-tier tool `translate_database_comments` must NEVER mutate DB directly; only emit pending card
    const registry = createToolRegistry({ lib } as unknown as AssistantServices);
    const tool = registry.get('translate_database_comments');
    expect(tool).toBeDefined();
    expect(tool!.tier).toBe('confirm');
    const toolCtx: ToolRunContext = {
      lang: 'el',
      seenFens: new Set<string>(),
      confirmations: [],
      badges: [],
    };
    const toolRes = await tool!.execute({ dbId: 'book-db-1', targetLang: 'el' }, toolCtx);
    expect(toolRes.queuedForConfirmation).toBe(true);
    expect(toolCtx.confirmations).toHaveLength(1);
    expect(toolCtx.confirmations[0].kind).toBe('translate_database_comments');
    expect(toolCtx.confirmations[0].status).toBe('pending');
    expect(toolCtx.confirmations[0].payload).toMatchObject({ dbId: 'book-db-1', targetLang: 'el' });

    // Translate persisted .kbdb in place with mocked LLM
    const sigCh1Before = moveTreeSignature(ch1);
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (_url, init) => {
      const body = JSON.parse(String(init?.body ?? '{}')) as { messages?: Array<{ content: string }> };
      const usr = JSON.parse(body.messages?.[1]?.content ?? '{}') as { items?: Array<{ id: string; text: string }> };
      const content = JSON.stringify({
        translations: (usr.items ?? []).map((it) => ({ id: it.id, text: `ΕΛ: ${it.text}` })),
      });
      return new Response(JSON.stringify({ choices: [{ message: { role: 'assistant', content } }] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    });

    const tr = await translateDatabaseComments(store, lib, { dbId: 'book-db-1', targetLang: 'el' });
    expect(tr.gamesScanned).toBe(3);
    expect(tr.translatedGames).toBe(3);
    expect(tr.rolledBackGames).toBe(0);
    expect(tr.translatedComments).toBeGreaterThanOrEqual(4);

    // Reload from SQLite and verify exact move tree + preserved paragraph breaks
    const tocAfter = getBookReaderToc(lib, 'book-db-1');
    const storedPreface = db.getGame(tocAfter.items[0].id)!;
    const decPreface = decodeGame(storedPreface.tokens, storedPreface.comments, storedPreface.fen ?? START_FEN);
    expect(decPreface.root.comment).toBe('ΕΛ: First paragraph.\n\nSecond paragraph.');

    const storedCh1 = db.getGame(tocAfter.items[1].id)!;
    const decCh1 = decodeGame(storedCh1.tokens, storedCh1.comments, storedCh1.fen ?? START_FEN);
    expect(moveTreeSignature(decCh1)).toBe(sigCh1Before);
    expect(decCh1.mainline()[1].comment).toBe('ΕΛ: Solid central claim.');
  });

  it('keeps original text intact when a translation batch fails with HTTP 500', async () => {
    const dir = makeTempDir();
    const store = makeReadyConfigStore(dir);
    const g = parseFirstGame('[Event "Resilience"]\n\n1. e4 e5 {Keep me safe.} *');
    const sigBefore = moveTreeSignature(g);

    vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('server error', { status: 500 }));

    const res = await translateGamesCommentsInPlace(store, [g], 'el');
    expect(res.applied).toBe(0);
    expect(res.rolledBackGames).toBe(0);
    expect(moveTreeSignature(g)).toBe(sigBefore);
    expect(g.mainline()[1].comment).toBe('Keep me safe.');
  });
});

describe('Phase 4 Live-Test Polish: PUA cleanup, strict fullBook filter, Exercise titles, Page Unscrambler & Auto-Skip', () => {
  it('strips PDF PUA dingbats from headers and rejects unplaced/move-number/dingbat fake text sections', () => {
    expect(sanitizePdfHeader('\uF076 Introduction')).toBe('Introduction');
    expect(sanitizePdfHeader('\uE001')).toBe('');
    expect(sanitizePdfHeader('Normal Player')).toBe('Normal Player');

    const paras: BookParagraph[] = [
      heading('\uF076 Preface', 1),
      para('Real prose preface explaining the method of study in clear paragraphs.', 1),
      heading('29.Qh8+!', 2),
      para('29. Qh8+ Kxh8 30. Rh3# unplaced middlegame moves without a diagram.', 2),
      heading('\uF076', 3),
      para('Orphan symbol heading with random fragment text that should never become a chapter.', 3),
      heading('Exercises', 4),
      diagramPara({ placement: '6k1/5ppp/8/8/8/8/5PPP/3R2K1', turn: 'w', label: '1', caption: 'Hamppe - Steinitz, Vienna 1860' }, 4),
    ];

    const res = parseBook(paras, { title: 'Clean Tactical Manual', author: '', fullBook: true });
    // PUA glyphs must never remain in any header
    for (const g of res.games) {
      for (const val of Object.values(g.headers)) {
        expect(/[\uE000-\uF8FF\uFFFD]/.test(val)).toBe(false);
      }
    }
    // Genuine Preface kept cleanly without PUA box
    expect(res.games.some((g) => g.headers.BookKind === 'text' && g.headers.BookChapter === 'Preface')).toBe(true);
    // Fake move-number / unplaced / dingbat text sections MUST be excluded
    expect(res.games.some((g) => (g.headers.BookChapter ?? '').includes('29.Qh8'))).toBe(false);
    expect(res.games.filter((g) => g.headers.BookKind === 'text')).toHaveLength(1);

    // Exercise title must include Exercise number + both players (not just Black's name!)
    const ex = res.games.find((g) => g.headers.BookKind === 'exercise');
    expect(ex).toBeDefined();
    expect(ex!.headers.BookChapter).toContain('1.');
    expect(ex!.headers.BookChapter).toContain('Hamppe');
    expect(ex!.headers.BookChapter).toContain('Steinitz');
  });

  it('strips repeated book title prefixes and PUA glyphs in getBookReaderToc', () => {
    const dir = makeTempDir();
    const db = new GameDatabase(path.join(dir, 'toc-clean.kbdb'), { create: true });
    openDbs.push(db);

    const g1 = parseFirstGame('[Event "Classic Tactics"]\n[BookOrder "1"]\n[BookChapter "Classic Tactics - \uF076 Chapter 1"]\n[BookKind "text"]\n[White "Classic Tactics"]\n[Black "?"]\n\n{Clean prose intro.} *');
    const g2 = new Game('6k1/5ppp/8/8/8/8/5PPP/3R2K1 w - - 0 1');
    g2.headers = { Event: 'Classic Tactics', BookOrder: '2', BookKind: 'exercise', Exercise: '12', White: 'Hamppe', Black: 'Steinitz' };

    for (const g of [g1, g2]) {
      const enc = encodeGame(g);
      db.insertGame({
        headers: g.headers,
        tokens: enc.tokens,
        comments: enc.comments.length ? enc.comments : null,
        plies: g.plyCount(),
        flags: enc.flags,
        fen: g.isStandardStart ? null : g.startFen,
      });
    }

    const lib = makeDbFacade(db, 'toc-db', 'Classic Tactics');
    const toc = getBookReaderToc(lib, 'toc-db');
    expect(toc.items[0].title).toBe('Chapter 1');
    expect(toc.items[1].title).toBe('12. Hamppe - Steinitz');
  });

  it('unscrambles 2-column moveless diagrams with board verification and rejects illegal hallucinations', async () => {
    const dir = makeTempDir();
    const store = makeReadyConfigStore(dir);

    const diagGame = new Game('6k1/5ppp/8/8/8/8/5PPP/3R2K1 w - - 0 1');
    diagGame.headers = { BookOrder: '1', BookChapter: 'Example A', BookKind: 'game', White: 'Example A', Black: '?' };
    diagGame.root.comment = 'Jumbled column fragment: ?d8#';

    const badGame = new Game('6k1/5ppp/8/8/8/8/5PPP/3R2K1 w - - 0 1');
    badGame.headers = { BookOrder: '2', BookChapter: 'Example B', BookKind: 'game', White: 'Example B', Black: '?' };
    badGame.root.comment = 'Second diagram on same page.';

    const paragraphs: BookParagraph[] = [
      diagramPara({ placement: '6k1/5ppp/8/8/8/8/5PPP/3R2K1', turn: 'w' }, 7),
      para('Left column: 1. Rd8# checkmate on the eighth rank.', 7),
      para('Right column: unrelated commentary from another example.', 7),
    ];

    const targets = findUnscrambledDiagramTargets([diagGame, badGame], paragraphs);
    expect(targets).toHaveLength(2);
    expect(targets[0].page).toBe(7);
    expect(targets[0].pageParagraphs.length).toBeGreaterThanOrEqual(1);

    // Direct unit checks: valid vs hallucinated
    expect(parsePageUnscrambleJson('{"unscrambled":[{"gameIdx":0,"movesText":"1. Rd8#"}]}')).toHaveLength(1);
    const badCheck = verifyAndAttachUnscrambledDiagram(badGame, '1. Qa8# Qh7');
    expect(badCheck.attached).toBe(false);
    expect(badGame.root.children.length).toBe(0);

    // End-to-end inside enhanceBookWithAi: attaches legal moves for idx 0, rejects hallucinated idx 1
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () =>
      new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                role: 'assistant',
                content: JSON.stringify({
                  unscrambled: [
                    { gameIdx: 0, movesText: '1. Rd8#', comment: 'Clean back-rank mate.' },
                    { gameIdx: 1, movesText: '1. Qa8#', comment: 'Hallucinated queen.' },
                  ],
                }),
              },
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      ),
    );

    const stats = await enhanceBookWithAi(store, {
      games: [diagGame, badGame],
      paragraphs,
      warnings: [],
      enhance: true,
    });
    expect(stats.aiRepairedMoves).toBe(1);
    expect(diagGame.mainline().map((n) => n.san)).toEqual(['Rd8#']);
    expect(diagGame.root.comment).toBe('Clean back-rank mate.');
    // Hallucinated suggestion rejected cleanly
    expect(badGame.root.children.length).toBe(0);
    expect(badGame.root.comment).toBe('Second diagram on same page.');
  });

  it('auto-skips same-language translation with 0 API calls when >85% of prose already matches targetLang', async () => {
    expect(detectTextLanguage('White controls the center with 1. e4 e5 and develops the knight to f3.')).toBe('en');
    expect(detectTextLanguage('Τα Λευκά ελέγχουν το κέντρο με 1. e4 e5 και αναπτύσσουν τον ίππο.')).toBe('el');
    expect(detectTextLanguage('Белые захватывают центр ходом 1. e4 и быстро развивают фигуры.')).toBe('ru');

    const englishSamples = [
      'White develops the knight to the center and prepares to castle kingside.',
      'After the exchange on d5, Black has a solid position with active bishops.',
      'This move wins a crucial tempo against the enemy queen on the open file.',
      'Instead of retreating, the rook enters the seventh rank with a strong attack.',
    ];
    expect(shouldSkipSameLanguageTranslation(englishSamples, 'en').skip).toBe(true);
    expect(shouldSkipSameLanguageTranslation(englishSamples, 'el').skip).toBe(false);

    const dir = makeTempDir();
    const store = makeReadyConfigStore(dir);
    const games = englishSamples.map(
      (txt, idx) => parseFirstGame(`[Event "En ${idx + 1}"]\n\n{${txt}} 1. e4 e5 *`),
    );
    const fetchSpy = vi.spyOn(globalThis, 'fetch');

    const res = await translateGamesCommentsInPlace(store, games, 'en');
    expect(res.skippedSameLanguage).toBe(true);
    expect(res.applied).toBe(0);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('defaults chat build_repertoire_preview depthMode to standard', () => {
    const registry = createToolRegistry({} as unknown as AssistantServices);
    const tool = registry.get('build_repertoire_preview');
    expect(tool).toBeDefined();
    const props = (tool!.schema.parameters as { properties?: Record<string, { description?: string }> }).properties;
    expect(props?.depthMode?.description).toContain('standard');
  });
});

describe('Phase 4.5: Multimodal Vision, Vision Diagram Recovery, Smart Warning Clustering & Exact Ply Anchoring', () => {
  it('builds multimodal image payloads cleanly for Gemini, OpenAI-compatible, and Anthropic providers', async () => {
    const sampleImg = { mimeType: 'image/png', dataBase64: 'iVBORw0KGgo=' };

    // Direct payload builders
    expect(buildGeminiUserParts('Read board', [sampleImg])).toEqual([
      { text: 'Read board' },
      { inlineData: { mimeType: 'image/png', data: 'iVBORw0KGgo=' } },
    ]);
    expect(buildOpenAiUserContent('Read board', [sampleImg])).toEqual([
      { type: 'text', text: 'Read board' },
      { type: 'image_url', image_url: { url: 'data:image/png;base64,iVBORw0KGgo=' } },
    ]);
    expect(buildOpenAiUserContent('Plain text only')).toBe('Plain text only');
    expect(buildAnthropicUserBlocks('Read board', [sampleImg])).toEqual([
      { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'iVBORw0KGgo=' } },
      { type: 'text', text: 'Read board' },
    ]);

    // Wire-level verification through callLlmProvider
    const sentBodies: Record<string, unknown>[] = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
      sentBodies.push(JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>);
      const u = String(url);
      if (u.includes('generativelanguage')) {
        return new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: '{"ok":1}' }] } }] }), { status: 200 });
      }
      if (u.includes('anthropic')) {
        return new Response(JSON.stringify({ content: [{ type: 'text', text: '{"ok":2}' }] }), { status: 200 });
      }
      if (u.includes('openai')) {
        return new Response(JSON.stringify({ output: [{ type: 'message', content: [{ type: 'output_text', text: '{"ok":3}' }] }] }), { status: 200 });
      }
      return new Response(JSON.stringify({ choices: [{ message: { role: 'assistant', content: '{"ok":4}' } }] }), { status: 200 });
    });

    await callLlmProvider({
      provider: 'gemini',
      model: 'gemini-3.5-flash-lite',
      baseUrl: 'https://generativelanguage.googleapis.com',
      apiKey: 'dummy-gemini-token',
      messages: [{ role: 'user', content: 'Diagram', images: [sampleImg] }],
    });
    await callLlmProvider({
      provider: 'anthropic',
      model: 'claude-haiku-5-5',
      baseUrl: 'https://api.anthropic.com',
      apiKey: 'dummy-anthropic-token',
      messages: [{ role: 'user', content: 'Diagram', images: [sampleImg] }],
    });
    await callLlmProvider({
      provider: 'openai',
      model: 'gpt-6-luna',
      baseUrl: 'https://api.openai.com/v1',
      apiKey: 'dummy-openai-token',
      messages: [{ role: 'user', content: 'Diagram', images: [sampleImg] }],
    });
    await callLlmProvider({
      provider: 'openrouter',
      model: 'google/gemini-3.5-flash-lite',
      baseUrl: 'https://openrouter.ai/api/v1',
      apiKey: 'dummy-openrouter-token',
      messages: [{ role: 'user', content: 'Diagram', images: [sampleImg] }],
    });

    expect(sentBodies).toHaveLength(4);
    const gemContents = sentBodies[0].contents as Array<{ parts: Array<Record<string, unknown>> }>;
    expect(gemContents[0].parts[1]).toEqual({ inlineData: { mimeType: 'image/png', data: 'iVBORw0KGgo=' } });
    const antMsgs = sentBodies[1].messages as Array<{ content: Array<Record<string, unknown>> }>;
    expect(antMsgs[0].content[0]).toEqual({ type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'iVBORw0KGgo=' } });
    const oaiInput = sentBodies[2].input as Array<{ content: Array<Record<string, unknown>> }>;
    expect(oaiInput[0].content[1]).toEqual({ type: 'input_image', image_url: 'data:image/png;base64,iVBORw0KGgo=' });
    const oaiMsgs = sentBodies[3].messages as Array<{ content: Array<Record<string, unknown>> }>;
    expect(oaiMsgs[0].content[1]).toEqual({ type: 'image_url', image_url: { url: 'data:image/png;base64,iVBORw0KGgo=' } });
  });

  it('validates Vision FEN strictly, recovers misread image diagrams, rejects bad FENs, and skips HTTP 400 gracefully', async () => {
    // Placement validity checks
    expect(validChessPlacement('6k1/5ppp/8/8/8/8/5PPP/3R2K1')).toBe(true);
    expect(validChessPlacement('6k1/5ppp/8/8/8/8/5PPP/3R4')).toBe(false); // missing white king
    expect(validChessPlacement('6k1/5ppp/8/8/8/8/5PPP/3RK1K1')).toBe(false); // 2 white kings
    expect(validChessPlacement('P5k1/5ppp/8/8/8/8/5PPP/3R2K1')).toBe(false); // pawn on rank 8
    expect(validChessPlacement('6k1/5pp/8/8/8/8/5PPP/3R2K1')).toBe(false); // rank length != 8

    expect(parseVisionFenJson('{"placement":"6k1/5ppp/8/8/8/8/5PPP/3R2K1","turn":"w"}')).toEqual({
      placement: '6k1/5ppp/8/8/8/8/5PPP/3R2K1',
      turn: 'w',
    });
    expect(parseVisionFenJson('{"placement":"6k1/5ppp/8/8/8/8/5PPP/8","turn":"w"}')).toBeNull();

    // Compact <=256px grayscale PNG encoding helper
    const px = new Uint8Array(320 * 320).fill(180);
    const pngMap = encodeBoardPngs([{ w: 320, h: 320, px }], 256);
    expect(pngMap?.has(0)).toBe(true);
    const pngBuf = pngMap!.get(0)!;
    expect(pngBuf.subarray(0, 4).toString('hex')).toBe('89504e47'); // valid PNG header

    // Local CNN misread White rook on d1 as a knight ("3N2K1"), so 1. Rd8# couldn't play
    const brokenEx = new Game('6k1/5ppp/8/8/8/8/5PPP/3N2K1 w - - 0 1');
    brokenEx.headers = { BookOrder: '1', BookChapter: 'Exercise 1', BookKind: 'exercise', Exercise: '1', White: 'Ex 1', Black: '?' };
    const solPara = para('1. Rd8# checkmate on the back rank.', 5);
    const paras: BookParagraph[] = [
      diagramPara({ id: 0, placement: '6k1/5ppp/8/8/8/8/5PPP/3N2K1', turn: 'w' }, 5),
      solPara,
    ];

    // Wrong Vision FEN (still no rook on d1) must be strictly rejected!
    const badRes = verifyAndApplyVisionFen(brokenEx, { placement: '6k1/5ppp/8/8/8/8/5PPP/3B2K1', turn: 'w' }, [solPara]);
    expect(badRes.applied).toBe(false);
    expect(brokenEx.startFen).toContain('3N2K1');
    expect(brokenEx.root.children.length).toBe(0);

    // End-to-end enhanceBookWithAi Stage 1c recovers the board via Vision LLM + verifies 1. Rd8#
    const dir = makeTempDir();
    const store = makeReadyConfigStore(dir);
    const candidates = findVisionRecoveryCandidates([brokenEx], paras, [], pngMap);
    expect(candidates).toHaveLength(1);
    expect(candidates[0].diagramId).toBe(0);

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (_url, init) => {
      const body = JSON.parse(String(init?.body ?? '{}')) as { messages?: Array<{ content: unknown }> };
      const sys = String(body.messages?.[0]?.content ?? '');
      if (sys.includes('cropped chess book board diagram image')) {
        // Confirm image was actually sent in multimodal payload
        expect(Array.isArray(body.messages?.[1]?.content)).toBe(true);
        return new Response(
          JSON.stringify({
            choices: [{ message: { role: 'assistant', content: '{"placement":"6k1/5ppp/8/8/8/8/5PPP/3R2K1","turn":"w"}' } }],
          }),
          { status: 200 },
        );
      }
      return new Response(JSON.stringify({ choices: [{ message: { role: 'assistant', content: '{}' } }] }), { status: 200 });
    });

    const stats = await enhanceBookWithAi(store, {
      games: [brokenEx],
      paragraphs: paras,
      warnings: [],
      consumedIndices: new Set([1]),
      boardPngs: pngMap,
      enhance: true,
    });
    expect(stats.aiVisionDiagrams).toBe(1);
    expect(stats.aiRepairedMoves).toBe(1);
    expect(brokenEx.startFen).toContain('3R2K1');
    expect(brokenEx.mainline().map((n) => n.san)).toEqual(['Rd8#']);

    // Text-only model rejecting images with HTTP 400 -> graceful skip (does NOT throw!)
    const brokenEx2 = new Game('6k1/5ppp/8/8/8/8/5PPP/3N2K1 w - - 0 1');
    brokenEx2.headers = { BookKind: 'exercise', Exercise: '2' };
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(JSON.stringify({ error: { message: 'Image inputs are not supported by this model' } }), { status: 400 }),
    );
    const skipStats = await enhanceBookWithAi(store, {
      games: [brokenEx2],
      paragraphs: paras,
      warnings: [],
      consumedIndices: new Set([1]),
      boardPngs: pngMap,
      enhance: true,
    });
    expect(skipStats.aiVisionDiagrams).toBe(0);
    expect(brokenEx2.startFen).toContain('3N2K1');
  });

  it('filters harmless prose, clusters same-page warnings, prioritizes PUA figurines, and anchors repairs at the exact ply', async () => {
    const rawWarnings = [
      // Harmless 1-move prose mention: must be filtered out!
      { page: 4, text: 'A better defense is 1.Rfe1' },
      { page: 4, text: 'White threatens 12.Nd5 in this structure.' },
      // 3 overlapping / adjacent warnings on page 12: must cluster into 1 target!
      { page: 12, text: '3. Bc4 Nf6 4. d3 Bc5' },
      { page: 12, text: '3. Bc4 Nf6 4. d3' },
      { page: 12, text: '4. d3 Bc5 5. O-O' },
      // High-priority PUA figurine warning (lost piece letter before c4 / f6)
      { page: 8, text: '3. \uE004c4 \uE005f6 4. d3' },
    ];

    const clusters = filterAndClusterBookWarnings(rawWarnings, 36);
    expect(clusters.some((c) => c.text.includes('A better defense'))).toBe(false);
    expect(clusters.some((c) => c.text.includes('White threatens'))).toBe(false);
    // Page 12 collapsed from 3 warnings into 1 cluster, plus Page 8 PUA cluster = 2 total
    expect(clusters).toHaveLength(2);
    const puaCluster = clusters.find((c) => c.page === 8)!;
    expect(puaCluster.hasPuaGlyphs).toBe(true);
    expect(puaCluster.moveNumber).toBe(3);
    expect(puaCluster.blackToMove).toBe(false);

    // A number before a word is not a move number, a move with a broken piece letter is
    const [prose] = filterAndClusterBookWarnings([{ page: 3, text: '1. The exchange 14.Nf3 Bg7 15.Bc4 wins a pawn' }]);
    expect(prose.moveNumber).toBe(14);
    const [broken] = filterAndClusterBookWarnings([{ page: 3, text: '7.Eb5 a6 8.Ba4 Nf6 9.Nc3' }]);
    expect(broken.moveNumber).toBe(7);

    // Exact ply anchoring on a 5-move game: move 3 warning MUST anchor after 2... Nc6 (NOT at move 5!)
    const fullGame = parseFirstGame('[BookOrder "1"]\n[BookChapter "Italian Study"]\n[BookKind "game"]\n\n1. e4 e5 2. Nf3 Nc6 3. Bb5 a6 4. Ba4 Nf6 5. O-O *');
    const paras: BookParagraph[] = [heading('Italian Study', 8)];
    const anchor = findBestGameAndPlyAnchor([fullGame], paras, puaCluster);
    expect(anchor).not.toBeNull();
    expect(anchor!.gameIdx).toBe(0);
    // Exact FEN after 1. e4 e5 2. Nf3 Nc6 has fullmove 3 and White to move!
    expect(anchor!.anchorFen).toBe(fullGame.mainline()[3].fen);
    expect(anchor!.legalMoves).toContain('Bc4');
    expect(anchor!.anchorMoveLabel).toContain('Nc6');

    // End-to-end Stage 2 decodes the PUA figurine warning and attaches verified variation right at move 3!
    const dir = makeTempDir();
    const store = makeReadyConfigStore(dir);
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (_url, init) => {
      const body = JSON.parse(String(init?.body ?? '{}')) as { messages?: Array<{ content: string }> };
      const usr = JSON.parse(body.messages?.[1]?.content ?? '{}') as { warnings?: Array<{ warningIdx: number; hasPuaGlyphs?: boolean }> };
      const w0 = usr.warnings?.[0];
      expect(w0?.hasPuaGlyphs).toBe(true);
      return new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                role: 'assistant',
                content: JSON.stringify({ repairs: [{ warningIdx: w0?.warningIdx ?? 0, repairedText: '3. Bc4 Nf6 4. d3' }] }),
              },
            },
          ],
        }),
        { status: 200 },
      );
    });

    const stats = await enhanceBookWithAi(store, {
      games: [fullGame],
      paragraphs: paras,
      warnings: [{ page: 8, text: '3. \uE004c4 \uE005f6 4. d3' }],
      enhance: true,
    });
    expect(stats.aiRepairedMoves).toBe(3);
    const afterNc6 = fullGame.mainline()[3];
    expect(afterNc6.children.map((c) => c.san)).toEqual(['Bb5', 'Bc4']);
    expect(afterNc6.children[1].children[0].san).toBe('Nf6');
    expect(afterNc6.children[1].children[0].children[0].san).toBe('d3');
  });
});

describe('Phase 4.5b: 3-Layer Game Part Stitching & Clean Book Titles/Headers', () => {
  it('sanitizes raw noisy PDF/EPUB filenames into clean Title Case book titles', () => {
    expect(sanitizeBookFilenameTitle('example.com_987654_modern-gambit-play-pdf-free.pdf')).toBe('Modern Gambit Play');
    expect(sanitizeBookFilenameTitle('www.books.org-12345678-king_safety_in_the_middlegame_ocr_free.epub')).toBe(
      'King Safety in the Middlegame',
    );
    expect(sanitizeBookFilenameTitle('gm_endgame_strategy_fide_pdf.pdf')).toBe('GM Endgame Strategy FIDE');
    expect(sanitizeBookFilenameTitle('C:\\Downloads\\practical-pawn-structures.pdf')).toBe('Practical Pawn Structures');
  });

  it('keeps book title out of White for chapter sections and prevents duplicated Black names', () => {
    const paras: BookParagraph[] = [
      heading('Preface', 1),
      para('Introduction to classical attacking patterns and dynamic piece play across open files.', 1),
      heading('Modern Gambit Play', 2),
      para('1. e4 e5 2. f4 exf4 3. Nf3 d5 4. exd5 Nf6 5. Bb5+ c6', 2, true),
    ];

    const res = parseBook(paras, { title: 'My Synthetic Study', author: '', fullBook: true });
    for (const g of res.games) {
      // Book title must never sit in White while a chapter name sits in Black
      expect(g.headers.White === 'My Synthetic Study' && Boolean(g.headers.Black && g.headers.Black !== '?')).toBe(false);
    }
    const ch = res.games.find((g) => g.headers.BookChapter === 'Modern Gambit Play');
    expect(ch).toBeDefined();
    expect(ch!.headers.White).toBe('Modern Gambit Play');
    expect(ch!.headers.Black).toBe('');
    expect(ch!.headers.Event).toBe('My Synthetic Study');

    // Split player game with a later diagram position: Black's name must NEVER be duplicated ("Smith - Jones - Jones")
    const splitParas: BookParagraph[] = [
      heading('Game 3', 1),
      heading('Smith - Jones', 1),
      para('1. e4 e5 2. Nf3 Nc6 3. Bb5 a6 4. Ba4 Nf6 5. O-O Be7', 1, true),
      // Diagram from a later position in the game (several moves skipped -> triggers startPart)
      diagramPara({ placement: 'r1bq1rk1/1pp1bppp/p1np1n2/4p3/B3P3/3P1N2/PPP2PPP/RNBQR1K1', turn: 'w' }, 2),
      para('8. c3 O-O 9. Nbd2 Re8 10. Nf1 1-0', 2, true),
    ];
    const splitRes = parseBook(splitParas, { title: 'Game Collection', author: '', fullBook: true });
    for (const g of splitRes.games) {
      expect(g.headers.BookChapter ?? '').not.toMatch(/Jones\s*-\s*Jones/i);
      expect(g.headers.White ?? '').not.toMatch(/Jones\s*-\s*Jones/i);
    }
    expect(splitRes.games.length).toBeGreaterThanOrEqual(2);
    const part2 = splitRes.games[1];
    expect(part2.headers.White).toBe('Smith');
    expect(part2.headers.Black).toBe('Jones');
    expect(part2.headers.BookChapter).toBe('Smith - Jones (Part 2)');
  });

  it('stitches split game parts with exact verification, 1-square OCR tolerance, and rejects invalid bridges', () => {
    // Full line: 1. e4 e5 2. Nf3 Nc6 3. Bb5 a6 4. Ba4 Nf6 5. O-O Be7 6. Re1 b5 7. Bb3 d6
    // Part 1 stops after 3. Bb5 a6
    const p1 = parseFirstGame(
      '[Event "Annotated Games"]\n[White "Alpha"]\n[Black "Beta"]\n[Round "3"]\n[Result "*"]\n\n1. e4 e5 2. Nf3 Nc6 3. Bb5 a6 *',
    );
    // Compute exact FEN after 4. Ba4 Nf6 5. O-O (3 bridge half-moves!)
    const pos = Position.fromFen(p1.mainlineEnd().fen);
    for (const san of ['Ba4', 'Nf6', 'O-O']) {
      const m = pos.parseSan(san)!;
      pos.makeMove(m);
    }
    const p2StartFen = pos.fen();
    const p2 = parseFirstGame(
      `[Event "Annotated Games"]\n[White "Alpha"]\n[Black "Beta"]\n[Round "3.2"]\n[SetUp "1"]\n[FEN "${p2StartFen}"]\n[Result "1-0"]\n\n{Diagram commentary.} 5... Be7! (5... Nxe4 {Open variation.}) 6. Re1 b5 7. Bb3 d6 1-0`,
    );

    const pairs = findSplitGamePairs([p1, p2]);
    expect(pairs).toHaveLength(1);
    expect(pairs[0].part1Idx).toBe(0);
    expect(pairs[0].part2Idx).toBe(1);

    // Invalid bridge moves must be strictly rejected without mutating p1!
    const bad = verifyAndStitchGameParts(p1, p2, '4. Qh5 Nxh5');
    expect(bad.stitched).toBe(false);
    expect(p1.mainline().map((n) => n.san)).toEqual(['e4', 'e5', 'Nf3', 'Nc6', 'Bb5', 'a6']);

    // Valid bridge moves stitch cleanly, preserving variation, comments, NAGs, and inheriting 1-0!
    const ok = verifyAndStitchGameParts(p1, p2, '4. Ba4 Nf6 5. O-O');
    expect(ok).toEqual({ stitched: true, bridgePlies: 3, rewindPlies: 0, ocrToleranceUsed: false });
    expect(p1.headers.Result).toBe('1-0');
    expect(p1.mainline().map((n) => n.san)).toEqual([
      'e4', 'e5', 'Nf3', 'Nc6', 'Bb5', 'a6', 'Ba4', 'Nf6', 'O-O', 'Be7', 'Re1', 'b5', 'Bb3', 'd6',
    ]);
    // Verify variation 5... Nxe4 and root comment survived intact
    const afterCastle = p1.mainline()[8];
    expect(afterCastle.comment).toContain('Diagram commentary.');
    expect(afterCastle.children.map((c) => c.san)).toEqual(['Be7', 'Nxe4']);
    expect(afterCastle.children[0].nags).toContain(1);

    // 1-square OCR tolerance test: remove h7 pawn in Part 2's diagram FEN (1 square diff!), Part 2 moves still legal
    const p1Ocr = parseFirstGame(
      '[Event "Annotated Games"]\n[White "Gamma"]\n[Black "Delta"]\n[Round "4"]\n[Result "*"]\n\n1. e4 e5 2. Nf3 Nc6 3. Bb5 a6 *',
    );
    const ocrFen = p2StartFen.replace('1ppp1ppp/', '1ppp1pp1/');
    expect(placementDiffSquares(p2StartFen.split(' ')[0], ocrFen.split(' ')[0])).toBe(1);
    const p2Ocr = parseFirstGame(
      `[Event "Annotated Games"]\n[White "Gamma"]\n[Black "Delta"]\n[Round "4.2"]\n[SetUp "1"]\n[FEN "${ocrFen}"]\n[Result "0-1"]\n\n5... Be7 6. Re1 b5 0-1`,
    );
    const ocrRes = verifyAndStitchGameParts(p1Ocr, p2Ocr, '4. Ba4 Nf6 5. O-O');
    expect(ocrRes).toEqual({ stitched: true, bridgePlies: 3, rewindPlies: 0, ocrToleranceUsed: true });
    expect(p1Ocr.headers.Result).toBe('0-1');
    expect(p1Ocr.mainline().slice(-3).map((n) => n.san)).toEqual(['Be7', 'Re1', 'b5']);
  });

  it('connects split game parts via Layer 2 Local Reference DB (0 LLM tokens) and Layer 3 AI Bridge + Stage 0 Title', async () => {
    const dir = makeTempDir();
    const refFile = path.join(dir, 'ref.kbdb');
    const refBase = refFile.replace(/\.[^.]+$/, '');
    const refDb = new GameDatabase(refFile, { create: true });
    openDbs.push(refDb);

    // Insert the complete reference game into the indexed local reference DB
    const refFull = parseFirstGame(
      '[Event "Reference Open"]\n[White "Alpha"]\n[Black "Beta"]\n[Result "1-0"]\n\n1. e4 e5 2. Nf3 Nc6 3. Bb5 a6 4. Ba4 Nf6 5. O-O Be7 6. Re1 b5 7. Bb3 d6 1-0',
    );
    const enc = encodeGame(refFull);
    refDb.insertGame({
      headers: refFull.headers,
      tokens: enc.tokens,
      comments: null,
      plies: refFull.plyCount(),
      flags: enc.flags,
      fen: null,
    });
    await rebuildIndex(refDb, refBase, { maxPly: 30 });
    const posIndex = new PositionIndex(refBase);
    openIndexes.push(posIndex);

    const refLib = {
      list: () => [{ id: 'ref-1', name: 'Ref DB', file: refFile, kind: 'user' as const, games: 1, created: Date.now() }],
      handle: () => ({ db: refDb, index: posIndex }),
    } as unknown as Library;

    const p1 = parseFirstGame(
      '[BookOrder "1"]\n[Event "Study"]\n[White "Alpha"]\n[Black "Beta"]\n[Round "3"]\n[Result "*"]\n\n1. e4 e5 2. Nf3 Nc6 3. Bb5 a6 *',
    );
    const midPos = Position.fromFen(p1.mainlineEnd().fen);
    for (const s of ['Ba4', 'Nf6', 'O-O', 'Be7']) midPos.makeMove(midPos.parseSan(s)!);
    const p2 = parseFirstGame(
      `[BookOrder "2"]\n[Event "Study"]\n[White "Alpha"]\n[Black "Beta"]\n[Round "3.2"]\n[SetUp "1"]\n[FEN "${midPos.fen()}"]\n[Result "1-0"]\n\n6. Re1 b5 7. Bb3 d6 1-0`,
    );

    const gamesLayer2 = [p1, p2];
    const mergedRef = stitchSplitGamesWithRefDb(gamesLayer2, refLib);
    expect(mergedRef).toBe(1);
    expect(gamesLayer2).toHaveLength(1);
    expect(gamesLayer2[0].headers.Result).toBe('1-0');
    expect(gamesLayer2[0].mainline().map((n) => n.san)).toEqual([
      'e4', 'e5', 'Nf3', 'Nc6', 'Bb5', 'a6', 'Ba4', 'Nf6', 'O-O', 'Be7', 'Re1', 'b5', 'Bb3', 'd6',
    ]);

    // Layer 3 (AI Bridge Recovery) + Stage 0 (1-shot AI Book Title/Author) when no ref DB matches
    const store = makeReadyConfigStore(dir);
    const aiP1 = parseFirstGame(
      '[BookOrder "1"]\n[Event "raw_file_123"]\n[White "Gamma"]\n[Black "Delta"]\n[Round "5"]\n[Result "*"]\n\n1. d4 d5 2. c4 e6 *',
    );
    const aiMid = Position.fromFen(aiP1.mainlineEnd().fen);
    for (const s of ['Nc3', 'Nf6']) aiMid.makeMove(aiMid.parseSan(s)!);
    const aiP2 = parseFirstGame(
      `[BookOrder "2"]\n[Event "raw_file_123"]\n[White "Gamma"]\n[Black "Delta"]\n[Round "5.2"]\n[SetUp "1"]\n[FEN "${aiMid.fen()}"]\n[Result "1/2-1/2"]\n\n4. Bg5 Be7 1/2-1/2`,
    );

    expect(parseGameBridgesJson('{"bridges":[{"part2Idx":1,"bridgeMoves":"3. Nc3 Nf6"}]}')).toEqual([
      { part2Idx: 1, bridgeMoves: '3. Nc3 Nf6' },
    ]);
    expect(parseBookMetadataJson('{"title":"Classical Queen Structures","author":"Alexei Petrov"}')).toEqual({
      title: 'Classical Queen Structures',
      author: 'Alexei Petrov',
    });

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (_url, init) => {
      const body = JSON.parse(String(init?.body ?? '{}')) as { messages?: Array<{ content: string }> };
      const sys = body.messages?.[0]?.content ?? '';
      let content = '{}';
      if (sys.includes('extract the clean chess book title')) {
        content = JSON.stringify({ title: 'Classical Queen Structures', author: 'Alexei Petrov' });
      } else if (sys.includes('reconnect split annotated chess game fragments')) {
        content = JSON.stringify({ bridges: [{ part2Idx: 1, bridgeMoves: '3. Nc3 Nf6' }] });
      }
      return new Response(JSON.stringify({ choices: [{ message: { role: 'assistant', content } }] }), { status: 200 });
    });

    const aiGames = [aiP1, aiP2];
    const aiStats = await enhanceBookWithAi(store, {
      games: aiGames,
      paragraphs: [
        heading('Classical Queen Structures', 1),
        para('By Alexei Petrov. A synthetic collection of annotated middlegame studies.', 1),
        para('3. Nc3 Nf6 reaches the main tabiya.', 4),
      ],
      warnings: [],
      extractTitle: true,
      enhance: true,
    });
    expect(aiStats.detectedTitle).toBe('Classical Queen Structures');
    expect(aiStats.detectedAuthor).toBe('Alexei Petrov');
    expect(aiStats.mergedParts).toBe(1);
    expect(aiGames).toHaveLength(1);
    expect(aiGames[0].headers.Result).toBe('1/2-1/2');
    expect(aiGames[0].mainline().map((n) => n.san)).toEqual(['d4', 'd5', 'c4', 'e6', 'Nc3', 'Nf6', 'Bg5', 'Be7']);
  });

  it('deterministically extracts Site and Date from the first line of root.comment', () => {
    const g1 = parseFirstGame(
      '[Event "Book"]\n[White "Alpha"]\n[Black "Beta"]\n[Site "?"]\n[Date "????.??.??"]\n\n{North City 1998\n\nSharp tactical battle from the start.} 1. e4 c5 *',
    );
    const r1 = extractMetadataFromRootComment(g1);
    expect(r1).toEqual({ updated: true, site: 'North City', date: '1998.??.??' });
    expect(g1.headers.Site).toBe('North City');
    expect(g1.headers.Date).toBe('1998.??.??');
    expect(g1.root.comment).toBe('Sharp tactical battle from the start.');

    const g2 = parseFirstGame(
      '[Event "Book"]\n[White "Gamma"]\n[Black "Delta"]\n[Site "?"]\n[Date "????.??.??"]\n\n{Weston/Easton 1990} 1. d4 Nf6 *',
    );
    const r2 = extractMetadataFromRootComment(g2);
    expect(r2).toEqual({ updated: true, site: 'Weston/Easton', date: '1990.??.??' });
    expect(g2.headers.Site).toBe('Weston/Easton');
    expect(g2.headers.Date).toBe('1990.??.??');
    expect(g2.root.comment).toBe('');

    // Must not falsely parse chess prose or text chapters
    const g3 = parseFirstGame(
      '[Event "Book"]\n[White "Alpha"]\n[Black "Beta"]\n[Site "?"]\n[Date "????.??.??"]\n\n{Chapter 1 introduces the pawn structure of 1995.} 1. e4 e5 *',
    );
    expect(extractMetadataFromRootComment(g3).updated).toBe(false);
    expect(g3.headers.Site).toBe('?');

    // Season dates like "1998/9" and "EventName, City 1998/9"
    const g4 = parseFirstGame(
      '[Event "Book"]\n[White "Alpha"]\n[Black "Beta"]\n[Site "?"]\n[Date "????.??.??"]\n\n{National Team League 1998/9\n\nCritical attacking example.} 1. e4 e5 *',
    );
    expect(extractMetadataFromRootComment(g4)).toEqual({
      updated: true,
      site: 'National Team League',
      date: '1998.??.??',
    });
    expect(g4.headers.Site).toBe('National Team League');
    expect(g4.headers.Date).toBe('1998.??.??');
    expect(g4.root.comment).toBe('Critical attacking example.');

    const g5 = parseFirstGame(
      '[Event "Book"]\n[White "Gamma"]\n[Black "Delta"]\n[Site "?"]\n[Date "????.??.??"]\n\n{Spring Open, Riverport 1998/9} 1. d4 d5 *',
    );
    expect(extractMetadataFromRootComment(g5)).toEqual({
      updated: true,
      site: 'Spring Open, Riverport',
      date: '1998.??.??',
    });
    expect(g5.root.comment).toBe('');
  });

  it('rewinds drifted OCR tail preserving annotated lines as secondary variation, finds surname matches fast, and supports AI rewindPlies', async () => {
    // 1. Surname extraction
    expect(extractPlayerSurname('J. Mercer')).toBe('Mercer');
    expect(extractPlayerSurname('I. Kovac')).toBe('Kovac');
    expect(extractPlayerSurname('J. van der Berg')).toBe('Berg');
    expect(extractPlayerSurname('Mercer, John')).toBe('Mercer');

    // 2. Direct rewind stitch: Part 1 drifted at move 6 (6. Qe2 {Side line note.} b5) while actual game played 6. Re1 b5 7. Bb3
    const drifted1 = parseFirstGame(
      '[Event "Study"]\n[White "J. Mercer"]\n[Black "I. Kovac"]\n[Round "9"]\n[Result "*"]\n\n1. e4 e5 2. Nf3 Nc6 3. Bb5 a6 4. Ba4 Nf6 5. O-O Be7 6. Qe2 {Interesting side line note.} b5 *',
    );
    const realPos = Position.fromFen(drifted1.mainline()[9].fen); // after 5... Be7
    for (const s of ['Re1', 'b5', 'Bb3']) realPos.makeMove(realPos.parseSan(s)!);
    const part2 = parseFirstGame(
      `[Event "Study"]\n[White "J. Mercer"]\n[Black "I. Kovac"]\n[Round "9.2"]\n[SetUp "1"]\n[FEN "${realPos.fen()}"]\n[Result "1-0"]\n\n7... d6 8. c3 O-O 1-0`,
    );

    const rwRes = verifyAndStitchGameParts(drifted1, part2, '6. Re1 b5 7. Bb3', { rewindPlies: 2 });
    expect(rwRes).toEqual({ stitched: true, bridgePlies: 3, rewindPlies: 2, ocrToleranceUsed: false });
    expect(drifted1.headers.Result).toBe('1-0');
    // Verified bridge + Part 2 MUST be the new mainline (children[0])!
    expect(drifted1.mainline().map((n) => n.san)).toEqual([
      'e4', 'e5', 'Nf3', 'Nc6', 'Bb5', 'a6', 'Ba4', 'Nf6', 'O-O', 'Be7', 'Re1', 'b5', 'Bb3', 'd6', 'c3', 'O-O',
    ]);
    // Displaced annotated tail MUST be preserved cleanly as a secondary variation (children[1])!
    const anchorAfterBe7 = drifted1.mainline()[9];
    expect(anchorAfterBe7.children.map((c) => c.san)).toEqual(['Re1', 'Qe2']);
    expect(anchorAfterBe7.children[1].comment).toContain('Interesting side line note.');
    expect(anchorAfterBe7.children[1].children[0].san).toBe('b5');

    // 3. Fast Layer 2 Player-Surname Lookup + Rewind in SQLite ref DB (0 LLM calls, works even with index: null!)
    const dir = makeTempDir();
    const refFile = path.join(dir, 'surname-ref.kbdb');
    const refDb = new GameDatabase(refFile, { create: true });
    openDbs.push(refDb);
    const realGame = parseFirstGame(
      '[Event "Masters"]\n[White "Mercer, John"]\n[Black "Kovac, Ivan"]\n[Result "1-0"]\n\n1. e4 e5 2. Nf3 Nc6 3. Bb5 a6 4. Ba4 Nf6 5. O-O Be7 6. Re1 b5 7. Bb3 d6 8. c3 O-O 1-0',
    );
    const enc = encodeGame(realGame);
    refDb.insertGame({
      headers: realGame.headers,
      tokens: enc.tokens,
      comments: null,
      plies: realGame.plyCount(),
      flags: enc.flags,
      fen: null,
    });
    // Also test multi-word particle surname ("van der Berg, Jan")
    const particleGame = parseFirstGame(
      '[Event "Masters"]\n[White "van der Berg, Jan"]\n[Black "Kovac, Ivan"]\n[Result "0-1"]\n\n1. d4 d5 2. c4 e6 3. Nc3 Nf6 4. Bg5 Be7 5. e3 O-O 0-1',
    );
    const encW = encodeGame(particleGame);
    refDb.insertGame({
      headers: particleGame.headers,
      tokens: encW.tokens,
      comments: null,
      plies: particleGame.plyCount(),
      flags: encW.flags,
      fen: null,
    });

    const refLib = {
      list: () => [{ id: 'ref-sur', name: 'Ref DB', file: refFile, kind: 'user' as const, games: 2, created: Date.now() }],
      handle: () => ({ db: refDb, index: null }),
    } as unknown as Library;

    const p1Sur = parseFirstGame(
      '[BookOrder "1"]\n[White "J. Mercer"]\n[Black "I. Kovac"]\n[Round "10"]\n[Result "*"]\n\n1. e4 e5 2. Nf3 Nc6 3. Bb5 a6 4. Ba4 Nf6 5. O-O Be7 6. Qe2 {Drifted OCR note.} b5 *',
    );
    const p2Sur = parseFirstGame(
      `[BookOrder "2"]\n[White "J. Mercer"]\n[Black "I. Kovac"]\n[Round "10.2"]\n[SetUp "1"]\n[FEN "${realPos.fen()}"]\n[Result "1-0"]\n\n7... d6 8. c3 O-O 1-0`,
    );
    const surGames = [p1Sur, p2Sur];
    const mergedSur = stitchSplitGamesWithRefDb(surGames, refLib);
    expect(mergedSur).toBe(1);
    expect(surGames).toHaveLength(1);
    expect(surGames[0].headers.Result).toBe('1-0');
    expect(surGames[0].mainline().map((n) => n.san)).toEqual([
      'e4', 'e5', 'Nf3', 'Nc6', 'Bb5', 'a6', 'Ba4', 'Nf6', 'O-O', 'Be7', 'Re1', 'b5', 'Bb3', 'd6', 'c3', 'O-O',
    ]);
    expect(surGames[0].mainline()[9].children.map((c) => c.san)).toEqual(['Re1', 'Qe2']);

    // Multi-word particle surname fallback (*Berg*) also resolves cleanly!
    const bergMid = Position.fromFen(START_FEN);
    for (const s of ['d4', 'd5', 'c4', 'e6', 'Nc3', 'Nf6', 'Bg5']) bergMid.makeMove(bergMid.parseSan(s)!);
    const p1Berg = parseFirstGame(
      '[BookOrder "1"]\n[White "J. van der Berg"]\n[Black "I. Kovac"]\n[Round "11"]\n[Result "*"]\n\n1. d4 d5 2. c4 e6 3. Nf3 Nf6 *',
    );
    const p2Berg = parseFirstGame(
      `[BookOrder "2"]\n[White "J. van der Berg"]\n[Black "I. Kovac"]\n[Round "11.2"]\n[SetUp "1"]\n[FEN "${bergMid.fen()}"]\n[Result "0-1"]\n\n4... Be7 5. e3 O-O 0-1`,
    );
    const bergList = [p1Berg, p2Berg];
    expect(stitchSplitGamesWithRefDb(bergList, refLib)).toBe(1);
    expect(bergList).toHaveLength(1);
    expect(bergList[0].headers.Result).toBe('0-1');

    // 4. Rewind-aware Layer 3 AI Bridge (sends rewindCandidates, accepts rewindPlies: 2)
    const store = makeReadyConfigStore(dir);
    const aiDrift1 = parseFirstGame(
      '[BookOrder "1"]\n[White "PlayerOne"]\n[Black "PlayerTwo"]\n[Round "12"]\n[Result "*"]\n\n1. e4 e5 2. Nf3 Nc6 3. Bb5 a6 4. Ba4 Nf6 5. O-O Be7 6. Qe2 b5 *',
    );
    const aiPart2 = parseFirstGame(
      `[BookOrder "2"]\n[White "PlayerOne"]\n[Black "PlayerTwo"]\n[Round "12.2"]\n[SetUp "1"]\n[FEN "${realPos.fen()}"]\n[Result "1-0"]\n\n7... d6 8. c3 O-O 1-0`,
    );
    expect(buildRewindCandidates(aiDrift1, 4)).toHaveLength(5);
    expect(parseGameBridgesJson('{"bridges":[{"part2Idx":1,"rewindPlies":2,"bridgeMoves":"6. Re1 b5 7. Bb3"}]}')).toEqual([
      { part2Idx: 1, rewindPlies: 2, bridgeMoves: '6. Re1 b5 7. Bb3' },
    ]);

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (_url, init) => {
      const body = JSON.parse(String(init?.body ?? '{}')) as { messages?: Array<{ content: string }> };
      const usr = JSON.parse(body.messages?.[1]?.content ?? '{}') as { pairs?: Array<{ rewindCandidates?: unknown[] }> };
      expect(usr.pairs?.[0]?.rewindCandidates?.length).toBe(7);
      return new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                role: 'assistant',
                content: JSON.stringify({
                  bridges: [{ part2Idx: 1, rewindPlies: 2, bridgeMoves: '6. Re1 b5 7. Bb3' }],
                }),
              },
            },
          ],
        }),
        { status: 200 },
      );
    });

    const aiList = [aiDrift1, aiPart2];
    const aiRes = await enhanceBookWithAi(store, {
      games: aiList,
      paragraphs: [],
      warnings: [],
      enhance: true,
    });
    expect(aiRes.mergedParts).toBe(1);
    expect(aiList).toHaveLength(1);
    expect(aiList[0].headers.Result).toBe('1-0');
    expect(aiList[0].mainline().map((n) => n.san)).toEqual([
      'e4', 'e5', 'Nf3', 'Nc6', 'Bb5', 'a6', 'Ba4', 'Nf6', 'O-O', 'Be7', 'Re1', 'b5', 'Bb3', 'd6', 'c3', 'O-O',
    ]);
    // Bare OCR drift (no comment/variation) was cleanly replaced instead of leaving junk variation
    expect(aiList[0].mainline()[9].children.map((c) => c.san)).toEqual(['Re1']);
  });
});

describe('Phase 4.6: Strict Split Pairs, Move-Focused AI Bridge, Exercise Dedup & Stage 0 OCR Cleaner', () => {
  it('removes duplicated White player names from exercise titles (A - B - A -> A - B)', () => {
    const paras: BookParagraph[] = [
      diagramPara(
        {
          placement: '6k1/5ppp/8/8/8/8/5PPP/3R2K1',
          turn: 'w',
          label: '4',
          caption: 'Alpha - Beta - Alpha',
        },
        1,
      ),
      para('1. Rd8# 1-0', 1, true),
    ];
    const res = parseBook(paras, { title: 'Tactical Drills', author: '', fullBook: true });
    expect(res.games.length).toBeGreaterThanOrEqual(1);
    const ex = res.games[0];
    expect(ex.headers.BookChapter ?? '').not.toMatch(/Alpha\s*-\s*Beta\s*-\s*Alpha/i);
    // Also test explicit White="Alpha - Beta", Black="Alpha" cleanup when parser sets White/Black from caption
    const paras2: BookParagraph[] = [
      diagramPara(
        {
          placement: '6k1/5ppp/8/8/8/8/5PPP/3R2K1',
          turn: 'w',
          label: '4',
          caption: '4. Alpha - Beta - Alpha',
        },
        2,
      ),
      para('1. Rd8# 1-0', 2, true),
    ];
    const res2 = parseBook(paras2, { title: 'Tactical Drills', author: '', fullBook: true });
    expect(res2.games[0].headers.BookChapter ?? '').not.toMatch(/Alpha\s*-\s*Beta\s*-\s*Alpha/i);
  });

  it('rejects false-positive split game pairs for different players or chapter subsections while keeping true splits', () => {
    const mid = Position.fromFen(START_FEN);
    for (const s of ['e4', 'e5', 'Nf3', 'Nc6', 'Bb5', 'a6']) mid.makeMove(mid.parseSan(s)!);
    const midFen = mid.fen();

    // False positive 1: Round 1.3 vs 1.4 with different players
    const sec1 = parseFirstGame(
      '[Event "Book"]\n[White "Alpha"]\n[Black "Beta"]\n[Round "1.3"]\n\n1. e4 e5 2. Nf3 Nc6 *',
    );
    const sec2 = parseFirstGame(
      `[Event "Book"]\n[White "Gamma"]\n[Black "Delta"]\n[Round "1.4"]\n[SetUp "1"]\n[FEN "${midFen}"]\n\n4. Ba4 Nf6 *`,
    );
    expect(findSplitGamePairs([sec1, sec2])).toHaveLength(0);

    // False positive 2: Generic structural titles ("Chapter 1" / "Introduction")
    const ch1 = parseFirstGame(
      '[Event "Book"]\n[White "Chapter 1"]\n[Black "Introduction"]\n[Round "1.1"]\n\n1. e4 e5 2. Nf3 Nc6 *',
    );
    const ch2 = parseFirstGame(
      `[Event "Book"]\n[White "Chapter 1"]\n[Black "Introduction"]\n[Round "1.2"]\n[SetUp "1"]\n[FEN "${midFen}"]\n\n4. Ba4 Nf6 *`,
    );
    expect(findSplitGamePairs([ch1, ch2])).toHaveLength(0);

    // True positive: Same real players + Round 3 -> 3.2 + custom FEN
    const real1 = parseFirstGame(
      '[Event "Book"]\n[White "J. Mercer"]\n[Black "I. Kovac"]\n[Round "3"]\n\n1. e4 e5 2. Nf3 Nc6 *',
    );
    const real2 = parseFirstGame(
      `[Event "Book"]\n[White "J. Mercer"]\n[Black "I. Kovac"]\n[Round "3.2"]\n[SetUp "1"]\n[FEN "${midFen}"]\n\n4. Ba4 Nf6 *`,
    );
    const pairs = findSplitGamePairs([real1, real2]);
    expect(pairs).toHaveLength(1);
    expect(pairs[0].part1Idx).toBe(0);
    expect(pairs[0].part2Idx).toBe(1);
  });

  it('extracts move-bearing bridge lines instead of truncating opening prose for Layer 3 AI Bridge', () => {
    const longProse =
      'This opening structure has been studied for decades by many positional players who focus on long-term pawn balance and careful rook placement across central files. '.repeat(
        6,
      );
    const paras: BookParagraph[] = [
      para(longProse, 10),
      para('The critical sequence continues 14. Bg3 Ng4 15. Be2 Nxf2 before the diagram.', 10),
      para('Later commentary discusses general endgame principles without concrete moves.', 10),
    ];
    const ctx = extractBridgeMoveContext(paras, 10, 14, 16, 400);
    expect(ctx).toContain('14. Bg3 Ng4 15. Be2 Nxf2');
    expect(ctx).not.toContain('studied for decades');
  });

  it('Wave 1: Offline Chapter Endnotes Linker attaches endnotes monotonically onto chapter trees with 0 unplaced & supports AI fallback', async () => {
    const paras: BookParagraph[] = [
      heading('Chapter 1', 1),
      para('1. e4 e5 2. Nf3 Nc6 3. Bb5 a6 4. Ba4 Nf6 5. O-O Be7 6. Re1 b5 7. Bb3 d6 8. c3 O-O 9. h3 Na5 10. Bc2 c5 11. d4 Qc7 12. Nbd2 cxd4', 1, true),
      heading('Notes', 4),
      para('76 6... d6 7. c3 O-O 8. h3', 4),
      para('77 9... h6 10. d4 Re8', 4),
      para('78 10... c6 11. d4 Qc7', 4),
      para('79 Curiously, White has a quiet waiting option here too.', 4),
      para('80 12. d5 Nb7 13. Nbd2', 4),
    ];

    const res = parseBook(paras, { title: 'Opening Manual', author: '', fullBook: true });
    expect(res.stats.unplaced).toBe(0);
    expect(res.games).toHaveLength(1);
    const flat = res.pgn.replace(/\s+/g, ' ');
    // All 4 move-bearing endnotes were spliced onto their exact board-verified nodes!
    expect(flat).toContain('(6... d6 7. c3 O-O 8. h3)');
    expect(flat).toContain('(9... h6 10. d4 Re8)');
    expect(flat).toContain('(10... c6 11. d4 Qc7)');
    expect(flat).toContain('(12. d5 Nb7 13. Nbd2)');
    // Prose-only endnote 79 was attached cleanly as a note comment!
    expect(flat).toContain('[Note 79] Curiously, White has a quiet waiting option here too.');
    // gamePages internal WeakMap populated without polluting PGN headers!
    expect(res.gamePages?.get(res.games[0])).toEqual({ startPage: 1, endPage: 1 });
    expect(res.pgn).not.toContain('[StartPage');
    expect(res.pgn).not.toContain('[EndPage');

    // AI Fallback (Stage 1e): verifies legal endnote links and rejects hallucinated illegal links
    const dir = makeTempDir();
    const store = makeReadyConfigStore(dir);
    const gA = parseFirstGame('[White "Alpha"]\n[Black "Beta"]\n\n1. e4 e5 2. Nf3 Nc6 3. Bb5 a6 4. Ba4 Nf6 *');
    const gB = parseFirstGame('[White "Gamma"]\n[Black "Delta"]\n\n1. d4 d5 2. c4 e6 3. Nc3 Nf6 4. Bg5 Be7 *');
    expect(buildEndnoteChapterMap([gA, gB], [0, 1])).toHaveLength(2);
    expect(parseEndnoteLinksJson('{"links":[{"noteIdx":0,"gameIdx":0,"afterPly":8}]}')).toEqual([
      { noteIdx: 0, gameIdx: 0, afterPly: 8 },
    ]);
    // Direct verifier rejects illegal hallucination
    expect(verifyAndAttachEndnote(gB, 8, '5. Qh8#').attached).toBe(false);

    vi.spyOn(globalThis, 'fetch').mockImplementation(async () =>
      new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                role: 'assistant',
                content: JSON.stringify({
                  links: [
                    { noteIdx: 0, gameIdx: 0, afterPly: 8 },
                    { noteIdx: 1, gameIdx: 1, afterPly: 8 },
                  ],
                }),
              },
            },
          ],
        }),
        { status: 200 },
      ),
    );

    const aiStats = await enhanceBookWithAi(store, {
      games: [gA, gB],
      paragraphs: [],
      warnings: [],
      unlinkedEndnotes: [
        { noteNum: 12, page: 10, text: '5. Qe2 b5 6. Bb3', chapterGameIndices: [0, 1] },
        { noteNum: 13, page: 10, text: '5. Qh8# illegal', chapterGameIndices: [0, 1] },
      ],
      enhance: true,
    });
    expect(aiStats.aiRepairedMoves).toBe(3);
    expect(writeGame(gA).replace(/\s+/g, ' ')).toContain('5. Qe2 b5 6. Bb3');
    expect(writeGame(gB)).not.toContain('Qh8');
  });

  it('Wave 1: unnumbered Black reply after long prose keeps game intact, and Full-Range AI Bridge scans p1EndPage..p2StartPage', async () => {
    // 1. Unnumbered Black reply after full-paragraph prose commentary (dotless style: "4 c3 <prose> Nf6 <prose> 5 d4")
    const paras: BookParagraph[] = [
      heading('Game 1', 1),
      para('1 e4 e5 2 Nf3 Nc6 3 Bb5 a6 4 c3', 1, true),
      para('White prepares to build a broad pawn center with d4, accepting a slight delay in queenside development in order to fight for central space.', 2),
      para('Nf6', 3, true),
      para('Black immediately counterattacks the unprotected central pawn on e4, forcing White to make a concrete decision about the center.', 3),
      para('5 d4 exd4 6 e5 Ne4', 4, true),
    ];
    const parsed = parseBook(paras, { title: 'Annotated Classics', author: '', fullBook: true, bareMin: 3 });
    expect(parsed.games).toHaveLength(1);
    expect(parsed.stats.unplaced).toBe(0);
    expect(parsed.games[0].mainline().map((n) => n.san)).toEqual([
      'e4', 'e5', 'Nf3', 'Nc6', 'Bb5', 'a6', 'c3', 'Nf6', 'd4', 'exd4', 'e5', 'Ne4',
    ]);
    expect(parsed.gamePages?.get(parsed.games[0])).toEqual({ startPage: 1, endPage: 4 });

    // 2. Full-range extractBridgeMoveContext scans 5 pages back (p1EndPage=10 .. p2Page=15), finding bridge moves on page 11!
    const multiPageParas: BookParagraph[] = [
      para('Long strategic commentary on page ten about pawn chains and king safety.', 10),
      para('Hidden bridge line on page eleven: 5. O-O Be7 6. Re1 b5', 11),
      para('More deep positional discussion on page twelve without concrete move numbers.', 12),
      para('Extended explanation on page thirteen about rook lifts and weak dark squares.', 13),
      para('Page fourteen continues the philosophical commentary right before the diagram.', 14),
      para('Diagram commentary on page fifteen: 7. Bb3 d6.', 15),
    ];
    // Old 1-page window (no p1EndPage) would miss page 11; full-range with p1EndPage=10 finds page 11!
    const oldNarrow = extractBridgeMoveContext(multiPageParas, 15, 5, 7, 1800);
    expect(oldNarrow).not.toContain('5. O-O Be7 6. Re1 b5');
    const fullRange = extractBridgeMoveContext(multiPageParas, 15, 5, 7, 1800, 10);
    expect(fullRange).toContain('5. O-O Be7 6. Re1 b5');

    // End-to-end inside enhanceBookWithAi with gamePages WeakMap!
    const dir = makeTempDir();
    const store = makeReadyConfigStore(dir);
    const p1 = parseFirstGame('[BookOrder "1"]\n[White "Mercer"]\n[Black "Kovac"]\n[Round "7"]\n[Result "*"]\n\n1. e4 e5 2. Nf3 Nc6 3. Bb5 a6 4. Ba4 Nf6 *');
    const targetPos = Position.fromFen(p1.mainlineEnd().fen);
    for (const s of ['O-O', 'Be7', 'Re1', 'b5']) targetPos.makeMove(targetPos.parseSan(s)!);
    const p2 = parseFirstGame(
      `[BookOrder "2"]\n[White "Mercer"]\n[Black "Kovac"]\n[Round "7.2"]\n[SetUp "1"]\n[FEN "${targetPos.fen()}"]\n[Result "1-0"]\n\n7. Bb3 d6 1-0`,
    );
    const gp = new WeakMap<Game, { startPage: number; endPage: number }>();
    gp.set(p1, { startPage: 8, endPage: 10 });
    gp.set(p2, { startPage: 15, endPage: 17 });

    let capturedBetween = '';
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (_url, init) => {
      const body = JSON.parse(String(init?.body ?? '{}')) as { messages?: Array<{ content: string }> };
      const usr = JSON.parse(body.messages?.[1]?.content ?? '{}') as { pairs?: Array<{ betweenText?: string }> };
      capturedBetween = usr.pairs?.[0]?.betweenText ?? '';
      return new Response(
        JSON.stringify({
          choices: [{ message: { role: 'assistant', content: JSON.stringify({ bridges: [{ part2Idx: 1, rewindPlies: 0, bridgeMoves: '5. O-O Be7 6. Re1 b5' }] }) } }],
        }),
        { status: 200 },
      );
    });

    const list = [p1, p2];
    const resAi = await enhanceBookWithAi(store, {
      games: list,
      paragraphs: multiPageParas,
      warnings: [],
      gamePages: gp,
      enhance: true,
    });
    expect(capturedBetween).toContain('5. O-O Be7 6. Re1 b5');
    expect(resAi.mergedParts).toBe(1);
    expect(list).toHaveLength(1);
    expect(list[0].mainline().map((n) => n.san)).toEqual([
      'e4', 'e5', 'Nf3', 'Nc6', 'Bb5', 'a6', 'Ba4', 'Nf6', 'O-O', 'Be7', 'Re1', 'b5', 'Bb3', 'd6',
    ]);
    expect(gp.get(list[0])).toEqual({ startPage: 8, endPage: 17 });
  });

  it('Wave 2: fuzzy OCR diagram tolerance (up to 5 squares / color swap) gated by >= 3 legal Part 2 moves & min-diff ref selection', () => {
    // Full line: 1. e4 e5 2. Nf3 Nc6 3. Bb5 a6 4. Ba4 Nf6 5. O-O Be7 6. Re1 b5 7. Bb3 d6 8. c3 O-O
    const makeP1 = () =>
      parseFirstGame('[White "Alpha"]\n[Black "Beta"]\n[Round "9"]\n[Result "*"]\n\n1. e4 e5 2. Nf3 Nc6 3. Bb5 a6 *');

    // Exact FEN after 4. Ba4 Nf6 5. O-O Be7 6. Re1 O-O (6 bridge half-moves; White to move on move 7)
    const exactPos = Position.fromFen(makeP1().mainlineEnd().fen);
    for (const san of ['Ba4', 'Nf6', 'O-O', 'Be7', 'Re1', 'O-O']) exactPos.makeMove(exactPos.parseSan(san)!);
    const exactParts = exactPos.fen().split(' ');
    // Corrupt 4 squares in OCR diagram: drop 3 pawns (a6, h7, h2) AND flip Black queen d8 -> Q (color swap on non-checking square!) -> total diff = 4!
    const noisyPl = exactParts[0]
      .replace('r1bq1rk1', 'r1bQ1rk1')
      .replace('1pppbppp', '1pppbpp1')
      .replace('p1n2n2', '2n2n2')
      .replace('PPPP1PPP', 'PPPP1PP1');
    expect(placementDiffSquares(exactParts[0], noisyPl)).toBe(4);
    const noisyFen = `${noisyPl} ${exactParts.slice(1).join(' ')}`;

    // 1) With 3 consecutive legal Part 2 moves (7. c3 b5 8. Bb3) -> ACCEPTED!
    const p1Ok = makeP1();
    const p2Ok = parseFirstGame(
      `[White "Alpha"]\n[Black "Beta"]\n[Round "9.2"]\n[SetUp "1"]\n[FEN "${noisyFen}"]\n[Result "1-0"]\n\n7. c3 b5 8. Bb3 1-0`,
    );
    const resOk = verifyAndStitchGameParts(p1Ok, p2Ok, '4. Ba4 Nf6 5. O-O Be7 6. Re1 O-O');
    expect(resOk.stitched).toBe(true);
    expect(resOk.ocrToleranceUsed).toBe(true);
    expect(p1Ok.headers.Result).toBe('1-0');
    expect(p1Ok.mainline().map((n) => n.san)).toContain('Bb3');

    // 2) Same diff=4 diagram with only 2 Part 2 moves -> REJECTED (requires >= 3)!
    const p1Short = makeP1();
    const p2Short = parseFirstGame(
      `[White "Alpha"]\n[Black "Beta"]\n[Round "9.2"]\n[SetUp "1"]\n[FEN "${noisyFen}"]\n[Result "*"]\n\n7. c3 b5 *`,
    );
    expect(verifyAndStitchGameParts(p1Short, p2Short, '4. Ba4 Nf6 5. O-O Be7 6. Re1 O-O').stitched).toBe(false);

    // 3) diff = 6 (> 5) -> REJECTED even with 3 legal moves!
    const tooNoisyPl = noisyPl.replace('PPPP1PP1', '1PPP1P2');
    expect(placementDiffSquares(exactParts[0], tooNoisyPl)).toBe(6);
    const p2Six = parseFirstGame(
      `[White "Alpha"]\n[Black "Beta"]\n[Round "9.2"]\n[SetUp "1"]\n[FEN "${tooNoisyPl} ${exactParts.slice(1).join(' ')}"]\n[Result "*"]\n\n7. c3 b5 8. Bb3 *`,
    );
    expect(verifyAndStitchGameParts(makeP1(), p2Six, '4. Ba4 Nf6 5. O-O Be7 6. Re1 O-O').stitched).toBe(false);

    // 4) Layer 2 RefDB min-diff ply selection: noisy diagram (diff=2 at exact ply 12 after 6...O-O, diff=4 at earlier ply)
    // picks exact ply 12 (diff=2) rather than an earlier noisy ply!
    const diff2Pl = exactParts[0].replace('1pppbppp', '1pppbpp1').replace('PPPP1PPP', 'PPPP1PP1');
    expect(placementDiffSquares(exactParts[0], diff2Pl)).toBe(2);
    const refFull = parseFirstGame(
      '[White "Alpha"]\n[Black "Beta"]\n\n1. e4 e5 2. Nf3 Nc6 3. Bb5 a6 4. Ba4 Nf6 5. O-O Be7 6. Re1 O-O 7. c3 b5 8. Bb3 d6 1-0',
    );
    const enc = encodeGame(refFull);
    const fakeLib = {
      list: () => [{ id: 'ref1', name: 'Ref', file: 'ref.kbdb', games: 1, indexed: true, origin: 'pgn' }],
      handle: () => ({
        db: {
          search: () => [1],
          getGame: () => ({ tokens: enc.tokens, comments: enc.comments, fen: START_FEN }),
        },
        index: null,
      }),
    } as unknown as Library;

    const p1Ref = makeP1();
    const p2Ref = parseFirstGame(
      `[White "Alpha"]\n[Black "Beta"]\n[Round "9.2"]\n[SetUp "1"]\n[FEN "${diff2Pl} ${exactParts.slice(1).join(' ')}"]\n[Result "1-0"]\n\n7. c3 b5 8. Bb3 d6 1-0`,
    );
    const refList = [p1Ref, p2Ref];
    const merged = stitchSplitGamesWithRefDb(refList, fakeLib);
    expect(merged).toBe(1);
    expect(refList).toHaveLength(1);
    expect(refList[0].mainline().map((n) => n.san)).toEqual([
      'e4', 'e5', 'Nf3', 'Nc6', 'Bb5', 'a6', 'Ba4', 'Nf6', 'O-O', 'Be7', 'Re1', 'O-O', 'c3', 'b5', 'Bb3', 'd6',
    ]);
  });

  it('Wave 3: findSplitGamePairs skips checkmated/finished games, and RefDB stitch handles lookahead > 20 and Q<->q color-swap pairs', () => {
    // 1) Game finished in checkmate (#) or explicit Result must NEVER be paired as Part 1
    const mateGame = parseFirstGame(
      '[White "North"]\n[Black "South"]\n[Round "4"]\n[Result "*"]\n\n1. e4 e5 2. Qh5 Nc6 3. Bc4 Nf6 4. Qxf7# *',
    );
    const finishedGame = parseFirstGame(
      '[White "East"]\n[Black "West"]\n[Round "5"]\n[Result "1-0"]\n\n1. e4 e5 2. Nf3 Nc6 3. Bb5 a6 1-0',
    );
    const nextDiag1 = parseFirstGame(
      '[White "North"]\n[Black "South"]\n[Round "4.2"]\n[SetUp "1"]\n[FEN "r1bqkb1r/pppp1Qpp/2n2n2/4p3/2B1P3/8/PPPP1PPP/RNB1K1NR b KQkq - 0 4"]\n[Result "1-0"]\n\n*',
    );
    const nextDiag2 = parseFirstGame(
      '[White "East"]\n[Black "West"]\n[Round "5.2"]\n[SetUp "1"]\n[FEN "r1bqkbnr/1ppp1ppp/p1n5/1B2p3/4P3/5N2/PPPP1PPP/RNBQK2R w KQkq - 0 4"]\n[Result "1-0"]\n\n4. Ba4 Nf6 1-0',
    );
    expect(findSplitGamePairs([mateGame, nextDiag1])).toHaveLength(0);
    expect(findSplitGamePairs([finishedGame, nextDiag2])).toHaveLength(0);

    // 2) RefDB stitch across 24 half-moves lookahead (cut at move 3, Part 2 starts at move 15!) + 2 case-swaps (Q<->q & R<->r) + 4 dropped pawns (diff = 6)
    const longLine = [
      'e4', 'e5', 'Nf3', 'Nc6', 'Bb5', 'a6',
      'Ba4', 'Nf6', 'O-O', 'Be7', 'Re1', 'b5', 'Bb3', 'd6', 'c3', 'O-O',
      'h3', 'Na5', 'Bc2', 'c5', 'd4', 'Qc7', 'Nbd2', 'cxd4', 'cxd4', 'Nc6',
      'Nb3', 'a5', 'Be3', 'a4',
      'Nbd2', 'Bd7', 'Rc1', 'Rfc8',
    ];
    const refLong = parseFirstGame(
      `[White "North"]\n[Black "South"]\n\n1. e4 e5 2. Nf3 Nc6 3. Bb5 a6 4. Ba4 Nf6 5. O-O Be7 6. Re1 b5 7. Bb3 d6 8. c3 O-O 9. h3 Na5 10. Bc2 c5 11. d4 Qc7 12. Nbd2 cxd4 13. cxd4 Nc6 14. Nb3 a5 15. Be3 a4 16. Nbd2 Bd7 17. Rc1 Rfc8 1-0`,
    );
    const p1Early = parseFirstGame(
      '[White "North"]\n[Black "South"]\n[Round "12"]\n[Result "*"]\n\n1. e4 e5 2. Nf3 Nc6 3. Bb5 a6 *',
    );
    // Exact position after 15... a4 (30 plies total -> 24 half-moves bridge from ply 6!)
    const posAt15 = Position.fromFen(START_FEN);
    for (const san of longLine.slice(0, 30)) posAt15.makeMove(posAt15.parseSan(san)!);
    const exact15Parts = posAt15.fen().split(' ');
    // Corrupt 6 squares: 2 pure case-swaps (a8 r->R, c7 q->Q, non-checking!) + 4 dropped pawns (g7, h7, h3, g2)
    const rows15 = exact15Parts[0].split('/');
    const swapPl = [
      rows15[0].replace(/^r/, 'R'),
      rows15[1].replace('q', 'Q').replace('ppp', 'p2'),
      rows15[2],
      rows15[3],
      rows15[4],
      rows15[5].replace(/P$/, '1'),
      rows15[6].replace('PP1', 'P2'),
      rows15[7],
    ]
      .map((r) => r.replace(/(\d)(\d)/g, (_, a: string, b: string) => String(Number(a) + Number(b))))
      .join('/');
    expect(placementDiffSquares(exact15Parts[0], swapPl)).toBe(6);

    const p2Late = parseFirstGame(
      `[White "North"]\n[Black "South"]\n[Round "12.2"]\n[SetUp "1"]\n[FEN "${swapPl} ${exact15Parts.slice(1).join(' ')}"]\n[Result "1-0"]\n\n16. Nbd2 Bd7 17. Rc1 Rfc8 1-0`,
    );
    const encLong = encodeGame(refLong);
    const fakeLib2 = {
      list: () => [{ id: 'ref2', name: 'Ref2', file: 'ref2.kbdb', games: 1, indexed: true, origin: 'pgn' }],
      handle: () => ({
        db: {
          search: () => [1],
          getGame: () => ({ tokens: encLong.tokens, comments: encLong.comments, fen: START_FEN }),
        },
        index: null,
      }),
    } as unknown as Library;

    const list2 = [p1Early, p2Late];
    const merged2 = stitchSplitGamesWithRefDb(list2, fakeLib2);
    expect(merged2).toBe(1);
    expect(list2).toHaveLength(1);
    expect(list2[0].headers.Result).toBe('1-0');
    expect(list2[0].mainline().map((n) => n.san)).toEqual(longLine);
  });

  it('Wave 4: findSplitGamePairs matches combined White fallback header, and RefDB stitches 1-move middle part with 1-move diagram offset', () => {
    // 1) Defensive fallback in findSplitGamePairs: Part 2 lost Black ("White: 13. Alpha - Beta", "Black: ''")
    const p1Fb = parseFirstGame(
      '[White "Alpha"]\n[Black "Beta"]\n[Round "13"]\n[Result "*"]\n\n1. e4 e5 2. Nf3 Nc6 3. Bb5 a6 *',
    );
    const p2Fb = parseFirstGame(
      '[White "13. Alpha - Beta"]\n[Black ""]\n[Round "13.2"]\n[SetUp "1"]\n[FEN "r1bqk2r/1pppbppp/p1n2n2/4p3/B3P3/5N2/PPPP1PPP/RNBQ1RK1 w kq - 2 6"]\n[Result "1-0"]\n\n6. Re1 b5 7. Bb3 1-0',
    );
    const fbPairs = findSplitGamePairs([p1Fb, p2Fb]);
    expect(fbPairs).toHaveLength(1);
    expect(fbPairs[0].part1Idx).toBe(0);
    expect(fbPairs[0].part2Idx).toBe(1);

    // 2) 3-part split (19, 19.2, 19.3) where middle 19.2 has ONLY 1 mainline move (6... O-O) plus a root variation,
    // and its diagram shows the position 1 move BEFORE (before 6. Re1 -> diff === 2 from actual ply after 6. Re1!).
    const fullSans = ['e4', 'e5', 'Nf3', 'Nc6', 'Bb5', 'a6', 'Ba4', 'Nf6', 'O-O', 'Be7', 'Re1', 'O-O', 'c3', 'b5', 'Bb3', 'd6'];
    const refGame = parseFirstGame(
      '[White "Alpha"]\n[Black "Beta"]\n\n1. e4 e5 2. Nf3 Nc6 3. Bb5 a6 4. Ba4 Nf6 5. O-O Be7 6. Re1 O-O 7. c3 b5 8. Bb3 d6 1-0',
    );
    const posBeforeRe1 = Position.fromFen(START_FEN);
    for (const s of fullSans.slice(0, 10)) posBeforeRe1.makeMove(posBeforeRe1.parseSan(s)!);
    const posAfterRe1 = posBeforeRe1.clone();
    posAfterRe1.makeMove(posAfterRe1.parseSan('Re1')!);
    const posAfterC3 = posAfterRe1.clone();
    for (const s of ['O-O', 'c3']) posAfterC3.makeMove(posAfterC3.parseSan(s)!);

    // Diagram of 19.2 has placement BEFORE 6. Re1 (diff = 2 from after 6. Re1!) but turn = b (from 6... O-O)
    const diag19_2Fen = `${posBeforeRe1.fen().split(' ')[0]} b kq - 1 6`;
    expect(placementDiffSquares(posAfterRe1.fen().split(' ')[0], posBeforeRe1.fen().split(' ')[0])).toBe(2);

    const g19_1 = parseFirstGame(
      '[White "Alpha"]\n[Black "Beta"]\n[Round "19"]\n[Result "*"]\n\n1. e4 e5 2. Nf3 Nc6 3. Bb5 a6 *',
    );
    const g19_2 = parseFirstGame(
      `[White "Alpha"]\n[Black "Beta"]\n[Round "19.2"]\n[SetUp "1"]\n[FEN "${diag19_2Fen}"]\n[Result "*"]\n\n6... O-O (6... b5) *`,
    );
    const g19_3 = parseFirstGame(
      `[White "Alpha"]\n[Black "Beta"]\n[Round "19.3"]\n[SetUp "1"]\n[FEN "${posAfterC3.fen()}"]\n[Result "1-0"]\n\n7... b5 8. Bb3 d6 1-0`,
    );

    // Negative guard: WITHOUT RefDB trust (default verifyAndStitchGameParts), diff=2 with 1 mainline move is still rejected!
    expect(verifyAndStitchGameParts(parseFirstGame('[White "Alpha"]\n[Black "Beta"]\n\n1. e4 e5 2. Nf3 Nc6 3. Bb5 a6 *'), g19_2, '4. Ba4 Nf6 5. O-O Be7 6. Re1').stitched).toBe(false);

    // Positive: WITH RefDB match (1-move offset + refNextMove confirmed), all 3 parts (19 + 19.2 + 19.3) merge into 1 complete game!
    const enc = encodeGame(refGame);
    const fakeLib = {
      list: () => [{ id: 'ref19', name: 'Ref19', file: 'ref19.kbdb', games: 1, indexed: true, origin: 'pgn' }],
      handle: () => ({
        db: {
          search: () => [1],
          getGame: () => ({ tokens: enc.tokens, comments: enc.comments, fen: START_FEN }),
        },
        index: null,
      }),
    } as unknown as Library;

    const parts = [g19_1, g19_2, g19_3];
    const merged = stitchSplitGamesWithRefDb(parts, fakeLib);
    expect(merged).toBe(2);
    expect(parts).toHaveLength(1);
    expect(parts[0].headers.Result).toBe('1-0');
    expect(parts[0].mainline().map((n) => n.san)).toEqual(fullSans);
  });

  it('Wave 5: RefDB transliteration 4-char prefix fallback, rewind 10-12 plies, and custom FEN startFullmove=1 split recovery', () => {
    // 1) Fuzzy surname / Levenshtein helpers
    expect(levenshteinDistance('varnishchuk', 'varnischuk')).toBe(1);
    expect(surnamesFuzzyMatch('A. Varnishchuk', 'Varnischuk, Alex')).toBe(true);
    expect(surnamesFuzzyMatch('B. Sokolinyh', 'Sokolinykh, Boris')).toBe(true);
    expect(surnamesFuzzyMatch('Mercer', 'Kovac')).toBe(false);

    // 2) findSplitGamePairs includes same-player custom FEN part2 with startFullmove === 1 (both Round N.2 and consecutive Round "?")
    const fullSans = ['e4', 'e5', 'Nf3', 'Nc6', 'Bb5', 'a6', 'Ba4', 'Nf6', 'O-O', 'Be7', 'Re1', 'b5', 'Bb3', 'd6', 'c3', 'O-O'];
    const posAfterBe7 = Position.fromFen(START_FEN);
    for (const s of fullSans.slice(0, 10)) posAfterBe7.makeMove(posAfterBe7.parseSan(s)!);
    // Custom FEN with startFullmove === 1 ("w - - 0 1")
    const part2FenW1 = `${posAfterBe7.fen().split(' ')[0]} w kq - 0 1`;

    // Part 1 plays 4 correct plies (1.e4 e5 2.Nf3 Nc6) then drifts 10 wrong plies (requires rewind = 10 > old limit 8!)
    const p1Drift = parseFirstGame(
      '[White "A. Varnishchuk"]\n[Black "B. Sokolinyh"]\n[Round "10"]\n[Result "*"]\n\n1. e4 e5 2. Nf3 Nc6 3. Bc4 Bc5 4. c3 Nf6 5. d3 d6 6. O-O O-O 7. h3 h6 *',
    );
    const p2Start1 = parseFirstGame(
      `[White "A. Varnishchuk"]\n[Black "B. Sokolinyh"]\n[Round "10.2"]\n[SetUp "1"]\n[FEN "${part2FenW1}"]\n[Result "1-0"]\n\n1. Re1 b5 2. Bb3 d6 3. c3 O-O 1-0`,
    );
    const p2NoRound = parseFirstGame(
      `[White "A. Varnishchuk"]\n[Black "B. Sokolinyh"]\n[Round "?"]\n[SetUp "1"]\n[FEN "${part2FenW1}"]\n[Result "1-0"]\n\n1. Re1 b5 2. Bb3 d6 3. c3 O-O 1-0`,
    );

    expect(findSplitGamePairs([p1Drift, p2Start1])).toHaveLength(1);
    expect(findSplitGamePairs([p1Drift, p2NoRound])).toHaveLength(1);

    // 3) stitchSplitGamesWithRefDb: exact & *sur* search return 0 hits due to transliteration ("Varnishchuk" vs "Varnischuk",
    // "Sokolinyh" vs "Sokolinykh"), falls back to 4-char prefix ("Varn" / "Soko"), filters out non-matching distractor row,
    // rewinds 10 plies, and stitches custom FEN w@1 cleanly into 1 full game!
    const refTrue = parseFirstGame(
      '[White "Varnischuk, Alex"]\n[Black "Sokolinykh, Boris"]\n\n1. e4 e5 2. Nf3 Nc6 3. Bb5 a6 4. Ba4 Nf6 5. O-O Be7 6. Re1 b5 7. Bb3 d6 8. c3 O-O 1-0',
    );
    const refOther = parseFirstGame(
      '[White "Varner, Tom"]\n[Black "Sokolov, Ivan"]\n\n1. d4 d5 2. c4 e6 3. Nc3 Nf6 1-0',
    );
    const encTrue = encodeGame(refTrue);
    const encOther = encodeGame(refOther);
    const queries: Array<{ white?: string; black?: string }> = [];
    const fakeLib = {
      list: () => [{ id: 'refT', name: 'RefT', file: 'refT.kbdb', games: 2, indexed: true, origin: 'pgn' }],
      handle: () => ({
        db: {
          search: (q: { white?: string; black?: string }) => {
            queries.push(q);
            if (q.white === 'Varn' && q.black === 'Soko') return [101, 102];
            return [];
          },
          rows: (ids: number[]) =>
            ids.map((id) =>
              id === 101
                ? { id: 101, white: 'Varner, Tom', black: 'Sokolov, Ivan' }
                : { id: 102, white: 'Varnischuk, Alex', black: 'Sokolinykh, Boris' },
            ),
          getGame: (id: number) =>
            id === 101
              ? { tokens: encOther.tokens, comments: encOther.comments, fen: START_FEN, headers: refOther.headers }
              : { tokens: encTrue.tokens, comments: encTrue.comments, fen: START_FEN, headers: refTrue.headers },
        },
        index: null,
      }),
    } as unknown as Library;

    const list = [p1Drift, p2Start1];
    const merged = stitchSplitGamesWithRefDb(list, fakeLib);
    expect(merged).toBe(1);
    expect(list).toHaveLength(1);
    expect(list[0].headers.Result).toBe('1-0');
    expect(list[0].mainline().map((n) => n.san)).toEqual(fullSans);
    expect(queries.some((q) => q.white === 'Varn' && q.black === 'Soko')).toBe(true);
  });

  it('Wave 6: repairSingleMoveOcrWithRefDb fixes isolated 1-move OCR errors & null moves, and full rewind stitches drifted p1 past move 20', () => {
    // 1) Isolated 1-move OCR error ("6.Qe2" instead of "6.Re1") after >= 8 matching plies, with >= 2 consecutive
    // reconnecting moves ("6...b5 7.Bb3 d6 8.c3 O-O"), preserving comments, NAGs, and variations!
    const fullSans = ['e4', 'e5', 'Nf3', 'Nc6', 'Bb5', 'a6', 'Ba4', 'Nf6', 'O-O', 'Be7', 'Re1', 'b5', 'Bb3', 'd6', 'c3', 'O-O'];
    const refGame = parseFirstGame(
      '[White "Mercer, John"]\n[Black "Kovac, Paul"]\n\n1. e4 e5 2. Nf3 Nc6 3. Bb5 a6 4. Ba4 Nf6 5. O-O Be7 6. Re1 b5 7. Bb3 d6 8. c3 O-O 1-0',
    );
    const ocrBugGame = parseFirstGame(
      '[White "J. Mercer"]\n[Black "P. Kovac"]\n[Result "1-0"]\n\n1. e4 e5 2. Nf3 Nc6 3. Bb5 a6 4. Ba4 Nf6 5. O-O Be7 (5... b5 6. Bb3 Be7) 6. Qe2! {Key rook move.} b5 7. Bb3 d6 8. c3 O-O 1-0',
    );
    const nullMoveBugGame = parseFirstGame(
      '[White "J. Mercer"]\n[Black "P. Kovac"]\n[Result "1-0"]\n\n1. e4 e5 2. Nf3 Nc6 3. Bb5 a6 4. Ba4 Nf6 5. O-O Be7 6. -- b5 7. Bb3 d6 8. c3 O-O 1-0',
    );
    // Negative: intentional deviation ("6.d3 d6 7.c3 O-O 8.Nbd2") that does NOT reconnect to refGame ("6...b5 7.Bb3")
    const intentionalGame = parseFirstGame(
      '[White "J. Mercer"]\n[Black "P. Kovac"]\n[Result "*"]\n\n1. e4 e5 2. Nf3 Nc6 3. Bb5 a6 4. Ba4 Nf6 5. O-O Be7 6. d3 d6 7. c3 O-O 8. Nbd2 *',
    );

    const encRef = encodeGame(refGame);
    const fakeLib = {
      list: () => [{ id: 'ref6', name: 'Ref6', file: 'ref6.kbdb', games: 1, indexed: true, origin: 'pgn' }],
      handle: () => ({
        db: {
          search: () => [1],
          getGame: () => ({ tokens: encRef.tokens, comments: encRef.comments, fen: START_FEN, headers: refGame.headers }),
        },
        index: null,
      }),
    } as unknown as Library;

    const fixedCount = repairSingleMoveOcrWithRefDb([ocrBugGame, nullMoveBugGame, intentionalGame], fakeLib);
    expect(fixedCount).toBe(2);
    expect(ocrBugGame.mainline().map((n) => n.san)).toEqual(fullSans);
    expect(nullMoveBugGame.mainline().map((n) => n.san)).toEqual(fullSans);
    // Comments, NAGs, and earlier variation stay 100% intact
    expect(ocrBugGame.mainline()[10].comment).toContain('Key rook move.');
    expect(ocrBugGame.mainline()[10].nags).toContain(1);
    expect(ocrBugGame.mainline()[8].children.length).toBe(2);
    // Intentional non-reconnecting line stays completely untouched
    expect(intentionalGame.mainline().map((n) => n.san)).toEqual([
      'e4', 'e5', 'Nf3', 'Nc6', 'Bb5', 'a6', 'Ba4', 'Nf6', 'O-O', 'Be7', 'd3', 'd6', 'c3', 'O-O', 'Nbd2',
    ]);

    // 2) Full rewind (> 12 plies) + findSplitGamePairs when p1 was hijacked up to move 16 while p2 starts at move 7
    const longRefSans = [
      'e4', 'e5', 'Nf3', 'Nc6', 'Bb5', 'a6', 'Ba4', 'Nf6', 'O-O', 'Be7',
      'Re1', 'b5', 'Bb3', 'd6', 'c3', 'O-O', 'h3', 'Na5', 'Bc2', 'c5',
    ];
    const longRef = parseFirstGame(
      '[White "Mercer, John"]\n[Black "Kovac, Paul"]\n\n1. e4 e5 2. Nf3 Nc6 3. Bb5 a6 4. Ba4 Nf6 5. O-O Be7 6. Re1 b5 7. Bb3 d6 8. c3 O-O 9. h3 Na5 10. Bc2 c5 1-0',
    );
    const encLong = encodeGame(longRef);
    const fakeLibLong = {
      list: () => [{ id: 'refLong6', name: 'RefLong6', file: 'refLong6.kbdb', games: 1, indexed: true, origin: 'pgn' }],
      handle: () => ({
        db: {
          search: () => [1],
          getGame: () => ({ tokens: encLong.tokens, comments: encLong.comments, fen: START_FEN, headers: longRef.headers }),
        },
        index: null,
      }),
    } as unknown as Library;

    // p1 matches for 10 plies (1.e4..5...Be7), then gets hijacked for 20 wrong plies up to move 15 (with comment)
    const p1Hijacked = parseFirstGame(
      '[White "J. Mercer"]\n[Black "P. Kovac"]\n[Round "7"]\n[Result "*"]\n\n1. e4 e5 2. Nf3 Nc6 3. Bb5 a6 4. Ba4 Nf6 5. O-O Be7 6. d3 {Embedded example.} d6 7. c3 O-O 8. Nbd2 b5 9. Bc2 Re8 10. Re1 Bf8 11. Nf1 h6 12. Ng3 g6 13. h3 Bg7 14. a4 Bb7 15. Be3 Qd7 *',
    );
    const posBeforeBb3 = Position.fromFen(START_FEN);
    for (const s of longRefSans.slice(0, 12)) posBeforeBb3.makeMove(posBeforeBb3.parseSan(s)!);
    // p2 continues from move 7 (7 < endFullmove 15 - 4 = 11!)
    const p2At7 = parseFirstGame(
      `[White "J. Mercer"]\n[Black "P. Kovac"]\n[Round "7.2"]\n[SetUp "1"]\n[FEN "${posBeforeBb3.fen()}"]\n[Result "1-0"]\n\n7. Bb3 d6 8. c3 O-O 9. h3 Na5 10. Bc2 c5 1-0`,
    );

    expect(findSplitGamePairs([p1Hijacked, p2At7])).toHaveLength(1);
    const listLong = [p1Hijacked, p2At7];
    const mergedLong = stitchSplitGamesWithRefDb(listLong, fakeLibLong);
    expect(mergedLong).toBe(1);
    expect(listLong).toHaveLength(1);
    expect(listLong[0].headers.Result).toBe('1-0');
    expect(listLong[0].mainline().map((n) => n.san)).toEqual(longRefSans);
    // Displaced commented tail is preserved as a variation on 5...Be7
    const anchor5Be7 = listLong[0].mainline()[9];
    expect(anchor5Be7.children.length).toBe(2);
    expect(anchor5Be7.children[1].comment).toContain('Embedded example.');
  });

  it('Wave 7: stitches a 1-ply standard-start Part 1 ("1.d4") with a >=4-ply custom-FEN Part 2 via RefDB (white, black) match', () => {
    const fullSans = [
      'd4', 'd5', 'c4', 'e6', 'Nc3', 'Nf6', 'Bg5', 'Be7', 'e3', 'O-O',
      'Nf3', 'Nbd7', 'Rc1', 'c6', 'Bd3', 'dxc4', 'Bxc4',
    ];
    const refGame = parseFirstGame(
      '[White "Mercer, A."]\n[Black "Kovac, B."]\n\n1. d4 d5 2. c4 e6 3. Nc3 Nf6 4. Bg5 Be7 5. e3 O-O 6. Nf3 Nbd7 7. Rc1 c6 8. Bd3 dxc4 9. Bxc4 1-0',
    );
    const enc = encodeGame(refGame);
    const fakeLib = {
      list: () => [{ id: 'ref1', name: 'Ref', file: 'ref.kbdb', games: 1, indexed: true, origin: 'pgn' }],
      handle: () => ({
        db: {
          search: () => [1],
          getGame: () => ({ tokens: enc.tokens, comments: enc.comments, fen: START_FEN, headers: refGame.headers }),
        },
        index: null,
      }),
    } as unknown as Library;

    const after5OO = 'rnbq1rk1/ppp1bppp/4pn2/3p2B1/2PP4/2N1P3/PP3PPP/R2QKBNR w KQ - 1 6';
    // 1) Positive: 1-ply Part 1 ("1. d4") + 6-ply Part 2 ("6. Nf3 Nbd7 7. Rc1 c6 8. Bd3 dxc4 9. Bxc4") -> stitched cleanly!
    const p1 = parseFirstGame('[White "Mercer, A."]\n[Black "Kovac, B."]\n[Round "3"]\n[Result "*"]\n\n1. d4 *');
    const p2 = parseFirstGame(
      `[White "Mercer, A."]\n[Black "Kovac, B."]\n[Round "3.2"]\n[SetUp "1"]\n[FEN "${after5OO}"]\n[Result "1-0"]\n\n6. Nf3 Nbd7 7. Rc1 c6 8. Bd3 dxc4 9. Bxc4 1-0`,
    );
    expect(findSplitGamePairs([p1, p2])).toHaveLength(1);
    const list = [p1, p2];
    const merged = stitchSplitGamesWithRefDb(list, fakeLib);
    expect(merged).toBe(1);
    expect(list).toHaveLength(1);
    expect(list[0].headers.Result).toBe('1-0');
    expect(list[0].mainline().map((n) => n.san)).toEqual(fullSans);

    // 2) Negative: 1-ply Part 1 with < 4 plies in Part 2 is NOT paired or stitched
    const p1Short = parseFirstGame('[White "Mercer, A."]\n[Black "Kovac, B."]\n[Round "4"]\n[Result "*"]\n\n1. d4 *');
    const p2Short = parseFirstGame(
      `[White "Mercer, A."]\n[Black "Kovac, B."]\n[Round "4.2"]\n[SetUp "1"]\n[FEN "${after5OO}"]\n[Result "*"]\n\n6. Nf3 Nbd7 7. Rc1 *`,
    );
    expect(findSplitGamePairs([p1Short, p2Short])).toHaveLength(0);

    // 3) Negative: 1-ply Part 1 ("1. e4") does NOT match refGame starting with "1. d4"
    const p1Wrong = parseFirstGame('[White "Mercer, A."]\n[Black "Kovac, B."]\n[Round "5"]\n[Result "*"]\n\n1. e4 *');
    const p2Wrong = parseFirstGame(
      `[White "Mercer, A."]\n[Black "Kovac, B."]\n[Round "5.2"]\n[SetUp "1"]\n[FEN "${after5OO}"]\n[Result "*"]\n\n6. Nf3 Nbd7 7. Rc1 c6 8. Bd3 *`,
    );
    const listWrong = [p1Wrong, p2Wrong];
    expect(stitchSplitGamesWithRefDb(listWrong, fakeLib)).toBe(0);
    expect(listWrong).toHaveLength(2);
  });

  it('Wave 9: stitches custom-FEN middlegame parts (with rewind) and 1-ply Part 2 (diff <= 2) via RefDB, plus strips 2-letter initials in surnames', () => {
    expect(extractPlayerSurname('An.Mercer')).toBe('Mercer');
    expect(extractPlayerSurname('A.Kovac')).toBe('Kovac');
    expect(extractPlayerSurname('Van den Berg')).toBe('Berg');

    const fullSans = [
      'e4', 'e5', 'Nf3', 'Nc6', 'Bb5', 'a6', 'Ba4', 'Nf6', 'O-O', 'Be7',
      'Re1', 'b5', 'Bb3', 'd6', 'c3', 'O-O', 'h3', 'Na5', 'Bc2', 'c5',
    ];
    const refGame = parseFirstGame(
      '[White "Mercer, A."]\n[Black "Kovac, B."]\n\n1. e4 e5 2. Nf3 Nc6 3. Bb5 a6 4. Ba4 Nf6 5. O-O Be7 6. Re1 b5 7. Bb3 d6 8. c3 O-O 9. h3 Na5 10. Bc2 c5 1-0',
    );
    const enc = encodeGame(refGame);
    const fakeLib = {
      list: () => [{ id: 'ref9', name: 'Ref', file: 'ref9.kbdb', games: 1, indexed: true, origin: 'pgn' }],
      handle: () => ({
        db: {
          search: () => [1],
          getGame: () => ({ tokens: enc.tokens, comments: enc.comments, fen: START_FEN, headers: refGame.headers }),
        },
        index: null,
      }),
    } as unknown as Library;

    const fenAt = (plies: number) => {
      const p = Position.fromFen(START_FEN);
      for (const s of fullSans.slice(0, plies)) p.makeMove(p.parseSan(s)!);
      return p.fen();
    };

    // 1) Custom-FEN middlegame Part 1 (starts after 5...Be7, plays 6.Re1 b5 plus 1-ply OCR drift 7.Qe2)
    //    + Part 2 starting after 8...O-O (9.h3 Na5 10.Bc2 c5) -> rewinds 1 ply, bridges 7.Bb3 d6 8.c3 O-O!
    const midStart = fenAt(10);
    const after8OO = fenAt(16);
    const p1Mid = parseFirstGame(
      `[White "An.Mercer"]\n[Black "B.Kovac"]\n[Round "17.1"]\n[SetUp "1"]\n[FEN "${midStart}"]\n[Result "*"]\n\n6. Re1 b5 7. Qe2 *`,
    );
    const p2Mid = parseFirstGame(
      `[White "An.Mercer"]\n[Black "B.Kovac"]\n[Round "17.2"]\n[SetUp "1"]\n[FEN "${after8OO}"]\n[Result "1-0"]\n\n9. h3 Na5 10. Bc2 c5 1-0`,
    );
    expect(findSplitGamePairs([p1Mid, p2Mid])).toHaveLength(1);
    const midList = [p1Mid, p2Mid];
    expect(stitchSplitGamesWithRefDb(midList, fakeLib)).toBe(1);
    expect(midList).toHaveLength(1);
    expect(midList[0].headers.Result).toBe('1-0');
    expect(midList[0].mainline().map((n) => n.san)).toEqual(['Re1', 'b5', 'Bb3', 'd6', 'c3', 'O-O', 'h3', 'Na5', 'Bc2', 'c5']);

    // 2) 1-ply Part 2 with diff === 2 dropped pawns when p1 has >= 6 plies and gamesHaveSamePlayers(p1, p2)
    const after6b5Parts = fenAt(12).split(' ');
    const dropped2Pl = after6b5Parts[0].replace('2ppbppp', '2ppbpp1').replace('PPPP1PPP', 'PPPP1PP1');
    expect(placementDiffSquares(after6b5Parts[0], dropped2Pl)).toBe(2);
    const p1Six = parseFirstGame(
      '[White "An.Mercer"]\n[Black "B.Kovac"]\n[Round "18"]\n[Result "*"]\n\n1. e4 e5 2. Nf3 Nc6 3. Bb5 a6 4. Ba4 Nf6 *',
    );
    const p2OneMove = parseFirstGame(
      `[White "An.Mercer"]\n[Black "B.Kovac"]\n[Round "18.2"]\n[SetUp "1"]\n[FEN "${dropped2Pl} ${after6b5Parts.slice(1).join(' ')}"]\n[Result "*"]\n\n7. Bb3 *`,
    );
    expect(findSplitGamePairs([p1Six, p2OneMove])).toHaveLength(1);
    const oneList = [p1Six, p2OneMove];
    expect(stitchSplitGamesWithRefDb(oneList, fakeLib)).toBe(1);
    expect(oneList).toHaveLength(1);
    expect(oneList[0].mainline().map((n) => n.san)).toEqual([
      'e4', 'e5', 'Nf3', 'Nc6', 'Bb5', 'a6', 'Ba4', 'Nf6', 'O-O', 'Be7', 'Re1', 'b5', 'Bb3',
    ]);
  });

  it('Wave 11: rejects opening chapter and marked thematic headers as players, matches inverted compound surnames, and full-rewinds early transposition splits via RefDB', () => {
    expect(isRealPlayerName('12. Scotch Four Knights')).toBe(false);
    expect(isRealPlayerName('7. The Evans Gambit')).toBe(false);
    expect(isRealPlayerName('▶ 29.4 Italian Game')).toBe(false);
    expect(isRealPlayerName('Από διάγραμμα')).toBe(false);
    expect(isRealPlayerName('Mercer')).toBe(true);

    // Inverted compound surname matching ("Kovac, Novak" vs "Novak-Kovac, Alex")
    expect(surnamesFuzzyMatch('Kovac, Novak', 'Novak-Kovac, Alex')).toBe(true);
    expect(surnamesFuzzyMatch('Mercer', 'Kovac')).toBe(false);

    // Full-rewind stitch when Part 1 shares 4 exact opening plies then diverges early by OCR transposition
    const refGame = parseFirstGame(
      '[White "Mercer, A."]\n[Black "Novak-Kovac, B."]\n\n1. d4 Nf6 2. c4 e6 3. Nf3 b6 4. g3 Bb7 5. Bg2 Bb4+ 6. Bd2 Bxd2+ 7. Nbxd2 O-O 8. O-O c5 9. dxc5 bxc5 10. Qc2 Nc6 11. Rfd1 Qb6 12. a3 Rab8 13. Rab1 Rfc8 14. e4 e5 1-0',
    );
    const enc = encodeGame(refGame);
    const fakeLib = {
      list: () => [{ id: 'ref11', name: 'Ref', file: 'ref11.kbdb', games: 1, indexed: true, origin: 'pgn' }],
      handle: () => ({
        db: {
          search: () => [1],
          getGame: () => ({ tokens: enc.tokens, comments: enc.comments, fen: START_FEN, headers: refGame.headers }),
        },
        index: null,
      }),
    } as unknown as Library;

    const pRef = Position.fromFen(START_FEN);
    for (const s of ['d4', 'Nf6', 'c4', 'e6', 'Nf3', 'b6', 'g3', 'Bb7', 'Bg2', 'Bb4+', 'Bd2', 'Bxd2+', 'Nbxd2', 'O-O', 'O-O', 'c5', 'dxc5', 'bxc5', 'Qc2', 'Nc6', 'Rfd1', 'Qb6', 'a3', 'Rab8']) {
      pRef.makeMove(pRef.parseSan(s)!);
    }
    const after12Rab8 = pRef.fen();

    const p1Drifted = parseFirstGame(
      '[White "Mercer"]\n[Black "Kovac, Novak"]\n[Round "32"]\n[Result "*"]\n\n1. d4 Nf6 2. c4 e6 3. Nc3 b6 4. g3 Bb7 5. Bg2 Bb4 6. Bd2 Bxc3 7. Nf3 O-O *',
    );
    const p2Cont = parseFirstGame(
      `[White "Mercer"]\n[Black "Kovac, Novak"]\n[Round "32.2"]\n[SetUp "1"]\n[FEN "${after12Rab8}"]\n[Result "1-0"]\n\n13. Rab1 Rfc8 14. e4 e5 1-0`,
    );
    const list = [p1Drifted, p2Cont];
    expect(stitchSplitGamesWithRefDb(list, fakeLib)).toBe(1);
    expect(list).toHaveLength(1);
    expect(list[0].headers.Result).toBe('1-0');
    expect(list[0].mainline().slice(-4).map((n) => n.san)).toEqual(['Rab1', 'Rfc8', 'e4', 'e5']);
  });
});
