/**
 * «Οι παρτίδες μου» από Lichess και Chess.com (ρύθμιση `myGames`, μόνο αν την ανοίξει ο χρήστης): κάθε 10′ οι νέες
 * τελειωμένες παρτίδες του μπαίνουν στη βάση «Οι παρτίδες μου». Την πρώτη φορά (ή με νέο username) όσες έπαιξε τις
 * τελευταίες 24 ώρες· μετά μόνο οι καινούργιες. Πού έμεινε ο συγχρονισμός: APP_DIR/mygames.json.
 * Μόνο κλασικό σκάκι (όχι Chess960, παραλλαγές ή παρτίδες από θέση).
 * "My Games" from Lichess and Chess.com (`myGames` setting, only if enabled by the user): every 10 min, newly
 * finished games are added to the "My Games" database. On the first run (or with a new username), games from
 * the last 24 hours; afterwards only new ones. Full history import fetches all older games page by page and
 * skips games already present by URL. Sync state is stored in APP_DIR/mygames.json.
 * Standard chess only (no Chess960, variants, or custom starting positions).
 */
import fs from 'node:fs';
import path from 'node:path';
import { cleanSiteUser } from '../core/social.ts';
import type { Router } from './http.ts';
import type { Library } from './library.ts';
import { APP_DIR } from './paths.ts';
import { chesscomJson, codeOf, lichessNdjson } from './watch.ts';

const STATE_FILE = path.join(APP_DIR, 'mygames.json');
const EVERY = 10 * 60_000;
// «Συγχρονισμός τώρα»: το πολύ μία φορά το λεπτό (από τον τελευταίο συγχρονισμό, αυτόματο ή χειροκίνητο)
/** "Sync now": at most once per minute (since the last auto or manual sync). */
export const MANUAL_COOLDOWN_MS = 60_000;
// την πρώτη φορά: οι παρτίδες των τελευταίων 24 ωρών
/** First run: games from the last 24 hours. */
const FIRST = 24 * 3600_000;
/** Games per Lichess request: keeps each page well under the 1-minute request timeout. */
const LICHESS_PAGE = 100;
const SOURCES = ['lichess', 'chesscom'] as const;
export type SourceName = (typeof SOURCES)[number];

/** One fetched page of PGNs and the cursor reached so sync can resume if interrupted. */
type Page = (pgn: string[], last: number, pending?:boolean) => void;

export interface MyGames {
  lichess?: string;
  chesscom?: string;
}

interface Source {
  user: string;
  // Lichess: createdAt της τελευταίας παρτίδας· Chess.com: end_time (ms)
  /** Lichess: createdAt of the last game; Chess.com: end_time (ms). */
  last: number;
  /** Previous cursor saved before a history import so regular sync never regresses. */
  prevLast?: number;
  /** True while a history import pass is active so already-imported games are skipped. */
  history?: boolean;
  pending?: boolean;
}

interface State {
  lichess?: Source;
  chesscom?: Source;
  // τελευταίος έλεγχος, πόσες μπήκαν τότε, σφάλμα
  /** Last check timestamp, number of games added, and error if any. */
  at?: number;
  added?: number;
  total?: number;
  error?: string | null;
  sourceStatus?: Partial<Record<SourceName,{user?:string;at:number;added:number;error:string|null}>>;
}

// Η ρύθμιση, καθαρή (null: κλειστή).
/** Sanitized setting (null: disabled). */
export function myGamesOf(v: unknown): MyGames | null {
  if (!v || typeof v !== 'object') return null;
  const o = v as Record<string, unknown>;
  const li = cleanSiteUser(o.lichess);
  const cc = cleanSiteUser(o.chesscom);
  return li || cc ? { ...(li ? { lichess: li } : {}), ...(cc ? { chesscom: cc } : {}) } : null;
}

function readState(stateFile = STATE_FILE): State {
  try {
    return JSON.parse(fs.readFileSync(stateFile, 'utf8')) as State;
  } catch {
    return {};
  }
}

function writeState(s: State, stateFile = STATE_FILE): void {
  try {
    fs.writeFileSync(stateFile, JSON.stringify(s));
  } catch {
    // θα ξαναδοκιμάσει στον επόμενο έλεγχο (με κίνδυνο διπλών μόνο αν χαθεί και το αρχείο)
    /* will retry on the next check (risk of duplicates only if the state file is also lost) */
  }
}

