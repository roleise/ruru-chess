import { budgets, limits } from './bewertungsregeln.mjs';
import { chess } from './schach.mjs';
import { closeScores, compareAlternatives, deepSearch, proofSettings, scoreText } from './stockfish.mjs';
import { consequence, exchangeGain, lineText, motifs, moveChanges, replay } from './motive.mjs';
import { compareEvidence } from './vergleichsbefund.mjs';

const limit = 3;
const stage = 'Alternativenvergleich';

// Prefer positions with a concrete reply to the played move. Both candidates
// must be possible before that move, and neither may be the played move.
function plan(game, scores, tactics) {
  const candidates = [];
  for (const [i, node] of game.mainline().entries()) {
    const before = scores[i], after = scores[i + 1];
    if (before.type !== 'cp' || after.type !== 'cp' || after.terminal ||
        !before.pv.length || before.pv[0] === node.san || !after.pv.length) continue;
    const pos = node.parent.position();
    const loss = (pos.turn === chess.WHITE ? 1 : -1) * (before.value - after.value);
    if (loss <= 0 || pos.legalMoves().length < 3) continue;
    const played = replay(node.parent, [node.san, ...after.pv]);
    const alternative = replay(node.parent, before.pv);
    const comparison = compareEvidence(node.parent, played, alternative);
    const tactical = tactics.find(item => item.ply === node.ply);
    if (tactical && (!comparison?.point || tactical.reply || tactical.deep.pv[0] === node.san)) continue;
    if (loss < limits.comment && !comparison?.point) continue;
    candidates.push({ ply: node.ply, priority: comparison?.point ? 2 : comparison ? 1 : 0, loss });
  }
  candidates.sort((a, b) => b.priority - a.priority || b.loss - a.loss || a.ply - b.ply);
  return candidates.slice(0, limit).map(item => item.ply).sort((a, b) => a - b);
}

function unclear(start, line) {
  const last = line.at(-1);
  if (last.mate) return false;
  if (last.check || consequence(start, line)?.unresolved) return true;
  return last.victim && exchangeGain(chess.Position.fromFen(last.fen), last.to) > 0;
}

function needsDepth(start, scores) {
  return closeScores(...scores) && scores.some(score => unclear(start, replay(start, score.pv)));
}

export async function checkAlternatives(game, engine, tactics, progress, state, signal) {
  const nodes = game.mainline();
  state.plan ??= plan(game, engine.scores, tactics);
  state.results ??= [];
  if (state.results.length < state.plan.length) progress(stage, state.results.length, state.plan.length);
  for (const ply of state.plan.slice(state.results.length)) {
    const node = nodes[ply - 1];
    const first = node.parent.position().parseSan(engine.scores[ply - 1].pv[0]);
    const scores = await compareAlternatives(game, node, first, engine.engineName, signal);
    const result = { ply, ms: proofSettings.ms, scores };
    if (!tactics.some(item => item.ply === ply) && needsDepth(node.parent, scores)) {
      const search = await deepSearch(game, node.parent, signal);
      if (search.engineName !== engine.engineName) throw Error('Stockfish-Version beim Alternativenvergleich geändert.');
      result.deep = { ...search.score, ms: budgets.deep };
    }
    state.results.push(result);
    progress(stage, state.results.length, state.plan.length);
  }
  return state.results;
}

export function verifyPair(node, result) {
  const invalid = () => Error('Ungültiger Alternativenvergleich.');
  if (result.ply !== node.ply || result.ms !== proofSettings.ms || !Array.isArray(result.scores) ||
      result.scores.length !== 2) throw invalid();
  const verify = score => {
    if (!['cp', 'mate'].includes(score.type) || !Number.isSafeInteger(score.value) ||
        !Number.isSafeInteger(score.depth) || score.depth <= 0 || !Array.isArray(score.pv) ||
        !score.pv.length || score.pv.length > 20) throw invalid();
    return replay(node.parent, score.pv);
  };
  const lines = result.scores.map(verify);
  if (lines[0][0].move === lines[1][0].move || lines.some(line => line[0].move === node.move)) throw invalid();
  if (result.deep) {
    if (result.deep.ms !== budgets.deep) throw invalid();
    verify(result.deep);
  }
  return lines;
}

