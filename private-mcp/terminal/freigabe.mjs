import { randomBytes, createHash } from 'node:crypto';
import { readFile, writeFile, mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { pathToFileURL } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';
import { selectSession } from './schach.mjs';

export const digest = text => createHash('sha256').update(text).digest('hex');
export const targets = (program, dbs) => dbs.filter(db =>
  db.available && !db.readOnly && (program === 'RuruChess' ? db.canSaveCopy === true : db.role === 'default'));

export async function publish({ client, program, draft, destination, confirm, print }) {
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
  const token = randomBytes(4).toString('hex');
  const required = 'Freigabe ' + token;
  print('Import einer neuen Partie in ' + program + ' / ' + db.title + ' (' + db.id + ')');
  print(draft.title + ' · ' + draft.count + ' Halbzüge · ' + draft.path);
  print('SHA-256 ' + draft.hash);
  print('Zum Speichern exakt „' + required + '“ eingeben. Jede andere Antwort bricht ab.');
  if (await confirm() !== required) {
    print('Abgebrochen. Die Vorschau bleibt erhalten.');
    return false;
  }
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
    const job = await client.importCopy(pathToFileURL(tempFile).href, db.id, session.id);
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

