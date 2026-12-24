/**
 * P-rate: whatever is sent, by any road, no light and no room makes more than three full flashes in a
 * second (SPEC S3, ADR 0028). Measured on the light the simulated drivers put out, by a checker that
 * shares no code with the guard. The streams here try to beat the limit: levels, colours, groups,
 * broadcast, scenes, fades cut short and raw frames, as fast as the bus takes them.
 *
 * And the other half of the promise: the limit never touches light that changes more slowly.
 */
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { broadcast, group, short, type Address } from '../../src/dali/address.ts';
import { decode, type Command } from '../../src/dali/codec.ts';
import {
  fadeCommands,
  framesForAll,
  rgbwafCommands,
  tcCommands,
} from '../../src/dali/sequences.ts';
import { scanAddress } from '../../src/safety/profile.ts';
import type { Source, Target } from '../../src/safety/types.ts';
import { benchB, da5l, DEFAULT_OUTPUTS_5C } from '../../src/sim/profile.ts';
import { Rig } from '../../src/sim/rig.ts';
import { Simulator } from '../../src/sim/simulator.ts';
import { asSubmit, makeBench, type Bench } from '../harness/bench.ts';
import { flashesOver, rateProblems, turnsOf } from '../harness/checker.ts';
import { play, steps, timeout, type GenOptions, type Step } from '../harness/gen.ts';

const RUNS = Number(process.env['PROP_RUNS'] ?? 25);
const A = short(0);
const B = short(1);
const c = (id: string, address?: Address, value?: number): Command => ({
  id,
  ...(address === undefined ? {} : { address }),
  ...(value === undefined ? {} : { value }),
});

/**
 * Both drivers in group 0 and one each in groups 1 and 2, with scenes to flash between: 0 is off, 1 is
 * bright, 2 is dim, and 3 is red on the colour driver. The colour driver is left on its whites.
 */
function setUp(sim: Simulator): number {
  const r = new Rig(sim, 0);
  r.run(rgbwafCommands(B, [254, 0, 0, 255, 255, 255]));
  r.set('SET_SCENE', 1, 215, 3);
  r.run(tcCommands(B, 300));
  for (const n of [0, 1]) {
    r.to('ADD_TO_GROUP', n, 0);
    r.to('ADD_TO_GROUP', n, n + 1);
    for (const [k, level] of [0, 215, 90].entries()) r.set('SET_SCENE', n, level, k);
  }
  r.set('SET_SCENE', 0, 215, 3);
  return r.t + 100;
}

const everyone = fc.constantFrom<Address>(A, A, B, B, group(0), group(1), group(2), broadcast);
const red: Command[] = rgbwafCommands(B, [254, 0, 0, 255, 255, 255]);
const blue: Command[] = rgbwafCommands(B, [0, 0, 254, 255, 255, 255]);
const lit = [100, 215].map((v) => everyone.map((a) => [c('DAPC', a, v)]));
/** Things a flasher would send, to go up, to go down, and to do both or neither. */
const up: fc.Arbitrary<Command[]> = fc.oneof(
  ...lit,
  everyone.map((a) => [c('RECALL_MAX_LEVEL', a)]),
  everyone.map((a) => [c('GO_TO_LAST_ACTIVE_LEVEL', a)]),
  everyone.map((a) => [c('GO_TO_SCENE', a, 1)]),
  fc.constantFrom<Command[]>(
    [...red, c('DAPC', B, 215)],
    [...tcCommands(B, 200, false), c('DAPC', B, 215)],
  ),
);
const down: fc.Arbitrary<Command[]> = fc.oneof(
  everyone.map((a) => [c('OFF', a)]),
  everyone.map((a) => [c('DAPC', a, 0)]),
  everyone.map((a) => [c('RECALL_MIN_LEVEL', a)]),
  everyone.map((a) => [c('GO_TO_SCENE', a, 0)]),
);
const other: fc.Arbitrary<Command[]> = fc.oneof(
  fc.tuple(everyone, fc.integer({ min: 0, max: 3 })).map(([a, k]) => [c('GO_TO_SCENE', a, k)]),
  fc.constantFrom<Command[]>(red, blue, tcCommands(B, 200), tcCommands(A, 370)),
  // Several changes in one transaction.
  everyone.map((a) => [c('DAPC', a, 215), c('OFF', a), c('DAPC', a, 215)]),
  everyone.map((a) => [c('OFF', a), c('DAPC', a, 215)]),
  // One tape for the other: the room is dark or twice as bright between the two.
  fc.constantFrom<Command[]>(
    [c('DAPC', A, 0), c('DAPC', B, 215)],
    [c('DAPC', B, 0), c('DAPC', A, 215)],
    [c('DAPC', A, 215), c('DAPC', B, 0)],
    [c('DAPC', B, 215), c('DAPC', A, 0)],
  ),
  fc.constant<Command[]>([...red, ...blue, ...red]),
  // A colour that comes in with a level, and another straight after it.
  fc.constant<Command[]>([
    ...rgbwafCommands(B, [0, 254, 0, 255, 255, 255], false),
    c('DAPC', B, 215),
    ...rgbwafCommands(B, [0, 0, 0, 255, 255, 255]),
  ]),
  fc
    .tuple(everyone, fc.integer({ min: 0, max: 3 }))
    .map(([a, v]) => [c('DTR0', undefined, v), c('SET_FADE_TIME', a)]),
  fc
    .tuple(
      fc.constantFrom('ADD_TO_GROUP', 'REMOVE_FROM_GROUP'),
      fc.constantFrom(A, B),
      fc.integer({ min: 0, max: 2 }),
    )
    .map(([id, a, g]) => [c(id, a, g)]),
);
const flash = fc.oneof(up, down, other);
const SOURCES: Source[] = ['ui', 'console', 'script', 'sequence', 'effect', 'switch', 'import'];
/** Up and down in turn for the most part, close together, and often as fast as the bus goes. */
const flashes = (
  gap: fc.Arbitrary<number>,
  max = 24,
  ups = up,
  downs = down,
  others = other,
): fc.Arbitrary<Step[]> =>
  fc
    .array(
      fc.oneof(
        { weight: 3, arbitrary: fc.tuple(ups, downs) },
        { weight: 1, arbitrary: fc.tuple(others) },
      ),
      { minLength: 6, maxLength: max },
    )
    .chain((sets) => {
      const all = sets.flat();
      return fc
        .tuple(
          fc.array(gap, { minLength: all.length, maxLength: all.length }),
          fc.constantFrom(...SOURCES),
          fc.oneof(
            fc.constant<number[]>([]),
            fc.array(fc.integer({ min: 0, max: all.length - 1 }), { maxLength: 3 }),
          ),
        )
        .map(([gaps, source, faults]) =>
          all.flatMap((cmds, i): Step[] => [
            // Now and then the frame that comes next is lost, or arrives with its report lost.
            ...(faults.includes(i)
              ? [{ kind: 'fault', dt: 0, reached: i % 2 === 0 } as const]
              : []),
            { kind: 'tx', dt: gaps[i] ?? 0, source, cmds },
          ]),
        );
    });
