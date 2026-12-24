/**
 * P-sim-5C: the five outputs of a driver in 5C, set to the levels one driver in C5 gives its own
 * outputs, light the tape the same way within one level step.
 */
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { short } from '../dali/address.ts';
import { arcToFraction, percentToArcNearest, STEP_RATIO } from '../dali/curve.ts';
import { rgbwafCommands, tcCommands } from '../dali/sequences.ts';
import { TERMINAL_ORDER, whiteShares } from './profile.ts';
import { Rig } from './rig.ts';
import { DEFAULT_SETUP, tapeBAddresses } from './settings.ts';
import { driverUnits, Simulator } from './simulator.ts';

const arc = fc.integer({ min: 1, max: 254 });
const channel = fc.integer({ min: 0, max: 254 });
const mirek = fc.integer({ min: 160, max: 400 });

/** What the whole of tape B puts out, terminal by terminal. */
function tapeB(r: Rig): number[] {
  const drives = r.sim.unitsOf('B').map((u) => u.gear.outputAt(r.t).terminals);
  return TERMINAL_ORDER.map((_, i) => drives.reduce((sum, d) => sum + (d[i] ?? 0), 0));
}

/** The light of five plain dimmers set to the nearest level to each share of full output. */
function fiveAt(shares: readonly number[]): number[] {
  const r = new Rig(Simulator.bench({ tapeB: '5C' }));
  tapeBAddresses('5C').forEach((address, i) => {
    r.to('DAPC', address, percentToArcNearest((shares[i] ?? 0) * 100));
  });
  return tapeB(r);
}

/** Within one level step, or for less than the lowest level gives, within the lowest level. */
function expectWithinAStep(five: readonly number[], one: readonly number[]): void {
  const lowest = arcToFraction(1);
  one.forEach((want, i) => {
    const got = five[i] ?? NaN;
    if (want === 0) expect(got).toBe(0);
    else if (want < lowest) expect(Math.abs(got - want)).toBeLessThanOrEqual(lowest);
    else {
      expect(got).toBeLessThanOrEqual(want * STEP_RATIO);
      expect(got).toBeGreaterThanOrEqual(want / STEP_RATIO);
    }
  });
}

describe('P-sim-5C', () => {
  it('five levels give the white that one level and a colour temperature give in C5', () => {
    fc.assert(
      fc.property(arc, mirek, (level, tc) => {
        const r = new Rig(Simulator.bench());
        r.run(tcCommands(short(1), tc));
        r.to('DAPC', 1, level);
        const { warm, cool } = whiteShares(tc);
        const full = arcToFraction(level);
        expectWithinAStep(fiveAt([0, 0, 0, full * warm, full * cool]), tapeB(r));
      }),
    );
  });

  it('five levels give the colour that one level and three channels give in C5', () => {
    fc.assert(
      fc.property(arc, channel, channel, channel, (level, red, green, blue) => {
        const r = new Rig(Simulator.bench());
        r.run(rgbwafCommands(short(1), [red, green, blue, 255, 255, 255]));
        r.to('DAPC', 1, level);
        const full = arcToFraction(level);
        const shares = [red, green, blue].map((c) => (full * c) / 254);
        expectWithinAStep(fiveAt([...shares, 0, 0]), tapeB(r));
      }),
    );
  });

  it('a level to one address changes that output and no other, at any first address', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 59 }),
        fc.integer({ min: 0, max: 4 }),
        arc,
        (base, output, level) => {
          const units = driverUnits({ unit: 'B', lightType: '5C', setup: DEFAULT_SETUP.B, base });
          const r = new Rig(new Simulator(units));
          r.to('DAPC', base + output, level);
          expect(tapeB(r)).toEqual(
            TERMINAL_ORDER.map((_, i) => (i === output ? arcToFraction(level) : 0)),
          );
        },
      ),
    );
  });

  it('the two whites always share one whole level', () => {
    fc.assert(
      fc.property(fc.double({ min: 0, max: 65_535, noNaN: true }), (tc) => {
        const { warm, cool } = whiteShares(tc);
        expect(warm + cool).toBe(1);
        expect(Math.min(warm, cool)).toBeGreaterThanOrEqual(0);
      }),
    );
  });
});
