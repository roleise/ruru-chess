import { readPgn } from './schach.mjs';
import { timeline, phaseRows } from './momente.mjs';
import { classify } from './fehlerprofil.mjs';
import { replay, replayOrigin } from './motive.mjs';
import { deepSearch } from './stockfish.mjs';
import { readRecord } from './brettnachweise.mjs';
import { identity, position } from './duplikate.mjs';
import { createHash } from 'node:crypto';

const digest = value => createHash('sha256').update(value).digest('hex');
export const gameKey = game => JSON.stringify([
  ['White', 'Black', 'Date', 'Event', 'Round'].map(name => identity(game.headers[name] || '?')),
  position(game), game.mainline().map(node => node.move)
]);

// Only an exact PGN and verified, replayable positions qualify as evidence.
export function draft(text, source, records) {
  const game = readPgn(text);
  const nodes = game.mainline();
  if (!nodes.every(node => node.evalText)) return;
  const evidence = new Map();
  if (records) {
    for (const record of records) {
      if (evidence.has(record.ply)) throw Error('Duplicate board proof.');
      evidence.set(record.ply, readRecord({ game }, record));
    }
  }
  const { White, Black, Date } = game.headers;
  return { game, key: gameKey(game), source, evidence, title: [White, Black].join(' – ') + ' · ' + Date };
}

function proofKey(key, node) {
  return digest(JSON.stringify([key, node.ply, node.parent.fen, node.fen, replayOrigin(node.parent)]));
}

export async function proveMate(drafts, entry, signal) {
  const match = drafts.find(d => d && digest(d.key) === entry.gameId);
  const node = match?.game.mainline()[entry.ply - 1];
  if (!node || node.parent.fen !== entry.fen || node.san !== entry.original) throw Error('The game has changed.');
  const result = await deepSearch(match.game, node.parent, signal);
  const line = replay(node.parent, result.score.pv);
  const last = line.at(-1);
  if (!last?.mate || last.color !== node.parent.position().turn || line[0].move === node.move)
    throw Error('No complete mating line found.');
  return { id: proofKey(match.key, node), pv: result.score.pv, engine: result.engineName, ms: result.score.ms };
}

export function buildPersonalProfile(drafts, aliases, supplements = new Map(), repertoire) {
  const names = new Set(aliases.map(identity).filter(Boolean));
  const players = new Map(), games = new Map(), stages = new Map();
  for (const d of drafts) {
    if (!d || games.has(d.key)) continue;
    games.set(d.key, d);
    for (const name of [d.game.headers.White, d.game.headers.Black]) {
      if (name && name !== '?') players.set(identity(name), name);
    }
  }
  for (const side of ['Weiß', 'Schwarz']) for (const phase of ['Eröffnung', 'Mittelspiel', 'Endspiel']) {
    stages.set(side + phase, { side, phase, games: 0, rated: 0, errors: 0 });
  }
  const entries = [];
  let count = 0;
  let proven = 0;
  for (const { game, title, source, key, evidence } of games.values()) {
    const white = names.has(identity(game.headers.White)), black = names.has(identity(game.headers.Black));
    if (white === black) continue;
    count++;
    if (evidence.size) proven++;
    const color = white ? 'Weiß' : 'Schwarz';
    const used = new Set();
    for (const row of phaseRows(game, timeline(game).points, repertoire, color)) {
      const { node, point, phase } = row;
      if (point.side !== color) continue;
      const stage = stages.get(color + phase);
      if (!used.has(phase)) {
        used.add(phase);
        stage.games++;
      }
      if (!row.rated) continue;
      stage.rated++;
      if (!point.reason || node.parent.fen !== point.beforeFen) continue;
      if (row.error) stage.errors++;
      const extra = supplements.get(proofKey(key, node));
      let saved = evidence.get(node.ply);
      if (extra && point.missedMate) {
        const last = replay(node.parent, extra.pv).at(-1);
        if (!last?.mate || last.color !== node.parent.position().turn) throw Error('Invalid mating proof.');
        saved = { ...saved, before: extra.pv, beforeSource: extra.engine + ' · ' + extra.ms + ' ms' };
      }
      const findings = classify(node, point, saved);
      for (const finding of findings) {
        if (!row.error && !finding.chance) continue;
        entries.push({
          id: digest(JSON.stringify([key, node.ply, finding.motif, finding.fields])),
          gameId: digest(key), title, label: point.label, fen: point.beforeFen, side: color, ply: node.ply,
          before: point.before, after: point.evaluation, loss: point.chanceLoss, phase,
          error: row.error, original: node.san, origin: source, canVerify: !!point.missedMate && !finding.chance, ...finding
        });
      }
    }
  }
  entries.sort((a,b) => b.loss - a.loss || a.ply - b.ply);
  return { count, proven, entries, phases: [...stages.values()],
    players: [...players.values()].sort((a,b) => a.localeCompare(b, 'de')) };
}
