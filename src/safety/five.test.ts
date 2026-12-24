/** U-safety: five outputs of one driver are one light to the ceiling and the flash limit (ADR 0029). */
import { describe, expect, it } from 'vitest';
import { group, short } from '../dali/address.ts';
import type { Command } from '../dali/codec.ts';
import { arcToFraction, STEP_RATIO } from '../dali/curve.ts';
import { DEFAULT_OUTPUTS_5C, TERMINAL_ORDER, type OutputOrder } from '../sim/profile.ts';
import { Simulator } from '../sim/simulator.ts';
import { framesForAll } from '../dali/sequences.ts';
import { makeBench, type Bench } from '../../tests/harness/bench.ts';

const FIVE = [1, 2, 3, 4, 5];
const dapc = (levels: readonly number[], from = 1): Command[] =>
  levels.map((value, i) => ({ id: 'DAPC', address: short(from + i), value }));

async function bench(o: { five?: boolean; target?: 'simulator' | 'hardware' } = {}) {
  const sim = Simulator.bench({ tapeB: '5C' });
  const b = makeBench({ sim, target: o.target ?? 'simulator' });
  if (o.five !== false) b.governor.setFive(FIVE, DEFAULT_OUTPUTS_5C);
  await b.ready();
  const send = (commands: Command[]) =>
    b.run({ frames: framesForAll(commands), source: 'ui', label: 'test' });
  return Object.assign(b, { send });
}
const levels = (b: Bench) => b.sim.unitsOf('B').map((u) => Math.round(u.gear.finalLevel()));
const sum = (b: Bench) => levels(b).reduce((s, v) => s + arcToFraction(v), 0);

describe('the ceiling over five outputs', () => {
  it('holds what they add up to, and keeps the mix', async () => {
    const b = await bench();
    const r = await b.send(dapc([220, 0, 0, 220, 0]));
    expect(r.kind).toBe('done');
    expect(sum(b)).toBeLessThanOrEqual(arcToFraction(220) * Math.sqrt(STEP_RATIO));
    const [red, , , warm] = levels(b);
    expect(red).toBe(warm);
    expect(red).toBeGreaterThan(185);
  });

  it('lets through a mix worked out to be at the ceiling, though each level is rounded', async () => {
    const b = await bench();
    const r = await b.send(dapc([195, 0, 0, 195, 0]));
    expect(r).toMatchObject({ kind: 'done' });
    expect(levels(b)).toEqual([195, 0, 0, 195, 0]);
  });

  it('counts outputs that are lit already, and lets a mix come down', async () => {
    const b = await bench();
    await b.send(dapc([200, 0, 0, 0, 0]));
    await b.send([{ id: 'DAPC', address: short(4), value: 220 }]);
    expect(sum(b)).toBeLessThanOrEqual(arcToFraction(220) * Math.sqrt(STEP_RATIO));
    await b.send([{ id: 'DAPC', address: short(1), value: 0 }]);
    await b.send([{ id: 'DAPC', address: short(4), value: 220 }]);
    expect(levels(b)).toEqual([0, 0, 0, 220, 0]);
  });

  it('takes them one by one when the app has not said they are one light', async () => {
    const b = await bench({ five: false, target: 'hardware' });
    await b.send(dapc([220, 0, 0, 220, 0]));
    expect(levels(b)).toEqual([220, 0, 0, 220, 0]);
  });
});

describe('the flash limit over five outputs', () => {
  /** One output off as another comes on, as fast as the bus goes, at the same brightness. */
  it('counts a colour change as one change, however many frames it takes', async () => {
    const b = await bench();
    // Four changes of white in well under a second: warm to cool and back is no flash at all.
    for (let i = 0; i < 4; i++) {
      const to = i % 2 === 0 ? [0, 0, 0, 200, 0] : [0, 0, 0, 0, 200];
      expect((await b.send(dapc(to))).kind).toBe('done');
    }
    expect(levels(b)).toEqual([0, 0, 0, 0, 200]);
  });

  it('refuses the fourth flash of the light, by whichever outputs make it', async () => {
    const b = await bench();
    const kinds: string[] = [];
    for (let i = 0; i < 9; i++) {
      const lit = [0, 0, 0, 0, 0];
      if (i % 2 === 0) lit[3 + ((i / 2) % 2)] = 200;
      kinds.push((await b.send(dapc(lit))).kind);
    }
    expect(kinds.slice(0, 6)).toEqual(Array.from({ length: 6 }, () => 'done'));
    expect(kinds).toContain('refused');
  });
});

