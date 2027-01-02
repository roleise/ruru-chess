/**
 * Signal 6: Board-verified structural & strategic facts (pure deterministic, zero LLM).
 * Inspects pawn structures, open/half-open files, legal pawn breaks, outposts, bishop quality,
 * king safety, development, and produces verified visual arrows ([%cal]) and square highlights ([%csl]).
 */
import { BISHOP, BLACK, F_CAPTURE, FILES, KING, KNIGHT, PAWN, Position, QUEEN, ROOK, WHITE, moveFrom, moveTo, squareName } from '../chess.ts';
import type { Shape } from '../game.ts';
import { pawnMasks } from '../pawns.ts';
import { isImmediatePawnBreak, isImmediateRookActivation } from './audit.ts';
import type { OutpostFact, PawnBreakFact, PositionFacts, RepertoireSide } from './types.ts';

const CENTER_FILES = new Set([2, 3, 4, 5]); // c, d, e, f

function fileHasPawn(mask: Uint8Array, f: number): boolean {
  const bit = 1 << f;
  for (let r = 1; r <= 6; r++) if (mask[r] & bit) return true;
  return false;
}

function pawnCountInRange(mask: Uint8Array, f0: number, f1: number): number {
  let n = 0;
  for (let r = 1; r <= 6; r++) {
    for (let f = f0; f <= f1; f++) if (mask[r] & (1 << f)) n++;
  }
  return n;
}

function hasPawnAt(mask: Uint8Array, f: number, r: number): boolean {
  return f >= 0 && f <= 7 && r >= 1 && r <= 6 && Boolean(mask[r] & (1 << f));
}

function isIsolatedFile(mask: Uint8Array, f: number): boolean {
  if (!fileHasPawn(mask, f)) return false;
  const left = f > 0 && fileHasPawn(mask, f - 1);
  const right = f < 7 && fileHasPawn(mask, f + 1);
  return !left && !right;
}

function isDarkSquare(sq: number): boolean {
  return (((sq >> 4) + (sq & 7)) & 1) === 0;
}

function castledState(pos: Position, color: number): 'K' | 'Q' | 'none' {
  const k = pos.kingSq[color];
  const r = k >> 4;
  const f = k & 7;
  const homeRank = color === WHITE ? 0 : 7;
  if (r !== homeRank) return 'none';
  if (f >= 6) return 'K';
  if (f <= 2) return 'Q';
  return 'none';
}

function countDevelopedMinors(pos: Position, color: number): number {
  const homeRank = color === WHITE ? 0 : 7;
  let totalMinors = 0;
  let onHome = 0;
  for (let sq = 0; sq < 128; sq++) {
    if (sq & 0x88) {
      sq += 7;
      continue;
    }
    const p = pos.board[sq];
    if (!p || p >> 3 !== color) continue;
    const t = p & 7;
    if (t === KNIGHT || t === BISHOP) {
      totalMinors++;
      if (sq >> 4 === homeRank) onHome++;
    }
  }
  return Math.max(0, totalMinors - onHome);
}

/** Find verified pawn breaks for `side` (legal pawn advances attacking an enemy pawn in the center/flank). */
function findPawnBreaks(pos: Position, side: RepertoireSide): PawnBreakFact[] {
  const color = side === 'white' ? WHITE : BLACK;
  const enemyPawn = PAWN | ((color ^ 1) << 3);
  const ownPawn = PAWN | (color << 3);
  const dir = color === WHITE ? 16 : -16;
  const out: PawnBreakFact[] = [];
  const seen = new Set<string>();

  // If it's `side`'s turn we verify against legalMoves directly; otherwise check pseudo-push cleanly
  const work = Position.fromFen(pos.fen());
  if (work.turn === color) {
    for (const m of work.legalMoves()) {
      const from = moveFrom(m);
      const to = moveTo(m);
      if (work.board[from] !== ownPawn) continue;
      // Non-capture advance on the central battle ranks (4th/5th rank) challenging an enemy pawn
      if ((from & 7) !== (to & 7)) continue;
      const toFile = to & 7;
      const toRank = to >> 4;
      if (toFile < 1 || toFile > 6 || (toRank !== 3 && toRank !== 4)) continue;
      const leftAtt = to + dir - 1;
      const rightAtt = to + dir + 1;
      const attacksEnemyPawn =
        (!(leftAtt & 0x88) && work.board[leftAtt] === enemyPawn) ||
        (!(rightAtt & 0x88) && work.board[rightAtt] === enemyPawn);
      if (!attacksEnemyPawn) continue;
      const uci = work.moveToUci(m);
      if (seen.has(uci)) continue;
      seen.add(uci);
      out.push({ side, uci, san: work.san(m), from, to });
    }
  } else {
    // Check 1-step or 2-step unobstructed pawn breaks from `side`'s pawns
    const startRank = color === WHITE ? 1 : 6;
    for (let sq = 0x10; sq < 0x70; sq++) {
      if (sq & 0x88) {
        sq += 7;
        continue;
      }
      if (pos.board[sq] !== ownPawn) continue;
      const f = sq & 7;
      if (f < 1 || f > 6) continue;
      const steps = sq >> 4 === startRank ? [1, 2] : [1];
      for (const s of steps) {
        const to = sq + dir * s;
        if (to & 0x88 || pos.board[to] !== 0) break;
        const toRank = to >> 4;
        if (toRank !== 3 && toRank !== 4) continue;
        const leftAtt = to + dir - 1;
        const rightAtt = to + dir + 1;
        const attacksEnemyPawn =
          (!(leftAtt & 0x88) && pos.board[leftAtt] === enemyPawn) ||
          (!(rightAtt & 0x88) && pos.board[rightAtt] === enemyPawn);
        if (!attacksEnemyPawn) continue;
        const sqStr = squareName(to);
        const uci = squareName(sq) + sqStr;
        if (seen.has(uci)) continue;
        seen.add(uci);
        out.push({ side, uci, san: sqStr, from: sq, to });
      }
    }
  }
  // Prefer central/key breaks (c, d, e, f) over wing breaks
  out.sort((a, b) => Number(CENTER_FILES.has(b.to & 7)) - Number(CENTER_FILES.has(a.to & 7)));
  return out.slice(0, 3);
}

