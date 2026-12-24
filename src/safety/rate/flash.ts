/**
 * The flash limit (SPEC S3, ADR 0028): no more than three full flashes in any one second, for each
 * light and for the room. It is the only thing the flash limit counts.
 *
 * It counts steps, not samples. A step is what the commands of one transaction do to the light when
 * they go to the same gear, one after another: the light just before the first, and the light it is
 * heading for after the last. One driver's colour and its level are one step. Tape B in 5C is five
 * outputs, so a colour there is a step for each output it changes, and the light between them counts:
 * from one white to the other it is twice as bright for a moment. Where one of its outputs fades up as
 * another fades down, the light half way counts as well: each follows the dimming curve, so the two
 * together are dark in the middle. Two tapes in one transaction are two steps to the room. How the room
 * looks half way between two lights that fade opposite ways is not counted (S12b-K1). A second level or
 * a second colour for the same output starts another change, so a transaction cannot hide a flash in
 * itself. A step that takes the light 10% or more the other way from the step before is a turn, and two
 * turns make a flash. The same is counted for strong red coming and going, on its own.
 */
import type { Command } from '../../dali/codec.ts';
import { LUMINANCE_WEIGHT } from '../../sim/profile.ts';
import type { SimUnit, Simulator } from '../../sim/simulator.ts';
import { COLOUR_ONLY, LIGHT_CHANGING, LOADS_TEMPORARY } from '../rules.ts';

/** The published limit (WCAG 2.3.1): three flashes in any one second. */
export const MAX_FLASHES = 3;
/** Two opposite turns make one flash. */
export const MAX_TURNS = MAX_FLASHES * 2;
export const WINDOW_MS = 1000;
/** A change counts when it is this share of the brighter of the two lights, or more. */
export const TURN_RATIO = 0.1;
/** Red is strong when it is this share of all the light's drive, or more (WCAG's saturated red). */
export const RED_SHARE = 0.8;
/** A colour of just that share is strong at every level: a rounding must not take it in and out. */
const RED_FROM = RED_SHARE * (1 - 1e-9);

export const ROOM = 'room';
/**
 * The room again, with gear whose light is not known taken to give what the model says. A light that
 * fades while others step makes a flash of each step, and only a sum with that light in it shows them.
 */
export const ROOM_AS_MODELLED = 'room as modelled';

/** What a light gives, as sums over its outputs, so that lights add up to the room. */
export interface Glow {
  /** Estimated luminance: each output's drive by its weight. */
  readonly lum: number;
  /** Drive of the red outputs, and of all of them. */
  readonly red: number;
  readonly all: number;
}

export const DARK: Glow = { lum: 0, red: 0, all: 0 };

export function add(a: Glow, b: Glow): Glow {
  return { lum: a.lum + b.lum, red: a.red + b.red, all: a.all + b.all };
}

/** The strong red in a light: its red when that is nearly all of it, or none. */
export function strongRed(g: Glow): number {
  return g.red > 0 && g.red >= RED_FROM * g.all ? g.red : 0;
}

/** A unit's light at a time, or where it is heading when no time is given. */
export function glowOf(u: SimUnit, at?: number): Glow {
  const d = at === undefined ? u.gear.settledOutputAt(Infinity) : u.gear.outputAt(at);
  let lum = 0;
  let red = 0;
  let all = 0;
  d.terminals.forEach((v, i) => {
    const label = d.labels[i] ?? 'unused';
    if (label === 'unused') return;
    lum += v * LUMINANCE_WEIGHT[label];
    all += v;
    if (label === 'R') red += v;
  });
  return { lum, red, all };
}

/** The turns of one value over time. */
interface Turns {
  /** Which way the light last went: up, down, or not known yet. */
  dir: -1 | 0 | 1;
  /** The lowest and highest since that turn. */
  lo: number;
  hi: number;
  /** When each turn was made, oldest first. */
  at: number[];
}

const turnsFrom = (v: number): Turns => ({ dir: 0, lo: v, hi: v, at: [] });
const copyTurns = (s: Turns): Turns => ({ ...s, at: [...s.at] });

/** Start again from `v`, with the way the light last went not known. */
function restart(s: Turns, v: number): void {
  s.dir = 0;
  s.lo = s.hi = v;
}

