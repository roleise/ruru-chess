import { budgets, limits } from './bewertungsregeln.mjs';
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { chess } from './schach.mjs';

export const german = san => san.replace(/^[QRBNK]|(?<==)[QRBN]/g,
  piece => ({ Q: 'D', R: 'T', B: 'L', N: 'S', K: 'K' })[piece]);

export function scoreText(score) {
  if (score.type === 'mate') return score.value > 0 ? 'Matt für Weiß in ' + score.value :
    score.value < 0 ? 'Matt für Schwarz in ' + Math.abs(score.value) : 'Matt';
  return (score.value > 0 ? '+' : '') + (score.value / 100).toFixed(2).replace('.', ',');
}

// Only publish a complete set of exact scores from one iteration.
// A shorter PV is complete as received. Never attach an older continuation
// to the score and depth of this iteration.
export function collectCandidates(count, publish) {
  let depth = 0;
  const ranks = new Map();
  return info => {
    const rank = Number(info.match(/\bmultipv (\d+)\b/)?.[1]);
    const current = Number(info.match(/^info depth (\d+)\b/)?.[1]);
    if (!Number.isSafeInteger(rank) || rank < 1 || rank > count ||
        !Number.isSafeInteger(current) || current <= depth) return;
    if (rank === 1) ranks.clear();
    if (rank !== ranks.size + 1 || (rank > 1 && ranks.get(1).depth !== current)) return;
    const score = info.match(/\bscore (cp|mate) (-?\d+)\b/);
    const pv = info.split(' pv ')[1]?.trim().split(/\s+/);
    if (!score || !pv?.length || /\b(upperbound|lowerbound)\b/.test(info) ||
        !pv.every(move => /^[a-h][1-8][a-h][1-8][qrbn]?$/.test(move))) return;
    ranks.set(rank, { depth: current, type: score[1], value: Number(score[2]), pv });
    if (ranks.size !== count) return;
    const batch = [...ranks.values()];
    if (new Set(batch.map(item => item.pv[0])).size !== count) return;
    depth = current;
    publish(batch);
  };
}

export const enginePath = process.env.RURU_STOCKFISH || (process.platform === 'darwin' ? '/opt/homebrew/bin/stockfish' : 'stockfish');
export const proofSettings = { ms: budgets.standard, threads: 1, hashMB: 32, multiPV: 1, limit: 10, perspective: 'white' };

export function closeScores(a, b) {
  return a.type === 'cp' && b.type === 'cp' && Math.abs(a.value - b.value) < limits.close;
}

