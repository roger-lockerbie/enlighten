/** What the engine reads again by itself on hardware, once something is no longer known (SPEC R1.5). */
import { describe, expect, it } from 'vitest';
import { short } from '../dali/address.ts';
import { decode } from '../dali/codec.ts';
import { da5l } from '../sim/profile.ts';
import { Simulator } from '../sim/simulator.ts';
import { rateProblems, TraceRecorder } from '../../tests/harness/checker.ts';
import { simEngine } from '../../tests/harness/engine.ts';
import { FakeHardware } from '../../tests/harness/hardware.ts';
import { RESCAN_MIN_MS, RESCAN_TRIES } from './engine.ts';
import type { VirtualClock } from '../bus/clock.ts';
import type { Command } from '../dali/codec.ts';

async function bench() {
  const hwSim = Simulator.bench({ a: da5l('C1'), b: da5l('C1'), at: 0 });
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
  await b.drive(b.engine.setTarget('hardware', 'ui'));
  await b.settle();
  const send = (id: string, n: number, value?: number) => {
    const cmd: Command = { id, address: short(n), ...(value === undefined ? {} : { value }) };
    return b.engine.request({ kind: 'commands', commands: [cmd] }, 'ui');
  };
  /** The commands sent to an address since a mark in the log. */
  const since = (mark: number, n: number) =>
    fake.inner.log.slice(mark).flatMap((x) => {
      const d = decode(x.frame.frame);
      return d?.address?.kind === 'short' && d.address.n === n ? [d.id] : [];
    });
  /** The next frame with this command never gets to its driver. */
  const lose = (id: string) => {
    let used = false;
    fake.inner.fault = (f) => {
      if (used || decode(f.frame)?.id !== id) return undefined;
      used = true;
      return { reached: false };
    };
  };
  return { ...b, hw: fake, hwSim, send, since, lose };
}

describe('a frame that was lost', () => {
  it('has its driver read again, so a fade it still has is counted', async () => {
    const b = await bench();
    const fade = (v: number) =>
      b.drive(
        b.engine.request(
          {
            kind: 'commands',
            commands: [
              { id: 'DTR0', value: v },
              { id: 'SET_FADE_TIME', address: short(1) },
            ],
          },
          'ui',
        ),
      );
    expect(await fade(2)).toMatchObject({ ok: true });
    await b.drive(b.send('DAPC', 0, 220));
    b.lose('SET_FADE_TIME');
    const mark = b.hw.inner.log.length;
    expect(await fade(0)).toMatchObject({ ok: false });
    await b.clock.advance(5000);
    expect(b.since(mark, 1)).toContain('QUERY_FADE_TIME_FADE_RATE');
    expect(b.since(mark, 0)).toEqual([]);
    // The one light fades up and down while the other steps the other way.
    const rec = new TraceRecorder(b.hwSim, b.hw.inner.log);
    let refused = 0;
    for (let k = 0; k < 6; k++) {
      const up = k % 2 === 0;
      if (!(await b.drive(b.send('DAPC', 1, up ? 220 : 1))).ok) refused++;
      for (let j = 1; j <= 8; j++) {
        await b.clock.advance(30);
        const r = await b.drive(b.send('DAPC', 0, up ? 220 - 12 * j : 220 - 12 * (8 - j)));
        if (!r.ok) refused++;
        rec.record();
      }
    }
    await b.clock.advance(2000);
    rec.record();
    expect(refused).toBeGreaterThan(0);
    expect(rateProblems(rec)).toEqual([]);
    b.engine.dispose();
  });

  it('is not asked about for ever when the bus is down', async () => {
    const b = await bench();
    let tried = 0;
    b.hw.inner.fault = () => {
      tried++;
      return { reached: false };
    };
    expect(await b.drive(b.send('DAPC', 1, 100))).toMatchObject({ ok: false });
    await b.clock.advance((RESCAN_TRIES + 3) * RESCAN_MIN_MS);
    expect(tried).toBe(1 + RESCAN_TRIES);
    // Another frame that fails starts it again.
    await b.drive(b.send('DAPC', 1, 100));
    b.hw.inner.fault = undefined;
    const mark = b.hw.inner.log.length;
    await b.clock.advance(5000);
    expect(b.since(mark, 1)).toContain('QUERY_ACTUAL_LEVEL');
    b.engine.dispose();
  });

  it('does not make a person wait, or keep a scan from starting', async () => {
    const b = await bench();
    b.lose('DAPC');
    await b.drive(b.send('DAPC', 1, 100));
    const mark = b.hw.inner.log.length;
    for (let i = 0; i < 500 && b.since(mark, 1).length < 3; i++) await b.clock.advance(5);
    expect(b.since(mark, 1).length).toBe(3);
    // A frame of a person's goes next, whatever the rescan still has to ask.
    const now = b.hw.inner.log.length;
    await b.drive(b.send('DAPC', 0, 90));
    expect(b.since(now, 0)).toEqual(['DAPC']);
    expect(b.since(now, 1).length).toBeLessThanOrEqual(1);
    const scan = b.engine.rescan('ui');
    expect(await b.drive(scan)).toEqual({ ok: true });
    await b.settle();
    expect(b.engine.snapshot().devices.every((d) => d.profile?.verified === true)).toBe(true);
    // The scan read it all, so nothing is left to read.
    const done = b.hw.inner.log.length;
    await b.clock.advance(2 * RESCAN_MIN_MS);
    expect(b.hw.inner.log.length).toBe(done);
    b.engine.dispose();
  });
});

describe('a light switched on for the first time after a scan', () => {
  it('is asked for its level once its fade is over, and not again', async () => {
    const b = await bench();
    await b.drive(b.send('GO_TO_LAST_ACTIVE_LEVEL', 1));
    const mark = b.hw.inner.log.length;
    await b.clock.advance(5000);
    expect(b.since(mark, 1)).toEqual(['QUERY_ACTUAL_LEVEL']);
    expect(b.since(mark, 0)).toEqual([]);
    b.engine.dispose();
  });

  it('dims as fast as the other light while that one moves too', async () => {
    const b = await bench();
    for (const n of [0, 1]) await b.drive(b.send('GO_TO_LAST_ACTIVE_LEVEL', n));
    await b.clock.advance(1500);
    const all: Promise<{ readonly ok: boolean }>[] = [];
    for (let k = 0; k < 15; k++) {
      for (const n of [0, 1]) all.push(b.send('STEP_UP', n));
      await b.clock.advance(200);
    }
    for (const r of all) expect(await b.drive(r)).toMatchObject({ ok: true });
    b.engine.dispose();
  });
});