/** Find verified outposts on ranks 4..6 (White) or 3..5 (Black) protected by own pawn and safe from enemy pawns. */
function findOutposts(w: Uint8Array, b: Uint8Array): OutpostFact[] {
  const out: OutpostFact[] = [];
  const check = (side: RepertoireSide) => {
    const own = side === 'white' ? w : b;
    const opp = side === 'white' ? b : w;
    const ranks = side === 'white' ? [3, 4] : [4, 3]; // classic central outposts on 4th/5th ranks
    const supportDelta = side === 'white' ? -1 : 1;
    for (const r of ranks) {
      for (let f = 2; f <= 5; f++) {
        // Protected by an own pawn
        const supR = r + supportDelta;
        const supported = hasPawnAt(own, f - 1, supR) || hasPawnAt(own, f + 1, supR);
        if (!supported) continue;
        // Cannot be attacked by any enemy pawn on adjacent files ahead of r
        let chaseable = false;
        for (const af of [f - 1, f + 1]) {
          if (af < 0 || af > 7) continue;
          if (side === 'white') {
            for (let er = r + 1; er <= 6; er++) if (hasPawnAt(opp, af, er)) chaseable = true;
          } else {
            for (let er = r - 1; er >= 1; er--) if (hasPawnAt(opp, af, er)) chaseable = true;
          }
        }
        if (chaseable) continue;
        const sq = (r << 4) | f;
        out.push({ side, sq, name: squareName(sq) });
      }
    }
  };
  check('white');
  check('black');
  return out.slice(0, 4);
}

function bishopStats(pos: Position, color: number, ownMask: Uint8Array): { pair: boolean; bad: boolean } {
  const bishops: number[] = [];
  for (let sq = 0; sq < 128; sq++) {
    if (sq & 0x88) {
      sq += 7;
      continue;
    }
    const p = pos.board[sq];
    if (p && p >> 3 === color && (p & 7) === BISHOP) bishops.push(sq);
  }
  const hasBad = bishops.some((bsq) => {
    const dark = isDarkSquare(bsq);
    let sameCenterPawns = 0;
    for (let r = 1; r <= 6; r++) {
      for (let f = 2; f <= 5; f++) {
        if (ownMask[r] & (1 << f)) {
          if (isDarkSquare((r << 4) | f) === dark) sameCenterPawns++;
        }
      }
    }
    return sameCenterPawns >= 3;
  });
  return { pair: bishops.length >= 2, bad: hasBad };
}

/**
 * Extract deterministic, board-verified strategic facts and visual annotations from a position.
 */
