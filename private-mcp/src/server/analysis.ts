/**
 * Συνεδρίες ανάλυσης (το «παράθυρο μηχανής» — μία ή περισσότερες μηχανές
 * ταυτόχρονα) και ανάλυση ολόκληρης παρτίδας (έλεγχος λαθών).
 */
import crypto from 'node:crypto';
import { UciEngine, type AnalysisUpdate, type EngineIdentity } from './engine.ts';
import { Position, START_FEN } from '../core/chess.ts';
import os from 'node:os';
import type { EngineConfig, Library } from './library.ts';
import { HttpError } from './library.ts';
import { ANALYSIS_PRESETS, DEEP_CHECKS, analysisWorkers, criticalPlies, parallelEngine, type AnalysisPreset, type GameEval, type SearchLimits, type Sides } from '../core/review.ts';

interface Session {
  id: string;
  engineId: string;
  engine: UciEngine;
  starting: Promise<EngineIdentity> | null;
  /** αριθμός αιτήματος: οι παλιές αναλύσεις αγνοούνται */
  ticket: number;
}

export type { GameEval };

export interface GameAnalysisJob {
  id: string;
  status: 'running' | 'done' | 'error' | 'cancelled';
  /** αναζητήσεις που έγιναν / όλες (μεγαλώνει όταν αρχίζει το πέρασμα 2) */
  done: number;
  total: number;
  /** 1: σάρωση όλης της παρτίδας, 2: βαθύτερος έλεγχος των κρίσιμων στιγμών */
  pass: 1 | 2;
  /** evals[i]: η θέση μετά από i ημικινήσεις (null: δεν αναλύθηκε ακόμη) */
  evals: Array<GameEval | null>;
  error?: string;
  cancelled: boolean;
}

export interface GameAnalysisRequest {
  startFen: string;
  /** η κύρια γραμμή σε UCI */
  moves: string[];
  /** όρια αναζήτησης ανά πέρασμα (βάθος / κόμβοι, ή χρόνος για Lc0 / Maia) */
  preset: AnalysisPreset;
  sides: Sides;
  /** οι πρώτες ημικινήσεις που είναι θεωρία (οι θέσεις πριν από το τέλος της δεν αναλύονται) */
  bookPlies: number;
  /** πέρασμα 2 (βαθύτερος έλεγχος των κρίσιμων στιγμών) */
  deep: boolean;
  /** παράλληλες μηχανές (προεπιλογή: `analysisWorkers` των πυρήνων)· μόνο για μηχανές alpha-beta */
  workers?: number;
}

/** Με πόσο περισσότερο χρόνο ξαναελέγχονται οι κρίσιμες κινήσεις στη Lc0 / Maia (βλ. DEEP_CHECKS). */
export const DEEP_FACTOR = 2.5;

export interface GameAnalysisPlan {
  fens: string[];
  /** η μοναδική νόμιμη κίνηση (UCI και SAN), όπου υπάρχει μόνο μία (εκτός από την τελευταία θέση) */
  forced: Array<{ uci: string; san: string } | null>;
  /** τέλος παρτίδας: ματ ή πατ */
  terminal: Array<'mate' | 'stalemate' | null>;
  /** οι θέσεις που θέλουν αναζήτηση, από το τέλος προς την αρχή (για να «ζεσταίνει» ο πίνακας μεταθέσεων της μηχανής) */
  order: number[];
  /** γραμμές ανά θέση: 2 για την πλευρά που αναλύεται (για τα ! / !!), αλλιώς 1 */
  multipv: number[];
  bookPlies: number;
}

/**
 * Το πλάνο της πλήρους ανάλυσης: οι θέσεις από την αρχική και τις κινήσεις (που πρέπει να είναι νόμιμες), ποιες
 * παραλείπονται (θεωρία πριν από το τέλος της, μοναδική κίνηση, τέλος παρτίδας) και η σειρά των αναζητήσεων.
 */
