/**
 * Lightweight Zustand state for Ruru Assistant UI (completely isolated from main app store & social store).
 */
import { create } from 'zustand';
import type { ComparisonRequest, AssistantChatMessage, AssistantUiAction, ChatBoardContext } from '../../core/assistant/types.ts';
import type { OtbFilters } from '../../core/otb.ts';
import type { PersonalizedEndgameDrill } from '../../core/repertoire/endgames.ts';

/** Saved, or the window asks where to save it, or it could not be saved (the window says why). */
export type SaveOutcome = 'saved' | 'asking' | 'failed';

export interface ActiveBoardBridge extends ChatBoardContext {
  currentFen?: () => string;
  currentPly?: () => number;
  onPlayUci?: (uci: string) => void;
  onExecuteAction?: (action: AssistantUiAction) => void;
  onSaveGame?: () => Promise<SaveOutcome>;
}

export interface PendingBotGameRequest {
  botId: string;
  elo?: number;
  color?: 'white' | 'black' | 'random';
  tc?: string;
  fen?: string;
  blindfold?: 'off' | 'empty' | 'none';
}

export interface PendingNightFlightRequest {
  mode: 'solo' | 'friends';
  count: number;
  level: 'easy' | 'medium' | 'hard';
  bots?: number;
  inviteFriends?: string[];
}

/** The shared analyses that are open here and have this user as their host, by tab: the last one opened is last. */
export const hosting = new Set<string>();

export interface PendingWiseOwlRequest {
  /** the tab of the shared analysis; without it, the one that opens next in the tab "Shared analysis" */
  tab?: string;
  count: number;
  level: 'easy' | 'medium' | 'hard';
  seconds: number;
  inviteFriends?: string[];
  title?: string;
  customQuestion?: { fen: string; text: string; options: string[]; right: string[]; seconds: number };
}

export interface PendingFriendMatchRequest {
  tc: string;
  color: 'white' | 'black' | 'random';
  inviteFriends?: string[];
}

export interface PendingTrainingRequest {
  page: 'tactics' | 'openings' | 'endgame' | 'strategy' | 'coordinates';
  mode?: 'rated' | 'review' | 'storm' | 'streak' | 'rush' | 'woodpecker' | 'daily';
  theme?: string;
  difficulty?: 'easier' | 'normal' | 'harder';
  blind?: boolean;
}

export interface PendingOtbRequest {
  filters: Partial<OtbFilters>;
  selectedId?: string | null;
  showOngoing?: boolean;
  openFiltersPanel?: boolean;
  resetFirst?: boolean;
}

export interface PendingWatchRequest {
  roundId: string;
  query?: string;
}

interface AssistantUiState {
  /** switched on in Settings; until then nothing of the Assistant shows */
  enabled: boolean;
  /** it can answer: switched on, with a key where one is needed */
  ready: boolean;
  open: boolean;
  messages: AssistantChatMessage[];
  board: ActiveBoardBridge | null;
  comparison: { request: ComparisonRequest; position: string } | null;
  studyVoice: { host: HTMLElement; run: (command: import('../../core/assistant/voiceChess.ts').StudyCommand) => boolean } | null;
  studyLanguage: 'de' | 'en' | 'el' | null;
  /** The game against a bot that is on the screen: until the user leaves it, the chat is about this one and not about `board`. */
  liveGame: ActiveBoardBridge | null;
  pendingBoardActions: AssistantUiAction[];
  pendingDrill: PersonalizedEndgameDrill | null;
  pendingBotGame: PendingBotGameRequest | null;
  pendingTraining: PendingTrainingRequest | null;
  pendingOtb: PendingOtbRequest | null;
  pendingWatch: PendingWatchRequest | null;
  pendingNightFlight: PendingNightFlightRequest | null;
  pendingWiseOwl: PendingWiseOwlRequest | null;
  pendingFriendMatch: PendingFriendMatchRequest | null;
  pendingShareInvite: { tab?: string; names: string[] } | null;
  configVersion: number;
  stopVoiceFn: (() => void) | null;
  /** the microphone of the chat is open; the one under the board then closes, and the other way round */
  chatListening: boolean;
  openDock: (board?: ActiveBoardBridge | null) => void;
  closeDock: () => void;
  toggleDock: () => void;
  setBoard: (board: ActiveBoardBridge | null) => void;
  setLiveGame: (game: ActiveBoardBridge | null) => void;
  setStopVoiceFn: (fn: (() => void) | null) => void;
  setChatListening: (on: boolean) => void;
  enqueueBoardActions: (actions: AssistantUiAction[]) => void;
  consumeBoardActions: () => AssistantUiAction[];
  pushMessage: (m: AssistantChatMessage) => void;
  updateConfirmation: (
    msgId: string,
    cardId: string,
    patch: {
      status: 'pending' | 'confirmed' | 'cancelled' | 'error';
      resultMessage?: string;
      openedDb?: { id: string; name: string };
    },
  ) => void;
  clearMessages: () => void;
  setPendingDrill: (drill: PersonalizedEndgameDrill | null) => void;
  setPendingBotGame: (req: PendingBotGameRequest | null) => void;
  setPendingTraining: (req: PendingTrainingRequest | null) => void;
  setPendingOtb: (req: PendingOtbRequest | null) => void;
  setPendingWatch: (req: PendingWatchRequest | null) => void;
  setPendingNightFlight: (req: PendingNightFlightRequest | null) => void;
  setPendingWiseOwl: (req: PendingWiseOwlRequest | null) => void;
  setPendingFriendMatch: (req: PendingFriendMatchRequest | null) => void;
  setPendingShareInvite: (invite: { tab?: string; names: string[] } | null) => void;
  bumpConfig: () => void;
}