export function extractPositionFacts(fen: string, perspective: RepertoireSide): PositionFacts {
  const pos = Position.fromFen(fen);
  const w = new Uint8Array(8);
  const b = new Uint8Array(8);
  pawnMasks(pos, w, b);

  const openFiles: string[] = [];
  const halfOpenWhite: string[] = [];
  const halfOpenBlack: string[] = [];
  for (let f = 0; f < 8; f++) {
    const hw = fileHasPawn(w, f);
    const hb = fileHasPawn(b, f);
    if (!hw && !hb) openFiles.push(FILES[f]);
    else if (!hw && hb) halfOpenWhite.push(FILES[f]);
    else if (hw && !hb) halfOpenBlack.push(FILES[f]);
  }

  const structures: string[] = [];
  if (isIsolatedFile(w, 3)) structures.push('iqp_white');
  if (isIsolatedFile(b, 3)) structures.push('iqp_black');
  if (fileHasPawn(w, 2) && fileHasPawn(w, 3) && !fileHasPawn(w, 1) && !fileHasPawn(w, 4)) structures.push('hanging_white');
  if (fileHasPawn(b, 2) && fileHasPawn(b, 3) && !fileHasPawn(b, 1) && !fileHasPawn(b, 4)) structures.push('hanging_black');
  if (hasPawnAt(w, 3, 3) && hasPawnAt(w, 4, 4) && hasPawnAt(b, 3, 4) && hasPawnAt(b, 4, 5)) structures.push('french_chain');
  if (hasPawnAt(w, 3, 4) && hasPawnAt(w, 4, 3) && hasPawnAt(b, 3, 5) && hasPawnAt(b, 4, 4)) structures.push('kid_chain');
  if (hasPawnAt(w, 4, 3) && hasPawnAt(b, 4, 4) && !hasPawnAt(w, 3, 3) && !hasPawnAt(b, 3, 4)) structures.push('open_e4e5');
  if (hasPawnAt(w, 3, 3) && hasPawnAt(b, 3, 4)) structures.push('closed_d4d5');
  if (hasPawnAt(w, 2, 1) && hasPawnAt(w, 3, 3) && !fileHasPawn(w, 4) && hasPawnAt(b, 2, 5) && hasPawnAt(b, 3, 4)) structures.push('carlsbad');

  const wQ = pawnCountInRange(w, 0, 2);
  const bQ = pawnCountInRange(b, 0, 2);
  const wK = pawnCountInRange(w, 5, 7);
  const bK = pawnCountInRange(b, 5, 7);
  if (wQ > bQ) structures.push('white_q_majority');
  if (bQ > wQ) structures.push('black_q_majority');
  if (wK > bK) structures.push('white_k_majority');
  if (bK > wK) structures.push('black_k_majority');

  const ownBreaks = findPawnBreaks(pos, perspective);
  const oppBreaks = findPawnBreaks(pos, perspective === 'white' ? 'black' : 'white');
  const pawnBreaks = [...ownBreaks, ...oppBreaks.slice(0, 1)];
  const outposts = findOutposts(w, b);

  const wBish = bishopStats(pos, WHITE, w);
  const bBish = bishopStats(pos, BLACK, b);
  const whiteCastled = castledState(pos, WHITE);
  const blackCastled = castledState(pos, BLACK);
  const oppositeCastling = (whiteCastled === 'K' && blackCastled === 'Q') || (whiteCastled === 'Q' && blackCastled === 'K');
  const developedWhite = countDevelopedMinors(pos, WHITE);
  const developedBlack = countDevelopedMinors(pos, BLACK);

  // Build concise, deterministic Greek + English strategic plans & visual shapes
  const ideasEl: string[] = [];
  const ideasEn: string[] = [];
  const shapes: Shape[] = [];

  if (ownBreaks.length) {
    const br = ownBreaks[0];
    ideasEl.push(`βασικό σπάσιμο πιονιού με ${br.san}`);
    ideasEn.push(`key pawn break with ${br.san}`);
    shapes.push({ color: 'G', from: br.from, to: br.to });
  }

  const ownOutpost = outposts.find((o) => o.side === perspective);
  if (ownOutpost) {
    ideasEl.push(`έλεγχο του ισχυρού τετραγώνου ${ownOutpost.name}`);
    ideasEn.push(`control of the ${ownOutpost.name} outpost`);
    shapes.push({ color: 'Y', from: ownOutpost.sq, to: ownOutpost.sq });
  }

  if (structures.includes('french_chain')) {
    ideasEl.push(perspective === 'white' ? 'χώρο στην πτέρυγα του βασιλιά' : 'πίεση στη βάση της αλυσίδας στο d4');
    ideasEn.push(perspective === 'white' ? 'kingside space advantage' : 'pressure against the d4 chain base');
  } else if (structures.includes('kid_chain')) {
    ideasEl.push(perspective === 'white' ? 'επίθεση στην πτέρυγα της βασίλισσας' : 'αντεπίθεση στην πτέρυγα του βασιλιά');
    ideasEn.push(perspective === 'white' ? 'queenside expansion' : 'kingside counterattack');
  } else if (structures.includes('iqp_white') || structures.includes('iqp_black')) {
    const hasIqp = (perspective === 'white') === structures.includes('iqp_white');
    ideasEl.push(hasIqp ? 'ενεργό παιχνίδι κομματιών με το απομονωμένο πιόνι δ' : 'μπλοκάρισμα μπροστά από το απομονωμένο πιόνι δ');
    ideasEn.push(hasIqp ? 'active piece play around the isolated d-pawn' : 'blockading the isolated d-pawn');
  }

  const ownHalfOpen = perspective === 'white' ? halfOpenWhite : halfOpenBlack;
  const keyFile = openFiles.find((f) => 'cde'.includes(f)) ?? ownHalfOpen.find((f) => 'cde'.includes(f));
  if (keyFile) {
    const isOpen = openFiles.includes(keyFile);
    ideasEl.push(isOpen ? `εκμετάλλευση της ανοιχτής στήλης ${keyFile}` : `πίεση στην ημιανοιχτή στήλη ${keyFile}`);
    ideasEn.push(isOpen ? `fighting for the open ${keyFile}-file` : `pressure along the half-open ${keyFile}-file`);
  }

  const ownPair = perspective === 'white' ? wBish.pair && !bBish.pair : bBish.pair && !wBish.pair;
  if (ownPair) {
    ideasEl.push('άνοιγμα της θέσης για το ζευγάρι αξιωματικών');
    ideasEn.push('opening lines for the bishop pair');
  }

  const ownCastled = perspective === 'white' ? whiteCastled : blackCastled;
  const ownDev = perspective === 'white' ? developedWhite : developedBlack;
  if (ownDev < 3) {
    ideasEl.push('γρήγορη ανάπτυξη των ελαφριών κομματιών');
    ideasEn.push('rapid minor-piece development');
  }
  if (ownCastled === 'none' && ideasEl.length < 2) {
    ideasEl.push('ασφάλεια του βασιλιά με ροκέ');
    ideasEn.push('king safety via castling');
  }
  if (oppositeCastling) {
    ideasEl.push('επιθετική κούρσα πιονιών σε αντίθετα ροκέ');
    ideasEn.push('opposite-side castling pawn storm');
  }

  // Add opponent break warning arrow if relevant
  if (oppBreaks.length && shapes.length < 3) {
    shapes.push({ color: 'R', from: oppBreaks[0].from, to: oppBreaks[0].to });
  }

  // Highlight rook placement on open/half-open file if no arrow yet
  if (shapes.length === 0 && keyFile) {
    const fi = FILES.indexOf(keyFile);
    const homeR = perspective === 'white' ? 0 : 7;
    const targetSq = (homeR << 4) | fi;
    // Check if an own rook can visually target this file
    const ownRook = ROOK | ((perspective === 'white' ? WHITE : BLACK) << 3);
    for (let f = 0; f < 8; f++) {
      const sq = (homeR << 4) | f;
      if (pos.board[sq] === ownRook && sq !== targetSq) {
        shapes.push({ color: 'G', from: sq, to: targetSq });
        break;
      }
    }
  }

  const topEl = ideasEl.slice(0, 2);
  const topEn = ideasEn.slice(0, 2);
  const planEl = topEl.length ? `Στόχος: ${topEl.join(' και ')}.` : 'Στόχος: έλεγχος του κέντρου και αρμονική ανάπτυξη.';
  const planEn = topEn.length ? `Plan: ${topEn.join(' and ')}.` : 'Plan: central control and harmonious piece development.';

  return {
    structures,
    openFiles,
    halfOpenWhite,
    halfOpenBlack,
    pawnBreaks,
    outposts,
    bishopPairWhite: wBish.pair,
    bishopPairBlack: bBish.pair,
    badBishopWhite: wBish.bad,
    badBishopBlack: bBish.bad,
    whiteCastled,
    blackCastled,
    oppositeCastling,
    developedWhite,
    developedBlack,
    planEl,
    planEn,
    shapes,
  };
}

