/**
 * U-engine: the engine with the simulated bench, and with a "hardware" transport that is a second
 * simulator behind a transport the test controls. Covers SPEC R1.1, R1.1a, R1.3, R1.5, R1.8, D1 to D3,
 * S1.1, S3, S4 and S4.6.
 */
import { decode, type Command, type Frame } from '../dali/codec.ts';
import { describe, expect, it } from 'vitest';
import { flushMicrotasks, VirtualClock } from '../bus/clock.ts';
import { withFloors } from '../bus/timing.ts';
import { short } from '../dali/address.ts';
import { Da5l } from '../sim/gear.ts';
import { benchA, benchB } from '../sim/profile.ts';
import { Rig } from '../sim/rig.ts';
import { Simulator } from '../sim/simulator.ts';
import { SimTransport, type SimLog } from '../transport/sim.ts';
import { rgbwafCommands, type TxFrame } from '../dali/sequences.ts';
import type { SendResult } from '../safety/types.ts';
import { Engine, HEARTBEAT_LIMIT_MS, type Snapshot } from './engine.ts';
import type { HardwareInfo, HardwareTransport, TransportState } from './transport.ts';

/** A simulator behind a transport whose connection the test controls. */
class FakeHardware implements HardwareTransport {
  readonly kind = 'server';
  readonly inner: SimTransport;
  st: TransportState = 'down';
  attached = true;
  failConnect: string | undefined;
  engine: Engine | undefined;
  constructor(
    readonly sim: Simulator,
    clock: VirtualClock,
  ) {
    this.inner = new SimTransport(sim, clock, withFloors({}), { keepLog: true });
  }
  state(): TransportState {
    return this.st;
  }
  info(): HardwareInfo {
    return { fwMajor: 2, fwMinor: 4, attached: this.attached };
  }
  connect(): Promise<void> {
    if (this.failConnect !== undefined) return Promise.reject(new Error(this.failConnect));
    this.st = 'ready';
    return Promise.resolve();
  }
  disconnect(): Promise<void> {
    this.st = 'down';
    return Promise.resolve();
  }
  send(f: TxFrame): Promise<SendResult> {
    if (this.st !== 'ready') return Promise.resolve({ kind: 'fault', reason: 'down' });
    return this.inner.send(f);
  }
  sendPanic(f: TxFrame): Promise<SendResult> {
    return this.inner.sendPanic(f);
  }
  /** How many frames have been sent to the gear. */
  frames(): number {
    return this.inner.log.length;
  }
  drop(): void {
    this.st = 'down';
    this.engine?.onTransportState('down', 'The connection to the server closed.');
  }
}

function setup(o: { hardware?: boolean; hwSim?: Simulator } = {}) {
  const clock = new VirtualClock(1000);
  const sim = Simulator.bench();
  const simTransport = new SimTransport(sim, clock, withFloors({}), { keepLog: true });
  const hwSim = o.hwSim ?? Simulator.bench({ at: 0 });
  const hw = o.hardware === false ? undefined : new FakeHardware(hwSim, clock);
  const engine = new Engine({
    clock,
    sim,
    simTransport,
    ...(hw === undefined ? {} : { hardware: hw }),
  });
  if (hw !== undefined) hw.engine = engine;
  const drive = async <T>(p: Promise<T>, limit = 600_000): Promise<T> => {
    const st: { done: boolean; failed: boolean; value?: T; error?: unknown } = {
      done: false,
      failed: false,
    };
    p.then(
      (v) => {
        st.done = true;
        st.value = v;
      },
      (e: unknown) => {
        st.done = true;
        st.failed = true;
        st.error = e;
      },
    );
    const end = clock.now() + limit;
    const isDone = () => st.done;
    while (!isDone()) {
      await flushMicrotasks();
      if (isDone()) break;
      const n = clock.next();
      if (n === undefined || n > end) throw new Error('The engine did not finish.');
      await clock.advanceTo(n);
    }
    if (st.failed) throw st.error;
    return st.value as T;
  };
  /** Run the clock until the engine has no jobs left. */
  const settle = async (limit = 600_000) => {
    const end = clock.now() + limit;
    while (engine.snapshot().jobs.length > 0) {
      const n = clock.next();
      if (n === undefined || n > end) throw new Error('Jobs did not finish.');
      await clock.advanceTo(n);
    }
    await clock.advance(10);
  };
  return { clock, sim, simTransport, hw, hwSim, engine, drive, settle };
}

/** The commands in a transport's log from a point on, each decoded with the frame before it. */
const heard = (log: readonly SimLog[], from = 0): Command[] => {
  let prev: Frame | undefined;
  return log.slice(from).flatMap((l) => {
    const c = decode(l.frame.frame, prev);
    prev = l.frame.frame;
    return c === undefined ? [] : [c];
  });
};
const ids = (log: readonly SimLog[], from = 0): string[] => heard(log, from).map((c) => c.id);

/** The gear's level once everything has settled, asked on a copy so the bench is not touched. */
const levelOf = (s: Simulator, n: number): number | 'none' | 'collision' =>
  new Rig(s.fork(), 1e9).ask('QUERY_ACTUAL_LEVEL', n);

