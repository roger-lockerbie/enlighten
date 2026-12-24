/**
 * Tape B in 5C as the rest of the app sees it (ADR 0029): one light at one address. This merges what
 * the five outputs report into one device and one light, and turns a command meant for the light
 * into commands for its outputs. It is pure: the engine keeps the state and sends.
 */
import { group, short, type Address } from '../dali/address.ts';
import type { Command } from '../dali/codec.ts';
import { spec } from '../dali/commands.ts';
import { arcToFraction } from '../dali/curve.ts';
import {
  asChannels,
  FIRST_COLOUR,
  fittingFade,
  levelCommands,
  levelsFor,
  lightFrom,
  nearestArc,
  settleColour,
  WHITE_LIMITS,
  type Fitting,
  type LightState,
  highestArc,
} from '../design/fitting.ts';
import type { LookColour } from '../design/look.ts';
import type { PlanRow } from '../design/plan.ts';
import type { DeviceView, FadeSetting, LightView } from './engine.ts';
import type { DriverFacts } from './inventory.ts';

/** What the light is doing now, and what the app last asked of it. */
export interface Now {
  /** The light asked for while the levels still match it, or the one the levels make. */
  readonly light: LightState;
  /** The five levels it is at or fading to, or undefined when one of them is not known. */
  readonly levels: readonly number[] | undefined;
  /** The light it last showed that was not off. */
  readonly last: LightState | undefined;
}

/** The light last asked for with the levels it gave, and the last light that was not off. */
export interface Asked5C {
  readonly asked?: { readonly light: LightState; readonly levels: readonly number[] } | undefined;
  readonly last?: LightState | undefined;
}

/**
 * What the light shows, from the levels its outputs are at or go to. Many lights give the same five
 * levels, so the one asked for is kept, and holds while the levels are still the ones it gave.
 */
export function nowOf(
  f: Fitting,
  heading: (address: number) => number | undefined,
  { asked, last }: Asked5C,
  ceiling: number,
): Now {
  const at = f.outputs.map(heading);
  const known = at.filter((v): v is number => v !== undefined);
  const levels = known.length === at.length ? known : undefined;
  if (
    asked !== undefined &&
    (levels === undefined || levels.every((v, i) => v === asked.levels[i]))
  )
    return { light: asked.light, levels, last };
  const seen =
    levels === undefined
      ? { arc: 0, colour: { kind: 'none' as const } }
      : lightNow(f.order, asked, levels, ceiling);
  // A light that went dark keeps the colour it had.
  const light = seen.arc > 0 ? seen : { arc: 0, colour: asked?.light.colour ?? seen.colour };
  return { light, levels, last: light.arc > 0 ? light : last };
}

export interface Ask {
  readonly arc?: number | undefined;
  readonly colour?: LookColour | undefined;
  readonly fade?: FadeSetting | undefined;
}

export interface Built {
  readonly commands: Command[];
  /** What the light will be once they have gone. */
  readonly light: LightState;
  readonly levels: readonly number[];
  readonly note?: string;
}

/**
 * The commands for a new level, colour or fade. Only the outputs that change are sent. With `again`, a
 * light that is there already has every lit output sent once more.
 */
export function buildFive(f: Fitting, now: Now, ask: Ask, ceiling: number, again = false): Built {
  const colour = settleColour(now.light.colour, ask.colour ?? { kind: 'none' });
  const light: LightState = {
    arc: ask.arc ?? now.light.arc,
    colour: colour.kind === 'none' ? FIRST_COLOUR : colour,
  };
  const { levels, lowered } = levelsFor(f.order, light, ceiling);
  // What is remembered is what the light can be at, as a driver in C5 remembers it. Kept above the
  // ceiling, it would jump when the ceiling is raised and something else is changed.
  const kept: LightState = { ...light, arc: Math.min(light.arc, ceiling) };
  const commands = ask.fade === undefined ? [] : fittingFade(f, ask.fade);
  const moves = levelCommands(f, levels, now.levels);
  if (moves.length > 0) commands.push(...moves);
  else if (again && light.arc > 0) commands.push(...levelCommands(f, levels));
  return {
    commands,
    light: kept,
    levels,
    ...(lowered
      ? { note: 'The mix is scaled down so that its outputs together stay under the ceiling.' }
      : {}),
  };
}