export function planGameAnalysis(startFen: string, moves: string[], sides: Sides, bookPlies: number): GameAnalysisPlan {
  if (!moves.length) throw new HttpError(400, 'Η παρτίδα δεν έχει κινήσεις');
  if (moves.length > 1000) throw new HttpError(400, 'Πολύ μεγάλη παρτίδα');
  let p: Position;
  try {
    p = Position.fromFen(startFen);
  } catch {
    throw new HttpError(400, 'Άκυρη αρχική θέση (FEN)');
  }
  const n = moves.length;
  const fens: string[] = [];
  const forced: GameAnalysisPlan['forced'] = [];
  const terminal: GameAnalysisPlan['terminal'] = [];
  const multipv: number[] = [];
  for (let i = 0; i <= n; i++) {
    fens.push(p.fen());
    const legal = p.legalMoves();
    terminal.push(legal.length ? null : p.inCheck() ? 'mate' : 'stalemate');
    forced.push(legal.length === 1 && i < n ? { uci: p.moveToUci(legal[0]), san: p.san(legal[0]) } : null);
    multipv.push(sides === 'both' || (sides === 'white') === (p.turn === 0) ? 2 : 1);
    if (i === n) break;
    const m = typeof moves[i] === 'string' ? p.parseUci(moves[i]) : 0;
    if (!m) throw new HttpError(400, `Μη νόμιμη κίνηση στην ημικίνηση ${i + 1}`);
    if (terminal[i]) throw new HttpError(400, 'Κινήσεις μετά το τέλος της παρτίδας');
    p.makeMove(m);
  }
  const book = Math.max(0, Math.min(n, Math.floor(bookPlies)));
  const order: number[] = [];
  for (let i = n; i >= 0; i--) if (i >= book && !forced[i] && !terminal[i]) order.push(i);
  return { fens, forced, terminal, order, multipv, bookPlies: book };
}

/**
 * Επιλογές για ουδέτερη αξιολόγηση. Το contempt του Stockfish (24 στο SF 11) δίνει
 * μπόνους στην πλευρά που παίζει, οπότε οι θέσεις με τα μαύρα να παίζουν έβγαιναν
 * ~0,5 χαμηλότερα. Όποια μηχανή δεν τις έχει τις αγνοεί· οι ρυθμίσεις του χρήστη
 * μπαίνουν μετά και υπερισχύουν.
 */
const ANALYSIS_OPTIONS: Record<string, string | boolean> = { UCI_AnalyseMode: true, 'Analysis Contempt': 'Off' };

/**
 * Η παρτίδα ως εδώ για τη μηχανή (για τις επαναλήψεις): μόνο αν οι κινήσεις είναι νόμιμες από την αρχική θέση
 * και καταλήγουν στη θέση που ζητήθηκε.
 */
export function validHistory(startFen: unknown, moves: unknown, fen: string): { startFen: string; moves: string[] } | undefined {
  if (typeof startFen !== 'string' || !Array.isArray(moves) || !moves.length || moves.length > 1000) return undefined;
  try {
    const p = Position.fromFen(startFen);
    for (const u of moves) {
      const m = typeof u === 'string' ? p.parseUci(u) : 0;
      if (!m) return undefined;
      p.makeMove(m);
    }
    const key = (f: string) => f.split(' ').slice(0, 3).join(' ');
    return key(p.fen()) === key(fen) ? { startFen, moves: moves as string[] } : undefined;
  } catch {
    return undefined;
  }
}

/** Μία πιθανή κίνηση «ανθρώπινης» μηχανής (Maia): η πιθανότητα από το policy του δικτύου. */
export interface HumanMove {
  uci: string;
  san: string;
  /** πιθανότητα 0..1 */
  p: number;
}

