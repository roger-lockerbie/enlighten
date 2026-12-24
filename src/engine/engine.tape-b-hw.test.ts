/** Tape B's light type on a real driver: what the app finds, and what it leaves alone (ADR 0029). */
import { describe, expect, it } from 'vitest';
import { broadcast, group, short, type Address } from '../dali/address.ts';
import { decode, type Command } from '../dali/codec.ts';
import { DEFAULT_OUTPUTS_5C } from '../sim/profile.ts';
import { DEFAULT_SETUP, unitProfile, type TapeBType } from '../sim/settings.ts';
import { Da5l } from '../sim/gear.ts';
import type { Intent, RunDef } from './engine.ts';
import { driverUnits, Simulator } from '../sim/simulator.ts';
import { simEngine } from '../../tests/harness/engine.ts';
import { FakeHardware } from '../../tests/harness/hardware.ts';
import { VirtualClock } from '../bus/clock.ts';

/** Another driver, in C2, at an address. */
const another = (shortAddress: number) =>
  new Da5l(unitProfile('A', DEFAULT_SETUP.A), { shortAddress });

/** The engine set to one light type, with a driver on the bench in the same one or the other. */
async function bench(app: TapeBType, real: TapeBType) {
  const hwSim = Simulator.bench({ tapeB: real, at: 0 });
  let hw: FakeHardware | undefined;
  const b = simEngine({
    tapeB: app,
    make: (clock: VirtualClock) => {
      hw = new FakeHardware(hwSim, clock);
      return hw;
    },
  });
  if (hw === undefined) throw new Error('no hardware');
  hw.engine = b.engine;
  await b.settle();
  const connect = async () => {
    await b.drive(b.engine.setTarget('hardware', 'ui'));
    await b.settle();
  };
  /** Change the driver's light type at its buttons: it resets, comes on at full and has no address. */
  const buttons = (to: TapeBType, base?: number) => {
    hwSim.replaceDriver(
      'B',
      driverUnits({
        unit: 'B',
        lightType: to,
        setup: DEFAULT_SETUP.B,
        at: b.clock.now(),
        fresh: true,
        ...(base === undefined ? {} : { base }),
      }),
    );
  };
  const tapeB = () => b.engine.snapshot().tapeB;
  const lit = () => hwSim.unitsOf('B').map((u) => Math.round(u.gear.finalLevel()));
  const level = (arc: number) =>
    b.drive(b.engine.request({ kind: 'apply', address: 1, arc, mirek: 400 }, 'ui'));
  const recheck = async () => {
    const r = await b.drive(b.engine.recheckTapeB('ui'));
    await b.settle();
    return r;
  };
  return { ...b, hw, hwSim, connect, buttons, tapeB, lit, level, recheck };
}

describe('connecting with tape B in a light type', () => {
  it('finds C5 where the app is set to C5', async () => {
    const b = await bench('C5', 'C5');
    expect(b.tapeB()).toMatchObject({ type: 'C5', state: 'matches' });
    await b.connect();
    expect(b.tapeB()).toMatchObject({ type: 'C5', state: 'matches', held: false, steps: [] });
    expect(b.engine.snapshot().devices.map((d) => d.address)).toEqual([0, 1]);
    b.engine.dispose();
  });

  it('finds the light type while tape A is moved', async () => {
    for (const every of [100, 150, 400]) {
      const b = await bench('C5', 'C5');
      const connected = b.engine.setTarget('hardware', 'ui');
      let moved = 0;
      const checking = () => b.engine.snapshot().jobs.length > 0;
      for (let k = 0; k < 300 && (k < 10 || checking()); k++) {
        const level: Command = { id: 'DAPC', address: short(0), value: 100 + (k % 40) };
        void b.engine.request({ kind: 'commands', commands: [level] }, 'ui').then((r) => {
          if (r.ok) moved++;
        });
        await b.clock.advance(every);
      }
      await b.drive(connected);
      await b.settle();
      expect(moved).toBeGreaterThan(10);
      expect([every, b.tapeB().state, b.tapeB().held]).toEqual([every, 'matches', false]);
      b.engine.dispose();
    }
  });

  it('finds 5C where the app is set to 5C, and drives it as one light', async () => {
    const b = await bench('5C', '5C');
    await b.connect();
    expect(b.tapeB()).toMatchObject({ type: '5C', state: 'matches', held: false });
    const d = b.engine.snapshot().devices.find((x) => x.address === 1);
    expect(d).toMatchObject({ verified: true, fitting: { group: 15 } });
    expect(await b.level(120)).toMatchObject({ ok: true });
    expect(b.lit()).toEqual([0, 0, 0, 120, 0]);
    b.engine.dispose();
  });

  it.each([
    ['C5', '5C'],
    ['5C', 'C5'],
  ] as const)(
    'leaves tape B alone when the app is set to %s and it is in %s',
    async (app, real) => {
      const b = await bench(app, real);
      // Lit by something else before the app connects: it goes off, and nothing else is sent to it.
      for (const u of b.hwSim.unitsOf('B')) u.gear.receive({ a: 0xfe, b: 100 }, b.clock.now());
      await b.connect();
      expect(b.tapeB()).toMatchObject({ type: app, state: 'differs', held: true });
      expect(b.tapeB().text).toContain(`driver is in ${real}`);
      expect(b.tapeB().steps.join(' ')).toContain(`until it shows ${app}`);
      expect(b.lit().every((v) => v === 0)).toBe(true);
      const r = await b.level(120);
      expect(r).toMatchObject({
        ok: false,
        reason: expect.stringContaining('left alone until') as string,
      });
      // Tape A still works, and OFF still goes to tape B.
      expect(
        await b.drive(b.engine.request({ kind: 'apply', address: 0, arc: 100 }, 'ui')),
      ).toMatchObject({ ok: true });
      const off = { kind: 'commands', commands: [{ id: 'OFF', address: short(1) }] } as const;
      expect(await b.drive(b.engine.request(off, 'ui'))).toMatchObject({ ok: true });
      b.engine.dispose();
    },
  );
});

