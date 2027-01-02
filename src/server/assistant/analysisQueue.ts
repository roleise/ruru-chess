import { createHash, randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { AnalysisQueueStatus, QueueItem, QueueSource } from '../../core/assistant/types.ts';
import { parseGames } from '../../core/pgn.ts';
import type { Library } from '../library.ts';
import { APP_DIR } from '../paths.ts';
import type { AnalysisArchive, AnalysisWork } from './analysisArchive.ts';
import type { PrivateMcp } from './privateMcp.ts';
import { sourcePgn } from './verifiedGame.ts';

type Job = QueueItem & { hash: string; destination: string };
type Checkpoint = Omit<AnalysisQueueStatus, 'items'> & {
  version: 1;
  items: Job[];
  work: AnalysisWork;
};
const digest = (text: string) => createHash('sha256').update(text).digest('hex');
const emptyProgress = { stage: '', done: 0, total: 0, positions: 0, comments: 0 };

export class AnalysisQueue {
  private readonly db: DatabaseSync;
  private readonly lib: Library;
  private readonly mcp: PrivateMcp;
  private readonly archive: AnalysisArchive;
  private readonly notify: (status: AnalysisQueueStatus) => void;
  private job?: Checkpoint;
  private worker?: AbortController;
  private revision = 0;

  constructor(lib: Library, mcp: PrivateMcp, archive: AnalysisArchive,
    notify: (status: AnalysisQueueStatus) => void, file = join(APP_DIR, 'analysis-queue.sqlite')) {
    this.lib = lib;
    this.mcp = mcp;
    this.archive = archive;
    this.notify = notify;
    this.db = new DatabaseSync(file);
    this.db.exec(`PRAGMA synchronous=FULL;
      CREATE TABLE IF NOT EXISTS queue (
        slot INTEGER PRIMARY KEY, revision INTEGER NOT NULL, content TEXT NOT NULL, digest TEXT NOT NULL
      )`);
    const row = this.db.prepare('SELECT revision,content,digest FROM queue WHERE slot=1').get();
    if (!row) return;
    if (typeof row.content !== 'string' || digest(row.content) !== row.digest) throw Error('Invalid analysis checkpoint.');
    const job: Checkpoint = JSON.parse(row.content);
    if (job.version !== 1 || !job.items.length || job.index < 0 || job.index > job.items.length ||
        job.items.some((item, index) => !!item.analysisId !== (index < job.index)))
      throw Error('Incompatible analysis checkpoint.');
    this.revision = Number(row.revision);
    this.job = job;
    if (job.state === 'running') {
      job.state = 'paused';
      this.save();
    }
  }

  status(): AnalysisQueueStatus | null {
    if (!this.job) return null;
    const { id, state, items, index, done, total, stage, positions, comments, error } = this.job;
    return { id, state, index, done, total, stage, positions, comments, error, toby: this.job.work.toby,
      items: items.map(({ dbId, gameId, title, database, plies, analysisId, toby }) =>
        ({ dbId, gameId, title, database, plies, analysisId, toby })) };
  }

  private save() {
    const content = JSON.stringify(this.job);
    const revision = this.revision + 1;
    const write = this.db.prepare(`INSERT INTO queue (slot,revision,content,digest) VALUES (1,?,?,?)
      ON CONFLICT(slot) DO UPDATE SET revision=excluded.revision,content=excluded.content,digest=excluded.digest
      WHERE queue.revision=?`).run(revision, content, digest(content), this.revision);
    if (write.changes !== 1) throw Error('The analysis queue has changed.');
    this.revision = revision;
    this.notify(this.status()!);
  }

  private read(source: QueueSource) {
    if (!source || typeof source.dbId !== 'string' || !Number.isSafeInteger(source.gameId) || source.gameId <= 0)
      throw Error('Invalid database game.');
    const database = this.lib.find(source.dbId);
    const record = this.lib.handle(source.dbId).db.getGame(source.gameId);
    if (!record || record.row.flags & 256 || !record.row.plies) throw Error('The game is unavailable.');
    const text = sourcePgn(this.lib, source.dbId, source.gameId);
    const [parsed] = parseGames(text);
    if (!parsed || parsed.error || parsed.game.root.position().chess960 ||
        parsed.game.mainline().length !== record.row.plies) throw Error('The game cannot be analysed.');
    return { text, database: database.name, title: record.row.white + ' – ' + record.row.black,
      hash: digest(text), plies: record.row.plies };
  }

  private verify(item: Job) {
    const source = this.read(item);
    if (source.hash !== item.hash || source.database !== item.database)
      throw Error('The source game or database has changed. Check the selection.');
    return source.text;
  }

  start(selection: QueueSource[]) {
    if (this.worker || (this.job && this.job.state !== 'completed')) throw Error('Finish the existing queue first.');
    if (!Array.isArray(selection) || !selection.length || selection.length > 100)
      throw Error('Select between 1 and 100 games.');
    const seen = new Set<string>();
    const items: Job[] = [];
    for (const source of selection) {
      const { database, title, hash, plies } = this.read(source);
      const key = source.dbId + '/' + source.gameId;
      if (seen.has(key)) continue;
      seen.add(key);
      items.push({ dbId: source.dbId, gameId: source.gameId, database, title, hash, plies, destination: randomUUID() });
    }
    this.job = { version: 1, id: randomUUID(), items, state: 'paused', index: 0, ...emptyProgress, work: {} };
    this.save();
    return this.resume(this.job.id);
  }

  resume(id: string) {
    const job = this.job;
    if (!job || job.id !== id || this.worker || !['paused', 'error'].includes(job.state)) throw Error('The queue is not paused.');
    this.verify(job.items[job.index]);
    const controller = new AbortController();
    this.worker = controller;
    job.state = 'running';
    job.error = undefined;
    this.save();
    void this.process(job, controller);
    return this.status();
  }

  pause(id: string) {
    const job = this.job;
    if (!job || job.id !== id || !this.worker || job.state !== 'running') throw Error('The queue is not running.');
    // Abort the current search or model request. The last completed block is
    // already durable. An incomplete block is never counted as completed.
    const worker = this.worker;
    this.worker = undefined;
    worker.abort();
    job.state = 'paused';
    this.save();
    return this.status();
  }

  private async process(job: Checkpoint, worker: AbortController) {
    const { signal } = worker;
    try {
      const { client } = await this.mcp.catalogue(signal);
      const databases = await client.call('list_databases', {});
      if (!Array.isArray(databases)) throw Error('Database list unavailable.');
      while (job.index < job.items.length) {
        signal.throwIfAborted();
        const item = job.items[job.index];
        if (!databases.some(d => d.id === item.dbId && d.available)) throw Error('Database unavailable.');
        const text = this.verify(item);
        const source = { dbId: item.dbId, gameId: item.gameId, name: item.database };
        if (!await this.archive.alreadyStored(item.destination, source, item.hash)) {
          signal.throwIfAborted();
          const work = structuredClone(job.work);
          const report = await this.archive.analyze(text, (stage, done, total) => {
            signal.throwIfAborted();
            job.stage = stage;
            job.done = done;
            job.total = total;
            job.positions = work.engine?.scores.length ?? 0;
            job.comments = work.annotation?.comments.length ?? 0;
            job.work = structuredClone(work);
            this.save();
          }, signal, work);
          signal.throwIfAborted();
          this.verify(item);
          await this.archive.store(report, text, source, signal, item.destination);
          item.toby = report.toby;
        } else {
          item.toby = (await this.archive.load(item.destination)).saved.report.toby;
        }
        signal.throwIfAborted();
        item.analysisId = item.destination;
        job.index++;
        job.work = {};
        Object.assign(job, emptyProgress);
        if (job.index === job.items.length) job.state = 'completed';
        this.save();
      }
    } catch (error) {
      if (!signal.aborted) {
        job.state = 'error';
        job.error = (error as Error).message;
        this.save();
      }
    } finally {
      if (this.worker === worker) this.worker = undefined;
    }
  }

  close() {
    if (this.worker && this.job) this.pause(this.job.id);
    this.db.close();
  }
}