/**
 * Οι γραμμές VerboseMoveStats του Lc0 («e2e4  (322 ) N: 0 (+ 0) (P: 12.34%) …») ως κινήσεις με πιθανότητες,
 * η πιο πιθανή πρώτη. Το ροκέ μπορεί να γραφτεί «βασιλιάς πάνω στον πύργο» (e1h1)· η γραμμή της ρίζας και ό,τι
 * δεν είναι νόμιμη κίνηση αγνοούνται.
 */
export function parseVerboseStats(lines: string[], fen: string): HumanMove[] {
  const pos = Position.fromFen(fen);
  const seen = new Set<string>();
  const out: HumanMove[] = [];
  for (const line of lines) {
    const m = /^([a-h][1-8][a-h][1-8][qrbn]?)\s.*?\(P:\s*([\d.]+)\s*%\)/.exec(line.trim());
    if (!m) continue;
    const mv = pos.parseUci(m[1]);
    if (!mv) continue;
    const uci = pos.moveToUci(mv);
    if (seen.has(uci)) continue;
    seen.add(uci);
    out.push({ uci, san: pos.san(mv), p: Math.max(0, Math.min(1, Math.round(Number(m[2]) * 100) / 10000)) });
  }
  return out.sort((a, b) => b.p - a.p);
}

export class AnalysisManager {
  private sessions = new Map<string, Session>();
  /** κάθε start/stop ανά session: ένα start που περιμένει την εκκίνηση της μηχανής δεν προσπερνά νεότερο stop/start */
  private seq = new Map<string, number>();
  private bump(sessionId: string): number {
    const n = (this.seq.get(sessionId) ?? 0) + 1;
    this.seq.set(sessionId, n);
    return n;
  }
  readonly jobs = new Map<string, GameAnalysisJob>();
  /** οι πλήρεις αναλύσεις που τρέχουν: η μηχανή τους και η άμεση διακοπή */
  private running = new Map<string, () => void>();
  onUpdate: (sessionId: string, update: AnalysisUpdate & { engine: string }) => void = () => {};
  /** πρόοδος πλήρους ανάλυσης· `updated`: οι θέσεις που άλλαξαν από την προηγούμενη φορά (για το γράφημα όσο τρέχει) */
  onJob: (job: GameAnalysisJob, updated: GameEval[]) => void = () => {};
  private configs: () => EngineConfig[];

  constructor(configs: () => EngineConfig[]) {
    this.configs = configs;
  }

  private config(engineId: string): EngineConfig {
    const c = this.configs().find((e) => e.id === engineId);
    if (!c) throw new HttpError(404, 'Δεν βρέθηκε η μηχανή — πρόσθεσε μία από τις Ρυθμίσεις → Μηχανές');
    return c;
  }

  private async session(sessionId: string, engineId: string): Promise<Session> {
    let s = this.sessions.get(sessionId);
    if (s && (s.engineId !== engineId || s.engine.exited)) {
      s.engine.quit();
      this.sessions.delete(sessionId);
      s = undefined;
    }
    if (!s) {
      const cfg = this.config(engineId);
      const engine = new UciEngine(cfg.path, cfg.args);
      s = { id: sessionId, engineId, engine, starting: null, ticket: 0 };
      this.sessions.set(sessionId, s);
      s.starting = engine.start().then((idn) => {
        for (const [k, v] of Object.entries({ ...ANALYSIS_OPTIONS, ...(cfg.options ?? {}) })) engine.setOption(k, v);
        return idn;
      });
    }
    if (s.starting) await s.starting;
    return s;
  }

