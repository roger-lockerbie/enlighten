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
    // Over more than a second it is a slow change, as a long one through the hasseb is.
    expect(breach([0, 200, 400, 600, 800, 1000, 1200, 1400], 0)).toEqual({ ok: true });
    expect(breach([0, 160, 320, 480, 640, 800, 960], 0)).toEqual({ ok: false });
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
});

describe('one command to several outputs that may have gone out sooner than it is dated', () => {
  /** Whites that change places by a scene over 0.4 s, cut short 150 ms after it is dated. */
  const turnsOf = (early: number, address: Address): number => {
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
      [c('GO_TO_SCENE', five, 1), at + 150, 0],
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

  it('is read as dated when it moves one output', () => {
    expect(turnsOf(150, short(4))).toBe(turnsOf(0, short(4)));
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
});