describe('the simulated bench', () => {
  it('scans and verifies the bench at start (SPEC S1.1, R14.1)', async () => {
    const { engine, settle } = setup();
    await settle();
    const s = engine.snapshot();
    expect(s.target).toBe('simulator');
    expect(s.devices.map((d) => [d.address, d.verified, d.ceiling])).toEqual([
      [0, true, 'verified'],
      [1, true, 'verified'],
    ]);
    expect(s.devices[0]?.facts?.drive).toBe('tc');
    // Driver B reports colour temperature and three channels (ADR 0025).
    expect(s.devices[1]?.facts?.drive).toBe('tc');
    expect(s.devices[1]?.facts?.colour).toMatchObject({ tc: true, channels: 3 });
    expect(s.devices[0]?.facts?.tcLimits?.coolest).toBeGreaterThan(0);
    expect(s.inventoryStale).toBe(false);
    engine.dispose();
  });

  it('sends commands, raw frames and levels through the governor', async () => {
    const { engine, settle, drive, sim, clock } = setup({ hardware: false });
    await settle();
    const r = await drive(
      engine.request(
        { kind: 'commands', commands: [{ id: 'DAPC', address: short(0), value: 254 }] },
        'ui',
      ),
    );
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.note).toContain('ceiling');
    expect(levelOf(sim, 0)).toBeLessThanOrEqual(220);
    const q = await drive(
      engine.request(
        { kind: 'commands', commands: [{ id: 'QUERY_MAX_LEVEL', address: short(0) }] },
        'ui',
      ),
    );
    expect(q).toEqual({ ok: true, answers: [220] });
    // A raw frame that does not decode is refused by the governor.
    const raw = await drive(engine.request({ kind: 'raw', a: 0x01, b: 0xff }, 'ui'));
    expect(raw.ok).toBe(false);
    const unknown = await drive(
      engine.request({ kind: 'commands', commands: [{ id: 'NOPE' }] }, 'ui'),
    );
    expect(unknown).toEqual({ ok: false, reason: 'Unknown command NOPE.' });
    const bad = await drive(
      engine.request({ kind: 'commands', commands: [{ id: 'DAPC', value: 3 }] }, 'ui'),
    );
    expect(bad.ok).toBe(false);
    // Live levels go through the coalescer and land on the newest value.
    await clock.advance(3000);
    for (const arc of [100, 120, 140, 160])
      await engine.request({ kind: 'level', address: 1, arc }, 'ui');
    await clock.advance(5000);
    expect(levelOf(sim, 1)).toBe(160);
    expect((await engine.request({ kind: 'level', address: 70, arc: 1 }, 'ui')).ok).toBe(false);
    expect((await engine.request({ kind: 'level', address: 1, arc: 255 }, 'ui')).ok).toBe(false);
    engine.dispose();
  });

  it('offers Hardware and Both only with the server (SPEC R1.3)', async () => {
    const { engine } = setup({ hardware: false });
    expect(engine.snapshot().hardwareAvailable).toBe(false);
    const r = await engine.setTarget('hardware', 'ui');
    expect(r.ok).toBe(false);
    expect(engine.snapshot().target).toBe('simulator');
    expect((await engine.setTarget('simulator', 'script')).ok).toBe(false);
    engine.dispose();
  });
});

