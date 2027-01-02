/**
 * Multilingual spoken chess normalizer & board-verified move parser (Phase 4 Voice Control).
 * Zero external dependencies, works 100% offline/locally:
 * - Normalizes Greek, English, German, French, Spanish, Portuguese, Russian, and Turkish spoken piece/square phrases.
 * - Disambiguates spoken moves against `Position.legalMoves()` so ambiguous phrases never play illegal moves.
 * - Exposes both `parseSpokenMoves(text, fen)` (strict pure move sequence -> instant 0-token execution)
 *   and `normalizeSpokenChessInPrompt(text, fen)` (cleans inline chess terms inside longer voice prompts).
 */
import {
  BISHOP,
  F_CAPTURE,
  F_CASTLE,
  KING,
  KNIGHT,
  PAWN,
  Position,
  QUEEN,
  ROOK,
  START_FEN,
  WHITE,
  moveFrom,
  movePromo,
  moveTo,
  parseSquare,
  pieceColor,
  pieceType,
  squareName,
} from '../chess.ts';

function stripDiacritics(s: string): string {
  return s
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
}

const PIECE_WORDS: Record<string, 'K' | 'Q' | 'R' | 'B' | 'N'> = {
  // Greek
  ιππος: 'N',
  ιππο: 'N',
  αλογο: 'N',
  αλογακι: 'N',
  καβαλαρης: 'N',
  εν: 'N',
  αξιωματικος: 'B',
  αξιωματικο: 'B',
  τρελος: 'B',
  τρελο: 'B',
  πυργος: 'R',
  πυργο: 'R',
  καστρο: 'R',
  αρ: 'R',
  βασιλισσα: 'Q',
  νταμα: 'Q',
  κιου: 'Q',
  βασιλιας: 'K',
  βασιλια: 'K',
  ρηγας: 'K',
  κει: 'K',
  // English
  knight: 'N',
  night: 'N',
  kinght: 'N',
  knigth: 'N',
  horse: 'N',
  bishop: 'B',
  rook: 'R',
  queen: 'Q',
  quen: 'Q',
  king: 'K',
  // German
  springer: 'N',
  laufer: 'B',
  turm: 'R',
  dame: 'Q',
  konig: 'K',
  // French
  cavalier: 'N',
  fou: 'B',
  tour: 'R',
  roi: 'K',
  // Spanish / Portuguese
  caballo: 'N',
  cavalo: 'N',
  alfil: 'B',
  bispo: 'B',
  torre: 'R',
  dama: 'Q',
  rey: 'K',
  rei: 'K',
  // Russian
  конь: 'N',
  слон: 'B',
  ладья: 'R',
  ферзь: 'Q',
  король: 'K',
  // Turkish
  at: 'N',
  fil: 'B',
  kale: 'R',
  vezir: 'Q',
  sah: 'K',
};

const FILE_WORDS: Record<string, string> = {
  // Direct latin
  a: 'a',
  b: 'b',
  c: 'c',
  d: 'd',
  e: 'e',
  f: 'f',
  g: 'g',
  h: 'h',
  // Greek letters & spoken names
  α: 'a',
  αλφα: 'a',
  ει: 'a',
  β: 'b',
  βητα: 'b',
  μπι: 'b',
  γ: 'c',
  γαμα: 'c',
  σι: 'c',
  σε: 'c',
  δ: 'd',
  δελτα: 'd',
  ντι: 'd',
  ε: 'e',
  εψιλον: 'e',
  ι: 'e',
  φ: 'f',
  εφ: 'f',
  φι: 'f',
  ζ: 'g',
  ζητα: 'g',
  τζι: 'g',
  γκι: 'g',
  η: 'h',
  ητα: 'h',
  ειτς: 'h',
  χ: 'h',
  // English NATO / homophones (only used immediately before a rank!)
  alpha: 'a',
  bravo: 'b',
  bee: 'b',
  charlie: 'c',
  see: 'c',
  sea: 'c',
  delta: 'd',
  dee: 'd',
  echo: 'e',
  foxtrot: 'f',
  ef: 'f',
  golf: 'g',
  gee: 'g',
  hotel: 'h',
  aitch: 'h',
};

