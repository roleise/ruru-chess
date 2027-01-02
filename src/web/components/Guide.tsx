/**
 * New user guide: small popovers next to buttons and pages the first time each section of the app
 * opens (Databases, Friends, Board, Train, Openings, Bots, Play with Friend, Shared Analysis,
 * Watch Live, Opponent Prep, OTB Tournaments, Books). Targets have `data-guide="…"`; a tip only
 * appears when its target is visible (active tab, no open dialog). Seen tips are saved in settings
 * (`ui.guide`); clicking "?" in the top bar resets and shows them again.
 */
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { X } from 'lucide-react';
import { L } from '../i18n.ts';
import { useApp } from '../store.ts';
import { setUiLater } from '../tactics/store.ts';

import { guideTopics, type Topic } from '../../core/guideTopics.ts';

export interface GuideState {
  seen?: string[];
  off?: boolean;
}

const TOPICS = guideTopics(L);

/**
 * First selector element visible on screen. With `onTop` (for targets), also checks that it is not clipped
 * by an overflow parent or covered: at its center point is either itself (or our popover).
 */
function shown(sel: string, onTop = false): Element | null {
  for (const el of document.querySelectorAll(sel)) {
    const r = el.getBoundingClientRect();
    if (!(r.width > 0 && r.height > 0 && r.bottom > 0 && r.top < window.innerHeight)) continue;
    if (onTop) {
      const x = Math.min(window.innerWidth - 1, Math.max(0, r.left + r.width / 2));
      const y = Math.min(window.innerHeight - 1, Math.max(0, r.top + Math.min(r.height / 2, 12)));
      const hit = document.elementFromPoint(x, y);
      if (!hit || !(el.contains(hit) || hit.closest('.guide-pop'))) continue;
    }
    return el;
  }
  return null;
}

const WIDTH = 320;
const GAP = 12;
/** what the tip leaves free at the edges of the window */
const EDGE = 8;