/** When light on its way from one reading to the next was at `v`. It goes evenly by ratio, as a fade does. */
function passed(a: { t: number; v: number }, b: { t: number; v: number }, v: number): number {
  const by = a.v > 0 && b.v > 0 && v > 0 ? Math.log : (x: number) => x;
  const all = by(b.v) - by(a.v);
  // Two readings can differ by a rounding only, and then their logs do not.
  const f = all === 0 ? 1 : (by(v) - by(a.v)) / all;
  return a.t + (b.t - a.t) * Math.min(1, Math.max(0, f));
}

/**
 * Take the light to `v` by a change made at `t`. With the reading before it on the way, a turn is dated
 * where the light passed the 10%, not at the reading that showed it.
 */
function move(s: Turns, v: number, t: number, before?: { t: number; v: number }): void {
  const when = (at: number): number =>
    before === undefined || before.v === v ? t : passed(before, { t, v }, at);
  s.lo = Math.min(s.lo, v);
  s.hi = Math.max(s.hi, v);
  const rose = v - s.lo >= TURN_RATIO * v && v > s.lo;
  const fell = s.hi - v >= TURN_RATIO * s.hi && s.hi > v;
  if (s.dir !== 1 && rose) {
    s.dir = 1;
    s.at.push(when(s.lo / (1 - TURN_RATIO)));
    s.lo = s.hi = v;
  } else if (s.dir !== -1 && fell) {
    s.dir = -1;
    s.at.push(when(s.hi * (1 - TURN_RATIO)));
    s.lo = s.hi = v;
  }
}

/** The light at one time. */
export interface Moment {
  /** When it counts as made: for a part of a change that is one step, when that part began. */
  readonly t: number;
  readonly light: Glow;
  /** When it was read, where that is later. */
  readonly seen?: number;
}

/**
 * How a light of several outputs got from one time to another, where that differs from going straight
 * there: the readings to count its brightness by, and those to count its strong red by. The last is
 * where it ended.
 */
export interface Way {
  readonly lum: readonly Moment[];
  readonly red: readonly Moment[];
}

const STRAIGHT: Way = { lum: [], red: [] };

/** A step: when it was made, what it did at once, and where it is heading or where it ended. */
interface Step {
  readonly t: number;
  readonly now: Glow;
  readonly to: Glow;
  readonly way: Way;
  /** For one driver: a fade that an earlier step began goes on through this one. */
  readonly through?: boolean;
  /** When its last command so far was made, which is when `now` was read. */
  readonly acted?: number;
  /**
   * For one command that moves several outputs and may have gone out sooner than it is dated: how much
   * sooner, and the whole way, as it was set to go before any later command cut it short.
   */
  readonly early?: { readonly ms: number; readonly way: Way };
}

/** How many times the light is read between two times at which a fade starts or ends. */
const SAMPLES = 16;
/** The light just before a time, which is before a command delivered then has done anything. */
const JUST_BEFORE_MS = 0.001;
/** How closely the turning point between two of those is found. The light hardly moves about it. */
const NEAR_MS = 0.5;
/** How closely the start and end of strong red are found. It is on its way there, and half a ms showed. */
const EDGE_MS = 0.01;
/** Gear keeps 20 s of its past, and no turn older than two seconds matters. */
const PAST_MS = 15_000;

/** How much of the light is red, from 0 to 1. */
const redShare = (g: Glow): number => (g.all > 0 ? g.red / g.all : 0);

/**
 * The readings, with more where strong red starts and stops. It does so at once, while its brightness is
 * part way through a change, so it is read on both sides of each. A part taken as one step has none.
 */
function withEdges(readings: readonly Moment[], read: (t: number) => Moment): Moment[] {
  const isRed = (m: Moment): boolean => strongRed(m.light) > 0;
  return readings.flatMap((m, i) => {
    const p = readings[i - 1];
    if (p === undefined || m.seen !== undefined || isRed(p) === isRed(m)) return [m];
    let [a, b] = [p, m];
    while (b.t - a.t > EDGE_MS) {
      const mid = read((a.t + b.t) / 2);
      if (isRed(mid) === isRed(p)) a = mid;
      else b = mid;
    }
    return [a, b, m];
  });
}

