/**
 * Anti-Hallucination SAN Verifier & Structured AI Repertoire Annotation Applicator (pure core module).
 * Every chess move or continuation emitted by an LLM is strictly checked against real `Position` legality
 * and `audit.ts` board invariants before it is ever shown to the user or written onto a Game tree.
 */
import { BLACK, Position, START_FEN, WHITE, moveFrom, moveTo } from '../chess.ts';
import type { Game, GameNode } from '../game.ts';
import { verifyAnnotationAtNode, type AuditIssue } from '../repertoire/audit.ts';
import { describeConcreteThreats, explainMoveOnBoard, extractPositionFacts } from '../repertoire/facts.ts';
import type { RepertoireSide } from '../repertoire/types.ts';
import type { AiChapterAnnotationResult, RepertoireAnnotationPromptNode } from './types.ts';

export interface SanVerificationViolation {
  token: string;
  reason: string;
}

export interface SanVerificationResult {
  ok: boolean;
  violations: SanVerificationViolation[];
  legalMovesSample: string[];
}

const SAN_TOKEN_RE = /^(?:O-O(?:-O)?|[KQRBN]?[a-h]?[1-8]?x?[a-h][1-8](?:=[QRBN])?)[+#]?$/;

const GREEKLISH_WORD_RE =
  /\b(?:thelw|thelo|mou|sou|ena|mia|enas|skakiera|kinisi|kiniseis|kinhseis|partid[ae]s?|paixw|pai3w|paiksw|tufla|tyfla|tifla|xwris|xoris|dipla|katw|kato|panw|pano|kane|fere|vale|pes|deixe|deikse|guro|gyro|sto|sti|stin|stis|sta|gia|alla|kai|poli|poly|katholou|vivlio|vivlia|taktika|askiseis|anoigma|anoigmata|leuka|leyka|maura|mayra|tourno[uy]a|koukouvagi[ae]s?|terastia|megali|mikri|aneta|xanw|xano|lathos|lathi)\b/gi;

/**
 * Detect whether a user chat message is written in Greek (including Greeklish) or English so assistant replies,
 * repertoire titles, and AI coach notes match the user's message language (even if UI lang differs).
 * Falls back to `fallback` when the message is ambiguous (e.g. bare chess moves like "1. d4 d5 2. Bf4").
 */
export function detectMessageLanguage(message: string, fallback: 'el' | 'en'): 'el' | 'en' {
  const greekMatches = message.match(/[\u0370-\u03FF\u1F00-\u1FFF]/g) ?? [];
  if (greekMatches.length >= 2) return 'el';

  // Detect Greeklish (Greek written with Latin letters, e.g. "thelw na pai3w sta tufla me ena bot")
  const greeklishMatches = message.match(GREEKLISH_WORD_RE) ?? [];
  if (greeklishMatches.length >= 2) return 'el';

  // Strip SAN moves, move numbers, FENs, ECO codes, and Elo numbers before testing for English prose
  const stripped = message
    .replace(/\b\d+\.{1,3}\s*/g, ' ')
    .replace(/\b(?:O-O(?:-O)?|[KQRBN]?[a-h]?[1-8]?x?[a-h][1-8](?:=[QRBN])?[+#!?]*)\b/g, ' ')
    .replace(/\b[A-E]\d{2}\b/g, ' ')
    .replace(/\b\d{3,4}\b/g, ' ')
    .replace(/\b(?:elo|pgn|fen|uci|gm|im|fm|ok|ai)\b/gi, ' ');

  const latinWords = stripped.match(/[A-Za-z]{2,}/g) ?? [];
  if (latinWords.length >= 2) return 'en';
  return fallback;
}

const WHITE_OPENING_PATTERNS: RegExp[] = [
  /\blondon\b/i,
  /\bruy\s+lopez\b/i,
  /\bspanish\b/i,
  /ισπανικ/i,
  /\bitalian\b/i,
  /ιταλικ/i,
  /\bgiuoco\s+piano\b/i,
  /\bqueen'?s\s+gambit\b/i,
  /γκαμπ[ιί]\s+της\s+βασ[ιί]λισσας/i,
  /\benglish\b/i,
  /αγγλικ/i,
  /\btrompowsky\b/i,
  /\bscotch\b/i,
  /σκωτσ[εέ]ζικ/i,
  /\bvienna\b/i,
  /βι[εέ]νν/i,
  /\bking'?s\s+gambit\b/i,
  /γκαμπ[ιί]\s+του\s+βασιλι[αά]/i,
  /\bcatalan\b/i,
  /καταλανικ/i,
  /\bcolle\b/i,
  /\bjobava\b/i,
  /\breti\b/i,
  /\bbird'?s?\b/i,
  /\bfour\s+knights\b/i,
  /\bponziani\b/i,
  /\bevans\s+gambit\b/i,
  /\bsmith[-\s]?morra\b/i,
  /\balapin\b/i,
  /\bclosed\s+sicilian\b/i,
  /λονδ[ιί]ν/i,
];

const BLACK_DEFENSE_PATTERNS: RegExp[] = [
  /\bsicilian\b/i,
  /σικελικ/i,
  /\bnajdorf\b/i,
  /\bdragon\b/i,
  /\bsveshnikov\b/i,
  /\bfrench\b/i,
  /γαλλικ/i,
  /\bcaro[-\s]?kann\b/i,
  /κ[αά]ρο[-\s]?καν/i,
  /\bking'?s\s+indian\b/i,
  /ινδικ[ηή]\s+του\s+βασιλι[αά]/i,
  /\bkid\b/,
  /\bgr[uü]nfeld\b/i,
  /γκρ[ιί]νφελντ/i,
  /\bsemi[-\s]?slav\b/i,
  /\bslav\b/i,
  /σλαβικ/i,
  /\bpetrov\b/i,
  /\bpetroff\b/i,
  /πετρ[οό]φ/i,
  /\bscandinavian\b/i,
  /σκανδιναβικ/i,
  /\bpirc\b/i,
  /\bmodern\s+defen[cs]e\b/i,
  /\balekhine\b/i,
  /αλι[εέ]χιν/i,
  /\bnimzo[-\s]?indian\b/i,
  /\bqueen'?s\s+indian\b/i,
  /\bbenoni\b/i,
  /\bbenko\b/i,
  /\bdutch\b/i,
  /ολλανδικ/i,
  /\bphilidor\b/i,
  /\bcozio\b/i,
  /\bberlin\b/i,
  /\bmarshall\b/i,
];

/** Whether a text names White or Black, in any language of the app. */
export function namesColour(text: string): boolean {
  const s = text.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
  return (
    /(?<![a-z])(?:whites?|blacks?|leuka|lefka|aspra|maura|mavra|weiss\w*|schwarz\w*|blanc(?:he)?s?|noire?s?|blanc[ao]s?|negr[ao]s?|branc[ao]s?|pret[ao]s?|beyaz\w*|siyah\w*|oq|qora)(?![a-z])/.test(s.replace(/ß/g, 'ss')) ||
    /λευκ|ασπρ|μαυρ|бел(?:ы|о)|черн|біл(?:и|о)|чорн|白|黑/.test(s)
  );
}

/**
 * Infer repertoire color automatically when the user explicitly asks to play AGAINST ("against" / "κατά του/της")
 * a standard White opening (returns 'black') or Black defense (returns 'white'), or explicitly names their side.
 * Returns `null` when genuinely ambiguous (e.g. "I want the Sicilian" without saying which side).
 */
export function inferRepertoireSideFromPrompt(message: string): RepertoireSide | null {
  const s = message.trim();
  if (!s) return null;

  // Explicit side statements take precedence
  if (/\b(?:as|with|for)\s+(?:the\s+)?white\b/i.test(s) || /(?:με\s+(?:τα\s+)?|ως\s+|για\s+(?:τα\s+)?)λευκ[αά]/i.test(s)) return 'white';
  if (/\b(?:as|with|for)\s+(?:the\s+)?black\b/i.test(s) || /(?:με\s+(?:τα\s+)?|ως\s+|για\s+(?:τα\s+)?)μα[υύ]ρ[αά]/i.test(s)) return 'black';

  // "against / vs / facing / κατά του / κατά της / ενάντια σε" phrasing
  const hasAgainst =
    /\b(?:against|vs\.?|versus|facing|beat|counter(?:ing)?)\b/i.test(s) ||
    /(?:κατ[αά]\s+(?:του|της|των)|εν[αά]ντια\s+(?:στ[οη]ν?|σε)|απ[εέ]ναντι\s+στ[οη]ν?)/i.test(s);
  if (!hasAgainst) return null;

  const hitsWhiteOpening = WHITE_OPENING_PATTERNS.some((re) => re.test(s));
  const hitsBlackDefense = BLACK_DEFENSE_PATTERNS.some((re) => re.test(s));
  if (hitsWhiteOpening && !hitsBlackDefense) return 'black';
  if (hitsBlackDefense && !hitsWhiteOpening) return 'white';
  return null;
}

/**
 * Strip forbidden dashes, exclamation marks, leaked raw tool syntax (`default_api:...`),
 * and normalize spacing. Set `preserveNewlines: true` for chat messages so paragraphs & bullet lists stay intact.
 */
export function sanitizeAssistantProse(
  text: string,
  opts: { stripExclamation?: boolean; preserveNewlines?: boolean } = {},
): string {
  const stripExcl = opts.stripExclamation !== false;
  const preserveNewlines = opts.preserveNewlines === true;
  let s = text
    .replace(/\r\n?/g, '\n')
    // Defensively strip leaked markdown tool links or raw default_api:... calls from small LLMs
    .replace(/\[[^\]]*\]\(\s*default_api:[^)]*\)/gi, '')
    .replace(/\bdefault_api:[a-z0-9_]+\s*\{[^}]*\}/gi, '')
    .replace(/\bdefault_api:[a-z0-9_]+(?:\([^)]*\))?/gi, '')
    .replace(/[\u2013\u2014]/g, ', ')
    .replace(/[ \t]+,/g, ',')
    .replace(/,\s*,/g, ',');

  if (stripExcl) {
    // Strip prose exclamation marks without damaging chess NAGs inside ⟨...⟩ if any. The dots of "13... Nh5" stay: they say it is Black's move
    s = s.replace(/\.*!+(?!\?)\.*/g, '.');
  }

  if (preserveNewlines) {
    s = s
      .split('\n')
      .map((line) => line.replace(/[ \t]+/g, ' ').trim())
      .join('\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim();
  } else {
    s = s.replace(/\s+/g, ' ').trim();
  }
  return s;
}

/** Extract numbered SAN continuations ("12. Bxc6 Nxc6 13. exf6 Qxf6" or "4... g6 5. c3") from prose. */
function extractNumberedMoves(text: string): Array<{ startNum: number; startsBlack: boolean; moves: string[] }> {
  const results: Array<{ startNum: number; startsBlack: boolean; moves: string[] }> = [];
  const moveNumRe = /(\d+)(\.\.\.|\.)\s+/g;
  let match: RegExpExecArray | null;
  let coveredUntil = 0;

  while ((match = moveNumRe.exec(text)) !== null) {
    if (match.index < coveredUntil) continue;
    const startNum = Number(match[1]);
    const startsBlack = match[2] === '...';
    const tail = text.slice(match.index);
    const rawTokens = tail.split(/\s+/);
    const moves: string[] = [];
    let consumed = 0;

    for (const raw of rawTokens) {
      const cleaned = raw.replace(/[.,;:!?)\]}⟩]+$/, '').replace(/^[([{⟨]+/, '');
      if (/^\d+\.{1,3}$/.test(raw)) {
        consumed += raw.length + 1;
        continue;
      }
      if (SAN_TOKEN_RE.test(cleaned)) {
        moves.push(cleaned);
        consumed += raw.length + 1;
        if (/[.;:)\]}]$/.test(raw)) break;
        continue;
      }
      break;
    }

    if (moves.length > 0) {
      results.push({ startNum, startsBlack, moves });
      coveredUntil = match.index + consumed;
    }
  }
  return results;
}

