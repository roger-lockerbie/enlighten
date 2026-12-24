/**
 * The order in which changes were asked for, by the lights they reach. A change can wait: for its turn on
 * tape B's five outputs, or for the flash limit. This tells it whether something asked for later has
 * taken its place, so that a light a person switched off does not come on again by itself.
 */

/** The lights a change reaches, by the address each goes by, or all of them. */
export type Lights = readonly number[] | 'all';

/** The place in the order that a request keeps while it is tried again. */
export interface Turn {
  place?: number;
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

export class Asked {
  /** The place of the last thing asked for. */
  private last = 0;
  private readonly changed = new Map<number | 'all', number>();
  private readonly dark = new Map<number | 'all', number>();
  private stopped = 0;

  /** The place of the last thing asked for: what comes after it was asked for later. */
  get place(): number {
    return this.last;
  }

  /** Note a change to some lights, and whether it only switches them off. Gives its place. */
  note(lights: Lights, off = false): number {
    const n = ++this.last;
    for (const x of lights === 'all' ? (['all'] as const) : lights) {
      this.changed.set(x, n);
      if (off) this.dark.set(x, n);
    }
    return n;
  }

  /** Note a stop. What waits is not sent after it. */
  stop(): void {
    this.stopped = ++this.last;
  }

  /**
   * What was asked for since `place` that ends a change to these lights, if anything. Switching off any
   * of them does. A newer change does only when it reaches them all, or the others would go without.
   */
  since(place: number, lights: Lights): Over | undefined {
    const after = (m: ReadonlyMap<number | 'all', number>, x: number | 'all'): boolean =>
      (m.get(x) ?? 0) > place || (m.get('all') ?? 0) > place;
    const each = lights === 'all' ? (['all'] as const) : lights;
    const off =
      lights === 'all'
        ? [...this.dark.values()].some((n) => n > place)
        : lights.some((x) => after(this.dark, x));
    if (off) return 'off';
    if (this.stopped > place) return 'stopped';
    return each.length > 0 && each.every((x) => after(this.changed, x)) ? 'newer' : undefined;
  }
}