describe('hardware and Both', () => {
  it('connects with a fresh governor, scans and writes the profile (SPEC R1.1a, S1.1, D1)', async () => {
    const { engine, settle, drive, hwSim } = setup();
    await settle();
    expect((await drive(engine.setTarget('hardware', 'ui'))).ok).toBe(true);
    await settle();
    const s = engine.snapshot();
    expect(s.connection).toBe('ready');
    expect(s.firmware).toBe('2.4');
    expect(s.devices.map((d) => [d.address, d.verified, d.modelled])).toEqual([
      [0, true, true],
      [1, true, true],
    ]);
    // The profile reached the hardware's gear.
    expect(hwSim.byShortAddress(0)?.gear.snapshot().maxLevel).toBe(220);
    engine.dispose();
  });

  it('switches off a driver found lit on connecting, and leaves lights alone on a later scan (S12-G11)', async () => {
    const hwSim = Simulator.bench({ at: 0 });
    // Tape B lit at full before the app connects, as after a change of light type on the bench.
    new Rig(hwSim, 0).to('DAPC', 1, 254);
    const { engine, settle, drive, clock } = setup({ hwSim });
    await settle();
    expect(hwSim.byShortAddress(1)?.gear.levelAt(clock.now())).toBe(254);
    expect((await drive(engine.setTarget('hardware', 'ui'))).ok).toBe(true);
    await settle();
    expect(engine.snapshot().devices.map((d) => d.verified)).toEqual([true, true]);
    expect(hwSim.byShortAddress(1)?.gear.levelAt(clock.now())).toBe(0);
    expect(hwSim.byShortAddress(0)?.gear.levelAt(clock.now())).toBe(0);
    // A scan asked for while a tape is lit does not switch it off.
    expect(
      (await drive(engine.request({ kind: 'apply', address: 0, mirek: 300, arc: 150 }, 'ui'))).ok,
    ).toBe(true);
    await settle();
    await clock.advance(5000);
    expect(hwSim.byShortAddress(0)?.gear.levelAt(clock.now())).toBe(150);
    expect((await drive(engine.rescan('ui'))).ok).toBe(true);
    await settle();
    expect(hwSim.byShortAddress(0)?.gear.levelAt(clock.now())).toBe(150);
    engine.dispose();
  });

  it('starts again from nothing on a change between Hardware and Both', async () => {
    const { engine, settle, drive } = setup();
    await settle();
    await drive(engine.setTarget('hardware', 'ui'));
    await settle();
    engine.unlock('expert', 'ui', true);
    expect(engine.snapshot().unlocks).toEqual(['expert']);
    await drive(engine.setTarget('both', 'ui'));
    // A new connection: nothing verified, nothing unlocked, until its own scan and profile complete.
    const s = engine.snapshot();
    expect(s.unlocks).toEqual([]);
    expect(s.devices).toEqual([]);
    await settle();
    expect(engine.snapshot().devices.every((d) => d.verified)).toBe(true);
    engine.dispose();
  });

  it('explains a line on hardware as it does on the simulator, and sends nothing (ADR 0023, ADR 0028)', async () => {
    const { engine, settle, drive, hw, simTransport } = setup();
    await settle();
    await drive(engine.setTarget('hardware', 'ui'));
    await settle();
    const text = (from: number) =>
      engine
        .snapshot()
        .console.filter((l) => l.seq > from)
        .map((l) => l.text);
    const rows = (out: string[]) =>
      out.filter((l) => l.startsWith('  ')).map((l) => l.trim().split(/ {2,}/)[0]);
    const seq = () => engine.snapshot().console.at(-1)?.seq ?? 0;
    const sentHw = hw?.frames() ?? 0;
    const sentSim = simTransport.log.length;
    let from = seq();
    const r = await drive(engine.console('explain tc 0 3000K 30%', { aliases: new Map() }));
    expect(r.ok).toBe(true);
    const out = text(from);
    expect(out[0]).toBe('explain tc 0 3000K 30%: with the target hardware, this would send:');
    // The colour and the level go together, with no ACTIVATE between them.
    expect(rows(out)).toEqual([
      'dtr0 77',
      'dtr1 1',
      'set-temporary-colour-temperature 0',
      'dapc 0 210',
    ]);
    // A fade setting is written and not read back.
    from = seq();
    await drive(engine.console('explain fade 0 rate 7', { aliases: new Map() }));
    expect(rows(text(from))).toEqual(['dtr0 7', 'set-fade-rate 0']);
    expect(hw?.frames()).toBe(sentHw);
    expect(simTransport.log.length).toBe(sentSim);
    // With the connection gone there is nothing to build for, as the real line answers.
    hw?.drop();
    from = seq();
    await drive(engine.console('explain tc 0 3000K 30%', { aliases: new Map() }));
    expect(text(from)).toEqual([
      'explain tc 0 3000K 30%: with the target hardware, this would send:',
      'refused: Hardware: disconnected.',
      'Nothing would be sent.',
    ]);
    expect(simTransport.log.length).toBe(sentSim);
    engine.dispose();
  });

  it('shows a dropped connection, stops work and sends nothing to the simulator in its place (SPEC R1.8)', async () => {
    const { engine, settle, drive, hw, sim } = setup();
    await settle();
    await drive(engine.setTarget('hardware', 'ui'));
    await settle();
    const before = levelOf(sim, 0);
    hw?.drop();
    const s = engine.snapshot();
    expect(s.connection).toBe('disconnected');
    expect(s.target).toBe('hardware');
    const r = await engine.request(
      { kind: 'commands', commands: [{ id: 'OFF', address: short(0) }] },
      'ui',
    );
    expect(r).toEqual({ ok: false, reason: 'Hardware: disconnected.' });
    expect(levelOf(sim, 0)).toBe(before);
    // Reconnect is a person's choice, and starts afresh.
    expect((await engine.reconnect('script')).ok).toBe(false);
    expect((await drive(engine.reconnect('ui'))).ok).toBe(true);
    await settle();
    expect(engine.snapshot().connection).toBe('ready');
    engine.dispose();
  });

  it('reports a connection that fails, and the hasseb going and coming', async () => {
    const { engine, settle, drive, hw } = setup();
    await settle();
    if (hw === undefined) throw new Error('hardware');
    hw.failConnect = 'The server refused the session token.';
    const r = await drive(engine.setTarget('hardware', 'ui'));
    expect(r).toEqual({ ok: false, reason: 'The server refused the session token.' });
    expect(engine.snapshot().connection).toBe('disconnected');
    hw.failConnect = undefined;
    hw.attached = false;
    expect((await drive(engine.reconnect('ui'))).ok).toBe(false);
    expect(engine.snapshot().connection).toBe('no-hasseb');
    hw.attached = true;
    engine.onDevice(true);
    await settle();
    expect(engine.snapshot().connection).toBe('ready');
    engine.onDevice(false);
    expect(engine.snapshot().connection).toBe('no-hasseb');
    expect(engine.snapshot().devices).toEqual([]);
    engine.dispose();
  });

  it('logs a divergence in Both when the hardware differs from the shadow, and rescans (SPEC R1.5)', async () => {
    const { engine, settle, drive, hwSim, clock } = setup();
    await settle();
    await drive(engine.setTarget('both', 'ui'));
    await settle();
    expect(engine.snapshot().divergences).toEqual([]);
    // Something the app did not send changes the hardware: another master, or a driver doing its own thing.
    const gear = hwSim.byShortAddress(1)?.gear;
    if (gear === undefined) throw new Error('gear');
    hwSim.send({ frame: { a: 0x02, b: 100 }, sendTwice: false, expectReply: false }, clock.now());
    // The background check finds it within a few seconds, and a rescan follows.
    await clock.advance(5000);
    await settle();
    const d = engine.snapshot().divergences;
    expect(d.length).toBeGreaterThan(0);
    expect(d[0]).toMatchObject({
      address: 1,
      command: 'QUERY_ACTUAL_LEVEL',
      shadow: '0',
      hardware: '100',
    });
    // After the rescan the shadow agrees again.
    const count = d.length;
    await clock.advance(5000);
    expect(engine.snapshot().divergences.length).toBe(count);
    engine.clearDivergences();
    expect(engine.snapshot().divergences).toEqual([]);
    engine.dispose();
  });

  it('compares nothing in Hardware, only in Both', async () => {
    const { engine, settle, drive, hwSim, clock } = setup();
    await settle();
    await drive(engine.setTarget('hardware', 'ui'));
    await settle();
    hwSim.send({ frame: { a: 0x02, b: 100 }, sendTwice: false, expectReply: false }, clock.now());
    await drive(
      engine.request(
        { kind: 'commands', commands: [{ id: 'QUERY_ACTUAL_LEVEL', address: short(1) }] },
        'ui',
      ),
    );
    await clock.advance(3000);
    expect(engine.snapshot().divergences).toEqual([]);
    engine.dispose();
  });
});