/** A row of a plan, sent from what the light is at now. A row with no colour keeps the one it has. */
export function rowFive(
  f: Fitting,
  now: Now,
  row: Pick<PlanRow, 'arc' | 'colour' | 'fade' | 'setFade'>,
  ceiling: number,
): Built {
  const ask = {
    arc: row.arc,
    colour: row.colour,
    ...(row.setFade ? { fade: row.fade } : {}),
  };
  return buildFive(f, now, ask, ceiling, true);
}

/** Commands whose meaning for a light is worked out here. Any other goes to each output as it is. */
const TO_LIGHT: ReadonlySet<string> = new Set([
  'DAPC',
  'GO_TO_LAST_ACTIVE_LEVEL',
  'RECALL_MAX_LEVEL',
  'ON_AND_STEP_UP',
  'DT8_TC_STEP_WARMER',
  'DT8_TC_STEP_COOLER',
]);

const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));

/** The light a command asks for, or undefined when it leaves the light as it is. */
function askedBy(c: Command, now: Now, ceiling: number): Ask | undefined {
  const { light, last } = now;
  const on = light.arc > 0;
  switch (c.id) {
    case 'DAPC':
      return c.value === undefined ? undefined : { arc: c.value };
    case 'GO_TO_LAST_ACTIVE_LEVEL':
      // The level it last had, in the colour it has now: one may have been picked while it was off.
      return on
        ? undefined
        : {
            arc: last?.arc ?? ceiling,
            colour: light.colour.kind === 'none' ? last?.colour : light.colour,
          };
    case 'RECALL_MAX_LEVEL':
      return { arc: ceiling };
    case 'ON_AND_STEP_UP':
      return { arc: on ? Math.min(ceiling, light.arc + 1) : 1 };
    case 'DT8_TC_STEP_WARMER':
    case 'DT8_TC_STEP_COOLER': {
      const c0 = light.colour.kind === 'none' ? FIRST_COLOUR : light.colour;
      // A light showing a colour has no colour temperature to step.
      if (c0.kind !== 'tc') return undefined;
      const by = c.id === 'DT8_TC_STEP_WARMER' ? 1 : -1;
      return {
        colour: {
          kind: 'tc',
          mirek: clamp(c0.mirek + by, WHITE_LIMITS.coolest, WHITE_LIMITS.warmest),
        },
      };
    }
    default:
      return undefined;
  }
}

/**
 * The light that five levels make, given what was last asked for. Levels are on a log scale, so
 * outputs that have all moved by as many levels hold the same mix, brighter or dimmer. That keeps the
 * exact colour through a held dim, where working it out from whole levels each time would let it drift.
 * A light above the ceiling cannot be what they hold, so then it is worked out from the levels.
 */
export function lightNow(
  order: Fitting['order'],
  asked: { readonly light: LightState; readonly levels: readonly number[] } | undefined,
  levels: readonly number[],
  ceiling: number,
): LightState {
  if (asked !== undefined && asked.light.arc > 0) {
    const lit = levels.flatMap((v, i) => (v > 0 ? [v - (asked.levels[i] ?? 0)] : []));
    const by = lit[0];
    const sameOnes = levels.every((v, i) => v > 0 === (asked.levels[i] ?? 0) > 0);
    const arc = asked.light.arc + (by ?? 0);
    if (sameOnes && lit.every((d) => d === by) && arc > 0 && arc <= ceiling)
      return { arc, colour: asked.light.colour };
  }
  return lightFrom(order, levels);
}

/** Commands that move the level a little: by how far, given what UP and DOWN move it in 200 ms. */
function stepOf(id: string, arc: number, dim: number): number | undefined {
  switch (id) {
    case 'UP':
      return dim;
    case 'DOWN':
      return -dim;
    case 'STEP_UP':
      return 1;
    case 'STEP_DOWN':
      return -1;
    case 'STEP_DOWN_AND_OFF':
      return arc <= 1 ? -arc : -1;
    default:
      return undefined;
  }
}

