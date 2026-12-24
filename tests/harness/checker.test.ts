/** The checker is what the rate properties rest on, so it is tried on light that does break the limit. */
import { describe, expect, it } from 'vitest';
import { broadcast, group, short, type Address } from '../../src/dali/address.ts';
import type { Command } from '../../src/dali/codec.ts';
import { framesForAll, rgbwafCommands, tcCommands } from '../../src/dali/sequences.ts';
import { Governor } from '../../src/safety/governor.ts';
import { benchB, da5l } from '../../src/sim/profile.ts';
import { SEND_TWICE_GAP_MS, Simulator } from '../../src/sim/simulator.ts';
import type { SimLog } from '../../src/transport/sim.ts';
import { flashesOver, rateProblems, TraceRecorder, turnsOf } from './checker.ts';

const A = short(0);
const B = short(1);
const level = (address: Address, value: number): Command => ({ id: 'DAPC', address, value });

/** Send transactions straight to the simulated gear, past any governor, one every `every` ms. */
function send(
  sim: Simulator,
  txs: readonly (readonly Command[])[],
  every = 100,
  between?: (rec: TraceRecorder) => void,
): TraceRecorder {
  const log: SimLog[] = [];
  const told = new Governor({ target: 'hardware', shadow: new Simulator([]) });
  const rec = new TraceRecorder(sim, log);
  txs.forEach((cmds, tx) => {
    let at = 1000 + every * tx;
    for (const frame of framesForAll(cmds)) {
      sim.send(frame, at, frame.sendTwice ? SEND_TWICE_GAP_MS : 0);
      log.push({ frame, at, panic: false });
      told.observe({ frame, at, source: 'ui', tx }, { kind: 'sent' });
      at += 1;
    }
    rec.record();
    between?.(rec);
  });
  return rec;
}
const flashing = (n: number, a: Address = A): Command[][] =>
  Array.from({ length: n }, (_, i) => [level(a, i % 2 === 0 ? 200 : 0)]);

