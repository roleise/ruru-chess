import { chess, pgn, readPgn } from './schach.mjs';
import { evaluate, german, scoreText } from './stockfish.mjs';
import { motifs, replay, consequence, lineText, pawnPlan } from './motive.mjs';

const model = 'mlx-community--Qwen3.5-4B-OptiQ-4bit';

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
  return 'Nach ' + line + ' entscheidet der Abtausch die Materialbilanz. ' + proof.text;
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
    const critical = loss >= 65 || before.type !== after.type && !after.terminal;
    const alternative = before.pv[0] !== node.san ? replay(node.parent, before.pv) : [];
    const answer = replay(node, after.pv);
    const played = replay(node.parent, [node.san, ...after.pv]);
    const recapture = node.parent.move && node.move & chess.F_CAPTURE &&
      chess.moveTo(node.move) === chess.moveTo(node.parent.move) && node.parent.move & chess.F_CAPTURE;
    const result = consequence(node.parent, played);
    const proof = recapture && result?.length === 1 ? null : result;
    const exchange = played[0].victim && played[1]?.victim && played[1].to === played[0].to;
    const better = consequence(node.parent, alternative);
    const choices = motifs(node);
    const assessment = [];
    let outcome = '';
    if (after.terminal) {
      choices.splice(0, choices.length, after.terminal === 'Matt' ?
        'Der König steht im Schach. Weder ein Ausweichen noch ein Schlagen oder Dazwischenziehen ist möglich.' :
        'Die Seite am Zug steht nicht im Schach, hat aber keinen legalen Zug. Die Partie ist patt.');
    } else if (critical) {
      assessment.push('Nach ' + label + ' ändert sich die Bewertung aus weißer Sicht von ' +
        scoreText(before) + ' auf ' + scoreText(after) + '.');
      if (alternative.length) {
        const pawnIdea = pawnPlan(alternative);
        const idea = pawnIdea || firstMotif(node.parent, alternative);
        assessment.push('Stockfish bevorzugt ' + lineText(alternative, pawnIdea ? 6 : 4) + '.');
        if (idea) assessment.push(idea);
        else if (better && better.length <= 6) assessment.push(better.text);
      }
    }
    const proofKey = proof?.text;
    const repeat = rows.slice(-3).some(r => r.proofKey === proofKey);
    if (proof && proof.length <= 8 && !after.terminal && (critical || !repeat) &&
        (proof.priority > 7 || critical || !choices.length && !exchange)) {
      outcome = describeConsequence(node, played, proof);
      if (critical && proof.priority >= 10 && answer.length) {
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
    if (!choices.length) {
      if (answer.length && !outcome) choices.push(explainReply(node, answer));
      else if (outcome) choices.push('');
    }
    if (choices.length === 0) throw Error('Keine geprüfte Erklärung für ' + label);
    rows.push({ node, label, before, after, critical, loss, assessment: assessment.join(' '),
      choices, outcome, alternative, answer, proofKey });
  }
  return rows;
}

// Only branch where the proposed line actually differs from the original tree.
// Never extend a finished main line or overwrite an existing annotation.
function insertLine(game, start, line, score) {
  let parent = start;
  let branch = false;
  for (const entry of line) {
    const existing = parent.children.find(child => child.move === entry.move);
    if (existing) { parent = existing; continue; }
    if (!branch && !parent.children.length) return false;
    const next = game.addMove(parent, entry.move);
    if (next.fen !== entry.fen) throw Error('Stellung in der Variante weicht ab.');
    if (!branch) {
      next.comment = 'Stockfish-Variante.' + (parent === start ? ' Bewertung aus weißer Sicht: ' + scoreText(score) + '.' : '');
      branch = true;
    }
    parent = next;
  }
  return branch;
}
function addVariations(game, rows) {
  let count = 0;
  for (const row of rows) {
    if (!row.critical) continue;
    if (insertLine(game, row.node.parent, row.alternative, row.before)) count++;
    if (insertLine(game, row.node, row.answer, row.after)) count++;
  }
  return count;
}