const RANK_WORDS: Record<string, string> = {
  '1': '1',
  '2': '2',
  '3': '3',
  '4': '4',
  '5': '5',
  '6': '6',
  '7': '7',
  '8': '8',
  // Greek
  ενα: '1',
  δυο: '2',
  τρια: '3',
  τεσσερα: '4',
  πεντε: '5',
  εξι: '6',
  επτα: '7',
  εφτα: '7',
  οκτω: '8',
  οχτω: '8',
  // English
  one: '1',
  two: '2',
  three: '3',
  four: '4',
  five: '5',
  six: '6',
  seven: '7',
  eight: '8',
  // Spanish / French / German / Portuguese basics
  uno: '1',
  dos: '2',
  tres: '3',
  cuatro: '4',
  cinco: '5',
  seis: '6',
  siete: '7',
  ocho: '8',
  un: '1',
  deux: '2',
  trois: '3',
  quatre: '4',
  cinq: '5',
  sept: '7',
  huit: '8',
  eins: '1',
  zwei: '2',
  drei: '3',
  vier: '4',
  funf: '5',
  sechs: '6',
  sieben: '7',
  acht: '8',
};

const CAPTURE_WORDS = new Set(['x', 'takes', 'captures', 'capture', 'by', 'τρωει', 'παιρνει', 'επι', 'στον', 'στην', 'στο', 'on', 'to', 'in']);
const PAWN_WORDS = new Set(['πιονι', 'pawn', 'bauer', 'pion', 'peon', 'peao', 'пешка', 'пешку', 'пішак', 'piyon', 'piyoda'].map(stripDiacritics));
const TAKE_WORDS = new Set(['x', 'take', 'takes', 'capture', 'captures', 'recapture', 'recaptures', 'τρωει', 'φαε', 'παιρνει', 'παρε', 'επι']);
const TO_WORDS = new Set(['to', 'on', 'from', 'by', 'in', 'nach', 'στο', 'στον', 'στην', 'στη', 'απο']);
/** The first words of an order, the move comes after them: «παίξε e4», "let's play e4", "move my knight to f3". */
const ORDER_WORDS = new Set(
  ['παιξε', 'κανε', 'βαλε', 'παμε', 'play', 'make', 'do', 'go', 'move', 'push', 'put', 'bring', 'develop', 'reply', 'answer', 'respond', 'continue', 'start', 'open', 'let', 'lets', 'us', 'i', 'ill', 'spiel', 'spiele', 'zieh', 'ziehe', 'joue', 'juega', 'joga', 'oyna'].map(stripDiacritics),
);
/** Words that say nothing about the move. */
const SILENT_WORDS = new Set(['please', 'pls', 'and', 'then', 'now', 'next', 'ok', 'okay', 'plays', 'replies', 'answers', 'responds', 'the', 'my', 'his', 'her', 'their', 'bitte', 'den', 'die', 'das', 'παρακαλω', 'και', 'μετα', 'τωρα', 'το', 'τον', 'την', 'τη', 'ο']);
/** Words that follow a move: "Qh5 check". */
const AFTER_WORDS = new Set(['check', 'mate', 'checkmate', 'en', 'passant', 'thanks', 'σαχ', 'ματ']);

/**
 * Common STT/Whisper phonetic confusions for chess files (especially English /i:/ rhymes: b / e / p / d / c / g).
 * Checked ONLY against `Position.parseSan(...)` inside strict move parsing so normal prose is never altered.
 */
const PHONETIC_FILE_FALLBACKS: Record<string, readonly string[]> = {
  p: ['b', 'e', 'd'],
  pea: ['b', 'e'],
  pi: ['b', 'e'],
  πι: ['b', 'e'],
  i: ['e'],
  ee: ['e'],
  he: ['e'],
  eat: ['e'],
  be: ['b'],
  v: ['b'],
  vee: ['b'],
  t: ['d', 'c'],
  tee: ['d'],
  tea: ['d'],
  day: ['d'],
  z: ['c', 'g'],
  zee: ['c'],
  j: ['g'],
  jay: ['g'],
  s: ['f'],
  eff: ['f'],
  age: ['h'],
  eh: ['a', 'e'],
  hey: ['a', 'e'],
};