describe('replaced connections (security review H1)', () => {
  const nonPanicAfterPanic = (hw: FakeHardware, from: number): string[] => {
    const log = hw.inner.log.slice(from);
    const last = log.map((l) => l.panic).lastIndexOf(true);
    return log.slice(last + 1).map((l) => `${String(l.frame.frame.a)},${String(l.frame.frame.b)}`);
  };

  for (const change of ['both', 'simulator', 'reconnect', 'drop', 'unplug'] as const) {
    it(`nothing the old connection queued reaches the bus after panic (${change})`, async () => {
      const { engine, settle, drive, hw, clock } = setup();
      if (hw === undefined) throw new Error('hardware');
      await settle();
      await drive(engine.setTarget('hardware', 'ui'));
      await settle();
      const from = hw.inner.log.length;
      // Work queued on the hardware connection, not yet on the bus.
      // Queries, which the governor always allows, so only the retirement can stop them.
      const queued = [0, 1, 0, 1].map((n) =>
        engine.request(
          { kind: 'commands', commands: [{ id: 'QUERY_ACTUAL_LEVEL', address: short(n) }] },
          'ui',
        ),
      );
      if (change === 'both') void engine.setTarget('both', 'ui');
      else if (change === 'simulator') await engine.setTarget('simulator', 'ui');
      else if (change === 'reconnect') void engine.reconnect('ui');
      else if (change === 'drop') hw.drop();
      else engine.onDevice(false);
      if (change === 'drop') hw.st = 'ready';
      const p = engine.panic();
      await drive(p);
      await clock.advance(5000);
      for (const q of queued) await q;
      expect(nonPanicAfterPanic(hw, from)).toEqual([]);
      // Panic still reaches the real lights, whatever the target (DALI re-review).
      if (change !== 'drop' && change !== 'unplug') {
        const panics = hw.inner.log
          .slice(from)
          .filter((l) => l.panic)
          .map((l) => l.frame.frame);
        expect(panics.slice(-2)).toEqual([
          { a: 0xa1, b: 0x00 },
          { a: 0xff, b: 0x00 },
        ]);
      }
      const sent = hw.inner.log.slice(from).filter((l) => !l.panic);
      // At most the frame already on the wire went out; the rest were dropped.
      expect(sent.length).toBeLessThanOrEqual(1);
      engine.dispose();
    });
  }
});

describe('panic reaches the idle server connection (re-review R1)', () => {
  it('turns the real lights off after a change to Simulator', async () => {
    const { engine, settle, drive, hw, hwSim } = setup();
    if (hw === undefined) throw new Error('hardware');
    await settle();
    await drive(engine.setTarget('hardware', 'ui'));
    await settle();
    const on = await drive(
      engine.request({ kind: 'apply', address: 0, mirek: 300, arc: 120 }, 'ui'),
    );
    expect(on.ok).toBe(true);
    expect(levelOf(hwSim, 0)).toBe(120);
    await drive(engine.setTarget('simulator', 'ui'));
    await drive(engine.panic());
    expect(levelOf(hwSim, 0)).toBe(0);
    engine.dispose();
  });
});

