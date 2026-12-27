import { createInterface } from 'node:readline';
import { connect, needsApproval, toolNames } from '../schach.mjs';
import { createSession } from '../dialog.mjs';
import { german } from '../stockfish.mjs';

const program = process.argv[2];
const input = createInterface({ input: process.stdin, crlfDelay: Infinity });
const lines = input[Symbol.asyncIterator]();
const emit = (type, fields = {}) => process.stdout.write(JSON.stringify({ type, ...fields }) + '\n');

function preview(draft) {
  if (!draft) return emit('preview', { moves: [] });
  const { game } = draft;
  const label = node => node.moveNumber(game.startFullmove, game.startTurn) +
    (node.whiteMoved(game.startTurn) ? '.' : '…') + german(node.san);
  const item = node => ({
    id: node.ply, nodeId: node.id, label: label(node),
    alternative: node.parent.children.filter(other => other !== node).map(label)[0],
    evaluation: node.evalText, comment: [node.preComment, node.comment].filter(Boolean).join('\n'),
    fen: node.fen
  });
  const moves = game.mainline().map(node => {
    const variants = [];
    function branch(first) {
      const line = [];
      for (let n = first; n; n = n.children[0]) {
        line.push(item(n));
        for (const child of n.children.slice(1)) branch(child);
      }
      variants.push(line);
    }
    for (const child of node.parent.children.slice(1)) branch(child);
    return { ...item(node), variants };
  });
  emit('preview', { title: draft.title, moves });
}

// Eine Antwort gilt nur für die gerade sichtbare Frage. Dialogtexte und Modellantworten
// werden ausschließlich ausgegeben und nie als Eingabe wiederverwendet.
let sequence = 0;
async function question(text, code) {
  const id = ++sequence;
  emit('question', { text, code, id });
  const next = await lines.next();
  if (next.done) return;
  const reply = JSON.parse(next.value);
  if (reply.type !== 'reply' || reply.id !== id || typeof reply.text !== 'string') return;
  return reply.text.trim();
}

const dialog = {
  interactive: true,
  separatePrompt: true,
  print: text => emit('message', { text: String(text) }),
  progress: (stage, done, total) => emit('progress', { stage, done, total }),
  preview,
  targets: targets => emit('targets', { targets }),
  ask: text => question(text),
  confirm: (text, code) => question(text, code)
};
let client;
try {
  client = await connect(program);
  const handle = createSession(program, client, dialog);
  emit('ready', { tools: toolNames.map(name => ({ name, protected: needsApproval(name) })) });
  for await (const line of lines) {
    try {
      const message = JSON.parse(line);
      if (message.type !== 'command' || typeof message.text !== 'string' || !message.text.trim()) continue;
      if (message.text.length > 64000 || /[\r\n]/.test(message.text)) throw Error('Bitte eine einzelne Anfrage eingeben.');
      if (message.text === 'Ende') break;
      await handle(message.text.trim(), message.nodeId);
    } catch (error) {
      emit('error', { text: error.message });
    }
    emit('done');
  }
} catch (error) {
  emit('failure', { text: error.message });
} finally {
  client?.close();
  input.close();
}

