import { limits } from './bewertungsregeln.mjs';
import { chess } from './schach.mjs';
import { winChance } from './momente.mjs';
import { answerForLines, quality } from './antworten.mjs';
import { closeScores, german } from './stockfish.mjs';
import { replay, boardEvidence, pawns, passed, materialBalance } from './motive.mjs';

// Board-only rules for the integrated assistant. The desktop supplies its own
// game selection and does not need the standalone chat or its model cache.
const { WHITE, PAWN, KNIGHT, BISHOP, ROOK, QUEEN, KING, F_CASTLE,
  pieceType, pieceColor, squareName, movePromo } = chess;
const names = ['', 'Bauer', 'Springer', 'Läufer', 'Turm', 'Dame', 'König'];
const side = color => color === WHITE ? 'Weiß' : 'Schwarz';
const squareList = Array.from({ length: 64 }, (_, i) => chess.to88(i));
const center = ['d4', 'e4', 'd5', 'e5'].map(s => chess.parseSquare(s));
const file = sq => sq & 7;
const rank = sq => sq >> 4;
const label = (pos, move) => pos.fullmove + (pos.turn === WHITE ? '.' : '…') + german(pos.san(move));

export function goal(before, move) {
  const { after: pos, check, hit, cover } = boardEvidence(before, move.move);
  if (pos.fen() !== move.fen) throw Error('Die Stellung des Plans stimmt nicht mit dem Zug überein.');
  const { color, from, to, type } = move;
  const field = squareName(to);
  const name = names[type];
  const actor = (type === QUEEN ? 'Die ' : 'Der ') + name;
  const own = pawns(pos, color);
  const enemy = pawns(pos, color ^ 1);
  const step = color === WHITE ? 16 : -16;
  const targets = squareList.filter(sq => pos.board[sq] && pieceColor(pos.board[sq]) !== color &&
    pieceType(pos.board[sq]) !== KING && pos.pieceAttacks(to, sq));
  const actions = [];
  if (before.inCheck() && !check) {
    const response = type === KING ? 'Den König nach ' + field + ' aus dem Schach ziehen.' :
      hit ? 'Das Schach durch einen Schlag auf ' + squareName(hit.target) + ' abwehren.' :
      'Das Schach durch Dazwischenziehen auf ' + field + ' abwehren.';
    actions.push(response);
  }
  if (hit) actions.push(hit.attacker + ' schlägt ' + hit.object + (hit.enPassant ? ' en passant.' : '.'));
  if (movePromo(move.move)) {
    const promoted = movePromo(move.move);
    actions.push('Den Bauern auf ' + field + ' ' + (promoted === QUEEN ? 'zur ' : 'zum ') +
      names[promoted] + ' umwandeln.');
  }
  if (check) actions.push(check.text);
  if (hit && !move.mate) actions.push(hit.detail);
  if (actions.length) return { text: actions.join(' '), tactical: true };
  if (move.move & F_CASTLE) return { text: 'Den König durch die Rochade nach ' + field +
    ' bringen und den Turm auf die ' + ((to & 7) === 6 ? 'f' : 'd') + '-Linie stellen.' };
  const block = enemy.find(sq => sq - step === to && passed(pos, sq, color ^ 1));
  if (block !== undefined) return { text: 'Den Freibauern auf ' + squareName(block) +
    ' auf ' + field + ' blockieren.' };
  if (type === PAWN && passed(pos, to, color))
    return { text: 'Den Freibauern bis ' + field + ' vorziehen. Sein Umwandlungsfeld ist ' +
      squareName(file(to) + (color === WHITE ? 112 : 0)) + '.' };
  const defended = squareList.find(sq => pos.board[sq] && pieceColor(pos.board[sq]) === color &&
    pieceType(pos.board[sq]) !== KING && pos.pieceAttacks(to, sq) &&
    before.isAttacked(sq, color ^ 1) && cover(sq).gained);
  if (defended !== undefined) return { text: cover(defended).text + ' Die Deckung kommt von ' + field + '.' };
  const target = targets.sort((a,b) => pieceType(pos.board[b]) - pieceType(pos.board[a]))[0];
  if (target !== undefined) {
    const targetName = names[pieceType(pos.board[target])];
    return { text: actor + ' auf ' + field + ' greift ' + (targetName === 'Dame' ? 'die Dame' :
      'den ' + (targetName === 'Bauer' ? 'Bauern' : targetName)) + ' auf ' + squareName(target) + ' an.' };
  }
  if (type === ROOK && !own.some(sq => file(sq) === file(to))) {
    const open = !enemy.some(sq => file(sq) === file(to));
    return { text: 'Den Turm auf die ' + (open ? 'offene' : 'halboffene') + ' ' + field[0] +
      '-Linie stellen.' };
  }
  if (before.isAttacked(from, color ^ 1) && !pos.isAttacked(to, color ^ 1))
    return { text: actor + ' entzieht sich auf ' + field + ' dem Angriff.' };
  const controlled = center.filter(sq => pos.pieceAttacks(to, sq));
  if (controlled.length) {
    const develop = [KNIGHT,BISHOP].includes(type) && rank(from) === (color === WHITE ? 0 : 7);
    return { text: (develop ? 'Die Figur entwickeln. ' : '') + actor + ' auf ' + field +
      ' kontrolliert ' + controlled.map(squareName).join(' und ') + '.' };
  }
  if (type === KING && !pos.board.some(p => pieceType(p) === QUEEN)) {
    const distance = sq => Math.max(Math.abs(file(sq) - file(to)), Math.abs(rank(sq) - rank(to)));
    const pawn = enemy.find(sq => distance(sq) === 1 && passed(pos, sq, color ^ 1));
    if (pawn !== undefined) return { text: 'Den König an den Freibauern auf ' + squareName(pawn) + ' heranführen.' };
  }
  return null;
}

