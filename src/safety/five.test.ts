/** U-safety: five outputs of one driver are one light to the ceiling and the flash limit (ADR 0029). */
import { describe, expect, it } from 'vitest';
import { broadcast, group, short } from '../dali/address.ts';
import type { Command } from '../dali/codec.ts';
import { arcToFraction, STEP_RATIO } from '../dali/curve.ts';
import { DEFAULT_OUTPUTS_5C, TERMINAL_ORDER, type OutputOrder } from '../sim/profile.ts';
import { Simulator, type SimUnit } from '../sim/simulator.ts';
import { fadeCommands, framesForAll } from '../dali/sequences.ts';
import { asSubmit, makeBench, type Bench } from '../../tests/harness/bench.ts';
import { rateProblems, TraceRecorder, turnsOf } from '../../tests/harness/checker.ts';
import { applySafetyProfile } from './profile.ts';
import { glowOf } from './rate/flash.ts';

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

const one = (n: number, value: number): Command => ({ id: 'DAPC', address: short(n), value });
/** One white for the other, with the one that comes on first, as the app sends it. */
const warm = [one(4, 200), one(5, 0)];
const cool = [one(5, 200), one(4, 0)];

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

  it('gives an output what the ones already lit leave, and no less', async () => {
    const b = await bench();
    await b.send(dapc([200, 0, 0, 0, 0]));
    await b.send([{ id: 'DAPC', address: short(4), value: 220 }]);
    const [red, , , warm = 0] = levels(b);
    expect(red).toBe(200);
    const left = arcToFraction(220) - arcToFraction(200);
    expect(arcToFraction(warm)).toBeLessThanOrEqual(left);
    expect(arcToFraction(warm + 1)).toBeGreaterThan(left);
  });

  it('lowers the five and not another light sent in the same transaction', async () => {
    const b = await bench();
    await b.send([{ id: 'DAPC', address: short(0), value: 220 }, ...dapc([220, 220, 0, 0, 0])]);
    expect(Math.round(b.sim.byShortAddress(0)?.gear.finalLevel() ?? 0)).toBe(220);
    const [red = 0, green] = levels(b);
    expect(red).toBe(green);
    expect(red).toBeLessThan(200);
    // A level under what the five may have is left as it was asked for.
    await b.send(dapc([0, 0, 0, 0, 0]));
    await b.send(dapc([90, 0, 0, 40, 0]));
    expect(levels(b)).toEqual([90, 0, 0, 40, 0]);
  });

  it('says when they are over, lets them come down, and refuses to take them further up', async () => {
    const b = await bench();
    for (const [slot, level] of [
      [1, 190],
      [2, 198],
    ] as const)
      await b.send([
        { id: 'DTR0', value: level },
        { id: 'SET_SCENE', address: short(4), value: slot },
      ]);
    await b.send(dapc([195, 0, 0, 195, 0]));
    const now = () => b.clock.now();
    expect([0, 1, 4].map((n) => b.governor.overCeiling(n, now()))).toEqual([false, false, false]);
    b.governor.setCeiling(200, 'ui');
    // Each is under the new ceiling by itself. Together they are over it, whichever is asked about.
    expect([0, 1, 4].map((n) => b.governor.overCeiling(n, now()))).toEqual([false, true, true]);
    // Its profile is written again, which it needs before a scene may go.
    const again = await b.drive(applySafetyProfile(4, b.governor, asSubmit(b)));
    expect(again.verified, again.reason).toBe(true);
    const scene = (value: number) =>
      b.governor.judge(
        { frames: framesForAll([{ id: 'GO_TO_SCENE', address: short(4), value }]), source: 'ui' },
        now(),
      );
    expect(scene(1)).toMatchObject({ kind: 'allow' });
    expect(scene(2)).toEqual({
      kind: 'refuse',
      reason: 'This would take the light above the ceiling.',
    });
  });

  it('takes them one by one when the app has not said they are one light', async () => {
    const b = await bench({ five: false, target: 'hardware' });
    await b.send(dapc([220, 0, 0, 220, 0]));
    expect(levels(b)).toEqual([220, 0, 0, 220, 0]);
  });
});