/** Which ways the levels of some outputs went between two times. */
function waysOf(
  units: readonly SimUnit[],
  from: number,
  to: number,
): { up: boolean; down: boolean } {
  const by = units.map((u) => u.gear.levelAt(to) - u.gear.levelAt(from));
  return { up: by.some((x) => x > 0), down: by.some((x) => x < 0) };
}

/**
 * How the outputs of one light got from one time to another. Between the ends of their fades each
 * follows a curve that bends one way. Where some rise as others fall, the light has one low point there.
 * The share of red has one high point there whichever way they go: a fade between two mixes that are not
 * strong red can pass through one that is.
 *
 * Light can also go up and then down with nothing crossing. A fade to 0 stops at the lowest level and
 * goes off at its end: another output can rise while it waits, and one that starts below that level
 * goes up to it first. Each part is then a step, made where it began, as any other change is.
 *
 * The levels say which way each goes, not the light: one driver's colour can be darker on the way, and
 * that is still one change. `through` is for one driver whose level and colour are moved by two changes:
 * its light is read as it is.
 */
export function crossing(
  units: readonly SimUnit[],
  from: number,
  to: number,
  through = false,
): Way {
  const ends = [...new Set(units.flatMap((u) => u.gear.breakpoints(from, to)))].sort(
    (a, b) => a - b,
  );
  const parts = ends.slice(1).map((end, i) => {
    const start = ends[i] ?? from;
    const last = Math.max(start, end - JUST_BEFORE_MS);
    return { start, last, end, fade: waysOf(units, start, last), then: waysOf(units, last, end) };
  });
  const opposite = through || parts.some(({ fade }) => fade.up && fade.down);
  const both =
    through ||
    ['up', 'down'].every((k) =>
      parts.some(({ fade, then }) => fade[k as 'up' | 'down'] || then[k as 'up' | 'down']),
    );
  const moving = units.filter(
    (u) => through || ends.some((t) => u.gear.levelAt(t) !== u.gear.levelAt(from)),
  );
  const red =
    (through || moving.length > 1) &&
    // One driver can turn red on its way to off, with none at either end.
    parts.some(({ start, last }) =>
      units.some((u) => glowOf(u, start).red + glowOf(u, last).red > 0),
    );
  if (!both && !red) return STRAIGHT;
  const still = units
    .filter((u) => !moving.includes(u))
    .reduce<Glow>((g, u) => add(g, glowOf(u, from)), DARK);
  const read = (t: number): Moment => ({
    t,
    light: moving.reduce((g, u) => add(g, glowOf(u, t)), still),
  });
  const steps = both
    ? parts.flatMap(({ start, last, end }) => [{ ...read(last), t: start, seen: last }, read(end)])
    : [];
  if (!opposite && !red) return { lum: steps, red: steps };
  const all = parts.flatMap(({ start, last, end }) => {
    const step = (end - start) / SAMPLES;
    // A fade to 0 ends with a step, from the lowest level to off, so the end is read by itself.
    const way = Array.from({ length: SAMPLES - 1 }, (_, k) => read(start + step * (k + 1)));
    way.push(read(last));
    // The turning point itself. Read near it, a dip of just 10% would be missed.
    const least = (of: (g: Glow) => number): Moment => {
      const low = way.reduce((a, b) => (of(b.light) < of(a.light) ? b : a));
      let a = Math.max(start, low.t - step);
      let b = Math.min(last, low.t + step);
      while (b - a > NEAR_MS) {
        const third = (b - a) / 3;
        if (of(read(a + third).light) < of(read(b - third).light)) b -= third;
        else a += third;
      }
      return read((a + b) / 2);
    };
    const points = [
      ...(opposite ? [least((g) => g.lum)] : []),
      ...(through ? [least((g) => -g.lum)] : []),
      ...(red ? [least((g) => -redShare(g))] : []),
    ];
    const found = [read(start), ...way, read(end), ...points].sort((x, y) => x.t - y.t);
    return (red ? withEdges(found, read) : found).slice(1);
  });
  return {
    lum: opposite ? all : steps,
    red: opposite || all.some((m) => strongRed(m.light) > 0) ? all : steps,
  };
}

