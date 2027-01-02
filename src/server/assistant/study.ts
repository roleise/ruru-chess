import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { parseGames } from '../../core/pgn.ts';
import { Game, type GameNode } from '../../core/game.ts';
import type { ComparisonSource, StudyResult, StudyRow, StudyTask, VariationCheck, VariationDepth } from '../../core/assistant/types.ts';
import type { Library } from '../library.ts';
import { localized, sourcePgn } from './verifiedGame.ts';
import type { AnalysisArchive } from './analysisArchive.ts';
import { savedFolder } from './personalTraining.ts';

const modules = new URL('../../../private-mcp/mcp/verified/', import.meta.url);

async function studyGame(lib: Library, archive: AnalysisArchive, source: ComparisonSource | undefined, pgn: string) {
  let game: Game;
  let records: import('./verifiedGame.ts').Report['moves'] | undefined;
  let toby: import('../../core/toby.ts').TobyAnalysis | undefined;
  if (source && 'analysisId' in source) {
    const saved = await archive.load(source.analysisId);
    if (pgn !== saved.saved.report.pgn) throw Error('The game has changed.');
    game = saved.game;
    records = saved.saved.report.moves;
    toby = saved.saved.report.toby;
  } else {
    if (source && sourcePgn(lib, source.dbId, source.gameId) !== pgn) throw Error('The game has changed.');
    const [parsed] = parseGames(pgn);
    if (!parsed || parsed.error) throw Error('Invalid game.');
    game = parsed.game;
  }
  const { timeline, phaseRows } = await import(new URL('momente.mjs', modules).href);
  const { clockRows } = await import(new URL('clocks.mjs', modules).href);
  const { points } = timeline(game);
  const { readRepertoire } = await import(new URL('repertoire.mjs', modules).href);
  const repertoire = await readRepertoire(savedFolder, 'RuruChess').catch(() => undefined);
  const phases = phaseRows(game, points, repertoire);
  const clocks = clockRows(game, game.mainline(), repertoire);
  const lang = lib.settings.language;
  const { displayMove } = await import(new URL('displayAnalysis.mjs', modules).href);
  const rows: StudyRow[] = game.mainline().map((node, i) => {
    const { evaluation, value, mate, chanceLoss } = points[i];
    const { previous, clock, spent, pressure, threshold } = clocks[i];
    const explanations = Object.fromEntries(['de', 'en', 'el'].map(language => [language,
      language === 'de' && records?.[i] ? records[i].comment : displayMove(node, language, records?.[i]).comment]));
    const explanation = explanations[lang] ?? explanations.en;
    const prediction = toby?.moments.some(m => m.ply === node.ply) || toby?.unavailable.includes(node.ply) ? toby : undefined;
    return { ply: node.ply, toby: prediction, explanation, explanations, evaluation, value, mate, chanceLoss, phase: phases[i].phase, mistake: phases[i].error,
      before: previous, clock, spent, pressure, threshold, recorded: clocks[i].source === 'PGN · %emt' };
  });
  return { game, rows };
}

export async function overview(lib: Library, archive: AnalysisArchive, source: ComparisonSource | undefined, pgn: string) {
  return (await studyGame(lib, archive, source, pgn)).rows;
}

export async function lessons(lib: Library, archive: AnalysisArchive, source: ComparisonSource, pgn: string, plies: number[]) {
  if (!source || !Array.isArray(plies) || !plies.length || plies.length > 100 || new Set(plies).size !== plies.length)
    throw Error('Select game positions.');
  const { game, rows } = await studyGame(lib, archive, source, pgn);
  const title = game.headers.White + ' – ' + game.headers.Black;
  const nodes = game.mainline();
  return plies.map(ply => {
    const node = nodes[ply - 1];
    if (!Number.isSafeInteger(ply) || !node || !rows[ply - 1].mistake) throw Error('The game has changed.');
    const white = node.whiteMoved(game.startTurn);
    return { fen: node.parent!.fen, title, side: white ? 'Weiß' : 'Schwarz', original: node.san,
      label: node.moveNumber(game.startFullmove, game.startTurn) + (white ? '.' : '…') + node.san };
  });
}

