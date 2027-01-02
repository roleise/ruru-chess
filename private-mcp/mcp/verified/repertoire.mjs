import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { chess } from './schach.mjs';
import { Game } from '../../src/core/game.ts';
import { createHash } from 'node:crypto';
import { german } from './stockfish.mjs';
import { identity } from './duplikate.mjs';
import { phase } from './momente.mjs';

const digest = value => createHash('sha256').update(value).digest('hex');
const label = (game, node) => node.moveNumber(game.startFullmove, game.startTurn) +
  (node.whiteMoved(game.startTurn) ? '.' : '…') + german(node.san);
const limit = 40;
export const positionKey = fen => fen.split(' ').slice(0, 4).join(' ');
const fileFor = (root, program) => join(root, '.Eröffnungsfolgen-' + program + '.json');
const player = (game, side) => game.headers[side === 'Weiß' ? 'White' : 'Black'];
const signature = (owner, side, node) => JSON.stringify([identity(owner), side, node.ply,
  positionKey(node.parent.fen), node.move]);

// Only deliberately selected prefixes of games from the normal starting position qualify.
export function openingPrefix(game) {
  if (game.startFen !== chess.START_FEN) return [];
  const nodes = [], seen = new Set([positionKey(game.startFen)]);
  for (const node of game.mainline()) {
    const next = positionKey(node.fen);
    if (nodes.length === limit || seen.has(next) || phase(node.parent.position(), node.ply) === 'Endspiel' ||
        phase(node.position(), node.ply + 1) === 'Endspiel') break;
    seen.add(next);
    nodes.push(node);
  }
  return nodes;
}

export function prepareLine(hit, source) {
  const { game } = hit;
  const nodes = openingPrefix(game);
  if (!nodes.length) throw Error('Für diese Partie ist keine Eröffnungsfolge aus der Grundstellung verfügbar.');
  const owner = player(game, source.side);
  return { id: randomUUID(), game, nodes, owner, side: source.side, title: source.title,
    source: hit.source, key: source.key };
}

export function lineChoice(line) {
  return { id: line.id, title: line.title, owner: line.owner, side: line.side, source: line.source,
    moves: line.nodes.map(node => node.san) };
}

function record(line, ply) {
  if (!Number.isSafeInteger(ply) || ply < 1 || ply > line.nodes.length)
    throw Error('Bitte den letzten Halbzug der Eröffnungsfolge auswählen.');
  const path = line.nodes.slice(0, ply).map(node => node.parent.position().moveToUci(node.move));
  const { owner, side, title, source, key } = line;
  return { id: digest(JSON.stringify([identity(owner), side, path])), owner, side, title, source, key, path };
}

function restore(entry) {
  if (!entry || !['Weiß', 'Schwarz'].includes(entry.side) || typeof entry.owner !== 'string' ||
      !identity(entry.owner) || typeof entry.title !== 'string' || typeof entry.source !== 'string' ||
      !Array.isArray(entry.path) || !entry.path.length || entry.path.length > limit)
    throw Error('Ungültige Eröffnungsfolge.');
  const game = new Game(chess.START_FEN);
  let current = game.root;
  for (const uci of entry.path) {
    const pos = current.position();
    const move = pos.legalMoves().find(m => pos.moveToUci(m) === uci);
    if (move === undefined) throw Error('Ungültiger Zug in der Eröffnungsfolge.');
    current = game.addMove(current, move);
  }
  const line = { ...entry, game, nodes: openingPrefix(game) };
  if (line.nodes.length !== entry.path.length || record(line, entry.path.length).id !== entry.id)
    throw Error('Die Eröffnungsfolge stimmt nicht mit ihrem Zugweg überein.');
  return line;
}

function loadRepertoire(root, program) {
  let records = [];
  if (root) {
    try {
      const file = JSON.parse(readFileSync(fileFor(root, program), 'utf8'));
      if (file.program !== program || file.version !== 1 || !Array.isArray(file.records) ||
          digest(JSON.stringify(file.records)) !== file.digest) throw Error('Ungültige Eröffnungsfolgen.');
      records = file.records;
    } catch (error) {
      if (error.code !== 'ENOENT') throw Error('Die gespeicherten Eröffnungsfolgen sind nicht lesbar.');
    }
  }
  const entries = new Map(), owners = new Set();
  const lines = records.map(entry => {
    const line = restore(entry);
    owners.add(JSON.stringify([identity(line.owner), line.side]));
    for (const node of line.nodes) {
      const key = signature(line.owner, line.side, node);
      if (!entries.has(key)) entries.set(key, label(line.game, node));
    }
    return lineChoice(line);
  });
  function ownerSide(game) {
    const matches = ['Weiß', 'Schwarz'].filter(side => owners.has(JSON.stringify([identity(player(game, side)), side])));
    return matches.length === 1 ? matches[0] : undefined;
  }
  return { records, lines, ownerSide, match(game, node, side) {
    if (!side || game.startFen !== chess.START_FEN || node.ply > limit) return;
    const owner = player(game, side);
    const move = entries.get(signature(owner, side, node));
    if (move) return 'Buchfolge · ' + move;
  } };
}

export async function readRepertoire(root, program) {
  return loadRepertoire(root, program);
}

export async function updateRepertoire(root, program, line, ply, removeId) {
  mkdirSync(root, { recursive: true, mode: 0o700 });
  const path = fileFor(root, program);
  // The JSON remains the authoritative file. A per-program SQLite write
  // transaction serializes the whole read-modify-rename across processes.
  const lock = new DatabaseSync(path + '.lock.sqlite', { timeout: 5000 });
  try {
    lock.exec('BEGIN IMMEDIATE');
    const { records } = loadRepertoire(root, program);
    if (line) {
      const item = record(line, ply);
      if (records.some(entry => entry.id === item.id)) throw Error('Diese Eröffnungsfolge ist bereits gespeichert.');
      records.push(item);
    } else {
      const index = records.findIndex(entry => entry.id === removeId);
      if (index < 0) throw Error('Bitte das Eröffnungsbuch neu einlesen.');
      records.splice(index, 1);
    }
    const temp = path + '.' + randomUUID();
    const content = { version: 1, program, records, digest: digest(JSON.stringify(records)) };
    try {
      writeFileSync(temp, JSON.stringify(content), { flag: 'wx', mode: 0o600 });
      renameSync(temp, path);
    } finally { rmSync(temp, { force: true }); }
    const result = loadRepertoire(root, program);
    lock.exec('COMMIT');
    return result;
  } finally {
    if (lock.isTransaction) lock.exec('ROLLBACK');
    lock.close();
  }
}
