import { describe, expect, it } from 'vitest';
import { broadcast, group, short, type Address } from '../../dali/address.ts';
import type { Command } from '../../dali/codec.ts';
import { framesForAll, rgbwafCommands, tcCommands } from '../../dali/sequences.ts';
import { da5l } from '../../sim/profile.ts';
import { Simulator } from '../../sim/simulator.ts';
import { breach, DARK, FlashCount, glowOf, strongRed, Track, type Glow } from './flash.ts';

const glow = (lum: number, red = 0): Glow => ({ lum, red, all: red > 0 ? red : lum });
const c = (id: string, address?: Address, value?: number): Command => ({
  id,
  ...(address === undefined ? {} : { address }),
  ...(value === undefined ? {} : { value }),
});

/** A track that goes from one level to the next, each a change of its own, 100 ms apart. */
function through(levels: readonly number[], room = false): Track {
  const [first = 0, ...rest] = levels;
  const t = new Track(glow(first), room);
  let now = first;
  rest.forEach((v, i) => {
    t.begin(glow(now), 100 * (i + 1));
    t.reach(glow(v), glow(v), false);
    now = v;
  });
  return t;
}

describe('turns', () => {
  it('counts each change of direction of 10% or more, and dates it at its change', () => {
    expect(through([0, 1, 0, 1]).turns().lum).toEqual([100, 200, 300]);
    // Steps one way add up to one turn, dated where they passed 10%.
    expect(through([1, 0.96, 0.92, 0.88, 0.5, 0.2]).turns().lum).toEqual([300]);
    // Small moves either way are none, however many there are.
    expect(through([1, 0.95, 1, 0.95, 1, 0.95, 1]).turns().lum).toEqual([]);
  });

  it('measures 10% of the brighter light, whichever way the light goes', () => {
    expect(through([1, 0.899]).turns().lum).toEqual([100]);
    expect(through([1, 0.901]).turns().lum).toEqual([]);
    expect(through([0.899, 1]).turns().lum).toEqual([100]);
    expect(through([0.901, 1]).turns().lum).toEqual([]);
  });

  it('measures from the furthest the light went since its last turn', () => {
    // Down to 0.5, on down to 0.3, then up: the turn is against 0.3.
    expect(through([1, 0.5, 0.3, 0.34]).turns().lum).toEqual([100, 300]);
    expect(through([1, 0.5, 0.3, 0.33]).turns().lum).toEqual([100]);
  });

  it('counts strong red on its own, at a steady brightness', () => {
    const t = new Track(glow(0.2, 0.9));
    t.begin(glow(0.2, 0.9), 100);
    t.reach(glow(0.2), glow(0.2), false);
    expect(t.turns()).toEqual({ lum: [], red: [100] });
  });

  it('takes a fade cut short as the part of it that ran', () => {
    const t = new Track(glow(1));
    t.begin(glow(1), 0);
    t.reach(glow(1), glow(0), false);
    expect(t.turns().lum).toEqual([0]);
    // It had fallen 5% when the next change took it back up.
    t.begin(glow(0.95), 100);
    t.reach(glow(1), glow(1), false);
    expect(t.turns().lum).toEqual([]);
  });

  it('holds a cut fade between its ends, so a dip in a colour fade is not a turn', () => {
    const t = new Track(glow(1));
    t.begin(glow(1), 0);
    t.reach(glow(1), glow(0.95), false);
    t.begin(glow(0.06), 100);
    t.reach(glow(0.95), glow(0.95), false);
    expect(t.turns().lum).toEqual([]);
  });

  it('in the room, counts what a change did at once beside what fades on', () => {
    // One light fades down for long. Another steps up, and the room is back where it was by the next.
    const t = new Track(glow(1), true);
    t.begin(glow(1), 0);
    t.reach(glow(1), glow(0.2), false);
    t.begin(glow(0.85), 150);
    t.reach(glow(1), glow(0.35), false);
    expect(t.turns().lum).toEqual([0, 150, 150]);
    const light = new Track(glow(1));
    light.begin(glow(1), 0);
    light.reach(glow(1), glow(0.2), false);
    light.begin(glow(0.85), 150);
    light.reach(glow(1), glow(0.35), false);
    expect(light.turns().lum).toEqual([0]);
  });

  it('counts a change to gear whose light is not known as a turn, whichever way', () => {
    const t = new Track(DARK);
    for (const at of [0, 100, 200]) {
      t.begin(DARK, at);
      t.reach(DARK, DARK, true);
    }
    expect(t.turns()).toEqual({ lum: [0, 100, 200], red: [0, 100, 200] });
  });

  it('forgets turns that no limit can use, and nothing is under way before the first change', () => {
    const t = through([0, 1]);
    t.begin(glow(1), 5000);
    expect(t.turns().lum).toEqual([]);
    const idle = new Track(glow(1));
    idle.reach(glow(0), glow(0), false);
    expect(idle.turns().lum).toEqual([]);
  });
});