export interface VerifiedPvPlan {
  /** Verified quiet (non-capture) SAN moves our side plays in Leela's continuation */
  quietMoves: string[];
  /** Formatted 2-side tactical continuation when Leela's PV is forcing captures ("12. Bxc6 Nxc6 13. exf6 Bxf6") */
  tacticalLine: string;
  /** Verified pawn break actually played by our side in the engine PV */
  pawnBreak: { san: string; from: number; to: number } | null;
  /** Verified rook activation actually played by our side in the engine PV */
  rookFile: { san: string; file: string; from: number; to: number } | null;
  /** Whether our side castles in the engine PV */
  castles: boolean;
  /** Verified board arrow(s) strictly from pieces already standing on `from` at `fen` */
  shapes: Shape[];
  /** Concise verified middlegame continuation text (Greek & English) */
  summaryEl: string;
  summaryEn: string;
}

/**
 * Extract concrete, 100% engine-verified strategic plans strictly from Leela's (or Stockfish's) actual PV
 * starting at `fen`. NEVER glues one side's moves together (no "A -> B -> C" and no blocked future moves):
 * emits ONLY either (1) an immediately playable pawn break on `fen`, (2) an immediately playable rook activation
 * to an open/half-open file on `fen`, or (3) a verified 2-side legal continuation directly from `fen`.
 */
export function extractPvPlan(fen: string, side: RepertoireSide, pvUci: string[]): VerifiedPvPlan | null {
  if (!pvUci.length) return null;
  const startPos = Position.fromFen(fen);
  const pos = Position.fromFen(fen);
  const wantColor = side === 'white' ? WHITE : BLACK;

  const quietMoves: string[] = [];
  const fullSeq: string[] = [];
  let pawnBreak: { san: string; from: number; to: number } | null = null;
  let rookFile: { san: string; file: string; from: number; to: number } | null = null;

  for (let i = 0; i < Math.min(6, pvUci.length); i++) {
    const m = pos.parseUci(pvUci[i]);
    if (!m) break;
    const turn = pos.turn;
    const from = moveFrom(m);
    const to = moveTo(m);
    const movedPiece = pos.board[from];
    const piece = movedPiece & 7;
    const san = pos.san(m);
    const isCapture = Boolean(m & F_CAPTURE);
    const pieceAlreadyHere = startPos.board[from] === movedPiece;

    if (i < 4) {
      const moveNum = pos.fullmove;
      if (turn === WHITE) fullSeq.push(`${moveNum}. ${san}`);
      else if (i === 0) fullSeq.push(`${moveNum}... ${san}`);
      else fullSeq.push(san);
    }

    if (turn === wantColor && !isCapture) {
      quietMoves.push(san);
      const toFile = to & 7;
      if (
        piece === PAWN &&
        !pawnBreak &&
        pieceAlreadyHere &&
        isImmediatePawnBreak(startPos, wantColor, to)
      ) {
        pawnBreak = { san, from, to };
      } else if (
        piece === ROOK &&
        !rookFile &&
        pieceAlreadyHere &&
        toFile >= 2 &&
        toFile <= 5 &&
        isImmediateRookActivation(startPos, wantColor, san)
      ) {
        rookFile = { san, file: FILES[toFile], from, to };
      }
    }
    pos.makeMove(m);
  }

  const tacticalLine = fullSeq.length >= 2 ? fullSeq.join(' ') : '';
  if (!pawnBreak && !rookFile && !tacticalLine) return null;

  const shapes: Shape[] = [];
  if (pawnBreak) {
    shapes.push({ color: 'G', from: pawnBreak.from, to: pawnBreak.to });
  } else if (rookFile) {
    shapes.push({ color: 'G', from: rookFile.from, to: rookFile.to });
  }

  let summaryEl = '';
  let summaryEn = '';
  if (pawnBreak && rookFile) {
    summaryEl = `σπάσιμο με ${pawnBreak.san} και ενεργοποίηση πύργου με ${rookFile.san}`;
    summaryEn = `the ${pawnBreak.san} pawn break and rook activation with ${rookFile.san}`;
  } else if (pawnBreak) {
    summaryEl = `σπάσιμο με ${pawnBreak.san}`;
    summaryEn = `the ${pawnBreak.san} pawn break`;
  } else if (rookFile) {
    summaryEl = `ενεργοποίηση πύργου με ${rookFile.san}`;
    summaryEn = `rook activation with ${rookFile.san}`;
  } else if (tacticalLine) {
    summaryEl = `κύρια συνέχεια ${tacticalLine}`;
    summaryEn = `main continuation ${tacticalLine}`;
  } else {
    return null;
  }

  return {
    quietMoves,
    tacticalLine,
    pawnBreak,
    rookFile,
    castles: false,
    shapes,
    summaryEl,
    summaryEn,
  };
}

/**
 * Check if `pos` is currently in tactical tension (check, hanging minor/major piece attacked by a lower piece,
 * or immediate recapture opportunity on the last moved square) so quiescence extends the line cleanly.
 */
