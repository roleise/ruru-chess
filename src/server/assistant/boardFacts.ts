import {
  BLACK_BIT, BISHOP, F_CAPTURE, F_EP, KNIGHT, PAWN, Position, QUEEN, ROOK,
  moveFrom, moveTo, parseSquare, pieceColor, pieceType, squareName, to88,
} from '../../core/chess.ts';
import { materialCounts } from '../../core/material.ts';
import { materialOf, povScore } from '../../core/pressure.ts';
import { parseGames } from '../../core/pgn.ts';
import type { ChatBoardContext } from '../../core/assistant/types.ts';
import type { AgentTurnInput } from './agent.ts';
import { localized } from './verifiedGame.ts';

const types = [QUEEN, ROOK, BISHOP, KNIGHT, PAWN];
const names = {
  de: ['', 'Bauer', 'Springer', 'Läufer', 'Turm', 'Dame', 'König'],
  en: ['', 'pawn', 'knight', 'bishop', 'rook', 'queen', 'king'],
  el: ['', 'πιόνι', 'ίππος', 'αξιωματικός', 'πύργος', 'βασίλισσα', 'βασιλιάς'],
};
const plurals = {
  de: ['', 'Bauern', 'Springer', 'Läufer', 'Türme', 'Damen', 'Könige'],
  en: ['', 'pawns', 'knights', 'bishops', 'rooks', 'queens', 'kings'],
  el: ['', 'πιόνια', 'ίπποι', 'αξιωματικοί', 'πύργοι', 'βασίλισσες', 'βασιλιάδες'],
};
type Language = keyof typeof names;
const dePieces = { N: 'S', B: 'L', R: 'T', Q: 'D' };
const notation = (san: string, lang: Language) =>
  lang === 'de' ? san.replace(/[NBRQ]/g, c => dePieces[c as keyof typeof dePieces]) : san;

/** A FEN alone cannot tell us what was taken. Match the actual game node first. */
export function lastCapture(board: ChatBoardContext) {
  if (!board.pgn) return;
  const parsed = parseGames(board.pgn);
  if (parsed.length !== 1 || parsed[0].error) return;
  const matches = parsed[0].game.allNodes().filter(n => n.fen === board.fen &&
    (board.ply === undefined || n.ply === board.ply) && (!board.lastMoveSan || n.san === board.lastMoveSan));
  const node = matches[0];
  if (matches.length !== 1 || !node.parent || !(node.move & F_CAPTURE)) return;
  const previous = node.parent.position();
  const to = moveTo(node.move);
  const captured = node.move & F_EP ? PAWN : pieceType(previous.pieceAt(to));
  const current = node.position();
  const replies = current.legalMoves().filter(m => (m & F_CAPTURE) && moveTo(m) === to);
  return {
    san: node.san, from: squareName(moveFrom(node.move)), to: squareName(to),
    captured: names.en[captured], mover: names.en[pieceType(previous.pieceAt(moveFrom(node.move)))],
    recaptures: replies.map(m => current.san(m)),
    previousFen: previous.fen(),
  };
}

export function materialFacts(pos: Position) {
  const counts = new Int32Array(16);
  materialCounts(pos, counts);
  const side = (mask: number) => types.map(type => counts[type | mask]);
  return { white: side(0), black: side(BLACK_BIT) };
}