/**
 * A step up or down on a light that is on. The outputs move together by as many levels, which keeps the
 * colour, so one command to the group does it. Near the bottom and the ceiling that is not so: an
 * output would stop while the others go on. There the levels are worked out from the light instead, and
 * the colour comes back on the way up.
 */
function stepFive(
  f: Fitting,
  now: Now,
  id: string,
  ceiling: number,
  dim: number,
): { commands: Command[] | undefined; light: LightState; levels: readonly number[] } | undefined {
  // A mix at the ceiling is held below the level asked for. A step starts from what is lit.
  const at = Math.min(now.light.arc, highestArc(now.light.colour, ceiling));
  const by = stepOf(id, at, dim);
  if (by === undefined || at <= 0) return undefined;
  const least = id === 'STEP_DOWN_AND_OFF' ? 0 : 1;
  const arc = clamp(at + by, least, ceiling);
  const light = { arc, colour: now.light.colour };
  const { levels } = levelsFor(f.order, light, ceiling);
  const was = now.levels;
  const together =
    was !== undefined &&
    arc === at + by &&
    levels.every((v, i) => (v === 0 && was[i] === 0) || v - (was[i] ?? 0) === by);
  return { commands: together ? undefined : levelCommands(f, levels, was), light, levels };
}

/** The lights a group or a broadcast reaches. */
export interface Hit {
  /** Whether tape B is one of them. */
  readonly mine: boolean;
  /** The others. */
  readonly others: readonly number[];
  /** Whether tape B is in the group is not known yet. */
  readonly perhaps?: boolean;
}

/** What a step up or down depends on in the driver. */
export interface Steps {
  /** How many levels UP or DOWN moves an output. */
  readonly dim: number;
  /** True while an output is still fading. */
  readonly fading: boolean;
  /** The same commands, with a fade time that would make them lag taken off first. */
  readonly unfaded: (c: Command[]) => Command[];
}

/**
 * Commands that name lights, as commands that name outputs. A command to tape B's address, or to a
 * group or to all with tape B in it, would mean something else to five outputs: "on at full" would
 * light white and colour together. `others` gives the other lights a group or broadcast reaches,
 * and whether it reaches this one.
 */
export function toOutputs(
  f: Fitting,
  now: Now,
  commands: readonly Command[],
  ceiling: number,
  reach: (a: Address) => Hit,
  steps: Steps = { dim: 9, fading: false, unfaded: (c) => c },
): { commands: Command[]; light?: LightState; levels?: readonly number[] } {
  const out: Command[] = [];
  let state: Now = now;
  let changed = false;
  for (const c of commands) {
    const a = c.address;
    if (a === undefined) {
      out.push(c);
      continue;
    }
    const own = a.kind === 'short' && a.n === f.address;
    // OFF means the same to every output, so it needs no working out where it may not reach them.
    const elsewhere = (): boolean => {
      const hit = reach(a);
      return !hit.mine || (c.id === 'OFF' && hit.perhaps === true);
    };
    if (!own && (a.kind === 'short' || elsewhere())) {
      out.push(c);
      continue;
    }
    // DAPC 255 sets no level: it stops a fade, which each output does for itself.
    if (TO_LIGHT.has(c.id) && c.value !== 255) {
      if (!own) for (const n of reach(a).others) out.push({ ...c, address: short(n) });
      const ask = askedBy(c, state, ceiling);
      if (ask === undefined) continue;
      const b = buildFive(f, state, ask, ceiling);
      out.push(...b.commands);
      state = { light: b.light, levels: b.levels, last: b.light.arc > 0 ? b.light : state.last };
      changed = true;
      continue;
    }
    // A step during a fade stops the fade where it is, which only the driver can do.
    const step = steps.fading ? undefined : stepFive(f, state, c.id, ceiling, steps.dim);
    if (step !== undefined) {
      state = { ...state, light: step.light, levels: step.levels };
      if (step.light.arc > 0) state = { ...state, last: step.light };
      changed = true;
      if (step.commands !== undefined) {
        if (!own) for (const n of reach(a).others) out.push({ ...c, address: short(n) });
        if (step.commands.length > 0) out.push(...steps.unfaded(step.commands));
        continue;
      }
    }
    // Outputs that are off stay off for UP, DOWN and OFF, and every other command is a setting.
    if (!own) out.push(c);
    else if (f.group !== undefined && !SEND_TO_EACH.has(c.id) && spec(c.id).reply === 'none')
      out.push({ ...c, address: group(f.group) });
    else for (const n of f.outputs) out.push({ ...c, address: short(n) });
    if (c.id === 'OFF') {
      state = { ...state, light: { ...state.light, arc: 0 }, levels: f.outputs.map(() => 0) };
      changed = true;
    }
  }
  return changed
    ? { commands: out, light: state.light, levels: state.levels ?? [] }
    : { commands: out };
}

