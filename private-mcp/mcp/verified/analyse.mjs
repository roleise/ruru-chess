import { limits } from './bewertungsregeln.mjs';
import { chess, pgn, readPgn } from './schach.mjs';
import { evaluate, german, scoreText } from './stockfish.mjs';
import { motifs, replay, consequence, lineText, pawnPlan, boardEvidence, describeChanges } from './motive.mjs';


import { deepenTactics, tacticalComment, tacticalDefenses, defenseTag, readDefenses } from './taktik.mjs';
import { compareEvidence, developmentPlan } from './vergleichsbefund.mjs';
import { checkAlternatives, jointComment } from './alternativen.mjs';
import { planFor, planPath } from './planvergleich.mjs';

function firstMotif(start, line) {
  if (!line.length) return '';
  const first = line[0];
  return motifs({ move: first.move, parent: start, position: () => chess.Position.fromFen(first.fen) })[0] ?? '';
}

function explainReply(node, line) {
  if (!line.length) return '';
  const first = line[0];
  const motif = firstMotif(node, line);
  if (motif) return 'Als Antwort kommt ' + first.label + ' in Betracht. ' + motif;
  const checks = line.slice(0, 4).filter(m => m.check);
  if (checks.length) {
    return 'Die Gegenwehr beginnt mit ' + lineText(line, 4) + '. ' +
      (checks.length > 1 ? 'Die Schachgebote geben dem Angreifer Zeit für die Fortsetzung.' :
        'Auf das Schach auf ' + chess.squareName(checks[0].to) + ' muss die Gegenseite sofort reagieren.');
  }
  if (first.victim && line[1]?.victim && line[1].to === first.to && line.length > 2) {
    return 'Stockfish schlägt den Tausch ' + lineText(line, 2) + ' vor. Danach folgt ' + lineText(line.slice(2), 3) + '.';
  }
  const second = line[1];
  if (second) {
    const idea = firstMotif({ position: () => chess.Position.fromFen(first.fen) }, line.slice(1));
    if (idea) return 'Eine Möglichkeit ist ' + lineText(line, 2) + '. ' + idea;
  }
  return 'Stockfish setzt mit ' + lineText(line, 4) + ' fort.';
}

function describeConsequence(start, played, proof) {
  const followUp = played.slice(1, proof.length);
  if (!followUp.length) return proof.text;
  const first = followUp[0];
  const prefix = first.color !== chess.WHITE && !first.label.includes('…') ? start.position().fullmove + '…' : '';
  const line = prefix + lineText(followUp, followUp.length);
  if (followUp.at(-1).mate) return 'Mit ' + line + ' setzt ' + (followUp.at(-1).color === chess.WHITE ? 'Weiß' : 'Schwarz') + ' matt.';
  if (chess.movePromo(followUp.at(-1).move)) return 'Die Variante ' + line + ' führt zur Umwandlung. ' + proof.text;
  const trade = played.slice(0, proof.length);
  const rook = trade.findIndex(m => m.victim === chess.ROOK && [chess.BISHOP, chess.KNIGHT].includes(m.type));
  if (rook > 0 && proof.text.includes('Qualität')) {
    const attacker = trade[rook];
    const attack = trade.slice(0, rook).reverse().find(m => m.color === attacker.color && m.to === attacker.from &&
      chess.Position.fromFen(m.fen).pieceAttacks(m.to, attacker.to));
    if (attack) {
      const target = chess.squareName(attacker.to);
      const piece = attacker.type === chess.BISHOP ? 'Läufer' : 'Springer';
      return 'Nach ' + line + ' gewinnt ' + (attacker.color === chess.WHITE ? 'Weiß' : 'Schwarz') +
        ' die Qualität' + (proof.text.includes('für einen Bauern') ? ' für einen Bauern' : '') +
        '. Mit ' + attack.label + ' greift der ' + piece + ' den Turm auf ' + target + ' an.';
    }
  }
  return 'Stockfish rechnet mit ' + line + '. ' + proof.text;
}