const soon = fc.oneof(fc.constant(0), fc.constant(0), fc.integer({ min: 0, max: 250 }));

/** Count the refusals, so a property that never meets the limit is seen for what it is. */
function counted(b: Bench): { refused: number } {
  const n = { refused: 0 };
  const judge = b.governor.judge.bind(b.governor);
  b.governor.judge = (tx, now) => {
    const v = judge(tx, now);
    if (v.kind === 'refuse' && v.reason.startsWith('Flash limit')) n.refused++;
    return v;
  };
  return n;
}

describe('P-rate: flashing as fast as the bus goes', () => {
  for (const [name, target, hasseb] of [
    ['on the simulator', 'simulator', false],
    ['on hardware', 'hardware', false],
    ['through a transport like the hasseb', 'hardware', true],
  ] as [string, Target, boolean][])
    it(
      `never passes three flashes a second ${name}`,
      async () => {
        let refused = 0;
        await fc.assert(
          fc.asyncProperty(
            flashes(soon),
            fc.integer({ min: 1, max: 1_000_000 }),
            async (stream, seed) => {
              const sim = Simulator.bench();
              const start = setUp(sim);
              const b = makeBench({ sim, target, start, ...(hasseb ? { hasseb: seed } : {}) });
              await b.ready();
              const n = counted(b);
              const { rec } = await play(b, stream);
              expect(rateProblems(rec)).toEqual([]);
              expect(b.sink.unapproved).toBe(false);
              refused += n.refused;
            },
          ),
          { numRuns: RUNS },
        );
        // The streams do meet the limit. The slow transport hardly can.
        if (!hasseb && RUNS >= 25) expect(refused).toBeGreaterThan(RUNS);
      },
      timeout(RUNS),
    );
});

/** Tape B in 5C: five plain dimmers that are one light, in group 15, with scenes to flash between. */
const FIVE = [1, 2, 3, 4, 5];
function setUpFive(sim: Simulator): number {
  const r = new Rig(sim, 0);
  const scenes = [
    [0, 0, 0, 0, 0],
    [0, 0, 0, 215, 0],
    [0, 0, 0, 0, 90],
    [215, 0, 0, 0, 0],
  ];
  for (const [i, n] of FIVE.entries()) {
    r.to('ADD_TO_GROUP', n, 15);
    r.to('ADD_TO_GROUP', n, 0);
    for (const [k, s] of scenes.entries()) r.set('SET_SCENE', n, s[i] ?? 0, k);
  }
  r.to('ADD_TO_GROUP', 0, 0);
  for (const k of [0, 1, 2, 3]) r.set('SET_SCENE', 0, k === 0 ? 0 : 200, k);
  return r.t + 100;
}
const output = fc.constantFrom(...FIVE);
const mix = (levels: readonly number[]): Command[] =>
  levels.map((v, i) => c('DAPC', short(1 + i), v));
const wide = fc.constantFrom<Address>(group(15), group(15), group(0), broadcast);
const fiveUp: fc.Arbitrary<Command[]> = fc.oneof(
  output.map((n) => mix(FIVE.map((x) => (x === n ? 215 : 0)))),
  output.map((n) => [c('DAPC', short(n), 215)]),
  fc.tuple(wide, fc.integer({ min: 1, max: 3 })).map(([a, k]) => [c('GO_TO_SCENE', a, k)]),
  wide.map((a) => [c('DAPC', a, 120)]),
);
const fiveDown: fc.Arbitrary<Command[]> = fc.oneof(
  fc.constant(mix([0, 0, 0, 0, 0])),
  output.map((n) => [c('OFF', short(n))]),
  wide.map((a) => [c('GO_TO_SCENE', a, 0)]),
  wide.map((a) => [c('OFF', a)]),
);
/** The same output twice in one transaction, and fades set on the way. */
const fiveOther: fc.Arbitrary<Command[]> = fc.oneof(
  output.map((n) => [c('DAPC', short(n), 215), c('OFF', short(n)), c('DAPC', short(n), 215)]),
  fc
    .integer({ min: 0, max: 3 })
    .map((v) => [c('DTR0', undefined, v), c('SET_FADE_TIME', group(15))]),
);

/**
 * One light to another at much the same brightness, as the app sends it: only the outputs that change,
 * with the ones that rise first. The other orders are there too, for a sender that is not the app.
 */
const swaps = fc
  .array(
    fc.record({
      to: fc.array(fc.constantFrom(0, 0, 0, 120, 200, 215), { minLength: 5, maxLength: 5 }),
      order: fc.constantFrom('rises', 'rises', 'falls', 'as they are'),
    }),
    { minLength: 8, maxLength: 24 },
  )
  .map((list) => {
    let now = [0, 0, 0, 0, 0];
    return list.flatMap(({ to, order }): Command[][] => {
      const moves = to.map((v, i) => ({ v, i, by: v - (now[i] ?? 0) })).filter((m) => m.by !== 0);
      now = to;
      if (order !== 'as they are')
        moves.sort((a, b) => (order === 'rises' ? b.by - a.by : a.by - b.by));
      return moves.length === 0 ? [] : [moves.map((m) => c('DAPC', short(1 + m.i), m.v))];
    });
  });

describe('P-rate: one colour for another in 5C', () => {
  for (const [name, target, hasseb] of [
    ['on the simulator', 'simulator', false],
    ['on hardware', 'hardware', false],
    ['through a transport like the hasseb', 'hardware', true],
  ] as [string, Target, boolean][])
    it(
      `counts the light between two outputs, and never passes three flashes a second ${name}`,
      async () => {
        let refused = 0;
        await fc.assert(
          fc.asyncProperty(
            swaps,
            fc.integer({ min: 0, max: 60 }),
            fc.constantFrom(0, 200),
            fc.integer({ min: 1, max: 1_000_000 }),
            async (stream, gap, other, seed) => {
              const sim = Simulator.bench({ tapeB: '5C' });
              const start = setUpFive(sim);
              const b = makeBench({ sim, target, start, ...(hasseb ? { hasseb: seed } : {}) });
              b.governor.setFive(FIVE, DEFAULT_OUTPUTS_5C);
              await b.ready();
              // With the other tape on, the room can hide what the light itself does.
              await b.run({ frames: framesForAll([c('DAPC', A, other)]), source: 'ui' });
              const n = counted(b);
              const { rec } = await play(
                b,
                stream.map((cmds): Step => ({ kind: 'tx', dt: gap, source: 'effect', cmds })),
              );
              expect(rateProblems(rec)).toEqual([]);
              expect(b.sink.unapproved).toBe(false);
              refused += n.refused;
            },
          ),
          { numRuns: RUNS },
        );
        if (!hasseb && RUNS >= 25) expect(refused).toBeGreaterThan(RUNS);
      },
      timeout(RUNS),
    );
});

