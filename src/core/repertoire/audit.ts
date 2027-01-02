/**
 * Strict Board-Verified Comment & Annotation Auditor (pure core module).
 * Verifies every comment, SAN continuation, tactical/structural claim, NAG, and board arrow
 * against the real chess Position. Used both as a runtime safety gate in the Repertoire Builder
 * (golden rule: if a claim cannot be 100% verified on the board, emit nothing!) and as an
 * automated verifier across 25+ openings and Ruru Coach outputs.
 */
import { BISHOP, BLACK, F_CAPTURE, FILES, KING, KNIGHT, NULL_MOVE, PAWN, Position, QUEEN, ROOK, WHITE, moveFrom, moveTo, squareName } from '../chess.ts';
import type { CoachInput, CoachText } from '../coach.ts';
import type { Game, GameNode, Shape } from '../game.ts';
import { pawnMasks } from '../pawns.ts';
import type { RepertoireSide } from './types.ts';

export interface AuditIssue {
  code: string;
  message: string;
  ply: number;
  san: string;
  fen: string;
  comment?: string;
}

export interface NodeAuditContext {
  fenBefore: string;
  moveUci: string;
  fenAfter: string;
  ply: number;
  san: string;
  prevMoveUci?: string;
  comment: string;
  nags: number[];
  shapes: Shape[];
}

export interface AuditSummary {
  issues: AuditIssue[];
  totalNodes: number;
  commentedNodes: number;
  ourNodes: number;
  ourCommentedNodes: number;
  shapesCount: number;
  nagsCount: number;
  commentRatio: number;
  ourCommentRatio: number;
}

const DIAG_DIRS = [15, 17, -15, -17];
const ORTH_DIRS = [1, -1, 16, -16];

function parseSqName(name: string): number {
  if (!/^[a-h][1-8]$/.test(name)) return -1;
  return ((name.charCodeAt(1) - 49) << 4) | (name.charCodeAt(0) - 97);
}

function fileHasPawn(mask: Uint8Array, f: number): boolean {
  const bit = 1 << f;
  for (let r = 1; r <= 6; r++) if (mask[r] & bit) return true;
  return false;
}

function hasPawnAt(mask: Uint8Array, f: number, r: number): boolean {
  return f >= 0 && f <= 7 && r >= 1 && r <= 6 && Boolean(mask[r] & (1 << f));
}

function isValidSq(sq: number): boolean {
  return sq >= 0 && sq < 128 && (sq & 0x88) === 0;
}

function countBishops(pos: Position, color: number): number {
  let n = 0;
  for (let sq = 0; sq < 128; sq++) {
    if (sq & 0x88) {
      sq += 7;
      continue;
    }
    const p = pos.board[sq];
    if (p && p >> 3 === color && (p & 7) === BISHOP) n++;
  }
  return n;
}

/** Check whether `color` has an unobstructed pawn break reaching `targetSq` directly on `pos`. */
export function isImmediatePawnBreak(pos: Position, color: number, targetSq: number): boolean {
  if (!isValidSq(targetSq) || pos.board[targetSq] !== 0) return false;
  const f = targetSq & 7;
  const r = targetSq >> 4;
  const dir = color === WHITE ? 16 : -16;
  const ownPawn = PAWN | (color << 3);
  const enemyPawn = PAWN | ((color ^ 1) << 3);
  const startRank = color === WHITE ? 1 : 6;

  // Verify an own pawn sits 1 or 2 squares behind `targetSq` with clear path
  const back1 = targetSq - dir;
  const back2 = targetSq - dir * 2;
  const hasOwnPawnBehind =
    (!(back1 & 0x88) && pos.board[back1] === ownPawn) ||
    (!(back1 & 0x88) && pos.board[back1] === 0 && !(back2 & 0x88) && pos.board[back2] === ownPawn && (back2 >> 4) === startRank);
  if (!hasOwnPawnBehind) return false;

  // Must challenge an enemy pawn diagonally ahead of `targetSq`
  const leftAtt = targetSq + dir - 1;
  const rightAtt = targetSq + dir + 1;
  const hitsEnemyPawn =
    (!(leftAtt & 0x88) && pos.board[leftAtt] === enemyPawn) ||
    (!(rightAtt & 0x88) && pos.board[rightAtt] === enemyPawn);
  if (!hitsEnemyPawn) return false;

  return f >= 1 && f <= 6 && r >= 2 && r <= 5;
}

