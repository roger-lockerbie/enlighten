/**
 * The governor (ADR 0004, ADR 0011, ADR 0028). Every transaction from every source is judged here just
 * before it is sent. `judge` changes nothing. `observe` is the only way the governor's view advances.
 */
import type { Address } from '../dali/address.ts';
import { decode, frameText, type Command, type Frame } from '../dali/codec.ts';
import { spec, type CommandSpec } from '../dali/commands.ts';
import { arcToFraction, fractionToArcFloor, STEP_RATIO } from '../dali/curve.ts';
import { normaliseExtendedFade } from '../dali/fade.ts';
import type { TxFrame } from '../dali/sequences.ts';
import type { BusReply } from '../dali/reply.ts';
import {
  DEFAULT_TIMING,
  FORWARD_FRAME_MS,
  settleMs,
  wireMs,
  type BusTiming,
} from '../bus/timing.ts';
import { driverOf, type Simulator, type SimUnit } from '../sim/simulator.ts';
import { Da5l, RESET_DEAF_MS } from '../sim/gear.ts';
import { da5l, OUTPUT_INDEXES, type Da5lProfile, type OutputOrder } from '../sim/profile.ts';
import { maxArcForMix, measure, mixSum, WORST_FACTS, type ColourFacts, type Side } from './mix.ts';
import {
  breach,
  FlashCount,
  ROOM,
  ROOM_AS_MODELLED,
  type Reached,
  type Unsure,
} from './rate/flash.ts';
import {
  LIGHT_CHANGING,
  LOADS_TEMPORARY,
  PROFILE_WRITES,
  ruleFor,
  STALES_INVENTORY,
  UNVERIFIED_OK,
  type Rule,
} from './rules.ts';
import {
  isPerson,
  type Approved,
  type SendResult,
  type SentFrame,
  type Source,
  type Target,
  type Transaction,
  type Unlock,
  type Verdict,
} from './types.ts';

/** Level commands after which the gear's last active level is what the shadow says. */
const SETS_LAST_ACTIVE: ReadonlySet<string> = new Set([
  'DAPC',
  'RECALL_MAX_LEVEL',
  'RECALL_MIN_LEVEL',
]);
/** The same, from a level that is known. All but ON AND STEP UP do nothing to a light that is off. */
const MOVES_LAST_ACTIVE: ReadonlySet<string> = new Set([
  'UP',
  'DOWN',
  'STEP_UP',
  'STEP_DOWN',
  'ON_AND_STEP_UP',
  'CONTINUOUS_UP',
  'CONTINUOUS_DOWN',
]);

/** The DA5-L light type that matches what gear reported, for a hardware shadow unit. */
function profileFor(
  types: readonly number[],
  colour: ColourFacts | undefined,
  physicalMinimum: number,
): Da5lProfile {
  // The physical minimum the gear reported, so SET MIN LEVEL and RESET clamp as the gear does.
  const s = { physicalMinimum };
  if (!types.includes(8) || colour === undefined) return da5l('C1', 'tc', s);
  if (colour.channels === 0) return da5l('C2', 'tc', s);
  if (colour.channels === 2) return da5l('C2', 'rgbwaf', s);
  if (colour.channels === 3) return colour.tc ? da5l('C5', 'tc', s) : da5l('C3', 'rgbwaf', s);
  if (colour.channels === 4) return da5l('C4', 'rgbwaf', s);
  return da5l('C5', 'rgbwaf', s);
}

/** Unlocked commands that can raise output past the ceiling, which a person confirmed. */
const CONFIRMED_RAISE: ReadonlySet<string> = new Set([
  'RESET',
  'DT6_SELECT_DIMMING_CURVE',
  'DT8_STORE_TC_LIMIT',
  'DT8_STORE_GEAR_FEATURES',
]);

/** The default ceiling: 40%, arc level 220 (SPEC R6.1). */
export const DEFAULT_CEILING_ARC = 220;
/** An unlocked RESET at most once in this time (SPEC S3.10). */
export const RESET_INTERVAL_MS = 10_000;
/** After an unlocked RESET, OFF goes out this long after it: the gear's 300 ms and a margin. */
export const RESET_OFF_AFTER_MS = 350;
/**
 * Forget what a scan reads of an address, but its device types and whether it answered. A value not
 * read counts as the worst case where the ceiling uses it: every group, every channel.
 */
function forgetReadBacks(i: AddressInfo): void {
  i.fadeTime = undefined;
  i.fadeRate = undefined;
  i.extendedFade = undefined;
  i.fastFade = undefined;
  i.groups = undefined;
  i.groupsLow = undefined;
  i.groupsHigh = undefined;
  i.colour = undefined;
  i.sideRead = undefined;
  i.physicalMinimum = undefined;
  i.minLevel = undefined;
  i.maxLevel = undefined;
  i.linearCurve = undefined;
  i.level = undefined;
  i.scenes = undefined;
}

export interface AddressInfo {
  present?: boolean | undefined;
  /**
   * The colour facts from before the scan under way. The ceiling and the rules for colours go by them
   * until the scan has asked again: with none, a level sent during a scan would be cut to what the
   * brightest colour allows, and a colour would be refused.
   */
  colourBefore?: ColourFacts | undefined;
  verified: boolean;
  physicalMinimum?: number | undefined;
  /** The highest physical minimum read at this address this session. A scan does not forget it. */
  floorSeen?: number | undefined;
  minLevel?: number | undefined;
  maxLevel?: number | undefined;
  linearCurve?: boolean | undefined;
  deviceTypes?: number[] | undefined;
  /** Every device type was read: one answer, or a list that ran to its end with no reply lost. */
  typesRead?: boolean | undefined;
  /** A list of device types is being read, and no reply in it has been lost. */
  typesOpen?: boolean | undefined;
  colour?: ColourFacts | undefined;
  groups?: number | undefined;
  /** The two halves of the group membership as last asked. `groups` is set only when both were heard. */
  groupsLow?: number | undefined;
  groupsHigh?: number | undefined;
  /** A scan asked as often as it asks and heard nothing. One lost reply does not set it. */
  empty?: boolean | undefined;
  /** On hardware: whether the level is known, and whether the colour is one this session set. */
  levelKnown: boolean;
  colourKnown: boolean;
  /**
   * On hardware: a colour may be waiting to be activated. True when it is a whole colour this
   * session loaded, false when it is a part of one or what is waiting is not known.
   */
  colourLoaded?: boolean | undefined;
  /** On hardware: the scenes stored this session with a whole colour, one bit each. */
  coloursStored?: number | undefined;
  /** On hardware: which side the gear said it lights by, for gear with whites and colours. */
  sideRead?: Side | undefined;
  /**
   * On hardware: whether the shadow has a unit at this address built from read-backs, so its
   * predictions can be trusted (ADR 0011). Always true in the Simulator target.
   */
  modelled: boolean;
  fadeTime?: number | undefined;
  fadeRate?: number | undefined;
  extendedFade?: number | undefined;
  /** The last level read back. */
  level?: number | undefined;
  /** DT6 fast fade time, as read back. */
  fastFade?: number | undefined;
  /** The 16 scene levels read back. */
  scenes?: (number | undefined)[] | undefined;
  /** A command other than a query reached the gear since its scan began, so read-backs may be stale. */
  dirty?: boolean | undefined;
  /** QUERY STATUS said a fade was running when last read. */
  fading?: boolean | undefined;
  /** On hardware: whether the shadow's last active level matches the gear's (a level command this session set it). */
  lastActiveKnown?: boolean | undefined;
}

export interface GovernorOptions {
  readonly target: Target;
  /** The shadow simulator. In the Simulator target it is the simulated bench itself. */
  readonly shadow: Simulator;
  readonly ceilingArc?: number;
  readonly timing?: BusTiming;
  /**
   * True when the transport feeds frames into the shadow itself (the Simulator target, where the
   * shadow is the bench). `observe` then does not feed it again.
   */
  readonly shadowFedByTransport?: boolean;
}

export type Outcome = { readonly ok: true } | { readonly ok: false; readonly reason: string };

const OK: Outcome = { ok: true };
const no = (reason: string): Outcome => ({ ok: false, reason });

/** Decode every frame of a transaction, each with the frame before it as context. */
function decodeFrames(frames: readonly TxFrame[]): Command[] {
  const out: Command[] = [];
  let prev: Frame | undefined;
  for (const f of frames) {
    const c = decode(f.frame, prev);
    if (c !== undefined) out.push(c);
    prev = f.frame;
  }
  return out;
}

/** A level of 0, which fades a light to off where a fade is set. */
const isZero = (c: Command | undefined): c is Command & { address: Address } =>
  c?.id === 'DAPC' && c.value === 0 && c.address !== undefined;
const isOff = (c: Command): boolean => c.id === 'OFF' || isZero(c);

/** The same frame as OFF, to the same address: a level sent as a command, with the value of OFF. */
const offFrame = (f: TxFrame): TxFrame => ({ ...f, frame: { a: f.frame.a | 1, b: 0 } });

