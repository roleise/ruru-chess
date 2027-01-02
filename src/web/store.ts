/** Application state: open windows (tabs), settings, databases, messages. */
import { create } from 'zustand';
import { api, onServerEvent, onServerOpen, type DbInfo, type JobInfo, type SearchCriteria, type Settings } from './api.ts';
import type { PlaySettings } from './components/GameDialogs.tsx';
import { L, Ls, loadLanguage, localizeServer } from './i18n.ts';
import { shouldOpenInNewWindow, type BooksView, type PlayCat } from './uiPrefs.ts';
import type { LiveSource } from './watch/useLive.ts';

export type Tab =
  | { id: string; kind: 'timeProfile'; title: string; names?: string[] }
  | { id: string; kind: 'personalBook'; title: string; fen?: string; names?: string[] }
  | { id: string; kind: 'analysisQueue'; title: string; selection?: import('../core/assistant/types.ts').QueueSource[] }
  | { id: string; kind: 'memory'; title: string; difficult?: boolean; fen?: string; toby?: import('./assistant/TobyProfile.tsx').TobyExercise[] }
  | { id: string; kind: 'personalTraining'; title: string; round?: { id: string; cards: import('../core/assistant/types.ts').TrainingCard[] }; section: 'profile' | 'chances' | 'collection' }
  | { id: string; kind: 'comparison'; title: string; study?: boolean; view?: 'tree' | 'book' | 'overview' | 'plans' | 'dialog'; snapshot?: string; mode?: 'pressure' | 'evaluation'; source?: import('../core/assistant/types.ts').ComparisonSource; ply?: number; plan?: import('./assistant/comparison.ts').PlanLaunch; movePath?: string[]; initialCommand?: import('../core/assistant/voiceChess.ts').StudyCommand }
  | { id: string; kind: 'library'; title: string }
  | { id: string; kind: 'settings'; title: string }
  | {
      id: string;
      kind: 'db';
      title: string;
      dbId: string;
      /** search position on open (e.g. "games" from the opening tree) */
      fen?: string;
      /** filter on open (e.g. player from Databases search) */
      filter?: SearchCriteria;
      /** opens "Search games" immediately */
      openSearch?: boolean;
    }
  | {
      id: string;
      kind: 'game';
      title: string;
      /** where the game came from (for saving / next game) */
      source?: { dbId: string; gameId: number; viewKey?: string };
      /** initial PGN or FEN */
      pgn?: string;
      fen?: string;
      mode?: 'normal' | 'training' | 'play';
      /** new game inside a database: saves directly there without prompting */
      targetDb?: string;
      /** reopen with unsaved changes (after clicking "Cancel" in the close prompt) */
      dirty?: boolean;
      /** open at this mainline ply (e.g. Tactics puzzle) */
      ply?: number;
      /** engine starts immediately */
      engine?: boolean;
      /** opens with the "PDF Book" panel ready (from "Books") */
      pdf?: boolean;
      /** optional server-served local PDF/EPUB file to open automatically inside PdfPanel */
      pdfFile?: { url: string; name: string };
      /** optional 1-based page number to open inside PdfPanel */
      pdfPage?: number;
      /** optional initial search term to find inside PdfPanel once loaded */
      pdfSearch?: string;
      /** opens directly in Book Study view beside the board (for imported books) */
      bookView?: boolean;
      /** opens "Setup position" immediately (e.g. fixing a diagram from a screen snip) */
      setup?: boolean;
      orientation?: 'white' | 'black';
      /** a game against the engine starts at once, from the position the tab opens at */
      play?: PlaySettings;
      /** live shared analysis: new room or resume existing one */
      share?: 'new' | { server: string; id: string; token: string; name?: string };
      /** Watch Live: moves arrive live from Lichess */
      live?: LiveSource;
    }
  | {
      id: string;
      kind: 'trainer';
      title: string;
      /** repertoire database ('' = let user choose) */
      dbId: string;
      color?: 'white' | 'black';
      /** initial position (otherwise standard starting position) */
      fen?: string;
    }
  | {
      id: string;
      kind: 'tactics';
      title: string;
      /** review deck on open */
      deck?: number;
      /** blindfold solving (without board) */
      blind?: boolean;
      /** increments on each new request so an already-open tab navigates back to the deck */
      deckSeq?: number;
    }
  | { id: string; kind: 'books'; title: string }
  | { id: string; kind: 'friend'; title: string }
  | { id: string; kind: 'share'; title: string }
  | { id: string; kind: 'watch'; title: string }
  | { id: string; kind: 'prep'; title: string }
  | { id: string; kind: 'otb'; title: string }
  | { id: string; kind: 'notes'; title: string };

