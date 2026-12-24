/** U-sim: the units of a driver in each light type, and the changes a simulator makes to them. */
import { describe, expect, it } from 'vitest';
import { broadcast, unaddressed } from '../dali/address.ts';
import { decodeStatus } from '../dali/reply.ts';
import type { LightType } from './profile.ts';
import { Rig } from './rig.ts';
import { DEFAULT_SETUP, type BenchUnit } from './settings.ts';
import { driverOf, driverUnits, extraUnit, Simulator, type DriverOptions } from './simulator.ts';

const units = (unit: BenchUnit, lightType: LightType, more: Partial<DriverOptions> = {}) =>
  driverUnits({ unit, lightType, setup: DEFAULT_SETUP[unit], ...more });

const ids = (sim: Simulator) => sim.all.map((u) => u.id);
const addresses = (sim: Simulator, driver: string) =>
  sim.unitsOf(driver).map((u) => u.gear.shortAddress);
const FIVE = ['B.0', 'B.1', 'B.2', 'B.3', 'B.4'];

describe('the units of a driver', () => {
  it('is one unit in C2 and C5, and five in 5C at addresses in a row', () => {
    const c5 = Simulator.bench();
    expect(ids(c5)).toEqual(['A', 'B']);
    expect(addresses(c5, 'B')).toEqual([1]);
    expect(c5.unit('B')?.output).toBeUndefined();

    const five = Simulator.bench({ tapeB: '5C' });
    expect(ids(five)).toEqual(['A', ...FIVE]);
    expect(addresses(five, 'B')).toEqual([1, 2, 3, 4, 5]);
    expect(five.unitsOf('B').map((u) => u.output)).toEqual([0, 1, 2, 3, 4]);
    expect(five.unitsOf('B').map((u) => u.gear.profile.output)).toEqual([0, 1, 2, 3, 4]);
    expect(five.unit('B')).toBeUndefined();
  });

  it('keeps the settings of a set-up in each of the five', () => {
    const setup = { presentation: 'tc' as const, settings: { physicalMinimum: 20 } };
    for (const u of units('B', '5C', { setup }))
      expect(u.gear.profile.settings.physicalMinimum).toBe(20);
  });

  it('takes a first address, and refuses one that leaves no room for five', () => {
    expect(units('B', '5C', { base: 59 }).map((u) => u.gear.shortAddress)).toEqual([
      59, 60, 61, 62, 63,
    ]);
    expect(() => units('B', '5C', { base: 60 })).toThrow(/from 0 to 59, not 60/);
    expect(units('B', 'C5', { base: 60 })[0]?.gear.shortAddress).toBe(60);
    expect(units('B', '5C', { base: null }).map((u) => u.gear.shortAddress)).toEqual(
      Array(5).fill(null),
    );
  });

  it('finds the units of any driver by its name', () => {
    const sim = Simulator.bench({ tapeB: '5C' });
    sim.add(extraUnit({ address: 9, lightType: 'C5' }, 0));
    expect(sim.unitsOf('A').map((u) => u.id)).toEqual(['A']);
    expect(sim.unitsOf('B').map((u) => u.id)).toEqual(FIVE);
    expect(sim.unitsOf('X9').map((u) => u.id)).toEqual(['X9']);
    expect(sim.unitsOf('B.0')).toEqual([]);
    expect(sim.all.map(driverOf)).toEqual(['A', 'B', 'B', 'B', 'B', 'B', 'X9']);
  });

  it('draws a different random address for every gear on the bus', () => {
    const r = new Rig(Simulator.bench({ tapeB: '5C' }));
    for (const address of [6, 7, 8, 9]) r.sim.add(extraUnit({ address, lightType: 'C5' }, 0));
    r.send({ id: 'INITIALISE', value: 0 });
    r.send({ id: 'RANDOMISE' });
    const drawn = r.sim.all.map((u) => u.gear.snapshot().randomAddress);
    expect(drawn).not.toContain(0xffffff);
    expect(new Set(drawn).size).toBe(10);
  });
});

