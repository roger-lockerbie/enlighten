/** Tape B in 5C, driven as one light by the whole engine on the simulated bench (ADR 0029). */
import { describe, expect, it } from 'vitest';
import { flushMicrotasks } from '../bus/clock.ts';
import { broadcast, group, short } from '../dali/address.ts';
import { HASSEB_MEAN } from '../bus/timing.ts';
import { decode, frameText, type Command } from '../dali/codec.ts';
import { DEFAULT_OUTPUTS_5C } from '../sim/profile.ts';
import { Simulator } from '../sim/simulator.ts';
import type { SimLog } from '../transport/sim.ts';
import { simEngine } from '../../tests/harness/engine.ts';
import { FakeHardware } from '../../tests/harness/hardware.ts';
import { arcToFraction } from '../dali/curve.ts';
import { EFFECTS } from '../design/effects.ts';
import { WHITE_LIMITS } from '../design/fitting.ts';
import type { Channels, Engine, Intent, RunDef } from './engine.ts';

async function bench(o: Parameters<typeof simEngine>[0] = { tapeB: '5C' }) {
  const b = simEngine(o);
  await b.settle();
  const levels = () => b.sim.unitsOf('B').map((u) => Math.round(u.gear.finalLevel()));
  const ask = (i: Intent) => b.drive(b.engine.request(i, 'ui'));
  /** The frames one thing puts on the bus. */
  const frames = async (run: () => Promise<unknown>): Promise<string[]> => {
    const from = b.log.length;
    await run();
    return b.log.slice(from).map((l) => frameText(l.frame.frame));
  };
  const light = () => b.engine.snapshot().light.find((l) => l.address === 1);
  const device = () => b.engine.snapshot().devices.find((d) => d.address === 1);
  const say = async (line: string) => {
    const from = b.engine.snapshot().console.length;
    await b.drive(b.engine.console(line, { aliases: new Map() }, false));
    return b.engine
      .snapshot()
      .console.slice(from)
      .map((l) => l.text);
  };
  /** Wait for a live control to send its newest value. */
  const idle = async () => {
    for (let i = 0; i < 400; i++) {
      await flushMicrotasks();
      const n = b.clock.next();
      if (n === undefined || n > b.clock.now() + 400) break;
      await b.clock.advanceTo(n);
    }
  };
  return { ...b, levels, ask, frames, light, device, say, idle };
}

const setTapeB = (e: Engine, type: 'C5' | '5C', order = DEFAULT_OUTPUTS_5C) =>
  e.setTapeB(type, order, 'ui');

describe('tape B in 5C as one device', () => {
  it('shows one device and one light, with the five outputs beside it', async () => {
    const b = await bench();
    const s = b.engine.snapshot();
    expect(s.devices.map((d) => d.address)).toEqual([0, 1]);
    expect(s.devices.every((d) => d.verified)).toBe(true);
    expect(b.device()).toMatchObject({
      fitting: { address: 1, outputs: [1, 2, 3, 4, 5], group: 15 },
      facts: { drive: 'tc', colour: { tc: true, channels: 5 }, maxLevel: 220 },
      groups: 0,
    });
    expect(b.device()?.outputs?.map((d) => d.address)).toEqual([1, 2, 3, 4, 5]);
    expect(s.light.map((l) => l.address)).toEqual([0, 1]);
    expect(b.light()).toMatchObject({ unit: 'B', labels: ['R', 'G', 'B', 'WW', 'CW'], level: 0 });
    expect(s.tapeB).toMatchObject({ type: '5C', state: 'matches', held: false });
    b.engine.dispose();
  });

  it('is one address in C5, as before', async () => {
    const b = await bench({});
    expect(b.device()?.fitting).toBeUndefined();
    expect(b.engine.snapshot().tapeB).toMatchObject({ type: 'C5', state: 'matches' });
    b.engine.dispose();
  });
});

describe('Apply on tape B in 5C', () => {
  it('lights white and colour together, and sends only what changes next', async () => {
    const b = await bench();
    const mix = { channels: [254, 0, 0, 127, 0, 0] } as const;
    expect(await b.ask({ kind: 'apply', address: 1, arc: 150, ...mix })).toMatchObject({
      ok: true,
    });
    const [r, , , w] = b.levels();
    expect(r).toBe(150);
    expect(w).toBeGreaterThan(120);
    expect(b.light()).toMatchObject({ level: 150, channels: [254, 0, 0, 127, 0, 0] });
    // Taking the white away is one frame.
    const one = await b.frames(() =>
      b.ask({ kind: 'apply', address: 1, channels: [254, 0, 0, 0, 0, 0] }),
    );
    expect(one).toEqual(['08 00']);
    expect(b.levels()).toEqual([150, 0, 0, 0, 0]);
    b.engine.dispose();
  });

  it('keeps the colour asked for while the light is off', async () => {
    const b = await bench();
    await b.ask({ kind: 'apply', address: 1, arc: 100, mirek: 400 });
    await b.ask({ kind: 'apply', address: 1, arc: 0 });
    expect(b.levels()).toEqual([0, 0, 0, 0, 0]);
    const r = await b.ask({ kind: 'apply', address: 1, channels: [0, 0, 254, 0, 0, 0] });
    expect(r).toMatchObject({
      ok: true,
      shown: expect.stringContaining('keeps this colour') as string,
    });
    expect(b.levels()).toEqual([0, 0, 0, 0, 0]);
    await b.ask({ kind: 'apply', address: 1, arc: 120 });
    expect(b.levels()).toEqual([0, 0, 120, 0, 0]);
    b.engine.dispose();
  });

  it('sets a fade on the five by their group, and moves them together', async () => {
    const b = await bench();
    await b.ask({ kind: 'apply', address: 1, arc: 100, mirek: 280 });
    const fade = { kind: 'standard', value: 6 } as const;
    const sent = await b.frames(() =>
      b.ask({ kind: 'apply', address: 1, arc: 180, mirek: 280, fade }),
    );
    // DTR0, SET FADE TIME to group 15, and one level for each white.
    expect(sent).toEqual(['A3 06', '9F 2E', '08 9B', '0A 9B']);
    expect(b.light()?.fading).toBe(true);
    const half = b.light()?.level ?? 0;
    expect(half).toBeGreaterThan(95);
    expect(half).toBeLessThan(180);
    expect(b.light()?.target).toBe(180);
    await b.clock.advance(6000);
    expect(b.light()).toMatchObject({ level: 180, fading: false });
    b.engine.dispose();
  });

  it('refuses what no light has, and says when nothing changes', async () => {
    const b = await bench();
    expect(await b.ask({ kind: 'apply', address: 1 })).toMatchObject({ ok: true });
    await b.ask({ kind: 'apply', address: 1, arc: 100, mirek: 400 });
    expect(await b.ask({ kind: 'apply', address: 1 })).toEqual({
      ok: false,
      reason: 'Nothing to apply.',
    });
    // Apply again sends the lit light again, for a driver that missed it.
    expect(await b.frames(() => b.ask({ kind: 'apply', address: 1, arc: 100 }))).not.toEqual([]);
    for (const bad of [
      { arc: 255 },
      { mirek: 0 },
      { mirek: 300, channels: [1, 1, 1, 1, 1, 1] as const },
      { channels: [1, 1, 1, 1, 1, 256] as const },
      { fade: { kind: 'standard', value: 16 } as const },
      { fade: { kind: 'extended', value: 0x0f } as const },
    ])
      expect((await b.ask({ kind: 'apply', address: 1, ...bad })).ok).toBe(false);
    b.engine.dispose();
  });

  it('holds a mix to the ceiling with its hue kept, and says so', async () => {
    const b = await bench();
    const r = await b.ask({
      kind: 'apply',
      address: 1,
      arc: 220,
      channels: [254, 0, 0, 254, 0, 0],
    });
    expect(r).toMatchObject({ ok: true, note: expect.stringContaining('scaled down') as string });
    const [red, , , warm] = b.levels();
    expect(red).toBe(warm);
    expect(red).toBe(195);
    b.engine.dispose();
  });
});

