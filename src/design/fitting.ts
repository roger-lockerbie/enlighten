/**
 * Tape B in 5C (ADR 0029): one driver as five plain dimmers at five short addresses, driven as one
 * light. This turns a level and a colour into the five levels and back, so a saved look, sequence or
 * effect plays in either light type.
 *
 * It follows the driver in C5: an output gives the level's light times the channel's share. A colour
 * temperature shares the light between the two whites, with the total held.
 */
import { group, short } from '../dali/address.ts';
import { arcToFraction, fractionToArcFloor, STEP_RATIO } from '../dali/curve.ts';
import type { Command } from '../dali/codec.ts';
import { fadeCommands } from '../dali/sequences.ts';
import type { Channels, FadeSetting } from '../engine/engine.ts';
import {
  DEFAULT_OUTPUTS_5C,
  DEFAULT_SETTINGS,
  whiteShares,
  type OutputOrder,
} from '../sim/profile.ts';
import type { LookColour } from './look.ts';

/** Five outputs that make one light. */
export interface Fitting {
  /** The short address the light goes by: the first of the five. */
  readonly address: number;
  /** The five short addresses, in a row. */
  readonly outputs: readonly number[];
  /** What each address lights, in the same order. */
  readonly order: OutputOrder;
  /** A group that holds these five and nothing else, once it has been set and read back. */
  readonly group?: number;
}

/** A light as the app asks for it. */
export interface LightState {
  readonly arc: number;
  readonly colour: LookColour;
}

/** The colour temperatures the whites cover, coolest and warmest, in mirek. */
export const WHITE_LIMITS = {
  coolest: DEFAULT_SETTINGS.tcLimits.physicalCoolest,
  warmest: DEFAULT_SETTINGS.tcLimits.physicalWarmest,
} as const;

/** What a light with no colour asked for yet comes on as: the warm white of the safety profile. */
export const FIRST_COLOUR: LookColour = { kind: 'tc', mirek: 370 };

/** A colour fade this long or longer goes by way of the colour half way (ADR 0029). */
export const MIDPOINT_FROM_MS = 4000;

const CHANNEL = { R: 0, G: 1, B: 2, WW: 3, CW: 4 } as const;
const FULL = 254;
/** The light at level 1, the lowest there is. */
const LEAST = arcToFraction(1);

/** Each output's share of the light, in address order. */
function sharesOf(order: OutputOrder, colour: LookColour): number[] {
  const c = colour.kind === 'none' ? FIRST_COLOUR : colour;
  if (c.kind === 'tc') {
    const w = whiteShares(c.mirek);
    return order.map((o) => (o === 'WW' ? w.warm : o === 'CW' ? w.cool : 0));
  }
  return order.map((o) => {
    const v = c.kind === 'rgbwaf' ? c.channels[CHANNEL[o]] : 0;
    return v === 255 ? 0 : Math.min(FULL, Math.max(0, v)) / FULL;
  });
}

/** The arc level nearest to a share of full output. Under half of level 1 is off. */
export function nearestArc(fraction: number): number {
  if (fraction < LEAST / 2) return 0;
  const down = Math.max(1, fractionToArcFloor(fraction));
  if (down >= FULL) return FULL;
  const low = arcToFraction(down);
  return fraction / low > Math.sqrt(STEP_RATIO) ? down + 1 : down;
}

/**
 * The highest level a colour can be asked for with its outputs together under the ceiling. White and
 * colour together add up, so a pastel reaches the ceiling at a lower level than a plain colour. Above
 * this, every level gives the same light.
 */
export function highestArc(colour: LookColour, ceiling: number): number {
  const sum = sharesOf(DEFAULT_OUTPUTS_5C, colour).reduce<number>((a, b) => a + b, 0);
  if (sum <= 1) return ceiling;
  return Math.max(1, fractionToArcFloor(arcToFraction(ceiling) / sum));
}

/**
 * The five levels for a light, in address order. A mix whose outputs add up to more than the ceiling
 * is scaled down as a whole, so its hue stays. A light that is on always has an output on.
 */