  /** Ξεκινά (ή αλλάζει θέση σε) άπειρη ανάλυση. */
  async start(sessionId: string, engineId: string, fen: string, multipv: number, testOptions?: Record<string, string>, searchMoves?: string[]): Promise<{ engine: string }> {
    const my = this.bump(sessionId);
    const s = await this.session(sessionId, engineId);
    const name = s.engine.identity.name;
    if (this.seq.get(sessionId) !== my) return { engine: name };
    if (testOptions) {
      const options = {...testOptions};
      // MCP analyses should expose WDL when supported, without persisting an engine setting.
      const wdl = s.engine.identity.options.find(o => o.name.toLowerCase() === 'uci_showwdl' && o.type === 'check');
      if (wdl && !Object.keys(options).some(key => key.toLowerCase() === 'uci_showwdl')) options[wdl.name] = 'true';
      if (Object.keys(options).length) {
        await s.engine.stop();
        if (this.seq.get(sessionId) !== my) return { engine: name };
        for (const [key,value] of Object.entries(options)) s.engine.setOption(key,value);
      }
    }
    const ticket = ++s.ticket;
    void s.engine
      .analyse(fen, { infinite: true, searchMoves }, Math.max(1, Math.min(10, multipv)), (u) => {
        if (ticket === s.ticket) this.onUpdate(sessionId, { ...u, engine: name });
      })
      .catch(() => {});
    return { engine: name };
  }

  async stop(sessionId: string): Promise<void> {
    this.bump(sessionId);
    const s = this.sessions.get(sessionId);
    if (!s) return;
    s.ticket++;
    await s.engine.stop();
  }

  close(sessionId: string): void {
    this.seq.delete(sessionId);
    const s = this.sessions.get(sessionId);
    if (!s) return;
    s.engine.quit();
    this.sessions.delete(sessionId);
  }

  closeAll(): void {
    for (const id of [...this.sessions.keys()]) this.close(id);
    for (const p of this.pool.values()) {
      clearTimeout(p.idle);
      p.engine.quit();
    }
    this.pool.clear();
  }

  /**
   * Μόνιμες μηχανές για τις σύντομες αναζητήσεις (παιχνίδι, έλεγχος ασκήσεων): χωρίς
   * νέα εκκίνηση (~0,2 δευτ.) σε κάθε κίνηση. Μία ανά μηχανή και χρήση, μία αναζήτηση
   * τη φορά· κλείνουν μετά από ένα λεπτό αδράνειας.
   */
  private pool = new Map<string, { engine: UciEngine; ready: Promise<void>; queue: Promise<unknown>; idle?: NodeJS.Timeout }>();

  /** Μία σύντομη ανάλυση (π.χ. για εκτίμηση θέσης)· με `play` (παιχνίδι με μηχανή) χωρίς τις επιλογές ανάλυσης· `multipv` γραμμές· όριο σε χρόνο (ms) ή κόμβους / βάθος. */
  async evaluate(
    engineId: string,
    fen: string,
    limits: number | { movetime?: number; depth?: number; nodes?: number },
    extra: Record<string, string | number> = {},
    play = false,
    multipv = 1,
    history?: { startFen: string; moves: string[] },
    /** κάθε γραμμή της μηχανής όσο ψάχνει (π.χ. τα στατιστικά κινήσεων του Lc0) */
    onLine?: (line: string) => void,
    scope?: string,
  ): Promise<AnalysisUpdate> {
    const search = typeof limits === 'number' ? { movetime: limits } : limits;
    const cfg = this.config(engineId);
    const key = `${engineId}:${play ? 'play' : 'eval'}${scope ? ':' + scope : ''}`;
    let p = this.pool.get(key);
    if (p?.engine.exited) {
      this.pool.delete(key);
      p = undefined;
    }
    if (!p) {
      const engine = new UciEngine(cfg.path, cfg.args);
      const ready = engine.start().then(() => {
        for (const [k, v] of Object.entries({ ...(play ? {} : ANALYSIS_OPTIONS), ...(cfg.options ?? {}) })) engine.setOption(k, v);
      });
      p = { engine, ready, queue: Promise.resolve() };
      this.pool.set(key, p);
      ready.catch(() => {
        if (this.pool.get(key)?.engine === engine) this.pool.delete(key);
      });
    }
    const entry = p;
    clearTimeout(entry.idle);
    const run = async () => {
      await entry.ready;
      // η μηχανή κρατά τις επιλογές: η δύναμη ορίζεται ξανά σε κάθε κίνηση
      const strength = play ? { 'Skill Level': 20, UCI_LimitStrength: 'false', ...extra } : extra;
      for (const [k, v] of Object.entries(strength)) entry.engine.setOption(k, v);
      const off = onLine ? entry.engine.onLine(onLine) : null;
      try {
        return await entry.engine.analyse(fen, search, multipv, () => {}, 150, history);
      } finally {
        off?.();
      }
    };
    const result = entry.queue.then(run, run);
    entry.queue = result.catch(() => {});
    try {
      return await result;
    } finally {
      clearTimeout(entry.idle);
      entry.idle = setTimeout(() => {
        entry.engine.quit();
        if (this.pool.get(key) === entry) this.pool.delete(key);
      }, 60_000);
      entry.idle.unref();
    }
  }

