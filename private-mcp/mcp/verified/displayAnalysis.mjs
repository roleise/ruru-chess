import { chess } from './schach.mjs';
import { replay, boardEvidence, describeChanges } from './motive.mjs';
import { wording } from './comparisonText.mjs';
import { german, scoreText } from './stockfish.mjs';

export function displayScore(score, lang) {
  if (lang === 'de') return scoreText(score);
  if (score.type !== 'mate') return lang === 'en' ? scoreText(score).replace(',', '.') : scoreText(score);
  const { say, side } = wording(lang);
  if (!score.value) return say('Checkmate', 'Ματ');
  const winner = side(score.value > 0 ? chess.WHITE : chess.BLACK);
  return say(winner + ' mates in ' + Math.abs(score.value), 'Ματ σε ' + Math.abs(score.value) + ' για ' + winner.toLowerCase());
}

// The stored PGN remains the source of truth. Render from legal moves and
// verified engine lines, never by substituting words inside a PGN comment.
export function displayLine(node, score, lang) {
  const pos = node.position();
  const { label } = wording(lang);
  const steps = replay(node, score.pv).map(step => {
    const name = lang === 'de' ? pos.fullmove + (pos.turn === chess.WHITE ? '.' : '…') + german(step.san) : label(pos, step.move);
    pos.makeMove(step.move);
    if (pos.fen() !== step.fen) throw Error('Board mismatch.');
    return { label: name, move: step.move, fen: step.fen };
  });
  return { steps, evaluation: displayScore(score, lang) };
}

export function displayMove(node, lang, record) {
  const { say, label, render, capture, checkText, movement } = wording(lang);
  const start = node.parent;
  const before = start.position();
  const evidence = boardEvidence(before, node.move);
  if (evidence.after.fen() !== node.fen) throw Error('Board mismatch.');
  if (lang === 'de') {
    const { label, facts } = describeChanges(evidence);
    const comment = facts.slice(0, 3).map(f => f.text).join(' ');
    const reply = record?.afterScore?.pv?.length ? displayLine(node, record.afterScore, lang).steps.slice(0, 6).map(step => step.label).join(' ') : '';
    return { label, comment: reply ? comment + ' Stockfish rechnet mit ' + reply + '.' : comment };
  }
  const played = label(before, node.move);
  const changes = describeChanges(evidence, undefined, render).facts.map(f => f.text);
  const parts = [evidence.check ? checkText(evidence) : evidence.hit ? capture(evidence) : movement(evidence)];
  const control = changes.find(f => f !== parts[0] && f !== movement(evidence));
  if (control) parts.push(control);
  if (record?.afterScore?.pv?.length) {
    const reply = displayLine(node, record.afterScore, lang);
    const text = reply.steps.slice(0, 6).map(step => step.label).join(' ');
    parts.push(say('Stockfish expects ', 'Το Stockfish προβλέπει ') + text + '.');
    const response = boardEvidence(node.position(), reply.steps[0].move);
    if (response.hit || response.check) parts.push(response.check ? checkText(response) : capture(response));
  }
  if (record?.beforeScore?.pv?.length && record.beforeScore.pv[0] !== node.san) {
    const alternative = displayLine(start, record.beforeScore, lang);
    parts.push(say('Alternative: ', 'Εναλλακτική: ') + alternative.steps.slice(0, 5).map(step => step.label).join(' ') + '.');
  }
  return { label: played, comment: parts.join(' ') };
}

export function displayReport(game, report, lang) {
  if (lang === 'de') return report;
  const nodes = game.mainline();
  const moves = nodes.map((node, i) => {
    const move = report.moves[i];
    return { ...move, ...displayMove(node, lang, move),
      before: displayScore(move.beforeScore, lang), after: displayScore(move.afterScore, lang) };
  });
  const points = report.points.map(point => {
    const move = moves[point.ply - 1];
    const node = nodes[point.ply - 1];
    const variation = (start, score) => displayLine(start, score, lang).steps.slice(0, 7).map(step => step.label).join(' ');
    return { ...point, label: move.label, before: move.before, after: move.after, comment: move.comment,
      preferred: point.preferred ? variation(node.parent, move.beforeScore) : '',
      continuation: variation(node, move.afterScore) };
  });
  return { ...report, moves, points, ending: report.ending ? moves.slice(-3).map(move => move.label).join(' ') : '' };
}
