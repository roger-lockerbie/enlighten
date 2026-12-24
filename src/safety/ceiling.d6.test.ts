/**
 * S4-D6: lowering the ceiling brings lit gear under it before the slower profile writes (SPEC R6.2).
 * Both drivers are held in one transaction, on either target. Before S4-D6 was fixed the second one
 * came down after the first driver's whole profile, 3 to 5 seconds later.
 */
import { describe, expect, it } from 'vitest';
import { short } from '../dali/address.ts';
import { decode, type Frame } from '../dali/codec.ts';
import { framesForAll } from '../dali/sequences.ts';
import { benchA, channelsB } from '../sim/profile.ts';
import { Rig } from '../sim/rig.ts';
import { Simulator } from '../sim/simulator.ts';
import { asSubmit, makeBench, type Bench } from '../../tests/harness/bench.ts';
import { lowerCeiling } from './ceiling.ts';
import type { Submit } from './profile.ts';

async function litBench(
  target: 'hardware' | 'simulator',
  pulls: boolean,
  fadeTime = 0,
): Promise<Bench> {
  const sim = Simulator.of([
    { id: 'A', profile: benchA({ maxLowerPullsDown: pulls }), opts: { shortAddress: 0 } },
    { id: 'B', profile: channelsB({ maxLowerPullsDown: pulls }), opts: { shortAddress: 1 } },
  ]);
  // On hardware the gear is lit when the app connects, so its colour is not known.
  const rig = new Rig(sim, 0);
  if (target === 'hardware') for (const n of [0, 1]) rig.to('DAPC', n, 200);
  const b = makeBench({ target, sim, start: rig.t + 1000 });
  await b.ready();
  await b.clock.advance(3000);
  if (target === 'hardware') return b;
  if (fadeTime > 0)
    for (const n of [0, 1]) {
      const f = await b.run({
        frames: framesForAll([
          { id: 'DTR0', value: fadeTime },
          { id: 'SET_FADE_TIME', address: short(n) },
        ]),
        source: 'ui',
      });
      expect(f.kind).toBe('done');
    }
  for (const n of [0, 1]) {
    const lit = await b.run({
      frames: framesForAll([{ id: 'DAPC', address: short(n), value: 200 }]),
      source: 'ui',
    });
    expect(lit.kind).toBe('done');
    await b.clock.advance(3000);
  }
  return b;
}

/** Lower to 150 and return when each driver's light was first at or under it, in ms from the start. */
async function lowerAndTime(b: Bench) {
  const start = b.clock.now();
  const under: (number | undefined)[] = [undefined, undefined];
  const watch = () => {
    ['A', 'B'].forEach((id, i) => {
      const g = b.sim.unit(id)?.gear;
      if (under[i] === undefined && g !== undefined && g.levelAt(b.clock.now()) <= 150)
        under[i] = b.clock.now() - start;
    });
    if (under.some((u) => u === undefined) && b.clock.now() - start < 20_000)
      b.clock.at(b.clock.now() + 5, watch);
  };
  watch();
  const labels: string[] = [];
  const inner = asSubmit(b);
  const submit: Submit = async (t, p) => {
    let prev: Frame | undefined;
    const ids = t.frames.map((f) => {
      const c = decode(f.frame, prev);
      prev = f.frame;
      return c?.id ?? '?';
    });
    const r = await inner(t, p);
    labels.push(`${t.label ?? ''}: ${ids.join(',')}: ${r.kind}`);
    return r;
  };
  const wait = (ms: number) =>
    new Promise<void>((r) => {
      b.clock.at(b.clock.now() + ms, r);
    });
  const r = await b.drive(lowerCeiling(b.governor, 150, submit, 'ui', () => b.clock.now(), wait));
  expect(r.ok).toBe(true);
  return { under, labels };
}

describe('lowering the ceiling turns lit gear down before the MAX LEVEL writes (S4-D6)', () => {
  for (const pulls of [true, false]) {
    it(`on hardware with colour unknown, both drivers at once and neither turned off (pull-down ${String(pulls)})`, async () => {
      const b = await litBench('hardware', pulls);
      expect(b.governor.addressInfo(1)?.colourKnown).toBe(false);
      const { under, labels } = await lowerAndTime(b);
      expect(under[0]).toBeLessThan(250);
      expect(under[1]).toBeLessThan(250);
      expect(labels[0]).toBe(
        'hold under the new ceiling: DTR0,SET_MAX_LEVEL,DAPC,DTR0,SET_MAX_LEVEL,DAPC: done',
      );
      expect(labels.some((l) => l.startsWith('off:'))).toBe(false);
      for (const id of ['A', 'B']) expect(b.sim.unit(id)?.gear.levelAt(b.clock.now())).toBe(150);
      // Level 150 is under the ceiling for B's five channels because the hold brings in the warm
      // white that the profile left loaded, so only one of them is lit.
      expect(b.governor.addressInfo(1)?.colourKnown).toBe(true);
      const now = b.clock.now();
      const ch = b.sim.unit('B')?.gear.colourAt(now).ch.slice(0, 5);
      expect(ch).toEqual([0, 0, 0, 254, 0]);
    });
  }

  it('in the Simulator target, both drivers at once in one transaction', async () => {
    const { under, labels } = await lowerAndTime(await litBench('simulator', false));
    expect(under[0]).toBeLessThan(250);
    expect(under[1]).toBeLessThan(250);
    expect(labels[0]).toBe(
      'hold under the new ceiling: DTR0,SET_MAX_LEVEL,DAPC,DTR0,SET_MAX_LEVEL,DAPC: done',
    );
  });

  it('with a fade time set, gear that pulls down lands at the ceiling and is not turned off', async () => {
    const b = await litBench('simulator', true, 4);
    const { under, labels } = await lowerAndTime(b);
    expect(under[0]).toBeLessThan(250);
    expect(under[1]).toBeLessThan(250);
    expect(labels.some((l) => l.startsWith('off:'))).toBe(false);
    expect(b.sim.unit('A')?.gear.levelAt(b.clock.now())).toBe(150);
    expect(b.sim.unit('B')?.gear.levelAt(b.clock.now())).toBe(150);
  });
});