export function evaluation(score) {
  if (score.type === 'mate') {
    const winner = score.value > 0 ? 'Weiß' : 'Schwarz';
    return winner + ' kann nach der berechneten Variante mattsetzen.';
  }
  const cp = Math.abs(score.value);
  if (cp < limits.slight) return 'Die Stellung ist ungefähr ausgeglichen.';
  const favored = score.value > 0 ? 'Weiß' : 'Schwarz';
  return favored + (cp < limits.clear ? ' steht etwas besser.' : cp < limits.large ? ' steht klar besser.' :
    ' hat einen großen Vorteil.');
}

export function factor(pos, score, first, second) {
  const material = materialBalance(pos, WHITE);
  if (score.type === 'mate' || first?.mate || second?.mate || pos.inCheck()) {
    return pos.inCheck() ? side(pos.turn) + ' steht im Schach.' :
      'Die entscheidende Frage ist der Angriff auf den König.';
  }
  if (first.victim) {
    const { target, defenders, returns, enPassant } = boardEvidence(pos, first.move).hit;
    const targetName = (first.victim === QUEEN ? 'Die ' : 'Der ') + names[first.victim];
    if (enPassant) return targetName + ' auf ' + squareName(target) + ' kann en passant geschlagen werden.';
    const covered = defenders.length > 0;
    if (covered && !returns.length) return targetName + ' auf ' + squareName(target) +
      ' ist gedeckt. Nach dem Schlag gibt es keinen legalen Rückschlag.';
    return targetName + ' auf ' + squareName(target) + ' ist angegriffen' +
      (covered ? '.' : ' und ungedeckt.');
  }
  if (material !== 0) {
    const count = Math.abs(material);
    return (material > 0 ? 'Weiß' : 'Schwarz') + ' hat materiell ' + count +
      (count === 1 ? ' Bauerneinheit' : ' Bauerneinheiten') + ' mehr.';
  }
  for (const color of [pos.turn, pos.turn ^ 1]) {
    const pawn = pawns(pos, color).find(sq => passed(pos, sq, color));
    if (pawn !== undefined) return side(color) + ' hat einen Freibauern auf ' + squareName(pawn) + '.';
  }
  if (first?.victim || second?.victim || first?.check || second?.check)
    return 'Die unmittelbaren Schlagzüge und Schachgebote sind entscheidend.';
  const central = center.filter(sq => pos.board[sq] && pieceType(pos.board[sq]) === PAWN);
  const loose = central.find(sq => {
    const color = pieceColor(pos.board[sq]);
    return pos.isAttacked(sq, color ^ 1) && !pos.isAttacked(sq, color);
  });
  if (loose !== undefined) return 'Der Bauer auf ' + squareName(loose) + ' ist angegriffen und ungedeckt.';
  if (central.length === 1) return 'Der Bauer auf ' + squareName(central[0]) + ' besetzt das Zentrum.';
  if (central.length) return 'Im Zentrum stehen Bauern auf ' + central.map(squareName).join(', ') + '.';
  return 'Beide Seiten haben gleich viel Material.';
}