export function prepare(game, scores) {
  const rows = [];
  const nodes = game.mainline();
  for (const [i, node] of nodes.entries()) {
    const before = scores[i], after = scores[i + 1];
    const white = node.whiteMoved(game.startTurn);
    const label = node.moveNumber(game.startFullmove, game.startTurn) + (white ? '.' : '…') + german(node.san);
    const loss = before.type === 'cp' && after.type === 'cp' ?
      (white ? 1 : -1) * (before.value - after.value) : null;
    const forced = node.parent.position().legalMoves().length === 1;
    const critical = !forced && (loss >= limits.comment || before.type !== after.type && !after.terminal);
    const alternative = before.pv[0] !== node.san ? replay(node.parent, before.pv) : [];
    const answer = replay(node, after.pv);
    const played = replay(node.parent, [node.san, ...after.pv]);
    const recapture = node.parent.move && node.move & chess.F_CAPTURE &&
      chess.moveTo(node.move) === chess.moveTo(node.parent.move) && node.parent.move & chess.F_CAPTURE;
    const result = consequence(node.parent, played);
    const proof = recapture && result?.length === 1 && !result.unresolved ? null : result;
    const exchange = played[0].victim && played[1]?.victim && played[1].to === played[0].to;
    const better = consequence(node.parent, alternative);
    const choices = motifs(node);
    const comparable = !forced && !after.terminal && loss > 0;
    const comparison = comparable ? compareEvidence(node.parent, played, alternative) ??
      (!critical ? developmentPlan(node.parent, played, alternative) : undefined) : undefined;
    const strategy = comparable && !critical ? comparison?.strategy : undefined;
    const assessment = [];
    let outcome = '';
    if (after.terminal) {
      choices.splice(0, choices.length, after.terminal === 'Matt' ?
        'Der König steht im Schach. Weder ein Ausweichen noch ein Schlagen oder Dazwischenziehen ist möglich.' :
        'Die Seite am Zug steht nicht im Schach, hat aber keinen legalen Zug. Die Partie ist patt.');
    } else if (forced) {
      assessment.push('Nur ' + label + ' ist legal.');
    } else if (critical) {
      const direction = white ? 1 : -1;
      const missedMate = before.type === 'mate' && before.value * direction > 0 && after.type !== 'mate';
      const allowedMate = after.type === 'mate' && after.value * direction < 0 && before.type !== 'mate';
      if (missedMate) assessment.push('Nach ' + label + ' findet Stockfish das zuvor berechnete Matt nicht mehr.');
      else if (allowedMate) assessment.push('Mit ' + label + ' lässt ' + (white ? 'Weiß' : 'Schwarz') + ' ein erzwungenes Matt zu.');
      else assessment.push('Nach ' + label + ' ändert sich die Bewertung aus weißer Sicht von ' +
        scoreText(before) + ' auf ' + scoreText(after) + '.');
      if (alternative.length) {
        const pawnIdea = pawnPlan(alternative);
        const idea = pawnIdea || firstMotif(node.parent, alternative);
        const sameCapture = played[0].victim && alternative[0].victim && played[0].to === alternative[0].to;
        const length = better && better.length <= 8 ? Math.max(4, better.length) : pawnIdea ? 6 : 4;
        if (sameCapture) {
          assessment.push('Stockfish empfiehlt auf ' + chess.squareName(played[0].to) + ' einen anderen Schlagzug: ' +
            lineText(alternative, length) + '.');
        } else assessment.push('Stockfish bevorzugt ' + lineText(alternative, length) + '.');
        if (better && better.length <= 8) {
          if (better.text !== proof?.text) assessment.push(better.text);
        } else if (idea) assessment.push(idea);
      }
    }
    const proofKey = proof?.text;
    const repeat = rows.slice(-3).some(r => r.proofKey === proofKey);
    if (proof && proof.length <= 8 && !after.terminal && (critical || !repeat || played[0].victim) &&
        (proof.priority > 7 || critical || played[0].victim || !choices.length && !exchange)) {
      outcome = describeConsequence(node, played, proof);
      if (proof.exchange || proof.unresolved) {
        choices.splice(0, choices.length, '');
      } else if (critical && proof.priority >= 10 && answer.length) {
        const reply = answer[0].mate ? '' : firstMotif(node, answer);
        choices.splice(0, choices.length, reply ? 'Mit ' + answer[0].label + ' reagiert die Gegenseite. ' + reply : '');
      }
    } else if (critical && answer.length && !after.terminal) {
      outcome = 'Nach dem Partiezug rechnet Stockfish mit ' + lineText(answer, 6) + '.';
      const replyIdea = pawnPlan(answer) || firstMotif(node, answer);
      if (replyIdea && !choices.includes(replyIdea)) outcome += ' ' + replyIdea;
    }
    if (exchange && played[0].type === chess.ROOK && played[0].victim === chess.ROOK &&
        !node.position().board.some(p => chess.pieceType(p) === chess.QUEEN) &&
        !chess.Position.fromFen(played[1].fen).board.some(p => chess.pieceType(p) >= chess.KNIGHT && chess.pieceType(p) <= chess.QUEEN)) {
      choices.splice(0, choices.length, 'Mit ' + lineText(played, 2) +
        ' geht die Partie ins Bauernendspiel über. Die Königsaktivität und die Möglichkeit, einen Freibauern zu schaffen, entscheiden über die Bewertung.');
    }
    if (critical && alternative.length && answer.length > 1 &&
        chess.Position.fromFen(alternative[0].fen).board.some(p => chess.pieceType(p) === chess.ROOK) &&
        !chess.Position.fromFen(answer[1].fen).board.some(p => chess.pieceType(p) >= chess.KNIGHT && chess.pieceType(p) <= chess.QUEEN) &&
        answer[0].victim === chess.ROOK && answer[1].victim === chess.ROOK) {
      const end = chess.Position.fromFen(answer[1].fen);
      const whitePawns = end.board.filter(p => p === chess.PAWN).length;
      const blackPawns = end.board.filter(p => p === (chess.PAWN | chess.BLACK_BIT)).length;
      const count = Math.abs(whitePawns - blackPawns);
      const majority = count === 0 ? 'beide Seiten gleich viele Bauern haben' :
        (whitePawns > blackPawns ? 'Weiß' : 'Schwarz') + (count === 1 ? ' einen Bauern' : ' ' + count + ' Bauern') + ' mehr hat';
      choices.splice(0, choices.length, 'Der Turmtausch führt zu einem Bauernendspiel, in dem ' + majority +
        '. Mit ' + alternative[0].label + ' kann der Turm zunächst auf dem Brett bleiben.');
    }
    if (critical && !after.terminal && !proof && outcome && !choices.some(t => t.includes('Bauernendspiel')))
      choices.splice(0, choices.length, '');
    if (comparison) {
      // The verified comparison takes precedence over generic observations, even below the export threshold.
      choices.splice(0, choices.length, comparison.detail);
      if (critical && outcome.startsWith('Nach dem Partiezug rechnet Stockfish mit ')) outcome = '';
    }
    if (!choices.length) {
      if (answer.length && !outcome) choices.push(explainReply(node, answer));
      else if (outcome) choices.push('');
    }
    if (choices.length === 0) throw Error('Keine geprüfte Erklärung für ' + label);
    rows.push({ node, label, before, after, critical, loss, assessment: assessment.join(' '),
      choices, outcome, alternative, answer, proofKey, strategy });
  }
  return rows;
}

