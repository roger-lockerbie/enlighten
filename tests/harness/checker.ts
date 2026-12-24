/**
 * An independent check of what the simulated bench did, against SPEC S3 and R6, for the property tests.
 *
 * It reads the light from the simulated gear itself, at the times the frames reached it, and counts
 * the turns each light and the room made (ADR 0028). It shares no code with `src/safety/rate`: the
 * guard predicts and refuses, this measures what came out. Which outputs are one light comes from the
 * simulator's drivers, not from the app.
 */
import { decode, type Command, type Frame } from '../../src/dali/codec.ts';
import { arcToFraction } from '../../src/dali/curve.ts';
import type { Address } from '../../src/dali/address.ts';
import type { TxFrame } from '../../src/dali/sequences.ts';
import { Governor } from '../../src/safety/governor.ts';
import type { Da5l } from '../../src/sim/gear.ts';
import {
  driverOf,
  SEND_TWICE_GAP_MS,
  type SimUnit,
  type Simulator,
} from '../../src/sim/simulator.ts';
import type { SimLog } from '../../src/transport/sim.ts';

const TURN = 0.1;
const RED = 0.8;
/** Two turns make a flash, so eight turns are the fourth. */
const MOST = 7;
const SECOND = 1000;
/** Where outputs cross, the light is read this often, or this many times in a long fade. */
const EVERY_MS = 4;
const AT_MOST = 1000;
const WEIGHT: Record<string, number> = {
  R: 0.2126,
  G: 0.7152,
  B: 0.0722,
  W: 1,
  WW: 1,
  CW: 1,
  mono: 1,
  unused: 0,
};

/**
 * Which transaction each frame belonged to, noted as a governor is told of it. A frame object is sent
 * once, so its identity is enough.
 */
const owner = new WeakMap<TxFrame, { by: object; tx: number | undefined }>();
type Observe = (
  this: Governor,
  ...of: Parameters<Governor['observe']>
) => ReturnType<Governor['observe']>;
const governors = Governor.prototype as { observe: Observe };
const { observe } = governors;
governors.observe = function (sent, result) {
  owner.set(sent.frame, { by: this, tx: sent.tx });
  return observe.call(this, sent, result);
};

/** What a frame can do to the light: set a level, set a colour, both, or load a colour. */
const LEVEL = new Set(
  [
    'DAPC OFF UP DOWN STEP_UP STEP_DOWN RECALL_MAX_LEVEL RECALL_MIN_LEVEL STEP_DOWN_AND_OFF',
    'ON_AND_STEP_UP GO_TO_LAST_ACTIVE_LEVEL CONTINUOUS_UP CONTINUOUS_DOWN GO_TO_SCENE RESET',
    'SET_MAX_LEVEL SET_MIN_LEVEL DT6_SELECT_DIMMING_CURVE',
  ].flatMap((x) => x.split(' ')),
);
const COLOUR = new Set(
  'DT8_ACTIVATE DT8_TC_STEP_COOLER DT8_TC_STEP_WARMER GO_TO_SCENE RESET'.split(' '),
);
const LOADS = /^DT8_(SET_TEMPORARY|COPY_REPORT)/;

/** One light at one moment: its luminance, and its strong red. */
interface Light {
  readonly lum: number;
  readonly red: number;
}

/** What several units show together, each at a time or, without one, where it was heading. */
function lightOf(units: readonly SimUnit[], at: number, heading: boolean): Light {
  let lum = 0;
  let red = 0;
  let all = 0;
  for (const u of units) {
    const d = heading ? u.gear.settledOutputAt(at) : u.gear.outputAt(at);
    d.terminals.forEach((v, i) => {
      const label = d.labels[i] ?? 'unused';
      if (label === 'unused') return;
      lum += v * (WEIGHT[label] ?? 0);
      all += v;
      if (label === 'R') red += v;
    });
  }
  return { lum, red: red > 0 && red >= RED * all ? red : 0 };
}

/** What one transaction did, as far as the rule for switching off goes. */
interface Sent {
  /** False once it has done anything but switch off. */
  off: boolean;
}

/** A value of one light, by the step that made it. */
interface Point {
  readonly t: number;
  readonly v: Light;
  readonly by: Sent;
}

/** What one step is doing to one light, or to the room. */
interface Open {
  readonly t: number;
  /** When the change it is part of began, with its first step. */
  readonly began: number;
  /** When the last frame of it arrived. */
  last: number;
  /** The units of this light it goes to. A command to others is the next step. */
  readonly units: string;
  readonly by: Sent;
  /** The drivers of one output whose level or colour still fades from an earlier step. */
  through: ReadonlySet<string>;
}

