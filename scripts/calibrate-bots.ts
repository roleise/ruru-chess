/**
 * Measures the ratings of the owls. They play whole games, with the code and the number of positions per move of the app
 * (`botMove`), against Stockfish limited to known ratings (its `UCI_Elo`) and, below its lowest level (1320), against each
 * other. The ratings that fit all the results best are printed with an error of about 95%. How fast the computer is does
 * not matter.
 *
 *   node scripts/calibrate-bots.ts --engine=<Stockfish> [--bots=chick,kid] [--mode=engine|human|both] [--minutes=2] [--tables=4]
 *     [--results=<file>]   games are kept there and count next time too, for the owls that have not changed since
 *     [--lc0=<lc0> --maia=<folder with maia-1100.pb.gz ...>]   Maia-1 plays along: people have rated it on Lichess
 *
 * mode human: with the "Human play" pack (Maia-2; folder in KNIGHTBASE_MAIA2_DIR, or the one of the app).
 */
import { fork } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Position, START_FEN } from '../src/core/chess.ts';
import { botMove, type Ask } from '../src/core/play/botMove.ts';
import { lineScore, repetitions, type BotSpec } from '../src/core/play/bots.ts';
import { OWLS, customBot, maiaBot, owl } from '../src/core/play/owls.ts';
import { AnalysisManager } from '../src/server/analysis.ts';
import type { EngineConfig } from '../src/server/library.ts';
import { HumanMovePredictor, findMaia2 } from '../src/server/maia2.ts';

const arg = (name: string, def = '') => process.argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3) ?? def;
const mode = arg('mode', 'both');
const only = arg('bots').split(',').filter(Boolean);
const file = arg('results') || path.join(os.tmpdir(), `calibrate-bots-${process.pid}.txt`);
const sf: EngineConfig = { id: 'sf', name: 'Stockfish', path: arg('engine'), options: {} };
if (!fs.existsSync(sf.path)) throw new Error('--engine=<Stockfish>');
if (mode !== 'engine' && !findMaia2()) throw new Error('mode human: the "Human play" pack is not installed (KNIGHTBASE_MAIA2_DIR)');
const maiaLevels = arg('lc0') ? fs.readdirSync(arg('maia')).flatMap((f) => /^maia-(\d+)\.pb/.exec(f)?.[1] ?? []) : [];

interface Player {
  /** `<owl>`, `<owl>+` with the pack, `maia-<elo>`, or `sf<elo>`: Stockfish at a known rating */
  id: string;
  spec: BotSpec;
  human?: boolean;
  fixed?: boolean;
}

const players = new Map<string, Player>();
for (const b of OWLS.filter((x) => x.id !== 'full')) {
  if (mode !== 'human' || !b.human) players.set(b.id, { id: b.id, spec: b });
  if (mode !== 'engine' && b.human) players.set(`${b.id}+`, { id: `${b.id}+`, spec: b, human: true });
}
for (const elo of maiaLevels) players.set(`maia-${elo}`, { id: `maia-${elo}`, spec: maiaBot(Number(elo)) });
for (let elo = 1320; elo <= 3000; elo += elo === 1320 ? 80 : 100)
  players.set(`sf${elo}`, { id: `sf${elo}`, spec: { ...customBot({ elo }), openings: owl('oracle').openings }, fixed: true });

/** Stockfish's levels, and with `--bots` the owls that are not measured now: the rating on their card counts as right. */
const known = (p: Player) => p.fixed || (only.length > 0 && !only.includes(p.id.replace('+', '')));

/** Who plays whom: owls and Stockfish levels around the rating on the card; far below Stockfish's scale, other owls. */
function pairs(): Array<[Player, Player]> {
  const out = new Map<string, [Player, Player]>();
  const wanted = [...players.values()].filter((p) => !known(p));
  for (const p of wanted) {
    const near = (x: Player) => Math.abs(x.spec.elo - p.spec.elo);
    const rivals = [...players.values()].filter((x) => x !== p && near(x) <= 260 && (x.fixed || p.spec.elo < 1400));
    const lowest = players.get('sf1320')!;
    if (!rivals.includes(lowest) && p.spec.elo < 1320 && p.spec.elo > 850) rivals.push(lowest);
    for (const r of rivals) out.set([p.id, r.id].sort().join(' '), [p, r]);
  }
  return [...out.values()];
}