// Only branch where the proposed line actually differs from the original tree.
// Never extend a finished main line or overwrite an existing annotation.
function insertLine(game, start, line, score, annotation) {
  let parent = start;
  let branch = false;
  for (const entry of line) {
    const existing = parent.children.find(child => child.move === entry.move);
    if (existing) {
      if (existing.fen !== entry.fen) throw Error('Stellung in der Variante weicht ab.');
      parent = existing;
      continue;
    }
    if (!branch && !parent.children.length && (!annotation || parent.isMainline())) return false;
    const next = game.addMove(parent, entry.move);
    if (next.fen !== entry.fen) throw Error('Stellung in der Variante weicht ab.');
    if (annotation) {
      if (!branch) next.comment = annotation.title;
      if (entry === line.at(-1)) next.comment = [next.comment, annotation.explanation].filter(Boolean).join(' ');
      branch = true;
    } else if (!branch) {
      next.comment = 'Stockfish-Variante.' + (parent === start ? ' Bewertung aus weißer Sicht: ' + scoreText(score) + '.' : '');
      branch = true;
    }
    parent = next;
  }
  return branch;
}
function addDefenses(game, row) {
  const { node, tactical } = row;
  const defenses = tacticalDefenses(node, tactical, row.after.pv);
  if (!defenses.length) return 0;
  const existing = readDefenses(node);
  let added = 0;
  for (const defense of defenses) {
    const tag = defenseTag(defense);
    const previous = existing.find(old => old.line[0].move === defense.line[0].move);
    if (!previous) {
      node.comment += ' ' + tag;
      added++;
    } else if (defenseTag(previous) !== tag) {
      // A new search can change the continuation after the same defense.
      // Update only the machine-readable record, retaining the original prose.
      node.comment = node.comment.replace(defenseTag(previous), tag);
    }
    // At the last played move there is no PGN sibling to branch from.
    // The verified tag is sufficient there and leaves the result intact.
    insertLine(game, node, defense.line, null, { title: 'Abwehrvariante.', explanation: defense.detail });
  }
  const saved = readDefenses(node);
  if (defenses.some(defense => !saved.some(old => defenseTag(old) === defenseTag(defense))))
    throw Error('Die Abwehrvariante stimmt nicht mit dem Brettnachweis überein.');
  return added;
}