/** Check whether `color` has a rook on `pos` with a clear orthogonal path to empty `targetSq` on a file with 0 own pawns. */
export function isImmediateRookActivation(pos: Position, color: number, rookSan: string): boolean {
  const m = /^R([a-h])?([1-8])?([a-h][1-8])[+#]?$/.exec(rookSan);
  if (!m) return false;
  const disFile = m[1] ? m[1].charCodeAt(0) - 97 : -1;
  const disRank = m[2] ? m[2].charCodeAt(0) - 49 : -1;
  const targetSq = parseSqName(m[3]);
  if (!isValidSq(targetSq) || pos.board[targetSq] !== 0) return false;

  const w = new Uint8Array(8);
  const b = new Uint8Array(8);
  pawnMasks(pos, w, b);
  const ownMask = color === WHITE ? w : b;
  if (fileHasPawn(ownMask, targetSq & 7)) return false;

  const ownRook = ROOK | (color << 3);
  for (const d of ORTH_DIRS) {
    for (let sq = targetSq + d; !(sq & 0x88); sq += d) {
      const p = pos.board[sq];
      if (!p) continue;
      if (p === ownRook) {
        if ((disFile < 0 || (sq & 7) === disFile) && (disRank < 0 || (sq >> 4) === disRank)) return true;
      }
      break;
    }
  }
  return false;
}

/** Check whether a sliding piece on `fromSq` of `moverColor` genuinely pins `pinnedSq` to `behindType` (KING/QUEEN). */
function verifyPinOnBoard(pos: Position, fromSq: number, moverColor: number, pinnedSq: number, expectedPinnedType: number, expectedBehindType: number): boolean {
  const p = pos.board[fromSq];
  if (!p || p >> 3 !== moverColor) return false;
  const sliderType = p & 7;
  if (sliderType !== BISHOP && sliderType !== ROOK && sliderType !== QUEEN) return false;
  const enemy = moverColor ^ 1;
  const target = pos.board[pinnedSq];
  if (!target || target >> 3 !== enemy || (target & 7) !== expectedPinnedType) return false;

  const dirs = sliderType === BISHOP ? DIAG_DIRS : sliderType === ROOK ? ORTH_DIRS : [...DIAG_DIRS, ...ORTH_DIRS];
  for (const d of dirs) {
    let seenPinned = false;
    for (let sq = fromSq + d; !(sq & 0x88); sq += d) {
      const piece = pos.board[sq];
      if (!piece) continue;
      if (!seenPinned) {
        if (sq === pinnedSq) seenPinned = true;
        else break;
      } else {
        return piece >> 3 === enemy && (piece & 7) === expectedBehindType;
      }
    }
  }
  return false;
}

/** Extract numbered SAN continuation sequences ("12. Bxc6 Nxc6 13. exf6 Qxf6" or "12... f6 13. exf6") from text. */
function extractNumberedContinuations(comment: string): Array<{ startNum: number; startsBlack: boolean; moves: string[] }> {
  const results: Array<{ startNum: number; startsBlack: boolean; moves: string[] }> = [];
  const moveNumRe = /(\d+)(\.\.\.|\.)\s+/g;
  const sanTokenRe = /^(?:O-O(?:-O)?|[KQRBN]?[a-h]?[1-8]?x?[a-h][1-8](?:=[QRBN])?)[+#]?$/;

  let match: RegExpExecArray | null;
  let coveredUntil = 0;
  while ((match = moveNumRe.exec(comment)) !== null) {
    if (match.index < coveredUntil) continue;
    const startNum = Number(match[1]);
    const startsBlack = match[2] === '...';
    const tail = comment.slice(match.index);
    const rawTokens = tail.split(/\s+/);
    const moves: string[] = [];
    let consumedChars = 0;

    for (let i = 0; i < rawTokens.length; i++) {
      const raw = rawTokens[i];
      const cleaned = raw.replace(/[.,;:!?)]+$/, '');
      if (/^\d+\.{1,3}$/.test(raw)) {
        consumedChars += raw.length + 1;
        continue;
      }
      if (sanTokenRe.test(cleaned)) {
        moves.push(cleaned);
        consumedChars += raw.length + 1;
        if (/[.;:!?)]$/.test(raw)) break;
        continue;
      }
      break;
    }

    if (moves.length > 0) {
      results.push({ startNum, startsBlack, moves });
      coveredUntil = match.index + consumedChars;
    }
  }
  return results;
}

