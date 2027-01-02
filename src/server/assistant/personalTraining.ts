import { createHash, randomUUID } from 'node:crypto';
import { userInfo } from 'node:os';
import { join } from 'node:path';
import { existsSync, mkdirSync } from 'node:fs';
import { readdir, readFile, stat, mkdir, rename, writeFile } from 'node:fs/promises';
import { DatabaseSync } from 'node:sqlite';
import { compareMemory, memoryCards } from '../../core/assistant/memory.ts';
import type { MemoryCard } from '../../core/assistant/types.ts';
import { parseGames } from '../../core/pgn.ts';
import { Position } from '../../core/chess.ts';
import type { PersonalProfile, ProofJob, TrainingCard, TrainingEntry, ExerciseResult, ExerciseSolution, PlanSelection } from '../../core/assistant/types.ts';
import type { PlanExercise } from './planAnnotations.ts';
import { APP_DIR } from '../paths.ts';
import { openingProgress } from '../training.ts';
import type { Library } from '../library.ts';
import type { AnalysisArchive } from './analysisArchive.ts';
import { sourcePgn } from './verifiedGame.ts';

const digest = (text: string) => createHash('sha256').update(text).digest('hex');
const base = new URL('../../../private-mcp/mcp/verified/', import.meta.url);
// Optional legacy drafts are read locally. The desktop uses its own profile.
export const savedFolder = process.env.RURU_PRIVATE_PROFILE
  ? join(process.env.RURU_PRIVATE_PROFILE, 'Drafts')
  : join(userInfo().homedir, 'Documents', 'Ruru', 'Drafts');
const localFolder = join(APP_DIR, 'assistant-training');
type Rules = {
  draft: (pgn: string, origin: string, records?: unknown[]) => unknown;
  proveMate: (drafts: unknown[], entry: TrainingEntry, signal: AbortSignal) =>
    Promise<{ id: string; pv: string[]; engine: string; ms: number }>;
  buildPersonalProfile: (drafts: unknown[], aliases: string[], supplements: Map<string, unknown>, repertoire?: unknown) => Omit<PersonalProfile, 'names' | 'openings' | 'cards' | 'skipped' | 'proofGames'>;
};
type Pending = { solution: ExerciseSolution; expires: number };
type ProofSelection = Pick<ProofJob, 'id' | 'games' | 'critical' | 'names'> & { keys: string[] };
type ProofCheckpoint = { selection: ProofSelection; done: number; engine?: string };
type Round = { ids: string[]; attempts: Set<string>; expires: number };
type PositionEntry = Pick<TrainingEntry, 'fen' | 'title' | 'side' | 'label'> & { original?: string; plan?: PlanExercise['plan'] };

async function legacyRecords(text: string, folder: string) {
  const hash = digest(text);
  const file = join(folder, '.Brettnachweise', 'RuruChess-' + hash + '.json');
  const raw = await readFile(file, 'utf8').catch(error => {
    if (error.code === 'ENOENT') return;
    throw error;
  });
  if (!raw) return;
  const data = JSON.parse(raw);
  if (data.version !== 1 || data.hash !== hash || data.program !== 'RuruChess' ||
      !Array.isArray(data.records) || digest(JSON.stringify(data.records)) !== data.digest)
    throw Error('Invalid board evidence.');
  return data.records;
}

export async function draftFiles(folder: string) {
  const files = await readdir(folder, { withFileTypes: true }).catch(error => {
    if (error.code === 'ENOENT') return [];
    throw error;
  });
  const paths = files.filter(f => f.isFile() && f.name.startsWith('RuruChess-') && f.name.endsWith('.pgn'))
    .map(f => join(folder, f.name));
  const entries = await Promise.all(paths.map(async path => ({ path, modified: (await stat(path)).mtimeMs })));
  return entries.sort((a, b) => b.modified - a.modified);
}

type Draft = { text: string; modified: number; records?: unknown[] };
const cacheFile = join(localFolder, 'draft-cache.json');
let pendingDrafts: Promise<Draft[]> | undefined;

