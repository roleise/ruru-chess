import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { Position, START_FEN } from '../../src/core/chess.ts';
import { coachLeelaNote, coachMove } from '../../src/core/coach.ts';
import { encodeGame } from '../../src/core/codec.ts';
import type { GameNode } from '../../src/core/game.ts';
import { parseGames } from '../../src/core/pgn.ts';
import { buildAnnotationPromptNodes } from '../../src/core/assistant/verify.ts';
import {
  allocateChapterBudgets,
  auditCoachMove,
  auditGameComments,
  buildAlternativeRefutationComment,
  buildPunishmentLeafComment,
  buildRepertoire,
  buildTrapRefutationComment,
  combineOpponentDistribution,
  computeSpecialists,
  describeConcreteThreats,
  explainMoveOnBoard,
  extractPositionFacts,
  extractPvPlan,
  formatMovePath,
  isPositionUnsettled,
  lineEndNag,
  looseAndAttacked,
  openingHeuristicScore,
  parseOpeningMoves,
  presetForElo,
  scoreCandidateMoves,
  searchOpeningsTsv,
  specialistMoveBonus,
  type RepertoireSignals,
  type SignalStockfish,
  type SpecialistGameInput,
} from '../../src/core/repertoire/index.ts';
import { GameDatabase } from '../../src/server/db/store.ts';
import { StockfishPool, defaultRepertoireWorkers, findDbSpecialists } from '../../src/server/repertoire.ts';

describe('Signal 6: Board-verified PositionFacts', () => {
  it('detects French pawn chain, legal pawn breaks, bishop state, and verified shapes', () => {
    // Classic French Advance structure: White d4+e5, Black d5+e6
    const fen = 'rnbqkbnr/ppp2ppp/4p3/3pP3/3P4/8/PPP2PPP/RNBQKBNR b KQkq - 0 3';
    const facts = extractPositionFacts(fen, 'black');
    expect(facts.structures).toContain('french_chain');
    expect(facts.pawnBreaks.some((b) => b.san === 'c5')).toBe(true);
    expect(facts.badBishopBlack).toBe(true);
    expect(facts.shapes.length).toBeGreaterThan(0);
    expect(facts.planEl).toContain('c5');
    expect(facts.planEn).toContain('c5');
  });

  it('detects isolated d-pawn (IQP) and open/half-open files', () => {
    const iqpFen = 'r1bq1rk1/pp3ppp/2n1pn2/8/3P4/2NB1N2/PP3PPP/R1BQ1RK1 w - - 0 10';
    const facts = extractPositionFacts(iqpFen, 'white');
    expect(facts.structures).toContain('iqp_white');
    expect(facts.openFiles).toContain('c');
    expect(facts.halfOpenWhite).toContain('e');
    expect(facts.whiteCastled).toBe('K');
    expect(facts.blackCastled).toBe('K');
  });

  it('names the undefended and the attacked pieces of each side', () => {
    expect(looseAndAttacked('rq2kb1r/pQp2ppp/8/4P3/PnPN1B2/6n1/1P1N1P1P/R3KR2 w Qkq - 0 13')).toEqual({
      white: { undefended: ['Ra1', 'pawn b2', 'pawn h2', 'Nd4', 'Bf4', 'Qb7'], attacked: ['Rf1', 'Qb7'] },
      black: { undefended: ['Ng3', 'Rh8'], attacked: ['Ng3', 'Nb4', 'pawn a7', 'pawn c7', 'Ra8', 'Qb8'] },
    });
  });

  it('extracts 100% engine-verified pawn breaks and arrows strictly from Leela PV and never glues recaptures', () => {
    const fen = parseOpeningMoves('1. e4 e5 2. Nf3 Nc6 3. Bb5 Nge7 4. O-O g6 5. c3 a6 6. Ba4 Bg7 7. d4 exd4 8. cxd4 O-O 9. Nc3 d5 10. e5 Bg4').fen;
    // Simulated Leela PV after 10... Bg4: 11. Be3 f6 12. exf6 Rxf6
    const plan = extractPvPlan(fen, 'black', ['c1e3', 'f7f6', 'e5f6', 'f8f6']);
    expect(plan).not.toBeNull();
    expect(plan!.pawnBreak?.san).toBe('f6');
    expect(plan!.summaryEl).toContain('f6');
    expect(plan!.shapes[0]).toMatchObject({ color: 'G' });

    // Forcing tactical exchange PV after 11... f6: 12. Bxc6 Nxc6 13. exf6 Qxf6 -> must show full 2-side sequence, NEVER "Nxc6 -> Qxf6"
    const fenAfterF6 = parseOpeningMoves('1. e4 e5 2. Nf3 Nc6 3. Bb5 Nge7 4. O-O g6 5. c3 a6 6. Ba4 Bg7 7. d4 exd4 8. cxd4 O-O 9. Nc3 d5 10. e5 Bg4 11. Be3 f6').fen;
    const tact = extractPvPlan(fenAfterF6, 'black', ['a4c6', 'e7c6', 'e5f6', 'd8f6']);
    expect(tact).not.toBeNull();
    expect(tact!.summaryEn).not.toContain('Nxc6 -> Qxf6');
    expect(tact!.summaryEn).toContain('12. Bxc6 Nxc6');
  });

  it('detects pins, chain breaks, and unsettled tactical positions accurately on the board', () => {
    // 10... Bg4 pins Nf3 to Qd1
    const beforeBg4 = parseOpeningMoves('1. e4 e5 2. Nf3 Nc6 3. Bb5 Nge7 4. O-O g6 5. c3 a6 6. Ba4 Bg7 7. d4 exd4 8. cxd4 O-O 9. Nc3 d5 10. e5').fen;
    const pinIdea = explainMoveOnBoard(beforeBg4, 'c8g4');
    expect(pinIdea?.key).toBe('pin');

    // 11... f6 undermines the advanced e5 pawn chain
    const beforeF6 = parseOpeningMoves('1. e4 e5 2. Nf3 Nc6 3. Bb5 Nge7 4. O-O g6 5. c3 a6 6. Ba4 Bg7 7. d4 exd4 8. cxd4 O-O 9. Nc3 d5 10. e5 Bg4 11. Be3').fen;
    const breakIdea = explainMoveOnBoard(beforeF6, 'f7f6');
    expect(breakIdea?.key).toBe('chainBreak');

    // 8... exd4 attacks White's Nc3 -> position is unsettled so quiescence must extend!
    const afterExd4 = parseOpeningMoves('1. e4 e5 2. Nf3 Nc6 3. Bb5 Nge7 4. Nc3 a6 5. Ba4 d6 6. d4 b5 7. Bb3 Nxd4 8. Nxd4 exd4').fen;
    expect(isPositionUnsettled(afterExd4, 'e5d4')).toBe(true);

    // 10... Bxd1 leaves an undefended bishop hanging to 11. Rxd1 -> MUST be unsettled so line never ends mid-exchange!
    const afterBxd1 = parseOpeningMoves('1. e4 e5 2. Nf3 Nc6 3. Bb5 Nge7 4. O-O a6 5. Ba4 Ng6 6. c3 d5 7. exd5 Qxd5 8. d4 Bg4 9. Bb3 Bxf3 10. Bxd5 Bxd1').fen;
    expect(isPositionUnsettled(afterBxd1, 'f3d1')).toBe(true);

    // 7. d4 exd4 leaves immediate recapture cxd4/Nxd4 -> MUST be unsettled too!
    const afterPawnCap = parseOpeningMoves('1. e4 e5 2. Nf3 Nc6 3. Bb5 Nge7 4. O-O g6 5. c3 Bg7 6. Re1 O-O 7. d4 exd4').fen;
    expect(isPositionUnsettled(afterPawnCap, 'e5d4')).toBe(true);
  });
});

