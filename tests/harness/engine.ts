/**
 * An engine on a virtual clock with the simulated bench only, for tests that need no hardware.
 */
import { VirtualClock, flushMicrotasks } from '../../src/bus/clock.ts';
import { withFloors } from '../../src/bus/timing.ts';
import { Engine, type EngineOptions } from '../../src/engine/engine.ts';
import type { HardwareTransport } from '../../src/engine/transport.ts';
import { benchA, benchB, channelsB, type Da5lSettings } from '../../src/sim/profile.ts';
import { type ExtraUnit, type TapeBType } from '../../src/sim/settings.ts';
import { extraUnit, Simulator } from '../../src/sim/simulator.ts';
import { SimTransport, type SimLog } from '../../src/transport/sim.ts';

export interface SimEngine {
  readonly clock: VirtualClock;
  readonly sim: Simulator;
  readonly engine: Engine;
  /** Every frame that reached the simulated bus. */
  readonly log: readonly SimLog[];
  /** Run the clock until a promise settles. */
  readonly drive: <T>(p: Promise<T>, limit?: number) => Promise<T>;
  /** Run the clock until the engine has no jobs left. */
  readonly settle: (limit?: number) => Promise<void>;
}

export function simEngine(
  o: {
    extras?: readonly ExtraUnit[];
    options?: Partial<EngineOptions>;
    start?: number;
    /** Driver B with five RGBWAF channels and no Tc, as it was modelled before the bench (ADR 0025). */
    channelsB?: boolean;
    /** Tape B's light type, C5 unless given. */
    tapeB?: TapeBType;
    /** Make the hardware connection, for an engine that has one. */
    make?: (clock: VirtualClock) => HardwareTransport;
    /** Simulator settings for both drivers, in place of the defaults. */
    settings?: Partial<Da5lSettings>;
  } = {},
): SimEngine {
  const clock = new VirtualClock(o.start ?? 1000);
  const set = o.settings ?? {};
  const sim = Simulator.bench({
    at: clock.now(),
    a: benchA(set),
    b: o.channelsB === true ? channelsB(set) : benchB(set),
    ...(o.tapeB === undefined ? {} : { tapeB: o.tapeB }),
  });
  const extras = o.extras ?? [];
  for (const x of extras) sim.add(extraUnit(x, clock.now()));
  const simTransport = new SimTransport(sim, clock, withFloors({}), { keepLog: true });
  const timing = withFloors({});
  const engine = new Engine({
    clock,
    sim,
    simTransport,
    extras,
    ...(o.tapeB === undefined ? {} : { tapeB: o.tapeB }),
    dryTransport: (copy, virtual) => new SimTransport(copy, virtual, timing),
    ...(o.make === undefined ? {} : { hardware: o.make(clock) }),
    ...o.options,
  });
  const drive = async <T>(p: Promise<T>, limit = 3_600_000): Promise<T> => {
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
  const settle = async (limit = 3_600_000) => {
    const end = clock.now() + limit;
    while (engine.snapshot().jobs.length > 0) {
      const n = clock.next();
      if (n === undefined || n > end) throw new Error('Jobs did not finish.');
      await clock.advanceTo(n);
    }
    await clock.advance(10);
  };
  return { clock, sim, engine, log: simTransport.log, drive, settle };
}
