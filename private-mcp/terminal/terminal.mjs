import { createInterface } from 'node:readline';
import { mkdir, readFile, readdir, stat, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { connect, fromBoard, fromRuruDatabase, readPgn, readIntent } from './schach.mjs';
import { analyze } from './analyse.mjs';
import { scoreText, german } from './stockfish.mjs';
import { digest, targets } from './freigabe.mjs';
import { createDialogue } from './werkzeuge.mjs';

const print = text => console.log(text);
const folder = fileURLToPath(new URL('./Entwuerfe/', import.meta.url));
const interactive = process.stdin.isTTY && process.stdout.isTTY;
const input = createInterface({ input: process.stdin, crlfDelay: Infinity });
const lines = input[Symbol.asyncIterator]();
async function ask(prompt) {
  if (interactive) process.stdout.write(prompt);
  return (await lines.next()).value?.trim();
}
function title(game) {
  return [game.headers.White, game.headers.Black].join(' – ') + ' · ' + game.headers.Date;
}
function preview(draft, command) {
  const match = command.match(/(halbz(?:ug|üge|ügen)|vollz(?:ug|üge|ügen)|z(?:ug|üge|ügen))\s*(\d+)(?:\s*(?:bis|[-–])\s*(\d+))?/i);
  const first = Number(match?.[2] ?? 1);
  const last = Number(match?.[3] ?? match?.[2] ?? Infinity);
  let shown = 0;
  for (const node of draft.game.mainline()) {
    const number = node.moveNumber(draft.game.startFullmove, draft.game.startTurn);
    const index = /^halb/i.test(match?.[1] ?? '') ? node.ply : number;
    if (index < first || index > last) continue;
    const label = number + (node.whiteMoved(draft.game.startTurn) ? '.' : '…') + german(node.san);
    print(label + '  [' + node.evalText + ']  ' + node.comment);
    for (const alternative of node.parent.children.slice(1)) {
      const line = [];
      let move = alternative;
      while (move && line.length < 10) {
        const n = move.moveNumber(draft.game.startFullmove, draft.game.startTurn);
        const prefix = move.whiteMoved(draft.game.startTurn) ? n + '.' : line.length ? '' : n + '…';
        line.push(prefix + german(move.san));
        move = move.children[0];
      }
      print('  Variante: ' + line.join(' '));
    }
    shown++;
  }
  if (!shown) print('Dieser Zugbereich ist in der Partie nicht enthalten.');
}
function makeDraft(program, path, text) {
  const game = readPgn(text);
  if (!game.mainline().every(node => node.comment && node.evalText))
    throw Error('Vorschau enthält unvollständige Kommentare oder Bewertungen.');
  return { program, game, title: title(game), path, count: game.mainline().length, hash: digest(text) };
}
async function latestDraft(program) {
  const files = await readdir(folder, { withFileTypes: true }).catch(error => {
    if (error.code === 'ENOENT') return [];
    throw error;
  });
  const drafts = files.filter(file => file.isFile() && file.name.startsWith(program + '-') && file.name.endsWith('.pgn'));
  const paths = await Promise.all(drafts.map(async file => {
    const path = join(folder, file.name);
    return { path, time: (await stat(path)).mtimeMs };
  }));
  paths.sort((a, b) => b.time - a.time);
  if (!paths.length) throw Error('Für dieses Programm liegt noch kein Entwurf vor.');
  return makeDraft(program, paths[0].path, await readFile(paths[0].path, 'utf8'));
}
async function runAnalysis(program, client, instruction) {
  const requested = instruction.match(/partie\s+(?:nr\.?\s*)?(\d+)\s+(?:aus|in)\s+(?:der\s+datenbank\s+)?[„"]?([^"“.,;!?]+?)(?=\s+mit\s+stockfish|\s+und\s+|["“.,;!?]|$)/i);
  if (!requested && /partie\s+(?:nr\.?\s*)?\d+/i.test(instruction))
    throw Error('Bitte die Datenbank nennen, z. B. „Analysiere Partie 123 aus Datenbankname“.');
  const request = requested && { database: requested[2].trim(), gameId: Number(requested[1]) };
  if (request && (!Number.isSafeInteger(request.gameId) || request.gameId < 1)) throw Error('Ungültige Partie-ID.');
  if (request && program === 'ChessRoller' && !/^öffne\b/i.test(instruction))
    throw Error('Bitte „Öffne Partie … aus … und analysiere sie“ eingeben, um den Brettwechsel ausdrücklich anzufordern.');
  const source = request && program === 'RuruChess' ?
    await fromRuruDatabase(client, request) : await fromBoard(client, request);
  const game = source.game;
  const count = game.mainline().length;
  print(program + ' · ' + source.source + ' · ' + title(game) + ' · ' + count + ' Halbzüge');
  const started = Date.now();
  const result = await analyze(game, instruction, (stage, done, total) => {
    if (done === total || done % 10 === 0) print(stage + ' ' + done + '/' + total);
  });
  const draft = makeDraft(program, join(folder, program + '-' + randomUUID() + '.pgn'), result.text);
  await mkdir(folder, { recursive: true, mode: 0o700 });
  await writeFile(draft.path, result.text, { flag: 'wx', mode: 0o600 });
  if (digest(await readFile(draft.path, 'utf8')) !== draft.hash) throw Error('Vorschau konnte nicht verifiziert werden.');
  print(result.engineName + ' · ' + (count + 1) + ' Stellungen · ' + result.rechecked + ' vertieft');
  if (result.calls) print('Qwen3.5 4B · ' + result.calls + ' Anfragen · ' + result.selected + '/' + result.options +
    ' gültige Auswahlen · max. ' + result.maxTokens + ' Eingabetokens');
  print('Geprüft: ' + count + ' Kommentare und Bewertungen · ' + result.variations +
    ' neue Nebenvarianten · ' + ((Date.now() - started) / 1000).toFixed(1) + ' s');
  print('Vorschau: ' + draft.path);
  const changes = result.rows.filter(row => row.critical).sort((a, b) => (b.loss ?? 0) - (a.loss ?? 0));
  for (const row of changes.slice(0, 3)) {
    print(row.label + '  ' + scoreText(row.before) + ' → ' + scoreText(row.after) + '  ' + row.comment);
  }
  const example = program === 'RuruChess' ? 'Annotated Games' : 'MySpiele';
  print('Die Datenbank wartet auf deine Freigabe. „Zeig mir Zug 26“, „Ziele“ oder „Speichere die Kopie in ' + example + '“.');
  return draft;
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
  const handle = createDialogue(client, dialog);
  try {
    print(program + ' · „Analysiere die aktuelle Partie mit Stockfish“ · „Hilfe“ · „Ende“');
    while (true) {
      const command = await ask('Du › ');
      if (command === undefined || /^(ende|exit|quit|beenden)$/i.test(command)) break;
      if (!command) continue;
      try {
        if (/^(hilfe|\?)$/i.test(command)) {
          print('Analysiere die aktuelle Partie mit Stockfish. Erkläre Taktik, Spielaufbau und Varianten.');
          print('RuruChess: Analysiere Partie 123 aus Datenbankname.');
          print('ChessRoller: Öffne Partie 123 aus Datenbankname und analysiere sie.');
          print('Letzte Vorschau · Zeig mir die Züge 26 bis 29 · Zeig mir Halbzug 52 · Vorschau · Ziele');
          print('Speichere die Kopie in ' + (program === 'RuruChess' ? 'Annotated Games' : 'MySpiele') + ' · Ende');
          print('Werkzeuge · Werkzeugsuche … · Schema NAME · Werkzeug NAME {"feld":"wert"}');
          print('Zeige Halbzüge 5 bis 7 · Wer hat die weißen Steine vor sich? · Nächste Seite');
          print('Übersetze ins Deutsche: White wins the exchange. · Übersetze ins Englische: …');
        } else if (/^(ziele|zieldatenbanken|wo kann ich speichern\??)$/i.test(command)) {
          print('Ziele: ' + targets(program, await client.databases()).map(db => db.title).join(', '));
        } else if (/^(?:öffne (?:die )?)?letzte vorschau$/i.test(command)) {
          draft = await latestDraft(program);
          print('Vorschau geöffnet: ' + draft.title + ' · ' + draft.count + ' Halbzüge · ' + draft.path);
        } else if (/^vorschau$/i.test(command) || (draft && /^(?:zeig|zeige|lies|was steht|wie lautet).*\b(?:halbzug|vollzug|zug|halbzüge|vollzüge|züge)\s+\d+/i.test(command) && !/stockfish|bewert|analys/i.test(command))) {
          if (!draft) throw Error('Bitte zuerst eine Partie analysieren.');
          preview(draft, command);
        } else if (/\b(analysier\w*|kommentier\w*|annotier\w*|untersuch\w*|prüf\w*)\b/i.test(command) &&
          /\b(partie|spiel|hauptlinie|jeden halbzug)\b/i.test(command) && !readIntent(command) &&
          !/^(?:übersetze|übersetzung|en-de|de-en|werkzeug|werkzeugsuche|schema|hilfe)\b/i.test(command)) {
          if (/\b(nicht|kein(?:e|en)?|ohne stockfish)\b/i.test(command.replace(/(?:nicht|ohne)\s+(?:in der datenbank\s+)?speichern/gi, '')))
            throw Error('Bitte den Analyseauftrag eindeutig formulieren.');
          draft = await runAnalysis(program, client, command);
        } else {
          const save = command.match(/^(?:bitte\s+)?(?:speichere|importiere|übernimm)\s+(?:bitte\s+)?(?:die\s+)?(?:kommentierte\s+)?kopie\s+in\s+(.+?)\.?$/i);
          if (!save) {
            await handle(command);
            continue;
          }
          if (!interactive) throw Error('Datenbankfreigaben sind nur im interaktiven Terminal möglich.');
          const stored = await client.publishCopy({ ...dialog, draft, destination: save[1] });
          if (stored) draft = undefined;
        }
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

