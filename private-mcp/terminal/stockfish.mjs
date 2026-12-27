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

export async function evaluate(game, progress) {
  const nodes = [game.root, ...game.mainline()];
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
  async function position(index, ms) {
    const pos = nodes[index].position();
    if (!pos.legalMoves().length) {
      const mate = pos.status() === 'checkmate';
      return { type: mate ? 'mate' : 'cp', value: 0, terminal: mate ? 'Matt' : 'Patt', pv: [] };
    }
    // Der Zugverlauf ist für Wiederholung und Remisregeln relevant.
    const history = nodes.slice(1, index + 1).map(node => node.parent.position().moveToUci(node.move));
    send('position fen ' + game.startFen + (history.length ? ' moves ' + history.join(' ') : ''));
    send('go movetime ' + ms);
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
    if (!info) throw Error('Keine eindeutige Stockfish-Bewertung für Stellung ' + index);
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
    const scores = [];
    for (let i = 0; i < nodes.length; i++) {
      scores.push(await position(i, 400));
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
      scores[i] = await position(i, 1500);
      progress('Vertiefung', ++checked, critical.size);
    }
    return { scores, engineName, rechecked: critical.size };
  } finally {
    if (!engine.stdin.destroyed) engine.stdin.end('quit\n');
    reader.close();
    engine.kill();
  }
}