/** A change under way: the light before it, the steps that are over, and the one that is not. */
interface Open {
  readonly from: Glow;
  readonly done: readonly Step[];
  readonly step: Step;
  /** The change reached gear whose light is not known. */
  readonly unsure: boolean;
}

const between = (v: number, a: number, b: number): number =>
  Math.min(Math.max(v, Math.min(a, b)), Math.max(a, b));

/**
 * What makes up a light. One driver's colour can pass through a darker mix as it fades, which is still
 * the one step. The outputs of tape B in 5C are each a light of their own. The room is several lights.
 */
export type Kind = 'driver' | 'outputs' | 'room';

/**
 * A step that the next one follows ended there: where it was heading, or part way when its fade was cut
 * short. One driver is held between where the step began and where it was heading, unless an earlier fade
 * went on through it. Outputs are taken as they were: one of them may be waiting at its lowest level to go off, and where it was heading leaves
 * its light out. The room can be brighter than at both ends for the same reason, and that counts. That
 * it can be darker, between two lights that fade opposite ways, does not (S12b-K1).
 */
const ended = (s: Step, light: Glow, way: Way, kind: Kind): Step => {
  const hold = (of: (g: Glow) => number): number => {
    const [v, a, b] = [of(light), of(s.now), of(s.to)];
    if (kind === 'outputs' || s.through === true) return v;
    return kind === 'room' ? Math.max(v, Math.min(a, b)) : between(v, a, b);
  };
  return {
    ...s,
    way,
    to: { lum: hold((g) => g.lum), red: hold((g) => g.red), all: hold((g) => g.all) },
  };
};

/** One light's history, or the room's. */
export class Track {
  private readonly lum: Turns;
  private readonly red: Turns;
  private open: Open | undefined;
  /**
   * What makes it up. It can change, as tape B's light type can. What a step does at once counts too
   * where there is more than one output: another of them may be fading the other way. It does for one
   * driver when its level still fades from an earlier step and this one sets its colour, or the reverse.
   */
  kind: Kind;

  constructor(from: Glow, kind: Kind = 'driver', copy?: Track) {
    this.kind = copy?.kind ?? kind;
    this.lum = copy === undefined ? turnsFrom(from.lum) : copyTurns(copy.lum);
    this.red = copy === undefined ? turnsFrom(strongRed(from)) : copyTurns(copy.red);
    this.open = copy?.open;
  }

  copy(): Track {
    return new Track(DARK, this.kind, this);
  }

  /** Take the light through the steps of a change that is over. */
  private settle(o: Open, last: Step): void {
    const steps = [...o.done, last];
    for (const [s, of, by] of [
      [this.lum, (g: Glow) => g.lum, 'lum'],
      [this.red, strongRed, 'red'],
    ] as const) {
      const go = (x: Turns): void => {
        for (const { t, now, to, way, through } of steps) {
          if (this.kind !== 'driver' || through === true) move(x, of(now), t);
          if (way[by].length === 0) move(x, of(to), t);
          let last = { t, v: of(now) };
          for (const m of way[by]) {
            const v = of(m.light);
            move(x, v, m.t, last);
            // Where a part is one step, it got there when it was read, and what comes next is after that.
            last = { t: m.seen ?? m.t, v };
          }
        }
      };
      if (!o.unsure) {
        go(s);
        continue;
      }
      // What such gear shows is not known, so its change counts as a turn, whichever way it went, and
      // as more where the steps of the gear beside it make more.
      const own = turnsFrom(of(o.from));
      go(own);
      s.at.push(...(own.at.length > 1 ? own.at : [steps[0]?.t ?? last.t]));
      restart(s, of(last.to));
    }
  }

  /** The step under way may have begun `ms` sooner, and goes by `way` if nothing cuts it short. */
  mayBeEarly(ms: number, way: Way): void {
    const o = this.open;
    if (o !== undefined) this.open = { ...o, step: { ...o.step, early: { ms, way } } };
  }