async function readDrafts() {
  const files = await draftFiles(savedFolder);
  const drafts: Draft[] = [];
  for (const file of files) {
    const text = await readFile(file.path, 'utf8');
    const records = await legacyRecords(text, savedFolder);
    drafts.push({ text, modified: file.modified, records });
  }
  await mkdir(localFolder, { recursive: true, mode: 0o700 });
  const temp = cacheFile + '.' + randomUUID();
  await writeFile(temp, JSON.stringify(drafts), { mode: 0o600, flag: 'wx' });
  await rename(temp, cacheFile);
  return drafts;
}

// Multiple dialogs may request the same folder. A slow external volume must
// not occupy all filesystem workers or block the current training session.
async function availableDrafts() {
  pendingDrafts ??= readDrafts().finally(() => { pendingDrafts = undefined; });
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const result = await Promise.race([pendingDrafts, new Promise<undefined>(resolve => {
      timer = setTimeout(() => resolve(undefined), 1500);
    })]);
    if (result) return result;
    return JSON.parse(await readFile(cacheFile, 'utf8')) as Draft[];
  } finally { clearTimeout(timer); }
}

export class PersonalTraining {
  private readonly lib: Library;
  private readonly archive: AnalysisArchive;
  private db?: DatabaseSync;
  private readonly rounds = new Map<string, Round>();
  private readonly pending = new Map<string, Pending>();
  private readonly running = new Set<string>();
  private checking = false;
  private paused = false;
  private readonly memoryRounds = new Map<string, { cards: MemoryCard[]; expires: number }>();

  constructor(lib: Library, archive: AnalysisArchive) {
    this.lib = lib;
    this.archive = archive;
  }

  private storage() {
    if (this.db) return this.db;
    mkdirSync(localFolder, { recursive: true, mode: 0o700 });
    const db = new DatabaseSync(join(localFolder, 'training.sqlite'));
    db.exec(`CREATE TABLE IF NOT EXISTS positions (
      id TEXT PRIMARY KEY, fen TEXT NOT NULL, title TEXT NOT NULL, label TEXT NOT NULL,
      side TEXT NOT NULL, original TEXT, attempts INTEGER NOT NULL DEFAULT 0,
      review INTEGER NOT NULL DEFAULT 0, successes INTEGER NOT NULL DEFAULT 0, lastRound TEXT
    );
    CREATE TABLE IF NOT EXISTS preferences (name TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS mate_proofs (id TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS position_proofs (id TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS proof_job (
      slot INTEGER PRIMARY KEY CHECK(slot=1), selection TEXT NOT NULL, done INTEGER NOT NULL, engine TEXT
    );
    CREATE TABLE IF NOT EXISTS plan_context (
      id TEXT PRIMARY KEY, label TEXT NOT NULL, rating INTEGER NOT NULL, probability REAL NOT NULL, reference_line TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS memory (
      id TEXT PRIMARY KEY, attempts INTEGER NOT NULL, successes INTEGER NOT NULL,
      difficult INTEGER NOT NULL, lastRound TEXT NOT NULL
    );`);
    const legacy = join(savedFolder, '.RuruChess-Training.sqlite');
    if (existsSync(legacy) && !db.prepare("SELECT value FROM preferences WHERE name='migrated'").get()) {
      const old = new DatabaseSync(legacy, { readOnly: true });
      try {
        const columns = old.prepare('PRAGMA table_info(positions)').all().map(row => row.name);
        const records = old.prepare('SELECT * FROM positions').all();
        const insert = db.prepare(`INSERT OR IGNORE INTO positions
          (id,fen,title,label,side,original,attempts,review,successes,lastRound) VALUES (?,?,?,?,?,?,?,?,?,?)`);
        db.exec('BEGIN IMMEDIATE');
        try {
          for (const row of records) {
            if (typeof row.fen !== 'string' || row.id !== row.fen.split(' ').slice(0, 4).join(' ') ||
                Position.fromFen(row.fen).status() !== 'ongoing') throw Error('Invalid saved exercise.');
            insert.run(row.id, row.fen, row.title, row.label, row.side, row.original, row.attempts, row.review,
              columns.includes('successes') ? row.successes : 0, columns.includes('lastRound') ? row.lastRound : null);
          }
          db.prepare("INSERT INTO preferences VALUES ('migrated','1')").run();
          db.exec('COMMIT');
        } catch (error) {
          db.exec('ROLLBACK');
          throw error;
        }
      } catch (error) {
        db.close();
        throw error;
      } finally {
        old.close();
      }
    }
    this.db = db;
    return db;
  }