/**
 * A transaction that only switches off, with OFF in place of each level 0, or undefined for any other.
 * Switching off is never refused, so what a level 0 would do on its way must not hold it.
 */
function asOff(tx: Transaction): Transaction | undefined {
  const cmds = decodeFrames(tx.frames);
  if (!cmds.some(isZero) || !cmds.every((c) => !LIGHT_CHANGING.has(c.id) || isOff(c)))
    return undefined;
  return { ...tx, frames: tx.frames.map((f, i) => (isZero(cmds[i]) ? offFrame(f) : f)) };
}

/** Approvals the governor has issued. Only `judge` adds to it. */
const issued = new WeakSet<object>();

/** True when `a` is an approval `judge` made for exactly this transaction. The router checks this. */
export function isApproved(a: unknown, tx: Transaction): boolean {
  return typeof a === 'object' && a !== null && issued.has(a) && (a as Approved).tx === tx;
}

/** Commands that change which groups gear is in. */
const CHANGES_GROUPS: ReadonlySet<string> = new Set(['ADD_TO_GROUP', 'REMOVE_FROM_GROUP', 'RESET']);

/** How often a time to try again is itself tried, and moved on, before it is given. */
const RETRY_TRIES = 4;
/** Then these waits are tried, in ms. By the last, a fade a person would wait for is over. */
const RETRY_WAITS_MS: readonly number[] = [100, 200, 300, 400, 500, 750, 1000, 1500, 2000, 3000];
/** Marks the transaction being judged, which no transaction sent has as its number. */
const JUDGED = -1;

/** True when a loaded colour says what every channel the gear has will show. */
function wholeColour(
  t: { readonly type: string; readonly tc: number; readonly ch: readonly number[] },
  facts: ColourFacts | undefined,
): boolean {
  if (t.type === 'tc') return t.tc !== 0xffff;
  if (t.type !== 'rgbwaf' || facts === undefined) return false;
  return t.ch.slice(0, facts.channels).every((v) => v !== 255);
}

/** On hardware: nothing is known of the gear's colour, what waits in it, or its scenes' colours. */
function forgetColour(i: AddressInfo): void {
  i.colourKnown = false;
  i.colourLoaded = false;
  i.coloursStored = 0;
  i.sideRead = undefined;
}

/**
 * On hardware, whether the gear shows a colour this session set. A whole colour that was loaded and
 * then activated is known, and so is one that came back from a scene stored with it. Otherwise the
 * ceiling counts the gear as its brightest mix. The gear given has had the command already.
 */
function followColour(gear: Da5l | undefined, i: AddressInfo, cmd: Command): void {
  if (gear === undefined || !(i.deviceTypes ?? []).includes(8)) return;
  const waiting = gear.snapshot().temp;
  if (LOADS_TEMPORARY.has(cmd.id)) {
    // A copy of the gear's own colour says no more than was known of it.
    i.colourLoaded =
      wholeColour(waiting, i.colour) &&
      (cmd.id !== 'DT8_COPY_REPORT_TO_TEMPORARY' || i.colourKnown);
    // It may bring in the other side, and what that side shows is not known.
    if (!i.colourLoaded && waiting.type !== i.sideRead) i.sideRead = undefined;
    return;
  }
  if (cmd.id === 'RESET') {
    forgetColour(i);
    return;
  }
  const bit = 1 << (cmd.value ?? 0);
  if (cmd.id === 'REMOVE_FROM_SCENE') i.coloursStored = (i.coloursStored ?? 0) & ~bit;
  if (cmd.id === 'SET_SCENE')
    i.coloursStored =
      i.colourLoaded === true ? (i.coloursStored ?? 0) | bit : (i.coloursStored ?? 0) & ~bit;
  if (cmd.id === 'GO_TO_SCENE') {
    // A slot read back as empty, with no colour stored in it since, changes nothing.
    if (i.scenes?.[cmd.value ?? 0] === 255 && ((i.coloursStored ?? 0) & bit) === 0) return;
    i.colourKnown = ((i.coloursStored ?? 0) & bit) !== 0;
    i.colourLoaded = undefined;
    i.sideRead = undefined;
    return;
  }
  // An ACTIVATE takes the colour in, and so does a level on gear that brings it in by itself.
  if (cmd.id !== 'DT8_ACTIVATE' && (waiting.type !== 'none' || i.colourLoaded !== true)) return;
  if (i.colourLoaded === true && LIGHT_CHANGING.has(cmd.id)) {
    i.colourKnown = true;
    i.sideRead = undefined;
  }
  i.colourLoaded = undefined;
}

/** What the mix rule did to a transaction's levels, with the level that goes out when there is one. */
function loweredNote(asked: Transaction, sent: Transaction): string {
  const levels = new Set<number>();
  sent.frames.forEach((f, k) => {
    if (f !== asked.frames[k]) levels.add(f.frame.b);
  });
  const [only] = levels;
  return levels.size === 1 && only !== undefined
    ? `Level lowered to ${String(only)} so the colour mix stays under the ceiling.`
    : 'Level lowered so the colour mix stays under the ceiling.';
}

/** A frozen deep copy, so what was approved is what is sent. */
function freeze(tx: Transaction): Transaction {
  const frames = tx.frames.map((f) =>
    Object.freeze({ ...f, frame: Object.freeze({ ...f.frame }) }),
  );
  return Object.freeze({ ...tx, frames: Object.freeze(frames) });
}

function approve(tx: Transaction, issuedAt: number): Approved {
  const a = Object.freeze({ tx, issuedAt }) as unknown as Approved;
  issued.add(a);
  return a;
}

type Facts = ReadonlyMap<number, AddressInfo>;

/** What can be held: a short address, or gear that has none. */
export type HeldAt = number | 'unaddressed';

interface Planned {
  readonly frame: TxFrame;
  readonly cmd: Command;
  readonly spec: CommandSpec;
  readonly deliverAt: number;
}

export class Governor {
  readonly target: Target;
  readonly shadow: Simulator;
  readonly timing: BusTiming;
  private readonly shadowFedByTransport: boolean;

  private ceiling: number;
  private readonly unlocked = new Set<Unlock>();
  private latched = false;
  private dtr: [number | undefined, number | undefined, number | undefined] = [
    undefined,
    undefined,
    undefined,
  ];
  private deafUntil = -Infinity;
  private stale = true;
  private unaddressedPresent = false;
  private lastResetAt = -Infinity;
  private lastSent: Frame | undefined;
  /** When the last frame was delivered: the time the shadow is at. */
  private lastAt = 0;
  private readonly info = new Map<number, AddressInfo>();
  /** Counts the flashes each light and the room have made (ADR 0028). */
  private readonly flashes = new FlashCount((u) => this.lightOf(u));
  /** Addresses that take no light change but OFF for now, with the reason. */
  private readonly held = new Map<HeldAt, { reason: string; retryMs?: number }>();
  /** Tape B's five addresses in 5C and what each lights, when the app is set to it (ADR 0029). */
  private five: { addresses: readonly number[]; order: OutputOrder } | undefined;
  /** Approvals this governor issued, so a router can refuse another connection's (ADR 0012). */
  private readonly approvals = new WeakSet<object>();

  constructor(opts: GovernorOptions) {
    this.target = opts.target;
    this.shadow = opts.shadow;
    this.timing = opts.timing ?? DEFAULT_TIMING;
    const ceiling = opts.ceilingArc ?? DEFAULT_CEILING_ARC;
    if (!Number.isInteger(ceiling) || ceiling < 1 || ceiling > 254) {
      throw new RangeError('The ceiling must be an arc level from 1 to 254.');
    }
    this.ceiling = ceiling;
    this.shadowFedByTransport = opts.shadowFedByTransport ?? opts.target === 'simulator';
  }

  /**
   * Hold addresses: until they are released, no light change but OFF reaches them. The engine uses it
   * while the simulated bench is rebuilt, and while tape B's driver is not in the light type the app
   * is set to (ADR 0029). With `retryMs`, a refused change is asked to try again that soon.
   */
  holdAddresses(addresses: Iterable<HeldAt>, reason: string, retryMs?: number): void {
    for (const n of addresses)
      this.held.set(n, { reason, ...(retryMs === undefined ? {} : { retryMs }) });
  }

  isHeld(at: HeldAt): boolean {
    return this.held.has(at);
  }

  /** Let the addresses change again. Without a list, all of them. */
  releaseAddresses(addresses?: Iterable<HeldAt>): void {
    if (addresses === undefined) this.held.clear();
    else for (const n of addresses) this.held.delete(n);
  }

  /**
   * Say that five addresses in a row are the outputs of one driver, as tape B is in 5C, or that none
   * are. They light one tape, so the flash limit and the ceiling take them as one light. On hardware
   * the next scan of an address builds its model with the output it lights.
   */
  setFive(addresses: readonly number[] | undefined, order: OutputOrder): void {
    this.five = addresses === undefined ? undefined : { addresses: [...addresses], order };
    if (this.target !== 'hardware' || this.five === undefined) return;
    // Outputs modelled already take the new order. Nothing else about them changes.
    for (const u of [...this.shadow.all]) {
      if (u.output === undefined) continue;
      const set = { ...u.gear.profile.settings, outputs5C: order };
      const gear = new Da5l(
        da5l('5C', 'tc', set, u.output),
        { deviceTypesOverride: u.gear.deviceTypes },
        u.gear.snapshot(),
      );
      this.shadow.replace({ ...u, gear }, (x) => x.id === u.id);
    }
  }