describe('lowering the ceiling with tape B in 5C', () => {
  it('brings a lit mix down together, with its hue kept', async () => {
    const b = await bench();
    await b.ask({ kind: 'apply', address: 1, arc: 220, channels: [254, 0, 0, 254, 0, 0] });
    expect(await b.drive(b.engine.setCeiling(150, 'ui', false))).toMatchObject({ ok: true });
    const [red = 0, , , warm] = b.levels();
    expect(red).toBe(warm);
    expect(red).toBeGreaterThan(115);
    expect(red).toBeLessThan(130);
    // The next level asked for is worked out under the new ceiling.
    await b.ask({ kind: 'apply', address: 1, arc: 200, mirek: 400 });
    expect(b.levels()).toEqual([0, 0, 0, 150, 0]);
    b.engine.dispose();
  });
});

describe('live controls on tape B in 5C', () => {
  it('follows a level slider with the colour held', async () => {
    const b = await bench();
    await b.ask({ kind: 'apply', address: 1, arc: 100, mirek: 280 });
    for (const arc of [110, 125, 140]) {
      await b.ask({ kind: 'level', address: 1, arc, live: true });
      await b.clock.advance(60);
    }
    await b.idle();
    const [, , , warm, cool] = b.levels();
    expect(warm).toBe(cool);
    expect(b.light()).toMatchObject({ target: 140, mirek: 280 });
    const s = b.engine.snapshot();
    expect(s.feedback.find((f) => f.key === 'level:1')?.text).toBe('Sent level 140.');
    b.engine.dispose();
  });

  it('follows the colour sliders, and takes white beside a colour', async () => {
    const b = await bench();
    await b.ask({ kind: 'apply', address: 1, arc: 150, mirek: 300 });
    expect(await b.ask({ kind: 'tc', address: 1, mirek: 400 })).toMatchObject({ queued: true });
    await b.idle();
    expect(b.levels()).toEqual([0, 0, 0, 150, 0]);
    await b.ask({ kind: 'rgbwaf', address: 1, channels: [0, 254, 0, 254, 0, 0] });
    await b.idle();
    expect(b.levels()).toEqual([0, 150, 0, 150, 0]);
    const f = b.engine.snapshot().feedback.find((x) => x.key === 'rgbwaf:1');
    expect(f?.text).toBe('Sent channels 0 254 0 254 0 0.');
    b.engine.dispose();
  });
});

/** The flash limit counts the light between two outputs, and a slider must not wait for it. */
describe('a colour slider moved fast on tape B in 5C', () => {
  type Bench = Awaited<ReturnType<typeof bench>>;
  /** Move a slider from one end to the other and give what went out, and when. */
  async function drag(
    b: Bench,
    log: () => readonly SimLog[],
    ms: number,
    at: (f: number) => Intent,
  ) {
    await b.ask({ kind: 'apply', address: 1, arc: 180, mirek: 153 });
    await b.clock.advance(2500);
    const from = log().length;
    const start = b.clock.now();
    let waited = 0;
    for (let t = 0; t < ms; t += 16) {
      await b.clock.advanceTo(start + t);
      void b.engine.request(at(t / ms), 'ui');
      if (b.engine.snapshot().feedback.some((f) => f.state === 'waiting')) waited++;
    }
    await b.clock.advanceTo(start + ms);
    void b.engine.request(at(1), 'ui');
    await b.idle();
    const times = log()
      .slice(from)
      .map((l) => l.at);
    return {
      waited,
      gap: Math.max(...times.map((t, i) => t - (times[i - 1] ?? start))),
      late: (times.at(-1) ?? NaN) - start - ms,
    };
  }
  const { coolest, warmest } = WHITE_LIMITS;
  const white = (f: number): Intent => ({
    kind: 'tc',
    address: 1,
    mirek: Math.round(coolest + (warmest - coolest) * f),
  });
  const hue = (f: number): Intent => {
    const part = (shift: number) => Math.round(127 + 127 * Math.cos(2 * Math.PI * (f - shift)));
    return { kind: 'rgbwaf', address: 1, channels: [part(0), part(1 / 3), part(2 / 3), 0, 0, 0] };
  };

  it.each([
    ['the whites', white, [0, 0, 0, 180, 0]],
    ['the hue', hue, [180, 130, 129, 0, 0]],
  ] as const)('follows %s without a wait, as a DAPC sequence', async (_, at, end) => {
    const b = await bench();
    for (const ms of [300, 500, 1000]) {
      const got = await drag(b, () => b.log, ms, at);
      expect(got.waited, String(ms)).toBe(0);
      expect(got.gap, String(ms)).toBeLessThan(80);
      expect(got.late, String(ms)).toBeLessThan(250);
      await b.clock.advance(300);
      expect(b.levels()).toEqual(end);
    }
    b.engine.dispose();
  });

  it('keeps the bus full at the pace of the hasseb, where a sequence does not fit', async () => {
    let hw: FakeHardware | undefined;
    const b = await bench({
      tapeB: '5C',
      make: (clock) => {
        hw = new FakeHardware(Simulator.bench({ tapeB: '5C', at: 0 }), clock, HASSEB_MEAN);
        return hw;
      },
    });
    if (hw === undefined) throw new Error('no hardware');
    hw.engine = b.engine;
    await b.drive(b.engine.setTarget('hardware', 'ui'));
    await b.settle();
    const { inner, sim } = hw;
    const got = await drag(b, () => inner.log, 2000, white);
    // A frame takes 160 ms. A wait for the flash limit took two of them, with the rises first alone.
    expect(got.gap).toBeLessThan(240);
    expect(sim.unitsOf('B').map((u) => Math.round(u.gear.finalLevel()))).toEqual([0, 0, 0, 180, 0]);
    expect(inner.log.some((l) => decode(l.frame.frame)?.id === 'ENABLE_DAPC_SEQUENCE')).toBe(false);
    b.engine.dispose();
  });
});

