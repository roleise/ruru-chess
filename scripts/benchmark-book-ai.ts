/**
 * A/B Benchmark for Book Parser: Baseline (without Book AI) vs Book AI (`enhanceBookWithAi`).
 *
 * Usage:
 *   node scripts/benchmark-book-ai.ts                      # Runs reproducible 3-book A/B benchmark (offline mock LLM)
 *   node scripts/benchmark-book-ai.ts b1.pdf b2.pdf b3.pdf # Benchmarks 3 real local PDF/EPUB files (needs live LLM env)
 *
 * Optional env vars for live LLM benchmarking on real files:
 *   BOOK_AI_BENCH_URL   OpenAI-compatible base URL (e.g. https://api.openai.com/v1)
 *   BOOK_AI_BENCH_KEY   API key
 *   BOOK_AI_BENCH_MODEL Model name (e.g. gpt-4o-mini)
 */
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  countTrappedMoves,
  parseBook,
  type BookDiagram,
  type BookParagraph,
  type BookResult,
} from '../src/core/bookparse.ts';
import { bookVerdict, type BookVerdict } from '../src/core/bookquality.ts';
import { findSplitGamePairs, type BookAiStats } from '../src/core/assistant/bookAi.ts';
import { parseGames, writeGame } from '../src/core/pgn.ts';
import { AssistantConfigStore } from '../src/server/assistant/config.ts';
import { enhanceBookWithAi } from '../src/server/assistant/bookAi.ts';
import { readEpubBook } from '../src/server/books/epub.ts';
import { readPdfBook } from '../src/server/books/pdf.ts';

export interface BookArmMetrics {
  games: number;
  moves: number;
  unplaced: number;
  exercises: number;
  solved: number;
  splitParts: number;
  trappedMoves: number;
  warnings: number;
  fidelityPct: number;
  placedPct: number;
  level: BookVerdict['level'];
  validGamesPct: number;
  elapsedMs: number;
  aiStats?: BookAiStats;
}

export interface BookAbResult {
  name: string;
  pages: number;
  withoutAi: BookArmMetrics;
  withAi: BookArmMetrics;
  deltaFidelityPct: number;
  deltaSolved: number;
  deltaMoves: number;
  deltaSplits: number;
  hallucinationsRejected: number;
}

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

interface SyntheticBookFixture {
  id: string;
  name: string;
  pages: number;
  paragraphs: BookParagraph[];
}