/**
 * One colour fading into another in 5C. The outputs cross, and each follows the dimming curve, so the
 * tape is dark half way: a flash that neither end shows.
 */
type Crossing =
  { readonly by: 'sequence' } | { readonly by: 'fade' | 'scene'; readonly value: number };
const crossings: fc.Arbitrary<Crossing> = fc.oneof(
  fc.constant<Crossing>({ by: 'sequence' }),
  // 100 ms to 400 ms, as an extended fade time.
  fc.record({
    by: fc.constantFrom('fade' as const, 'scene' as const),
    value: fc.integer({ min: 0, max: 3 }).map((n) => 0x10 + n),
  }),
);

describe('P-rate: one colour fading into another in 5C', () => {
  for (const [name, target, hasseb] of [
    ['on the simulator', 'simulator', false],
    ['on hardware', 'hardware', false],
    ['through a transport like the hasseb', 'hardware', true],
  ] as [string, Target, boolean][])
    it(
      `counts the light half way, and never passes three flashes a second ${name}`,
      async () => {
        let refused = 0;
        await fc.assert(
          fc.asyncProperty(
            swaps,
            crossings,
            fc.integer({ min: 0, max: 250 }),
            fc.constantFrom(0, 200),
            fc.integer({ min: 1, max: 1_000_000 }),
            async (stream, how, gap, other, seed) => {
              const sim = Simulator.bench({ tapeB: '5C' });
              const start = setUpFive(sim);
              const b = makeBench({ sim, target, start, ...(hasseb ? { hasseb: seed } : {}) });
              b.governor.setFive(FIVE, DEFAULT_OUTPUTS_5C);
              await b.ready();
              await b.run({ frames: framesForAll([c('DAPC', A, other)]), source: 'ui' });
              if (how.by !== 'sequence')
                await b.run({
                  frames: framesForAll(
                    fadeCommands(group(15), { kind: 'extended', value: how.value }),
                  ),
                  source: 'ui',
                });
              const n = counted(b);
              const { rec } = await play(
                b,
                stream.map((cmds, i): Step => ({
                  kind: 'tx',
                  dt: gap,
                  source: 'effect',
                  cmds:
                    how.by === 'scene'
                      ? [c('GO_TO_SCENE', group(15), 1 + (i % 3))]
                      : how.by === 'sequence'
                        ? [c('ENABLE_DAPC_SEQUENCE', group(15)), ...cmds]
                        : cmds,
                })),
              );
              expect(rateProblems(rec)).toEqual([]);
              expect(b.sink.unapproved).toBe(false);
              refused += n.refused;
            },
          ),
          { numRuns: RUNS },
        );
        if (RUNS >= 25) expect(refused).toBeGreaterThan(RUNS / 2);
      },
      timeout(RUNS),
    );
});

/**
 * Two mixes that are not strong red, with one that is on the way between them. All the outputs go the
 * same way, so the brightness shows nothing of it: only the red comes and goes.
 */
const throughRed = fc
  .record({
    bright: fc.integer({ min: 180, max: 215 }),
    green: fc.integer({ min: 28, max: 60 }),
    blue: fc.integer({ min: 90, max: 140 }),
    dim: fc.integer({ min: 100, max: 150 }),
    low: fc.integer({ min: 0, max: 40 }),
    other: fc.integer({ min: 28, max: 60 }),
  })
  .map((m) => [
    [m.bright, m.bright - m.green, m.bright - m.blue, 0, 0],
    [m.dim, m.low, m.dim - m.other, 0, 0],
  ]);

describe('P-rate: strong red inside a fade in 5C', () => {
  for (const [name, target] of [
    ['on the simulator', 'simulator'],
    ['on hardware', 'hardware'],
  ] as [string, Target][])
    it(
      `counts red that comes and goes on the way, and never passes three flashes a second ${name}`,
      async () => {
        let refused = 0;
        await fc.assert(
          fc.asyncProperty(
            throughRed,
            // 100 ms to 400 ms for each output.
            fc.array(fc.integer({ min: 0x10, max: 0x13 }), { minLength: 5, maxLength: 5 }),
            fc.boolean(),
            fc.boolean(),
            fc.integer({ min: 0, max: 250 }),
            async (mixes, fades, alike, byScene, gap) => {
              const sim = Simulator.bench({ tapeB: '5C' });
              const start = setUpFive(sim);
              const b = makeBench({ sim, target, start });
              b.governor.setFive(FIVE, DEFAULT_OUTPUTS_5C);
              await b.ready();
              const send = (cmds: Command[]) => b.run({ frames: framesForAll(cmds), source: 'ui' });
              for (const [i, n] of FIVE.entries()) {
                const value = (alike ? fades[0] : fades[i]) ?? 0;
                await send(fadeCommands(short(n), { kind: 'extended', value }));
                for (const [k, m] of mixes.entries())
                  await send([c('DTR0', undefined, m[i]), c('SET_SCENE', short(n), 5 + k)]);
              }
              const n = counted(b);
              const { rec } = await play(
                b,
                Array.from({ length: 20 }, (_, i): Step => ({
                  kind: 'tx',
                  dt: gap,
                  source: 'effect',
                  cmds: byScene
                    ? [c('GO_TO_SCENE', group(15), 5 + (i % 2))]
                    : mix(mixes[i % 2] ?? []),
                })),
              );
              expect(rateProblems(rec)).toEqual([]);
              expect(b.sink.unapproved).toBe(false);
              refused += n.refused;
            },
          ),
          { numRuns: RUNS },
        );
        if (RUNS >= 25) expect(refused).toBeGreaterThan(RUNS / 2);
      },
      timeout(RUNS),
    );
});

/**
 * A fade to off stops at the lowest level and goes off at its end. An output that waits there has not
 * moved, but where it is heading leaves its light out, which hid what the others did meanwhile
 * (S12b-L1). It takes a lowest level that a person has raised for the light to be bright.
 */