  private cards(): TrainingCard[] {
    const rows = this.storage().prepare(`SELECT p.id,p.fen,p.title,p.label,p.side,p.attempts,p.review,p.successes,
      t.label AS planLabel,t.rating,t.probability FROM positions p LEFT JOIN plan_context t ON p.id=t.id
      ORDER BY p.review DESC, p.attempts, p.rowid`).all();
    return rows.map(({ planLabel, rating, probability, ...row }) => ({
      ...row, review: !!row.review,
      ...(typeof planLabel === 'string' ? { plan: { label: planLabel, rating, probability } } : {}),
    })) as TrainingCard[];
  }

  async drafts(id?: string) {
    const list: Array<{id: string; label: string; game: string}> = [];
    for (const file of await availableDrafts()) {
      const pgn = file.text;
      const hash = digest(pgn);
      if (id && hash !== id) continue;
      const [parsed] = parseGames(pgn);
      if (!parsed || parsed.error || !parsed.game.mainline().length) continue;
      const { White, Black } = parsed.game.headers;
      const game = digest(JSON.stringify([White, Black, parsed.game.headers.Date, parsed.game.headers.Event,
        parsed.game.headers.Round, parsed.game.startFen, parsed.game.mainline().map(n => n.san)]));
      const entry = { id: hash, game, label: White + ' – ' + Black + ' · ' + new Date(file.modified).toISOString().slice(0, 16).replace('T', ' ') };
      if (id) return { ...entry, pgn, ply: 1 };
      if (!list.some(item => item.id === hash)) list.push(entry);
    }
    if (id) throw Error('The game has changed.');
    return list;
  }

  playerNames(): string[] {
    const stored = this.storage().prepare("SELECT value FROM preferences WHERE name='players'").get()?.value;
    return typeof stored === 'string' ? JSON.parse(stored) : ['Player'];
  }

  private async profileData(selected?: string[]) {
    const db = this.storage();
    const names = selected ?? this.playerNames();
    if (!Array.isArray(names) || names.length > 50 || names.some(n => typeof n !== 'string' || !n.trim() || n.length > 200))
      throw Error('Invalid player names.');
    const rules: Rules = await import(new URL('personal.mjs', base).href);
    const drafts: unknown[] = [];
    let skipped = 0;
    const legacy = await availableDrafts();
    for (const file of legacy) {
      try {
        drafts.push(rules.draft(file.text, 'Local PGN', file.records));
      } catch { skipped++; }
    }
    for (const entry of await this.archive.list()) {
      try {
        const { saved } = await this.archive.load(entry.id);
        drafts.push(rules.draft(saved.report.pgn, 'Ruru Assistant', saved.report.evidence));
      } catch { skipped++; }
    }
    for (const entry of this.lib.entries.filter(db => db.kind === 'user' || db.kind === 'mygames')) {
      if (this.lib.busy(entry.id)) continue;
      const gameDb = this.lib.handle(entry.id).db;
      for (const id of gameDb.search({ annotated: true, deleted: false })) {
        try {
          drafts.push(rules.draft(sourcePgn(this.lib, entry.id, id), entry.name + ' · #' + id));
        } catch { skipped++; }
      }
    }
    const stored = new Map<string, unknown>();
    for (const row of db.prepare('SELECT id, value FROM position_proofs').all()) {
      if (typeof row.id === 'string' && typeof row.value === 'string') stored.set(row.id, JSON.parse(row.value));
    }
    const { prepareProofs } = await import(new URL('positionProofs.mjs', base).href);
    const games: Map<string, { id: string; title: string; tasks: Array<{ key: string; critical: boolean }> }> =
      prepareProofs(drafts, names, stored);
    return { names, skipped, drafts, rules, games };
  }

