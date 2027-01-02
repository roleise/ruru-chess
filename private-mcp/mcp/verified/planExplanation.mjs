import { chess } from './schach.mjs';
import { boardEvidence } from './motive.mjs';
import { goal } from './zugbeurteilung.mjs';
import { wording } from './comparisonText.mjs';

const { WHITE, KING, pieceColor, pieceType, moveTo } = chess;
const squares = Array.from({ length: 64 }, (_, i) => chess.to88(i));

export function explainPlan(start, lines, scores, preferred, language) {
  const pos = start.position();
  const de = language === 'de';
  const w = wording(language === 'el' ? 'el' : 'en');
  const say = (german, english, greek) => de ? german : w.say(english, greek);
  const better = lines[preferred], other = lines[1 - preferred];
  const move = better.steps[0];
  const evidence = boardEvidence(pos, move.move);
  const { after, check, hit } = evidence;
  const to = moveTo(move.move);
  const targets = squares.filter(sq => after.board[sq] && pieceColor(after.board[sq]) === after.turn &&
    pieceType(after.board[sq]) !== KING && after.pieceAttacks(to, sq));
  targets.sort((a,b) => pieceType(after.board[b]) - pieceType(after.board[a]));
  const fields = [to];
  if (check) fields.push(check.king);
  else if (targets.length) fields.push(targets[0]);
  const effect = de ? goal(pos, { ...move, color: pos.turn, from: chess.moveFrom(move.move), to,
    type: pieceType(pos.board[chess.moveFrom(move.move)]), mate: after.status() === 'checkmate' })?.text :
    check ? w.checkText(evidence) : hit ? w.capture(evidence) :
    targets.length ? w.attack(after, to, targets[0]) : w.movement(evidence);
  const moveName = move.label;
  const alternative = other.steps[0].label;
  const side = pos.turn === WHITE ? 'Weiß' : 'Schwarz';
  const title = say(moveName + ' ist für ' + side + ' günstiger.', moveName + ' is better for ' + w.side(pos.turn) + '.',
    'Η κίνηση ' + moveName + ' είναι καλύτερη για ' + w.side(pos.turn).toLowerCase() + '.');
  const variation = line => line.steps.map(step => step.label).join(' ');
  const consequence = other.steps[1] && boardEvidence(boardEvidence(pos, other.steps[0].move).after, other.steps[1].move);
  const otherScore = scores[1 - preferred];
  const allowsMate = otherScore.type === 'mate' && Math.sign(otherScore.value) === (pos.turn === WHITE ? -1 : 1);
  let contrast;
  if (allowsMate) {
    contrast = say('Nach ' + alternative + ' hat die Gegenseite ein erzwungenes Matt.',
      'After ' + alternative + ' the opponent can force mate.', 'Μετά την κίνηση ' + alternative + ' ο αντίπαλος έχει αναγκαστικό ματ.');
  } else if (consequence?.hit) {
    const capture = consequence.hit;
    contrast = say('Nach ' + alternative + ' folgt ' + other.steps[1].label + '. ' + capture.attacker + ' schlägt ' + capture.object + '.',
      'After ' + alternative + ', Stockfish expects ' + other.steps[1].label + '. ' + w.capture(consequence),
      'Μετά την κίνηση ' + alternative + ' το Stockfish προβλέπει ' + other.steps[1].label + '. ' + w.capture(consequence));
  } else if (consequence?.check) {
    contrast = other.steps[1].label + ' · ' + (de ? consequence.check.text : w.checkText(consequence));
  }
  const linesText = [better, other].map(line => variation(line) + ' · ' + line.evaluation);
  const perspective = say('Bewertung aus weißer Sicht', 'Evaluation from White’s perspective', 'Αξιολόγηση από την πλευρά των λευκών');
  const detail = [title, effect, contrast].filter(Boolean).join(' ');
  const proof = [perspective, ...linesText].join('\n');
  return { text: detail + '\n\n' + proof, preferred, fields };
}