/** Training (Tactics, Endgames, Strategy): permanent tab in the main window, next to Databases. */
export const TACTICS_TAB: Tab = { id: 'tactics', kind: 'tactics', title: 'Βελτίωση' };

/** "Books" (PDF Study, Book to Database): permanent tab in the main window, next to Training. */
export const BOOKS_TAB: Tab = { id: 'books', kind: 'books', title: 'Βιβλία' };

/**
 * "Play": Match (with a friend, via link or Friends) and Bots, permanent tab next to "Books".
 * The id stays 'friend' so settings, hidden tabs and the saved room (kb.friend.room) keep working.
 */
export const FRIEND_TAB: Tab = { id: 'friend', kind: 'friend', title: 'Παίξε' };

/** "Shared analysis" (live, via link): permanent tab in the main window, next to "Play". */
export const SHARE_TAB: Tab = { id: 'share', kind: 'share', title: 'Κοινή ανάλυση' };

/** "Watch Live" (ongoing games from Lichess): permanent tab in the main window, next to "Shared analysis". */
export const WATCH_TAB: Tab = { id: 'watch', kind: 'watch', title: 'Watch Live' };

/** "Opponent Prep" (a player's games from Lichess, Chess.com, and local databases): permanent tab, next to Watch Live. */
export const PREP_TAB: Tab = { id: 'prep', kind: 'prep', title: 'Prepare for opponent' };

/** "OTB Tournaments" (OTB tournament directory & local .xlsx scouting): permanent tab, left of Releases. */
export const OTB_TAB: Tab = { id: 'otb', kind: 'otb', title: 'OTB Tournaments' };

/** "Releases / Patch Notes" (LoL-style release notes): permanent tab, next to OTB Tournaments. */
export const NOTES_TAB: Tab = { id: 'notes', kind: 'notes', title: 'Patch Notes' };

/** Permanent tabs of the main window (cannot be closed). */
export const FIXED_TABS = ['library', 'tactics', 'books', 'friend', 'share', 'watch', 'prep', 'otb', 'notes'];

export interface Toast {
  id: number;
  text: string;
  kind: 'info' | 'error' | 'ok';
}

/**
 * Separate window: opened via #open=<key> with a single
 * tab provided by the server. The main window keeps the Library.
 */
export let OPEN_KEY = /^#open=([\w-]+)/.exec(location.hash)?.[1] ?? null;
/** The key of a window that the desktop program keeps ready out of sight (electron/main.cjs): it has no tab yet. */
export const WAITING_KEY = 'ready';
/** The window that was waiting gets its own key. */
export function takeOpenKey(key: string): void {
  OPEN_KEY = key;
  history.replaceState(null, '', `#open=${key}`);
}
/** Small "Save?" prompt window for a 0.3.0 game window closed via its × button. */
export const CLOSE_KEY = /^#closeprompt=([\w-]+)/.exec(location.hash)?.[1] ?? null;

