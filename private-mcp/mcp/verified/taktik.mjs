import { budgets, limits } from './bewertungsregeln.mjs';
import { chess } from './schach.mjs';
import { deepSearch, scoreText, german } from './stockfish.mjs';
import { consequence, exchangeGain, replay, lineText } from './motive.mjs';

const { PAWN, KING, F_CAPTURE, F_EP, moveTo, pieceType } = chess;
const limit = 3;
const duration = budgets.deep;

function offer(node) {
  const pos = node.position();
  const target = moveTo(node.move);
  const piece = pieceType(pos.board[target]);
  if (piece <= PAWN || piece === KING || node.move & F_EP) return;
  const captures = pos.legalMoves().filter(m => m & F_CAPTURE && moveTo(m) === target);
  if (!captures.length || exchangeGain(pos, target) <= 0) return;
  return { captures };
}

function candidate(node, before, after) {
  if (after.terminal || node.parent.position().legalMoves().length <= 1 || !after.pv.length ||
      before.type === 'mate' || after.type === 'mate') return;
  const line = replay(node.parent, [node.san, ...after.pv]);
  const offered = offer(node);
  const swing = Math.abs(before.value - after.value);
  const checks = line.slice(0, 8).filter(step => step.check).length;
  const proof = consequence(node.parent, line);
  const last = line.at(-1);
  const pending = proof?.unresolved || (last.check && !last.mate);
  const sharp = swing >= 100 && (pending || checks >= 2 || line[1]?.victim);
  const sacrifice = offered && (line[0].check || line[0].victim || checks >= 2 ||
    swing >= limits.comment || line[1]?.to === offered.target);
  if (!sacrifice && !sharp && checks < 3) return;
  const priority = sacrifice ? (line[0].check ? 400 : 300) + (checks >= 2 ? 30 : 0) +
    (before.pv[0] === node.san ? 20 : 0) : sharp ? 200 : 100;
  const reason = sacrifice ? 'Figur angeboten' : pending ? 'Offene taktische Folge' :
    checks >= 3 ? 'Schachserie' : 'Taktischer Bewertungswechsel';
  return { ply: node.ply, priority, swing, reason };
}

export function tacticalPlan(game, scores) {
  const candidates = game.mainline().map((node, i) => candidate(node, scores[i], scores[i + 1])).filter(Boolean);
  candidates.sort((a, b) => b.priority - a.priority || b.swing - a.swing || a.ply - b.ply);
  const chosen = [];
  for (const item of candidates) {
    // Neighbouring half moves often describe the same combination.
    if (chosen.some(old => Math.abs(old.ply - item.ply) <= 1)) continue;
    chosen.push({ ply: item.ply, reason: item.reason });
    if (chosen.length === limit) break;
  }
  return chosen.sort((a,b) => a.ply - b.ply);
}

async function search(game, node, engine, allowed, signal) {
  const start = performance.now();
  const result = await deepSearch(game, node, signal, undefined, allowed);
  if (result.engineName !== engine) throw Error('Die Stockfish-Version hat sich während der Taktikprüfung geändert.');
  if (!result.score.pv.length) throw Error('Die Taktikprüfung lieferte keine Zugfolge.');
  replay(node, result.score.pv);
  return { ...result.score, elapsed: Math.round(performance.now() - start), ms: duration };
}

function replyTask(node, after, deep) {
  const offered = offer(node);
  if (!offered) return;
  const pos = node.position();
  const first = deep.pv[0] === node.san ? deep.pv[1] : after.pv[0];
  const played = first && pos.parseSan(first);
  if (offered.captures.includes(played)) {
    const other = pos.legalMoves().filter(move => !offered.captures.includes(move));
    if (other.length && pos.inCheck()) return { kind: 'Abwehr ohne Annahme', moves: other };
    return;
  }
  return { kind: 'Annahme', moves: offered.captures };
}

export async function deepenTactics(game, engine, progress, state = {}, signal) {
  const nodes = game.mainline();
  state.plan ??= tacticalPlan(game, engine.scores);
  state.results ??= [];
  if (state.results.length < state.plan.length)
    progress('Taktikprüfung', state.results.length, state.plan.length);
  for (const item of state.plan.slice(state.results.length)) {
    const node = nodes[item.ply - 1];
    const after = engine.scores[item.ply];
    const deep = await search(game, node.parent, engine.engineName, undefined, signal);
    const task = replyTask(node, after, deep);
    const result = { ...item, deep };
    if (task) result.reply = { kind: task.kind, score: await search(game, node, engine.engineName, task.moves, signal) };
    state.results.push(result);
    progress('Taktikprüfung', state.results.length, state.plan.length);
  }
  return state.results;
}

export function validateTactics(game, engine, state) {
  const invalid = () => Error('Ungültiger Stand der Taktikprüfung.');
  if (!engine || !Array.isArray(state.plan) || !Array.isArray(state.results) ||
      state.results.length > state.plan.length || engine.scores.length !== game.mainline().length + 1 ||
      JSON.stringify(state.plan) !== JSON.stringify(tacticalPlan(game, engine.scores))) throw invalid();
  const valid = (node, score) => {
    if (!score || !['cp', 'mate'].includes(score.type) || !Number.isSafeInteger(score.value) ||
        !Number.isSafeInteger(score.depth) || score.ms !== duration || !Array.isArray(score.pv) ||
        !score.pv.length || score.pv.length > 20) throw invalid();
    return replay(node, score.pv);
  };
  for (const [i, result] of state.results.entries()) {
    if (result.ply !== state.plan[i].ply || result.reason !== state.plan[i].reason) throw invalid();
    const node = game.mainline()[result.ply - 1];
    valid(node.parent, result.deep);
    const task = replyTask(node, engine.scores[result.ply], result.deep);
    if (task?.kind !== result.reply?.kind) throw invalid();
    if (task && !task.moves.includes(valid(node, result.reply.score)[0].move)) throw invalid();
  }
}