export function validateAlternatives(game, engine, tactics, state) {
  const invalid = () => Error('Ungültiger Stand des Alternativenvergleichs.');
  if (!engine || !Array.isArray(state.results) || !Array.isArray(state.plan) ||
      state.results.length > state.plan.length ||
      JSON.stringify(state.plan) !== JSON.stringify(plan(game, engine.scores, tactics))) throw invalid();
  const nodes = game.mainline();
  for (const [i, result] of state.results.entries()) {
    if (state.plan[i] !== result.ply) throw invalid();
    const node = nodes[result.ply - 1];
    verifyPair(node, result);
    const needsSearch = !tactics.some(item => item.ply === result.ply) && needsDepth(node.parent, result.scores);
    if (result.scores[0].pv[0] !== engine.scores[result.ply - 1].pv[0] ||
        needsSearch !== Boolean(result.deep)) throw invalid();
  }
}

function idea(start, line, comparison) {
  const first = line[0];
  const parts = [];
  if (comparison?.plan) parts.push(comparison.plan);
  if (first.victim && line[1]?.victim && line[1].to === first.to && line[2]?.check) {
    parts.push('Nach ' + lineText(line, 2) + ' folgt ' + line[2].label + '.');
  } else if (first.check && line[1]) {
    parts.push('Auf ' + first.label + ' prüft Stockfish die Abwehr ' + line[1].label + '.');
  }
  if (!parts.length) {
    const motif = motifs({ parent: start, move: first.move, position: () => chess.Position.fromFen(first.fen) })[0] ??
      moveChanges(start, first.move).facts.find(fact => fact.after.length > 1 && !fact.reply)?.text;
    if (motif) parts.push(first.label + '. ' + motif);
  }
  return parts.join(' ');
}

export function jointComment(row, result) {
  const lines = verifyPair(row.node, result);
  const { scores } = result;
  const deep = row.tactical?.deep ?? result.deep;
  if (!closeScores(...scores)) return;
  const start = row.node.parent;
  const played = replay(start, [row.node.san, ...row.after.pv]);
  const comparisons = lines.map(line => compareEvidence(start, played, line));
  const plans = lines.map((line, i) => idea(start, line, comparisons[i]));
  if (plans.some(text => !text) || plans[0] === plans[1]) return;
  const point = comparisons.find(c => c?.point)?.point;
  const gap = scoreText({ type: 'cp', value: Math.abs(scores[0].value - scores[1].value) }).replace('+', '');
  const labels = lines.map(line => line[0].label);
  const values = labels.map((label, i) => label + ' (' + scoreText(scores[i]) + ')');
  const text = [
    'Nach ' + row.label + ' ändert sich die Bewertung aus weißer Sicht von ' +
      scoreText(row.before) + ' auf ' + scoreText(row.after) + '.',
    point,
    values.join(' und ') + (gap === '0,00' ? ' sind nach je 1,5 Sekunden gleich bewertet.' :
      ' liegen bei je 1,5 Sekunden nur ' + gap + ' Bauerneinheiten auseinander.'),
    ...plans
  ];
  if (deep) {
    const best = replay(start, deep.pv)[0].label;
    const sign = start.position().turn === chess.WHITE ? 1 : -1;
    const previous = (scores[0].value - scores[1].value) * sign;
    const choice = previous === 0 ? undefined : labels[previous > 0 ? 0 : 1];
    const change = choice && choice !== best ? ' statt ' + choice : '';
    text.push('Nach zehn Sekunden bevorzugt Stockfish ' + best + change + ' (' + scoreText(deep) +
      ' aus weißer Sicht, Tiefe ' + deep.depth + ').');
    if (lines.some(line => unclear(start, line)) || unclear(start, played) || unclear(start, replay(start, deep.pv)))
      text.push('Die Materialfolge bleibt offen.');
  }
  return text.filter(Boolean).join(' ');
}