  /** True when all five addresses have answered as plain dimmers. */
  get fiveFound(): boolean {
    return (
      this.five?.addresses.every((n) => {
        const i = this.info.get(n);
        return i?.present === true && i.deviceTypes?.length === 1 && i.deviceTypes[0] === 6;
      }) === true
    );
  }

  /** True when a group holds the five outputs and, as far as can be known, nothing else. */
  fiveAlone(group: number): boolean {
    const five = this.five?.addresses;
    if (five === undefined || this.stale || this.unaddressedPresent) return false;
    const inIt = this.members({ kind: 'group', n: group });
    return (
      inIt.length === five.length &&
      five.every((n) => {
        const g = this.info.get(n)?.groups;
        return inIt.includes(n) && g !== undefined && (g & (1 << group)) !== 0;
      })
    );
  }

  /** The level an address is at or fading to, or undefined when it is not known. */
  heading(n: number): number | undefined {
    const u = this.shadow.byShortAddress(n);
    return u === undefined || this.info.get(n)?.levelKnown !== true
      ? undefined
      : Math.round(u.gear.finalLevel());
  }

  /** Whether gear without a short address answered, as asked outside a scan. */
  noteUnaddressed(present: boolean): void {
    this.unaddressedPresent = present;
  }

  /** The name the flash limit counts a unit's light under: five outputs of one driver are one light. */
  private lightOf(u: SimUnit): string {
    const n = u.gear.shortAddress;
    return n === null ? `unit ${driverOf(u)}` : `A${String(n - (u.output ?? 0))}`;
  }

  /** The units that light one tape with this one: the five outputs of a driver in 5C, or the unit alone. */
  private together(sim: Simulator, u: SimUnit): SimUnit[] {
    return u.output === undefined ? [u] : sim.unitsOf(driverOf(u));
  }

  /** What five outputs add up to where they are heading, as a share of one output at full. */
  private sumOf(units: readonly SimUnit[]): number {
    return units.reduce((s, u) => s + arcToFraction(u.gear.finalLevel()), 0);
  }

  /**
   * The most that five outputs may add up to. Each level is a whole number, so a mix worked out to be
   * at the ceiling can be up to half a level over.
   */
  private get sumLimit(): number {
    return arcToFraction(this.ceiling) * Math.sqrt(STEP_RATIO) * (1 + 1e-9);
  }

  // -----------------------------------------------------------------------------------------------
  // Settings that only a person can raise or unlock

  get ceilingArc(): number {
    return this.ceiling;
  }

  get isLatched(): boolean {
    return this.latched;
  }

  isUnlocked(u: Unlock): boolean {
    return this.unlocked.has(u);
  }

  get inventoryStale(): boolean {
    return this.stale;
  }

  addressInfo(n: number): Readonly<AddressInfo> | undefined {
    const i = this.info.get(n);
    return i === undefined ? undefined : structuredClone(i);
  }

  knownAddresses(): number[] {
    return [...this.info.entries()].filter(([, i]) => i.present === true).map(([n]) => n);
  }

  dtrView(): readonly (number | undefined)[] {
    return [...this.dtr];
  }

  /**
   * Change the ceiling. Lowering is open to every source and takes effect for the next transaction.
   * Raising needs a person and a confirmation. A ceiling below a driver's physical minimum is refused.
   * Addresses whose MAX LEVEL is above the new ceiling are no longer verified until it is rewritten.
   */
  setCeiling(arc: number, source: Source, confirmed = false): Outcome {
    if (!Number.isInteger(arc) || arc < 1 || arc > 254)
      return no('The ceiling must be an arc level from 1 to 254.');
    if (arc > this.ceiling && !(isPerson(source) && confirmed)) {
      return no('Raising the ceiling needs a confirmation from a person.');
    }
    const floor = Math.max(
      0,
      // While a rescan has the physical minimum forgotten, the last one read still sets the floor
      // (Stage 11 close review L4).
      ...[...this.info.values()].map((i) =>
        i.present === true ? (i.physicalMinimum ?? i.floorSeen ?? 0) : 0,
      ),
    );
    if (arc < floor) {
      const pct = (arcToFraction(floor) * 100).toFixed(2);
      return no(
        `A driver cannot go below arc level ${String(floor)} (${pct}%). That is the lowest ceiling it can hold.`,
      );
    }
    this.ceiling = arc;
    for (const i of this.info.values()) {
      if (i.maxLevel === undefined || i.maxLevel > arc) i.verified = false;
    }
    return OK;
  }

  unlock(u: Unlock, source: Source, confirmed: boolean): Outcome {
    if (!isPerson(source) || !confirmed)
      return no('An unlock needs a typed confirmation from a person.');
    this.unlocked.add(u);
    return OK;
  }

  lock(u?: Unlock): void {
    if (u === undefined) this.unlocked.clear();
    else this.unlocked.delete(u);
  }

  /** True when this governor issued the approval: a router accepts only its own governor's. */
  issued(a: unknown): boolean {
    return typeof a === 'object' && a !== null && this.approvals.has(a);
  }

  /** Panic latches the governor. Nothing is allowed until a person resumes (SPEC S4.4). */
  latch(): void {
    this.latched = true;
  }

  resume(source: Source): Outcome {
    if (!isPerson(source)) return no('Only a person can resume after panic.');
    this.latched = false;
    return OK;
  }

  /** After a scan has read every address and its groups. */
  markInventoryFresh(unaddressedPresent: boolean): void {
    this.stale = false;
    this.unaddressedPresent = unaddressedPresent;
  }

  /**
   * Mark an address verified, from the safety profile's read-backs (SPEC S1.2). It holds only if the
   * read-backs show the profile in place and the facts the governor has agree.
   */
  markVerified(
    n: number,
    readBack: { max: number; min: number; powerOn: number; systemFailure: number; linear: boolean },
  ): Outcome {
    const i = this.addr(n);
    if (readBack.linear) return no('The dimming curve is not standard.');
    if (readBack.max > this.ceiling)
      return no(`MAX LEVEL reads ${String(readBack.max)}, above the ceiling.`);
    if (readBack.min > readBack.max) return no('MIN LEVEL reads above MAX LEVEL.');
    if (readBack.powerOn !== 0)
      return no(`POWER ON LEVEL reads ${String(readBack.powerOn)}, not 0.`);
    if (readBack.systemFailure !== 255)
      return no(`SYSTEM FAILURE LEVEL reads ${String(readBack.systemFailure)}, not 255.`);
    if (i.maxLevel !== readBack.max || i.minLevel !== readBack.min || i.linearCurve === true) {
      return no('The read-back does not match what the governor saw on the bus.');
    }
    // On hardware the profile asks the curve only of gear whose types hold 6. With the types not
    // read, or the curve of such gear not read, a linear curve could pass unseen (Stage 11 DALI
    // review).
    if (this.target === 'hardware') {
      if (i.typesRead !== true) return no('The device types were not all read back.');
      if ((i.deviceTypes ?? []).includes(6) && i.linearCurve !== false)
        return no('The dimming curve was not read back.');
    }
    i.verified = true;
    return OK;
  }

  // -----------------------------------------------------------------------------------------------
  // judge

  /**
   * Judge a transaction that would start once the bus is free at `now`. Returns allow, clamp (the same
   * transaction with lower levels) or refuse with a reason and, where waiting helps, a time to retry.
   */
  judge(input: Transaction, now: number): Verdict {
    // Judge a frozen copy, so what is judged is exactly what is approved and sent (review L2).
    const tx = freeze(input);
    if (this.latched) return { kind: 'refuse', reason: 'Panic is latched. Choose Resume first.' };
    if (tx.frames.length === 0) return { kind: 'refuse', reason: 'The transaction is empty.' };
    if (tx.source === 'panic')
      return { kind: 'refuse', reason: 'Panic does not go through judge.' };

    const checked = this.checkRules(tx, now);
    if (!checked.ok) return { kind: 'refuse', reason: checked.reason };
    let candidate: Transaction = checked.tx;
    const notes: string[] = [...checked.notes];

    // A command behind an unlock was confirmed by a person, who was told what it does (P-ceiling).
    const confirmed = decodeFrames(candidate.frames).some((c) => CONFIRMED_RAISE.has(c.id));
    // That exemption covers only the confirmed command, so it travels on its own (review L2).
    if (
      confirmed &&
      decodeFrames(candidate.frames).some(
        (c) => LIGHT_CHANGING.has(c.id) && !CONFIRMED_RAISE.has(c.id),
      )
    ) {
      return { kind: 'refuse', reason: 'Send RESET and the other unlocked commands on their own.' };
    }
    const fitted = confirmed
      ? { ok: true as const, tx: candidate, note: '' }
      : this.fitCeiling(candidate, now);
    if (!fitted.ok) {
      const dark = asOff(candidate);
      if (dark === undefined) return { kind: 'refuse', reason: fitted.reason };
      candidate = dark;
      notes.push('Its new colour would be above the ceiling on the way, so it goes off at once.');
    } else if (fitted.tx !== candidate) {
      candidate = fitted.tx;
      notes.push(fitted.note);
    }

    const off = this.offAtOnce(candidate, now);
    if (off !== undefined) {
      candidate = off;
      notes.push('It is below its lowest level, so it goes off at once.');
    }

    const late = this.limits(candidate, now);
    if (late !== undefined) {
      const dark = asOff(candidate);
      if (dark === undefined) return { kind: 'refuse', ...late };
      candidate = dark;
      notes.push('Its new colour would flash on the way, so it goes off at once.');
    }
    // The approval holds a frozen copy, and the scheduler sends from it (security review M1).
    const sealed = freeze(candidate);
    const approval = approve(sealed, now);
    this.approvals.add(approval);
    if (candidate === tx) return { kind: 'allow', approval };
    return { kind: 'clamp', tx: sealed, note: notes.join(' '), approval };
  }