async function syzygy(lib: Library, node: GameNode, signal: AbortSignal): Promise<StudyResult> {
  const ui = lib.settings.ui as Record<string, unknown> | undefined;
  const dir = typeof ui?.mcpTablebasePath === 'string' && ui.mcpTablebasePath || '';
  if (!dir) throw Error('Select a Syzygy tablebase folder in Settings.');
  const script = fileURLToPath(new URL('syzygy.py', modules));
  const python = process.env.RURU_PYTHON || (process.platform === 'win32' ? 'python' : 'python3');
  const { stdout } = await promisify(execFile)(python, ['-I', '-B', script, node.fen, dir],
    { timeout: 15000, maxBuffer: 8192, signal });
  const result = JSON.parse(stdout);
  const lang = lib.settings.language;
  if (result.error) throw Error(localized(lang, result.error, 'The local Syzygy table is unavailable for this position.',
    'Ο τοπικός πίνακας Syzygy δεν είναι διαθέσιμος για αυτή τη θέση.'));
  const outcome = ({ Gewinn: 'win', Remis: 'draw', Verlust: 'loss' } as Record<string, string>)[result.evaluation];
  if (!outcome) throw Error('Invalid tablebase result.');
  const dtz = /^DTZ ([+-]?\d+)/.exec(result.detail);
  const describe = (lang: string) => lang === 'de' ? result.detail : dtz
    ? 'DTZ ' + dtz[1] + ' · ' + localized(lang, '', 'Half-moves to the next pawn move, capture or checkmate: ',
      'Ημικινήσεις έως την επόμενη κίνηση πιονιού, σύλληψη ή ματ: ') + Math.abs(Number(dtz[1]))
    : result.detail.includes('50-Züge') ? localized(lang, '', 'The fifty-move rule applies.', 'Ισχύει ο κανόνας των πενήντα κινήσεων.')
    : node.position().status() === 'checkmate' ? localized(lang, '', 'Checkmate.', 'Ματ.')
    : node.position().status() === 'stalemate' ? localized(lang, '', 'Stalemate.', 'Πατ.')
    : node.position().status() === 'insufficient' ? localized(lang, '', 'Insufficient material.', 'Ανεπαρκές υλικό.')
    : localized(lang, '', 'Result with best play.', 'Αποτέλεσμα με βέλτιστο παιχνίδι.');
  const translations = Object.fromEntries(['de', 'en', 'el'].map(language => [language,
    { fen: node.fen, lines: [], outcome, detail: describe(language) }]));
  return { ...(translations[lang] ?? translations.en), translations };
}

type Score = VariationCheck['scores'][number];

export function checkedPosition({ start, moves, fen }: { start: string; moves: string[]; fen: string }) {
  if (typeof start !== 'string' || start.length > 120 || !Array.isArray(moves) || moves.length > 12000)
    throw Error('Invalid position.');
  const game = new Game(start);
  let node = game.root;
  for (const san of moves) {
    const pos = node.position();
    const move = pos.parseSan(san);
    if (!move || !pos.legalMoves().includes(move) || pos.san(move) !== san) throw Error('Invalid move.');
    node = game.addMove(node, move, pos);
  }
  if (node.fen !== fen || node.position().chess960) throw Error('The position has changed.');
  return { game, node };
}

type VariationRequest = { start: string; moves: string[]; fen: string; line: string[] };
const checkpoints = [4, 8, 12];

function variationNodes(body: VariationRequest) {
  const { game, node } = checkedPosition(body);
  if (!Array.isArray(body.line) || body.line.length < 5 || body.line.length > 512) throw Error('Invalid line.');
  const nodes = [node];
  // Validate the entire variation before starting Stockfish, including the moves after the last checkpoint.
  for (const san of body.line) {
    const parent = nodes.at(-1)!;
    const pos = parent.position();
    const move = pos.parseSan(san);
    if (pos.status() !== 'ongoing' || !move || !pos.legalMoves().includes(move) || pos.san(move) !== san)
      throw Error('Invalid move.');
    nodes.push(game.addMove(parent, move, pos));
  }
  return { game, nodes };
}

export async function deepenVariation(body: VariationRequest & { index: number; checkpointFen: string },
    signal: AbortSignal, progress?: (depth: number) => void): Promise<VariationDepth> {
  const { game, nodes } = variationNodes(body);
  const { index, checkpointFen } = body;
  const node = nodes[index];
  if (!checkpoints.includes(index) || !node || !nodes[index + 1] || node.fen !== checkpointFen ||
      node.position().status() !== 'ongoing') throw Error('Invalid variation checkpoint.');
  const { deepSearch } = await import(new URL('stockfish.mjs', modules).href);
  const { score, engineName } = await deepSearch(game, node, signal, progress);
  signal.throwIfAborted();
  const pos = node.position();
  if (!score.pv.length) throw Error('Invalid move.');
  for (const san of score.pv) {
    const move = pos.parseSan(san);
    if (!move || pos.san(move) !== san) throw Error('Invalid move.');
    pos.makeMove(move);
  }
  return { index, fen: node.fen, engine: engineName, score };
}