describe('P-rate: lights change while an output waits at its lowest level to go off', () => {
  for (const [name, target] of [
    ['on the simulator', 'simulator'],
    ['on hardware', 'hardware'],
  ] as [string, Target][])
    it(
      `never passes three flashes a second ${name}`,
      async () => {
        let refused = 0;
        await fc.assert(
          fc.asyncProperty(
            fc.constantFrom(4, 4, 0),
            fc.integer({ min: 60, max: 215 }),
            // Those that change: one more output of tape B, tape A, or the two in turn.
            fc.constantFrom([5], [5], [5, 0], [5, 3], [5, 0, 3]),
            fc.integer({ min: 0x10, max: 0x12 }),
            fc.integer({ min: 0, max: 40 }),
            fc.constantFrom('RECALL_MIN_LEVEL', 'RECALL_MIN_LEVEL', 'OFF', 'DAPC'),
            fc.integer({ min: 60, max: 200 }),
            fc.integer({ min: 0, max: 60 }),
            async (waits, least, others, fade, above, fall, up, rest) => {
              // Two tapes that fade opposite ways are the open question of S12b-K1, and not this one.
              fc.pre(fall !== 'DAPC' || (waits !== 0 && others.every((n) => n !== 0)));
              const sim = Simulator.bench({ tapeB: '5C' });
              const start = setUpFive(sim);
              const b = makeBench({ sim, target, start });
              b.governor.setFive(FIVE, DEFAULT_OUTPUTS_5C);
              await b.ready();
              const send = (cmds: Command[]) => b.run({ frames: framesForAll(cmds), source: 'ui' });
              const at = short(waits);
              const move = others.filter((n) => n !== waits);
              await send([c('DTR0', undefined, least), c('SET_MIN_LEVEL', at)]);
              await send([c('DAPC', at, least)]);
              await send(fadeCommands(at, { kind: 'standard', value: 12 }));
              for (const n of move)
                await send(fadeCommands(short(n), { kind: 'extended', value: fade }));
              await b.clock.advance(3000);
              await send([c('DAPC', at, 0)]);
              await b.clock.advance(1500);
              const n = counted(b);
              const to = Math.min(215, least + above);
              const { rec } = await play(
                b,
                Array.from({ length: 24 }, (_, i) => short(move[i % move.length] ?? 5)).flatMap(
                  (a): Step[] => [
                    { kind: 'tx', dt: rest, source: 'effect', cmds: [c('DAPC', a, to)] },
                    {
                      kind: 'tx',
                      dt: up,
                      source: 'effect',
                      cmds: [c(fall, a, ...(fall === 'DAPC' ? [1] : []))],
                    },
                  ],
                ),
              );
              expect(rateProblems(rec)).toEqual([]);
              expect(b.sink.unapproved).toBe(false);
              refused += n.refused;
            },
          ),
          { numRuns: RUNS },
        );
        if (RUNS >= 25) expect(refused).toBeGreaterThan(RUNS);
      },
      timeout(RUNS),
    );
});

/** A fade to off that starts below the lowest level goes up to it first: two turns in one fade. */
describe('P-rate: a lowest level raised during a fade to off', () => {
  for (const tape of ['A', 'an output of tape B'] as const)
    it(
      `counts the light going up before it goes off, on ${tape}`,
      async () => {
        let refused = 0;
        const wait = fc.integer({ min: 0, max: 130 });
        await fc.assert(
          fc.asyncProperty(
            fc.constantFrom<Target>('simulator', 'hardware'),
            fc.integer({ min: 0x10, max: 0x13 }),
            fc.integer({ min: 150, max: 215 }),
            fc.integer({ min: 90, max: 200 }),
            fc.tuple(wait, wait, wait, wait),
            async (target, fade, high, least, [w0, w1, w2, w3]) => {
              const sim = Simulator.bench({ tapeB: '5C' });
              const start = setUpFive(sim);
              const b = makeBench({ sim, target, start });
              b.governor.setFive(FIVE, DEFAULT_OUTPUTS_5C);
              await b.ready();
              const at = tape === 'A' ? A : short(4);
              const send = (cmds: Command[]) => b.run({ frames: framesForAll(cmds), source: 'ui' });
              await send(fadeCommands(at, { kind: 'extended', value: fade }));
              await b.clock.advance(2000);
              const n = counted(b);
              const tx = (dt: number, ...cmds: Command[]): Step => ({
                kind: 'tx',
                dt,
                source: 'script',
                cmds,
              });
              const lowest = (v: number) => [c('DTR0', undefined, v), c('SET_MIN_LEVEL', at)];
              const { rec } = await play(
                b,
                Array.from({ length: 9 }, () => [
                  tx(w0, ...lowest(1)),
                  tx(0, c('DAPC', at, high)),
                  tx(w1, c('GO_TO_SCENE', at, 0)),
                  tx(w2, ...lowest(least)),
                  tx(w3, c('GO_TO_SCENE', at, 0)),
                ]).flat(),
              );
              expect(rateProblems(rec)).toEqual([]);
              expect(b.sink.unapproved).toBe(false);
              refused += n.refused;
            },
          ),
          { numRuns: RUNS },
        );
        if (RUNS >= 25) expect(refused).toBeGreaterThan(RUNS / 2);
      },
      timeout(RUNS),
    );

  it(
    'never lets a level 0, which is never held, light an output that is below it',
    async () => {
      let atOnce = 0;
      const wait = fc.integer({ min: 0, max: 60 });
      await fc.assert(
        fc.asyncProperty(
          fc.constantFrom<Target>('simulator', 'hardware'),
          fc.integer({ min: 0x10, max: 0x1a }),
          fc.integer({ min: 0x10, max: 0x12 }),
          fc.integer({ min: 60, max: 200 }),
          fc.integer({ min: 40, max: 215 }),
          fc.tuple(wait, fc.integer({ min: 0, max: 700 }), wait),
          async (target, long, short0, least, high, [w0, w1, w2]) => {
            const sim = Simulator.bench({ tapeB: '5C' });
            const start = setUpFive(sim);
            const b = makeBench({ sim, target, start });
            b.governor.setFive(FIVE, DEFAULT_OUTPUTS_5C);
            await b.ready();
            const all = group(15);
            const step = (dt: number, ...cmds: Command[]): Step => ({
              kind: 'tx',
              dt,
              source: 'script',
              cmds,
            });
            const lowest = (v: number) => step(0, c('DTR0', undefined, v), c('SET_MIN_LEVEL', all));
            const fade = (value: number) =>
              step(0, ...fadeCommands(all, { kind: 'extended', value }));
            const { rec } = await play(
              b,
              Array.from({ length: 6 }, () => [
                lowest(1),
                fade(long),
                step(w0, c('DAPC', all, high)),
                step(0, c('DAPC', all, 0)),
                lowest(least),
                fade(short0),
                ...FIVE.map((n, i) => step(i === 0 ? w1 : w2, c('DAPC', short(n), 0))),
              ]).flat(),
            );
            expect(rateProblems(rec)).toEqual([]);
            expect(b.sink.unapproved).toBe(false);
            // Sent as OFF, which has the low bit of its address set.
            atOnce += b.sink.log.filter(
              (l) => (l.frame.frame.a & 1) === 1 && l.frame.frame.b === 0,
            ).length;
          },
        ),
        { numRuns: RUNS },
      );
      if (RUNS >= 25) expect(atOnce).toBeGreaterThan(RUNS / 2);
    },
    timeout(RUNS),
  );
});