export function isPositionUnsettled(fen: string, lastMoveUci?: string): boolean {
  const pos = Position.fromFen(fen);
  if (pos.inCheck()) return true;
  if (!lastMoveUci) return false;
  const toSq = ((Number(lastMoveUci[3]) - 1) << 4) | (lastMoveUci.charCodeAt(2) - 97);
  if (toSq & 0x88) return false;
  const justMoved = pos.board[toSq];
  if (!justMoved) return false;
  const moverColor = justMoved >> 3;
  const responderColor = pos.turn;
  if (moverColor === responderColor) return false;

  const pieceVal = [0, 1, 3, 3, 5, 9, 100];
  const movedVal = pieceVal[justMoved & 7];

  // 1) Did the last move leave our newly moved piece attacking a higher-value enemy piece (e.g. 8...exd4 hitting Nc3)?
  for (let sq = 0; sq < 128; sq++) {
    if (sq & 0x88) {
      sq += 7;
      continue;
    }
    const target = pos.board[sq];
    if (!target || target >> 3 !== responderColor) continue;
    const tType = target & 7;
    if (tType >= KNIGHT && tType <= QUEEN && pieceVal[tType] > movedVal && pos.pieceAttacks(toSq, sq)) {
      return true;
    }
  }

  // 2) Can the side to move immediately capture the piece that just moved to `toSq` when it is undefended,
  //    with a lower/equal piece (e.g. 10... Bxd1 -> 11. Rxd1), or recapture right after a pawn capture (7. d4 exd4 -> 8. cxd4)?
  const isDefended = pos.isAttacked(toSq, moverColor);
  const justPawnCapture = (justMoved & 7) === PAWN && lastMoveUci.charCodeAt(0) - 97 !== (toSq & 7);
  for (let sq = 0; sq < 128; sq++) {
    if (sq & 0x88) {
      sq += 7;
      continue;
    }
    const p = pos.board[sq];
    if (!p || p >> 3 !== responderColor) continue;
    if (pos.pieceAttacks(sq, toSq)) {
      const attVal = pieceVal[p & 7];
      if (!isDefended || attVal < movedVal || (movedVal >= 3 && attVal === movedVal) || (justPawnCapture && attVal <= 3)) return true;
    }
  }
  return false;
}

export interface BoardMoveIdea {
  key: string;
  /** 'high' = shown at all Elos (including >1400); 'basic' = educational cue for <=1400 Elo only */
  tier: 'high' | 'basic';
  el: string;
  en: string;
  shape?: Shape;
}

/**
 * Board-verified explanation of a concrete chess motif created by playing `uci` from `parentFen`.
 * Every single condition is strictly verified on the resulting Position; returns null for routine quiet moves.
 */
