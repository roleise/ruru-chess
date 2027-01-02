/**
 * User-drawn shapes on a board that does not save them (puzzles, lessons): right-click circle,
 * right-drag arrow. Kept while the position stays; drawing the same shape again removes it, another color changes it.
 */
import { useCallback, useState } from 'react';
import type { Shape } from '../../core/game.ts';

const EMPTY_SHAPES: Shape[] = [];

export function useDrawnShapes(fen: string | undefined): { shapes: Shape[]; onShape: (s: Shape) => void; show: (fen: string, shapes: Shape[], keep: boolean) => void } {
  const [st, setSt] = useState<{ fen: string; list: Shape[] }>({ fen: '', list: EMPTY_SHAPES });
  const key = fen ?? '';
  const onShape = useCallback(
    (sh: Shape) =>
      setSt((d) => {
        const list = d.fen === key ? d.list : EMPTY_SHAPES;
        const i = list.findIndex((x) => x.from === sh.from && x.to === sh.to);
        const same = i >= 0 && list[i].color === sh.color;
        const next = [...list.filter((_, k) => k !== i), ...(same ? [] : [sh])];
        return { fen: key, list: next.length ? next : EMPTY_SHAPES };
      }),
    [key],
  );
  const show = useCallback((at: string, list: Shape[], keep: boolean) => setSt((d) => ({ fen: at, list: keep && d.fen === at ? [...d.list, ...list] : list })), []);
  return { shapes: key && st.fen === key ? st.list : EMPTY_SHAPES, onShape, show };
}
