/**
 * Application shell: window tabs (databases, database, board, settings). With separate
 * windows (default), the main window holds the Library and each other window holds one tab.
 */
import { memo, useEffect, useMemo, useRef, useState } from 'react';
import { BookOpen, Database, LayoutGrid, Settings as SettingsIcon, X, Swords, FilePlus2, GraduationCap, TrendingUp, Users, Radio, Eye, Target, Trophy, Sparkles, Snowflake } from 'lucide-react';
import { productName } from '../../package.json';
import { START_FEN } from '../core/chess.ts';
import { shortcutKey } from './commands.ts';
import { L, language } from './i18n.ts';
import { FIXED_TABS, newTabId, NOTES_TAB, OPEN_KEY, reportError, type Tab, takeOpenKey, useApp, WAITING_KEY } from './store.ts';
import { api, onServerEvent } from './api.ts';
import { isDarkUiTheme, isPatternTheme, snowOf, themeOf } from '../core/uiThemes.ts';
import { applyNotationVars, hiddenTabsOf, notationPrefsOf } from './uiPrefs.ts';
import { SnowOverlay } from './components/SnowOverlay.tsx';
import { dropController } from './gameModel.ts';
import { ErrorBoundary } from './components/ErrorBoundary.tsx';
import { Toasts, WinDialog } from './components/ui.tsx';
import { Guide, restartGuide } from './components/Guide.tsx';
import { FeedbackButton } from './components/FeedbackButton.tsx';
import { HelpButton } from './components/HelpMenu.tsx';
import { useReleaseNotesAutoOpen, useUnseenReleaseNotes } from './components/releaseNotesSeen.ts';
import { ScoresheetHost } from './components/Scoresheet.tsx';
import { ScreenSnipHost, ScreenSnipTopButton } from './components/ScreenSnip.tsx';
import { SoundButton } from './components/SoundControl.tsx';
import { setSoundConfig, soundConfig } from './sounds.ts';
import { LibraryWindow } from './windows/LibraryWindow.tsx';
import { DatabaseWindow } from './windows/DatabaseWindow.tsx';
import { BoardWindow } from './windows/BoardWindow.tsx';
import { loadEco } from './eco.ts';
import { useReadyTabs, whenIdle } from './idle.ts';
import { later } from './later.tsx';
import { markEventsSeen, unseenEvents, useBigEvents, useBigEventsPoll } from './watch/events.ts';
import { ChatDock, SocialNotices } from './social/ChatDock.tsx';
import { AnalysisQueueWindow } from './assistant/AnalysisQueueWindow.tsx';
import { MemoryWindow } from './assistant/MemoryWindow.tsx';
import { PersonalWindow } from './assistant/PersonalWindow.tsx';
import { PersonalBookWindow } from './assistant/PersonalBookWindow.tsx';
import { TimeProfile } from './assistant/TimeProfile.tsx';
import { ComparisonWindow } from './assistant/ComparisonWindow.tsx';
import { AssistantDock } from './assistant/AssistantDock.tsx';
import { McpHost } from './assistant/Mcp.tsx';
import { InviteGameDialog } from './social/InviteGame.tsx';
import { InviteAnalysisDialog } from './social/InviteAnalysis.tsx';
import { TeamDialogs } from './social/TeamDialog.tsx';
import { SendFileDialog } from './social/SendFile.tsx';
import { accountOf, connectSocial } from './social/social.ts';
import { SOCIAL } from '../core/features.ts';
import { SafetyDialogs } from './social/Safety.tsx';

declare global {
  interface Window {
    /** only in a window that waits for its content: electron/main.cjs gives it the key of the tab */
    ruruOpen?: (key: string) => Promise<boolean>;
  }
}

