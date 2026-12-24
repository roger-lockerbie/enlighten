/** What a scan must not spoil while a person goes on working (Stage 12b, S12b-F2, S12b-F3, S12b-G2). */
import { describe, expect, it } from 'vitest';
import { short } from '../dali/address.ts';
import { benchA, benchB } from '../sim/profile.ts';
import { Simulator } from '../sim/simulator.ts';
import { simEngine } from '../../tests/harness/engine.ts';
import { FakeHardware } from '../../tests/harness/hardware.ts';
import type { VirtualClock } from '../bus/clock.ts';
import type { Command } from '../dali/codec.ts';

async function bench(target: 'hardware' | 'both') {
  const hwSim = Simulator.bench({ a: benchA({}), b: benchB({}), at: 0 });
  let hw: FakeHardware | undefined;
  const b = simEngine({
    make: (clock: VirtualClock) => {
      hw = new FakeHardware(hwSim, clock);
      return hw;
    },
  });
  if (hw === undefined) throw new Error('no hardware');
  const fake = hw;
  fake.engine = b.engine;
  await b.settle();
  await b.drive(b.engine.setTarget(target, 'ui'));
  await b.settle();
  const send = (id: string, n: number, value?: number) => {
    const cmd: Command = { id, address: short(n), ...(value === undefined ? {} : { value }) };
    return b.engine.request({ kind: 'commands', commands: [cmd] }, 'ui');
  };
  const gear = (n: number) => {
    const u = hwSim.byShortAddress(n);
    if (u === undefined) throw new Error(`no gear at ${String(n)}`);
    return u.gear;
  };
  const device = (n: number) => b.engine.snapshot().devices.find((d) => d.address === n);
  /** Wait until something is true, 20 ms at a time. */
  const until = async (what: () => boolean, most = 30_000) => {
    for (let t = 0; t < most && !what(); t += 20) await b.clock.advance(20);
    expect(what()).toBe(true);
  };
  const rescans = () => b.engine.snapshot().jobs.some((j) => j.kind === 'rescan');
  /** In Both, a level read back that is not what the app expects has the driver read again. */
  const mismatch = async (n: number) => {
    await b.drive(send('DAPC', n, 120));
    await b.clock.advance(1000);
    gear(n).applyFacts({ level: 90 }, b.clock.now());
    await until(rescans);
  };
  return { ...b, hw: fake, send, gear, device, until, rescans, mismatch };
}

describe('a scan while a person works', () => {
  it('leaves a level sent during it as it was asked for', async () => {
    for (const target of ['hardware', 'both'] as const) {
      const b = await bench(target);
      const scan = b.engine.rescan('ui');
      const scans = () => b.engine.snapshot().jobs.length > 0;
      await b.until(scans);
      let sent = 0;
      while (scans()) {
        const level = sent++ % 2 === 0 ? 220 : 219;
        await b.drive(b.send('DAPC', 0, level));
        expect(b.gear(0).finalLevel()).toBeGreaterThanOrEqual(219);
        await b.clock.advance(400);
      }
      await b.drive(scan);
      expect(sent).toBeGreaterThan(10);
      await b.drive(b.send('DAPC', 0, 220));
      expect(b.gear(0).finalLevel()).toBe(220);
      b.engine.dispose();
    }
  });

  it('in Both, leaves a level sent while one driver is read again as it was asked for', async () => {
    for (const wait of [0, 40, 100, 200, 400, 800]) {
      const b = await bench('both');
      await b.mismatch(0);
      await b.clock.advance(wait);
      await b.drive(b.send('DAPC', 0, 220));
      await b.clock.advance(3000);
      expect(b.gear(0).finalLevel()).toBe(220);
      b.engine.dispose();
    }
  });

  it('in Both, reads a driver again while the other one gets a stream of levels', async () => {
    const b = await bench('both');
    await b.mismatch(1);
    const read = () => b.device(1)?.modelled === true && !b.rescans();
    let ms = 0;
    for (; ms < 30_000 && !read(); ms += 400) {
      void b.send('DAPC', 0, 100 + ((ms / 400) % 40));
      await b.clock.advance(400);
    }
    // One scan is about 5 s on an idle bus. A second try would start 10 s after the first.
    expect(ms).toBeLessThan(10_000);
    b.engine.dispose();
  });

  it('keeps the stored colours when the safety profile is written during it', async () => {
    for (const target of ['hardware', 'both'] as const)
      for (const wait of [0, 40, 100, 200, 400, 800]) {
        const b = await bench(target);
        let scan: Promise<unknown> = Promise.resolve();
        if (target === 'both') await b.mismatch(0);
        else {
          const mark = b.hw.inner.log.length;
          scan = b.engine.rescan('ui');
          await b.until(() => b.hw.inner.log.length > mark);
        }
        await b.clock.advance(wait);
        await b.drive(b.engine.reapplyProfile('ui'));
        await b.drive(scan);
        await b.settle();
        const s = b.gear(0).snapshot();
        expect([target, wait, s.powerOnColour?.tc, s.systemFailureColour?.tc]).toEqual([
          target,
          wait,
          370,
          65535,
        ]);
        expect(b.device(0)?.verified).toBe(true);
        b.engine.dispose();
      }
  });

  it('keeps the stored colours when a fault stopped it and the safety profile is written after', async () => {
    for (const wait of [400, 800, 1200, 2000]) {
      const b = await bench('hardware');
      const scan = b.engine.rescan('ui');
      await b.clock.advance(wait);
      let used = false;
      b.hw.inner.fault = () => {
        if (used) return undefined;
        used = true;
        return { reached: false };
      };
      await b.drive(scan);
      expect(used).toBe(true);
      await b.settle();
      await b.drive(b.engine.reapplyProfile('ui'));
      const s = b.gear(0).snapshot();
      expect([s.powerOnColour?.tc, s.systemFailureColour?.tc]).toEqual([370, 65535]);
      expect(b.device(0)?.verified).toBe(true);
      b.engine.dispose();
    }
  });
});

describe('a list of device types asked for by hand', () => {
  it('is not ended by a question the app asks itself', async () => {
    for (const target of ['hardware', 'both'] as const)
      for (let k = 0; k < 25; k++) {
        const b = await bench(target);
        // A light with a level to read keeps the app wanting to ask.
        await b.drive(b.send('GO_TO_LAST_ACTIVE_LEVEL', 1));
        await b.clock.advance(k * 40);
        await b.drive(b.send('QUERY_DEVICE_TYPE', 0));
        const next = (await b.drive(b.send('QUERY_NEXT_DEVICE_TYPE', 0))) as { answers: unknown };
        expect([target, k, next.answers]).toEqual([target, k, [6]]);
        b.engine.dispose();
      }
  });
});
