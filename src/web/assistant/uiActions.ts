/**
 * Client-side executor for verified `AssistantUiAction` payloads emitted by Ruru Assistant tools.
 * Handles both top-level app navigation (`useApp`) and live board mutations (`BoardWindow` bridge),
 * automatically opening a fresh board tab and queueing actions if no board tab is currently active.
 *
 * Boards and databases open here, next to the chat, also when the setting gives each its own window: the chat sees and
 * moves only what is in its window. The rest of the app is in the main window, and a chat elsewhere sends for it.
 */
import { START_FEN } from '../../core/chess.ts';
import type { AssistantAppTab, AssistantUiAction } from '../../core/assistant/types.ts';
import { Game } from '../../core/game.ts';
import type { OtbFilters } from '../../core/otb.ts';
import { parseGames, writeGame } from '../../core/pgn.ts';
import { api, type SearchCriteria } from '../api.ts';
import { L, loadLanguage } from '../i18n.ts';
import { syncMyGames } from '../mygamesSync.ts';
import type { AppLang } from '../../core/lang.ts';
import { requestPrep } from '../prep/request.ts';
import { setUiLater } from '../tactics/store.ts';
import { newTabId, OPEN_KEY, reportError, useApp, type Tab } from '../store.ts';
import { hosting, useAssistantStore } from './store.ts';

const ELSEWHERE: ReadonlyArray<AssistantUiAction['kind']> = [
  'start_prep',
  'start_training',
  'open_drill',
  'start_bot_game',
  'start_shared_analysis',
  'start_wise_owl_quiz',
  'start_friend_match',
  'start_night_flight',
  'open_watch_round',
  'apply_otb_filters',
];
/** Play, Improve, Watch Live, the tournaments and the shared analyses: only the main window has them. */
const inMainWindow = (a: AssistantUiAction) =>
  ELSEWHERE.includes(a.kind) || (a.kind === 'open_app_tab' && a.tab !== 'new_board' && a.tab !== 'settings');

/** The PGN of a new board with a title: a game without players is named after its event, in the tab and where it is saved. */
function named(title: string, { pgn, fen }: { pgn?: string; fen?: string }): string {
  const game = (pgn && parseGames(pgn)[0]?.game) || new Game(fen ?? START_FEN);
  if (!game.headers.Event || game.headers.Event === '?') game.headers.Event = title;
  return writeGame(game);
}

function openSectionTab(tab: AssistantAppTab, opts?: { fen?: string; pgn?: string; engine?: boolean; title?: string }): void {
  const app = useApp.getState();
  if (tab === 'new_board') {
    app.openTab({
      id: newTabId('game'),
      kind: 'game',
      title: opts?.title || L('Σκακιέρα', 'Board'),
      ...(opts?.title ? { pgn: named(opts.title, opts) } : opts?.pgn ? { pgn: opts.pgn } : opts?.fen ? { fen: opts.fen } : {}),
      ...(opts?.engine ? { engine: true } : {}),
    }, true);
    return;
  }
  if (tab === 'settings') {
    app.openTab({ id: 'settings', kind: 'settings', title: L('Ρυθμίσεις', 'Settings') });
    return;
  }
  if (tab === 'bots' || tab === 'friend' || tab === 'tournaments' || tab === 'minigames') {
    app.openPlay(tab === 'friend' ? 'match' : tab);
    return;
  }
  const existing = app.tabs.find((t) => t.id === tab || t.kind === tab);
  if (existing) {
    app.activate(existing.id);
    return;
  }
  const fallback: Tab = { id: tab, kind: tab, title: tab } as Tab;
  app.openTab(fallback);
}

/**
 * Execute an ordered list of verified UI actions returned by Ruru Assistant.
 * Non-board actions run immediately; board actions run on the active board bridge or open a new board tab and queue cleanly.
 * The chat acts on the game against a bot that is on the screen; another program (`fromMcp`) knows only the boards for analysis.
 */