// Only the databases and the board are in the first file: a window that opens a game does not read the rest.
// (In the main window the other tabs are read and drawn right after the start, see useReadyTabs.)
const SettingsWindow = later(() => import('./windows/SettingsWindow.tsx').then((m) => m.SettingsWindow));
const TrainerWindow = later(() => import('./windows/TrainerWindow.tsx').then((m) => m.TrainerWindow));
const ImproveWindow = later(() => import('./windows/ImproveWindow.tsx').then((m) => m.ImproveWindow));
const BooksWindow = later(() => import('./windows/BooksWindow.tsx').then((m) => m.BooksWindow));
const PlayWindow = later(() => import('./windows/PlayWindow.tsx').then((m) => m.PlayWindow));
const ShareWindow = later(() => import('./windows/ShareWindow.tsx').then((m) => m.ShareWindow));
const WatchWindow = later(() => import('./watch/WatchWindow.tsx').then((m) => m.WatchWindow));
const PrepWindow = later(() => import('./prep/PrepWindow.tsx').then((m) => m.PrepWindow));
const OtbWindow = later(() => import('./otb/OtbWindow.tsx').then((m) => m.default));
const ReleaseNotesWindow = later(() => import('./components/ReleaseNotes.tsx').then((m) => m.ReleaseNotesWindow));

/** Title of persistent tabs (and the window) in the app language. */
function fixedTitle(t: Tab): string {
  switch (t.kind) {
    case 'library':
      return L('Βάσεις', 'Databases');
    case 'analysisQueue':
      return L('Ουρά ανάλυσης', 'Analysis queue');
    case 'memory':
      return L('Προπόνηση μνήμης', 'Memory training');
    case 'personalTraining':
      return L('Προσωπικό προφίλ', 'Personal profile');
    case 'personalBook':
      return L('Προσωπικό βιβλίο ανοιγμάτων', 'Personal opening book');
    case 'timeProfile':
      return L('Προφίλ πίεσης χρόνου', 'Time pressure profile');
    case 'comparison':
      return L('Σύγκριση κινήσεων', 'Move comparison');
    case 'settings':
      return L('Ρυθμίσεις', 'Settings');
    case 'tactics':
      return L('Βελτίωση', 'Improve');
    case 'books':
      return L('Βιβλία', 'Books');
    case 'friend':
      return L('Παίξε', 'Play');
    case 'share':
      return L('Κοινή ανάλυση', 'Shared analysis');
    case 'watch':
      return L('Ζωντανά', 'Watch Live');
    case 'prep':
      return L('Προετοιμασία', 'Prepare for opponent');
    case 'otb':
      return L('Τουρνουά OTB', 'OTB Tournaments');
    case 'notes':
      return L('Εκδόσεις', 'Patch Notes');
    default:
      return t.title;
  }
}

function TabIcon({ tab }: { tab: Tab }) {
  if (tab.kind === 'library') return <LayoutGrid size={15} />;
  if (tab.kind === 'db') return <Database size={15} />;
  if (tab.kind === 'settings') return <SettingsIcon size={15} />;
  if (tab.kind === 'trainer') return <GraduationCap size={15} />;
  if (tab.kind === 'tactics') return <TrendingUp size={15} />;
  if (tab.kind === 'books' || tab.kind === 'personalBook') return <BookOpen size={15} />;
  if (tab.kind === 'friend') return <Users size={15} />;
  if (tab.kind === 'share') return <Radio size={15} />;
  if (tab.kind === 'watch') return <Eye size={15} />;
  if (tab.kind === 'prep') return <Target size={15} />;
  if (tab.kind === 'otb') return <Trophy size={15} />;
  if (tab.kind === 'notes') return <Sparkles size={15} />;
  return <Swords size={15} />;
}

/**
 * New server version (e.g. after an update and restart) while the window still runs old code: index.html
 * points to a different bundle than the loaded one. Checked on window focus and every minute.
 */