function materialText(pos: Position, lang: Language) {
  const say = (de: string, en: string, el: string) => localized(lang, de, en, el);
  const { white, black } = materialFacts(pos);
  const list = (counts: number[]) => counts.flatMap((n, i) => n ? [n + ' ' + (n === 1 ? names : plurals)[lang][types[i]]] : []).join(', ') || '0';
  const difference = white.map((n, i) => n - black[i]);
  const value = materialOf(pos.fen());
  const side = value.white > value.black ? say('Weiß', 'White', 'Τα λευκά') : say('Schwarz', 'Black', 'Τα μαύρα');
  const extra = difference.map(Math.abs);
  const sameSide = difference.every(n => n >= 0) || difference.every(n => n <= 0);
  const detail = sameSide ? list(extra) : Math.abs(value.white - value.black) + say(' Materialpunkte', ' material points', ' μονάδες υλικού');
  const balance = value.white === value.black ? say('der Materialwert ist gleich', 'material value is equal', 'η αξία του υλικού είναι ίση') :
    say(`${side} hat ${detail} mehr`, `${side} has ${detail} more`, `${side} έχουν επιπλέον ${detail}`);
  const turn = pos.turn === 0 ? say('Weiß ist am Zug', 'White to move', 'Παίζουν τα λευκά') : say('Schwarz ist am Zug', 'Black to move', 'Παίζουν τα μαύρα');
  const lead = pos.turn === 0 && value.white > value.black || pos.turn === 1 && value.black > value.white
    ? say(`${turn} und hat ${detail} mehr.`, `${turn} with ${detail} more.`, `${turn} με επιπλέον ${detail}.`)
    : say(`${turn} und ${balance}.`, `${turn} and ${balance}.`, `${turn} και ${balance}.`);
  return lead + ' ' +
    say(`Weiß hat ${list(white)}, Schwarz ${list(black)}.`, `White has ${list(white)}, Black has ${list(black)}.`,
      `Τα λευκά έχουν ${list(white)}, τα μαύρα ${list(black)}.`);
}

function pawnTargets(pos: Position, source: number, lang: Language) {
  const attacker = pos.pieceAt(source);
  if (!attacker) return;
  const squares = Array.from({ length: 64 }, (_, i) => to88(i)).filter(sq => pos.pieceAt(sq));
  const targets = squares.filter(sq => pieceType(pos.pieceAt(sq)) === PAWN &&
    pieceColor(pos.pieceAt(sq)) !== pieceColor(attacker) && pos.pieceAttacks(source, sq));
  const name = (sq: number) => names[lang][pieceType(pos.pieceAt(sq))] + ' ' + squareName(sq);
  if (!targets.length) return localized(lang, `${name(source)} greift keinen gegnerischen Bauern an.`,
    `${name(source)} attacks no enemy pawn.`, `${name(source)} δεν επιτίθεται σε αντίπαλο πιόνι.`);
  return targets.map(sq => {
    const defenders = squares.filter(s => pieceColor(pos.pieceAt(s)) === pieceColor(pos.pieceAt(sq)) && pos.pieceAttacks(s, sq)).map(name);
    const field = squareName(sq);
    return localized(lang,
      `${name(source)} greift den Bauern auf ${field} an, ${defenders.length ? 'gedeckt durch ' + defenders.join(', ') : 'der ungedeckt ist'}.`,
      `${name(source)} attacks the pawn on ${field}, ${defenders.length ? 'defended by ' + defenders.join(', ') : 'which is undefended'}.`,
      `${name(source)} επιτίθεται στο πιόνι στο ${field}, ${defenders.length ? 'που καλύπτεται από ' + defenders.join(', ') : 'που είναι ακάλυπτο'}.`);
  }).join(' ');
}

