/**
 * U-engine: what was asked for last is what the lights end at. A change can wait, for the flash limit or
 * for its turn on tape B's five outputs, and OFF goes ahead of it and is not undone by it (ADR 0028).
 */
import { describe, expect, it } from 'vitest';
import { HASSEB_MEAN } from '../bus/timing.ts';
import { broadcast, group, short, type Address } from '../dali/address.ts';
import type { Command } from '../dali/codec.ts';
import { frameText } from '../dali/codec.ts';

import type { Look } from '../design/look.ts';
import type { TapeBType } from '../sim/settings.ts';
import { Simulator } from '../sim/simulator.ts';
import { simEngine } from '../../tests/harness/engine.ts';
import { FakeHardware } from '../../tests/harness/hardware.ts';
import type { Source } from '../safety/types.ts';
import type { FadeSetting, Intent, RunDef } from './engine.ts';

const off = (address: Address, light = false): Intent => ({
  kind: 'commands',
  commands: [{ id: 'OFF', address }],
  ...(light ? { light: true } : {}),
});
const on = (n: number): Intent => ({
  kind: 'commands',
  light: true,
  commands: [{ id: 'GO_TO_LAST_ACTIVE_LEVEL', address: short(n) }],
});
const white = (i: number, extra: { fade?: FadeSetting } = {}): Intent => ({
  kind: 'apply',
  address: 1,
  arc: 180,
  mirek: i % 2 === 0 ? 370 : 160,
  ...extra,
});
const green: Intent = { kind: 'apply', address: 1, arc: 200, channels: [0, 254, 0, 0, 0, 0] };
const GREEN = [0, 200, 0, 0, 0];
const DARK = [0, 0, 0, 0, 0];
const blue: Look = {
  name: 'Blue',
  arc: 170,
  colour: { kind: 'rgbwaf', channels: [0, 0, 254, 0, 0, 0] },
};

/** The bench on the simulator, or through a hasseb at its real pace. */
async function bench(tapeB: TapeBType = '5C', hasseb = false) {
  let hw: FakeHardware | undefined;
  const b = simEngine({
    tapeB,
    ...(hasseb
      ? {
          make: (clock) =>
            (hw = new FakeHardware(Simulator.bench({ tapeB, at: 0 }), clock, HASSEB_MEAN)),
        }
      : {}),
  });
  await b.settle();
  if (hw !== undefined) {
    hw.engine = b.engine;
    await b.drive(b.engine.setTarget('hardware', 'ui'));
    await b.settle();
    await b.clock.advance(3000);
  }
  const sim = hw?.sim ?? b.sim;
  const log = () => hw?.inner.log ?? b.log;
  const lit = (unit: 'A' | 'B') => sim.unitsOf(unit).map((u) => Math.round(u.gear.finalLevel()));
  const ask = (i: Intent, source: Source = 'ui') => b.drive(b.engine.request(i, source));
  /** Ask for something and go on. Says how it ended, and when. */
  const start = <T>(p: Promise<T>) => {
    const from = b.clock.now();
    const st: { done: boolean; r?: T; ms: number } = { done: false, ms: NaN };
    void p.then((r) => {
      st.done = true;
      st.r = r;
      st.ms = b.clock.now() - from;
    });
    return st;
  };
  const say = (line: string) => b.engine.console(line, { aliases: new Map() }, false);
  /** How long until a frame was on the bus, from now on. */
  const frameAt = (text: string, from: number) =>
    (log().find((l) => l.at >= from && frameText(l.frame.frame) === text)?.at ?? NaN) - from;
  return { ...b, lit, ask, start, say, frameAt };
}
type Bench = Awaited<ReturnType<typeof bench>>;

/** Switch a light off and on until coming on is held. It is off then, and nothing waits. */
async function held(b: Bench, n: number): Promise<void> {
  await b.ask({ kind: 'apply', address: n, arc: 180, mirek: 160 });
  await b.clock.advance(3000);
  for (let i = 0; i < 12; i++) {
    await b.ask(off(short(n), true));
    await b.clock.advance(60);
    if (!(await b.ask(on(n))).ok) return;
    await b.clock.advance(60);
  }
  throw new Error('never held');
}
/** Change tape B's white until a look is held, and leave nothing waiting. It shows cool or warm. */
async function atLimit(b: Bench): Promise<void> {
  await b.ask(white(1));
  await b.clock.advance(3000);
  for (let i = 0; i < 9; i++) {
    if (!(await b.ask(white(i), 'console')).ok) return;
    await b.clock.advance(90);
  }
  throw new Error('never held');
}
/** The same, with green waiting. */
async function greenWaits(b: Bench) {
  await atLimit(b);
  const before = b.lit('B');
  const look = b.start(b.engine.request(green, 'ui'));
  await b.clock.advance(60);
  expect(look.done).toBe(false);
  return { look, before };
}