/** A query to a group has five answers at once, and one output could miss a group change. */
const SEND_TO_EACH: ReadonlySet<string> = new Set(['ADD_TO_GROUP', 'REMOVE_FROM_GROUP']);

/** Where a stored look is recalled from: the group in one frame, or each output. */
export function recallTargets(f: Fitting): Address[] {
  return f.group === undefined ? f.outputs.map((n) => short(n)) : [group(f.group)];
}

const same = <T>(xs: readonly T[]): T | undefined =>
  xs.every((x) => x === xs[0]) ? xs[0] : undefined;
const known = (xs: readonly (number | undefined)[]): number[] =>
  xs.filter((x): x is number => x !== undefined);
const most = (xs: readonly (number | undefined)[]): number | undefined =>
  known(xs).length === xs.length && xs.length > 0 ? Math.max(...known(xs)) : undefined;
const least = (xs: readonly (number | undefined)[]): number | undefined =>
  known(xs).length === xs.length && xs.length > 0 ? Math.min(...known(xs)) : undefined;

/** What the five report, as one driver that takes a colour temperature and five channels. */
function mergeFacts(f: Fitting, facts: readonly DriverFacts[]): DriverFacts {
  const of = <K extends keyof DriverFacts>(k: K) => facts.map((x) => x[k]);
  const nums = (k: keyof DriverFacts) => of(k) as readonly (number | undefined)[];
  const { coolest, warmest } = WHITE_LIMITS;
  return {
    address: f.address,
    deviceTypes: [6],
    physicalMinimum: most(nums('physicalMinimum')),
    minLevel: most(nums('minLevel')),
    maxLevel: least(nums('maxLevel')),
    powerOnLevel: same(nums('powerOnLevel')),
    systemFailureLevel: same(nums('systemFailureLevel')),
    level: most(nums('level')),
    fadeTime: same(nums('fadeTime')),
    fadeRate: same(nums('fadeRate')),
    extendedFade: same(nums('extendedFade')),
    fastFade: most(nums('fastFade')),
    minFastFade: most(nums('minFastFade')),
    groups: commonGroups(nums('groups')),
    curve: same(of('curve')),
    colour: { xy: false, tc: true, primaries: 0, channels: 5 },
    tcLimits: { coolest, warmest, physicalCoolest: coolest, physicalWarmest: warmest },
    drive: 'tc',
    errors: facts.flatMap((x) => x.errors.map((e) => `A${String(x.address)}: ${e}`)),
  };
}

/** The groups all five outputs are in, without the one the app keeps for itself. */
function commonGroups(groups: readonly (number | undefined)[]): number | undefined {
  if (known(groups).length !== groups.length) return undefined;
  return known(groups).reduce((a, b) => a & b, 0xffff) & 0x7fff;
}

/**
 * The level the light shows at some output levels, on the scale it was asked for on. The levels alone
 * cannot say: half level at full channels is the same light as full level at half channels.
 */
export function presentArc(f: Fitting, now: Now, levels: readonly number[]): number {
  const lit = (xs: readonly number[]): number => xs.reduce((s, v) => s + arcToFraction(v), 0);
  const ref = now.light.arc > 0 ? now.light : now.last;
  const full = ref === undefined ? 0 : lit(levelsFor(f.order, ref).levels);
  if (ref === undefined || full <= 0) return lightFrom(f.order, levels).arc;
  return nearestArc(Math.min(1, (arcToFraction(ref.arc) * lit(levels)) / full));
}

