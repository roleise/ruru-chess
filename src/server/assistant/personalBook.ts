import { createHash, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { Position } from '../../core/chess.ts';
import { decodeGame } from '../../core/codec.ts';
import type { Game, GameNode } from '../../core/game.ts';
import { parseGames, writeGame } from '../../core/pgn.ts';
import type { BookHit, BookLine, BookMove, BookPosition, PersonalBook } from '../../core/assistant/personalBook.ts';
import { GameDatabase } from '../db/store.ts';
import { treeQuery } from '../db/treePool.ts';
import type { Router } from '../http.ts';
import { HttpError, type Library } from '../library.ts';
import type { AnalysisArchive } from './analysisArchive.ts';
import { draftFiles, savedFolder, type PersonalTraining } from './personalTraining.ts';

const modules = new URL('../../../private-mcp/mcp/verified/', import.meta.url);
const program = 'RuruChess';
const invalid = () => new HttpError(409, 'Please reload the personal opening book.');
const resultOf = (game: Game) => ['1-0', '0-1', '1/2-1/2'].includes(game.headers.Result) ? game.headers.Result : '*';
const key = (fen: string) => fen.split(' ').slice(0, 4).join(' ');
const hash = (value: string) => createHash('sha256').update(value).digest('hex');
const normalize = (name = '') => name.normalize('NFC').replace(/\s+/g, ' ').trim();
const identity = (name: string) => normalize(name).toLowerCase();

type Source = { name: string; load: () => Promise<Game> };
type Entry = { hit: Omit<BookHit, 'own' | 'ply'>; source: Source };
type Continuation = { id: string; san: string; ply: number; own: boolean };
type Index = { games: Map<string, Entry>; positions: Map<string, Continuation[]> };
type Rules = {
  gameKey: (game: Game) => string;
  openingPrefix: (game: Game) => GameNode[];
  prepareLine: (hit: { game: Game; source: string }, entry: { title: string; side: string; key: string }) =>
    { nodes: GameNode[] };
  readRepertoire: (folder: string, program: string) => Promise<{ lines: BookLine[] }>;
  updateRepertoire: (folder: string, program: string, line?: unknown, ply?: number, remove?: string) =>
    Promise<{ lines: BookLine[] }>;
};

async function loadRules(): Promise<Rules> {
  const { gameKey } = await import(new URL('personal.mjs', modules).href);
  const repertoire = await import(new URL('repertoire.mjs', modules).href);
  return { ...repertoire, gameKey };
}

function fromDatabase(db: GameDatabase, id: number) {
  const record = db.getGame(id);
  if (!record || record.row.flags & 256) throw invalid();
  const game = decodeGame(record.tokens, record.comments, record.fen ?? undefined);
  if (game.mainline().length !== record.row.plies) throw invalid();
  game.headers = { ...game.headers, ...record.headers };
  return game;
}

async function fromDraft(path: string) {
  const games = parseGames(await readFile(path, 'utf8'));
  if (games.length !== 1 || games[0].error) throw invalid();
  return games[0].game;
}

export class PersonalOpeningBook {
  private indexes = new Map<string, Index>();
  private readonly lib: Library;
  private readonly archive: AnalysisArchive;
  private readonly training: PersonalTraining;

  constructor(lib: Library, archive: AnalysisArchive, training: PersonalTraining) {
    this.lib = lib;
    this.archive = archive;
    this.training = training;
  }

  private async scan(selected: string[] | undefined, visit: (game: Game, id: string, source: Source, white: boolean) => void) {
    const accounts = this.lib.settings.myGames;
    const requested = selected ?? [...this.training.playerNames(), accounts?.lichess, accounts?.chesscom].filter(Boolean);
    if (!Array.isArray(requested) || !requested.length || requested.length > 50 ||
        requested.some(name => typeof name !== 'string' || !name.trim() || name.length > 200 || name === '?'))
      throw new HttpError(400, 'Select player names.');
    const names = [...new Set(requested.map(normalize))];
    const aliases = new Set(names.map(identity));
    const players = new Set(names);
    const rules = await loadRules();
    let skipped = 0;
    const add = (game: Game, source: Source) => {
      const { White, Black } = game.headers;
      const white = aliases.has(identity(White));
      const black = aliases.has(identity(Black));
      if (white === black || game.root.position().chess960) return;
      const line = game.mainline();
      if (!line.length || line.some(node => node.san === '--')) return;
      const id = hash(rules.gameKey(game));
      visit(game, id, source, white);
    };
    for (const file of await draftFiles(savedFolder)) {
      try {
        const game = await fromDraft(file.path);
        for (const name of [game.headers.White, game.headers.Black]) if (name && name !== '?') players.add(name);
        add(game, { name: 'Local PGN', load: () => fromDraft(file.path) });
      } catch { skipped++; }
    }
    for (const entry of await this.archive.list()) {
      try {
        const load = async () => (await this.archive.load(entry.id)).game;
        add(await load(), { name: 'Ruru Assistant', load });
      } catch { skipped++; }
    }
    for (const entry of this.lib.entries) {
      if (this.lib.busy(entry.id)) { skipped++; continue; }
      let db: GameDatabase | undefined;
      try {
        db = new GameDatabase(entry.file, { reader: true });
        db.db.exec('BEGIN');
        const ids = new Set<number>();
        for (const name of names) {
          for (const id of db.search({ player: name, deleted: false })) ids.add(id);
        }
        for (const id of ids) {
          try {
            const game = fromDatabase(db, id);
            add(game, { name: entry.name + ' · #' + id, load: async () => {
              if (this.lib.busy(entry.id) || this.lib.find(entry.id).file !== entry.file) throw invalid();
              const current = new GameDatabase(entry.file, { reader: true });
              try { return fromDatabase(current, id); } finally { current.close(); }
            } });
          } catch { skipped++; }
        }
      } catch { skipped++; }
      finally {
        if (db?.db.isTransaction) db.db.exec('ROLLBACK');
        db?.close();
      }
    }
    return { names, players: [...players].sort(), skipped };
  }

  async timeProfile(selected?: string[]) {
    const { readRepertoire } = await loadRules();
    const { timeProfile } = await import(new URL('timeProfile.mjs', modules).href);
    const report = timeProfile(await readRepertoire(savedFolder, program));
    const sources = await this.scan(selected, (game, id, source, white) => report.add(game, id, source.name, white));
    return { ...sources, ...report.report() };
  }

  async build(selected?: string[]): Promise<PersonalBook> {
    const games = new Map<string, Entry>();
    const positions = new Map<string, Continuation[]>();
    let duplicates = 0;
    const sources = await this.scan(selected, (game, id, source, white) => {
      const { White, Black, Date } = game.headers;
      const line = game.mainline();
      const result = resultOf(game);
      const previous = games.get(id);
      if (previous) {
        duplicates++;
        if (previous.hit.result === '*' && result !== '*') {
          previous.hit.result = result;
          previous.hit.source = source.name;
          previous.source = source;
        }
        return;
      }
      const hit = { id, title: White + ' – ' + Black + ' · ' + Date, source: source.name, result,
        opening: line.slice(0, 6).map(node => node.san),
        side: white ? 'white' as const : 'black' as const };
      games.set(id, { hit, source });
      const seen = new Set<string>();
      for (const node of line) {
        const position = key(node.parent!.fen);
        if (seen.has(position)) continue;
        seen.add(position);
        const rows = positions.get(position) ?? [];
        rows.push({ id, san: node.san, ply: node.ply, own: node.whiteMoved(game.startTurn) === white });
        positions.set(position, rows);
      }
      const final = key(line.at(-1)!.fen);
      if (!seen.has(final)) {
        const rows = positions.get(final) ?? [];
        rows.push({ id, san: '', ply: 0, own: false });
        positions.set(final, rows);
      }
    });
    const rules = await loadRules();
    const { lines } = await rules.readRepertoire(savedFolder, program);
    const id = randomUUID();
    this.indexes.set(id, { games, positions });
    if (this.indexes.size > 8) this.indexes.delete(this.indexes.keys().next().value!);
    return { id, ...sources, total: games.size, duplicates, lines };
  }

  private index(id: string) {
    const index = this.indexes.get(id);
    if (!index) throw invalid();
    return index;
  }

  async position(id: string, fen: string, ownOnly: boolean, refs: string[]): Promise<BookPosition> {
    const index = this.index(id);
    if (typeof fen !== 'string' || fen.length > 120 || typeof ownOnly !== 'boolean' ||
        !Array.isArray(refs) || refs.length > 3 || new Set(refs).size !== refs.length)
      throw new HttpError(400, 'Invalid opening position.');
    const pos = Position.fromFen(fen);
    if (pos.chess960) throw new HttpError(400, 'Standard chess required.');
    const rows = index.positions.get(key(pos.fen())) ?? [];
    const moves = new Map<string, BookMove>();
    for (const row of rows) {
      if (!row.san || (ownOnly && !row.own)) continue;
      const move = pos.parseSan(row.san);
      if (!move || pos.san(move) !== row.san) throw invalid();
      const uci = pos.moveToUci(move);
      const group = moves.get(uci) ?? { san: row.san, uci, games: [] };
      const entry = index.games.get(row.id)!;
      group.games.push({ ...entry.hit, own: row.own, ply: row.ply });
      moves.set(uci, group);
    }
    const references = await Promise.all(refs.map(async dbId => {
      const db = this.lib.find(dbId);
      const empty = { name: db.name, total: 0, counts: {} };
      if (this.lib.busy(dbId) || !moves.size) return empty;
      try {
        const tree = await treeQuery(db.file, pos.fen());
        if (!tree.indexed || tree.stale) return empty;
        const total = tree.moves.reduce((sum, move) => sum + move.games, 0);
        const counts = Object.fromEntries(tree.moves.map(move => [move.uci, move.games]));
        return { name: db.name, total, counts };
      } catch { return empty; }
    }));
    return { fen: pos.fen(), matches: rows.length, continuations: rows.filter(row => row.san).length,
      moves: [...moves.values()].sort((a, b) => b.games.length - a.games.length || a.san.localeCompare(b.san)), references };
  }

  private async checkedGame(id: string, gameId: string, fen: string) {
    const index = this.index(id);
    const entry = index.games.get(gameId);
    const row = index.positions.get(key(fen))?.find(hit => hit.id === gameId && hit.san);
    if (!entry || !row) throw invalid();
    const game = await entry.source.load();
    const node = game.mainline()[row.ply - 1];
    const rules = await loadRules();
    if (hash(rules.gameKey(game)) !== gameId || resultOf(game) !== entry.hit.result ||
        !node || key(node.parent!.fen) !== key(fen) || node.san !== row.san) throw invalid();
    return { entry, game, row, rules };
  }

  async game(id: string, gameId: string, fen: string) {
    const { game, row, rules } = await this.checkedGame(id, gameId, fen);
    return { pgn: writeGame(game), ply: row.ply, limit: rules.openingPrefix(game).length };
  }

  async save(id: string, gameId: string, fen: string, ply: number) {
    const { game, entry, rules } = await this.checkedGame(id, gameId, fen);
    const line = rules.prepareLine({ game, source: entry.hit.source },
      { title: entry.hit.title, side: entry.hit.side === 'white' ? 'Weiß' : 'Schwarz', key: gameId });
    return (await rules.updateRepertoire(savedFolder, program, line, ply)).lines;
  }

  async remove(id: string, lineId: string) {
    this.index(id);
    if (!/^[a-f0-9]{64}$/.test(lineId)) throw invalid();
    const rules = await loadRules();
    return (await rules.updateRepertoire(savedFolder, program, undefined, undefined, lineId)).lines;
  }
}

export function registerPersonalBook(router: Router, lib: Library, archive: AnalysisArchive, training: PersonalTraining) {
  const book = new PersonalOpeningBook(lib, archive, training);
  router.post('/api/assistant/time-profile', req => book.timeProfile(req.body?.names));
  const path = '/api/assistant/personal-book';
  router.post(path, req => book.build(req.body?.names));
  router.post(path + '/position', req => book.position(req.body.id, req.body.fen, req.body.ownOnly, req.body.refs));
  router.post(path + '/game', req => book.game(req.body.id, req.body.gameId, req.body.fen));
  router.post(path + '/lines', req => book.save(req.body.id, req.body.gameId, req.body.fen, req.body.ply));
  router.del(path + '/lines/:line', req => book.remove(req.body.id, req.params.line));
}
