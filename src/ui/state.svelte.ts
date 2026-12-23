/**
 * The page's state: the newest snapshot, the stored preferences, and the bus monitor's history. One
 * instance, made by App.svelte once the preferences are loaded, so the bus worker starts with the
 * stored ceiling and bench set-up (ADR 0009).
 */
import { DEFAULT_CEILING_ARC } from '../safety/governor.ts';
import type { MonitorLine, Snapshot } from '../engine/engine.ts';
import type { CallResult } from '../engine/protocol.ts';
import type { StoredLine } from '../console/history.ts';
import type { TapeBSetting } from '../sim/settings.ts';
import { DEFAULT_PREFERENCES, type Preferences, type StoredScript } from '../store/schema.ts';
import type { Store } from '../store/store.ts';
import type { Snippet } from 'svelte';
import type { BusClient } from './bus.ts';
import { ConsoleState, platform } from './console.svelte.ts';

/** What the page loads from the store before it starts. */
export interface Stored {
  readonly prefs: Preferences;
  readonly history: readonly StoredLine[];
  readonly scripts: readonly StoredScript[];
  /** Records that could not be used, for the banner. */
  readonly problem?: string;
}

/** Lines the bus monitor keeps in the page. The worker sends its newest 50 with each snapshot. */
export const MONITOR_KEEP = 2000;

export class AppState {
  readonly client: BusClient;
  readonly store: Store;
  snap = $state<Snapshot | undefined>(undefined);
  dead = $state<string | undefined>(undefined);
  prefs = $state<Preferences>(DEFAULT_PREFERENCES);
  /** A stored record that could not be used, for the banner. */
  storeProblem = $state<string | undefined>(undefined);
  /** Counts up when the stored design is replaced from outside its pages, by an import. */
  designRev = $state(0);
  /** A stored ceiling above the default, offered back with a confirmation rather than applied. */
  savedCeiling = $state<number | undefined>(undefined);
  /** The device the playground and inspector show. */
  selected = $state(0);
  monitor = $state<MonitorLine[]>([]);
  monitorPaused = $state(false);
  /** The ceiling dialog, and a raise waiting for its typed confirmation. */
  ceilingOpen = $state(false);
  raiseTo = $state<number | undefined>(undefined);
  /** The last answer to a ceiling change, shown in its dialog. */
  ceilingMessage = $state('');
  /**
   * What a lazily loaded page shows in the inspector. The Visualiser puts its mount editor here, so
   * the editor's code stays in the Visualiser's chunk, not the first page's (ADR 0018).
   */
  inspector = $state<Snippet | undefined>(undefined);
  /**
   * What the manual was last asked to show, by `manual <page>` or a link to it. The number makes
   * each ask a new one, so asking for the same page twice goes there twice.
   */
  manualAsk = $state<{ readonly name: string | undefined; readonly n: number }>({
    name: undefined,
    n: 0,
  });
  /** The number of the last ask the manual answered, so reopening it does not answer one twice. */
  manualServed = 0;
  /** The manual page last shown, kept for the session so coming back returns to it. */
  manualPath = $state('');
  /** Stored scripts, by name. The built-in ones are in `src/script/builtin.ts`. */
  scripts = $state<StoredScript[]>([]);
  readonly console: ConsoleState;
  /** The ceiling the worker started with, so it is not saved over a pending restore offer. */
  private readonly startCeiling: number;
  private lastSeq = 0;
  private saveTimer: ReturnType<typeof setTimeout> | undefined;

  /** Go to the manual, at a page if one is named. */
  openManual(name?: string): void {
    this.manualAsk = { name, n: this.manualAsk.n + 1 };
    this.update({ page: 'manual' });
  }

  constructor(client: BusClient, store: Store, stored: Stored, startCeiling: number) {
    const prefs = stored.prefs;
    this.client = client;
    this.store = store;
    this.prefs = prefs;
    this.scripts = [...stored.scripts];
    this.startCeiling = startCeiling;
    this.storeProblem = stored.problem;
    this.console = new ConsoleState(this, stored.history, platform());
    if (prefs.ceilingArc > startCeiling) this.savedCeiling = prefs.ceilingArc;
    client.onSnapshot((s) => {
      this.onSnapshot(s);
    });
    client.onDead((why) => {
      this.dead = why;
    });
  }