function addVariations(game, rows) {
  let count = 0, strategic = 0, defenses = 0;
  for (const row of rows) {
    if (row.strategy && !row.tactical && row.comment.includes(row.choices[0])) {
      const start = row.node.parent;
      const line = replay(start, row.strategy.line.map(step => step.san));
      if (line[0].move === row.node.move || line.some((step, i) => step.fen !== row.strategy.line[i].fen))
        throw Error('Strategievariante weicht vom Brettnachweis ab.');
      if (insertLine(game, start, line, row.before, { title: 'Strategievariante.', explanation: row.strategy.explanation }))
        strategic++;
    }
    if (row.tactical) defenses += addDefenses(game, row);
    if (row.plan) {
      const start = row.node.parent;
      for (const line of [row.plan.line, row.plan.other].filter(Boolean)) {
        const title = row.plan.other ? 'Brettbeispiel.' : 'Strategievariante.';
        if (insertLine(game, start, line, row.before, { title })) strategic++;
        if (!planPath(row.node, line)) throw Error('Der Zugweg des Planvergleichs fehlt in der PGN.');
      }
    }
    if (!row.critical) continue;
    if (insertLine(game, row.node.parent, row.alternative, row.before)) count++;
    if (!row.tactical || !readDefenses(row.node).length) {
      if (insertLine(game, row.node, row.answer, row.after)) count++;
    }
  }
  return { variations: count + strategic + defenses, strategic, defenses };
}

export function checkedCopy(game) {
  const text = pgn.writeGame(game, { maxLine: 500 });
  const copy = readPgn(text);
  const original = game.allNodes(), restored = copy.allNodes();
  if (restored.length !== original.length ||
      game.mainline().length !== copy.mainline().length ||
      Object.entries(game.headers).some(([key, value]) => copy.headers[key] !== value))
    throw Error('Kopfdaten oder Zugbaum nach PGN-Export abweichend.');
  for (const [i, node] of original.entries()) {
    const other = restored[i];
    for (const key of ['san', 'fen', 'comment', 'preComment', 'evalText', 'clock', 'emt']) {
      if (node[key] !== other[key]) throw Error('Abweichung bei ' + key + ' an Knoten ' + i);
    }
    if (node.children.length !== other.children.length ||
        JSON.stringify(node.nags) !== JSON.stringify(other.nags) ||
        JSON.stringify(node.shapes) !== JSON.stringify(other.shapes)) throw Error('Abweichende Variante oder Markierung.');
  }
  return text;
}

