import { useLayoutEffect, useRef, useState, type CSSProperties, type PointerEvent } from 'react';

type Point = { x: number; y: number };
type Drag = { pointer: number; start: Point; origin: Point; saved?: Point; moved: boolean };
const launcherKey = 'ruru.assistant.launcher';
const panelKey = 'ruru.assistant.panel';
const edge = 12;
const gap = 8;

function restored(key: string): Point | undefined {
  try {
    const value = JSON.parse(localStorage.getItem(key) ?? 'null');
    if (Number.isFinite(value?.x) && Number.isFinite(value?.y)) return value;
  } catch { /* Storage is optional in private windows. */ }
}

function clamp(value: number, max: number) {
  return Math.max(edge, Math.min(value, max - edge));
}

function usePosition(key: string, maxX: number, maxY: number, initial: () => Point) {
  const drag = useRef<Drag | null>(null);
  const skipClick = useRef(false);
  const [saved, setSaved] = useState(() => restored(key));
  const [moving, setMoving] = useState(false);
  const bound = (p: Point) => ({
    x: clamp(p.x, maxX),
    y: clamp(p.y, maxY),
  });
  const point = saved && bound(saved);
  const place = (p: Point) => {
    const next = bound(p);
    setSaved(next);
    try { localStorage.setItem(key, JSON.stringify(next)); } catch { /* Keep the position for this session. */ }
  };
  const target = (event: PointerEvent<HTMLButtonElement>, current: Drag) => ({
    x: current.origin.x + event.clientX - current.start.x,
    y: current.origin.y + event.clientY - current.start.y,
  });
  const onPointerDown = (event: PointerEvent<HTMLButtonElement>) => {
    if (event.button !== 0 || !event.isPrimary) return;
    skipClick.current = false;
    drag.current = {
      pointer: event.pointerId, start: { x: event.clientX, y: event.clientY },
      origin: point ?? initial(), saved, moved: false,
    };
    event.currentTarget.setPointerCapture(event.pointerId);
  };
  const onPointerMove = (event: PointerEvent<HTMLButtonElement>) => {
    const current = drag.current;
    if (!current || event.pointerId !== current.pointer) return;
    if (!current.moved && Math.hypot(event.clientX - current.start.x, event.clientY - current.start.y) < 5) return;
    current.moved = true;
    setMoving(true);
    setSaved(bound(target(event, current)));
  };
  const onPointerUp = (event: PointerEvent<HTMLButtonElement>) => {
    const current = drag.current;
    if (!current || event.pointerId !== current.pointer) return;
    drag.current = null;
    setMoving(false);
    if (current.moved) {
      skipClick.current = true;
      place(target(event, current));
    }
  };
  const onPointerCancel = () => {
    if (drag.current?.moved) setSaved(drag.current.saved);
    drag.current = null;
    setMoving(false);
  };
  const onKeyDown = (event: React.KeyboardEvent<HTMLButtonElement>) => {
    const steps: Record<string, Point> = {
      ArrowLeft: { x: -12, y: 0 }, ArrowRight: { x: 12, y: 0 },
      ArrowUp: { x: 0, y: -12 }, ArrowDown: { x: 0, y: 12 },
    };
    const delta = steps[event.key];
    if (!delta && event.key !== 'Home') return;
    event.preventDefault();
    event.stopPropagation();
    if (delta) {
      const origin = point ?? initial();
      place({ x: origin.x + delta.x, y: origin.y + delta.y });
    }
    else {
      setSaved(undefined);
      try { localStorage.removeItem(key); } catch { /* Storage is optional. */ }
    }
  };
  return {
    point, moving,
    handlers: { onPointerDown, onPointerMove, onPointerUp, onPointerCancel, onKeyDown },
    click: (event: React.MouseEvent<HTMLButtonElement>, toggle: () => void) => {
      if (!skipClick.current || event.detail === 0) toggle();
      skipClick.current = false;
    },
  };
}

export function useLauncherPosition(rightOffset: number) {
  const button = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLElement>(null);
  const [size, setSize] = useState({ width: 146, height: 36, viewportWidth: window.innerWidth, viewportHeight: window.innerHeight });
  useLayoutEffect(() => {
    const target = button.current!;
    const measure = () => {
      const { width, height } = target.getBoundingClientRect();
      if (width && height) setSize({ width, height, viewportWidth: window.innerWidth, viewportHeight: window.innerHeight });
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(target);
    window.addEventListener('resize', measure);
    return () => {
      window.removeEventListener('resize', measure);
      observer.disconnect();
    };
  }, []);

  const { width, height, viewportWidth, viewportHeight } = size;
  const initial = () => ({
    x: clamp(viewportWidth - width - rightOffset, viewportWidth - width),
    y: viewportHeight - height - edge,
  });
  const launcher = usePosition(launcherKey, viewportWidth - width, viewportHeight - height, initial);
  const point = launcher.point ?? initial();
  const panelWidth = Math.min(390, viewportWidth - 2 * edge);
  const panelHeight = Math.min(540, viewportHeight - 96);
  const windowPosition = usePosition(panelKey, viewportWidth - panelWidth, viewportHeight - panelHeight, () => {
    const rect = panel.current!.getBoundingClientRect();
    return { x: rect.left, y: rect.top };
  });
  const above = point.y >= viewportHeight - point.y - height;
  const panelLeft = clamp(point.x + width - panelWidth, viewportWidth - panelWidth);
  const rootStyle: CSSProperties = { left: point.x, top: point.y, bottom: 'auto' };
  const panelStyle: CSSProperties = windowPosition.point
    ? { position: 'fixed', left: windowPosition.point.x, top: windowPosition.point.y }
    : {
        position: 'absolute', left: panelLeft - point.x,
        ...(above ? { bottom: height + gap } : { top: height + gap }),
        maxHeight: Math.max(100, (above ? point.y : viewportHeight - point.y - height) - edge - gap),
      };
  return { ...launcher, button, panel, rootStyle, panelStyle, panelHandlers: windowPosition.handlers, panelMoving: windowPosition.moving };
}