describe('OFF', () => {
  const ways: [string, Intent, string][] = [
    ['typed as a frame', { kind: 'raw', a: 0xff, b: 0 }, 'FF 00'],
    ['typed for all', off(broadcast), 'FF 00'],
    ['of the page', off(short(1), true), '9F 00'],
    ['of the page for tape A', off(short(0), true), '01 00'],
    ['typed for tape A', { kind: 'raw', a: 1, b: 0 }, '01 00'],
  ];

  it.each(ways)('%s goes at once, ahead of the looks that wait', async (_, i, frame) => {
    const b = await bench('5C', true);
    for (const a of [0, 1]) await b.ask({ kind: 'apply', address: a, arc: 180, mirek: 160 });
    await b.clock.advance(3000);
    // At 160 ms a frame, a look with a fade takes most of a second.
    const fade = { kind: 'extended', value: 0x11 } as const;
    for (let n = 0; n < 4; n++) b.start(b.engine.request(white(n, { fade }), 'ui'));
    await b.clock.advance(300);
    const from = b.clock.now();
    b.start(b.engine.request(i, 'ui'));
    await b.clock.advance(12_000);
    // What is on the bus is finished first, which is the fade of the first look.
    expect(b.frameAt(frame, from)).toBeLessThan(1100);
    expect(b.lit(frame === '01 00' ? 'A' : 'B').every((v) => v === 0)).toBe(true);
    // An OFF for tape A alone takes nothing from tape B.
    if (frame === '01 00') expect(b.lit('B')).toEqual([0, 0, 0, 0, 180]);
    b.engine.dispose();
  });

  it.each(ways)('%s goes at once, though a scene for tape B is held', async (_, i, frame) => {
    const b = await bench();
    await b.drive(b.engine.sceneWrite(1, 3, blue, 'ui'));
    await b.ask({ kind: 'apply', address: 0, arc: 100, mirek: 160 });
    await held(b, 1);
    const scene = b.start(b.engine.sceneRecall(short(1), 3, undefined, 'ui'));
    await b.clock.advance(40);
    expect(scene.done).toBe(false);
    const from = b.clock.now();
    b.start(b.engine.request(i, 'ui'));
    await b.clock.advance(4000);
    expect(b.frameAt(frame, from)).toBeLessThan(40);
    if (frame === '01 00') expect(scene.r).toEqual({ ok: true });
    else expect(scene.r).toMatchObject({ ok: false });
    expect(b.lit('B')).toEqual(frame === '01 00' ? [0, 0, 170, 0, 0] : DARK);
    b.engine.dispose();
  });

  it.each(['C5', '5C'] as const)('is not undone by what waited before it, in %s', async (type) => {
    for (const n of [0, 1])
      for (const what of ['level', 'scene', 'scene to a group', 'scene to all'])
        for (const last of [off(short(n), true), off(broadcast), { kind: 'raw', a: 0xff, b: 0 }]) {
          const b = await bench(type);
          const look = n === 0 ? { ...blue, colour: { kind: 'none' } as const } : blue;
          expect(await b.drive(b.engine.sceneWrite(n, 3, look, 'ui'))).toEqual({ ok: true });
          const outputs = n === 1 && type === '5C' ? [1, 2, 3, 4, 5] : [n];
          for (const a of outputs)
            await b.ask({
              kind: 'commands',
              commands: [{ id: 'ADD_TO_GROUP', address: short(a), value: 2 }],
            });
          await held(b, n);
          const to = what === 'scene' ? short(n) : what === 'scene to all' ? broadcast : group(2);
          const waits =
            what === 'level'
              ? b.start(b.engine.request({ kind: 'level', address: n, arc: 200 }, 'ui'))
              : b.start(b.engine.sceneRecall(to, 3, undefined, 'ui'));
          await b.clock.advance(100);
          const name = `A${String(n)} ${what}`;
          if (what === 'level')
            expect(b.engine.snapshot().feedback[0]?.state, name).toBe('waiting');
          else expect(waits.done, name).toBe(false);
          expect(await b.ask(last as Intent), name).toMatchObject({ ok: true });
          await b.clock.advance(4000);
          expect(
            [...b.lit('A'), ...b.lit('B')].every((v) => v === 0),
            name,
          ).toBe(true);
          if (what === 'level')
            expect(b.engine.snapshot().feedback[0], name).toMatchObject({
              state: 'refused',
              text: 'Not sent. It was switched off since.',
            });
          else {
            // A scene for all still goes to the lights that were left on.
            const others = what === 'scene to all' && 'commands' in last && 'light' in last;
            expect(waits.r, name).toMatchObject({ ok: others });
          }
          b.engine.dispose();
        }
  });

  it('is what tape B ends at when a slider and looks were on their way', async () => {
    const b = await bench('5C', true);
    await b.ask(white(1));
    await b.clock.advance(3000);
    b.start(b.engine.request(white(0), 'ui'));
    b.start(b.engine.request({ kind: 'level', address: 1, arc: 90 }, 'ui'));
    const look = b.start(b.engine.request(green, 'ui'));
    await b.clock.advance(20);
    b.start(b.engine.request(off(short(1), true), 'ui'));
    await b.clock.advance(6000);
    expect(b.lit('B')).toEqual(DARK);
    expect(look.r).toMatchObject({ ok: false, reason: 'It was switched off since.' });
    // On again, it is the white it was in.
    await b.ask(on(1));
    await b.clock.advance(3000);
    expect(b.lit('B').map((v) => v > 0)).toEqual([false, false, false, true, true]);
    b.engine.dispose();
  });

  it('takes nothing from a look asked for after it', async () => {
    for (const hasseb of [false, true]) {
      const b = await bench('5C', hasseb);
      await b.ask(white(1));
      await b.clock.advance(3000);
      b.start(b.engine.request(white(0), 'ui'));
      b.start(b.engine.request(off(short(1), true), 'ui'));
      const look = b.start(b.engine.request(green, 'ui'));
      await b.clock.advance(5000);
      expect(look.r).toMatchObject({ ok: true });
      expect(b.lit('B')).toEqual(GREEN);
      b.engine.dispose();
    }
  });
});