  private addr(n: number): AddressInfo {
    let i = this.info.get(n);
    if (i === undefined) {
      i = {
        verified: false,
        levelKnown: this.target === 'simulator',
        colourKnown: this.target === 'simulator',
        modelled: this.target === 'simulator',
      };
      this.info.set(n, i);
    }
    return i;
  }

  /** Short addresses a frame to `a` reaches, as far as the governor knows. */
  private members(a: Address): number[] {
    // On hardware, gear that missed one reply may still be there: only a scan's verdict takes it
    // out (S8b-R4-2). In the simulator target the answer is the gear's.
    const present = [...this.info.entries()].filter(
      ([, i]) =>
        i.present === true ||
        (this.target === 'hardware' && i.present === false && i.empty !== true),
    );
    switch (a.kind) {
      case 'short':
        return [a.n];
      case 'group':
        return present
          .filter(([, i]) => i.groups === undefined || (i.groups & (1 << a.n)) !== 0)
          .map(([n]) => n);
      case 'broadcast':
        return present.map(([n]) => n);
      case 'unaddressed':
        return [];
    }
  }

  /** True when every gear the address reaches is verified, and for a group or broadcast the inventory is fresh. */
  private allVerified(a: Address): Outcome {
    if (a.kind === 'unaddressed') return no('Gear without a short address cannot be verified.');
    if (a.kind !== 'short') {
      if (this.stale) return no('The inventory is stale. Scan before using a group or broadcast.');
      if (this.unaddressedPresent) return no('Gear without a short address is on the bus.');
    }
    for (const n of this.members(a)) {
      if (this.info.get(n)?.verified !== true) return no(`Address ${String(n)} is not verified.`);
    }
    return OK;
  }

  /** The rule table, frame by frame, with DAPCs clamped to the ceiling. */
  private checkRules(
    tx: Transaction,
    now: number,
  ): { ok: true; tx: Transaction; notes: string[] } | { ok: false; reason: string } {
    const dtr = [...this.dtr];
    const frames: TxFrame[] = [];
    const notes: string[] = [];
    let changed = false;
    // `deliverAt` is when the frame reaches the gear, for the RESET deafness check below.
    for (const { frame: f, cmd, deliverAt } of this.schedule(tx, now)) {
      if (cmd === undefined)
        return { ok: false, reason: `Frame ${frameText(f.frame)} is not a supported command.` };
      const sp = spec(cmd.id);
      if (f.sendTwice !== sp.sendTwice || f.expectReply !== (sp.reply !== 'none')) {
        return {
          ok: false,
          reason: `${sp.label}: the send-twice or reply flag does not match the command.`,
        };
      }
      // A device type command decodes only right after its ENABLE DEVICE TYPE, so a raw frame without
      // one is refused above as not a supported command (SPEC section 5).
      for (const r of sp.reads) {
        if (dtr[r] === undefined)
          return {
            ok: false,
            reason: `${sp.label} reads DTR${String(r)}, which is unknown. Set it first.`,
          };
      }
      const rule = ruleFor(cmd.id, sp.reply !== 'none');
      const res = this.applyRule(rule, cmd, dtr, tx.source);
      if (!res.ok) return { ok: false, reason: `${sp.label}: ${res.reason}` };
      let out = f;
      if (
        rule === 'dapc' &&
        cmd.value !== undefined &&
        cmd.value !== 0 &&
        cmd.value !== 255 &&
        cmd.value > this.ceiling
      ) {
        out = { ...f, frame: { a: f.frame.a, b: this.ceiling } };
        notes.push(`DAPC ${String(cmd.value)} clamped to the ceiling, ${String(this.ceiling)}.`);
        changed = true;
      }
      frames.push(out);
      if (sp.sets !== undefined) {
        dtr[sp.sets] = deliverAt < this.deafUntil ? undefined : cmd.value;
      }
      for (const r of sp.gearWrites) dtr[r] = undefined;
    }
    return { ok: true, tx: changed ? { ...tx, frames } : tx, notes };
  }

  private applyRule(
    rule: Rule,
    cmd: Command,
    dtr: (number | undefined)[],
    source: Source,
  ): Outcome {
    const a = cmd.address;
    // An unverified address accepts DAPC, OFF, queries, DTR writes and the profile's own writes only.
    // Commands behind an unlock are judged by their own rule: they are how unverified gear is recovered.
    const unlocked =
      rule === 'reset' || rule === 'commissioning' || rule === 'expert' || rule === 'expert-curve';
    if (
      a !== undefined &&
      !unlocked &&
      !UNVERIFIED_OK.has(rule) &&
      !(source === 'profile' && PROFILE_WRITES.has(cmd.id))
    ) {
      const v = this.allVerified(a);
      if (!v.ok) return v;
    }
    // Every rule below that uses DTR0 reads it, and the check above has made sure it is known.
    const d0 = dtr[0] ?? 255;
    const personOnly = (u: Unlock): Outcome => {
      if (!this.unlocked.has(u)) return no(`needs the ${u} unlock.`);
      if (!isPerson(source)) return no(`accepted only from a person at the console or the UI.`);
      return OK;
    };
    // While a scan has not asked yet, what the driver said before.
    const facts = (n: number): ColourFacts | undefined => {
      const i = this.info.get(n);
      return i?.colour ?? i?.colourBefore;
    };
    switch (rule) {
      case 'allow':
      case 'dapc':
      case 'off':
      case 'verified-down':
      case 'verified-up':
      case 'enable-dapc-sequence':
      case 'set-fade':
      case 'membership':
      case 'gear-writes':
      case 'activate':
        return OK;
      case 'set-max': {
        const v = d0 === 255 ? 254 : d0;
        return v > this.ceiling ? no('the value is above the ceiling.') : OK;
      }
      case 'set-min':
        return d0 > this.ceiling ? no('the value is above the ceiling.') : OK;
      case 'set-scene':
        return d0 !== 255 && d0 > this.ceiling
          ? no('the value is above the ceiling.')
          : this.storedColourOk(a, d0);
      case 'set-power-on':
        if (d0 === 255) return no('255 would undo the power-on setting.');
        return d0 > this.ceiling
          ? no('the value is above the ceiling.')
          : this.storedColourOk(a, d0);
      case 'temp-tc':
        if (a?.kind === 'short' && facts(a.n)?.tc !== true)
          return no('the gear does not report Tc.');
        if (
          a !== undefined &&
          a.kind !== 'short' &&
          this.members(a).some((n) => facts(n)?.tc !== true)
        ) {
          return no('not every addressed gear reports Tc.');
        }
        return OK;
      case 'temp-rgbwaf':
        if (a?.kind === 'short' && (facts(a.n)?.channels ?? 0) === 0)
          return no('the gear does not report RGBWAF.');
        if (
          a !== undefined &&
          a.kind !== 'short' &&
          this.members(a).some((n) => (facts(n)?.channels ?? 0) === 0)
        ) {
          return no('not every addressed gear reports RGBWAF.');
        }
        return OK;
      case 'rgbwaf-control':
        return (d0 & 0xc0) === 0 ? OK : no('only channel control is allowed.');
      case 'refuse-colour-type':
        return no('the DA5-L is not known to report that colour type.');
      case 'expert':
      case 'expert-curve':
        return personOnly('expert');
      case 'reset':
      case 'commissioning':
        return personOnly('reset');
      case 'refuse':
        return no('refused always.');
    }
  }

  /** A pending temporary colour stored with a level is judged by the mix rule (SPEC section 5). */
  private storedColourOk(a: Address | undefined, level: number): Outcome {
    if (a === undefined) return OK;
    for (const u of this.reachedUnits(a)) {
      const t = u.gear.snapshot().temp;
      if (t.type !== 'rgbwaf') continue;
      const f = this.factsFor(u);
      // 255 keeps the level, and the measure counts a masked channel (255) as full.
      const lvl = Math.min(level, this.ceiling);
      // A stored channel colour lights the channels when it is recalled.
      if (measure(arcToFraction(lvl), f, t.ch, 'rgbwaf') > arcToFraction(this.ceiling) + 1e-9) {
        return no('the pending colour at that level would pass the ceiling.');
      }
    }
    return OK;
  }