  /**
   * How the step under way got to `t`: by `way`, or further on when it may have begun sooner than it is
   * dated and that makes more turns.
   */
  private went(way: Way, t: number): Way {
    const s = this.open?.step;
    const e = s?.early;
    if (s === undefined || e === undefined) return way;
    const further = (by: keyof Way, of: (g: Glow) => number): readonly Moment[] => {
      const far = e.way[by].filter((m) => (m.seen ?? m.t) <= t + e.ms);
      const turns = (w: readonly Moment[]): number => {
        const x = turnsFrom(of(s.now));
        for (const m of w) move(x, of(m.light), m.t);
        return x.at.length;
      };
      return turns(far) > turns(way[by]) ? far : way[by];
    };
    return { lum: further('lum', (g) => g.lum), red: further('red', strongRed) };
  }

  /** When the step under way began. */
  since(): number | undefined {
    return this.open?.step.t;
  }

  /** When the last command of the step under way was made. */
  acted(): number | undefined {
    return this.open?.step.acted;
  }

  /** When the change under way began, with its first step. */
  began(): number | undefined {
    return this.open?.done[0]?.t ?? this.open?.step.t;
  }

  /**
   * A new change starts at `t`, with the light at `before`. The change before it ended there, and went
   * by `way` if outputs crossed. `since` is when its transaction began, which can be long before.
   */
  begin(before: Glow, t: number, way: Way = STRAIGHT, since = t): void {
    const o = this.open;
    if (o !== undefined) this.settle(o, ended(o.step, before, this.went(way, t), this.kind));
    for (const s of [this.lum, this.red]) s.at = s.at.filter((x) => x > since - 2 * WINDOW_MS);
    this.open = {
      from: before,
      done: [],
      step: { t, now: before, to: before, way: STRAIGHT },
      unsure: false,
    };
  }

  /** The change goes on to other gear at `t`, with the light at `before`: its next step. */
  next(before: Glow, t: number, way: Way = STRAIGHT): void {
    const o = this.open;
    if (o === undefined) return;
    this.open = {
      ...o,
      done: [...o.done, ended(o.step, before, this.went(way, t), this.kind)],
      step: { t, now: before, to: before, way: STRAIGHT },
    };
  }

  /** Other gear makes up the light from here on, so it starts again from `v`. Call it after `begin`. */
  rebase(v: Glow): void {
    restart(this.lum, v.lum);
    restart(this.red, strongRed(v));
    const o = this.open;
    if (o !== undefined) this.open = { ...o, from: v, step: { ...o.step, now: v, to: v } };
  }

  /**
   * What the step under way does, as its commands arrive, the last of them at `acted`. How it may have
   * begun early is said after.
   */
  reach(now: Glow, to: Glow, unsure: boolean, through = false, acted?: number): void {
    const o = this.open;
    if (o === undefined) return;
    const { t, way } = o.step;
    const step = { t, way, now, to, through, ...(acted === undefined ? {} : { acted }) };
    this.open = { ...o, step, unsure: o.unsure || unsure };
  }

  /** The turns with the change under way at its end, where it gets to by `way`: brightness, then red. */
  turns(way: Way = STRAIGHT): { lum: readonly number[]; red: readonly number[] } {
    const c = this.copy();
    if (c.open !== undefined) c.settle(c.open, { ...c.open.step, way });
    return { lum: c.lum.at, red: c.red.at };
  }
}

/** Gear whose light is not known, and the light it is part of. */
export interface Unsure {
  /** What its unit is called once its light is known. */
  readonly id: string;
  readonly light: string;
}

/** What a command reached: units whose light is known, and gear whose light is not. */
export interface Reached {
  readonly units: readonly SimUnit[];
  readonly unsure: readonly Unsure[];
  /**
   * All the gear whose light is not known, reached or not. The room is added up twice then: without it,
   * so a light taken to be on, and not on, cannot hide what the others do, and with it as modelled.
   */
  readonly hidden?: ReadonlySet<string>;
}

const NONE: ReadonlySet<string> = new Set();

/** These move a light that is outside the new limit at once, and a fade under way goes on from there. */
const LIMITS: ReadonlySet<string> = new Set(['SET_MIN_LEVEL', 'SET_MAX_LEVEL']);

