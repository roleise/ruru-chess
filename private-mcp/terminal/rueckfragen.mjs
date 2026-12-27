import { chess } from './schach.mjs';
import { compareMoves, german, scoreText } from './stockfish.mjs';
import { replay, consequence, lineText, motifs, pawnPlan } from './motive.mjs';

const model = 'mlx-community--Qwen3.5-4B-OptiQ-4bit';
const request = /^(?:bitte\s+)?(?:vergleich\w*|warum\b|wieso\b|weshalb\b|was spricht\b|was passiert\b|was wäre\b|was ist (?:besser|der unterschied)|welcher zug ist besser|erklär\w* (?:mir )?(?:diesen zug|die variante|den unterschied|die idee)|wie geht es (?:hier|danach) weiter)/i;
const notation = /(?<![\p{L}\d])(?:(\d+)\s*(\.{1,3}|…)\s*)?([KDTLSQRBN]?(?:[a-h][1-8]?)?x?[a-h][1-8](?:=?[DTLSQRBN])?|[O0]-[O0](?:-[O0])?)[+#]?[!?]*(?![\p{L}\d])/gu;
const normalize = san => san.replaceAll('0', 'O').replace(/[+#?!]/g, '');

export const isFollowup = text => request.test(text) && !/^(?:warum|wieso|weshalb)\s+(?:ist|sind)\s+(?:der|die|das)\s+(?:mcp|server|app|modell)/i.test(text);
function legalMove(pos, token) {
  const moves = pos.legalMoves().filter(m => {
    const san = pos.san(m);
    return [san, german(san), pos.moveToUci(m)].some(n => normalize(n) === normalize(token));
  });
  if (moves.length !== 1) throw Error('„' + token + '“ ist hier kein eindeutiger legaler Zug. Bitte die genaue Zugnotation angeben.');
  return moves[0];
}

function locate(game, selected, text, tokens) {
  const number = text.match(/\bhalbzug\s+(\d+)/i);
  if (number) {
    const node = game.mainline()[Number(number[1]) - 1];
    if (!node) throw Error('Dieser Halbzug fehlt in der Vorschau.');
    return node;
  }
  const explicit = tokens.find(t => t[1]);
  if (explicit) {
    const turn = explicit[2] === '.' ? chess.WHITE : chess.BLACK;
    const matches = n => n.parent && n.parent.position().fullmove === Number(explicit[1]) &&
      n.parent.position().turn === turn;
    if (selected && matches(selected)) return selected;
    const node = game.mainline().find(matches);
    if (!node) throw Error('Die angegebene Zugnummer fehlt in der Vorschau.');
    return node;
  }
  if (!selected) throw Error('Bitte einen Zug in der Vorschau auswählen oder die Zugnummer angeben.');
  return selected;
}

function resolveCandidates(game, selected, text) {
  const tokens = [...text.matchAll(notation)];
  if (tokens.length > 2) throw Error('Bitte genau zwei Kandidaten für dieselbe Stellung angeben.');
  const node = locate(game, selected, text, tokens);
  const hypothetical = /(?:was passiert|was wäre|wenn|falls|wie geht es)/i.test(text);
  const next = hypothetical && !tokens.some(t => t[1]) &&
    (!/\b(?:weiß|schwarz)\b/i.test(text) || (node.position().turn === chess.WHITE) === /\bweiß\b/i.test(text));
  const start = next ? node : node.parent;
  const pos = start.position();
  if (!pos.hasLegalMove()) throw Error('Die Stellung ist beendet. Es gibt keinen weiteren legalen Zug.');
  for (const token of tokens) {
    if (token[1] && (Number(token[1]) !== pos.fullmove || (token[2] === '.') !== (pos.turn === chess.WHITE)))
      throw Error('Beide Züge müssen aus derselben Stellung stammen. Bitte Zugnummer und Farbe prüfen.');
  }
  let moves = tokens.map(t => legalMove(pos, t[3]));
  if (!moves.length && /turm\s+zurück/i.test(text)) {
    const options = pos.legalMoves().filter(m => chess.pieceType(pos.board[chess.moveFrom(m)]) === chess.ROOK &&
      (chess.moveTo(m) - chess.moveFrom(m)) * (pos.turn === chess.WHITE ? 1 : -1) < 0);
    if (options.length !== 1)
      throw Error('Welchen Turmzug meinst du? ' + (options.length ? 'Möglich sind ' + options.map(m => german(pos.san(m))).join(', ') + '.' : 'Hier ist kein Rückzug eines Turms möglich.'));
    moves = options;
  }
  if (!moves.length && /vergleich/i.test(text)) throw Error('Bitte zwei Züge nennen, zum Beispiel „Vergleiche 26…Txb3 mit 26…Lf8“.');
  const current = next ? node.children[0] : node;
  if (!moves.length && current) moves = [current.move];
  if (!moves.length) throw Error('Bitte einen Kandidaten für die nächste Stellung nennen.');
  if (moves.length === 1 && current && current.move !== moves[0]) moves.push(current.move);
  if (moves.length === 1) {
    const alternative = start.children.find(child => child.move !== moves[0]);
    if (alternative) moves.push(alternative.move);
  }
  if (moves.length === 2 && moves[0] === moves[1]) throw Error('Bitte zwei verschiedene Züge angeben.');
  return { start, moves };
}

function evidence(start, score) {
  const line = replay(start, score.pv);
  const proof = consequence(start, line);
  const facts = [];
  if (proof) facts.push(proof.text);
  const plan = pawnPlan(line);
  if (plan) facts.push(plan);
  let transition;
  for (const [index, move] of line.slice(0, 4).entries()) {
    if (move.victim !== chess.ROOK) continue;
    const board = chess.Position.fromFen(move.fen).board;
    if (board.some(p => chess.pieceType(p) >= chess.KNIGHT && chess.pieceType(p) < chess.KING)) continue;
    const count = color => board.filter(p => p === (chess.PAWN | color)).length;
    const white = count(0), black = count(chess.BLACK_BIT);
    transition = 'Nach ' + lineText(line, index + 1) + ' bleibt ein Bauernendspiel mit ' +
      white + ' weißen und ' + black + ' schwarzen Bauern.';
    facts.unshift(transition);
    break;
  }
  let parent = start;
  let defense;
  for (const move of line.slice(0, 4)) {
    const node = { move: move.move, parent, position: () => chess.Position.fromFen(move.fen) };
    const idea = motifs(node)[0];
    if (idea && !move.mate) {
      const explanation = move.label + ' - ' + idea;
      facts.push(explanation);
      if (idea.includes('deckt jetzt') && !defense) defense = explanation;
    }
    parent = node;
  }
  if (!facts.length) facts.push('Die Fortsetzung zeigt die von Stockfish berechnete Antwort.');
  return { line, facts, proof, defense, transition };
}

async function choose(question, items) {
  const facts = items.map((item, i) => item.facts.map((fact, k) => (i + 1) + '.' + (k + 1) + ' ' + fact).join('\n')).join('\n');
  const body = { model, temperature: 0, stream: false, max_tokens: 60,
    chat_template_kwargs: { enable_thinking: false }, messages: [
      { role: 'system', content: 'Du bist Schachtrainer. Wähle je Kandidat den wichtigsten überprüften Befund zur Frage. Bevorzuge eine konkrete taktische Folge. Antworte nur mit einer Zahl pro Kandidat, getrennt durch ein Leerzeichen. Beispiel: 1 2. Keine weiteren Texte.' },
      { role: 'user', content: question.slice(0, 320) + '\n' + facts }
    ] };
  const response = await fetch('http://127.0.0.1:29175/v1/chat/completions', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    signal: AbortSignal.timeout(60000), redirect: 'error'
  });
  if (!response.ok) throw Error('Lokaler Prüfdienst meldet HTTP ' + response.status);
  const data = await response.json();
  if (data.model !== model) throw Error('Unerwartetes Modell.');
  const choices = data.choices[0].message.content.trim().split(/\s+/);
  return items.map((item, i) => item.facts[Number(choices[i]) - 1] ?? item.facts[0]);
}

function comparison(scores, turn) {
  if (scores.length < 2) return 'Stockfish empfiehlt diesen Zug auch in der freien Suche.';
  const [a,b] = scores;
  if (a.type !== 'cp' || b.type !== 'cp') return 'Die Mattangaben beziehen sich auf die jeweilige Variante.';
  const difference = (a.value-b.value) * (turn === chess.WHITE ? 1 : -1);
  if (Math.abs(difference) < 15) return 'Bei dieser Rechenzeit liegen beide Kandidaten nahe beieinander.';
  const best = difference > 0 ? a : b;
  return 'Für ' + (turn === chess.WHITE ? 'Weiß' : 'Schwarz') + ' ist ' + german(best.pv[0]) +
    ' um rund ' + (Math.abs(difference)/100).toFixed(2).replace('.', ',') + ' Bauerneinheiten günstiger.';
}

export function createFollowups(dialog) {
  const cache = new Map();
  return async (draft, selected, text) => {
    if (!draft) throw Error('Bitte zuerst „Letzte Vorschau“ öffnen oder die Partie analysieren.');
    const { game } = draft;
    const { start, moves } = resolveCandidates(game, selected, text);
    const requireAlternative = moves.length === 1 && /vergleich/i.test(text);
    const key = [draft.hash, start.id, requireAlternative, ...moves].join('/');
    let scores = cache.get(key);
    if (!scores) {
      scores = await compareMoves(game, start, moves, dialog.progress ?? (() => {}), requireAlternative);
      if (cache.size >= 16) cache.delete(cache.keys().next().value);
      cache.set(key, scores);
    }
    const items = scores.map(s => evidence(start,s));
    const explanations = await choose(text,items);
    const pos = start.position();
    const lines = [draft.title + ' · Stellung vor ' + items[0].line[0].label,
      'Stockfish · 1,5 s je Zug · Bewertung aus weißer Sicht', comparison(scores,pos.turn)];
    for (const [i,item] of items.entries()) {
      const first = item.line[0];
      const detail = explanations[i];
      const reason = [...new Set([item.defense, item.transition, item.proof?.text, detail])];
      lines.push(first.label + '  ' + scoreText(scores[i]) + '\n' +
        lineText(item.line, Math.max(6, item.proof?.length ?? 0)) + '\n' + reason.filter(Boolean).join(' '));
    }
    dialog.print(lines.join('\n\n'));
  };
}