async function withStockfish(run, { signal, onDepth, limit = proofSettings.limit, multiPV = proofSettings.multiPV, onPair } = {}) {
  signal?.throwIfAborted();
  const engine = spawn(enginePath, [], { stdio: ['pipe', 'pipe', 'inherit'] });
  const closed = new Promise(resolve => engine.once('close', resolve));
  const reader = createInterface({ input: engine.stdout });
  const lines = reader[Symbol.asyncIterator]();
  const abort = () => engine.kill();
  signal?.addEventListener('abort', abort, { once: true });
  let failure;
  engine.on('error', error => { failure = error; reader.close(); });
  engine.stdin.on('error', error => { failure = error; reader.close(); });
  const send = command => engine.stdin.write(command + '\n');
  async function until(stop, consume = () => {}) {
    const timer = setTimeout(() => engine.kill(), 20000);
    try {
      for (;;) {
        const { value, done } = await lines.next();
        signal?.throwIfAborted();
        if (done) throw failure ?? Error('Stockfish vorzeitig beendet.');
        if (value.startsWith(stop)) return value;
        consume(value);
      }
    } finally { clearTimeout(timer); }
  }
  async function position(game, node, ms, candidates, requireBest = false) {
    const pos = node.position();
    if (!pos.legalMoves().length) {
      const mate = pos.status() === 'checkmate';
      return { type: mate ? 'mate' : 'cp', value: 0, terminal: mate ? 'Matt' : 'Patt', ms: 0, pv: [] };
    }
    // Der Zugverlauf ist für Wiederholung und Remisregeln relevant.
    const history = [];
    for (let cursor = node; cursor.parent; cursor = cursor.parent)
      history.unshift(cursor.parent.position().moveToUci(cursor.move));
    const allowed = candidates?.map(move => pos.moveToUci(move));
    if (allowed) {
      const legal = pos.legalMoves();
      if (!allowed.length || !candidates.every(move => legal.includes(move)))
        throw Error('Der Kandidat ist in dieser Stellung nicht legal.');
      send('ucinewgame');
      send('isready');
      await until('readyok');
    }
    send('position fen ' + game.startFen + (history.length ? ' moves ' + history.join(' ') : ''));
    send('go movetime ' + ms + (allowed ? ' searchmoves ' + allowed.join(' ') : ''));
    const readLine = (moves, type, value, depth) => {
      const current = pos.clone();
      const pv = [];
      for (const uci of moves.slice(0, limit)) {
        const move = current.parseUci(uci);
        if (!current.legalMoves().includes(move)) throw Error('Ungültiger Stockfish-Zug ' + uci);
        pv.push(current.san(move));
        current.makeMove(move);
      }
      return { type, value: value * (pos.turn === chess.WHITE ? 1 : -1), depth, ms, pv };
    };
    if (onPair) {
      let received = false;
      const collect = collectCandidates(multiPV, batch => {
        signal.throwIfAborted();
        const scores = batch.map(item => readLine(item.pv, item.type, item.value, item.depth));
        onPair(scores);
        received = true;
      });
      await until('bestmove ', collect);
      if (!received) throw Error('Stockfish hat keine vollständige Suchtiefe geliefert.');
      return;
    }
    let info;
    let lastDepth = 0;
    const byMove = new Map();
    const best = (await until('bestmove ', line => {
      if (/^info depth .* score (cp|mate) -?\d+ .*pv /.test(line) &&
          !/\b(upperbound|lowerbound)\b/.test(line)) {
        info = line;
        if (onDepth) {
          const depth = Number(line.match(/^info depth (\d+)/)[1]);
          if (depth > lastDepth) {
            lastDepth = depth;
            onDepth(depth);
          }
        }
        byMove.set(line.split(' pv ')[1].split(' ')[0], line);
      }
    })).split(' ')[1];
    info = byMove.get(best) ?? (requireBest ? undefined : info);
    if (!info || (allowed && !allowed.includes(best)))
      throw Error('Keine eindeutige Stockfish-Bewertung für Stellung ' + node.ply);
    const [, type, number] = info.match(/\bscore (cp|mate) (-?\d+)/);
    const depth = Number(info.match(/^info depth (\d+)/)[1]);
    const line = info.split(' pv ')[1].trim().split(' ');
    return readLine(line[0] === best ? line : [best], type, Number(number), depth);
  }
  try {
    send('uci');
    const engineName = (await until('id name ')).slice(8);
    await until('uciok');
    send('setoption name Threads value ' + proofSettings.threads);
    send('setoption name Hash value ' + proofSettings.hashMB);
    send('setoption name MultiPV value ' + multiPV);
    send('isready');
    await until('readyok');
    return await run(position, engineName);
  } finally {
    signal?.removeEventListener('abort', abort);
    if (!engine.stdin.destroyed) engine.stdin.end('quit\n');
    reader.close();
    engine.kill();
    await closed;
  }
}

export async function currentCandidates(game, node, signal, onPair) {
  const multiPV = Math.min(2, node.position().legalMoves().length);
  return withStockfish(position => position(game, node, budgets.standard), { signal, multiPV, onPair });
}

export async function evaluate(game, progress, state = { scores: [], checked: 0 }, signal) {
  const nodes = [game.root, ...game.mainline()];
  return withStockfish(async (position, engineName) => {
    if (state.engineName && state.engineName !== engineName)
      throw Error('Die Stockfish-Version hat sich seit der Pause geändert.');
    state.engineName = engineName;
    const scores = state.scores;
    if (scores.length > nodes.length) throw Error('Der gespeicherte Stellungsverlauf ist ungültig.');
    for (let i = scores.length; i < nodes.length; i++) {
      scores.push(await position(game, nodes[i], budgets.initial));
      progress('Stockfish', i + 1, nodes.length);
    }
    // Keep the original list even when the deeper evaluations change the threshold.
    if (!state.critical) {
      const critical = new Set([nodes.length - 1]);
      for (let i = 1; i < scores.length; i++) {
        const a = scores[i - 1], b = scores[i];
        if (a.type !== b.type || (a.type === 'cp' && Math.abs(a.value - b.value) >= limits.recheck)) {
          critical.add(i - 1);
          critical.add(i);
        }
      }
      state.critical = [...critical];
    }
    for (const i of state.critical.slice(state.checked)) {
      scores[i] = await position(game, nodes[i], budgets.standard);
      progress('Vertiefung', ++state.checked, state.critical.length);
    }
    return { scores, engineName, rechecked: state.critical.length };
  }, { signal });
}