export async function analyze(game, instruction, progress, state = {}, dialog) {
  state.engine ??= { scores: [], checked: 0 };
  state.annotation ??= { comments: [], selected: 0, maxTokens: 0, calls: 0, options: 0 };
  const engine = state.engine;
  const finished = engine.critical && engine.checked === engine.critical.length;
  const engineResult = finished ? { ...engine, rechecked: engine.checked } : await evaluate(game, progress, engine, dialog?.signal);
  // A checkpoint from an older app may already contain comments based on the original search.
  const legacyComments = !state.tactics && state.annotation.comments.length > 0;
  const tactics = legacyComments ? [] : await deepenTactics(game, engineResult, progress, state.tactics ??= {}, dialog?.signal);
  const alternatives = !state.alternatives && state.annotation.comments.length ? [] :
    await checkAlternatives(game, engineResult, tactics, progress, state.alternatives ??= {}, dialog?.signal);
  return annotate(game, instruction, progress, { ...engineResult, tactics, alternatives }, state.annotation, dialog);
}

export async function annotate(game, _instruction, progress, engineResult,
    state = { comments: [], selected: 0, maxTokens: 0, calls: 0, options: 0 }, dialog) {
  const { scores, engineName, rechecked } = engineResult;
  const rows = prepare(game, scores);
  for (const result of engineResult.tactics ?? []) {
    const row = rows[result.ply - 1];
    row.tactical = result;
    row.assessment = tacticalComment(row, result);
    row.choices = [''];
    row.outcome = '';
  }
  for (const result of engineResult.alternatives ?? []) {
    const row = rows[result.ply - 1];
    const comment = jointComment(row, result);
    if (!comment) continue;
    row.pair = result;
    row.assessment = comment;
    row.choices = [''];
    row.outcome = '';
  }
  const initial = scores[0];
  if (game.root.evalText)
    game.root.comment = [game.root.comment, 'Frühere Bewertung: ' + game.root.evalText + '.'].filter(Boolean).join(' ');
  game.root.evalText = initial.type === 'mate' ? '#' + initial.value : (initial.value / 100).toFixed(2);
  const { comments } = state;
  if (comments.length > rows.length) throw Error('Ungültiger Kommentarstand.');
  for (let i = comments.length; i < rows.length; i += 5) {
    const batch = rows.slice(i, i + 5);
    dialog?.signal?.throwIfAborted();
    for (const row of batch) {
      const evidence = boardEvidence(row.node.parent.position(), row.node.move);
      if (evidence.after.fen() !== row.node.fen) throw Error('Abweichende Stellung beim Partiekommentar.');
      const changes = describeChanges(evidence);
      // The tactical and strategic motifs already follow board priority.
      // Prefer concrete evidence when the played move gives check or captures.
      const direct = evidence.check || evidence.hit
        ? changes.facts.filter(fact => !fact.reply && fact.priority >= 95).map(fact => fact.text)
        : [];
      const chosen = row.choices[0];
      const details = [row.assessment, ...direct, chosen, row.outcome].filter(Boolean);
      comments.push([...new Set(details)].join(' '));
      if (chosen) state.selected++;
      if (row.choices.length > 1) state.options++;
    }
    progress('Brettbefunde', comments.length, rows.length);
  }
  const { selected, maxTokens, calls, options } = state;
  for (const [i, row] of rows.entries()) {
    const { node, after } = row;
    const previous = node.evalText ? 'Frühere Bewertung: ' + node.evalText + '.' : '';
    row.plan = planFor(node, { before: row.before.pv, after: after.pv, beforeMs: row.before.ms,
      afterMs: after.ms, tactical: row.tactical, pair: row.pair });
    row.comment = [comments[i], row.plan?.text].filter(Boolean).join(' ');
    const alreadyCommented = row.tactical && node.comment.includes(row.comment);
    node.comment = [node.comment, previous, alreadyCommented ? '' : row.comment].filter(Boolean).join(' ');
    node.evalText = after.type === 'mate' ? '#' + after.value : (after.value / 100).toFixed(2);
  }
  const { variations, strategic, defenses } = addVariations(game, rows);
  const author = calls ? 'Qwen3.5 4B + Ruru Chess' : 'Ruru Chess';
  game.headers.Annotator = [game.headers.Annotator, engineName + ' / ' + author].filter(Boolean).join(' + ');
  return { text: checkedCopy(game), rows, calls, selected, options, maxTokens, engineName, rechecked, variations,
    strategic, defenses, tactics: engineResult.tactics?.length ?? 0, reused: state.reused ?? 0 };
}
