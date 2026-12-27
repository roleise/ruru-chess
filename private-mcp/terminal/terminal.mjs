import { createInterface } from 'node:readline';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { connect } from './schach.mjs';
import { readFile } from 'node:fs/promises';
import { createSession, makeDraft } from './dialog.mjs';

const print = text => console.log(text);
const folder = fileURLToPath(new URL('./Entwuerfe/', import.meta.url));
const interactive = process.stdin.isTTY && process.stdout.isTTY;
const input = createInterface({ input: process.stdin, crlfDelay: Infinity });
const lines = input[Symbol.asyncIterator]();
async function ask(prompt) {
  if (interactive) process.stdout.write(prompt);
  return (await lines.next()).value?.trim();
}
async function main() {
  const [arg, flag, path] = process.argv.slice(2);
  const name = arg || await ask('Welches Programm? RuruChess oder ChessRoller: ');
  const program = ['RuruChess', 'ChessRoller'].find(n => n.toLowerCase() === name?.toLowerCase());
  if (!program) throw Error('Bitte RuruChess oder ChessRoller als Programm wählen.');
  if (flag && (flag !== '--vorschau' || !path)) throw Error('Aufruf: Schach.command RuruChess [--vorschau Datei.pgn]');
  let draft;
  if (path) {
    const file = resolve(path);
    if (!file.startsWith(folder + program + '-') || !file.endsWith('.pgn')) throw Error('Bitte einen passenden Entwurf wählen.');
    draft = makeDraft(program, file, await readFile(file, 'utf8'));
    print('Vorschau geöffnet: ' + draft.title + ' · ' + draft.count + ' Halbzüge');
  }
  const client = await connect(program);
  const dialog = { print, interactive, ask, confirm: () => ask('Freigabe › ') };
  const handle = createSession(program, client, dialog, draft);
  try {
    print(program + ' · „Analysiere die aktuelle Partie mit Stockfish“ · „Hilfe“ · „Ende“');
    while (true) {
      const command = await ask('Du › ');
      if (command === undefined || /^(ende|exit|quit|beenden)$/i.test(command)) break;
      if (!command) continue;
      try {
        await handle(command);
      } catch (error) {
        if (!interactive) throw error;
        console.error(error.message);
      }
    }
  } finally { client.close(); }
}

try { await main(); }
catch (error) { console.error(error.message); process.exitCode = 1; }
finally { input.close(); }