describe('light changes on hardware (ADR 0028)', () => {
  /** A bench on the hardware target, scanned and verified. Its lights are off. */
  const onHardware = async (hwSim?: Simulator) => {
    const s = setup(hwSim === undefined ? {} : { hwSim });
    const { hw } = s;
    if (hw === undefined) throw new Error('hardware');
    await s.settle();
    expect((await s.drive(s.engine.setTarget('hardware', 'ui'))).ok).toBe(true);
    await s.settle();
    const level = (n: number) => s.hwSim.byShortAddress(n)?.gear.levelAt(s.clock.now()) ?? -1;
    const line = async (text: string) => {
      const from = s.engine.snapshot().console.at(-1)?.seq ?? 0;
      const r = await s.drive(s.engine.console(text, { aliases: new Map() }));
      const out = s.engine.snapshot().console.filter((l) => l.seq > from);
      return { r, out: out.map((l) => l.text) };
    };
    return { ...s, hw, level, line };
  };

  for (const target of ['simulator', 'hardware'] as const) {
    it(`Apply sends a colour and a level as one transaction, in under a second (${target})`, async () => {
      const s = setup();
      await s.settle();
      if (target === 'hardware') {
        await s.drive(s.engine.setTarget('hardware', 'ui'));
        await s.settle();
      }
      const log = target === 'hardware' ? s.hw?.inner.log : s.simTransport.log;
      if (log === undefined) throw new Error('log');
      const from = log.length;
      const start = s.clock.now();
      const apply = s.engine.request({ kind: 'apply', address: 0, mirek: 300, arc: 150 }, 'ui');
      // Queued behind it. It could go between the colour and the level only if they were two.
      const query = s.engine.request(
        { kind: 'commands', commands: [{ id: 'QUERY_ACTUAL_LEVEL', address: short(1) }] },
        'ui',
      );
      expect((await s.drive(apply)).ok).toBe(true);
      expect(s.clock.now() - start).toBeLessThan(target === 'hardware' ? 1000 : 250);
      expect((await s.drive(query)).ok).toBe(true);
      expect(ids(log, from)).toEqual([
        'DTR0',
        'DTR1',
        'ENABLE_DEVICE_TYPE',
        'DT8_SET_TEMPORARY_TC',
        'DAPC',
        'QUERY_ACTUAL_LEVEL',
      ]);
      const gear = (target === 'hardware' ? s.hwSim : s.sim).byShortAddress(0)?.gear;
      expect(gear?.levelAt(s.clock.now())).toBe(150);
      expect(Math.round(gear?.colourAt(s.clock.now()).tc ?? 0)).toBe(300);
      s.engine.dispose();
    });
  }

  it('runs a fade of level and colour on a colour driver', async () => {
    const { engine, drive, clock, hwSim, level } = await onHardware();
    const gear = hwSim.byShortAddress(1)?.gear;
    const red = () => gear?.colourAt(clock.now()).ch[0] ?? -1;
    const apply = (arc: number, r: number, b: number) =>
      drive(
        engine.request(
          {
            kind: 'apply',
            address: 1,
            fade: { kind: 'standard', value: 4 },
            channels: [r, 0, b, 0, 0, 255],
            arc,
          },
          'ui',
        ),
      );
    expect((await apply(100, 254, 0)).ok).toBe(true);
    await clock.advance(3000);
    expect([level(1), red()]).toEqual([100, 254]);
    // Fade time 4 is 2 s. Part way through, the level and the colour are both on their way.
    expect((await apply(180, 0, 254)).ok).toBe(true);
    await clock.advance(1000);
    expect(level(1)).toBeGreaterThan(110);
    expect(level(1)).toBeLessThan(170);
    expect(red()).toBeGreaterThan(20);
    expect(red()).toBeLessThan(234);
    await clock.advance(1500);
    expect([level(1), red()]).toEqual([180, 0]);
    engine.dispose();
  });

  it('writes a fade and sends no query after it, from Apply, the console and a scene recall', async () => {
    const { engine, drive, hw, line } = await onHardware();
    const from = hw.inner.log.length;
    for (const fade of [
      { kind: 'standard', value: 4 },
      { kind: 'extended', value: 0x21 },
    ] as const)
      expect(
        (await drive(engine.request({ kind: 'apply', address: 0, fade, arc: 100 }, 'ui'))).ok,
      ).toBe(true);
    expect((await line('fade 0 2s')).r.ok).toBe(true);
    expect((await line('fade 0 rate 7')).r.ok).toBe(true);
    expect(
      await drive(engine.sceneRecall(short(0), 3, { kind: 'standard', value: 2 }, 'ui')),
    ).toEqual({ ok: true });
    const sent = ids(hw.inner.log, from);
    expect(sent.filter((id) => id === 'SET_FADE_TIME')).toHaveLength(4);
    expect(sent).toContain('SET_EXTENDED_FADE_TIME');
    expect(sent).toContain('SET_FADE_RATE');
    expect(sent.filter((id) => id.startsWith('QUERY'))).toEqual([]);
    engine.dispose();
  });

  it('runs a sequence for several drivers with one transaction for each row', async () => {
    const { engine, drive, clock, settle, hw, level } = await onHardware();
    const step = (arc: number, mirek: number) => ({
      target: { kind: 'broadcast' } as const,
      arc,
      colour: { kind: 'tc', mirek } as const,
      durationMs: 4000,
    });
    const from = hw.inner.log.length;
    expect(
      await drive(
        engine.runDesign(
          { kind: 'sequence', sequence: { name: 'Both', steps: [step(150, 370), step(80, 200)] } },
          'ui',
        ),
      ),
    ).toEqual({ ok: true });
    await clock.advance(100);
    // A query queued while the first row is on the bus waits for the whole row.
    const query = engine.request(
      { kind: 'commands', commands: [{ id: 'QUERY_STATUS', address: short(0) }] },
      'ui',
    );
    expect((await drive(query)).ok).toBe(true);
    await settle();
    await clock.advance(3000);
    expect(engine.snapshot().lastRun).toMatchObject({ outcome: 'finished' });
    expect([level(0), level(1)]).toEqual([80, 80]);
    const row = (fade: boolean) => [
      ...(fade ? ['DTR0', 'SET_FADE_TIME'] : []),
      'DTR0',
      'DTR1',
      'ENABLE_DEVICE_TYPE',
      'DT8_SET_TEMPORARY_TC',
      'DAPC',
    ];
    const sent = ids(hw.inner.log, from);
    expect(sent.filter((id) => id !== 'QUERY_STATUS')).toEqual([
      ...row(true),
      ...row(true),
      ...row(false),
      ...row(false),
    ]);
    expect(sent.indexOf('QUERY_STATUS')).toBe(row(true).length);
    engine.dispose();
  });

  it('takes a level alone, and counts the driver as its brightest mix until its colour is set', async () => {
    // Driver B was left on its channels. The scan reads that, and not what each channel holds.
    const hwSim = Simulator.bench({ at: 0 });
    new Rig(hwSim, 0).run(rgbwafCommands(short(1), [254, 0, 0, 0, 0, 255]));
    const { engine, drive, clock, level } = await onHardware(hwSim);
    // Driver A has whites only, which count as one channel whatever their colour.
    const white = await drive(engine.request({ kind: 'apply', address: 0, arc: 200 }, 'ui'));
    expect(white).toEqual({ ok: true, answers: [] });
    // Driver B could be showing all three of its channels in full, so the level is lowered to fit.
    const before = await drive(engine.request({ kind: 'apply', address: 1, arc: 200 }, 'ui'));
    expect(before.ok && before.note).toMatch(/^Level lowered to \d+ so the colour mix stays/);
    await clock.advance(1000);
    expect(level(0)).toBe(200);
    expect(level(1)).toBeGreaterThan(0);
    expect(level(1)).toBeLessThan(200);
    // With a colour this session set, the level goes as asked.
    const after = await drive(
      engine.request(
        { kind: 'apply', address: 1, channels: [254, 0, 0, 0, 0, 255], arc: 200 },
        'ui',
      ),
    );
    expect(after).toEqual({ ok: true, answers: [] });
    await clock.advance(1000);
    expect(level(1)).toBe(200);
    engine.dispose();
  });

  it('sends a group command straight after the group is made, with no scan', async () => {
    const { engine, clock, line, hw, level } = await onHardware();
    expect((await line('group 0,1 add 5')).r.ok).toBe(true);
    const from = hw.inner.log.length;
    expect((await line('level g5 90')).r.ok).toBe(true);
    expect(ids(hw.inner.log, from)).toEqual(['DAPC']);
    await clock.advance(1000);
    expect([level(0), level(1)]).toEqual([90, 90]);
    // A driver taken out of the group is left alone by the next one.
    expect((await line('group 1 remove 5')).r.ok).toBe(true);
    expect((await line('level g5 40')).r.ok).toBe(true);
    await clock.advance(1000);
    expect([level(0), level(1)]).toEqual([40, 90]);
    engine.dispose();
  });

  it('starts a DAPC sequence for a moving level control on a colour driver, and keeps it going', async () => {
    const { engine, drive, clock, hw, level } = await onHardware();
    const on = await drive(
      engine.request({ kind: 'apply', address: 0, mirek: 300, arc: 120 }, 'ui'),
    );
    expect(on.ok).toBe(true);
    await clock.advance(1000);
    const from = hw.inner.log.length;
    for (const arc of [130, 140, 150, 160]) {
      await engine.request({ kind: 'level', address: 0, arc, live: true }, 'ui');
      await clock.advance(140);
    }
    await clock.advance(1000);
    expect(ids(hw.inner.log, from)).toEqual([
      'ENABLE_DAPC_SEQUENCE',
      ...['DAPC', 'DAPC', 'DAPC', 'DAPC'],
    ]);
    expect(level(0)).toBe(160);
    engine.dispose();
  });

  it('holds a flashing sequence to three flashes a second, though nothing checks it ahead', async () => {
    const { engine, drive, settle, hw } = await onHardware();
    const step = (arc: number) => ({
      target: short(0),
      arc,
      colour: { kind: 'none' } as const,
      durationMs: 0,
    });
    const steps = Array.from({ length: 6 }, () => [step(200), step(0)]).flat();
    const from = hw.inner.log.length;
    expect(
      await drive(engine.runDesign({ kind: 'sequence', sequence: { name: 'Flash', steps } }, 'ui')),
    ).toEqual({ ok: true });
    await settle();
    expect(engine.snapshot().lastRun?.outcome).toBe('finished');
    const on = hw.inner.log
      .slice(from)
      .filter((l) => {
        const c = decode(l.frame.frame);
        return c?.id === 'DAPC' && c.value === 200;
      })
      .map((l) => l.at);
    expect(on).toHaveLength(6);
    for (let i = 3; i < on.length; i++)
      expect((on[i] ?? 0) - (on[i - 3] ?? 0)).toBeGreaterThanOrEqual(1000);
    engine.dispose();
  });

  it('drops the level when panic comes part way through an Apply, and never sends it later', async () => {
    const { engine, drive, clock, hw, level } = await onHardware();
    const from = hw.inner.log.length;
    const apply = engine.request({ kind: 'apply', address: 0, mirek: 300, arc: 150 }, 'ui');
    await clock.advance(300);
    expect(ids(hw.inner.log, from)[0]).toBe('DTR0');
    await drive(engine.panic());
    expect(await drive(apply)).toMatchObject({ ok: false, kind: 'dropped' });
    expect(engine.resume('ui').ok).toBe(true);
    await clock.advance(6000);
    expect(ids(hw.inner.log, from)).not.toContain('DAPC');
    expect(level(0)).toBe(0);
    engine.dispose();
  });

  it('a newer level goes after an Apply still on the bus, so the newest one stays', async () => {
    const { engine, drive, clock, level } = await onHardware();
    const apply = engine.request({ kind: 'apply', address: 0, mirek: 300, arc: 150 }, 'ui');
    await clock.advance(200);
    await engine.request({ kind: 'level', address: 0, arc: 90 }, 'ui');
    expect((await drive(apply)).ok).toBe(true);
    await clock.advance(2000);
    expect(level(0)).toBe(90);
    engine.dispose();
  });
});

