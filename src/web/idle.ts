/** Work for when the window has nothing else to do, and pages that are ready before their tab is opened. */
import { startTransition, useEffect, useRef, useState } from 'react';

/** Runs `fn` once the window is idle, not before `wait` ms. Returns the way to call it off. */
export function whenIdle(fn: () => void, wait = 0): () => void {
  let idle = 0;
  const timer = setTimeout(() => {
    if (typeof requestIdleCallback === 'function') idle = requestIdleCallback(fn);
    else fn();
  }, wait);
  return () => {
    clearTimeout(timer);
    if (idle) cancelIdleCallback(idle);
  };
}

/**
 * The tabs that are already drawn behind the open one, so that the first click on them only shows them.
 * One at a time, while the window is idle and in small slices (a transition), never in the way of the user.
 */
export function useReadyTabs(start: boolean, ids: readonly string[]): ReadonlySet<string> {
  const [ready, setReady] = useState<ReadonlySet<string>>(() => new Set());
  const next = ids.find((id) => !ready.has(id));
  useEffect(() => {
    if (!start) return;
    if (next === undefined) return layOut([...document.querySelectorAll<HTMLElement>('.windows > .window')]);
    return whenIdle(() => startTransition(() => setReady((s) => new Set(s).add(next))), ready.size ? 40 : 500);
  }, [start, next, ready]);
  return ready;
}

/** The first layout of a page loads its fonts and measures its words: done once out of sight, one page at a time. */
function layOut(pages: HTMLElement[]): () => void {
  let stop = () => {};
  const one = () => {
    const el = pages.shift();
    if (!el) return;
    if (!el.classList.contains('active')) {
      // (shown and hidden again before the next picture is drawn)
      el.style.display = 'block';
      void el.offsetHeight;
      el.style.display = '';
    }
    stop = whenIdle(one, 40);
  };
  stop = whenIdle(one, 300);
  return () => stop();
}

/** What a page asks for: once when it is made (also behind another tab), and again each time its tab comes forward. */
export function useOnShow(active: boolean, run: () => void): void {
  const made = useRef(false);
  const latest = useRef(run);
  latest.current = run;
  useEffect(() => {
    if (active || !made.current) latest.current();
    made.current = true;
  }, [active]);
}