  private reachedUnits(a: Address): SimUnit[] {
    return this.shadow.reached(a);
  }

  private factsFor(u: SimUnit): ColourFacts {
    // One output of tape B in 5C is a plain dimmer, read yet or not. The five are added up elsewhere.
    if (u.output !== undefined) return { tc: false, channels: 0 };
    const n = u.gear.shortAddress;
    const i = n === null ? undefined : this.info.get(n);
    if (i?.colour !== undefined) return i.colour;
    // Gear that reported its device types without 8 has no colour: one channel (SPEC R6.6).
    if (i?.deviceTypes !== undefined && i.deviceTypes.length > 0 && !i.deviceTypes.includes(8)) {
      return { tc: false, channels: 0 };
    }
    return i?.colourBefore ?? WORST_FACTS;
  }

  private colourOf(u: SimUnit, t: number, info: Facts): readonly number[] {
    const n = u.gear.shortAddress;
    const known = n !== null && info.get(n)?.colourKnown === true;
    // An unknown colour has no channels to read, and the measure counts a missing channel as full.
    return known ? u.gear.colourAt(t).ch : [];
  }

  /**
   * The side gear with whites and colours lights by, when it is known: the shadow follows each change,
   * and a scan asks. Not known, the measure takes the brighter side.
   */
  private sideOf(u: SimUnit, t: number, info: Facts): Side | undefined {
    const n = u.gear.shortAddress;
    const i = n === null ? undefined : info.get(n);
    return i?.colourKnown === true ? u.gear.colourAt(t).active : i?.sideRead;
  }

  /**
   * Each frame with its command (decoded with the frame before it) and when the scheduler would
   * deliver it to the gear, for a transaction that starts on a free bus at `now`.
   */
  private schedule(
    tx: Transaction,
    now: number,
  ): { frame: TxFrame; cmd: Command | undefined; deliverAt: number }[] {
    const out: { frame: TxFrame; cmd: Command | undefined; deliverAt: number }[] = [];
    let prev: Frame | undefined;
    let free = now;
    for (const f of tx.frames) {
      const deliverAt = free + settleMs(f, prev === undefined, this.timing) + FORWARD_FRAME_MS;
      free = deliverAt - FORWARD_FRAME_MS + wireMs(f, this.timing);
      out.push({ frame: f, cmd: decode(f.frame, prev), deliverAt });
      prev = f.frame;
    }
    return out;
  }

  /** The schedule of a transaction that passed the rules, so every frame decodes. */
  private plan(tx: Transaction, now: number): Planned[] {
    return this.schedule(tx, now).map(({ frame, cmd, deliverAt }) => {
      if (cmd === undefined) throw new Error('plan() needs a transaction that passed the rules');
      return { frame, cmd, spec: spec(cmd.id), deliverAt };
    });
  }

  /** When the first frame of a transaction starting on a free bus at `now` reaches the gear. */
  private firstDelivery(now: number): number {
    return now + this.timing.settleFirstMs + FORWARD_FRAME_MS;
  }

  /**
   * The bench after a transaction: a copy of the shadow that has had its frames, and what would be
   * known of each address's colour by then.
   */
  private simulate(planned: readonly Planned[]): { fork: Simulator; info: Facts } {
    const fork = this.shadow.fork();
    const gap = this.twiceGap();
    if (this.target !== 'hardware') {
      for (const p of planned) fork.send(p.frame, p.deliverAt, gap);
      return { fork, info: this.info };
    }
    const info = new Map([...this.info].map(([n, i]) => [n, { ...i }] as const));
    for (const p of planned) {
      fork.send(p.frame, p.deliverAt, gap);
      if (p.cmd.address === undefined) continue;
      for (const n of this.members(p.cmd.address)) {
        const i = info.get(n);
        if (i !== undefined) followColour(fork.byShortAddress(n)?.gear, i, p.cmd);
      }
    }
    return { fork, info };
  }

  /** The highest ceiling measure for a unit over a time range. */
  private maxMeasure(
    sim: Simulator,
    id: string,
    from: number,
    to: number,
    info: Facts = this.info,
  ): number {
    const u = sim.unit(id);
    if (u === undefined) return 0;
    const facts = this.factsFor(u);
    const bps = [...new Set([from, to, ...u.gear.breakpoints(from, to)])].sort((a, b) => a - b);
    const times = new Set<number>(bps);
    // Just after each breakpoint as well: a change of colour type takes hold as its fade starts, so
    // the start itself still shows the side that was lit before.
    for (const b of bps) if (b + 0.001 < to) times.add(b + 0.001);
    // A level fading up while the mix fades down can peak between breakpoints, so look inside too.
    let a: number | undefined;
    for (const b of bps) {
      if (a !== undefined) {
        const n = Math.min(100, Math.floor((b - a) / 20));
        for (let k = 1; k < n; k++) times.add(a + ((b - a) * k) / n);
      }
      a = b;
    }
    // Every time is inside the range: breakpoints come from it, and the rest lie between them.
    let max = 0;
    for (const t of times) {
      max = Math.max(
        max,
        measure(u.gear.arcFractionAt(t), facts, this.colourOf(u, t, info), this.sideOf(u, t, info)),
      );
    }
    return max;
  }

  /**
   * Hold the ceiling's measure (arc fraction times the channel sum) at or under the ceiling. A
   * transaction that would raise it past the ceiling has its DAPCs lowered to fit, or is refused.
   */
  private fitCeiling(
    tx: Transaction,
    now: number,
  ): { ok: true; tx: Transaction; note: string } | { ok: false; reason: string } {
    const limit = arcToFraction(this.ceiling) + 1e-9;
    let current = tx;
    for (let attempt = 0; attempt < 3; attempt++) {
      const planned = this.plan(current, now);
      const from = this.firstDelivery(now);
      const { fork, info } = this.simulate(planned);
      // Up to where every fade ends: a fade moves one way, so its end is its highest point.
      const to = Math.max(fork.settlesAt(), this.shadow.settlesAt(), from) + 1;
      const over: SimUnit[] = [];
      let worse = false;
      for (const u of fork.all) {
        const after = this.maxMeasure(fork, u.id, from, to, info);
        if (after <= limit) continue;
        over.push(u);
        if (after > this.maxMeasure(this.shadow, u.id, from, to) + 1e-9) worse = true;
      }
      // Five outputs that light one tape are held together, by where the transaction leaves them.
      const caps = new Map<string, number>();
      for (const u of fork.all) {
        if (u.output !== 0) continue;
        const units = this.together(fork, u);
        const sum = this.sumOf(units);
        if (sum <= this.sumLimit) continue;
        if (sum > this.sumOf(this.shadow.unitsOf(driverOf(u))) + 1e-9) worse = true;
        // The outputs this transaction sets share what the others leave.
        const set = this.sumOf(
          units.filter((x) =>
            planned.some(
              (p) =>
                p.cmd.id === 'DAPC' && p.cmd.address !== undefined && x.gear.hears(p.cmd.address),
            ),
          ),
        );
        caps.set(driverOf(u), Math.max(0, arcToFraction(this.ceiling) - (sum - set)) / (set || 1));
      }
      if (over.length === 0 && caps.size === 0) {
        return { ok: true, tx: current, note: current === tx ? '' : loweredNote(tx, current) };
      }
      // Lower each DAPC that reaches an over-ceiling unit to the level its mix allows.
      const frames = planned.map((p) => {
        const f = p.frame;
        if (p.cmd.id !== 'DAPC' || p.cmd.address === undefined) return f;
        const value = p.cmd.value ?? 0;
        if (value === 0 || value === 255) return f;
        let cap = value;
        for (const u of over) {
          if (!u.gear.hears(p.cmd.address)) continue;
          const sum = mixSum(
            this.factsFor(u),
            this.colourOf(u, to, info),
            this.sideOf(u, to, info),
          );
          cap = Math.min(cap, maxArcForMix(this.ceiling, sum));
        }
        for (const u of fork.all) {
          const share = caps.get(driverOf(u));
          if (share === undefined || !u.gear.hears(p.cmd.address)) continue;
          if (share < 1) cap = Math.min(cap, fractionToArcFloor(arcToFraction(value) * share));
        }
        if (cap >= value || cap < 1) return f;
        return { ...f, frame: { a: f.frame.a, b: cap } };
      });
      if (frames.every((f, k) => f === current.frames[k])) {
        // Nothing left to lower. Refuse only what makes things worse, so lowering commands still go out.
        if (worse) return { ok: false, reason: 'This would take the light above the ceiling.' };
        return {
          ok: true,
          tx: current,
          note: current === tx ? '' : 'Level lowered as far as it goes.',
        };
      }
      current = { ...current, frames };
    }
    return { ok: false, reason: 'This would take the light above the ceiling.' };
  }