describe('bringing the app and the driver together', () => {
  it('sets the app to what the driver is in', async () => {
    const b = await bench('C5', '5C');
    await b.connect();
    expect(await b.drive(b.engine.setTapeB('5C', DEFAULT_OUTPUTS_5C, 'ui'))).toEqual({ ok: true });
    await b.settle();
    expect(b.tapeB()).toMatchObject({ type: '5C', state: 'matches', held: false });
    expect(b.engine.snapshot().devices.map((d) => [d.address, d.verified])).toEqual([
      [0, true],
      [1, true],
    ]);
    expect(await b.level(120)).toMatchObject({ ok: true });
    expect(b.lit()).toEqual([0, 0, 0, 120, 0]);
    b.engine.dispose();
  });

  it('follows the driver through its buttons, from C5 to 5C', async () => {
    const b = await bench('C5', 'C5');
    await b.connect();
    await b.level(100);
    b.buttons('5C');
    expect(b.lit().every((v) => v === 254)).toBe(true);
    await b.drive(b.engine.setTapeB('5C', DEFAULT_OUTPUTS_5C, 'ui'));
    await b.settle();
    // It has no address yet. OFF reaches it all the same, and the app says what to do.
    expect(b.tapeB()).toMatchObject({ state: 'no-address', held: true });
    expect(b.tapeB().steps[0]).toContain('01');
    expect(b.lit().every((v) => v === 0)).toBe(true);
    b.buttons('5C', 1);
    const from = b.hw.inner.log.length;
    expect(await b.recheck()).toEqual({ ok: true });
    expect(b.tapeB()).toMatchObject({ state: 'matches', held: false });
    // OFF goes to the five before anything is written to them.
    const sent = b.hw.inner.log.slice(from).map((l) => decode(l.frame.frame)?.id);
    expect(sent.indexOf('OFF')).toBeGreaterThan(0);
    expect(sent.indexOf('OFF')).toBeLessThan(sent.indexOf('SET_MAX_LEVEL'));
    expect(await b.level(120)).toMatchObject({ ok: true });
    expect(b.lit()).toEqual([0, 0, 0, 120, 0]);
    expect(b.engine.snapshot().devices).toHaveLength(2);
    b.engine.dispose();
  });

  it('follows it back from 5C to C5, and drops the addresses that have gone', async () => {
    const b = await bench('5C', '5C');
    await b.connect();
    b.buttons('C5', 1);
    await b.drive(b.engine.setTapeB('C5', DEFAULT_OUTPUTS_5C, 'ui'));
    await b.settle();
    expect(b.tapeB()).toMatchObject({ type: 'C5', state: 'matches' });
    expect(b.engine.snapshot().devices.map((d) => [d.address, d.verified])).toEqual([
      [0, true],
      [1, true],
    ]);
    expect(await b.level(120)).toMatchObject({ ok: true });
    expect(b.lit()).toEqual([120]);
    b.engine.dispose();
  });
});