export function executeAssistantUiActions(actions: readonly AssistantUiAction[], fromMcp = false): void {
  if (OPEN_KEY && actions.some(inMainWindow)) {
    api.post<{ done: boolean }>('/api/assistant/main-window', { actions: actions.filter(inMainWindow) }).then(({ done }) => {
      const { toast } = useApp.getState();
      if (done) toast(L('Άνοιξε στο κύριο παράθυρο του Ruru.', 'It opened in the main window of Ruru.'), 'ok');
      else toast(L('Άνοιξε το κύριο παράθυρο του Ruru και δοκίμασε ξανά.', 'Open the main window of Ruru and try again.'));
    }, reportError);
    actions = actions.filter((a) => !inMainWindow(a));
  }
  let openedNewBoard = false;
  const front = useApp.getState().active;
  /** That game, as long as none of these actions has brought another tab to the front. */
  const liveGame = () => (fromMcp || openedNewBoard || useApp.getState().active !== front ? null : useAssistantStore.getState().liveGame);

  for (let action of actions) {
    const store = useAssistantStore.getState();
    const app = useApp.getState();
    if (action.kind === 'stop_voice') {
      store.stopVoiceFn?.();
      continue;
    }

    if (action.kind === 'open_app_tab') {
      if (action.tab === 'books' && action.booksView) {
        useApp.setState({ booksView: action.booksView });
      }
      openSectionTab(action.tab, { fen: action.fen, pgn: action.pgn, engine: action.engine, title: action.title });
      if (action.tab === 'new_board') openedNewBoard = true;
      continue;
    }

    if (action.kind === 'open_db_tab') {
      const { dbId, title, fen } = action;
      const filter = action.filter as SearchCriteria | undefined;
      const existing = app.tabs.find((t) => t.kind === 'db' && t.dbId === dbId);
      if (!existing) {
        app.openTab({ id: newTabId('db'), kind: 'db', dbId, title, ...(fen ? { fen } : {}), ...(filter ? { filter } : {}) }, true);
        continue;
      }
      if (fen || filter) app.updateTab(existing.id, { fen, filter });
      app.activate(existing.id);
      continue;
    }

    if (action.kind === 'open_db_game') {
      const { dbId, gameId, title, ply } = action;
      const existing = app.tabs.find((t) => t.kind === 'game' && t.source?.dbId === dbId && t.source.gameId === gameId);
      if (!existing) {
        app.openTab({ id: newTabId('game'), kind: 'game', title, source: { dbId, gameId }, ...(ply !== undefined ? { ply } : {}) }, true);
        openedNewBoard = true;
        continue;
      }
      // the game is open already: it comes forward and goes to the move
      app.activate(existing.id);
      openedNewBoard = store.board?.tabId !== existing.id;
      if (ply === undefined) continue;
      action = { kind: 'navigate', target: 'ply', ply };
    }

    if (action.kind === 'start_prep') {
      requestPrep({ name: action.name });
      openSectionTab('prep');
      continue;
    }

    if (action.kind === 'sync_my_games') {
      void syncMyGames();
      continue;
    }

    if (action.kind === 'start_training') {
      const uiPatch: Record<string, unknown> = {
        improvePage: action.page,
      };
      if (action.page === 'endgame' && action.endgameView) {
        uiPatch.endgameView = action.endgameView;
      }
      setUiLater(uiPatch);
      store.setPendingTraining({
        page: action.page,
        ...(action.mode ? { mode: action.mode } : {}),
        ...(action.theme ? { theme: action.theme } : {}),
        ...(action.difficulty ? { difficulty: action.difficulty } : {}),
        ...(action.blind ? { blind: true } : {}),
      });
      openSectionTab('tactics');
      continue;
    }

    if (action.kind === 'update_settings') {
      if (action.patch && Object.keys(action.patch).length) {
        const lang = action.patch.language;
        if (typeof lang === 'string') void loadLanguage(lang as AppLang);
        void app.saveSettings(action.patch as Parameters<typeof app.saveSettings>[0]).catch(() => {});
      }
      if (action.uiPatch && Object.keys(action.uiPatch).length) {
        void app.saveUi(action.uiPatch).catch(() => {});
      }
      continue;
    }

    if (action.kind === 'open_book_study') {
      if (action.pdf || !action.dbId || action.gameId === undefined) {
        const pdfFile = action.pdfUrl && action.pdfName ? { url: action.pdfUrl, name: action.pdfName } : undefined;
        const activeBoard = store.board;
        if (!openedNewBoard && activeBoard?.onExecuteAction && activeBoard.tabId === app.active) {
          activeBoard.onExecuteAction({
            kind: 'board_view',
            pdfPanel: true,
            ...(pdfFile ? { pdfFile } : {}),
            ...(action.pdfPage !== undefined ? { pdfPage: action.pdfPage } : {}),
            ...(action.pdfSearch ? { pdfSearch: action.pdfSearch } : {}),
          });
          continue;
        }
        app.openTab({
          id: newTabId('game'),
          kind: 'game',
          title: action.title && action.title !== 'Study a book' ? action.title : L('Μελέτη με βιβλίο', 'Study a book'),
          fen: START_FEN,
          pdf: true,
          ...(pdfFile ? { pdfFile } : {}),
          ...(action.pdfPage !== undefined ? { pdfPage: action.pdfPage } : {}),
          ...(action.pdfSearch ? { pdfSearch: action.pdfSearch } : {}),
        }, true);
        openedNewBoard = true;
        continue;
      }
      app.openTab({
        id: newTabId('game'),
        kind: 'game',
        title: action.title,
        source: { dbId: action.dbId, gameId: action.gameId },
        bookView: true,
      }, true);
      openedNewBoard = true;
      continue;
    }

    if (action.kind === 'open_drill') {
      store.setPendingDrill(action.drill);
      setUiLater({ improvePage: 'endgame', endgameView: 'play' });
      store.setPendingTraining({ page: 'endgame' });
      openSectionTab('tactics');
      continue;
    }

    if (action.kind === 'start_bot_game') {
      store.setPendingBotGame({
        botId: action.botId,
        ...(action.elo !== undefined ? { elo: action.elo } : {}),
        ...(action.color ? { color: action.color } : {}),
        ...(action.tc ? { tc: action.tc } : {}),
        ...(action.fen ? { fen: action.fen } : {}),
        ...(action.blindfold ? { blindfold: action.blindfold } : {}),
      });
      app.openPlay('bots');
      continue;
    }

    if (action.kind === 'start_shared_analysis') {
      const tab = newTabId('game');
      if (action.inviteFriends?.length) store.setPendingShareInvite({ tab, names: action.inviteFriends });
      if (action.quizPuzzles) {
        store.setPendingWiseOwl({
          tab,
          count: action.quizPuzzles,
          level: action.quizLevel ?? 'medium',
          seconds: action.quizSeconds ?? 30,
          ...(action.inviteFriends?.length ? { inviteFriends: action.inviteFriends } : {}),
          ...(action.title ? { title: action.title } : {}),
        });
      }
      app.openTab({
        id: tab,
        kind: 'game',
        title: action.title || L('Κοινή ανάλυση', 'Shared analysis'),
        share: 'new',
        ...(action.title ? { pgn: named(action.title, action) } : action.pgn ? { pgn: action.pgn } : action.fen ? { fen: action.fen } : {}),
        ...(action.ply ? { ply: action.ply } : {}),
      }, true);
      openedNewBoard = true;
      continue;
    }

    if (action.kind === 'start_wise_owl_quiz') {
      // in the shared analysis that is open (the one in front, if they are many), or else in a new one
      const front = store.board?.tabId;
      const tab = front && hosting.has(front) ? front : [...hosting].at(-1);
      if (action.inviteFriends?.length) store.setPendingShareInvite({ tab, names: action.inviteFriends });
      store.setPendingWiseOwl({
        tab,
        count: action.count,
        level: action.level,
        seconds: action.seconds,
        ...(action.inviteFriends?.length ? { inviteFriends: action.inviteFriends } : {}),
        ...(action.title ? { title: action.title } : {}),
        ...(action.customQuestion ? { customQuestion: action.customQuestion } : {}),
      });
      if (!tab) app.launchShareQuiz({ mode: 'new' });
      else app.activate(app.tabs.some((t) => t.id === tab) ? tab : 'share');
      continue;
    }

    if (action.kind === 'start_friend_match') {
      store.setPendingFriendMatch({
        tc: action.tc,
        color: action.color,
        ...(action.inviteFriends?.length ? { inviteFriends: action.inviteFriends } : {}),
      });
      app.openPlay('match');
      continue;
    }

    if (action.kind === 'start_night_flight') {
      const before = (app.settings?.ui as Record<string, unknown> | undefined)?.nightFlight as { bots?: number } | undefined;
      setUiLater({ nightFlight: { ...before, level: action.level, count: action.count, ...(action.bots ? { bots: action.bots } : {}) } });
      store.setPendingNightFlight({
        mode: action.mode,
        count: action.count,
        level: action.level,
        ...(action.bots ? { bots: action.bots } : {}),
        ...(action.inviteFriends?.length ? { inviteFriends: action.inviteFriends } : {}),
      });
      app.openPlay('minigames');
      continue;
    }

    if (action.kind === 'open_live_game') {
      app.openTab({
        id: newTabId('live'),
        kind: 'game',
        title: action.title,
        live: { game: action.gameId, ...(action.roundId ? { round: action.roundId } : {}) },
        ...(action.orientation ? { orientation: action.orientation } : {}),
        ...(action.shared ? { share: 'new' } : {}),
        ...(action.engine ? { engine: true } : {}),
      }, true);
      openedNewBoard = true;
      continue;
    }

    if (action.kind === 'open_watch_round') {
      store.setPendingWatch({
        roundId: action.roundId,
        ...(action.query ? { query: action.query } : {}),
      });
      openSectionTab('watch');
      continue;
    }

    if (action.kind === 'apply_otb_filters') {
      store.setPendingOtb({
        filters: action.filters as Partial<OtbFilters>,
        ...(action.selectedId ? { selectedId: action.selectedId } : {}),
        ...(action.showOngoing !== undefined ? { showOngoing: action.showOngoing } : {}),
        ...(action.openFiltersPanel !== undefined ? { openFiltersPanel: action.openFiltersPanel } : {}),
        ...(action.resetFirst !== undefined ? { resetFirst: action.resetFirst } : {}),
      });
      openSectionTab('otb');
      continue;
    }

    if (action.kind === 'load_game' && (action.newTab || liveGame())) {
      app.openTab({
        id: newTabId('game'),
        kind: 'game',
        title: action.title || L('Σκακιέρα', 'Board'),
        ...(action.title ? { pgn: named(action.title, action) } : action.pgn ? { pgn: action.pgn } : action.fen ? { fen: action.fen } : {}),
        ...(action.orientation ? { orientation: action.orientation } : {}),
      }, true);
      openedNewBoard = true;
      continue;
    }

    const game = liveGame();
    if (game) {
      game.onExecuteAction?.(action);
      continue;
    }

    const activeBoard = store.board;
    if (!openedNewBoard && activeBoard?.onExecuteAction) {
      // Ensure the active board tab is focused if it's inside this window
      if (activeBoard.tabId && app.tabs.some((t) => t.id === activeBoard.tabId)) {
        app.activate(activeBoard.tabId);
      }
      activeBoard.onExecuteAction(action);
    } else {
      store.enqueueBoardActions([action]);
      if (!openedNewBoard) {
        openSectionTab('new_board');
        openedNewBoard = true;
      }
    }
  }
}
