/**
 * Χειμωνιάτικο χιόνι πάνω από όλο το παράθυρο και τη σκακιέρα σε ένα μόνο ελαφρύ `<canvas>`
 * (3 προ-σχεδιασμένα sprites, ~30fps, αυτόματη παύση σε ανενεργό tab και άμεση αποδέσμευση GPU buffer
 * στο unmount — αντί για 30 ξεχωριστά `will-change: transform` DOM compositor layers).
 * Σταματά αυτόματα όταν ο χρήστης έχει ενεργό `prefers-reduced-motion`.
 */
import { memo, useEffect, useRef } from 'react';

interface Flake {
  layer: 0 | 1 | 2;
  /** οριζόντια θέση ως ποσοστό πλάτους (0..1) */
  xFrac: number;
  /** αρχική φάση στον κύκλο πτώσης (0..1) */
  phase: number;
  /** διάρκεια πλήρους πτώσης σε ms */
  durMs: number;
  /** οριζόντια ταλάντωση σε px */
  drift: number;
}

const LAYER_SPEC: readonly { size: number; opacity: number }[] = [
  { size: 3.5, opacity: 0.56 },
  { size: 5.2, opacity: 0.78 },
  { size: 7, opacity: 0.94 },
];

/**
 * 42 ντετερμινιστικές στρογγυλές νιφάδες σε 3 βάθη (μακρινές, μεσαίες, κοντινές):
 * 30 ισόποσα σε όλο το πλάτος + 12 επιπλέον γύρω και πάνω από τη σκακιέρα (4%–52%).
 */
const FLAKES: readonly Flake[] = [
  ...Array.from({ length: 30 }, (_, i) => {
    const layer = (i % 3) as 0 | 1 | 2;
    const rank = Math.floor(i / 3); // 0..9
    const slot = (rank * 3 + layer * 4) % 10;
    const jitter = ((layer * 2.9 + ((rank * 7) % 5) * 1.4) % 7.2) + 0.8;
    const xFrac = Number((2 + slot * 9.5 + jitter).toFixed(1)) / 100;
    const durSec = (layer === 0 ? 20 : layer === 1 ? 15 : 11) + ((rank * 3 + layer) % 5);
    const phase = ((rank * 3.7 + layer * 5.3) % durSec) / durSec;
    const drift = ((rank + layer) % 2 === 0 ? 1 : -1) * (18 + ((i * 13) % 28));
    return { layer, xFrac, phase, durMs: durSec * 1000, drift };
  }),
  ...Array.from({ length: 12 }, (_, i) => {
    const layer = (i % 3) as 0 | 1 | 2;
    const rank = Math.floor(i / 3); // 0..3
    const slot = (rank * 3 + layer) % 4;
    const jitter = ((layer * 3.1 + rank * 2.3) % 8.5) + 1.2;
    const xFrac = Number((4 + slot * 11.5 + jitter).toFixed(1)) / 100;
    const durSec = (layer === 0 ? 19 : layer === 1 ? 14 : 11) + ((rank * 2 + layer + 1) % 4);
    const phase = ((rank * 4.1 + layer * 6.7 + 1.9) % durSec) / durSec;
    const drift = ((rank + layer) % 2 === 0 ? -1 : 1) * (14 + ((i * 11) % 22));
    return { layer, xFrac, phase, durMs: durSec * 1000, drift };
  }),
];

const FRAME_MS = 1000 / 30;

function makeFlakeSprite(size: number, opacity: number): HTMLCanvasElement {
  const dim = Math.ceil(size) + 2;
  const c = document.createElement('canvas');
  c.width = dim;
  c.height = dim;
  const ctx = c.getContext('2d');
  if (!ctx) return c;
  const r = size / 2;
  const cx = dim / 2;
  const cy = dim / 2;
  const g = ctx.createRadialGradient(cx, cy, 0, cx, cy, r);
  g.addColorStop(0, '#ffffff');
  g.addColorStop(0.54, '#f1faff');
  g.addColorStop(0.76, 'rgba(16, 42, 58, 0.28)');
  g.addColorStop(1, 'rgba(220, 242, 250, 0)');
  ctx.globalAlpha = opacity;
  ctx.fillStyle = g;
  ctx.beginPath();
  ctx.arc(cx, cy, r, 0, Math.PI * 2);
  ctx.fill();
  return c;
}

export const SnowOverlay = memo(function SnowOverlay() {
  const ref = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)');
    if (reduced?.matches) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const sprites = LAYER_SPEC.map((s) => makeFlakeSprite(s.size, s.opacity));
    let w = 0;
    let h = 0;
    const resize = () => {
      const nextW = Math.max(1, Math.round(canvas.clientWidth));
      const nextH = Math.max(1, Math.round(canvas.clientHeight));
      if (nextW !== w || nextH !== h) {
        w = nextW;
        h = nextH;
        canvas.width = w;
        canvas.height = h;
      }
    };
    resize();

    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(resize) : null;
    ro?.observe(canvas);

    let raf = 0;
    let lastDraw = 0;
    const draw = (now: number) => {
      raf = 0;
      if (document.hidden || reduced?.matches) return;
      if (lastDraw && now - lastDraw < FRAME_MS) {
        raf = requestAnimationFrame(draw);
        return;
      }
      lastDraw = now;
      if (w > 0 && h > 0) {
        ctx.clearRect(0, 0, w, h);
        const spanY = h * 1.06 + 18;
        for (let i = 0; i < FLAKES.length; i++) {
          const f = FLAKES[i];
          const p = (f.phase + now / f.durMs) % 1;
          const sp = sprites[f.layer];
          // ομαλή πλευρική κίνηση (0 → +drift → 0), όπως το παλιό keyframe 0%/50%/100%
          const dx = Math.sin(p * Math.PI) * f.drift;
          const x = f.xFrac * w + dx - sp.width / 2;
          const y = -18 + p * spanY - sp.height / 2;
          ctx.drawImage(sp, x, y);
        }
      }
      raf = requestAnimationFrame(draw);
    };

    const start = () => {
      if (!raf && !document.hidden && !reduced?.matches) {
        lastDraw = 0;
        raf = requestAnimationFrame(draw);
      }
    };
    const stop = () => {
      if (raf) {
        cancelAnimationFrame(raf);
        raf = 0;
      }
    };
    const onVis = () => (document.hidden ? stop() : start());
    const onMotion = () => {
      if (reduced?.matches) {
        stop();
        ctx.clearRect(0, 0, w, h);
      } else {
        start();
      }
    };

    document.addEventListener('visibilitychange', onVis);
    reduced?.addEventListener?.('change', onMotion);
    start();

    return () => {
      stop();
      ro?.disconnect();
      document.removeEventListener('visibilitychange', onVis);
      reduced?.removeEventListener?.('change', onMotion);
      // άμεση απελευθέρωση GPU/canvas buffer όταν κλείνει το χιόνι ή αλλάζει το θέμα
      canvas.width = 0;
      canvas.height = 0;
      for (const s of sprites) {
        s.width = 0;
        s.height = 0;
      }
    };
  }, []);

  return <canvas ref={ref} className="snow-layer" aria-hidden="true" />;
});
