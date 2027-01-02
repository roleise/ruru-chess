import { describe, expect, it, vi } from 'vitest';

// (the store of the page looks at the address and calls the server as soon as it loads)
vi.stubGlobal('location', { hash: '', origin: 'http://127.0.0.1' });
vi.stubGlobal('window', { dispatchEvent: () => true, addEventListener: () => {} });
vi.stubGlobal('document', { documentElement: {} });
vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {}, removeItem: () => {} });
vi.stubGlobal('WebSocket', class { addEventListener() {} });
vi.stubGlobal('fetch', async () => new Response('{}'));
const { tipSpot } = await import('../src/web/components/Guide.tsx');

const box = (left: number, top: number, width: number, height: number) => ({ left, top, right: left + width, bottom: top + height });

describe('the tips of the tour stay on the screen', () => {
  const view = { width: 1366, height: 650 };
  it('below the target, above it when there is no room, and on it when it is as tall as the window', () => {
    expect(tipSpot(box(600, 60, 100, 40), 200, view)).toEqual({ side: 'below', left: 490, top: 112, arrow: 160 });
    expect(tipSpot(box(600, 500, 100, 40), 200, view)).toMatchObject({ side: 'above', top: 288 });
    expect(tipSpot(box(91, 70, 1184, 2000), 245, view)).toMatchObject({ side: 'over', top: 389 });
  });

  it('for every target on the screen the whole tip can be seen, with its arrow', () => {
    for (const w of [900, 1366, 2560])
      for (const h of [420, 650, 1400])
        for (const height of [150, 260, 400])
          for (const x of [-50, 0, 300, w - 30])
            for (const y of [-900, 0, 60, 200, h - 40])
              for (const size of [[40, 30], [700, 300], [w, 3 * h]] as const) {
                if (y + size[1] <= 0) continue;
                const s = tipSpot(box(x, y, size[0], size[1]), height, { width: w, height: h });
                const at = JSON.stringify({ w, h, height, x, y, size, s });
                expect(s.left >= 8 && s.left + 320 <= w - 8 && s.top >= 8 && s.top + height <= h, at).toBe(true);
                expect(s.arrow >= 18 && s.arrow <= 302, at).toBe(true);
              }
  });
});