/** A person who sets a fade wants it, and a DAPC sequence takes 200 ms whatever is set. */
describe('a colour chosen with a fade set on tape B in 5C', () => {
  const fade = (b: Awaited<ReturnType<typeof bench>>, value: number) =>
    b.ask({
      kind: 'commands',
      commands: [
        { id: 'DTR0', value },
        { id: 'SET_FADE_TIME', address: group(15) },
      ],
    });
  const white = (mirek: number): Intent => ({ kind: 'tc', address: 1, mirek });
  const lit = (b: Awaited<ReturnType<typeof bench>>) =>
    b.sim.unitsOf('B').map((u) => Math.round(u.gear.levelAt(b.clock.now())));

  it('takes the fade, for one choice and for those that follow it', async () => {
    const b = await bench();
    await b.ask({ kind: 'apply', address: 1, arc: 180, mirek: WHITE_LIMITS.coolest });
    // 4 s.
    await fade(b, 6);
    const sent = await b.frames(async () => {
      await b.ask(white(WHITE_LIMITS.warmest));
      await b.idle();
      await b.clock.advance(100);
    });
    expect(sent.filter((f) => f.endsWith(' 09'))).toEqual([]);
    const [, , , warm = 0, cool = 0] = lit(b);
    expect(warm).toBeLessThan(60);
    expect(cool).toBeGreaterThan(120);
    // Another colour straight after it, as from a slider that moves a little, does not end the fade.
    await b.ask(white(WHITE_LIMITS.warmest - 5));
    await b.clock.advance(300);
    expect(lit(b)[4]).toBeGreaterThan(90);
    b.engine.dispose();
  });

  it.each([
    ['a fade time', { kind: 'standard', value: 6 }],
    ['an extended fade time', { kind: 'extended', value: 0x23 }],
  ] as const)('keeps %s while the control moves', async (_, fadeSet) => {
    const b = await bench();
    await b.ask({ kind: 'apply', address: 1, arc: 180, mirek: WHITE_LIMITS.coolest });
    await b.ask({ kind: 'apply', address: 1, fade: fadeSet });
    await b.clock.advance(1000);
    // Two values 150 ms apart.
    await b.ask(white(WHITE_LIMITS.warmest - 20));
    await b.clock.advance(150);
    await b.ask(white(WHITE_LIMITS.warmest));
    await b.clock.advance(500);
    const [, , , warm = 0, cool = 0] = lit(b);
    // In a sequence they would be there by now.
    expect(warm).toBeLessThan(90);
    expect(cool).toBeGreaterThan(120);
    b.engine.dispose();
  });

  it('gives a single choice at once when no fade is set', async () => {
    const b = await bench();
    await b.ask({ kind: 'apply', address: 1, arc: 180, mirek: WHITE_LIMITS.coolest });
    await b.clock.advance(1000);
    await b.ask(white(WHITE_LIMITS.warmest));
    await b.idle();
    expect(lit(b)).toEqual([0, 0, 0, 180, 0]);
    // The next one comes a third of a second later, from a person and not from a control that moves.
    const sent = await b.frames(async () => {
      await b.clock.advance(330);
      await b.ask(white(WHITE_LIMITS.coolest));
      await b.idle();
    });
    expect(sent).toHaveLength(2);
    expect(lit(b)).toEqual([0, 0, 0, 0, 180]);
    b.engine.dispose();
  });
});

/** The outputs that rise go first, and the other way round where the flash limit would hold that. */
describe('fast changes of colour on tape B in 5C', () => {
  /** Each change at once, and then the same again, which holds it for the time given. */
  const steps = (ms: number, both: boolean) =>
    Array.from({ length: 12 }, (_, i) => {
      const colour = { kind: 'tc' as const, mirek: i % 2 === 0 ? 370 : 160 };
      const b = { target: short(1), arc: 150, colour };
      const a = { target: short(0), arc: i % 2 === 0 ? 60 : 200, colour: { kind: 'none' } };
      return [
        ...(both ? [{ ...a, durationMs: 0 }] : []),
        { ...b, durationMs: 0, ...(both ? { together: true } : {}) },
        { ...b, durationMs: ms },
      ];
    }).flat();

  it.each([
    ['on tape B', false, 400],
    ['with tape A', true, 450],
  ] as const)('runs a sequence that jumps %s to its end', async (_, both, ms) => {
    const b = await bench();
    await b.ask({ kind: 'apply', address: 1, arc: 150, mirek: 160 });
    await b.clock.advance(2000);
    const def = { kind: 'sequence', sequence: { name: 'Jumps', steps: steps(ms, both) } } as RunDef;
    expect(await b.drive(b.engine.runDesign(def, 'ui'))).toEqual({ ok: true });
    await b.settle();
    await b.clock.advance(1000);
    expect(b.engine.snapshot().lastRun?.outcome).toBe('finished');
    b.engine.dispose();
  });

  const look = (i: number): Intent => ({
    kind: 'apply',
    address: 1,
    arc: 180,
    mirek: i % 2 === 0 ? 370 : 160,
  });
  /** Two looks in turn. How long each took to be answered. */
  async function applied(every: number, fade?: number) {
    const b = await bench();
    await b.ask(look(1));
    if (fade !== undefined)
      await b.ask({ kind: 'apply', address: 1, fade: { kind: 'extended', value: fade } });
    await b.clock.advance(2000);
    const start = b.clock.now();
    const took: number[] = [];
    for (let i = 0; i < 12; i++) {
      await b.clock.advanceTo(Math.max(b.clock.now(), start + i * every));
      const from = b.clock.now();
      expect(await b.ask(look(i)), String(i)).toMatchObject({ ok: true });
      took.push(b.clock.now() - from);
    }
    b.engine.dispose();
    return Math.max(...took);
  }

  it('applies two looks in turn, three times a second, with no wait', async () => {
    expect(await applied(360)).toBeLessThan(100);
  });

  it('brings a deep colour up from dark in a short fade, by its other order when it has to', async () => {
    // Red first makes strong red come and go four times, as each output starts. No wait helps that.
    const b = await bench();
    const colours: [number, Channels][] = [
      [194, [135, 58, 68, 1, 40, 0]],
      [191, [144, 75, 21, 1, 0, 0]],
      [203, [110, 52, 48, 0, 40, 0]],
      [178, [195, 91, 65, 0, 40, 0]],
    ];
    await b.ask({ kind: 'apply', address: 1, fade: { kind: 'extended', value: 0x10 } });
    for (const [arc, channels] of colours) {
      await b.ask({ kind: 'commands', light: true, commands: [{ id: 'OFF', address: short(1) }] });
      await b.clock.advance(2000);
      const from = b.clock.now();
      expect(await b.ask({ kind: 'apply', address: 1, arc, channels })).toMatchObject({ ok: true });
      expect(b.clock.now() - from).toBeLessThan(200);
      await b.clock.advance(500);
      const [red = 0, ...others] = b.levels();
      expect(red).toBeGreaterThan(Math.max(150, ...others));
    }
    b.engine.dispose();
  });

  it('applies them late, and loses none, where the limit holds one', async () => {
    // Four a second is more than three flashes.
    expect(await applied(250)).toBeLessThan(500);
    // A 0.2 s fade makes three turns of each: up as the first white starts, down, and up again.
    expect(await applied(450, 0x11)).toBeLessThan(500);
  });

  /** Looks in turn until the limit holds one. The tape shows `before`, and that look would be `after`. */
  async function held() {
    const b = await bench();
    await b.ask(look(1));
    await b.clock.advance(2000);
    const shown = [b.levels()];
    for (let i = 0; i < 8; i++) {
      const st = { done: false };
      const last = b.engine.request(look(i), 'ui');
      void last.then(() => (st.done = true));
      await b.clock.advance(120);
      const { done } = st;
      if (!done) return { b, last, before: shown.at(-1), after: shown.at(-2) };
      expect(await last).toMatchObject({ ok: true });
      shown.push(b.levels());
    }
    throw new Error('none was held');
  }

  it('gives way to a newer change, and to a stop, while it waits', async () => {
    const newer = await held();
    await newer.b.ask({ kind: 'commands', commands: [{ id: 'OFF', address: broadcast }] });
    expect(await newer.b.drive(newer.last)).toMatchObject({ ok: false, kind: 'dropped' });
    await newer.b.clock.advance(3000);
    expect(newer.b.levels()).toEqual([0, 0, 0, 0, 0]);
    newer.b.engine.dispose();

    const stopped = await held();
    stopped.b.engine.stopRunners('test');
    expect(await stopped.b.drive(stopped.last)).toMatchObject({ ok: false, reason: 'Stopped.' });
    await stopped.b.clock.advance(3000);
    expect(stopped.b.levels()).toEqual(stopped.before);
    stopped.b.engine.dispose();

    const panicked = await held();
    await panicked.b.drive(panicked.b.engine.panic());
    expect(await panicked.b.drive(panicked.last)).toMatchObject({ ok: false });
    panicked.b.engine.resume('ui');
    await panicked.b.clock.advance(3000);
    expect(panicked.b.levels()).toEqual([0, 0, 0, 0, 0]);
    panicked.b.engine.dispose();
  });

  it('waits on while another light or a question is asked for', async () => {
    const { b, last, before, after } = await held();
    expect(before).not.toEqual(after);
    await b.ask({ kind: 'level', address: 0, arc: 90 });
    await b.ask({ kind: 'commands', commands: [{ id: 'QUERY_STATUS', address: short(1) }] });
    expect(await b.drive(last)).toMatchObject({ ok: true });
    expect(b.levels()).toEqual(after);
    b.engine.dispose();
  });

  it('keeps an OFF typed after a look behind it, while the bus is busy', async () => {
    const b = await bench();
    await b.ask(look(1));
    await b.clock.advance(2000);
    for (const off of [
      { kind: 'raw', a: 0xff, b: 0 },
      { kind: 'commands', commands: [{ id: 'OFF', address: broadcast }] },
    ] as Intent[]) {
      const all = [0, 1, 2, 3].map((i) => b.engine.request(look(i), 'ui'));
      // One frame on the bus, so the looks and the OFF wait for it.
      all.push(b.engine.request({ kind: 'raw', a: 0x01, b: 0x90 }, 'ui'));
      all.push(b.engine.request(off, 'console'));
      await b.drive(Promise.all(all));
      await b.clock.advance(3000);
      expect(b.levels()).toEqual([0, 0, 0, 0, 0]);
    }
    b.engine.dispose();
  });
});

