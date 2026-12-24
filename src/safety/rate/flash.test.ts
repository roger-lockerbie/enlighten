import { describe, expect, it } from 'vitest';
import { broadcast, group, short, type Address } from '../../dali/address.ts';
import type { Command } from '../../dali/codec.ts';
import { framesForAll, rgbwafCommands, tcCommands } from '../../dali/sequences.ts';
import { da5l } from '../../sim/profile.ts';
import { Simulator, type SimUnit } from '../../sim/simulator.ts';
import {
  add,
  breach,
  crossing,
  DARK,
  FlashCount,
  glowOf,
  strongRed,
  Track,
  type Glow,
  type Kind,
  type Unsure,
} from './flash.ts';

const glow = (lum: number, red = 0): Glow => ({ lum, red, all: red > 0 ? red : lum });
const c = (id: string, address?: Address, value?: number): Command => ({
  id,
  ...(address === undefined ? {} : { address }),
  ...(value === undefined ? {} : { value }),
});

/** A track that goes from one level to the next, each a change of its own, 100 ms apart. */
function through(levels: readonly number[], kind: Kind = 'driver'): Track {
  const [first = 0, ...rest] = levels;
  const t = new Track(glow(first), kind);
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

  it('counts a change of exactly 10%, up or down', () => {
    expect(through([10, 9]).turns().lum).toEqual([100]);
    expect(through([9, 10]).turns().lum).toEqual([100]);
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

  it('in the room or a light of several outputs, counts what a change did at once beside what fades on', () => {
    // One light fades down for long. Another steps up, and the room is back where it was by the next.
    const t = new Track(glow(1), 'outputs');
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

  it('in the room, counts strong red that shows at once and fades away', () => {
    const t = new Track(glow(0.2), 'outputs');
    t.begin(glow(0.2), 0);
    t.reach(glow(0.2, 0.9), glow(0.2), false);
    expect(t.turns().red).toEqual([0, 0]);
  });

  it('counts a change to gear whose light is not known as a turn, whichever way', () => {
    const t = new Track(DARK);
    for (const at of [0, 100, 200]) {
      t.begin(DARK, at);
      t.reach(DARK, DARK, true);
    }
    expect(t.turns()).toEqual({ lum: [0, 100, 200], red: [0, 100, 200] });
  });

  it('goes on from where such a change is taken to end, in brightness and in red', () => {
    const t = new Track(glow(1, 1));
    t.begin(glow(1, 1), 100);
    t.reach(DARK, DARK, true);
    // From dark, coming back to where it was is a turn.
    t.begin(DARK, 200);
    t.reach(glow(1, 1), glow(1, 1), false);
    expect(t.turns()).toEqual({ lum: [100, 200], red: [100, 200] });
  });

  it('starts again from the light of the gear that is left when other gear makes it up', () => {
    const t = new Track(glow(1, 1), 'outputs');
    t.begin(glow(1, 1), 100);
    t.rebase(DARK);
    // It was as bright before, but with gear that no longer counts.
    t.reach(glow(1, 1), glow(1, 1), false);
    expect(t.turns()).toEqual({ lum: [100], red: [100] });
  });

  it('counts the light between two steps of one change, each turn at its own step', () => {
    const t = new Track(glow(1));
    t.begin(glow(1), 100);
    t.reach(glow(2), glow(2), false);
    t.next(glow(2), 130);
    t.reach(glow(1), glow(1), false);
    expect(t.turns().lum).toEqual([100, 130]);
    // All one way is one turn, dated at the step that passed 10%.
    const up = new Track(glow(1));
    up.begin(glow(1), 100);
    up.reach(glow(1.05), glow(1.05), false);
    up.next(glow(1.05), 130);
    up.reach(glow(2), glow(2), false);
    up.next(glow(2), 160);
    up.reach(glow(3), glow(3), false);
    expect(up.turns().lum).toEqual([130]);
  });

  it('takes a step whose fade the next one cuts short as the part that ran', () => {
    const t = new Track(glow(1));
    t.begin(glow(1), 100);
    // One output starts to fade up. It has added 5% when the other starts to fade down.
    t.reach(glow(1), glow(2), false);
    t.next(glow(1.05), 130);
    t.reach(glow(1.05), glow(1), false);
    expect(t.turns().lum).toEqual([]);
    // Half way up, it was seen.
    const seen = new Track(glow(1));
    seen.begin(glow(1), 100);
    seen.reach(glow(1), glow(2), false);
    seen.next(glow(1.5), 130);
    seen.reach(glow(1.5), glow(1), false);
    expect(seen.turns().lum).toEqual([100, 130]);
  });

  it('counts strong red between two steps', () => {
    const t = new Track(glow(1));
    t.begin(glow(1), 100);
    t.reach(glow(0.2, 0.9), glow(0.2, 0.9), false);
    t.next(glow(0.2, 0.9), 130);
    t.reach(glow(1), glow(1), false);
    expect(t.turns()).toEqual({ lum: [100, 130], red: [100, 130] });
  });

  it('counts a change to gear that is not known by its steps when they make more than one turn', () => {
    const swap = (t: Track, at: number): void => {
      t.begin(glow(1), at);
      t.reach(glow(2), glow(2), true);
      t.next(glow(2), at + 30);
      t.reach(glow(1), glow(1), false);
    };
    const t = new Track(glow(1));
    swap(t, 100);
    expect(t.turns()).toEqual({ lum: [100, 130], red: [100] });
    swap(t, 200);
    expect(t.turns().lum).toEqual([100, 130, 200, 230]);
    // Steps that all go one way are the one turn, at the first of them.
    const up = new Track(DARK);
    up.begin(DARK, 100);
    up.reach(DARK, DARK, true);
    up.next(DARK, 130);
    up.reach(glow(1), glow(1), true);
    expect(up.turns().lum).toEqual([100]);
  });

  it('has no step to go on to before the first change', () => {
    const idle = new Track(glow(1));
    idle.next(glow(1), 100);
    idle.reach(glow(0), glow(0), false);
    expect(idle.turns().lum).toEqual([]);
  });

  it('has not begun before the first change, and other gear or an early command starts none', () => {
    const idle = new Track(glow(1));
    expect(idle.began()).toBeUndefined();
    idle.mayBeEarly(50, { lum: [{ t: 0, light: DARK }], red: [] });
    // The gear that is left gives half the light, so the first change is measured from that.
    idle.rebase(glow(0.5));
    expect(idle.began()).toBeUndefined();
    expect(idle.turns().lum).toEqual([]);
    idle.begin(glow(0.5), 100);
    idle.reach(glow(0.52), glow(0.52), false);
    expect(idle.began()).toBe(100);
    expect(idle.turns().lum).toEqual([]);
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

describe('two readings that differ by a rounding only', () => {
  it('date the turn that the second one makes, and do not lose it', () => {
    const [from, a, b] = [0.001, 0.0009000000000000001, 0.0009];
    expect(Math.log(a)).toBe(Math.log(b));
    const t = new Track(glow(from), 'outputs');
    t.begin(glow(from), 0);
    t.reach(glow(from), glow(b), false);
    const way = [
      { t: 100, light: glow(a) },
      { t: 200, light: glow(b) },
    ];
    // The first is not quite 10% down, and the second is.
    expect(t.turns({ lum: way, red: [] }).lum).toEqual([200]);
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
    // Over more than a second it is a slow change, as a long one through the hasseb is.
    expect(breach([0, 200, 400, 600, 800, 1000, 1200, 1400], 0)).toEqual({ ok: true });
    expect(breach([0, 160, 320, 480, 640, 800, 960], 0)).toEqual({ ok: false });
  });

  it('counts the turns that go with a change among the six while it waits, and not one that is a second old', () => {
    // Three turns, and then five outputs 100 ms apart. The five stay together, so two of the three
    // have to go before the last of them.
    expect(breach([0, 200, 300, 400, 500, 600, 700, 800], 400)).toEqual({ ok: false, waitMs: 400 });
    // Its own first turn is just a second old by its seventh.
    expect(breach([0, 150, 300, 450, 600, 800, 1000], 0)).toEqual({ ok: true });
  });
});

describe('strong red', () => {
  it('is red that makes up 80% of the drive or more', () => {
    expect(strongRed({ lum: 1, red: 0.8, all: 1 })).toBe(0.8);
    expect(strongRed({ lum: 1, red: 0.79, all: 1 })).toBe(0);
    expect(strongRed(DARK)).toBe(0);
  });

  it('is there at every level when it makes up just 80%', () => {
    const b = short(1);
    for (const rgb of [
      [200, 50, 0],
      [252, 63, 0],
      [128, 13, 19],
    ]) {
      const [red = 0, green = 0, blue = 0] = rgb;
      const sim = Simulator.bench();
      const levels = Array.from({ length: 40 }, (_, i) => c('DAPC', b, 100 + 2 * i));
      const shown: number[] = [];
      let at = 100;
      for (const cmd of [...rgbwafCommands(b, [red, green, blue, 0, 0, 255], true), ...levels]) {
        for (const f of framesForAll([cmd])) sim.send(f, (at += 50), 0);
        if (cmd.id === 'DAPC') shown.push(...sim.unitsOf('B').map((u) => strongRed(glowOf(u))));
      }
      // Brighter each time, and never not red.
      expect(shown).toHaveLength(levels.length);
      expect(shown.every((x, i) => x > (shown[i - 1] ?? 0))).toBe(true);
    }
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
  function count(
    txs: readonly (readonly Command[])[],
    sim = Simulator.bench(),
    numbered = true,
    unsure: (c: Command) => readonly Unsure[] = () => [],
    lightOf: (u: SimUnit) => string = (u) => u.id,
  ) {
    let flashes = new FlashCount(lightOf);
    let at = 1000;
    txs.forEach((cmds, tx) => {
      for (const cmd of cmds) {
        for (const f of framesForAll([cmd])) sim.send(f, (at += 30), 0);
        const units = cmd.address === undefined ? [] : sim.reached(cmd.address);
        flashes.note(sim, cmd, at, numbered ? tx : undefined, { units, unsure: unsure(cmd) });
        // A copy goes on as the count it was made from would, part way through a change too.
        flashes = flashes.copy();
      }
    });
    return new Map(
      flashes.turns(sim).map((t) => [`${t.scope} ${t.what}`, t.times.length] as const),
    );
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

  it('a colour loaded and shown is over, so the level after it is the same change', () => {
    const b = short(1);
    const red = rgbwafCommands(b, [254, 0, 0, 0, 0, 255], true);
    const blue = rgbwafCommands(b, [0, 0, 254, 0, 0, 255], true);
    // From blue at a low level, to red and then up: strong red came once.
    const lit = [...blue, c('DAPC', b, 100)];
    expect(count([lit, [...red, c('DAPC', b, 200)], blue]).get('B red')).toBe(2);
    expect(count([lit, [...red, c('DAPC', b, 200), c('DAPC', b, 100)]]).get('B red')).toBe(2);
    // White to red is darker and the level is far brighter: up as a whole, as the light before it was.
    const white = [...rgbwafCommands(b, [254, 254, 254, 0, 0, 255], true), c('DAPC', b, 100)];
    expect(count([white, [...red, c('DAPC', b, 200)]]).get('B brightness')).toBe(1);
  });

  it('a light that goes off while another fades up is a flash, in the room and in a light of both', () => {
    const a = short(0);
    const txs = [
      [c('DAPC', short(1), 200)],
      [c('DTR0', undefined, 9), c('SET_FADE_TIME', a), c('DAPC', a, 254)],
      [c('OFF', short(1))],
    ];
    // Down at once, then up with the fade.
    expect(count(txs).get('room brightness')).toBe(3);
    const one = count(txs, Simulator.bench(), true, undefined, () => 'both');
    expect(one.get('both brightness')).toBe(3);
  });

  it('in a light of five outputs, one that steps while another fades the other way is a flash', () => {
    // A bright tape beside it hides this from the room.
    const a = short(0);
    const up = [c('DTR0', undefined, 9), c('SET_FADE_TIME', short(4)), c('DAPC', short(4), 254)];
    const txs = [[c('DAPC', a, 254)], [c('DAPC', short(5), 170)], up, [c('DAPC', short(5), 120)]];
    const got = count(txs, Simulator.bench({ tapeB: '5C' }), true, undefined, (u) =>
      u.gear.shortAddress === 0 ? 'A' : 'B',
    );
    // On, then down at once and up again with the fade.
    expect(got.get('B brightness')).toBe(3);
    expect(got.get('room brightness')).toBe(1);
  });

  it('where one output fades into another, the dark moment half way is a flash', () => {
    const a = short(0);
    const w = short(4);
    const k = short(5);
    const lightOf = (u: SimUnit): string => (u.gear.shortAddress === 0 ? 'A' : 'B');
    const swap = (to: number, from: number): Command[] => [
      c('DAPC', short(to), 200),
      c('DAPC', short(from), 0),
    ];
    const fade = [c('DTR0', undefined, 2), c('SET_FADE_TIME', w), c('SET_FADE_TIME', k)];
    // A bright tape beside it hides this from the room.
    const lit = [c('DAPC', a, 254), c('DAPC', w, 200)];
    const five = () => Simulator.bench({ tapeB: '5C' });
    const b = (txs: Command[][]) =>
      count(txs, five(), true, undefined, lightOf).get('B brightness') ?? 0;
    // On, and then down to the middle and up again.
    expect(b([lit, fade, swap(5, 4)])).toBe(3);
    // Outputs that go the same way have no middle, and neither has one that fades by itself.
    expect(b([lit, fade, [c('DAPC', k, 200), c('DAPC', w, 230)]])).toBe(1);
    expect(b([lit, fade, [c('DAPC', w, 90)]])).toBe(2);
    // A small part of the light that changes hands is not a turn.
    expect(b([lit, fade, [c('DAPC', w, 196), c('DAPC', k, 60)]])).toBe(1);
  });

  it('one driver that fades from colour to colour is one change, however dark it is half way', () => {
    const b = short(1);
    const red = rgbwafCommands(b, [254, 0, 0, 0, 0, 255], true);
    const blue = rgbwafCommands(b, [0, 0, 254, 0, 0, 255], true);
    const fade = [c('DTR0', undefined, 2), c('SET_FADE_TIME', b)];
    const lit = [...red, c('DAPC', b, 200)];
    const got = count([lit, fade, blue]);
    // On, and down to the darker colour.
    expect(got.get('B brightness')).toBeLessThanOrEqual(2);
  });

  it('one driver that is brighter on its way from colour to colour is one change, cut short there too', () => {
    const b = short(1);
    const colour = (r: number, g: number, x: number) =>
      rgbwafCommands(b, [r, g, x, 0, 0, 255], false);
    const white = [...colour(254, 254, 254), c('DAPC', b, 254)];
    const blue = [...colour(0, 0, 254), c('DAPC', b, 254)];
    // Green at this level is as bright as blue was. A third of the way there, it is far brighter.
    const green = [...colour(0, 254, 0), c('DAPC', b, 169)];
    const wait = Array.from({ length: 20 }, () => c('DTR0', undefined, 0));
    const fade = [c('DTR0', undefined, 4), c('SET_FADE_TIME', b)];
    // On, and down to blue. Off from there is further down.
    expect(count([white, blue, fade, [...green, ...wait], [c('OFF', b)]]).get('B brightness')).toBe(
      2,
    );
  });

  describe('one driver that steps up while an earlier fade takes it down', () => {
    const b = short(1);
    const green = (g: number, on = true) => rgbwafCommands(b, [0, g, 0, 0, 0, 255], on);
    const fade = (v: number) => [c('DTR0', undefined, v), c('SET_FADE_TIME', b)];
    const lit = [...green(60), c('DAPC', b, 215)];

    it('goes up at each colour and down between them', () => {
      // On, then down with the fade; up and down again for each colour that follows.
      const got = count([
        lit,
        fade(7),
        [c('DAPC', b, 0)],
        fade(0),
        green(110),
        green(160),
        green(220),
      ]);
      expect(got.get('B brightness')).toBe(8);
      expect(got.get('room brightness')).toBe(8);
    });

    it('is seen in its own light when the other tape hides it from the room', () => {
      const other = [c('DAPC', short(0), 254)];
      const dim = [...green(20), c('DAPC', b, 150)];
      const got = count([other, dim, fade(7), [c('DAPC', b, 0)], fade(0), green(60), green(160)]);
      expect(got.get('B brightness')).toBe(6);
      expect(got.get('room brightness')).toBe(1);
    });

    it('goes up at each level, too, while a colour fades to dark', () => {
      const wait = Array.from({ length: 10 }, () => c('DTR0', undefined, 0));
      const got = count([
        [...green(254), c('DAPC', b, 100)],
        fade(3),
        [...green(0), ...wait],
        fade(0),
        [c('DAPC', b, 130), ...wait],
        [c('DAPC', b, 160), ...wait],
      ]);
      expect(got.get('B brightness')).toBe(6);
    });

    it('goes up at a raised lowest level, and the fade to off goes on from there', () => {
      const lowest = (v: number) => [c('DTR0', undefined, v), c('SET_MIN_LEVEL', b)];
      const got = count([lit, fade(3), [c('DAPC', b, 0)], lowest(230)]);
      expect(got.get('B brightness')).toBe(4);
    });

    it('goes down at a lowered highest level, and up again with the colour that was set before it', () => {
      const highest = [c('DTR0', undefined, 100), c('SET_MAX_LEVEL', b)];
      const got = count([[...green(20), c('DAPC', b, 215)], fade(4), [...green(254), ...highest]]);
      // On, down to the new limit at once, and up as the colour fades in.
      expect(got.get('B brightness')).toBe(3);
    });

    it('steps up at a colour that comes after a new highest level, as the fade goes on under both', () => {
      const lower = (v: number, ...then: Command[]) => [
        c('DTR0', undefined, v),
        c('SET_MAX_LEVEL', b),
        ...then,
      ];
      const start = [...green(60), c('DAPC', b, 215)];
      const got = (...changes: Command[][]) =>
        count([start, fade(8), [c('DAPC', b, 0)], fade(0), ...changes]).get('B brightness');
      // On, and down with the fade. Each change goes down to its limit, or on down, and up to its green.
      const changes = [
        lower(190, ...green(120)),
        lower(170, ...green(200)),
        lower(150, ...green(254)),
      ];
      expect(got(...changes)).toBeGreaterThanOrEqual(6);
      // The same as when the limit and the colour go one by one.
      expect(got(...changes)).toBe(got(...changes.flatMap((x) => [x.slice(0, 2), x.slice(2)])));
    });

    /** A green in three frames, so the fade before it is still going when it shows. */
    const quick = (g: number, ...then: Command[]) => [
      c('DTR1', undefined, g),
      c('DT8_SET_TEMPORARY_RGB', b),
      ...then,
    ];

    it('goes up at each colour when the same transaction starts the fade again', () => {
      const on = (g: number) => quick(g, c('DT8_ACTIVATE', b), c('DOWN', b));
      const start = [
        [...green(20), c('DAPC', b, 215)],
        [c('DTR0', undefined, 1), c('SET_FADE_RATE', b)],
        [c('DTR0', undefined, 0)],
        [c('DOWN', b)],
      ];
      // On and down, and then up and down again for each colour.
      const got = count([...start, on(40), on(80), on(160)]);
      expect(got.get('B brightness')).toBe(8);
      expect(got.get('room brightness')).toBe(8);
      const hidden = count([[c('DAPC', short(0), 254)], ...start, on(40), on(80), on(160)]);
      expect(hidden.get('B brightness')).toBe(8);
      expect(hidden.get('room brightness')).toBe(1);
    });

    it('goes up at a waiting colour that a level of 0 brings in', () => {
      const off = (g: number) => quick(g, c('DAPC', b, 0));
      // Colours of one kind fade in with the level. From one kind to the other the change is at once.
      const dark = [c('DAPC', b, 0)];
      const got = count([[...green(1), c('DAPC', b, 215)], fade(4), dark, off(254)]);
      expect(got.get('B brightness')).toBe(4);
      const blue = [...rgbwafCommands(b, [0, 0, 254, 0, 0, 255]), c('DAPC', b, 215)];
      const white = [...tcCommands(b, 250, false), c('DAPC', b, 0)];
      expect(count([blue, fade(5), dark, white]).get('B brightness')).toBe(4);
      // With no colour waiting it only goes down.
      expect(count([blue, fade(5), dark, dark]).get('B brightness')).toBe(2);
    });

    it('is one change as before when the colour and the level go together, or the fade is over', () => {
      expect(count([lit, fade(7), [...green(160), c('DAPC', b, 0)]]).get('B brightness')).toBe(2);
      // At a fade of 0 the level is there at once, so each colour only goes up.
      const got = count([lit, [c('DAPC', b, 100)], green(110), green(160)]);
      expect(got.get('B brightness')).toBe(3);
    });

    it('is one change when a level starts a fade and a colour after it shows at once', () => {
      const blue = [...rgbwafCommands(b, [0, 0, 254, 0, 0, 255]), c('DAPC', b, 215)];
      // White is far brighter than blue, and the level takes it further down than that. The two are one
      // step, as approved (S12b-N2).
      const white = [c('DAPC', b, 90), ...tcCommands(b, 250, true)];
      expect(count([blue, fade(5), white]).get('B brightness')).toBe(2);
    });

    it('goes off and on at each command, however slowly its colour fades under that', () => {
      const sim = Simulator.bench();
      const flashes = new FlashCount((u) => u.id);
      const at: number[] = [];
      const send = (t: number, ...cmds: Command[]): void => {
        for (const cmd of cmds) {
          for (const f of framesForAll([cmd])) sim.send(f, t, 0);
          flashes.note(sim, cmd, t, t, { units: sim.reached(b), unsure: [] });
        }
      };
      for (const f of framesForAll([...green(200), c('DAPC', b, 254)])) sim.send(f, 500, 0);
      // A fade of 16 s, which the colour takes.
      send(1000, c('DTR0', undefined, 10), c('SET_FADE_TIME', b), ...green(254));
      for (let i = 0; i < 7; i++) {
        at.push(2000 + 100 * i);
        send(2000 + 100 * i, c(i % 2 === 0 ? 'OFF' : 'RECALL_MAX_LEVEL', b));
      }
      const times = flashes
        .turns(sim)
        .find((t) => t.scope === 'B' && t.what === 'brightness')?.times;
      expect(times).toEqual(at);
      // Three flashes and a half in 0.6 s.
      expect(breach(times ?? [], 2600).ok).toBe(false);
    });
  });

  it('in the room, the dark moment inside one light counts, and the one between two tapes does not', () => {
    const lightOf = (u: SimUnit): string => (u.gear.shortAddress === 0 ? 'A' : 'B');
    const slow = (n: number): Command[] => [c('DTR0', undefined, 4), c('SET_FADE_TIME', short(n))];
    const swap = (to: number, from: number): Command[] => [
      c('DAPC', short(to), 200),
      c('DAPC', short(from), 0),
    ];
    const room = (sim: Simulator, from: number, to: number) =>
      count(
        [[c('DAPC', short(from), 200)], [...slow(from), ...slow(to)], swap(to, from)],
        sim,
        true,
        undefined,
        lightOf,
      ).get('room brightness');
    // On, then down to the middle and up again.
    expect(room(Simulator.bench({ tapeB: '5C' }), 4, 5)).toBe(3);
    // One tape fades into the other. It ends as bright as the other began, and that is what counts.
    expect(room(Simulator.bench({ b: da5l('C2') }), 0, 1)).toBe(1);
    // One white of tape B is dimmer than tape A.
    expect(room(Simulator.bench({ tapeB: '5C' }), 0, 5)).toBe(2);
  });

  it('red is strong in the room only when it is nearly all the light there is', () => {
    const red = rgbwafCommands(short(1), [254, 0, 0, 0, 0, 255], true);
    const lit = [c('DAPC', short(0), 200)];
    const got = count([lit, [...red, c('DAPC', short(1), 200)], [c('OFF', short(1))]]);
    expect(got.get('B red')).toBe(2);
    expect(got.get('room red')).toBe(0);
    const alone = count([[...red, c('DAPC', short(1), 200)], [c('OFF', short(1))]]);
    expect(alone.get('room red')).toBe(2);
  });

  it('a scene sets the level and the colour, so either one before or after it is another change', () => {
    const b = short(1);
    const scene = (n: number, arc: number, ch: Parameters<typeof rgbwafCommands>[1]): Command[] => [
      ...rgbwafCommands(b, ch, false),
      c('DTR0', undefined, arc),
      c('SET_SCENE', b, n),
    ];
    const setUp = [
      [c('DAPC', b, 200)],
      rgbwafCommands(b, [0, 0, 254, 0, 0, 255], true),
      scene(2, 200, [254, 0, 0, 0, 0, 255]),
      scene(3, 200, [0, 0, 254, 0, 0, 255]),
    ];
    const go = (n: number): Command => c('GO_TO_SCENE', b, n);
    const red = rgbwafCommands(b, [254, 0, 0, 0, 0, 255], true);
    const blue = rgbwafCommands(b, [0, 0, 254, 0, 0, 255], true);
    expect(count([...setUp, [go(2), go(3)]]).get('B red')).toBe(2);
    expect(count([...setUp, [...red, go(3)]]).get('B red')).toBe(2);
    expect(count([...setUp, [go(2), ...blue]]).get('B red')).toBe(2);
    expect(count([...setUp, [go(2), c('OFF', b)]]).get('B red')).toBe(2);
    expect(count([...setUp, [c('OFF', b), go(3)]]).get('B brightness')).toBe(3);
  });

  it('a light that goes to a darker colour and then to full by a RESET goes down and up', () => {
    const b = short(1);
    const white = [...rgbwafCommands(b, [254, 254, 254, 0, 0, 255], true), c('DAPC', b, 180)];
    const red = rgbwafCommands(b, [254, 0, 0, 0, 0, 255], true);
    // A RESET counts as a level and a colour, so the darker moment before it is not hidden.
    expect(count([white, [...red, c('RESET', b)]]).get('B brightness')).toBe(3);
  });

  it('two steps of colour temperature are two changes', () => {
    const a = short(0);
    const step = c('DT8_TC_STEP_WARMER', a);
    const flashes = new FlashCount((u) => u.id);
    const sim = Simulator.bench();
    for (const f of framesForAll([...tcCommands(a, 200, true), c('DAPC', a, 200)]))
      sim.send(f, 1000, 0);
    let at = 2000;
    const begun: number[] = [];
    for (const cmd of [step, step, step]) {
      for (const f of framesForAll([cmd])) sim.send(f, (at += 30), 0);
      // Gear that is not known counts a turn for each change, dated at the change.
      flashes.note(sim, cmd, at, 7, { units: [], unsure: [{ id: 'x', light: 'x' }] });
      begun.push(at);
    }
    const x = flashes.turns(sim).find((t) => t.scope === 'x' && t.what === 'brightness');
    expect(x?.times).toEqual(begun);
    const x2 = (cmds: readonly Command[]) =>
      count([cmds], Simulator.bench(), true, () => [{ id: 'x', light: 'x' }]).get('x brightness');
    expect(x2([step, c('GO_TO_SCENE', a, 1)])).toBe(2);
    // A level and a step of colour are one change.
    expect(x2([c('DAPC', a, 100), step])).toBe(1);
  });

  it('a broadcast after one light was set is another change, and other lights are not', () => {
    const a = short(0);
    const b = short(1);
    const got = count([[c('DAPC', a, 200), c('OFF', broadcast), c('DAPC', broadcast, 200)]]);
    expect(got.get('A brightness')).toBe(3);
    expect(got.get('B brightness')).toBe(1);
    // One after the other, the room only gets brighter.
    expect(count([[c('DAPC', a, 200), c('DAPC', b, 200)]]).get('room brightness')).toBe(1);
  });

  it('commands with no transaction are each a change of their own', () => {
    const b = short(1);
    const red = rgbwafCommands(b, [254, 0, 0, 0, 0, 255], true);
    const blue = rgbwafCommands(b, [0, 0, 254, 0, 0, 255], true);
    const txs = [[c('DAPC', b, 200)], blue, red, [c('OFF', b)]];
    const all = [txs.flat()];
    // In one transaction the last colour and OFF are one change. Apart, red came and went.
    expect(count(all, Simulator.bench(), false).get('B red')).toBe(2);
    const sim = Simulator.bench({ b: da5l('C2') });
    const apart = count([[c('DAPC', short(0), 200), c('OFF', b)]], sim, false);
    expect(apart.get('A brightness')).toBe(1);
  });

  it('gear that is not known counts for its own light and the room, not for another light', () => {
    const a = short(0);
    const got = count(
      [[c('DAPC', a, 200)], [c('DAPC', a, 201)], [c('DAPC', a, 202)]],
      Simulator.bench(),
      true,
      () => [{ id: 'x', light: 'x' }],
    );
    expect(got.get('A brightness')).toBe(1);
    expect(got.get('x brightness')).toBe(3);
    expect(got.get('room brightness')).toBe(3);
  });

  it('goes on from the light as it was when a change that is not known is cut short', () => {
    const wait = (n: number) => Array.from({ length: n }, () => c('DTR0', undefined, 0));
    const fade = (v: number, ...on: number[]) => [
      c('DTR0', undefined, v),
      ...on.map((n) => c('SET_FADE_TIME', short(n))),
    ];
    // Not known for the one level that begins the change.
    const unread = (value: number) => (cmd: Command) =>
      cmd.id === 'DAPC' && cmd.value === value ? [{ id: 'x', light: 'B' }] : [];
    // One white of tape B fades into the other, and is cut short in the dark between them.
    const swap = [c('DAPC', short(5), 201), c('DAPC', short(4), 0), ...wait(13)];
    const five = count(
      [[c('DAPC', short(4), 200)], fade(2, 4, 5), swap, fade(0, 5), [c('DAPC', short(5), 200)]],
      Simulator.bench({ tapeB: '5C' }),
      true,
      unread(201),
      () => 'B',
    );
    // On, down into the dark, and back up at once.
    expect(five.get('B brightness')).toBe(3);
    // One driver that fades to green as its level fades down is brighter on the way than at either end.
    const colour = (g: number, x: number, on: boolean) =>
      rgbwafCommands(short(1), [0, g, x, 0, 0, 255], on);
    const one = count(
      [
        [...colour(0, 254, false), c('DAPC', short(1), 254)],
        fade(5, 1),
        colour(254, 0, true),
        fade(7, 1),
        [c('DAPC', short(1), 100), ...wait(20)],
        fade(0, 1),
        [c('DAPC', short(1), 215)],
      ],
      Simulator.bench(),
      true,
      unread(100),
    );
    // On, one for the change that is not known, down at once, and up as the green goes on.
    expect(one.get('B brightness')).toBe(4);
  });

  it('gear that is lost while it is lit leaves the room before the next change, and is no turn of it', () => {
    const sim = Simulator.bench({ b: da5l('C2') });
    const flashes = new FlashCount((u) => u.id);
    let at = 1000;
    const send = (cmd: Command, known: (u: SimUnit) => boolean): void => {
      for (const f of framesForAll([cmd])) sim.send(f, (at += 30), 0);
      const units = cmd.address === undefined ? [] : sim.reached(cmd.address);
      const lost = units.filter((u) => !known(u));
      flashes.note(sim, cmd, at, at, {
        units: units.filter(known),
        unsure: lost.map((u) => ({ id: u.id, light: u.id })),
        hidden: new Set(sim.all.filter((u) => !known(u)).map((u) => u.id)),
      });
    };
    send(c('DAPC', short(0), 120), () => true);
    send(c('DAPC', short(1), 200), () => true);
    // The second tape's fade time is lost on its way, so what that tape does from here on is not known.
    const first = (u: SimUnit): boolean => u.id === 'A';
    send(c('DTR0', undefined, 4), () => true);
    send(c('SET_FADE_TIME', short(0)), () => true);
    send(c('SET_FADE_TIME', short(1)), first);
    send(c('DAPC', broadcast, 230), first);
    const room = flashes.turns(sim).find((t) => t.scope === 'room' && t.what === 'brightness');
    // Up with the first two, and up with the fade.
    expect(room?.times).toEqual([1030, at]);
  });

  it('each light a group or a broadcast reaches is counted, and the room once', () => {
    const got = count([[c('DAPC', broadcast, 200)], [c('OFF', broadcast)]]);
    expect(got.get('A brightness')).toBe(2);
    expect(got.get('B brightness')).toBe(2);
    expect(got.get('room brightness')).toBe(2);
  });

  it('each output of one light is a step, and one driver’s colour and level are one', () => {
    const five = () => Simulator.bench({ tapeB: '5C' });
    const tape = (): string => 'tape';
    const cool = [c('DAPC', short(5), 200), c('DAPC', short(4), 0)];
    const lit = [c('DAPC', short(4), 200)];
    const swap = count([lit, cool], five(), true, undefined, tape);
    // It was going up already, so the first white's half of the swap is no turn. Its other half is.
    expect(swap.get('tape brightness')).toBe(2);
    expect(
      count([lit, cool, lit, cool], five(), true, undefined, tape).get('tape brightness'),
    ).toBe(4);
    const b = short(1);
    const dim = [...rgbwafCommands(b, [254, 0, 0, 0, 0, 255], true), c('DAPC', b, 254)];
    const white = [...rgbwafCommands(b, [254, 254, 254, 0, 0, 255], true), c('DAPC', b, 200)];
    // White to red is far darker, and the level takes it back to much the same: no turn.
    expect(count([white, dim]).get('B brightness')).toBe(1);
  });

  it('another light between one driver’s colour and its level is a step of the room, not of the light', () => {
    const [a, b] = [short(0), short(1)];
    const white = [...rgbwafCommands(b, [254, 254, 254, 0, 0, 255], true), c('DAPC', b, 180)];
    const mixed = [
      ...rgbwafCommands(b, [254, 0, 0, 0, 0, 255], true),
      c('DAPC', a, 1),
      c('DAPC', b, 254),
    ];
    const got = count([white, mixed]);
    // To red at once is darker, which the room shows. The light alone ends as bright as it was.
    expect(got.get('room brightness')).toBe(3);
    expect(got.get('B brightness')).toBeLessThan(3);
  });

  it('a light that goes up to its lowest level before it goes off is up and down, when its colour is set after that', () => {
    const a = short(0);
    const quick = (v: number) => [c('DTR0', undefined, 0x10 + v), c('SET_EXTENDED_FADE_TIME', a)];
    const lowest = (v: number) => [c('DTR0', undefined, v), c('SET_MIN_LEVEL', a)];
    const wait = Array.from({ length: 15 }, () => c('DTR0', undefined, 0));
    const got = count([
      [c('DAPC', a, 220)],
      quick(9),
      // On its way to off its lowest level is raised, which lifts it. By the next line it is below that.
      [c('DAPC', a, 0)],
      [...lowest(215), ...quick(0)],
      wait,
      // Up to 215 and off in 0.1 s. The colour comes after that, while it is dark.
      [c('DAPC', a, 0), ...tcCommands(a, 300, true)],
      [c('DAPC', a, 220)],
    ]);
    // On, down, up at the raised level, down, up again, off, and on.
    expect(got.get('A brightness')).toBe(7);
  });

  it('a tape that goes off, with its colour set after it, is one turn in a room where two whites cross slowly', () => {
    const [a, w, k] = [short(0), short(4), short(5)];
    const lightOf = (u: SimUnit): string => (u.gear.shortAddress === 0 ? 'A' : 'B');
    const slow = [c('DTR0', undefined, 7), c('SET_FADE_TIME', w), c('SET_FADE_TIME', k)];
    const got = count(
      [
        [c('DAPC', a, 200)],
        [c('DAPC', w, 200)],
        [c('DTR0', undefined, 0x10), c('SET_EXTENDED_FADE_TIME', a)],
        slow,
        [c('DAPC', k, 200), c('DAPC', w, 0)],
        // Off in 0.1 s. By the time its colour is set it is dark.
        [c('DAPC', a, 0), ...tcCommands(a, 300, true)],
      ],
      Simulator.bench({ tapeB: '5C' }),
      true,
      undefined,
      lightOf,
    );
    // On, down as the tape goes off, and up as the second white comes.
    expect(got.get('room brightness')).toBe(3);
  });

  it('a tape that goes off, with its colour set after it, is one turn in a room where the other holds its level', () => {
    const [a, b] = [short(0), short(1)];
    const slow = (v: number) => [c('DTR0', undefined, v), c('SET_FADE_TIME', a)];
    const got = count([
      [c('DAPC', a, 200)],
      [...tcCommands(b, 250, true), c('DAPC', b, 200)],
      // A fade of 5.7 s to the level it has. It goes on while the colour is set at once.
      slow(7),
      [c('DAPC', a, 200)],
      slow(0),
      tcCommands(a, 300, true),
      [c('DTR0', undefined, 0x10), c('SET_EXTENDED_FADE_TIME', b)],
      [c('DAPC', b, 0), ...tcCommands(b, 300, true)],
    ]);
    // On, and down as the other tape goes off.
    expect(got.get('room brightness')).toBe(2);
  });

  it('a change that goes on for more than a second does not hide the flashes just before it', () => {
    const b = short(1);
    for (const last of [3000, 3400]) {
      const sim = Simulator.bench();
      const flashes = new FlashCount((u) => u.id);
      const send = (t: number, tx: number, id: string): void => {
        const cmd = c(id, b);
        for (const f of framesForAll([cmd])) sim.send(f, t, 0);
        flashes.note(sim, cmd, t, tx, { units: sim.reached(b), unsure: [] });
      };
      for (let i = 0; i < 6; i++) send(1000 + 100 * i, i, i % 2 === 0 ? 'RECALL_MAX_LEVEL' : 'OFF');
      // The seventh turn in a second begins it. It ends more than a second later.
      send(1950, 6, 'RECALL_MAX_LEVEL');
      send(last, 6, 'OFF');
      const times = flashes
        .turns(sim)
        .find((t) => t.scope === 'B' && t.what === 'brightness')?.times;
      expect(breach(times ?? [], 1950), String(last)).toEqual({ ok: false, waitMs: 50 });
    }
  });

  it('commands that reach nothing, or change no light, are none', () => {
    expect(count([[c('DAPC', group(3), 200)], [c('QUERY_STATUS', short(0))]]).size).toBe(0);
  });

  it('two lights that go opposite ways are seen between the two, in the room and not in either', () => {
    const got = count(
      [
        [c('DAPC', short(0), 200)],
        [c('OFF', short(0)), c('DAPC', short(1), 200)],
        [c('DAPC', short(0), 200), c('OFF', short(1))],
      ],
      Simulator.bench({ b: da5l('C2') }),
    );
    // On, then off and on again, then twice as bright and back.
    expect(got.get('room brightness')).toBe(4);
    expect(got.get('A brightness')).toBe(3);
    expect(got.get('B brightness')).toBe(2);
  });

  it('in the room, two lights that fade on are read together in order, so what one does counts once', () => {
    const [a, b] = [short(0), short(1)];
    const green = (g: number) => rgbwafCommands(b, [0, g, 0, 0, 0, 255], true);
    const fade = (v: number) => [c('DTR0', undefined, v), c('SET_FADE_TIME', broadcast)];
    const got = count([
      [...green(60), c('DAPC', broadcast, 215)],
      fade(7),
      [c('DAPC', a, 0), c('DAPC', b, 0)],
      fade(0),
      tcCommands(a, 300, true),
      green(254),
    ]);
    // On, down with both fades, up at the brighter green and down again as both go on.
    expect(got.get('room brightness')).toBe(4);
  });

  it('a level that brings in a colour and a step of colour after it are two changes', () => {
    const a = short(0);
    const txs = [[...tcCommands(a, 300, false), c('DAPC', a, 100), c('DT8_TC_STEP_WARMER', a)]];
    // Gear that is not known counts a turn for each change.
    const got = count(txs, Simulator.bench(), true, () => [{ id: 'x', light: 'x' }]);
    expect(got.get('x brightness')).toBe(2);
  });

  it('a scene that brings in a waiting colour counts the same, whatever its number', () => {
    const b = short(1);
    const blue = [...rgbwafCommands(b, [0, 0, 254, 0, 0, 255], true), c('DAPC', b, 200)];
    const store = [0, 1].flatMap((n) => [c('DTR0', undefined, 120), c('SET_SCENE', b, n)]);
    const fade = [c('DTR0', undefined, 4), c('SET_FADE_TIME', b)];
    const turns = (n: number) =>
      count([blue, store, fade, [...tcCommands(b, 300, false), c('GO_TO_SCENE', b, n)]]).get(
        'B brightness',
      );
    // Scene 0 is not taken for switching off.
    expect(turns(0)).toBe(turns(1));
  });

  it('a light is read on its way when another light follows in the same transaction', () => {
    const lightOf = (u: SimUnit): string => (u.gear.shortAddress === 0 ? 'A' : 'B');
    const [a, w, k] = [short(0), short(4), short(5)];
    const fade = [c('DTR0', undefined, 2), c('SET_FADE_TIME', w), c('SET_FADE_TIME', k)];
    const swap = [c('DAPC', k, 200), c('DAPC', w, 0)];
    const lit = [c('DAPC', a, 254), c('DAPC', w, 200)];
    const b = (...txs: Command[][]) =>
      count([lit, fade, ...txs], Simulator.bench({ tapeB: '5C' }), true, undefined, lightOf).get(
        'B brightness',
      );
    // On, and then down to the middle and up again.
    expect(b([...swap, c('DAPC', a, 250)])).toBe(3);
    // In a transaction of its own the other tape does not have this one judged again.
    expect(b(swap, [c('DAPC', a, 250)])).toBe(1);
  });

  it('one driver’s colour and a level for every light are one step of that driver', () => {
    const b = short(1);
    const white = [...rgbwafCommands(b, [254, 254, 254, 0, 0, 255], true), c('DAPC', b, 200)];
    const dim = [...rgbwafCommands(b, [254, 0, 0, 0, 0, 255], true), c('DAPC', broadcast, 254)];
    // White to red is far darker, and the level takes it back to much the same: no turn.
    expect(count([white, dim]).get('B brightness')).toBe(1);
    // The level can reach gear that is not known as well. That is another light too.
    const unsure = (x: Command) => (x.address === broadcast ? [{ id: 'x', light: 'x' }] : []);
    const got = count([white, dim], Simulator.bench(), true, unsure);
    expect(got.get('B brightness')).toBe(1);
  });

  it('an output that waits at its lowest level to go off still lights the tape as another flashes', () => {
    const [w, k] = [short(4), short(5)];
    // 100 ms for the one that flashes, and 11 s for the one that goes off.
    const fades = [
      ...[c('DTR0', undefined, 0x10), c('SET_EXTENDED_FADE_TIME', w)],
      ...[c('DTR0', undefined, 9), c('SET_FADE_TIME', k)],
    ];
    const lowest = [c('DAPC', k, 180), c('DTR0', undefined, 180), c('SET_MIN_LEVEL', k)];
    const wait = Array.from({ length: 5 }, () => c('DTR0', undefined, 0));
    const blink = [
      [c('DAPC', w, 150), ...wait],
      [c('OFF', w), ...wait],
    ];
    const txs = [lowest, fades, [c('DAPC', k, 0), ...wait], ...blink, ...blink];
    const five = Simulator.bench({ tapeB: '5C' });
    const got = count(txs, five, true, undefined, (u) => (u.gear.shortAddress === 0 ? 'A' : 'B'));
    // On and brighter, down, up and down again. Where the first output is heading would hide the flash.
    expect(got.get('B brightness')).toBe(4);
  });

  it('a tape that becomes five outputs starts afresh, whatever a fade did to it as one driver', () => {
    const sim = Simulator.bench();
    const flashes = new FlashCount((u) => (u.gear.shortAddress === 0 ? 'A' : 'B'));
    let at = 1000;
    let tx = 0;
    const send = (...cmds: Command[]) => {
      tx++;
      for (const cmd of cmds) {
        for (const f of framesForAll([cmd])) sim.send(f, (at += 30), 0);
        const units = cmd.address === undefined ? [] : sim.reached(cmd.address);
        flashes.note(sim, cmd, at, tx, { units, unsure: [] });
      }
    };
    const b = short(1);
    const fade = (n: Address) => [c('DTR0', undefined, 7), c('SET_FADE_TIME', n)];
    send(c('DAPC', b, 200));
    send(...fade(b));
    send(c('DAPC', b, 0));
    // The level still fades as the colour changes, so the light is read on its way.
    send(...rgbwafCommands(b, [0, 254, 0, 0, 0, 255], true));
    sim.replaceDriver('B', Simulator.bench({ tapeB: '5C' }).unitsOf('B'));
    const w = short(4);
    send(c('DAPC', w, 200));
    send(...fade(w));
    send(c('DAPC', w, 90));
    // One output that fades down is a turn at its command, as in a tape that was always five outputs.
    const down = flashes.turns(sim).find((t) => t.scope === 'B' && t.what === 'brightness');
    expect(down?.times.at(-1)).toBe(at);
  });
});

describe('one command to several outputs that may have gone out sooner than it is dated', () => {
  /** Whites that change places by a scene over 0.4 s, cut short 150 ms after it is dated. */
  const turnsOf = (
    early: number,
    address: Address,
    next: Command = c('GO_TO_SCENE', group(15), 1),
  ): number => {
    const sim = Simulator.bench({ tapeB: '5C' });
    const flashes = new FlashCount((u) => (u.gear.shortAddress === 0 ? 'A' : 'B'));
    const store = (n: number, slot: number, arc: number): Command[] => [
      c('DTR0', undefined, arc),
      c('SET_SCENE', short(n), slot),
    ];
    const five = group(15);
    const all: Command[] = [
      ...[4, 5].map((n) => c('ADD_TO_GROUP', short(n), 15)),
      ...[...store(4, 1, 200), ...store(5, 1, 0), ...store(4, 2, 0), ...store(5, 2, 200)],
      c('DAPC', short(4), 200),
      c('DTR0', undefined, 0x13),
      c('SET_EXTENDED_FADE_TIME', five),
    ];
    for (const [i, f] of framesForAll(all).entries()) sim.send(f, 1000 + 30 * i, 0);
    const at = 3000;
    for (const [cmd, t, by] of [
      [c('GO_TO_SCENE', address, 2), at, early],
      [next, at + 150, 0],
    ] as const) {
      for (const f of framesForAll([cmd])) sim.send(f, t, 0);
      const units = cmd.address === undefined ? [] : sim.reached(cmd.address);
      flashes.note(sim, cmd, t, t, { units, unsure: [] }, by);
    }
    const b = flashes.turns(sim).find((t) => t.scope === 'B' && t.what === 'brightness');
    return b?.times.length ?? 0;
  };

  it('is read as far on as it may have got, where that makes more turns', () => {
    // As dated it is still on its way down when it is cut short. 150 ms on, it is past the middle and
    // on its way up again, so going back makes one flash more.
    expect(turnsOf(150, group(15))).toBe(turnsOf(0, group(15)) + 2);
    // Not far enough on to make a turn of it.
    expect(turnsOf(20, group(15))).toBe(turnsOf(0, group(15)));
  });

  it('is read right up to the furthest it may have got, that moment too', () => {
    // The fade is read every 25 ms. The reading 275 ms on is the first that shows it on its way up.
    expect(turnsOf(124, group(15))).toBe(turnsOf(0, group(15)));
    expect(turnsOf(125, group(15))).toBe(turnsOf(0, group(15)) + 2);
  });

  it('is read as dated when it may only be darker by then, so fading on down is one way', () => {
    // Read further on, it would seem to come back up to where it was cut short, and go down again.
    const dimmer = c('DAPC', group(15), 60);
    expect(turnsOf(0, group(15), dimmer)).toBe(1);
    expect(turnsOf(40, group(15), dimmer)).toBe(1);
  });

  it('is read as dated when it moves one output', () => {
    expect(turnsOf(150, short(4))).toBe(turnsOf(0, short(4)));
  });
});

describe('commands at the times a bus sends them', () => {
  const [a, b] = [short(0), short(1)];
  /** When a command arrived, its transaction, and how much sooner it may have gone out. */
  type Sent = readonly [at: number, tx: number, cmd: Command, early?: number];

  /**
   * Set the gear up, and then count the turns that the commands after it make. With `unread`, the units
   * it names are gear whose light is not known, as on hardware.
   */
  function turnsOf(
    sim: Simulator,
    setUp: readonly Command[],
    sent: readonly Sent[],
    unread?: ReadonlySet<string>,
  ): Map<string, number> {
    const lightOf = (u: SimUnit): string => (u.gear.shortAddress === 0 ? 'A' : 'B');
    const flashes = new FlashCount(lightOf);
    for (const [i, f] of framesForAll(setUp).entries()) sim.send(f, 1000 + 30 * i, 0);
    for (const [at, tx, cmd, early] of sent) {
      for (const f of framesForAll([cmd])) sim.send(f, at, 0);
      const all = cmd.address === undefined ? [] : sim.reached(cmd.address);
      const known = (u: SimUnit): boolean => unread?.has(u.id) !== true;
      const reached = {
        units: all.filter(known),
        unsure: all.filter((u) => !known(u)).map((u) => ({ id: u.id, light: lightOf(u) })),
        ...(unread === undefined ? {} : { hidden: unread }),
      };
      flashes.note(sim, cmd, at, tx, reached, early);
    }
    return new Map(flashes.turns(sim).map((t) => [`${t.scope} ${t.what}`, t.times.length]));
  }

  const fade = (to: Address, time: number): Command[] => [
    c('DTR0', undefined, time),
    c('SET_FADE_TIME', to),
  ];
  /** A fade of 0.1 s times one more than `n`. */
  const quick = (to: Address, n: number): Command[] => [
    c('DTR0', undefined, 0x10 + n),
    c('SET_EXTENDED_FADE_TIME', to),
  ];
  const mix = (red: number, green: number, blue: number): Command[] =>
    rgbwafCommands(b, [red, green, blue, 0, 0, 255], true);
  /** The commands of one transaction, 30 ms apart, the last of them at `end`. */
  const upTo = (end: number, tx: number, cmds: readonly Command[]): Sent[] =>
    cmds.map((cmd, i) => [end - 30 * (cmds.length - 1 - i), tx, cmd]);

  it('a jump to full in the dark moment between two tapes that cross is one turn, with gear not known too', () => {
    // S12b-K1: what counts in the room is where each tape began and where it is heading.
    const lit = [c('DAPC', a, 200), ...fade(a, 4), ...fade(b, 4)];
    const cross: Sent[] = [
      [3000, 1, c('DAPC', a, 0)],
      [3030, 2, c('DAPC', b, 200)],
    ];
    const count = (sent: readonly Sent[]) =>
      turnsOf(Simulator.bench({ b: da5l('C2') }), lit, sent, new Set());
    const crossed = count(cross);
    expect(crossed.get('room brightness')).toBe(0);
    expect(crossed.get('room as modelled brightness')).toBe(0);
    // Half way, tape B goes to full: brighter than the room was, and that is the one turn.
    expect(count([...cross, [4000, 3, c('RECALL_MAX_LEVEL', b)]]).get('room brightness')).toBe(1);
  });

  it('a tape that was not read is a turn of the room each time, after a tape that keeps its level', () => {
    const both = (n: number): Sent[] => [
      [3000 + 100 * n, n, c('DAPC', a, 200)],
      [3030 + 100 * n, n, c('DAPC', b, 50 * n)],
    ];
    const sent = [1, 2, 3].flatMap(both);
    const got = turnsOf(Simulator.bench(), [c('DAPC', a, 200)], sent, new Set(['B']));
    expect(got.get('A brightness')).toBe(0);
    expect(got.get('room brightness')).toBe(3);
  });

  it('one driver that fades to a brighter level and a darker colour is one change, however it gets there', () => {
    // White to blue. The level gains more than the colour loses at first, and less at the end. The light
    // is brightest on the way, and that is known and not counted, as approved.
    const white = [...mix(254, 254, 254), c('DAPC', b, 150), ...fade(b, 2)];
    const look = upTo(3300, 1, [...mix(0, 0, 254), c('DAPC', b, 254)]);
    expect(turnsOf(Simulator.bench(), white, look).get('B brightness')).toBe(1);
  });

  it('a fade of the level that ends as a colour starts does not go on through the colour', () => {
    // Red gets brighter as green comes in, and then it is not strong any more. One fade is one change.
    const red = [...mix(100, 0, 0), c('DAPC', b, 200), ...quick(b, 4)];
    const down: Sent = [3000, 1, c('DAPC', b, 190)];
    const got = turnsOf(Simulator.bench(), red, [down, ...upTo(3500, 2, mix(254, 200, 0))]);
    // Red went down with the level, and went on down with the colour.
    expect(got.get('B red')).toBe(1);
  });

  it('a colour that lights one tape up as its level fades is seen in the room, whatever else hears it', () => {
    const green = [...mix(0, 200, 0), c('DAPC', b, 215), ...fade(b, 3)];
    const got = turnsOf(Simulator.bench(), green, [
      [4000, 1, c('DAPC', b, 0)],
      ...upTo(4170, 2, tcCommands(b, 250, false)),
      // White is brighter at once. By the next command the fade has taken it below where it was.
      [4200, 2, c('DT8_ACTIVATE', broadcast)],
      [4400, 2, c('DAPC', broadcast, 0)],
    ]);
    expect(got.get('B brightness')).toBe(3);
    expect(got.get('room brightness')).toBe(3);
  });

  it('red that goes off at the end of its fade has gone then, and not before', () => {
    const r = short(1);
    const sim = Simulator.bench({ tapeB: '5C' });
    const flashes = new FlashCount((u) => (u.gear.shortAddress === 0 ? 'A' : 'B'));
    const setUp = [c('DTR0', undefined, 0), c('SET_SCENE', r, 1), c('DAPC', r, 230), ...fade(r, 6)];
    for (const [i, f] of framesForAll(setUp).entries()) sim.send(f, 1000 + 30 * i, 0);
    // Its lowest level is raised as it fades to off, so a scene of 0 takes it up there first.
    for (const [at, tx, cmd] of [
      [3000, 1, c('DAPC', r, 0)],
      [3100, 2, c('DTR0', undefined, 200)],
      [3200, 2, c('SET_MIN_LEVEL', r)],
      [5500, 3, c('GO_TO_SCENE', r, 1)],
    ] as const) {
      for (const f of framesForAll([cmd])) sim.send(f, at, 0);
      const units = cmd.address === undefined ? [] : sim.reached(cmd.address);
      flashes.note(sim, cmd, at, tx, { units, unsure: [] });
    }
    const off = Math.max(...sim.unitsOf('B').map((u) => u.gear.settlesAt()));
    expect(off).toBeGreaterThan(9000);
    const red = flashes.turns(sim).find((t) => t.scope === 'B' && t.what === 'red');
    expect(Math.abs((red?.times.at(-1) ?? 0) - off)).toBeLessThan(1);
  });

  describe('to the whites of tape B', () => {
    const [w, k, whites] = [short(4), short(5), group(15)];
    const five = () => Simulator.bench({ tapeB: '5C' });
    const scene = (n: number, warm: number, cool: number): Command[] =>
      (
        [
          [w, warm],
          [k, cool],
        ] as const
      ).flatMap(([to, arc]) => [c('DTR0', undefined, arc), c('SET_SCENE', to, n)]);
    const go = (n: number): Command => c('GO_TO_SCENE', whites, n);
    const join = [c('ADD_TO_GROUP', w, 15), c('ADD_TO_GROUP', k, 15)];
    const swap = [...join, ...scene(1, 200, 0), ...scene(2, 0, 200), c('DAPC', w, 200)];

    it('outputs that cross one by one are read as dated, though each may have gone out sooner', () => {
      const count = (early: number) =>
        turnsOf(
          five(),
          [...swap, ...quick(whites, 3)],
          [
            [3000, 1, c('DAPC', k, 200), early],
            [3150, 1, c('DAPC', w, 0), early],
            [3280, 2, c('DAPC', w, 200), early],
          ],
        ).get('B brightness');
      // Down on the way to the middle, and up again.
      expect(count(0)).toBe(2);
      expect(count(150)).toBe(2);
    });

    it('a scene is read as far on as it may have got when it follows another output', () => {
      const count = (early: number) =>
        turnsOf(
          five(),
          [...swap, ...quick(whites, 3)],
          [
            [3000, 1, c('DAPC', short(1), 1)],
            [3150, 1, go(2), early],
            [3300, 2, go(1)],
          ],
        ).get('B brightness');
      expect(count(0)).toBe(2);
      expect(count(150)).toBe(4);
    });

    it('a fade that is stopped half way is not read on past where it stopped', () => {
      const count = (early: number) =>
        turnsOf(
          five(),
          [...join, c('DAPC', w, 200), ...fade(whites, 2)],
          [
            [3000, 1, c('DAPC', k, 200), early],
            [3030, 1, c('DAPC', w, 0), early],
            // A colour and then the level they are at, while both whites are about as dim as each other.
            [3480, 2, c('DT8_ACTIVATE', whites), early],
            [3510, 2, c('DAPC', whites, 255), early],
            [4500, 3, c('OFF', whites), early],
          ],
        ).get('B brightness');
      // Down to the middle, where it stays, and then off. It never comes up again.
      expect(count(0)).toBe(1);
      expect(count(150)).toBe(1);
    });

    it.each([0, 150])(
      'a slow scene cut short is no turn before the light has moved by a tenth (%i ms early)',
      (early) => {
        // The warm white waits at its lowest level to go off, while the cool one starts to rise.
        const lit = [...join, ...scene(1, 1, 150), ...scene(2, 0, 200), go(1), ...fade(whites, 6)];
        const sent = [1, 2, 3, 4].map((n): Sent => [
          3000 + 100 * n,
          n,
          go(n % 2 === 1 ? 2 : 1),
          early,
        ]);
        expect(turnsOf(five(), lit, sent).get('B brightness')).toBe(0);
      },
    );
  });

  it('a tape given a limit and then left alone does not change how the other one counts in the room', () => {
    const sent = (
      [
        [20, 235],
        [60, 195],
        [150, 160],
        [254, 135],
      ] as const
    ).flatMap(([green, arc], i) =>
      upTo(4000 + 300 * i, 10 + i, [...mix(0, green, 0), c('DAPC', b, arc)]),
    );
    const start = [c('OFF', a), ...mix(0, 254, 0), c('DAPC', b, 135)];
    const limit = (id: string, value: number): Sent[] => [
      [2900, 1, c('DTR0', undefined, value)],
      [3000, 1, c(id, a)],
    ];
    const count = (before: readonly Sent[]) =>
      turnsOf(Simulator.bench(), start, [...before, ...sent]).get('room brightness');
    const alone = count([]);
    expect(count(limit('SET_MIN_LEVEL', 1))).toBe(alone);
    expect(count(limit('SET_MAX_LEVEL', 200))).toBe(alone);
  });

  describe('a tape given a limit', () => {
    const looks = [
      [225, 166, 140],
      [103, 180, 116],
      [204, 128, 135],
      [96, 135, 142],
    ] as const;
    const start = [...mix(0, 96, 0), c('DAPC', b, 135), c('DAPC', a, 142)];
    /** Two rounds of the looks, 330 ms apart, after `before`. `also` is what else each one sends. */
    const count = (
      before: readonly Sent[],
      also: (other: number, i: number) => { limit?: number; level?: number } = () => ({}),
    ) => {
      const sent = [...looks, ...looks].flatMap(([green, arc, other], i) => {
        const { limit, level } = also(other, i);
        return [
          ...(limit === undefined
            ? []
            : upTo(3900 + 330 * i, 100 + i, [c('DTR0', undefined, limit), c('SET_MAX_LEVEL', a)])),
          ...upTo(4000 + 330 * i, 10 + i, [
            ...mix(0, green, 0),
            c('DAPC', b, arc),
            ...(level === undefined ? [] : [c('DAPC', a, level)]),
          ]),
        ];
      });
      return turnsOf(Simulator.bench(), start, [...before, ...sent]).get('room brightness');
    };

    it('and then changed with the other in one transaction is no turn of the room by that', () => {
      // No level is over any of the limits, so they move nothing.
      const limited = count([], (level, i) => ({ level, limit: 199 - i }));
      expect(limited).toBe(count([], (level) => ({ level })));
    });

    it('as it fades slowly is no turn of the room as the other one changes', () => {
      const down: Sent[] = [...fade(a, 11), c('DAPC', a, 100)].map((cmd, i) => [
        2000 + 30 * i,
        1,
        cmd,
      ]);
      const limit: Sent[] = [
        [2900, 2, c('DTR0', undefined, 199)],
        [3000, 2, c('SET_MAX_LEVEL', a)],
      ];
      expect(count([...down, ...limit])).toBe(count(down));
    });

    it('as it fades slowly is no red turn of the room as the other one turns red and gets brighter', () => {
      const down: Sent[] = [...fade(a, 10), c('DAPC', a, 100)].map((cmd, i) => [
        2000 + 30 * i,
        1,
        cmd,
      ]);
      const limit: Sent[] = [
        [2900, 2, c('DTR0', undefined, 199)],
        [3000, 2, c('SET_MAX_LEVEL', a)],
      ];
      const looks: Sent[] = [0, 1, 2, 3].flatMap((i) =>
        upTo(4000 + 400 * i, 10 + i, [
          ...(i % 2 === 0 ? mix(254, 0, 0) : mix(0, 0, 254)),
          c('DAPC', b, i % 2 === 0 ? 215 : 100),
        ]),
      );
      const lit = [...mix(0, 0, 254), c('DAPC', b, 100), c('DAPC', a, 120)];
      const red = (before: readonly Sent[]) =>
        turnsOf(Simulator.bench(), lit, [...before, ...looks]).get('room red');
      // On and off, twice.
      expect(red(down)).toBe(4);
      expect(red([...down, ...limit])).toBe(4);
    });
  });
});

describe('the light where outputs cross', () => {
  /** Two outputs of tape B that change places over a fade, from 1,000 ms. */
  function swap(up: number, down: number, fade = 4) {
    const sim = Simulator.bench({ tapeB: '5C' });
    const send = (at: number, ...cmds: Command[]) => {
      for (const f of framesForAll(cmds)) sim.send(f, at, 0);
    };
    const [w, k] = [short(4), short(5)];
    send(500, c('DAPC', w, 200), c('DAPC', k, 0));
    send(600, c('DTR0', undefined, fade), c('SET_FADE_TIME', w), c('SET_FADE_TIME', k));
    send(1000, c('DAPC', k, up), c('DAPC', w, down));
    const units = sim.unitsOf('B');
    const lum = (t: number) => units.reduce((x, u) => x + glowOf(u, t).lum, 0);
    return { units, lum, end: Math.max(...units.map((u) => u.gear.settlesAt())) };
  }

  it('finds the darkest moment, wherever it is', () => {
    for (const [up, down] of [
      [200, 0],
      [230, 60],
      [90, 0],
      [254, 170],
    ] as const) {
      const { units, lum, end } = swap(up, down);
      const way = crossing(units, 1000, end).lum;
      let least = Infinity;
      for (let t = 1000; t <= end; t++) least = Math.min(least, lum(t));
      const found = Math.min(...way.map((m) => m.light.lum));
      expect(found, String(up)).toBeLessThanOrEqual(least * 1.002);
      expect(found, String(up)).toBeGreaterThan(least * 0.99);
      // In order, and it ends where the light does.
      expect(way.map((m) => m.t)).toEqual([...way.map((m) => m.t)].sort((x, y) => x - y));
      expect(way.at(-1)?.light.lum).toBeCloseTo(lum(end), 6);
    }
  });

  it('is empty where nothing crosses', () => {
    const { units, end } = swap(220, 230);
    const straight = { lum: [], red: [] };
    expect(crossing(units, 1000, end)).toEqual(straight);
    expect(crossing(units, end + 10, end + 500)).toEqual(straight);
    expect(crossing(units.slice(0, 1), 1000, end)).toEqual(straight);
  });

  it('finds red that is strong only on the way, though every output goes the same way', () => {
    const sim = Simulator.bench({ tapeB: '5C' });
    const [r, g, b] = [short(1), short(2), short(3)];
    const all = [r, g, b];
    const send = (at: number, ...cmds: Command[]) => {
      for (const f of framesForAll(cmds)) sim.send(f, at, 0);
    };
    const to = (...v: number[]) => all.map((a, i) => c('DAPC', a, v[i]));
    send(500, ...to(200, 160, 78));
    send(600, c('DTR0', undefined, 4), ...all.map((a) => c('SET_FADE_TIME', a)));
    send(1000, ...to(116, 1, 76));
    const units = sim.unitsOf('B');
    const end = Math.max(...units.map((u) => u.gear.settlesAt()));
    const at = (t: number) => units.map((u) => glowOf(u, t)).reduce(add);
    const share = (x: Glow): number => x.red / x.all;
    // Not strong at either end.
    expect(strongRed(at(1000))).toBe(0);
    expect(strongRed(at(end))).toBe(0);
    const way = crossing(units, 1000, end);
    expect(way.lum).toEqual([]);
    let most = 0;
    for (let t = 1000; t <= end; t++) most = Math.max(most, share(at(t)));
    expect(most).toBeGreaterThan(0.8);
    expect(Math.max(...way.red.map((m) => share(m.light)))).toBeCloseTo(most, 3);
    // It came and went.
    const t = new Track(at(1000), 'outputs');
    t.begin(at(1000), 1000);
    t.reach(at(1000), at(end), false);
    expect(t.turns(way).red).toHaveLength(2);
    expect(t.turns(way).lum).toHaveLength(1);
  });

  it('reads strong red up to where it stops, which can be part way through a rise', () => {
    // Every output rises. Red is strong at the start, gets brighter, and is lost in the rest.
    const sim = Simulator.bench({ tapeB: '5C' });
    const [r, g, b] = [short(1), short(2), short(3)];
    const all = [r, g, b];
    const send = (at: number, ...cmds: Command[]) => {
      for (const f of framesForAll(cmds)) sim.send(f, at, 0);
    };
    const to = (...v: number[]) => all.map((a, i) => c('DAPC', a, v[i]));
    send(500, ...to(150, 40, 20));
    send(600, c('DTR0', undefined, 9), ...all.map((a) => c('SET_FADE_TIME', a)));
    send(1000, ...to(200, 200, 90));
    const units = sim.unitsOf('B');
    const end = Math.max(...units.map((u) => u.gear.settlesAt()));
    const at = (t: number) => units.map((u) => glowOf(u, t)).reduce(add);
    let lost = 1000;
    while (strongRed(at(lost)) > 0) lost += 0.25;
    expect(lost).toBeLessThan(end - 1000);
    const t = new Track(at(999), 'outputs');
    t.begin(at(999), 1000);
    t.reach(at(1000), at(end), false);
    const { red } = t.turns(crossing(units, 1000, end));
    // Up by 10%, then gone.
    expect(red).toHaveLength(2);
    expect(Math.abs((red[1] ?? 0) - lost)).toBeLessThan(1);
    expect(strongRed(at(red[0] ?? 0)) / strongRed(at(1000))).toBeCloseTo(1 / 0.9, 1);
  });

  it('dates a turn where the light passed 10%, however slow the fade and few the readings', () => {
    // 5.7 s, so the readings are 0.35 s apart.
    const { units, lum, end } = swap(230, 0, 7);
    const t = new Track(glow(lum(999)), 'outputs');
    t.begin(glow(lum(999)), 1000);
    t.reach(glow(lum(1000)), glow(lum(end)), false);
    const [down = 0, up = 0] = t.turns(crossing(units, 1000, end)).lum;
    let at = 1000;
    let hi = lum(at);
    while (lum(at) > 0.9 * hi) hi = Math.max(hi, lum(++at));
    expect(Math.abs(down - at)).toBeLessThan(40);
    let lo = lum(at);
    while (lum(at) < lo / 0.9 || lum(at) <= lo) lo = Math.min(lo, lum(++at));
    expect(Math.abs(up - at)).toBeLessThan(40);
  });

  it('is counted by a light that has gone on to its next change, at the time it was dark', () => {
    const t = new Track(glow(1), 'outputs');
    t.begin(glow(1), 0);
    t.reach(glow(1), glow(1), false);
    const dip = [
      { t: 100, light: glow(0.3) },
      { t: 200, light: glow(1) },
    ];
    const way = { lum: dip, red: dip };
    // Down at once from full, and past 10% on the way to 0.3 and back.
    const [down = 0, up = 0] = t.turns(way).lum;
    expect(down).toBeGreaterThan(0);
    expect(down).toBeLessThan(100);
    expect(up).toBeGreaterThan(100);
    expect(up).toBeLessThan(200);
    t.begin(glow(1), 300, way);
    t.reach(glow(0), glow(0), false);
    expect(t.turns().lum).toEqual([down, up, 300]);
  });

  /**
   * Tape B's outputs in 5C (red, green, blue, warm white, cool white) at one set of levels, and then sent
   * to another at 1,000 ms over a fade. `least` is the lowest level of the warm white.
   */
  function fadeFive(from: readonly number[], to: readonly number[], fade: number, least = 1) {
    const sim = Simulator.bench({ tapeB: '5C' });
    const send = (at: number, ...cmds: Command[]) => {
      for (const f of framesForAll(cmds)) sim.send(f, at, 0);
    };
    const set = (levels: readonly number[]) => levels.map((v, i) => c('DAPC', short(i + 1), v));
    send(500, ...set(from), c('DTR0', undefined, least), c('SET_MIN_LEVEL', short(4)));
    send(600, c('DTR0', undefined, fade), ...from.map((_, i) => c('SET_FADE_TIME', short(i + 1))));
    send(1000, ...set(to));
    return read(sim.unitsOf('B'));
  }

  /** One driver in C5 whose level is on its way from an earlier step when its colour is changed at 1,000 ms. */
  function fadeOne(
    [colour, level]: readonly [readonly number[], number],
    [nextColour, nextLevel]: readonly [readonly number[], number],
    fade: number,
  ) {
    const b = short(1);
    const sim = Simulator.bench();
    const send = (at: number, ...cmds: Command[]) => {
      for (const f of framesForAll(cmds)) sim.send(f, at, 0);
    };
    const show = ([r = 0, g = 0, x = 0]: readonly number[]) =>
      rgbwafCommands(b, [r, g, x, 0, 0, 255], true);
    send(500, ...show(colour), c('DAPC', b, level));
    send(600, c('DTR0', undefined, fade), c('SET_FADE_TIME', b));
    send(970, c('DAPC', b, nextLevel));
    send(1000, ...show(nextColour));
    return read(sim.unitsOf('B'), true);
  }

  /** The light of some units from 1,000 ms until it settles, and the turns the limit counts in it. */
  function read(units: readonly SimUnit[], goesOn = false) {
    const end = Math.max(...units.map((u) => u.gear.settlesAt()));
    const at = (t: number): Glow => units.map((u) => glowOf(u, t)).reduce(add);
    /** The first time from 1,000 ms on, to a quarter of a ms, that the light is as `is` says. */
    const when = (is: (g: Glow) => boolean): number => {
      let t = 1000;
      while (t < end && !is(at(t))) t += 0.25;
      return t;
    };
    const track = new Track(at(999), goesOn ? 'driver' : 'outputs');
    track.begin(at(999), 1000);
    track.reach(at(1000), at(end), false, goesOn);
    const way = crossing(units, 1000, end, goesOn);
    return { units, end, at, when, way, ...track.turns(way) };
  }

  it('has the outputs that stay lit in it, so a small part that changes hands beside them is no turn', () => {
    // Red gives way to green, which is a dark moment for the two. The warm white stays on.
    const pair = fadeFive([150, 0, 0, 0, 0], [0, 130, 0, 0, 0], 4);
    expect(pair.lum).toHaveLength(2);
    const lit = fadeFive([150, 0, 0, 230, 0], [0, 130, 0, 230, 0], 4);
    expect(lit.lum).toEqual([]);
    expect(lit.way.lum.length).toBeGreaterThan(0);
    for (const m of lit.way.lum) expect(m.light.lum).toBeCloseTo(lit.at(m.t).lum, 9);
  });

  it('is one change, made when it began, where a white fades up by itself beside strong red', () => {
    const one = fadeFive([200, 0, 0, 0, 0], [200, 0, 0, 200, 0], 7);
    // Red stops being strong part way through. It is the one step, as it is for brightness.
    expect(one.when((g) => strongRed(g) === 0)).toBeGreaterThan(2000);
    expect(one.way).toEqual({ lum: [], red: [] });
    expect(one.lum).toEqual([1000]);
    expect(one.red).toEqual([1000]);
  });

  it('takes a white that rises to its lowest level before it goes off as a step up and a step down', () => {
    const [r, w] = [short(1), short(4)];
    const sim = Simulator.bench({ tapeB: '5C' });
    const send = (at: number, ...cmds: Command[]) => {
      for (const f of framesForAll(cmds)) sim.send(f, at, 0);
    };
    send(100, c('DAPC', r, 200), c('DAPC', w, 160));
    send(150, c('DTR0', undefined, 4), c('SET_FADE_TIME', w));
    // Its lowest level is raised while it fades to off, and it is below that when it is sent off again.
    send(200, c('DAPC', w, 0), c('DTR0', undefined, 200), c('SET_MIN_LEVEL', w));
    send(1000, c('DAPC', w, 0));
    const { lum, red, when } = read(sim.unitsOf('B'));
    // Red beside it stays lit, and is strong until the white is up and again when it is off.
    expect(when((g) => strongRed(g) === 0)).toBeGreaterThan(1500);
    expect(lum).toHaveLength(2);
    expect(red).toHaveLength(2);
    expect([lum[0], red[0]]).toEqual([1000, 1000]);
  });

  it('finds strong red that shows for less than a tenth of a second in a fade of 2 s', () => {
    // Red stays as it is, blue gives way to green, and the mix passes through red between the two.
    const { red, at, end, when } = fadeFive([206, 47, 221, 0, 0], [207, 228, 23, 0, 0], 4);
    expect(strongRed(at(1000))).toBe(0);
    expect(strongRed(at(end))).toBe(0);
    const came = when((g) => strongRed(g) > 0);
    expect(red).toHaveLength(2);
    const [up = 0, down = 0] = red;
    expect(Math.abs(up - came)).toBeLessThan(1);
    expect(down - up).toBeGreaterThan(50);
    expect(down - up).toBeLessThan(100);
  });

  it('dates strong red that dims and stays strong where it has lost 10%, and not when the fade began', () => {
    const { red, lum, at, when } = fadeFive([254, 60, 0, 0, 0], [100, 1, 0, 0, 0], 7);
    const from = strongRed(at(1000));
    const passed = when((g) => strongRed(g) <= 0.9 * from);
    expect(passed).toBeGreaterThan(1100);
    expect(red).toHaveLength(1);
    // The readings are 0.35 s apart. Between two of them the light goes evenly by ratio.
    expect(Math.abs((red[0] ?? 0) - passed)).toBeLessThan(1);
    expect(lum).toEqual([1000]);
  });

  it('dates an output that goes off from its lowest level at the end of the fade', () => {
    // The warm white sinks to its lowest level while the cool one gets brighter, and then it is off.
    const { lum, at, end } = fadeFive([0, 0, 0, 185, 100], [0, 0, 0, 0, 180], 7, 180);
    expect(at(end).lum).toBeLessThan(0.6 * at(end - 1).lum);
    expect(lum).toHaveLength(2);
    expect(lum[1]).toBeCloseTo(end, 1);
  });

  it('finds the brightest moment of one driver whose colour gets brighter as its level goes down', () => {
    // Just over 10% brighter for a moment, and then down to off. The readings by themselves show less.
    const { lum, at, end } = fadeOne([[0, 21, 0], 169], [[0, 181, 0], 0], 4);
    let most = 0;
    for (let t = 1000; t <= end; t++) most = Math.max(most, at(t).lum);
    expect(1 - at(1000).lum / most).toBeGreaterThan(0.1);
    expect(1 - at(1000).lum / most).toBeLessThan(0.11);
    // Up to it and down again.
    expect(lum).toHaveLength(2);
  });

  it('dates strong red that comes part way through one driver’s fade where it comes', () => {
    // From green to red over 5.7 s, as the level goes down.
    const { red, when } = fadeOne([[0, 254, 0], 230], [[254, 0, 0], 200], 7);
    const came = when((g) => strongRed(g) > 0);
    expect(came).toBeGreaterThan(5000);
    expect(red).toHaveLength(1);
    expect(Math.abs((red[0] ?? 0) - came)).toBeLessThan(1);
  });

  it('dates strong red that is there only on the way to off', () => {
    // From green to red as the level goes down to off, so there is no red at either end.
    const { red, when } = fadeOne([[0, 254, 0], 230], [[254, 0, 0], 0], 7);
    const came = when((g) => strongRed(g) > 0);
    expect(came).toBeGreaterThan(5000);
    expect(red).toHaveLength(2);
    expect(Math.abs((red[0] ?? 0) - came)).toBeLessThan(1);
    expect(red[1]).toBeGreaterThan(came + 50);
  });

  it('finds a dip that is over before an output goes off from a raised lowest level', () => {
    const { lum, when, at, end } = fadeFive([0, 0, 0, 155, 89], [0, 0, 0, 0, 154], 4, 124);
    const from = at(1000).lum;
    const down = when((g) => g.lum <= 0.9 * from);
    expect(down).toBeLessThan(2000);
    // Down, up again as the cool one gets brighter, and down as the warm one goes off.
    expect(lum).toHaveLength(3);
    // The readings are 0.13 s apart, and the light does not go evenly between them here.
    expect(Math.abs((lum[0] ?? 0) - down)).toBeLessThan(20);
    expect(lum[2]).toBeCloseTo(end, 1);
  });

  it('in the room, dates strong red that is lost soon after the fade begins', () => {
    const sim = Simulator.bench({ tapeB: '5C' });
    const flashes = new FlashCount((u) => (u.gear.shortAddress === 0 ? 'A' : 'B'));
    const [r, g] = [short(1), short(2)];
    const send = (at: number, ...cmds: Command[]) => {
      for (const cmd of cmds) {
        for (const f of framesForAll([cmd])) sim.send(f, at, 0);
        const units = cmd.address === undefined ? [] : sim.reached(cmd.address);
        flashes.note(sim, cmd, at, at, { units, unsure: [] });
      }
    };
    send(500, c('DAPC', short(0), 113), c('DAPC', r, 199), c('DAPC', g, 84));
    send(600, c('DTR0', undefined, 7), c('SET_FADE_TIME', r), c('SET_FADE_TIME', g));
    send(3000, c('DAPC', r, 148), c('DAPC', g, 33));
    const at = (t: number) => sim.all.map((u) => glowOf(u, t)).reduce(add);
    let lost = 3000;
    while (strongRed(at(lost)) > 0) lost += 0.25;
    // Before the first reading of the fade, which is 0.35 s after it began.
    expect(lost).toBeGreaterThan(3200);
    expect(lost).toBeLessThan(3350);
    const red = flashes.turns(sim).find((t) => t.scope === 'room' && t.what === 'red');
    expect(Math.abs((red?.times.at(-1) ?? 0) - lost)).toBeLessThan(1);
  });

  it('finds a dip of just over 10% between two outputs that cross', () => {
    // The readings by themselves show less than 10%, and so does a point a little beside the darkest.
    for (const [from, to] of [
      [
        [168, 0, 0, 0, 36],
        [94, 0, 0, 0, 224],
      ],
      [
        [170, 0, 0, 104, 0],
        [1, 0, 0, 189, 0],
      ],
    ] as const) {
      const { lum, at, end } = fadeFive(from, to, 4);
      let least = Infinity;
      for (let t = 1000; t <= end; t++) least = Math.min(least, at(t).lum);
      expect(1 - least / at(1000).lum).toBeGreaterThan(0.1);
      expect(1 - least / at(1000).lum).toBeLessThan(0.101);
      // Down to it and up again.
      expect(lum).toHaveLength(2);
    }
  });

  it('finds strong red where red lights before green, on gear that dims in steps', () => {
    // With 200 steps an output is dark at the bottom of its fade. Red comes on first, by itself.
    const sim = Simulator.bench({ tapeB: '5C', b: da5l('5C', 'rgbwaf', { pwmSteps: 200 }) });
    const [r, g] = [short(1), short(2)];
    const send = (at: number, ...cmds: Command[]) => {
      for (const f of framesForAll(cmds)) sim.send(f, at, 0);
    };
    send(500, c('DAPC', r, 23), c('DAPC', g, 10));
    send(600, c('DTR0', undefined, 7), c('SET_FADE_TIME', r), c('SET_FADE_TIME', g));
    send(1000, c('DAPC', r, 110), c('DAPC', g, 142));
    const { red, at, when } = read(sim.unitsOf('B'));
    expect(at(1000).all).toBe(0);
    const came = when((x) => strongRed(x) > 0);
    const went = when((x) => x.all > 0 && strongRed(x) === 0);
    expect(went - came).toBeGreaterThan(250);
    expect(red).toHaveLength(2);
    expect(Math.abs((red[0] ?? 0) - came)).toBeLessThan(1);
    expect(Math.abs((red[1] ?? 0) - went)).toBeLessThan(1);
  });

  it('dates light that goes dark between two readings on its way there, not at the reading before', () => {
    const t = new Track(glow(1), 'outputs');
    t.begin(glow(1), 0);
    t.reach(glow(1), glow(1), false);
    const dark = [
      { t: 100, light: DARK },
      { t: 200, light: glow(1) },
    ];
    const [down = 0, up = 0] = t.turns({ lum: dark, red: dark }).lum;
    // 10% of the way down, and up from the dark reading.
    expect(down).toBeCloseTo(10, 6);
    expect(up).toBe(100);
  });

  it('in the room, reads strong red up to where it stops, which another tape brings forward', () => {
    const sim = Simulator.bench({ tapeB: '5C' });
    const flashes = new FlashCount((u) => (u.gear.shortAddress === 0 ? 'A' : 'B'));
    const [r, g] = [short(1), short(2)];
    let tx = 0;
    const send = (at: number, ...cmds: Command[]) => {
      tx++;
      for (const cmd of cmds) {
        for (const f of framesForAll([cmd])) sim.send(f, at, 0);
        const units = cmd.address === undefined ? [] : sim.reached(cmd.address);
        flashes.note(sim, cmd, at, tx, { units, unsure: [] });
      }
    };
    send(500, c('DAPC', short(0), 120), c('DAPC', r, 200));
    // 5.7 s, so the readings are 0.35 s apart.
    send(600, c('DTR0', undefined, 7), c('SET_FADE_TIME', r), c('SET_FADE_TIME', g));
    send(1000, c('DAPC', r, 150), c('DAPC', g, 100));
    const at = (t: number) => sim.all.map((u) => glowOf(u, t)).reduce(add);
    // The other tape is white, so red is strong for less long in the room than in its own light.
    let lost = 1000;
    while (strongRed(at(lost)) > 0) lost += 0.25;
    const red = (scope: string): number =>
      flashes
        .turns(sim)
        .find((t) => t.scope === scope && t.what === 'red')
        ?.times.at(-1) ?? 0;
    expect(Math.abs(red('room') - lost)).toBeLessThan(1);
    expect(red('B')).toBeGreaterThan(lost + 50);
  });
});