describe('Signal 3: GM Specialist Finder (core + SQLite integration)', () => {
  it('aggregates GM specialists, scores, top moves, and winning model games', () => {
    const games: SpecialistGameInput[] = [];
    for (let i = 0; i < 12; i++) {
      games.push({
        id: i + 1,
        whiteId: 100 + i,
        blackId: 1,
        white: `Opponent ${i}`,
        black: 'Carlsen, M',
        welo: 2680,
        belo: 2835,
        resultCode: i < 8 ? 3 : i < 11 ? 2 : 1,
        result: i < 8 ? '0-1' : i < 11 ? '1/2-1/2' : '1-0',
        date: 20240101 + i,
        event: 'Titled Event',
        nextUci: i < 9 ? 'g7g6' : 'd7d6',
        nextSan: i < 9 ? 'g6' : 'd6',
      });
    }
    for (let i = 0; i < 6; i++) {
      games.push({
        id: 100 + i,
        whiteId: 200 + i,
        blackId: 2,
        white: `Player ${i}`,
        black: 'ClubPlayer',
        welo: 1850,
        belo: 1900,
        resultCode: 3,
        result: '0-1',
        date: 20240501,
        event: 'Club Open',
        nextUci: 'd7d6',
        nextSan: 'd6',
      });
    }

    const specs = computeSpecialists(games, { side: 'black', minElo: 2500, minGames: 5 });
    expect(specs).toHaveLength(1);
    expect(specs[0].name).toBe('Carlsen, M');
    expect(specs[0].games).toBe(12);
    expect(specs[0].wins).toBe(8);
    expect(specs[0].scorePct).toBeCloseTo(79.2, 1);
    expect(specs[0].topMoves[0].san).toBe('g6');
    expect(specs[0].modelGames.length).toBeGreaterThan(0);

    const bonus = specialistMoveBonus(specs);
    expect(bonus.get('g7g6')?.weight).toBe(1);
  });

  it('queries a real SQLite GameDatabase via findDbSpecialists', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ruru-spec-'));
    const dbFile = path.join(tmpDir, 'ref.kbdb');
    const gdb = new GameDatabase(dbFile, { create: true });
    try {
      const samplePgn = [
        '[Event "Master Open"]\n[Site "Athens"]\n[Date "2025.03.10"]\n[Round "1"]\n[White "Alpha"]\n[Black "Specialist, GM"]\n[WhiteElo "2610"]\n[BlackElo "2710"]\n[Result "0-1"]\n\n1. e4 e5 2. Nf3 Nc6 3. Bb5 Nge7 4. O-O g6 5. c3 Bg7 0-1',
        '[Event "Master Open"]\n[Site "Athens"]\n[Date "2025.03.11"]\n[Round "2"]\n[White "Beta"]\n[Black "Specialist, GM"]\n[WhiteElo "2600"]\n[BlackElo "2715"]\n[Result "0-1"]\n\n1. e4 e5 2. Nf3 Nc6 3. Bb5 Nge7 4. c3 g6 5. d4 exd4 0-1',
        '[Event "Master Open"]\n[Site "Athens"]\n[Date "2025.03.12"]\n[Round "3"]\n[White "Gamma"]\n[Black "Specialist, GM"]\n[WhiteElo "2590"]\n[BlackElo "2715"]\n[Result "1/2-1/2"]\n\n1. e4 e5 2. Nf3 Nc6 3. Bb5 Nge7 4. O-O g6 5. d4 exd4 1/2-1/2',
      ].join('\n\n');
      for (const item of parseGames(samplePgn)) {
        const g = item.game;
        const enc = encodeGame(g);
        gdb.insertGame({
          headers: g.headers,
          tokens: enc.tokens,
          comments: enc.comments.length ? enc.comments : null,
          fen: g.isStandardStart ? null : g.startFen,
          flags: enc.flags,
          plies: g.plyCount(),
        });
      }
      const cozioAfterCastle = parseOpeningMoves('1. e4 e5 2. Nf3 Nc6 3. Bb5 Nge7 4. O-O').fen;
      const found = findDbSpecialists(gdb, null, cozioAfterCastle, 'black', { minElo: 2500, minGames: 2 });
      expect(found.totalGames).toBe(2);
      expect(found.specialists).toHaveLength(1);
      expect(found.specialists[0].name).toBe('Specialist, GM');
      expect(found.specialists[0].topMoves[0].san).toBe('g6');

      // Also verify when it is the opponent's turn at the root FEN (after 3...Nge7, White to move):
      // specialist topMoves must still report Black's reply (g6), never White's move (O-O/c3)
      const cozioRoot = parseOpeningMoves('1. e4 e5 2. Nf3 Nc6 3. Bb5 Nge7').fen;
      const foundAtRoot = findDbSpecialists(gdb, null, cozioRoot, 'black', { minElo: 2500, minGames: 2 });
      expect(foundAtRoot.totalGames).toBe(3);
      expect(foundAtRoot.specialists[0].topMoves[0].san).toBe('g6');
    } finally {
      gdb.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});

describe('6-Signal Scoring, Stockfish Safety Gate, and Style differentiation', () => {
  const cozioAfterCastle = parseOpeningMoves('1. e4 e5 2. Nf3 Nc6 3. Bb5 Nge7 4. O-O').fen;

  it('hard-rejects tactical blunders via Stockfish Safety Gate and differentiates Solid vs Aggressive styles', () => {
    const baseCtx = {
      fen: cozioAfterCastle,
      elo: 1800,
      preset: presetForElo(1800),
      explorer: {
        total: 5000,
        moves: [
          { uci: 'g7g6', san: 'g6', total: 2200, freq: 0.44, score: 0.49 },
          { uci: 'd7d6', san: 'd6', total: 1400, freq: 0.28, score: 0.48 },
          { uci: 'f7f5', san: 'f5', total: 400, freq: 0.08, score: 0.51 },
          { uci: 'e7g6', san: 'Ng6', total: 600, freq: 0.12, score: 0.46 },
        ],
      },
      human: {
        source: 'maia2' as const,
        moves: [
          { uci: 'g7g6', san: 'g6', p: 0.42 },
          { uci: 'd7d6', san: 'd6', p: 0.3 },
          { uci: 'f7f5', san: 'f5', p: 0.12 },
          { uci: 'e7g6', san: 'Ng6', p: 0.1 },
        ],
      },
      leela: {
        wdl: [0.3, 0.4, 0.3] as [number, number, number],
        sharpness: 0.5,
        moves: [
          { uci: 'g7g6', san: 'g6', p: 0.34, visits: 120, q: -0.02, v: -0.02, wdl: [0.22, 0.58, 0.2] as [number, number, number], sharpness: 0.32 },
          { uci: 'f7f5', san: 'f5', p: 0.18, visits: 90, q: -0.03, v: -0.03, wdl: [0.41, 0.2, 0.39] as [number, number, number], sharpness: 0.8 },
          { uci: 'd7d6', san: 'd6', p: 0.28, visits: 100, q: -0.01, v: -0.01, wdl: [0.16, 0.72, 0.12] as [number, number, number], sharpness: 0.18 },
          { uci: 'e7g6', san: 'Ng6', p: 0.08, visits: 20, q: -0.45, v: -0.45, wdl: [0.05, 0.25, 0.7] as [number, number, number], sharpness: 0.45 },
        ],
      },
      stockfish: {
        lines: [
          { uci: 'g7g6', san: 'g6', cp: -20, mate: null, pvSan: ['g6'], pvUci: ['g7g6'] },
          { uci: 'd7d6', san: 'd6', cp: -24, mate: null, pvSan: ['d6'], pvUci: ['d7d6'] },
          { uci: 'f7f5', san: 'f5', cp: -32, mate: null, pvSan: ['f5'], pvUci: ['f7f5'] },
          { uci: 'e7g6', san: 'Ng6', cp: -180, mate: null, pvSan: ['Ng6'], pvUci: ['e7g6'] }, // blunder: loses 160cp!
        ],
      },
      dbTree: null,
    };

    const solid = scoreCandidateMoves({ ...baseCtx, style: 'solid' });
    const aggressive = scoreCandidateMoves({ ...baseCtx, style: 'aggressive' });

    // Ng6 loses 160cp -> rejected by Stockfish Safety Gate in BOTH styles
    expect(solid.find((c) => c.san === 'Ng6')?.rejected).toBe('tactical_loss');
    expect(aggressive.find((c) => c.san === 'Ng6')?.rejected).toBe('tactical_loss');

    // Solid picks d6 or g6 (low sharpness, low loss rate), Aggressive picks f5 (high sharpness + win rate)
    expect(['d6', 'g6']).toContain(solid[0].san);
    expect(aggressive[0].san).toBe('f5');

    // Routine recapture on same square (e.g. 8. Nxd4 exd4) must NEVER be flagged as isOnlyMove (□)
    const afterNxd4 = parseOpeningMoves('1. e4 e5 2. Nf3 Nc6 3. Bb5 Nge7 4. Nc3 a6 5. Ba4 d6 6. d4 b5 7. Bb3 Nxd4 8. Nxd4').fen;
    const recapScored = scoreCandidateMoves({
      fen: afterNxd4,
      elo: 1900,
      style: 'solid',
      preset: presetForElo(1900),
      explorer: null,
      human: null,
      leela: null,
      stockfish: {
        lines: [
          { uci: 'e5d4', san: 'exd4', cp: 10, mate: null, pvSan: ['exd4'], pvUci: ['e5d4'] },
          { uci: 'c7c5', san: 'c5', cp: -250, mate: null, pvSan: ['c5'], pvUci: ['c7c5'] },
        ],
      },
      dbTree: null,
      lastOppUci: 'f3d4',
    });
    expect(recapScored[0].san).toBe('exd4');
    expect(recapScored[0].isRecapture).toBe(true);
    expect(recapScored[0].isOnlyMove).toBe(false);

    // Ironclad Safety Gate: even when MultiPV = 3, any move outside Stockfish's top lines is strictly rejected!
    const afterBc4 = parseOpeningMoves('1. e4 e5 2. Nf3 Nc6 3. Bb5 Nge7 4. Nc3 Ng6 5. d4 exd4 6. Nxd4 Nxd4 7. Qxd4 c6 8. Bc4').fen;
    const gateMultiPv3 = scoreCandidateMoves({
      fen: afterBc4,
      elo: 1900,
      style: 'solid',
      preset: presetForElo(1900),
      explorer: { total: 500, moves: [{ uci: 'f8c5', san: 'Bc5', total: 400, freq: 0.8, score: 0.9 }] }, // poisoned signal hanging bishop
      human: { source: 'maia1', moves: [{ uci: 'f8c5', san: 'Bc5', p: 0.9 }] },
      leela: null,
      stockfish: {
        lines: [
          { uci: 'd7d6', san: 'd6', cp: -10, mate: null, pvSan: ['d6'], pvUci: ['d7d6'] },
          { uci: 'b7b5', san: 'b5', cp: -15, mate: null, pvSan: ['b5'], pvUci: ['b7b5'] },
          { uci: 'f8e7', san: 'Be7', cp: -20, mate: null, pvSan: ['Be7'], pvUci: ['f8e7'] },
        ],
      },
      dbTree: null,
    });
    expect(gateMultiPv3.find((c) => c.san === 'Bc5')?.rejected).toBe('outside_multipv');
    expect(gateMultiPv3[0].san).not.toBe('Bc5');
  });

  it('blends opponent replies and smoothly relies on Maia when Explorer is out-of-book', () => {
    const replies = combineOpponentDistribution(
      cozioAfterCastle,
      { total: 0, moves: [] },
      {
        source: 'maia2',
        moves: [
          { uci: 'g7g6', san: 'g6', p: 0.55 },
          { uci: 'd7d6', san: 'd6', p: 0.3 },
          { uci: 'a7a6', san: 'a6', p: 0.15 },
        ],
      },
      null,
      presetForElo(1600),
    );
    expect(replies[0].san).toBe('g6');
    expect(replies[0].prob).toBeCloseTo(0.55, 2);
  });
});

describe('Elo-Scaled Repertoire Builder (end-to-end PGN validity, Elo scaling, fallback, cancel)', () => {
  const rankMoves = (p: Position) =>
    p
      .legalMoves()
      .map((m) => ({ m, s: openingHeuristicScore(p, m) }))
      .sort((a, b) => b.s - a.s)
      .map((x) => x.m);

  const buildLegalPv = (fen: string, firstMove: number, plies = 4): { pvUci: string[]; pvSan: string[] } => {
    const p = Position.fromFen(fen);
    const pvUci = [p.moveToUci(firstMove)];
    const pvSan = [p.san(firstMove)];
    p.makeMove(firstMove);
    for (let k = 1; k < plies; k++) {
      const next = rankMoves(p)[0];
      if (!next) break;
      pvUci.push(p.moveToUci(next));
      pvSan.push(p.san(next));
      p.makeMove(next);
    }
    return { pvUci, pvSan };
  };

  const deterministicSignals: RepertoireSignals = {
    human: async (fen) => {
      const p = Position.fromFen(fen);
      const legal = rankMoves(p).slice(0, 6);
      const weights = [0.42, 0.26, 0.15, 0.09, 0.05, 0.03];
      return {
        source: 'maia2',
        moves: legal.map((m, i) => ({ uci: p.moveToUci(m), san: p.san(m), p: weights[i] ?? 0.02 })),
      };
    },
    stockfish: async (fen, multipv) => {
      const p = Position.fromFen(fen);
      const legal = rankMoves(p).slice(0, multipv);
      return {
        lines: legal.map((m, i) => {
          const pv = buildLegalPv(fen, m, 4);
          return {
            uci: p.moveToUci(m),
            san: p.san(m),
            cp: 20 - i * 12,
            mate: null,
            pvSan: pv.pvSan,
            pvUci: pv.pvUci,
          };
        }),
      };
    },
    leela: async (fen) => {
      const p = Position.fromFen(fen);
      const legal = rankMoves(p).slice(0, 4);
      const lines = legal.slice(0, 2).map((m) => {
        const pv = buildLegalPv(fen, m, 5);
        return { uci: pv.pvUci, san: pv.pvSan };
      });
      return {
        wdl: [0.35, 0.4, 0.25],
        sharpness: 0.55,
        lines,
        moves: legal.map((m, i) => ({
          uci: p.moveToUci(m),
          san: p.san(m),
          p: Math.max(0.05, 0.4 - i * 0.1),
          visits: 100 - i * 20,
          q: 0.05 - i * 0.02,
          v: 0.04 - i * 0.02,
          wdl: [0.35, 0.4, 0.25],
          sharpness: 0.55,
        })),
      };
    },
  };

  it('scales repertoire depth and size cleanly between 1000 Elo and 2000 Elo and exports valid audited PGN', async () => {
    const cozio = parseOpeningMoves('1. e4 e5 2. Nf3 Nc6 3. Bb5 Nge7');

    const low = await buildRepertoire({
      openingName: 'Ruy Lopez: Cozio Defense',
      eco: 'C60',
      rootMovesSan: cozio.movesSan,
      side: 'black',
      elo: 1000,
      style: 'solid',
      lang: 'el',
      signals: deterministicSignals,
    });

    const high = await buildRepertoire({
      openingName: 'Ruy Lopez: Cozio Defense',
      eco: 'C60',
      rootMovesSan: cozio.movesSan,
      side: 'black',
      elo: 2000,
      style: 'aggressive',
      lang: 'el',
      signals: deterministicSignals,
    });

    expect(low.chapters.length).toBeGreaterThanOrEqual(2);
    expect(high.stats.positions).toBeGreaterThan(low.stats.positions);
    expect(high.stats.maxFullMove).toBeGreaterThan(low.stats.maxFullMove);
    expect(high.stats.auditStripped).toBe(0);
    expect(low.stats.auditStripped).toBe(0);
    expect(high.combinedPgn).toMatch(/\$\d+/);

    // Clean human coach PGN style: zero raw stats, zero percentages in headers or comments, zero engine dumps
    expect(high.combinedPgn).not.toMatch(/Leela:|GM Specialists:|\d+%|->/);
    expect(low.combinedPgn).not.toMatch(/Leela:|GM Specialists:|\d+%|->/);

    // Every single chapter PGN must parse back cleanly with 0 illegal moves and 0 board-audit violations
    const parsedLow = parseGames(low.combinedPgn);
    const parsedHigh = parseGames(high.combinedPgn);
    expect(parsedLow.length).toBe(low.chapters.length);
    expect(parsedHigh.length).toBe(high.chapters.length);
    for (const g of [...parsedLow, ...parsedHigh]) {
      expect(g.game.mainline().length).toBeGreaterThan(6);
      const audit = auditGameComments(g.game, 'black');
      expect(audit.issues).toEqual([]);
    }
  });

  it('works cleanly with zero external signals (fallback mode) and supports instant AbortController cancel', async () => {
    const fallback = await buildRepertoire({
      openingName: 'Italian Game',
      eco: 'C50',
      rootMovesSan: ['e4', 'e5', 'Nf3', 'Nc6', 'Bc4'],
      side: 'black',
      elo: 1200,
      style: 'simple',
      maxPositions: 8,
      signals: {},
    });
    expect(fallback.stats.signalsUsed).toEqual(['board-facts']);
    expect(parseGames(fallback.combinedPgn).length).toBe(fallback.chapters.length);

    const ac = new AbortController();
    ac.abort();
    await expect(
      buildRepertoire({
        openingName: 'Italian Game',
        rootMovesSan: ['e4', 'e5'],
        side: 'white',
        elo: 1500,
        style: 'solid',
        signals: deterministicSignals,
        signal: ac.signal,
      }),
    ).rejects.toThrow(/Aborted/);
  });

  it('searches openings.tsv for Cozio accurately', () => {
    const tsv = fs.readFileSync(path.resolve(import.meta.dirname, '../../src/data/openings.tsv'), 'utf8');
    const hits = searchOpeningsTsv(tsv, 'Cozio', 5);
    expect(hits.length).toBeGreaterThan(0);
    expect(hits[0].name.toLowerCase()).toContain('cozio');
    expect(hits[0].movesSan).toContain('Nge7');
  });

  it('finds an opening by its moves, written in any way', () => {
    const tsv = fs.readFileSync(path.resolve(import.meta.dirname, '../../src/data/openings.tsv'), 'utf8');
    const first = (query: string) => searchOpeningsTsv(tsv, query, 3)[0]?.name;
    for (const query of ['1. d4 d5 2. c4', '1.d4 d5 2.c4', 'd4 d5 c4']) expect(first(query), query).toBe("Queen's Gambit");
    expect(first('e4')).toBe("King's Pawn Game");
    // past the last named move: the opening that was reached
    expect(first('1.e4 c5 2.Nf3 d6 3.d4 cxd4 4.Nxd4 Nf6 5.Nc3 a6 6.Be3 e5 7.Nb3 Be6')).toBe('Sicilian Defense: Najdorf Variation, English Attack');
    expect(first('Najdorf')).toBe('Sicilian Defense: Najdorf Variation');
    // a name next to the moves counts more than they do, and so does a word that says what they are for
    expect(first('1.e4 e5 2.Nf3 Nc6 3.Bb5 Ruy Lopez')).toBe('Ruy Lopez');
    expect(first('against 1.e4')).toBe("King's Pawn Game");
    expect(first('B90')).toBe('Sicilian Defense: Najdorf Variation');
  });

  it('finds an opening by the name that people use for it, and nothing for a name that does not exist', () => {
    const tsv = fs.readFileSync(path.resolve(import.meta.dirname, '../../src/data/openings.tsv'), 'utf8');
    const names: Record<string, string> = {
      'e4 c6': "Caro-Kann, Caro Kann, caro kann defence, the Caro-Kann Defense, caro",
      'e4 c5': 'Sicilian, Sicilian Defence, anti-Sicilian, a Sicilian repertoire for White',
      'e4 c5 Nf3 d6 d4 cxd4 Nxd4 Nf6 Nc3 a6': 'Sicilian Najdorf, Najdorf Sicilian, najdorf variation',
      'e4 c5 Nf3 d6 d4 cxd4 Nxd4 Nf6 Nc3 g6': 'Dragon, Sicilian Dragon',
      'e4 c5 Nf3 e6 d4 cxd4 Nxd4 Nc6': 'Taimanov',
      'e4 c5 Nf3 e6 d4 cxd4 Nxd4 a6': 'Kan, Sicilian Kan',
      'e4 c5 c3': 'Alapin, c3 Sicilian',
      'e4 c5 Nf3 Nc6 Bb5': 'Rossolimo',
      'e4 c5 Nc3': 'Closed Sicilian',
      'e4 c5 Nf3 d6 d4 cxd4 Nxd4 Nf6 Nc3 a6 Be3': 'English Attack',
      'e4 e6': 'French, French Defence, French opening',
      'e4 e6 d4 d5 Nc3 Bb4': 'Winawer, French Winawer',
      'e4 e6 d4 d5 e5': 'French Advance',
      'e4 e5 Nf3 Nc6 Bb5': 'Ruy Lopez, Spanish, Spanish Game, ruy',
      'e4 e5 Nf3 Nc6 Bb5 Nf6': 'Berlin, Berlin Wall',
      'e4 e5 Nf3 Nc6 Bb5 Nge7': 'Cozio',
      'e4 e5 Nf3 Nc6 Bc4': 'Italian, italian game',
      'e4 e5 Nf3 Nc6 Bc4 Nf6': 'Two Knights',
      'e4 e5 Nf3 Nc6 Bc4 Nf6 Ng5 d5 exd5 Nxd5 Nxf7': 'Fried Liver',
      'e4 e5 Nf3 Nc6 Bc4 Nd4': 'Blackburne Shilling Gambit',
      'e4 e5 Nf3 Nf6': 'Petroff, Petrov, Russian Game',
      'e4 e5 Nc3 Nf6 f4': 'Vienna Gambit',
      'e4 e5 f4': "King's Gambit, Kings Gambit",
      'e4 d5': 'Scandinavian, Scandi, Center Counter',
      'e4 Nf6': "Alekhine's Defense, alekhine",
      'd4 d5 Bf4': 'London, London System, against the London',
      'd4 d5 Nc3 Nf6 Bf4': 'Jobava London',
      'd4 d5 Nf3 Nf6 e3': 'Colle',
      'd4 d5 c4': "Queen's Gambit, Queens Gambit",
      'd4 d5 c4 e6': 'QGD, Queens Gambit Declined',
      'd4 d5 c4 c6': 'Slav, slav defence',
      'd4 d5 c4 c6 cxd5': 'Exchange Slav',
      'd4 d5 c4 e5': 'Albin',
      'd4 d5 c4 Nc6': 'Chigorin',
      'd4 Nf6 c4 g6 Nc3': "King's Indian, Kings Indian, KID",
      'd4 Nf6 c4 g6 Nc3 d5': 'Grunfeld, Gruenfeld, Gr\xfcnfeld',
      'd4 Nf6 c4 e6 Nc3 Bb4': 'Nimzo, Nimzo Indian',
      'd4 Nf6 c4 c5 d5 e6': 'Modern Benoni',
      'd4 Nf6 c4 c5 d5 b5': 'Benko, Volga Gambit',
      'd4 f5 c4 Nf6 g3 g6': 'Leningrad Dutch',
      'Nf3 d5 c4': 'Reti',
      'c4': 'English',
      'b3': 'Larsen, Nimzowitsch-Larsen',
      'b4': 'Orangutan, Sokolsky',
    };
    for (const [moves, said] of Object.entries(names))
      for (const name of said.split(', ')) expect(searchOpeningsTsv(tsv, name, 1)[0]?.movesSan.join(' '), name).toBe(moves);
    for (const name of ['Blahblah', 'no such opening', 'this position', 'white openings']) expect(searchOpeningsTsv(tsv, name, 1), name).toEqual([]);
  });
});

describe('Coach 2.0 (Leela intuition/sharpness + Maia practical traps)', () => {
  const fen = 'r1bqkb1r/ppppnppp/2n5/1B2p3/4P3/5N2/PPPP1PPP/RNBQK2R w KQkq - 4 4';

  it('keeps legacy coachMove output unchanged when Leela/Maia signals are omitted', () => {
    const base = coachMove({
      fen,
      uci: 'e1g1',
      cls: 'best',
      best: ['e1g1'],
      reply: ['g7g6'],
      before: { cp: 30, mate: null },
      after: { cp: 35, mate: null },
      phase: 'opening',
      ply: 7,
    });
    expect(base.el.length).toBeGreaterThan(0);
    expect(coachLeelaNote({
      fen,
      uci: 'e1g1',
      cls: 'best',
      best: ['e1g1'],
      reply: ['g7g6'],
      before: { cp: 30, mate: null },
      after: { cp: 35, mate: null },
      phase: 'opening',
      ply: 7,
    })).toBeNull();
  });

  it('adds practical trap, sharpness jump, and hard-to-find empathy notes when Leela/Maia signals are provided', () => {
    const trapInput = {
      fen,
      uci: 'c2c3',
      cls: 'best' as const,
      best: ['c2c3'],
      reply: ['d7d6'],
      before: { cp: 30, mate: null },
      after: { cp: 35, mate: null },
      phase: 'opening' as const,
      ply: 7,
      humanTrap: { errorSan: 'Ng6', errorProb: 0.32, punishCp: 190 },
    };
    const trap = coachLeelaNote(trapInput);
    expect(trap?.key).toBe('humanTrap');
    expect(trap?.el).toContain('⟨Ng6⟩');
    expect(auditCoachMove(trapInput, trap!)).toEqual([]);

    // Illegal/hallucinated trap reply (e.g. Bd6 blocked by Ne7) must be silently rejected by Coach 2.0!
    const bogusTrap = coachLeelaNote({
      ...trapInput,
      humanTrap: { errorSan: 'Bd6', errorProb: 0.4, punishCp: 220 },
    });
    expect(bogusTrap).toBeNull();

    const hard = coachLeelaNote({
      fen,
      uci: 'd2d3',
      cls: 'mistake',
      best: ['d2d4'],
      reply: ['e5d4'],
      before: { cp: 40, mate: null },
      after: { cp: -60, mate: null },
      phase: 'opening',
      ply: 7,
      leela: { bestPolicy: 0.02 },
    });
    expect(hard?.key).toBe('hardToFind');

    const sharp = coachLeelaNote({
      fen,
      uci: 'd2d4',
      cls: 'great',
      best: ['d2d4'],
      reply: ['e5d4'],
      before: { cp: 30, mate: null },
      after: { cp: 45, mate: null },
      phase: 'opening',
      ply: 7,
      leela: { sharpnessBefore: 0.3, sharpness: 0.72 },
    });
    expect(sharp?.key).toBe('sharpens');
  });
});

describe('Lines for the one who plays our side', () => {
  const [EVEN, UNCLEAR, WHITE_SLIGHTLY, BLACK_SLIGHTLY, WHITE_CLEARLY, BLACK_CLEARLY] = [10, 13, 14, 15, 16, 17];
  const sign = (side: 'white' | 'black', cp: number | null, sharpness = 0.4, elo = 1600) => lineEndNag({ cp, sharpness }, side, elo);

  it('calls the end of a line worse for us only when people of this level score clearly under half from there', () => {
    // a repertoire for Black: half a pawn for White is about 45% among club players
    expect(sign('black', -20)).toBe(EVEN);
    expect(sign('black', -20, 0.7)).toBe(UNCLEAR);
    expect(sign('black', -48)).toBe(UNCLEAR);
    expect(sign('black', -70)).toBe(WHITE_SLIGHTLY);
    expect(sign('black', -160)).toBe(WHITE_CLEARLY);
    // strong players make more of half a pawn, beginners less
    expect(sign('black', -50, 0.4, 2300)).toBe(WHITE_SLIGHTLY);
    expect(sign('black', -70, 0.4, 1000)).toBe(UNCLEAR);
    // the same from White's side, and what is good for us stays as the engine says it
    expect(sign('white', -48)).toBe(UNCLEAR);
    expect(sign('white', -70)).toBe(BLACK_SLIGHTLY);
    expect(sign('white', 60)).toBe(WHITE_SLIGHTLY);
    expect(sign('black', 60)).toBe(BLACK_SLIGHTLY);
    expect(sign('black', 200)).toBe(BLACK_CLEARLY);
    expect(sign('black', null)).toBeNull();
  });

  it('gives up a popular move that costs something when we stand a little worse, not when we stand well', () => {
    const fen = parseOpeningMoves('1. e4 e5 2. Nf3 Nc6 3. Bb5 Nge7 4. O-O').fen;
    const choose = (soundCp: number, popularCp: number) =>
      scoreCandidateMoves({
        fen,
        elo: 1600,
        style: 'solid',
        preset: presetForElo(1600),
        explorer: null,
        human: { source: 'maia2', moves: [{ uci: 'a7a6', san: 'a6', p: 0.65 }, { uci: 'g7g6', san: 'g6', p: 0.15 }] },
        leela: null,
        dbTree: null,
        stockfish: { lines: [['g7g6', 'g6', soundCp], ['a7a6', 'a6', popularCp]].map(([uci, san, cp]) => ({ uci, san, cp, mate: null, pvSan: [san], pvUci: [uci] }) as SignalStockfish['lines'][number]) },
      })[0].san;
    expect(choose(50, 30)).toBe('a6');
    expect(choose(-35, -55)).toBe('g6');
  });

  it('does not end a line while our side is worse, and asks the longer search for every sign', async () => {
    const root = parseOpeningMoves('1. e4 e5 2. Nf3 Nc6 3. Bb5 Nge7');
    const best = (p: Position) => p.legalMoves().sort((a, b) => openingHeuristicScore(p, b) - openingHeuristicScore(p, a));
    const build = async (evenFromMove: number) => {
      let longer = 0;
      const res = await buildRepertoire({
        openingName: 'Cozio',
        rootMovesSan: root.movesSan,
        side: 'black',
        elo: 1600,
        style: 'solid',
        maxPositions: 40,
        maxExtraFullMoves: 4,
        signals: {
          human: async (fen) => {
            const p = Position.fromFen(fen);
            return { source: 'maia2', moves: best(p).slice(0, 1).map((m) => ({ uci: p.moveToUci(m), san: p.san(m), p: 1 })) };
          },
          stockfish: async (fen, multipv, _signal, only, long) => {
            if (long) longer++;
            const p = Position.fromFen(fen);
            const cp = (p.turn === 0 ? 1 : -1) * (p.fullmove >= evenFromMove ? 48 : 70);
            const moves = only ? only.map((u) => p.parseUci(u)) : best(p).slice(0, multipv);
            return { lines: moves.map((m, i) => ({ uci: p.moveToUci(m), san: p.san(m), cp: cp - i * 15, mate: null, pvSan: [p.san(m)], pvUci: [p.moveToUci(m)] })) };
          },
        },
      });
      const { game } = parseGames(res.combinedPgn)[0];
      return { end: game.mainline().at(-1)!, longer };
    };
    const soon = await build(1);
    const later = await build(12);
    expect(soon.longer).toBeGreaterThan(0);
    expect(soon.end.nags).toContain(UNCLEAR);
    // our side is worse up to move 11, so the line goes on until both sides have their chances
    expect(later.end.ply).toBeGreaterThan(soon.end.ply);
    expect(later.end.nags).toContain(UNCLEAR);
    // it does not go on for ever: a position that stays worse gets its true sign
    const never = await build(99);
    expect(never.end.nags).toContain(WHITE_SLIGHTLY);
    expect(never.end.ply - soon.end.ply).toBeLessThanOrEqual(8);
  });

  it('ends a line where another move order reaches a position that goes on elsewhere, and says so', async () => {
    const order = [['Nc3', 'Nf3', 'Bg5', 'e3', 'Rc1', 'Bd3', 'O-O', 'Qc2', 'a3'], ['d5', 'Be7', 'O-O', 'b6', 'Bb7', 'Nbd7', 'c5', 'Rc8']];
    const moves = (p: Position) => order[p.turn].flatMap((san) => p.parseSan(san) || []).map((m) => ({ uci: p.moveToUci(m), san: p.san(m) }));
    const res = await buildRepertoire({
      openingName: 'Queen pawn',
      rootMovesSan: parseOpeningMoves('1. d4 Nf6 2. c4 e6').movesSan,
      side: 'black',
      elo: 1600,
      style: 'solid',
      maxPositions: 40,
      maxExtraFullMoves: 9,
      lang: 'en',
      signals: {
        human: async (fen) => {
          const p = Position.fromFen(fen);
          const list = moves(p);
          // two chapters after move 3; later White plays the pawn or the rook, and the other one next
          const choice = ({ Nc3: 'a3', e3: 'Rc1' } as Record<string, string>)[list[0]?.san];
          const other = list.find((m) => m.san === choice);
          return { source: 'maia2', moves: other ? [{ ...list[0], p: 0.6 }, { ...other, p: 0.4 }] : [{ ...list[0], p: 1 }] };
        },
        stockfish: async (fen, multipv, _signal, only) => {
          const p = Position.fromFen(fen);
          const list = only ? only.map((uci) => ({ uci, san: p.san(p.parseUci(uci)) })) : moves(p).slice(0, multipv);
          return { lines: list.map((m, i) => ({ ...m, cp: 5 - i * 20, mate: null, pvSan: [m.san], pvUci: [m.uci] })) };
        },
      },
    });
    const nodes: GameNode[] = [];
    const walk = (n: GameNode) => n.children.forEach((c) => (nodes.push(c), walk(c)));
    walk(parseGames(res.combinedPgn)[0].game.root);
    const both = nodes.filter((n) => n.ply === 16 && n.san === 'Nbd7');
    expect(both).toHaveLength(2);
    const [goesOn, ends] = both[0].children.length ? both : [both[1], both[0]];
    expect(goesOn.children.length).toBeGreaterThan(0);
    expect(goesOn.comment).toBe('');
    expect(ends.children).toHaveLength(0);
    expect(ends.fen.split(' ').slice(0, 4)).toEqual(goesOn.fen.split(' ').slice(0, 4));
    expect(ends.comment).toMatch(/another line of this chapter/);
    expect(ends.nags).toEqual([]);
  });
});

describe('Dynamic chess-aware chapter splitting, sidelines grouping, and proportional budgets', () => {
  it('formats descriptive move paths and allocates proportional budgets via reachProb^0.55', () => {
    const f1 = parseOpeningMoves('1. d4 d5 2. Bf4 Nf6').fen;
    const f2 = parseOpeningMoves('1. d4 d5 2. Bf4 Nf6 3. e3').fen;
    const f3 = parseOpeningMoves('1. d4 d5 2. Bf4 Nf6 3. e3 c5').fen;
    expect(formatMovePath([{ fenBefore: f1, san: 'e3' }, { fenBefore: f2, san: 'c5' }, { fenBefore: f3, san: 'c3' }])).toBe(
      '3. e3 c5 4. c3',
    );
    expect(formatMovePath([{ fenBefore: f2, san: 'c5' }])).toBe('3... c5');

    const budgets = allocateChapterBudgets(
      [
        { reachProb: 0.3, isSidelines: false, branchCount: 1 },
        { reachProb: 0.16, isSidelines: false, branchCount: 1 },
        { reachProb: 0.08, isSidelines: true, branchCount: 2 },
      ],
      90,
    );
    expect(budgets[0]).toBeGreaterThan(budgets[1]);
    expect(budgets[1]).toBeGreaterThan(budgets[2]);
  });

  it('splits dominant London 3. e3 branch into descriptive chapters, groups rare root sidelines, and preserves audit integrity', async () => {
    const rootAfterNf6 = parseOpeningMoves('1. d4 d5 2. Bf4 Nf6').fen;
    const afterE3 = parseOpeningMoves('1. d4 d5 2. Bf4 Nf6 3. e3').fen;
    const afterE3C5 = parseOpeningMoves('1. d4 d5 2. Bf4 Nf6 3. e3 c5').fen;
    const key4 = (f: string) => f.split(' ').slice(0, 4).join(' ');

    const mockSignals: RepertoireSignals = {
      explorer: async (fen) => {
        const k = key4(fen);
        if (k === key4(parseOpeningMoves('1. d4 d5 2. Bf4').fen)) {
          return {
            total: 10000,
            moves: [
              { uci: 'g8f6', san: 'Nf6', white: 4000, draws: 1500, black: 4500, total: 10000, freq: 1, score: 0.525 },
            ],
          };
        }
        if (k === key4(rootAfterNf6)) {
          // Dominant 3. e3 (65%), solid 3. Nf3 (18%), plus 3 minor sidelines (<8%) to be grouped
          return {
            total: 10000,
            moves: [
              { uci: 'e2e3', san: 'e3', white: 3000, draws: 1000, black: 2500, total: 6500, freq: 0.65, score: 0.54 },
              { uci: 'g1f3', san: 'Nf3', white: 800, draws: 300, black: 700, total: 1800, freq: 0.18, score: 0.53 },
              { uci: 'b1c3', san: 'Nc3', white: 220, draws: 80, black: 200, total: 500, freq: 0.05, score: 0.52 },
              { uci: 'b1d2', san: 'Nd2', white: 180, draws: 60, black: 160, total: 400, freq: 0.04, score: 0.52 },
              { uci: 'c2c4', san: 'c4', white: 170, draws: 60, black: 170, total: 400, freq: 0.04, score: 0.5 },
            ],
          };
        }
        if (k === key4(afterE3)) {
          return {
            total: 6500,
            moves: [
              { uci: 'c7c5', san: 'c5', white: 2500, draws: 1200, black: 2800, total: 6500, freq: 1, score: 0.52 },
            ],
          };
        }
        if (k === key4(afterE3C5)) {
          // Inside dominant 3. e3 c5: 4 major subsystems + 2 small sidelines
          return {
            total: 6500,
            moves: [
              { uci: 'c2c3', san: 'c3', white: 1000, draws: 400, black: 940, total: 2340, freq: 0.36, score: 0.51 },
              { uci: 'g1f3', san: 'Nf3', white: 700, draws: 300, black: 690, total: 1690, freq: 0.26, score: 0.5 },
              { uci: 'b1d2', san: 'Nd2', white: 400, draws: 200, black: 440, total: 1040, freq: 0.16, score: 0.48 },
              { uci: 'd4c5', san: 'dxc5', white: 320, draws: 140, black: 320, total: 780, freq: 0.12, score: 0.5 },
              { uci: 'b1c3', san: 'Nc3', white: 150, draws: 60, black: 115, total: 325, freq: 0.05, score: 0.55 },
              { uci: 'f1b5', san: 'Bb5+', white: 120, draws: 50, black: 90, total: 260, freq: 0.04, score: 0.56 },
            ],
          };
        }
        return null;
      },
      stockfish: async (fen, _multipv, _signal, searchmoves) => {
        const pos = Position.fromFen(fen);
        const legals = searchmoves?.length
          ? searchmoves.map((u) => pos.parseUci(u)).filter((m): m is number => Boolean(m))
          : pos.legalMoves().slice(0, 3);
        return {
          lines: legals.map((m, idx) => ({
            uci: pos.moveToUci(m),
            san: pos.san(m),
            cp: 15 - idx * 8,
            mate: null,
            pvUci: [pos.moveToUci(m)],
            pvSan: [pos.san(m)],
          })),
        };
      },
    };

    const res = await buildRepertoire({
      openingName: 'London System',
      eco: 'D00',
      rootMovesSan: ['d4', 'd5', 'Bf4'],
      side: 'black',
      elo: 1900,
      style: 'solid',
      depthMode: 'quick',
      lang: 'en',
      maxPositions: 90,
      signals: mockSignals,
    });

    // Dynamic chapter count > 5 because dominant 3. e3 split into subsystems + root Nf3 + Sidelines!
    expect(res.chapters.length).toBeGreaterThanOrEqual(6);
    expect(res.chapters.length).toBeLessThanOrEqual(10);

    // Dominant split chapters have descriptive move-path titles (e.g. "vs 3. e3 c5 4. c3")
    const splitChapters = res.chapters.filter((c) => c.kind === 'split');
    expect(splitChapters.length).toBeGreaterThanOrEqual(3);
    expect(splitChapters.some((c) => c.title.includes('3. e3 c5 4. c3'))).toBe(true);
    expect(splitChapters.some((c) => c.title.includes('3. e3 c5 4. Nf3'))).toBe(true);

    // Minor root replies grouped cleanly into 1 Sidelines chapter with sibling variations inside 1 PGN game
    const rootSidelines = res.chapters.find((c) => c.kind === 'sidelines' && c.pathLabel?.startsWith('Sidelines ('));
    expect(rootSidelines).toBeTruthy();
    expect(rootSidelines!.pathLabel).toContain('3. Nc3');
    expect(rootSidelines!.pathLabel).toContain('3. Nd2');
    const parsedSide = parseGames(rootSidelines!.pgn);
    expect(parsedSide.length).toBe(1);
    expect(parsedSide[0].error).toBeNull();
    // Walk to after 2... Nf6 (ply 4) -> must have >= 2 sibling variations!
    let cur = parsedSide[0].game.root;
    for (let i = 0; i < 4 && cur.children.length; i++) cur = cur.children[0];
    expect(cur.children.length).toBeGreaterThanOrEqual(2);

    // Proportional budget: top split chapter (3. e3 c5 4. c3, ~23%) has larger budget than 4. dxc5 (~8%)
    const c3Ch = res.chapters.find((c) => c.pathLabel === '3. e3 c5 4. c3');
    const dxc5Ch = res.chapters.find((c) => c.pathLabel === '3. e3 c5 4. dxc5');
    expect(c3Ch).toBeTruthy();
    expect(dxc5Ch).toBeTruthy();
    expect((c3Ch!.budgetPositions ?? 0)).toBeGreaterThan(dxc5Ch!.budgetPositions ?? 0);

    // Every generated chapter must parse cleanly and have 0 board-audit issues
    for (const ch of res.chapters) {
      const p = parseGames(ch.pgn);
      expect(p.length).toBe(1);
      expect(p[0].error).toBeNull();
      expect(auditGameComments(p[0].game, 'black').issues).toEqual([]);
    }
  });
});

describe('Wave 4b Repertoire Builder (Tournament preset, local DB priority, parallel chapters, refutation comments)', () => {
  it('lifts tight caps in the tournament preset and keeps Stockfish worker pool bounded for 8 GB laptops', () => {
    const deep = presetForElo(2000, 'deep');
    const tour = presetForElo(2000, 'tournament');
    expect(tour.extraFullMoves).toBeGreaterThan(deep.extraFullMoves);
    expect(tour.extraFullMoves).toBeGreaterThanOrEqual(20);
    expect(tour.positionsPerChapter).toBeGreaterThan(95);
    expect(tour.maxChapters).toBeGreaterThanOrEqual(10);
    expect(tour.maxPositions).toBeGreaterThan(deep.maxPositions * 3);
    expect(tour.opponentCoverage).toBeGreaterThanOrEqual(0.95);
    expect(tour.minReplyProb).toBeLessThan(deep.minReplyProb);

    // Worker pool stays light on low-RAM machines (1..3 workers)
    expect(defaultRepertoireWorkers(2)).toBe(1);
    expect(defaultRepertoireWorkers(4)).toBe(2);
    expect(defaultRepertoireWorkers(8)).toBe(3);
    expect(defaultRepertoireWorkers(32)).toBe(3);
  });

  it('gives up at once when Stockfish does not start, and lets go of the signal after every question', async () => {
    const pool = new StockfishPool('/none/stockfish', 3);
    const { signal } = new AbortController();
    const [on, off] = [vi.spyOn(signal, 'addEventListener'), vi.spyOn(signal, 'removeEventListener')];
    const asked = await Promise.allSettled([1, 2, 3, 4].map(() => pool.evaluate(START_FEN, { depth: 5 }, 1, signal)));
    expect(asked.map((r) => r.status)).toEqual(['rejected', 'rejected', 'rejected', 'rejected']);
    expect(on).toHaveBeenCalledTimes(4);
    expect(off).toHaveBeenCalledTimes(4);
    await pool.close();
  });

  it('builds a full tournament repertoire cleanly without tight size caps', async () => {
    const cozio = parseOpeningMoves('1. e4 e5 2. Nf3 Nc6 3. Bb5 Nge7');
    const rankMoves = (p: Position) =>
      p
        .legalMoves()
        .map((m) => ({ m, s: openingHeuristicScore(p, m) }))
        .sort((a, b) => b.s - a.s)
        .map((x) => x.m);

    const fastSignals: RepertoireSignals = {
      refTree: async (fen) => {
        const p = Position.fromFen(fen);
        const legals = rankMoves(p).slice(0, 6);
        const counts = [260, 190, 140, 110, 80, 60];
        return {
          total: counts.slice(0, legals.length).reduce((a, b) => a + b, 0),
          moves: legals.map((m, i) => ({ uci: p.moveToUci(m), san: p.san(m), count: counts[i] ?? 20, score: 0.51 })),
        };
      },
      stockfish: async (fen, multipv) => {
        const p = Position.fromFen(fen);
        const legals = rankMoves(p).slice(0, multipv);
        return {
          lines: legals.map((m, i) => ({
            uci: p.moveToUci(m),
            san: p.san(m),
            cp: 15 - i * 8,
            mate: null,
            pvSan: [p.san(m)],
            pvUci: [p.moveToUci(m)],
          })),
        };
      },
    };

    const deepRes = await buildRepertoire({
      openingName: 'Ruy Lopez: Cozio Defense',
      eco: 'C60',
      rootMovesSan: cozio.movesSan,
      side: 'black',
      elo: 2000,
      style: 'solid',
      depthMode: 'deep',
      signals: fastSignals,
    });

    const tourRes = await buildRepertoire({
      openingName: 'Ruy Lopez: Cozio Defense',
      eco: 'C60',
      rootMovesSan: cozio.movesSan,
      side: 'black',
      elo: 2000,
      style: 'solid',
      depthMode: 'tournament',
      concurrency: 3,
      signals: fastSignals,
    });

    expect(tourRes.stats.positions).toBeGreaterThan(deepRes.stats.positions * 2);
    expect(tourRes.stats.maxFullMove).toBeGreaterThan(deepRes.stats.maxFullMove);
    expect(tourRes.stats.auditStripped).toBe(0);
    expect(Buffer.byteLength(tourRes.combinedPgn, 'utf8')).toBeGreaterThan(Buffer.byteLength(deepRes.combinedPgn, 'utf8') * 2);
  });

  it('prioritizes rich local reference DB over online Lichess Explorer and deduplicates parallel chapter expansion', async () => {
    const cozio = parseOpeningMoves('1. e4 e5 2. Nf3 Nc6 3. Bb5 Nge7');
    let explorerCalls = 0;
    let dbCalls = 0;
    let sfCallsSeq = 0;
    let sfCallsPar = 0;

    const makeSignals = (onSf: () => void): RepertoireSignals => ({
      explorer: async () => {
        explorerCalls++;
        return null;
      },
      refTree: async (fen) => {
        dbCalls++;
        const p = Position.fromFen(fen);
        const legals = p
          .legalMoves()
          .map((m) => ({ m, s: openingHeuristicScore(p, m) }))
          .sort((a, b) => b.s - a.s)
          .slice(0, 4);
        const counts = [220, 140, 80, 40];
        return {
          total: counts.slice(0, legals.length).reduce((a, b) => a + b, 0),
          moves: legals.map((x, i) => ({
            uci: p.moveToUci(x.m),
            san: p.san(x.m),
            count: counts[i] ?? 20,
            score: 0.52,
          })),
        };
      },
      stockfish: async (fen, multipv) => {
        onSf();
        // Yield briefly to exercise real concurrent interleaving across chapters
        await new Promise((r) => setTimeout(r, 1));
        const p = Position.fromFen(fen);
        const legals = p
          .legalMoves()
          .map((m) => ({ m, s: openingHeuristicScore(p, m) }))
          .sort((a, b) => b.s - a.s)
          .slice(0, multipv);
        return {
          lines: legals.map((x, i) => ({
            uci: p.moveToUci(x.m),
            san: p.san(x.m),
            cp: 20 - i * 10,
            mate: null,
            pvSan: [p.san(x.m)],
            pvUci: [p.moveToUci(x.m)],
          })),
        };
      },
    });

    const seq = await buildRepertoire({
      openingName: 'Ruy Lopez: Cozio Defense',
      eco: 'C60',
      rootMovesSan: cozio.movesSan,
      side: 'black',
      elo: 1800,
      style: 'solid',
      depthMode: 'quick',
      maxPositions: 32,
      concurrency: 1,
      signals: makeSignals(() => sfCallsSeq++),
    });

    expect(dbCalls).toBeGreaterThan(0);
    // Rich local DB (>= 120 games) skips online Lichess Explorer completely!
    expect(explorerCalls).toBe(0);

    const par = await buildRepertoire({
      openingName: 'Ruy Lopez: Cozio Defense',
      eco: 'C60',
      rootMovesSan: cozio.movesSan,
      side: 'black',
      elo: 1800,
      style: 'solid',
      depthMode: 'quick',
      maxPositions: 32,
      concurrency: 3,
      signals: makeSignals(() => sfCallsPar++),
    });

    expect(par.chapters.length).toBe(seq.chapters.length);
    expect(par.combinedPgn).toBe(seq.combinedPgn);
    expect(sfCallsPar).toBeLessThanOrEqual(sfCallsSeq + 2);
  });

  it('emits board-verified alternative refutations, trap lines, punishment conclusions, and concrete threat context with 0 audit issues', async () => {
    // 1. Concrete alternative refutation comment (strictly verified on `before`)
    const beforeFen = parseOpeningMoves('1. e4 e5 2. Nf3 Nc6 3. Bb5 Nge7 4. O-O').fen;
    const altNoteEn = buildAlternativeRefutationComment(
      beforeFen,
      'g6',
      { altSan: 'Ng6', altUci: 'e7g6', pvUci: ['e7g6', 'd2d4', 'e5d4'], lossCp: 185 },
      'en',
    );
    const altNoteEl = buildAlternativeRefutationComment(
      beforeFen,
      'g6',
      { altSan: 'Ng6', altUci: 'e7g6', pvUci: ['e7g6', 'd2d4', 'e5d4'], lossCp: 185 },
      'el',
    );
    expect(altNoteEn).toContain('4... Ng6 5. d4 exd4');
    expect(altNoteEl).toContain('4... Ng6 5. d4 exd4');
    expect(altNoteEn).not.toMatch(/[\u2013\u2014!%]/);
    expect(altNoteEl).not.toMatch(/[\u2013\u2014!%]/);

    // 2. Concrete practical trap comment (strictly verified on `after`)
    const afterG6Fen = parseOpeningMoves('1. e4 e5 2. Nf3 Nc6 3. Bb5 Nge7 4. O-O g6').fen;
    const trapNote = buildTrapRefutationComment(
      afterG6Fen,
      'black',
      { replyUci: 'f3e5', punishPvUci: ['c6e5', 'd2d4', 'e5c6'] },
      'en',
    );
    expect(trapNote).toContain('5. Nxe5 Nxe5');
    expect(trapNote).toContain('wins material');

    // 3. Punishment leaf conclusion verifies material gain on the board
    const leafAfterCapture = parseOpeningMoves('1. e4 e5 2. Nf3 Nc6 3. Bb5 Nge7 4. O-O g6 5. Nxe5 Nxe5 6. d4 Bg7').fen;
    const leafNote = buildPunishmentLeafComment(afterG6Fen, leafAfterCapture, 'black', 'en');
    expect(leafNote).toContain('material');

    // 4. Concrete tactical threat extraction (knight fork + undefended piece attack)
    const forkBefore = 'r1bqk2r/pppp1ppp/2n2n2/2b1p3/2B1P3/5N2/PPPP1PPP/RNBQK2R w KQkq - 4 4';
    const pFork = Position.fromFen(forkBefore);
    const ng5 = pFork.parseSan('Ng5')!;
    pFork.makeMove(ng5);
    const threats = describeConcreteThreats(forkBefore, 'f3g5', pFork.fen());
    expect(threats).toEqual([]); // f7 is defended by the king, not undefended
    // Direct fork on c7 (hits king + rook on a8)
    const forkFen = 'r1bqkb1r/pppp1ppp/2n2n2/1N2p3/4P3/8/PPPP1PPP/R1BQKBNR w KQkq - 0 4';
    const pf = Position.fromFen(forkFen);
    const nxc7 = pf.parseSan('Nxc7+')!;
    pf.makeMove(nxc7);
    const forkThreats = describeConcreteThreats(forkFen, 'b5c7', pf.fen());
    expect(forkThreats.some((t) => t.includes('gives check'))).toBe(true);
    expect(forkThreats.some((t) => t.includes('undefended rook on a8'))).toBe(true);

    // 5. End-to-end build with both a sharp alternative refutation AND a popular opponent trap passes auditGameComments with 0 issues
    const root = parseOpeningMoves('1. e4 e5 2. Nf3 Nc6 3. Bb5 Nge7 4. O-O');
    const afterG6Key = afterG6Fen.split(' ').slice(0, 4).join(' ');
    const afterNxe5Key = parseOpeningMoves('1. e4 e5 2. Nf3 Nc6 3. Bb5 Nge7 4. O-O g6 5. Nxe5').fen
      .split(' ')
      .slice(0, 4)
      .join(' ');
    const rootKey = root.fen.split(' ').slice(0, 4).join(' ');

    const res = await buildRepertoire({
      openingName: 'Cozio Refutation Check',
      rootMovesSan: root.movesSan,
      side: 'black',
      elo: 1500,
      style: 'solid',
      lang: 'en',
      maxPositions: 16,
      maxExtraFullMoves: 4,
      signals: {
        explorer: async (fen) => {
          const p = Position.fromFen(fen);
          const k = fen.split(' ').slice(0, 4).join(' ');
          if (k === afterG6Key) {
            return {
              total: 1000,
              moves: [
                { uci: 'c2c3', san: 'c3', total: 650, freq: 0.65, score: 0.5 },
                { uci: 'f3e5', san: 'Nxe5', total: 350, freq: 0.35, score: 0.25 },
              ],
            };
          }
          const m = p.legalMoves().sort((a, b) => openingHeuristicScore(p, b) - openingHeuristicScore(p, a))[0];
          return { total: 400, moves: [{ uci: p.moveToUci(m), san: p.san(m), total: 400, freq: 1, score: 0.5 }] };
        },
        human: async (fen) => {
          const p = Position.fromFen(fen);
          const m = p.parseSan('g6') || p.legalMoves()[0];
          return { source: 'maia2', moves: [{ uci: p.moveToUci(m), san: p.san(m), p: 0.18 }] };
        },
        stockfish: async (fen) => {
          const p = Position.fromFen(fen);
          const k = fen.split(' ').slice(0, 4).join(' ');
          if (k === rootKey) {
            return {
              lines: [
                { uci: 'g7g6', san: 'g6', cp: 10, mate: null, pvSan: ['g6', 'c3'], pvUci: ['g7g6', 'c2c3'] },
                { uci: 'e7g6', san: 'Ng6', cp: -180, mate: null, pvSan: ['Ng6', 'd4', 'exd4'], pvUci: ['e7g6', 'd2d4', 'e5d4'] },
              ],
            };
          }
          if (k === afterNxe5Key) {
            return {
              lines: [
                { uci: 'c6e5', san: 'Nxe5', cp: 320, mate: null, pvSan: ['Nxe5', 'd4', 'Nc6'], pvUci: ['c6e5', 'd2d4', 'e5c6'] },
              ],
            };
          }
          const m = p.legalMoves().sort((a, b) => openingHeuristicScore(p, b) - openingHeuristicScore(p, a))[0];
          return { lines: [{ uci: p.moveToUci(m), san: p.san(m), cp: 10, mate: null, pvSan: [p.san(m)], pvUci: [p.moveToUci(m)] }] };
        },
      },
    });

    expect(res.stats.auditStripped).toBe(0);
    // Phase 1 stays clean (NAGs + verified trap arrows, ZERO repetitive canned prose templates)
    expect(res.combinedPgn).not.toMatch(/Avoids |Practical trap:|Completes the refutation/);
    expect(res.combinedPgn).toMatch(/\[%cal R/);

    const parsed = parseGames(res.combinedPgn);
    expect(parsed.length).toBeGreaterThanOrEqual(1);
    for (const g of parsed) {
      expect(auditGameComments(g.game, 'black').issues).toEqual([]);
      const prompt = buildAnnotationPromptNodes(g.game, 'black', 12);
      expect(
        prompt.nodes.some((n) => n.factsSummary.includes('trapArrow=') || n.factsSummary.includes('refutations=')),
      ).toBe(true);
    }
  });
});