/** A run that is late can have a row held for most of a second, which is no reason to end it. */
describe('fast colours in a sequence through the hasseb, with tape B in 5C', () => {
  it('goes on to the end, late, where the limit holds a step', async () => {
    let hw: FakeHardware | undefined;
    const b = await bench({
      tapeB: '5C',
      make: (clock) =>
        (hw = new FakeHardware(Simulator.bench({ tapeB: '5C', at: 0 }), clock, HASSEB_MEAN)),
    });
    if (hw === undefined) throw new Error('no hardware');
    hw.engine = b.engine;
    await b.drive(b.engine.setTarget('hardware', 'ui'));
    await b.settle();
    await b.clock.advance(3000);
    for (const address of [0, 1]) {
      await b.ask({ kind: 'level', address, arc: 140 });
      await b.clock.advance(1500);
    }
    await b.clock.advance(3000);
    const to = (arc: number, ch: readonly number[]) => ({
      target: short(1),
      arc,
      colour: { kind: 'rgbwaf', channels: [...ch, 255, 255, 255] },
      durationMs: 300,
    });
    const steps = Array.from({ length: 5 }, () => [to(200, [0, 0, 254]), to(150, [254, 0, 0])]);
    const def = { kind: 'sequence', sequence: { name: 'Swap', steps: steps.flat() } };
    expect(await b.drive(b.engine.runDesign(def as unknown as RunDef, 'ui'))).toEqual({ ok: true });
    await b.settle();
    expect(b.engine.snapshot().lastRun).toMatchObject({ outcome: 'finished' });
    b.engine.dispose();
  });
});

/** ADR 0028: how the room looks between two tapes is not counted, and C5 runs as it did before. */
describe('two tapes that fade into each other', () => {
  it.each(['C5', '5C'] as const)(
    'run at 0.6 s a step in %s, to the end and on time',
    async (tapeB) => {
      const b = await bench({ tapeB });
      for (const address of [0, 1]) await b.ask({ kind: 'level', address, arc: 120 });
      await b.clock.advance(3000);
      const a = (arc: number) => ({
        target: short(0),
        arc,
        colour: { kind: 'none' },
        durationMs: 600,
      });
      const other = (arc: number, colour: object) => ({
        target: short(1),
        arc,
        colour,
        durationMs: 600,
        together: true,
      });
      const red = { kind: 'rgbwaf', channels: [254, 0, 0, 255, 255, 255] };
      const pass = [a(160), other(0, red), a(0), other(160, { kind: 'tc', mirek: 160 })];
      const def = {
        kind: 'sequence',
        sequence: { name: 'Cross', steps: [...pass, ...pass, ...pass] },
      };
      expect(await b.drive(b.engine.runDesign(def as unknown as RunDef, 'ui'))).toEqual({
        ok: true,
      });
      await b.settle();
      expect(b.engine.snapshot().lastRun).toMatchObject({ outcome: 'finished' });
      expect(b.engine.snapshot().lastRun?.text).toContain('0 s after its planned end');
      b.engine.dispose();
    },
  );
});

describe('the flash limit on tape B after its light type is changed', () => {
  it('counts the five outputs as one light, as in an app started in 5C', async () => {
    const run = async (from: 'C5' | '5C') => {
      const b = await bench({ tapeB: from });
      // In C5 tape B is one output. Its light has been counted as that before the change.
      await b.ask({ kind: 'level', address: 1, arc: 100 });
      if (from === 'C5') {
        await b.drive(Promise.resolve(setTapeB(b.engine, '5C')));
        await b.settle();
      }
      const send = (...commands: Command[]) => b.ask({ kind: 'commands', commands });
      const to = (n: number, value: number): Command => ({
        id: 'DAPC',
        address: short(n),
        value,
      });
      await send(to(0, 215));
      await send(to(4, 150), to(5, 95));
      await send({ id: 'DTR0', value: 2 }, { id: 'SET_FADE_TIME', address: short(5) });
      await b.clock.advance(2500);
      await send(to(5, 210));
      const kinds: boolean[] = [];
      // One output fades up as another goes down in steps: each step is a flash.
      for (const v of [144, 125, 100, 70, 0, 150, 100, 0]) {
        await b.clock.advance(60);
        kinds.push((await send(to(4, v))).ok);
      }
      b.engine.dispose();
      return kinds;
    };
    const fresh = await run('5C');
    expect(fresh).toContain(false);
    expect(await run('C5')).toEqual(fresh);
  });
});