interface AppState {
  tabs: Tab[];
  active: string;
  /** game tab requested to close while dirty (save confirmation prompt) */
  closeRequest: string | null;
  settings: Settings | null;
  library: DbInfo[];
  jobs: JobInfo[];
  toasts: Toast[];
  /** select a live game from Watch Live to open directly in Shared Analysis */
  watchPickForShare: boolean;
  shareLivePick: { title: string; live: LiveSource; orientation?: 'white' | 'black' } | null;
  /** true while Shared Analysis has an active room open */
  shareSessionOpen: boolean;
  /** request from Play -> Minigames ("Wise Owl") to open/start/join a quiz room in Shared Analysis */
  shareQuizRequest: { seq: number; mode: 'host' | 'new' | 'join'; id?: string; server?: string; name?: string; set?: string } | null;
  /** a prepared quiz of Wise Owl that waits for the room of the tab "Shared analysis" */
  quizSet: string | null;
  /** what the "Play" and "Books" tabs show; null: their page of cards */
  playCat: PlayCat | null;
  booksView: BooksView | null;
  /** `here`: in this window, even when the setting gives every database and game its own */
  openTab: (tab: Tab, here?: boolean) => void;
  closeTab: (id: string) => void;
  activate: (id: string) => void;
  /** brings the "Play" tab forward on this category (a match that starts always opens Match) */
  openPlay: (cat: PlayCat) => void;
  /** activates Shared Analysis and opens/starts/joins a Wise Owl quiz */
  launchShareQuiz: (req: { mode: 'host' | 'new' | 'join'; id?: string; server?: string; name?: string; set?: string }) => void;
  updateTab: (id: string, patch: Partial<Tab>) => void;
  setWatchPickForShare: (on: boolean) => void;
  setShareLivePick: (p: { title: string; live: LiveSource; orientation?: 'white' | 'black' } | null) => void;
  refreshLibrary: () => Promise<void>;
  loadSettings: () => Promise<void>;
  saveSettings: (patch: Partial<Settings>) => Promise<void>;
  /** save ui keys (merged on server; updates arrive via the "settings" SSE event) */
  saveUi: (patch: Record<string, unknown>) => Promise<void>;
  toast: (text: string, kind?: Toast['kind']) => void;
}

let toastId = 1;
const toastTimers = new Map<number, ReturnType<typeof setTimeout>>();
let tabSeq = 1;

export function newTabId(prefix: string): string {
  return `${prefix}-${Date.now().toString(36)}-${tabSeq++}`;
}

export const useApp = create<AppState>((set, get) => ({
  tabs: OPEN_KEY ? [] : [{ id: 'library', kind: 'library', title: 'Βάσεις' }, TACTICS_TAB, BOOKS_TAB, FRIEND_TAB, SHARE_TAB, WATCH_TAB, PREP_TAB, OTB_TAB, NOTES_TAB],
  active: OPEN_KEY ? '' : 'library',
  closeRequest: null,
  settings: null,
  library: [],
  jobs: [],
  toasts: [],
  watchPickForShare: false,
  shareLivePick: null,
  shareSessionOpen: false,
  shareQuizRequest: null,
  quizSet: null,
  playCat: null,
  booksView: null,
  setWatchPickForShare: (on) => set({ watchPickForShare: on }),
  setShareLivePick: (p) => set({ shareLivePick: p }),

  openTab: (tab, here) => {
    const existing = get().tabs.find((t) => {
      if (t.id === tab.id) return true;
      if (t.kind === 'db' && tab.kind === 'db') return t.dbId === tab.dbId;
      if (t.kind === 'settings' && tab.kind === 'settings') return true;
      if (t.kind === 'game' && tab.kind === 'game' && t.source && tab.source) {
        return t.source.dbId === tab.source.dbId && t.source.gameId === tab.source.gameId;
      }
      return false;
    });
    if (existing) {
      set({ active: existing.id });
      return;
    }
    // separate windows (separate settings for databases and games; both enabled by default)
    const ui = get().settings?.ui as Record<string, unknown> | undefined;
    if (!here && shouldOpenInNewWindow(tab.kind, ui, Boolean(OPEN_KEY))) {
      api.post('/api/window', { origin: location.origin, tab }).catch(() => set((s) => ({ tabs: [...s.tabs, tab], active: tab.id })));
      return;
    }
    set((s) => ({ tabs: [...s.tabs, tab], active: tab.id }));
  },

  closeTab: (id) => {
    if (FIXED_TABS.includes(id) && !OPEN_KEY) return;
    set((s) => {
      const i = s.tabs.findIndex((t) => t.id === id);
      const tabs = s.tabs.filter((t) => t.id !== id);
      const active = s.active === id ? (tabs[Math.max(0, i - 1)]?.id ?? 'library') : s.active;
      return { tabs, active, closeRequest: s.closeRequest === id ? null : s.closeRequest };
    });
    // separate window with no tabs: close it
    if (OPEN_KEY && !get().tabs.length) window.close();
  },

  activate: (id) => set({ active: id }),

  openPlay: (cat) => set({ active: 'friend', playCat: cat }),

  launchShareQuiz: (req) => set({ active: 'share', shareQuizRequest: { ...req, seq: Date.now() } }),

  updateTab: (id, patch) => set((s) => ({ tabs: s.tabs.map((t) => (t.id === id ? ({ ...t, ...patch } as Tab) : t)) })),

  refreshLibrary: async () => {
    const r = await api.get<{ databases: DbInfo[]; jobs: JobInfo[] }>('/api/library');
    set({ library: r.databases, jobs: r.jobs });
  },

  loadSettings: async () => {
    const s = await api.get<Settings>('/api/settings');
    await loadLanguage(s.language);
    // (the databases may have come before the language was known, with their names as they are on the disk)
    set((now) => ({ settings: s, library: now.library.map((d) => localizeServer({ ...d })) }));
  },

  saveSettings: async (patch) => {
    const s = await api.put<Settings>('/api/settings', patch);
    await loadLanguage(s.language);
    set({ settings: s });
  },

  saveUi: async (patch) => {
    await api.put('/api/settings/ui', patch);
  },

  toast: (text, kind = 'info') => {
    const msg = Ls(text);
    const existing = get().toasts.find((t) => t.text === msg && t.kind === kind);
    if (existing) {
      const oldTimer = toastTimers.get(existing.id);
      if (oldTimer) clearTimeout(oldTimer);
      toastTimers.delete(existing.id);
    }
    const id = toastId++;
    // a message from the server or the core (in Greek) shows in the current language
    set((s) => ({
      toasts: [...s.toasts.filter((t) => !(t.text === msg && t.kind === kind)), { id, text: msg, kind }],
    }));
    const timer = setTimeout(() => {
      toastTimers.delete(id);
      set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) }));
    }, kind === 'error' ? 8000 : 4000);
    toastTimers.set(id, timer);
  },
}));