describe('a change of the setting with hardware connected', () => {
  it('switches the real tape off first, and leaves it alone when its driver is in the other type', async () => {
    const b = await bench('C5', 'C5');
    await b.connect();
    await b.level(100);
    expect(b.lit()).toEqual([100]);
    expect(await b.drive(b.engine.setTapeB('5C', DEFAULT_OUTPUTS_5C, 'ui'))).toEqual({ ok: true });
    expect(b.lit()).toEqual([0]);
    await b.settle();
    expect(b.tapeB()).toMatchObject({ type: '5C', state: 'differs', held: true });
    b.engine.dispose();
  });

  it('still checks the driver when a scan is running that had already looked at it', async () => {
    const b = await bench('C5', 'C5');
    await b.connect();
    const scan = b.engine.rescan('ui');
    // Far enough in for the scan's own look at tape B to be over.
    await b.clock.advance(12_000);
    expect(b.tapeB().state).toBe('matches');
    expect(b.engine.snapshot().jobs.length).toBeGreaterThan(0);
    expect(await b.drive(b.engine.setTapeB('5C', DEFAULT_OUTPUTS_5C, 'ui'))).toEqual({ ok: true });
    // Held from the moment it changed, and not said to match.
    expect(b.tapeB()).toMatchObject({ type: '5C', state: 'checking', held: true });
    expect(await b.level(120)).toMatchObject({ ok: false });
    await b.drive(scan);
    await b.clock.advance(1000);
    await b.settle();
    expect(b.tapeB()).toMatchObject({ type: '5C', state: 'differs', held: true });
    expect(b.lit()).toEqual([0]);
    b.engine.dispose();
  });
});

describe('light a person has set around a check (app review)', () => {
  /** Run until something is so, a little at a time. */
  const until = async (b: Awaited<ReturnType<typeof bench>>, so: () => boolean) => {
    for (let i = 0; i < 5000 && !so(); i++) await b.clock.advance(20);
    expect(so()).toBe(true);
  };

  /** Set a light as soon as the app allows it, which in 5C is before the scan is over. */
  const setWhenRead = async (b: Awaited<ReturnType<typeof bench>>) => {
    let ok = false;
    for (let i = 0; i < 400 && !ok; i++) {
      ok = (await b.level(120)).ok;
      if (!ok) await b.clock.advance(100);
    }
    expect(ok).toBe(true);
  };

  it.each(['C5', '5C'] as const)(
    'stays on through the scan that follows a match in %s',
    async (to) => {
      const b = await bench(to === 'C5' ? '5C' : 'C5', to);
      await b.connect();
      const set = b.engine.setTapeB(to, DEFAULT_OUTPUTS_5C, 'ui');
      await until(b, () => b.tapeB().state === 'matches');
      expect(b.engine.snapshot().jobs.length).toBeGreaterThan(0);
      await setWhenRead(b);
      await b.drive(set);
      await b.settle();
      expect(b.engine.snapshot().jobs).toEqual([]);
      expect(Math.max(...b.lit())).toBe(120);
      b.engine.dispose();
    },
  );

  it('stays on when it is set while a new connection is still reading the drivers', async () => {
    const b = await bench('5C', '5C');
    const up = b.engine.setTarget('hardware', 'ui');
    await until(b, () => b.tapeB().state === 'matches' && b.engine.snapshot().jobs.length > 0);
    await setWhenRead(b);
    await b.drive(up);
    await b.settle();
    expect(b.lit()).toEqual([0, 0, 0, 120, 0]);
    b.engine.dispose();
  });

  it('is off after a change of light type, with a slider still being dragged', async () => {
    const b = await bench('5C', '5C');
    await b.connect();
    await b.level(150);
    for (const arc of [160, 170, 180]) {
      void b.engine.request({ kind: 'level', address: 1, arc, live: true }, 'ui');
      await b.clock.advance(30);
    }
    await b.drive(b.engine.setTapeB('C5', DEFAULT_OUTPUTS_5C, 'ui'));
    await b.clock.advance(3000);
    await b.settle();
    expect(b.tapeB()).toMatchObject({ state: 'differs', held: true });
    expect(b.lit()).toEqual([0, 0, 0, 0, 0]);
    b.engine.dispose();
  });

  it('is refused with the reason while the driver is being checked', async () => {
    const b = await bench('C5', 'C5');
    await b.connect();
    const check = b.engine.recheckTapeB('ui');
    await b.clock.advance(100);
    expect(b.tapeB().state).toBe('checking');
    expect(await b.level(120)).toMatchObject({
      ok: false,
      reason: 'Tape B’s driver is being checked. Try again in a few seconds.',
    });
    await b.drive(check);
    b.engine.dispose();
  });

  it('is said to be left alone in how a sequence went', async () => {
    const b = await bench('5C', 'C5');
    await b.connect();
    const step = (n: number) => ({
      target: short(n),
      arc: 90,
      colour: { kind: 'tc' as const, mirek: 300 },
      durationMs: 500,
    });
    const def = {
      kind: 'sequence',
      sequence: { name: 'Both', steps: [step(0), step(1)] },
    } as unknown as RunDef;
    const r = await b.drive(b.engine.runDesign(def, 'ui'));
    await b.clock.advance(5000);
    await b.settle();
    if (r.ok) expect(b.engine.snapshot().lastRun?.text).toContain('Tape B was left alone.');
    else expect(r.reason).toContain('Tape B is left alone');
    expect(b.lit()).toEqual([0]);
    b.engine.dispose();
  });
});

