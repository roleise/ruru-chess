/** Dividers between panes one under the other (engine, reference, moves). */
import { describe, expect, it } from 'vitest';
import { moveDivider } from '../src/web/panes.ts';

const LEAST = [84, 72, 120];

describe('moveDivider', () => {
  it('takes from the pane it moves into', () => {
    expect(moveDivider([160, 170, 200], LEAST, 1, -50)).toEqual([160, 120, 250]);
    expect(moveDivider([160, 170, 200], LEAST, 1, 50)).toEqual([160, 220, 150]);
    expect(moveDivider([160, 170, 200], LEAST, 0, 50)).toEqual([210, 120, 200]);
    expect(moveDivider([160, 170, 200], LEAST, 0, 0)).toEqual([160, 170, 200]);
  });

  it('and from the next one when that is at its least', () => {
    expect(moveDivider([160, 170, 200], LEAST, 1, -150)).toEqual([108, 72, 350]);
    expect(moveDivider([160, 170, 200], LEAST, 0, 150)).toEqual([310, 72, 148]);
  });

  it('stops when nothing is left to take', () => {
    expect(moveDivider([160, 170, 200], LEAST, 1, -999)).toEqual([84, 72, 374]);
    expect(moveDivider([160, 170, 200], LEAST, 0, 999)).toEqual([338, 72, 120]);
    expect(moveDivider([160, 170, 200], LEAST, 1, 999)).toEqual([160, 250, 120]);
  });

  it('leaves alone a pane that is already smaller than its least', () => {
    expect(moveDivider([58, 442], [84, 120], 0, -30)).toEqual([58, 442]);
    expect(moveDivider([58, 442], [84, 120], 0, 30)).toEqual([88, 412]);
  });
});
