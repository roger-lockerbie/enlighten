import { describe, expect, it } from 'vitest';
import { arcToFraction } from '../dali/curve.ts';
import { DEFAULT_OUTPUTS_5C, type OutputOrder } from '../sim/profile.ts';
import {
  asChannels,
  colourBetween,
  fallsFirst,
  FIRST_COLOUR,
  fittingFade,
  highestArc,
  levelCommands,
  levelsFor,
  lightFrom,
  nearestArc,
  onOneSide,
  settleColour,
  type Fitting,
} from './fitting.ts';
import type { LookColour } from './look.ts';

const order = DEFAULT_OUTPUTS_5C;
const tc = (mirek: number): LookColour => ({ kind: 'tc', mirek });
const mix = (...channels: [number, number, number, number, number, number]): LookColour => ({
  kind: 'rgbwaf',
  channels,
});
const alone: Fitting = { address: 1, outputs: [1, 2, 3, 4, 5], order };
const grouped: Fitting = { ...alone, group: 15 };
const light = (levels: readonly number[]) => levels.reduce((s, v) => s + arcToFraction(v), 0);

describe('the levels of five outputs', () => {
  it('gives the nearest level to a share of full output', () => {
    for (let arc = 1; arc <= 254; arc++) expect(nearestArc(arcToFraction(arc))).toBe(arc);
    expect(nearestArc(0)).toBe(0);
    expect(nearestArc(arcToFraction(1) * 0.49)).toBe(0);
    expect(nearestArc(arcToFraction(1) * 0.51)).toBe(1);
    expect(nearestArc(2)).toBe(254);
  });

  it('lights one white at each end of the range, and shares the light between', () => {
    expect(levelsFor(order, { arc: 200, colour: tc(400) }).levels).toEqual([0, 0, 0, 200, 0]);
    expect(levelsFor(order, { arc: 200, colour: tc(160) }).levels).toEqual([0, 0, 0, 0, 200]);
    const { levels, lowered } = levelsFor(order, { arc: 200, colour: tc(280) });
    expect(lowered).toBe(false);
    expect(levels[3]).toBe(levels[4]);
    expect(light(levels)).toBeCloseTo(arcToFraction(200), 2);
  });

  it('lights white and colour together', () => {
    const { levels } = levelsFor(order, { arc: 150, colour: mix(254, 0, 0, 127, 0, 0) });
    expect(levels[0]).toBe(150);
    expect(levels[3]).toBeGreaterThan(120);
    expect(levels[3]).toBeLessThan(130);
    expect([levels[1], levels[2], levels[4]]).toEqual([0, 0, 0]);
  });

  it('follows the order of the outputs', () => {
    const turned: OutputOrder = ['WW', 'CW', 'B', 'G', 'R'];
    expect(levelsFor(turned, { arc: 100, colour: mix(254, 0, 0, 0, 0, 0) }).levels).toEqual([
      0, 0, 0, 0, 100,
    ]);
    expect(lightFrom(turned, [0, 0, 0, 0, 100])).toEqual({
      arc: 100,
      colour: mix(254, 0, 0, 0, 0, 0),
    });
  });

  it('scales a mix down to the ceiling as a whole', () => {
    const { levels, lowered } = levelsFor(
      order,
      { arc: 254, colour: mix(254, 127, 0, 254, 0, 0) },
      200,
    );
    expect(lowered).toBe(true);
    expect(light(levels)).toBeLessThan(arcToFraction(200) * 1.03);
    expect(light(levels)).toBeGreaterThan(arcToFraction(200) * 0.97);
    expect(levels[0]).toBe(levels[3]);
    expect(arcToFraction(levels[1] ?? 0) / arcToFraction(levels[0] ?? 0)).toBeCloseTo(0.5, 1);
    // One channel at the ceiling is what was asked for.
    expect(levelsFor(order, { arc: 200, colour: mix(254, 0, 0, 0, 0, 0) }, 200).lowered).toBe(
      false,
    );
  });

  it('says the highest level a mix fits under the ceiling at', () => {
    expect(highestArc(tc(300), 220)).toBe(220);
    expect(highestArc(mix(254, 0, 0, 0, 0, 0), 220)).toBe(220);
    expect(highestArc({ kind: 'none' }, 220)).toBe(220);
    for (const colour of [
      mix(254, 0, 0, 254, 0, 0),
      mix(20, 24, 254, 222, 32, 0),
      mix(254, 254, 254, 254, 254, 0),
    ])
      for (const ceiling of [1, 100, 220, 254]) {
        const top = highestArc(colour, ceiling);
        expect(top).toBeLessThanOrEqual(ceiling);
        if (top > 1) expect(levelsFor(order, { arc: top, colour }, ceiling).lowered).toBe(false);
        expect(levelsFor(order, { arc: top + 1, colour }, ceiling).lowered).toBe(true);
      }
  });

  it('is dark at 0, and lit at the lowest level', () => {
    expect(levelsFor(order, { arc: 0, colour: tc(300) }).levels).toEqual([0, 0, 0, 0, 0]);
    // Shared by three, level 1 is under half of level 1 on each. One of them stays on.
    expect(levelsFor(order, { arc: 1, colour: mix(100, 90, 80, 0, 0, 0) }).levels).toEqual([
      1, 0, 0, 0, 0,
    ]);
    // Every channel at 0 is dark at any level, as it is in C5.
    expect(levelsFor(order, { arc: 200, colour: mix(0, 0, 0, 0, 0, 0) }).levels).toEqual([
      0, 0, 0, 0, 0,
    ]);
  });

  it('comes on warm white with no colour asked for', () => {
    expect(levelsFor(order, { arc: 180, colour: { kind: 'none' } })).toEqual(
      levelsFor(order, { arc: 180, colour: FIRST_COLOUR }),
    );
  });
});

