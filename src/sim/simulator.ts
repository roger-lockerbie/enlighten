/**
 * The simulated bus: every gear hears every frame, and two answers at once are a framing error
 * (`docs/research/dali.md` section 1).
 */
import type { Address } from '../dali/address.ts';
import type { Frame } from '../dali/codec.ts';
import type { BusReply } from '../dali/reply.ts';
import type { TxFrame } from '../dali/sequences.ts';
import { Da5l, type ChannelDrive, type Da5lOptions } from './gear.ts';
import {
  benchA,
  benchB,
  channelsB,
  OUTPUT_INDEXES,
  type Da5lProfile,
  type LightType,
  type OutputIndex,
} from './profile.ts';
import {
  BENCH_ADDRESS,
  driverAddresses,
  extraId,
  extraProfile,
  unitProfile,
  type BenchUnit,
  type ExtraUnit,
  type TapeBType,
  type UnitSetup,
} from './settings.ts';

/** From the start of the first copy of a send-twice pair to the start of the second: one frame and a priority 1 settle. */
export const SEND_TWICE_GAP_MS = 14.2 + 14.0;

/** One gear on the bus: a whole driver, or one of the five outputs of a driver in 5C. */
export interface SimUnit {
  /** A stable name for the gear, since short addresses can change. */
  readonly id: string;
  readonly gear: Da5l;
  /** The driver this gear is part of. Absent means the gear is a whole driver, named by its id. */
  readonly driver?: string;
  /** In 5C: which of the driver's outputs this gear is. */
  readonly output?: OutputIndex;
}

/** The driver a unit is part of. */
export const driverOf = (u: SimUnit): string => u.driver ?? u.id;

export class Simulator {
  private readonly units: SimUnit[];

  constructor(units: SimUnit[]) {
    this.units = units;
  }

  /**
   * The bench as SPEC R14.1 sets it: driver A at address 0 in C2, and driver B at address 1 in C5, or
   * at 1 to 5 in 5C. `tapeB` sets B's light type. Without it B keeps the light type of its profile,
   * which is C5 unless given.
   */
  static bench(
    opts: { a?: Da5lProfile; b?: Da5lProfile; tapeB?: TapeBType; at?: number } = {},
  ): Simulator {
    const a = opts.a ?? benchA();
    const b = opts.b ?? benchB();
    const at = opts.at ?? 0;
    return new Simulator([
      ...driverUnits({ unit: 'A', lightType: a.lightType, setup: a, at }),
      ...driverUnits({ unit: 'B', lightType: opts.tapeB ?? b.lightType, setup: b, at }),
    ]);
  }

  /**
   * The bench with driver B presenting five RGBWAF channels. The bench did not measure this (ADR
   * 0025). It stays for the tests of the rules for gear with channels and no Tc.
   */
  static benchWithChannels(opts: { a?: Da5lProfile; at?: number } = {}): Simulator {
    return Simulator.bench({ ...opts, b: channelsB() });
  }

  static of(profiles: { id: string; profile: Da5lProfile; opts?: Da5lOptions }[]): Simulator {
    return new Simulator(profiles.map((p) => ({ id: p.id, gear: new Da5l(p.profile, p.opts) })));
  }

  get all(): readonly SimUnit[] {
    return this.units;
  }

  /** Add a unit: the hardware shadow grows one per address a scan finds (ADR 0011). */
  add(unit: SimUnit): void {
    this.units.push(unit);
  }

  /** Put a unit in place of any that match, or add it. */
  replace(unit: SimUnit, match: (u: SimUnit) => boolean): void {
    const i = this.units.findIndex(match);
    if (i >= 0) this.units.splice(i, 1, unit);
    else this.units.push(unit);
  }

  /** Take out every unit that matches. */
  remove(match: (u: SimUnit) => boolean): void {
    for (let i = this.units.length - 1; i >= 0; i--) {
      const u = this.units[i];
      if (u !== undefined && match(u)) this.units.splice(i, 1);
    }
  }

  unit(id: string): SimUnit | undefined {
    return this.units.find((u) => u.id === id);
  }

  /** Every unit of a driver, in order: one, or the five outputs of a driver in 5C. */
  unitsOf(driver: string): SimUnit[] {
    return this.units.filter((u) => driverOf(u) === driver);
  }