describe('a look that waits for the flash limit', () => {
  const others: [string, Intent][] = [
    ['OFF for tape A', off(short(0), true)],
    [
      'a step up of tape A',
      { kind: 'commands', light: true, commands: [{ id: 'STEP_UP', address: short(0) }] },
    ],
    ['a level for tape A', { kind: 'level', address: 0, arc: 120 }],
    ['a question', { kind: 'raw', a: 3, b: 0xa0 }],
    ['a value for a setting', { kind: 'raw', a: 0xa3, b: 0 }],
    ['a level that is refused', { kind: 'level', address: 1, arc: 999 }],
    ['a fade and no light', { kind: 'apply', address: 1, fade: { kind: 'extended', value: 0x11 } }],
  ];

  it.each(others)('is not given up for %s', async (_, other) => {
    const b = await bench();
    await b.ask({ kind: 'apply', address: 0, arc: 100, mirek: 200 });
    const { look, before } = await greenWaits(b);
    expect(before).not.toEqual(GREEN);
    b.start(b.engine.request(other, 'ui'));
    await b.clock.advance(4000);
    expect(look.r).toMatchObject({ ok: true });
    expect(b.lit('B')).toEqual(GREEN);
    b.engine.dispose();
  });

  it('gives way to a newer change to tape B', async () => {
    const step: Command = { id: 'STEP_DOWN', address: short(1) };
    for (const newer of [
      { kind: 'commands', light: true, commands: [step] },
      { kind: 'commands', commands: [step] },
    ] as Intent[]) {
      const b = await bench();
      const { look } = await greenWaits(b);
      b.start(b.engine.request(newer, 'ui'));
      await b.clock.advance(4000);
      expect(look.r).toEqual({
        ok: false,
        kind: 'dropped',
        reason: 'A newer change took its place.',
      });
      expect(b.lit('B')).not.toEqual(GREEN);
      b.engine.dispose();
    }
  });

  it('ends with a stop of the run, and with the engine', async () => {
    const stopped = await bench();
    const a = await greenWaits(stopped);
    stopped.engine.stopRun();
    await stopped.clock.advance(4000);
    expect(a.look.r).toMatchObject({ ok: false, reason: 'Stopped.' });
    expect(stopped.lit('B')).toEqual(a.before);
    stopped.engine.dispose();

    const gone = await bench();
    await greenWaits(gone);
    const frames = gone.log.length;
    gone.engine.dispose();
    await gone.clock.advance(4000);
    expect(gone.log).toHaveLength(frames);
  });

  it('is sent, and the last of many is what shows, however fast they come', async () => {
    const fade = { kind: 'extended', value: 0x13 } as const;
    for (const every of [60, 150, 250]) {
      const b = await bench();
      await b.ask(white(1));
      await b.clock.advance(3000);
      for (let i = 0; i < 6; i++) {
        b.start(b.engine.request(white(i, { fade }), 'ui'));
        await b.clock.advance(every);
      }
      const last = b.start(b.engine.request({ ...green, fade }, 'ui'));
      await b.clock.advance(6000);
      expect(last.r, String(every)).toMatchObject({ ok: true });
      expect(b.lit('B'), String(every)).toEqual(GREEN);
      b.engine.dispose();
    }
  });
});