export interface RateProblem {
  readonly scope: string;
  readonly what: 'brightness' | 'red';
  readonly t: number;
  readonly turns: number;
}

const ROOM = 'room';

/**
 * Follows the frames on the simulated bus and notes what each step does to each light. A step is the
 * commands of one transaction that go to the same units one after another, up to where it sets an
 * output a second time. One driver's colour and its level are one step. Two outputs of tape B in 5C
 * are two, and so are two tapes to the room: the light between them can be seen. While one output fades
 * up and another fades down, the light is read all the way, as it can be darker in between. The same goes
 * for one that goes up and then off in one fade, and for one driver whose level still fades from an
 * earlier step while this one sets its colour, or the reverse. The strong
 * red of several outputs is read all the way whichever way they go: it can come and go in between.
 */
export class TraceRecorder {
  private readonly sim: Simulator;
  private readonly log: readonly SimLog[];
  private next: number;
  private prev: Frame | undefined;
  /** The transaction under way, what it did, and what its present part has set. */
  private from: { by: object; tx: number | undefined } | undefined;
  private sent: Sent = { off: true };
  private readonly set = new Set<string>();
  /** Units with a colour loaded that no level or ACTIVATE has brought in yet. */
  private readonly loaded = new Set<string>();
  /** The lights the present part of the transaction has reached. */
  private readonly reached = new Set<string>();
  private readonly open = new Map<string, Open>();
  /** The drivers of one output that a fade from before their last step still moves, or a new limit. */
  private readonly through = new Set<string>();
  private readonly points = new Map<string, Point[]>();

  /** Follow a bus from now on. The log is the transport's own, which grows as frames arrive. */
  constructor(sim: Simulator, log: readonly SimLog[]) {
    this.sim = sim;
    this.log = log;
    this.next = log.length;
    this.prev = log.at(-1)?.frame.frame;
  }

  /**
   * Take in the frames that have reached the bus. Call it at least every few seconds: the gear keeps
   * 20 s of its past. A frame the governor has not been told of yet waits for the next call.
   */
  record(): void {
    for (; this.next < this.log.length; this.next++) {
      const l = this.log[this.next];
      if (l === undefined || !owner.has(l.frame)) return;
      this.take(l);
    }
  }

  private take(l: SimLog): void {
    const cmd = decode(l.frame.frame, this.prev);
    this.prev = l.frame.frame;
    // Gear acts on the second copy of a frame that goes twice.
    const at = l.at + (l.frame.sendTwice ? SEND_TWICE_GAP_MS : 0);
    if (cmd?.address !== undefined) this.command(cmd, cmd.address, at, owner.get(l.frame));
  }