  /**
   * A scan asked this address as often as it asks and heard nothing: nothing is there. What was known
   * of the gear that was there is no longer true of the address.
   */
  markEmpty(n: number): void {
    const i = this.info.get(n);
    if (i?.present !== false) return;
    i.empty = true;
    i.verified = false;
    i.colourBefore = undefined;
    if (this.target !== 'hardware') return;
    i.modelled = false;
    this.shadow.remove((u) => u.gear.shortAddress === n);
  }

  /** A scan of this address starts: read-backs from now on describe the gear until something is sent to it. */
  beginScan(n: number): void {
    const i = this.addr(n);
    i.dirty = false;
    i.fading = undefined;
    // What an earlier scan read may be other gear's by now, and a reply lost in this scan must not
    // leave that answer standing (Stage 11 review N1). The device types have their own handling.
    if (this.target !== 'hardware') return;
    i.colourBefore = i.colour ?? i.colourBefore;
    forgetReadBacks(i);
  }

  /**
   * Build or refresh the shadow's unit for an address from what a scan read back (security review
   * C1). On hardware the shadow starts empty. An address is modelled only once every value the
   * prediction depends on has been read.
   */
  modelAddress(n: number): Outcome {
    if (this.target !== 'hardware') return OK;
    const i = this.addr(n);
    i.modelled = false;
    i.colourBefore = undefined;
    // A scan that fails leaves gear the shadow does not model, and its colour is not known either
    // (S8b-R2-D3).
    const side = i.sideRead;
    forgetColour(i);
    // The side was asked in this scan: `beginScan` forgets an older answer.
    i.sideRead = side;
    // Read-backs taken before a later write, or during a fade, would seed a wrong model (review N1).
    if (i.dirty === true)
      return no('Something was sent to the gear during the scan. Scan it again.');
    if (i.fading === undefined) return no('QUERY STATUS was not read back.');
    if (i.fading) return no('The gear was fading during the scan. Scan it again when it settles.');
    const types = i.deviceTypes;
    if (i.present !== true || types === undefined) return no('The gear has not answered a scan.');
    if (i.typesRead !== true) return no('The device types were not all read back.');
    const needs = [
      i.physicalMinimum,
      i.minLevel,
      i.maxLevel,
      i.groups,
      i.fadeTime,
      i.fadeRate,
      i.extendedFade,
      i.level,
    ];
    if (needs.some((x) => x === undefined)) return no('A value the model needs was not read back.');
    if (types.includes(6) && i.linearCurve === undefined)
      return no('The dimming curve was not read back.');
    if (types.includes(8) && i.colour === undefined)
      return no('The colour features were not read back.');
    const scenes = i.scenes ?? [];
    if (scenes.length < 16 || scenes.some((x) => x === undefined))
      return no('The scene levels were not read back.');
    if (types.includes(6) && i.fastFade === undefined)
      return no('The fast fade time was not read back.');
    // A fresh unit each time, so the light type, physical minimum and device types match the read-backs.
    const place = types.length === 1 && types[0] === 6 ? this.five?.addresses.indexOf(n) : -1;
    const output = OUTPUT_INDEXES.find((k) => k === place);
    const profile =
      output === undefined || this.five === undefined
        ? profileFor(types, i.colour, i.physicalMinimum ?? 85)
        : da5l(
            '5C',
            'tc',
            { physicalMinimum: i.physicalMinimum ?? 85, outputs5C: this.five.order },
            output,
          );
    const gear = new Da5l(profile, {
      shortAddress: n,
      at: this.lastAt,
      deviceTypesOverride: types,
    });
    const unit: SimUnit = {
      id: `hw${String(n)}`,
      gear,
      ...(output === undefined ? {} : { driver: 'hw tape B', output }),
    };
    this.shadow.replace(unit, (u) => u.gear.shortAddress === n);
    unit.gear.applyFacts(
      {
        minLevel: i.minLevel,
        maxLevel: i.maxLevel,
        groups: i.groups,
        fastFade: i.fastFade,
        fadeTime: i.fadeTime,
        fadeRate: i.fadeRate,
        extendedFade: i.extendedFade,
        linear: i.linearCurve ?? false,
        level: i.level,
        scenes: scenes.map((x) => x ?? 255),
      },
      this.lastAt,
    );
    i.modelled = true;
    i.levelKnown = true;
    i.lastActiveKnown = false;
    // The fresh unit has the default colour and no temporary colour, and the scan reads neither. A
    // scan of colour gear leaves its colour unknown, whatever this session set before (S5-P1).
    i.colourKnown = !types.includes(8);
    return OK;
  }

  /**
   * What a command reaches: units in the shadow, and gear whose light is not known. A frame that
   * failed may have reached its gear or not, so what that gear does is not known from then on.
   */
  private reach(cmd: Command, sim: Simulator, failed = false): Reached {
    const a = cmd.address;
    if (a === undefined) return { units: [], unsure: [] };
    const units = sim.reached(a);
    if (this.target !== 'hardware') return { units, unsure: [] };
    const members = this.members(a);
    const known = (n: number | null): boolean => {
      const i = n === null ? undefined : this.info.get(n);
      if (n === null || i?.modelled !== true || i.empty === true || !i.levelKnown) return false;
      // No query gives the last active level, so it is not known until this session has set one.
      const guess = cmd.id === 'GO_TO_LAST_ACTIVE_LEVEL' && i.lastActiveKnown !== true;
      return !((failed || guess) && members.includes(n));
    };
    // Five outputs are one light. With one of them not read, what the light shows is not known.
    const five = this.five?.addresses ?? [];
    const doubt = five.some((n) => !known(n));
    const sure = (n: number | null): boolean =>
      known(n) && !(doubt && n !== null && five.includes(n));
    const name = (n: number): string => `A${String(n)}`;
    // Named as its unit in the shadow is, so it is the same gear to the limit when it becomes known.
    const unit = (n: number): string => `hw${String(n)}`;
    const hidden = new Set(
      [...this.info].filter(([n, i]) => i.empty !== true && !sure(n)).map(([n]) => unit(n)),
    );
    const unsure: Unsure[] = members
      // An address a scan heard nothing at may have gear again, once its supply is back. A command that
      // names it counts: nothing else would show that it flashes.
      .filter((n) => !sure(n) && (a.kind === 'short' || this.info.get(n)?.empty !== true))
      .map((n) => ({ id: unit(n), light: name(five.includes(n) ? (five[0] ?? n) : n) }));
    // Gear the scan did not find can hear a group or a broadcast too (SPEC S3.6).
    if (
      a.kind === 'unaddressed' ||
      (a.kind !== 'short' && (this.stale || this.unaddressedPresent))
    ) {
      const id = 'gear without a known address';
      unsure.push({ id, light: id });
    }
    return { units: units.filter((u) => sure(u.gear.shortAddress)), unsure, hidden };
  }

  /**
   * The transaction with OFF for a level 0 that would take a light up first, or undefined when none
   * would. A fade to off ends at the lowest level, and a light that is below it, where that was raised
   * during a fade, goes up to it. Switching off is never held, so it must only ever go down.
   */
  private offAtOnce(tx: Transaction, now: number): Transaction | undefined {
    const planned = this.schedule(tx, now);
    if (!planned.some((p) => isZero(p.cmd))) return undefined;
    const fork = this.shadow.fork();
    const rises = planned.map(({ frame, cmd, deliverAt }) => {
      fork.send(frame, deliverAt, this.twiceGap());
      return (
        isZero(cmd) &&
        fork.reached(cmd.address).some(({ gear }) => {
          const { start, end } = gear.fadesAt(deliverAt).level;
          return end > start && gear.levelAt(end - 0.001) > gear.levelAt(start);
        })
      );
    });
    if (!rises.includes(true)) return undefined;
    return { ...tx, frames: tx.frames.map((f, i) => (rises[i] === true ? offFrame(f) : f)) };
  }

  /** Whether a level 0 brings in a colour that waits: the light can be brighter on its way off. */
  private bringsColour(planned: readonly Planned[]): boolean {
    if (!planned.some((p) => isZero(p.cmd))) return false;
    const fork = this.shadow.fork();
    return planned.some(({ frame, cmd, deliverAt }) => {
      fork.send(frame, deliverAt, this.twiceGap());
      if (!isZero(cmd)) return false;
      return fork.reached(cmd.address).some(({ gear }) => {
        const { level, colour } = gear.fadesAt(deliverAt);
        return colour.start === deliverAt && level.end > deliverAt;
      });
    });
  }