describe('a scene for tape B', () => {
  it.each([
    ['its address', short(1)],
    ['all', broadcast],
  ] as const)('sent to %s goes after the looks asked for before it', async (_, to) => {
    const b = await bench('5C', true);
    await b.drive(b.engine.sceneWrite(1, 3, blue, 'ui'));
    await b.ask(white(1));
    await b.clock.advance(3000);
    for (let i = 0; i < 3; i++) b.start(b.engine.request(white(i), 'ui'));
    const scene = b.start(b.engine.sceneRecall(to, 3, undefined, 'ui'));
    await b.clock.advance(6000);
    expect(scene.r).toEqual({ ok: true });
    expect(b.lit('B')).toEqual([0, 0, 170, 0, 0]);
    b.engine.dispose();
  });

  it('does not keep a look that comes after it waiting, and gives way to it', async () => {
    const b = await bench();
    await b.drive(b.engine.sceneWrite(1, 3, blue, 'ui'));
    await atLimit(b);
    const scene = b.start(b.engine.sceneRecall(short(1), 3, undefined, 'ui'));
    await b.clock.advance(60);
    expect(scene.done).toBe(false);
    const look = b.start(b.engine.request(green, 'ui'));
    await b.clock.advance(4000);
    expect(look.r).toMatchObject({ ok: true });
    expect(scene.r).toMatchObject({ ok: false });
    expect(b.lit('B')).toEqual(GREEN);
    b.engine.dispose();
  });

  it('ends with a stop', async () => {
    const b = await bench();
    await b.drive(b.engine.sceneWrite(1, 3, blue, 'ui'));
    await atLimit(b);
    const before = b.lit('B');
    const scene = b.start(b.engine.sceneRecall(short(1), 3, undefined, 'ui'));
    await b.clock.advance(60);
    b.engine.stopRunners('test');
    await b.clock.advance(4000);
    expect(scene.r).toMatchObject({ ok: false });
    expect(b.lit('B')).toEqual(before);
    b.engine.dispose();
  });
});

describe('a line of the console that waits', () => {
  it('keeps its place: a look asked for after it is the one that shows', async () => {
    const b = await bench();
    await atLimit(b);
    const line = b.start(b.say('level 1 60'));
    await b.clock.advance(40);
    expect(line.done).toBe(false);
    const look = b.start(b.engine.request(green, 'ui'));
    await b.clock.advance(4000);
    expect(line.done).toBe(true);
    expect(look.r).toMatchObject({ ok: true });
    expect(b.lit('B')).toEqual(GREEN);
    expect(
      b.engine
        .snapshot()
        .console.map((l) => l.text)
        .join('\n'),
    ).toContain('A newer change took its place.');
    b.engine.dispose();
  });

  it('in a script gives way to OFF, and not to a slider', async () => {
    const run = async (meanwhile: Intent) => {
      const b = await bench();
      await atLimit(b);
      const script = b.start(b.engine.runScript('One', 'level 1 60', { aliases: new Map() }));
      await b.clock.advance(60);
      expect(script.done).toBe(false);
      b.start(b.engine.request(meanwhile, 'ui'));
      await b.clock.advance(5000);
      const text = b.engine.snapshot().console.map((l) => l.text);
      b.engine.dispose();
      return { lit: b.lit('B'), text: text.join('\n') };
    };
    expect((await run(off(short(1), true))).lit).toEqual(DARK);
    const other = await run({ kind: 'level', address: 1, arc: 120 });
    expect(other.text).not.toContain('A newer change');
    expect(other.lit.every((v) => v === 0)).toBe(false);
  });
});

/** Red on tape A in C5 is one light; tape B's five outputs are read as they are. */
const tapes = (b: Bench) => [...b.lit('A'), ...b.lit('B')];
const FADE = { kind: 'extended', value: 0x11 } as const;
const slow = (i: number): Intent => white(i, { fade: FADE });