describe('the flash limit with one output not read', () => {
  it('counts the five as one light, a turn for each change and not for each frame', async () => {
    const b = await bench({ target: 'hardware' });
    let once = true;
    b.sink.fault = () => {
      const f = once ? { kind: 'fault' as const, reason: 'lost', reached: true } : undefined;
      once = false;
      return f;
    };
    expect((await b.send([{ id: 'DAPC', address: short(5), value: 0 }])).kind).toBe('fault');
    // The other four and the one that is not known take turns. Each change is a turn of one light.
    const kinds: string[] = [];
    for (let i = 0; i < 8; i++)
      kinds.push(
        (await b.send(i % 2 === 0 ? dapc([0, 200, 0, 0, 0]) : dapc([0, 0, 0, 0, 90]))).kind,
      );
    expect(kinds.slice(0, 5)).toEqual(Array.from({ length: 5 }, () => 'done'));
    expect(kinds.slice(0, 7)).toContain('refused');
  });
});

describe('what the governor knows of the five', () => {
  it('finds all five, and a group that holds them alone', async () => {
    const b = await bench();
    expect(b.governor.fiveFound).toBe(true);
    expect(b.governor.fiveAlone(15)).toBe(false);
    for (const n of FIVE)
      await b.send([
        { id: 'ADD_TO_GROUP', address: short(n), value: 15 },
        { id: 'QUERY_GROUPS_8_15', address: short(n) },
      ]);
    expect(b.governor.fiveAlone(15)).toBe(true);
    await b.send([{ id: 'ADD_TO_GROUP', address: short(0), value: 15 }]);
    expect(b.governor.fiveAlone(15)).toBe(false);
    await b.send([{ id: 'REMOVE_FROM_GROUP', address: short(0), value: 15 }]);
    expect(b.governor.fiveAlone(15)).toBe(true);
    b.governor.noteUnaddressed(true);
    expect(b.governor.fiveAlone(15)).toBe(false);
    b.governor.setFive(undefined, DEFAULT_OUTPUTS_5C);
    expect(b.governor.fiveFound).toBe(false);
    expect(b.governor.fiveAlone(15)).toBe(false);
  });

  it('knows the level each output is heading for', async () => {
    const b = await bench();
    await b.send([{ id: 'DAPC', address: short(3), value: 90 }]);
    expect(b.governor.heading(3)).toBe(90);
    expect(b.governor.heading(40)).toBeUndefined();
  });

  it('models each output on hardware by what it lights, and takes a new order', async () => {
    const b = await bench({ target: 'hardware' });
    const labels = () =>
      FIVE.map((n) =>
        b.governor.shadow
          .byShortAddress(n)
          ?.gear.outputAt(0)
          .labels.find((l) => l !== 'unused'),
      );
    expect(labels()).toEqual([...TERMINAL_ORDER]);
    await b.send([{ id: 'DAPC', address: short(1), value: 100 }]);
    const turned: OutputOrder = ['CW', 'WW', 'B', 'G', 'R'];
    b.governor.setFive(FIVE, turned);
    expect(labels()).toEqual([...turned]);
    expect(b.governor.heading(1)).toBe(100);
    // They are one light on hardware too.
    await b.send(dapc([220, 220, 0, 0, 0]));
    expect(sum(b)).toBeLessThanOrEqual(arcToFraction(220) * Math.sqrt(STEP_RATIO));
  });

  it('holds a scene that would pass the ceiling, sent to the group', async () => {
    const b = await bench();
    for (const n of FIVE)
      await b.send([
        { id: 'ADD_TO_GROUP', address: short(n), value: 15 },
        { id: 'DTR0', value: 220 },
        { id: 'SET_SCENE', address: short(n), value: 3 },
      ]);
    const r = await b.send([{ id: 'GO_TO_SCENE', address: group(15), value: 3 }]);
    expect(r.kind).toBe('refused');
    expect(levels(b)).toEqual([0, 0, 0, 0, 0]);
  });
});
