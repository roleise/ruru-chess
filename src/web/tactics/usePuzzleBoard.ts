/** Quick puzzles on one board: plays the opponent's moves, checks the user's and says how each puzzle ended. */
import { useEffect, useRef, useState } from 'react';
import { moveFrom, moveTo } from '../../core/chess.ts';
import type { Shape } from '../../core/game.ts';
import { checkAnswer } from '../../core/puzzle.ts';
import { playMoveSound, playSound } from '../sounds.ts';
import { reportError } from '../store.ts';
import { useBoardSettings } from './common.tsx';
import { playUci, type LinePuzzle } from './logic.ts';

export interface OnBoard {
  p: LinePuzzle;
  /** next move of the line */
  ply: number;
  fen: string;
  last?: number;
  /** the user can make a move */
  open: boolean;
  /** the wrong move, while it is shown */
  flash?: string;
  /** after a wrong move: what was right */
  right?: { san: string; shape: Shape };
}

/** `solved` and `missed` get the moves (UCI) that were played from where the user has the move, a wrong one last. */
export function usePuzzleBoard(on: { solved: (line: string[]) => void; missed: (line: string[]) => void }) {
  const { sounds } = useBoardSettings();
  const [cur, setCur] = useState<OnBoard | null>(null);
  const ref = useRef<OnBoard | null>(null);
  const handlers = useRef(on);
  handlers.current = on;
  const timers = useRef<Array<ReturnType<typeof setTimeout>>>([]);
  const put = (c: OnBoard | null) => {
    ref.current = c;
    setCur(c);
  };
  const stop = () => {
    for (const t of timers.current) clearTimeout(t);
    timers.current = [];
  };
  useEffect(() => stop, []);
  const later = (ms: number, fn: () => void) => timers.current.push(setTimeout(fn, ms));
  const sound = (san: string) => sounds && playMoveSound(san);

  const show = (p: LinePuzzle) => {
    stop();
    put({ p, ply: p.pre ? 1 : 0, fen: p.fen, open: !p.pre });
    if (!p.pre) return;
    later(220, () => {
      const m = playUci(p.fen, p.moves[0]);
      if (!m) return;
      sound(m.san);
      put({ p, ply: 1, fen: m.fen, last: m.move, open: true });
    });
  };

  const move = (uci: string) => {
    const c = ref.current;
    if (!c?.open) return;
    let answer: ReturnType<typeof checkAnswer>;
    try {
      answer = checkAnswer(c.p.fen, c.p.moves, c.ply, uci);
    } catch (e) {
      reportError(e);
      return;
    }
    const mine = answer.illegal ? null : playUci(c.fen, answer.uci);
    if (!mine) return;
    const line = [...c.p.moves.slice(c.p.pre ? 1 : 0, c.ply), answer.uci];
    const played: OnBoard = { ...c, fen: mine.fen, last: mine.move, open: false };
    if (answer.result === 'incorrect') {
      if (sounds) playSound('error');
      put({ ...played, flash: answer.san });
      // back to the position, with the right move
      const right = playUci(c.fen, c.p.moves[c.ply]);
      later(600, () => right && put({ ...c, open: false, right: { san: right.san, shape: { color: 'G', from: moveFrom(right.move), to: moveTo(right.move) } } }));
      handlers.current.missed(line);
      return;
    }
    sound(answer.san);
    put(played);
    const reply = answer.reply;
    if (!reply) {
      later(160, () => handlers.current.solved(line));
      return;
    }
    later(170, () => {
      const m = playUci(played.fen, reply);
      if (!m) return;
      sound(m.san);
      const solved = answer.result === 'solved';
      put({ ...played, fen: m.fen, last: m.move, ply: solved ? c.ply : answer.next, open: !solved });
      if (solved) later(140, () => handlers.current.solved([...line, reply]));
    });
  };

  return { cur, show, move, stop, clear: () => (stop(), put(null)) };
}