describe('commands to lights, with tape B in 5C', () => {
  it('turns tape B off, and on again as it was', async () => {
    const b = await bench();
    await b.ask({ kind: 'apply', address: 1, arc: 150, channels: [254, 0, 0, 254, 0, 0] });
    expect(await b.frames(() => b.say('off 1'))).toEqual(['9F 00']);
    expect(b.levels()).toEqual([0, 0, 0, 0, 0]);
    await b.say('on 1');
    expect(b.levels()).toEqual([150, 0, 0, 150, 0]);
    b.engine.dispose();
  });

  it('gives a level to all without lighting every output', async () => {
    const b = await bench();
    await b.ask({ kind: 'apply', address: 1, arc: 100, mirek: 400 });
    await b.say('level all 150');
    expect(b.sim.unit('A')?.gear.finalLevel()).toBe(150);
    expect(b.levels()).toEqual([0, 0, 0, 150, 0]);
    // A colour to all is worked out for each light, as tape B in 5C has no colour commands.
    const text = await b.say('tc all 6250K 40%');
    expect(text.join('\n')).not.toContain('refused');
    expect(b.levels()[4]).toBeGreaterThan(100);
    expect(b.levels().slice(0, 4)).toEqual([0, 0, 0, 0]);
    b.engine.dispose();
  });

  it('reaches one output by its own address, and by a raw command', async () => {
    const b = await bench();
    await b.say('level 3 90');
    expect(b.levels()).toEqual([0, 0, 90, 0, 0]);
    await b.say('raw 02 50');
    expect(b.levels()[0]).toBe(80);
    // The light is now what the outputs make, not what was asked for before.
    expect(b.light()?.colourType).toBe('rgbwaf');
    b.engine.dispose();
  });

  it('asks each output for itself, as five answers to one question collide', async () => {
    const b = await bench();
    const commands = [{ id: 'QUERY_ACTUAL_LEVEL', address: short(1) }];
    const r = await b.ask({ kind: 'commands', commands, light: true });
    expect(r).toMatchObject({ ok: true });
    if (!r.ok) return;
    expect(r.answers).toEqual([0, 0, 0, 0, 0]);
    b.engine.dispose();
  });

  it('explains a line as the frames its outputs get', async () => {
    const b = await bench();
    const text = (await b.say('explain level 1 100')).join('\n');
    expect(text).toContain('DAPC');
    expect(text).toContain('A4');
    expect(b.levels()).toEqual([0, 0, 0, 0, 0]);
    b.engine.dispose();
  });

  it('lists tape B once, with its outputs', async () => {
    const b = await bench();
    expect((await b.say('devices')).join('\n')).toContain('in 5C, A1 A2 A3 A4 A5 as one light');
    b.engine.dispose();
  });
});