describe('the limit', () => {
  it('allows six turns in a second and not a seventh', () => {
    const six = [0, 100, 200, 300, 400, 500];
    expect(breach(six, 500)).toEqual({ ok: true });
    expect(breach([...six, 600], 600)).toEqual({ ok: false, waitMs: 400 });
    // The first of them has left the second by then.
    expect(breach([...six, 1000], 1000)).toEqual({ ok: true });
    expect(breach([...six, 999], 999)).toEqual({ ok: false, waitMs: 1 });
  });

  it('counts only what the change itself adds', () => {
    expect(breach([0, 1, 2, 3, 4, 5, 6, 7], 8)).toEqual({ ok: true });
    expect(breach([], 0)).toEqual({ ok: true });
  });

  it('waits until enough old turns have gone for every new one', () => {
    // Two new turns 50 ms apart after six: the second old turn has to go as well.
    expect(breach([0, 100, 200, 300, 400, 500, 600, 650], 600)).toEqual({ ok: false, waitMs: 450 });
  });

  it('never passes a change that turns seven times in itself', () => {
    expect(breach([0, 10, 20, 30, 40, 50, 60], 0)).toEqual({ ok: false });
  });
});

describe('strong red', () => {
  it('is red that makes up 80% of the drive or more', () => {
    expect(strongRed({ lum: 1, red: 0.8, all: 1 })).toBe(0.8);
    expect(strongRed({ lum: 1, red: 0.79, all: 1 })).toBe(0);
    expect(strongRed(DARK)).toBe(0);
  });

  it('is read from the outputs by their labels, and an unused one counts for nothing', () => {
    const sim = Simulator.bench({ b: da5l('C5', 'rgbwaf') });
    let at = 100;
    for (const cmds of [
      [c('DAPC', short(1), 254)],
      rgbwafCommands(short(1), [254, 0, 0, 0, 0, 255], true),
    ])
      for (const f of framesForAll(cmds)) sim.send(f, (at += 50), 0);
    const b = sim.unit('B');
    if (b === undefined) throw new Error('no B');
    const g = glowOf(b);
    expect(g.red).toBeCloseTo(1, 6);
    expect(g.all).toBeCloseTo(1, 6);
    expect(g.lum).toBeCloseTo(0.2126, 6);
    // Before any of it, the light was off.
    expect(glowOf(b, 100)).toEqual(DARK);
  });
});

describe('what counts as one change', () => {
  /** Send transactions and count: what came of each light and the room. */
  function count(txs: readonly (readonly Command[])[], sim = Simulator.bench()) {
    const flashes = new FlashCount((u) => u.id);
    let at = 1000;
    txs.forEach((cmds, tx) => {
      for (const cmd of cmds) {
        for (const f of framesForAll([cmd])) sim.send(f, (at += 30), 0);
        const units = cmd.address === undefined ? [] : sim.reached(cmd.address);
        flashes.note(sim, cmd, at, tx, { units, unsure: [] });
      }
    });
    return new Map(flashes.turns().map((t) => [`${t.scope} ${t.what}`, t.times.length] as const));
  }

  it('a colour with its level is one, and a second level or colour is another', () => {
    const a = short(0);
    expect(count([[...tcCommands(a, 300, true), c('DAPC', a, 200)]]).get('A brightness')).toBe(1);
    expect(count([[c('DAPC', a, 200), c('OFF', a), c('DAPC', a, 200)]]).get('A brightness')).toBe(
      3,
    );
    const red = rgbwafCommands(short(1), [254, 0, 0, 0, 0, 255], true);
    const blue = rgbwafCommands(short(1), [0, 0, 254, 0, 0, 255], true);
    const lit = [c('DAPC', short(1), 200)];
    expect(count([lit, red, [...blue, ...red]]).get('B red')).toBe(3);
  });

  it('a colour loaded after one was shown starts another change, however it is brought in', () => {
    const b = short(1);
    const red = rgbwafCommands(b, [254, 0, 0, 0, 0, 255], true);
    const blue = rgbwafCommands(b, [0, 0, 254, 0, 0, 255], false);
    const got = count([[c('DAPC', b, 200)], red, [...red, ...blue, c('DAPC', b, 200)]]);
    expect(got.get('B red')).toBe(2);
  });

  it('a level brings in a colour that was loaded, so a colour after it is another change', () => {
    const b = short(1);
    const red = rgbwafCommands(b, [254, 0, 0, 0, 0, 255], false);
    const blue = rgbwafCommands(b, [0, 0, 254, 0, 0, 255], true);
    // Red comes in with the level and blue replaces it: red came and went.
    expect(count([[...red, c('DAPC', b, 200), ...blue]]).get('B red')).toBe(2);
    // Loaded in the transaction before, it comes in with the level all the same.
    expect(count([red, [c('DAPC', b, 200), ...blue]]).get('B red')).toBe(2);
    // With nothing loaded before the level, a level and then a colour is one change.
    expect(count([[c('DAPC', b, 200), ...blue]]).get('B red')).toBe(0);
  });

  it('each light a group or a broadcast reaches is counted, and the room once', () => {
    const got = count([[c('DAPC', broadcast, 200)], [c('OFF', broadcast)]]);
    expect(got.get('A brightness')).toBe(2);
    expect(got.get('B brightness')).toBe(2);
    expect(got.get('room brightness')).toBe(2);
  });

  it('commands that reach nothing, or change no light, are none', () => {
    expect(count([[c('DAPC', group(3), 200)], [c('QUERY_STATUS', short(0))]]).size).toBe(0);
  });

  it('two lights that go opposite ways leave the room as it was', () => {
    const got = count(
      [
        [c('DAPC', short(0), 200)],
        [c('OFF', short(0)), c('DAPC', short(1), 200)],
        [c('DAPC', short(0), 200), c('OFF', short(1))],
      ],
      Simulator.bench({ b: da5l('C2') }),
    );
    expect(got.get('room brightness')).toBe(1);
    expect(got.get('A brightness')).toBe(3);
  });
});
