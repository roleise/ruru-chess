/**
 * Private tournaments in the "Play" tab: the list, the classes and the page shown (home, "New tournament", one
 * tournament). Everything comes from the local server (src/server/tournaments.ts), which announces each change.
 */
import { create } from 'zustand';
import { api, ApiError, onServerEvent, onServerOpen } from '../api.ts';
import type { ClassEntry, TournamentDoc, TournamentListItem } from '../../core/tournament/doc.ts';
import type { GameRef } from '../../core/tournament/state.ts';

export type TourPage = { page: 'home' } | { page: 'new' } | { page: 'open'; id: string };

export interface ClassList {
  rev: number;
  classes: ClassEntry[];
}

export type OpenDoc = TournamentDoc & { id: string; fromBak: boolean };

export type TourTab = 'rounds' | 'standings' | 'players';

/** One open tournament, for its pages: the document and how to change it. */
export interface TourCtx {
  doc: OpenDoc;
  /**
   * Sends one change, after the ones already sent, on revision `rev`: a dialog passes the revision it opened with, so
   * a change from another window meanwhile is refused; otherwise the latest this window has. Resolves to the text of
   * an error, '' when done.
   */
  change: (body: Record<string, unknown>, rev?: number) => Promise<string>;
  /** a change from a button: an error shows above the page */
  act: (body: Record<string, unknown>) => void;
  go: (tab: TourTab) => void;
  /** "Enter the game": opens the game of a board on a board of its own (an error shows above the page) */
  enter: (ref: GameRef) => void;
  /** True when the tournament is in Over-the-Board (OTB) pairings/results mode */
  isOtb?: boolean;
  /** Play a board locally inside the app (Human vs Bot OR Human vs Human Pass & Play) */
  playLocalGame?: (ref: GameRef) => void;
  /** Create and open a live online room on play.ruruchess.com for a Human vs Human board */
  playOnlineGame?: (ref: GameRef) => void;
  /** Open the Live Bot Broadcast Arena for one or more Bot vs Bot boards (attaches if already running!) */
  watchLiveBots?: (refs: GameRef[], focusRef?: GameRef) => void;
  /** Run one or more Bot vs Bot boards in the background at Instant speed (watchable live anytime!) */
  runBotGames?: (refs: GameRef[]) => void;
  /** Live move counts of currently-playing background bot boards (`refKey -> moveNumber`) */
  liveMoves?: Map<string, number>;
  /** Set of board keys (`r1-b2` or `mW1-1-g1`) that already have a saved PGN in the tournament DB */
  savedRefs?: Set<string>;
  /** Progress while background Bot vs Bot games are running */
  botProgress?: { done: number; total: number; label: string } | null;
  /** True while background Bot vs Bot games are accelerating at Instant speed */
  botFinishing?: boolean;
  /** Cancel an in-progress Bot vs Bot session */
  cancelBots?: () => void;
}

export function refKey(ref: GameRef): string {
  return 'round' in ref ? `r${ref.round}-b${ref.board}` : `m${ref.match}-g${ref.game}`;
}

interface TourState {
  page: TourPage;
  /** null until loaded */
  list: TournamentListItem[] | null;
  /** 'broken': the classes file and its copy do not read */
  classes: ClassList | 'broken' | null;
}

export const useTour = create<TourState>(() => ({ page: { page: 'home' }, list: null, classes: null }));

export const goTo = (page: TourPage) => useTour.setState({ page });

export async function loadList(): Promise<void> {
  const r = await api.get<{ tournaments: TournamentListItem[] }>('/api/tournaments');
  useTour.setState({ list: r.tournaments });
}

export async function loadClasses(): Promise<void> {
  try {
    useTour.setState({ classes: await api.get<ClassList>('/api/classes') });
  } catch (e) {
    if (e instanceof ApiError && e.message === 'BROKEN') useTour.setState({ classes: 'broken' });
    else throw e;
  }
}

let watching = false;
/** Loads the list and the classes, and keeps them current while the app runs. */
export function watchTournaments(): void {
  if (watching) return;
  watching = true;
  const reload = () => {
    void loadList().catch(() => undefined);
    void loadClasses().catch(() => undefined);
  };
  onServerEvent('tournaments', () => void loadList().catch(() => undefined));
  onServerEvent('classes', () => void loadClasses().catch(() => undefined));
  onServerOpen(reload);
  reload();
}

/** Adds (no id), changes or deletes a class on the revision the window has; REV when another window changed it. */
export async function saveClass(rev: number, id: string | null, entry: { name: string; kids: string[] } | null): Promise<ClassList> {
  const out =
    entry === null
      ? await api.del<ClassList>(`/api/classes/${id}`, { rev })
      : id === null
        ? await api.post<ClassList>('/api/classes', { rev, ...entry })
        : await api.put<ClassList>(`/api/classes/${id}`, { rev, ...entry });
  useTour.setState({ classes: out });
  return out;
}