/** What a player did in a game, to see its character. */
const HABITS = { moves: 0, network: 0, castles: 0, takes: 0, checks: 0, pawns: 0, knights: 0, earlyQueen: 0 };
type Habits = typeof HABITS;

interface Played {
  a: string;
  b: string;
  /** versions of the two players */
  v: [string, string];
  /** points of `a` */
  s: number;
  plies: number;
  habits: [Habits, Habits];
}

/** Changes when something that decides the strength of a player changes. */
const version = (p: Player) => {
  const { strength, blunder, window, taste, human, openings } = p.spec;
  const how = p.human ? human : blunder;
  return crypto.createHash('sha1').update(JSON.stringify([strength, how, window, taste, openings])).digest('hex').slice(0, 8);
};

/** One table: an engine of its own, one game at a time until the time is up. */
async function table(offset: number): Promise<void> {
  const maia = maiaLevels.map((elo) => ({ id: `maia-${elo}`, name: elo, path: arg('lc0'), args: [`--weights=${path.join(arg('maia'), `maia-${elo}.pb.gz`)}`], options: { Threads: 1 } }));
  const analysis = new AnalysisManager(() => [sf, ...maia]);
  const people = new HumanMovePredictor(() => [], analysis);
  const ask = (async (url: string, b: Record<string, any>) => {
    const history = b.moves ? { startFen: b.startFen, moves: b.moves } : undefined;
    if (url === '/api/maia2/moves') return people.maia2(b.fen, b.elo, b.elo);
    if (url === '/api/engine/human') return analysis.humanMoves(`maia-${b.elo}`, b.fen, history);
    // as in src/server/api.ts
    const strength = { ...(b.skill !== undefined ? { 'Skill Level': b.skill } : {}), ...(b.elo ? { UCI_LimitStrength: 'true', UCI_Elo: b.elo } : {}) };
    const u = await analysis.evaluate('sf', b.fen, { nodes: b.nodes, movetime: b.movetime }, strength, true, b.multipv, history);
    return { bestmove: u.bestmove, line: u.lines[0] ?? null, lines: u.lines };
  }) as Ask;

  const play = async (white: Player, black: Player) => {
    const pos = Position.fromFen(START_FEN);
    const moves: string[] = [];
    const fens = [START_FEN];
    const habits = [{ ...HABITS }, { ...HABITS }];
    while (pos.status() === 'ongoing' && repetitions(fens) < 3 && moves.length < 300) {
      const p = pos.turn === 0 ? white : black;
      const r = await botMove(p.spec, { fen: pos.fen(), startFen: START_FEN, moves: [...moves], fens, human: p.human }, ask);
      const m = (r.uci && pos.parseUci(r.uci)) || pos.legalMoves()[0];
      const san = pos.san(m);
      const h = habits[pos.turn];
      h.moves++;
      if (r.source === 'human') h.network++;
      if (san.startsWith('O-O')) h.castles++;
      if (san.includes('x')) h.takes++;
      if (/[+#]/.test(san)) h.checks++;
      if (/^[a-h]/.test(san)) h.pawns++;
      if (san[0] === 'N') h.knights++;
      if (san[0] === 'Q' && moves.length < 20) h.earlyQueen++;
      moves.push(pos.moveToUci(m));
      pos.makeMove(m);
      fens.push(pos.fen());
    }
    let score = pos.isCheckmate() ? (pos.turn === 0 ? 0 : 1) : 0.5;
    if (moves.length >= 300 && pos.status() === 'ongoing') {
      // 150 moves without an end: whoever is clearly better
      const u = await analysis.evaluate('sf', pos.fen(), { nodes: 200_000 });
      const v = u.lines[0] ? lineScore(u.lines[0], true) : 0;
      score = v > 300 ? 1 : v < -300 ? 0 : 0.5;
    }
    return { score, plies: moves.length, habits };
  };

  const until = Date.now() + Number(arg('minutes', '2')) * 60_000;
  const list = pairs();
  for (let i = offset; Date.now() < until; i += Number(arg('tables', '4'))) {
    const [a, b] = list[i % list.length];
    const aWhite = Math.floor(i / list.length) % 2 === 0;
    const r = await play(aWhite ? a : b, aWhite ? b : a);
    const [h1, h2] = aWhite ? r.habits : [r.habits[1], r.habits[0]];
    const row: Played = { a: a.id, b: b.id, v: [version(a), version(b)], s: aWhite ? r.score : 1 - r.score, plies: r.plies, habits: [h1, h2] };
    fs.appendFileSync(file, JSON.stringify(row) + '\n');
  }
  people.close();
  analysis.closeAll();
}

/** Ratings of maximum likelihood around Stockfish's fixed ones, held loosely (400) to the card. Error: 1.96 standard deviations. */
function fit(games: Played[]): Map<string, { elo: number; err: number; n: number; s: number }> {
  const k = Math.LN10 / 400;
  const out = new Map([...players.values()].map((p) => [p.id, { elo: p.spec.elo, err: 0, n: 0, s: 0 }]));
  for (const g of games)
    for (const [id, s] of [[g.a, g.s], [g.b, 1 - g.s]] as const) {
      out.get(id)!.n++;
      out.get(id)!.s += s;
    }
  for (let round = 0; round < 200; round++)
    for (const p of players.values()) {
      const me = out.get(p.id)!;
      if (known(p) || !me.n) continue;
      let slope = (p.spec.elo - me.elo) / 400 ** 2;
      let bend = 1 / 400 ** 2;
      for (const g of games) {
        if (g.a !== p.id && g.b !== p.id) continue;
        const expected = 1 / (1 + 10 ** ((out.get(g.a === p.id ? g.b : g.a)!.elo - me.elo) / 400));
        slope += k * ((g.a === p.id ? g.s : 1 - g.s) - expected);
        bend += k * k * expected * (1 - expected);
      }
      me.elo += slope / bend;
      me.err = 1.96 / Math.sqrt(bend);
    }
  return out;
}

function report(): void {
  const all = fs.existsSync(file) ? fs.readFileSync(file, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l) as Played) : [];
  const games = all.filter((g) => [g.a, g.b].every((id, i) => players.has(id) && version(players.get(id)!) === g.v[i]));
  const elo = fit(games);
  console.log(`${games.length} games\nplayer       card measured error games score | per 100 moves: takes checks pawns knights network | per game: castles early-queen moves`);
  for (const p of [...players.values()].filter((x) => !known(x) && elo.get(x.id)!.n).sort((a, b) => a.spec.elo - b.spec.elo)) {
    const e = elo.get(p.id)!;
    const h = { ...HABITS };
    for (const g of games) for (const i of [0, 1]) if ([g.a, g.b][i] === p.id) for (const k of Object.keys(h) as Array<keyof Habits>) h[k] += g.habits[i][k];
    const per = (x: number) => String(Math.round((100 * x) / h.moves)).padStart(4);
    console.log(
      `${p.id.padEnd(12)} ${String(p.spec.elo).padStart(4)} ${String(Math.round(e.elo)).padStart(8)} ${`±${Math.round(e.err)}`.padStart(5)} ${String(e.n).padStart(5)} ${(e.s / e.n).toFixed(2).padStart(5)}`,
      `| ${[h.takes, h.checks, h.pawns, h.knights, h.network].map(per).join(' ')} | ${(h.castles / e.n).toFixed(2)} ${(h.earlyQueen / e.n).toFixed(1)} ${Math.round(h.moves / e.n)}`,
    );
  }
}

if (process.send) {
  await table(Number(arg('table')));
  process.exit(0);
} else {
  if (Number(arg('minutes', '2')) > 0)
    await Promise.all(Array.from({ length: Number(arg('tables', '4')) }, (_, i) => new Promise((done) => fork(import.meta.filename, [...process.argv.slice(2), `--results=${file}`, `--table=${i}`]).on('exit', done))));
  report();
}
