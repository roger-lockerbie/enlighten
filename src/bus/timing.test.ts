/** U-bus: timing figures and floors. */
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_TIMING,
  FLOOR_TIMING,
  HASSEB_MEAN,
  HASSEB_PACE,
  frameMs,
  planFrames,
  wireMs,
  withFloors,
} from './timing.ts';
import { VirtualClock } from './clock.ts';

const cmd = { sendTwice: false, expectReply: false };
const query = { sendTwice: false, expectReply: true };
const twice = { sendTwice: true, expectReply: false };

describe('bus timing (dali.md section 14)', () => {
  it('defaults to 31.2, 46.7 and 59.4 ms', () => {
    expect(frameMs(cmd, true, DEFAULT_TIMING)).toBeCloseTo(31.2, 6);
    expect(frameMs(query, true, DEFAULT_TIMING)).toBeCloseTo(46.7, 6);
    expect(frameMs(twice, true, DEFAULT_TIMING)).toBeCloseTo(59.4, 6);
  });
  it('never goes under 29.1, 42.1 and 56.7 ms, or 27.7 and 40.7 ms inside a transaction', () => {
    const t = withFloors({ settleFirstMs: 0, settleLaterMs: -5, replyMs: Number.NaN });
    expect(t).toEqual(FLOOR_TIMING);
    expect(frameMs(cmd, true, t)).toBeGreaterThanOrEqual(29.1);
    expect(frameMs(query, true, t)).toBeGreaterThanOrEqual(42.1);
    expect(frameMs(twice, true, t)).toBeGreaterThanOrEqual(56.7);
    expect(frameMs(cmd, false, t)).toBeGreaterThanOrEqual(27.7);
    expect(frameMs(query, false, t)).toBeGreaterThanOrEqual(40.7);
  });
  it('keeps slower settings', () => {
    expect(withFloors({ settleFirstMs: 40 }).settleFirstMs).toBe(40);
  });
});

describe('VirtualClock', () => {
  it('runs tasks in time order and only when advanced', async () => {
    const c = new VirtualClock(100);
    const seen: string[] = [];
    c.at(300, () => seen.push(`b${String(c.now())}`));
    c.at(200, () => {
      seen.push(`a${String(c.now())}`);
      c.at(250, () => seen.push(`c${String(c.now())}`));
    });
    const cancel = c.at(260, () => seen.push('x'));
    cancel();
    c.at(50, () => seen.push(`past${String(c.now())}`));
    expect(c.pending()).toBe(3);
    await c.advance(150);
    expect(seen).toEqual(['past100', 'a200', 'c250']);
    expect(c.now()).toBe(250);
    await c.runAll();
    expect(seen).toEqual(['past100', 'a200', 'c250', 'b300']);
    expect(c.next()).toBeUndefined();
  });
  it('lets promise callbacks run between tasks', async () => {
    const c = new VirtualClock();
    const seen: number[] = [];
    const wait = (ms: number) =>
      new Promise<void>((r) => {
        c.at(c.now() + ms, r);
      });
    void (async () => {
      await wait(10);
      seen.push(c.now());
      await wait(10);
      seen.push(c.now());
    })();
    await c.runAll();
    expect(seen).toEqual([10, 20]);
  });
});

describe('send-twice inside a transaction (dali.md section 14)', () => {
  it('is never under 56.7 ms, even after another frame of the same transaction', () => {
    expect(frameMs(twice, false, FLOOR_TIMING)).toBeGreaterThanOrEqual(56.7);
    expect(frameMs(twice, false, DEFAULT_TIMING)).toBeCloseTo(59.4, 6);
  });
});

describe("a transport's own pace (ADR 0026)", () => {
  const paced = { ...DEFAULT_TIMING, ...HASSEB_PACE };
  const plain = { sendTwice: false, expectReply: false };
  it('a frame keeps the bus for at least the pace, a pair for at least the pair pace', () => {
    expect(wireMs(plain, paced)).toBe(120);
    expect(wireMs({ sendTwice: false, expectReply: true }, paced)).toBe(120);
    expect(wireMs(twice, paced)).toBe(290);
    // Without a pace nothing changes.
    expect(wireMs(plain, DEFAULT_TIMING)).toBeCloseTo(14.2, 6);
  });
  it('is under what the hasseb was measured at, so a prediction is never late', () => {
    expect(HASSEB_PACE.frameMinMs).toBeLessThan(121);
    expect(HASSEB_PACE.twiceMinMs).toBeLessThan(294);
  });
  it('prices a plan at the mean the hasseb was measured at: 160 ms a frame, 320 ms a pair', () => {
    const mean = withFloors(HASSEB_MEAN);
    expect(Math.abs(frameMs(plain, true, mean) - 160)).toBeLessThan(5);
    expect(Math.abs(frameMs(plain, false, mean) - 160)).toBeLessThan(5);
    expect(Math.abs(frameMs(twice, false, mean) - 320)).toBeLessThan(5);
  });
  it('spaces later frames of a plan and leaves the first where it was', () => {
    const at = planFrames([plain, plain, twice], 0, paced);
    const bare = planFrames([plain, plain, twice], 0, DEFAULT_TIMING);
    expect(at[0]?.deliverAt).toBe(bare[0]?.deliverAt);
    expect((at[1]?.wireStart ?? 0) - (at[0]?.wireStart ?? 0)).toBeCloseTo(120 + 14, 6);
    expect((at[2]?.end ?? 0) - (at[2]?.wireStart ?? 0)).toBe(290);
  });
  it('survives the floors, and a pace that is not a number is dropped', () => {
    expect(withFloors(paced)).toEqual(paced);
    expect(withFloors({ frameMinMs: Number.NaN, twiceMinMs: -5 })).toEqual({
      ...DEFAULT_TIMING,
      twiceMinMs: 0,
    });
    expect(withFloors({})).toEqual(DEFAULT_TIMING);
  });
});