describe('a check that was stopped', () => {
  it('keeps tape B held when panic stops the check, and looks again after Resume', async () => {
    const b = await bench('C5', '5C');
    await b.connect();
    expect(b.tapeB()).toMatchObject({ state: 'differs', held: true });
    const check = b.engine.recheckTapeB('ui');
    await b.clock.advance(100);
    expect(b.tapeB().state).toBe('checking');
    void b.engine.panic();
    await b.drive(check);
    expect(b.tapeB()).toMatchObject({ state: 'unsure', held: true });
    b.engine.resume('ui');
    expect(await b.level(120)).toMatchObject({ ok: false });
    await b.settle();
    expect(b.tapeB()).toMatchObject({ state: 'differs', held: true });
    expect(b.lit().every((v) => v === 0)).toBe(true);
    b.engine.dispose();
  });

  it('does the same when panic stops a scan while the two differ', async () => {
    const b = await bench('C5', '5C');
    await b.connect();
    const scan = b.engine.rescan('ui');
    while (b.tapeB().state !== 'checking') await b.clock.advance(20);
    void b.engine.panic();
    await b.drive(scan);
    expect(b.tapeB()).toMatchObject({ state: 'unsure', held: true });
    b.engine.resume('ui');
    await b.settle();
    expect(b.tapeB()).toMatchObject({ state: 'differs', held: true });
    b.engine.dispose();
  });

  it('holds a driver whose profile was not written, and finishes the work after Resume', async () => {
    const b = await bench('5C', '5C');
    await b.connect();
    b.buttons('5C', 1);
    const max = () => b.hwSim.unitsOf('B').map((u) => u.gear.snapshot().maxLevel);
    expect(max()).toEqual([254, 254, 254, 254, 254]);
    const check = b.engine.recheckTapeB('ui');
    for (let i = 0; i < 2000 && b.tapeB().state !== 'matches'; i++) await b.clock.advance(20);
    await b.clock.advance(100);
    void b.engine.panic();
    await b.drive(check);
    expect(max()).toContain(254);
    expect(b.tapeB()).toMatchObject({ state: 'unsure', held: true });
    b.engine.resume('ui');
    await b.settle();
    expect(b.tapeB()).toMatchObject({ state: 'matches', held: false });
    expect(max()).toEqual([220, 220, 220, 220, 220]);
    b.engine.dispose();
  });

  it.each(['C5', '5C'] as const)(
    'does the same for a scan that was stopped, in %s, and shows nothing as verified',
    async (type) => {
      const b = await bench(type, type);
      await b.connect();
      b.buttons(type, 1);
      const max = () => b.hwSim.unitsOf('B').map((u) => u.gear.snapshot().maxLevel);
      const scan = b.engine.rescan('ui');
      for (let i = 0; i < 2000 && b.tapeB().state !== 'matches'; i++) await b.clock.advance(20);
      await b.clock.advance(1000);
      void b.engine.panic();
      await b.drive(scan);
      expect(max()).toContain(254);
      expect(b.tapeB()).toMatchObject({ state: 'unsure', held: true });
      const shown = () => b.engine.snapshot().devices.find((d) => d.address === 1);
      expect(shown()?.profile?.verified ?? false).toBe(false);
      b.engine.resume('ui');
      await b.settle();
      expect(b.tapeB()).toMatchObject({ state: 'matches', held: false });
      expect(new Set(max())).toEqual(new Set([220]));
      expect(shown()?.profile?.verified).toBe(true);
      b.engine.dispose();
    },
  );

  it('holds tape B when one of its outputs did not answer as it was set up, and says which', async () => {
    const b = await bench('5C', '5C');
    await b.connect();
    b.buttons('5C', 1);
    const check = b.engine.recheckTapeB('ui');
    for (let i = 0; i < 2000 && b.tapeB().state !== 'matches'; i++) await b.clock.advance(20);
    b.hw.loses = (f) => {
      const c = decode(f.frame);
      return c?.address?.kind === 'short' && c.address.n === 3;
    };
    await b.drive(check);
    await b.settle();
    expect(b.tapeB()).toMatchObject({ state: 'unsure', held: true });
    expect(b.tapeB().text).toContain('A3 did not answer');
    b.hw.loses = () => false;
    await b.recheck();
    expect(b.tapeB()).toMatchObject({ state: 'matches', held: false });
    b.engine.dispose();
  });

  /** Lose replies of the safety profile's own: output `n` is asked `id` once by the scan before it. */
  const loseFromProfile = (
    b: Awaited<ReturnType<typeof bench>>,
    id: string,
    n: number,
    replies = Infinity,
  ) => {
    let asked = 0;
    b.hw.loses = (f) => {
      const d = decode(f.frame);
      return (
        d?.id === id &&
        d.address?.kind === 'short' &&
        d.address.n === n &&
        ++asked > 1 &&
        asked <= 1 + replies
      );
    };
  };

  it.each([
    ['C5', 'Check again', 1],
    ['C5', 'Scan again', 1],
    ['5C', 'Check again', 3],
    ['5C', 'Scan again', 3],
  ] as const)(
    'holds %s tape B after %s when lost replies left MAX LEVEL at 254, and does not leave it lit',
    async (type, how, n) => {
      const b = await bench(type, type);
      await b.connect();
      b.buttons(type, 1);
      loseFromProfile(b, 'QUERY_PHYSICAL_MINIMUM', n);
      const again = () =>
        how === 'Check again' ? b.engine.recheckTapeB('ui') : b.engine.rescan('ui');
      await b.drive(again());
      await b.settle();
      const at = type === 'C5' ? 0 : n - 1;
      expect(b.hwSim.unitsOf('B')[at]?.gear.snapshot().maxLevel).toBe(254);
      expect(b.tapeB()).toMatchObject({ state: 'unsure', held: true });
      expect(b.tapeB().text).toContain(`A${String(n)} did not answer`);
      expect(b.hwSim.unitsOf('B')[at]?.gear.finalLevel()).toBe(0);
      expect(await b.level(120)).toMatchObject({ ok: false });
      b.hw.loses = undefined;
      await b.drive(again());
      await b.settle();
      expect(b.tapeB()).toMatchObject({ state: 'matches', held: false });
      expect(b.hwSim.unitsOf('B')[at]?.gear.snapshot().maxLevel).toBe(220);
      b.engine.dispose();
    },
  );

  it.each([
    ['Check again', 'SET_MAX_LEVEL'],
    ['Scan again', 'SET_MAX_LEVEL'],
    ['Check again', 'QUERY_FADE_TIME_FADE_RATE'],
    ['Scan again', 'QUERY_FADE_TIME_FADE_RATE'],
  ])('switches it off and holds it when %s breaks off at %s', async (how, id) => {
    const b = await bench('C5', 'C5');
    await b.connect();
    b.buttons('C5', 1);
    expect(b.hwSim.unitsOf('B')[0]?.gear.finalLevel()).toBe(254);
    let failed = 0;
    b.hw.inner.fault = (f) => {
      const d = decode(f.frame);
      const hit = d?.id === id && d.address?.kind === 'short' && d.address.n === 1;
      return hit && failed++ === 0 ? { reached: false } : undefined;
    };
    await b.drive(how === 'Check again' ? b.engine.recheckTapeB('ui') : b.engine.rescan('ui'));
    await b.settle();
    expect(failed).toBeGreaterThan(0);
    const gear = b.hwSim.unitsOf('B')[0]?.gear;
    // Held and dark, or let go with its MAX LEVEL in place.
    const max = gear?.snapshot().maxLevel;
    expect([b.tapeB().held, gear?.finalLevel()]).toEqual(max === 254 ? [true, 0] : [false, 254]);
    b.engine.dispose();
  });

  it.each([
    ['Check again', 'QUERY_PHYSICAL_MINIMUM'],
    ['Check again', 'QUERY_MAX_LEVEL'],
    ['Scan again', 'QUERY_PHYSICAL_MINIMUM'],
    ['Scan again', 'QUERY_MAX_LEVEL'],
  ])('asks again when %s loses one or two replies to %s', async (how, id) => {
    for (const replies of [1, 2]) {
      const b = await bench('C5', 'C5');
      await b.connect();
      expect(await b.level(120)).toMatchObject({ ok: true });
      loseFromProfile(b, id, 1, replies);
      await b.drive(how === 'Check again' ? b.engine.recheckTapeB('ui') : b.engine.rescan('ui'));
      await b.settle();
      expect(b.tapeB()).toMatchObject({ state: 'matches', held: false });
      const d = b.engine.snapshot().devices.find((x) => x.address === 1);
      expect(d?.profile?.verified).toBe(true);
      // A scan leaves lit what a person lit. Check again starts from dark.
      expect(b.lit()).toEqual([how === 'Scan again' ? 120 : 0]);
      b.engine.dispose();
    }
  });

  it('says why when tape B’s driver cannot be set up at this ceiling', async () => {
    const b = await bench('C5', 'C5');
    await b.connect();
    // The simulated bench cannot go under its own minimum, so the reply is made to.
    const send = b.hw.inner.send.bind(b.hw.inner);
    b.hw.inner.send = (f) =>
      send(f).then((r) =>
        r.kind === 'reply' && decode(f.frame)?.id === 'QUERY_PHYSICAL_MINIMUM'
          ? { ...r, byte: 230 }
          : r,
      );
    b.buttons('C5', 1);
    await b.recheck();
    expect(b.tapeB()).toMatchObject({ state: 'unsure', held: true });
    expect(b.tapeB().text).toBe(
      "Not known yet: A1 could not be set up. The ceiling is below this driver's physical minimum (arc level 230). Choose Check again.",
    );
    b.engine.dispose();
  });

  it('can be checked again as soon as the answer is shown', async () => {
    const b = await bench('5C', '5C');
    await b.connect();
    b.buttons('5C', 1);
    loseFromProfile(b, 'QUERY_PHYSICAL_MINIMUM', 3);
    const first = b.engine.recheckTapeB('ui');
    for (let i = 0; i < 12_000 && b.tapeB().state !== 'unsure'; i++) await b.clock.advance(5);
    expect(b.tapeB().state).toBe('unsure');
    expect(b.lit()).toEqual([0, 0, 0, 0, 0]);
    b.hw.loses = undefined;
    expect(await b.recheck()).toEqual({ ok: true });
    await first;
    expect(b.tapeB()).toMatchObject({ state: 'matches', held: false });
    b.engine.dispose();
  });

  it('does not hold tape B for lost replies when its MAX LEVEL is in place', async () => {
    const b = await bench('C5', 'C5');
    await b.connect();
    expect(await b.level(120)).toMatchObject({ ok: true });
    loseFromProfile(b, 'QUERY_PHYSICAL_MINIMUM', 1);
    await b.drive(b.engine.rescan('ui'));
    await b.settle();
    expect(b.engine.snapshot().devices.find((d) => d.address === 1)?.profile?.verified).toBe(false);
    expect(b.tapeB()).toMatchObject({ state: 'matches', held: false });
    // What a person lit stays lit.
    expect(b.hwSim.unitsOf('B')[0]?.gear.finalLevel()).toBeGreaterThan(0);
    b.engine.dispose();
  });

  it.each([50, 400, 1000, 3000])(
    'holds a driver changed at its buttons when panic stops the check after %i ms',
    async (ms) => {
      const b = await bench('C5', 'C5');
      await b.connect();
      b.buttons('C5', 1);
      const check = b.engine.recheckTapeB('ui');
      await b.clock.advance(ms);
      void b.engine.panic();
      await b.drive(check);
      await b.settle();
      expect(b.tapeB().held).toBe(true);
      b.engine.resume('ui');
      await b.clock.advance(50);
      await b.settle();
      expect(b.tapeB()).toMatchObject({ state: 'matches', held: false });
      expect(b.hwSim.unitsOf('B')[0]?.gear.snapshot().maxLevel).toBe(220);
      b.engine.dispose();
    },
  );

  it.each([0, 20, 60, 200])('looks again after a Resume %i ms after panic', async (gap) => {
    const b = await bench('C5', 'C5');
    await b.connect();
    const check = b.engine.recheckTapeB('ui');
    for (let i = 0; i < 2000 && b.tapeB().state !== 'matches'; i++) await b.clock.advance(20);
    await b.clock.advance(300);
    void b.engine.panic();
    await b.clock.advance(gap);
    b.engine.resume('ui');
    await b.drive(check);
    // The check waits for a free moment, and asks for one every 250 ms.
    await b.clock.advance(300);
    await b.settle();
    expect(b.tapeB()).toMatchObject({ state: 'matches', held: false });
    b.engine.dispose();
  });

  it('holds tape B on a new connection that could not tell what it is, in either setting', async () => {
    const b = await bench('C5', '5C');
    b.hw.loses = (f) => decode(f.frame)?.id === 'QUERY_DEVICE_TYPE';
    await b.connect();
    expect(b.tapeB()).toMatchObject({ state: 'unsure', held: true });
    expect(await b.level(120)).toMatchObject({ ok: false });
    expect(b.lit()).toEqual([0, 0, 0, 0, 0]);
    b.engine.dispose();
  });

  it('keeps what was held when the replies are lost', async () => {
    const b = await bench('C5', '5C');
    await b.connect();
    b.hw.loses = (f) => decode(f.frame)?.id === 'QUERY_DEVICE_TYPE';
    await b.recheck();
    expect(b.tapeB()).toMatchObject({ state: 'unsure', held: true });
    expect(await b.level(120)).toMatchObject({ ok: false });
    b.engine.dispose();
  });
});

