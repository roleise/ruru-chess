import { randomBytes, createHash } from 'node:crypto';
import { readFile, writeFile, mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { pathToFileURL } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';
import { createReadStream } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { selectSession } from './schach.mjs';

export const digest = text => createHash('sha256').update(text).digest('hex');
export const targets = (program, dbs) => dbs.filter(db =>
  db.available && !db.readOnly && (program === 'RuruChess' ? db.canSaveCopy === true : db.role === 'default'));

async function askApproval({ confirm, print, separatePrompt }, details) {
  const required = 'Freigabe ' + randomBytes(4).toString('hex');
  if (!separatePrompt) {
    print(details);
    print('Zum Ausführen exakt „' + required + '“ eingeben. Jede andere Antwort bricht ab.');
  }
  if (await confirm(details, required) === required) return true;
  print('Abgebrochen. Keine Änderung ausgeführt.');
  return false;
}

async function fileDigest(uri) {
  const path = fileURLToPath(uri);
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest('hex');
}

async function snapshot(client, name, args) {
  const data = {};
  if (name === 'sync_source') {
    data.source = await client.invoke('list_sync_sources');
  } else if (name !== 'create_database') {
    const sessions = await client.sessions();
    const session = args.sessionId ? sessions.find(s => s.id === args.sessionId) : selectSession(sessions);
    if (!session || session.busy) throw Error('Brettfenster fehlt oder ist beschäftigt.');
    const pos = await client.position(session.id);
    data.board = { id: session.id, game: session.gameUri, white: session.white, black: session.black,
      dbId: session.dbId, mode: session.gameMode, ply: pos.ply, path: pos.currentPathKey, fen: pos.fen,
      pgn: digest(pos.pgn ?? '') };
    if (name === 'save_kibitzer_options_as_default' || name === 'update_player')
      data.engines = await client.invoke('list_kibitzers', { sessionId: session.id });
  }
  if (['copy_games', 'save_game', 'import_file', 'create_database'].includes(name)) {
    const dbs = await client.databases();
    const id = args.dbId ?? data.board?.dbId;
    if (id && !args.newDatabase) {
      data.target = dbs.find(db => db.id === id);
      if (!data.target?.available) throw Error('Zieldatenbank nicht verfügbar.');
    }
    if (name === 'import_file') data.file = await fileDigest(args.uri);
    if (name === 'create_database' || args.newDatabase) data.databases = dbs;
  }
  return data;
}

export async function authorizeAction(client, tool, args, dialog, execute) {
  const name = tool.name;
  const before = await snapshot(client, name, args);
  if (before.board) args.sessionId = before.board.id;
  const label = name === 'set_comment' && args.comment === '' ? 'Kommentar löschen' : tool.description;
  const context = { ...before };
  if (context.databases) delete context.databases;
  const details = [client.program + ' · ' + name + ' · ' + label,
    JSON.stringify(args, null, 2), JSON.stringify(context, null, 2)].join('\n');
  const fingerprint = digest(JSON.stringify([name, args, before]));
  if (!await askApproval(dialog, details)) return null;
  const after = await snapshot(client, name, args);
  if (digest(JSON.stringify([name, args, after])) !== fingerprint)
    throw Error('Auftrag, Brett, Datei oder Ziel geändert. Neue Freigabe erforderlich.');
  return execute();
}

export async function publish({ client, program, draft, destination, confirm, print, separatePrompt }, importCopy) {
  if (!draft || draft.program !== program) throw Error('Bitte zuerst die passende Vorschau öffnen.');
  const available = targets(program, await client.databases());
  const matches = available.filter(item => item.title === destination);
  if (matches.length !== 1)
    throw Error('Zieldatenbank nicht eindeutig. Bitte „Ziele“ eingeben.');
  const db = { ...matches[0] };
  const session = { ...selectSession(await client.sessions()) };
  if (session.busy) throw Error('Das Brettfenster ist beschäftigt.');
  const file = await readFile(draft.path, 'utf8');
  if (digest(file) !== draft.hash) throw Error('Die Vorschau wurde geändert. Bitte neu öffnen.');
  const details = ['Import einer neuen Partie in ' + program + ' / ' + db.title + ' (' + db.id + ')',
    draft.title + ' · ' + draft.count + ' Halbzüge · ' + draft.path, 'SHA-256 ' + draft.hash].join('\n');
  if (!await askApproval({ confirm, print, separatePrompt }, details)) return false;
  const current = targets(program, await client.databases()).find(d => d.id === db.id && d.title === db.title);
  const board = selectSession(await client.sessions());
  if (!current || board.id !== session.id || board.busy || board.gameUri !== session.gameUri)
    throw Error('Ziel oder Brettfenster hat sich geändert. Neue Freigabe erforderlich.');
  if (digest(await readFile(draft.path, 'utf8')) !== draft.hash) throw Error('Vorschau inzwischen geändert.');
  // ChessRoller beschränkt den Dateiimport auf freigegebene Ordner.
  const root = program === 'ChessRoller' ? '/Volumes/SD Card' : homedir();
  const staging = await mkdtemp(join(root, '.schach-zwischenablage-'));
  const tempFile = join(staging, 'Kopie.pgn');
  let submitted = false;
  try {
    await writeFile(tempFile, file, { flag: 'wx', mode: 0o600 });
    submitted = true;
    const job = await importCopy({ uri: pathToFileURL(tempFile).href, dbId: db.id, sessionId: session.id });
    if (job?.dbId && job.dbId !== db.id) throw Error('Abweichende Import-ID.');
    for (let i = 0; i < 60; i++) {
      await sleep(500);
      const state = (await client.sessions()).find(s => s.id === session.id);
      if (!state || state.busy || !state.lastImport) continue;
      const result = state.lastImport;
      if (result.dbId !== db.id) continue;
      submitted = false;
      if (result.status !== 'complete' || result.added !== 1 || result.skipped)
        throw Error('Importstatus: ' + JSON.stringify(result));
      print('Eine kommentierte Kopie in „' + db.title + '“ gespeichert.');
      return true;
    }
    throw Error('Importabschluss noch offen. Vor einem erneuten Versuch bitte das Ziel prüfen.');
  } finally {
    if (!submitted) await rm(staging, { recursive: true, force: true });
    else print('Importstatus unklar. Temporäre Datei für die Prüfung erhalten: ' + tempFile);
  }
}