describe('the flash limit over five outputs', () => {
  /** The five in one group, as the app has them. */
  const join = FIVE.map((n): Command => ({ id: 'ADD_TO_GROUP', address: short(n), value: 15 }));

  /** One white on and the other off, as fast as the bus goes: twice as bright for a moment. */
  it('counts the bright moment inside a change of white, and allows three a second', async () => {
    const b = await bench();
    await b.send(cool);
    await b.clock.advance(2000);
    for (const swap of [warm, cool, warm]) expect((await b.send(swap)).kind).toBe('done');
    const r = await b.send(cool);
    expect(r).toMatchObject({
      kind: 'refused',
      reason: 'Flash limit: more than three flashes a second (room).',
    });
    expect(levels(b)).toEqual([0, 0, 0, 200, 0]);
    // It passes as soon as the first of the three has left the second before it.
    const at = r.kind === 'refused' ? (r.retryAt ?? NaN) : NaN;
    expect(at - b.clock.now()).toBeGreaterThan(700);
    expect(at - b.clock.now()).toBeLessThan(1000);
    await b.clock.advanceTo(at);
    expect((await b.send(cool)).kind).toBe('done');
  });

  it('never holds a change of white that comes a third of a second after the one before', async () => {
    const b = await bench();
    for (let i = 0; i < 30; i++) {
      const from = b.clock.now();
      expect((await b.send(i % 2 === 0 ? warm : cool)).kind).toBe('done');
      await b.clock.advanceTo(from + 334);
    }
  });

  it('counts outputs that all go the same way as one change, however many frames it takes', async () => {
    const b = await bench();
    // Six in well under a second, five frames each: three flashes and no more.
    for (let i = 0; i < 6; i++)
      expect((await b.send(dapc(i % 2 === 0 ? [90, 80, 70, 60, 50] : [0, 0, 0, 0, 0]))).kind).toBe(
        'done',
      );
    expect((await b.send(dapc([90, 80, 70, 60, 50]))).kind).toBe('refused');
  });

  it('does not hold two whites that cross in small steps, as a slider sends them', async () => {
    const b = await bench();
    await b.send(warm);
    // 200 ms, as a slider's DAPC sequence gives.
    const smooth = (cmds: Command[]): Command[] => [
      ...[4, 5].map((n): Command => ({ id: 'ENABLE_DAPC_SEQUENCE', address: short(n) })),
      ...cmds,
    ];
    for (let i = 0; i < 24; i++) {
      const w = i % 12 < 6 ? 200 - 4 * (i % 6) : 180 + 4 * (i % 6);
      const cmds = [one(5, 380 - w), one(4, w)];
      expect((await b.send(smooth(cmds))).kind).toBe('done');
    }
  });

  it('counts the dark moment as one white fades into the other', async () => {
    const b = await bench();
    await b.send([{ id: 'DAPC', address: short(0), value: 220 }, ...cool]);
    await b.clock.advance(2000);
    // 200 ms from one to the other, with tape A steady beside it.
    const over = (to: Command[]): Command[] => [
      ...[4, 5].map((n): Command => ({ id: 'ENABLE_DAPC_SEQUENCE', address: short(n) })),
      ...to,
    ];
    const kinds: string[] = [];
    for (let i = 0; i < 6; i++) {
      kinds.push((await b.send(over(i % 2 === 0 ? warm : cool))).kind);
      await b.clock.advance(80);
    }
    expect(kinds.slice(0, 3)).toEqual(['done', 'done', 'done']);
    expect(kinds).toContain('refused');
  });

  it('counts strong red that comes and goes inside one fade', async () => {
    const b = await bench();
    const rec = new TraceRecorder(b.sim, b.sink.log);
    const scene = (slot: number, levels: readonly number[]): Command[] =>
      levels.flatMap((value, i): Command[] => [
        { id: 'DTR0', value },
        { id: 'SET_SCENE', address: short(1 + i), value: slot },
      ]);
    await b.send(join);
    // Neither is strong red. Both outputs fall together, and red is nearly all of it on the way.
    await b.send(scene(1, [200, 160, 78, 0, 0]));
    await b.send(scene(2, [116, 1, 76, 0, 0]));
    await b.send(fadeCommands(group(15), { kind: 'extended', value: 0x10 }));
    await b.clock.advance(2000);
    const kinds: string[] = [];
    for (let i = 0; i < 24; i++) {
      const from = b.clock.now();
      const go: Command = { id: 'GO_TO_SCENE', address: group(15), value: 1 + (i % 2) };
      kinds.push((await b.send([go])).kind);
      await b.clock.advanceTo(from + 200);
      rec.record();
    }
    expect(kinds).toContain('refused');
    expect(rateProblems(rec)).toEqual([]);
  });

  it('gives a time to try again that works, though a fade goes on meanwhile', async () => {
    const b = await bench();
    await b.send(cool);
    await b.send(join);
    await b.send(fadeCommands(group(15), { kind: 'extended', value: 0x11 }));
    await b.clock.advance(2000);
    let held = 0;
    for (let i = 0; i < 60; i++) {
      const cmds = i % 2 === 0 ? warm : cool;
      // Not evenly, so the changes come at every point of the fade before.
      await b.clock.advance((i * 37) % 160);
      const r = await b.send(cmds);
      if (r.kind === 'done') continue;
      if (r.kind !== 'refused' || r.retryAt === undefined) throw new Error('not held');
      held += 1;
      await b.clock.advanceTo(r.retryAt);
      expect((await b.send(cmds)).kind, String(i)).toBe('done');
    }
    expect(held).toBeGreaterThan(10);
  });

  /** The most turns the light of some units makes in a second, read off the drivers every ms. */
  const worst = (b: Bench, from: number, units: readonly SimUnit[]): number => {
    const points = [];
    for (let t = from; t <= b.clock.now(); t++)
      points.push({ t, v: units.reduce((v, u) => v + glowOf(u, t).lum, 0) });
    const at = turnsOf(points);
    return Math.max(...at.map((t) => at.filter((x) => x > t - 1000 && x <= t).length));
  };
  /** The warm white shows its lowest level, 200, on a fade to off that has most of 45 s to go. */
  const waiting = async (b: Awaited<ReturnType<typeof bench>>, ...others: number[]) => {
    await b.send([
      { id: 'DTR0', value: 200 },
      { id: 'SET_MIN_LEVEL', address: short(4) },
    ]);
    for (const n of others)
      await b.send([...fadeCommands(short(n), { kind: 'extended', value: 0x10 }), one(n, 1)]);
    await b.send([one(4, 200), ...fadeCommands(short(4), { kind: 'standard', value: 12 })]);
    await b.clock.advance(3000);
    expect((await b.send([one(4, 0)])).kind).toBe('done');
    await b.clock.advance(2500);
  };

  it('counts the other outputs while one waits at its lowest level to go off', async () => {
    const b = await bench();
    await waiting(b, 5);
    const from = b.clock.now();
    const rec = new TraceRecorder(b.sim, b.sink.log);
    let held = 0;
    for (let i = 0; i < 40; i++) {
      const cmd: Command =
        i % 2 === 0 ? one(5, 200) : { id: 'RECALL_MIN_LEVEL', address: short(5) };
      if ((await b.send([cmd])).kind !== 'done') held += 1;
      if (i % 2 === 0) await b.clock.advance(70);
      rec.record();
    }
    expect(held).toBeGreaterThan(20);
    expect(worst(b, from, b.sim.unitsOf('B'))).toBeLessThanOrEqual(7);
    expect(rateProblems(rec)).toEqual([]);
  });

  it('counts the room while an output waits so, as two tapes blink in turn', async () => {
    const b = await bench();
    await waiting(b, 0, 5);
    const from = b.clock.now();
    let held = 0;
    for (let i = 0; i < 24; i++) {
      const n = i % 2 === 0 ? 5 : 0;
      await b.clock.advanceTo(Math.max(b.clock.now(), from + 170 * i));
      if ((await b.send([one(n, 200)])).kind !== 'done') held += 1;
      await b.clock.advance(70);
      if ((await b.send([{ id: 'RECALL_MIN_LEVEL', address: short(n) }])).kind !== 'done')
        held += 1;
    }
    expect(held).toBeGreaterThan(8);
    expect(worst(b, from, b.sim.all)).toBeLessThanOrEqual(7);
  });

  it('counts a light that goes up to a raised lowest level on its way to off', async () => {
    // Off by a scene, as an effect sends it: OFF itself is never held.
    for (const n of [0, 4]) {
      const b = await bench();
      const lowest = (value: number): Command[] => [
        { id: 'DTR0', value },
        { id: 'SET_MIN_LEVEL', address: short(n) },
      ];
      const off: Command = { id: 'GO_TO_SCENE', address: short(n), value: 9 };
      await b.send(fadeCommands(short(n), { kind: 'extended', value: 0x12 }));
      await b.send([
        { id: 'DTR0', value: 0 },
        { id: 'SET_SCENE', address: short(n), value: 9 },
      ]);
      await b.send([one(n, 0)]);
      await b.clock.advance(3000);
      const from = b.clock.now();
      let held = 0;
      for (let i = 0; i < 9; i++)
        for (const [wait, cmds] of [
          [40, lowest(1)],
          [0, [one(n, 200)]],
          [120, [off]],
          [60, lowest(150)],
          [20, [off]],
        ] as [number, Command[]][]) {
          await b.clock.advance(wait);
          if ((await b.send(cmds)).kind !== 'done') held += 1;
        }
      expect(held, String(n)).toBeGreaterThan(3);
      const units = n === 0 ? b.sim.unitsOf('A') : b.sim.unitsOf('B');
      expect(worst(b, from, units), String(n)).toBeLessThanOrEqual(7);
    }
  });

  it('finds strong red to the moment it goes, though the light is at a turn there', async () => {
    // Two reds in turn by single levels. Red is at its least where it goes, so half a ms showed.
    const b = await bench();
    for (const [i, value] of [19, 16, 16, 16, 16].entries())
      await b.send(fadeCommands(short(1 + i), { kind: 'extended', value: i === 0 ? value : 19 }));
    const rec = new TraceRecorder(b.sim, b.sink.log);
    let held = 0;
    for (let i = 0; i < 20; i++) {
      await b.clock.advance(96);
      const mix = i % 2 === 0 ? [193, 162, 70, 0, 0] : [131, 26, 74, 0, 0];
      if ((await b.send(dapc(mix))).kind !== 'done') held += 1;
      rec.record();
    }
    expect(held).toBeGreaterThan(0);
    expect(rateProblems(rec)).toEqual([]);
  });

  it('gives a time to try again, though the turns that hold a change are all still to come', async () => {
    const b = await bench();
    for (const [i, value] of [0, 2, 1, 3, 4].entries())
      await b.send(fadeCommands(short(1 + i), { kind: 'extended', value: 0x10 + value }));
    await b.clock.advance(1559);
    expect((await b.send(dapc([200, 0, 0, 215, 0]))).kind).toBe('done');
    const next = dapc([0, 0, 90, 0, 90]);
    const r = await b.send(next);
    if (r.kind !== 'refused' || r.retryAt === undefined) throw new Error('not held with a time');
    expect(r.retryAt - b.clock.now()).toBeLessThan(500);
    await b.clock.advanceTo(r.retryAt);
    expect((await b.send(next)).kind).toBe('done');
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
    // The one that comes on goes first, so the light only goes one way.
    const other = dapc([0, 200, 0, 0, 0]);
    const itself = dapc([0, 0, 0, 0, 90]).reverse();
    for (let i = 0; i < 8; i++) kinds.push((await b.send(i % 2 === 0 ? other : itself)).kind);
    expect(kinds.slice(0, 5)).toEqual(Array.from({ length: 5 }, () => 'done'));
    expect(kinds.slice(0, 7)).toContain('refused');
  });

  it('still counts the bright moment as the other outputs swap', async () => {
    const b = await bench({ target: 'hardware' });
    await b.send(cool);
    await b.clock.advance(2000);
    b.sink.fault = () => ({ reached: true });
    expect((await b.send([one(3, 0)])).kind).toBe('fault');
    b.sink.fault = undefined;
    await b.clock.advance(2000);
    const kinds: string[] = [];
    for (let i = 0; i < 4; i++) kinds.push((await b.send(i % 2 === 0 ? warm : cool)).kind);
    // Two turns each, as with every output known.
    expect(kinds).toEqual(['done', 'done', 'done', 'refused']);
  });
});