export function terminal(pos) {
  const status = pos.status();
  const result = {
    checkmate: 'Matt. ' + side(pos.turn ^ 1) + ' gewinnt.',
    stalemate: 'Patt. Die Partie ist remis.',
    insufficient: 'Remis durch unzureichendes Material.'
  }[status];
  if (result) return result;
  return undefined;
}

export function verdict(scores, turn, labels) {
  const side = turn === chess.WHITE ? 'Weiß' : 'Schwarz';
  const sign = turn === chess.WHITE ? 1 : -1;
  const [a, b] = scores;
  const prefix = 'Für ' + side + ' ';
  if (a.type === 'cp' && b.type === 'cp') {
    const difference = (a.value - b.value) * sign;
    if (closeScores(a, b))
      return { text: prefix + 'liegen beide Züge bei dieser Rechenzeit nahe beieinander.', first: 0, equal: true };
    const first = difference > 0 ? 0 : 1;
    return { text: prefix + 'ist ' + labels[first] + ' um rund ' +
      (Math.abs(difference) / 100).toFixed(2).replace('.', ',') + ' Bauerneinheiten günstiger.', first };
  }
  const outcome = score => score.type === 'mate' ? Math.sign(score.value) * sign : 0;
  const outcomes = scores.map(outcome);
  if (outcomes[0] === outcomes[1]) {
    const first = (Math.abs(a.value) - Math.abs(b.value)) * outcomes[0] <= 0 ? 0 : 1;
    const goal = outcomes[0] > 0 ? 'setzt ' + side + ' matt' : 'wird ' + side + ' mattgesetzt';
    return { equal: Math.abs(a.value) === Math.abs(b.value), text: 'In beiden Varianten ' + goal + '. ' +
      (Math.abs(a.value) === Math.abs(b.value) ? 'Die Mattdistanz ist gleich.' :
        'Nach ' + labels[first] + ' kommt das Matt ' + (outcomes[0] > 0 ? 'früher.' : 'später.')), first };
  }
  const first = outcomes[0] > outcomes[1] ? 0 : 1;
  const reason = outcomes[first] === 1 ? ' führt zum Matt für ' + side : ' vermeidet das Matt gegen ' + side;
  return { text: labels[first] + reason + '. ' + labels[1 - first] +
    (outcomes[1 - first] === -1 ? ' lässt ein Matt zu.' : ' hat in der Suche keine Mattbewertung.'), first };
}
export function gradeJudgement(played, best, turn) {
  const perspective = turn === chess.WHITE ? 1 : -1;
  const chance = s => winChance(s.type === 'mate' ? { winner: Math.sign(s.value) } : { cp: s.value }, perspective);
  const outcome = s => s.type === 'mate' ? Math.sign(s.value) * perspective : 0;
  const drop = Math.max(0, chance(best) - chance(played));
  const missed = outcome(best) === 1 && outcome(played) !== 1;
  const allowed = outcome(played) === -1 && outcome(best) !== -1;
  const grade = missed || allowed || drop >= limits.blunder ? 'Patzer' :
    drop >= limits.error ? 'Fehler' : drop >= limits.mistake ? 'Ungenauigkeit' : drop <= limits.best ? 'Bester Zug' : 'Guter Zug';
  return { grade, drop, missed, allowed };
}