  private proofCheckpoint(): ProofCheckpoint | undefined {
    const row = this.storage().prepare('SELECT selection,done,engine FROM proof_job WHERE slot=1').get();
    if (!row) return;
    const selection: ProofSelection = JSON.parse(String(row.selection));
    const done = Number(row.done);
    if (!Array.isArray(selection.keys) || !Array.isArray(selection.games) || !Number.isSafeInteger(done) ||
        done < 0 || done >= selection.keys.length || typeof selection.critical !== 'boolean')
      throw Error('Invalid board evidence checkpoint.');
    return { selection, done, engine: typeof row.engine === 'string' ? row.engine : undefined };
  }

  proofJob(): ProofJob | undefined {
    const saved = this.proofCheckpoint();
    if (!saved) return;
    const { keys, ...selection } = saved.selection;
    return { ...selection, done: saved.done, total: keys.length, engine: saved.engine, running: this.checking };
  }

  discardProofs(id: string) {
    if (this.checking || this.proofCheckpoint()?.selection.id !== id) throw Error('The board evidence job has changed.');
    this.storage().prepare('DELETE FROM proof_job WHERE slot=1').run();
    return { ok: true };
  }

  async checkProofs(ids: string[], critical: boolean, signal: AbortSignal, progress: (done: number, total: number) => void,
      resumeId?: string) {
    const saved = this.proofCheckpoint();
    if (this.checking || (saved ? saved.selection.id !== resumeId : resumeId !== undefined))
      throw Error('The board evidence job has changed.');
    if (saved) {
      ids = saved.selection.games.map(game => game.id);
      critical = saved.selection.critical;
    }
    if (!Array.isArray(ids) || !ids.length || new Set(ids).size !== ids.length || typeof critical !== 'boolean')
      throw Error('Invalid selection.');
    this.checking = true;
    this.paused = false;
    try {
      const { games, names } = await this.profileData(saved?.selection.names);
      const selection = ids.map(id => {
        const game = games.get(id);
        if (!game) throw Error('The profile has changed.');
        return game;
      });
      const keys = selection.flatMap(game => game.tasks.filter(task => !critical || task.critical).map(task => task.key));
      const db = this.storage();
      const job = saved?.selection ?? { id: randomUUID(), games: selection.map(game => ({ id: game.id, title: game.title })),
        names, critical, keys };
      let done = saved?.done ?? 0;
      const total = job.keys.length;
      if (keys.length !== total - done || keys.some((key, index) => key !== job.keys[done + index]))
        throw Error('The board evidence selection has changed. Check the games before restarting.');
      if (!total) return { done: 0, total: 0, paused: false };
      if (!saved) db.prepare('INSERT INTO proof_job (slot,selection,done) VALUES (1,?,0)').run(JSON.stringify(job));
      progress(done, total);
      const { fillProofs } = await import(new URL('positionProofs.mjs', base).href);
      const insert = db.prepare('INSERT INTO position_proofs (id,value) VALUES (?,?)');
      const advance = db.prepare('UPDATE proof_job SET done=? WHERE slot=1 AND done=?');
      const finish = db.prepare('DELETE FROM proof_job WHERE slot=1 AND done=?');
      await fillProofs(selection, critical, (id: string, record: unknown) => {
        if (signal.aborted) return;
        if (id !== job.keys[done]) throw Error('The board evidence job has changed.');
        db.exec('BEGIN IMMEDIATE');
        try {
          insert.run(id, JSON.stringify(record));
          const result = done + 1 === total ? finish.run(done) : advance.run(done + 1, done);
          if (result.changes !== 1) throw Error('The board evidence job has changed.');
          db.exec('COMMIT');
        } catch (error) {
          db.exec('ROLLBACK');
          throw error;
        }
        progress(++done, total);
      }, () => this.paused || signal.aborted, (engine: string) => {
        if (saved?.engine && saved.engine !== engine) throw Error('Stockfish has changed. Start a new board evidence check.');
        if (!saved?.engine) db.prepare('UPDATE proof_job SET engine=? WHERE slot=1').run(engine);
      });
      return { done, total, paused: done < total };
    } finally { this.checking = false; }
  }

