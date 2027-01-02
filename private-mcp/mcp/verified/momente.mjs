import { isMistake, ruleText } from './bewertungsregeln.mjs';
import { chess } from './schach.mjs';
import { german } from './stockfish.mjs';

export const asksForMoments = text => /^(?:bitte\s+)?(?:(?:zeig\w*|find\w*|nenn\w*|liste|was sind|welche (?:waren|sind))\s+)?(?:mir\s+)?(?:die\s+)?(?:(?:3|drei)\s+)?(?:kritisch\w* (?:momente|stellungen|züge)|wichtigst\w* (?:entscheidungen|momente|züge)|größt\w* (?:fehler|bewertungsverluste)|bewertungsverlauf)\b/i.test(text);

export function score(text, whiteMoved) {
  if (/^[+-]?\d+(?:[.,]\d+)?$/.test(text)) {
    const cp = Math.round(Number(text.replace(',', '.')) * 100);
    return Number.isSafeInteger(cp) ? { cp, text: (cp > 0 ? '+' : '') + (cp / 100).toFixed(2).replace('.', ',') } : null;
  }
  if (!/^#[-+]?\d+$/.test(text)) return null;
  const mate = Number(text.slice(1));
  const winner = mate === 0 ? (whiteMoved ? 1 : -1) : Math.sign(mate);
  return { winner, text: 'Matt für ' + (winner === 1 ? 'Weiß' : 'Schwarz') +
    (mate ? ' in ' + Math.abs(mate) : '') };
}

// Empirische Lichess-Kurve für die Enginebewertung aus Sicht der ziehenden Seite.
export function winChance(score, mover) {
  if (score.winner) return score.winner === mover ? 100 : 0;
  const cp = Math.max(-1000, Math.min(1000, score.cp * mover));
  return 100 / (1 + Math.exp(-0.00368208 * cp));
}

// The preview and the analysis boards use the same white-perspective curve as the error profile.
export function boardEvaluation(value) {
  if (!value) return null;
  return { white: winChance(value, 1), black: winChance(value, -1), mate: value.winner ?? null, text: value.text };
}

export function nodeEvaluation(game, node) {
  const whiteMoved = node.parent ? node.whiteMoved(game.startTurn) : !game.startTurn;
  const value = score(node.evalText, whiteMoved);
  if (!value && node.san?.endsWith('#') && node.position().isCheckmate())
    return boardEvaluation(score('#0', whiteMoved));
  return boardEvaluation(value);
}

export function engineEvaluation(value) {
  if (value?.type === 'cp' && Number.isSafeInteger(value.value))
    return boardEvaluation(score(String(value.value / 100), false));
  if (value?.type === 'mate' && Number.isSafeInteger(value.value) && value.value !== 0)
    return boardEvaluation(score('#' + value.value, false));
  return null;
}

export function criticalMoments(points, side, order = 'chance') {
  const rank = point => order === 'pawns' ? point.loss ?? Infinity : point.chanceLoss;
  return points.filter(point => point.reason && (!side || point.side === side) && rank(point) > 0)
    .sort((a, b) => rank(b) - rank(a) || a.ply - b.ply)
    .slice(0, 3);
}

export function timeline(game) {
  const points = [];
  let previous = score(game.root.evalText, !game.startTurn);
  for (const node of game.mainline()) {
    const white = node.whiteMoved(game.startTurn);
    const current = score(node.evalText, white);
    const label = node.moveNumber(game.startFullmove, game.startTurn) + (white ? '.' : '…') + german(node.san);
    const point = { ply: node.ply, label, side: white ? 'Weiß' : 'Schwarz', value: current?.cp != null ? current.cp / 100 : null,
      mate: current?.winner ?? null, evaluation: current?.text ?? 'Keine Bewertung' };
    if (previous && current) {
      const mover = white ? 1 : -1;
      const loss = (previous.cp - current.cp) * mover;
      const missedMate = previous.winner === mover && current.winner !== mover;
      const allowedMate = current.winner === -mover && previous.winner !== -mover;
      if ((loss > 0 || missedMate || allowedMate) && node.parent.position().legalMoves().length > 1) {
        point.before = previous.text;
        point.missedMate = missedMate;
        point.allowedMate = allowedMate;
        point.beforeChance = winChance(previous, mover);
        point.afterChance = winChance(current, mover);
        point.chanceLoss = point.beforeChance - point.afterChance;
        point.beforeFen = node.parent.fen;
        point.loss = missedMate || allowedMate ? null : loss;
        point.reason = missedMate && allowedMate ? 'Mattchance verloren und Matt zugelassen' :
          missedMate ? 'Mattchance verloren' : allowedMate ? 'Matt zugelassen' :
          (loss / 100).toFixed(2).replace('.', ',') + ' Verlust für ' + (white ? 'Weiß' : 'Schwarz');
      }
    }
    points.push(point);
    previous = current;
  }
  return { points, moments: criticalMoments(points), pawnMoments: criticalMoments(points, undefined, 'pawns') };
}

export function phase(pos, ply, standardStart = true, bookMove = false) {
  const score = [0,0];
  const values = [0,0,3,3,5,9,0];
  let queen = false;
  for (const piece of pos.board) {
    if (!piece) continue;
    const type = chess.pieceType(piece);
    score[chess.pieceColor(piece)] += values[type];
    if (type === chess.QUEEN) queen = true;
  }
  const total = score[0] + score[1];
  if (total <= 18 || Math.min(...score) <= 6 || (!queen && total <= 26)) return 'Endspiel';
  if (standardStart && (bookMove || (ply <= 16 && Math.min(...score) >= 20))) return 'Eröffnung';
  return 'Mittelspiel';
}

export function phaseForMove(game, node, repertoire, playerSide) {
  const standardStart = game.startFen === chess.START_FEN;
  const bookMove = standardStart && repertoire?.match(game, node, playerSide);
  const stage = phase(node.parent.position(), node.ply, standardStart, bookMove);
  return { phase: stage, bookMove: stage === 'Eröffnung' ? bookMove || undefined : undefined };
}

export function phaseRows(game, points, repertoire, playerSide) {
  const nodes = game.mainline();
  const standardStart = game.startFen === chess.START_FEN;
  const owner = playerSide ?? repertoire?.ownerSide(game);
  return nodes.map((node, i) => {
    const stage = phaseForMove(game, node, repertoire, owner);
    const point = { ...points[i], standardStart, ...stage };
    const before = score(node.parent.evalText, !node.whiteMoved(game.startTurn));
    const after = score(node.evalText, node.whiteMoved(game.startTurn));
    const pos = node.parent.position();
    const forced = pos.legalMoves().length === 1;
    const rated = !!before && !!after && !forced;
    const error = rated && isMistake(point);
    return { node, point, before, after, forced, rated, error, ...stage };
  });
}

export function showMoments(draft, dialog, order = 'chance') {
  if (!draft) throw Error('Bitte zuerst „Letzte Vorschau“ öffnen oder die Partie analysieren.');
  const moments = criticalMoments(draft.timeline.points, undefined, order);
  if (!moments.length) {
    dialog.print('In der Vorschau ist kein Bewertungsverlust zwischen zwei bewerteten Stellungen erkennbar.');
    return;
  }
  const format = value => value.toFixed(2).replace('.', ',');
  const entries = moments.map((m,i) => (i + 1) + '. ' + m.label + ' · Halbzug ' + m.ply +
    ' · ' + m.before + ' → ' + m.evaluation + '\n' + m.reason +
    '\nGewinnchance für ' + m.side + ' · ' + format(m.beforeChance) + ' % → ' + format(m.afterChance) +
    ' % · −' + format(m.chanceLoss) + ' Prozentpunkte\n' + draft.game.mainline()[m.ply - 1].comment);
  const metric = order === 'pawns' ? 'Bewertungsverlust' : 'Verlust an Gewinnchance';
  dialog.print('Kritische Momente · ' + draft.title + '\nSortiert nach ' + metric +
    ' · Bewertungen aus weißer Sicht\n' + ruleText.moments + '\n\n' + entries.join('\n\n'));
  dialog.jump?.(moments[0].ply);
  return draft.game.mainline()[moments[0].ply - 1];
}