async function select(batch, instruction) {
  const prompt = batch.map(row => [
    row.node.ply + ' ' + row.label,
    row.choices.map((text, i) => (i + 1) + ') ' + text).join(' ')
  ].join(' ')).join('\n');
  const input = {
    model, temperature: 0, stream: false, max_tokens: 120,
    chat_template_kwargs: { enable_thinking: false },
    messages: [
      { role: 'system', content: 'Du bist Schachtrainer. Wähle je Halbzug die wichtigste belegte Erklärung für die Stellung. Bevorzuge eine konkrete taktische Folge oder den Spielplan. Vermeide Wiederholungen. Die gesicherte Hauptvariante wird separat notiert. Antworte nur mit einer Zeile pro Halbzug im Format Halbzug|Auswahlnummer. Beispiel: 17|2. Keine weiteren Texte.' },
      { role: 'user', content: instruction.slice(0, 350) + '\n' + prompt }
    ]
  };
  const response = await fetch('http://127.0.0.1:29175/v1/chat/completions', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input),
    signal: AbortSignal.timeout(120000), redirect: 'error'
  });
  if (!response.ok) throw Error('Lokaler Prüfdienst meldet HTTP ' + response.status);
  const result = await response.json();
  if (result.model !== model) throw Error('Unerwartetes Modell: ' + result.model);
  const lines = result.choices[0].message.content.trim().split(/\r?\n/);
  const chosen = new Map();
  for (const line of lines) {
    const match = line.trim().match(/^(\d+)\s*\|\s*(\d+)$/);
    if (!match) continue;
    const ply = Number(match[1]);
    const index = Number(match[2]) - 1;
    if (chosen.has(ply)) chosen.set(ply, -1);
    else chosen.set(ply, index);
  }
  return { chosen, tokens: result.usage?.prompt_tokens ?? 0 };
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

export async function analyze(game, instruction, progress) {
  const engineResult = await evaluate(game, progress);
  return annotate(game, instruction, progress, engineResult);
}

export async function annotate(game, instruction, progress, engineResult) {
  const { scores, engineName, rechecked } = engineResult;
  const rows = prepare(game, scores);
  let selected = 0, maxTokens = 0, calls = 0, options = 0;
  for (let i = 0; i < rows.length; i += 5) {
    const batch = rows.slice(i, i + 5);
    const candidates = batch.filter(row => row.choices.length > 1);
    options += candidates.length;
    const chosen = new Map();
    if (candidates.length) {
      const answer = await select(candidates, instruction);
      for (const [ply, index] of answer.chosen) chosen.set(ply, index);
      maxTokens = Math.max(maxTokens, answer.tokens);
      calls++;
    }
    const missing = candidates.filter(row => !row.choices[chosen.get(row.node.ply)]);
    if (missing.length) {
      const retry = await select(missing, instruction);
      maxTokens = Math.max(maxTokens, retry.tokens);
      calls++;
      for (const [ply, index] of retry.chosen) chosen.set(ply, index);
    }
    for (const row of batch) {
      const index = chosen.get(row.node.ply);
      const detail = row.choices[index];
      if (detail !== undefined) selected++;
      const { node, after } = row;
      const previous = node.evalText ? 'Frühere Bewertung: ' + node.evalText + '.' : '';
      row.comment = [row.assessment, detail ?? row.choices[0], row.outcome].filter(Boolean).join(' ');
      node.comment = [node.comment, previous, row.comment].filter(Boolean).join(' ');
      node.evalText = after.type === 'mate' ? '#' + after.value : (after.value / 100).toFixed(2);
    }
    progress('Qwen', Math.min(i + 5, rows.length), rows.length);
  }
  if (options && !selected) throw Error('Das Modell lieferte keine auswertbaren Vorschläge.');
  const variations = addVariations(game, rows);
  game.headers.Annotator = [game.headers.Annotator, engineName + ' / Qwen3.5 4B'].filter(Boolean).join(' + ');
  return { text: checkedCopy(game), rows, calls, selected, options, maxTokens, engineName, rechecked, variations };
}


