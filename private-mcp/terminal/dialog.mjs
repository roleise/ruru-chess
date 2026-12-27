import { mkdir, readFile, readdir, stat, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { homedir } from 'node:os';
import { existsSync } from 'node:fs';
import { fromBoard, fromRuruDatabase, readPgn, readIntent } from './schach.mjs';
import { analyze } from './analyse.mjs';
import { scoreText, german } from './stockfish.mjs';
import { digest, targets } from './freigabe.mjs';
import { createDialogue } from './werkzeuge.mjs';
import { createFollowups, isFollowup } from './rueckfragen.mjs';

const resources = fileURLToPath(new URL('.', import.meta.url));
export const folder = process.env.SCHACH_DRAFTS || (existsSync(join(resources, 'tools')) ?
  join(homedir(), 'Documents/Schachassistent/Entwuerfe') : join(resources, 'Entwuerfe')) + '/';
function title(game) {
  return [game.headers.White, game.headers.Black].join(' – ') + ' · ' + game.headers.Date;
}
function preview(draft, command, print) {
  const match = command.match(/(halbz(?:ug|üge|ügen)|vollz(?:ug|üge|ügen)|z(?:ug|üge|ügen))\s*(\d+)(?:\s*(?:bis|[-–])\s*(\d+))?/i);
  const first = Number(match?.[2] ?? 1);
  const last = Number(match?.[3] ?? match?.[2] ?? Infinity);
  let shown = 0;
  let selected;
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
    selected = node;
  }
  if (!shown) print('Dieser Zugbereich ist in der Partie nicht enthalten.');
  return shown === 1 ? selected : undefined;
}
export function makeDraft(program, path, text) {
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
async function runAnalysis(program, client, instruction, dialog) {
  const { print } = dialog;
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
    dialog.progress?.(stage, done, total);
    if (!dialog.progress && stage !== 'Vertiefung' && (done === total || done % 10 === 0)) print(stage + ' ' + done + '/' + total);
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

export function createSession(program, client, dialog, draft) {
  const { print } = dialog;
  const handle = createDialogue(client, dialog);
  const followup = createFollowups(dialog);
  let selected;
  return async (command, nodeId) => {
    if (isFollowup(command)) {
      const current = nodeId === undefined ? selected : draft?.game.allNodes().find(n => n.id === nodeId);
      if (nodeId !== undefined && !current?.parent) throw Error('Die Vorschau hat sich geändert. Bitte den Zug erneut auswählen.');
      await followup(draft, current, command);
    } else if (/^(hilfe|\?)$/i.test(command)) {
      print('Letzte Vorschau · Zeig mir Halbzug 52 · Warum ist dieser Zug schlechter?');
      print('Vergleiche 26…Txb3 mit 26…Lf8 · Was passiert, wenn Weiß Dc1 spielt?');
      print('Analysiere die aktuelle Partie mit Stockfish. Erkläre Taktik, Spielaufbau und Varianten.');
      print('RuruChess: Analysiere Partie 123 aus Datenbankname.');
      print('ChessRoller: Öffne Partie 123 aus Datenbankname und analysiere sie.');
      print('Letzte Vorschau · Zeig mir die Züge 26 bis 29 · Zeig mir Halbzug 52 · Vorschau · Ziele');
      print('Speichere die Kopie in ' + (program === 'RuruChess' ? 'Annotated Games' : 'MySpiele') + ' · Ende');
      print('Werkzeuge · Werkzeugsuche … · Schema NAME · Werkzeug NAME {"feld":"wert"}');
      print('Zeige Halbzüge 5 bis 7 · Wer hat die weißen Steine vor sich? · Nächste Seite');
      print('Übersetze ins Deutsche: White wins the exchange. · Übersetze ins Englische: …');
    } else if (/^(ziele|zieldatenbanken|wo kann ich speichern\??)$/i.test(command)) {
      const available = targets(program, await client.databases()).map(db => db.title);
      dialog.targets?.(available);
      print('Ziele: ' + available.join(', '));
    } else if (/^(?:öffne (?:die )?)?letzte vorschau$/i.test(command)) {
      draft = await latestDraft(program);
      selected = undefined;
      dialog.preview?.(draft);
      print('Vorschau geöffnet: ' + draft.title + ' · ' + draft.count + ' Halbzüge · ' + draft.path);
    } else if (/^vorschau$/i.test(command) || (draft && /^(?:zeig|zeige|lies|was steht|wie lautet).*\b(?:halbzug|vollzug|zug|halbzüge|vollzüge|züge)\s+\d+/i.test(command) && !/stockfish|bewert|analys/i.test(command))) {
      if (!draft) throw Error('Bitte zuerst eine Partie analysieren.');
      selected = preview(draft, command, print);
    } else if (/\b(analysier\w*|kommentier\w*|annotier\w*|untersuch\w*|prüf\w*)\b/i.test(command) &&
      /\b(partie|spiel|hauptlinie|jeden halbzug)\b/i.test(command) && !readIntent(command) &&
      !/^(?:übersetze|übersetzung|en-de|de-en|werkzeug|werkzeugsuche|schema|hilfe)\b/i.test(command)) {
      if (/\b(nicht|kein(?:e|en)?|ohne stockfish)\b/i.test(command.replace(/(?:nicht|ohne)\s+(?:in der datenbank\s+)?speichern/gi, '')))
        throw Error('Bitte den Analyseauftrag eindeutig formulieren.');
      draft = await runAnalysis(program, client, command, dialog);
      selected = undefined;
      dialog.preview?.(draft);
    } else {
      const save = command.match(/^(?:bitte\s+)?(?:speichere|importiere|übernimm)\s+(?:bitte\s+)?(?:die\s+)?(?:kommentierte\s+)?kopie\s+in\s+(.+?)\.?$/i);
      if (!save) {
        await handle(command);
        return;
      }
      if (!dialog.interactive) throw Error('Datenbankfreigaben sind nur im interaktiven Terminal möglich.');
      const stored = await client.publishCopy({ ...dialog, draft, destination: save[1] });
      if (stored) {
        draft = undefined;
        selected = undefined;
        dialog.preview?.(null);
      }
    }
  };
}

