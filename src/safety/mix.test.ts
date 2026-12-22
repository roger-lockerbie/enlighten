/** U-safety: the ceiling's measure and panic's two halves. */
import { describe, expect, it } from 'vitest';
import { short } from '../dali/address.ts';
import { framesForAll } from '../dali/sequences.ts';
import { Simulator } from '../sim/simulator.ts';
import { Governor } from './governor.ts';
import { maxArcForMix, measure, mixSum, WORST_FACTS } from './mix.ts';
import { panic, resume } from './panic.ts';

describe('the mix measure', () => {
  it('assumes Tc and all six channels when the gear has not said', () => {
    expect(WORST_FACTS).toEqual({ tc: true, channels: 6, together: true });
    expect(mixSum(WORST_FACTS, [])).toBe(7);
    expect(measure(0.5, WORST_FACTS, [])).toBe(3.5);
  });
  it('gear that reports Tc and channels both counts as its brighter side, not both', () => {
    // The DA5-L in C5: Tc beside three channels. Its whites or its colours light, never both.
    const c5 = { tc: true, channels: 3 };
    expect(mixSum(c5, [])).toBe(3);
    expect(mixSum(c5, [254, 0, 0])).toBe(1);
    expect(mixSum(c5, [0, 0, 0])).toBe(1);
    expect(mixSum(c5, [254, 254, 0])).toBe(2);
    expect(mixSum({ ...c5, together: true }, [])).toBe(4);
    // With the side in force known, it alone counts.
    expect(mixSum(c5, [254, 254, 254], 'tc')).toBe(1);
    expect(mixSum(c5, [254, 254, 0], 'rgbwaf')).toBe(2);
    expect(mixSum(c5, [], 'rgbwaf')).toBe(3);
    expect(measure(0.5, c5, [254, 254, 254], 'tc')).toBe(0.5);
    // The side means nothing for gear with one control, or for the worst case.
    expect(mixSum({ tc: false, channels: 3 }, [254, 254, 254], 'tc')).toBe(3);
    expect(mixSum(WORST_FACTS, [], 'tc')).toBe(7);
    // One control alone is as before.
    expect(mixSum({ tc: true, channels: 0 }, [])).toBe(1);
    expect(mixSum({ tc: false, channels: 3 }, [254, 127, 0])).toBeCloseTo(1.5, 6);
    expect(mixSum({ tc: false, channels: 0 }, [])).toBe(1);
  });
  it('a mix sum of one or less leaves the ceiling as it is', () => {
    for (const arc of [1, 85, 170, 220, 254]) {
      expect(maxArcForMix(arc, 1)).toBe(arc);
      expect(maxArcForMix(arc, 0.5)).toBe(arc);
      expect(maxArcForMix(arc, 0)).toBe(arc);
    }
    expect(maxArcForMix(220, 2)).toBeLessThan(220);
  });
});

describe('panic and resume', () => {
  it('panic latches the governor even before the scheduler finishes', async () => {
    const g = new Governor({ target: 'simulator', shadow: Simulator.bench() });
    let release: () => void = () => undefined;
    const done = panic({ panic: () => new Promise<void>((r) => (release = r)) }, g);
    expect(g.isLatched).toBe(true);
    const v = g.judge(
      { frames: framesForAll([{ id: 'OFF', address: short(0) }]), source: 'ui' },
      0,
    );
    expect(v.kind).toBe('refuse');
    release();
    await done;
    expect(resume(g, 'script').ok).toBe(false);
    expect(g.isLatched).toBe(true);
    expect(resume(g, 'ui').ok).toBe(true);
    expect(g.isLatched).toBe(false);
  });
});