  private command(
    cmd: Command,
    address: Address,
    at: number,
    from: { by: object; tx: number | undefined } | undefined,
  ): void {
    const units = this.sim.reached(address);
    const same = from?.tx !== undefined && from.tx === this.from?.tx && from.by === this.from.by;
    if (LOADS.test(cmd.id)) {
      units.forEach((u) => this.loaded.add(u.id));
      return;
    }
    const parts = [
      ...(LEVEL.has(cmd.id) ? ['level'] : []),
      ...(COLOUR.has(cmd.id) ? ['colour'] : []),
    ];
    if (parts.length === 0 || units.length === 0) return;
    const brought = new Set(units.map((u) => u.id).filter((x) => this.loaded.has(x)));
    // A level brings a loaded colour in with it, so it sets both.
    const keys = units.flatMap((u) => [
      ...parts.map((p) => `${p} ${u.id}`),
      ...(this.loaded.delete(u.id) ? [`colour ${u.id}`] : []),
    ]);
    if (!same) this.sent = { off: true };
    if (!same || keys.some((k) => this.set.has(k))) {
      this.set.clear();
      this.reached.clear();
      this.from = from;
    }
    for (const k of keys) this.set.add(k);
    // Off by a fade ends at the lowest level first, and a light below it goes up to it. One that brings
    // in a loaded colour can be brighter on its way, too.
    const sinks = (u: SimUnit): boolean => {
      const { start, end } = u.gear.fadesAt(at).level;
      const down = u.gear.levelAt(end - 0.001) <= u.gear.levelAt(start);
      return end <= start || (down && !brought.has(u.id));
    };
    this.sent.off &&=
      cmd.id === 'OFF' || (cmd.id === 'DAPC' && cmd.value === 0 && units.every(sinks));
    const limit = cmd.id === 'SET_MIN_LEVEL' || cmd.id === 'SET_MAX_LEVEL';
    const goesOn = (driver: string, began: number): void => {
      const mine = this.sim.all.filter((u) => driverOf(u) === driver);
      const older = mine.some((u) =>
        Object.values(u.gear.fadesAt(at)).some((f) => f.start < began - 0.0005 && f.end > at),
      );
      const brings = cmd.id === 'DAPC' && cmd.value === 0 && mine.some((u) => brought.has(u.id));
      if (mine.length === 1 && (limit || older || brings)) this.through.add(driver);
      else this.through.delete(driver);
    };
    for (const scope of new Set([...units.map(driverOf), ROOM])) {
      const o = this.open.get(scope);
      const to = units
        .filter((u) => scope === ROOM || driverOf(u) === scope)
        .map((u) => u.id)
        .join();
      const again = o !== undefined && this.reached.has(scope);
      // What a command did at once while an earlier fade went on is a step of its own: the next one can
      // end that fade.
      const wentOn = units.some(
        (u) => (scope === ROOM || driverOf(u) === scope) && o?.through.has(driverOf(u)) === true,
      );
      // A new limit moves the light at its own time, whatever the command before it did.
      if (again && o.units === to && !wentOn && !limit) {
        o.last = at;
        if (scope !== ROOM) goesOn(scope, o.began);
        o.through = new Set(this.through);
        continue;
      }
      const began = again ? o.began : at;
      this.reached.add(scope);
      if (!this.points.has(scope))
        this.points.set(scope, [
          { t: at, v: this.light(scope, at - 0.001, false), by: { off: true } },
        ]);
      this.close(scope, at - 0.001);
      if (scope !== ROOM) goesOn(scope, began);
      const through = new Set(this.through);
      this.open.set(scope, { t: at, began, last: at, units: to, by: this.sent, through });
    }
  }

  private light(scope: string, at: number, heading: boolean): Light {
    const units = scope === ROOM ? this.sim.all : this.sim.all.filter((u) => driverOf(u) === scope);
    return lightOf(units, at, heading);
  }

  /** What a step did to a light, once the next step on it starts or the test ends. */
  private close(scope: string, end: number): void {
    const o = this.open.get(scope);
    const points = this.points.get(scope);
    if (o === undefined || points === undefined) return;
    this.open.delete(scope);
    const from = Math.min(o.last, end);
    const now = this.light(scope, from, false);
    const to = this.light(scope, end, true);
    const was = this.light(scope, end, false);
    const units = scope === ROOM ? this.sim.all : this.sim.all.filter((u) => driverOf(u) === scope);
    // A fade cut short got part of the way. One driver's colour may dip on its way, as one change. The
    // outputs of tape B in 5C show what they show: one may wait at its lowest level to go off, which
    // is not in what it was heading for. The room can be brighter than both ends for the same reason.
    const part = (a: number, b: number, v: number) =>
      scope !== ROOM && units.length > 1
        ? v
        : Math.min(Math.max(v, Math.min(a, b)), scope === ROOM ? Infinity : Math.max(a, b));
    // With several outputs, what the step did at once counts too: another of them may be fading. It does
    // for one driver whose level or colour goes on fading from before.
    const through = units.some((u) => o.through.has(driverOf(u)));
    if (scope === ROOM || units.length > 1 || through) points.push({ t: o.t, v: now, by: o.by });
    const went = units.map((u) => lightOf([u], end, false).lum - lightOf([u], from, false).lum);
    // A level can go up and then down in one step too: a fade to off that starts below the lowest level.
    const opposite =
      through ||
      (went.some((x) => x > 0) && went.some((x) => x < 0)) ||
      units.some((u) => this.bothWays(u, from, end));
    const together = went.filter((x) => x !== 0).length > 1;
    if (opposite || together) {
      const step = Math.max(EVERY_MS, (end - from) / AT_MOST);
      const read = (t: number, seen: Light): void => {
        const v = opposite ? seen : { lum: now.lum, red: seen.red };
        const before = points.at(-1)?.v;
        // A light that stays as it was cannot turn.
        if (before?.lum !== v.lum || before.red !== v.red) points.push({ t, v, by: o.by });
      };
      for (let t = from + step; t < end; t += step) read(t, this.light(scope, t, false));
      read(end, was);
      if (opposite) return;
    }
    points.push({
      t: o.t,
      v: {
        lum: part(now.lum, to.lum, was.lum),
        // Read all the way, it is what it was at the end.
        red: together ? was.red : part(now.red, to.red, was.red),
      },
      by: o.by,
    });
  }