export function explainMoveOnBoard(
  parentFen: string,
  uci: string,
  lastOppUci?: string,
): BoardMoveIdea | null {
  const before = Position.fromFen(parentFen);
  const m = before.parseUci(uci);
  if (!m) return null;
  const color = before.turn;
  const enemy = color ^ 1;
  const from = moveFrom(m);
  const to = moveTo(m);
  const piece = before.board[from] & 7;
  const captured = before.board[to] & 7;
  const isCapture = Boolean(m & F_CAPTURE);
  const toFile = to & 7;
  const toRank = to >> 4;
  const fromFile = from & 7;
  const fromRank = from >> 4;
  const dir = color === WHITE ? 16 : -16;

  // Skip routine same-square recaptures of a piece (unless pawn recapture toward center truly opens the vacated file!)
  const lastOppTo = lastOppUci && lastOppUci.length >= 4 ? ((Number(lastOppUci[3]) - 1) << 4) | (lastOppUci.charCodeAt(2) - 97) : -1;
  const isSameSqRecap = isCapture && to === lastOppTo;

  const after = Position.fromFen(parentFen);
  after.makeMove(m);

  const wAfter = new Uint8Array(8);
  const bAfter = new Uint8Array(8);
  pawnMasks(after, wAfter, bAfter);
  const ownMaskAfter = color === WHITE ? wAfter : bAfter;
  const oppMaskAfter = color === WHITE ? bAfter : wAfter;

  // 1. Pawn recapture toward the center that genuinely opens a file (0 own pawns left on fromFile!)
  if (isSameSqRecap && piece === PAWN && Math.abs(toFile - 3.5) < Math.abs(fromFile - 3.5) && !fileHasPawn(ownMaskAfter, fromFile)) {
    const fName = FILES[fromFile];
    return {
      key: 'recapCenter',
      tier: 'high',
      el: `Ανακαταλαμβάνει προς το κέντρο, ενισχύει τη δομή και ανοίγει τη στήλη ${fName} για τον πύργο.`,
      en: `Recaptures toward the center, reinforcing the pawn structure and opening the ${fName}-file.`,
    };
  }
  if (isSameSqRecap) return null;

  // 2. Pinning an enemy knight/bishop to the Queen or King (e.g. Bg4 pinning Nf3 to Qd1, Bb4 pinning Nc3 to Ke1)
  if (piece === BISHOP && !isCapture) {
    const diagDirs = [15, 17, -15, -17];
    for (const d of diagDirs) {
      let pinnedSq = -1;
      let behindSq = -1;
      for (let sq = to + d; !(sq & 0x88); sq += d) {
        const p = after.board[sq];
        if (!p) continue;
        if (pinnedSq < 0) {
          if (p >> 3 === enemy && ((p & 7) === KNIGHT || (p & 7) === BISHOP)) pinnedSq = sq;
          else break;
        } else {
          if (p >> 3 === enemy && ((p & 7) === QUEEN || (p & 7) === KING)) behindSq = sq;
          break;
        }
      }
      if (pinnedSq >= 0 && behindSq >= 0) {
        const pType = after.board[pinnedSq] & 7;
        const bType = after.board[behindSq] & 7;
        const pinEl = pType === KNIGHT ? 'τον ίππο' : 'τον αξιωματικό';
        const pinEn = pType === KNIGHT ? 'the knight' : 'the bishop';
        const behEl = bType === KING ? 'στον βασιλιά' : 'στη βασίλισσα';
        const behEn = bType === KING ? 'the king' : 'the queen';
        return {
          key: 'pin',
          tier: 'high',
          el: `Καρφώνει ${pinEl} στο ${squareName(pinnedSq)} πάνω ${behEl}, μειώνοντας τον έλεγχο στο κέντρο.`,
          en: `Pins ${pinEn} on ${squareName(pinnedSq)} to ${behEn}, undermining central control.`,
          shape: { color: 'G', from: to, to: pinnedSq },
        };
      }
    }
  }

  // 3. Pawn break challenging an advanced enemy pawn chain (e.g. f6 vs e5, c5 vs d4)
  if (piece === PAWN && !isCapture && toFile >= 1 && toFile <= 6) {
    const enemyPawn = PAWN | (enemy << 3);
    const leftAtt = to + dir - 1;
    const rightAtt = to + dir + 1;
    const hitSq =
      !(leftAtt & 0x88) && after.board[leftAtt] === enemyPawn
        ? leftAtt
        : !(rightAtt & 0x88) && after.board[rightAtt] === enemyPawn
          ? rightAtt
          : -1;
    if (hitSq >= 0) {
      const hitRank = hitSq >> 4;
      const isAdvancedChain = (enemy === WHITE && hitRank >= 4) || (enemy === BLACK && hitRank <= 3);
      if (isAdvancedChain) {
        return {
          key: 'chainBreak',
          tier: 'high',
          el: `Υπονομεύει τη βάση της αλυσίδας πιονιών στο ${squareName(hitSq)} για να ανοίξει γραμμές.`,
          en: `Undermines the pawn chain on ${squareName(hitSq)} to open lines for our pieces.`,
          shape: { color: 'G', from: to, to: hitSq },
        };
      }
      if (toFile === 2 || toFile === 3 || toFile === 4 || toFile === 5) {
        return {
          key: 'centerStrike',
          tier: 'basic',
          el: `Χτυπάει το κέντρο στο ${squareName(hitSq)} πριν παγιωθεί η θέση του αντιπάλου.`,
          en: `Challenges the center on ${squareName(hitSq)} before the opponent can consolidate.`,
          shape: { color: 'G', from: to, to: hitSq },
        };
      }
    }

    // 4. Pawn push hitting an enemy minor piece with tempo (basic cue for <=1400 Elo)
    for (const df of [-1, 1]) {
      const att = to + dir + df;
      if (att & 0x88) continue;
      const target = after.board[att];
      if (target && target >> 3 === enemy && ((target & 7) === BISHOP || (target & 7) === KNIGHT)) {
        const isWing = toFile <= 1 || toFile >= 6;
        return {
          key: 'tempoHit',
          tier: 'basic',
          el: isWing
            ? `Κερδίζει τέμπο πάνω στον ${((target & 7) === BISHOP ? 'αξιωματικό' : 'ίππο')} και ανοίγει χώρο στην πτέρυγα.`
            : `Επιτίθεται με τέμπο στο ${squareName(att)} και κερδίζει κεντρικό χώρο.`,
          en: isWing
            ? `Gains a tempo on the ${(target & 7) === BISHOP ? 'bishop' : 'knight'} while expanding on the wing.`
            : `Attacks the piece on ${squareName(att)} with tempo while gaining central space.`,
        };
      }
    }

    // 5. Fianchetto preparation (ONLY if matching bishop still stands on home square!)
    if ((toFile === 1 || toFile === 6) && toRank === (color === WHITE ? 2 : 5) && fromRank === (color === WHITE ? 1 : 6)) {
      const homeBish = toFile === 6 ? (color === WHITE ? 0x05 : 0x75) : color === WHITE ? 0x02 : 0x72;
      if (after.board[homeBish] === (BISHOP | (color << 3))) {
        const bSq = toFile === 6 ? (color === WHITE ? 'g2' : 'g7') : color === WHITE ? 'b2' : 'b7';
        return {
          key: 'fianchetto',
          tier: 'basic',
          el: `Ετοιμάζει φιανκέτο στο ${bSq} για μακροπρόθεσμη πίεση στη μεγάλη διαγώνιο.`,
          en: `Prepares a fianchetto on ${bSq} for long-term pressure along the long diagonal.`,
        };
      }
    }
  }

  // 6. Central pawn trade releasing tension (basic cue for <=1400 Elo)
  if (piece === PAWN && isCapture && captured === PAWN && (toFile === 3 || toFile === 4)) {
    return {
      key: 'releaseTension',
      tier: 'basic',
      el: `Ανοίγει το κέντρο στο ${squareName(to)} και δημιουργεί ενεργές γραμμές για τα κομμάτια.`,
      en: `Opens the center on ${squareName(to)}, creating active lines for piece play.`,
    };
  }

  // 7. Knight clearing the blocked home bishop OR landing on a verified outpost
  if (piece === KNIGHT) {
    const homeBishSq = color === BLACK ? 0x75 : 0x05;
    const blockerSq = color === BLACK ? 0x64 : 0x14;
    if (from === blockerSq && after.board[homeBishSq] === (BISHOP | (color << 3))) {
      return {
        key: 'clearDiag',
        tier: 'basic',
        el: `Απελευθερώνει τον αξιωματικό και τοποθετεί τον ίππο ενεργά στο ${squareName(to)}.`,
        en: `Clears the bishop diagonal while rerouting the knight actively to ${squareName(to)}.`,
      };
    }
    // Knight landing on a verified unchaseable central outpost (ranks 4-5)
    if (toFile >= 2 && toFile <= 5 && (toRank === 3 || toRank === 4)) {
      const outposts = findOutposts(wAfter, bAfter);
      if (outposts.some((o) => o.sq === to && o.side === (color === WHITE ? 'white' : 'black'))) {
        return {
          key: 'outpost',
          tier: 'high',
          el: `Εγκαθιστά τον ίππο στο ισχυρό προωθημένο τετράγωνο ${squareName(to)}.`,
          en: `Plants the knight on the strong ${squareName(to)} outpost.`,
          shape: { color: 'Y', from: to, to },
        };
      }
    }
  }

  // 8. Rook moving to an open or half-open central file (c, d, e, f)
  if (piece === ROOK && !isCapture && toFile >= 2 && toFile <= 5 && fromFile !== toFile) {
    const ownHas = fileHasPawn(ownMaskAfter, toFile);
    const oppHas = fileHasPawn(oppMaskAfter, toFile);
    if (!ownHas) {
      const fName = FILES[toFile];
      return {
        key: 'rookFile',
        tier: 'high',
        el: !oppHas
          ? `Καταλαμβάνει την ανοιχτή στήλη ${fName} με τον πύργο.`
          : `Τοποθετεί τον πύργο στην ημιανοιχτή στήλη ${fName} ασκώντας πίεση.`,
        en: !oppHas
          ? `Seizes the open ${fName}-file with the rook.`
          : `Places the rook on the half-open ${fName}-file to build pressure.`,
      };
    }
  }

  // 9. Fianchettoed bishop landing on own side's g7/b7 (Black) or g2/b2 (White) behind own knight pawn
  if (piece === BISHOP && !isCapture) {
    const isOwnFianSq = color === WHITE ? to === 0x16 || to === 0x11 : to === 0x66 || to === 0x61;
    const shellPawnSq = color === WHITE ? to + 16 : to - 16;
    if (isOwnFianSq && after.board[shellPawnSq] === (PAWN | (color << 3))) {
      return {
        key: 'fianchettoBishop',
        tier: 'basic',
        el: `Ολοκληρώνει το φιανκέτο στο ${squareName(to)}, ελέγχοντας τα κεντρικά τετράγωνα από απόσταση.`,
        en: `Completes the fianchetto on ${squareName(to)}, pressuring the center from afar.`,
      };
    }
  }

  // 10. Check with a developing minor piece from home rank (basic cue for <=1400 Elo)
  if (after.inCheck() && (piece === BISHOP || piece === KNIGHT) && fromRank === (color === WHITE ? 0 : 7)) {
    return {
      key: 'devCheck',
      tier: 'basic',
      el: `Αναπτύσσεται με σαχ, διαταράσσοντας τον συντονισμό του αντιπάλου.`,
      en: `Develops with check, disrupting the opponent piece coordination.`,
    };
  }

  return null;
}