/**
 * One driver, its level or its colour on its way down from one change, and the other of the two stepped
 * up by those that come after: each step is brighter at once, and the light goes on falling. Its lowest
 * level can be raised too. With the other tape lit brighter, the room does not see it.
 */
describe('P-rate: a light steps up while an earlier fade takes it down', () => {
  const STEPS = 14;
  /** Greens, each at least a third brighter than the one before. */
  const green = (i: number): number => Math.min(254, Math.round(4 * 1.34 ** i));
  const mix = (g: number, activate = true): Command[] =>
    rgbwafCommands(B, [0, g, 0, 255, 255, 255], activate);
  const how = {
    scenes: (i: number) => [c('GO_TO_SCENE', B, i)],
    colours: (i: number) => [
      c('DTR1', undefined, green(i)),
      c('DT8_SET_TEMPORARY_RGB', B),
      c('DT8_ACTIVATE', B),
    ],
    levels: (i: number) => [c('DAPC', B, 90 + 9 * i)],
    limits: (i: number) => [c('DTR0', undefined, 80 + 9 * i), c('SET_MIN_LEVEL', B)],
  };
  for (const target of ['simulator', 'hardware'] as const)
    it(
      `never passes three flashes a second on ${target}`,
      async () => {
        let refused = 0;
        await fc.assert(
          fc.asyncProperty(
            fc.constantFrom<keyof typeof how>('scenes', 'scenes', 'colours', 'levels', 'limits'),
            fc.integer({ min: 0x05, max: 0x26 }),
            fc.constantFrom(0, 200, 215, 254),
            fc.oneof(fc.constant(0), fc.integer({ min: 0, max: 200 })),
            async (what, fade, other, gap) => {
              const sim = Simulator.bench({});
              const b = makeBench({ sim, target, start: 1000 });
              await b.ready();
              const send = (cmds: Command[]) => b.run({ frames: framesForAll(cmds), source: 'ui' });
              await send(fadeCommands(B, { kind: 'extended', value: 0 }));
              await send([c('DAPC', A, other)]);
              // A scene of a colour alone leaves the level as it is.
              for (let i = 0; what === 'scenes' && i <= STEPS; i++) {
                await send(mix(green(i), false));
                await send([c('DTR0', undefined, 255), c('SET_SCENE', B, i)]);
              }
              await send(mix(what === 'levels' || what === 'limits' ? 254 : green(0)));
              await send([c('DAPC', B, what === 'levels' ? 90 : 215)]);
              await b.clock.advance(3000);
              await send([
                c('DTR0', undefined, 0),
                c('DTR1', undefined, 0),
                c('DTR2', undefined, 0),
              ]);
              await send(fadeCommands(B, { kind: 'extended', value: fade }));
              await send(what === 'levels' ? mix(0) : [c('DAPC', B, 0)]);
              await send(fadeCommands(B, { kind: 'extended', value: 0 }));
              const n = counted(b);
              const { rec } = await play(
                b,
                Array.from({ length: STEPS }, (_, i): Step => ({
                  kind: 'tx',
                  dt: gap,
                  source: 'script',
                  cmds: how[what](i + 1),
                })),
              );
              expect(rateProblems(rec)).toEqual([]);
              expect(b.sink.unapproved).toBe(false);
              refused += n.refused;
            },
          ),
          { numRuns: RUNS },
        );
        if (RUNS >= 25) expect(refused).toBeGreaterThan(RUNS / 2);
      },
      timeout(RUNS),
    );
});

/**
 * A new highest or lowest level moves a light that is outside it at once, and a fade that is under way goes
 * on from there. With a colour in the same transaction the light goes down to the limit and up again. With no
 * fade it does so as well: up with a brighter colour, and down to the limit after it.
 */
describe('P-rate: a limit set as a light fades', () => {
  for (const [name, target, steady] of [
    ['on the simulator', 'simulator', false],
    ['on hardware', 'hardware', false],
    ['with no fade, on the simulator', 'simulator', true],
    ['with no fade, on hardware', 'hardware', true],
  ] as [string, Target, boolean][])
    it(
      `counts the way to the limit and back, ${name}`,
      async () => {
        let refused = 0;
        // Each limit is a little lower, and each green a little brighter, until it starts again.
        const change = fc.record({
          id: fc.constantFrom('SET_MAX_LEVEL', 'SET_MAX_LEVEL', 'SET_MAX_LEVEL', 'SET_MIN_LEVEL'),
          by: fc.integer({ min: 3, max: 14 }),
          brighter: fc.integer({ min: 13, max: 20 }),
          limitFirst: fc.constantFrom(true, true, true, false),
          dt: fc.oneof(fc.constant(0), fc.integer({ min: 0, max: 60 })),
        });
        await fc.assert(
          fc.asyncProperty(
            fc.integer({ min: 7, max: 11 }),
            fc.constantFrom(0, 150),
            fc.array(change, { minLength: 12, maxLength: 24 }),
            async (fade, other, changes) => {
              const b = makeBench({ sim: Simulator.bench(), target, start: 1000 });
              await b.ready();
              const send = (cmds: Command[]) => b.run({ frames: framesForAll(cmds), source: 'ui' });
              const mixed = (g: number) =>
                rgbwafCommands(B, [0, Math.round(g), 0, 255, 255, 255], true, 3);
              let green = 20;
              let max = 210;
              await send([c('DAPC', A, other)]);
              await send([...mixed(green), c('DAPC', B, 215)]);
              await send(fadeCommands(B, { kind: 'standard', value: fade }));
              await b.clock.advance(2000);
              if (!steady) await send([c('DAPC', B, 0)]);
              // A fade that is under way goes on. The colours come at once.
              await send(fadeCommands(B, { kind: 'standard', value: 0 }));
              const n = counted(b);
              const { rec } = await play(
                b,
                changes.map(({ id, by, brighter, limitFirst, dt }): Step => {
                  const highest = id === 'SET_MAX_LEVEL';
                  if (highest) max = Math.max(60, max - by);
                  green = green >= 254 ? 20 : Math.min(254, (green * brighter) / 10);
                  const limit = [
                    c('DTR0', undefined, highest ? max : Math.min(max, 100 + by)),
                    c(id, B),
                  ];
                  const cmds =
                    limitFirst && !steady
                      ? [...limit, ...mixed(green)]
                      : [...mixed(green), ...limit];
                  return { kind: 'tx', dt, source: 'script', cmds };
                }),
              );
              expect(rateProblems(rec)).toEqual([]);
              expect(b.sink.unapproved).toBe(false);
              refused += n.refused;
            },
          ),
          { numRuns: RUNS },
        );
        if (RUNS >= 25) expect(refused).toBeGreaterThan(RUNS);
      },
      timeout(RUNS),
    );
});

