import { Game } from '../../src/core/game.ts';
import { readPgn } from './schach.mjs';
import { analyze } from './analyse.mjs';
import { verifyEvidence, validateEvidence } from './brettnachweise.mjs';
import { timeline } from './momente.mjs';
import { replay, lineText } from './motive.mjs';
import { scoreText } from './stockfish.mjs';
import { validateTactics } from './taktik.mjs';
import { validateAlternatives } from './alternativen.mjs';

// Analyse a fresh main line. An existing engine comment, evaluation or variation
// must not influence the second analysis or be appended a second time.
export function cleanGame(source) {
  const game = new Game(source.startFen);
  for (const [key, value] of Object.entries(source.headers)) {
    if (key !== 'Annotator') game.headers[key] = value;
  }
  let parent = game.root;
  for (const original of source.mainline()) {
    if (!parent.position().legalMoves().includes(original.move)) throw Error('Ungültiger Zug in der Hauptlinie.');
    const node = game.addMove(parent, original.move);
    if (node.fen !== original.fen || node.san !== original.san) throw Error('Die Hauptlinie weicht von der Quelle ab.');
    node.clock = original.clock;
    node.emt = original.emt;
    parent = node;
  }
  return game;
}

function variation(node, score) {
  if (!score.pv.length) return '';
  const line = replay(node, score.pv);
  return lineText(line, Math.min(7, line.length));
}

// The queue resumes from a fresh copy of the exact source main line. Every
// previously saved PV must be legal at its own position before it can be reused.
function checkProgress(game, state) {
  const nodes = [game.root, ...game.mainline()];
  const engine = state.engine;
  if (engine) {
    if (!Array.isArray(engine.scores) || engine.scores.length > nodes.length ||
        !Number.isSafeInteger(engine.checked) || engine.checked < 0 ||
        (engine.critical && (!Array.isArray(engine.critical) || engine.scores.length !== nodes.length ||
          engine.checked > engine.critical.length || engine.critical.some(i => !Number.isInteger(i) || !nodes[i]))))
      throw Error('Ungültiger gespeicherter Stellungsverlauf.');
    for (const [i, score] of engine.scores.entries()) {
      if (!['mate', 'cp'].includes(score.type) || !Number.isSafeInteger(score.value) ||
          !Array.isArray(score.pv) || score.pv.length > 20)
        throw Error('Ungültige Bewertung im gespeicherten Fortschritt.');
      replay(nodes[i], score.pv);
    }
  }
  if (state.tactics) validateTactics(game, engine, state.tactics);
  if (state.alternatives) validateAlternatives(game, engine, state.tactics?.results ?? [], state.alternatives);
  if (state.annotation && (!Array.isArray(state.annotation.comments) ||
      state.annotation.comments.length > nodes.length - 1 ||
      state.annotation.comments.some(text => typeof text !== 'string')))
    throw Error('Ungültiger Kommentarstand.');
}

export async function verifiedAnalysis(text, progress, signal, state = {}) {
  const source = readPgn(text);
  const game = cleanGame(source);
  checkProgress(game, state);
  const instruction = 'Analysiere die Partie mit Stockfish. Erkläre Taktik, Spielaufbau und Varianten.';
  const result = await analyze(game, instruction, (stage, done, total) => {
    signal?.throwIfAborted();
    progress(stage, done, total);
  }, state, { signal });
  signal?.throwIfAborted();
  const copy = readPgn(result.text);
  const mainline = copy.mainline();
  if (mainline.length !== source.mainline().length || mainline.some((node, i) =>
      node.fen !== source.mainline()[i].fen || !node.comment || !node.evalText))
    throw Error('Die kommentierte Hauptlinie konnte nicht bestätigt werden.');
  const evidence = verifyEvidence(copy, result.rows, result.engineName);
  const { moments } = timeline(copy);
  const points = moments.map(({ ply, label, reason }) => {
    const row = result.rows[ply - 1];
    const { node, before, after } = row;
    const preferred = before.pv[0] !== node.san ? variation(node.parent, before) : '';
    return {
      ply, label, reason, before: scoreText(before), after: scoreText(after), preferred,
      continuation: variation(node, after), comment: node.comment, forcedMate: after.type === 'mate'
    };
  });
  const last = mainline.at(-1);
  const outcome = last.position().status();
  const ending = outcome === 'checkmate'
    ? lineText(mainline.slice(-3).map(node => ({ label: result.rows[node.ply - 1].label })), 3)
    : '';
  return {
    pgn: result.text, title: game.headers.White + ' – ' + game.headers.Black, result: game.headers.Result,
    engine: result.engineName, commentary: result.calls ? 'mixed' : 'board', plies: mainline.length, rechecked: result.rechecked,
    variations: result.variations, verified: evidence.length, evidence, outcome, ending, points,
    moves: result.rows.map(({ node, label, before, after }) => ({
      ply: node.ply, label, before: scoreText(before), after: scoreText(after), comment: node.comment,
      beforeScore: before, afterScore: after
    }))
  };
}

export function checkedGame(report) {
  const game = readPgn(report.pgn);
  validateEvidence(game, report.evidence);
  const nodes = game.mainline();
  if (nodes.length !== report.moves.length || nodes.length !== report.verified || nodes.length !== report.plies)
    throw Error('Unvollständige Analyse.');
  for (const [index, node] of nodes.entries()) {
    const move = report.moves[index];
    const record = report.evidence[index];
    if (move.ply !== node.ply || move.comment !== node.comment ||
        move.before !== scoreText(move.beforeScore) || move.after !== scoreText(move.afterScore) ||
        move.beforeScore.pv.join(' ') !== record.beforeLine.join(' ') ||
        move.afterScore.pv.join(' ') !== record.afterLine.join(' '))
      throw Error('Analyse und Brettnachweis stimmen nicht überein.');
  }
  return game;
}