describe('a driver that does not match', () => {
  const off = (n: number): Intent => ({
    kind: 'commands',
    commands: [{ id: 'OFF', address: group(n) }],
  });

  it('can be looked at again as soon as the app has said what it found', async () => {
    const b = await bench('5C', 'C5');
    await b.connect();
    for (const u of b.hwSim.unitsOf('B')) u.gear.receive({ a: 0xfe, b: 100 }, b.clock.now());
    const first = b.engine.recheckTapeB('ui');
    for (let i = 0; i < 4000 && b.tapeB().state !== 'differs'; i++) await b.clock.advance(5);
    expect(b.tapeB().state).toBe('differs');
    expect(b.lit()).toEqual([0]);
    expect(await b.recheck()).toEqual({ ok: true });
    await first;
    b.engine.dispose();
  });

  it('is switched off though a group it may not be in was used during the check', async () => {
    const b = await bench('C5', 'C5');
    await b.connect();
    b.buttons('5C', 1);
    const check = b.engine.recheckTapeB('ui');
    await b.clock.advance(100);
    void b.engine.request(off(3), 'ui');
    await b.drive(check);
    await b.settle();
    expect(b.tapeB()).toMatchObject({ state: 'differs', held: true });
    expect(b.lit()).toEqual([0, 0, 0, 0, 0]);
    b.engine.dispose();
  });

  it.each(['recheckTapeB', 'rescan'] as const)(
    'is switched off by %s though it does not say what level it is at',
    async (how) => {
      const b = await bench('C5', 'C5');
      await b.connect();
      b.buttons('5C', 1);
      b.hw.loses = (f) => decode(f.frame)?.id === 'QUERY_ACTUAL_LEVEL';
      await b.drive(b.engine[how]('ui'));
      await b.settle();
      expect(b.tapeB()).toMatchObject({ state: 'differs', held: true });
      expect(b.lit()).toEqual([0, 0, 0, 0, 0]);
      b.engine.dispose();
    },
  );

  it('is switched off by a scan asked for later, and a driver that matches is left lit by one', async () => {
    const b = await bench('C5', 'C5');
    await b.connect();
    await b.level(100);
    await b.drive(b.engine.rescan('ui'));
    await b.settle();
    expect(b.lit()).toEqual([100]);
    b.buttons('5C', 1);
    expect(b.lit()).toEqual([254, 254, 254, 254, 254]);
    await b.drive(b.engine.rescan('ui'));
    await b.settle();
    expect(b.tapeB()).toMatchObject({ state: 'differs', held: true });
    expect(b.lit()).toEqual([0, 0, 0, 0, 0]);
    b.engine.dispose();
  });

  it('goes off when it was changed at its buttons and is looked at again', async () => {
    const b = await bench('C5', 'C5');
    await b.connect();
    b.buttons('5C', 1);
    expect(b.lit()).toEqual([254, 254, 254, 254, 254]);
    await b.recheck();
    expect(b.tapeB()).toMatchObject({ state: 'differs', held: true });
    expect(b.lit()).toEqual([0, 0, 0, 0, 0]);
    b.engine.dispose();
  });

  it('takes a level of 0 as a way to switch off', async () => {
    const b = await bench('C5', '5C');
    await b.connect();
    for (const off of [
      { kind: 'level', address: 1, arc: 0 },
      { kind: 'apply', address: 1, arc: 0 },
    ] as const) {
      for (const u of b.hwSim.unitsOf('B')) u.gear.receive({ a: 0xfe, b: 100 }, b.clock.now());
      expect(await b.drive(b.engine.request(off, 'ui'))).toMatchObject({ ok: true });
      expect(b.lit()).toEqual([0, 0, 0, 0, 0]);
    }
    b.engine.dispose();
  });

  it('takes no light change by any road while it has no address', async () => {
    const b = await bench('C5', 'C5');
    await b.connect();
    b.buttons('5C');
    await b.recheck();
    expect(b.tapeB()).toMatchObject({ state: 'no-address', held: true });
    expect(b.lit().every((v) => v === 0)).toBe(true);
    const send = (address: Address, id: string, value?: number) =>
      b.drive(
        b.engine.request(
          {
            kind: 'commands',
            commands: [{ id, address, ...(value === undefined ? {} : { value }) }],
          },
          'console',
        ),
      );
    // A driver with no address can still be in a group, and the scan did not ask it which.
    for (const to of [{ kind: 'unaddressed' }, broadcast, group(3)] as const) {
      expect(await send(to, 'DAPC', 120)).toMatchObject({
        ok: false,
        reason: expect.stringContaining(
          to.kind === 'broadcast' ? 'A1 is held' : 'is held',
        ) as string,
      });
      expect(await send(to, 'OFF')).toMatchObject({ ok: true });
    }
    expect(b.lit().every((v) => v === 0)).toBe(true);
    b.engine.dispose();
  });

  it('still says a driver has no address when tape B matches and another one lost its own', async () => {
    const b = await bench('5C', '5C');
    b.hwSim.add({ id: 'lost', gear: new Da5l(unitProfile('A', DEFAULT_SETUP.A), {}) });
    await b.connect();
    // The group could hold the one with no address too, so the five are sent to one by one.
    const grouped = () => b.engine.snapshot().devices.find((d) => d.address === 1)?.fitting?.group;
    expect(b.tapeB().state).toBe('matches');
    expect(grouped()).toBeUndefined();
    await b.recheck();
    expect(b.tapeB().state).toBe('matches');
    expect(grouped()).toBeUndefined();
    b.engine.dispose();
  });
});