export async function deepSearch(game, node, signal, onDepth, candidates) {
  return withStockfish(async (position, engineName) => {
    const score = await position(game, node, budgets.deep, candidates, true);
    return { score, engineName };
  }, { signal, onDepth, limit: 20 });
}

export async function proofSearch(run) {
  return withStockfish((position, name) =>
    run((game, node) => position(game, node, proofSettings.ms, undefined, true), name), proofSettings);
}

export async function bestReply(game, node, signal) {
  return withStockfish(position => position(game, node, proofSettings.ms), { signal });
}

export async function recommendMoves(game, node, alternative, progress, judge = false) {
  return withStockfish(async position => {
    const pos = node.position();
    const legal = pos.legalMoves();
    if (alternative !== undefined && !legal.includes(alternative)) throw Error('Die Alternative ist hier nicht legal.');
    const best = await position(game, node, budgets.standard, undefined, true);
    const move = pos.parseSan(best.pv[0]);
    if (!legal.includes(move)) throw Error('Stockfish hat keinen legalen Vorschlag geliefert.');
    const scores = [best];
    const stage = judge ? 'Zugbeurteilung' : 'Zugempfehlung';
    const single = legal.length === 1 || (judge && move === alternative) ||
      (best.pv[0].endsWith('#') && (alternative === undefined || alternative === move));
    progress(stage, 1, single ? 1 : 2);
    if (single) return scores;
    const other = alternative !== undefined && alternative !== move ? alternative :
      node.children.find(child => child.move !== move && legal.includes(child.move))?.move;
    const choices = other !== undefined ? [other] : legal.filter(candidate => candidate !== move);
    const second = await position(game, node, budgets.standard, choices, true);
    const secondMove = pos.parseSan(second.pv[0]);
    if (!choices.includes(secondMove)) throw Error('Die geprüfte Alternative stimmt nicht mit der Variante überein.');
    scores.push(second);
    progress(stage, 2, 2);
    return scores;
  });
}

export async function compareDefenses(game, node, captures, signal, onDepth) {
  return withStockfish(async (position, engineName) => {
    const defense = await position(game, node, budgets.sacrifice, undefined, true);
    const best = node.position().parseSan(defense.pv[0]);
    const acceptance = !captures.length ? null : captures.includes(best) ? defense :
      await position(game, node, budgets.sacrifice, captures, true);
    return { defense, acceptance, engineName };
  }, { signal, onDepth, limit: 16 });
}

async function scoreCandidates(position, game, start, moves, progress) {
  const scores = [];
  for (const move of moves) {
    const score = await position(game, start, proofSettings.ms, [move], true);
    if (score.pv[0] !== start.position().san(move)) throw Error('Stockfish-Variante beginnt mit einem anderen Zug.');
    scores.push(score);
    progress?.('Zugvergleich', scores.length, moves.length);
  }
  return scores;
}

// Find a second alternative without allowing the played move back into the search.
// Both finalists get their own clean hash and the same budget as a manual comparison.
export async function compareAlternatives(game, node, first, engineName, signal) {
  const start = node.parent;
  const pos = start.position();
  const remaining = pos.legalMoves().filter(m => m !== node.move && m !== first);
  if (!remaining.length || first === node.move || !pos.legalMoves().includes(first))
    throw Error('Für diesen Zug fehlen zwei legale Alternativen.');
  return withStockfish(async (position, name) => {
    if (name !== engineName) throw Error('Die Stockfish-Version hat sich während der Analyse geändert.');
    const other = await position(game, start, proofSettings.ms, remaining, true);
    const second = pos.parseSan(other.pv[0]);
    if (!remaining.includes(second)) throw Error('Ungültiger zweiter Kandidat.');
    return scoreCandidates(position, game, start, [first, second]);
  }, { signal });
}

export async function compareMoves(game, start, candidates, progress, requireAlternative = false, signal) {
  const ms = proofSettings.ms;
  return withStockfish(async position => {
    const moves = [...candidates];
    if (moves.length === 1) {
      const pos = start.position();
      const remaining = pos.legalMoves().filter(m => m !== moves[0]);
      if (requireAlternative && !remaining.length) throw Error('In dieser Stellung gibt es nur einen legalen Zug.');
      const best = await position(game, start, ms, requireAlternative ? remaining : undefined);
      const suggested = pos.parseSan(best.pv[0]);
      if (suggested && suggested !== moves[0]) moves.push(suggested);
    }
    return scoreCandidates(position, game, start, moves, progress);
  }, { signal });
}
