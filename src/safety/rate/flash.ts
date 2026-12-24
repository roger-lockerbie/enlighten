/**
 * The flash limit (SPEC S3, ADR 0028): no more than three full flashes in any one second, for each
 * light and for the room. It is the only thing the flash limit counts.
 *
 * It counts steps, not samples. A step is what the commands of one transaction do to the light when
 * they go to the same gear, one after another: the light just before the first, and the light it is
 * heading for after the last. One driver's colour and its level are one step. Tape B in 5C is five
 * outputs, so a colour there is a step for each output it changes, and the light between them counts:
 * from one white to the other it is twice as bright for a moment. Two tapes in one transaction are two
 * steps to the room. A second level or a second colour for the same output starts another change, so a
 * transaction cannot hide a flash in itself. A step that takes the light 10% or more the other way from
 * the step before is a turn, and two turns make a flash. The same is counted for strong red coming and
 * going, on its own.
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
  return g.red > 0 && g.red >= RED_SHARE * g.all ? g.red : 0;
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

/** Take the light to `v` by a change made at `t`. */
function move(s: Turns, v: number, t: number): void {
  s.lo = Math.min(s.lo, v);
  s.hi = Math.max(s.hi, v);
  const rose = v - s.lo >= TURN_RATIO * v && v > s.lo;
  const fell = s.hi - v >= TURN_RATIO * s.hi && s.hi > v;
  if (s.dir !== 1 && rose) {
    s.dir = 1;
    s.at.push(t);
    s.lo = s.hi = v;
  } else if (s.dir !== -1 && fell) {
    s.dir = -1;
    s.at.push(t);
    s.lo = s.hi = v;
  }
}

/** A step: when it was made, what it did at once, and where it is heading or where it ended. */
interface Step {
  readonly t: number;
  readonly now: Glow;
  readonly to: Glow;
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
 * A step that the next one follows ended there: where it was heading, or part way when its fade was cut
 * short. A colour's fade can pass through a darker mix on its way, which is still the one step, so the
 * light is held between where the step began and where it was heading.
 */
const ended = (s: Step, light: Glow): Step => ({
  ...s,
  to: {
    lum: between(light.lum, s.now.lum, s.to.lum),
    red: between(light.red, s.now.red, s.to.red),
    all: between(light.all, s.now.all, s.to.all),
  },
});

/** One light's history, or the room's. */
export class Track {
  private readonly lum: Turns;
  private readonly red: Turns;
  private open: Open | undefined;
  /**
   * Made of several outputs, as the room is and tape B in 5C. What a step does at once counts too then:
   * another output may be fading the other way.
   */
  private readonly several: boolean;

  constructor(from: Glow, several = false, copy?: Track) {
    this.several = copy?.several ?? several;
    this.lum = copy === undefined ? turnsFrom(from.lum) : copyTurns(copy.lum);
    this.red = copy === undefined ? turnsFrom(strongRed(from)) : copyTurns(copy.red);
    this.open = copy?.open;
  }

  copy(): Track {
    return new Track(DARK, false, this);
  }