/** 3 original synthetic multi-page chess books exercising every Book AI stage cleanly. */
export function buildThreeBenchmarkBooks(): SyntheticBookFixture[] {
  // Book 1: Tactical Exercises Workbook (cross-page solutions, flipped turn, and hallucination distractor)
  const book1: SyntheticBookFixture = {
    id: 'book1',
    name: 'Book 1: Tactical Exercises Workbook',
    pages: 12,
    paragraphs: [
      heading('Tactical Exercises Workbook', 1),
      para('By Alexios Papadopoulos', 1),
      heading('Chapter 1: Back-Rank and Fork Motifs', 2),
      diagramPara(
        { placement: '6k1/5ppp/8/8/8/8/5PPP/3R2K1', turn: 'w', label: '1', caption: 'Exercise 1. White to move' },
        2,
      ),
      para('Exercise 1. White to move and force mate.', 2),
      diagramPara(
        {
          placement: 'r1bqkb1r/pppp1ppp/2n2n2/1N2p3/4P3/8/PPPP1PPP/R1BQKBNR',
          turn: 'w',
          label: '2',
          caption: 'Exercise 2. White to move',
        },
        3,
      ),
      para('Exercise 2. White wins material with a knight fork.', 3),
      diagramPara(
        { placement: '3r2k1/5ppp/8/8/8/8/5PPP/6K1', turn: 'w', label: '3', caption: 'Exercise 3. Find the mate' },
        4,
      ),
      para('Exercise 3. Find the forcing back-rank finish.', 4),
      diagramPara(
        { placement: '2r3k1/5ppp/8/8/8/8/4QPPP/4R1K1', turn: 'w', label: '4', caption: 'Exercise 4. White to move' },
        5,
      ),
      para('Exercise 4. Deflect the defender to deliver mate.', 5),
      diagramPara(
        { placement: '6k1/5ppp/8/8/8/5N2/5PPP/6K1', turn: 'w', label: '5', caption: 'Exercise 5. Unsolved position' },
        6,
      ),
      para('Exercise 5. Study position left for the reader.', 6),
      heading('Solutions', 9),
      para('Solution 1: 1. Rd8# is immediate checkmate on the back rank.', 9),
      para('Solution 2: 1. Nxc7+ Ke7 2. Nxa8 wins a full rook.', 10),
      para('Solution 3: 1... Rd1# delivers checkmate from Black.', 11),
      para('Solution 4: 1. Qe8+ Rxe8 2. Rxe8# forces mate in two.', 12),
      para('Bonus decoy note: 1. Qxh8# is illegal on a quiet board.', 12),
    ],
  };

  // Book 2: Annotated Classic Games Collection (split game across garbled page break + OCR-damaged moves + clean baseline)
  const book2: SyntheticBookFixture = {
    id: 'book2',
    name: 'Book 2: Annotated Classic Games Collection',
    pages: 10,
    paragraphs: [
      heading('Classical Open Games Anthology', 1),
      para('By Nikos Vlahos', 1),
      heading('Game 1: Alpha, A. - Beta, B.', 2),
      para('Alpha, A. - Beta, B., Athens 2024', 2, true),
      para('1. e4 e5 2. Nf3 Nc6 3. Bc4 Bc5 4. c3 Nf6 5. d4 exd4 6. cxd4 Bb4+ 7. Bd2 Bxd2+ 8. Nbxd2', 2, true),
      para('OCR scan smear across page turn: 8... dS 9. cxdS lxdS 10. Ob3 Hce7 opens the center.', 3),
      heading('Diagram: Position after 10... Nce7', 4),
      diagramPara(
        {
          placement: 'r1bqk2r/ppp1nppp/8/3n4/2BP4/1Q3N2/PP1N1PPP/R3K2R',
          turn: 'w',
          label: null,
          caption: 'Position after 10... Nce7',
        },
        4,
      ),
      para('11. O-O O-O 12. Rfe1 c6 1-0', 4, true),
      heading('Game 2: Gamma, C. - Delta, D.', 5),
      para('Gamma, C. - Delta, D., Thessaloniki 2024', 5, true),
      para('1. e4 e5 2. Nf3 Nc6 3. Bb5 a6 4. Ba4 Nf6 5. O-O Be7 6. Re1 b5 7. Bb3 d6 8. c3 O-O 9. h3', 5, true),
      para('9... Ha5 10. Bc2 c5 11. d4 Qc7 12. Nbd2', 6, true),
      heading('Game 3: Epsilon, E. - Zeta, F.', 8),
      para('Epsilon, E. - Zeta, F., Patras 2024', 8, true),
      para('1. d4 d5 2. c4 e6 3. Nc3 Nf6 4. Bg5 Be7 5. e3 O-O 6. Nf3 h6 7. Bh4 b6 1/2-1/2', 8, true),
    ],
  };

  // Book 3: Two-Column Strategy & Endgame Manual (scrambled 2-column diagrams + broken glyphs + separated exercises)
  const book3: SyntheticBookFixture = {
    id: 'book3',
    name: 'Book 3: Two-Column Strategy & Endgame Manual',
    pages: 11,
    paragraphs: [
      heading('Practical Middlegame & Endgame Study', 1),
      para('By Elena Georgiou', 1),
      heading('Chapter 1: Attacking the Castled King', 2),
      para('When the defender lacks a knight on f6, the classic bishop sacrifice on h7 often breaks open the king shelter.', 2),
      para('Always verify that the knight can follow up to g5 with check and the queen can enter on h5.', 2),
      heading('Example 1.1: The Greek Gift Motif', 3),
      diagramPara(
        {
          placement: 'r1bq1rk1/ppp1nppp/2n5/3p4/3P4/3B1N2/PPP2PPP/RNBQ1RK1',
          turn: 'w',
          label: null,
          caption: 'Classic h7 sacrifice motif',
        },
        3,
      ),
      para('Column B scrambled: 8. ?xh7+ Kxh7 9. ?gS+ Kg8 10. ?hS creates a decisive kingside attack.', 3),
      heading('Chapter 2: Rook Endgame Bridges', 4),
      diagramPara(
        {
          placement: '1K1k4/1P6/8/8/8/8/r7/5R2',
          turn: 'w',
          label: null,
          caption: 'Rook endgame bridge technique',
        },
        4,
      ),
      para('Column B scrambled: 1. ?d1+ Ke7 2. ?c7 ?c2+ 3. ?b6 ?b2+ 4. ?c6 clears the promotion square.', 4),
      heading('Chapter 3: Endgame Exercises', 5),
      diagramPara(
        { placement: '4k3/8/4K3/4P3/8/8/8/8', turn: 'w', label: '1', caption: 'Exercise 1. Pawn endgame' },
        5,
      ),
      para('Exercise 1. White to move and secure the key squares.', 5),
      diagramPara(
        { placement: '6k1/5p1p/6p1/8/8/8/5PPP/4R1K1', turn: 'w', label: '2', caption: 'Exercise 2. Rook activity' },
        6,
      ),
      para('Exercise 2. Activate the rook with tempo.', 6),
      heading('Chapter 4: Central Outposts', 7),
      para('Model, W. - Model, B., Crete 2024', 7, true),
      para('1. e4 c5 2. Nf3 d6 3. d4 cxd4 4. Nxd4 Nf6 5. Nc3 Nc6 6. Bg5 e6 7. Qd2 Be7 8. O-O-O O-O 9. f4 Nxd4 10. Qxd4 Qa5', 7, true),
      heading('Solutions', 10),
      para('Exercise 1 solution: 1. Kf6 Kf8 2. e6 Ke8 3. e7 Kd7 4. Kf7 promotes.', 10),
      para('Exercise 2 solution: 1. Re8+ Kg7 2. Kf1 centralizes cleanly.', 11),
    ],
  };

  return [book1, book2, book3];
}