function captureText(pos: Position, capture: NonNullable<ReturnType<typeof lastCapture>>, lang: Language) {
  const say = (de: string, en: string, el: string) => localized(lang, de, en, el);
  const captured = names[lang][names.en.indexOf(capture.captured)];
  const mover = names[lang][names.en.indexOf(capture.mover)];
  const side = pos.turn === 1 ? say('Weiß', 'White', 'Τα λευκά') : say('Schwarz', 'Black', 'Τα μαύρα');
  const other = pos.turn === 0 ? say('Weiß', 'White', 'Τα λευκά') : say('Schwarz', 'Black', 'Τα μαύρα');
  const article = capture.captured === 'queen' ? 'die' : 'den';
  const first = say(`${side} schlägt mit ${notation(capture.san, lang)} ${article} ${captured === 'Bauer' ? 'Bauern' : captured} auf ${capture.to}.`,
    `${side} captures the ${captured} on ${capture.to} with ${capture.san}.`,
    `${side} παίρνουν τη φιγούρα στο ${capture.to} (${captured}) με ${capture.san}.`);
  if (!capture.recaptures.length) return first + ' ' + say('Ein direkter Rückschlag ist nicht möglich.', 'There is no immediate recapture.', 'Δεν υπάρχει άμεση ανακατάληψη.');
  const replies = capture.recaptures.map(san => notation(san, lang)).join(say(' oder ', ' or ', ' ή '));
  const second = say(`${other} kann mit ${replies} zurückschlagen.`, `${other} can recapture with ${replies}.`, `${other} μπορούν να ξαναπάρουν με ${replies}.`);
  const after = pos.clone();
  after.makeMove(after.parseSan(capture.recaptures[0]));
  const before = materialOf(capture.previousFen), result = materialOf(after.fen());
  const gain = (result.white - result.black - before.white + before.black) * (pos.turn === 1 ? 1 : -1);
  const third = say(`${side} tauscht ${mover} gegen ${captured} und ${gain > 0 ? 'gewinnt ' + gain : gain < 0 ? 'verliert ' + -gain : 'gewinnt keine'} Materialpunkte.`,
    `The exchange (${captured} for ${mover}) changes ${side}'s material balance by ${gain} points.`,
    `Η ανταλλαγή (${captured} για ${mover}) αλλάζει το ισοζύγιο υλικού κατά ${gain} μονάδες.`);
  return [first, second, third].join(' ');
}