function useNewVersion(): boolean {
  const [stale, setStale] = useState(false);
  useEffect(() => {
    const mine = [...document.scripts].map((s) => s.src).find((src) => /\/assets\/index-[\w-]+\.js$/.test(src));
    // in Vite (dev) there is no bundle
    if (!mine) return;
    const check = () => {
      fetch('/', { cache: 'no-store' })
        .then((r) => r.text())
        .then((html) => {
          const m = /\/assets\/index-[\w-]+\.js/.exec(html);
          if (m && !mine.endsWith(m[0])) setStale(true);
        })
        .catch(() => {});
    };
    const onVisible = () => document.visibilityState === 'visible' && check();
    window.addEventListener('focus', check);
    document.addEventListener('visibilitychange', onVisible);
    const timer = setInterval(check, 60_000);
    return () => {
      window.removeEventListener('focus', check);
      document.removeEventListener('visibilitychange', onVisible);
      clearInterval(timer);
    };
  }, []);
  return stale;
}

const TabPane = memo(function TabPane({ tab, isActive, visited, locale }: {
  tab: Tab; isActive: boolean; visited: boolean; locale: string;
}) {
  // A board owns its current variation, unsaved edits and open dialogs. A language
  // change updates the labels without reloading the source PGN or replacing the controller.
  const retainState = ['game', 'comparison', 'personalTraining', 'personalBook', 'timeProfile', 'memory', 'analysisQueue', 'settings'].includes(tab.kind);
  return (
    <section className={`window${isActive ? ' active' : ''}`}>
      <ErrorBoundary key={retainState ? tab.id : locale}>
        {tab.kind === 'library' && <LibraryWindow />}
        {tab.kind === 'db' && <DatabaseWindow tab={tab} />}
        {tab.kind === 'analysisQueue' && <AnalysisQueueWindow tab={tab} active={isActive} />}
        {tab.kind === 'memory' && <MemoryWindow tab={tab} active={isActive} />}
        {tab.kind === 'personalTraining' && <PersonalWindow tab={tab} active={isActive} />}
        {tab.kind === 'personalBook' && <PersonalBookWindow tab={tab} active={isActive} />}
        {tab.kind === 'timeProfile' && <TimeProfile tab={tab} />}
        {tab.kind === 'comparison' && <ComparisonWindow tab={tab} active={isActive} />}
        {tab.kind === 'game' && <BoardWindow tab={tab} active={isActive} />}
        {tab.kind === 'settings' && <SettingsWindow />}
        {tab.kind === 'trainer' && <TrainerWindow tab={tab} active={isActive} />}
        {tab.kind === 'tactics' && visited && <ImproveWindow tab={tab} active={isActive} />}
        {tab.kind === 'books' && visited && <BooksWindow active={isActive} />}
        {tab.kind === 'friend' && visited && <PlayWindow active={isActive} />}
        {tab.kind === 'share' && visited && <ShareWindow active={isActive} />}
        {tab.kind === 'watch' && visited && <WatchWindow active={isActive} />}
        {tab.kind === 'prep' && visited && <PrepWindow active={isActive} />}
        {tab.kind === 'otb' && visited && <OtbWindow active={isActive} />}
        {tab.kind === 'notes' && visited && <ReleaseNotesWindow active={isActive} />}
      </ErrorBoundary>
    </section>
  );
});

function McpHelpDialog() {
  const [article, setArticle] = useState<{ title: string; text: string } | null>(null);
  useEffect(() => onServerEvent('mcp-help', (data: { title: string; text: string }) => {
    if (!OPEN_KEY) setArticle(data);
  }), []);
  if (!article) return null;
  return (
    <WinDialog width={600} title={article.title} onClose={() => setArticle(null)}
      footer={<button className="win-btn" onClick={() => setArticle(null)}>{L('Κλείσιμο', 'Close')}</button>}>
      <div style={{ whiteSpace: 'pre-wrap', maxHeight: '65vh', overflowY: 'auto', lineHeight: 1.55 }}>
        {article.text}
      </div>
    </WinDialog>
  );
}