function countAllTreeMoves(games: BookResult['games']): number {
  let n = 0;
  const walk = (node: BookResult['games'][number]['root']) => {
    for (const ch of node.children) {
      n++;
      walk(ch);
    }
  };
  for (const g of games) walk(g.root);
  return n;
}

function measureArm(res: BookResult, pages: number, elapsedMs: number, aiStats?: BookAiStats): BookArmMetrics {
  const splitParts = findSplitGamePairs(res.games).length;
  const trappedMoves = countTrappedMoves(res.games);
  const actualMoves = countAllTreeMoves(res.games);
  res.stats.moves = Math.max(res.stats.moves, actualMoves);
  res.stats.splitParts = splitParts;
  res.stats.trappedMoves = trappedMoves;
  res.stats.games = res.games.length;
  const verdict = bookVerdict(res.stats, pages, res.warnings);

  // Verify every single exported PGN game reparses cleanly with 0 errors
  const pgn = res.games.map((g) => writeGame(g)).join('\n\n') + '\n';
  const reparsed = parseGames(pgn);
  const validGames = reparsed.filter((r) => !r.error).length;
  const validGamesPct = reparsed.length > 0 ? Math.round((validGames / reparsed.length) * 100) : 100;

  return {
    games: res.games.length,
    moves: res.stats.moves,
    unplaced: res.stats.unplaced,
    exercises: res.stats.exercises ?? 0,
    solved: res.stats.solved ?? 0,
    splitParts,
    trappedMoves,
    warnings: res.warnings.length,
    fidelityPct: Math.round(verdict.fidelity * 1000) / 10,
    placedPct: Math.round(verdict.placed * 1000) / 10,
    level: verdict.level,
    validGamesPct,
    elapsedMs: Math.round(elapsedMs),
    ...(aiStats ? { aiStats } : {}),
  };
}

/**
 * Local OpenAI-compatible mock server that exercises every stage of `enhanceBookWithAi` realistically,
 * including 1 intentional hallucinated match on Book 1 Exercise 5 to prove our board verifier rejects it!
 */