export function levelsFor(
  order: OutputOrder,
  light: LightState,
  ceiling = FULL,
): { readonly levels: number[]; readonly lowered: boolean } {
  if (light.arc <= 0) return { levels: order.map((): number => 0), lowered: false };
  const shares = sharesOf(order, light.colour);
  const sum = shares.reduce<number>((a, b) => a + b, 0);
  const most = arcToFraction(ceiling);
  const asked = arcToFraction(light.arc);
  const lowered = asked * Math.max(1, sum) > most * (1 + 1e-9);
  const scale = lowered ? most / Math.max(1, sum) : asked;
  const levels = shares.map((s) => Math.min(ceiling, nearestArc(scale * s)));
  if (sum > 0 && !levels.some((v) => v > 0)) levels[shares.indexOf(Math.max(...shares))] = 1;
  return { levels, lowered };
}

/**
 * The light five levels make. Many lights give the same levels, so this is one of them: whites alone
 * read as a colour temperature, and anything else as channels with the brightest at full. A dark
 * light has no colour to read.
 */
export function lightFrom(order: OutputOrder, levels: readonly number[]): LightState {
  const f = order.map((_, i) => arcToFraction(levels[i] ?? 0));
  const of = (o: keyof typeof CHANNEL): number => f[order.indexOf(o)] ?? 0;
  const whites = of('WW') + of('CW');
  const colours = Math.max(of('R'), of('G'), of('B'));
  if (whites <= 0 && colours <= 0) return { arc: 0, colour: { kind: 'none' } };
  if (colours <= 0) {
    const { coolest, warmest } = WHITE_LIMITS;
    return {
      arc: nearestArc(whites),
      colour: {
        kind: 'tc',
        mirek: Math.round(coolest + ((warmest - coolest) * of('WW')) / whites),
      },
    };
  }
  const most = Math.max(colours, of('WW'), of('CW'));
  const ch = (o: keyof typeof CHANNEL): number => Math.round((FULL * of(o)) / most);
  return {
    arc: nearestArc(most),
    colour: { kind: 'rgbwaf', channels: [ch('R'), ch('G'), ch('B'), ch('WW'), ch('CW'), 0] },
  };
}

/** A colour as channel levels, so that whites and colours can be mixed. */
export function asChannels(c: LookColour): Channels {
  if (c.kind === 'rgbwaf') {
    const [r, g, b, w, a, f] = c.channels.map((v) => (v === 255 ? 0 : v));
    return [r ?? 0, g ?? 0, b ?? 0, w ?? 0, a ?? 0, f ?? 0];
  }
  const s = whiteShares(c.kind === 'tc' ? c.mirek : 370);
  return [0, 0, 0, Math.round(FULL * s.warm), Math.round(FULL * s.cool), 0];
}

/**
 * The colour the light has once a new one is asked for: every channel is said. A channel left alone
 * (255) keeps its level when the light shows channels already. When the light shows a colour
 * temperature it is 0, because in C5 a colour puts the whites out, and a look has to end the same.
 */
export function settleColour(before: LookColour, next: LookColour): LookColour {
  if (next.kind === 'none') return before;
  if (next.kind === 'tc') {
    const { coolest, warmest } = WHITE_LIMITS;
    return { kind: 'tc', mirek: Math.min(warmest, Math.max(coolest, next.mirek)) };
  }
  const kept = before.kind === 'rgbwaf' ? asChannels(before) : ([0, 0, 0, 0, 0, 0] as const);
  const [r, g, b, w, a, f] = next.channels.map((v, i) => (v === 255 ? (kept[i] ?? 0) : v));
  return { kind: 'rgbwaf', channels: [r ?? 0, g ?? 0, b ?? 0, w ?? 0, a ?? 0, f ?? 0] };
}

/** The colour part way from one to another. Whites and colours mix, as five outputs can. */
export function colourBetween(from: LookColour, to: LookColour, f: number): LookColour {
  if (to.kind === 'none' || from.kind === 'none') return to;
  if (from.kind === 'tc' && to.kind === 'tc')
    return { kind: 'tc', mirek: Math.round(from.mirek + (to.mirek - from.mirek) * f) };
  const a = asChannels(from);
  const b = asChannels(to);
  const at = (i: 0 | 1 | 2 | 3 | 4 | 5): number => Math.round(a[i] + (b[i] - a[i]) * f);
  return { kind: 'rgbwaf', channels: [at(0), at(1), at(2), at(3), at(4), at(5)] };
}