export function App() {
  const newVersion = useNewVersion();
  // Targeted selectors instead of bare `useApp()`: toasts, jobs, library, or unrelated ui fields (e.g. improvePage) do not re-render the entire App
  const tabs = useApp((s) => s.tabs);
  const active = useApp((s) => s.active);
  const hasSettings = useApp((s) => Boolean(s.settings));
  const appLang = useApp((s) => s.settings?.language);
  const theme = useApp((s) => themeOf(s.settings?.ui as Record<string, unknown> | undefined));
  const showSnow = useApp((s) => snowOf(s.settings?.ui as Record<string, unknown> | undefined));
  const hiddenTabsKey = useApp((s) => JSON.stringify([...hiddenTabsOf(s.settings?.ui as Record<string, unknown> | undefined)]));
  const notationKey = useApp((s) => JSON.stringify(notationPrefsOf(s.settings?.ui as Record<string, unknown> | undefined)));
  const soundKey = useApp((s) => JSON.stringify(soundConfig(s.settings?.ui as Record<string, unknown> | undefined)));
  const socialKey = useApp((s) => {
    if (!s.settings || OPEN_KEY) return '';
    const a = accountOf(s.settings.ui as Record<string, unknown> | undefined);
    return a ? `${a.server}|${a.userId}|${a.key}` : '';
  });
  const activate = useApp((s) => s.activate);
  const openTab = useApp((s) => s.openTab);
  const loadSettings = useApp((s) => s.loadSettings);
  const refreshLibrary = useApp((s) => s.refreshLibrary);
  const unseenNotes = useUnseenReleaseNotes();
  useReleaseNotesAutoOpen(() => activate('notes'));

  useEffect(() => {
    loadSettings().catch(reportError);
    refreshLibrary().catch(reportError);
    // separate window: its tab comes from the server
    const tabOf = (key: string) => api.get<{ tab: Tab }>(`/api/window/${key}`).then((r) => r.tab, (): Tab => ({ id: 'library', kind: 'library', title: 'Βάσεις' }));
    const show = (tab: Tab) => useApp.setState({ tabs: [tab], active: tab.id });
    if (OPEN_KEY === WAITING_KEY) {
      // kept ready by the desktop program: it reads what it will need, and answers once its content is there
      whenIdle(() => {
        void SettingsWindow.preload().catch(() => {});
        void loadEco().catch(() => {});
      });
      window.ruruOpen = async (key) => {
        delete window.ruruOpen;
        takeOpenKey(key);
        const tab = tabOf(key);
        // (settings and databases may have changed while it waited)
        await Promise.all([loadSettings().catch(reportError), refreshLibrary().catch(reportError)]);
        show(await tab);
        await new Promise((r) => setTimeout(r));
        return true;
      };
    } else if (OPEN_KEY) void tabOf(OPEN_KEY).then(show);
    const t = setInterval(() => {
      if (useApp.getState().jobs.some((j) => j.status === 'running')) void refreshLibrary();
    }, 5000);
    return () => clearInterval(t);
  }, [loadSettings, refreshLibrary]);

  // "My Games" from Lichess / Chess.com: when new games arrive, the Library (and open database, via its game count)
  // refreshes in every window; toast notification only in the main window
  useEffect(() => {
    return onServerEvent('mygames', (e: { added: number }) => {
      void useApp.getState().refreshLibrary();
      if (OPEN_KEY) return;
      useApp
        .getState()
        .toast(
          e.added === 1 ? L('Προστέθηκε 1 νέα παρτίδα στη βάση «Οι παρτίδες μου».', '1 new game added to “My games”.') : L(`Προστέθηκαν ${e.added} νέες παρτίδες στη βάση «Οι παρτίδες μου».`, `${e.added} new games added to “My games”.`),
          'ok',
        );
    });
  }, []);

  // Watch Live: red dot on the tab when a major event is live that the user has not seen yet
  useBigEventsPoll(!OPEN_KEY);
  const bigEvents = useBigEvents((s) => unseenEvents(s).map((e) => e.name).join(' · '));
  const activeKind = tabs.find((t) => t.id === active)?.kind;
  useEffect(() => {
    if (activeKind === 'watch') markEventsSeen();
  }, [activeKind, bigEvents]);

  // sound: toggle, set, and volume from settings (including changes made in another window);
  // waits for the settings so the idle audio warm-up only runs when sound is on
  useEffect(() => {
    if (!hasSettings) return;
    const ui = useApp.getState().settings?.ui as Record<string, unknown> | undefined;
    setSoundConfig(soundConfig(ui));
  }, [soundKey, hasSettings]);

  // Friends: single connection, in the main window
  useEffect(() => {
    if (!hasSettings) return;
    const ui = useApp.getState().settings?.ui as Record<string, unknown> | undefined;
    connectSocial(!OPEN_KEY ? accountOf(ui) : null);
  }, [hasSettings, socialKey]);

  // appearance theme (light, dark & pattern themes) + soft snow + notation preferences
  const hasPatternBg = isPatternTheme(theme);
  const toggleSnow = () => void useApp.getState().saveUi({ snow: !showSnow }).catch(reportError);
  useEffect(() => {
    const root = document.documentElement;
    const dark = isDarkUiTheme(theme);
    root.setAttribute('data-theme', theme);
    root.setAttribute('data-scheme', dark ? 'dark' : 'light');
    if (hasPatternBg) root.setAttribute('data-patterned', '1');
    else root.removeAttribute('data-patterned');
    applyNotationVars(root, useApp.getState().settings?.ui as Record<string, unknown> | undefined, dark);
  }, [theme, hasPatternBg, notationKey]);

  // hide tabs: if the current tab was just hidden in Settings, return to Databases
  // (not on initial settings load, so Patch Notes still open once after an update even if their tab is hidden)
  const hiddenTabs = new Set<string>(JSON.parse(hiddenTabsKey) as string[]);
  const prevHiddenRef = useRef<Set<string> | null>(null);
  useEffect(() => {
    if (OPEN_KEY || !hasSettings) return;
    const hidden = new Set<string>(JSON.parse(hiddenTabsKey) as string[]);
    const prev = prevHiddenRef.current;
    prevHiddenRef.current = hidden;
    if (prev && hidden.has(useApp.getState().active) && !prev.has(useApp.getState().active)) activate('library');
  }, [hasSettings, hiddenTabsKey, activate]);

  const close = (id: string) => {
    const tab = useApp.getState().tabs.find((t) => t.id === id);
    if (!tab || (FIXED_TABS.includes(tab.id) && !OPEN_KEY)) return;
    // unsaved game changes: "Save / Don't Save / Cancel" (in the board window)
    if (tab.kind === 'game' && tab.title.startsWith('• ')) {
      useApp.setState({ closeRequest: id, active: id });
      return;
    }
    dropController(id);
    useApp.getState().closeTab(id);
  };

  // global shortcuts (stable single listener)
  useEffect(() => {
    const fn = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey)) return;
      const key = shortcutKey(e);
      if (key === 'n') {
        e.preventDefault();
        useApp.getState().openTab({ id: newTabId('game'), kind: 'game', title: L('Νέα παρτίδα', 'New game'), fen: START_FEN });
      } else if (key === 'w') {
        e.preventDefault();
        const id = useApp.getState().active;
        const tab = useApp.getState().tabs.find((t) => t.id === id);
        if (!tab || (FIXED_TABS.includes(tab.id) && !OPEN_KEY)) return;
        if (tab.kind === 'game' && tab.title.startsWith('• ')) {
          useApp.setState({ closeRequest: id, active: id });
          return;
        }
        dropController(id);
        useApp.getState().closeTab(id);
      }
    };
    window.addEventListener('keydown', fn);
    return () => window.removeEventListener('keydown', fn);
  }, []);

  // Window close button (×) with unsaved changes: the page requests confirmation and the server (browser.ts)
  // immediately dismisses the browser prompt, so the window stays open and only our centered
  // "Save?" dialog is shown. (Without the server: the browser prompt appears first.)
  useEffect(() => {
    const fn = (e: BeforeUnloadEvent) => {
      const dirty = useApp.getState().tabs.find((t) => t.kind === 'game' && t.title.startsWith('• '));
      if (!dirty) return;
      e.preventDefault();
      e.returnValue = '';
      setTimeout(() => {
        useApp.setState({ closeRequest: dirty.id, active: dirty.id });
        void api.post('/api/window/asked', { key: OPEN_KEY ?? 'main' }).catch(() => {});
      }, 150);
    };
    window.addEventListener('beforeunload', fn);
    return () => window.removeEventListener('beforeunload', fn);
  }, []);

  // window title (distinguishes it in the taskbar)
  const current = tabs.find((t) => t.id === active);
  const name = !current || (current.kind === 'library' && !OPEN_KEY) ? '' : fixedTitle(current);
  useEffect(() => {
    document.title = name ? `${name} — ${productName}` : productName;
  }, [name]);

  // separate window whose last tab closed (if the browser does not close it)
  const hadTabs = useRef(false);
  if (tabs.length) hadTabs.current = true;
  // in a narrow window the bar scrolls: the open tab stays in sight
  const strip = useRef<HTMLDivElement>(null);
  useEffect(() => {
    strip.current?.querySelector('.tab.active')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [active, name, tabs.length, hasSettings]);
  // a tab is drawn when it is first opened, or before that, once the window has started and has nothing else to do
  const visited = useRef(new Set<string>());
  visited.current.add(active);
  const ready = useReadyTabs(!OPEN_KEY && hasSettings, useMemo(() => FIXED_TABS.filter((id) => !(JSON.parse(hiddenTabsKey) as string[]).includes(id)), [hiddenTabsKey]));
  if (OPEN_KEY && !tabs.length && hadTabs.current) {
    return (
      <div className="loading-screen">
        {L('Μπορείς να κλείσεις αυτό το παράθυρο.', 'You can close this window.')}
      </div>
    );
  }
  if (!hasSettings || !tabs.length) return <div className="loading-screen is-late">Ruru…</div>;

  return (
    <div className="app">
      <header className="tabbar">
        <div
          className="brand"
          title={OPEN_KEY ? L('Βάσεις (κύριο παράθυρο)', 'Databases (main window)') : productName}
          onClick={() => (OPEN_KEY ? openTab({ id: 'library', kind: 'library', title: 'Βάσεις' }) : activate('library'))}
        >
          <img src="/icon.png?v=3.0.0" alt="" />
        </div>
        <div className="tabs" ref={strip} onWheel={(e) => (e.currentTarget.scrollLeft += e.deltaY)}>
          {(OPEN_KEY ? tabs : tabs.filter((t) => t.id === 'library' || !hiddenTabs.has(t.id) || t.id === active)).map((t) => (
            <div
              key={t.id}
              className={`tab${t.id === active ? ' active' : ''}`}
              data-guide={FIXED_TABS.includes(t.id) ? `tab-${t.kind}` : undefined}
              // on the press, not on the release: the tab is there a tenth of a second earlier
              onPointerDown={(e) => {
                if (e.button === 0 && e.pointerType === 'mouse' && !(e.target as Element).closest('.tab-close')) activate(t.id);
              }}
              onClick={() => activate(t.id)}
              onMouseDown={(e) => {
                if (e.button === 1) {
                  e.preventDefault();
                  close(t.id);
                }
              }}
              title={fixedTitle(t)}
            >
              <TabIcon tab={t} />
              <span className="tab-title">{fixedTitle(t)}</span>
              {t.kind === 'watch' && bigEvents && <span className="tab-dot" title={L(`Live τώρα: ${bigEvents}`, `Live now: ${bigEvents}`)} aria-label={L(`Live τώρα: ${bigEvents}`, `Live now: ${bigEvents}`)} />}
              {t.kind === 'notes' && unseenNotes && <span className="tab-dot" title={L('Νέα έκδοση — δες τι άλλαξε', 'New version — see what changed')} aria-label={L('Νέα έκδοση', 'New version')} />}
              {t.kind !== 'library' && (!(FIXED_TABS.includes(t.id) && !OPEN_KEY) || hiddenTabs.has(t.id)) && (
                <button
                  className="tab-close"
                  onClick={(e) => {
                    e.stopPropagation();
                    if (FIXED_TABS.includes(t.id) && !OPEN_KEY) activate('library');
                    else close(t.id);
                  }}
                  aria-label={L('Κλείσιμο', 'Close')}
                >
                  <X size={13} />
                </button>
              )}
            </div>
          ))}
        </div>
        <div className="tabbar-actions">
          {(theme === 'christmas' || showSnow) && (
            <button
              className={`icon-btn${showSnow ? ' on' : ''}`}
              aria-pressed={showSnow}
              title={showSnow ? L('Παύση χιονιού', 'Pause snow') : L('Χιόνι στο φόντο', 'Falling snow')}
              onClick={toggleSnow}
            >
              <Snowflake size={16} />
            </button>
          )}
          <button className="icon-btn" title={L('Νέα παρτίδα (Ctrl+N)', 'New game (Ctrl+N)')} onClick={() => openTab({ id: newTabId('game'), kind: 'game', title: L('Νέα παρτίδα', 'New game'), fen: START_FEN })}>
            <FilePlus2 size={17} />
          </button>
          <ScreenSnipTopButton />
          <SoundButton />
          <FeedbackButton />
          <HelpButton
            canRestartGuide={!OPEN_KEY}
            onRestartGuide={() => {
              restartGuide();
              activate('library');
            }}
            onOpenReleaseNotes={() => openTab(NOTES_TAB)}
            onOpenSettings={() => openTab({ id: 'settings', kind: 'settings', title: 'Settings' })}
          />
          <button className="icon-btn" title={L('Ρυθμίσεις', 'Settings')} onClick={() => openTab({ id: 'settings', kind: 'settings', title: 'Settings' })}>
            <SettingsIcon size={17} />
          </button>
        </div>
      </header>
      {newVersion && (
        <div className="new-version" role="status">
          {L('Το Ruru ενημερώθηκε σε νέα έκδοση. Ανανέωσε το παράθυρο για να τη δεις.', 'Ruru has been updated. Reload the window to see the new version.')}
          <button className="primary" onClick={() => location.reload()}>
            {L('Ανανέωση', 'Reload')}
          </button>
        </div>
      )}
      <main className="windows">
        {hasPatternBg && <div className={`pattern-bg p-${theme}`} aria-hidden="true" />}
        {showSnow && <SnowOverlay />}
        {tabs.map((t) => (
          <TabPane key={t.id} locale={appLang ?? language()} tab={t} isActive={t.id === active} visited={visited.current.has(t.id) || ready.has(t.id)} />
        ))}
      </main>
      <ErrorBoundary quiet>{SOCIAL && !OPEN_KEY && <ChatDock />}</ErrorBoundary>
      <ErrorBoundary quiet>
        <AssistantDock />
        <McpHost />
      </ErrorBoundary>
      <ErrorBoundary quiet>
        {SOCIAL && !OPEN_KEY && <SocialNotices />}
        {SOCIAL && !OPEN_KEY && <InviteGameDialog />}
        {SOCIAL && !OPEN_KEY && <InviteAnalysisDialog />}
        {SOCIAL && !OPEN_KEY && <TeamDialogs />}
        {SOCIAL && <SendFileDialog />}
        {SOCIAL && !OPEN_KEY && <SafetyDialogs />}
        <ScreenSnipHost />
        <ScoresheetHost />
      </ErrorBoundary>
      <Toasts />
      <McpHelpDialog />
      <Guide />
    </div>
  );
}