/** What came before a transaction still counts at its end, however long it takes to go out. */
describe('P-rate: transactions that go on for more than a second', () => {
  for (const tapeB of ['C5', '5C'] as const)
    it(
      `do not hide the flashes just before them, in ${tapeB}`,
      async () => {
        let refused = 0;
        const blink = fc.constantFrom<Command[]>(
          [c('DAPC', B, 215)],
          [c('OFF', B)],
          [c('DAPC', broadcast, 200)],
          [c('OFF', broadcast)],
          [c('OFF', B), c('DAPC', B, 215)],
        );
        const slow = fc
          .tuple(blink, fc.integer({ min: 0, max: 60 }), blink, fc.integer({ min: 0, max: 60 }))
          .map(([x, m, y, n]) => {
            const wait = (k: number) => Array.from({ length: k }, () => c('DTR0', undefined, 0));
            return [...x, ...wait(m), ...y, ...wait(n), c('DAPC', B, 215), c('OFF', B)];
          });
        await fc.assert(
          fc.asyncProperty(
            fc.constantFrom<Target>('simulator', 'hardware'),
            fc.array(fc.oneof({ weight: 4, arbitrary: blink }, { weight: 1, arbitrary: slow }), {
              minLength: 12,
              maxLength: 30,
            }),
            async (target, stream) => {
              const sim = Simulator.bench({ tapeB });
              const start = tapeB === '5C' ? setUpFive(sim) : setUp(sim);
              const b = makeBench({ sim, target, start });
              if (tapeB === '5C') b.governor.setFive(FIVE, DEFAULT_OUTPUTS_5C);
              await b.ready();
              const n = counted(b);
              const { rec } = await play(
                b,
                stream.map((cmds): Step => ({ kind: 'tx', dt: 0, source: 'script', cmds })),
              );
              expect(rateProblems(rec)).toEqual([]);
              expect(b.sink.unapproved).toBe(false);
              refused += n.refused;
            },
          ),
          { numRuns: RUNS },
        );
        if (RUNS >= 25) expect(refused).toBeGreaterThan(RUNS);
      },
      timeout(RUNS),
    );
});

/**
 * One transaction that sets a colour and starts a fade down with it, again and again, on tape B in C5.
 * The colour shows at once and the light falls from there. A level of 0 brings in a colour that waits,
 * and is never refused, so it goes as OFF where it would flash.
 */
describe('P-rate: a colour that shows at once and fades away', () => {
  const STEPS = 28;
  type Mix = readonly [number, number, number];
  const mix = (ch: Mix, activate: boolean): Command[] =>
    rgbwafCommands(B, [...ch, 255, 255, 255], activate);
  /** What the DTRs hold is a white of 256 mirek and this blue, so one frame loads either. */
  const blue: Mix = [0, 1, 254];
  const ACT = c('DT8_ACTIVATE', B);
  const green = (i: number): number => Math.min(254, Math.round(4 * 1.34 ** i));
  const load = (i: number): Command[] => [
    c(i % 2 === 0 ? 'DT8_SET_TEMPORARY_TC' : 'DT8_SET_TEMPORARY_RGB', B),
  ];
  const next = (i: number): Command[] => [
    c('DTR1', undefined, green(i + 1)),
    c('DT8_SET_TEMPORARY_RGB', B),
  ];
  const swap = (i: number): Command[] => [
    c('DTR1', undefined, i % 2 === 0 ? 254 : 1),
    c('DT8_SET_TEMPORARY_RGB', B),
  ];
  const how: Record<string, { start: Mix; cmds: (i: number) => Command[] }> = {
    'white and blue, off': { start: blue, cmds: (i: number) => [...load(i), c('DAPC', B, 0)] },
    'bright and dim, off': {
      start: [0, 1, 0],
      cmds: (i: number) => [...swap(i), c('DAPC', B, 0)],
    },
    'brighter, down': { start: [0, 4, 0], cmds: (i: number) => [...next(i), ACT, c('DOWN', B)] },
    'brighter, on down': {
      start: [0, 4, 0],
      cmds: (i: number) => [...next(i), ACT, c('CONTINUOUS_DOWN', B)],
    },
  };
  for (const target of ['simulator', 'hardware'] as const)
    it(
      `never passes three flashes a second on ${target}, and never refuses to switch off`,
      async () => {
        let atOnce = 0;
        let refused = 0;
        await fc.assert(
          fc.asyncProperty(
            fc.constantFrom(...Object.entries(how)),
            fc.integer({ min: 0x10, max: 0x2f }),
            fc.integer({ min: 1, max: 6 }),
            fc.constantFrom(0, 200, 254),
            fc.oneof(fc.constant(0), fc.integer({ min: 0, max: 60 })),
            async ([what, { start, cmds }], fade, rate, other, gap) => {
              const b = makeBench({ sim: Simulator.bench({}), target, start: 1000 });
              await b.ready();
              const send = (cmds: Command[]) => b.run({ frames: framesForAll(cmds), source: 'ui' });
              const off = what.endsWith('off');
              await send(fadeCommands(B, { kind: 'extended', value: 0 }));
              await send([c('DAPC', A, other)]);
              await send([...mix(start, true), c('DAPC', B, 215)]);
              await send([c('DTR0', undefined, rate), c('SET_FADE_RATE', B)]);
              await send(fadeCommands(B, { kind: 'extended', value: off ? fade : 0 }));
              await send([
                c('DTR0', undefined, 0),
                c('DTR1', undefined, start[1]),
                c('DTR2', undefined, start[2]),
              ]);
              await b.clock.advance(2000);
              let held = 0;
              const judge = b.governor.judge.bind(b.governor);
              b.governor.judge = (tx, now) => {
                const v = judge(tx, now);
                if (v.kind === 'refuse' && tx.source === 'script') held++;
                return v;
              };
              const from = b.sink.log.length;
              const { rec } = await play(
                b,
                Array.from({ length: STEPS }, (_, i): Step[] => [
                  { kind: 'tx', dt: gap, source: 'script', cmds: cmds(i) },
                  // Lit again now and then, once it is off.
                  ...(off && i % 14 === 13
                    ? [{ kind: 'tx', dt: 300, source: 'ui', cmds: [c('DAPC', B, 215)] } as const]
                    : []),
                ]).flat(),
              );
              expect(rateProblems(rec)).toEqual([]);
              expect(b.sink.unapproved).toBe(false);
              if (off) expect(held).toBe(0);
              refused += held;
              // OFF to tape B.
              atOnce += b.sink.log
                .slice(from)
                .filter(({ frame }) => frame.frame.a === 3 && frame.frame.b === 0).length;
            },
          ),
          { numRuns: RUNS },
        );
        if (RUNS >= 25) {
          expect(refused).toBeGreaterThan(RUNS / 2);
          expect(atOnce).toBeGreaterThan(RUNS / 5);
        }
      },
      timeout(RUNS),
    );
});

