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
import type { FadeSetting, Intent } from './engine.ts';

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
          else expect(waits.r, name).toMatchObject({ ok: false });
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
