import { chess } from './schach.mjs';
import { replay, boardEvidence, materialBalance } from './motive.mjs';
import { wording } from './comparisonText.mjs';
import { displayLine, displayScore } from './displayAnalysis.mjs';
import { goal, evaluation, factor, terminal, verdict } from './zugbeurteilung.mjs';
import { bestReply, compareMoves, german } from './stockfish.mjs';
import { classify } from './fehlerprofil.mjs';
import { timeline } from './momente.mjs';
import { quality } from './antworten.mjs';
import { limits } from './bewertungsregeln.mjs';

function describe(pos, move, lang) {
  const idea = goal(pos, move);
  if (lang === 'de') return idea?.text;
  const w = wording(lang);
  const evidence = boardEvidence(pos, move.move);
  if (evidence.check) return w.checkText(evidence);
  if (evidence.hit) return w.capture(evidence);
  const { after } = evidence;
  const target = Array.from({ length: 64 }, (_, i) => chess.to88(i)).find(sq => after.board[sq] &&
    chess.pieceColor(after.board[sq]) === after.turn && after.pieceAttacks(move.to, sq));
  if (target !== undefined) return w.attack(after, move.to, target);
  const center = ['d4', 'e4', 'd5', 'e5'].filter(sq => after.pieceAttacks(move.to, chess.parseSquare(sq)));
  return w.movement(evidence) + (center.length ? w.say(' Controls ', ' Ελέγχει ') + center.join(', ') + '.' : '');
}

function assess(score, lang) {
  if (lang === 'de') return evaluation(score);
  const w = wording(lang);
  if (score.type === 'mate') return displayScore(score, lang);
  const value = Math.abs(score.value);
  if (value < limits.slight) return w.say('The position is roughly equal.', 'Η θέση είναι περίπου ισόπαλη.');
  return w.side(score.value > 0 ? chess.WHITE : chess.BLACK) + (value < limits.clear
    ? w.say(' has a slight advantage.', ' έχουν μικρό πλεονέκτημα.')
    : w.say(' has the advantage.', ' έχουν το πλεονέκτημα.'));
}

export async function positionPlans(game, node, lang, signal) {
  const pos = node.position();
  const w = wording(lang);
  if (pos.status() !== 'ongoing') {
    const assessment = lang === 'de' ? terminal(pos) : pos.status() === 'checkmate'
      ? w.say('Checkmate.', 'Ματ.') + ' ' + w.side(pos.turn ^ 1) + w.say(' wins.', ' κερδίζουν.')
      : w.say('Draw.', 'Ισοπαλία.');
    return { fen: node.fen, start: node.fen, assessment: assessment ?? (lang === 'de' ? 'Remis.' : w.say('Draw.', 'Ισοπαλία.')), detail: '', steps: [] };
  }
  const score = await bestReply(game, node, signal);
  const sequence = replay(node, score.pv);
  const { steps } = displayLine(node, score, lang);
  const assessment = assess(score, lang);
  const balance = materialBalance(pos, chess.WHITE);
  const detail = lang === 'de' ? factor(pos, score, sequence[0], sequence[1]) :
    pos.inCheck() ? w.side(pos.turn) + w.say(' is in check.', ' βρίσκονται σε σαχ.') :
    balance ? w.side(balance > 0 ? chess.WHITE : chess.BLACK) + w.say(' has more material.', ' έχουν περισσότερο υλικό.') :
    w.say('Material is equal.', 'Το υλικό είναι ίσο.');
  const facts = [assessment, detail];
  for (const [i, move] of sequence.slice(0, 2).entries()) {
    const before = chess.Position.fromFen(i ? steps[i - 1].fen : node.fen);
    const side = lang === 'de' ? (before.turn === 0 ? 'Weiß' : 'Schwarz') : w.side(before.turn);
    const idea = describe(before, move, lang);
    steps[i].side = side;
    steps[i].idea = idea ?? 'Für diesen Zug ist kein konkreter Plan belegt.';
    facts.push(steps[i].idea);
  }
  const required = facts.map((text, id) => ({ id, text, weight: 3 }));
  const checked = steps.map((step, i) => step.fen === sequence[i].fen && step.move === sequence[i].move);
  if (!checked.every(Boolean)) throw Error('Board mismatch.');
  const levels = Object.fromEntries(['simple', 'club'].map(level =>
    [level, quality(required, required, checked, facts.join(' '), level)]));
  return { fen: node.fen, start: node.fen, assessment, detail, steps, quality: levels,
    score: displayScore(score, lang), depth: score.depth };
}

