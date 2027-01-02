import { displayLine } from './displayAnalysis.mjs';
import { chess } from './schach.mjs';
import { winChance } from './momente.mjs';
import { limits } from './bewertungsregeln.mjs';
import { answerForLines } from './antworten.mjs';
import { compareMoves, german, scoreText } from './stockfish.mjs';
import { replay, learningHints, lineText } from './motive.mjs';
import { compareEvidence } from './vergleichsbefund.mjs';
import { comparisonText, wording } from './comparisonText.mjs';
import { Game } from '../../src/core/game.ts';

export function judgeMove(played, recommended, turn) {
  const perspective = turn === chess.WHITE ? 1 : -1;
  const chance = score => winChance(score.type === 'mate' ? { winner: Math.sign(score.value) } : { cp: score.value }, perspective);
  const loss = Math.max(0, chance(recommended) - chance(played));
  const outcome = score => score.type === 'mate' ? Math.sign(score.value) * perspective : 0;
  const missedMate = outcome(recommended) > outcome(played);
  return { success: !missedMate && loss < limits.mistake, loss, missedMate };
}

function feedback(played, recommended, grade) {
  if (played === recommended) return 'Du hast den von Stockfish empfohlenen Zug gefunden.';
  if (grade.missedMate) return recommended.type !== 'mate' ? 'Dein Zug lässt ein erzwungenes Matt zu.' :
    'Du hast eine erzwungene Mattchance verpasst.';
  const loss = grade.loss.toFixed(2).replace('.', ',');
  return (grade.success ? 'Gute Alternative. ' : 'Die Empfehlung ist deutlich stärker. ') +
    'Verlust an Gewinnchance gegenüber der Empfehlung: ' + loss + ' Prozentpunkte.';
}


export async function playExercise(fen, uci, signal, language = 'de', reference) {
  const game = new Game(fen);
  const start = game.root;
  const pos = start.position();
  const move = pos.parseUci(uci);
  if (!pos.legalMoves().includes(move)) throw Error('Invalid move.');
  const scores = await compareMoves(game, start, [move], undefined, false, signal);
  const played = scores[0], recommended = scores.at(-1);
  const grade = judgeMove(played, recommended, pos.turn);
  const line = replay(start, played.pv);
  const solution = replay(start, recommended.pv);
  const planLine = reference && replay(start, reference);
  const render = language => {
    const response = line.slice(1).map(step => ({ label: step.label, fen: step.fen }));
    const result = {
      played: line[0].label, playedFen: line[0].fen, playedScore: scoreText(played),
      feedback: feedback(played, recommended, grade), success: grade.success, reply: response
    };
    if (!grade.success) {
      const difference = !grade.missedMate && played.type !== 'mate' && recommended.type !== 'mate'
        ? compareEvidence(start, line, solution) : undefined;
      const hint = difference ?? learningHints(start, line, grade.missedMate && recommended.type === 'mate');
      result.hint = hint.hint;
      result.moreHint = hint.more;
    }
    const answer = answerForLines(start, [recommended]);
    const reveal = { best: solution[0].label, bestFen: solution[0].fen, bestScore: scoreText(recommended), line: lineText(solution, 6),
      simple: answer.simple, club: answer.club };
    if (planLine) reveal.planLine = lineText(planLine, planLine.length);
    if (language !== 'de') {
      const lang = language === 'el' ? 'el' : 'en';
      const { say, number } = wording(lang);
      const gameLine = displayLine(start, played, lang);
      const bestLine = displayLine(start, recommended, lang);
      const checked = comparisonText(start, [recommended], [bestLine], undefined, undefined, lang);
      result.played = gameLine.steps[0].label;
      result.playedScore = gameLine.evaluation;
      result.reply = gameLine.steps.slice(1).map(({ label, fen }) => ({ label, fen }));
      result.feedback = played === recommended ? say('You found the move recommended by Stockfish.', 'Βρήκες την κίνηση που προτείνει το Stockfish.') :
        grade.missedMate ? say('The move changes the mating outcome.', 'Η κίνηση αλλάζει την έκβαση του ματ.') :
        say('Estimated loss of winning chances: ', 'Εκτιμώμενη απώλεια πιθανότητας νίκης: ') +
          number(grade.loss) + say(' percentage points.', ' ποσοστιαίες μονάδες.');
      if (!grade.success) {
        result.hint = grade.missedMate ? say('Check the forcing moves and the king’s escape squares.', 'Έλεγξε τις αναγκαστικές κινήσεις και τα τετράγωνα διαφυγής του βασιλιά.') :
          say('What can your opponent do after your move?', 'Πώς μπορεί να απαντήσει ο αντίπαλος μετά την κίνησή σου;');
        result.moreHint = say('Check captures, checks and possible recaptures.', 'Εξέτασε συλλήψεις, σαχ και πιθανές ανταποδόσεις.');
      }
      reveal.best = bestLine.steps[0].label;
      reveal.bestScore = bestLine.evaluation;
      reveal.line = bestLine.steps.slice(0, 6).map(step => step.label).join(' ');
      if (planLine) reveal.planLine = displayLine(start, { ...recommended, pv: reference }, lang).steps.map(step => step.label).join(' ');
      for (const level of ['simple', 'club']) {
        reveal[level] = { text: checked.summary[level], quality: checked.quality.summary[level] };
      }
    }
    return { result, reveal };
  };
  const views = Object.fromEntries(['de', 'en', 'el'].map(lang => [lang, render(lang)]));
  const selected = views[language] ?? views.en;
  return { result: { ...selected.result, translations: Object.fromEntries(Object.entries(views).map(([key, v]) => [key, v.result])) },
    reveal: { ...selected.reveal, translations: Object.fromEntries(Object.entries(views).map(([key, v]) => [key, v.reveal])) } };

}