/** Cutoff timestamp (ms) for a history import; null or <= 0 imports all games (0). */
export function historySinceMs(months: number | null | undefined, now = Date.now()): number {
  if (months == null || !Number.isFinite(months) || months <= 0) return 0;
  const clamped = Math.min(120, Math.max(1, Math.round(months)));
  const d = new Date(now);
  const cut = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), d.getUTCHours(), d.getUTCMinutes(), d.getUTCSeconds(), d.getUTCMilliseconds()));
  const day = cut.getUTCDate();
  cut.setUTCDate(1);
  cut.setUTCMonth(cut.getUTCMonth() - clamped);
  const end = new Date(Date.UTC(cut.getUTCFullYear(), cut.getUTCMonth() + 1, 0)).getUTCDate();
  cut.setUTCDate(Math.min(day, end));
  return Math.max(0, cut.getTime());
}

// Lichess: οι παρτίδες από το `since` (createdAt), μόνο κλασικές ταχύτητες, με ρολόγια και άνοιγμα.
/** Lichess: games since `since` (createdAt), standard time controls only, with clocks and opening, page by page. */
export async function fromLichess(user: string, since: number, page: Page, shouldStop?: () => boolean, fetchText: (url:string)=>Promise<string> = lichessNdjson, perfs?:string[]): Promise<void> {
  let pendingSince:number|undefined;
  for (;;) {
    if (shouldStop?.()) return;
    const q = new URLSearchParams({
      since: String(since + 1),
      max: String(LICHESS_PAGE),
      pgnInJson: 'true',
      clocks: 'true',
      opening: 'true',
      sort: 'dateAsc',
      ongoing: 'true',
      finished: 'true',
      perfType: perfs?.length?perfs.join(','):'ultraBullet,bullet,blitz,rapid,classical,correspondence',
    });
    const text = await fetchText(`/api/games/user/${encodeURIComponent(user)}?${q}`);
    const pgn: string[] = [];
    let last = since;
    let n = 0;
    for (const line of text.split('\n')) {
      if (!line.trim()) continue;
      n++;
      let g: { createdAt?: number; variant?: string; status?:string; pgn?: string };
      try { g = JSON.parse(line) as typeof g; } catch { throw new Error('Invalid Lichess response'); }
      if (!g || typeof g.createdAt !== 'number' || !Number.isFinite(g.createdAt) || typeof g.variant !== 'string') throw new Error('Incomplete Lichess game');
      last = Math.max(last, g.createdAt);
      if(g.variant!=='standard'&&g.variant!=='fromPosition')continue;
      if(g.status==='created'||g.status==='started'){
        pendingSince=Math.min(pendingSince??g.createdAt-1,g.createdAt-1);
        continue;
      }
      if(typeof g.pgn!=='string'||!g.pgn.trim())throw new Error('Incomplete Lichess game');
      pgn.push(g.pgn.trim());
    }
    page(pgn,Math.min(last,pendingSince??last),pendingSince!==undefined);
    if (shouldStop?.() || n < LICHESS_PAGE || last === since) return;
    since = last;
  }
}

