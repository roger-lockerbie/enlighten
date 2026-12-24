/** What the engine asks by itself on hardware, when the bus is idle (SPEC S3.6). */
import { describe, expect, it } from 'vitest';
import { short } from '../dali/address.ts';
import { decode } from '../dali/codec.ts';
import { da5l } from '../sim/profile.ts';
import { Simulator } from '../sim/simulator.ts';
import { simEngine } from '../../tests/harness/engine.ts';
import { FakeHardware } from '../../tests/harness/hardware.ts';
import { LEVEL_TRIES } from './engine.ts';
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
  return { ...b, hw: fake, send, since };
}

describe('a light switched on at a level that is not known', () => {
  it('is asked for its level once its fade is over, and not again', async () => {
    const b = await bench();
    await b.drive(b.send('GO_TO_LAST_ACTIVE_LEVEL', 1));
    const mark = b.hw.inner.log.length;
    await b.clock.advance(5000);
    expect(b.since(mark, 1)).toEqual(['QUERY_ACTUAL_LEVEL']);
    expect(b.since(mark, 0)).toEqual([]);
    b.engine.dispose();
  });

  it('is asked a few times at most when it does not answer', async () => {
    const b = await bench();
    b.hw.loses = (f) => decode(f.frame)?.id === 'QUERY_ACTUAL_LEVEL';
    await b.drive(b.send('GO_TO_LAST_ACTIVE_LEVEL', 1));
    const mark = b.hw.inner.log.length;
    await b.clock.advance(60_000);
    expect(b.since(mark, 1)).toEqual(Array(LEVEL_TRIES).fill('QUERY_ACTUAL_LEVEL'));
    b.engine.dispose();
  });

  it('is not asked while it fades, or between two device type queries', async () => {
    const b = await bench();
    const fade: Command[] = [
      { id: 'DTR0', value: 7 },
      { id: 'SET_FADE_TIME', address: short(1) },
    ];
    await b.drive(b.engine.request({ kind: 'commands', commands: fade }, 'ui'));
    await b.drive(b.send('GO_TO_LAST_ACTIVE_LEVEL', 1));
    const mark = b.hw.inner.log.length;
    // Fade time 7 is 5.7 s.
    await b.clock.advance(5000);
    expect(b.since(mark, 1)).toEqual([]);
    await b.drive(b.send('QUERY_DEVICE_TYPE', 1));
    await b.clock.advance(5000);
    expect(b.since(mark, 1)).toEqual(['QUERY_DEVICE_TYPE']);
    await b.drive(b.send('QUERY_STATUS', 1));
    await b.clock.advance(2000);
    expect(b.since(mark, 1).slice(1)).toEqual(['QUERY_STATUS', 'QUERY_ACTUAL_LEVEL']);
    b.engine.dispose();
  });

  it('is not asked once a level is set, or while it goes up without an end', async () => {
    const b = await bench();
    for (const [id, value] of [
      ['DAPC', 100],
      ['CONTINUOUS_UP', undefined],
    ] as const) {
      await b.drive(b.send('GO_TO_LAST_ACTIVE_LEVEL', 1));
      await b.drive(b.send(id, 1, value));
      const mark = b.hw.inner.log.length;
      await b.clock.advance(5000);
      expect(b.since(mark, 1)).toEqual([]);
    }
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