describe('a change of the setting beside a change of the simulated drivers', () => {
  it('lets no simulated driver take an address tape B is about to take', async () => {
    const b = await bench('C5', 'C5');
    await b.connect();
    const change = b.engine.setTapeB('5C', DEFAULT_OUTPUTS_5C, 'ui');
    const extra = b.engine.setExtras([{ address: 3, lightType: 'C2' }], 'ui');
    expect(await b.drive(extra)).toMatchObject({ ok: false });
    expect(await b.drive(change)).toEqual({ ok: true });
    b.engine.dispose();
  });
});

describe('what the check cannot tell', () => {
  it('says replies were lost, never that the driver is different', async () => {
    const b = await bench('5C', '5C');
    b.hw.loses = (f) => decode(f.frame)?.id === 'READ_MEMORY_LOCATION';
    await b.connect();
    expect(b.tapeB()).toMatchObject({ state: 'unsure', held: true });
    expect(b.tapeB().text).toContain('did not say which output it is');
    b.hw.loses = undefined;
    await b.recheck();
    expect(b.tapeB()).toMatchObject({ state: 'matches', held: false });
    b.engine.dispose();
  });

  it('asks again when one reply is lost', async () => {
    const b = await bench('5C', '5C');
    const once = new Set<string>();
    b.hw.loses = (f) => {
      const c = decode(f.frame);
      const key = `${c?.id ?? ''} ${JSON.stringify(c?.address)}`;
      const lose = c?.id.startsWith('QUERY_') === true && !once.has(key) && once.size < 6;
      if (lose) once.add(key);
      return lose;
    };
    await b.connect();
    expect(b.tapeB().state).toBe('matches');
    b.engine.dispose();
  });

  it('asks again for the colours of a driver in C5 when that reply is lost', async () => {
    const b = await bench('C5', 'C5');
    let lost = 0;
    b.hw.loses = (f) => f.frame.a === 0x03 && f.frame.b === 249 && lost++ === 0;
    await b.connect();
    expect(lost).toBeGreaterThan(1);
    expect(b.tapeB()).toMatchObject({ state: 'matches', held: false });
    b.engine.dispose();
  });

  it('says when nothing is there, when two drivers share an address, and when it is another driver', async () => {
    const b = await bench('5C', '5C');
    b.hwSim.remove((u) => u.driver === 'B');
    await b.connect();
    expect(b.tapeB()).toMatchObject({ state: 'absent', held: true });
    // A driver at address 3 beside one in 5C at 1 to 5.
    b.buttons('5C', 1);
    b.hwSim.add({ id: 'X', gear: another(3) });
    await b.recheck();
    expect(b.tapeB()).toMatchObject({ state: 'shared', held: true });
    expect(b.tapeB().text).toContain('address 3');
    b.hwSim.remove((u) => u.driver === 'B' || u.id === 'X');
    b.hwSim.add({ id: 'Y', gear: another(1) });
    await b.recheck();
    expect(b.tapeB()).toMatchObject({ state: 'other', held: true });
    expect(b.tapeB().text).toContain('whites only');
    b.engine.dispose();
  });

  it('is for a person, and needs a connection', async () => {
    const b = await bench('C5', 'C5');
    expect((await b.engine.recheckTapeB('script')).ok).toBe(false);
    expect(await b.engine.recheckTapeB('ui')).toEqual({
      ok: false,
      reason: 'Hardware: disconnected.',
    });
    b.engine.dispose();
  });
});