describe('the light five levels make', () => {
  it('reads whites as a colour temperature and the rest as channels', () => {
    expect(lightFrom(order, [0, 0, 0, 0, 0])).toEqual({ arc: 0, colour: { kind: 'none' } });
    expect(lightFrom(order, [0, 0, 0, 200, 0])).toEqual({ arc: 200, colour: tc(400) });
    expect(lightFrom(order, [0, 0, 0, 180, 180])).toMatchObject({ colour: tc(280) });
    expect(lightFrom(order, [150, 0, 0, 150, 0])).toEqual({
      arc: 150,
      colour: mix(254, 0, 0, 254, 0, 0),
    });
    expect(lightFrom(order, [])).toEqual({ arc: 0, colour: { kind: 'none' } });
  });
});

describe('a colour on top of another', () => {
  it('keeps the channels left alone, and puts the whites out from a colour temperature', () => {
    expect(settleColour(tc(300), { kind: 'none' })).toEqual(tc(300));
    expect(settleColour(mix(1, 2, 3, 4, 5, 6), tc(300))).toEqual(tc(300));
    expect(settleColour(mix(1, 2, 3, 4, 5, 6), mix(9, 255, 8, 255, 255, 255))).toEqual(
      mix(9, 2, 8, 4, 5, 6),
    );
    expect(settleColour(tc(300), mix(9, 7, 8, 255, 255, 255))).toEqual(mix(9, 7, 8, 0, 0, 0));
  });

  it('says a colour temperature as two whites', () => {
    expect(asChannels(tc(400))).toEqual([0, 0, 0, 254, 0, 0]);
    expect(asChannels(tc(160))).toEqual([0, 0, 0, 0, 254, 0]);
    expect(asChannels(mix(1, 2, 3, 255, 5, 255))).toEqual([1, 2, 3, 0, 5, 0]);
    expect(asChannels({ kind: 'none' })[3]).toBeGreaterThan(200);
  });

  it('finds the colour part way', () => {
    expect(colourBetween(tc(200), tc(300), 0.5)).toEqual(tc(250));
    expect(colourBetween(mix(254, 0, 0, 0, 0, 0), mix(0, 0, 254, 0, 0, 0), 0.5)).toEqual(
      mix(127, 0, 127, 0, 0, 0),
    );
    expect(colourBetween(tc(400), mix(200, 0, 0, 0, 0, 0), 0.5)).toEqual(mix(100, 0, 0, 127, 0, 0));
    expect(colourBetween({ kind: 'none' }, tc(300), 0.5)).toEqual(tc(300));
  });
});