/** Only answer questions about the current position. Never play the requested variation. */
export function boardFactRequest(input: AgentTurnInput) {
  const board = input.board;
  if (!board || input.boardChoice || input.analysisId || input.comparison) return;
  const msg = input.message;
  if (/\b(?:spiel(?:e|en)?|ziehe?|speicher\w*|öffne|lösche|play|save|open|delete|navigate)\b|(?:παίξε|αποθήκευσε|άνοιξε)/iu.test(msg)) return;
  const german = /\b(?:geschlagen|schlägt|Gegenzug|Materialbilanz|Bauern|Zug|Tausch|sinnvoll|passiert|Weiß|Schwarz|deutsch\w*|zähle|wer|welche)\b/iu.test(msg);
  const lang: Language = /[Α-Ωα-ω]/u.test(msg) ? 'el' : german || (input.uiLanguage === 'Deutsch' && /^material[?!. ]*$/i.test(msg)) ? 'de' : 'en';
  const material = /\b(?:material(?:bilanz|verteilung|stand|vorteil| count| balance)|figurenverteilung|(?:zähle|zähl|wie viel|count|how much) (?:das |the )?material|who has more material)\b|υλικό/iu.test(msg) || /^material[?!. ]*$/i.test(msg);
  const attack = /(?:angreift|greift|attacks?|επιτίθεται)/iu.test(msg) && /(?:bauern?|pawns?|πιόνι)/iu.test(msg);
  const last = /(?:(?:was|welche figur) wurde (?:mit .{1,20} )?geschlagen|was habe ich geschlagen|was hat .{1,20} geschlagen|what was captured|what did .{1,20} capture|ποιο κομμάτι πάρθηκε|zurückschlag|recapture)/iu.test(msg);
  const exchange = /(?:was passiert nach|ist .{0,30}tausch sinnvoll|what happens after|is .{0,25}exchange worthwhile|τι συμβαίνει μετά)/iu.test(msg);
  if (!material && !attack && !last && !exchange) return;
  const pos = Position.fromFen(board.fen);
  const move = msg.match(/(?:^|\s)(?:(\d+)\s*(\.{1,3}|…)\s*)?([KDTLSQRBN]?[a-h]?[1-8]?x[a-h][1-8](?:=[QRBNDTLS])?[+#]?)(?=\s|[.,?!]|$)/u);
  const san = move?.[3].replace(/[SDTL]/g, c => ({ S: 'N', D: 'Q', T: 'R', L: 'B' }[c]!));
  if (exchange && san) {
    if (move?.[1] && (Number(move[1]) !== pos.fullmove || (move[2] !== '.') !== (pos.turn === 1))) return;
    const played = pos.parseSan(san);
    if (played && (played & F_CAPTURE)) return { kind: 'exchange' as const, pos, played, lang };
  }
  if (last) {
    const capture = lastCapture(board);
    if (move?.[1] && (Number(move[1]) !== pos.fullmove - (pos.turn === 0 ? 1 : 0) || (move[2] !== '.') !== (pos.turn === 0))) return;
    if (capture && (!san || capture.san.replace(/[+#]$/, '') === san.replace(/[+#]$/, '')))
      return { kind: 'facts' as const, text: captureText(pos, capture, lang) };
  }
  if (material || attack) {
    const source = msg.match(/(?:springer|läufer|turm|dame|knight|bishop|rook|queen|ίππος|αξιωματικός|πύργος|βασίλισσα)\s+(?:(?:auf|on|στο)\s+)?([a-h][1-8])/iu)?.[1];
    if (attack && !source) return;
    const targets = source && attack ? pawnTargets(pos, parseSquare(source), lang) : '';
    if (attack && !targets) return;
    const text = material ? materialText(pos, lang) : '';
    return { kind: 'facts' as const, text: [text, targets].filter(Boolean).join(' ') };
  }
}

export function exchangeText(pos: Position, played: number, lang: Language, lines: Array<{ move: string; pv: string; evalWhiteCp: number | null; mateWhite: number | null }>) {
  const line = lines.find(l => pos.parseSan(l.move) === played);
  if (!line || (line.evalWhiteCp == null && line.mateWhite == null)) return;
  const after = pos.clone();
  after.makeMove(played);
  const reply = after.parseSan(line.pv.split(/\s+/)[1] ?? '');
  if (!reply || !(reply & F_CAPTURE) || moveTo(reply) !== moveTo(played)) return;
  const first = notation(pos.san(played), lang), second = notation(after.san(reply), lang);
  const target = names[lang][played & F_EP ? PAWN : pieceType(pos.pieceAt(moveTo(played)))];
  const say = (de: string, en: string, el: string) => localized(lang, de, en, el);
  const side = pos.turn === 0 ? say('Weiß', 'White', 'Τα λευκά') : say('Schwarz', 'Black', 'Τα μαύρα');
  const other = pos.turn === 1 ? say('Weiß', 'White', 'Τα λευκά') : say('Schwarz', 'Black', 'Τα μαύρα');
  const score = povScore({ cp: line.evalWhiteCp, mate: line.mateWhite }, pos.turn === 0);
  const evaluation = line.mateWhite !== null ? say(`Matt für ${line.mateWhite > 0 ? 'Weiß' : 'Schwarz'} in ${Math.abs(line.mateWhite)}`, `mate for ${line.mateWhite > 0 ? 'White' : 'Black'} in ${Math.abs(line.mateWhite)}`, `ματ σε ${Math.abs(line.mateWhite)}`) :
    (line.evalWhiteCp! / 100).toLocaleString(lang, { signDisplay: 'always', minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const text = say(`${side} schlägt mit ${first} ${target === 'Dame' ? 'die' : 'den'} ${target === 'Bauer' ? 'Bauern' : target}, ${other} nimmt mit ${second} zurück.`,
    `${side} takes the ${target} with ${first}, and ${other} recaptures with ${second}.`,
    `${side} παίρνουν με ${first} (${target}) και ${other} ξαναπαίρνουν με ${second}.`);
  const judgment = score > 150 ? say(`Der Tausch ist sinnvoll, weil ${side} klar im Vorteil bleibt.`, `The trade makes sense because ${side} retains a clear advantage.`, `Η ανταλλαγή συμφέρει, καθώς ${side} διατηρούν σαφές προβάδισμα.`) :
    score < -150 ? say(`Nach dem Tausch steht ${other} klar besser.`, `After the trade, ${other} is clearly better.`, `Μετά την ανταλλαγή υπερέχουν ${other}.`) : '';
  return [text, judgment, say(`Stockfish bewertet die Variante mit ${evaluation} aus weißer Sicht.`, `Stockfish evaluates the line at ${evaluation} from White's perspective.`, `Η αξιολόγηση του Stockfish από τη σκοπιά των λευκών είναι ${evaluation}.`)].filter(Boolean).join(' ');
}
