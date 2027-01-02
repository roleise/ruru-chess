/** Pure pointer-to-board coordinate helper (reused by Board drag with cached DOMRect). */

export interface BoardRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

/** Convert client pointer coordinates to board units (0..8) and 0x88 square (-1 if outside). */
export function clientPointToSquare(
  clientX: number,
  clientY: number,
  rect: BoardRect,
  flipped: boolean,
): { sq: number; x: number; y: number } {
  if (!rect.width || !rect.height) return { sq: -1, x: -1, y: -1 };
  const x = ((clientX - rect.left) / rect.width) * 8;
  const y = ((clientY - rect.top) / rect.height) * 8;
  if (x < 0 || y < 0 || x >= 8 || y >= 8) return { sq: -1, x, y };
  const fx = Math.floor(x);
  const fy = Math.floor(y);
  const file = flipped ? 7 - fx : fx;
  const rank = flipped ? fy : 7 - fy;
  return { sq: rank * 16 + file, x, y };
}