/** The five outputs' entries as one, with the five kept beside it. The other devices are left. */
export function mergeDevices(
  f: Fitting,
  devices: readonly DeviceView[],
  level: number,
): DeviceView[] {
  const outputs = f.outputs.flatMap((n) => devices.filter((d) => d.address === n));
  if (outputs.length !== f.outputs.length) return [...devices];
  const facts = outputs.flatMap((d) => (d.facts === undefined ? [] : [d.facts]));
  const profiles = outputs.flatMap((d) => (d.profile === undefined ? [] : [d.profile]));
  const verified = outputs.every((d) => d.verified);
  const groups = commonGroups(outputs.map((d) => d.groups));
  const first = profiles[0];
  const reason = profiles.find((p) => p.reason !== undefined)?.reason;
  const one: DeviceView = {
    address: f.address,
    verified,
    ceiling: verified
      ? 'verified'
      : outputs.some((d) => d.ceiling === 'mismatch')
        ? 'mismatch'
        : 'pending',
    modelled: outputs.every((d) => d.modelled),
    level,
    fitting: f,
    outputs,
    ...(first === undefined || profiles.length !== outputs.length
      ? {}
      : {
          profile: {
            address: f.address,
            verified: profiles.every((p) => p.verified),
            ...(reason === undefined ? {} : { reason }),
            mismatches: profiles.flatMap((p) =>
              p.mismatches.map((m) => ({ ...m, what: `A${String(p.address)} ${m.what}` })),
            ),
            unconfirmed: first.unconfirmed,
          },
        }),
    ...(facts.length === outputs.length ? { facts: mergeFacts(f, facts) } : {}),
    ...(groups === undefined ? {} : { groups }),
    ...(outputs.every((d) => d.scenes !== undefined)
      ? {
          scenes: Array.from({ length: 16 }, (_, k) =>
            sceneArc(
              f,
              outputs.map((d) => d.scenes?.[k]),
            ),
          ),
        }
      : {}),
  };
  return devices.flatMap((d) =>
    d.address === f.address ? [one] : f.outputs.includes(d.address) ? [] : [d],
  );
}

/** The level a slot makes on the light: 255 when no output is in it, undefined when not all are read. */
function sceneArc(f: Fitting, levels: readonly (number | undefined)[]): number | undefined {
  if (known(levels).length !== levels.length) return undefined;
  if (levels.every((v) => v === 255)) return 255;
  return lightFrom(
    f.order,
    known(levels).map((v) => (v === 255 ? 0 : v)),
  ).arc;
}

/** The five outputs' light as one, as the app asked for it or as the levels make it. */
export function mergeLight(f: Fitting, light: readonly LightView[], state: Now): LightView[] {
  const now = state.light;
  const outputs = f.outputs.flatMap((n) => light.filter((l) => l.address === n));
  const [first] = outputs;
  if (first === undefined || outputs.length !== f.outputs.length) return [...light];
  const colour = now.colour.kind === 'none' ? FIRST_COLOUR : now.colour;
  const fading = outputs.some((l) => l.fading);
  const present = presentArc(
    f,
    state,
    outputs.map((l) => l.level),
  );
  const one: LightView = {
    address: f.address,
    unit: first.unit.replace(/\.0$/, ''),
    level: fading ? present : now.arc,
    target: now.arc,
    mirek: colour.kind === 'tc' ? colour.mirek : 0,
    channels: asChannels(colour),
    colourType: colour.kind === 'tc' ? 'tc' : 'rgbwaf',
    fadeTime: Math.max(...outputs.map((l) => l.fadeTime)),
    extendedFade: Math.max(...outputs.map((l) => l.extendedFade)),
    fastFade: Math.max(...outputs.map((l) => l.fastFade)),
    fast27Ms: first.fast27Ms,
    fading,
    // Each output keeps its own terminal, so the five line up as one driver's do.
    terminals: first.terminals.map((_, i) =>
      outputs.reduce((s, l) => s + (l.terminals[i] ?? 0), 0),
    ),
    labels: first.labels.map(
      (_, i) => outputs.map((l) => l.labels[i]).find((x) => x !== 'unused') ?? 'unused',
    ),
  };
  return light.flatMap((l) =>
    l.address === f.address ? [one] : f.outputs.includes(l.address) ? [] : [l],
  );
}