// job progress updates from server
let refreshTimer: ReturnType<typeof setTimeout> | null = null;
onServerEvent('job', (job: JobInfo) => {
  useApp.setState((s) => {
    const jobs = s.jobs.filter((j) => j.id !== job.id);
    jobs.push(job);
    return { jobs };
  });
  if (job.status !== 'running') {
    if (refreshTimer) clearTimeout(refreshTimer);
    refreshTimer = setTimeout(() => void useApp.getState().refreshLibrary(), 200);
  }
});

// job started before SSE connected (e.g. import right after load): its event was missed
onServerOpen(() => void useApp.getState().refreshLibrary().catch(() => {}));

// database changes (from any window): refresh catalog and lists
let dbTimer: ReturnType<typeof setTimeout> | null = null;
onServerEvent('db', (d: { id: string }) => {
  window.dispatchEvent(new CustomEvent('knightbase:db-changed', { detail: d.id }));
  if (dbTimer) clearTimeout(dbTimer);
  dbTimer = setTimeout(() => void useApp.getState().refreshLibrary(), 300);
});

// catalog changes (e.g. My Games deleted or recreated from Settings)
onServerEvent('library', (databases: DbInfo[]) => {
  useApp.setState({ library: databases });
});

// settings: Save and "Apply" from the settings window propagate to all windows
let settingsSeq = 0;
onServerEvent('settings', (s: Settings) => {
  const seq = ++settingsSeq;
  void loadLanguage(s.language).then(() => {
    if (seq !== settingsSeq) return;
    // Avoid double re-render 500ms after local setUiLater when the server returns the exact same settings JSON
    const cur = useApp.getState().settings;
    if (cur && JSON.stringify(cur) === JSON.stringify(s)) return;
    useApp.setState({ settings: s });
  });
});

// downloaded engine (e.g. Stockfish on first launch): show notification in main window only
onServerEvent('engineDownload', (s: { status: string; name?: string; upToDate?: boolean; error?: string }) => {
  if (OPEN_KEY) return;
  if (s.status === 'done' && !s.upToDate) useApp.getState().toast(L(`Η μηχανή ${s.name ?? 'Stockfish'} είναι έτοιμη`, `Engine ${s.name ?? 'Stockfish'} is ready`), 'ok');
  else if (s.status === 'error') useApp.getState().toast(L(`Λήψη Stockfish: ${s.error}`, `Stockfish download: ${s.error}`), 'error');
});

/** Error -> user-facing message. */
export function reportError(e: unknown): void {
  useApp.getState().toast((e as Error).message ?? String(e), 'error');
}