/** Counts the turns every light and the room make, step by step. */
export class FlashCount {
  private readonly tracks = new Map<string, Track>();
  private readonly lightOf: (u: SimUnit) => string;
  /** The transaction the change under way belongs to, and the outputs it has set so far. */
  private tx: number | undefined;
  /** When the first change of that transaction was made. */
  private txFrom = 0;
  private readonly touched = new Set<string>();
  /** The lights this change has reached, and the gear of each that its last command went to. */
  private readonly begun = new Map<string, string>();
  /** The lights the whole transaction has reached. */
  private readonly inTx = new Set<string>();
  /** Gear that may have a colour loaded and not shown: its next level brings that in as well. */
  private readonly waiting = new Set<string>();
  /** The gear each light was last added up from, and whether its light was known. */
  private readonly madeOf = new Map<string, string>();
  /** The gear whose light was not known at the last change. */
  private hidden: ReadonlySet<string> = NONE;
  /** The lights of one driver that an earlier fade still moves, through the last step on them. */
  private through: ReadonlySet<string> = NONE;
  /** When a new limit last set the level of one driver going again, on the fade it was on. */
  private readonly limited = new Map<string, number>();

  constructor(lightOf: (u: SimUnit) => string) {
    this.lightOf = lightOf;
  }

  /** A copy to judge a transaction on. */
  copy(): FlashCount {
    const c = new FlashCount(this.lightOf);
    for (const [k, t] of this.tracks) c.tracks.set(k, t.copy());
    c.tx = this.tx;
    c.txFrom = this.txFrom;
    for (const k of this.touched) c.touched.add(k);
    for (const [k, v] of this.begun) c.begun.set(k, v);
    for (const k of this.inTx) c.inTx.add(k);
    for (const k of this.waiting) c.waiting.add(k);
    for (const [k, v] of this.madeOf) c.madeOf.set(k, v);
    c.hidden = this.hidden;
    c.through = this.through;
    for (const [k, t] of this.limited) c.limited.set(k, t);
    return c;
  }

  /**
   * How a light got from one time to another. The room is read where one of its lights went both ways.
   * How it looks between two lights that fade opposite ways is not counted (S12b-K1). A step can be
   * several commands to one light, such as a colour and its level, the last of them at `acted`. A light
   * beside it that is still on its way is read from there on: before that the step is not all made.
   */
  private wayOf(
    units: readonly SimUnit[],
    room: boolean,
    from: number,
    to: number,
    through: ReadonlySet<string> = this.through,
    acted = from,
  ): Way {
    // A light that had settled by then was not on its way any more, whatever took it there. The gear is
    // asked for what it was doing then: it may have a newer command already.
    const moving = (u: SimUnit): boolean => {
      const { level, colour } = u.gear.fadesAt(from);
      return Math.max(level.end, colour.end) > from;
    };
    const one = (us: readonly SimUnit[]): Way => {
      const goesOn = us.length === 1 && us.some((u) => through.has(this.lightOf(u)) && moving(u));
      const start = goesOn && room ? Math.min(to, Math.max(from, acted)) : from;
      return crossing(us, start, to, goesOn);
    };
    if (!room) return one(units);
    const lights = new Map<string, SimUnit[]>();
    for (const u of units) {
      const k = this.lightOf(u);
      lights.set(k, [...(lights.get(k) ?? []), u]);
    }
    const ways = [...lights.values()].map(one);
    const read = (t: number): Moment => ({
      t,
      light: units.reduce<Glow>((g, u) => add(g, glowOf(u, t)), DARK),
    });
    const all = (by: keyof Way): Moment[] => {
      const times = new Map<number, number>();
      for (const m of ways.flatMap((w) => w[by])) {
        const seen = m.seen ?? m.t;
        times.set(seen, Math.min(times.get(seen) ?? Infinity, m.t));
      }
      let t = 0;
      return [...times]
        .sort(([a], [b]) => a - b)
        .map(([seen, made]) => {
          t = Math.max(t, made);
          return { ...read(seen), t, ...(t < seen ? { seen } : {}) };
        });
    };
    const red = all('red');
    return {
      lum: all('lum'),
      red: red.length === 0 ? red : withEdges([read(from), ...red], read).slice(1),
    };
  }