  /** Close only test-game engine processes for this scope, leaving other sessions alone. */
  async closePlayScope(scope: string, engineId?: string, play=true): Promise<void> {
    const suffix=`:${play?'play':'eval'}:${scope}`;const pending:Promise<void>[]=[];
    for (const [key,entry] of this.pool) {
      if(!key.endsWith(suffix)||(engineId&&key!==`${engineId}${suffix}`))continue;
      this.pool.delete(key);clearTimeout(entry.idle);pending.push(entry.engine.quit());
    }
    await Promise.all(pending);
  }

  /**
   * «Τι θα έπαιζε ένας άνθρωπος;» (Maia): ένας κόμβος (`go nodes 1`) με τα στατιστικά κινήσεων του Lc0, και οι
   * κινήσεις με τις πιθανότητές τους από το policy του δικτύου.
   */
  async humanMoves(engineId: string, fen: string, history?: { startFen: string; moves: string[] }): Promise<{ moves: HumanMove[]; bestmove?: string }> {
    const stats: string[] = [];
    const u = await this.evaluate(engineId, fen, { nodes: 1 }, { VerboseMoveStats: 'true' }, true, 1, history, (l) => {
      if (l.startsWith('info string ')) stats.push(l.slice(12));
    });
    const moves = parseVerboseStats(stats, fen);
    // χωρίς στατιστικά (άλλη μηχανή): τουλάχιστον η κίνηση που διάλεξε
    if (!moves.length && u.bestmove) {
      const pos = Position.fromFen(fen);
      const m = pos.parseUci(u.bestmove);
      if (m) moves.push({ uci: pos.moveToUci(m), san: pos.san(m), p: 1 });
    }
    return { moves, bestmove: u.bestmove };
  }