  pauseProofs() {
    this.paused = true;
  }

  async profile(selected?: string[], verify?: { id: string; signal: AbortSignal }): Promise<PersonalProfile> {
    const db = this.storage();
    const { names, skipped, drafts, rules, games } = await this.profileData(selected);
    const proofGames = [...games.values()].map(({ id, title, tasks }) => ({
      id, title, missing: tasks.length, critical: tasks.filter(task => task.critical).length,
    }));
    const supplements = new Map<string, unknown>();
    for (const row of db.prepare('SELECT id, value FROM mate_proofs').all()) {
      if (typeof row.id === 'string' && typeof row.value === 'string') supplements.set(row.id, JSON.parse(row.value));
    }
    const { readRepertoire } = await import(new URL('repertoire.mjs', base).href);
    const repertoire = await readRepertoire(savedFolder, 'RuruChess').catch(() => undefined);
    let result = rules.buildPersonalProfile(drafts, names, supplements, repertoire);
    if (verify) {
      const entry = result.entries.find(e => e.id === verify.id && e.canVerify);
      if (!entry) throw Error('The position has changed.');
      const proof = await rules.proveMate(drafts, entry, verify.signal);
      verify.signal.throwIfAborted();
      supplements.set(proof.id, proof);
      result = rules.buildPersonalProfile(drafts, names, supplements, repertoire);
      if (!result.entries.some(e => e.gameId === entry.gameId && e.ply === entry.ply && e.chance))
        throw Error('No verified missed chance.');
      db.prepare('INSERT OR REPLACE INTO mate_proofs VALUES (?,?)').run(proof.id, JSON.stringify(proof));
    }
    if (selected) db.prepare("INSERT OR REPLACE INTO preferences VALUES ('players',?)").run(JSON.stringify(names));
    return { ...result, names, skipped, proofGames, proofJob: this.proofJob(), cards: this.cards(), openings: await openingProgress(this.lib) };
  }

  async add(ids: string[]) {
    const current = await this.profile();
    const entries = current.entries.filter(e => ids.includes(e.id));
    if (!entries.length || entries.length !== new Set(ids).size) throw Error('The profile has changed.');
    return this.addPositions(entries);
  }

  async addPlan(saveId: string, selection: PlanSelection[], practice: boolean, signal: AbortSignal) {
    if (typeof practice !== 'boolean') throw Error('Invalid comparison.');
    const exercises = await this.archive.planExercises(saveId, selection, signal);
    signal.throwIfAborted();
    const ids = [...new Set(exercises.map(item => item.fen.split(' ').slice(0, 4).join(' ')))];
    const existing = new Set(this.cards().map(card => card.id));
    this.addPositions(exercises);
    return { count: ids.length, added: ids.filter(id => !existing.has(id)).length,
      round: practice ? this.begin(ids) : undefined };
  }

