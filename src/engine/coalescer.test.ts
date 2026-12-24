/** U-engine: the live-control coalescer keeps the newest value per key and waits for the bus. */
import { describe, expect, it } from 'vitest';
import { VirtualClock } from '../bus/clock.ts';
import { Coalescer, type CoalescedResult } from './coalescer.ts';

function setup(answer: (v: number) => CoalescedResult = () => ({ ok: true })) {
  const clock = new VirtualClock(0);
  const sent: [string, number, number][] = [];
  const c = new Coalescer<number>(clock, (key, v) => {
    sent.push([key, v, clock.now()]);
    // Each send takes 30 ms, as a frame on the bus does.
    return new Promise((resolve) => {
      clock.at(clock.now() + 30, () => {
        resolve(answer(v));
      });
    });
  });
  return { clock, c, sent };
}

describe('Coalescer', () => {
  it('sends the first value at once and only the newest after it', async () => {
    const { clock, c, sent } = setup();
    for (const v of [1, 2, 3, 4]) c.set('a', v);
    expect(c.waiting()).toBe(1);
    await clock.advance(100);
    expect(sent.map((s) => s[1])).toEqual([1, 4]);
    expect(c.waiting()).toBe(0);
  });

  it('keeps keys apart', async () => {
    const { clock, c, sent } = setup();
    c.set('a', 1);
    c.set('b', 2);
    await clock.advance(100);
    expect(sent.map((s) => [s[0], s[1]])).toEqual([
      ['a', 1],
      ['b', 2],
    ]);
  });

  it('retries a refused value at its retry time, unless a newer one came', async () => {
    let refuse = true;
    const { clock, c, sent } = setup(() => (refuse ? { ok: false, retryAt: 500 } : { ok: true }));
    c.set('a', 7);
    await clock.advance(100);
    refuse = false;
    await clock.advance(1000);
    expect(sent.map((s) => [s[1], s[2]])).toEqual([
      [7, 0],
      [7, 500],
    ]);
    refuse = true;
    c.set('a', 8);
    await clock.advance(10);
    c.set('a', 9);
    refuse = false;
    await clock.advance(1000);
    expect(sent.slice(2).map((s) => s[1])).toEqual([8, 9]);
  });

  it('tries a newer value at once while an older one waits', async () => {
    // The governor holds what would light the lamp, and never holds 0.
    const { clock, c, sent } = setup((v) => (v === 0 ? { ok: true } : { ok: false, retryAt: 900 }));
    c.set('a', 200);
    await clock.advance(100);
    c.set('a', 0);
    await clock.advance(10);
    expect(sent).toEqual([
      ['a', 200, 0],
      ['a', 0, 100],
    ]);
    // One that came while the refusal was on its way does not wait either.
    c.set('b', 200);
    await clock.advance(10);
    c.set('b', 0);
    await clock.advance(30);
    expect(sent.slice(2).map((s) => [s[1], s[2]])).toEqual([
      [200, 110],
      [0, 140],
    ]);
    // Nothing is left to go at the older values' time.
    await clock.advance(2000);
    expect(sent).toHaveLength(4);
  });

  it('drops a value refused with no retry time', async () => {
    const { clock, c, sent } = setup(() => ({ ok: false }));
    c.set('a', 1);
    await clock.advance(1000);
    expect(sent).toHaveLength(1);
    expect(c.waiting()).toBe(0);
  });

  it('cancel drops what is waiting, and a late answer changes nothing', async () => {
    const { clock, c, sent } = setup(() => ({ ok: false, retryAt: 200 }));
    c.set('a', 1);
    c.set('a', 2);
    c.cancel();
    await clock.advance(1000);
    expect(sent.map((s) => s[1])).toEqual([1]);
    c.set('b', 3);
    // Cancel while the send is on the bus: its refusal arrives after, and is ignored.
    await clock.advance(20);
    c.cancel();
    await clock.advance(1000);
    expect(sent.map((s) => s[1])).toEqual([1, 3]);
  });
});

describe('Coalescer.drop', () => {
  it('forgets what waits for a key, and leaves the others', async () => {
    const { clock, c, sent } = setup();
    for (const v of [1, 2]) c.set('a', v);
    for (const v of [5, 6]) c.set('b', v);
    expect(c.drop((k) => k !== 'b')).toEqual([['a', 2]]);
    expect(c.has('a')).toBe(false);
    expect(c.has('b')).toBe(true);
    await clock.advance(200);
    expect(sent.map((s) => [s[0], s[1]])).toEqual([
      ['a', 1],
      ['b', 5],
      ['b', 6],
    ]);
  });

  it('does not try a refused value again, and takes a new one', async () => {
    let refuse = true;
    const { clock, c, sent } = setup(() => (refuse ? { ok: false, retryAt: 500 } : { ok: true }));
    c.set('a', 7);
    await clock.advance(100);
    c.drop(() => true);
    refuse = false;
    await clock.advance(1000);
    expect(sent.map((s) => s[1])).toEqual([7]);
    c.set('a', 8);
    await clock.advance(100);
    expect(sent.map((s) => s[1])).toEqual([7, 8]);
  });
});
