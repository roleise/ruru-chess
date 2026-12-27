import { chess, pgn, readPgn } from './schach.mjs';
import { evaluate, german, scoreText } from './stockfish.mjs';

const model = 'mlx-community--Qwen3.5-4B-OptiQ-4bit';
const names = ['', 'Bauer', 'Springer', 'Läufer', 'Turm', 'Dame', 'König'];
const { pieceType, pieceColor, squareName, moveFrom, moveTo, F_CASTLE, F_CAPTURE, F_EP, movePromo } = chess;

function descriptions(node, before, after) {
  const pos = node.position(), old = node.parent.position();
  const from = moveFrom(node.move), to = moveTo(node.move);
  const piece = names[pieceType(pos.board[to])];
  const subject = (piece === 'Dame' ? 'Die ' : 'Der ') + piece;
  const target = squareName(to);
  const action = [];
  if (node.move & F_CASTLE) {
    action.push('Mit der ' + (node.san.startsWith('O-O-O') ? 'langen' : 'kurzen') +
      ' Rochade kommt der König nach ' + target + ' und der Turm nach ' +
      (node.san.startsWith('O-O-O') ? 'd' : 'f') + target[1] + '.');
  } else if (node.move & F_EP) {
    action.push('Der Bauer schlägt en passant auf ' + target + '.');
  } else if (node.move & F_CAPTURE) {
    const taken = names[pieceType(old.board[to])];
    action.push(subject + ' schlägt ' + (taken === 'Dame' ? 'die ' : 'den ') +
      (taken === 'Bauer' ? 'Bauern' : taken) + ' auf ' + target + '.');
  }
  if (movePromo(node.move)) action.push('Der Bauer wandelt sich in ' +
    (piece === 'Dame' ? 'eine ' : 'einen ') + piece + ' um.');
  if (after.terminal) action.push(after.terminal === 'Matt' ? 'Dieser Zug setzt matt.' : 'Die Stellung ist patt.');
  else if (pos.inCheck()) action.push('Der Zug gibt Schach.');

  const attacks = [], covers = [], squares = [];
  for (let sq = 0; sq < 128; sq++) {
    if (sq & 0x88 || !pos.pieceAttacks(to, sq)) continue;
    const name = squareName(sq);
    if (!pos.board[sq]) { squares.push(name); continue; }
    if (pieceType(pos.board[sq]) === chess.KING) continue;
    const list = pieceColor(pos.board[sq]) === pieceColor(pos.board[to]) ? covers : attacks;
    list.push({ name, type: pieceType(pos.board[sq]) });
  }
  const choices = [];
  const describe = ({ name, type }) => (type === chess.QUEEN ? 'die ' : 'den ') +
    (type === chess.PAWN ? 'Bauern' : names[type]) + ' auf ' + name;
  attacks.sort((a, b) => b.type - a.type);
  if (attacks.length) choices.push(subject + ' greift ' + attacks.slice(0, 2).map(describe).join(' und ') + ' an.');
  if (covers.length) choices.push(subject + ' deckt ' + covers.slice(0, 2).map(describe).join(' und ') + '.');
  const centre = squares.filter(s => ['d4', 'd5', 'e4', 'e5'].includes(s));
  const fields = (centre.length ? centre : squares).slice(0, 2);
  if (fields.length) choices.push('Von ' + target + ' aus kontrolliert ' +
    (piece === 'Dame' ? 'die ' : 'der ') + piece + ' ' + fields.join(' und ') + '.');
  if (!choices.length && after.pv[0]) choices.push('Stockfish schlägt als Antwort ' + german(after.pv[0]) + ' vor.');
  if (!choices.length) choices.push(subject + ' zieht von ' + squareName(from) + ' nach ' + target + '.');
  return { action: action.join(' '), choices };
}

function prepare(game, scores) {
  return game.mainline().map((node, i) => {
    const before = scores[i], after = scores[i + 1];
    const white = node.whiteMoved(game.startTurn);
    const label = node.moveNumber(game.startFullmove, game.startTurn) + (white ? '.' : '…') + german(node.san);
    const loss = before.type === 'cp' && after.type === 'cp' ?
      (white ? 1 : -1) * (before.value - after.value) : null;
    const critical = loss >= 70 || before.type !== after.type;
    const { choices, action } = descriptions(node, before, after);
    let assessment = '';
    if (critical) {
      assessment = 'Stockfish aus weißer Sicht: ' + scoreText(before) + ' → ' + scoreText(after) + '.';
      if (after.pv.length >= 2) {
        assessment += ' Die Engine rechnet mit ' + after.pv.map(german).join(' ') + '.';
      }
      if (before.pv[0] && before.pv[0] !== node.san) {
        assessment += ' Statt ' + german(node.san) + ' empfiehlt sie ' + german(before.pv[0]) + '.';
      }
    }
    return { node, label, before, after, critical, loss, action, choices, assessment };
  });
}

// Das Modell wählt den relevantesten geprüften Brettbefund. Nur die Auswahl, kein
// frei erfundener Zug, Wert oder Werkzeugaufruf, gelangt in die PGN.
async function select(batch, instruction) {
  const prompt = batch.map(row => [
    row.node.ply + ' ' + row.label, row.action, row.assessment,
    row.choices.map((text, i) => (i + 1) + ') ' + text).join(' ')
  ].join(' ')).join('\n');
  const input = {
    model, temperature: 0, stream: false, max_tokens: 120,
    chat_template_kwargs: { enable_thinking: false },
    messages: [
      { role: 'system', content: 'Du bist Schachtrainer. Wähle je Halbzug die didaktisch nützlichste der nummerierten Erklärungen. Bevorzuge konkrete taktische Folgen und abwechslungsreiche Erläuterungen. Die Zugaktion und die Bewertung stehen bereits im Kommentar. Gib ausschließlich eine Zeile pro Halbzug im Format Halbzug|Auswahlnummer zurück. Beispiel: 17|2. Keine weiteren Texte.' },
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
  const { scores, engineName, rechecked } = await evaluate(game, progress);
  const rows = prepare(game, scores);
  let selected = 0, maxTokens = 0, calls = 0;
  for (let i = 0; i < rows.length; i += 5) {
    const batch = rows.slice(i, i + 5);
    const { chosen, tokens } = await select(batch, instruction);
    maxTokens = Math.max(maxTokens, tokens);
    calls++;
    const missing = batch.filter(row => !row.choices[chosen.get(row.node.ply)]);
    if (missing.length) {
      const retry = await select(missing, instruction);
      maxTokens = Math.max(maxTokens, retry.tokens);
      calls++;
      for (const [ply, index] of retry.chosen) chosen.set(ply, index);
    }
    for (const row of batch) {
      const index = chosen.get(row.node.ply);
      const detail = row.choices[index];
      if (detail) selected++;
      const { node, after } = row;
      const previous = node.evalText ? 'Frühere Bewertung: ' + node.evalText + '.' : '';
      row.comment = [row.action, detail ?? row.choices[0], row.assessment].filter(Boolean).join(' ');
      node.comment = [node.comment, previous, row.comment].filter(Boolean).join(' ');
      node.evalText = after.type === 'mate' ? '#' + after.value : (after.value / 100).toFixed(2);
    }
    progress('Qwen', Math.min(i + 5, rows.length), rows.length);
  }
  if (!selected) throw Error('Das Modell lieferte keine auswertbaren Vorschläge.');
  game.headers.Annotator = [game.headers.Annotator, engineName + ' / Qwen3.5 4B'].filter(Boolean).join(' + ');
  return { text: checkedCopy(game), rows, calls, selected, maxTokens, engineName, rechecked };
}