describe('the same light in C5 and in 5C (app review)', () => {
  const RED = [254, 0, 0, 0, 0, 255] as const;
  const BLUE = [0, 0, 254, 0, 0, 255] as const;
  const colour = (arc: number, channels: readonly number[]): Intent => ({
    kind: 'apply',
    address: 1,
    arc,
    channels: channels as never,
  });
  const cmd = (id: string): Intent => ({
    kind: 'commands',
    commands: [{ id, address: short(1) }],
    light: true,
  });
  type B = Awaited<ReturnType<typeof bench>>;
  /** What tape B shows, by output, whichever type it is in. */
  const shown = (b: B) => b.light()?.terminals.map((v) => Math.round(v * 1000) / 1000);

  it('keeps a colour in C5 when the panel sends back the channels it was shown', async () => {
    const b = await bench({});
    await b.ask(colour(120, [254, 0, 0, 255, 255, 255]));
    const now = b.light()?.channels as unknown as number[];
    expect(now).toEqual([254, 0, 0, 255, 255, 255]);
    expect(await b.ask(colour(130, now))).toMatchObject({ ok: true });
    expect(b.light()).toMatchObject({ target: 130, channels: [254, 0, 0, 255, 255, 255] });
    b.engine.dispose();
  });

  it.each(['C5', '5C'] as const)(
    'comes back on to the light it last showed in %s',
    async (type) => {
      const b = await bench({ tapeB: type });
      const look = { name: 'Red', arc: 180, colour: { kind: 'rgbwaf', channels: RED } } as const;
      await b.drive(b.engine.sceneWrite(1, 4, look, 'ui'));
      // A slot recalled, then off and on.
      await b.ask(colour(90, BLUE));
      await b.drive(b.engine.sceneRecall(short(1), 4, undefined, 'ui'));
      const red = shown(b);
      await b.ask(cmd('OFF'));
      await b.ask(cmd('GO_TO_LAST_ACTIVE_LEVEL'));
      expect(shown(b)).toEqual(red);
      // Dimmed down, then off and on.
      for (let i = 0; i < 6; i++) await b.ask(cmd('DOWN'));
      await b.clock.advance(500);
      const dim = shown(b);
      expect(dim).not.toEqual(red);
      await b.ask(cmd('OFF'));
      await b.ask(cmd('GO_TO_LAST_ACTIVE_LEVEL'));
      await b.clock.advance(500);
      expect(shown(b)?.[0]).toBeCloseTo(dim?.[0] ?? 0, 2);
      // Recalled, put out by a raw frame, then a level alone.
      await b.ask(colour(90, BLUE));
      await b.drive(b.engine.sceneRecall(short(1), 4, undefined, 'ui'));
      await b.say('raw ff 00');
      await b.ask({ kind: 'apply', address: 1, arc: 120 });
      expect(shown(b)?.[0]).toBeGreaterThan(0);
      expect(shown(b)?.slice(1)).toEqual([0, 0, 0, 0]);
      b.engine.dispose();
    },
  );

  it('switched off one output at a time, it does not come back as the last of them', async () => {
    const b = await bench();
    await b.ask(colour(120, [254, 0, 0, 200, 0, 255]));
    const pastel = b.levels();
    const off = [1, 2, 3, 4, 5].map((n) => ({ id: 'DAPC', address: short(n), value: 0 }));
    await b.ask({ kind: 'commands', commands: off });
    await b.ask(cmd('GO_TO_LAST_ACTIVE_LEVEL'));
    expect(b.levels()).toEqual(pastel);
    b.engine.dispose();
  });

  it('keeps its colour when dimmed to the bottom and up again, and from off', async () => {
    const b = await bench();
    await b.ask(colour(170, [254, 40, 0, 0, 0, 255]));
    const orange = b.levels();
    for (let i = 0; i < 30; i++) {
      await b.ask(cmd('DOWN'));
      await b.clock.advance(200);
    }
    expect(b.levels()).toEqual([1, 0, 0, 0, 0]);
    for (let i = 0; i < 19; i++) {
      await b.ask(cmd('UP'));
      await b.clock.advance(200);
    }
    const [r = 0, g = 0] = b.levels();
    expect(r).toBeGreaterThan(160);
    expect(Math.abs(r - g - ((orange[0] ?? 0) - (orange[1] ?? 0)))).toBeLessThanOrEqual(2);
    // Whites, from off by one step.
    await b.ask({ kind: 'apply', address: 1, arc: 0, mirek: 300 });
    await b.ask(cmd('ON_AND_STEP_UP'));
    for (let i = 0; i < 10; i++) await b.ask(cmd('UP'));
    expect(b.light()?.mirek).toBe(300);
    expect(b.levels().filter((v) => v > 0)).toHaveLength(2);
    b.engine.dispose();
  });

  /** Red, green and blue as shares of the brightest, from what the tape puts out. */
  const mix = (b: B) => {
    const u = b.sim.unitsOf('B');
    const out =
      u.length === 1
        ? (u[0]?.gear.outputAt(b.clock.now()).terminals ?? []).slice(0, 3)
        : u.map((x) => arcToFraction(Math.round(x.gear.finalLevel())) || 0).slice(0, 3);
    const top = Math.max(...out, 1e-9);
    return out.map((v) => Math.round((v / top) * 50) / 50);
  };

  it.each(['C5', '5C'] as const)(
    'comes on in a colour picked while it was off in %s',
    async (type) => {
      const b = await bench({ tapeB: type });
      await b.ask(colour(150, RED));
      await b.ask(cmd('OFF'));
      await b.ask({ kind: 'apply', address: 1, channels: BLUE });
      await b.ask(cmd('GO_TO_LAST_ACTIVE_LEVEL'));
      expect(b.light()?.target).toBe(150);
      expect(mix(b)).toEqual([0, 0, 1]);
      b.engine.dispose();
    },
  );

  it.each(['C5', '5C'] as const)(
    'stops a fade when it is dimmed during one in %s',
    async (type) => {
      const b = await bench({ tapeB: type });
      await b.ask({ ...colour(200, RED), fade: { kind: 'extended', value: 0 } } as Intent);
      await b.ask({ kind: 'apply', address: 1, arc: 3, fade: { kind: 'standard', value: 7 } });
      await b.clock.advance(2000);
      const at = b.light()?.level ?? 0;
      expect(at).toBeGreaterThan(20);
      await b.ask(cmd('UP'));
      await b.clock.advance(10_000);
      const after = b.light()?.level ?? 0;
      expect(Math.abs(after - at)).toBeLessThan(15);
      b.engine.dispose();
    },
  );

  it.each(['C5', '5C'] as const)(
    'keeps its colour through a held dim with a fade set in %s',
    async (type) => {
      const b = await bench({ tapeB: type });
      const orange = {
        ...colour(4, [254, 60, 0, 0, 0, 255]),
        fade: { kind: 'standard', value: 4 },
      };
      await b.ask(orange as Intent);
      await b.clock.advance(5000);
      for (let i = 0; i < 12; i++) {
        void b.engine.request(cmd('UP'), 'ui');
        await b.clock.advance(200);
      }
      await b.clock.advance(5000);
      expect(b.light()?.target).toBeGreaterThan(70);
      expect(mix(b)[1]).toBeCloseTo(60 / 254, 1);
      b.engine.dispose();
    },
  );

  it.each(['C5', '5C'] as const)(
    'keeps its colour when the ceiling is lowered in %s',
    async (type) => {
      const b = await bench({ tapeB: type });
      await b.ask(colour(200, [254, 100, 0, 0, 0, 255]));
      const before = mix(b);
      expect(await b.drive(b.engine.setCeiling(120, 'ui'))).toEqual({ ok: true });
      await b.settle();
      // Its two channels together stay under the ceiling, so the light is a little below it.
      expect(Math.abs((b.light()?.target ?? 0) - 107)).toBeLessThan(3);
      expect(mix(b)[1]).toBeCloseTo(before[1] ?? 0, 1);
      await b.ask(cmd('OFF'));
      await b.ask(cmd('GO_TO_LAST_ACTIVE_LEVEL'));
      expect(Math.abs((b.light()?.target ?? 0) - 107)).toBeLessThan(3);
      expect(mix(b)[1]).toBeCloseTo(before[1] ?? 0, 1);
      b.engine.dispose();
    },
  );

  it('leaves outputs alone that are under a lowered ceiling already', async () => {
    const b = await bench();
    const set = [1, 31, 11, 0, 146];
    for (const [i, value] of set.entries())
      await b.ask({
        kind: 'commands',
        commands: [
          value === 0
            ? { id: 'OFF', address: short(i + 1) }
            : { id: 'DAPC', address: short(i + 1), value },
        ],
      });
    expect(b.levels()).toEqual(set);
    expect(await b.drive(b.engine.setCeiling(170, 'ui'))).toEqual({ ok: true });
    await b.settle();
    expect(b.levels()).toEqual(set);
    b.engine.dispose();
  });

  it('keeps its exact colour through OFF to a group it is not in, before the scan is over', async () => {
    const b = simEngine({ tapeB: '5C' });
    const channels = [254, 100, 30, 0, 0, 255] as const;
    await b.drive(
      b.engine.request({ kind: 'apply', address: 1, arc: 150, channels: channels }, 'ui'),
    );
    const levels = () => b.sim.unitsOf('B').map((u) => Math.round(u.gear.finalLevel()));
    const lit = levels();
    // Not lowered, though the drivers have not been read yet.
    expect(lit[0]).toBe(150);
    const shown = () => b.engine.snapshot().light.find((l) => l.address === 1)?.channels;
    const before = shown();
    const off = { kind: 'commands', commands: [{ id: 'OFF', address: group(3) }], light: true };
    expect(await b.drive(b.engine.request(off as Intent, 'ui'))).toMatchObject({ ok: true });
    expect(levels()).toEqual(lit);
    expect(shown()).toEqual(before);
    await b.settle();
    expect(shown()).toEqual(before);
    b.engine.dispose();
  });

  it('does not take a scene for a dimmer light turned up past the ceiling', async () => {
    const b = await bench();
    const look = { name: 'Red', arc: 200, colour: { kind: 'rgbwaf', channels: RED } } as const;
    await b.drive(b.engine.sceneWrite(1, 4, look, 'ui'));
    await b.ask(colour(200, [60, 0, 0, 0, 0, 255]));
    await b.drive(b.engine.sceneRecall(short(1), 4, undefined, 'ui'));
    expect(b.light()).toMatchObject({ target: 200, channels: [254, 0, 0, 0, 0, 0] });
    await b.ask(cmd('OFF'));
    await b.ask(cmd('GO_TO_LAST_ACTIVE_LEVEL'));
    expect(b.levels()).toEqual([200, 0, 0, 0, 0]);
    b.engine.dispose();
  });

  it('dims a mix at the ceiling from the first press', async () => {
    const b = await bench();
    await b.ask(colour(220, [254, 80, 80, 200, 0, 255]));
    const before = b.levels();
    await b.ask(cmd('STEP_DOWN'));
    expect(b.levels()).not.toEqual(before);
    const once = b.levels();
    await b.ask(cmd('DOWN'));
    await b.clock.advance(300);
    expect((once[0] ?? 0) - (b.levels()[0] ?? 0)).toBeGreaterThan(6);
    b.engine.dispose();
  });

  it('is switched off with the others at any time, before the scan and after one that was stopped', async () => {
    const b = simEngine({ tapeB: '5C' });
    const all = (id: string, value?: number): Intent => ({
      kind: 'commands',
      commands: [{ id, address: broadcast, ...(value === undefined ? {} : { value }) }],
      light: true,
    });
    await b.drive(b.engine.request({ kind: 'apply', address: 1, arc: 100 }, 'ui'));
    expect(await b.drive(b.engine.request(all('OFF'), 'ui'))).toMatchObject({ ok: true });
    expect(b.sim.unitsOf('B').every((u) => u.gear.finalLevel() === 0)).toBe(true);
    await b.drive(b.engine.panic());
    b.engine.resume('ui');
    await b.settle();
    const r = await b.drive(b.engine.request(all('DAPC', 90), 'ui'));
    if (!r.ok) expect(r).toMatchObject({ reason: expect.stringContaining('Scan again') as string });
    b.engine.dispose();
  });

  it('leaves the bottom by single steps, whites and all', async () => {
    const b = await bench();
    await b.ask({ kind: 'apply', address: 1, arc: 0, mirek: 302 });
    await b.ask(cmd('ON_AND_STEP_UP'));
    for (let i = 0; i < 40; i++) await b.ask(cmd('STEP_UP'));
    expect(b.light()).toMatchObject({ target: 41, mirek: 302 });
    expect(Math.max(...b.levels())).toBeGreaterThan(10);
    b.engine.dispose();
  });

  it('dims a mix by one frame to the group while its outputs move together', async () => {
    const b = await bench();
    await b.ask(colour(170, [254, 40, 0, 0, 0, 255]));
    expect(await b.frames(() => b.ask(cmd('DOWN')))).toEqual(['9F 02']);
    expect(await b.frames(() => b.ask(cmd('STEP_DOWN')))).toEqual(['9F 04']);
    // At 1, one step more switches it off.
    await b.ask(colour(1, RED));
    await b.ask(cmd('STEP_DOWN'));
    expect(b.levels()).toEqual([1, 0, 0, 0, 0]);
    await b.ask(cmd('STEP_DOWN_AND_OFF'));
    expect(b.levels()).toEqual([0, 0, 0, 0, 0]);
    b.engine.dispose();
  });

  it('is one light from the start, before its scan has read all five', async () => {
    const b = simEngine({ tapeB: '5C' });
    const levels = () => b.sim.unitsOf('B').map((u) => Math.round(u.gear.finalLevel()));
    const all: Intent = {
      kind: 'commands',
      commands: [{ id: 'DAPC', address: broadcast, value: 90 }],
      light: true,
    };
    expect(await b.drive(b.engine.request(all, 'ui'))).toMatchObject({
      ok: false,
      reason: 'The drivers are still being read. Try again in a moment.',
    });
    await b.drive(b.engine.request({ kind: 'apply', address: 1, arc: 100 }, 'ui'));
    expect(levels()).toEqual([0, 0, 0, expect.any(Number), expect.any(Number)]);
    expect(levels()[3]).toBeGreaterThan(80);
    await b.settle();
    expect(levels().slice(0, 3)).toEqual([0, 0, 0]);
    expect(levels()[3]).toBeGreaterThan(80);
    b.engine.dispose();
  });

  it('goes on in a colour picked while an effect runs', async () => {
    const b = await bench();
    await b.ask(colour(150, RED));
    const spec = EFFECTS.find((e) => e.id === 'breathe');
    const def: RunDef = {
      kind: 'effect',
      effect: {
        name: 'Breathe',
        type: 'breathe',
        params: Object.fromEntries((spec?.params ?? []).map((p) => [p.key, p.default])),
        targets: [1],
      },
    };
    const r = await b.drive(b.engine.runDesign(def, 'ui'));
    expect(r).toEqual({ ok: true });
    await b.clock.advance(1500);
    await b.ask({ kind: 'apply', address: 1, channels: BLUE });
    for (let i = 0; i < 12; i++) {
      await b.clock.advance(1000);
      expect(b.levels()[0]).toBe(0);
    }
    expect(b.levels()[2]).toBeGreaterThan(0);
    b.engine.stopRun();
    b.engine.dispose();
  });

  it('remembers no level above the ceiling', async () => {
    const b = await bench();
    await b.ask({ kind: 'apply', address: 1, arc: 254, mirek: 300 });
    expect(b.light()?.target).toBe(220);
    b.engine.dispose();
  });

  it('takes a colour temperature outside the whites as the nearest one', async () => {
    const b = await bench();
    await b.ask({ kind: 'apply', address: 1, arc: 100, mirek: 500 });
    expect(b.light()?.mirek).toBe(400);
    b.engine.dispose();
  });

  it('answers a query for each output, and says it holds no colour temperature', async () => {
    const b = await bench();
    await b.ask({ kind: 'apply', address: 1, arc: 150, mirek: 400 });
    const text = await b.say('query 1');
    expect(text.filter((t) => t.includes('actual level'))).toHaveLength(5);
    expect(text.join('\n')).toMatch(/A4.*actual level 150/);
    expect((await b.say('query 1 tc')).join(' ')).toContain('holds no colour temperature');
    expect((await b.say('fade 1')).length).toBeGreaterThanOrEqual(10);
    b.engine.dispose();
  });

  it('says that C5 has one level for its whites', async () => {
    const b = await bench({});
    await b.ask({ kind: 'apply', address: 1, arc: 150, mirek: 300 });
    const whites = { kind: 'apply', address: 1, channels: [0, 0, 0, 127, 0, 255] } as const;
    expect(await b.ask(whites as Intent)).toMatchObject({
      ok: true,
      shown: expect.stringContaining('share one level') as string,
    });
    expect(b.light()?.target).toBe(150);
    b.engine.dispose();
  });

  it('lists one driver for tape B straight after a change to C5', async () => {
    const b = await bench();
    await b.drive(setTapeB(b.engine, 'C5'));
    expect(b.engine.snapshot().devices.map((d) => d.address)).toEqual([0, 1]);
    b.engine.dispose();
  });
});

