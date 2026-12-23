/**
 * P-five (ADR 0029): tape B gives the same light in 5C as in C5 for anything C5 can show, and five
 * outputs never add up to more than the ceiling.
 */
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { short } from '../../src/dali/address.ts';
import { arcToFraction, STEP_RATIO } from '../../src/dali/curve.ts';
import { framesForAll, rgbwafCommands, tcCommands } from '../../src/dali/sequences.ts';
import {
  levelCommands,
  levelsFor,
  lightFrom,
  onOneSide,
  settleColour,
} from '../../src/design/fitting.ts';
import type { LookColour } from '../../src/design/look.ts';
import { DEFAULT_OUTPUTS_5C, type OutputOrder } from '../../src/sim/profile.ts';
import { Simulator } from '../../src/sim/simulator.ts';
import '../harness/seed.ts';

const RUNS = { numRuns: 4 * Number(process.env['PROP_RUNS'] ?? 25) };

const arc = fc.integer({ min: 1, max: 254 });
const mirek = fc.integer({ min: 160, max: 400 });
const channel = fc.integer({ min: 0, max: 254 });
const order = fc
  .shuffledSubarray([...DEFAULT_OUTPUTS_5C], { minLength: 5, maxLength: 5 })
  .map((o) => o as unknown as OutputOrder);
const white = mirek.map((m): LookColour => ({ kind: 'tc', mirek: m }));
const colour = fc
  .tuple(channel, channel, channel)
  .map(([r, g, b]): LookColour => ({ kind: 'rgbwaf', channels: [r, g, b, 0, 0, 0] }));
const mixed = fc
  .tuple(channel, channel, channel, channel, channel)
  .map((c): LookColour => ({ kind: 'rgbwaf', channels: [...c, 0] }));

/** What each terminal of tape B gives once some commands have run and every fade has ended. */
function shown(sim: Simulator, commands: Parameters<typeof framesForAll>[0]): number[] {
  let at = 0;
  for (const f of framesForAll(commands)) {
    sim.send(f, (at += 20));
    if (f.sendTwice) sim.send(f, (at += 20));
  }
  const out = [0, 0, 0, 0, 0];
  for (const u of sim.unitsOf('B'))
    u.gear.outputAt(at + 1e6).terminals.forEach((v, i) => {
      out[i] = (out[i] ?? 0) + v;
    });
  return out;
}

/** Within the rounding of one level, or of level 1, which is the least an output can give. */
const near = (a: number, b: number): boolean =>
  Math.abs(a - b) <= Math.max(a, b) * (STEP_RATIO - 1) * 0.75 + arcToFraction(1);

describe('P-five: tape B in 5C and in C5', () => {
  it('gives the same light on every terminal for any white or colour', () => {
    fc.assert(
      fc.property(arc, fc.oneof(white, colour), (level, c) => {
        const five = Simulator.bench({ tapeB: '5C' });
        const one = Simulator.bench({ tapeB: 'C5' });
        const f = { address: 1, outputs: [1, 2, 3, 4, 5], order: DEFAULT_OUTPUTS_5C };
        const { levels, lowered } = levelsFor(f.order, { arc: level, colour: c });
        // Over full output together, 5C is scaled down. In C5 the governor lowers the level for it.
        fc.pre(!lowered);
        const a = shown(five, levelCommands(f, levels));
        const b = shown(one, [
          ...(c.kind === 'tc'
            ? tcCommands(short(1), c.mirek, true)
            : c.kind === 'rgbwaf'
              ? rgbwafCommands(short(1), c.channels, true, 3)
              : []),
          { id: 'DAPC', address: short(1), value: level },
        ]);
        a.forEach((v, i) => {
          expect(
            near(v, b[i] ?? -1),
            `terminal ${String(i)}: 5C ${String(v)}, C5 ${String(b[i])}`,
          ).toBe(true);
        });
      }),
      RUNS,
    );
  });

  it('keeps the outputs together under the ceiling, and the light on', () => {
    fc.assert(
      fc.property(order, arc, fc.oneof(white, mixed), arc, (o, level, c, ceiling) => {
        const { levels } = levelsFor(o, { arc: level, colour: c }, ceiling);
        const sum = levels.reduce((s, v) => s + arcToFraction(v), 0);
        // Each output rounds to its nearest level, so the sum can pass by half a step, and a light
        // at the bottom of the range has no lower level to go to.
        expect(sum).toBeLessThanOrEqual(
          arcToFraction(ceiling) * Math.sqrt(STEP_RATIO) + 5 * arcToFraction(1),
        );
        for (const v of levels) expect(v).toBeLessThanOrEqual(ceiling);
        const lit = c.kind === 'tc' || (c.kind === 'rgbwaf' && c.channels.some((v) => v > 0));
        expect(levels.some((v) => v > 0)).toBe(lit);
      }),
      RUNS,
    );
  });

  it('reads back as a light that gives the same levels', () => {
    fc.assert(
      fc.property(order, arc, fc.oneof(white, mixed), (o, level, c) => {
        const { levels } = levelsFor(o, { arc: level, colour: c });
        const again = levelsFor(o, lightFrom(o, levels)).levels;
        // A channel is said in 254 parts, which is coarser than the lowest levels are.
        again.forEach((v, i) => {
          const was = arcToFraction(levels[i] ?? 0);
          expect(Math.abs(arcToFraction(v) - was)).toBeLessThan(was * 0.03 + 1 / 254);
        });
      }),
      RUNS,
    );
  });

  it('says every channel once a colour is settled, and C5 gets one side only', () => {
    const any = fc
      .tuple(...Array.from({ length: 6 }, () => fc.integer({ min: 0, max: 255 })))
      .map((c): LookColour => ({
        kind: 'rgbwaf',
        channels: c as [number, number, number, number, number, number],
      }));
    fc.assert(
      fc.property(arc, fc.oneof(white, any), fc.oneof(white, any), (level, a, b) => {
        const s = settleColour(a, b);
        if (s.kind === 'rgbwaf')
          for (const [i, v] of s.channels.entries())
            if (b.kind === 'rgbwaf' && b.channels[i] !== 255) expect(v).toBe(b.channels[i]);
            else expect(v).toBeLessThan(255);
        const one = onOneSide({ arc: level, colour: s });
        expect(one.arc).toBeGreaterThanOrEqual(1);
        expect(one.arc).toBeLessThanOrEqual(254);
        if (one.colour.kind === 'rgbwaf')
          for (const v of one.colour.channels.slice(3, 5)) expect([0, 255]).toContain(v);
      }),
      RUNS,
    );
  });
});