describe('a colour that waits its turn on tape B', () => {
  const colours: [string, Intent][] = [
    ['a colour', { kind: 'rgbwaf', address: 1, channels: [0, 254, 0, 0, 0, 0] }],
    ['a white', { kind: 'tc', address: 1, mirek: 160 }],
    ['a look of a colour alone', { kind: 'apply', address: 1, channels: [0, 254, 0, 0, 0, 0] }],
  ];
  const offs = [off(short(1), true), off(broadcast), { kind: 'raw', a: 0xff, b: 0 }] as Intent[];

  it.each(colours)('is kept and not shown when OFF comes: %s', async (_, colour) => {
    for (const hasseb of [false, true])
      for (const last of offs)
        for (const gap of hasseb ? [5, 300] : [5, 20]) {
          const b = await bench('5C', hasseb);
          await b.ask(white(0));
          await b.clock.advance(3000);
          b.start(b.engine.request(slow(0), 'ui'));
          b.start(b.engine.request(colour, 'ui'));
          await b.clock.advance(gap);
          b.start(b.engine.request(last, 'ui'));
          await b.clock.advance(6000);
          expect(b.lit('B'), `${String(hasseb)} ${String(gap)}`).toEqual(DARK);
          b.engine.dispose();
        }
  });

  it('shows when the light is on again', async () => {
    const b = await bench('5C', true);
    await b.ask(white(0));
    await b.clock.advance(3000);
    b.start(b.engine.request(slow(0), 'ui'));
    b.start(b.engine.request({ kind: 'rgbwaf', address: 1, channels: [0, 254, 0, 0, 0, 0] }, 'ui'));
    await b.clock.advance(100);
    b.start(b.engine.request(off(short(1), true), 'ui'));
    await b.clock.advance(4000);
    await b.ask(on(1));
    await b.clock.advance(4000);
    expect(b.lit('B').map((v) => v > 0)).toEqual([false, true, false, false, false]);
    b.engine.dispose();
  });

  it('does not undo a look asked for after the OFF', async () => {
    for (const hasseb of [false, true]) {
      const b = await bench('5C', hasseb);
      await b.ask(white(0));
      await b.clock.advance(3000);
      b.start(b.engine.request(slow(0), 'ui'));
      b.start(b.engine.request({ kind: 'tc', address: 1, mirek: 160 }, 'ui'));
      b.start(b.engine.request(off(short(1), true), 'ui'));
      b.start(b.engine.request(green, 'ui'));
      await b.clock.advance(6000);
      expect(b.lit('B')).toEqual(GREEN);
      b.engine.dispose();
    }
  });
});

it('a row of a run that waited behind a look does not light tape B after OFF', async () => {
  for (const type of ['C5', '5C'] as const)
    for (const gap of [0, 60, 100]) {
      const b = await bench(type, true);
      await b.ask(white(0));
      await b.clock.advance(3000);
      const step = { target: short(1), colour: blue.colour };
      const steps = [
        { ...step, arc: 100, durationMs: 3000 },
        { ...step, arc: 200, durationMs: 0 },
      ];
      const run: RunDef = { kind: 'sequence', sequence: { name: 'Two', steps } };
      expect(await b.drive(b.engine.runDesign(run, 'ui'))).toEqual({ ok: true });
      await b.clock.advance(2900);
      b.start(b.engine.request(slow(1), 'ui'));
      await b.clock.advance(150 + gap);
      b.start(b.engine.request(off(short(1), true), 'ui'));
      await b.clock.advance(8000);
      expect(b.lit('B').map(Boolean), `${type} ${String(gap)}`).not.toContain(true);
      expect(b.engine.snapshot().lastRun?.outcome).toBe('finished');
      b.engine.dispose();
    }
});