const MAT_PAWNS = [0, 1, 3, 3, 5, 9, 0];

function materialBalance(pos: Position, color: number): number {
  let own = 0;
  let opp = 0;
  for (let sq = 0; sq < 128; sq++) {
    if (sq & 0x88) {
      sq += 7;
      continue;
    }
    const p = pos.board[sq];
    if (!p) continue;
    const v = MAT_PAWNS[p & 7] ?? 0;
    if (p >> 3 === color) own += v;
    else opp += v;
  }
  return own - opp;
}

function replayVerifiedLine(
  fen: string,
  uciMoves: string[],
  perspectiveColor: number,
  maxPlies: number,
): { text: string; plies: number; matDelta: number; endsInCheckmate: boolean; firstSan: string } | null {
  if (!uciMoves.length) return null;
  const pos = Position.fromFen(fen);
  const startMat = materialBalance(pos, perspectiveColor);
  const parts: string[] = [];
  let plies = 0;
  let firstSan = '';

  for (let i = 0; i < Math.min(maxPlies, uciMoves.length); i++) {
    const m = pos.parseUci(uciMoves[i]);
    if (!m) break;
    const san = pos.san(m);
    if (i === 0) firstSan = san;
    if (pos.turn === WHITE) parts.push(`${pos.fullmove}. ${san}`);
    else if (i === 0) parts.push(`${pos.fullmove}... ${san}`);
    else parts.push(san);
    pos.makeMove(m);
    plies++;
  }

  if (plies < 2) return null;
  const endMat = materialBalance(pos, perspectiveColor);
  return {
    text: parts.join(' '),
    plies,
    matDelta: endMat - startMat,
    endsInCheckmate: pos.isCheckmate(),
    firstSan,
  };
}

/**
 * Build a concise, 100% board-verified refutation comment explaining why the tempted alternative fails
 * (e.g. "Avoids 5... Ng6 6. d4, which gives the opponent a clear advantage.").
 */
export function buildAlternativeRefutationComment(
  fenBefore: string,
  chosenSan: string,
  refutation: { altSan: string; altUci: string; pvUci: string[]; lossCp: number; allowsMate?: boolean },
  lang: 'el' | 'en',
): string | null {
  const before = Position.fromFen(fenBefore);
  const moverColor = before.turn;
  const oppColor = moverColor ^ 1;
  const line = replayVerifiedLine(fenBefore, refutation.pvUci, oppColor, 3);
  if (!line || line.firstSan === chosenSan) return null;

  if (refutation.allowsMate || line.endsInCheckmate) {
    return lang === 'el'
      ? `Αποφεύγει την ${line.text}, που επιτρέπει επίθεση ματ.`
      : `Avoids ${line.text}, which allows a mating attack.`;
  }
  if (line.matDelta >= 2) {
    return lang === 'el'
      ? `Αποφεύγει την ${line.text}, όπου χάνεται υλικό.`
      : `Avoids ${line.text}, which drops material.`;
  }
  return lang === 'el'
    ? `Αποφεύγει την ${line.text}, που δίνει καθαρό πλεονέκτημα στον αντίπαλο.`
    : `Avoids ${line.text}, which gives the opponent a clear advantage.`;
}