describe('scenes on tape B in 5C', () => {
  it('writes a look as five levels and recalls it by the group in one frame', async () => {
    const b = await bench();
    const look = {
      id: 'l1',
      name: 'Rose',
      arc: 120,
      colour: { kind: 'rgbwaf', channels: [254, 0, 0, 254, 0, 0] },
      fade: { kind: 'standard', value: 0 },
    } as const;
    const w = await b.drive(b.engine.sceneWrite(1, 4, look as never, 'ui'));
    expect(w).toEqual({ ok: true });
    expect(b.sim.unitsOf('B').map((u) => u.gear.snapshot().scenes[4])).toEqual([120, 0, 0, 120, 0]);
    expect(b.device()?.scenes?.[4]).toBe(120);
    const sent = await b.frames(() =>
      b.drive(b.engine.sceneRecall({ kind: 'short', n: 1 }, 4, undefined, 'ui')),
    );
    expect(sent).toEqual(['9F 14']);
    expect(b.levels()).toEqual([120, 0, 0, 120, 0]);
    await b.drive(b.engine.sceneRemove(1, 4, 'ui'));
    expect(b.device()?.scenes?.[4]).toBe(255);
    b.engine.dispose();
  });

  it('stores the present light from the console, or the same colour at a level', async () => {
    const b = await bench();
    await b.ask({ kind: 'apply', address: 1, arc: 150, channels: [254, 0, 0, 254, 0, 0] });
    await b.say('scene 1 store 2');
    await b.say('scene 1 store 3 100');
    const stored = (k: number) => b.sim.unitsOf('B').map((u) => u.gear.snapshot().scenes[k]);
    expect(stored(2)).toEqual([150, 0, 0, 150, 0]);
    expect(stored(3)).toEqual([100, 0, 0, 100, 0]);
    b.engine.dispose();
  });
});

