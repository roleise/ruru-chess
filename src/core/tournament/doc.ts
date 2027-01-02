/**
 * What the local server stores and sends for private tournaments and classes (src/server/tournaments.ts), shared
 * with the windows.
 */
import type { Format, TournamentState } from './types.ts';

export interface Clock {
  minutes: number;
  /** seconds per move */
  increment: number;
}

export type TournamentMode = 'app' | 'otb';

export interface TournamentMeta {
  created: string;
  updated: string;
  clock: Clock;
  /** 'app' (default): play inside Ruru (bots, local, online); 'otb': real-board pairings, Elo & results only */
  mode?: TournamentMode;
  /**
   * Day of each round ('YYYY-MM-DD'), by round number (knockouts: time slot): set when a Swiss round is paired, or
   * with the first result of a round-robin or knockout round; the organizer can change it.
   */
  dates: Record<string, string>;
  /** the class the players came from, for the count in the list of classes */
  classId?: string;
  /**
   * The Library database of its games ("Enter the game"), made with the first game: found by its id, and renamed with
   * the tournament only while it still has the name it was given (`name`).
   */
  db?: { id: string; name: string };
}

export interface TournamentDoc {
  v: 1;
  rev: number;
  state: TournamentState;
  meta: TournamentMeta;
}

export interface ClassEntry {
  id: string;
  name: string;
  kids: string[];
}

/** Where a tournament stands (core progress, with the names of the players in first place). */
export type ListProgress = { kind: 'round'; round: number; of: number } | { kind: 'done'; first: string[] };

export type TournamentListItem =
  | {
      id: string;
      broken: false;
      name: string;
      format: Format;
      players: number;
      rounds: number;
      clock: Clock;
      mode?: TournamentMode;
      updated: string;
      classId?: string;
      progress: ListProgress;
    }
  | { id: string; broken: true };
