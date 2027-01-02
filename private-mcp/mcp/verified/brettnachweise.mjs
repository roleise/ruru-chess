import { budgets } from './bewertungsregeln.mjs';
import { replay } from './motive.mjs';
import { verifyPair } from './alternativen.mjs';
import { playablePlan } from './planvergleich.mjs';

function verifyLine(node, sans) {
  if (!Array.isArray(sans) || sans.length > 20 || sans.some(s => typeof s !== 'string'))
    throw Error('Ungültiger Brettnachweis.');
  replay(node, sans);
  return sans;
}

export function readRecord(draft, record) {
  const node = draft.game.mainline()[record.ply - 1];
  if (!node || record.before !== node.parent.fen || record.after !== node.fen)
    throw Error('Der Brettnachweis gehört zu einer anderen Stellung.');
  if (record.tactical) {
    if (record.tactical.ply !== record.ply) throw Error('Taktikprüfung gehört zu einem anderen Halbzug.');
    verifyLine(node.parent, record.tactical.deep.pv);
    if (record.tactical.reply) verifyLine(node, record.tactical.reply.score.pv);
  }
  if (record.pair) verifyPair(node, record.pair);
  for (const ms of [record.beforeMs, record.afterMs]) {
    if (ms !== undefined && ![0, budgets.initial, budgets.standard].includes(ms))
      throw Error('Ungültige Suchzeit im Brettnachweis.');
  }
  const evidence = { beforeMs: record.beforeMs, afterMs: record.afterMs,
    before: verifyLine(node.parent, record.beforeLine), after: verifyLine(node, record.afterLine),
    source: record.source, tactical: record.tactical, pair: record.pair };
  return { ...evidence, plan: playablePlan(node, evidence) };
}

export function verifyEvidence(game, rows, engineName) {
  const records = rows.map(({ node, before, after, tactical, pair }) => ({
    ply: node.ply, before: node.parent.fen, after: node.fen, beforeLine: before.pv, afterLine: after.pv,
    beforeMs: before.ms, afterMs: after.ms, source: engineName, tactical, pair
  }));
  validateEvidence(game, records);
  return records;
}

export function validateEvidence(game, records) {
  const nodes = game.mainline();
  if (nodes.length !== records.length) throw Error('Unvollständige Brettnachweise.');
  for (const [index, record] of records.entries()) {
    if (record.ply !== index + 1) throw Error('Falsche Reihenfolge der Brettnachweise.');
    readRecord({ game }, record);
  }
}