  /** Take the light through the steps of a change that is over. */
  private settle(o: Open, last: Step): void {
    const steps = [...o.done, last];
    for (const [s, of] of [
      [this.lum, (g: Glow) => g.lum],
      [this.red, strongRed],
    ] as const) {
      const go = (x: Turns): void => {
        for (const { t, now, to } of steps) {
          if (this.several) move(x, of(now), t);
          move(x, of(to), t);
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

  /** A new change starts at `t`, with the light at `before`. The change before it ended there. */
  begin(before: Glow, t: number): void {
    const o = this.open;
    if (o !== undefined) this.settle(o, ended(o.step, before));
    for (const s of [this.lum, this.red]) s.at = s.at.filter((x) => x > t - 2 * WINDOW_MS);
    this.open = {
      from: before,
      done: [],
      step: { t, now: before, to: before },
      unsure: false,
    };
  }

  /** The change goes on to other gear at `t`, with the light at `before`: its next step. */
  next(before: Glow, t: number): void {
    const o = this.open;
    if (o === undefined) return;
    this.open = {
      ...o,
      done: [...o.done, ended(o.step, before)],
      step: { t, now: before, to: before },
    };
  }

  /** Other gear makes up the light from here on, so it starts again from `v`. Call it after `begin`. */
  rebase(v: Glow): void {
    restart(this.lum, v.lum);
    restart(this.red, strongRed(v));
    const o = this.open;
    if (o !== undefined) this.open = { ...o, from: v, step: { ...o.step, now: v, to: v } };
  }

  /** What the step under way does, as its commands arrive. */
  reach(now: Glow, to: Glow, unsure: boolean): void {
    const o = this.open;
    if (o === undefined) return;
    this.open = { ...o, step: { ...o.step, now, to }, unsure: o.unsure || unsure };
  }

  /** The turns with the change under way at its end: brightness, then red. */
  turns(): { lum: readonly number[]; red: readonly number[] } {
    const c = this.copy();
    if (c.open !== undefined) c.settle(c.open, c.open.step);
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

/** The light just before a time, which is before a command delivered then has done anything. */
const JUST_BEFORE_MS = 0.001;

/** Counts the turns every light and the room make, step by step. */
export class FlashCount {
  private readonly tracks = new Map<string, Track>();
  private readonly lightOf: (u: SimUnit) => string;
  /** The transaction the change under way belongs to, and the outputs it has set so far. */
  private tx: number | undefined;
  private readonly touched = new Set<string>();
  /** The lights this change has reached, and the gear of each that its last command went to. */
  private readonly begun = new Map<string, string>();
  /** Gear that may have a colour loaded and not shown: its next level brings that in as well. */
  private readonly waiting = new Set<string>();
  /** The gear each light was last added up from, and whether its light was known. */
  private readonly madeOf = new Map<string, string>();
  /** The gear whose light was not known at the last change. */
  private hidden: ReadonlySet<string> = NONE;

  constructor(lightOf: (u: SimUnit) => string) {
    this.lightOf = lightOf;
  }

  /** A copy to judge a transaction on. */
  copy(): FlashCount {
    const c = new FlashCount(this.lightOf);
    for (const [k, t] of this.tracks) c.tracks.set(k, t.copy());
    c.tx = this.tx;
    for (const k of this.touched) c.touched.add(k);
    for (const [k, v] of this.begun) c.begun.set(k, v);
    for (const k of this.waiting) c.waiting.add(k);
    for (const [k, v] of this.madeOf) c.madeOf.set(k, v);
    c.hidden = this.hidden;
    return c;
  }

  /**
   * Count a command delivered at `at`. The simulator has it already: gear keeps what it did before,
   * so the light just before can still be read. A command with no transaction is a change of its own.
   */
  note(sim: Simulator, cmd: Command, at: number, tx: number | undefined, r: Reached): void {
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
    for (const x of gear) this.waiting.delete(x);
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
    const rooms = r.hidden === undefined ? [ROOM] : [ROOM, ROOM_AS_MODELLED];
    for (const scope of new Set([...lights, ...unsure, ...rooms])) {
      const modelled = scope === ROOM_AS_MODELLED;
      const room = scope === ROOM || modelled;
      const partsOf = (out: ReadonlySet<string>): readonly SimUnit[] =>
        sim.all.filter((u) => (room ? modelled || !out.has(u.id) : this.lightOf(u) === scope));
      const sumOf = (us: readonly SimUnit[], t?: number): Glow =>
        us.reduce<Glow>((g, u) => add(g, glowOf(u, t)), DARK);
      const units = partsOf(hidden);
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
      const before = sum(at - JUST_BEFORE_MS);
      if (last === undefined) {
        if (track === undefined) {
          track = new Track(before, room || units.length > 1);
          this.tracks.set(scope, track);
        }
        track.begin(other ? sumOf(partsOf(this.hidden), at - JUST_BEFORE_MS) : before, at);
        if (other) track.rebase(before);
        track.reach(sum(at), sum(), isUnsure(scope));
        continue;
      }
      if (last !== to) track?.next(before, at);
      // Gear that stopped being known part way through a change makes the whole of it unsure.
      track?.reach(sum(at), sum(), other || isUnsure(scope));
    }
    this.hidden = hidden;
  }

  /** Every light's turns, with the change under way at its end. */
  turns(): { scope: string; what: 'brightness' | 'red'; times: readonly number[] }[] {
    return [...this.tracks].flatMap(([scope, t]) => {
      const { lum, red } = t.turns();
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