// Keep the full searches in the evidence file. The replay ends at the move
// that proves the stated consequence, even if the engine searched further.
function section(node, sans) {
  const full = replay(node, sans);
  const proof = consequence(node, full);
  const queen = full.findIndex(step => step.victim === chess.QUEEN);
  const decisive = queen >= 0 ? queen + 1 : proof?.priority >= 11 ? proof.length :
    Math.max(4, Math.min(8, proof?.length ?? 0));
  const line = full.slice(0, decisive);
  const last = line.at(-1);
  const end = chess.Position.fromFen(last.fen);
  const open = !last.mate && (last.check || (last.victim && exchangeGain(end, last.to) > 0) ||
    proof?.unresolved || proof?.length > line.length);
  let detail = '';
  if (queen >= 0) {
    const capture = line[queen];
    const pos = queen ? chess.Position.fromFen(line[queen - 1].fen) : node.position();
    const label = pos.fullmove + (pos.turn === chess.WHITE ? '.' : '…') + german(pos.san(capture.move));
    detail = 'Mit ' + label + ' fällt die ' + (capture.color === chess.WHITE ? 'schwarze' : 'weiße') + ' Dame.';
  }
  if (open) detail = [detail, 'Die Materialfolge bleibt offen.'].filter(Boolean).join(' ');
  else if (!detail && proof && !proof.exchange) detail = proof.text;
  return { line, detail };
}

const titles = {
  reply: 'Geprüfte Antwort', short: 'Kurze Antwort', accept: 'Annahme', decline: 'Abwehr ohne Annahme'
};

export function tacticalDefenses(node, result, after) {
  const { deep, reply } = result;
  const matches = deep.pv[0] === node.san;
  const lines = [];
  if (matches && deep.pv.length > 1) {
    const sans = deep.pv.slice(1);
    const first = node.position().parseSan(sans[0]);
    const offered = offer(node);
    const kind = !offered ? 'reply' : offered.captures.includes(first) ? 'accept' : 'decline';
    lines.push({ kind, ...section(node, sans) });
  } else if (reply && after.length) {
    lines.push({ kind: 'short', ...section(node, after) });
  }
  if (reply) {
    const kind = reply.kind === 'Annahme' ? 'accept' : 'decline';
    const branch = { kind, ...section(node, reply.score.pv) };
    if (!lines.some(item => item.line[0].move === branch.line[0].move)) lines.push(branch);
  }
  return lines;
}

// A PGN cannot have an alternative to a nonexistent next move. Keep a small
// SAN record on the played move so a finished game can still be replayed.
export function defenseTag({ kind, line }) {
  return '[%abwehr ' + kind + ' ' + line.map(step => step.san).join(' ') + ']';
}

const defensePattern = /\[%abwehr (reply|short|accept|decline) ([^\]]{1,160})\]/g;

export function plainComment(text) {
  return text.replace(defensePattern, '').trim();
}

export function readDefenses(node, evidence) {
  const lines = [];
  for (const [, kind, text] of node.comment.matchAll(defensePattern)) {
    const sans = text.split(' ');
    if (sans.length > 20 || sans.some(san => !san)) continue;
    try {
      const line = replay(node, sans);
      const offered = offer(node);
      const takes = offered?.captures.includes(line[0].move);
      if (kind === 'accept' && !takes || kind === 'decline' && (!offered || takes)) continue;
      if (!lines.some(item => item.line[0].move === line[0].move))
        lines.push({ kind, line, detail: section(node, sans).detail });
    } catch { /* A foreign or damaged tag must never make the game unplayable. */ }
  }
  if (!lines.length && evidence?.tactical) {
    return tacticalDefenses(node, evidence.tactical, evidence.after);
  }
  return lines;
}

export function defenseTitle(kind) {
  return titles[kind];
}

function continuation({ line, detail }, source) {
  return [source + ' ' + lineText(line, line.length) + '.', detail].filter(Boolean).join(' ');
}

export function tacticalComment(row, result) {
  const { node, before, after, label } = row;
  const { deep, reply } = result;
  const matches = deep.pv[0] === node.san;
  const value = ' aus weißer Sicht';
  const lines = [
    'Kurze Prüfung vor ' + label + ' ' + scoreText(before) + ', danach ' + scoreText(after) + value + '.',
    'Vertiefung vor dem Zug (10 s, Tiefe ' + deep.depth + ') ' + scoreText(deep) + value + '.'
  ];
  const defenses = tacticalDefenses(node, result, after.pv);
  if (matches) {
    lines.push('Stockfish bevorzugt ' + label + '.');
    if (deep.pv.length > 1) lines.push(continuation(defenses[0], defenseTitle(defenses[0].kind)));
  } else {
    lines.push(continuation(section(node.parent, deep.pv), 'Stockfish bevorzugt'));
    lines.push(continuation(section(node, after.pv), 'Kurze Antwort nach ' + label));
  }
  if (reply) {
    const s = reply.score;
    lines.push(continuation(section(node, s.pv), reply.kind + ' (10 s, Tiefe ' + s.depth + ', ' + scoreText(s) + value + ')'));
  }
  return lines.join(' ');
}