describe('a level the flash limit holds back (ADR 0028)', () => {
  const FLASH = 'Flash limit: more than three flashes a second (A0).';

  /** A0 flashed three times on the simulator, then asked on once more, which has to wait. */
  const waiting = async () => {
    const s = setup({ hardware: false });
    await s.settle();
    for (const arc of [200, 0, 200, 0, 200, 0]) {
      await s.engine.request({ kind: 'level', address: 0, arc }, 'ui');
      await s.clock.advance(60);
    }
    await s.engine.request({ kind: 'level', address: 0, arc: 200 }, 'ui');
    await s.clock.advance(60);
    const feedback = () => s.engine.snapshot().feedback.find((f) => f.key === 'level:0');
    expect(feedback()).toMatchObject({ state: 'waiting', text: `Waiting: ${FLASH}` });
    const from = s.simTransport.log.length;
    const levels = () => heard(s.simTransport.log, from).filter((c) => c.id === 'DAPC');
    expect(levelOf(s.sim, 0)).toBe(0);
    return { ...s, feedback, levels };
  };

  it('goes out once the second has passed', async () => {
    const { engine, clock, sim, feedback, levels } = await waiting();
    await clock.advance(1000);
    expect(feedback()?.state).toBe('sent');
    expect(levels()).toHaveLength(1);
    expect(levelOf(sim, 0)).toBe(200);
    engine.dispose();
  });

  it('is refused to Apply with its reason and the time to try again', async () => {
    const { engine, drive, clock } = await waiting();
    engine.stopRunners('test');
    const apply = () =>
      drive(engine.request({ kind: 'apply', address: 0, mirek: 300, arc: 200 }, 'ui'));
    const r = await apply();
    if (r.ok || r.retryAt === undefined) throw new Error('not held');
    expect(r).toMatchObject({ kind: 'refused', reason: FLASH });
    expect(r.retryAt).toBeGreaterThan(clock.now());
    expect(r.retryAt).toBeLessThan(clock.now() + 1000);
    // The time it gives is one that works.
    await clock.advanceTo(r.retryAt);
    expect((await apply()).ok).toBe(true);
    engine.dispose();
  });

  it('never goes out after a stop (S8b-M3)', async () => {
    const { engine, clock, sim, levels } = await waiting();
    engine.stopRunners('test');
    await clock.advance(6000);
    expect(levels()).toEqual([]);
    expect(levelOf(sim, 0)).toBe(0);
    engine.dispose();
  });

  it('never goes out after panic and resume', async () => {
    const { engine, drive, clock, sim, levels } = await waiting();
    await drive(engine.panic());
    expect(engine.resume('ui').ok).toBe(true);
    await clock.advance(6000);
    expect(levels()).toEqual([]);
    expect(levelOf(sim, 0)).toBe(0);
    engine.dispose();
  });

  it('gives way to a newer level', async () => {
    const { engine, clock, sim, levels } = await waiting();
    await engine.request({ kind: 'level', address: 0, arc: 0 }, 'ui');
    await clock.advance(6000);
    // The 200 that waited is gone: only the newest value was kept.
    expect(levels().map((c) => c.value)).toEqual([0]);
    expect(levelOf(sim, 0)).toBe(0);
    engine.dispose();
  });
});