/** The place where the chat is written: its microphone talks to the AI, the one of the board only plays moves. */
export const isChatField = (el: Element | null): boolean => Boolean(el?.closest('.ra-foot'));

export const useAssistantStore = create<AssistantUiState>((set, get) => ({
  enabled: false,
  ready: false,
  open: false,
  messages: [],
  board: null,
  comparison: null,
  studyVoice: null,
  studyLanguage: null,
  liveGame: null,
  pendingBoardActions: [],
  pendingDrill: null,
  pendingBotGame: null,
  pendingTraining: null,
  pendingOtb: null,
  pendingWatch: null,
  pendingNightFlight: null,
  pendingWiseOwl: null,
  pendingFriendMatch: null,
  pendingShareInvite: null,
  configVersion: 0,
  stopVoiceFn: null,
  chatListening: false,
  openDock: (board) => set((s) => ({ open: true, ...(board !== undefined ? { board } : { board: s.board }) })),
  closeDock: () => set({ open: false }),
  toggleDock: () => set((s) => ({ open: !s.open })),
  setBoard: (board) => set({ board }),
  setLiveGame: (liveGame) => set({ liveGame }),
  setStopVoiceFn: (stopVoiceFn) => set({ stopVoiceFn }),
  setChatListening: (chatListening) => set({ chatListening }),
  enqueueBoardActions: (actions) => set((s) => ({ pendingBoardActions: [...s.pendingBoardActions, ...actions] })),
  consumeBoardActions: () => {
    const items = get().pendingBoardActions;
    if (items.length) set({ pendingBoardActions: [] });
    return items;
  },
  pushMessage: (m) => set((s) => ({ messages: [...s.messages, m] })),
  updateConfirmation: (msgId, cardId, patch) =>
    set((s) => ({
      messages: s.messages.map((msg) =>
        msg.id !== msgId || !msg.confirmations
          ? msg
          : {
              ...msg,
              confirmations: msg.confirmations.map((c) => (c.id === cardId ? { ...c, ...patch } : c)),
            },
      ),
    })),
  clearMessages: () => set({ messages: [] }),
  setPendingDrill: (pendingDrill) => set({ pendingDrill }),
  setPendingBotGame: (pendingBotGame) => set({ pendingBotGame }),
  setPendingTraining: (pendingTraining) => set({ pendingTraining }),
  setPendingOtb: (pendingOtb) => set({ pendingOtb }),
  setPendingWatch: (pendingWatch) => set({ pendingWatch }),
  setPendingNightFlight: (pendingNightFlight) => set({ pendingNightFlight }),
  setPendingWiseOwl: (pendingWiseOwl) => set({ pendingWiseOwl }),
  setPendingFriendMatch: (pendingFriendMatch) => set({ pendingFriendMatch }),
  setPendingShareInvite: (pendingShareInvite) => set({ pendingShareInvite }),
  bumpConfig: () => set((s) => ({ configVersion: s.configVersion + 1 })),
}));