  /**
   * The limits on a transaction that passed the rule table: addresses held for now, one RESET in 10 s,
   * and three flashes a second for each light and the room (ADR 0028). Switching off is never held:
   * it ends a flash and cannot start one. A level of 0 that brings in a colour can, so it is counted,
   * and goes as OFF where it would be held.
   */
  private limits(tx: Transaction, now: number): { reason: string; retryAt?: number } | undefined {
    const planned = this.plan(tx, now);
    const changing = planned.filter((p) => LIGHT_CHANGING.has(p.cmd.id));
    if (changing.length === 0) return undefined;
    if (changing.every((p) => isOff(p.cmd)) && !this.bringsColour(planned)) return undefined;
    if (this.held.size > 0)
      for (const { cmd } of changing) {
        if (isOff(cmd) || cmd.address === undefined) continue;
        const kind = cmd.address.kind;
        const reached: HeldAt[] = this.members(cmd.address);
        // Gear with no address can still be in a group.
        if (kind !== 'short') reached.push('unaddressed');
        const n = reached.find((x) => this.held.has(x));
        const h = n === undefined ? undefined : this.held.get(n);
        if (n !== undefined && h !== undefined)
          return {
            reason: `${n === 'unaddressed' ? 'A driver with no address' : `A${String(n)}`} is held: ${h.reason}.`,
            ...(h.retryMs === undefined ? {} : { retryAt: Math.ceil(now + h.retryMs) }),
          };
      }
    const first = this.firstDelivery(now);
    const resets = changing.filter((p) => p.cmd.id === 'RESET').length;
    if (resets > 1) return { reason: 'Only one RESET in 10 s. Send them apart.' };
    if (resets === 1 && first - this.lastResetAt < RESET_INTERVAL_MS)
      return {
        reason: 'Only one RESET in 10 s.',
        retryAt: Math.ceil(this.lastResetAt + RESET_INTERVAL_MS),
      };
    const over = this.tooFast(planned, first, 0);
    if (over === undefined) return undefined;
    const reason = `Flash limit: more than three ${over.what === 'red' ? 'red ' : ''}flashes a second (${over.scope === ROOM_AS_MODELLED ? ROOM : over.scope}).`;
    const retryAt = this.retryAt(planned, first, now, over.waitMs);
    return { reason, ...(retryAt === undefined ? {} : { retryAt }) };
  }

  /**
   * When to send a change again. The fades under way go on meanwhile, and can make a
   * turn that was not there yet. A time that would only be refused again is no use, so each is tried
   * before it is given. The turns still to come from those fades do not move with the change, and with
   * them there may be no wait to work out, so a few are tried as well.
   */
  private retryAt(
    planned: readonly Planned[],
    first: number,
    now: number,
    waitMs: number | undefined,
  ): number | undefined {
    let at: number | undefined;
    for (let i = 0, more = waitMs; i <= RETRY_TRIES && more !== undefined; i++) {
      at = Math.ceil((at ?? now) + more + 1);
      const again = this.tooFast(planned, first, at - now);
      if (again === undefined) return at;
      more = again.waitMs;
    }
    const later = RETRY_WAITS_MS.map((ms) => Math.ceil(now + ms)).filter((t) => t > (at ?? now));
    return later.find((t) => this.tooFast(planned, first, t - now) === undefined) ?? at;
  }

  /**
   * Whether a transaction would take a light or the room over the flash limit if it went `after` later
   * than planned: which one, and how much longer it takes for the flashes so far to leave the second.
   */
  private tooFast(
    planned: readonly Planned[],
    first: number,
    after: number,
  ): { scope: string; what: string; waitMs?: number } | undefined {
    const fork = this.shadow.fork();
    const flashes = this.flashes.copy();
    for (const p of planned) {
      const at = p.deliverAt + after;
      fork.send(p.frame, at, this.twiceGap());
      flashes.note(fork, p.cmd, this.actsAt(p.frame, at), JUDGED, this.reach(p.cmd, fork));
    }
    let worst: { scope: string; what: string; wait: number } | undefined;
    for (const { scope, what, times } of flashes.turns(fork)) {
      const b = breach(times, first + after);
      if (b.ok) continue;
      const wait = b.waitMs ?? Infinity;
      if (worst === undefined || wait > worst.wait) worst = { scope, what, wait };
    }
    if (worst === undefined) return undefined;
    const { scope, what, wait } = worst;
    return { scope, what, ...(Number.isFinite(wait) ? { waitMs: wait } : {}) };
  }

  /** How long after the first copy of a frame that is sent twice the second one arrives. */
  private twiceGap(): number {
    return this.timing.settleLaterMs + FORWARD_FRAME_MS;
  }

  /** When gear acts on a frame that first arrives at `at`: on the second copy where it goes twice. */
  private actsAt(f: TxFrame, at: number): number {
    return f.sendTwice ? at + this.twiceGap() : at;
  }

  // -----------------------------------------------------------------------------------------------
  // observe

  /**
   * Record a frame that went to a transport, with what came back. A refused frame never reached the
   * bus. A fault may have, so everything it could change becomes unknown (SPEC R1.9).
   */
  observe(sent: SentFrame, result: SendResult): BusReply | undefined {
    if (result.kind === 'refused') return undefined;
    const f = sent.frame;
    const prev = this.lastSent;
    this.lastSent = f.frame;
    this.lastAt = sent.at;
    const fault = result.kind === 'fault';
    // Whether gear deaf after a RESET could hear the frame is judged by the earliest it can have
    // gone out. Everything else takes the latest (ADR 0026, Stage 12 security review L1).
    const heardAt = sent.earliest ?? sent.at;
    // The shadow's own answer, before anything is learned from the hardware's (SPEC R1.5).
    const shadowReply = this.shadowFedByTransport
      ? undefined
      : this.shadow.send(f, sent.at, this.twiceGap());
    const cmd = decode(f.frame, prev);
    if (cmd === undefined) return shadowReply;
    const sp = spec(cmd.id);
    const a = cmd.address;
    const targets = a === undefined ? [] : this.members(a);

    // Registers.
    if (sp.sets !== undefined)
      this.dtr[sp.sets] = fault || heardAt < this.deafUntil ? undefined : cmd.value;
    for (const r of sp.gearWrites) this.dtr[r] = undefined;

    // The shadow has the frame by now, whoever fed it.
    const reached = this.reach(cmd, this.shadow, fault);
    const actsAt = this.actsAt(f, sent.at);
    this.flashes.note(this.shadow, cmd, actsAt, sent.tx, reached, sent.at - heardAt);
    const dtr0 = fault || heardAt < this.deafUntil ? undefined : this.dtr[0];

    if (cmd.id === 'RESET' || cmd.id === 'SAVE_PERSISTENT_VARIABLES')
      this.deafUntil = sent.at + RESET_DEAF_MS + 50;
    if (cmd.id === 'RESET') this.lastResetAt = sent.at;
    if (STALES_INVENTORY.has(cmd.id)) this.stale = true;
    if (cmd.id === 'PROGRAM_SHORT_ADDRESS' || cmd.id === 'SET_SHORT_ADDRESS') {
      for (const i of this.info.values()) {
        i.verified = false;
        i.modelled = this.target === 'simulator';
        // The colour features and groups read at an address were the old gear's, on either target
        // (Stage 11 DALI review). Unread, they count as the worst case until a scan.
        i.colour = undefined;
        i.groups = undefined;
        i.groupsLow = undefined;
        i.groupsHigh = undefined;
        i.colourBefore = undefined;
        // An address a scan called empty may hold gear now, so it is gear nothing is known of.
        i.empty = false;
        if (this.target !== 'hardware') continue;
        // The gear at an address may now be other gear: what was read of it is forgotten, so no
        // level goes until a rescan (ADR 0019 amendment 2, S8b-R3-7).
        i.typesRead = false;
        i.deviceTypes = undefined;
        i.levelKnown = false;
        forgetReadBacks(i);
        forgetColour(i);
      }
    }

    for (const n of targets) {
      const i = this.addr(n);
      // Anything but a query can change what a scan read, so a scan in progress cannot model it.
      if (sp.reply === 'none') i.dirty = true;
      if (fault) {
        i.verified = false;
        i.modelled = this.target === 'simulator';
        i.levelKnown = this.target === 'simulator';
        if (this.target === 'hardware') forgetColour(i);
        // It may or may not have changed the gear's groups, so the gear may be in any of them.
        if (CHANGES_GROUPS.has(cmd.id)) {
          i.groups = undefined;
          i.groupsLow = undefined;
          i.groupsHigh = undefined;
        }
      }
      const setsLast =
        (SETS_LAST_ACTIVE.has(cmd.id) &&
          !(cmd.id === 'DAPC' && (cmd.value === 0 || cmd.value === 255))) ||
        (MOVES_LAST_ACTIVE.has(cmd.id) && (this.heading(n) ?? 0) > 0);
      if (setsLast && !fault) i.lastActiveKnown = true;
      if (this.target === 'hardware' && !fault)
        followColour(this.shadow.byShortAddress(n)?.gear, i, cmd);
      switch (cmd.id) {
        case 'RESET':
          i.verified = false;
          i.maxLevel = 254;
          i.minLevel = i.physicalMinimum;
          i.linearCurve = false;
          if (fault) break;
          i.groups = 0;
          i.groupsLow = 0;
          i.groupsHigh = 0;
          break;
        case 'DT6_SELECT_DIMMING_CURVE':
          i.verified = false;
          i.linearCurve = undefined;
          break;
        case 'SET_MAX_LEVEL':
        case 'SET_MIN_LEVEL':
          // The value is known only once read back.
          if (cmd.id === 'SET_MAX_LEVEL') i.maxLevel = undefined;
          else i.minLevel = undefined;
          break;
        // What this session wrote is taken as set (ADR 0028). A scan reads it again.
        case 'SET_FADE_TIME':
          i.fadeTime = dtr0 === undefined ? undefined : Math.min(15, dtr0);
          break;
        case 'SET_FADE_RATE':
          i.fadeRate = dtr0 === undefined ? undefined : Math.min(15, Math.max(1, dtr0));
          break;
        case 'SET_EXTENDED_FADE_TIME':
          i.extendedFade = dtr0 === undefined ? undefined : normaliseExtendedFade(dtr0);
          break;
        case 'SET_SCENE':
        case 'REMOVE_FROM_SCENE':
          if (i.scenes !== undefined) i.scenes[cmd.value ?? 0] = undefined;
          break;
        case 'ADD_TO_GROUP':
        case 'REMOVE_FROM_GROUP':
          if (i.groups !== undefined) {
            const bit = 1 << (cmd.value ?? 0);
            i.groups = cmd.id === 'ADD_TO_GROUP' ? i.groups | bit : i.groups & ~bit;
            i.groupsLow = i.groups & 0xff;
            i.groupsHigh = i.groups >> 8;
          } else if ((cmd.value ?? 0) < 8) {
            // With one half unread, the half this changes is not what was read either.
            i.groupsLow = undefined;
          } else {
            i.groupsHigh = undefined;
          }
          break;
        case 'DAPC':
          if (!fault && cmd.value !== 255) i.levelKnown = true;
          break;
        case 'GO_TO_LAST_ACTIVE_LEVEL':
          if (this.target === 'hardware' && i.lastActiveKnown !== true) i.levelKnown = false;
          break;
        case 'OFF':
          if (!fault) i.levelKnown = true;
          break;
        case 'RECALL_MAX_LEVEL':
        case 'RECALL_MIN_LEVEL':
          if (!fault && i.modelled) i.levelKnown = true;
          break;
        case 'GO_TO_SCENE': {
          // A scene that was read sets a level that is known. 255 leaves the level as it is.
          const level = i.scenes?.[cmd.value ?? 0];
          if (!fault && i.modelled && level !== undefined && level !== 255) i.levelKnown = true;
          break;
        }
        default:
          break;
      }
    }

    // Facts from replies to a single address.
    if (a?.kind === 'short' && sp.reply !== 'none' && !fault) this.learn(a.n, cmd, result);
    if (
      (a?.kind === 'broadcast' || a?.kind === 'unaddressed') &&
      cmd.id === 'QUERY_MISSING_SHORT_ADDRESS' &&
      !fault
    ) {
      this.unaddressedPresent = result.kind !== 'no-reply';
    }
    return shadowReply;
  }

