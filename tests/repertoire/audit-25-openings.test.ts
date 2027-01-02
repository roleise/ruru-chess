import { describe, expect, it } from 'vitest';
import { Position } from '../../src/core/chess.ts';
import { coachMove, type CoachInput } from '../../src/core/coach.ts';
import { parseGames } from '../../src/core/pgn.ts';
import {
  auditCoachMove,
  auditGameComments,
  buildRepertoire,
  explainMoveOnBoard,
  openingHeuristicScore,
  parseOpeningMoves,
  presetForElo,
  scoreCandidateMoves,
  verifyAnnotationAtNode,
  type RepertoireSide,
  type RepertoireSignals,
  type RepertoireStyle,
} from '../../src/core/repertoire/index.ts';

/** Deterministic realistic multi-ply signal generator for fast, thorough auditing across 28 openings. */
function makeAuditSignals(): RepertoireSignals {
  const rankMoves = (p: Position) =>
    p
      .legalMoves()
      .map((m) => ({ m, s: openingHeuristicScore(p, m) }))
      .sort((a, b) => b.s - a.s)
      .map((x) => x.m);

  const legalPv = (fen: string, firstMove: number, plies = 5) => {
    const p = Position.fromFen(fen);
    const pvUci = [p.moveToUci(firstMove)];
    const pvSan = [p.san(firstMove)];
    p.makeMove(firstMove);
    for (let i = 1; i < plies; i++) {
      const nxt = rankMoves(p)[0];
      if (!nxt) break;
      pvUci.push(p.moveToUci(nxt));
      pvSan.push(p.san(nxt));
      p.makeMove(nxt);
    }
    return { pvUci, pvSan };
  };

  return {
    human: async (fen) => {
      const p = Position.fromFen(fen);
      const legal = rankMoves(p).slice(0, 5);
      const weights = [0.44, 0.25, 0.16, 0.09, 0.06];
      return {
        source: 'maia2',
        moves: legal.map((m, i) => ({ uci: p.moveToUci(m), san: p.san(m), p: weights[i] ?? 0.03 })),
      };
    },
    stockfish: async (fen, multipv) => {
      const p = Position.fromFen(fen);
      const legal = rankMoves(p).slice(0, multipv);
      return {
        lines: legal.map((m, i) => {
          const pv = legalPv(fen, m, 5);
          return {
            uci: p.moveToUci(m),
            san: p.san(m),
            cp: 25 - i * 14,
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
        const pv = legalPv(fen, m, 5);
        return { uci: pv.pvUci, san: pv.pvSan };
      });
      return {
        wdl: [0.34, 0.42, 0.24],
        sharpness: 0.48,
        lines,
        moves: legal.map((m, i) => ({
          uci: p.moveToUci(m),
          san: p.san(m),
          p: Math.max(0.06, 0.38 - i * 0.09),
          visits: 90 - i * 18,
          q: 0.04 - i * 0.02,
          v: 0.04 - i * 0.02,
          wdl: [0.34, 0.42, 0.24],
          sharpness: 0.48,
        })),
      };
    },
  };
}

describe('Board-Verified Comment Auditor: regression traps', () => {
  it('catches phantom d4 push after d-pawn is already traded off (7. c3 bug)', () => {
    const before = parseOpeningMoves('1. e4 e5 2. Nf3 Nc6 3. Bb5 Nge7 4. O-O g6 5. d4 exd4 6. Nxd4 Bg7').fen;
    const after = parseOpeningMoves('1. e4 e5 2. Nf3 Nc6 3. Bb5 Nge7 4. O-O g6 5. d4 exd4 6. Nxd4 Bg7 7. c3').fen;
    const issues = verifyAnnotationAtNode({
      fenBefore: before,
      moveUci: 'c2c3',
      fenAfter: after,
      ply: 13,
      san: 'c3',
      comment: 'Prepares a strong central push with d4 next.',
      nags: [],
      shapes: [],
    });
    expect(issues.some((i) => i.code === 'phantom_pawn_push')).toBe(true);
  });

  it('catches glued Plan: A -> B -> C chains and illegal blocked continuations (4. c3 Bd6 bug)', () => {
    const before = parseOpeningMoves('1. e4 e5 2. Nf3 Nc6 3. Bb5 Nge7').fen;
    const after = parseOpeningMoves('1. e4 e5 2. Nf3 Nc6 3. Bb5 Nge7 4. c3').fen;
    const glued = verifyAnnotationAtNode({
      fenBefore: before,
      moveUci: 'c2c3',
      fenAfter: after,
      ply: 7,
      san: 'c3',
      comment: 'Plan: d5 -> Qd5 -> Be6 -> Bd6.',
      nags: [],
      shapes: [],
    });
    expect(glued.some((i) => i.code === 'glued_plan')).toBe(true);

    // Blocked bishop move Bd6 (blocked by Ne7!) inside a continuation must also be caught
    const blocked = verifyAnnotationAtNode({
      fenBefore: before,
      moveUci: 'c2c3',
      fenAfter: after,
      ply: 7,
      san: 'c3',
      comment: 'Middlegame: main continuation 4... Bd6 5. d4.',
      nags: [],
      shapes: [],
    });
    expect(blocked.some((i) => i.code === 'illegal_continuation')).toBe(true);
  });

  it('catches false fianchetto prep when bishop already moved, false file opening with doubled pawns, and fake recapture □', () => {
    // Black already played ...Bb4, so ...g6 does NOT prepare a fianchetto on g7!
    const beforeG6 = parseOpeningMoves('1. e4 e5 2. Nf3 Nc6 3. Nc3 Bb4 4. a3 Ba5 5. Bc4').fen;
    const afterG6 = parseOpeningMoves('1. e4 e5 2. Nf3 Nc6 3. Nc3 Bb4 4. a3 Ba5 5. Bc4 g6').fen;
    expect(explainMoveOnBoard(beforeG6, 'g7g6')?.key).not.toBe('fianchetto');

    const badFian = verifyAnnotationAtNode({
      fenBefore: beforeG6,
      moveUci: 'g7g6',
      fenAfter: afterG6,
      ply: 10,
      san: 'g6',
      comment: 'Prepares a fianchetto on g7 for long-term pressure along the long diagonal.',
      nags: [],
      shapes: [],
    });
    expect(badFian.some((i) => i.code === 'false_fianchetto_prep')).toBe(true);

    // Routine recapture with $7 (□) must be rejected
    const beforeRecap = parseOpeningMoves('1. e4 e5 2. Nf3 Nc6 3. d4 exd4').fen;
    const afterRecap = parseOpeningMoves('1. e4 e5 2. Nf3 Nc6 3. d4 exd4 4. Nxd4').fen;
    const badOnly = verifyAnnotationAtNode({
      fenBefore: beforeRecap,
      moveUci: 'f3d4',
      fenAfter: afterRecap,
      ply: 7,
      san: 'Nxd4',
      prevMoveUci: 'e5d4',
      comment: '',
      nags: [7],
      shapes: [],
    });
    expect(badOnly.some((i) => i.code === 'recapture_only_move')).toBe(true);

    // Invalid green arrow from an empty square must be rejected
    const badArrow = verifyAnnotationAtNode({
      fenBefore: beforeRecap,
      moveUci: 'f3d4',
      fenAfter: afterRecap,
      ply: 7,
      san: 'Nxd4',
      comment: '',
      nags: [],
      shapes: [{ color: 'G', from: 0x25, to: 0x33 }], // f3 is now empty after Nxd4!
    });
    expect(badArrow.some((i) => i.code === 'invalid_green_arrow')).toBe(true);
  });
});

interface OpeningAuditCase {
  eco: string;
  name: string;
  moves: string;
  side: RepertoireSide;
  elo: number;
  style: RepertoireStyle;
  lang: 'el' | 'en';
}

const OPENINGS_28: OpeningAuditCase[] = [
  { eco: 'C60', name: 'Ruy Lopez: Cozio Defense', moves: '1. e4 e5 2. Nf3 Nc6 3. Bb5 Nge7', side: 'black', elo: 1900, style: 'solid', lang: 'el' },
  { eco: 'C78', name: 'Ruy Lopez: Morphy Defense', moves: '1. e4 e5 2. Nf3 Nc6 3. Bb5 a6 4. Ba4 Nf6 5. O-O', side: 'white', elo: 2000, style: 'aggressive', lang: 'en' },
  { eco: 'C65', name: 'Ruy Lopez: Berlin Defense', moves: '1. e4 e5 2. Nf3 Nc6 3. Bb5 Nf6', side: 'black', elo: 2100, style: 'solid', lang: 'en' },
  { eco: 'B90', name: 'Sicilian Defense: Najdorf', moves: '1. e4 c5 2. Nf3 d6 3. d4 cxd4 4. Nxd4 Nf6 5. Nc3 a6', side: 'black', elo: 2000, style: 'aggressive', lang: 'el' },
  { eco: 'B70', name: 'Sicilian Defense: Dragon', moves: '1. e4 c5 2. Nf3 d6 3. d4 cxd4 4. Nxd4 Nf6 5. Nc3 g6', side: 'black', elo: 1600, style: 'aggressive', lang: 'en' },
  { eco: 'B22', name: 'Sicilian Defense: Alapin', moves: '1. e4 c5 2. c3', side: 'white', elo: 1500, style: 'solid', lang: 'el' },
  { eco: 'B23', name: 'Sicilian Defense: Closed', moves: '1. e4 c5 2. Nc3 Nc6 3. g3', side: 'white', elo: 1200, style: 'simple', lang: 'en' },
  { eco: 'C02', name: 'French Defense: Advance', moves: '1. e4 e6 2. d4 d5 3. e5 c5', side: 'black', elo: 1800, style: 'solid', lang: 'el' },
  { eco: 'C15', name: 'French Defense: Winawer', moves: '1. e4 e6 2. d4 d5 3. Nc3 Bb4', side: 'black', elo: 2000, style: 'aggressive', lang: 'en' },
  { eco: 'C03', name: 'French Defense: Tarrasch', moves: '1. e4 e6 2. d4 d5 3. Nd2', side: 'white', elo: 1700, style: 'solid', lang: 'en' },
  { eco: 'B18', name: 'Caro-Kann: Classical', moves: '1. e4 c6 2. d4 d5 3. Nc3 dxe4 4. Nxe4 Bf5', side: 'black', elo: 1600, style: 'solid', lang: 'el' },
  { eco: 'B12', name: 'Caro-Kann: Advance', moves: '1. e4 c6 2. d4 d5 3. e5 Bf5', side: 'white', elo: 1900, style: 'aggressive', lang: 'en' },
  { eco: 'C50', name: 'Italian Game: Giuoco Piano', moves: '1. e4 e5 2. Nf3 Nc6 3. Bc4 Bc5', side: 'white', elo: 1100, style: 'simple', lang: 'el' },
  { eco: 'C55', name: 'Italian Game: Two Knights', moves: '1. e4 e5 2. Nf3 Nc6 3. Bc4 Nf6', side: 'black', elo: 1800, style: 'aggressive', lang: 'en' },
  { eco: 'C45', name: 'Scotch Game', moves: '1. e4 e5 2. Nf3 Nc6 3. d4 exd4 4. Nxd4', side: 'white', elo: 1500, style: 'aggressive', lang: 'el' },
  { eco: 'C42', name: 'Petrov Defense', moves: '1. e4 e5 2. Nf3 Nf6', side: 'black', elo: 2000, style: 'solid', lang: 'en' },
  { eco: 'D37', name: 'Queens Gambit Declined', moves: '1. d4 d5 2. c4 e6 3. Nc3 Nf6', side: 'black', elo: 1900, style: 'solid', lang: 'el' },
  { eco: 'D10', name: 'Slav Defense', moves: '1. d4 d5 2. c4 c6', side: 'black', elo: 1800, style: 'solid', lang: 'en' },
  { eco: 'D45', name: 'Semi-Slav Defense', moves: '1. d4 d5 2. c4 c6 3. Nf3 Nf6 4. Nc3 e6', side: 'black', elo: 2100, style: 'aggressive', lang: 'el' },
  { eco: 'D20', name: 'Queens Gambit Accepted', moves: '1. d4 d5 2. c4 dxc4', side: 'white', elo: 1600, style: 'solid', lang: 'en' },
  { eco: 'E20', name: 'Nimzo-Indian Defense', moves: '1. d4 Nf6 2. c4 e6 3. Nc3 Bb4', side: 'black', elo: 2000, style: 'solid', lang: 'el' },
  { eco: 'E61', name: 'Kings Indian Defense', moves: '1. d4 Nf6 2. c4 g6 3. Nc3 Bg7', side: 'black', elo: 1800, style: 'aggressive', lang: 'en' },
  { eco: 'D85', name: 'Grunfeld Defense', moves: '1. d4 Nf6 2. c4 g6 3. Nc3 d5', side: 'black', elo: 2100, style: 'aggressive', lang: 'el' },
  { eco: 'A60', name: 'Modern Benoni', moves: '1. d4 Nf6 2. c4 c5 3. d5 e6', side: 'black', elo: 1900, style: 'aggressive', lang: 'en' },
  { eco: 'D02', name: 'London System', moves: '1. d4 d5 2. Bf4 Nf6 3. e3', side: 'white', elo: 1200, style: 'simple', lang: 'el' },
  { eco: 'A28', name: 'English Opening: Four Knights', moves: '1. c4 e5 2. Nc3 Nf6 3. Nf3 Nc6', side: 'white', elo: 1700, style: 'solid', lang: 'en' },
  { eco: 'A09', name: 'Reti Opening', moves: '1. Nf3 d5 2. c4', side: 'white', elo: 1900, style: 'solid', lang: 'el' },
  { eco: 'B01', name: 'Scandinavian Defense', moves: '1. e4 d5 2. exd5 Qxd5 3. Nc3 Qa5', side: 'black', elo: 1100, style: 'simple', lang: 'en' },
];

describe('28-Opening Automated Board-Verified Audit (0 comment errors across all lines)', () => {
  const signals = makeAuditSignals();

  it('audits all 28 diverse openings with 0 violations, 0 stripped annotations, and sparse >1400 Elo density', async () => {
    let totalChapters = 0;
    let totalNodes = 0;
    let highEloNodes = 0;
    let highEloCommented = 0;
    const allIssues: Array<{ opening: string; code: string; message: string; comment?: string }> = [];

    for (const tc of OPENINGS_28) {
      const parsedRoot = parseOpeningMoves(tc.moves);
      const res = await buildRepertoire({
        openingName: tc.name,
        eco: tc.eco,
        rootMovesSan: parsedRoot.movesSan,
        side: tc.side,
        elo: tc.elo,
        style: tc.style,
        depthMode: 'quick',
        lang: tc.lang,
        maxPositions: 24,
        signals,
      });

      expect(res.chapters.length, `${tc.name} produced no chapters`).toBeGreaterThanOrEqual(1);
      expect(res.stats.auditStripped, `${tc.name} had runtime-stripped annotations`).toBe(0);
      expect(res.combinedPgn).not.toMatch(/Leela:|GM Specialists:|\d+%|->|[\u2013\u2014]/);

      const games = parseGames(res.combinedPgn);
      expect(games.length, `${tc.name} PGN reparse mismatch`).toBe(res.chapters.length);

      for (const g of games) {
        totalChapters++;
        const summary = auditGameComments(g.game, tc.side);
        totalNodes += summary.totalNodes;
        if (tc.elo > 1400) {
          highEloNodes += summary.totalNodes;
          highEloCommented += summary.commentedNodes;
        }
        for (const iss of summary.issues) {
          allIssues.push({ opening: tc.name, code: iss.code, message: iss.message, comment: iss.comment });
        }
      }
    }

    expect(totalChapters).toBeGreaterThanOrEqual(OPENINGS_28.length * 2);
    expect(totalNodes).toBeGreaterThan(1500);
    expect(allIssues).toEqual([]);

    // Phase 1 clean PGN: zero robotic template prose (only verified moves, variations, NAGs, and optional trap arrows)
    expect(highEloCommented).toBe(0);
  });
});

describe('6 Coordinator Chess-Engine Fixes (Safety Gate searchmoves, □, Quiescence, Transpositions, Blunder Demotion)', () => {
  it('strictly enforces □ only when gap>=120cp, non-obvious capture, and human prior < 0.35 (never on exd4/Nxe5)', () => {
    // 9... exd4 pawn capture with >=120cp gap must NEVER earn □!
    const afterQxf3 = parseOpeningMoves('1. e4 e5 2. Nf3 Nc6 3. Bb5 Nge7 4. O-O Ng6 5. Re1 Bc5 6. c3 a6 7. Ba4 Nh4 8. d4 Nxf3+ 9. Qxf3').fen;
    const exd4Scored = scoreCandidateMoves({
      fen: afterQxf3,
      elo: 1900,
      style: 'solid',
      preset: presetForElo(1900),
      explorer: null,
      human: { source: 'maia2', moves: [{ uci: 'e5d4', san: 'exd4', p: 0.25 }] },
      leela: null,
      stockfish: {
        lines: [
          { uci: 'e5d4', san: 'exd4', cp: 10, mate: null, pvSan: ['exd4'], pvUci: ['e5d4'] },
          { uci: 'b7b5', san: 'b5', cp: -220, mate: null, pvSan: ['b5'], pvUci: ['b7b5'] },
        ],
      },
      dbTree: null,
      lastOppUci: 'd1f3',
    });
    expect(exd4Scored[0].san).toBe('exd4');
    expect(exd4Scored[0].isOnlyMove).toBe(false);

    // Quiet move with >=120cp gap: obvious to humans (p=0.55) -> NO □; non-obvious (p=0.14) -> YES □!
    const quietFen = parseOpeningMoves('1. e4 e5 2. Nf3 Nc6 3. Bb5 Nge7 4. O-O').fen;
    const obvious = scoreCandidateMoves({
      fen: quietFen,
      elo: 1900,
      style: 'solid',
      preset: presetForElo(1900),
      explorer: null,
      human: { source: 'maia2', moves: [{ uci: 'g7g6', san: 'g6', p: 0.55 }] },
      leela: null,
      stockfish: {
        lines: [
          { uci: 'g7g6', san: 'g6', cp: 15, mate: null, pvSan: ['g6'], pvUci: ['g7g6'] },
          { uci: 'd7d6', san: 'd6', cp: -140, mate: null, pvSan: ['d6'], pvUci: ['d7d6'] },
        ],
      },
      dbTree: null,
    });
    expect(obvious[0].isOnlyMove).toBe(false);

    const hidden = scoreCandidateMoves({
      fen: quietFen,
      elo: 1900,
      style: 'solid',
      preset: presetForElo(1900),
      explorer: null,
      human: { source: 'maia2', moves: [{ uci: 'g7g6', san: 'g6', p: 0.14 }] },
      leela: null,
      stockfish: {
        lines: [
          { uci: 'g7g6', san: 'g6', cp: 15, mate: null, pvSan: ['g6'], pvUci: ['g7g6'] },
          { uci: 'd7d6', san: 'd6', cp: -140, mate: null, pvSan: ['d6'], pvUci: ['d7d6'] },
        ],
      },
      dbTree: null,
    });
    expect(hidden[0].isOnlyMove).toBe(true);
  });

  it('prefers healthy played aggressive moves over 0-game chaotic computer novelties when rich book exists', () => {
    const fen = parseOpeningMoves('1. e4 e5 2. Nf3 Nc6 3. Bb5 Nge7 4. O-O').fen;
    const ranked = scoreCandidateMoves({
      fen,
      elo: 1900,
      style: 'aggressive',
      preset: presetForElo(1900),
      explorer: {
        total: 4000,
        moves: [
          { uci: 'g7g6', san: 'g6', total: 2200, freq: 0.55, score: 0.5 },
          { uci: 'd7d6', san: 'd6', total: 1200, freq: 0.3, score: 0.48 },
        ],
      },
      dbTree: {
        total: 500,
        moves: [{ uci: 'g7g6', san: 'g6', count: 320, score: 0.51 }],
      },
      human: {
        source: 'maia2',
        moves: [{ uci: 'g7g6', san: 'g6', p: 0.48 }],
      },
      leela: {
        wdl: [0.32, 0.38, 0.3],
        sharpness: 0.55,
        moves: [
          { uci: 'g7g6', san: 'g6', p: 0.42, visits: 120, q: 0.0, v: 0.0, wdl: [0.32, 0.38, 0.3], sharpness: 0.52 },
          // 0-game computer weirdo with high sharpness only!
          { uci: 'h7h5', san: 'h5', p: 0.04, visits: 30, q: -0.02, v: -0.02, wdl: [0.36, 0.2, 0.44], sharpness: 0.85 },
        ],
      },
      stockfish: {
        lines: [
          { uci: 'g7g6', san: 'g6', cp: -10, mate: null, pvSan: ['g6'], pvUci: ['g7g6'] },
          { uci: 'h7h5', san: 'h5', cp: -20, mate: null, pvSan: ['h5'], pvUci: ['h7h5'] },
        ],
      },
    });
    expect(ranked[0].san).toBe('g6');
  });

  it('runs targeted Stockfish searchmoves on popular Explorer theory missing from MultiPV instead of blindly dropping it', async () => {
    const cozio = parseOpeningMoves('1. e4 e5 2. Nf3 Nc6 3. Bb5 Nge7');
    const afterOO = parseOpeningMoves('1. e4 e5 2. Nf3 Nc6 3. Bb5 Nge7 4. O-O').fen;
    let sawSearchmovesForG6 = false;

    const res = await buildRepertoire({
      openingName: 'Cozio Searchmoves Test',
      rootMovesSan: cozio.movesSan,
      side: 'black',
      elo: 1900,
      style: 'solid',
      maxPositions: 8,
      maxExtraFullMoves: 2,
      signals: {
        explorer: async (fen) => {
          if (fen.startsWith(afterOO.split(' ').slice(0, 4).join(' '))) {
            return {
              total: 5000,
              moves: [{ uci: 'g7g6', san: 'g6', total: 3500, freq: 0.7, score: 0.51 }],
            };
          }
          const p = Position.fromFen(fen);
          const m = p.parseSan('O-O') || p.legalMoves()[0];
          return { total: 1000, moves: [{ uci: p.moveToUci(m), san: p.san(m), total: 1000, freq: 1, score: 0.5 }] };
        },
        stockfish: async (fen, _multipv, _sig, searchmoves) => {
          const p = Position.fromFen(fen);
          if (fen.startsWith(afterOO.split(' ').slice(0, 4).join(' '))) {
            if (searchmoves?.includes('g7g6')) {
              sawSearchmovesForG6 = true;
              return { lines: [{ uci: 'g7g6', san: 'g6', cp: -18, mate: null, pvSan: ['g6'], pvUci: ['g7g6'] }] };
            }
            // Initial MultiPV omits g6 even though g6 only loses 8cp vs d6!
            return {
              lines: [
                { uci: 'd7d6', san: 'd6', cp: -10, mate: null, pvSan: ['d6'], pvUci: ['d7d6'] },
                { uci: 'a7a6', san: 'a6', cp: -14, mate: null, pvSan: ['a6'], pvUci: ['a7a6'] },
              ],
            };
          }
          const m = p.legalMoves()[0];
          return { lines: [{ uci: p.moveToUci(m), san: p.san(m), cp: 0, mate: null, pvSan: [p.san(m)], pvUci: [p.moveToUci(m)] }] };
        },
      },
    });

    expect(sawSearchmovesForG6).toBe(true);
    // g6 (70% Explorer, only 8cp behind d6) must be evaluated via searchmoves and chosen!
    expect(res.chapters[0].pgn).toContain('4. O-O g6');
  });

  it('demotes a low-Elo #1 opponent blunder to a punishment sideline with 2-4 ply quiescence and keeps sound reply as mainline', async () => {
    const start = parseOpeningMoves('1. e4 e5 2. Nf3 Nc6 3. Bb5 Nge7 4. O-O');
    const afterG6 = parseOpeningMoves('1. e4 e5 2. Nf3 Nc6 3. Bb5 Nge7 4. O-O g6').fen.split(' ').slice(0, 4).join(' ');
    const afterBlunder = parseOpeningMoves('1. e4 e5 2. Nf3 Nc6 3. Bb5 Nge7 4. O-O g6 5. Nxe5').fen.split(' ').slice(0, 4).join(' ');

    const res = await buildRepertoire({
      openingName: 'Cozio Blunder Demotion',
      rootMovesSan: start.movesSan,
      side: 'black',
      elo: 1000,
      style: 'solid',
      maxPositions: 18,
      maxExtraFullMoves: 4,
      signals: {
        explorer: async (fen) => {
          const p = Position.fromFen(fen);
          const f4 = fen.split(' ').slice(0, 4).join(' ');
          if (f4 === afterG6) {
            // At 1000 Elo, White's #1 most common move (60%) is blunder 5. Nxe5?, #2 (40%) is sound 5. c3!
            return {
              total: 1000,
              moves: [
                { uci: 'f3e5', san: 'Nxe5', total: 600, freq: 0.6, score: 0.3 },
                { uci: 'c2c3', san: 'c3', total: 400, freq: 0.4, score: 0.5 },
              ],
            };
          }
          const top = p.legalMoves().sort((a, b) => openingHeuristicScore(p, b) - openingHeuristicScore(p, a))[0];
          return { total: 500, moves: [{ uci: p.moveToUci(top), san: p.san(top), total: 500, freq: 1, score: 0.5 }] };
        },
        stockfish: async (fen) => {
          const p = Position.fromFen(fen);
          const f4 = fen.split(' ').slice(0, 4).join(' ');
          if (f4 === start.fen.split(' ').slice(0, 4).join(' ')) {
            return { lines: [{ uci: 'g7g6', san: 'g6', cp: 0, mate: null, pvSan: ['g6'], pvUci: ['g7g6'] }] };
          }
          if (f4 === afterBlunder) {
            // Black wins a piece (+320cp) after 5. Nxe5? Nxe5!
            return { lines: [{ uci: 'c6e5', san: 'Nxe5', cp: 320, mate: null, pvSan: ['Nxe5'], pvUci: ['c6e5'] }] };
          }
          const top = p.legalMoves().sort((a, b) => openingHeuristicScore(p, b) - openingHeuristicScore(p, a))[0];
          return { lines: [{ uci: p.moveToUci(top), san: p.san(top), cp: 10, mate: null, pvSan: [p.san(top)], pvUci: [p.moveToUci(top)] }] };
        },
      },
    });

    const parsed = parseGames(res.combinedPgn);
    expect(parsed.length).toBeGreaterThanOrEqual(1);
    const mainlineSan = parsed[0].game.mainline().map((n) => n.san);
    // Sound move 5. c3 must be the chapter mainline, while blunder 5. Nxe5? is demoted to a variation!
    expect(mainlineSan).toContain('c3');
    expect(mainlineSan).not.toContain('Nxe5');
    // And the blunder punishment sideline must include 5. Nxe5 $2 Nxe5 $1 AND continue with quiescence (at least 1 more move pair)!
    expect(res.combinedPgn).toMatch(/5\.\s*Nxe5\s*\$2\s*Nxe5\s*\$1\s+6\./);
  });

  it('maintains transposition consistency (same FEN -> same move) and enforces □ cooldown across consecutive plies', async () => {
    // 1. e4 e5 2. Nf3 Nc6 3. Bb5 Nge7 4. O-O g6 5. c3 Bg7 (transposes with 4. c3 g6 5. O-O Bg7)
    const root = parseOpeningMoves('1. e4 e5 2. Nf3 Nc6 3. Bb5 Nge7');
    let evalCalls = 0;
    const res = await buildRepertoire({
      openingName: 'Cozio Transposition Test',
      rootMovesSan: root.movesSan,
      side: 'black',
      elo: 1800,
      style: 'solid',
      maxPositions: 16,
      maxExtraFullMoves: 4,
      signals: {
        explorer: async (fen) => {
          const p = Position.fromFen(fen);
          const legal = p.legalMoves().sort((a, b) => openingHeuristicScore(p, b) - openingHeuristicScore(p, a));
          if (fen === root.fen) {
            // Root chapters: 4. O-O and 4. c3
            const oo = p.parseSan('O-O')!;
            const c3 = p.parseSan('c3')!;
            return {
              total: 1000,
              moves: [
                { uci: p.moveToUci(oo), san: 'O-O', total: 550, freq: 0.55, score: 0.5 },
                { uci: p.moveToUci(c3), san: 'c3', total: 450, freq: 0.45, score: 0.5 },
              ],
            };
          }
          // After 4. O-O g6 -> 5. c3; after 4. c3 g6 -> 5. O-O (reaches exact same FEN via different lastOppUci!)
          const pref = p.parseSan('c3') || p.parseSan('O-O') || legal[0];
          return { total: 500, moves: [{ uci: p.moveToUci(pref), san: p.san(pref), total: 500, freq: 1, score: 0.5 }] };
        },
        human: async (fen) => {
          const p = Position.fromFen(fen);
          const m = p.parseSan('g6') || p.parseSan('Bg7') || p.legalMoves()[0];
          // Low prior (0.12) on every move to try to trigger back-to-back □
          return { source: 'maia2', moves: [{ uci: p.moveToUci(m), san: p.san(m), p: 0.12 }] };
        },
        stockfish: async (fen) => {
          evalCalls++;
          const p = Position.fromFen(fen);
          const legal = p.legalMoves();
          const m1 = p.parseSan('g6') || p.parseSan('Bg7') || legal[0];
          const m2 = legal.find((x) => x !== m1) ?? m1;
          // Huge 180cp gap on every move -> tests that □ cooldown prevents consecutive $7 within <6 plies!
          return {
            lines: [
              { uci: p.moveToUci(m1), san: p.san(m1), cp: 15, mate: null, pvSan: [p.san(m1)], pvUci: [p.moveToUci(m1)] },
              { uci: p.moveToUci(m2), san: p.san(m2), cp: -165, mate: null, pvSan: [p.san(m2)], pvUci: [p.moveToUci(m2)] },
            ],
          };
        },
      },
    });

    expect(evalCalls).toBeGreaterThan(0);
    const parsed = parseGames(res.combinedPgn);
    expect(parsed.length).toBe(2);
    // Both chapters transpose to the exact same position after move 5 and must pick the exact same move 5... Bg7!
    expect(parsed[0].game.mainline().map((n) => n.san)).toContain('Bg7');
    expect(parsed[1].game.mainline().map((n) => n.san)).toContain('Bg7');
    // Verify NO chapter has two $7 (□) NAGs within < 6 plies along the same line!
    for (const g of parsed) {
      let lastOnlyPly = -99;
      for (const node of g.game.mainline()) {
        if (node.nags.includes(7)) {
          expect(node.ply - lastOnlyPly).toBeGreaterThanOrEqual(6);
          lastOnlyPly = node.ply;
        }
      }
    }
  });
});

describe('Ruru Coach (coachMove) Board-Verified Audit across opening & tactical motifs', () => {
  it('passes auditCoachMove with 0 violations on diverse opening, tactical, and Coach 2.0 moves', () => {
    const scenarios: CoachInput[] = [
      // 1. Opening pin: 10... Bg4 pinning Nf3 to Qd1
      {
        fen: parseOpeningMoves('1. e4 e5 2. Nf3 Nc6 3. Bb5 Nge7 4. O-O g6 5. c3 a6 6. Ba4 Bg7 7. d4 exd4 8. cxd4 O-O 9. Nc3 d5 10. e5').fen,
        uci: 'c8g4',
        cls: 'best',
        best: ['c8g4'],
        reply: ['c1e3', 'f7f6'],
        before: { cp: 15, mate: null },
        after: { cp: 10, mate: null },
        phase: 'opening',
        ply: 20,
      },
      // 2. Rook to open/half-open file (Re1)
      {
        fen: parseOpeningMoves('1. e4 e5 2. Nf3 Nc6 3. Bb5 a6 4. Ba4 Nf6 5. O-O Nxe4 6. d4 b5 7. Bb3 d5 8. dxe5 Be6').fen,
        uci: 'f1e1',
        cls: 'best',
        best: ['f1e1'],
        reply: ['f8e7'],
        before: { cp: 30, mate: null },
        after: { cp: 35, mate: null },
        phase: 'opening',
        ply: 17,
      },
      // 3. Blunder leaving a piece hanging (4... Bc5? -> 5. Nxe5? or simple hanging knight)
      {
        fen: parseOpeningMoves('1. e4 e5 2. Nf3 Nc6 3. Bc4 Nf6').fen,
        uci: 'f3g5',
        cls: 'good',
        best: ['f3g5'],
        reply: ['d7d5', 'e4d5'],
        before: { cp: 20, mate: null },
        after: { cp: 25, mate: null },
        phase: 'opening',
        ply: 7,
        leela: { sharpnessBefore: 0.32, sharpness: 0.72 },
      },
      // 4. Coach 2.0 practical trap (valid legal trap reply)
      {
        fen: parseOpeningMoves('1. e4 e5 2. Nf3 Nc6 3. Bb5 Nge7').fen,
        uci: 'c2c3',
        cls: 'best',
        best: ['c2c3'],
        reply: ['d7d6'],
        before: { cp: 30, mate: null },
        after: { cp: 35, mate: null },
        phase: 'opening',
        ply: 7,
        humanTrap: { errorSan: 'Ng6', errorProb: 0.34, punishCp: 190 },
      },
      // 5. Coach 2.0 illegal trap reply must be ignored (0 audit issues!)
      {
        fen: parseOpeningMoves('1. e4 e5 2. Nf3 Nc6 3. Bb5 Nge7').fen,
        uci: 'c2c3',
        cls: 'best',
        best: ['c2c3'],
        reply: ['d7d6'],
        before: { cp: 30, mate: null },
        after: { cp: 35, mate: null },
        phase: 'opening',
        ply: 7,
        humanTrap: { errorSan: 'Bd6', errorProb: 0.45, punishCp: 220 },
      },
      // 6. Central pawn break in French Advance (3... c5)
      {
        fen: parseOpeningMoves('1. e4 e6 2. d4 d5 3. e5').fen,
        uci: 'c7c5',
        cls: 'best',
        best: ['c7c5'],
        reply: ['c2c3', 'b8c6'],
        before: { cp: 25, mate: null },
        after: { cp: 20, mate: null },
        phase: 'opening',
        ply: 6,
      },
    ];

    for (const sc of scenarios) {
      const out = coachMove(sc);
      const issues = auditCoachMove(sc, out);
      expect(issues, `Coach audit failed for ${sc.uci} in ${sc.fen}: ${JSON.stringify(issues)}`).toEqual([]);
    }
  });
});
