/**
 * "Moves with the keyboard": a box under the board where a move is written (Nf3, exd4, e2e4). Its arrow shows on the
 * board while it is written and Enter plays it. One choice for every board (`ui.typeMoves`). On the analysis board the
 * box takes whole lines too, and commands after a "/" (typedLine.ts).
 */
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { Keyboard, X } from 'lucide-react';
import { F_CASTLE, Position, castleRookSquare, moveFrom, movePromo, moveTo } from '../../core/chess.ts';
import type { Shape } from '../../core/game.ts';
import { shortcutKey } from '../commands.ts';
import { L } from '../i18n.ts';
import { useApp } from '../store.ts';
import { MoveInput, ownsKey } from '../tactics/common.tsx';
import { commandsFor, type CommandId } from '../tactics/typedLine.ts';
import { dialogs } from './ui/Dialog.tsx';

export const typedMovesLabel = (): string => L('Κινήσεις με το πληκτρολόγιο', 'Type moves with the keyboard');

const commandLabel = (id: CommandId): string => {
  switch (id) {
    case 'comment':
      return L('Σχόλιο σε αυτή την κίνηση', 'Comment on this move');
    case 'variation':
      return L('Βαριάντα στη θέση αυτής της κίνησης', 'Variation in place of this move');
    case 'main':
      return L('Πίσω στην κύρια γραμμή', 'Back to the main line');
    case 'promote':
      return L('Προώθηση βαριάντας', 'Promote variation');
    case 'delete':
      return L('Διαγραφή αυτής της κίνησης και των επόμενων', 'Delete this move and the ones after it');
    case 'undo':
      return L('Αναίρεση', 'Undo');
    case 'flip':
      return L('Γύρισμα σκακιέρας', 'Flip board');
  }
};
const commands = (word: string) => commandsFor(word).map((c) => ({ id: c.id, label: commandLabel(c.id), more: 'takes' in c }));

/** The arrow of the move that is being written in a `MoveInput`. */
export function useTypedArrow(): { arrows: Shape[]; onPreview: (m: { from: number; to: number } | null) => void } {
  const [arrows, setArrows] = useState<Shape[]>([]);
  const onPreview = useCallback((m: { from: number; to: number } | null) => setArrows(m ? [{ color: 'Y', from: m.from, to: m.to }] : []), []);
  return { arrows, onPreview };
}

/** A written move the way the mouse plays it: from, to (castling: onto the rook) and the new piece of a pawn. */
export function asDrag(fen: string, uci: string): [from: number, to: number, promo: number] | null {
  const m = Position.fromFen(fen).parseUci(uci);
  return m ? [moveFrom(m), m & F_CASTLE ? castleRookSquare(m) : moveTo(m), movePromo(m)] : null;
}

export interface TypedMoves {
  on: boolean;
  toggle: () => void;
  /** the arrow of the move that is being written, for the board */
  arrows: Shape[];
  box: ReactNode;
  /** only with `onLine`: opens the box, if it is closed, with a "/" in it */
  command: (() => void) | null;
}

export function useTypedMoves(o: {
  /** this board is the one in front */
  active: boolean;
  fen: string;
  /** a move can be played now; otherwise what was written waits */
  ready: boolean;
  onMove: (uci: string) => void;
  /** the text belongs to this position or game: when it changes the box empties */
  resetKey?: string;
  /** no moves are played here now: no box */
  hidden?: boolean;
  /** the box takes lines and commands: does what is written, or returns what is wrong with it */
  onLine?: (text: string) => string | null;
}): TypedMoves {
  const { active, fen, ready, onMove, resetKey = '', hidden = false, onLine } = o;
  const settings = useApp((s) => s.settings);
  // (a friend who plays in the browser has no settings: the choice lasts as long as the page)
  const [here, setHere] = useState(false);
  const on = settings ? (settings.ui as Record<string, unknown> | undefined)?.typeMoves === true : here;
  // a "/" on the board opens the box for one line, also when it is switched off
  const [calls, setCalls] = useState(0);
  const shown = (on || calls > 0) && !hidden;
  const input = useRef<HTMLInputElement>(null);
  const { arrows, onPreview } = useTypedArrow();

  const wasOff = useRef(false);
  const toggle = () => {
    wasOff.current = !on;
    if (settings) void useApp.getState().saveUi({ typeMoves: !on });
    else setHere(!on);
  };
  useEffect(() => {
    if (shown && wasOff.current) input.current?.focus({ preventScroll: true });
    wasOff.current = false;
  }, [shown]);

  useLayoutEffect(() => {
    if (calls) input.current?.focus({ preventScroll: true });
  }, [calls]);

  // a letter that can begin a move goes to the box by itself, not to the shortcuts of the board
  useEffect(() => {
    if (!shown || !active) return;
    const fn = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey || e.isComposing) return;
      if (e.key.length !== 1 || !(/^[a-hknqrbo0]$/.test(shortcutKey(e)) || /^[ιπ]$/i.test(e.key))) return;
      if (ownsKey(e) || dialogs.topId() !== null || document.querySelector('.modal-backdrop, .context-menu')) return;
      const el = input.current;
      if (!el || el.disabled) return;
      el.focus({ preventScroll: true });
      e.stopImmediatePropagation();
    };
    window.addEventListener('keydown', fn, true);
    return () => window.removeEventListener('keydown', fn, true);
  }, [shown, active]);

  return {
    on,
    toggle,
    arrows,
    command: onLine && !hidden ? () => setCalls((n) => n + 1) : null,
    box: shown ? (
      <div className="typed-moves">
        <Keyboard size={17} aria-hidden />
        <MoveInput
          ref={input}
          fen={fen}
          ready={ready}
          onMove={onMove}
          onPreview={onPreview}
          resetKey={resetKey}
          line={onLine && { run: onLine, commands, calls, onDone: () => setCalls(0) }}
        />
        <button type="button" className="icon-btn" title={L('Κλείσιμο', 'Close')} aria-label={L('Κλείσιμο', 'Close')} onClick={on ? toggle : () => setCalls(0)}>
          <X size={15} aria-hidden />
        </button>
      </div>
    ) : null,
  };
}

/** The button that opens the box, for the screens that have no View menu. */
export function TypedMovesButton({ typed, className = 'btn btn-ghost btn-sm' }: { typed: TypedMoves; className?: string }) {
  return (
    <button type="button" className={className + (typed.on ? ' is-on' : '')} aria-pressed={typed.on} title={typedMovesLabel()} aria-label={typedMovesLabel()} onClick={typed.toggle}>
      <Keyboard className="ic" size={17} aria-hidden />
    </button>
  );
}