describe('the trace checker', () => {
  it('finds a fourth flash in a second, on the light and in the room', () => {
    // Seven turns are three flashes and half of another.
    expect(rateProblems(send(Simulator.bench(), flashing(7)))).toEqual([]);
    // The eighth here only switches off, which is never the guard's to refuse. The ninth is.
    expect(rateProblems(send(Simulator.bench(), flashing(8)))).toEqual([]);
    expect(rateProblems(send(Simulator.bench(), flashing(9)))).toEqual([
      { scope: 'A', what: 'brightness', t: 1800, turns: 9 },
      { scope: 'room', what: 'brightness', t: 1800, turns: 9 },
    ]);
    expect(rateProblems(send(Simulator.bench(), flashing(40), 143))).toEqual([]);
    expect(rateProblems(send(Simulator.bench(), flashing(40), 142)).length).toBeGreaterThan(10);
  });

  it('finds two lights that flash in turn: each keeps the limit and the room does not', () => {
    const txs = Array.from({ length: 12 }, (_, i) => [
      level(i % 4 < 2 ? A : B, i % 2 === 0 ? 200 : 0),
    ]);
    const found = rateProblems(send(Simulator.bench({ b: da5l('C2') }), txs));
    expect(new Set(found.map((p) => p.scope))).toEqual(new Set(['room']));
  });

  it('finds strong red coming and going at a steady level', () => {
    const red = rgbwafCommands(B, [254, 0, 0, 255, 255, 255]);
    const white = tcCommands(B, 300);
    const swaps = Array.from({ length: 12 }, (_, i) => (i % 2 === 0 ? red : white));
    const found = rateProblems(send(Simulator.bench(), [[level(B, 200)], ...swaps]));
    expect(found.some((p) => p.what === 'red' && p.scope === 'B')).toBe(true);
  });

  it('takes one transaction as one change, and a level sent again in it as another', () => {
    const colour = [...rgbwafCommands(B, [9, 200, 90, 255, 255, 255], false), level(B, 200)];
    const off = [level(B, 0)];
    const three = [colour, off, colour, off, colour, off];
    expect(rateProblems(send(Simulator.bench(), three))).toEqual([]);
    const inside = [[level(A, 200), level(A, 0), level(A, 200), level(A, 0)]];
    expect(rateProblems(send(Simulator.bench(), inside))).toEqual([]);
    expect(
      rateProblems(send(Simulator.bench(), [...inside, ...inside, ...inside])).length,
    ).toBeGreaterThan(0);
  });

  it('finds the bright moment as one output of a light comes on before another goes off', () => {
    const warm = [level(short(4), 200), level(short(5), 0)];
    const cool = [level(short(5), 200), level(short(4), 0)];
    const swaps = Array.from({ length: 12 }, (_, i) => (i % 2 === 0 ? warm : cool));
    const bench = () => Simulator.bench({ tapeB: '5C' });
    // The first only comes on. Each one after it goes up and back, but the second was going up already.
    expect(rateProblems(send(bench(), swaps.slice(0, 4)))).toEqual([]);
    expect(rateProblems(send(bench(), swaps.slice(0, 5)))).toEqual([
      { scope: 'B', what: 'brightness', t: 1401, turns: 8 },
      { scope: 'room', what: 'brightness', t: 1401, turns: 8 },
    ]);
    // Three swaps a second are three flashes.
    expect(rateProblems(send(bench(), swaps, 334))).toEqual([]);
    // The other way round it is a dark moment, which is a flash as well.
    const dips = swaps.map((s) => [...s].reverse());
    expect(rateProblems(send(bench(), dips)).length).toBeGreaterThan(0);
  });

  it('finds the dark moment as one output of a light fades into another', () => {
    const [w, k] = [short(4), short(5)];
    const fade: Command[] = [
      { id: 'DTR0', value: 1 },
      { id: 'SET_FADE_TIME', address: group(15) },
    ];
    const swap = (i: number) => [level(i % 2 === 0 ? k : w, 200), level(i % 2 === 0 ? w : k, 0)];
    const five = () => {
      const sim = Simulator.bench({ tapeB: '5C' });
      const add = [1, 2, 3, 4, 5].map((n): Command => ({
        id: 'ADD_TO_GROUP',
        address: short(n),
        value: 15,
      }));
      for (const f of framesForAll(add)) sim.send(f, 0, 0);
      return sim;
    };
    const txs = (n: number) => [
      [level(w, 200)],
      fade,
      ...Array.from({ length: n }, (_, i) => swap(i)),
    ];
    const at = (every: number) =>
      new Set(rateProblems(send(five(), txs(8), every)).map((p) => `${p.scope} ${p.what}`));
    // A 0.7 s fade cut short every 200 ms gets a third of the way, and at 750 ms it is over.
    expect(at(750)).toEqual(new Set());
    const quick: Command[] = [
      { id: 'DTR0', value: 0x11 },
      { id: 'SET_EXTENDED_FADE_TIME', address: group(15) },
    ];
    const fast = [[level(w, 200)], quick, ...Array.from({ length: 8 }, (_, i) => swap(i))];
    expect(
      new Set(rateProblems(send(five(), fast, 210)).map((p) => `${p.scope} ${p.what}`)),
    ).toEqual(new Set(['B brightness', 'room brightness']));
  });

  /** Up in a fade of 0.1 s, and down at once. */
  const flick = (address: Address, i: number): Command =>
    i % 2 === 0 ? level(address, 200) : { id: 'RECALL_MIN_LEVEL', address };
  /** One output at its lowest level on a long fade to off, and others that blink above it. */
  const waits = (blink: readonly (readonly Command[])[], every: number) => {
    const [w, k] = [short(4), short(5)];
    const long: Command[] = [
      { id: 'DTR0', value: 12 },
      { id: 'SET_FADE_TIME', address: w },
    ];
    const lowest: Command[] = [
      { id: 'DTR0', value: 200 },
      { id: 'SET_MIN_LEVEL', address: w },
    ];
    const quick = [k, A].map((a): Command[] => [
      { id: 'DTR0', value: 0x10 },
      { id: 'SET_EXTENDED_FADE_TIME', address: a },
    ]);
    const start = [lowest, ...quick, [level(w, 200)], [level(k, 1), level(A, 1)], long];
    const sim = Simulator.bench({ tapeB: '5C' });
    return rateProblems(send(sim, [...start, [level(w, 0)], ...blink], every));
  };

  it('finds flashes above an output that waits at its lowest level to go off', () => {
    const blink = (n: number) => Array.from({ length: n }, (_, i) => [flick(short(5), i)]);
    expect(waits(blink(6), 110)).toEqual([]);
    expect(new Set(waits(blink(12), 110).map((p) => `${p.scope} ${p.what}`))).toEqual(
      new Set(['B brightness', 'room brightness']),
    );
  });

  it('finds them in the room as well, where two lights take turns above it', () => {
    const turns = Array.from({ length: 16 }, (_, i) => [flick(i % 4 < 2 ? short(5) : A, i)]);
    const found = waits(turns, 110);
    expect(found.length).toBeGreaterThan(0);
    expect(new Set(found.map((p) => p.scope))).toEqual(new Set(['room']));
  });

  it('finds a light that goes up to a raised lowest level on its way to off', () => {
    const lowest = (value: number): Command[] => [
      { id: 'DTR0', value },
      { id: 'SET_MIN_LEVEL', address: A },
    ];
    const quick: Command[] = [
      { id: 'DTR0', value: 0x11 },
      { id: 'SET_EXTENDED_FADE_TIME', address: A },
    ];
    const off: Command = { id: 'GO_TO_SCENE', address: A, value: 9 };
    const scene: Command[] = [
      { id: 'DTR0', value: 0 },
      { id: 'SET_SCENE', address: A, value: 9 },
    ];
    // It is under 141 when that becomes the lowest: up and gone in one step.
    const waits = (n: number): Command[][] => Array.from({ length: n }, () => []);
    const down = [[off], ...waits(2), lowest(141), [off], ...waits(5)];
    const round = [lowest(1), [level(A, 111)], ...waits(3), ...down];
    const txs = [quick, scene, ...Array.from({ length: 6 }, () => round).flat()];
    const found = rateProblems(send(Simulator.bench(), txs, 30));
    expect(new Set(found.map((p) => p.scope))).toEqual(new Set(['A', 'room']));
  });

  it('finds strong red that comes and goes as the outputs of a light all fade one way', () => {
    const sim = Simulator.bench({ tapeB: '5C' });
    const [r, g, b] = [short(1), short(2), short(3)];
    const fades = [r, g, b].flatMap((a): Command[] => [
      { id: 'DTR0', value: 0x10 },
      { id: 'SET_EXTENDED_FADE_TIME', address: a },
    ]);
    const to = (x: number, y: number, z: number) => [level(r, x), level(g, y), level(b, z)];
    // Neither end is strong red.
    const both = [to(200, 160, 78), to(116, 1, 76)];
    const txs = [fades, ...Array.from({ length: 12 }, (_, i) => both[i % 2] ?? [])];
    const found = rateProblems(send(sim, txs, 200)).filter((p) => p.scope === 'B');
    expect(new Set(found.map((p) => p.what))).toEqual(new Set(['red']));
  });

  it('takes a frame that goes twice at its second copy', () => {
    const sim = Simulator.bench();
    // A lower MAX LEVEL dims the light, once the second copy is in.
    const rec = send(sim, [
      [level(A, 200)],
      [
        { id: 'DTR0', value: 100 },
        { id: 'SET_MAX_LEVEL', address: A },
      ],
    ]);
    const points = rec.values().get('A') ?? [];
    expect(points.at(-1)?.t).toBeCloseTo(1101 + SEND_TWICE_GAP_MS, 6);
    expect(points.at(-1)?.v.lum).toBeLessThan((points.at(-2)?.v.lum ?? 0) / 2);
  });

  it('finds the dark moment in the room as one tape goes off before another comes on', () => {
    const swaps = Array.from({ length: 12 }, (_, i) => [
      level(i % 2 === 0 ? B : A, 0),
      level(i % 2 === 0 ? A : B, 200),
    ]);
    const found = rateProblems(send(Simulator.bench({ b: da5l('C2') }), swaps, 170));
    expect(new Set(found.map((p) => p.scope))).toEqual(new Set(['room']));
  });

  it('excuses a turn made by switching off only when the whole transaction switches off', () => {
    const up = [level(short(4), 200)];
    const off = [level(short(4), 0)];
    const bench = () => Simulator.bench({ tapeB: '5C' });
    const seven = [up, off, up, off, up, off, up];
    expect(rateProblems(send(bench(), [...seven, off]))).toEqual([]);
    // With a dim output on in the same transaction, it is one the limit could have refused.
    const found = rateProblems(send(bench(), [...seven, [level(short(5), 60), ...off]]));
    expect(found.map((p) => [p.scope, p.turns])).toEqual([
      ['B', 8],
      ['room', 8],
    ]);
  });

  it('takes the part of a fade that ran when a change cuts it short', () => {
    const fade: Command[] = [
      { id: 'DTR0', value: 4 },
      { id: 'SET_FADE_TIME', address: broadcast },
    ];
    // A 2.8 s fade turned back every 100 ms barely moves the light once it is up.
    const small = [
      [level(A, 200)],
      fade,
      ...Array.from({ length: 12 }, (_, i) => [level(A, i % 2 === 0 ? 150 : 200)]),
    ];
    expect(rateProblems(send(Simulator.bench(), small))).toEqual([]);
  });

  it('keeps a fade on one light when another light changes', () => {
    const sim = Simulator.bench({ b: benchB() });
    const rec = send(sim, [
      [
        { id: 'DTR0', value: 4 },
        { id: 'SET_FADE_TIME', address: A },
      ],
      [level(A, 200)],
      [level(B, 200)],
    ]);
    const end = rec.values().get('A')?.at(-1)?.v.lum ?? 0;
    expect(end).toBeCloseTo(
      sim
        .unit('A')
        ?.gear.settledOutputAt(9000)
        .terminals.reduce((x, y) => x + y) ?? -1,
      9,
    );
  });

  it('leaves a frame for the next call when no governor has been told of it', () => {
    const sim = Simulator.bench();
    const log: SimLog[] = [];
    const rec = new TraceRecorder(sim, log);
    const [frame] = framesForAll([level(A, 200)]);
    if (frame === undefined) throw new Error('no frame');
    sim.send(frame, 1000, 0);
    log.push({ frame, at: 1000, panic: false });
    rec.record();
    // At the end it is counted all the same.
    expect(rec.values().get('A')?.length).toBe(2);
  });
});

describe('turnsOf', () => {
  it('counts changes of 10% the other way, however many steps they take', () => {
    const times = (vs: number[]) => turnsOf(vs.map((v, t) => ({ t, v })));
    expect(times([0, 1, 0.95, 0.89, 0.5, 0.52, 0.6])).toEqual([1, 3, 6]);
    expect(times([1, 0.95, 1, 0.95])).toEqual([]);
    expect(times([])).toEqual([]);
    expect(flashesOver([0, 1, 2, 3, 4, 5, 6])).toEqual([]);
    expect(flashesOver([0, 1, 2, 3, 4, 5, 6, 999])).toEqual([{ t: 999, turns: 8 }]);
    expect(flashesOver([0, 1, 2, 3, 4, 5, 6, 1000])).toEqual([]);
  });
});