  /** The gear that makes up a light, or the room, without `out`. */
  private unitsOf(sim: Simulator, scope: string, out: ReadonlySet<string>): readonly SimUnit[] {
    if (scope === ROOM_AS_MODELLED) return sim.all;
    if (scope === ROOM) return sim.all.filter((u) => !out.has(u.id));
    return sim.all.filter((u) => this.lightOf(u) === scope);
  }

  /**
   * Count a command delivered at `at`. The simulator has it already: gear keeps what it did before,
   * so the light just before can still be read. A command with no transaction is a change of its own.
   * `early` is how much sooner than `at` it may have been delivered.
   */
  note(
    sim: Simulator,
    cmd: Command,
    at: number,
    tx: number | undefined,
    r: Reached,
    early = 0,
  ): void {
    const same = tx !== undefined && tx === this.tx;
    const gear = [...r.units.map((u) => u.id), ...r.unsure.map((x) => x.id)];
    if (LOADS_TEMPORARY.has(cmd.id)) {
      for (const x of gear) this.waiting.add(x);
      return;
    }
    if (!LIGHT_CHANGING.has(cmd.id) || (r.units.length === 0 && r.unsure.length === 0)) return;
    const parts = COLOUR_ONLY.has(cmd.id)
      ? ['colour']
      : cmd.id === 'GO_TO_SCENE' || cmd.id === 'RESET'
        ? ['colour', 'level']
        : ['level'];
    const keys = gear.flatMap((x) =>
      [...parts, ...(this.waiting.has(x) ? ['colour'] : [])].map((p) => `${x} ${p}`),
    );
    // A level of 0 is never held, so what it does before it goes down counts: the colour it brings in may
    // be brighter.
    const zero = cmd.id === 'DAPC' && cmd.value === 0;
    const bringsIn = new Set(zero ? gear.filter((x) => this.waiting.has(x)) : []);
    for (const x of gear) this.waiting.delete(x);
    if (!same) {
      this.inTx.clear();
      this.txFrom = at;
    }
    if (!same || keys.some((k) => this.touched.has(k))) {
      this.touched.clear();
      this.tx = tx;
      this.begun.clear();
    }
    for (const k of keys) this.touched.add(k);
    // Every output of each light this reaches, and of the room.
    const lights = new Set(r.units.map((u) => this.lightOf(u)));
    const unsure = new Set(r.unsure.map((x) => x.light));
    const isUnsure = (scope: string): boolean =>
      scope === ROOM ? unsure.size > 0 : unsure.has(scope);
    const hidden = r.hidden ?? NONE;
    const were = this.through;
    const through = new Set(were);
    this.through = through;
    const rooms = r.hidden === undefined ? [ROOM] : [ROOM, ROOM_AS_MODELLED];
    for (const scope of new Set([...lights, ...unsure, ...rooms])) {
      const modelled = scope === ROOM_AS_MODELLED;
      const room = scope === ROOM || modelled;
      const sumOf = (us: readonly SimUnit[], t?: number): Glow =>
        us.reduce<Glow>((g, u) => add(g, glowOf(u, t)), DARK);
      const units = this.unitsOf(sim, scope, hidden);
      const sum = (t?: number): Glow => sumOf(units, t);
      let track = this.tracks.get(scope);
      const made = units.map((u) => `${u.id} ${String(!modelled && hidden.has(u.id))}`).join();
      const other = track !== undefined && this.madeOf.get(scope) !== made;
      this.madeOf.set(scope, made);
      const to = [
        ...r.units.filter((u) => room || this.lightOf(u) === scope),
        ...r.unsure.filter((x) => room || x.light === scope),
      ]
        .map((x) => x.id)
        .join();
      const last = this.begun.get(scope);
      this.begun.set(scope, to);
      this.inTx.add(scope);
      const upTo = at - JUST_BEFORE_MS;
      const before = sum(upTo);
      const kind: Kind = room ? 'room' : units.length > 1 ? 'outputs' : 'driver';
      // How the light got here from the step before.
      const wayOf = (us: readonly SimUnit[]): Way => {
        const since = track?.since();
        return since === undefined
          ? STRAIGHT
          : this.wayOf(us, room, Math.max(since, at - PAST_MS), upTo, were, track?.acted());
      };
      // Whether one driver's fade from before `from` goes on through this step.
      const goesOn = (from: number): boolean => {
        const [u] = units;
        if (kind !== 'driver' || u === undefined) return false;
        const { level, colour } = u.gear.fadesAt(at);
        const limit = LIMITS.has(cmd.id);
        // A new limit sets the level going again from its own time. It is the same fade.
        if (limit) this.limited.set(scope, level.start);
        const old = (start: number): boolean => start < from || start === this.limited.get(scope);
        const on =
          limit || bringsIn.has(u.id) || [level, colour].some((f) => old(f.start) && f.end > at);
        if (on) through.add(scope);
        else through.delete(scope);
        return on;
      };
      // The next command may cut this one short, and by then it may be further on than it seems. Only
      // for one command that moves several outputs, as a scene does. Sent one by one, as the app sends
      // them, the outputs cross slowly enough to be read as dated, and this would count too many.
      const ahead = (): void => {
        const mine = units.filter((u) => r.units.includes(u));
        const end = Math.max(...units.map((u) => u.gear.settlesAt()));
        if (early > 0 && mine.length > 1 && end > at)
          track?.mayBeEarly(early, this.wayOf(units, room, at, end));
      };
      if (last === undefined) {
        if (track === undefined) {
          track = new Track(before, kind);
          this.tracks.set(scope, track);
        }
        track.kind = kind;
        const past = other ? this.unitsOf(sim, scope, this.hidden) : units;
        track.begin(other ? sumOf(past, upTo) : before, at, wayOf(past), this.txFrom);
        if (other) track.rebase(before);
        track.reach(sum(at), sum(), isUnsure(scope), goesOn(at), at);
        ahead();
        continue;
      }
      // The next command can end the fade that went on through the one before it. What that one did at
      // once then stays a step of its own.
      const began = track?.began() ?? at;
      const wentOn = room ? [...lights].some((l) => were.has(l)) : were.has(scope);
      // A new limit moves the light at its own time, so it is a step too.
      if (last !== to || wentOn || LIMITS.has(cmd.id)) track?.next(before, at, wayOf(units));
      // Gear that stopped being known part way through a change makes the whole of it unsure.
      track?.reach(sum(at), sum(), other || isUnsure(scope), goesOn(began), at);
      ahead();
    }
    this.hidden = hidden;
  }