/**
 * The commands that take the five outputs from one set of levels to another: those that change, with
 * the ones that rise first, so the light does not dip on the way. Without `from` every output is
 * sent. Outputs that all go to one level take one frame when there is a group.
 */
export function levelCommands(
  f: Fitting,
  to: readonly number[],
  from?: readonly number[],
): Command[] {
  const all = f.outputs.map((n, i) => ({ n, to: to[i] ?? 0, from: from?.[i] }));
  const moves = all.filter((o) => o.to !== o.from);
  const [first] = all;
  if (f.group !== undefined && moves.length > 1 && all.every((o) => o.to === first?.to))
    return [{ id: 'DAPC', address: group(f.group), value: first?.to ?? 0 }];
  const rise = (o: { to: number; from: number | undefined }): number =>
    o.to - (o.from ?? (o.to > 0 ? 0 : FULL));
  return moves
    .sort((a, b) => rise(b) - rise(a) || a.n - b.n)
    .map((o) => ({ id: 'DAPC', address: short(o.n), value: o.to }));
}

/** The same change with the outputs that fall first. What goes before the levels stays where it is. */
export function fallsFirst(cmds: readonly Command[]): Command[] {
  const levels = cmds.filter((c) => c.id === 'DAPC');
  return [...cmds.filter((c) => c.id !== 'DAPC'), ...levels.reverse()];
}

/** Set one fade on all five outputs: by the group in as few frames as one driver, or one by one. */
export function fittingFade(f: Fitting, fade: FadeSetting): Command[] {
  if (f.group !== undefined) return fadeCommands(group(f.group), fade);
  // DTR0 stays loaded, so it is sent once for the five.
  return fadeCommands(short(f.address), fade).flatMap((c) =>
    c.address === undefined ? [c] : f.outputs.map((n) => ({ ...c, address: short(n) })),
  );
}

export interface Shown extends LightState {
  /** True when the colour is not the one asked for, only the nearest this driver has. */
  readonly near: boolean;
}

/**
 * A light as a driver shows it that lights its whites or its three colours and never both, as the
 * DA5-L does in C5. Whites on their own become a colour temperature. White with a colour becomes the
 * nearest colour: the white is made of equal red, green and blue, which is an estimate.
 */
export function onOneSide(light: LightState): Shown {
  if (light.colour.kind !== 'rgbwaf') return { ...light, near: false };
  const c = light.colour.channels;
  const on = (v: number): number => (v === 255 ? 0 : v);
  const warm = on(c[3]);
  const cool = on(c[4]);
  const white = warm + cool;
  if (white === 0) return { ...light, near: false };
  const scaled = (k: number): number =>
    light.arc <= 0 ? light.arc : Math.max(1, nearestArc(Math.min(1, arcToFraction(light.arc) * k)));
  const rgb = [on(c[0]), on(c[1]), on(c[2])] as const;
  if (rgb.every((v) => v === 0)) {
    const { coolest, warmest } = WHITE_LIMITS;
    return {
      arc: scaled(white / FULL),
      colour: { kind: 'tc', mirek: Math.round(coolest + ((warmest - coolest) * warm) / white) },
      near: false,
    };
  }
  const most = Math.max(...rgb) + white;
  // Channels stop at 254. What is over goes into the level instead, so the light stays as bright.
  const k = Math.max(1, most / FULL);
  const ch = (v: number): number => Math.round((v + white) / k);
  return {
    arc: scaled(k),
    colour: { kind: 'rgbwaf', channels: [ch(rgb[0]), ch(rgb[1]), ch(rgb[2]), 255, 255, 255] },
    near: true,
  };
}

/** What the app says when a driver shows a mixed colour as its nearest one. */
export const NEAR_NOTE =
  'has white and colour together, which C5 cannot light at once: it shows the nearest colour. This is approximate.';
