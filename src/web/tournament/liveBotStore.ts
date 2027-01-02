/**
 * Persistent Live Bot Runner Store for Private Tournaments.
 * Lives outside React component mount/unmount lifecycles so Bot-vs-Bot games keep playing LIVE
 * in the background while you view standings, switch tabs, or play your own board, and re-entering
 * any board picks up right at its current move instead of restarting from move 1!
 */
import { create } from 'zustand';
import { START_FEN } from '../../core/chess.ts';
import type { GameRef } from '../../core/tournament/state.ts';
import type { Player, Result } from '../../core/tournament/types.ts';
import { createStepBotMatch, stepBotVsBotMatch, type StepBotMatch } from './botMatch.ts';

export type LiveSpeedMode = 'live' | 'fast' | 'instant';

/**
 * Compute realistic per-move thinking time (ms) for a bot board based on actual position complexity:
 * forced replies and opening moves happen quickly, while sharp or high-branching middlegames take longer.
 */
export function computeThinkDelayMs(
  match: StepBotMatch,
  prevScoreCp: number | null,
  speed: LiveSpeedMode,
  rng: () => number = Math.random,
): number {
  if (speed === 'instant') return 0;

  const legalCount = match.pos.legalMoves().length;
  const ply = match.moves.length;
  const inCheck = match.pos.inCheck();
  const lastSan = match.sans[match.sans.length - 1] ?? '';
  const wasCapture = lastSan.includes('x');
  const evalSwing = prevScoreCp !== null && match.scoreCp !== null ? Math.abs(match.scoreCp - prevScoreCp) : 0;
  const curFen = match.fens[match.fens.length - 1] ?? START_FEN;
  const pieceCount = curFen.split(' ')[0].replace(/[^pnbrqPNBRQ]/g, '').length;

  let ms: number;
  if (legalCount <= 1) {
    // Only one legal move (forced reply): near-instant reflex
    ms = 220 + rng() * 240;
  } else if (ply < 6) {
    // Opening theory phase: quick natural tempo
    ms = 340 + rng() * 580;
  } else if (legalCount <= 3) {
    // Very narrow choice / escaping check
    ms = 420 + rng() * 520;
  } else {
    // Branching complexity scales thinking time organically
    const complexity = Math.min(1, Math.max(0, (legalCount - 8) / 36));
    ms = 520 + complexity * 1850;
    if (inCheck) ms += 350 + rng() * 650;
    if (evalSwing >= 120) ms += 750 + rng() * 1450;
    if (wasCapture && legalCount <= 28 && evalSwing < 120) ms *= 0.56;
    if (pieceCount <= 8 && evalSwing < 100) ms *= 0.68;
    // Occasional deeper middlegame think so individual boards noticeably pause on critical decisions
    if (ply >= 10 && legalCount >= 24 && rng() < 0.14) {
      ms += 1200 + rng() * 2400;
    }
    // Natural per-move rhythm variance
    ms *= 0.72 + rng() * 0.62;
  }

  const liveMs = Math.round(Math.max(220, Math.min(5400, ms)));
  if (speed === 'fast') return Math.round(Math.max(55, Math.min(1100, liveMs * 0.24)));
  return liveMs;
}

export interface LiveBotBoardSpec {
  key: string;
  ref: GameRef;
  boardNo: number;
  roundLabel: string;
  date: string;
  white: Player;
  black: Player;
}

export interface LiveBoardView {
  spec: LiveBotBoardSpec;
  fen: string;
  lastMove?: string;
  sans: string[];
  scoreCp: number | null;
  result: Result | null;
  pgn: string | null;
  saved: boolean;
}

export interface LiveTourSession {
  tournamentId: string;
  tournamentName: string;
  running: boolean;
  speed: LiveSpeedMode;
  paused: boolean;
  error: string;
  views: LiveBoardView[];
}

interface InternalRuntime {
  abort: AbortController;
  matches: Array<{
    spec: LiveBotBoardSpec;
    match: StepBotMatch;
    saved: boolean;
    nextMoveAt: number;
    prevScoreCp: number | null;
  }>;
  onRecordGame: (ref: GameRef, result: Result, pgn: string) => Promise<string>;
}

const runtimes = new Map<string, InternalRuntime>();
const autoStartedRounds = new Map<string, string>();

export function getAutoStartedRound(tournamentId: string): string {
  return autoStartedRounds.get(tournamentId) ?? '';
}

export function setAutoStartedRound(tournamentId: string, roundKey: string): void {
  if (!roundKey) autoStartedRounds.delete(tournamentId);
  else autoStartedRounds.set(tournamentId, roundKey);
}