  /**
   * Πλήρης ανάλυση της κύριας γραμμής σε δύο περάσματα. 1: κάθε θέση από το τέλος προς την αρχή, με την παρτίδα ως
   * εκεί (για τις επαναλήψεις) και 2 γραμμές για την πλευρά που αναλύεται· οι θέσεις θεωρίας, μοναδικής κίνησης και
   * τέλους παρτίδας χωρίς αναζήτηση. 2: οι κρίσιμες κινήσεις (υποψήφια ??, ?, χαμένες νίκες, !!, !) ξανά, με
   * περισσότερο χρόνο, ώστε να μη μένουν «λάθη» του ορίζοντα της μηχανής.
   */
  analyzeGame(engineId: string, req: GameAnalysisRequest): GameAnalysisJob {
    const cfg = this.config(engineId);
    const plan = planGameAnalysis(req.startFen, req.moves, req.sides, req.bookPlies);
    const n = plan.fens.length - 1;
    const job: GameAnalysisJob = { id: crypto.randomUUID(), status: 'running', done: 0, total: plan.order.length, pass: 1, evals: Array(n + 1).fill(null), cancelled: false };
    this.jobs.set(job.id, job);
    // κρατά μόνο τις 20 πιο πρόσφατες
    for (const [id, j] of this.jobs) {
      if (this.jobs.size <= 20) break;
      if (j.status !== 'running') this.jobs.delete(id);
    }
    const spec = ANALYSIS_PRESETS[req.preset] ?? ANALYSIS_PRESETS.fast;
    const parallel = parallelEngine(cfg);
    const count = parallel ? Math.max(1, Math.min(8, req.workers ?? analysisWorkers(os.cpus().length), plan.order.length)) : 1;
    const engines = Array.from({ length: count }, () => new UciEngine(cfg.path, cfg.args));
    const limits = (deep: boolean): Partial<SearchLimits> =>
      parallel ? (deep ? spec.deep : spec.scan) : { movetime: deep ? Math.round(spec.movetime * DEEP_FACTOR) : spec.movetime };
    let stop!: (v: null) => void;
    const stopped = new Promise<null>((r) => (stop = r));
    this.running.set(job.id, () => {
      stop(null);
      for (const e of engines) void e.stop().finally(() => e.quit());
    });
    let changed: GameEval[] = [];
    const set = (i: number, e: GameEval) => {
      job.evals[i] = e;
      changed.push(e);
    };
    let timer: NodeJS.Timeout | null = null;
    const emit = () => {
      if (timer) clearTimeout(timer);
      timer = null;
      const u = changed;
      changed = [];
      this.onJob(job, u);
    };
    // με πολλές μηχανές οι αναζητήσεις τελειώνουν ανά λίγα ms: το πολύ 10 ενημερώσεις το δευτερόλεπτο
    const emitSoon = () => {
      if (!timer) timer = setTimeout(emit, 100);
    };
    /** οι θέσεις χωρίς αναζήτηση: από την επόμενη (μοναδική κίνηση) ή από το τέλος της θεωρίας — μόνο όταν άλλαξε η πηγή τους */
    const from = new Map<number, GameEval>();
    const fill = () => {
      for (let i = n; i >= 0; i--) {
        const fen = plan.fens[i];
        const t = plan.terminal[i];
        const f = plan.forced[i];
        if (t) {
          if (!job.evals[i]) set(i, { ply: i, fen, cp: null, mate: null, depth: 0, best: [], bestUci: [], src: t });
          continue;
        }
        const src = i < plan.bookPlies ? job.evals[plan.bookPlies] : f ? job.evals[i + 1] : null;
        if (!src || from.get(i) === src) continue;
        from.set(i, src);
        if (i < plan.bookPlies) set(i, { ply: i, fen, cp: src.cp, mate: src.mate, depth: 0, best: [], bestUci: [], src: 'book' });
        else if (f) set(i, { ply: i, fen, cp: src.cp, mate: src.mate, depth: src.depth, best: [f.san, ...src.best], bestUci: [f.uci, ...src.bestUci], src: 'forced', ...(src.deep ? { deep: true } : {}) });
      }
    };
    /** μία αναζήτηση· false: διακόπηκε */
    const search = async (engine: UciEngine, i: number, deep: boolean): Promise<boolean> => {
      const history = i ? { startFen: req.startFen, moves: req.moves.slice(0, i) } : undefined;
      const u = await Promise.race([engine.analyse(plan.fens[i], limits(deep), plan.multipv[i], () => {}, 1000, history), stopped]);
      if (!u || job.cancelled) return false;
      const [top, sec] = u.lines;
      set(i, {
        ply: i,
        fen: plan.fens[i],
        cp: top?.cp ?? null,
        mate: top?.mate ?? null,
        depth: top?.depth ?? 0,
        best: top?.san ?? [],
        bestUci: top?.uci ?? [],
        second: sec ? { cp: sec.cp, mate: sec.mate, uci: sec.uci, san: sec.san } : null,
        ...(deep ? { deep: true } : {}),
      });
      job.done++;
      return true;
    };
    /**
     * Οι θέσεις (από το τέλος προς την αρχή) μοιράζονται σε συνεχόμενα κομμάτια, ένα ανά μηχανή, ώστε η καθεμία να
     * «ζεσταίνει» τον πίνακα μεταθέσεών της με τη συνέχεια της παρτίδας· όποια τελειώσει νωρίτερα παίρνει από το
     * τέλος του μεγαλύτερου κομματιού που απομένει. false: διακόπηκε.
     */
    const runAll = async (todo: number[], deep: boolean): Promise<boolean> => {
      const size = Math.ceil(todo.length / engines.length);
      const chunks = engines.map((_, k) => todo.slice(k * size, (k + 1) * size));
      const next = (k: number): number | undefined => {
        if (chunks[k].length) return chunks[k].shift();
        let big = chunks[k];
        for (const c of chunks) if (c.length > big.length) big = c;
        return big.pop();
      };
      let ok = true;
      await Promise.all(
        engines.map(async (engine, k) => {
          for (let i = next(k); i !== undefined && ok; i = next(k)) {
            if (!(await search(engine, i, deep))) {
              ok = false;
              return;
            }
            fill();
            emitSoon();
          }
        }),
      );
      return ok && !job.cancelled;
    };
    const run = async () => {
      try {
        await Promise.race([Promise.all(engines.map((e) => e.start())), stopped]);
        if (job.cancelled) return;
        // παράλληλα: 1 thread και μικρό Hash ανά μηχανή (πάνω από τις ρυθμίσεις του χρήστη)
        const options = { ...ANALYSIS_OPTIONS, ...(cfg.options ?? {}), ...(parallel ? { Threads: 1, Hash: 64 } : {}) };
        for (const e of engines) for (const [k, v] of Object.entries(options)) e.setOption(k, v);
        fill();
        emit();
        if (!(await runAll(plan.order, false))) return;
        if (req.deep) {
          const evals = job.evals.map((e, i) => e ?? { ply: i, fen: plan.fens[i], cp: null, mate: null, depth: 0, best: [], bestUci: [] });
          const plies = criticalPlies({ startFen: req.startFen, moves: req.moves, evals, sides: req.sides, bookPlies: plan.bookPlies }, DEEP_CHECKS);
          const again = new Set(plan.order);
          const todo = [...new Set(plies.flatMap((k) => [k, k - 1]))].filter((i) => again.has(i)).sort((a, b) => b - a);
          if (todo.length) {
            job.pass = 2;
            job.total += todo.length;
            emit();
            if (!(await runAll(todo, true))) return;
          }
        }
        job.status = 'done';
      } catch (e) {
        if (!job.cancelled) {
          job.status = 'error';
          job.error = (e as Error).message;
        }
      } finally {
        this.running.delete(job.id);
        for (const e of engines) e.quit();
        emit();
      }
    };
    void run();
    return job;
  }