  private learn(n: number, cmd: Command, result: SendResult): void {
    const i = this.addr(n);
    const v = result.kind === 'reply' ? result.byte : undefined;
    switch (cmd.id) {
      case 'QUERY_CONTROL_GEAR_PRESENT':
        // One lost reply ends no range: the scan asks again, and says when the address is empty
        // (`markEmpty`, S8b-R3-6).
        i.present = result.kind !== 'no-reply';
        if (i.present) i.empty = false;
        break;
      case 'QUERY_PHYSICAL_MINIMUM':
        i.physicalMinimum = v;
        if (v !== undefined) i.floorSeen = Math.max(i.floorSeen ?? 0, v);
        break;
      case 'QUERY_MIN_LEVEL':
        i.minLevel = v;
        break;
      case 'QUERY_MAX_LEVEL':
        i.maxLevel = v;
        // Its buttons may have been used since its profile was written, which puts MAX LEVEL to 254.
        if (v !== undefined && v > this.ceiling) i.verified = false;
        break;
      case 'DT6_QUERY_DIMMING_CURVE':
        i.linearCurve = v === undefined ? undefined : v !== 0;
        break;
      case 'QUERY_DEVICE_TYPE':
        i.deviceTypes = v === undefined || v === 255 ? [] : v === 254 ? [] : [v];
        // 255 says a list follows, read with QUERY NEXT DEVICE TYPE until it answers 254.
        i.typesRead = v !== undefined && v !== 255;
        i.typesOpen = v === 255;
        // Gear with no colour has no colour to be unknown.
        if (v !== undefined && v !== 255 && v !== 8) i.colourKnown = true;
        break;
      case 'QUERY_NEXT_DEVICE_TYPE':
        if (v !== undefined && v !== 254) i.deviceTypes = [...(i.deviceTypes ?? []), v];
        // A lost reply may have been the 8, so the list then counts as not read (S8b-D2).
        if (v === undefined) i.typesOpen = false;
        else if (v === 254 && i.typesOpen === true) i.typesRead = true;
        break;
      case 'DT8_QUERY_COLOUR_TYPE_FEATURES':
        // A lost reply leaves nothing read: an older answer may be other gear's (review N1).
        i.colour = v === undefined ? undefined : { tc: (v & 2) !== 0, channels: (v >> 5) & 7 };
        i.colourBefore = undefined;
        break;
      case 'DT8_QUERY_COLOUR_STATUS':
        // Which side is lit, for gear with whites and colours: bit 5 is Tc and bit 7 is RGBWAF.
        i.sideRead =
          v === undefined
            ? undefined
            : (v & 0x20) !== 0
              ? 'tc'
              : (v & 0x80) !== 0
                ? 'rgbwaf'
                : undefined;
        break;
      case 'QUERY_FADE_TIME_FADE_RATE':
        i.fadeTime = v === undefined ? undefined : (v >> 4) & 0x0f;
        i.fadeRate = v === undefined ? undefined : v & 0x0f;
        break;
      case 'QUERY_EXTENDED_FADE_TIME':
        i.extendedFade = v;
        break;
      case 'DT6_QUERY_FAST_FADE_TIME':
        i.fastFade = v;
        break;
      case 'QUERY_STATUS':
        if (v !== undefined) i.fading = (v & 0x10) !== 0;
        break;
      case 'QUERY_SCENE_LEVEL': {
        const scenes = i.scenes ?? Array<number | undefined>(16).fill(undefined);
        scenes[cmd.value ?? 0] = v;
        i.scenes = scenes;
        break;
      }
      case 'QUERY_GROUPS_0_7':
      case 'QUERY_GROUPS_8_15':
        // Each half as last asked. With either half not heard, the groups are not known, and the
        // gear counts as a possible member of every group (review N1).
        if (cmd.id === 'QUERY_GROUPS_0_7') i.groupsLow = v;
        else i.groupsHigh = v;
        i.groups =
          i.groupsLow === undefined || i.groupsHigh === undefined
            ? undefined
            : i.groupsLow | (i.groupsHigh << 8);
        break;
      case 'QUERY_ACTUAL_LEVEL':
        // A level read back seeds the model. Once the model runs, the shadow is the prediction and a
        // correction from the hardware is Both mode's job (Stage 4).
        if (v !== undefined && v !== 255) {
          i.level = v;
          const u = this.shadow.byShortAddress(n);
          // Part way through a fade it is not the level the gear is heading for.
          if (i.modelled && !i.levelKnown && (u?.gear.settlesAt() ?? 0) <= this.lastAt) {
            u?.gear.applyFacts({ level: v }, this.lastAt);
            i.levelKnown = true;
          }
        }
        break;
      default:
        break;
    }
  }

  /** True when an address's light, by the ceiling's measure, is or will be above the ceiling from a time on. */
  overCeiling(n: number, at: number): boolean {
    const u = this.shadow.byShortAddress(n);
    if (u === undefined) return false;
    if (u.output !== undefined && this.sumOf(this.together(this.shadow, u)) > this.sumLimit)
      return true;
    // From now to the end of every fade: a level and a mix fading together can peak later.
    const to = Math.max(at, u.gear.settlesAt()) + 1;
    return this.maxMeasure(this.shadow, u.id, at, to) > arcToFraction(this.ceiling) + 1e-9;
  }

  /** True when a colour may be loaded in this gear and not shown: after a scan, or a load. */
  colourWaits(n: number): boolean {
    return this.info.get(n)?.colourLoaded !== undefined;
  }

  /** Gear facts as a person would see them: for the UI and the tests. */
  colourFacts(n: number): ColourFacts | undefined {
    return this.info.get(n)?.colour;
  }

  /** A short summary of the state that `judge` must not change. */
  fingerprint(): string {
    return JSON.stringify({
      ceiling: this.ceiling,
      unlocked: [...this.unlocked].sort(),
      latched: this.latched,
      dtr: this.dtr,
      deafUntil: this.deafUntil,
      stale: this.stale,
      unaddressedPresent: this.unaddressedPresent,
      lastResetAt: this.lastResetAt,
      lastSent: this.lastSent,
      info: [...this.info.entries()],
      flashes: this.flashes.turns(this.shadow),
      held: [...this.held],
      shadow: this.shadow.all.map((u) => u.gear.snapshot()),
    });
  }
}