describe('a change to all lights', () => {
  /** The ways to send one, at 170 for tape A. */
  const wide: [string, (b: Bench) => Promise<unknown>][] = [
    ['a scene', (b) => b.engine.sceneRecall(broadcast, 3, undefined, 'ui')],
    ['a scene with a fade', (b) => b.engine.sceneRecall(broadcast, 3, FADE, 'ui')],
    [
      'a level',
      (b) =>
        b.engine.request(
          {
            kind: 'commands',
            light: true,
            commands: [{ id: 'DAPC', address: broadcast, value: 170 }],
          },
          'ui',
        ),
    ],
    [
      'a typed level',
      (b) =>
        b.engine.request(
          { kind: 'commands', commands: [{ id: 'DAPC', address: broadcast, value: 170 }] },
          'console',
        ),
    ],
    ['a typed frame', (b) => b.engine.request({ kind: 'raw', a: 0xfe, b: 170 }, 'ui')],
  ];
  const ready = async (type: TapeBType, hasseb: boolean) => {
    const b = await bench(type, hasseb);
    await b.drive(
      b.engine.sceneWrite(0, 3, { name: 'A', arc: 170, colour: { kind: 'none' } }, 'ui'),
    );
    await b.drive(b.engine.sceneWrite(1, 3, blue, 'ui'));
    for (const a of [0, 1]) await b.ask({ kind: 'apply', address: a, arc: 90, mirek: 160 });
    await b.clock.advance(3000);
    return b;
  };

  it.each(wide)('leaves out a light that a newer change has reached: %s', async (_, go) => {
    for (const type of ['C5', '5C'] as const)
      for (const newer of [
        { kind: 'apply', address: 0, arc: 60 },
        { kind: 'level', address: 0, arc: 60 },
      ] as Intent[])
        for (const gap of [50, 800]) {
          const b = await ready(type, true);
          const name = `${type} ${newer.kind} ${String(gap)}`;
          b.start(b.engine.request(slow(0), 'ui'));
          await b.clock.advance(50);
          const all = b.start(go(b));
          await b.clock.advance(gap);
          b.start(b.engine.request(newer, 'ui'));
          await b.clock.advance(8000);
          expect(all.r, name).toMatchObject({ ok: true });
          expect(b.lit('A'), name).toEqual([60]);
          // The other tape still takes it.
          expect(
            b.lit('B').some((v) => v > 160),
            name,
          ).toBe(true);
          b.engine.dispose();
        }
  });

  it.each(wide)(
    'leaves out a light that was switched off, and the other takes it: %s',
    async (_, go) => {
      for (const type of ['C5', '5C'] as const)
        for (const n of [0, 1])
          for (const gap of [0, 800]) {
            const b = await ready(type, true);
            const name = `${type} A${String(n)} ${String(gap)}`;
            b.start(b.engine.request(slow(0), 'ui'));
            const all = b.start(go(b));
            await b.clock.advance(gap);
            b.start(b.engine.request(off(short(n), true), 'ui'));
            await b.clock.advance(8000);
            expect(all.r, name).toMatchObject({ ok: true });
            expect(b.lit(n === 0 ? 'A' : 'B').map(Boolean), name).not.toContain(true);
            expect(
              b.lit(n === 0 ? 'B' : 'A').some((v) => v > 160),
              name,
            ).toBe(true);
            b.engine.dispose();
          }
    },
  );

  it('is given up when each light has had a newer one', async () => {
    const b = await ready('5C', true);
    b.start(b.engine.request(slow(0), 'ui'));
    const all = b.start(b.engine.sceneRecall(broadcast, 3, undefined, 'ui'));
    b.start(b.engine.request({ kind: 'apply', address: 0, arc: 60 }, 'ui'));
    b.start(b.engine.request(green, 'ui'));
    await b.clock.advance(8000);
    expect(all.r).toMatchObject({
      ok: false,
      reason: 'recall BC scene 3: A newer change took its place.',
    });
    expect(tapes(b)).toEqual([60, ...GREEN]);
    b.engine.dispose();
  });

  it('still sets the level of a light whose colour alone is newer', async () => {
    const b = await ready('5C', true);
    b.start(b.engine.request(slow(0), 'ui'));
    const level = b.start(wide[2]?.[1](b) ?? Promise.reject(new Error('none')));
    b.start(b.engine.request({ kind: 'tc', address: 0, mirek: 300 }, 'ui'));
    await b.clock.advance(8000);
    expect(level.r).toMatchObject({ ok: true });
    expect(b.lit('A')).toEqual([170]);
    b.engine.dispose();
  });

  it('does not go over a newer look for one of them once the flash limit lets it go', async () => {
    for (const type of ['C5', '5C'] as const) {
      const b = await ready(type, false);
      await held(b, 1);
      const all = b.start(b.engine.sceneRecall(broadcast, 3, undefined, 'ui'));
      await b.clock.advance(60);
      expect(all.done).toBe(false);
      b.start(b.engine.request({ kind: 'apply', address: 0, arc: 60 }, 'ui'));
      await b.clock.advance(4000);
      expect(all.r).toEqual({ ok: true });
      expect(b.lit('A')).toEqual([60]);
      expect(b.lit('B').some((v) => v > 160)).toBe(true);
      b.engine.dispose();
    }
  });
});

