/**
 * How long a change of light takes through a hasseb that carries about 6.3 frames a second, and that
 * nothing in the app adds to it (ADR 0028). Before Stage 12b a colour with its level took 4.6 s in C5.
 */
import { describe, expect, it } from 'vitest';
import { FakeHardware } from '../../tests/harness/hardware.ts';
import { simEngine } from '../../tests/harness/engine.ts';
import type { VirtualClock } from '../bus/clock.ts';
import { HASSEB_MEAN } from '../bus/timing.ts';
import { EFFECT_IDS, defaultParams } from '../design/effects.ts';
import type { Intent } from './engine.ts';
import type { TapeBType } from '../sim/settings.ts';
import { Simulator } from '../sim/simulator.ts';

async function bench(type: TapeBType) {
  const hwSim = Simulator.bench({ tapeB: type, at: 0 });
  let hw: FakeHardware | undefined;
  const b = simEngine({
    tapeB: type,
    make: (clock: VirtualClock) => {
      hw = new FakeHardware(hwSim, clock, HASSEB_MEAN);
      return hw;
    },
  });
  if (hw === undefined) throw new Error('no hardware');
  hw.engine = b.engine;
  await b.settle();
  await b.drive(b.engine.setTarget('hardware', 'ui'));
  await b.settle(400_000);
  /** The time from asking to the last answer, and the frames it took. */
  const timed = async (job: () => Promise<{ ok: boolean }>) => {
    const at = b.clock.now();
    const frames = hw?.frames() ?? 0;
    expect((await b.drive(job())).ok).toBe(true);
    return { ms: b.clock.now() - at, frames: (hw?.frames() ?? 0) - frames };
  };
  return { ...b, hw, hwSim, timed };
}

const FULL = 255;
type Step = Omit<Extract<Intent, { kind: 'apply' }>, 'kind' | 'address'>;
/** From off to a colour, to a colour at the same level, to a dimmer one, and to a white. */
const STEPS: readonly Step[] = [
  { arc: 170, channels: [254, 90, 0, 0, 0, FULL] },
  { arc: 170, channels: [0, 60, 254, 0, 0, FULL] },
  { arc: 120, channels: [200, 0, 160, 0, 0, FULL] },
  { arc: 150, mirek: 300 },
  { arc: 110, mirek: 200 },
  // Every output changes.
  { arc: 150, channels: [200, 90, 60, 120, 60, FULL] },
];

describe('through a hasseb at 160 ms a frame', () => {
  it.each([
    ['C5', 6, 1000],
    ['5C', 5, 810],
  ] as const)(
    'in %s a colour with its level takes at most %i frames and %i ms',
    async (type, frames, ms) => {
      const b = await bench(type);
      const out = [];
      for (const step of STEPS)
        out.push(
          await b.timed(() => b.engine.request({ kind: 'apply', address: 1, ...step }, 'ui')),
        );
      expect(Math.max(...out.map((o) => o.frames))).toBe(frames);
      expect(Math.max(...out.map((o) => o.ms))).toBeLessThanOrEqual(ms);
      b.engine.dispose();
    },
  );

  it.each(['C5', '5C'] as const)('all ten effects run on both tapes in %s', async (type) => {
    const b = await bench(type);
    for (const id of EFFECT_IDS) {
      // A tint needs colours lit, a drift of colour temperature needs whites, and a sunrise the dark.
      const colours = id === 'hue-drift' || id === 'accent-tint';
      await b.drive(
        b.engine.request(
          colours
            ? { kind: 'apply', address: 1, arc: 150, channels: [254, 90, 0, 0, 0, FULL] }
            : { kind: 'apply', address: 1, arc: 150, mirek: 300 },
          'ui',
        ),
      );
      await b.drive(b.engine.request({ kind: 'apply', address: 0, arc: 150, mirek: 300 }, 'ui'));
      if (id === 'sunrise')
        for (const address of [0, 1])
          await b.drive(b.engine.request({ kind: 'apply', address, arc: 0 }, 'ui'));
      const effect = { name: id, type: id, params: defaultParams(id), targets: [0, 1] };
      const targets = id === 'hue-drift' || id === 'accent-tint' ? [1] : [0, 1];
      const def = { kind: 'effect', effect: { ...effect, targets } } as const;
      expect(await b.drive(b.engine.runDesign(def, 'ui')), id).toEqual({ ok: true });
      await b.clock.advance(40_000);
      if (b.engine.snapshot().run !== undefined) b.engine.stopRun();
      await b.settle();
      expect(b.engine.snapshot().lastRun?.outcome, id).not.toBe('refused');
    }
    b.engine.dispose();
  });
});