export function judgementAnswer(start, scores) {
  const [best, played = best] = scores;
  const pos = start.position();
  const side = pos.turn === chess.WHITE ? 'Weiß' : 'Schwarz';
  const { grade, drop, missed, allowed } = gradeJudgement(played, best, pos.turn);
  const forced = pos.legalMoves().length === 1;
  const [first, reply] = replay(start, played.pv);
  const after = chess.Position.fromFen(first.fen);
  const compared = played !== best;
  const ordered = compared ? [played, best] : [played];
  const comparison = compared ? verdict(ordered, pos.turn, ordered.map(s => replay(start, s.pv)[0].label)) : undefined;
  const answer = answerForLines(start, ordered, comparison);
  const [candidate, alternative] = answer.candidates;
  let heading;
  if (forced) heading = candidate.label + ' ist erzwungen. ' + side + ' hat keinen anderen legalen Zug.';
  else if (first.mate) heading = candidate.label + ' setzt matt.';
  else if (played === best) heading = candidate.label + ' ist der beste gefundene Zug für ' + side + '.';
  else if (grade === 'Bester Zug') heading = candidate.label + ' ist praktisch gleichwertig mit dem besten gefundenen Zug.';
  else if (grade === 'Guter Zug') heading = candidate.label + ' ist ein guter Zug für ' + side + '.';
  else heading = candidate.label + ' ist ' + (grade === 'Ungenauigkeit' ? 'eine ' : 'ein ') + grade + '.';

  const reasonForMove = goal(pos, first);
  const hit = reply?.victim && boardEvidence(after, reply.move).hit;
  const directCapture = hit && hit.target === first.to && !reply.mate && !first.victim && !first.check;
  let reason;
  if (allowed && missed) reason = 'Der Zug verspielt eine Mattchance und lässt selbst Matt zu.';
  else if (allowed) reason = 'Der Zug lässt ein erzwungenes Matt zu.';
  else if (missed) reason = 'Der Zug verpasst eine Mattchance.';
  else if (directCapture) {
    reason = hit.attacker + ' kann ' + hit.object + (hit.enPassant ? ' en passant' : '') + ' schlagen.';
  } else reason = reasonForMove?.text ?? 'Stockfish bewertet die Fortsetzung für ' + side + ' ' +
    (drop >= limits.mistake ? 'ungünstiger als die Alternative.' : 'ähnlich wie die beste gefundene Fortsetzung.');

  const response = reply ? 'Stockfish rechnet mit ' + candidate.steps[1].label + '. ' +
    (goal(after, reply)?.text ?? '') : first.mate ? 'Der Gegner hat keine legale Antwort.' :
      terminal(after) ?? 'Stockfish hat keine weitere Antwort angegeben.';
  const words = [heading, reason, response];
  const facts = [
    { id: 'verdict', text: heading, weight: 3 },
    { id: 'reason', text: reason, weight: 2 },
    { id: 'response', text: response, weight: 3 }
  ];
  const verifiedGrade = gradeJudgement(played, best, pos.turn);
  const reasonChecked = allowed || missed ? verifiedGrade.allowed || verifiedGrade.missed :
    directCapture ? after.legalMoves().some(m => m === reply.move && m & chess.F_CAPTURE) :
    reasonForMove ? reasonForMove.text === reason : Number.isFinite(drop);
  const checked = [pos.legalMoves().includes(first.move) && verifiedGrade.grade === grade, reasonChecked,
    reply ? after.legalMoves().includes(reply.move) : Boolean(terminal(after))];
  if (alternative && grade !== 'Bester Zug') {
    const better = replay(start, best.pv)[0];
    const alternativeText = (grade === 'Guter Zug' ? 'Eine weitere Möglichkeit ist ' : 'Besser ist ') +
      alternative.label + '. ' + (goal(pos, better)?.text ?? '');
    words.push(alternativeText);
    facts.push({ id: 'alternative', text: alternativeText, weight: 2 });
    checked.push(pos.legalMoves().includes(better.move));
  }
  if (checked.some(value => !value)) throw Error('Die Beurteilung konnte am Brett nicht bestätigt werden.');
  const simple = words.join(' ');
  const difference = drop.toFixed(2).replace('.', ',');
  const club = [simple, 'Stockfish · ' + candidate.evaluation + ' aus weißer Sicht.',
    ...(compared ? ['Geschätzter Verlust an Gewinnchance für ' + side + ': ' + difference + ' Prozentpunkte.'] : [])].join(' ');
  function profile(text, level) {
    return { text, quality: quality(facts, facts, checked, text, level) };
  }
  return { ...answer, judgement: candidate.label, side, simple: profile(simple, 'simple'), club: profile(club, 'club') };
}