  /** Whether one unit's level went up and down between two times, read every few milliseconds. */
  private bothWays(u: SimUnit, from: number, end: number): boolean {
    const step = Math.max(EVERY_MS, (end - from) / AT_MOST);
    let [up, down, was] = [false, false, u.gear.levelAt(from)];
    for (let t = from + step; ; t += step) {
      const v = u.gear.levelAt(Math.min(t, end));
      up ||= v > was;
      down ||= v < was;
      was = v;
      if (t >= end) return up && down;
    }
  }

  /** Every light's values, with the last step on each taken to its end. */
  values(): ReadonlyMap<string, readonly Point[]> {
    for (; this.next < this.log.length; this.next++) {
      const l = this.log[this.next];
      if (l !== undefined) this.take(l);
    }
    for (const scope of [...this.open.keys()]) this.close(scope, this.sim.settlesAt() + 1);
    return this.points;
  }
}

/** The times a value turned: 10% or more of the brighter light, the other way from the turn before. */
export function turnsOf(points: readonly { t: number; v: number }[]): number[] {
  const out: number[] = [];
  let way = 0;
  let low = points[0]?.v ?? 0;
  let high = low;
  for (const { t, v } of points) {
    if (way >= 0) high = Math.max(high, v);
    if (way <= 0) low = Math.min(low, v);
    if (way <= 0 && v > low && v - low >= TURN * v) {
      way = 1;
      high = v;
      out.push(t);
    } else if (way >= 0 && v < high && high - v >= TURN * high) {
      way = -1;
      low = v;
      out.push(t);
    }
  }
  return out;
}

/** The times that end a second with more than three full flashes in it, and how many turns it had. */
export function flashesOver(turns: readonly number[]): { t: number; turns: number }[] {
  return turns
    .map((t) => ({ t, turns: turns.filter((x) => x > t - SECOND && x <= t).length }))
    .filter((x) => x.turns > MOST);
}

/**
 * Every place a light or the room made more than three full flashes in a second, but where the
 * transaction that did it only switched lights off. OFF is never refused (ADR 0028). It can add to a flash already
 * under way, in the room most of all, where another light may be fading up. It cannot go on: a light
 * has to come on again first, and that is refused.
 */
export function rateProblems(rec: TraceRecorder): RateProblem[] {
  const out: RateProblem[] = [];
  for (const [scope, list] of rec.values())
    for (const what of ['brightness', 'red'] as const) {
      const turns = turnsOf(list.map((p) => ({ t: p.t, v: what === 'red' ? p.v.red : p.v.lum })));
      const off = new Set(list.filter((p) => p.by.off).map((p) => p.t));
      for (const x of flashesOver(turns)) if (!off.has(x.t)) out.push({ scope, what, ...x });
    }
  return out;
}

/** The ceiling's measure for one gear at a time, from its own model (SPEC R6.6). */
export function measureOf(g: Da5l, t: number): number {
  const m = g.model;
  const c = g.colourAt(t);
  let channels = 0;
  for (let i = 0; i < m.channels; i++) channels += Math.max(0, Math.min(254, c.ch[i] ?? 0)) / 254;
  // Gear with Tc and channels both lights one colour type at a time (ADR 0025): the side in force
  // is what it puts out. This is the gear's own state, not the governor's worse-of-two rule.
  const sum =
    !m.tc && m.channels === 0
      ? 1
      : m.tc && m.channels > 0
        ? c.active === 'rgbwaf'
          ? channels
          : 1
        : (m.tc ? 1 : 0) + channels;
  return g.arcFractionAt(t) * sum;
}

/** The highest measure over a time range, at every breakpoint and on a 25 ms grid. */
export function maxMeasure(
  sim: Simulator,
  from: number,
  to: number,
): { id: string; t: number; v: number } {
  let best = { id: '', t: from, v: 0 };
  for (const u of sim.all) {
    const times = new Set<number>(u.gear.breakpoints(from, to));
    for (let t = from; t <= to; t += 25) times.add(t);
    for (const t of times) {
      const v = measureOf(u.gear, t);
      if (v > best.v) best = { id: u.id, t, v };
    }
  }
  return best;
}

export const ceilingFraction = arcToFraction;
