/** A game of the whole room (the questions of the host): over the game window in the app, over the page in the browser. */
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import type { Pid } from '../../core/share.ts';
import { dialogOnTop } from '../components/ui.tsx';
import { BotFace, type Mood } from '../play/faces.tsx';
import '../tactics/tactics.css';
import './stage.css';

const FACES = ['chick', 'attacker', 'student', 'endgame', 'cafe', 'solid', 'kid', 'hunter', 'wall', 'beginner', 'expert', 'club', 'knight', 'master', 'full'];

/** Everyone is an owl: the host is Glafka, each guest gets one by the order they came in. */
export const owlOf = (pid: Pid, host: Pid): string => (pid === host ? 'oracle' : FACES[(Number(pid.slice(1)) || 0) % FACES.length]);

export function Owl({ pid, host, mood, className = '' }: { pid: Pid; host: Pid; mood?: Mood; className?: string }) {
  return (
    <span className={`stage-owl ${className}`} aria-hidden>
      <BotFace bot={{ id: owlOf(pid, host) }} mood={mood} />
    </span>
  );
}

/**
 * `onKey`: a key pressed outside text fields and with no window on top; the analysis underneath never sees it.
 * `view`: what is on the stage now; something new is seen from its top, also after a long table.
 */
export function Stage({ label, className = '', view, onKey, children }: { label: string; className?: string; view?: string | number; onKey?: (e: KeyboardEvent) => void; children: ReactNode }) {
  const anchor = useRef<HTMLSpanElement>(null);
  const box = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    box.current?.scrollTo(0, 0); // (new browsers return a promise here: it must not become the clean-up of the effect)
  }, [view]);
  const [into, setInto] = useState<Element | null>(null);
  const keyRef = useRef(onKey);
  keyRef.current = onKey;
  useEffect(() => {
    const el = anchor.current?.closest('section.window') ?? document.body;
    setInto(el);
    const down = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      if (e.ctrlKey || e.metaKey || e.altKey || t.closest('input, textarea, select') || dialogOnTop() || (el !== document.body && !el.classList.contains('active'))) return;
      e.stopPropagation();
      keyRef.current?.(e);
    };
    window.addEventListener('keydown', down, true);
    return () => window.removeEventListener('keydown', down, true);
  }, []);
  return (
    <>
      <span ref={anchor} hidden />
      {into &&
        createPortal(
          <div ref={box} className={`stage tx ${className}`} role="region" aria-label={label}>
            {children}
          </div>,
          into,
        )}
    </>
  );
}

/** Floating overlay element mounted into the same window/page target as Stage. */
export function StageFloating({ children }: { children: ReactNode }) {
  const anchor = useRef<HTMLSpanElement>(null);
  const [into, setInto] = useState<Element | null>(null);
  useEffect(() => {
    setInto(anchor.current?.closest('section.window') ?? document.body);
  }, []);
  return (
    <>
      <span ref={anchor} hidden />
      {into && createPortal(<div className="stage-float tx">{children}</div>, into)}
    </>
  );
}