describe('a tape that is held', () => {
  const judge = (b: Bench, commands: Command[]) =>
    b.governor.judge({ frames: framesForAll(commands), source: 'ui' }, b.clock.now());

  it('is refused by name, with a time to try again when there is one', async () => {
    const b = await bench();
    b.governor.holdAddresses(FIVE, 'it is in C5');
    const up = (n: number): Command => ({ id: 'DAPC', address: short(n), value: 90 });
    expect(judge(b, [up(2)])).toEqual({ kind: 'refuse', reason: 'A2 is held: it is in C5.' });
    expect(judge(b, [up(0)]).kind).toBe('allow');
    expect(judge(b, [{ id: 'OFF', address: short(2) }]).kind).toBe('allow');
    // OFF to one and a level to another that is held is still refused.
    expect(judge(b, [{ id: 'OFF', address: short(0) }, up(2)]).kind).toBe('refuse');
    b.governor.holdAddresses([2], 'it is read again', 500);
    expect(judge(b, [up(2)])).toEqual({
      kind: 'refuse',
      reason: 'A2 is held: it is read again.',
      retryAt: Math.ceil(b.clock.now() + 500),
    });
    b.governor.releaseAddresses([2]);
    expect(judge(b, [up(2)]).kind).toBe('allow');
    expect(judge(b, [up(3)]).kind).toBe('refuse');
    b.governor.releaseAddresses();
    expect(judge(b, [up(3)]).kind).toBe('allow');
  });

  it('covers a driver with no address, for a group and for all', async () => {
    const b = await bench();
    b.governor.holdAddresses(['unaddressed'], 'it has not been read');
    const reason = 'A driver with no address is held: it has not been read.';
    for (const address of [group(9), broadcast])
      expect(judge(b, [{ id: 'DAPC', address, value: 90 }])).toEqual({ kind: 'refuse', reason });
    expect(judge(b, [{ id: 'DAPC', address: short(0), value: 90 }]).kind).toBe('allow');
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