describe('a slider value that waits', () => {
  const newer: [string, (b: Bench) => Promise<unknown>][] = [
    ['a look', (b) => b.engine.request({ kind: 'apply', address: 1, arc: 90 }, 'ui')],
    ['a scene', (b) => b.engine.sceneRecall(short(1), 4, undefined, 'ui')],
    ['a typed level', (b) => b.say('level 1 90')],
  ];
  const ready = async (type: TapeBType, hasseb: boolean) => {
    const b = await bench(type, hasseb);
    await b.drive(b.engine.sceneWrite(1, 4, { ...blue, arc: 90 }, 'ui'));
    await b.ask({ kind: 'apply', address: 1, arc: 200, channels: [0, 0, 254, 0, 0, 0] });
    await b.clock.advance(3000);
    return b;
  };
  const level = (b: Bench) => Math.max(...b.lit('B'));

  it.each(newer)('does not go over %s asked for after it', async (_, go) => {
    for (const type of ['C5', '5C'] as const)
      for (const hasseb of [false, true])
        for (const gap of [0, 50, 150]) {
          const b = await ready(type, hasseb);
          // Up and down until the last value waits, or is on its way behind the one before.
          for (let i = 0; i < 8; i++) {
            b.start(
              b.engine.request(
                { kind: 'level', address: 1, arc: i % 2 === 0 ? 20 : 200, live: true },
                'ui',
              ),
            );
            await b.clock.advance(60);
          }
          await b.clock.advance(gap);
          const last = b.start(go(b));
          await b.clock.advance(6000);
          const name = `${type} ${String(hasseb)} ${String(gap)}`;
          // In C5 a look that is held is refused, and says so. The slider does not move the light then.
          const refused = (last.r as { kind?: string } | undefined)?.kind === 'refused';
          expect(refused && (type === '5C' || hasseb), name).toBe(false);
          expect(level(b), name).toBe(refused ? 200 : 90);
          expect(
            b.engine.snapshot().feedback.map((f) => f.state),
            name,
          ).not.toContain('waiting');
          b.engine.dispose();
        }
  });

  it('stands when only the colour is newer', async () => {
    const b = await ready('C5', true);
    for (const arc of [40, 60, 80])
      b.start(b.engine.request({ kind: 'level', address: 1, arc, live: true }, 'ui'));
    b.start(b.engine.request({ kind: 'tc', address: 1, mirek: 300 }, 'ui'));
    await b.clock.advance(4000);
    expect(level(b)).toBe(80);
    b.engine.dispose();
  });
});

it('a scene with a fade of its own is not shown over a look asked for just after it', async () => {
  for (const type of ['C5', '5C'] as const)
    for (const hasseb of [false, true])
      for (const gap of [5, 100, 400]) {
        const b = await bench(type, hasseb);
        await b.drive(b.engine.sceneWrite(1, 3, blue, 'ui'));
        await b.ask(white(0));
        await b.clock.advance(3000);
        b.start(b.engine.sceneRecall(short(1), 3, FADE, 'ui'));
        await b.clock.advance(gap);
        b.start(b.engine.request(green, 'ui'));
        await b.clock.advance(6000);
        const green5 = b.lit('B');
        expect(green5, `${type} ${String(hasseb)} ${String(gap)}`).toEqual(
          type === '5C' ? GREEN : [200],
        );
        b.engine.dispose();
      }
});

describe('what a control says', () => {
  const state = (b: Bench) => b.engine.snapshot().feedback.find((f) => f.key === 'level:1');

  it('is not that it waits, when OFF comes while its value is on its way', async () => {
    for (const type of ['C5', '5C'] as const)
      for (const gap of [2, 15, 40]) {
        const b = await bench(type);
        await held(b, 1);
        // Two questions keep the bus busy, so the value is judged after the OFF is asked for.
        for (let i = 0; i < 2; i++) b.start(b.engine.request({ kind: 'raw', a: 1, b: 0xa0 }, 'ui'));
        b.start(b.engine.request({ kind: 'level', address: 1, arc: 200 }, 'ui'));
        await b.clock.advance(gap);
        b.start(b.engine.request(off(short(1), true), 'ui'));
        await b.clock.advance(5000);
        expect(state(b), `${type} ${String(gap)}`).toMatchObject({
          state: 'refused',
          text: 'Not sent. It was switched off since.',
        });
        expect(b.lit('B').map(Boolean)).not.toContain(true);
        b.engine.dispose();
      }
  });

  it('is that it was not sent, after a stop or a change of light type', async () => {
    const ends: [string, (b: Bench) => unknown][] = [
      [
        'stop',
        (b) => {
          b.engine.stopRunners('test');
        },
      ],
      ['panic', (b) => b.engine.panic()],
      ['type', (b) => b.engine.setTapeB('C5', ['R', 'G', 'B', 'WW', 'CW'], 'ui')],
    ];
    for (const [name, end] of ends) {
      const b = await bench('5C', name === 'type');
      if (name === 'type') {
        b.start(b.engine.request(slow(0), 'ui'));
        b.start(b.engine.request(slow(1), 'ui'));
        b.start(b.engine.request({ kind: 'level', address: 1, arc: 200 }, 'ui'));
      } else {
        await held(b, 1);
        b.start(b.engine.request({ kind: 'level', address: 1, arc: 200 }, 'ui'));
        await b.clock.advance(60);
        expect(state(b)?.state, name).toBe('waiting');
      }
      void end(b);
      await b.clock.advance(12_000);
      expect(state(b)?.state, name).not.toBe('waiting');
      b.engine.dispose();
    }
  });
});