describe('changing a driver', () => {
  it("puts one light type's units where the other's were", () => {
    const sim = Simulator.bench();
    sim.add(extraUnit({ address: 9, lightType: 'C2' }, 0));
    sim.replaceDriver('B', units('B', '5C'));
    expect(ids(sim)).toEqual(['A', ...FIVE, 'X9']);
    sim.replaceDriver('B', units('B', 'C5'));
    expect(ids(sim)).toEqual(['A', 'B', 'X9']);
    sim.replaceDriver('B', []);
    expect(ids(sim)).toEqual(['A', 'X9']);
    sim.replaceDriver('B', units('B', 'C5'));
    expect(ids(sim)).toEqual(['A', 'X9', 'B']);
  });

  it('a fork keeps the driver and output of each unit, and is independent', () => {
    const r = new Rig(Simulator.bench({ tapeB: '5C' }));
    const fork = r.sim.fork();
    const names = (s: Simulator) => s.all.map((u) => [u.id, u.driver, u.output]);
    expect(names(fork)).toEqual(names(r.sim));
    expect(fork.unitsOf('B').map((u) => u.gear.profile.output)).toEqual([0, 1, 2, 3, 4]);
    r.to('DAPC', 3, 200);
    expect(r.sim.unit('B.2')?.gear.levelAt(r.t)).toBe(200);
    expect(fork.unit('B.2')?.gear.levelAt(r.t)).toBe(0);
    fork.replaceDriver('B', units('B', 'C5'));
    expect(ids(r.sim)).toEqual(['A', ...FIVE]);
  });
});

describe('a driver as a change of light type leaves it', () => {
  const setup = {
    presentation: 'tc' as const,
    // Values the change does not leave: it puts its own in place of them.
    settings: {
      factoryMaxLevel: 200,
      factoryPowerOnLevel: 0,
      factorySystemFailureLevel: 100,
      factoryChannelLevel: 10,
    },
  };
  for (const lightType of ['C5', '5C'] as const) {
    it(`${lightType}: lit at 254, limits at 254 and no short address`, () => {
      const r = new Rig(new Simulator(units('B', lightType, { setup, fresh: true, at: 500 })));
      expect(r.sim.all).toHaveLength(lightType === '5C' ? 5 : 1);
      for (const u of r.sim.all) {
        const s = u.gear.snapshot();
        expect(s.shortAddress).toBeNull();
        expect([s.maxLevel, s.powerOnLevel, s.systemFailureLevel]).toEqual([254, 254, 254]);
        expect(u.gear.levelAt(r.t)).toBe(254);
        expect(u.gear.settlesAt()).toBe(500);
      }
      expect(r.sim.reached(unaddressed)).toHaveLength(r.sim.all.length);
      r.to('OFF', broadcast);
      expect(r.sim.all.every((u) => u.gear.levelAt(r.t) === 0)).toBe(true);
    });
  }

  it('C5 is lit on its colours, with RGBWAF active', () => {
    const r = new Rig(new Simulator(units('B', 'C5', { setup, fresh: true, base: 1 })));
    const gear = r.sim.unit('B')?.gear;
    expect(gear?.outputAt(r.t).terminals).toEqual([1, 1, 1, 0, 0]);
    expect(r.ask('DT8_QUERY_COLOUR_STATUS', 1)).toBe(0x80);
    const channel = (selector: number) => {
      r.dtr(0, selector);
      return r.ask('DT8_QUERY_COLOUR_VALUE', 1);
    };
    expect([233, 234, 235, 236].map(channel)).toEqual([254, 254, 254, 255]);
    expect(channel(240)).toBe(0x80);
    expect(r.ask('QUERY_ACTUAL_LEVEL', 1)).toBe(254);
    const status = decodeStatus(Number(r.ask('QUERY_STATUS', 1)));
    expect([status.lampOn, status.resetState]).toEqual([true, true]);
  });

  it('5C is lit on all five outputs, and C2 on its white', () => {
    const lit = (list: ReturnType<typeof units>) =>
      list.map((u) => u.gear.outputAt(0).terminals.reduce((a, b) => a + b, 0));
    expect(lit(units('B', '5C', { fresh: true }))).toEqual([1, 1, 1, 1, 1]);
    const a = units('A', 'C2', { fresh: true })[0]?.gear;
    expect(a?.colourAt(0)).toMatchObject({ tc: 400, active: 'tc' });
    expect(a?.levelAt(0)).toBe(254);
  });

  it('has its addresses once they are set again at the buttons, and is still lit', () => {
    const five = units('B', '5C', { fresh: true, base: 1 });
    expect(five.map((u) => u.gear.shortAddress)).toEqual([1, 2, 3, 4, 5]);
    expect(five.every((u) => u.gear.levelAt(0) === 254)).toBe(true);
  });

  it('every other start is dark', () => {
    for (const type of ['C5', '5C'] as const)
      for (const u of Simulator.bench({ tapeB: type }).all) expect(u.gear.levelAt(0)).toBe(0);
  });
});