describe('changing tape B’s light type on the simulator', () => {
  it('goes to 5C and back, with the other tape untouched', async () => {
    const b = await bench({});
    await b.ask({ kind: 'apply', address: 0, arc: 100 });
    expect(await b.drive(setTapeB(b.engine, '5C'))).toEqual({ ok: true });
    await b.settle();
    expect(b.device()?.outputs).toHaveLength(5);
    expect(b.sim.unit('A')?.gear.finalLevel()).toBe(100);
    await b.ask({ kind: 'apply', address: 1, arc: 100, mirek: 400 });
    expect(b.levels()).toEqual([0, 0, 0, 100, 0]);
    expect(await b.drive(setTapeB(b.engine, 'C5'))).toEqual({ ok: true });
    await b.settle();
    expect(b.device()?.outputs).toBeUndefined();
    expect(b.engine.snapshot().devices.map((d) => d.address)).toEqual([0, 1]);
    b.engine.dispose();
  });

  it('refuses 5C while another driver is at 2 to 5, and names it', async () => {
    const b = await bench({ extras: [{ address: 3, lightType: 'C2' }] });
    const r = await b.drive(setTapeB(b.engine, '5C'));
    expect(r).toMatchObject({ ok: false, reason: expect.stringContaining('A3') as string });
    expect(b.engine.snapshot().tapeB.type).toBe('C5');
    b.engine.dispose();
  });

  it('takes a new output order, and refuses an extra in its way', async () => {
    const b = await bench();
    const order = ['CW', 'WW', 'B', 'G', 'R'] as const;
    expect(await b.drive(setTapeB(b.engine, '5C', order))).toEqual({ ok: true });
    await b.settle();
    await b.ask({ kind: 'apply', address: 1, arc: 100, mirek: 400 });
    expect(b.levels()).toEqual([0, 100, 0, 0, 0]);
    const r = await b.drive(b.engine.setExtras([{ address: 5, lightType: 'C2' }], 'ui'));
    expect(r).toMatchObject({ ok: false, reason: expect.stringContaining('A5') as string });
    expect(await b.drive(setTapeB(b.engine, '5C', order))).toEqual({
      ok: false,
      reason: 'Nothing to change.',
    });
    expect((await b.engine.setTapeB('C5', order, 'script')).ok).toBe(false);
    b.engine.dispose();
  });

  it('will not commission while tape B is in 5C', async () => {
    const b = await bench();
    const r = await b.drive(b.engine.commission('ui', 'commission'));
    expect(r).toMatchObject({ ok: false, reason: expect.stringContaining('5C') as string });
    b.engine.dispose();
  });
});

describe('one design in both light types', () => {
  const effect = (e: (typeof EFFECTS)[number]): RunDef => ({
    kind: 'effect',
    effect: {
      name: e.id,
      type: e.id,
      params: Object.fromEntries(e.params.map((p) => [p.key, p.default])),
      targets: e.id === 'two-tone' ? [0, 1] : [1],
    },
  });

  it.each(['C5', '5C'] as const)('runs all ten effects in %s', async (tapeB) => {
    const b = await bench({ tapeB });
    expect(EFFECTS).toHaveLength(10);
    for (const e of EFFECTS) {
      await b.ask({ kind: 'apply', address: 1, arc: 150, channels: [200, 60, 20, 255, 255, 255] });
      if (e.id === 'tc-drift' || e.id === 'warm-shift' || e.id === 'two-tone')
        for (const address of [0, 1]) await b.ask({ kind: 'apply', address, arc: 150, mirek: 300 });
      // A sunrise starts from dark.
      if (e.id === 'sunrise') await b.ask({ kind: 'apply', address: 1, arc: 0 });
      const def = effect(e);
      expect(await b.drive(b.engine.planCheck(def, 'ui')), e.id).toMatchObject({ ok: true });
      expect(await b.drive(b.engine.runDesign(def, 'ui')), e.id).toEqual({ ok: true });
      await b.clock.advance(20_000);
      const s = b.engine.snapshot();
      if (s.run !== undefined) b.engine.stopRun();
      await b.settle();
      expect(b.engine.snapshot().lastRun?.outcome, e.id).not.toBe('refused');
    }
    b.engine.dispose();
  });

  it('plays a sequence with a mixed look in both, as near as C5 can', async () => {
    const seq: RunDef = {
      kind: 'sequence',
      sequence: {
        name: 'Rose',
        steps: [
          {
            target: { kind: 'short', n: 1 },
            arc: 150,
            colour: { kind: 'rgbwaf', channels: [254, 0, 0, 127, 0, 0] },
            durationMs: 1000,
          },
          {
            target: { kind: 'broadcast' },
            arc: 120,
            colour: { kind: 'tc', mirek: 400 },
            durationMs: 1000,
          },
        ],
      },
    };
    const five = await bench({ tapeB: '5C' });
    const one = await bench({ tapeB: 'C5' });
    for (const b of [five, one]) {
      expect(await b.drive(b.engine.runDesign(seq, 'ui'))).toEqual({ ok: true });
      await b.clock.advance(900);
      if (b === five) expect(b.levels()[0]).toBe(150);
      else expect(b.sim.unit('B')?.gear.colourAt(b.clock.now() + 5000).active).toBe('rgbwaf');
      await b.settle();
      await b.clock.advance(1500);
      expect(b.engine.snapshot().lastRun?.outcome).toBe('finished');
      expect(b.light()).toMatchObject({ level: 120, mirek: 400 });
    }
    expect(five.levels()).toEqual([0, 0, 0, 120, 0]);
    five.engine.dispose();
    one.engine.dispose();
  });

  it('goes by way of the colour half way in a long fade between colours', async () => {
    const b = await bench();
    await b.ask({ kind: 'apply', address: 1, arc: 150, channels: [254, 0, 0, 0, 0, 0] });
    const def: RunDef = {
      kind: 'sequence',
      sequence: {
        name: 'Red to blue',
        steps: [
          {
            target: { kind: 'short', n: 1 },
            arc: 150,
            colour: { kind: 'rgbwaf', channels: [0, 0, 254, 0, 0, 0] },
            durationMs: 8000,
          },
        ],
      },
    };
    expect(await b.drive(b.engine.runDesign(def, 'ui'))).toEqual({ ok: true });
    const sum = () =>
      b.sim.unitsOf('B').reduce((s, u) => s + arcToFraction(u.gear.levelAt(b.clock.now())), 0);
    let least = Infinity;
    for (let i = 0; i < 80; i++) {
      await b.clock.advance(100);
      least = Math.min(least, sum());
    }
    // One fade straight across dips to under a tenth of the light. By way of the middle it holds more.
    expect(least).toBeGreaterThan(arcToFraction(150) * 0.35);
    await b.settle();
    expect(b.levels()).toEqual([0, 0, 150, 0, 0]);
    b.engine.dispose();
  });
});