describe('panic and the latch (SPEC S4)', () => {
  it('stops everything, sends TERMINATE and OFF on every connection, and holds until a person resumes', async () => {
    const { engine, settle, drive, hw, simTransport, clock } = setup();
    await settle();
    await drive(engine.setTarget('hardware', 'ui'));
    // Panic in the middle of the connect scan.
    await clock.advance(300);
    const p = engine.panic();
    expect(engine.snapshot().latched).toBe(true);
    await drive(p);
    const simPanics = simTransport.log.filter((l) => l.panic).map((l) => l.frame.frame);
    expect(simPanics).toEqual([
      { a: 0xa1, b: 0x00 },
      { a: 0xff, b: 0x00 },
    ]);
    expect(hw?.inner.log.filter((l) => l.panic)).toHaveLength(2);
    await settle();
    expect(engine.snapshot().jobs).toEqual([]);
    const r = await drive(
      engine.request(
        { kind: 'commands', commands: [{ id: 'QUERY_ACTUAL_LEVEL', address: short(0) }] },
        'ui',
      ),
    );
    expect(r.ok).toBe(false);
    expect(engine.resume('script').ok).toBe(false);
    expect(engine.resume('ui').ok).toBe(true);
    expect(engine.snapshot().latched).toBe(false);
    engine.dispose();
  });

  it('a new hardware connection made while latched starts latched', async () => {
    const { engine, settle, drive } = setup();
    await settle();
    await drive(engine.panic());
    await drive(engine.setTarget('hardware', 'ui'));
    await settle();
    expect(engine.snapshot().latched).toBe(true);
    // The scan was refused by the latch, so nothing is verified.
    expect(engine.snapshot().devices.every((d) => !d.verified)).toBe(true);
    engine.dispose();
  });

  it('stops runners when a visible page stops sending heartbeats (SPEC S4.6)', async () => {
    const { engine, clock } = setup({ hardware: false });
    engine.heartbeat(true);
    // The start-up scan is running. No heartbeats arrive.
    await clock.advance(HEARTBEAT_LIMIT_MS + 1100);
    expect(engine.snapshot().notices.some((n) => n.includes('could not offer Panic'))).toBe(true);
    expect(engine.snapshot().jobs).toEqual([]);
    engine.dispose();
  });

  it('a hidden page is exempt from the heartbeat', async () => {
    const { engine, clock, settle } = setup({ hardware: false });
    engine.heartbeat(false);
    await clock.advance(HEARTBEAT_LIMIT_MS + 1100);
    expect(engine.snapshot().notices).toEqual([]);
    await settle();
    expect(engine.snapshot().devices.every((d) => d.verified)).toBe(true);
    engine.dispose();
  });
});

describe('settings', () => {
  it('lowers the ceiling at once and rewrites MAX LEVEL; raising needs a confirmation', async () => {
    const { engine, settle, drive, sim } = setup({ hardware: false });
    await settle();
    expect((await drive(engine.setCeiling(200, 'ui'))).ok).toBe(true);
    await settle();
    expect(engine.snapshot().ceilingArc).toBe(200);
    expect(sim.byShortAddress(0)?.gear.snapshot().maxLevel).toBe(200);
    expect((await drive(engine.setCeiling(230, 'script', true))).ok).toBe(false);
    expect((await drive(engine.setCeiling(230, 'ui', false))).ok).toBe(false);
    expect((await drive(engine.setCeiling(230, 'ui', true))).ok).toBe(true);
    await settle();
    expect(engine.snapshot().ceilingArc).toBe(230);
    expect(engine.snapshot().devices.every((d) => d.ceiling === 'verified')).toBe(true);
    engine.dispose();
  });

  it('unlocks for a person who confirms, and locks one or all', () => {
    const { engine } = setup({ hardware: false });
    expect(engine.unlock('reset', 'script', true).ok).toBe(false);
    expect(engine.unlock('reset', 'ui', false).ok).toBe(false);
    expect(engine.snapshot().unlocks).toEqual([]);
    expect(engine.unlock('reset', 'ui', true).ok).toBe(true);
    expect(engine.unlock('expert', 'console', true).ok).toBe(true);
    expect(engine.snapshot().unlocks).toEqual(['reset', 'expert']);
    engine.lock('reset');
    expect(engine.snapshot().unlocks).toEqual(['expert']);
    engine.lock();
    expect(engine.snapshot().unlocks).toEqual([]);
    engine.dispose();
  });

  it('re-applies the profile and rescans on request', async () => {
    const { engine, settle, drive } = setup({ hardware: false });
    await settle();
    expect((await engine.rescan('script')).ok).toBe(false);
    expect((await engine.reapplyProfile('script')).ok).toBe(false);
    expect((await drive(engine.reapplyProfile('ui'))).ok).toBe(true);
    expect((await drive(engine.rescan('ui'))).ok).toBe(true);
    expect(engine.snapshot().devices).toHaveLength(2);
    engine.dispose();
  });

  it('tells subscribers about changes', async () => {
    const { engine, settle } = setup({ hardware: false });
    const seen: Snapshot[] = [];
    const off = engine.subscribe((s) => seen.push(s));
    await settle();
    expect(seen.length).toBeGreaterThan(2);
    off();
    const n = seen.length;
    engine.lock();
    expect(seen.length).toBe(n);
    engine.dispose();
  });
});

describe('commissioning (SPEC D3)', () => {
  it('needs a person, the reset unlock and the typed word, then gives free addresses and verifies them', async () => {
    const hwSim = Simulator.bench({ at: 0 });
    hwSim.add({ id: 'C', gear: new Da5l(benchA(), { shortAddress: null, at: 0, seed: 77 }) });
    hwSim.add({ id: 'D', gear: new Da5l(benchB(), { shortAddress: null, at: 0, seed: 99 }) });
    const { engine, settle, drive } = setup({ hwSim });
    await settle();
    await drive(engine.setTarget('hardware', 'ui'));
    await settle();
    expect((await engine.commission('script', 'commission')).ok).toBe(false);
    expect((await engine.commission('ui', 'commission')).ok).toBe(false);
    engine.unlock('reset', 'ui', true);
    expect((await engine.commission('ui', 'yes')).ok).toBe(false);
    const r = await drive(engine.commission('ui', 'commission'));
    expect(r).toEqual({ ok: true });
    const s = engine.snapshot();
    expect(s.commission?.assigned.map((a) => a.address).sort()).toEqual([2, 3]);
    expect(s.commission?.problems).toEqual([]);
    expect(hwSim.unit('C')?.gear.shortAddress).not.toBeNull();
    expect(s.devices.map((d) => [d.address, d.verified])).toEqual([
      [0, true],
      [1, true],
      [2, true],
      [3, true],
    ]);
    engine.dispose();
  }, 60_000);
});

