/**
 * How much one connection may send. A bucket that fills again with time: a hand on the arrow keys, a comment being
 * typed or the start of a video call never empty it, a program that sends without a stop does. Its connection then
 * closes, so that one person cannot use up the free quota of the day for everybody.
 *
 * Kept in memory only: a room that sleeps has nobody who floods it.
 */
export const FLOOD_CLOSE = 4408;

export class Flood {
  private left = new WeakMap<WebSocket, { n: number; at: number }>();
  private burst: number;
  private perSecond: number;

  constructor(burst: number, perSecond: number) {
    this.burst = burst;
    this.perSecond = perSecond;
  }

  /** false: too much, and the connection is closed. */
  ok(ws: WebSocket, cost = 1): boolean {
    const at = Date.now();
    const was = this.left.get(ws) ?? { n: this.burst, at };
    const n = Math.min(this.burst, was.n + ((at - was.at) / 1000) * this.perSecond) - cost;
    this.left.set(ws, { n, at });
    if (n >= 0) return true;
    ws.close(FLOOD_CLOSE, 'too many messages');
    return false;
  }
}