  private onSnapshot(s: Snapshot): void {
    this.snap = s;
    this.console.onSnapshot(s);
    if (!this.monitorPaused) {
      const fresh = s.monitor.filter((l) => l.seq > this.lastSeq);
      if (fresh.length > 0) {
        this.lastSeq = fresh.at(-1)?.seq ?? this.lastSeq;
        const next = [...this.monitor, ...fresh];
        this.monitor = next.length > MONITOR_KEEP ? next.slice(-MONITOR_KEEP) : next;
      }
    } else {
      this.lastSeq = s.monitor.at(-1)?.seq ?? this.lastSeq;
    }
    // The ceiling is stored as the engine reports it, unless a higher saved one is still on offer
    // and nothing has changed since the start.
    const pending = this.savedCeiling !== undefined && s.ceilingArc === this.startCeiling;
    if (!pending && s.ceilingArc !== this.prefs.ceilingArc) {
      this.savedCeiling = undefined;
      this.update({ ceilingArc: s.ceilingArc });
    }
  }

  /** Change preferences and save them shortly after. */
  update(change: Partial<Preferences>): void {
    this.prefs = { ...this.prefs, ...change };
    clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(() => {
      this.store.savePreferences($state.snapshot(this.prefs)).catch(() => {
        this.storeProblem = 'Preferences could not be saved.';
      });
    }, 250);
  }

  /**
   * Every call the page makes. Values from the page's state are Svelte proxies, which postMessage
   * cannot clone, so each call is posted as a plain snapshot.
   */
  call(call: Parameters<BusClient['call']>[0]): Promise<CallResult> {
    return this.client.call($state.snapshot(call));
  }

  /** Lower at once (SPEC R6.2), or ask for a typed confirmation to raise (R6.3). */
  async setCeiling(arc: number, confirmed: boolean): Promise<boolean> {
    const current = this.snap?.ceilingArc ?? this.prefs.ceilingArc;
    if (arc > current && !confirmed) {
      this.raiseTo = arc;
      return false;
    }
    const r = await this.call({ op: 'setCeiling', arc, confirmed });
    this.ceilingMessage = r.ok ? '' : 'reason' in r ? r.reason : 'Refused.';
    if (r.ok && arc > current) this.savedCeiling = undefined;
    return r.ok;
  }

  /**
   * Set tape B's light type and output order (ADR 0029), and keep them. Returns a reason when it was
   * refused. A driver in the other light type is no reason: the setting is kept, and Devices says how
   * to change the driver.
   */
  async setTapeB(next: TapeBSetting): Promise<string | undefined> {
    const now = this.prefs.tapeB;
    if (next.lightType === now.lightType && next.order.every((o, i) => o === now.order[i]))
      return undefined;
    const r = await this.call({ op: 'tapeB', setting: next });
    if (!r.ok) return 'reason' in r ? r.reason : 'Refused.';
    this.update({ tapeB: next });
    return undefined;
  }

  /** Save the stored scripts. Returns a reason when they could not be saved. */
  async saveScripts(next: StoredScript[]): Promise<string | undefined> {
    try {
      await this.store.saveScripts(next);
    } catch (e) {
      return e instanceof Error ? e.message : 'The scripts could not be saved.';
    }
    this.scripts = next;
    return undefined;
  }

  clearMonitor(): void {
    this.monitor = [];
  }

  /** The device's name: its alias, or its address. */
  name(address: number): string {
    const a = this.prefs.aliases.find((x) => x.address === address)?.alias;
    return a === undefined || a === '' ? `A${String(address)}` : `A${String(address)} ${a}`;
  }
}

/** The ceiling a session starts at: the stored one, unless it is above the default (ADR 0013). */
export function startCeiling(stored: number): number {
  return Math.min(stored, DEFAULT_CEILING_ARC);
}
