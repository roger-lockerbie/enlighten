/**
 * The order in which changes were asked for, by the lights they reach. A change can wait: for its turn on
 * tape B's five outputs, for the bus, or for the flash limit. This tells it whether something asked for
 * later has taken its place, so that a light a person switched off does not come on again by itself.
 */
import type { Source } from '../safety/types.ts';

/** The lights a change reaches, by the address each goes by, or all of them. */
export type Lights = readonly number[] | 'all';

/** What a change sets. A newer colour does not take the place of a level, nor a level that of a colour. */
export type Part = 'level' | 'colour';

/** What a change does to the light. */
export interface Reach {
  readonly lights: Lights;
  readonly sets: readonly Part[];
  /** True when it only switches off. */
  readonly off: boolean;
}

/** A change that was asked for, and its place in the order. */
export interface Change extends Reach {
  readonly place: number;
  readonly source: Source;
}

/** The place in the order that a request keeps while it is tried again. */
export interface Turn {
  place?: number;
  /** For one of several requests that a typed line makes: what had been asked for when the line began. */
  readonly line?: { from?: number };
}

/** Why a change that waits is given up. */
export type Over = 'stopped' | 'off' | 'newer';

export const OVER_TEXT: Record<Over, string> = {
  stopped: 'Stopped.',
  off: 'It was switched off since.',
  newer: 'A newer change took its place.',
};

export function touches(lights: Lights, address: number): boolean {
  return lights === 'all' || lights.includes(address);
}

/**
 * The places of the changes to a light: the newest that stands for good, and those after it whose answer
 * has not come yet, oldest first. One of those can be refused, and is taken back then.
 */
interface Spots {
  readonly stands: number;
  readonly open: readonly number[];
}
type Places = Map<number | 'all', Spots>;

const eachOf = (lights: Lights): readonly (number | 'all')[] =>
  lights === 'all' ? ['all'] : lights;

const lastOf = (s: Spots | undefined): number => s?.open.at(-1) ?? s?.stands ?? 0;

export class Asked {
  /** The place of the last thing asked for. */
  private last = 0;
  private readonly changed: Record<Part, Places> = { level: new Map(), colour: new Map() };
  private readonly dark: Places = new Map();
  /**
   * As `changed`, for what sets the light itself. A step goes on from where the light is, and a scene can
   * leave it as it is. Neither takes the place of a control's last value.
   */
  private readonly replaced: Record<Part, Places> = { level: new Map(), colour: new Map() };
  /** The last stop, and the last that ended scripts too. */
  private stopped = 0;
  private halted = 0;

  /** The place of the last thing asked for: what comes after it was asked for later. */
  get place(): number {
    return this.last;
  }

  /**
   * Note a change. Gives its place. `open` is for one that can be refused, until `settle` or `undo`.
   * `replaces` says which lights it sets by itself, for each part, when that is not all that it reaches.
   */
  note(
    { lights, sets, off }: Reach,
    open = false,
    replaces: Readonly<Record<Part, Lights>> = { level: lights, colour: lights },
  ): number {
    const n = ++this.last;
    const add = (m: Places, x: number | 'all'): void => {
      const s = m.get(x) ?? { stands: 0, open: [] };
      m.set(x, open ? { ...s, open: [...s.open, n] } : { stands: n, open: [] });
    };
    for (const x of eachOf(lights)) {
      for (const part of sets) add(this.changed[part], x);
      if (off) add(this.dark, x);
    }
    for (const part of sets) for (const x of eachOf(replaces[part])) add(this.replaced[part], x);
    return n;
  }

  /** Take back a change that was refused. What it would have ended stands again. */
  undo(place: number): void {
    this.close(place, false);
  }

  /** A change was not refused, so it stands for good. */
  settle(place: number): void {
    this.close(place, true);
  }

  private close(place: number, stays: boolean): void {
    const { changed, replaced, dark } = this;
    for (const m of [changed.level, changed.colour, replaced.level, replaced.colour, dark])
      for (const [x, s] of m) {
        if (!s.open.includes(place)) continue;
        const stands = stays ? place : s.stands;
        m.set(x, { stands, open: s.open.filter((n) => n !== place && n > stands) });
      }
  }

  /** Note a stop. What waits is not sent after it, but for a line of a script that goes on. */
  stop(scripts = true): void {
    this.stopped = ++this.last;
    if (scripts) this.halted = this.last;
  }

  /**
   * What took the place of a change on one light, if anything did. Switching it off does, except that a
   * colour is kept for when the light is on. A newer change does, except that a script goes on over a
   * control that a person moves meanwhile. Nothing takes the place of switching off.
   */
  private one(c: Change, x: number | 'all'): Over | undefined {
    const after = (m: Places): boolean =>
      lastOf(m.get(x)) > c.place || lastOf(m.get('all')) > c.place;
    if (c.off) return undefined;
    if (c.sets.includes('level') && after(this.dark)) return 'off';
    return c.source !== 'script' && c.sets.some((part) => after(this.changed[part]))
      ? 'newer'
      : undefined;
  }

  /**
   * Whether the value of a control that had given way is out of date: something since has set what it
   * sets, or everything was stopped. A level of 0 is no exception, as it is not on its way.
   */
  outdated(c: Change): boolean {
    const after = (m: Places, x: number | 'all'): boolean => lastOf(m.get(x)) > c.place;
    const since = (m: Places): boolean =>
      eachOf(c.lights).some((x) => after(m, x) || after(m, 'all'));
    return (
      this.halted > c.place ||
      (c.sets.includes('level') && since(this.dark)) ||
      c.sets.some((part) => since(this.replaced[part]))
    );
  }

  /** The lights, of some, that a change still stands for. */
  left(c: Change, lights: readonly number[]): number[] {
    return lights.filter((x) => this.one(c, x) === undefined);
  }

  /**
   * What was asked for since that ends a change, if anything: a stop, or something newer for each of its
   * lights. Where it is for all lights and they are not known, switching any of them off ends it.
   */
  since(c: Change): Over | undefined {
    if (c.off) return undefined;
    const why = eachOf(c.lights).map((x) => this.one(c, x));
    const none = why.length > 0 && !why.includes(undefined);
    const dark = [...this.dark.values()].some((n) => lastOf(n) > c.place);
    if (none && why.includes('off')) return 'off';
    if (c.lights === 'all' && dark && c.sets.includes('level')) return 'off';
    if ((c.source === 'script' ? this.halted : this.stopped) > c.place) return 'stopped';
    return none ? 'newer' : undefined;
  }
}