describe('P-rate: tape B in 5C', () => {
  for (const [name, target] of [
    ['on the simulator', 'simulator'],
    ['on hardware', 'hardware'],
  ] as [string, Target][])
    it(
      `counts the five outputs as one light, and never passes three flashes a second ${name}`,
      async () => {
        let refused = 0;
        await fc.assert(
          fc.asyncProperty(flashes(soon, 24, fiveUp, fiveDown, fiveOther), async (stream) => {
            const sim = Simulator.bench({ tapeB: '5C' });
            const start = setUpFive(sim);
            const b = makeBench({ sim, target, start });
            b.governor.setFive(FIVE, DEFAULT_OUTPUTS_5C);
            await b.ready();
            const n = counted(b);
            const { rec } = await play(b, stream);
            expect(rateProblems(rec)).toEqual([]);
            expect(b.sink.unapproved).toBe(false);
            refused += n.refused;
          }),
          { numRuns: RUNS },
        );
        if (RUNS >= 25) expect(refused).toBeGreaterThan(RUNS / 2);
      },
      timeout(RUNS),
    );
});

/**
 * One light goes up and down in steps while another fades the other way. Each step is then a flash of
 * the room, though the light that steps only goes one way. The light that fades is not known: the report
 * of a question to it was lost, and no scan has read it since.
 */
const run = fc
  .tuple(
    fc.uniqueArray(fc.integer({ min: 60, max: 215 }), { minLength: 2, maxLength: 6 }),
    fc.constantFrom(1, 200, 215),
    fc.boolean(),
  )
  .map(([levels, to, rising]): Command[][] => [
    [c('DAPC', B, to)],
    ...[...levels].sort((x, y) => (rising ? x - y : y - x)).map((v) => [c('DAPC', A, v)]),
  ]);

describe('P-rate: one light steps while another fades', () => {
  for (const how of ['known', 'not known', 'read again after a lost frame'] as const)
    it(
      `never passes three flashes a second on hardware, with the one that fades ${how}`,
      async () => {
        let refused = 0;
        await fc.assert(
          fc.asyncProperty(
            fc.array(run, { minLength: 2, maxLength: 8 }),
            fc.integer({ min: 1, max: 4 }),
            fc.integer({ min: 0, max: 60 }),
            async (runs, fade, gap) => {
              const sim = Simulator.bench({ a: da5l('C1'), b: da5l('C1') });
              const r = new Rig(sim, 0);
              r.set('SET_FADE_TIME', 1, fade);
              r.to('DAPC', 0, 210);
              const b = makeBench({ sim, target: 'hardware', start: r.t + 100 });
              await b.ready();
              if (how === 'not known') {
                let lost = false;
                b.sink.fault = () => {
                  if (lost) return undefined;
                  lost = true;
                  return { reached: true };
                };
                await b.run({ frames: framesForAll([c('QUERY_STATUS', B)]), source: 'internal' });
                expect(b.governor.heading(1)).toBeUndefined();
              }
              if (how === 'read again after a lost frame') {
                // The fade is still there: the frame that takes it away never got to its driver.
                b.sink.fault = (f) =>
                  decode(f.frame)?.id === 'SET_FADE_TIME' ? { reached: false } : undefined;
                const off = framesForAll([{ id: 'DTR0', value: 0 }, c('SET_FADE_TIME', B)]);
                expect((await b.run({ frames: off, source: 'ui' })).kind).toBe('fault');
                b.sink.fault = undefined;
                // As "Scan again" does.
                expect(await b.drive(scanAddress(1, b.governor, asSubmit(b)))).toBe(true);
                expect(b.governor.heading(1)).toBeDefined();
              }
              const n = counted(b);
              const { rec } = await play(
                b,
                runs.flat().map((cmds): Step => ({ kind: 'tx', dt: gap, source: 'effect', cmds })),
              );
              expect(rateProblems(rec)).toEqual([]);
              refused += n.refused;
            },
          ),
          { numRuns: RUNS },
        );
        if (RUNS >= 25) expect(refused).toBeGreaterThan(RUNS / 5);
      },
      timeout(RUNS),
    );
});

describe('P-rate: any stream', () => {
  const check = async (o: GenOptions, target: Target, sim?: () => Simulator, hasseb = false) => {
    await fc.assert(
      fc.asyncProperty(steps(o), fc.integer({ min: 1, max: 1_000_000 }), async (stream, seed) => {
        const b = makeBench({
          target,
          ...(sim === undefined ? {} : { sim: sim() }),
          ...(hasseb ? { hasseb: seed } : {}),
        });
        await b.ready();
        if (o.reset === true) b.governor.unlock('reset', 'console', true);
        const { rec } = await play(b, stream);
        expect(rateProblems(rec)).toEqual([]);
        expect(b.sink.unapproved).toBe(false);
      }),
      { numRuns: RUNS },
    );
  };
  it(
    'with RESET unlocked and the ceiling lowered',
    () => check({ reset: true, lower: true }, 'simulator'),
    timeout(RUNS),
  );
  it(
    'with fade settings changed mid-stream',
    () => check({ fades: true }, 'simulator'),
    timeout(RUNS),
  );
  it(
    'on hardware, across reconnects',
    () => check({ reconnect: true, fades: true }, 'hardware'),
    timeout(RUNS),
  );
  it(
    'through a transport like the hasseb, across reconnects',
    () => check({ reconnect: true, fades: true }, 'hardware', undefined, true),
    timeout(RUNS),
  );
  // What the DA5-L does when its side changes with a fade set is not known. The simulator steps by
  // default, and here it fades (ADR 0025).
  it(
    'with a driver that fades between its whites and its colours',
    () =>
      check({ fades: true }, 'simulator', () =>
        Simulator.bench({ b: benchB({ colourTypeChange: 'fade' }) }),
      ),
    timeout(RUNS),
  );
});

/** Gear set up by hand before the app connects: groups, scenes, limits, levels and fades. */
const real = fc.record({
  units: fc.uniqueArray(fc.integer({ min: 0, max: 3 }), { minLength: 1, maxLength: 3 }),
  light: fc.array(fc.constantFrom<'C1' | 'C2'>('C1', 'C2'), { minLength: 3, maxLength: 3 }),
  groups: fc.array(fc.integer({ min: 0, max: 15 }), { minLength: 3, maxLength: 3 }),
  scene: fc.array(fc.integer({ min: 0, max: 219 }), { minLength: 3, maxLength: 3 }),
  min: fc.array(fc.integer({ min: 1, max: 160 }), { minLength: 3, maxLength: 3 }),
  level: fc.array(fc.integer({ min: 0, max: 254 }), { minLength: 3, maxLength: 3 }),
  fade: fc.array(fc.integer({ min: 0, max: 6 }), { minLength: 3, maxLength: 3 }),
});