/** Whole-word homophones emitted by STT/Whisper for spoken chess squares (strict move-only parser). */
const WHOLE_WORD_SQUARE_CANDIDATES: Record<string, readonly string[]> = {
  before: ['b4', 'e4'],
  be4: ['b4'],
  eat4: ['e4'],
  eat5: ['e5'],
  he4: ['e4'],
  he5: ['e5'],
  see4: ['c4'],
  sea4: ['c4'],
  dee4: ['d4'],
  dee5: ['d5'],
  dee3: ['d3'],
  dee6: ['d6'],
  ef3: ['f3'],
  ef4: ['f4'],
  ef5: ['f5'],
  ef6: ['f6'],
  gee3: ['g3'],
  gee4: ['g4'],
  gee5: ['g5'],
  gee6: ['g6'],
};

/** Phonetic piece-letter mishearings (e.g. Whisper hears "Bf4" as "Pf4" or "Nf3" as "Mf3"). */
const PHONETIC_PIECE_FALLBACKS: Record<string, readonly string[]> = {
  p: ['B'],
  m: ['N'],
  v: ['B'],
  d: ['B'],
};

function tryPhoneticDirectMove(pos: Position, rawToken: string): number | null {
  const lower = stripDiacritics(rawToken);
  // 1. Whole-word square homophones (e.g. "before" -> b4 / e4)
  const wordCands = WHOLE_WORD_SQUARE_CANDIDATES[lower];
  if (wordCands) {
    for (const sq of wordCands) {
      const mv = pos.parseSan(sq);
      if (mv) return mv;
    }
  }
  // 2. Non-chess file letter + rank (e.g. "p4", "P4", "i4", "v4", "t5" -> try b4/e4/d4 etc.)
  const badFileSq = /^([pivtzjs])([1-8])([+#]?)$/i.exec(rawToken);
  if (badFileSq) {
    const fKey = badFileSq[1].toLowerCase();
    const rank = badFileSq[2];
    const cands = PHONETIC_FILE_FALLBACKS[fKey] ?? [];
    for (const file of cands) {
      const mv = pos.parseSan(`${file}${rank}`);
      if (mv) return mv;
    }
  }
  // 3. Phonetic piece prefix + square (e.g. "Pf4" -> "Bf4", "Mf3" -> "Nf3", "Pxc6" -> "Bxc6")
  const badPiece = /^([PMVDpmvd])([a-h]?[1-8]?x?[a-h][1-8])([+#]?)$/.exec(rawToken);
  if (badPiece) {
    const pCands = PHONETIC_PIECE_FALLBACKS[badPiece[1].toLowerCase()] ?? [];
    const rest = badPiece[2].toLowerCase();
    for (const piece of pCands) {
      const mv = pos.parseSan(`${piece}${rest}`);
      if (mv) return mv;
    }
  }
  return null;
}

const PIECE_CODE: Record<string, number> = {
  P: PAWN,
  N: KNIGHT,
  B: BISHOP,
  R: ROOK,
  Q: QUEEN,
  K: KING,
};

const SQUARE_RE = /^[a-h][1-8]$/i;

/** Normalize glued Greek letter + digit square tokens like `ε4`, `δ5`, `φ3`, `γ6`, `β4`, `α6`, `ζ3`, `η5` -> `e4`, `d5`, etc. */
function normalizeGreekSquareToken(tok: string): string {
  const m = /^([αβγδεφζηχΑΒΓΔΕΦΖΗΧ])([1-8])([+#]?)$/.exec(tok);
  if (!m) return tok;
  const fileMap: Record<string, string> = {
    α: 'a',
    β: 'b',
    γ: 'c',
    δ: 'd',
    ε: 'e',
    φ: 'f',
    ζ: 'g',
    η: 'h',
    χ: 'h',
  };
  const f = fileMap[m[1].toLowerCase()];
  return f ? `${f}${m[2]}${m[3]}` : tok;
}

/** Pre-normalize multi-word castling phrases and Greek glued squares before token scanning. */
function preNormalizeVoiceText(raw: string): string {
  let s = raw.trim();
  // Whisper sometimes joins the imperative and the piece into one word.
  s = s.replace(/^(spiele?|ziehe?)[-–]?(springer|läufer|turm|dame|könig|bauer)\b/iu, '$1 $2');
  // Castling phrases (Unicode letter boundaries so Greek/Cyrillic match cleanly; long first so "queenside" isn't shadowed)
  s = s.replace(
    /(?<!\p{L})(μεγ[αά]λο\s+ροκ[εέ]|ροκ[εέ]\s+μεγ[αά]λο|(?:long|queen\s*side)\s+castl(?:e|es|ing)|castl(?:e|es|ing)\s+(?:on\s+the\s+)?(?:long|queen\s*side)|grand\s+roque|lange\s+rochade|enroque\s+largo|roque\s+grande)(?!\p{L})/giu,
    ' O-O-O ',
  );
  s = s.replace(
    /(?<!\p{L})(μικρ[οό]\s+ροκ[εέ]|ροκ[εέ]\s+μικρ[οό]|(?:short|king\s*side)\s+castl(?:e|es|ing)|castl(?:e|es|ing)\s+(?:on\s+the\s+)?(?:short|king\s*side)|petit\s+roque|kurze\s+rochade|enroque\s+corto|roque\s+pequeno)(?!\p{L})/giu,
    ' O-O ',
  );
  // Clean punctuation separators between spoken moves (keep ! ? ; ; + # - =)
  s = s.replace(/[,·]/g, ' ');
  return s.replace(/\s+/g, ' ').trim();
}

/** The moves that "Nd2" or "R1d1" can mean when more than one piece goes there. Empty when what was `written` is clear. */
export function unclearMoves(pos: Position, move: number, written: string): string[] {
  const said = /^[NBRQK]([a-h]?)([1-8]?)x?[a-h][1-8][+#!?]*$/i.exec(written);
  const piece = pos.board[moveFrom(move)];
  if (!said || pieceType(piece) === PAWN) return [];
  const all = pos.legalMoves().filter((m) => {
    const from = squareName(moveFrom(m));
    return moveTo(m) === moveTo(move) && pos.board[moveFrom(m)] === piece && from.includes(said[1].toLowerCase()) && from.includes(said[2]);
  });
  return all.length > 1 ? all.map((m) => pos.san(m)) : [];
}

/** A move in one word as signs: "Nbd2" is N b d2, "exd" is e x d, "a8Q" is a8 = Q. */
function signsOfNotation(token: string): string[] | null {
  if (/^(?:0-0-0|o-o-o|ooo)$/i.test(token)) return ['O-O-O'];
  if (/^(?:0-0|o-o|oo)$/i.test(token)) return ['O-O'];
  const m =
    /^([nbrqk]?)([a-h][1-8])()([x-]?)([a-h][1-8])(?:=?([nbrq]))?$/i.exec(token) ?? /^([nbrqk]?)([a-h]?)([1-8]?)([x:]?)([a-h][1-8]|(?<=[x:])[a-h])(?:=?([nbrq]))?$/i.exec(token);
  if (!m) return null;
  // "Dd5" is a piece in another language. "E4" and "Exd5" only start with a capital
  const files = m[2] + m[5];
  if (files !== files.toLowerCase() && token !== token.toUpperCase() && !/^[EG]/.test(token)) return null;
  const piece = m[1] === 'b' ? 'b?' : m[1].toUpperCase();
  return [piece, (m[2] + m[3]).toLowerCase(), m[4] && (m[4] === '-' ? '-' : 'x'), m[5].toLowerCase(), m[6] && '=', m[6]?.toUpperCase()].filter((sign): sign is string => !!sign);
}

/**
 * What a word says about a move: a piece (N, P), a file, a rank, a square, "x" takes, "-" to or from, "&" with, "=" becomes,
 * "O" castles, "!" an order, "+" after a move. `[]` says nothing, `null` is a word about something else.
 */
function signsOfWord(token: string, next: string, typed: boolean): string[] | null {
  const plain = normalizeGreekSquareToken(token).replace(/[+#]+$/, '');
  const word = stripDiacritics(plain);
  const rankNext = stripDiacritics(next) in RANK_WORDS;
  if (/^[nrqk]$/i.test(plain) || (plain === 'B' && !rankNext)) return [plain.toUpperCase()];
  if (typed && word === 'p') return ['P'];
  const notation = signsOfNotation(plain);
  if (notation) return notation;
  // «η» is an article or the file, «σε» "to" or the file c, "i" the player or a misheard e
  if (word === 'η' && !rankNext) return stripDiacritics(next) in PIECE_WORDS || SQUARE_RE.test(normalizeGreekSquareToken(next)) ? [] : ['h'];
  if (word === 'σε' && !rankNext) return ['-'];
  if (word === 'i' && rankNext) return null;
  if (SILENT_WORDS.has(word)) return [];
  if (ORDER_WORDS.has(word)) return ['!'];
  if (AFTER_WORDS.has(word)) return ['+'];
  if (word === 'white' || word === 'black') return [word];
  if (/^castl(?:e|es|ing)$|^ροκε$/.test(word)) return ['O'];
  if (PAWN_WORDS.has(word)) return ['P'];
  if (word in PIECE_WORDS) return [PIECE_WORDS[word]];
  if (TAKE_WORDS.has(word)) return ['x'];
  if (TO_WORDS.has(word)) return ['-'];
  if (word === 'with' || word === 'με') return ['&'];
  if (/^(?:=|equals|promotes?)$/.test(word)) return ['='];
  // The name of a letter ("see", "golf") only next to a number, or when it was heard
  if (word in FILE_WORDS && (word.length === 1 || rankNext || !typed)) return [FILE_WORDS[word]];
  if (word in RANK_WORDS) return [RANK_WORDS[word]];
  return /^\d+$/.test(word) ? [word] : null;
}

/** The legal moves that fit the signs from `start`: one when they are clear, more when they can mean more, none when they are not a move. */
function readMove(pos: Position, signs: readonly string[], start: number): { moves: number[]; next: number } {
  const legal = pos.legalMoves();
  let i = start;
  if (signs[i][0] === 'O') return { moves: legal.filter((m) => m & F_CASTLE && (signs[i] === 'O' || pos.san(m).replace(/[+#]$/, '') === signs[i])), next: i + 1 };
  if (signs[i] === 'b?') {
    // A small "b" is the bishop or the pawn: "bc4" is the bishop if it can, "bxc4" the pawn
    const [first, second] = (signs[i + 1] === 'x' ? ['b', 'B'] : ['B', 'b']).map((b) => readMove(pos, signs.map((sign, k) => (k === start ? b : sign)), start));
    return first.moves.length ? first : second;
  }

  const take = (what: RegExp) => (what.test(signs[i] ?? '') ? signs[i++] : '');
  const square = () => take(SQUARE_RE) || (/^[a-h]$/.test(signs[i] ?? '') && /^[1-8]$/.test(signs[i + 1] ?? '') ? signs[i++] + signs[i++] : '');
  const isOwn = (name: string) => {
    const piece = pos.board[parseSquare(name)];
    return piece !== 0 && pieceColor(piece) === pos.turn;
  };
  let takes = false;
  const skipTo = () => {
    for (let sign = take(/^[-x]$/); sign; sign = take(/^[-x]$/)) if (sign === 'x') takes = true;
  };

  const promotes = !!take(/^=$/);
  let from = !promotes && /^[a-h]$/.test(signs[i] ?? '') && /^[NBRQKP]$/.test(signs[i + 1] ?? '') ? signs[i++] : '';
  let piece = promotes ? 'P' : take(/^[NBRQKP]$/);
  skipTo();
  if (!from && !takes && !promotes) {
    const before = i;
    const first = square();
    // Its own piece stands there: this is where the move starts, "e2 e4"
    if (first && isOwn(first)) from = first;
    else if (first) i = before;
    else from = take(/^[a-h1-8]$/);
    skipTo();
  }
  const taken = takes ? take(/^[NBRQKP]$/) : '';
  if (taken) skipTo();
  const to = square() || (takes ? take(/^[a-h]$/) : '');
  if (take(/^&$/)) piece ||= take(/^[NBRQKP]$/);

  let becomes = '';
  if (promotes || take(/^=$/)) {
    skipTo();
    take(/^P$/);
    skipTo();
    if (/^[NBRQ]$/.test(signs[i + 1] ?? '')) take(/^a$/);
    becomes = take(/^[NBRQ]$/) || 'Q';
  } else if (/[18]$/.test(to) && (!piece || piece === 'P') && !/^(?:[a-h1-8x-]|[a-h][1-8])$/.test(signs[i + 1] ?? '')) becomes = take(/^[NBRQ]$/);
  if (!to && !taken && !promotes && !(takes && (piece || from))) return { moves: [], next: i };

  const moves = legal.filter((m) => {
    const type = pieceType(pos.board[moveFrom(m)]);
    const target = squareName(moveTo(m));
    if (piece ? type !== PIECE_CODE[piece] : type !== PAWN && from.length !== 2 && !(takes && !from)) return false;
    if (!squareName(moveFrom(m)).includes(from) || !target.startsWith(to)) return false;
    // "d5" alone is never a capture
    if (takes ? !(m & F_CAPTURE) : !piece && !from && !promotes && m & F_CAPTURE) return false;
    if (taken && (pieceType(pos.board[moveTo(m)]) || PAWN) !== PIECE_CODE[taken]) return false;
    return movePromo(m) === (becomes ? PIECE_CODE[becomes] : movePromo(m) && QUEEN);
  });
  return { moves, next: i };
}

/** A move that was misheard: "p4" is b4 or e4, "Mf3" is Nf3. */
function mishearedMove(pos: Position, heard: string, rank: string): { move: number; words: number } | null {
  for (const file of /^[1-8]$/.test(rank) ? (PHONETIC_FILE_FALLBACKS[stripDiacritics(heard)] ?? []) : []) {
    const move = pos.parseSan(`${file}${rank}`);
    if (move) return { move, words: 2 };
  }
  const move = tryPhoneticDirectMove(pos, heard);
  return move ? { move, words: 1 } : null;
}

export interface SpokenMovesResult {
  ucis: string[];
  sans: string[];
  finalFen: string;
}

export function germanBoardJump(text: string): number | undefined {
  const command = /^(?:bitte )?(?:gehe?|springe?|wechsle|zeige?)(?: mir)? (?:zu(?:m)? |auf )?(?:dem )?halbzug\s+(\d+)[.!]*$/iu.exec(text.trim());
  return command ? Number(command[1]) : undefined;
}

/** Only complete commands may switch the selected variation. */
export function germanVariationCommand(text: string): 'mainline' | 'nextVariation' | undefined {
  const command = text.trim().replace(/\s+/g, ' ');
  if (/^(?:bitte )?(?:(?:gehe?|springe?|wechsle) )?zurück (?:zur|in die) haupt[ -]?variante(?: bitte)?[.!]*$/iu.test(command)) return 'mainline';
  if (/^(?:bitte )?(?:(?:gehe?|springe?|wechsle) zur |zeige? (?:mir )?die )?nächste variante(?: bitte)?[.!]*$/iu.test(command)) return 'nextVariation';
  return undefined;
}

const studyCommands = {
  'hat der gegner die chance genutzt': 'opponent',
  'hat der gegner die gelegenheit genutzt': 'opponent',
  'zeige die variante': 'line',
  'zurück zur ausgangsstellung': 'start',
  'diese stellung üben': 'train',
  'zeige den plan für weiss': 'white',
  'zeige den zweiten gegenzug': 'second',
  'zeige den 2. gegenzug': 'second',
  'vergleiche beide fortsetzungen': 'compare',
} as const;
export type StudyCommand = typeof studyCommands[keyof typeof studyCommands];

export function germanStudyCommand(text: string): StudyCommand | undefined {
  const command = text.trim().toLowerCase().replace(/ß/g, 'ss').replace(/\s+/g, ' ')
    .replace(/^bitte /, '').replace(/[.!?]+$/, '').replace(/ bitte$/, '').replace(/^zeig /, 'zeige ');
  if (Object.hasOwn(studyCommands, command)) return studyCommands[command as keyof typeof studyCommands];
  return undefined;
}

/**
 * Strictly parse an ENTIRE spoken transcript as an ordered sequence of legal chess moves from `startFen`.
 * For a `typed` message the likely mishearings do not count: a German "Dd5" is a queen, not a misheard bishop.
 * When the only move can mean two ("knight d2"), both go into `unclear` and nothing is played.
 * Returns `null` if ANY non-move coaching prose exists or ANY move is illegal/ambiguous,
 * ensuring full sentences like "play e4 and explain the plan" always route to the LLM!
 */
export function parseSpokenMoves(transcript: string, startFen = START_FEN, typed = false, unclear?: string[]): SpokenMovesResult | null {
  // Never treat a question (Latin ? or Greek ; / ;) as a bare spoken move sequence
  if (/[?;;]/.test(transcript)) return null;
  const pre = preNormalizeVoiceText(transcript);
  if (!pre || pre.length > 260) return null;

  let pos: Position;
  try {
    pos = Position.fromFen(startFen || START_FEN);
  } catch {
    return null;
  }

  const tokens = pre
    .split(/\s+/)
    .map((token) => token.replace(/^\d+\.+/, '').replace(/^[.…"'“«(]+|[.…"'”»):!]+$/g, '').replace(/['’]/g, ''))
    .filter(Boolean);
  if (!tokens.length || tokens.length > 60) return null;

  const signs: string[] = [];
  /** The whole word at its first sign. */
  const words: string[] = [];
  for (const [k, token] of tokens.entries()) {
    const said = signsOfWord(token, tokens[k + 1] ?? '', typed);
    if (!said && typed) return null;
    for (const [n, sign] of (said ?? ['?']).entries()) {
      // "knight bd2": the "b" after a piece is only the file
      signs.push(sign === 'b?' && /^[NBRQKP]$/.test(signs.at(-1) ?? '') ? 'b' : sign);
      words.push(n ? '' : token);
    }
  }

  const ucis: string[] = [];
  const sans: string[] = [];
  /** An order, a number or a colour that still waits for its move. */
  let waiting = false;
  let i = 0;
  while (i < signs.length) {
    const sign = signs[i];
    if (sign === '+') {
      if (!ucis.length || waiting) return null;
      i++;
      continue;
    }
    if (/^(?:[!&-]|\d+|white|black)$/.test(sign)) {
      if ((sign === 'white' && pos.turn !== WHITE) || (sign === 'black' && pos.turn === WHITE)) return null;
      waiting = true;
      i++;
      continue;
    }
    const read = readMove(pos, signs, i);
    let { next } = read;
    let move = read.moves.length === 1 ? read.moves[0] : 0;
    if (!read.moves.length && !typed) {
      const heard = mishearedMove(pos, words[i], signs[i + 1] ?? '');
      if (heard) {
        move = heard.move;
        next = i + 1;
        for (let left = heard.words; next < signs.length && !(words[next] && --left === 0); ) next++;
      }
    }
    if (!move) {
      // Two to four moves fit, and nothing else was said: the user has to choose
      if (read.moves.length > 1 && read.moves.length <= 4 && !ucis.length && signs.slice(next).every((after) => after === '+')) unclear?.push(...read.moves.map((m) => pos.san(m)));
      return null;
    }
    ucis.push(pos.moveToUci(move));
    sans.push(pos.san(move));
    pos.makeMove(move);
    waiting = false;
    i = next;
  }

  if (waiting) return null;
  if (!ucis.length) return null;
  return { ucis, sans, finalFen: pos.fen() };
}

/**
 * Clean inline spoken chess phrases inside a longer voice prompt (e.g. "παίξε άλογο φ3 και βάλε πράσινο βελάκι στο ε5"
 * -> "παίξε Nf3 και βάλε πράσινο βελάκι στο e5") so both the LLM and the fast-path see crisp chess notation.
 */
export function normalizeSpokenChessInPrompt(transcript: string, startFen = START_FEN): string {
  const pure = parseSpokenMoves(transcript, startFen);
  if (pure) return pure.sans.join(' ');

  let out = preNormalizeVoiceText(transcript);
  // Replace inline "<greek/english piece> [takes] <sq>" (e.g. "άλογο φ3", "knight f3", "βασίλισσα ε2")
  const tokens = out.split(' ');
  const rebuilt: string[] = [];
  for (let i = 0; i < tokens.length; i++) {
    const raw = tokens[i];
    const cleanWord = stripDiacritics(raw.replace(/[.,!?;:]+$/g, ''));
    const piece = PIECE_WORDS[cleanWord];
    if (piece && i + 1 < tokens.length) {
      let j = i + 1;
      let cap = false;
      if (CAPTURE_WORDS.has(stripDiacritics(tokens[j]))) {
        const w = stripDiacritics(tokens[j]);
        if (w === 'x' || w === 'takes' || w === 'captures' || w === 'τρωει' || w === 'παιρνει' || w === 'επι') cap = true;
        j++;
      }
      if (j < tokens.length) {
        const sq = normalizeGreekSquareToken(tokens[j].replace(/[.,!?;:]+$/g, ''));
        const punct = /[.,!?;:]+$/.exec(tokens[j])?.[0] ?? '';
        if (/^[a-h][1-8]$/i.test(sq)) {
          rebuilt.push(`${piece}${cap ? 'x' : ''}${sq.toLowerCase()}${punct}`);
          i = j;
          continue;
        }
        if (j + 1 < tokens.length) {
          const f = FILE_WORDS[stripDiacritics(tokens[j])];
          const r = RANK_WORDS[stripDiacritics(tokens[j + 1].replace(/[.,!?;:]+$/g, ''))];
          const punct2 = /[.,!?;:]+$/.exec(tokens[j + 1])?.[0] ?? '';
          if (f && r) {
            rebuilt.push(`${piece}${cap ? 'x' : ''}${f}${r}${punct2}`);
            i = j + 1;
            continue;
          }
        }
      }
    }
    // Replace standalone Greek square tokens like `ε4` -> `e4` (preserving trailing punctuation)
    const stripped = raw.replace(/[.,!?;:]+$/g, '');
    const punct = raw.slice(stripped.length);
    const sqNorm = normalizeGreekSquareToken(stripped);
    if (sqNorm !== stripped) {
      rebuilt.push(sqNorm + punct);
      continue;
    }
    rebuilt.push(raw);
  }
  out = rebuilt.join(' ').trim();
  return out;
}

const VOICE_STOP_RE =
  /^(?:(?:i\s+want\s+to|want\s+to|please|can\s+you|could\s+you|θελω\s+να|μπορεις\s+να|παρακαλω)\s+)*(?:κλεισε|κλεισω|σταματα|σταματησω|σβησε|σβησω|παυση|τελος|τερματισε|τερματισω|βγες|βγω\s+απο|stop|close|end|exit|leave|quit|pause|mute|turn\s+off|shut\s+off|disable)\s+(?:απο\s+)?(?:το\s+|την\s+|τη\s+|του\s+|της\s+|the\s+|my\s+)?(?:record|recording|ρεκορντ|εγγραφη|εγγραφης|ηχογραφηση|ηχογραφησης|μικροφωνο|μικροφωνου|mic|microphone|φωνη|φωνης|φωνητικη\s+λειτουργια|voice(?:\s+mode|\s+input|\s+ended|\s+listening)?|listening|να\s+ακους)(?:\s+(?:mode|ended|off|please|παρακαλω|τωρα|now))*$/i;

/**
 * Returns true when the user spoke an explicit command to stop continuous live voice listening
 * (e.g. "κλείσε το record", "κλείσε το μικρόφωνο", "θέλω να κλείσω τη φωνή", "stop listening", "I want to leave voice mode").
 */
export function isVoiceStopCommand(transcript: string): boolean {
  const clean = stripDiacritics(transcript)
    .replace(/[.,!?;:«»"'()]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!clean || clean.length > 72) return false;
  return VOICE_STOP_RE.test(clean) ||
    /^(?:bitte )?(?:(?:schalte?|schalter) (?:das |des )?mikrofon aus|mikrofon ausschalten)(?: bitte)?$/.test(clean);
}