export async function verifyVariation(body: VariationRequest, signal: AbortSignal): Promise<VariationCheck[]> {
  const { game, nodes } = variationNodes(body);
  const { bestReply, compareMoves } = await import(new URL('stockfish.mjs', modules).href);
  const checks: VariationCheck[] = [];
  for (const index of checkpoints) {
    if (index >= body.line.length) break;
    signal.throwIfAborted();
    const current = nodes[index];
    const pos = current.position();
    const original = nodes[index + 1];
    const best: Score = await bestReply(game, current, signal);
    const selected = pos.parseSan(best.pv[0]);
    if (!selected || !pos.legalMoves().includes(selected)) throw Error('Invalid move.');
    const changed = selected !== original.move;
    const scores: Score[] = changed
      ? await compareMoves(game, current, [original.move, selected], () => {}, false, signal)
      : [best];
    if (changed && (scores.length !== 2 || scores[0].pv[0] !== original.san || scores[1].pv[0] !== best.pv[0]))
      throw Error('Board mismatch.');
    checks.push({ index, fen: current.fen, original: original.san, changed, scores });
    if (changed) break;
  }
  return checks;
}

export async function guidedPosition(body: { start: string; moves: string[]; fen: string; pgn: string; mode: 'plans' | 'dialog' },
    language: string, signal: AbortSignal) {
  const { positionPlans, guidedMove } = await import(new URL('guided.mjs', modules).href);
  const { game, node } = checkedPosition(body);
  if (body.mode === 'plans') return positionPlans(game, node, language, signal);
  if (body.mode !== 'dialog' || !node.parent) throw Error('Invalid move.');
  const parsed = parseGames(body.pgn);
  if (parsed.length !== 1 || parsed[0].error) throw Error('Invalid game.');
  const original = parsed[0].game;
  let selected = original.root;
  for (const san of body.moves) {
    const child = selected.children.find(n => n.san === san);
    if (!child) throw Error('The game has changed.');
    selected = child;
  }
  if (original.startFen !== game.startFen || selected.fen !== node.fen) throw Error('The game has changed.');
  // The timeline must follow the selected branch. Only the parsed working copy is reordered.
  if (!selected.isMainline()) original.makeMainline(selected);
  return guidedMove(original, selected, language, signal);
}

export function trainingPosition(body: { start: string; moves: string[]; fen: string; pgn: string }) {
  const { node } = checkedPosition(body);
  const [parsed] = parseGames(body.pgn);
  if (!parsed || parsed.error || parsed.game.startFen !== body.start) throw Error('Invalid game.');
  const pos = node.position();
  const { White, Black } = parsed.game.headers;
  return { fen: node.fen, title: White + ' – ' + Black, side: pos.turn === 0 ? 'Weiß' : 'Schwarz',
    label: pos.fullmove + (pos.turn === 0 ? '.' : '…') };
}

export async function inspect(lib: Library, body: { start: string; moves: string[]; fen: string; task: StudyTask },
    signal: AbortSignal, publish?: (data: StudyResult) => void): Promise<StudyResult> {
  const { fen, task } = body;
  const { game, node } = checkedPosition(body);
  if (task === 'syzygy') return syzygy(lib, node, signal);
  if (node.position().status() !== 'ongoing') throw Error('Game over.');
  const { currentCandidates, deepSearch, compareDefenses, bestReply } = await import(new URL('stockfish.mjs', modules).href);
  const { displayScore, displayMove } = await import(new URL('displayAnalysis.mjs', modules).href);
  const scores: Score[] = [];
  if (task === 'reply') {
    scores.push(await bestReply(game, node, signal));
  } else if (task === 'deep') {
    scores.push((await deepSearch(game, node, signal)).score);
  } else if (task === 'candidates') {
    await currentCandidates(game, node, signal, (batch: Score[]) => {
      scores.splice(0, scores.length, ...batch);
      if (publish && !signal.aborted) {
        publish({ fen, lines: batch.map(score => ({
          moves: score.pv, depth: score.depth, evaluation: displayScore(score, lib.settings.language),
        })) });
      }
    });
  } else if (task === 'sacrifice' && node.parent) {
    const { offers } = await import(new URL('offers.mjs', modules).href);
    const { defense, acceptance } = await compareDefenses(game, node, offers(node), signal);
    scores.push(defense);
    if (acceptance) scores.push(acceptance);
  } else throw Error('Invalid task.');
  const lang = lib.settings.language;
  const render = (language: string) => {
    const lines = scores.map(score => {
      const moves = score.pv;
      const evaluation = displayScore(score, language);
      const first = node.position().parseSan(moves[0]);
      const child = game.addMove(node, first);
      const explanation = displayMove(child, language).comment;
      return { evaluation, depth: score.depth, moves, explanation };
    });
    return { fen, lines };
  };
  const translations = Object.fromEntries(['de', 'en', 'el'].map(language => [language, render(language)]));
  return { ...(translations[lang] ?? translations.en), translations };
}