describe('commissioning with a shared random address (DALI review 3)', () => {
  async function run(c: number[], d: number[]) {
    const hwSim = Simulator.bench({ at: 0 });
    hwSim.add({
      id: 'C',
      gear: new Da5l(benchA(), { shortAddress: null, at: 0, randomPreload: c }),
    });
    hwSim.add({
      id: 'D',
      gear: new Da5l(benchB(), { shortAddress: null, at: 0, randomPreload: d }),
    });
    const { engine, settle, drive } = setup({ hwSim });
    await settle();
    await drive(engine.setTarget('hardware', 'ui'));
    await settle();
    engine.unlock('reset', 'ui', true);
    await drive(engine.commission('ui', 'commission'));
    const result = engine.snapshot().commission;
    engine.dispose();
    return { result, c: hwSim.unit('C')?.gear.shortAddress, d: hwSim.unit('D')?.gear.shortAddress };
  }

  it('randomises again, and gives each driver its own address', async () => {
    const { result, c, d } = await run([0x123456, 0x200000], [0x123456, 0x300000]);
    expect(result?.problems).toEqual([]);
    expect([c, d].sort()).toEqual([2, 3]);
  }, 60_000);

  it('gives up rather than share an address when the clash never clears', async () => {
    const same = Array.from({ length: 10 }, () => 0x0abcde);
    const { result, c, d } = await run(same, same);
    expect(result?.problems.join(' ')).toContain('kept choosing the same random address');
    expect(c).toBeNull();
    expect(d).toBeNull();
  }, 60_000);
});

describe('the hardware check', () => {
  it('runs every automatic step on the bench and records manual ones', async () => {
    const { engine, settle, drive } = setup();
    await settle();
    await drive(engine.setTarget('hardware', 'ui'));
    await settle();
    const auto = [
      'p2-device-types',
      'p2-colour-features',
      'p2-assigned-colours',
      'p2-limits',
      'p2-power-levels',
      'p2-fades',
      'p2-curve-features',
      'p2-tc-limits',
      'p2-scenes-groups',
      'p2-colour-as-shipped',
      'p2-versions',
      'p3-status-report',
      'p3-empty-address',
      'p3-throughput',
      'p4-profile',
    ];
    for (const id of auto) {
      const r = await drive(engine.runCheck(id, 'ui'));
      expect([id, r]).toEqual([id, { ok: true }]);
    }
    expect(
      (await drive(engine.runCheck('p3-unplug', 'ui', { note: 'The fault showed.' }))).ok,
    ).toBe(true);
    expect((await drive(engine.runCheck('p4-power-cycle', 'ui', { skip: true }))).ok).toBe(true);
    const report = JSON.parse(engine.checkReportText()) as {
      steps: { id: string; status: string; values?: unknown; note?: string }[];
    };
    const by = new Map(report.steps.map((s) => [s.id, s]));
    expect(by.get('p2-limits')?.values).toEqual({
      A0: {
        physicalMinimum: expect.any(Number) as number,
        min: expect.any(Number) as number,
        max: 220,
      },
      A1: {
        physicalMinimum: expect.any(Number) as number,
        min: expect.any(Number) as number,
        max: 220,
      },
    });
    expect(by.get('p3-unplug')).toMatchObject({ status: 'recorded', note: 'The fault showed.' });
    expect(by.get('p4-power-cycle')?.status).toBe('skipped');
    expect(by.get('p4-stop-server')?.status).toBe('not run');
    engine.clearCheck();
    expect(engine.snapshot().check).toEqual([]);
    engine.dispose();
  }, 60_000);

  it('runs the confirm steps only with a confirmation and their unlock', async () => {
    const { engine, settle, drive, hwSim } = setup();
    await settle();
    await drive(engine.setTarget('hardware', 'ui'));
    await settle();
    expect((await engine.runCheck('p2-store-tc-limit', 'ui')).ok).toBe(false);
    expect(await engine.runCheck('p2-store-tc-limit', 'ui', { confirmed: true })).toEqual({
      ok: false,
      reason: 'This step needs the expert unlock.',
    });
    engine.unlock('expert', 'ui', true);
    expect(await drive(engine.runCheck('p2-store-tc-limit', 'ui', { confirmed: true }))).toEqual({
      ok: true,
    });
    expect(
      await drive(engine.runCheck('p3-store-gear-features', 'ui', { confirmed: true })),
    ).toEqual({ ok: true });
    expect(await drive(engine.runCheck('p4-max-below-level', 'ui', { confirmed: true }))).toEqual({
      ok: true,
    });
    expect(hwSim.byShortAddress(0)?.gear.snapshot().maxLevel).toBe(220);
    expect(
      await drive(engine.runCheck('p4-system-failure-fade', 'ui', { confirmed: true })),
    ).toEqual({ ok: true });
    expect(await drive(engine.runCheck('p4-panic-in-flight', 'ui', { confirmed: true }))).toEqual({
      ok: true,
    });
    expect(engine.snapshot().latched).toBe(true);
    const report = JSON.parse(engine.checkReportText()) as {
      steps: { id: string; values?: Record<string, unknown> }[];
    };
    const tc = report.steps.find((s) => s.id === 'p2-store-tc-limit');
    expect(tc?.values?.['changed']).toBe(true);
    expect(tc?.values?.['restored']).toBe(true);
    const gf = report.steps.find((x) => x.id === 'p3-store-gear-features');
    expect([gf?.values?.['changed'], gf?.values?.['restored']]).toEqual([true, true]);
    const inFlight = report.steps.find((x) => x.id === 'p4-panic-in-flight');
    expect(typeof inFlight?.values?.['inFlight']).toBe('boolean');
    expect((await engine.runCheck('nope', 'ui')).ok).toBe(false);
    expect((await engine.runCheck('p2-limits', 'script')).ok).toBe(false);
    engine.dispose();
  }, 60_000);
});