  addPositions(entries: PositionEntry[]) {
    const db = this.storage();
    const insert = db.prepare(`INSERT OR IGNORE INTO positions (id,fen,title,label,side,original) VALUES (?,?,?,?,?,?)`);
    const context = db.prepare(`INSERT INTO plan_context (id,label,rating,probability,reference_line) VALUES (?,?,?,?,?)
      ON CONFLICT(id) DO UPDATE SET label=excluded.label,rating=excluded.rating,
      probability=excluded.probability,reference_line=excluded.reference_line`);
    db.exec('BEGIN IMMEDIATE');
    try {
      for (const e of entries) {
        if (Position.fromFen(e.fen).status() !== 'ongoing') throw Error('Invalid position.');
        const id = e.fen.split(' ').slice(0, 4).join(' ');
        insert.run(id, e.fen, e.title, e.plan ? e.label : 'Vor ' + e.label, e.side, e.original ?? null);
        if (e.plan) context.run(id, e.plan.label, e.plan.rating, e.plan.probability, JSON.stringify(e.plan.reference));
      }
      db.exec('COMMIT');
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
    return this.cards();
  }

  remove(id: string) {
    if (typeof id !== 'string' || this.running.has(id)) throw Error('Invalid training card.');
    const db = this.storage();
    db.exec('BEGIN IMMEDIATE');
    try {
      if (!db.prepare('DELETE FROM positions WHERE id=?').run(id).changes) throw Error('Missing training card.');
      db.prepare('DELETE FROM plan_context WHERE id=?').run(id);
      db.exec('COMMIT');
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
    for (const [key, round] of this.rounds) if (round.ids.includes(id)) this.rounds.delete(key);
    return this.cards();
  }

  review(id: string, review: boolean) {
    if (typeof review !== 'boolean') throw Error('Invalid review status.');
    const update = this.storage().prepare('UPDATE positions SET review=?, successes=0 WHERE id=?').run(Number(review), id);
    if (!update.changes) throw Error('Missing training card.');
    return this.cards();
  }

  begin(ids: string[]) {
    const cards = this.cards();
    const selected = ids.map(id => cards.find(c => c.id === id));
    if (!selected.length || selected.some(card => !card)) throw Error('Select a training card.');
    const now = Date.now();
    for (const [id, round] of this.rounds) if (round.expires <= now) this.rounds.delete(id);
    for (const [id, pending] of this.pending) if (pending.expires <= now) this.pending.delete(id);
    const id = randomUUID();
    this.rounds.set(id, { ids, attempts: new Set(), expires: now + 3600000 });
    return { id, cards: selected };
  }

  retry(roundId: string, id: string) {
    const round = this.rounds.get(roundId);
    if (!round || round.expires <= Date.now() || this.running.has(id) || !round.attempts.delete(id))
      throw Error('Start a new training round.');
    return { ok: true };
  }

  async answer(roundId: string, id: string, uci: string, signal: AbortSignal, lang: string) {
    const round = this.rounds.get(roundId);
    if (!round || round.expires <= Date.now() || !round.ids.includes(id) || round.attempts.has(id) || this.running.has(id))
      throw Error('Start a new training round.');
    if (typeof uci !== 'string' || !/^[a-h][1-8][a-h][1-8][qrbn]?$/.test(uci)) throw Error('Invalid move.');
    const card = this.cards().find(c => c.id === id);
    if (!card) throw Error('Missing training card.');
    this.running.add(id);
    try {
      const { playExercise } = await import(new URL('training.mjs', base).href);
      const reference = this.storage().prepare('SELECT reference_line FROM plan_context WHERE id=?').get(id)?.reference_line;
      const { result, reveal }: { result: ExerciseResult; reveal: ExerciseSolution } = await playExercise(
        card.fen, uci, signal, lang, typeof reference === 'string' ? JSON.parse(reference) : undefined);
      signal.throwIfAborted();
      const resultFlag = Number(result.success);
      const db = this.storage();
      const update = db.prepare(`UPDATE positions SET attempts=attempts+1,
        successes=CASE WHEN ?=0 THEN 0 WHEN lastRound=? THEN successes ELSE min(2, successes+1) END,
        review=CASE WHEN ?=0 THEN 1 WHEN lastRound=? THEN review ELSE successes<1 END,
        lastRound=? WHERE id=? AND fen=?`).run(resultFlag, roundId, resultFlag, roundId, roundId, id, card.fen);
      if (!update.changes) throw Error('The training card has changed.');
      round.attempts.add(id);
      const original = db.prepare('SELECT original FROM positions WHERE id=?').get(id)?.original;
      if (typeof original === 'string') {
        const german = original.replace(/[QRBN]/g, piece => ({ Q: 'D', R: 'T', B: 'L', N: 'S' })[piece]!);
        reveal.original = lang === 'de' ? german : original;
        for (const [language, answer] of Object.entries(reveal.translations ?? {})) {
          if (answer) answer.original = language === 'de' ? german : original;
        }
      }
      const token = randomUUID();
      if (!result.success) this.pending.set(token, { solution: reveal, expires: Date.now() + 3600000 });
      return { result, solution: result.success ? reveal : undefined, token: result.success ? undefined : token, cards: this.cards() };
    } finally {
      this.running.delete(id);
    }
  }

  reveal(token: string) {
    const item = this.pending.get(token);
    this.pending.delete(token);
    if (!item || item.expires <= Date.now()) throw Error('The exercise has expired.');
    return item.solution;
  }

  async memory() {
    return this.memoryProgress(await this.profile());
  }

  async rankedMemory() {
    const profile = await this.profile();
    return { cards: this.memoryProgress(profile), entries: profile.entries };
  }

  private memoryProgress(profile: PersonalProfile) {
    const cards = memoryCards(profile);
    const stored = this.storage().prepare('SELECT attempts,successes,difficult FROM memory WHERE id=?');
    return cards.map(card => {
      const row = stored.get(card.id);
      if (!row) return card;
      return { ...card, attempts: Number(row.attempts), successes: Number(row.successes), difficult: !!row.difficult };
    });
  }

  async beginMemory(ids: string[]) {
    if (!Array.isArray(ids) || !ids.length || new Set(ids).size !== ids.length) throw Error('Select positions first.');
    const cards = await this.memory();
    const selected = ids.map(id => cards.find(card => card.id === id));
    if (selected.some(item => !item)) throw Error('The collection changed.');
    const now = Date.now();
    for (const [id, round] of this.memoryRounds) if (round.expires <= now) this.memoryRounds.delete(id);
    const id = randomUUID();
    this.memoryRounds.set(id, { cards: selected as MemoryCard[], expires: now + 3600000 });
    return { id, cards: selected };
  }

  checkMemory(roundId: string, id: string, pieces: number[]) {
    const round = this.memoryRounds.get(roundId);
    const card = round?.cards.find(c => c.id === id);
    if (!round || round.expires <= Date.now() || !card) throw Error('Start a new memory round.');
    const result = compareMemory(card.fen, pieces);
    const solved = result.correct === result.total && result.extra.length === 0;
    // Keep recall progress independent of both chess-move attempts and Leitner scheduling.
    const row = this.storage().prepare(`INSERT INTO memory (id,attempts,successes,difficult,lastRound)
      VALUES (?,1,?,?,?)
      ON CONFLICT(id) DO UPDATE SET
        attempts=attempts+1,
        successes=CASE WHEN ?=0 THEN 0 WHEN lastRound=? THEN successes ELSE min(2,successes+1) END,
        difficult=CASE WHEN ?=0 THEN 1 WHEN lastRound=? THEN difficult WHEN successes>=1 THEN 0 ELSE difficult END,
        lastRound=?
      RETURNING attempts,successes,difficult`).get(id, Number(solved), Number(card.difficult || !solved),
        roundId, Number(solved), roundId, Number(solved), roundId, roundId);
    if (!row) throw Error('Memory progress unavailable.');
    return { result, attempts: Number(row.attempts), successes: Number(row.successes), difficult: !!row.difficult };
  }

  close() {
    this.pauseProofs();
    this.memoryRounds.clear();
    this.db?.close();
    this.db = undefined;
    this.pending.clear();
    this.rounds.clear();
  }
}
