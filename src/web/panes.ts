/**
 * Panes one under the other, with a divider between them. A divider that moves takes the room from the pane it moves into,
 * and when that one is at its least, from the next one behind it.
 * `sizes`, `least`: of every pane, from the top. `divider`: the one below the pane with this number. `by`: pixels down.
 */
export function moveDivider(sizes: readonly number[], least: readonly number[], divider: number, by: number): number[] {
  const out = [...sizes];
  const step = by > 0 ? 1 : -1;
  const grows = by > 0 ? divider : divider + 1;
  let left = Math.abs(by);
  for (let i = by > 0 ? divider + 1 : divider; left > 0 && i >= 0 && i < out.length; i += step) {
    const gives = Math.min(left, Math.max(0, out[i] - least[i]));
    out[i] -= gives;
    out[grows] += gives;
    left -= gives;
  }
  return out;
}
