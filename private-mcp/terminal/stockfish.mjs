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

async function withStockfish(run) {
  const engine = spawn('/opt/homebrew/bin/stockfish', [], { stdio: ['pipe', 'pipe', 'inherit'] });
  const reader = createInterface({ input: engine.stdout });
  const lines = reader[Symbol.asyncIterator]();
  let failure;
  engine.on('error', error => { failure = error; reader.close(); });
  engine.stdin.on('error', error => { failure = error; reader.close(); });
  const send = command => engine.stdin.write(command + '\n');
  async function until(stop, consume = () => {}) {
    const timer = setTimeout(() => engine.kill(), 20000);
    try {
      for (;;) {
        const { value, done } = await lines.next();
        if (done) throw failure ?? Error('Stockfish vorzeitig beendet.');
        if (value.startsWith(stop)) return value;
        consume(value);
      }
    } finally { clearTimeout(timer); }
  }
  async function position(game, node, ms, candidates) {
    const pos = node.position();
    if (!pos.legalMoves().length) {
      const mate = pos.status() === 'checkmate';
      return { type: mate ? 'mate' : 'cp', value: 0, terminal: mate ? 'Matt' : 'Patt', pv: [] };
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
    let info;
    const byMove = new Map();
    const best = (await until('bestmove ', line => {
      if (/^info depth .* score (cp|mate) -?\d+ .*pv /.test(line) &&
          !/\b(upperbound|lowerbound)\b/.test(line)) {
        info = line;
        byMove.set(line.split(' pv ')[1].split(' ')[0], line);
      }
    })).split(' ')[1];
    info = byMove.get(best) ?? info;
    if (!info || (allowed && !allowed.includes(best)))
      throw Error('Keine eindeutige Stockfish-Bewertung für Stellung ' + node.ply);
    const [, type, number] = info.match(/\bscore (cp|mate) (-?\d+)/);
    const value = Number(number) * (pos.turn === chess.WHITE ? 1 : -1);
    const depth = Number(info.match(/^info depth (\d+)/)[1]);
    const line = info.split(' pv ')[1].trim().split(' ').slice(0, 10);
    const pv = [];
    for (const uci of line[0] === best ? line : [best]) {
      const move = pos.parseUci(uci);
      if (!pos.legalMoves().includes(move)) throw Error('Ungültiger Stockfish-Zug ' + uci);
      pv.push(pos.san(move));
      pos.makeMove(move);
    }
    return { type, value, depth, pv };
  }
  try {
    send('uci');
    const engineName = (await until('id name ')).slice(8);
    await until('uciok');
    send('setoption name Threads value 1');
    send('setoption name Hash value 32');
    send('setoption name MultiPV value 1');
    send('isready');
    await until('readyok');
    return await run(position, engineName);
  } finally {
    if (!engine.stdin.destroyed) engine.stdin.end('quit\n');
    reader.close();
    engine.kill();
  }
}

export async function evaluate(game, progress) {
  const nodes = [game.root, ...game.mainline()];
  return withStockfish(async (position, engineName) => {
    const scores = [];
    for (let i = 0; i < nodes.length; i++) {
      scores.push(await position(game, nodes[i], 400));
      progress('Stockfish', i + 1, nodes.length);
    }
    const critical = new Set([nodes.length - 1]);
    for (let i = 1; i < scores.length; i++) {
      const a = scores[i - 1], b = scores[i];
      if (a.type !== b.type || (a.type === 'cp' && Math.abs(a.value - b.value) >= 55)) {
        critical.add(i - 1);
        critical.add(i);
      }
    }
    let checked = 0;
    for (const i of critical) {
      scores[i] = await position(game, nodes[i], 1500);
      progress('Vertiefung', ++checked, critical.size);
    }
    return { scores, engineName, rechecked: critical.size };
  });
}

export async function compareMoves(game, start, candidates, progress, requireAlternative = false) {
  const ms = 1500;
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
    const scores = [];
    for (const move of moves) {
      const score = await position(game, start, ms, [move]);
      if (score.pv[0] !== start.position().san(move)) throw Error('Stockfish-Variante beginnt mit einem anderen Zug.');
      scores.push(score);
      progress('Zugvergleich', scores.length, moves.length);
    }
    return scores;
  });
}