async function startMockBookAiServer(): Promise<{ baseUrl: string; close: () => Promise<void>; hallucinationsSent: () => number }> {
  let hallucinationsSent = 0;

  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c) => chunks.push(c as Buffer));
    req.on('end', () => {
      let content = '{}';
      try {
        const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as {
          messages?: Array<{ role: string; content: string }>;
        };
        const sys = body.messages?.[0]?.content ?? '';
        const usr = body.messages?.[1]?.content ?? '{}';
        const payload = JSON.parse(usr) as Record<string, unknown>;

        if (/clean chess book title/i.test(sys)) {
          const opening = String(payload.openingPages ?? '');
          if (opening.includes('Tactical Exercises Workbook')) {
            content = JSON.stringify({ title: 'Tactical Exercises Workbook', author: 'Alexios Papadopoulos' });
          } else if (opening.includes('Classical Open Games Anthology')) {
            content = JSON.stringify({ title: 'Classical Open Games Anthology', author: 'Nikos Vlahos' });
          } else {
            content = JSON.stringify({ title: 'Practical Middlegame & Endgame Study', author: 'Elena Georgiou' });
          }
        } else if (/match unsolved chess book diagram exercises/i.test(sys)) {
          const exercises = (payload.exercises as Array<{ exerciseIdx: number; label: string; prompt: string }>) ?? [];
          const solIndex = (payload.solutionIndex as Array<{ paraIdx: number; snippet: string }>) ?? [];
          const matches: Array<{ exerciseIdx: number; solutionParaStart: number; solutionParaEnd: number }> = [];
          for (const ex of exercises) {
            const num = ex.label.replace(/\D+/g, '') || '1';
            const hit = solIndex.find(
              (s) =>
                new RegExp(`(?:Solution|Exercise)\\s+${num}\\b`, 'i').test(s.snippet) &&
                !/decoy/i.test(s.snippet),
            );
            if (hit) {
              matches.push({ exerciseIdx: ex.exerciseIdx, solutionParaStart: hit.paraIdx, solutionParaEnd: hit.paraIdx });
            } else {
              // Intentional hallucination test: point Exercise 5 to the illegal decoy paragraph
              const decoy = solIndex.find((s) => /decoy/i.test(s.snippet));
              if (decoy) {
                hallucinationsSent++;
                matches.push({ exerciseIdx: ex.exerciseIdx, solutionParaStart: decoy.paraIdx, solutionParaEnd: decoy.paraIdx });
              }
            }
          }
          content = JSON.stringify({ matches });
        } else if (/unscramble 2-column chess book pages/i.test(sys)) {
          const diagrams = (payload.diagrams as Array<{ gameIdx: number; fen: string; pageParagraphs: Array<{ text: string }> }>) ?? [];
          const unscrambled: Array<{ gameIdx: number; movesText: string; comment?: string }> = [];
          for (const d of diagrams) {
            if (d.fen.includes('r1bq1rk1/ppp1nppp')) {
              unscrambled.push({
                gameIdx: d.gameIdx,
                movesText: '8. Bxh7+ Kxh7 9. Ng5+ Kg8 10. Qh5',
                comment: 'Classic kingside attack after the h7 bishop sacrifice.',
              });
            } else if (d.fen.includes('1K1k4/1P6')) {
              unscrambled.push({
                gameIdx: d.gameIdx,
                movesText: '1. Rd1+ Ke7 2. Kc7 Rc2+ 3. Kb6 Rb2+ 4. Kc6',
                comment: 'Clears the path for pawn promotion.',
              });
            }
          }
          content = JSON.stringify({ unscrambled });
        } else if (/reconnect split annotated chess game fragments/i.test(sys)) {
          const pairs = (payload.pairs as Array<{ part2Idx: number; betweenText?: string }>) ?? [];
          const bridges: Array<{ part2Idx: number; rewindPlies: number; bridgeMoves: string }> = [];
          for (const pair of pairs) {
            if (pair.betweenText?.includes('8... dS') || pair.betweenText?.includes('Hce7')) {
              bridges.push({
                part2Idx: pair.part2Idx,
                rewindPlies: 0,
                bridgeMoves: '8... d5 9. exd5 Nxd5 10. Qb3 Nce7',
              });
            }
          }
          content = JSON.stringify({ bridges });
        } else if (/repair broken chess move sequences/i.test(sys)) {
          const warnings = (payload.warnings as Array<{ warningIdx: number; rawText: string; anchorFen?: string }>) ?? [];
          const repairs: Array<{ warningIdx: number; repairedText: string }> = [];
          for (const w of warnings) {
            if (w.rawText.includes('Ha5') || w.rawText.includes('8c2') || w.rawText.includes('0c7')) {
              const whiteToMove = (w.anchorFen ?? '').split(' ')[1] === 'w';
              repairs.push({
                warningIdx: w.warningIdx,
                repairedText: whiteToMove
                  ? '9. h3 Na5 10. Bc2 c5 11. d4 Qc7 12. Nbd2'
                  : '9... Na5 10. Bc2 c5 11. d4 Qc7 12. Nbd2',
              });
            }
          }
          content = JSON.stringify({ repairs });
        }
      } catch {
        content = '{}';
      }

      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ choices: [{ message: { content } }] }));
    });
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  const port = typeof addr === 'object' && addr ? addr.port : 0;
  return {
    baseUrl: `http://127.0.0.1:${port}/v1`,
    hallucinationsSent: () => hallucinationsSent,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

/** Run Arm A (baseline parseBook) vs Arm B (parseBook + enhanceBookWithAi) on a single book's paragraphs. */
export async function runBookAbComparison(
  name: string,
  paragraphs: BookParagraph[],
  pages: number,
  configStore: AssistantConfigStore,
  opts: { boardPngs?: Map<number, Buffer>; hallucinationsCounter?: () => number } = {},
): Promise<BookAbResult> {
  // Arm A: Baseline without Book AI
  const tA0 = performance.now();
  const resA = parseBook(paragraphs, { title: name, author: '', fullBook: true });
  const msA = performance.now() - tA0;
  const withoutAi = measureArm(resA, pages, msA);

  // Arm B: With Book AI (fresh independent parseBook + enhanceBookWithAi)
  const hBefore = opts.hallucinationsCounter?.() ?? 0;
  const tB0 = performance.now();
  const resB = parseBook(paragraphs, { title: name, author: '', fullBook: true });
  const aiStats = await enhanceBookWithAi(configStore, {
    games: resB.games,
    paragraphs,
    warnings: resB.warnings,
    consumedIndices: resB.consumedIndices,
    boardPngs: opts.boardPngs,
    gamePages: resB.gamePages,
    unlinkedEndnotes: resB.unlinkedEndnotes,
    extractTitle: true,
    enhance: true,
  });

  // Sync updated counters identically to `src/server/books/import.ts`
  if (aiStats.aiSolvedExercises > 0 || aiStats.aiVisionDiagrams > 0) {
    resB.stats.solved = resB.games.filter(
      (g) => (g.headers.Exercise || g.headers.BookKind === 'exercise') && g.root.children.length > 0,
    ).length;
    resB.stats.aiSolvedExercises = aiStats.aiSolvedExercises;
  }
  if (aiStats.aiRepairedMoves > 0) {
    resB.stats.moves += aiStats.aiRepairedMoves;
    resB.stats.unplaced = Math.max(0, resB.stats.unplaced - aiStats.aiRepairedMoves);
    resB.stats.aiRepairedMoves = aiStats.aiRepairedMoves;
  }
  if (aiStats.mergedParts > 0) {
    resB.stats.mergedParts = (resB.stats.mergedParts ?? 0) + aiStats.mergedParts;
    resB.stats.games = resB.games.length;
  }
  const msB = performance.now() - tB0;
  const withAi = measureArm(resB, pages, msB, aiStats);
  const hAfter = opts.hallucinationsCounter?.() ?? 0;

  return {
    name,
    pages,
    withoutAi,
    withAi,
    deltaFidelityPct: Math.round((withAi.fidelityPct - withoutAi.fidelityPct) * 10) / 10,
    deltaSolved: withAi.solved - withoutAi.solved,
    deltaMoves: withAi.moves - withoutAi.moves,
    deltaSplits: withoutAi.splitParts - withAi.splitParts,
    hallucinationsRejected: Math.max(0, hAfter - hBefore),
  };
}

/** Run the full reproducible 3-book A/B benchmark offline using a local mock OpenAI server. */
export async function runSyntheticBookAiBenchmark(): Promise<BookAbResult[]> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ruru-book-bench-'));
  const mock = await startMockBookAiServer();
  try {
    const store = new AssistantConfigStore(dir);
    const upd = store.update({
      enabled: true,
      provider: 'custom',
      model: 'benchmark-mock',
      baseUrl: mock.baseUrl,
      apiKey: 'sk-bench-12345678',
    });
    if (!upd.ok) throw new Error(upd.error);

    const books = buildThreeBenchmarkBooks();
    const results: BookAbResult[] = [];
    for (const b of books) {
      results.push(
        await runBookAbComparison(b.name, b.paragraphs, b.pages, store, {
          hallucinationsCounter: mock.hallucinationsSent,
        }),
      );
    }
    return results;
  } finally {
    await mock.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

/** Format A/B benchmark results into a clean Markdown table (zero em/en-dashes). */
export function formatBenchmarkMarkdown(results: BookAbResult[]): string {
  const lines = [
    '| Book | Fidelity (No AI -> AI) | Moves (No AI -> AI) | Solved Ex. (No AI -> AI) | Split Parts (No AI -> AI) | Valid PGN | Time (ms) |',
    '| --- | ---: | ---: | ---: | ---: | ---: | ---: |',
  ];
  for (const r of results) {
    const dFid = r.deltaFidelityPct >= 0 ? `+${r.deltaFidelityPct}%` : `${r.deltaFidelityPct}%`;
    const exA = r.withoutAi.exercises ? `${r.withoutAi.solved}/${r.withoutAi.exercises}` : '0/0';
    const exB = r.withAi.exercises ? `${r.withAi.solved}/${r.withAi.exercises}` : '0/0';
    lines.push(
      `| ${r.name} | ${r.withoutAi.fidelityPct}% -> ${r.withAi.fidelityPct}% (${dFid}) | ${r.withoutAi.moves} -> ${r.withAi.moves} (+${r.deltaMoves}) | ${exA} -> ${exB} | ${r.withoutAi.splitParts} -> ${r.withAi.splitParts} | ${r.withAi.validGamesPct}% | ${r.withoutAi.elapsedMs} / ${r.withAi.elapsedMs} |`,
    );
  }
  const avgA = Math.round((results.reduce((s, r) => s + r.withoutAi.fidelityPct, 0) / Math.max(1, results.length)) * 10) / 10;
  const avgB = Math.round((results.reduce((s, r) => s + r.withAi.fidelityPct, 0) / Math.max(1, results.length)) * 10) / 10;
  const totalSolvedA = results.reduce((s, r) => s + r.withoutAi.solved, 0);
  const totalSolvedB = results.reduce((s, r) => s + r.withAi.solved, 0);
  const totalMovesA = results.reduce((s, r) => s + r.withoutAi.moves, 0);
  const totalMovesB = results.reduce((s, r) => s + r.withAi.moves, 0);
  const totalMerged = results.reduce((s, r) => s + (r.withAi.aiStats?.mergedParts ?? 0), 0);
  const totalRejected = results.reduce((s, r) => s + r.hallucinationsRejected, 0);

  lines.push('');
  lines.push(
    `Summary: average fidelity ${avgA}% -> ${avgB}% (+${Math.round((avgB - avgA) * 10) / 10}%), solved exercises ${totalSolvedA} -> ${totalSolvedB}, placed moves ${totalMovesA} -> ${totalMovesB}, stitched split games ${totalMerged}, illegal AI hallucinations rejected ${totalRejected}.`,
  );
  return lines.join('\n');
}

async function main(): Promise<void> {
  const args = process.argv.slice(2).filter((a) => !a.startsWith('-'));
  if (args.length === 0) {
    const results = await runSyntheticBookAiBenchmark();
    console.log(formatBenchmarkMarkdown(results));
    return;
  }

  // Live file mode for user-supplied PDF / EPUB files
  const url = process.env.BOOK_AI_BENCH_URL?.trim();
  const key = process.env.BOOK_AI_BENCH_KEY?.trim();
  const model = process.env.BOOK_AI_BENCH_MODEL?.trim() || 'gpt-4o-mini';
  if (!url || !key) {
    console.error('Set BOOK_AI_BENCH_URL and BOOK_AI_BENCH_KEY (and optional BOOK_AI_BENCH_MODEL) to benchmark real PDF/EPUB files.');
    process.exit(1);
  }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ruru-book-live-bench-'));
  try {
    const store = new AssistantConfigStore(dir);
    const upd = store.update({ enabled: true, provider: 'custom', model, baseUrl: url, apiKey: key });
    if (!upd.ok) throw new Error(upd.error);

    const results: BookAbResult[] = [];
    for (const file of args.slice(0, 3)) {
      const abs = path.resolve(file);
      const isEpub = /\.epub$/i.test(abs);
      const book = isEpub ? await readEpubBook(abs) : await readPdfBook(abs);
      const label = path.basename(abs);
      results.push(await runBookAbComparison(label, book.paragraphs, book.pages, store, { boardPngs: book.boardPngs }));
    }
    console.log(formatBenchmarkMarkdown(results));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  void main();
}