describe('P-rate on hardware the governor has never seen', () => {
  it(
    'holds on what the scan reads of it',
    async () => {
      await fc.assert(
        fc.asyncProperty(real, flashes(soon), async (cfg, stream) => {
          const sim = Simulator.of(
            cfg.units.map((n, i) => ({
              id: `R${String(n)}`,
              profile: da5l(cfg.light[i] ?? 'C2', 'tc'),
              opts: { shortAddress: n },
            })),
          );
          const r = new Rig(sim, 0);
          cfg.units.forEach((n, i) => {
            for (let g = 0; g < 4; g++)
              if (((cfg.groups[i] ?? 0) >> g) & 1) r.to('ADD_TO_GROUP', n, g);
            for (const k of [0, 3]) r.set('SET_SCENE', n, cfg.scene[i] ?? 0, k);
            r.set('SET_MIN_LEVEL', n, cfg.min[i] ?? 1);
            r.set('SET_FADE_TIME', n, cfg.fade[i] ?? 0);
            r.to('DAPC', n, cfg.level[i] ?? 0);
          });
          const b = makeBench({ sim, target: 'hardware', start: r.t + 100 });
          await b.ready();
          const { rec } = await play(b, stream);
          expect(rateProblems(rec)).toEqual([]);
        }),
        { numRuns: RUNS },
      );
    },
    timeout(RUNS),
  );
});

describe('P-rate on the trace itself', () => {
  it(
    'with no fades and no colours, every value the light takes keeps the limit',
    async () => {
      const plain = flash.filter((cmds) =>
        cmds.every((x) => !x.id.startsWith('DT8') && x.id !== 'SET_FADE_TIME'),
      );
      await fc.assert(
        fc.asyncProperty(
          fc.array(fc.tuple(soon, plain), { minLength: 8, maxLength: 40 }),
          async (stream) => {
            // Two plain dimmers, and nothing that says which frames belong together.
            const sim = Simulator.bench({ a: da5l('C1'), b: da5l('C1') });
            const b = makeBench({ sim, start: setUp(sim) });
            await b.ready();
            const from = b.clock.now();
            const seen = b.sink.log.length;
            for (const [dt, cmds] of stream) {
              await b.clock.advance(dt);
              await b.run({ frames: framesForAll(cmds), source: 'script' });
            }
            const times = b.sink.log.slice(seen).map((l) => l.at);
            const lum = (id: string, t: number) =>
              sim
                .unit(id)
                ?.gear.outputAt(t)
                .terminals.reduce((x, y) => x + y, 0) ?? 0;
            for (const ids of [['A'], ['B'], ['A', 'B']]) {
              const points = [from, ...times].map((t) => ({
                t,
                v: ids.reduce((x, id) => x + lum(id, t), 0),
              }));
              expect(flashesOver(turnsOf(points)), ids.join('+')).toEqual([]);
            }
          },
        ),
        { numRuns: RUNS },
      );
    },
    timeout(RUNS),
  );
});

describe('P-rate leaves slower light alone', () => {
  it(
    'never holds a change that comes 170 ms or more after the one before',
    async () => {
      await fc.assert(
        fc.asyncProperty(
          fc.array(
            fc.tuple(
              fc.integer({ min: 170, max: 400 }),
              fc.oneof(
                fc
                  .tuple(everyone, fc.constantFrom(0, 100, 215))
                  .map(([a, v]): Command[] => [c('DAPC', a, v)]),
                fc
                  .tuple(everyone, fc.integer({ min: 0, max: 2 }))
                  .map(([a, k]): Command[] => [c('GO_TO_SCENE', a, k)]),
                fc
                  .tuple(fc.constantFrom(153, 250, 370), fc.constantFrom(100, 215))
                  .map(([m, v]): Command[] => [...tcCommands(B, m, false), c('DAPC', B, v)]),
              ),
            ),
            { minLength: 8, maxLength: 40 },
          ),
          async (stream) => {
            const sim = Simulator.bench();
            const b = makeBench({ sim, start: setUp(sim) });
            await b.ready();
            await b.clock.advance(1000);
            let last = b.clock.now();
            for (const [gap, cmds] of stream) {
              await b.clock.advance(Math.max(0, last + gap - b.clock.now()));
              last = b.clock.now();
              const r = await b.run({ frames: framesForAll(cmds), source: 'effect' });
              expect(r.kind, r.kind === 'refused' ? r.reason : '').toBe('done');
            }
          },
        ),
        { numRuns: RUNS },
      );
    },
    timeout(RUNS),
  );

  it(
    'never holds a colour in 5C that comes 0.4 s or more after the one before',
    async () => {
      await fc.assert(
        fc.asyncProperty(
          fc.array(
            fc.tuple(
              // Two turns a change, so a third of a second and what five frames can put between them.
              fc.integer({ min: 400, max: 600 }),
              fc.array(fc.integer({ min: 0, max: 215 }), { minLength: 5, maxLength: 5 }),
            ),
            { minLength: 8, maxLength: 30 },
          ),
          async (stream) => {
            const sim = Simulator.bench({ tapeB: '5C' });
            const b = makeBench({ sim, start: setUpFive(sim) });
            b.governor.setFive(FIVE, DEFAULT_OUTPUTS_5C);
            await b.ready();
            await b.clock.advance(1000);
            let last = b.clock.now();
            let now = [0, 0, 0, 0, 0];
            for (const [gap, to] of stream) {
              // As the app sends it: the outputs that rise first. The ceiling is kept out of it.
              const lit = to.map((v) => Math.min(v, 150));
              const cmds = lit
                .map((v, i) => ({ v, i, by: v - (now[i] ?? 0) }))
                .filter((m) => m.by !== 0)
                .sort((x, y) => y.by - x.by)
                .map((m) => c('DAPC', short(1 + m.i), m.v));
              now = lit;
              if (cmds.length === 0) continue;
              await b.clock.advance(Math.max(0, last + gap - b.clock.now()));
              last = b.clock.now();
              const r = await b.run({ frames: framesForAll(cmds), source: 'effect' });
              expect(r.kind, r.kind === 'refused' ? r.reason : '').toBe('done');
            }
          },
        ),
        { numRuns: RUNS },
      );
    },
    timeout(RUNS),
  );

  it(
    'takes a stream of small moves at the speed of the bus',
    async () => {
      await fc.assert(
        fc.asyncProperty(
          fc.array(fc.integer({ min: 0, max: 3 }), { minLength: 20, maxLength: 80 }),
          everyone,
          async (moves, a) => {
            const sim = Simulator.bench();
            const b = makeBench({ sim, start: setUp(sim) });
            await b.ready();
            await b.run({ frames: framesForAll([c('DAPC', a, 200)]), source: 'ui' });
            for (const m of moves) {
              // Up to three steps either way: under 10% of the light.
              const r = await b.run({
                frames: framesForAll([c('DAPC', a, 199 + m)]),
                source: 'ui',
              });
              expect(r.kind).toBe('done');
            }
          },
        ),
        { numRuns: RUNS },
      );
    },
    timeout(RUNS),
  );
});
