import { createHash } from 'node:crypto';
import { identity } from './duplikate.mjs';
import { linesFor } from './fehlerprofil.mjs';
import { phaseRows, timeline } from './momente.mjs';
import { replay } from './motive.mjs';
import { proofSettings, proofSearch } from './stockfish.mjs';

const digest = value => createHash('sha256').update(value).digest('hex');

function attach(draft, node, record) {
  if (record.fen !== node.fen || !record.engine || !record.pv?.length || record.pv.length > proofSettings.limit)
    throw Error('Invalid board evidence.');
  replay(node, record.pv);
  for (const [ply, key] of [[node.ply, 'after'], [node.ply + 1, 'before']]) {
    const saved = draft.evidence.get(ply) ?? {};
    if (saved[key]?.length) continue;
    saved[key] = record.pv;
    saved[key + 'Source'] = record.engine + ' · ' + proofSettings.ms + ' ms';
    draft.evidence.set(ply, saved);
  }
}

export function prepareProofs(drafts, names, stored) {
  const aliases = new Set(names.map(identity));
  const games = new Map();
  for (const draft of drafts) {
    if (!draft) continue;
    const { game } = draft;
    const white = aliases.has(identity(game.headers.White));
    const black = aliases.has(identity(game.headers.Black));
    if (white === black) continue;
    const id = digest(draft.key);
    if (games.has(id)) continue;
    const nodes = [game.root, ...game.mainline()];
    const key = node => digest(JSON.stringify([id, node.ply, node.fen, proofSettings]));
    for (const node of nodes) {
      const record = stored.get(key(node));
      if (record) attach(draft, node, record);
    }
    const missing = new Map();
    const rows = phaseRows(game, timeline(game).points);
    for (const row of rows) {
      if (row.node.whiteMoved(game.startTurn) !== white) continue;
      const { node } = row;
      const lines = linesFor(node, draft.evidence.get(node.ply));
      const add = position => {
        const name = key(position);
        const previous = missing.get(name);
        missing.set(name, { node: position, key: name, critical: row.error || previous?.critical });
      };
      if (!lines.best.length && !lines.bestPlayed) add(node.parent);
      if (node.position().status() === 'ongoing' && !lines.engine.length) add(node);
    }
    const tasks = [...missing.values()];
    games.set(id, { id, title: draft.title, draft, tasks });
  }
  return games;
}

export async function fillProofs(games, critical, save, paused, onEngine) {
  await proofSearch(async (search, engine) => {
    onEngine?.(engine);
    for (const { draft, tasks } of games) {
      for (const task of tasks) {
        if (paused()) return;
        if (critical && !task.critical) continue;
        const score = await search(draft.game, task.node);
        const record = { fen: task.node.fen, engine, pv: score.pv };
        attach(draft, task.node, record);
        save(task.key, record);
      }
    }
  });
}