interface LiveBotStoreState {
  sessions: Record<string, LiveTourSession>;
  startOrAttach: (opts: {
    tournamentId: string;
    tournamentName: string;
    boards: LiveBotBoardSpec[];
    engineId: string;
    leelaId: string;
    initialSpeed?: LiveSpeedMode;
    onRecordGame: (ref: GameRef, result: Result, pgn: string) => Promise<string>;
  }) => void;
  setSpeed: (tournamentId: string, speed: LiveSpeedMode) => void;
  togglePause: (tournamentId: string) => void;
  clearError: (tournamentId: string) => void;
  stopSession: (tournamentId: string) => void;
}

function snapFrom(items: InternalRuntime['matches']): LiveBoardView[] {
  return items.map(({ spec, match, saved }) => ({
    spec,
    fen: match.fens[match.fens.length - 1] ?? START_FEN,
    lastMove: match.lastMove,
    sans: [...match.sans],
    scoreCp: match.scoreCp,
    result: match.result,
    pgn: match.pgn,
    saved,
  }));
}

export const useLiveBotStore = create<LiveBotStoreState>((set, get) => ({
  sessions: {},

  startOrAttach: (opts) => {
    const { tournamentId, tournamentName, boards, engineId, leelaId, onRecordGame } = opts;
    if (!boards.length) return;

    const existingRt = runtimes.get(tournamentId);
    const existingSess = get().sessions[tournamentId];

    // If a live session is ALREADY running for this tournament, attach to it (and append any new unstarted boards)
    if (existingRt && existingSess?.running) {
      existingRt.onRecordGame = onRecordGame;
      const haveKeys = new Set(existingRt.matches.map((x) => x.spec.key));
      const now = Date.now();
      const additions = boards
        .filter((spec) => !haveKeys.has(spec.key))
        .map((spec, idx) => ({
          spec,
          match: createStepBotMatch({
            whiteName: spec.white.name,
            blackName: spec.black.name,
            whiteBot: spec.white.bot!,
            blackBot: spec.black.bot!,
            event: tournamentName,
            roundLabel: spec.roundLabel,
            date: spec.date,
          }),
          saved: false,
          nextMoveAt: existingSess.speed === 'instant' ? 0 : now + 180 + idx * 240 + Math.round(Math.random() * 480),
          prevScoreCp: null,
        }));
      if (additions.length) {
        existingRt.matches.push(...additions);
        set((st) => {
          const cur = st.sessions[tournamentId];
          if (!cur) return st;
          return {
            sessions: {
              ...st.sessions,
              [tournamentId]: { ...cur, views: snapFrom(existingRt.matches) },
            },
          };
        });
      }
      if (opts.initialSpeed && opts.initialSpeed !== existingSess.speed) {
        get().setSpeed(tournamentId, opts.initialSpeed);
      }
      return;
    }

    // Start a fresh persistent live session for these boards
    existingRt?.abort.abort();
    const ac = new AbortController();
    const initialSpeed: LiveSpeedMode = opts.initialSpeed ?? existingSess?.speed ?? 'live';
    const startNow = Date.now();
    const matches: InternalRuntime['matches'] = boards.map((spec, idx) => ({
      spec,
      match: createStepBotMatch({
        whiteName: spec.white.name,
        blackName: spec.black.name,
        whiteBot: spec.white.bot!,
        blackBot: spec.black.bot!,
        event: tournamentName,
        roundLabel: spec.roundLabel,
        date: spec.date,
      }),
      saved: false,
      // Stagger initial move timestamps so boards diverge organically from move 1
      nextMoveAt:
        initialSpeed === 'instant'
          ? 0
          : initialSpeed === 'fast'
            ? startNow + 60 + idx * 90 + Math.round(Math.random() * 180)
            : startNow + 180 + idx * 260 + Math.round(Math.random() * 520),
      prevScoreCp: null,
    }));

    const rt: InternalRuntime = { abort: ac, matches, onRecordGame };
    runtimes.set(tournamentId, rt);

    set((st) => ({
      sessions: {
        ...st.sessions,
        [tournamentId]: {
          tournamentId,
          tournamentName,
          running: true,
          speed: initialSpeed,
          paused: false,
          error: '',
          views: snapFrom(matches),
        },
      },
    }));

    const sync = () => {
      if (runtimes.get(tournamentId) !== rt) return;
      set((st) => {
        const cur = st.sessions[tournamentId];
        if (!cur) return st;
        return {
          sessions: {
            ...st.sessions,
            [tournamentId]: { ...cur, views: snapFrom(rt.matches) },
          },
        };
      });
    };

    const waitAbortable = (ms: number) =>
      new Promise<void>((resolve) => {
        const t = setTimeout(resolve, ms);
        ac.signal.addEventListener(
          'abort',
          () => {
            clearTimeout(t);
            resolve();
          },
          { once: true },
        );
      });

    void (async () => {
      try {
        let instantCursor = 0;
        while (!ac.signal.aborted) {
          const activeItems = rt.matches.filter((x) => !x.match.result);
          if (!activeItems.length) break;

          if (get().sessions[tournamentId]?.paused) {
            await waitAbortable(120);
            continue;
          }

          const curSpeed = get().sessions[tournamentId]?.speed ?? 'live';
          let chosen: InternalRuntime['matches'][number] | null = null;

          if (curSpeed === 'instant') {
            chosen = activeItems[instantCursor % activeItems.length];
            instantCursor++;
          } else {
            const now = Date.now();
            let earliest = Infinity;
            for (const item of activeItems) {
              if (item.nextMoveAt <= now) {
                if (!chosen || item.nextMoveAt < chosen.nextMoveAt) chosen = item;
              } else if (item.nextMoveAt < earliest) {
                earliest = item.nextMoveAt;
              }
            }
            if (!chosen) {
              // Sleep in short slices (<= 110ms) so speed changes or pause/stop respond immediately
              await waitAbortable(Math.min(110, Math.max(25, earliest - now)));
              continue;
            }
          }

          if (ac.signal.aborted || !chosen || chosen.match.result) continue;

          const prevScore = chosen.match.scoreCp;
          const finished = await stepBotVsBotMatch(chosen.match, engineId, leelaId, ac.signal);
          chosen.prevScoreCp = prevScore;
          const afterSpeed = get().sessions[tournamentId]?.speed ?? curSpeed;
          chosen.nextMoveAt = finished ? Infinity : Date.now() + computeThinkDelayMs(chosen.match, prevScore, afterSpeed);
          sync();

          if (finished && chosen.match.result && chosen.match.pgn && !chosen.saved) {
            const err = await rt.onRecordGame(chosen.spec.ref, chosen.match.result, chosen.match.pgn);
            if (err) {
              set((st) => {
                const cur = st.sessions[tournamentId];
                if (!cur) return st;
                return { sessions: { ...st.sessions, [tournamentId]: { ...cur, error: err } } };
              });
            } else {
              chosen.saved = true;
              sync();
            }
          }
        }
      } catch (e) {
        if (!ac.signal.aborted) {
          const msg = (e as Error).message || String(e);
          set((st) => {
            const cur = st.sessions[tournamentId];
            if (!cur) return st;
            return { sessions: { ...st.sessions, [tournamentId]: { ...cur, error: msg } } };
          });
        }
      } finally {
        if (runtimes.get(tournamentId) === rt) {
          runtimes.delete(tournamentId);
          set((st) => {
            const cur = st.sessions[tournamentId];
            if (!cur) return st;
            return {
              sessions: {
                ...st.sessions,
                [tournamentId]: { ...cur, running: false, views: snapFrom(rt.matches) },
              },
            };
          });
        }
      }
    })();
  },

  setSpeed: (tournamentId, speed) => {
    const rt = runtimes.get(tournamentId);
    if (rt) {
      const now = Date.now();
      for (const item of rt.matches) {
        if (item.match.result) continue;
        if (speed === 'instant') {
          item.nextMoveAt = 0;
        } else if (speed === 'fast') {
          item.nextMoveAt = Math.min(item.nextMoveAt, now + 220 + Math.round(Math.random() * 240));
        } else if (item.nextMoveAt <= now) {
          item.nextMoveAt = now + 200 + Math.round(Math.random() * 500);
        }
      }
    }
    set((st) => {
      const cur = st.sessions[tournamentId];
      if (!cur) return st;
      return { sessions: { ...st.sessions, [tournamentId]: { ...cur, speed } } };
    });
  },

  togglePause: (tournamentId) =>
    set((st) => {
      const cur = st.sessions[tournamentId];
      if (!cur) return st;
      return { sessions: { ...st.sessions, [tournamentId]: { ...cur, paused: !cur.paused } } };
    }),

  clearError: (tournamentId) =>
    set((st) => {
      const cur = st.sessions[tournamentId];
      if (!cur) return st;
      return { sessions: { ...st.sessions, [tournamentId]: { ...cur, error: '' } } };
    }),

  stopSession: (tournamentId) => {
    const rt = runtimes.get(tournamentId);
    if (rt) {
      rt.abort.abort();
      runtimes.delete(tournamentId);
    }
    set((st) => {
      const next = { ...st.sessions };
      delete next[tournamentId];
      return { sessions: next };
    });
  },
}));