interface Box {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

/**
 * Where a tip of this height goes: below its target, or above it. A target as tall as the window leaves no room: the
 * tip then lies on its lower part.
 */
export function tipSpot(at: Box, height: number, view: { width: number; height: number }): { side: 'below' | 'above' | 'over'; left: number; top: number; arrow: number } {
  const middle = (at.left + at.right) / 2;
  const left = Math.max(EDGE, Math.min(view.width - WIDTH - EDGE, middle - WIDTH / 2));
  const arrow = Math.max(18, Math.min(WIDTH - 18, middle - left));
  const above = at.top - GAP - height;
  if (at.bottom + GAP + height + EDGE <= view.height) return { side: 'below', left, top: at.bottom + GAP, arrow };
  if (above >= EDGE) return { side: 'above', left, top: above, arrow };
  return { side: 'over', left, top: Math.max(EDGE, view.height - height - 2 * EDGE), arrow };
}

interface Place {
  key: string;
  topic: Topic;
  step: number;
  /** target selector: the popover stays anchored to it while visible */
  sel: string;
  /** the target on the screen */
  at: Box;
}

/** Target bounding box on screen; for full-width block headings, only their text bounds. */
function rectOf(el: Element): DOMRect {
  if (getComputedStyle(el).display !== 'block') return el.getBoundingClientRect();
  const range = document.createRange();
  range.selectNodeContents(el);
  const r = range.getBoundingClientRect();
  return r.width > 0 ? r : el.getBoundingClientRect();
}

function placeAt(topic: Topic, step: number, sel: string, el: Element): Place {
  const { left, top, right, bottom } = rectOf(el);
  return {
    key: `${topic.id}:${step}:${sel}:${[left, top, right, bottom, window.innerWidth, window.innerHeight].map(Math.round).join(':')}`,
    topic,
    step,
    sel,
    at: { left, top, right, bottom },
  };
}

export function Guide() {
  const state = (useApp((s) => (s.settings?.ui as Record<string, unknown> | undefined)?.guide) ?? {}) as GuideState;
  const seen = state.seen ?? [];
  const off = state.off === true;
  // current step for each multi-step topic (session-only)
  const steps = useRef(new Map<string, number>());
  const [place, setPlace] = useState<Place | null>(null);
  const [bump, setBump] = useState(0);
  const current = useRef<Place | null>(null);
  current.current = place;
  // the height of the tip decides where it goes: measured once it is drawn, before it shows
  const pop = useRef<HTMLDivElement>(null);
  const [height, setHeight] = useState(0);
  useLayoutEffect(() => {
    if (pop.current) setHeight(pop.current.offsetHeight);
  });

  const finish = (topic: Topic) => {
    steps.current.delete(topic.id);
    current.current = null;
    setPlace(null);
    const ui = (useApp.getState().settings?.ui as Record<string, unknown> | undefined) ?? {};
    const now = (ui.guide ?? {}) as GuideState;
    setUiLater({ guide: { ...now, seen: [...new Set([...(now.seen ?? []), topic.id])] } });
  };
  const advance = (topic: Topic, step: number) => {
    if (step >= topic.steps.length - 1) return finish(topic);
    steps.current.set(topic.id, step + 1);
    current.current = null;
    setPlace(null);
    setBump((b) => b + 1);
  };

  useEffect(() => {
    if (off) {
      steps.current.clear();
      setPlace(null);
      return;
    }
    const tick = () => {
      // do not show over dialogs (the topic resumes once they close)
      if (shown('.modal-backdrop, .win-backdrop')) {
        current.current = null;
        return setPlace(null);
      }
      // keep the visible popover anchored to its target; if it disappeared on the last step, the user moved on
      const was = current.current;
      if (was && !seen.includes(was.topic.id)) {
        const el = shown(was.topic.when) && shown(was.sel, true);
        if (el) return setPlace((p) => (p?.key === placeAt(was.topic, was.step, was.sel, el).key ? p : placeAt(was.topic, was.step, was.sel, el)));
        if (was.step === was.topic.steps.length - 1) return finish(was.topic);
      }
      for (const topic of TOPICS) {
        if (seen.includes(topic.id) || !shown(topic.when)) continue;
        const k = steps.current.get(topic.id) ?? 0;
        for (const sel of topic.steps[k].at) {
          const el = shown(sel, true);
          if (el) return setPlace(placeAt(topic, k, sel, el));
        }
      }
      setPlace(null);
    };
    tick();
    const timer = setInterval(tick, 400);
    window.addEventListener('resize', tick);
    return () => {
      clearInterval(timer);
      window.removeEventListener('resize', tick);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [off, seen.join('|'), bump]);

  // clicking the target itself (e.g. "New database"): step completed
  const placeKey = place ? `${place.topic.id}:${place.step}:${place.sel}` : '';
  useEffect(() => {
    const p = current.current;
    const el = p && shown(p.sel, true);
    if (!p || !el) return;
    const fn = () => advance(p.topic, p.step);
    el.addEventListener('click', fn, true);
    return () => el.removeEventListener('click', fn, true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [placeKey]);

  if (!place) return null;
  const { topic, step, at } = place;
  const spot = tipSpot(at, height, { width: window.innerWidth, height: window.innerHeight });
  const s = topic.steps[step];
  const last = step === topic.steps.length - 1;
  return (
    <>
      <div className="guide-ring" style={{ left: at.left - 4, top: at.top - 4, width: at.right - at.left + 8, height: Math.min(at.bottom, window.innerHeight - EDGE) - at.top + 8 }} aria-hidden />
      <div
        ref={pop}
        className={`guide-pop ${spot.side}`}
        style={{ left: spot.left, top: spot.top, width: WIDTH, ['--arrow' as string]: `${spot.arrow}px` }}
        role="dialog"
        aria-label={s.title()}
      >
        <button className="guide-x" onClick={() => finish(topic)} aria-label={L('Κλείσιμο', 'Close')} title={L('Κλείσιμο', 'Close')}>
          <X size={14} />
        </button>
        <b className="guide-title">{s.title()}</b>
        <p className="guide-text">{s.text()}</p>
        <div className="guide-foot">
          <button
            className="guide-off"
            title={L('Κλείνει όλο τον οδηγό. Το «?» πάνω δεξιά τον ξανανοίγει όποτε θέλεις', 'Skips the entire tutorial. Click “?” at the top right to restart anytime')}
            onClick={() => setUiLater({ guide: { ...state, off: true } })}
          >
            {L('Παράλειψη οδηγού', 'Skip tutorial')}
          </button>
          {topic.steps.length > 1 && (
            <span className="faint tnum">
              {step + 1} / {topic.steps.length}
            </span>
          )}
          <button className="primary" onClick={() => advance(topic, step)}>
            {last ? L('Κατάλαβα', 'Got it') : L('Επόμενο', 'Next')}
          </button>
        </div>
      </div>
    </>
  );
}

/** Top bar "?": restart tips from the beginning. */
export function restartGuide(): void {
  setUiLater({ guide: { seen: [], off: false } });
}