/**
 * Build a concise, 100% board-verified practical trap comment starting from `fenAfter`
 * (e.g. "Practical trap: 5. Nxe5 Nxe5 wins material.").
 */
export function buildTrapRefutationComment(
  fenAfter: string,
  side: RepertoireSide,
  trap: { replyUci: string; punishPvUci?: string[]; punishMate?: number | null },
  lang: 'el' | 'en',
): string | null {
  const ourColor = side === 'white' ? WHITE : BLACK;
  const tail = trap.punishPvUci?.length
    ? trap.punishPvUci[0] === trap.replyUci
      ? trap.punishPvUci
      : [trap.replyUci, ...trap.punishPvUci]
    : [];
  const line = replayVerifiedLine(fenAfter, tail, ourColor, 4);
  if (!line) return null;

  if ((trap.punishMate !== undefined && trap.punishMate !== null && trap.punishMate > 0) || line.endsInCheckmate) {
    return lang === 'el'
      ? `Πρακτική παγίδα: μετά από ${line.text} ακολουθεί επίθεση ματ.`
      : `Practical trap: ${line.text} leads to a winning mating attack.`;
  }
  if (line.matDelta >= 2) {
    return lang === 'el'
      ? `Πρακτική παγίδα: μετά από ${line.text} κερδίζουμε υλικό.`
      : `Practical trap: ${line.text} wins material.`;
  }
  return lang === 'el'
    ? `Πρακτική παγίδα: μετά από ${line.text} αποκτούμε καθαρό πλεονέκτημα.`
    : `Practical trap: ${line.text} gives a clear advantage.`;
}

/**
 * Build a board-verified conclusion comment for the settled leaf of an opponent-mistake punishment line.
 */
export function buildPunishmentLeafComment(
  fenBeforeMistake: string,
  leafFen: string,
  side: RepertoireSide,
  lang: 'el' | 'en',
): string {
  const ourColor = side === 'white' ? WHITE : BLACK;
  const beforePos = Position.fromFen(fenBeforeMistake);
  const leafPos = Position.fromFen(leafFen);
  if (leafPos.isCheckmate() && leafPos.turn !== ourColor) {
    return lang === 'el' ? 'Ολοκληρώνει την αναίρεση με ματ.' : 'Completes the refutation with checkmate.';
  }
  const delta = materialBalance(leafPos, ourColor) - materialBalance(beforePos, ourColor);
  if (delta >= 3) {
    return lang === 'el'
      ? 'Ολοκληρώνει την αναίρεση με καθαρό κέρδος υλικού.'
      : 'Completes the refutation with a decisive material gain.';
  }
  if (delta >= 1) {
    return lang === 'el'
      ? 'Ολοκληρώνει την αναίρεση με κέρδος υλικού και πρωτοβουλία.'
      : 'Completes the refutation winning material with the initiative.';
  }
  return lang === 'el'
    ? 'Ολοκληρώνει την αναίρεση με καθαρό πλεονέκτημα.'
    : 'Completes the refutation with a clear advantage.';
}

/** Pieces and pawns of each side without a defender, and the ones the other side attacks ("Bf4", "pawn a4"). The king is left out. */
export function looseAndAttacked(fen: string): Record<RepertoireSide, { undefended: string[]; attacked: string[] }> {
  const pos = Position.fromFen(fen);
  const out = { white: { undefended: [] as string[], attacked: [] as string[] }, black: { undefended: [] as string[], attacked: [] as string[] } };
  for (let sq = 0; sq < 128; sq++) {
    if (sq & 0x88) {
      sq += 7;
      continue;
    }
    const p = pos.board[sq];
    if (!p || (p & 7) === KING) continue;
    const own = p >> 3;
    const name = `${(p & 7) === PAWN ? 'pawn ' : ' PNBRQ'[p & 7]}${squareName(sq)}`;
    const side = out[own === WHITE ? 'white' : 'black'];
    if (!pos.isAttacked(sq, own)) side.undefended.push(name);
    if (pos.isAttacked(sq, own ^ 1)) side.attacked.push(name);
  }
  return out;
}

/**
 * Extract concrete board-verified tactical threats created by `moveUci` (used to ground AI Coach notes
 * in real threats and refutations instead of generic opening prose).
 */
export function describeConcreteThreats(fenBefore: string, moveUci: string, fenAfter: string): string[] {
  const before = Position.fromFen(fenBefore);
  const mv = before.parseUci(moveUci);
  if (!mv) return [];
  const after = Position.fromFen(fenAfter);
  const mover = before.turn;
  const enemy = mover ^ 1;
  const to = moveTo(mv);
  const out: string[] = [];

  if (after.isCheckmate()) {
    out.push('delivers checkmate');
    return out;
  }
  if (after.inCheck()) out.push('gives check');

  const pieceNames = ['', 'pawn', 'knight', 'bishop', 'rook', 'queen', 'king'];
  const attackedValuable: string[] = [];
  const attackedUndefended: string[] = [];
  for (let sq = 0; sq < 128; sq++) {
    if (sq & 0x88) {
      sq += 7;
      continue;
    }
    const p = after.board[sq];
    if (!p || p >> 3 !== enemy) continue;
    const pt = p & 7;
    if (pt === KING) continue;
    if (!after.pieceAttacks(to, sq)) continue;
    const label = `${pieceNames[pt]} on ${squareName(sq)}`;
    if (pt >= KNIGHT) attackedValuable.push(label);
    if (!after.isAttacked(sq, enemy)) attackedUndefended.push(label);
  }

  if (attackedValuable.length >= 2) {
    out.push(`forks ${attackedValuable[0]} and ${attackedValuable[1]}`);
  } else if (attackedUndefended.length >= 1) {
    out.push(`attacks undefended ${attackedUndefended[0]}`);
  }

  return out;
}