  /** Διακοπή πλήρους ανάλυσης: αμέσως, με «stop» και κλείσιμο της μηχανής. */
  cancelJob(id: string): void {
    const j = this.jobs.get(id);
    if (!j || j.status !== 'running') return;
    j.cancelled = true;
    j.status = 'cancelled';
    this.running.get(id)?.();
    this.onJob(j, []);
  }
}

/**
 * Threads / Hash ανάλογα με τον υπολογιστή (και για αδύναμα laptop): οι μισοί πυρήνες, και Hash ως 1/16 της μνήμης
 * (4 GB → 256 MB), ώστε η ανάλυση να μη «βαραίνει» το παράθυρο και τον server.
 */
export function engineLoad(maxThreads = 64, maxHash = 512): { Threads: number; Hash: number } {
  return {
    Threads: Math.max(1, Math.min(maxThreads, Math.floor(os.cpus().length / 2))),
    Hash: Math.max(16, Math.min(maxHash, 512, Math.floor(os.totalmem() / 16 / 2 ** 20))),
  };
}

/**
 * Προσθήκη μηχανής στις ρυθμίσεις με λογικά Threads / Hash. Με σταθερό `id` (π.χ. το Stockfish
 * που κατεβάζει η εφαρμογή) αντικαθιστά την προηγούμενη έκδοση αντί να προσθέτει δεύτερη.
 */