/** Replay a sequence of SAN moves legally from `pos`; returns true iff EVERY move in `moves` is legal. */
function canReplaySequence(startFen: string, moves: string[], expectedFullmove?: number, expectedBlack?: boolean): boolean {
  const pos = Position.fromFen(startFen);
  if (expectedFullmove !== undefined && pos.fullmove !== expectedFullmove) return false;
  if (expectedBlack !== undefined && (pos.turn === BLACK) !== expectedBlack) return false;
  for (const tok of moves) {
    const m = pos.parseSan(tok);
    if (!m) return false;
    pos.makeMove(m);
  }
  return true;
}

const bareSan = (token: string): string => token.replace(/[+#!?]+$/, '');

/** Every move written in a text, without + and #. */
export function movesInText(text: string): string[] {
  return (text.match(/(?<![A-Za-z0-9])(?:O-O(?:-O)?|[KQRBN][a-h]?[1-8]?x?[a-h][1-8]|(?:[a-h]x)?[a-h][1-8](?:=[QRBN])?)(?![A-Za-z0-9])/g) ?? []).map(bareSan);
}

/**
 * Verify every `⟨SAN⟩` token and every numbered move continuation inside an LLM reply against `referenceFens`.
 * Returns `ok: true` iff ZERO illegal or hallucinated chess moves appear in `text`.
 * When `allowedRejectedTokens` is provided, plain-text numbered references to moves already rejected as illegal
 * by `board_play_moves` are allowed so the assistant can explain why a user's move was illegal (clickable `⟨...⟩`
 * tags still strictly reject illegal moves).
 * `known` (the chat) holds the moves of the open game and of the tool results. The answer may speak about them and
 * about opening theory, so there a numbered move is wrong only when its number is the turn on a checked position.
 */
export function verifySanMentions(
  text: string,
  referenceFens: string[],
  allowedRejectedTokens?: ReadonlySet<string>,
  known?: ReadonlySet<string>,
): SanVerificationResult {
  const uniqueFens = [...new Set(referenceFens.filter(Boolean))];
  if (!uniqueFens.length) return { ok: true, violations: [], legalMovesSample: [] };

  const primaryPos = Position.fromFen(uniqueFens[0]);
  const legalMovesSample = primaryPos.legalMoves().slice(0, 35).map((m) => primaryPos.san(m));

  // Build fast set of all legal SAN moves across the reference positions (plus 1-ply lookahead for reply mentions)
  const legalSet = new Set<string>();
  const positions = uniqueFens.map((f) => Position.fromFen(f));
  for (const p of positions) {
    for (const m of p.legalMoves()) {
      legalSet.add(p.san(m));
    }
  }

  const violations: SanVerificationViolation[] = [];
  // A line that has been checked may be named again, move by move
  const shown = new Set(known);
  const areShown = (moves: string[]) => moves.every((m) => shown.has(bareSan(m)));

  // 1. Check all numbered continuations ("9... Bxf2+ 10. Kxf2 Qd4+")
  for (const seq of extractNumberedMoves(text)) {
    const exactMatch = (known ? [...uniqueFens, START_FEN] : uniqueFens).some((f) => canReplaySequence(f, seq.moves, seq.startNum, seq.startsBlack));
    if (exactMatch) {
      for (const m of seq.moves) shown.add(bareSan(m));
      continue;
    }
    if (known) {
      const atBoard = positions.some((p) => {
        const ahead = (seq.startNum - p.fullmove) * 2 + Number(seq.startsBlack) - Number(p.turn === BLACK);
        return ahead === 0 || ahead === 1;
      });
      if (!atBoard || areShown(seq.moves)) continue;
    }
    // Also allow starting 1 move after a reference FEN (e.g. explaining the reply to a candidate move)
    let matchedViaStart = false;
    for (const f of uniqueFens) {
      if (canReplaySequence(f, seq.moves)) {
        matchedViaStart = true;
        break;
      }
      const base = Position.fromFen(f);
      for (const m of base.legalMoves()) {
        const next = base.clone();
        next.makeMove(m);
        if (canReplaySequence(next.fen(), seq.moves, seq.startNum, seq.startsBlack)) {
          matchedViaStart = true;
          break;
        }
      }
      if (matchedViaStart) break;
    }
    if (!matchedViaStart) {
      const explainedRejected =
        Boolean(allowedRejectedTokens?.size) &&
        seq.moves.some((tok) => allowedRejectedTokens!.has(tok.replace(/[+#!?]+$/, '')));
      if (!explainedRejected) {
        violations.push({
          token: `${seq.startNum}${seq.startsBlack ? '...' : '.'} ${seq.moves.join(' ')}`,
          reason: 'Continuation contains an illegal or unreachable move from the board position',
        });
      }
    }
  }

  // 2. Check all explicit ⟨SAN⟩ move tags (single move OR multi-move line inside ⟨...⟩)
  const tagRe = /⟨([^⟩]+)⟩/g;
  let m: RegExpExecArray | null;
  while ((m = tagRe.exec(text)) !== null) {
    const raw = m[1].trim();
    if (!raw) continue;
    // Strip move numbers & check/annotation symbols to parse moves inside ⟨...⟩
    const moveTokens = raw
      .split(/\s+/)
      .filter((t) => t && !/^\d+\.{1,3}$/.test(t))
      .map((t) => t.replace(/^\d+\.{1,3}/, '').replace(/[!?]+$/, ''));
    if (!moveTokens.length) continue;

    if (moveTokens.length === 1) {
      const tok = moveTokens[0];
      if (!SAN_TOKEN_RE.test(tok)) continue;
      if (legalSet.has(tok) || legalSet.has(tok.replace(/[+#]$/, '')) || areShown([tok])) continue;
      // Also allow 1-ply reply SAN if a legal move in primaryPos leads to it
      let legalInOnePly = false;
      for (const p of positions.slice(0, 3)) {
        for (const lm of p.legalMoves()) {
          const nxt = p.clone();
          nxt.makeMove(lm);
          if (nxt.parseSan(tok)) {
            legalInOnePly = true;
            break;
          }
        }
        if (legalInOnePly) break;
      }
      if (!legalInOnePly) {
        violations.push({ token: tok, reason: `Move "${tok}" is not legal in this position` });
      }
    } else {
      const allValid = moveTokens.every((t) => SAN_TOKEN_RE.test(t));
      if (!allValid) continue;
      const okSeq = areShown(moveTokens) || (known ? [...uniqueFens, START_FEN] : uniqueFens).some((f) => canReplaySequence(f, moveTokens));
      if (!okSeq) {
        violations.push({ token: raw, reason: `Sequence "${raw}" is not legal from the board position` });
      }
    }
  }

  return { ok: violations.length === 0, violations, legalMovesSample };
}

/** A click plays only a tag with one move and nothing else. So "⟨... Nh5⟩" becomes "...⟨Nh5⟩", and "⟨13... Nh5⟩" becomes "13... ⟨Nh5⟩" when that is the turn on `activeFen`. */
export function numberOutsideTag(text: string, activeFen?: string): string {
  const [, side, , , , number] = activeFen?.trim().split(/\s+/) ?? [];
  const turn = `${number}${side === 'b' ? '...' : '.'}`;
  return text
    .replace(/⟨\s*(?:\.{2,3}|…)\s*/g, '...⟨')
    .replace(/⟨\s*(\d+\.{1,3})\s*([^\s⟩]+)\s*⟩/g, (full, at: string, san: string) => (at === turn ? `${at} ⟨${san}⟩` : full));
}

/** "The bishop on ⟨f4⟩" speaks of a square, so it is no move to check or to click. */
export function squaresAreNoMoves(text: string): string {
  return text.replace(/((?:\b(?:on|at|from|squares?|pawns?|(?:knight|bishop|rook|queen|king)\s+(?:(?:goes|comes|moves)\s+)?to)|(?<!\p{L})(?:στο|στα|τετράγων[οα]|πιόνι))\s+)⟨([a-h][1-8])⟩/giu, '$1$2');
}

/** The move that led to `fen`, with its number as people write it: "16. Rb1" or "16... Rb1". */
export function numberedMove(fen: string, san: string): string {
  const [, side, , , , number] = fen.trim().split(/\s+/);
  return side === 'b' ? `${number}. ${san}` : `${Number(number) - 1}... ${san}`;
}

/** Extract clickable legal moves (`⟨SAN⟩`) directly playable on `activeFen` (for board arrows / click-to-play). */
export function extractClickableMoves(text: string, activeFen: string): Array<{ san: string; uci: string; from: number; to: number }> {
  let pos: Position;
  try {
    pos = Position.fromFen(activeFen);
  } catch {
    return [];
  }
  const seen = new Set<string>();
  const out: Array<{ san: string; uci: string; from: number; to: number }> = [];
  const tagRe = /⟨([^⟩]+)⟩/g;
  let m: RegExpExecArray | null;
  while ((m = tagRe.exec(text)) !== null) {
    const first = m[1]
      .trim()
      .split(/\s+/)
      .find((t) => t && !/^\d+\.{1,3}$/.test(t))
      ?.replace(/^\d+\.{1,3}/, '')
      .replace(/[!?]+$/, '');
    if (!first) continue;
    const mv = pos.parseSan(first);
    if (!mv) continue;
    const uci = pos.moveToUci(mv);
    if (seen.has(uci)) continue;
    seen.add(uci);
    out.push({ san: pos.san(mv), uci, from: moveFrom(mv), to: moveTo(mv) });
  }
  return out;
}

/**
 * Walk a chapter `Game` deterministically and extract compact key nodes + board-verified `facts.ts` context
 * so the LLM can return STRICT JSON `{ chapterIdea, notes: [{ nodeId, comment }] }` without ever touching raw PGN.
 */
export function buildAnnotationPromptNodes(
  game: Game,
  side: RepertoireSide,
  maxNodes = 16,
): { nodes: RepertoireAnnotationPromptNode[]; nodeMap: Map<string, { node: GameNode; parent: GameNode; prevUci?: string }> } {
  const ourColor = side === 'white' ? WHITE : BLACK;
  const nodes: RepertoireAnnotationPromptNode[] = [];
  const nodeMap = new Map<string, { node: GameNode; parent: GameNode; prevUci?: string }>();
  let seq = 0;

  const walk = (parent: GameNode, inMainline: boolean, prevUci?: string) => {
    for (let i = 0; i < parent.children.length; i++) {
      const child = parent.children[i];
      const isMainline = inMainline && i === 0;
      const isLeaf = child.children.length === 0;
      const parentPos = parent.position();
      const isOurs = parentPos.turn === ourColor;
      const uci = parentPos.moveToUci(child.move);
      const nodeId = `n${++seq}`;
      nodeMap.set(nodeId, { node: child, parent, prevUci });

      // Select only meaningful turning points to send to LLM (keeps prompt small, fast, and sparse!)
      const hasInterestingNag = child.nags.some((n) => n === 1 || n === 2 || n === 6 || n === 7);
      const hasTrapArrow = child.shapes.some((s) => s.color === 'R');
      const hasExistingRefutation = Boolean(child.comment.trim());
      const threats = describeConcreteThreats(parent.fen, uci, child.fen);
      const idea = isOurs ? explainMoveOnBoard(parent.fen, uci, prevUci) : null;
      const isKeyNode =
        nodes.length < maxNodes &&
        (hasInterestingNag ||
          hasTrapArrow ||
          hasExistingRefutation ||
          threats.length > 0 ||
          (isMainline && isLeaf) ||
          (isOurs && idea?.tier === 'high') ||
          (isMainline && isOurs && child.ply <= 12 && child.ply % 4 === 0));

      if (isKeyNode) {
        const moveNum = `${Math.ceil(child.ply / 2)}${child.ply % 2 === 1 ? '.' : '...'}`;
        const factParts: string[] = [];
        if (threats.length) factParts.push(`threats=${threats.join(', ')}`);
        if (hasTrapArrow) {
          const afterPos = child.position();
          const trapSans: string[] = [];
          for (const s of child.shapes) {
            if (s.color !== 'R' || s.to === undefined) continue;
            const mv = afterPos.legalMoves().find((m) => moveFrom(m) === s.from && moveTo(m) === s.to);
            if (mv) trapSans.push(afterPos.san(mv));
          }
          if (trapSans.length) factParts.push(`trapArrow=${trapSans.join(', ')}`);
        }
        if (hasExistingRefutation) factParts.push(`verifiedRefutation=${child.comment.trim()}`);
        // Surface concrete sibling mistake refutations (up to 3 plies) so the coach explains WHY a trap or mistake fails
        if (i === 0 && parent.children.length > 1) {
          const sibRefs: string[] = [];
          for (const sib of parent.children.slice(1)) {
            if (sib.nags.some((n) => n === 2 || n === 6) && sib.children[0]) {
              const tail: string[] = [sib.children[0].san];
              if (sib.children[0].children[0]) {
                tail.push(sib.children[0].children[0].san);
                if (sib.children[0].children[0].children[0]) tail.push(sib.children[0].children[0].children[0].san);
              }
              sibRefs.push(`${sib.san} refuted by ${tail.join(' ')}`);
            }
          }
          if (sibRefs.length) factParts.push(`refutations=${sibRefs.slice(0, 2).join('; ')}`);
        }
        if (idea) factParts.push(idea.en);
        if (isLeaf) {
          const pf = extractPositionFacts(child.fen, side);
          if (pf.structures.length) factParts.push(`structures=${pf.structures.slice(0, 2).join(',')}`);
          if (pf.openFiles.length) factParts.push(`openFiles=${pf.openFiles.join(',')}`);
          if (pf.pawnBreaks.length) factParts.push(`breaks=${pf.pawnBreaks.map((b) => b.san).join(',')}`);
        }
        nodes.push({
          nodeId,
          ply: child.ply,
          moveNum,
          san: child.san,
          isOurs,
          isMainline,
          isLeaf,
          nags: [...child.nags],
          fenBefore: parent.fen,
          fenAfter: child.fen,
          factsSummary: factParts.join('; '),
        });
      }

      walk(child, isMainline, uci);
    }
  };

  walk(game.root, true, undefined);
  return { nodes, nodeMap };
}

/** Parse strict JSON `{ chapterIdea?, notes: [...] }` from LLM output (tolerates fenced ```json blocks). */
export function parseAiAnnotationJson(raw: string): AiChapterAnnotationResult | null {
  const cleaned = raw.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '').trim();
  const start = cleaned.indexOf('{');
  const end = cleaned.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  try {
    const obj = JSON.parse(cleaned.slice(start, end + 1)) as Record<string, unknown>;
    const chapterIdea = typeof obj.chapterIdea === 'string' ? obj.chapterIdea.trim() : undefined;
    const rawNotes = Array.isArray(obj.notes) ? obj.notes : [];
    const notes: Array<{ nodeId: string; comment: string }> = [];
    for (const item of rawNotes) {
      if (!item || typeof item !== 'object') continue;
      const rec = item as Record<string, unknown>;
      if (typeof rec.nodeId === 'string' && typeof rec.comment === 'string' && rec.comment.trim()) {
        notes.push({ nodeId: rec.nodeId.trim(), comment: rec.comment.trim() });
      }
    }
    return { ...(chapterIdea ? { chapterIdea } : {}), notes };
  } catch {
    return null;
  }
}

/**
 * Apply structured AI annotations onto an existing `Game` tree AFTER verifying every note through
 * both `verifySanMentions` and `verifyAnnotationAtNode` (`audit.ts`).
 * NEVER alters a single move, variation, NAG, or shape in `game`.
 */
export function applyVerifiedAiAnnotations(
  game: Game,
  payload: AiChapterAnnotationResult,
  side: RepertoireSide,
): { applied: number; rejected: number; issues: AuditIssue[] } {
  const { nodeMap } = buildAnnotationPromptNodes(game, side, 999);
  let applied = 0;
  let rejected = 0;
  const issues: AuditIssue[] = [];

  // Collect all FENs along the mainline for chapterIdea SAN verification
  const mainlineFens = [game.root.fen, ...game.mainline().map((n) => n.fen)];

  if (payload.chapterIdea) {
    const clean = sanitizeAssistantProse(payload.chapterIdea, { stripExclamation: true });
    const firstMain = game.root.children[0];
    if (clean && firstMain) {
      const sanCheck = verifySanMentions(clean, mainlineFens);
      if (sanCheck.ok && !/->|\d+%|Leela:|GM Specialists:/i.test(clean)) {
        // Attach chapter idea at the root of the chapter (last opening move before the first branch, or root comment)
        const target = game.mainline().find((n) => n.children.length > 1) ?? firstMain;
        if (!target.comment) {
          target.comment = clean;
          applied++;
        }
      } else {
        rejected++;
        for (const v of sanCheck.violations) {
          issues.push({ code: 'ai_chapter_san', message: v.reason, ply: firstMain.ply, san: firstMain.san, fen: firstMain.fen, comment: clean });
        }
      }
    }
  }

  for (const note of payload.notes) {
    const entry = nodeMap.get(note.nodeId);
    if (!entry) {
      rejected++;
      continue;
    }
    const { node, parent, prevUci } = entry;
    const clean = sanitizeAssistantProse(note.comment, { stripExclamation: true });
    if (!clean) continue;

    // Collect local FEN context around this node (parent, node, and next 3 mainline descendants for tactical multi-move explanations)
    const localFens = [parent.fen, node.fen];
    let cur = node;
    for (let k = 0; k < 4 && cur.children[0]; k++) {
      cur = cur.children[0];
      localFens.push(cur.fen);
    }

    const sanCheck = verifySanMentions(clean, localFens);
    const uci = parent.position().moveToUci(node.move);
    const auditIssues = verifyAnnotationAtNode({
      fenBefore: parent.fen,
      moveUci: uci,
      fenAfter: node.fen,
      ply: node.ply,
      san: node.san,
      prevMoveUci: prevUci,
      comment: clean,
      nags: node.nags,
      shapes: node.shapes,
    });

    const noStatLeaks = !/->|\d+%|Leela:|Stockfish:|GM Specialists:/i.test(clean);
    if (sanCheck.ok && auditIssues.length === 0 && noStatLeaks) {
      const existing = node.comment.trim();
      if (!existing) node.comment = clean;
      else if (!existing.toLowerCase().includes(clean.toLowerCase())) node.comment = `${existing} ${clean}`;
      applied++;
    } else {
      rejected++;
      if (!noStatLeaks) {
        issues.push({ code: 'ai_note_leak', message: 'Comment contains raw statistics or arrow syntax', ply: node.ply, san: node.san, fen: node.fen, comment: clean });
      }
      for (const v of sanCheck.violations) {
        issues.push({ code: 'ai_note_san', message: v.reason, ply: node.ply, san: node.san, fen: node.fen, comment: clean });
      }
      issues.push(...auditIssues);
    }
  }

  return { applied, rejected, issues };
}
