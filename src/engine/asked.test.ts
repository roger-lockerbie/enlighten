/** U-engine: the order changes were asked for in, and what ends one that waits. */
import { describe, expect, it } from 'vitest';
import { Asked, touches } from './asked.ts';

describe('what was asked for since', () => {
  it('is nothing until a later change reaches the same light', () => {
    const a = new Asked();
    const mine = a.note([1]);
    expect(a.since(mine, [1])).toBeUndefined();
    a.note([0]);
    expect(a.since(mine, [1])).toBeUndefined();
    a.note([1]);
    expect(a.since(mine, [1])).toBe('newer');
    expect(a.since(a.place, [1])).toBeUndefined();
  });

  it('takes a change to all as one to each', () => {
    const a = new Asked();
    const mine = a.note([1]);
    a.note('all');
    expect(a.since(mine, [1])).toBe('newer');
    expect(a.since(mine, [7])).toBe('newer');
    expect(a.since(mine, 'all')).toBe('newer');
  });

  it('keeps a change to several lights until each has a newer one', () => {
    const a = new Asked();
    const two = a.note([0, 1]);
    a.note([0]);
    expect(a.since(two, [0, 1])).toBeUndefined();
    // Which lights there are is not known here, so one light is never all of them.
    expect(a.since(two, 'all')).toBeUndefined();
    a.note([1]);
    expect(a.since(two, [0, 1])).toBe('newer');
  });

  it('gives a change up when any of its lights is switched off', () => {
    const a = new Asked();
    const two = a.note([0, 1]);
    const all = a.note('all');
    a.note([0], true);
    expect(a.since(two, [0, 1])).toBe('off');
    expect(a.since(all, 'all')).toBe('off');
    expect(a.since(two, [1])).toBe('newer');
    a.note('all', true);
    expect(a.since(all, [1])).toBe('off');
  });

  it('gives everything up at a stop', () => {
    const a = new Asked();
    const mine = a.note([1]);
    a.note([1]);
    a.stop();
    expect(a.since(mine, [1])).toBe('stopped');
    expect(a.since(mine, [])).toBe('stopped');
    // Switched off says more than stopped.
    a.note([1], true);
    expect(a.since(mine, [1])).toBe('off');
    expect(a.since(a.note([1]), [1])).toBeUndefined();
  });

  it('has nothing newer for a change that reaches no light', () => {
    const a = new Asked();
    const none = a.note([]);
    a.note('all');
    expect(a.since(none, [])).toBeUndefined();
  });
});

it('touches a light by its address, or every light', () => {
  expect(touches('all', 3)).toBe(true);
  expect(touches([1, 3], 3)).toBe(true);
  expect(touches([1], 3)).toBe(false);
});