  /**
   * Every light's turns, with the change under way at its end. The light on the way there is read from
   * the simulator, for the lights the last transaction reached. The others were judged when they went.
   */
  turns(sim: Simulator): { scope: string; what: 'brightness' | 'red'; times: readonly number[] }[] {
    return [...this.tracks].flatMap(([scope, t]) => {
      const since = t.since();
      const units = this.inTx.has(scope) ? this.unitsOf(sim, scope, this.hidden) : [];
      const end = Math.max(...units.map((u) => u.gear.settlesAt()));
      const room = scope === ROOM || scope === ROOM_AS_MODELLED;
      const { lum, red } = t.turns(
        since !== undefined && end > since
          ? this.wayOf(units, room, since, end, this.through, t.acted())
          : STRAIGHT,
      );
      return [
        { scope, what: 'brightness' as const, times: lum },
        { scope, what: 'red' as const, times: red },
      ];
    });
  }
}

/**
 * Whether the turns made at `from` or later keep to the limit: with each of them, at most six turns
 * in the second before it.
 */
export function breach(
  turns: readonly number[],
  from: number,
): { ok: true } | { ok: false; waitMs?: number } {
  const old = turns.filter((t) => t < from);
  const mine = turns.filter((t) => t >= from);
  const passes = (d: number): boolean =>
    mine.every((t) => {
      const since = t + d - WINDOW_MS;
      const n =
        old.filter((x) => x > since).length + mine.filter((x) => x + d > since && x <= t).length;
      return n <= MAX_TURNS;
    });
  if (passes(0)) return { ok: true };
  // The limit eases each time an old turn leaves the second before one of these.
  const eases = old.flatMap((x) => mine.map((t) => x + WINDOW_MS - t)).sort((a, b) => a - b);
  const waitMs = eases.find((d) => d > 0 && passes(d));
  return waitMs === undefined ? { ok: false } : { ok: false, waitMs };
}