describe('the frames for five outputs', () => {
  it('sends only what changes, with the rises first', () => {
    expect(levelCommands(alone, [0, 100, 0, 200, 0], [100, 0, 0, 200, 50])).toEqual([
      { id: 'DAPC', address: { kind: 'short', n: 2 }, value: 100 },
      { id: 'DAPC', address: { kind: 'short', n: 5 }, value: 0 },
      { id: 'DAPC', address: { kind: 'short', n: 1 }, value: 0 },
    ]);
    expect(levelCommands(alone, [1, 2, 3, 4, 5], [1, 2, 3, 4, 5])).toEqual([]);
  });

  it('can send the same change with the falls first, and what goes before the levels in its place', () => {
    const moves = levelCommands(alone, [0, 100, 0, 200, 0], [100, 0, 0, 200, 50]);
    const sequence = { id: 'ENABLE_DAPC_SEQUENCE', address: { kind: 'group', n: 15 } } as const;
    expect(fallsFirst([sequence, ...moves])).toEqual([sequence, moves[2], moves[1], moves[0]]);
    // The one it was made from is left as it was.
    expect(moves.map((c) => c.value)).toEqual([100, 0, 0]);
  });

  it('sends every output when the levels are not known, the lit ones first', () => {
    const cmds = levelCommands(alone, [0, 100, 0, 200, 0]);
    expect(cmds.map((c) => c.value)).toEqual([200, 100, 0, 0, 0]);
  });

  it('takes one frame for five equal levels in a group', () => {
    expect(levelCommands(grouped, [0, 0, 0, 0, 0], [100, 50, 0, 0, 0])).toEqual([
      { id: 'DAPC', address: { kind: 'group', n: 15 }, value: 0 },
    ]);
    // One output changing is one frame anyway, and goes to that output alone.
    expect(levelCommands(grouped, [0, 0, 0, 0, 0], [0, 50, 0, 0, 0])).toEqual([
      { id: 'DAPC', address: { kind: 'short', n: 2 }, value: 0 },
    ]);
    expect(levelCommands(alone, [0, 0, 0, 0, 0], [100, 50, 0, 0, 0])).toHaveLength(2);
  });

  it('sets a fade by the group, or on each with DTR0 sent once', () => {
    const fade = { kind: 'standard', value: 6 } as const;
    expect(fittingFade(grouped, fade)).toEqual([
      { id: 'DTR0', value: 6 },
      { id: 'SET_FADE_TIME', address: { kind: 'group', n: 15 } },
    ]);
    const each = fittingFade(alone, fade);
    expect(each.filter((c) => c.id === 'DTR0')).toHaveLength(1);
    expect(each.filter((c) => c.id === 'SET_FADE_TIME').map((c) => c.address)).toEqual(
      [1, 2, 3, 4, 5].map((n) => ({ kind: 'short', n })),
    );
  });
});

describe('a mixed look on gear that lights one side', () => {
  it('leaves a colour temperature and plain colours as they are', () => {
    const a = { arc: 100, colour: tc(300) };
    expect(onOneSide(a)).toEqual({ ...a, near: false });
    const b = { arc: 100, colour: mix(1, 2, 3, 0, 255, 0) };
    expect(onOneSide(b)).toEqual({ ...b, near: false });
  });

  it('shows whites alone as the colour temperature they make', () => {
    expect(onOneSide({ arc: 100, colour: mix(0, 0, 0, 254, 0, 0) })).toEqual({
      arc: 100,
      colour: tc(400),
      near: false,
    });
    expect(onOneSide({ arc: 100, colour: mix(0, 255, 0, 127, 127, 0) })).toEqual({
      arc: 100,
      colour: tc(280),
      near: false,
    });
    expect(onOneSide({ arc: 0, colour: mix(0, 0, 0, 100, 0, 0) }).arc).toBe(0);
  });

  it('shows white with a colour as the nearest colour, no dimmer', () => {
    expect(onOneSide({ arc: 100, colour: mix(200, 100, 0, 50, 0, 255) })).toEqual({
      arc: 100,
      colour: mix(250, 150, 50, 255, 255, 255),
      near: true,
    });
    const s = onOneSide({ arc: 100, colour: mix(254, 0, 0, 127, 0, 0) });
    expect(s.near).toBe(true);
    expect(s.arc).toBeGreaterThan(100);
    expect(s.colour).toEqual(mix(254, 85, 85, 255, 255, 255));
  });
});