export async function addEngine(
  lib: Library,
  exe: string,
  /** `identity`: η μηχανή ελέγχθηκε ήδη (π.χ. στον προσωρινό φάκελο της λήψης), χωρίς δεύτερο έλεγχο */
  opts: { id?: string; makeDefault?: boolean; identity?: EngineIdentity } = {},
): Promise<{ engine: EngineConfig; identity: EngineIdentity }> {
  // πρώτα ο έλεγχος (ξεκινά και δίνει κίνηση): αν αποτύχει, οι ρυθμίσεις μένουν όπως ήταν
  const identity = opts.identity ?? (await probeEngine(exe, [], { search: true }));
  const threads = identity.options.find((o) => o.name === 'Threads');
  const hash = identity.options.find((o) => o.name === 'Hash');
  const options: Record<string, number> = {};
  const load = engineLoad(threads?.max ?? 1, hash?.max ?? 256);
  if (threads) options.Threads = load.Threads;
  if (hash) options.Hash = load.Hash;
  const engine: EngineConfig = { id: opts.id ?? crypto.randomUUID().slice(0, 8), name: identity.name, path: exe, options, ...(identity.build ? { build: identity.build } : {}) };
  const engines = [...lib.settings.engines.filter((e) => e.id !== engine.id), engine];
  lib.saveSettings({ engines, defaultEngine: opts.makeDefault ? engine.id : (lib.settings.defaultEngine ?? engine.id) });
  return { engine, identity };
}

/** Το όριο του ελέγχου αναζήτησης στο `probeEngine` (και για αργές μηχανές δικτύου, π.χ. Lc0 / Maia). */
export const PROBE_SEARCH_MS = 5000;

/**
 * Ανιχνεύει όνομα, επιλογές και build (Stockfish) μιας μηχανής. Με `search`: και σύντομη αναζήτηση (`go nodes 1`, 1
 * thread, το πολύ 5″) που πρέπει να δώσει έγκυρη κίνηση — ένα build με εντολές που δεν έχει ο επεξεργαστής κρασάρει
 * εκεί, όχι στο «uci». Σε αποτυχία η διεργασία κλείνει και πετιέται καθαρό μήνυμα.
 */
export async function probeEngine(exe: string, args: string[] = [], opts: { search?: boolean; startupTimeoutMs?: number; identifyOnly?: boolean } = {}): Promise<EngineIdentity> {
  const e = new UciEngine(exe, args);
  try {
    const identity = await e.start(opts.startupTimeoutMs, !opts.identifyOnly);
    if (opts.search) await searchCheck(e);
    if (opts.identifyOnly) return identity;
    const build = await e.buildInfo();
    return build ? { ...identity, build } : identity;
  } finally {
    await e.quit();
  }
}

async function searchCheck(e: UciEngine): Promise<void> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`Η μηχανή ${e.identity.name} δεν έδωσε κίνηση σε ${PROBE_SEARCH_MS / 1000}″`)), PROBE_SEARCH_MS);
  });
  try {
    e.setOption('Threads', 1);
    const u = await Promise.race([e.analyse(START_FEN, { nodes: 1 }, 1, () => {}), timeout]);
    if (!u.bestmove || !Position.fromFen(START_FEN).parseUci(u.bestmove)) throw new Error(`Η μηχανή ${e.identity.name} έδωσε άκυρη κίνηση («${u.bestmove ?? ''}»)`);
  } finally {
    clearTimeout(timer);
  }
}