  /**
   * Put a set of units in place of all of a driver's, where its first one stood, or add them at the
   * end when the driver is not there. The other units keep their order.
   */
  replaceDriver(driver: string, units: readonly SimUnit[]): void {
    const i = this.units.findIndex((u) => driverOf(u) === driver);
    this.remove((u) => driverOf(u) === driver);
    this.units.splice(i < 0 ? this.units.length : i, 0, ...units);
  }

  /** The gear that a frame to this address reaches now. */
  reached(a: Address): SimUnit[] {
    return this.units.filter((u) => u.gear.hears(a));
  }

  byShortAddress(n: number): SimUnit | undefined {
    return this.units.find((u) => u.gear.shortAddress === n);
  }

  /** One forward frame, ending at `at`. */
  deliver(frame: Frame, at: number): BusReply {
    const answers: number[] = [];
    for (const u of this.units) {
      const r = u.gear.receive(frame, at);
      if (r !== undefined) answers.push(r);
    }
    if (answers.length > 1) return { kind: 'collision' };
    const only = answers[0];
    return only === undefined ? { kind: 'none' } : { kind: 'value', byte: only };
  }

  /** A frame as the transport sends it: twice, `SEND_TWICE_GAP_MS` apart, when flagged. */
  send(tx: TxFrame, at: number, gap = SEND_TWICE_GAP_MS): BusReply {
    const first = this.deliver(tx.frame, at);
    if (!tx.sendTwice) return first;
    return this.deliver(tx.frame, at + gap);
  }

  outputAt(t: number): Map<string, ChannelDrive> {
    return new Map(this.units.map((u) => [u.id, u.gear.outputAt(t)]));
  }

  /** The latest time any fade or scheduled change ends. */
  settlesAt(): number {
    return Math.max(...this.units.map((u) => u.gear.settlesAt()));
  }

  powerDown(at: number): void {
    for (const u of this.units) u.gear.powerDown(at);
  }

  powerUp(at: number): void {
    for (const u of this.units) u.gear.powerUp(at);
  }

  busDown(at: number): void {
    for (const u of this.units) u.gear.busDown(at);
  }

  busUp(at: number): void {
    for (const u of this.units) u.gear.busUp(at);
  }

  /** An independent copy, for predicting what a transaction would do. */
  fork(): Simulator {
    return new Simulator(this.units.map((u) => ({ ...u, gear: u.gear.clone() })));
  }
}

export interface DriverOptions {
  readonly unit: BenchUnit;
  readonly lightType: LightType;
  readonly setup: UnitSetup;
  /**
   * The first short address, or null for none. Left out, it is the bench address (0 for A, 1 for B),
   * or none for a fresh driver.
   */
  readonly base?: number | null;
  /** The time the units start at. */
  readonly at?: number;
  /**
   * Start as the driver comes out of a change of light type: lit at 254 with its limits at 254, and
   * with no short address unless `base` gives the one set again at the buttons.
   */
  readonly fresh?: boolean;
}

/** Driver B's random address seed. In 5C each output adds its index, so the five draw apart. */
const SEED_B = 0x1234567;

/**
 * The units of one bench driver: one, named by the driver, or in 5C five, named `B.0` to `B.4` in
 * address order. Throws a RangeError when the addresses do not fit, as a first address above 59 in
 * 5C does not.
 */
export function driverUnits(o: DriverOptions): SimUnit[] {
  const fresh = o.fresh === true;
  const base = o.base === undefined ? (fresh ? null : BENCH_ADDRESS[o.unit]) : o.base;
  const addresses = base === null ? [] : driverAddresses(o.lightType, base);
  const gear = (output: OutputIndex) =>
    new Da5l(unitProfile(o.unit, o.setup, o.lightType, output), {
      shortAddress: addresses[output] ?? null,
      at: o.at ?? 0,
      fresh,
      ...(o.unit === 'B' ? { seed: SEED_B + output } : {}),
    });
  if (o.lightType !== '5C') return [{ id: o.unit, driver: o.unit, gear: gear(0) }];
  return OUTPUT_INDEXES.map((output) => ({
    id: `${o.unit}.${String(output)}`,
    driver: o.unit,
    output,
    gear: gear(output),
  }));
}

/** The simulated unit for an extra driver, off and at its address. Each has its own seed. */
export function extraUnit(extra: ExtraUnit, at: number): SimUnit {
  return {
    id: extraId(extra.address),
    gear: new Da5l(extraProfile(extra), {
      shortAddress: extra.address,
      at,
      seed: 0x2468ace + extra.address,
    }),
  };
}
