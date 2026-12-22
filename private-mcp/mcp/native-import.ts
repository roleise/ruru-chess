import {openReadSnapshot} from './read-snapshot.ts';
import type {GameDatabase} from '../src/server/db/store.ts';
import type {ImportProgress} from '../src/server/db/importer.ts';

/** Copy a native Ruru database into an isolated staging database. */
export function importNativeDatabase(file: string, target: GameDatabase, signal: AbortSignal): ImportProgress {
  const snapshot = openReadSnapshot(file);
  try {
    const ids = snapshot.db.allIds();
    if (!ids.length || ids.length > 100_000) throw new Error('Native database game count outside isolated import limit');
    target.db.exec('BEGIN');
    try {
      for (const id of ids) {
        signal.throwIfAborted();
        const game = snapshot.db.getGame(id);
        if (!game) throw new Error('Native database contains a missing game');
        target.insertGame({headers:game.headers,tokens:game.tokens,comments:game.comments,fen:game.fen,flags:game.row.flags,plies:game.row.plies});
      }
      snapshot.verify();
      target.db.exec('COMMIT');
    } catch (e) {
      target.rollback();
      throw e;
    }
    return {phase:'done',games:ids.length,bytes:0,totalBytes:0,errors:0,skipped:0};
  } finally {
    snapshot.close();
  }
}