const monthOf = (t: number): string => {
  const d = new Date(t);
  return `${d.getUTCFullYear()}/${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
};

/** Extracts sorted "YYYY/MM" archive months from Chess.com that may contain games after `since`. */
export function chesscomMonths(archives: string[], since: number): string[] {
  const from = monthOf(since);
  return archives
    .map((a) => /(\d{4}\/\d{2})\/?$/.exec(a)?.[1] ?? '')
    .filter((m) => m && m >= from)
    .sort();
}

// Chess.com: από τα αρχεία του μήνα (και του προηγούμενου, αν χρειάζεται), όσες τελείωσαν μετά το `since`.
/**
 * Chess.com: games finished after `since`, one monthly archive at a time.
 * For recent syncs checks the current (and previous) month; for older syncs uses the player's archive list.
 */
export async function fromChesscom(user: string, since: number, page: Page, shouldStop?: () => boolean, fetchJson: <T>(url:string)=>Promise<T|null> = chesscomJson, classes?:string[]): Promise<void> {
  if (shouldStop?.()) return;
  const u = user.toLowerCase();
  const now = new Date();
  const prevStart = Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1);
  const months =
    since < prevStart
      ? await (async () => { const data = await fetchJson<{ archives?: string[] }>(`/player/${u}/games/archives`); if (!data || !Array.isArray(data.archives) || data.archives.some(a => typeof a !== 'string')) throw new Error('Invalid Chess.com archive list'); return chesscomMonths(data.archives, since); })()
      : [...new Set([monthOf(since), monthOf(now.getTime())])];
  let last = since;
  for (const m of months) {
    if (shouldStop?.()) return;
    const d = await fetchJson<{ games?: Array<{ end_time?: number; rules?: string; pgn?: string; time_class?:string }> }>(`/player/${u}/games/${m}`);
    if (!d) {
      // A recent month can legitimately have no archive. Confirm that using the
      // account's archive list before treating the response as empty.
      const available = await fetchJson<{archives?:string[]}>(`/player/${u}/games/archives`);
      if (available && Array.isArray(available.archives) && available.archives.every(a=>typeof a==='string') &&
          !chesscomMonths(available.archives, since).includes(m)) continue;
    }
    if (!d || !Array.isArray(d.games) || d.games.some(g => !g || typeof g.end_time !== 'number' || !Number.isFinite(g.end_time) || typeof g.rules !== 'string' || (g.rules === 'chess' && (typeof g.pgn !== 'string' || !g.pgn.trim())))) throw new Error('Invalid Chess.com games response');
    const games = d.games.filter((g) => Number(g.end_time) * 1000 > since).sort((a, b) => Number(a.end_time) - Number(b.end_time));
    const pgn: string[] = [];
    for (const g of games) {
      last = Math.max(last, Number(g.end_time) * 1000);
      if (g.rules === 'chess' && typeof g.pgn === 'string' && g.pgn.trim() && (!classes?.length||classes.includes(g.time_class??''))) pgn.push(g.pgn.trim());
    }
    page(pgn, last);
  }
}

// Δευτερόλεπτα ως τον επόμενο επιτρεπτό χειροκίνητο συγχρονισμό (0: τώρα). `lastStart` 0: δεν έγινε ακόμη κανένας.
/** Unique URL of an online game: Link (Chess.com) or http(s) Site (Lichess). */
export function gameUrl(pgn: string): string | null {
  return /^\[Link "([^"]+)"\]/m.exec(pgn)?.[1] ?? /^\[Site "(https?:[^"]+)"\]/m.exec(pgn)?.[1] ?? null;
}

/** Seconds until the next allowed manual sync (0: now). `lastStart` 0: none has run yet. */
export function syncCooldownSec(lastStart: number, now: number): number {
  return lastStart ? Math.max(0, Math.ceil((lastStart + MANUAL_COOLDOWN_MS - now) / 1000)) : 0;
}

export interface RegisterMyGamesOptions {
  fetchLichess?: (user: string, since: number) => Promise<{ pgn: string[]; last: number }>;
  fetchChesscom?: (user: string, since: number) => Promise<{ pgn: string[]; last: number }>;
  fetchLichessPages?: (user: string, since: number, page: Page, shouldStop: () => boolean) => Promise<void>;
  fetchChesscomPages?: (user: string, since: number, page: Page, shouldStop: () => boolean) => Promise<void>;
  stateFile?: string;
  /** Polling interval in ms (0 disables the background timer, useful in tests). */
  pollMs?: number;
}

export function registerMyGames(r: Router, lib: Library, opts: RegisterMyGamesOptions = {}) {
  const fetchLi = opts.fetchLichessPages
    ? opts.fetchLichessPages
    : opts.fetchLichess
      ? async (user: string, since: number, page: Page) => {
          const got = await opts.fetchLichess!(user, since);
          page(got.pgn, got.last);
        }
      : fromLichess;
  const fetchCc = opts.fetchChesscomPages
    ? opts.fetchChesscomPages
    : opts.fetchChesscom
      ? async (user: string, since: number, page: Page) => {
          const got = await opts.fetchChesscom!(user, since);
          page(got.pgn, got.last);
        }
      : fromChesscom;
  const stateFile = opts.stateFile ?? STATE_FILE;
  const pollMs = opts.pollMs ?? 15_000;
  let running: Promise<number> | null = null;
  let activeSource: SourceName | null = null;
  const plannedSources=new Set<SourceName>();
  const queuedSources=new Map<SourceName,string>();
  let queueTimer:ReturnType<typeof setTimeout>|undefined;
  let activeProgress={games:0,written:0};
  const sourceKey=(source:SourceName,user:string)=>`${source}:${user.toLowerCase()}`;
  const clearQueue=()=>{queuedSources.clear();if(queueTimer)clearTimeout(queueTimer);queueTimer=undefined;};
  function drainQueue(){
    if(queueTimer){clearTimeout(queueTimer);queueTimer=undefined;}
    if(running||!queuedSources.size)return;
    if(lib.myGamesRemoving||!lib.entries.some(e=>e.kind==='mygames')){clearQueue();return;}
    const cfg=myGamesOf(lib.settings.myGames);
    for(const [source,user] of queuedSources)if(cfg?.[source]?.toLowerCase()!==user.toLowerCase())queuedSources.delete(source);
    if(!queuedSources.size)return;
    const seconds=syncCooldownSec(lastStart,Date.now());
    if(seconds){queueTimer=setTimeout(drainQueue,seconds*1000);queueTimer.unref();return;}
    const source=queuedSources.keys().next().value as SourceName;
    queuedSources.delete(source);void run(source).catch(()=>{});
  }

  let importingHistory = false;
  let stopRequested = false;
  let lastCfg = '';
  // πότε ξεκίνησε ο τελευταίος συγχρονισμός (αυτόματος ή χειροκίνητος)
  /** When the last sync started (auto or manual). */
  let lastStart = 0;

  const status = () => {
    const s = readState(stateFile);
    const cooldownSec = syncCooldownSec(lastStart, Date.now());
    return {
      on: Boolean(myGamesOf(lib.settings.myGames)),
      at: s.at ?? null,
      added: s.added ?? 0,
      total: s.total ?? 0,
      error: s.error ?? null,
      running: Boolean(running),
      importingHistory: Boolean(running) && importingHistory,
      cooldownSec,
      nextAllowedAt: cooldownSec ? lastStart + MANUAL_COOLDOWN_MS : null,
    };
  };

  const sync = async (only?: SourceName): Promise<number> => {
    const cfg = myGamesOf(lib.settings.myGames);
    const target = lib.entries.find((e) => e.kind === 'mygames');
    if (!cfg || !target || !lib.addPgn) return 0;
    const addPgn = lib.addPgn;
    const st = readState(stateFile);
    importingHistory = SOURCES.some((src) => Boolean(cfg[src] && st[src]?.history));
    let added = 0;
    let error: string | null = null;
    const shouldStop = () => stopRequested;
    for (const src of SOURCES) {
      if (only && src !== only) continue;
      const user = cfg[src as SourceName];
      if (!user) continue;
      activeSource=src;activeProgress={games:0,written:0};
      const addedBefore=added;let sourceError:string|null=null;
      const old = st[src];
      const cur: Source = old && old.user.toLowerCase() === user.toLowerCase() ? old : { user, last: Date.now() - FIRST };
      const prevLast = cur.prevLast ?? 0;
      if (stopRequested) {
        if (cur.history) {
          cur.last = Math.max(cur.last, prevLast);
          delete cur.history;
          delete cur.prevLast;
          st[src] = cur;
        }
        continue;
      }
      try {
        // History import walks through games that may already be in My Games: skip those by URL
        let known: Set<string> | null = null;
        if (cur.history||cur.pending) known = lib.handle(target.id).db.gameUrls();
        const isHistory = Boolean(cur.history);
        const page: Page = (pgn, last, pending) => {
          const fresh = !known
            ? pgn
            : pgn.filter((p) => {
                const u = gameUrl(p);
                if (!u) return true;
                if (known!.has(u)) return false;
                known!.add(u);
                return true;
              });
          activeProgress.games+=pgn.length;
          if (fresh.length) {const inserted=addPgn(target.id, fresh.join('\n\n'));added+=inserted;activeProgress.written+=inserted;}
          cur.last = last;
          if(src==='lichess'){if(pending)cur.pending=true;else delete cur.pending;}
          st[src] = cur;
          st.added = added;
          writeState(st, stateFile);
          if (isHistory) r.broadcast('mygamesStatus', status());
        };
        await (src === 'lichess' ? fetchLi(user, cur.last, page, shouldStop) : fetchCc(user, cur.last, page, shouldStop));
        cur.last = Math.max(cur.last, prevLast);
        delete cur.history;
        delete cur.prevLast;
      } catch (e) {
        if (stopRequested) {
          cur.last = Math.max(cur.last, prevLast);
          delete cur.history;
          delete cur.prevLast;
        } else {
          error = `${src}:${codeOf(e)}`;sourceError=error;
        }
      }
      st[src] = cur;
      st.sourceStatus={...st.sourceStatus,[src]:{user,at:Date.now(),added:added-addedBefore,error:sourceError}};
      writeState(st,stateFile);
      plannedSources.delete(src);
    }
    st.at = Date.now();
    st.added = added;
    st.total = (st.total ?? 0) + added;
    st.error = error;
    writeState(st, stateFile);
    if (added) r.broadcast('mygames', { added, name: target.name, dbId: target.id });
    return added;
  };

  // ένας συγχρονισμός τη φορά
  /** One sync at a time. */
  const run = (only?: SourceName): Promise<number> => {
    if (lib.myGamesRemoving) return Promise.resolve(0);
    if (!running) {
      const cfg = myGamesOf(lib.settings.myGames);
      const target = lib.entries.find((e) => e.kind === 'mygames');
      if (!cfg || !target || !lib.addPgn) {
        r.broadcast('mygamesStatus', status());
        return Promise.resolve(0);
      }
      lastStart = Date.now();
      plannedSources.clear();for(const source of SOURCES)if(cfg[source]&&(!only||only===source)){plannedSources.add(source);if(queuedSources.get(source)?.toLowerCase()===cfg[source]?.toLowerCase())queuedSources.delete(source);}
      activeSource=only??null;
      lastCfg = JSON.stringify(cfg);
      running = sync(only).finally(() => {
        running = null;
        activeSource=null;plannedSources.clear();activeProgress={games:0,written:0};
        importingHistory = false;
        stopRequested = false;
        r.broadcast('mygamesStatus', status());
        drainQueue();
      });
      r.broadcast('mygamesStatus', status());
    }
    return running;
  };

  // Πριν αφαιρεθεί η βάση, δεν αφήνουμε ενεργή εργασία να ξαναγράψει τα δεδομένα.
  lib.stopMyGamesSync = async () => {
    clearQueue();
    if (!running) return;
    stopRequested = true;
    await running.catch(() => {});
  };
  lib.resetMyGamesSync = () => {
    clearQueue();
    fs.rmSync(stateFile, { force: true });
    lastStart = 0;
    lastCfg = '';
  };

  // κάθε 10′, και αμέσως μόλις αλλάξει η ρύθμιση (έλεγχος κάθε 15″, χωρίς δίκτυο)
  // keep clients in sync immediately whenever settings change (e.g. inline dialog save or My Games deleted)
  const prevOnSettings = lib.onSettingsChange;
  lib.onSettingsChange = (s) => {
    prevOnSettings?.(s);
    if (!myGamesOf(s.myGames) || !lib.entries.some((e) => e.kind === 'mygames')) {lastStart = 0;clearQueue();}
    else if(!running)drainQueue();
    r.broadcast('mygamesStatus', status());
  };

  // every 10 min, and immediately when the setting changes (checked every 15s, no network)
  if (pollMs > 0) {
    setInterval(() => {
      const cfg = JSON.stringify(myGamesOf(lib.settings.myGames));
      const changed = cfg !== lastCfg;
      lastCfg = cfg;
      if (cfg === 'null') return;
      if (changed || Date.now() - lastStart >= EVERY) {
        void run().catch(() => {});
      }
    }, pollMs).unref();
  }

  r.get('/api/mygames', () => status());
  // ένα λεπτό μετά τον προηγούμενο (ή ενώνεται με αυτόν που τρέχει): ποτέ περισσότερες κλήσεις σε Lichess / Chess.com
  // one minute after the previous sync (or coalesces with an active one): never excess requests to Lichess / Chess.com
  r.post('/api/mygames/sync', async () => {
    const changed = JSON.stringify(myGamesOf(lib.settings.myGames)) !== lastCfg;
    if (!running && !changed && syncCooldownSec(lastStart, Date.now())) return { ...status(), added: 0, cooldown: true };
    const added = await run();
    return { ...status(), added };
  });
  // History import over a chosen period (existing games are skipped by URL); replies immediately and streams progress
  r.post('/api/mygames/history', async (req) => {
    const cfg = myGamesOf(lib.settings.myGames);
    const target = lib.entries.find((e) => e.kind === 'mygames');
    if (!cfg || !target || lib.myGamesRemoving) return status();
    await running?.catch(() => {});
    // Η βάση ή οι λογαριασμοί μπορεί να αφαιρέθηκαν όσο περιμέναμε.
    if (lib.myGamesRemoving || !lib.entries.some((e) => e.id === target.id && e.kind === 'mygames') || !myGamesOf(lib.settings.myGames)) return status();
    const rawMonths = (req?.body as { months?: unknown } | undefined)?.months;
    const months = typeof rawMonths === 'number' && Number.isFinite(rawMonths) ? rawMonths : null;
    const since = historySinceMs(months);
    const st = readState(stateFile);
    for (const src of SOURCES) {
      const user = cfg[src];
      if (!user) continue;
      const existing = st[src];
      const prevLast = existing && existing.user.toLowerCase() === user.toLowerCase() ? Math.max(existing.last, existing.prevLast ?? 0) : 0;
      st[src] = { user, last: since, prevLast, history: true };
    }
    st.added = 0;
    st.error = null;
    stopRequested = false;
    importingHistory = true;
    writeState(st, stateFile);
    void run().catch(() => {});
    return status();
  });
  // Stops an active history import cleanly between pages/months while keeping games already imported
  r.post('/api/mygames/stop', () => {
    clearQueue();
    if (running) {
      stopRequested = true;
      r.broadcast('mygamesStatus', status());
    }
    return status();
  });
  return {
    status,
    sources: () => ({records:readState(stateFile).sourceStatus??{},running:Boolean(running),activeSource,autoSync:pollMs>0}),
    listMcpSources() {
      const config = myGamesOf(lib.settings.myGames);
      if (!config) return [];
      const target = lib.entries.find(e => e.kind === 'mygames');
      const records = readState(stateFile).sourceStatus ?? {};
      return SOURCES.filter(source => config[source]).slice().sort().map(source => {
        const user=config[source]!;
        const previous = records[source];
        const record = previous?.user?.toLowerCase()===user.toLowerCase() ? previous : undefined;
        const active=Boolean(running)&&activeSource===source;
        const queued=queuedSources.get(source)?.toLowerCase()===user.toLowerCase()||plannedSources.has(source)&&!active;
        return {
          key:sourceKey(source,user),kind:source,id:user,targetDatabaseId:target?.id??null,
          targetAvailable:Boolean(target),autoSync:pollMs>0,
          state:active?'running':queued?'queued':'idle',
          lastCheckedAt:record?.at?new Date(record.at).toISOString():null,
          lastAddedCount:record?.added??null,lastUpdatedCount:record?0:null,lastMissingCount:record?0:null,lastError:record?.error??null,
          ...(active?{progress:{...activeProgress}}:{}),
        };
      });
    },
    requestMcpSync(key:string) {
      const cfg=myGamesOf(lib.settings.myGames);
      const source=SOURCES.find(src=>cfg?.[src]&&(key.toLowerCase()===sourceKey(src,cfg[src]!)||key===`ruru:${src}`));
      if(!source||!cfg?.[source])throw new Error('Unknown sync source');
      if(lib.myGamesRemoving||!lib.entries.some(e=>e.kind==='mygames')||!lib.addPgn)throw new Error('Target database unavailable');
      const user=cfg[source]!,record=readState(stateFile).sourceStatus?.[source];
      const lastCheckedAt=record?.user?.toLowerCase()===user.toLowerCase()&&record.at?new Date(record.at).toISOString():null;
      const reply={key:sourceKey(source,user),lastCheckedAt};
      if(activeSource===source||plannedSources.has(source)||queuedSources.get(source)?.toLowerCase()===user.toLowerCase())return {...reply,status:'joined'};
      if(running||syncCooldownSec(lastStart,Date.now())){queuedSources.set(source,user);drainQueue();return {...reply,status:'queued'};}
      void run(source).catch(()=>{});return {...reply,status:'started'};
    },
    startSource(source: SourceName): void {
      const cfg=myGamesOf(lib.settings.myGames);
      if(!cfg?.[source]) throw new Error('Unknown sync source');
      if(running) throw new Error('Synchronization already running');
      if(lib.myGamesRemoving||!lib.entries.some(e=>e.kind==='mygames')||!lib.addPgn) throw new Error('Target database unavailable');
      if(syncCooldownSec(lastStart,Date.now())) throw new Error('Synchronization is cooling down; try again in one minute');
      void run(source).catch(()=>{});
    },
  };
}