export async function guidedMove(game, node, lang, signal) {
  const start = node.parent;
  const pos = start.position();
  const w = wording(lang);
  const say = (de, en, el) => lang === 'de' ? de : w.say(en, el);
  const legal = pos.legalMoves();
  const scores = await compareMoves(game, start, [node.move], undefined, legal.length > 1, signal);
  const [played, other] = scores;
  const labels = scores.map(score => displayLine(start, score, lang).steps[0].label);
  const comparison = other && verdict(scores, pos.turn, labels);
  const better = comparison && !comparison.equal && comparison.first === 1;
  const [move] = replay(start, played.pv);
  const point = timeline(game).points[node.ply - 1];
  const saved = { before: (better ? other : played).pv, after: played.pv.slice(1), source: 'Stockfish' };
  const finding = classify(node, point, saved)[0];
  const assessment = lang === 'de' && finding?.detail && point.reason ? finding.detail :
    describe(pos, move, lang) ?? displayLine(start, played, lang).steps[0].label;
  const detail = better ? say('Die bessere Alternative ist ', 'The stronger alternative is ', 'Η καλύτερη εναλλακτική είναι ') +
    labels[1] + ' · ' + displayScore(other, lang) : comparison?.equal
    ? say('Beide Züge liegen bei dieser Rechenzeit nahe beieinander.', 'The moves have similar evaluations at this search time.', 'Οι κινήσεις έχουν παρόμοια αξιολόγηση σε αυτόν τον χρόνο αναζήτησης.')
    : say('Stockfish bestätigt den Partiezug.', 'Stockfish supports the played move.', 'Το Stockfish επιβεβαιώνει την κίνηση.');
  const actual = node.children[0];
  const reply = played.pv[1];
  const actualLabel = actual && (lang === 'de' ? actual.moveNumber(game.startFullmove, game.startTurn) +
    (actual.whiteMoved(game.startTurn) ? '.' : '…') + german(actual.san) :
    w.label(node.position(), actual.move));
  const response = !actual ? say('Für diese Stellung ist keine Antwort eingetragen.', 'No reply was recorded.', 'Δεν καταγράφηκε απάντηση.') :
    say('In der Partie folgte ', 'The game continued with ', 'Η παρτίδα συνεχίστηκε με ') + actualLabel + '. ' +
    (finding?.chance ? say('Die verpasste Gelegenheit lag bereits vor dem Partiezug.', 'The missed opportunity came before the played move.', 'Η χαμένη ευκαιρία προηγήθηκε της κίνησης.') :
      finding?.inGame ? say('Ja, der Gegner nutzte die Gelegenheit.', 'Yes, the opponent took advantage.', 'Ναι, ο αντίπαλος εκμεταλλεύτηκε την ευκαιρία.') :
      reply === actual.san ? say('Das entspricht der Stockfish-Antwort.', 'This matches the Stockfish reply.', 'Συμφωνεί με την απάντηση του Stockfish.') :
      reply ? say('Stockfish empfiehlt ', 'Stockfish recommends ', 'Το Stockfish προτείνει ') + displayLine(start, played, lang).steps[1].label + '.' : '');
  const line = better ? other : played;
  return { fen: node.fen, start: start.fen, assessment, detail, actual: actualLabel, response,
    steps: displayLine(start, line, lang).steps, score: displayScore(line, lang), depth: line.depth };
}
