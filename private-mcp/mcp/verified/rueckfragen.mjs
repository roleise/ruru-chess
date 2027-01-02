import { displayLine } from './displayAnalysis.mjs';
import { chess } from './schach.mjs';
import { explainPlan } from './planExplanation.mjs';
import { comparisonText, wording } from './comparisonText.mjs';
import { replay, lineText, moveChanges, learningHint, boardEvidence, describeChanges } from './motive.mjs';
import { german, scoreText, compareMoves } from './stockfish.mjs';
import { goal, judgementAnswer, verdict } from './zugbeurteilung.mjs';
import { answerForLines, checkLine } from './antworten.mjs';
import { Game } from '../../src/core/game.ts';
import { recommend } from './coach.mjs';

const notation = /(?<![\p{L}\d])(?:(\d+)\s*(\.{1,3}|…)\s*)?([KDTLSQRBN]?(?:[a-h][1-8]?)?x?[a-h][1-8](?:=?[DTLSQRBN])?|[O0]-[O0](?:-[O0])?)[+#]?[!?]*(?![\p{L}\d])/gu;
const normalize = san => san.replaceAll('0', 'O').replace(/[+#?!]/g, '');

function legalMove(pos, token) {
  const options = pos.legalMoves().filter(move => {
    const san = pos.san(move);
    return [san, german(san), pos.moveToUci(move)].some(n => normalize(n) === normalize(token));
  });
  if (options.length !== 1) throw Error('„' + token + '“ ist hier kein eindeutiger legaler Zug.');
  return options[0];
}

// Read-only position questions use the same verified lines, facts and verdict
// as the comparison window, even when there is no archived game yet.
export async function positionReview(fen, text, lang, signal) {
  const question = text.trim();
  const best = /^(?:bitte\s+)?(?:was ist (?:hier )?der beste zug|welcher zug ist (?:hier )?am besten|wie soll ich (?:hier )?(?:spielen|fortsetzen)|welchen zug empfiehlst du|analysiere (?:die |diese )?stellung|what is the best move|what should i play|analyse this position|analyze this position|ποια είναι η καλύτερη κίνηση|ανάλυσε τη θέση)[.?!;;]*$/iu.test(question);
  const compare = /^(?:bitte\s+)?(?:vergleiche|vergleich|compare|σύγκρινε)\s+/iu.test(question);
  const changes = /^(?:was (?:ändert|verändert) sich (?:nach|durch)|what changes after|τι αλλάζει μετά)\s+/iu.test(question);
  const explain = /^(?:erkläre (?:den zug )?|explain (?:the move )?|εξήγησε (?:την κίνηση )?)/iu.test(question);
  if (!best && !compare && !changes && !explain) return;
  const tokens = [...question.matchAll(notation)];
  if (!best && tokens.length !== (compare ? 2 : 1)) return;
  const game = new Game(fen);
  const start = game.root, pos = start.position();
  if (pos.chess960 || pos.status() !== 'ongoing') return;
  if (best) {
    const { advice } = await recommend(game, start, lang, signal);
    return { text: [advice.answer.club, advice.line + ' · ' + advice.evaluation].join('\n'), engine: true };
  }
  const candidates = tokens.map(([, number, dots, san]) => {
    if (number && (Number(number) !== pos.fullmove || (dots === '.') !== (pos.turn === chess.WHITE)))
      throw Error('The position has changed.');
    return legalMove(pos, san);
  });
  if (changes) {
    const evidence = boardEvidence(pos, candidates[0]);
    const w = wording(lang);
    const result = describeChanges(evidence, undefined, lang === 'de' ? undefined : w.render);
    const label = lang === 'de' ? result.label : w.label(pos, candidates[0]);
    return { text: [label, ...result.facts.map(f => f.text)].join('\n'), engine: false };
  }
  if (candidates[0] === candidates[1]) throw Error('Choose two different moves.');
  const scores = await compareMoves(game, start, candidates, undefined, false, signal);
  const lines = scores.map(score => displayLine(start, score, lang));
  const comparison = scores.length === 2 ? verdict(scores, pos.turn, lines.map(line => line.steps[0].label)) : undefined;
  const checked = answerForLines(start, scores, comparison);
  if (!checked.checks.club.every(Boolean)) throw Error('Board verification failed.');
  const answer = lang === 'de' ? checked.club.text : comparisonText(start, scores, lines, comparison, undefined, lang).summary.club;
  const variations = lines.map(line => line.steps.map(step => step.label).join(' ') + ' · ' + line.evaluation);
  return { text: [answer, ...variations].join('\n'), engine: true };
}

function selectNode(game, tokens, selectedPly, board, text) {
  const nodes = game.mainline();
  const number = text.match(/(?:halbzug|ply)\s+(\d+)/iu);
  const explicit = tokens.find(t => t[1]);
  if (explicit) {
    const node = nodes.find(n => n.parent.position().fullmove === Number(explicit[1]) &&
      (n.parent.position().turn === chess.WHITE) === (explicit[2] === '.'));
    if (!node) throw Error('Die Zugnummer fehlt in der Analyse.');
    return node;
  }
  if (number || selectedPly !== undefined) {
    const node = nodes[(number ? Number(number[1]) : selectedPly) - 1];
    if (!node) throw Error('Bitte einen Halbzug der Analyse auswählen.');
    return node;
  }
  if (board && nodes[board.ply - 1]?.fen === board.fen) return nodes[board.ply - 1];
  if (tokens.length === 1) {
    const candidates = nodes.filter(n => [n.san, german(n.san)].some(s => normalize(s) === normalize(tokens[0][3])));
    if (candidates.length === 1) return candidates[0];
  }
  throw Error('Bitte den Zug in der Analyse wählen oder die Zugnummer angeben.');
}

export async function review(game, report, text, selectedPly, board, lang, signal) {
  const tokens = [...text.matchAll(notation)];
  if (tokens.length > 2) throw Error('Bitte höchstens zwei Züge für dieselbe Stellung angeben.');
  const node = selectNode(game, tokens, selectedPly, board, text);
  const start = node.parent;
  const pos = start.position();
  const move = report.moves[node.ply - 1];
  const candidates = tokens.map(([_, number, dots, san]) => {
    if (number && (Number(number) !== pos.fullmove || (dots === '.') !== (pos.turn === chess.WHITE)))
      throw Error('Die Züge müssen aus derselben Stellung stammen.');
    return legalMove(pos, san);
  });
  const requested = candidates[0] ?? node.move;
  const label = (de, en, el) => lang === 'de' ? de : lang === 'el' ? el : en;
  if (/was (?:ändert|verändert) sich|what changes|τι αλλάζει/iu.test(text) && lang !== 'de') {
    const w = wording(lang);
    const changes = describeChanges(boardEvidence(start.position(), requested), undefined, w.render);
    return { ply: node.ply, text: [w.label(start.position(), requested), ...changes.facts.map(f => f.text)].join('\n') };
  }
  if (/was (?:ändert|verändert) sich|what changes|τι αλλάζει/iu.test(text)) {
    const result = moveChanges(start, requested);
    return { ply: node.ply, text: [result.label, ...result.facts.map(f => f.text)].join('\n') };
  }
  if (requested === node.move && candidates.length < 2 && move.afterScore.terminal) {
    const mate = node.position().status() === 'checkmate';
    const reason = mate ? label('Schachmatt', 'Checkmate', 'Ματ') : label('Patt', 'Stalemate', 'Πατ');
    const moveLabel = lang === 'de' ? move.label : wording(lang).label(start.position(), requested);
    return { ply: node.ply, text: moveLabel + ' · ' + reason };
  }
  const { scores, archived } = await checkedScores(game, node, move, [requested, ...candidates.slice(1)], signal);
  if (lang === 'de' && archived && requested === node.move) scores.reverse();
  if (lang !== 'de') {
    const lines = scores.map(score => displayLine(start, score, lang));
    const comparison = scores.length === 2 ? verdict(scores, pos.turn, lines.map(line => line.steps[0].label)) : undefined;
    const judgement = archived && requested === node.move && comparison?.first === 1;
    const answer = comparisonText(start, scores, lines, comparison, judgement, lang);
    return { ply: node.ply, text: (answer.judgement ?? answer.summary).club };
  }
  const lines = scores.map(score => {
    const steps = replay(start, score.pv);
    const line = lineText(steps, 8);
    const value = scoreText(score);
    return line + ' · ' + value;
  });
  if (archived && requested === node.move) {
    const result = judgementAnswer(start, scores);
    if (!result.checks.club.every(Boolean)) throw Error('Board verification failed.');
    const description = result.simple.text;
    const reply = [description];
    if (scores.length > 1) reply.push(label('Alternative', 'Alternative', 'Εναλλακτική') + ' ' + lines[0]);
    reply.push(label('Partiezug', 'Game move', 'Κίνηση παρτίδας') + ' ' + lines.at(-1));
    return { ply: node.ply, text: reply.join('\n') };
  }
  const result = answerForLines(start, scores);
  if (!result.checks.club.every(Boolean)) throw Error('Board verification failed.');
  return { ply: node.ply, text: [result.club.text, ...lines].join('\n') };
}

async function checkedScores(game, node, move, candidates, signal) {
  const [first, second] = candidates;
  if (first === second) throw Error('Choose two different moves.');
  if (move && !move.afterScore.terminal) {
    const best = move.beforeScore;
    const played = { ...move.afterScore, pv: [node.san, ...move.afterScore.pv] };
    const alternative = node.parent.position().parseSan(best.pv[0]);
    if (first === node.move && (!second || second === alternative)) {
      return { scores: alternative === first ? [played] : [played, best], archived: true };
    }
    if (second === node.move && first === alternative && first !== second) {
      return { scores: [best, played], archived: true };
    }
  }
  const scores = await compareMoves(game, node.parent, candidates, undefined, false, signal);
  signal?.throwIfAborted();
  return { scores, archived: false };
}

function explainMove(start, scores, lines, comparison, language, changes) {
  const pos = start.position();
  const sequence = replay(start, scores[0].pv);
  const [played, reply] = sequence;
  const proof = lines[0].steps.map(step => step.label).join(' ') + ' · ' + lines[0].evaluation;
  const say = (de, en, el) => language === 'de' ? de : language === 'el' ? el : en;
  const w = wording(language === 'el' ? 'el' : 'en');
  const effect = (before, move) => {
    const evidence = boardEvidence(before, move.move);
    if (language === 'de') return goal(before, move)?.text ?? moveChanges({ position: () => before }, move.move).facts[0]?.text;
    return evidence.check ? w.checkText(evidence) : evidence.hit ? w.capture(evidence) : w.movement(evidence);
  };
  const purpose = effect(pos, played) || changes[0];
  const response = reply ? lines[0].steps[1].label + ' · ' + effect(chess.Position.fromFen(played.fen), reply) : '';
  const alternative = comparison?.first === 1 && !comparison.equal ? lines[1].steps[0].label + ' · ' + lines[1].evaluation : '';
  const compare = alternative ? say('Besser ist ', 'A better move is ', 'Καλύτερη κίνηση είναι ') + alternative : '';
  const levels = (simple, detail) => ({ simple, club: [simple, detail, proof].filter(Boolean).join('\n\n') });
  const why = levels(purpose, [response, compare].filter(Boolean).join('\n'));
  const missed = alternative ? levels([response, compare].filter(Boolean).join('\n'), purpose) : undefined;
  const motif = levels([purpose, response].filter(Boolean).join('\n'), changes.filter(f => f !== purpose).join('\n'));
  const hint = language === 'de' ? learningHint(start, sequence) : reply?.check ?
    say('', 'Check the opponent’s forcing checks and your king’s escape squares.', 'Ελέγξτε τα σαχ του αντιπάλου και τα τετράγωνα διαφυγής του βασιλιά σας.') :
    reply?.victim ? say('', 'Look for captures on the square ' + chess.squareName(reply.to) + ' and calculate the recaptures.',
      'Ελέγξτε τις λήψεις στο ' + chess.squareName(reply.to) + ' και υπολογίστε τις ανταποδόσεις.') :
    say('', 'Compare the opponent’s replies before committing to the move.', 'Συγκρίνετε τις απαντήσεις του αντιπάλου πριν παίξετε.');
  return { why, missed, motif, hint: levels(hint, response) };
}

export async function compareAtBoard(game, report, request, lang, signal, node = game.mainline()[request.ply - 1]) {
  if (!node || node.parent.fen !== request.fen || node.san !== request.played)
    throw Error('The position has changed. Reload the game.');
  const start = node.parent;
  const pos = start.position();
  const options = pos.legalMoves();
  const candidates = [request.first, ...(request.second ? [request.second] : [])].map(san => {
    const move = options.find(m => pos.san(m) === san);
    if (move === undefined) throw Error('Invalid candidate for this position.');
    return move;
  });
  const move = report?.moves[node.ply - 1];
  let { scores, archived } = await checkedScores(game, node, move, candidates, signal);
  // A comparison needs two different moves even if the played move was the engine's first choice.
  if (scores.length === 1 && options.length > 1) {
    scores = await compareMoves(game, start, candidates, undefined, true, signal);
    archived = false;
  }
  const labels = scores.map(score => replay(start, score.pv)[0].label);
  const comparison = scores.length === 2 ? verdict(scores, pos.turn, labels) : undefined;
  const answer = answerForLines(start, scores, comparison);
  if (!answer.checks.club.every(Boolean)) throw Error('Board verification failed.');
  const text = result => ({ simple: result.simple.text, club: result.club.text });
  const summary = text(answer);
  const changes = moveChanges(start, candidates[0]).facts.map(f => f.text);
  const rating = candidates[0] === node.move && (archived || !request.second) && comparison?.first === 1
    ? judgementAnswer(start, [...scores].reverse()) : undefined;
  const judgement = rating && text(rating);
  const reports = result => ({ simple: result.simple.quality, club: result.club.quality });
  const quality = { summary: reports(answer), judgement: rating && reports(rating) };
  const render = language => {
    const lines = answer.candidates.map((candidate, i) => {
      const score = scores[i];
      const san = score.pv[0];
      if (pos.san(candidates[i] ?? pos.parseSan(san)) !== san) throw Error('Invalid candidate for this position.');
      checkLine(start.fen, candidate.steps);
      const { evaluation, steps } = displayLine(start, score, language);
      if (steps.some((step, index) => step.fen !== candidate.steps[index].fen)) throw Error('Board mismatch.');
      return { san, evaluation, steps };
    });
    const explanation = language === 'de' ? { summary, judgement, changes, quality } :
      comparisonText(start, scores, lines, comparison, judgement, language);
    const plan = comparison && !comparison.equal ? explainPlan(start, lines, scores, comparison.first, language) : undefined;
    const explanations = explainMove(start, scores, lines, comparison, language, explanation.changes);
    return { initial: start.fen, lines, ...explanation, explanations, plan, archived };
  };
  if (!request.translations) return render(lang);
  const translations = Object.fromEntries(['de', 'en', 'el'].map(language => [language, render(language)]));
  return { ...(translations[lang] ?? translations.en), translations };

}