describe('a stop', () => {
  it('ends the looks that wait their turn, and not a line of a script when only a run is stopped', async () => {
    const b = await bench('5C', true);
    await b.ask(white(1));
    await b.clock.advance(3000);
    const looks = [0, 1, 2].map((i) => b.start(b.engine.request(slow(i), 'ui')));
    const line = b.start(b.engine.runScript('One', 'level 1 60', { aliases: new Map() }));
    await b.clock.advance(100);
    b.engine.stopRun();
    await b.clock.advance(8000);
    expect(looks.slice(1).map((l) => l.r)).toEqual(
      [1, 2].map(() => ({ ok: false, kind: 'dropped', reason: 'Stopped.' })),
    );
    expect(line.r).toEqual({ ok: true });
    b.engine.dispose();
  });

  it('by Panic leaves nothing to light the tape when Resume comes soon', async () => {
    for (const hasseb of [false, true])
      for (const gap of [0, 50, 200, 330]) {
        const b = await bench('5C', hasseb);
        await b.ask(white(1));
        await b.clock.advance(3000);
        for (let i = 0; i < 3; i++) b.start(b.engine.request(slow(i), 'ui'));
        b.start(b.engine.request({ kind: 'tc', address: 1, mirek: 200 }, 'ui'));
        await b.clock.advance(100);
        b.start(b.engine.panic());
        await b.clock.advance(gap);
        b.engine.resume('ui');
        await b.clock.advance(8000);
        expect(b.lit('B'), `${String(hasseb)} ${String(gap)}`).toEqual(DARK);
        b.engine.dispose();
      }
  });
});

it('OFF does not wait for the looks queued before it on the same light', async () => {
  for (const [type, n] of [
    ['C5', 0],
    ['C5', 1],
    ['5C', 0],
  ] as const) {
    const b = await bench(type, true);
    for (const a of [0, 1]) await b.ask({ kind: 'apply', address: a, arc: 180, mirek: 160 });
    await b.clock.advance(3000);
    const looks = [370, 160, 370, 160].map((mirek) =>
      b.start(b.engine.request({ kind: 'apply', address: n, arc: 180, mirek, fade: FADE }, 'ui')),
    );
    await b.clock.advance(300);
    const dark = b.start(b.engine.request(off(short(n), true), 'ui'));
    await b.clock.advance(9000);
    // One look is on the bus, and is finished: nine frames or fewer at 160 ms.
    expect(dark.ms, `${type} A${String(n)}`).toBeLessThan(1800);
    expect(looks.at(-1)?.r).toMatchObject({ ok: false, reason: 'It was switched off since.' });
    expect(b.lit(n === 0 ? 'A' : 'B').map(Boolean)).not.toContain(true);
    b.engine.dispose();
  }
});

it('a look for tape A waits for the flash limit too while tape B is in 5C', async () => {
  const b = await bench();
  const look = (address: number, i: number): Intent => ({ ...white(i), address }) as Intent;
  for (const a of [0, 1]) await b.ask(look(a, 1));
  await b.clock.advance(3000);
  const all = [];
  for (let i = 0; i < 10; i++) {
    for (const a of [1, 0]) all.push(b.start(b.engine.request(look(a, i), 'ui')));
    await b.clock.advance(300);
  }
  await b.clock.advance(5000);
  // One that gave way to a newer look for the same tape is not lost: that one shows.
  for (const l of all)
    if (l.r?.ok !== true) expect(l.r).toMatchObject({ reason: 'A newer change took its place.' });
  expect(all.slice(-2).map((l) => l.r?.ok)).toEqual([true, true]);
  b.engine.dispose();
});