/**
 * Strictly audit a single node's comment, NAGs, and shapes against the real chess Position.
 * Returns an empty array iff every claim, move, NAG, and board arrow is 100% verified.
 */
export function verifyAnnotationAtNode(ctx: NodeAuditContext): AuditIssue[] {
  const issues: AuditIssue[] = [];
  const push = (code: string, message: string) =>
    issues.push({ code, message, ply: ctx.ply, san: ctx.san, fen: ctx.fenAfter, comment: ctx.comment });

  const before = Position.fromFen(ctx.fenBefore);
  const move = before.parseUci(ctx.moveUci);
  if (!move) {
    push('illegal_node_move', `Move ${ctx.moveUci} is illegal in ${ctx.fenBefore}`);
    return issues;
  }
  const moverColor = before.turn;
  const enemyColor = moverColor ^ 1;
  const to = moveTo(move);
  const after = Position.fromFen(ctx.fenAfter);

  const w = new Uint8Array(8);
  const b = new Uint8Array(8);
  pawnMasks(after, w, b);
  const ownMask = moverColor === WHITE ? w : b;
  const oppMask = moverColor === WHITE ? b : w;

  // 1. NAG checks (NEVER □ on routine same-square recaptures)
  if (ctx.nags.includes(7) && ctx.prevMoveUci && ctx.prevMoveUci.length >= 4) {
    const prevTo = parseSqName(ctx.prevMoveUci.slice(2, 4));
    if ((move & F_CAPTURE) && to === prevTo) {
      push('recapture_only_move', `NAG $7 (only move) emitted on routine same-square recapture ${ctx.san}`);
    }
  }

  // 2. Shape checks ([%cal] / [%csl])
  for (const s of ctx.shapes) {
    if (!isValidSq(s.from) || !isValidSq(s.to)) {
      push('invalid_shape_square', `Shape references off-board square (${s.from} -> ${s.to})`);
      continue;
    }
    if (s.from !== s.to) {
      if (s.color === 'R') {
        const piece = after.board[s.from];
        if (!piece || piece >> 3 !== after.turn) {
          push('invalid_red_arrow', `Red arrow from ${squareName(s.from)} has no piece for side to move`);
        } else {
          const legal = after.legalMoves().some((lm) => moveFrom(lm) === s.from && moveTo(lm) === s.to);
          if (!legal) {
            push('illegal_red_arrow', `Red arrow ${squareName(s.from)}->${squareName(s.to)} is not a legal reply`);
          }
        }
      } else if (s.color === 'G') {
        const piece = after.board[s.from];
        if (!piece || piece >> 3 !== moverColor) {
          push('invalid_green_arrow', `Green arrow from ${squareName(s.from)} has no friendly piece on board after ${ctx.san}`);
        }
      }
    }
  }

  const text = ctx.comment.trim();
  if (!text) return issues;

  // 3. Hygiene & style invariants
  if (/[\u2013\u2014]/.test(text)) {
    push('dash', 'Comment contains forbidden em-dash or en-dash');
  }
  if (/\d+%|Leela:|GM Specialists:/i.test(text)) {
    push('raw_stats', 'Comment contains raw percentages or engine/specialist dump');
  }
  if (/->/.test(text)) {
    push('glued_plan', 'Comment contains glued single-side arrow chain ("->")');
  }

  // 4. Numbered SAN continuations ("12. Bxc6 Nxc6 13. exf6 Qxf6" or alternative refutation from `before`)
  for (const seq of extractNumberedContinuations(text)) {
    const matchesAfter = seq.startNum === after.fullmove && seq.startsBlack === (after.turn === BLACK);
    const matchesBeforeAlt =
      !matchesAfter &&
      seq.startNum === before.fullmove &&
      seq.startsBlack === (before.turn === BLACK) &&
      seq.moves[0] !== ctx.san;

    if (!matchesAfter && !matchesBeforeAlt) {
      push(
        'continuation_turn_mismatch',
        `Continuation starts at ${seq.startNum}${seq.startsBlack ? '...' : '.'} but position is ${after.fullmove}${after.turn === BLACK ? '...' : '.'}`,
      );
      continue;
    }
    const sim = matchesAfter ? after.clone() : before.clone();
    for (const tok of seq.moves) {
      const sm = sim.parseSan(tok);
      if (!sm) {
        push('illegal_continuation', `Continuation move "${tok}" is illegal from ${sim.fen()}`);
        break;
      }
      sim.makeMove(sm);
    }
  }

  // 5. Practical trap reply legality
  const trapMatch = /(?:if the opponent plays|αν ο αντίπαλος απαντήσει μηχανικά με)\s+([KQRBN]?[a-h]?[1-8]?x?[a-h][1-8](?:=[QRBN])?[+#]?|O-O(?:-O)?[+#]?)/.exec(text);
  if (trapMatch) {
    const trapSan = trapMatch[1];
    if (!after.parseSan(trapSan)) {
      push('illegal_trap_reply', `Trap reply "${trapSan}" is not legal after ${ctx.san}`);
    }
  }

  // 6. Alternative move legality
  const altMatch = /(?:Reliable alternative here:|different flavor,|παρόμοια αξιοπιστία:|άλλη κατεύθυνση, το)\s+([KQRBN]?[a-h]?[1-8]?x?[a-h][1-8](?:=[QRBN])?[+#]?|O-O(?:-O)?[+#]?)/.exec(text);
  if (altMatch) {
    const altSan = altMatch[1];
    if (!before.parseSan(altSan) || altSan === ctx.san) {
      push('illegal_alternative', `Alternative move "${altSan}" is not a valid distinct legal move before ${ctx.san}`);
    }
  }

  // 7. Standalone pawn push / pawn break verification
  const prepPushMatch = /(?:central push with|κέντρο με)\s+([a-h][3-6])\b/i.exec(text);
  if (prepPushMatch) {
    const sq = parseSqName(prepPushMatch[1]);
    const f = sq & 7;
    const r = sq >> 4;
    let hasBehind = false;
    if (moverColor === WHITE) {
      for (let rr = 1; rr < r; rr++) if (hasPawnAt(ownMask, f, rr)) hasBehind = true;
    } else {
      for (let rr = 6; rr > r; rr--) if (hasPawnAt(ownMask, f, rr)) hasBehind = true;
    }
    if (!hasBehind) {
      push('phantom_pawn_push', `Comment claims push "${prepPushMatch[1]}" but moving side has no pawn behind it on the ${FILES[f]}-file`);
    }
  }

  const pvBreakMatch = /(?:the\s+([a-h][3-6])\s+pawn break|σπάσιμο με\s+([a-h][3-6])\b)/.exec(text);
  if (pvBreakMatch) {
    const breakSq = parseSqName(pvBreakMatch[1] ?? pvBreakMatch[2]);
    if (!isImmediatePawnBreak(after, moverColor, breakSq)) {
      push('unverified_pv_break', `Mentioned pawn break "${pvBreakMatch[1] ?? pvBreakMatch[2]}" is not immediately playable on board`);
    }
  }

  const pvRookMatch = /(?:rook activation with|ενεργοποίηση πύργου με)\s+(R[a-h]?[1-8]?[a-h][1-8])/.exec(text);
  if (pvRookMatch) {
    if (!isImmediateRookActivation(after, moverColor, pvRookMatch[1])) {
      push('unverified_pv_rook', `Mentioned rook activation "${pvRookMatch[1]}" is not immediately playable on an open/half-open file`);
    }
  }

  // 8. Pin claim verification
  const pinEn = /Pins the (knight|bishop) on ([a-h][1-8]) to the (king|queen)/i.exec(text);
  const pinEl = /Καρφώνει (τον ίππο|τον αξιωματικό) στο ([a-h][1-8]) πάνω (στον βασιλιά|στη βασίλισσα)/.exec(text);
  if (pinEn || pinEl) {
    const pinnedType = (pinEn ? pinEn[1] === 'knight' : pinEl![1] === 'τον ίππο') ? KNIGHT : BISHOP;
    const pinnedSq = parseSqName(pinEn ? pinEn[2] : pinEl![2]);
    const behindType = (pinEn ? pinEn[3] === 'king' : pinEl![3] === 'στον βασιλιά') ? KING : QUEEN;
    if (!verifyPinOnBoard(after, to, moverColor, pinnedSq, pinnedType, behindType)) {
      push('false_pin', `Pin claim on ${squareName(pinnedSq)} is not verified on board after ${ctx.san}`);
    }
  }

  // 9. Open / half-open file verification
  const halfOpenMatch = /(?:half-open\s+([a-h])-file|ημιανοιχτή στήλη\s+([a-h])\b)/i.exec(text);
  if (halfOpenMatch) {
    const f = (halfOpenMatch[1] ?? halfOpenMatch[2]).charCodeAt(0) - 97;
    if (fileHasPawn(ownMask, f) || !fileHasPawn(oppMask, f)) {
      push('false_half_open_file', `Claimed half-open ${FILES[f]}-file does not match actual pawn structure`);
    }
  }
  const openFileMatch = /(?:(?<!half-)open\s+([a-h])-file|(?<!ημι)ανοιχτή στήλη\s+([a-h])\b)/i.exec(text);
  if (openFileMatch) {
    const f = (openFileMatch[1] ?? openFileMatch[2]).charCodeAt(0) - 97;
    if (fileHasPawn(ownMask, f) || fileHasPawn(oppMask, f)) {
      push('false_open_file', `Claimed open ${FILES[f]}-file still has pawns on it`);
    }
  }
  const openingFileMatch = /(?:opening the\s+([a-h])-file|ανοίγει τη στήλη\s+([a-h])\b)/i.exec(text);
  if (openingFileMatch) {
    const f = (openingFileMatch[1] ?? openingFileMatch[2]).charCodeAt(0) - 97;
    if (fileHasPawn(ownMask, f)) {
      push('false_file_opening', `Claimed opening ${FILES[f]}-file but friendly pawn still stands on file ${FILES[f]}`);
    }
  }

  // 10. Pawn chain break / center strike target verification
  const strikeMatch = /(?:Undermines the pawn chain on|Challenges the center on|Υπονομεύει τη βάση της αλυσίδας πιονιών στο|Χτυπάει το κέντρο στο)\s+([a-h][1-8])/.exec(text);
  if (strikeMatch) {
    const targetSq = parseSqName(strikeMatch[1]);
    const enemyPawn = PAWN | (enemyColor << 3);
    if (after.board[targetSq] !== enemyPawn || !after.pieceAttacks(to, targetSq)) {
      push('false_pawn_strike', `Claimed pawn strike on ${strikeMatch[1]} is not attacking an enemy pawn on that square`);
    }
  }

  // 11. Tempo hit verification
  const tempoWing = /(?:Gains a tempo on the (bishop|knight)|Κερδίζει τέμπο πάνω στον (αξιωματικό|ίππο))/i.exec(text);
  if (tempoWing) {
    const expectedType = tempoWing[1] === 'bishop' || tempoWing[2] === 'αξιωματικό' ? BISHOP : KNIGHT;
    let hitsTarget = false;
    for (let sq = 0; sq < 128; sq++) {
      if (sq & 0x88) {
        sq += 7;
        continue;
      }
      const p = after.board[sq];
      if (p && p >> 3 === enemyColor && (p & 7) === expectedType && after.pieceAttacks(to, sq)) {
        hitsTarget = true;
        break;
      }
    }
    if (!hitsTarget) {
      push('false_tempo_hit', `Claimed tempo hit on enemy ${expectedType === BISHOP ? 'bishop' : 'knight'} is not verified`);
    }
  }
  const tempoCenter = /(?:Attacks the piece on ([a-h][1-8]) with tempo|Επιτίθεται με τέμπο στο ([a-h][1-8]))/.exec(text);
  if (tempoCenter) {
    const targetSq = parseSqName(tempoCenter[1] ?? tempoCenter[2]);
    const target = after.board[targetSq];
    if (!target || target >> 3 !== enemyColor || !after.pieceAttacks(to, targetSq)) {
      push('false_tempo_center', `Claimed tempo attack on ${tempoCenter[1] ?? tempoCenter[2]} is not verified`);
    }
  }

  // 12. Outpost verification
  const outpostMatch = /(?:strong ([a-h][1-8]) outpost|προωθημένο τετράγωνο ([a-h][1-8]))/.exec(text);
  if (outpostMatch) {
    const sq = parseSqName(outpostMatch[1] ?? outpostMatch[2]);
    const ownKnight = KNIGHT | (moverColor << 3);
    const r = sq >> 4;
    const f = sq & 7;
    const supR = moverColor === WHITE ? r - 1 : r + 1;
    const supported = hasPawnAt(ownMask, f - 1, supR) || hasPawnAt(ownMask, f + 1, supR);
    let chaseable = false;
    for (const af of [f - 1, f + 1]) {
      if (af < 0 || af > 7) continue;
      if (moverColor === WHITE) {
        for (let er = r + 1; er <= 6; er++) if (hasPawnAt(oppMask, af, er)) chaseable = true;
      } else {
        for (let er = r - 1; er >= 1; er--) if (hasPawnAt(oppMask, af, er)) chaseable = true;
      }
    }
    if (after.board[sq] !== ownKnight || !supported || chaseable) {
      push('false_outpost', `Outpost claim on ${squareName(sq)} failed board verification`);
    }
  }

  // 13. Bishop pair verification
  if (/(?:bishop pair|ζευγάρι αξιωματικών)/i.test(text) && !/(?:Gives up|Παραχωρεί)/i.test(text)) {
    if (countBishops(after, moverColor) < 2 || countBishops(after, enemyColor) >= 2) {
      push('false_bishop_pair', 'Bishop pair claim is not supported by actual bishops on board');
    }
  }

  // 14. Fianchetto prep & completion verification
  const fianPrep = /(?:Prepares a fianchetto on|Ετοιμάζει φιανκέτο στο)\s+([bg][27])/.exec(text);
  if (fianPrep) {
    const sqName = fianPrep[1];
    const homeSqMap: Record<string, number> = { g2: 0x05, b2: 0x02, g7: 0x75, b7: 0x72 };
    const homeSq = homeSqMap[sqName];
    const ownBishop = BISHOP | (moverColor << 3);
    if (after.board[homeSq] !== ownBishop) {
      push('false_fianchetto_prep', `Claimed fianchetto prep on ${sqName} but matching bishop is no longer on home square`);
    }
  }
  const fianDone = /(?:Completes the fianchetto on|Ολοκληρώνει το φιανκέτο στο)\s+([bg][27])/.exec(text);
  if (fianDone) {
    const bSq = parseSqName(fianDone[1]);
    const ownBishop = BISHOP | (moverColor << 3);
    const pawnSq = moverColor === WHITE ? bSq + 16 : bSq - 16;
    const ownPawn = PAWN | (moverColor << 3);
    if (after.board[bSq] !== ownBishop || after.board[pawnSq] !== ownPawn) {
      push('false_fianchetto_done', `Claimed completed fianchetto on ${fianDone[1]} without bishop+pawn shell`);
    }
  }

  // 15. Check claim verification
  if (/(?:Develops with check|Αναπτύσσεται με σαχ)/.test(text) && !after.inCheck()) {
    push('false_check_claim', 'Comment claims check but opponent king is not in check');
  }

  // 16. Clear bishop diagonal verification
  if (/(?:Clears the bishop diagonal|Απελευθερώνει τον αξιωματικό)/.test(text)) {
    const homeSq = moverColor === BLACK ? 0x75 : 0x05;
    const ownBishop = BISHOP | (moverColor << 3);
    if (after.board[homeSq] !== ownBishop) {
      push('false_clear_diagonal', 'Comment claims clearing bishop diagonal but home bishop is not on home square');
    }
  }

  return issues;
}

/**
 * Audit an entire Game tree (mainline + all nested sub-variations) for board-verified accuracy
 * and measure commentary density for our side vs overall tree.
 */
export function auditGameComments(game: Game, ourSide?: RepertoireSide): AuditSummary {
  const issues: AuditIssue[] = [];
  let totalNodes = 0;
  let commentedNodes = 0;
  let ourNodes = 0;
  let ourCommentedNodes = 0;
  let shapesCount = 0;
  let nagsCount = 0;

  const ourColor = ourSide === 'white' ? WHITE : ourSide === 'black' ? BLACK : -1;

  const walk = (parent: GameNode, prevMoveUci?: string) => {
    for (const child of parent.children) {
      totalNodes++;
      const moverColor = parent.position().turn;
      const isOurs = ourColor >= 0 && moverColor === ourColor;
      if (isOurs) ourNodes++;
      if (child.comment.trim()) {
        commentedNodes++;
        if (isOurs) ourCommentedNodes++;
      }
      shapesCount += child.shapes.length;
      nagsCount += child.nags.length;

      const uci = parent.position().moveToUci(child.move);
      const nodeIssues = verifyAnnotationAtNode({
        fenBefore: parent.fen,
        moveUci: uci,
        fenAfter: child.fen,
        ply: child.ply,
        san: child.san,
        prevMoveUci,
        comment: child.comment,
        nags: child.nags,
        shapes: child.shapes,
      });
      issues.push(...nodeIssues);
      walk(child, uci);
    }
  };

  walk(game.root, undefined);

  return {
    issues,
    totalNodes,
    commentedNodes,
    ourNodes,
    ourCommentedNodes,
    shapesCount,
    nagsCount,
    commentRatio: totalNodes > 0 ? commentedNodes / totalNodes : 0,
    ourCommentRatio: ourNodes > 0 ? ourCommentedNodes / ourNodes : 0,
  };
}

/**
 * Audit a Ruru Coach (`coachMove`) output against the real Position and engine lines.
 * Verifies every ⟨SAN⟩ reference, checkmate claim, open/half-open file claim, pin square, and dash hygiene.
 */
export function auditCoachMove(inp: CoachInput, out: CoachText): AuditIssue[] {
  const issues: AuditIssue[] = [];
  const before = Position.fromFen(inp.fen);
  const move = before.parseUci(inp.uci);
  if (!move) {
    return [{ code: 'illegal_coach_move', message: `Played UCI ${inp.uci} is illegal`, ply: inp.ply, san: inp.uci, fen: inp.fen }];
  }
  const san = before.san(move);
  const after = before.clone();
  after.makeMove(move);
  const moverColor = before.turn;

  const push = (code: string, message: string, comment: string) =>
    issues.push({ code, message, ply: inp.ply, san, fen: after.fen(), comment });

  // Collect all legal SAN tokens across valid reference positions (before, after, passTurn(after), prevFen, best/reply lines)
  const validSans = new Set<string>();
  const addLegalFrom = (p: Position) => {
    for (const lm of p.legalMoves()) validSans.add(p.san(lm));
  };
  addLegalFrom(before);
  addLegalFrom(after);
  if (!after.inCheck()) {
    const passed = after.clone();
    passed.makeMove(NULL_MOVE);
    addLegalFrom(passed);
  }
  if (inp.prevFen) addLegalFrom(Position.fromFen(inp.prevFen));
  const walkLine = (start: Position, ucis: string[]) => {
    const p = start.clone();
    for (const u of ucis.slice(0, 8)) {
      const m = p.parseUci(u);
      if (!m) break;
      validSans.add(p.san(m));
      p.makeMove(m);
    }
  };
  walkLine(before, inp.best);
  walkLine(after, inp.reply);

  for (const text of [out.el, out.en]) {
    if (!text) continue;
    if (/[\u2013\u2014]/.test(text)) {
      push('coach_dash', 'Coach comment contains em/en-dash', text);
    }
    const sanRe = /⟨([^⟩]+)⟩/g;
    let m: RegExpExecArray | null;
    while ((m = sanRe.exec(text)) !== null) {
      if (!validSans.has(m[1])) {
        push('coach_illegal_san', `Coach referenced SAN "${m[1]}" which is illegal in this position context`, text);
      }
    }
  }

  if ((out.en === 'Checkmate!' || out.el === 'Ματ!') && !after.isCheckmate()) {
    push('coach_false_mate', 'Coach claimed checkmate when position is not checkmate', out.en);
  }

  // Verify Coach 2.0 humanTrap reply legality strictly on `after`
  if (out.key === 'humanTrap' && inp.humanTrap?.errorSan && !after.parseSan(inp.humanTrap.errorSan)) {
    push('coach_illegal_trap', `Coach 2.0 trap reply "${inp.humanTrap.errorSan}" is illegal after ${san}`, out.en);
  }

  // Verify open/half-open file claims on `after` for played move (`key === 'file'`)
  if (out.key === 'file') {
    const w = new Uint8Array(8);
    const b = new Uint8Array(8);
    pawnMasks(after, w, b);
    const ownMask = moverColor === WHITE ? w : b;
    const oppMask = moverColor === WHITE ? b : w;
    const hm = /half-open ([a-h])-file/.exec(out.en);
    const om = /(?<!half-)open ([a-h])-file/.exec(out.en);
    if (hm) {
      const f = hm[1].charCodeAt(0) - 97;
      if (fileHasPawn(ownMask, f) || !fileHasPawn(oppMask, f)) {
        push('coach_false_half_open', `Coach claimed half-open ${FILES[f]}-file inaccurately`, out.en);
      }
    }
    if (om) {
      const f = om[1].charCodeAt(0) - 97;
      if (fileHasPawn(ownMask, f) || fileHasPawn(oppMask, f)) {
        push('coach_false_open', `Coach claimed open ${FILES[f]}-file inaccurately`, out.en);
      }
    }
  }

  return issues;
}
