/**
 * The engine (docs/ARCHITECTURE.md): the one object the page talks to, through the bus worker.
 *
 * It holds two kinds of connection. The simulated bench has one for the whole session. Hardware and
 * Both get a fresh one, with a new governor, an empty shadow and a new router, on every connect and
 * every change of target to either of them (SPEC R1.1a). Every frame from every source goes through a
 * connection's scheduler and governor, and only its router reaches its transport.
 */
import type { Cancel, Clock } from '../bus/clock.ts';
import { Scheduler, type BusRecord, type Gate, type TxResult } from '../bus/scheduler.ts';
import { HASSEB_PACE, planFrames, withFloors, type BusTiming } from '../bus/timing.ts';
import { addressText, broadcast, group, short, type Address } from '../dali/address.ts';
import {
  commandText,
  decode,
  decodeSpec,
  frameText,
  type Command,
  type Frame,
} from '../dali/codec.ts';
import { spec } from '../dali/commands.ts';
import { arcToFraction } from '../dali/curve.ts';
import { COLOUR_ONLY, LIGHT_CHANGING, LOADS_TEMPORARY } from '../safety/rules.ts';
import {
  DAPC_SEQUENCE_MS,
  extendedFadeMs,
  fadeRateStepsPerSecond,
  UP_DOWN_MS,
} from '../dali/fade.ts';
import {
  fadeCommands,
  framesForAll,
  rgbwafCommands,
  tcCommands,
  type TxFrame,
} from '../dali/sequences.ts';
import { lowerCeiling, raiseCeiling } from '../safety/ceiling.ts';
import { DEFAULT_CEILING_ARC, Governor, type Outcome } from '../safety/governor.ts';
import {
  applySafetyProfile,
  NO_ANSWER,
  resetAndRestore,
  patient,
  ProfileError,
  scan,
  scanAddress,
  type ProfileResult,
  type Submit,
  type Submitted,
  whileHeld,
} from '../safety/profile.ts';
import {
  isPerson,
  type SendResult,
  type Source,
  type Transaction,
  type Unlock,
} from '../safety/types.ts';
import {
  DEFAULT_OUTPUTS_5C,
  DEFAULT_SETTINGS,
  type OutputOrder,
  type Terminal,
} from '../sim/profile.ts';
import {
  BENCH_ADDRESS,
  DEFAULT_SETUP,
  extraClash,
  extraId,
  type BenchUnit,
  type ExtraUnit,
  type TapeBType,
  type UnitSetup,
} from '../sim/settings.ts';
import { driverOf, driverUnits, extraUnit, Simulator } from '../sim/simulator.ts';
import {
  Asked,
  OVER_TEXT,
  touches,
  type Change,
  type Lights,
  type Over,
  type Part,
  type Reach,
  type Turn,
  type Way,
} from './asked.ts';
import { Coalescer, type CoalescedResult } from './coalescer.ts';
import { commission, type CommissionResult } from './commission.ts';
import { DivergenceGate, type Divergence } from './divergence.ts';
import {
  checkReport,
  checkStep,
  CHECK_STEPS,
  type CheckContext,
  type CheckResult,
} from './hwcheck.ts';
import { parseLine, type ParseContext } from '../console/parse.ts';
import { parseScript } from '../script/parse.ts';
import { ConsoleExec, type Compiled, type ConsoleHost, type ConsoleLine } from './console.ts';
import {
  buildFive,
  lightNow,
  nowOf,
  mergeDevices,
  mergeLight,
  presentArc,
  rowFive,
  toOutputs,
  type Ask,
  type Built,
  type Now,
} from './five.ts';
import { channelsOf, oneSided, readFacts, takes, type DriverFacts } from './inventory.ts';
import { Router } from './router.ts';
import { answers, ask, eitherWay, send, StepError, toSubmitted, txOf } from './submit.ts';
import {
  fittingFade,
  levelsFor,
  NEAR_NOTE,
  onOneSide,
  type Fitting,
  type LightState,
} from '../design/fitting.ts';
import { lookFits, type Edit, type Look, type LookColour } from '../design/look.ts';
import { planSequence, rowCommands, type Plan, type PlanRow } from '../design/plan.ts';
import { planEffect, type EffectDef } from '../design/effects.ts';
import type { Sequence } from '../design/sequence.ts';
import { timeText } from '../design/text.ts';
import { driversFrom } from './drivers.ts';
import { dryRun } from './dryrun.ts';
import { ROW_PATIENCE_5C_MS, ROW_PATIENCE_MS, runPlan, type RunNotes } from './runner.ts';
import {
  fiveLevels,
  readSlots,
  recallFive,
  recallSlot,
  removeSlot,
  writeSlot,
  writeSlotFive,
} from './scenes.ts';
import {
  findTapeB,
  groupTapeB,
  judgeTapeB,
  TAPE_B,
  TAPE_B_ADDRESSES,
  TAPE_B_ANYWHERE,
  TAPE_B_GROUP,
  type Found,
  type TapeBView,
} from './tape-b.ts';
import { Controller, type Host as SwitchHost, type PlateView } from '../switch/controller.ts';
import type { Plate } from '../switch/plate.ts';
import type { HardwareTransport, Transport } from './transport.ts';

export type OutputTarget = 'simulator' | 'hardware' | 'both';

/** The hardware connection as the top bar shows it. */
export type Connection = 'none' | 'connecting' | 'ready' | 'no-hasseb' | 'disconnected';

/** The six RGBWAF channel levels, 0 to 254, or 255 to leave a channel as it is. */
export type Channels = readonly [number, number, number, number, number, number];

/** A fade setting from the fade picker: a standard fade time 0 to 15, or an extended fade byte. */
export type FadeSetting =
  | { readonly kind: 'standard'; readonly value: number }
  | { readonly kind: 'extended'; readonly value: number };

export type Intent =
  /**
   * DALI commands. They name bus addresses, unless `light` says they name lights: on tape B in 5C a
   * command to its address is then worked out for its five outputs (ADR 0029).
   */
  | {
      readonly kind: 'commands';
      readonly commands: readonly Command[];
      readonly label?: string;
      readonly light?: boolean;
    }
  | { readonly kind: 'raw'; readonly a: number; readonly b: number }
  /** A level. `live` marks a moving control: the DAPC sequence makes the gear dim smoothly. */
  | {
      readonly kind: 'level';
      readonly address: number;
      readonly arc: number;
      readonly live?: boolean;
    }
  /** A colour temperature, loaded and activated. */
  | { readonly kind: 'tc'; readonly address: number; readonly mirek: number }
  /** RGBWAF channel levels, loaded and activated. */
  | { readonly kind: 'rgbwaf'; readonly address: number; readonly channels: Channels }
  /**
   * Commit mode's Apply: the fade, then the colour loaded without ACTIVATE, then the level, in one
   * transaction, so automatic activation brings colour and level in together.
   */
  | {
      readonly kind: 'apply';
      readonly address: number;
      readonly fade?: FadeSetting;
      readonly arc?: number;
      readonly mirek?: number;
      readonly channels?: Channels;
    };

/** How many of the governor's changes to a plan are told in full. */
const TOLD = 3;

/**
 * What the governor changed in a plan, in words: when each kind of change came first, and in how many more
 * changes it came again. A check goes through a plan that repeats a few times only, so it gives no number.
 */
function changesText(notes: RunNotes | undefined, repeats = false): string {
  const kinds = [...(notes ?? [])];
  const told = kinds.slice(0, TOLD).map(([note, { atMs, address, times }]) => {
    const again = times - 1;
    const more = `${String(again)} more ${again === 1 ? 'change' : 'changes'} like it`;
    const too = again === 0 ? '' : repeats ? ', and again as it repeats' : `, and ${more}`;
    return ` At ${timeText(atMs)}, A${String(address)}${too}: ${note}`;
  });
  const more = kinds.length - told.length;
  return `${told.join('')}${more > 0 ? ` ${String(more)} more ${more === 1 ? 'kind' : 'kinds'} of change.` : ''}`;
}

/** A white and colour mix sent to a driver that lights one or the other (ADR 0029). */
const NEAR_SENT = `This ${NEAR_NOTE}`;
/** Whites asked for below full, with no level, from a driver with one level for both. */
const WHITE_SENT =
  'In C5 the two whites share one level, so they show at the level the light has. Set a level to dim them.';

export type Answer = number | 'none' | 'collision';

export type RequestResult =
  | {
      readonly ok: true;
      readonly answers: readonly Answer[];
      readonly note?: string;
      readonly queued?: boolean;
      /** How the light shows it, when that differs from what was asked for. The governor changed nothing. */
      readonly shown?: string;
    }
  | {
      readonly ok: false;
      readonly reason: string;
      readonly retryAt?: number;
      /** Why it failed: the governor refused it, a stop dropped it, or the bus faulted. Refused if absent. */
      readonly kind?: 'refused' | 'dropped' | 'fault';
    };

export interface DeviceView {
  readonly address: number;
  readonly verified: boolean;
  /** Whether the driver's MAX LEVEL matches the ceiling (SPEC R6.4). */
  readonly ceiling: 'verified' | 'pending' | 'mismatch';
  readonly profile?: ProfileResult;
  readonly facts?: DriverFacts;
  /** On hardware: the shadow has a model built from read-backs. */
  readonly modelled: boolean;
  /** Group bits as the governor tracks them now, or undefined when not known (S6-D2). */
  readonly groups?: number;
  /** The level the governor predicts now, for ordering a colour change (S6-D1). */
  readonly level?: number;
  /** Set on tape B in 5C: this entry is five outputs at five addresses, driven as one light. */
  readonly fitting?: Fitting;
  /** The five outputs on their own, in address order, when this is tape B in 5C. */
  readonly outputs?: readonly DeviceView[];
  /** The sixteen scene levels as last read (255 is not in the scene), for the slot map. */
  readonly scenes?: readonly (number | undefined)[];
}

export interface MonitorLine {
  /** Counts up from 1 for the session, so the page can keep more lines than a snapshot carries. */
  readonly seq: number;
  readonly at: number;
  /** Time on the wire, ms. */
  readonly ms: number;
  /** The address the frame names: A0 to A63, G0 to G15, all, or blank. */
  readonly address: string;
  readonly target: 'simulator' | 'hardware';
  readonly source: Source;
  readonly frame: string;
  readonly text: string;
  readonly result: string;
}

/** What a simulated or shadow unit is doing now, for the bench preview and the playground. */
export interface LightView {
  readonly address: number;
  /** The unit's stable name: A or B on the bench, hw0 and up for the hardware shadow. */
  readonly unit: string;
  /** Arc level now, fractional during a fade. 0 is off. */
  readonly level: number;
  /** The level the gear is heading for. */
  readonly target: number;
  readonly mirek: number;
  readonly channels: readonly number[];
  /** Which the gear lights by now, on gear that takes both: its whites (Tc) or its channels. */
  readonly colourType?: 'tc' | 'rgbwaf';
  readonly fadeTime: number;
  readonly extendedFade: number;
  readonly fastFade: number;
  /** What a fast fade count of 27 means for this gear, in ms. */
  readonly fast27Ms: number;
  readonly fading: boolean;
  /** Drive on each output terminal, 0 to 1, and what each carries. */
  readonly terminals: readonly number[];
  readonly labels: readonly Terminal[];
}

/** What happened to the newest value of a live control (SPEC R13.5). */
export interface ControlFeedback {
  /** The control and address, as `level:0`, `tc:0` or `rgbwaf:1`. */
  readonly key: string;
  readonly at: number;
  readonly state: 'sent' | 'clamped' | 'waiting' | 'refused';
  readonly text: string;
}

/** A line of console output, numbered like the monitor so the page can keep its own scrollback. */
export interface ConsoleOut extends ConsoleLine {
  readonly seq: number;
}

/** The running script, for the console's status line. */
export interface ScriptView {
  readonly name: string;
  /** The script line of the step running now, from 1. */
  readonly line: number;
  readonly step: number;
  readonly steps: number;
  /** The pause text while the script waits for Enter. */
  readonly paused?: string;
}

/** What can be planned and run: a sequence today, and an effect (ADR 0020). */
export type RunDef =
  | { readonly kind: 'sequence'; readonly sequence: Sequence }
  | { readonly kind: 'effect'; readonly effect: EffectDef };

/** The sequence or effect running now. */
export interface RunView {
  readonly kind: RunDef['kind'];
  readonly name: string;
  /** Rows sent so far in this pass, and how many a pass has. */
  readonly row: number;
  readonly rows: number;
  /** How many times a repeating plan has started again. */
  readonly cycle: number;
  /** The clock time it started, and how long it is planned to take. A repeating plan has no end. */
  readonly startedAt: number;
  readonly endMs?: number;
  /** The latest any row has gone out after its time, in ms. */
  readonly lateMs: number;
  /** How long it has been running, as of this snapshot. */
  readonly elapsedMs: number;
}

/** How the last run ended. */
export interface RunEnded {
  readonly kind: RunDef['kind'];
  readonly name: string;
  readonly outcome: 'finished' | 'stopped' | 'refused';
  readonly text: string;
}

export interface JobView {
  readonly kind: string;
  readonly label: string;
}

export interface Snapshot {
  readonly target: OutputTarget;
  readonly hardwareAvailable: boolean;
  readonly connection: Connection;
  readonly connectionReason?: string;
  readonly firmware?: string;
  readonly latched: boolean;
  readonly ceilingArc: number;
  readonly unlocks: readonly Unlock[];
  readonly inventoryStale: boolean;
  readonly scanned: boolean;
  readonly devices: readonly DeviceView[];
  readonly divergences: readonly Divergence[];
  readonly jobs: readonly JobView[];
  readonly check: readonly CheckResult[];
  readonly commission?: CommissionResult;
  readonly monitor: readonly MonitorLine[];
  readonly console: readonly ConsoleOut[];
  readonly script?: ScriptView;
  readonly notices: readonly string[];
  readonly busUse: number;
  /** The active connection's units: the bench in Simulator, the hardware shadow otherwise. */
  readonly light: readonly LightView[];
  readonly feedback: readonly ControlFeedback[];
  /** The simulated bench's units and how each is set up (SPEC R1.6). */
  readonly bench: readonly { readonly unit: BenchUnit; readonly setup: UnitSetup }[];
  /** The sequence or effect running now, and how the last one ended. */
  readonly run?: RunView;
  readonly lastRun?: RunEnded;
  /** The simulated drivers beyond the bench's two (SPEC R14.2). */
  readonly extras: readonly ExtraUnit[];
  /** The light type tape B is set to, and whether its driver is in it (ADR 0029). */
  readonly tapeB: TapeBView;
  /** The switch plates: which buttons are down, and what each last did (SPEC R16). */
  readonly switches: readonly PlateView[];
}

export interface EngineOptions {
  readonly clock: Clock;
  /** The simulated bench, and the transport the worker built for it. */
  readonly sim: Simulator;
  readonly simTransport: Transport;
  readonly timing?: Partial<BusTiming>;
  /** Present only when the page came from the server with a token (SPEC R1.3). */
  readonly hardware?: HardwareTransport;
  readonly ceilingArc?: number;
  /** How the bench's units were built, when not from the defaults (SPEC R1.6). */
  readonly bench?: Partial<Record<BenchUnit, UnitSetup>>;
  /** The extra simulated drivers the worker built into `sim` (SPEC R14.2). */
  readonly extras?: readonly ExtraUnit[];
  /** Tape B's light type, C5 unless given, and what each of its outputs lights in 5C (ADR 0029). */
  readonly tapeB?: TapeBType;
  readonly outputs5C?: OutputOrder;
  /** Scan the simulated bench and write its profile at start. On by default. */
  readonly startScan?: boolean;
  /**
   * A simulator transport on a clock, for the dry run of a plan (ADR 0020). Without it a plan is not
   * checked ahead.
   */
  readonly dryTransport?: (sim: Simulator, clock: Clock) => Transport;
  /**
   * The wall clock in ms, from the worker. It is used only to say, when a run ends, how long it took
   * by the wall clock: the run's own clock stops while a page is suspended or the computer sleeps.
   * Nothing is timed or judged by it.
   */
  readonly wallNow?: () => number;
}

interface Conn {
  readonly id: number;
  readonly kind: 'simulator' | 'hardware';
  readonly governor: Governor;
  readonly scheduler: Scheduler;
  readonly router: Router;
  readonly facts: Map<number, DriverFacts>;
  readonly profiles: Map<number, ProfileResult>;
  found: number[];
  scanned: boolean;
  prev: Frame | undefined;
  nextCheck: number;
  /** What was found at tape B's address. */
  tapeB: Pick<TapeBView, 'state' | 'text' | 'steps' | 'held'>;
  /** Tape B in 5C: the light last asked for with the levels it gave, and the last that was not off. */
  asked?: { readonly light: LightState; readonly levels: readonly number[] };
  last?: LightState;
  /** The levels tape B's outputs were left at in 5C, and the transaction that left them there. */
  left?: { readonly tx: number | undefined; readonly levels: readonly number[] };
  /** Addresses whose light this app has changed since the connection was made. */
  readonly lit: Set<number>;
  /** Addresses switched on at their last active level, and how often to ask yet what that is. */
  readonly switchedOn: Map<number, number>;
  /** Changes to tape B in 5C go one after the other: each is worked out from the one before. */
  turn: Promise<unknown>;
  /** The last OFF that went ahead of the turn, Panic's too. */
  gone: Promise<unknown>;
}

interface Job {
  readonly kind: string;
  readonly label: string;
  readonly conn: Conn;
  aborted: boolean;
  /** Why it was stopped, for the console. */
  why?: string;
  /** Ends a console or script wait at once when the job is stopped. */
  readonly wakers?: Set<() => void>;
}

/** Console lines and scripts are a person's or a script's work, not the engine's own (ADR 0014). */
const CONSOLE_JOBS: readonly string[] = ['console', 'script'];
/** Frames the engine sends for itself, which light nothing a person asked for. */
const OWN_SOURCES: readonly Source[] = ['internal', 'profile', 'panic'];
/** A sequence or an effect that is running (ADR 0020). One at a time. */
const RUN_JOBS: readonly string[] = ['sequence', 'effect'];
/** Work a person started. None of it is the engine's inventory. */
const PERSON_JOBS: readonly string[] = [...CONSOLE_JOBS, ...RUN_JOBS, 'look'];
const RUN_LABEL: Record<RunDef['kind'], string> = { sequence: 'Sequence', effect: 'Effect' };
/** The longest a check holds the worker before it lets other work in, in ms of real time. */
const CHECK_SLICE_MS = 12;
/** And the most steps of its clock, whatever the time. */
const CHECK_SLICE_STEPS = 25;
/** A repeating plan is checked for this long, or two periods if that is longer. */
const DRY_EFFECT_MS = 30_000;

/** A plan check's answer: what was checked, or why it would be refused. */
export type PlanChecked = Outcome | { readonly ok: true; readonly text: string };

type LiveValue = (
  | { readonly kind: 'level'; readonly arc: number; readonly live: boolean }
  | { readonly kind: 'tc'; readonly mirek: number }
  | { readonly kind: 'rgbwaf'; readonly channels: Channels }
) & {
  readonly address: number;
  readonly source: Source;
  /** What was asked for, in the order of all that was. */
  readonly change: Change;
};

/** What a slot holds where the scene leaves the level as it is. */
const NO_LEVEL = 255;

/** The live controls that set each part of a light, by how their keys start. */
const CONTROLS: Record<Part, readonly string[]> = { level: ['level'], colour: ['tc', 'rgbwaf'] };
const CONTROL_KINDS: ReadonlySet<string> = new Set(Object.values(CONTROLS).flat());
const LEVEL: readonly Part[] = ['level'];
const COLOUR: readonly Part[] = ['colour'];
const BOTH: readonly Part[] = [...LEVEL, ...COLOUR];

/** What a command sets. A level brings in a colour that the same change loaded. */
const partsOf = (c: Command): readonly Part[] =>
  LOADS_TEMPORARY.has(c.id) || COLOUR_ONLY.has(c.id)
    ? COLOUR
    : c.id === 'GO_TO_SCENE' || c.id === 'RESET'
      ? BOTH
      : LIGHT_CHANGING.has(c.id)
        ? LEVEL
        : [];

/** These go on from where the light is, so a slider's last value still counts. */
const STEPS: ReadonlySet<string> = new Set([
  'UP',
  'DOWN',
  'STEP_UP',
  'STEP_DOWN',
  'DT8_TC_STEP_COOLER',
  'DT8_TC_STEP_WARMER',
]);

const isOff = (c: Command): boolean => c.id === 'OFF' || (c.id === 'DAPC' && c.value === 0);
/** The commands of a request that has any. */
const commandsOf = (i: Intent): readonly Command[] => {
  if (i.kind === 'commands') return i.commands;
  const c = i.kind === 'raw' ? decode({ a: i.a & 0xff, b: i.b & 0xff }) : undefined;
  return c === undefined ? [] : [c];
};
const isStep = (i: Intent): boolean => {
  const moves = commandsOf(i).filter((c) => partsOf(c).length > 0);
  return moves.length > 0 && moves.every((c) => STEPS.has(c.id));
};
/** Which way a request dims its lights, as a dimmer held down does. A step of one level is not that. */
const dimsOf = (i: Intent): Way | undefined => {
  const ids = commandsOf(i).map((c) => c.id);
  return ids.includes('DOWN') ? 'down' : ids.includes('UP') ? 'up' : undefined;
};
const levelOk = (arc: number): boolean => Number.isInteger(arc) && arc >= 0 && arc <= 254;
const NOTHING: Reach = { lights: [], sets: [], off: false };
const dropped = (reason: string) => ({ ok: false, kind: 'dropped', reason }) as const;

/** How soon work held during a rebuild asks again. */
const REBUILD_RETRY_MS = 250;

/** How much sooner than the gear's 200 ms the engine starts a new DAPC sequence. */
const SEQUENCE_MARGIN_MS = 100;
/** A colour that comes this soon after the one before is from a control that is moving. */
const MOVING_MS = 250;

/**
 * How long an Apply from the page to tape B in 5C goes on trying once the flash limit has held it. Most
 * wait half a second or less. A fade that is still going can make it more than one.
 */
const APPLY_PATIENCE_MS = 2000;

/** A visible page sends a heartbeat every second. Three seconds without one stops runners (SPEC S4.6). */
export const HEARTBEAT_LIMIT_MS = 3000;
/** The background check in Both: at most one query a second, when the bus is idle (SPEC R1.5). */
export const BACKGROUND_MS = 1000;
/** True for the two queries that read a list of device types, which any other frame ends. */
function asksForType(f: Frame): boolean {
  const id = decode(f)?.id;
  return id === 'QUERY_DEVICE_TYPE' || id === 'QUERY_NEXT_DEVICE_TYPE';
}
/** A divergence asks for a rescan of the address, at most this often. */
export const RESCAN_MIN_MS = 10_000;
/** How often a light is asked for its level after "On", when it does not answer. */
export const LEVEL_TRIES = 3;

const MONITOR_LINES = 300;
const CONSOLE_LINES = 500;
/** The console lines one snapshot carries. The page keeps its own scrollback. */
const CONSOLE_SNAPSHOT = 200;
const DIVERGENCES = 200;
const NOTICES = 20;

const OK: Outcome = { ok: true };

/** Why a fade setting cannot be sent, or undefined when it can (dali.md section 7). */
function fadeProblem(f: FadeSetting): string | undefined {
  const v = f.value;
  if (f.kind === 'standard')
    return !Number.isInteger(v) || v < 0 || v > 15 ? 'A fade time is 0 to 15.' : undefined;
  // 0 is no fade at all. Other bytes must name a time.
  return !Number.isInteger(v) || v < 0 || (v !== 0 && extendedFadeMs(v) === 0)
    ? 'That is not an extended fade time.'
    : undefined;
}

function checkChannels(ch: readonly number[]): string | undefined {
  if (ch.length !== 6 || ch.some((v) => !Number.isInteger(v) || v < 0 || v > 255))
    return 'Channels are six levels from 0 to 254, or 255 to leave one as it is.';
  return undefined;
}
const no = (reason: string): Outcome => ({ ok: false, reason });

/** RESET goes only through `resetAddress`, which sends the OFF and the safety profile after it. */
const RESET_ALONE =
  'RESET is sent only with its OFF and the safety profile after it: use reset with a short address.';

function resultText(r: SendResult): string {
  switch (r.kind) {
    case 'sent':
      return 'sent';
    case 'reply':
      return `reply ${String(r.byte)}`;
    case 'no-reply':
      return 'no answer';
    case 'framing-error':
      return 'framing error';
    case 'fault':
      return `fault: ${r.reason}`;
    case 'refused':
      return `refused: ${r.reason}`;
  }
}

function answersOf(tx: Transaction, results: readonly SendResult[]): Answer[] {
  const out: Answer[] = [];
  results.forEach((r, i) => {
    if (tx.frames[i]?.expectReply !== true) return;
    out.push(r.kind === 'reply' ? r.byte : r.kind === 'framing-error' ? 'collision' : 'none');
  });
  return out;
}

function fromTx(r: TxResult): RequestResult {
  switch (r.kind) {
    case 'done':
      return {
        ok: true,
        answers: answersOf(r.tx, r.results),
        ...(r.note === undefined ? {} : { note: r.note }),
      };
    case 'refused':
      return {
        ok: false,
        kind: 'refused',
        reason: r.reason,
        ...(r.retryAt === undefined ? {} : { retryAt: r.retryAt }),
      };
    case 'dropped':
    case 'fault':
      return { ok: false, kind: r.kind, reason: r.reason };
  }
}

export class Engine {
  private readonly clock: Clock;
  private readonly sim: Simulator;
  private readonly simTransport: Transport;
  private readonly hardware: HardwareTransport | undefined;
  private readonly timing: BusTiming;
  private ceiling: number;
  private target: OutputTarget = 'simulator';
  private connection: Connection = 'none';
  private connectionReason: string | undefined;
  private connectAttempt = 0;
  private latched = false;
  /** Counts every stop, so work that waits outside a job can tell one came (S8b-M3). */
  private stops = 0;
  private connCount = 0;
  private readonly simConn: Conn;
  private hwConn: Conn | undefined;
  /** Panic only, for the hardware transport while no hardware connection is in use. */
  private readonly standby: Scheduler | undefined;
  private readonly jobs = new Set<Job>();
  private readonly coalescer: Coalescer<LiveValue>;
  /** The controls whose waiting value was given up, with the last thing asked for by then, and why. */
  private readonly givenUp = new Map<string, { place: number; why: Over }>();
  /** The last value of each control that gave way before it went, for when what it gave way to is refused. */
  private readonly gaveWay = new Map<string, LiveValue>();
  private readonly feedback = new Map<string, ControlFeedback>();
  /** When each address last took a live DAPC, for the DAPC sequence. */
  private readonly lastLiveDapc = new Map<number, number>();
  /** The order changes were asked for in, so that one which waits can tell what came after it. */
  private readonly asked = new Asked();
  /** When a colour control last asked for a change of tape B in 5C. */
  private lastColourFive = -Infinity;
  private monitorSeq = 0;
  private consoleSeq = 0;
  private readonly consoleOut: ConsoleOut[] = [];
  private scriptView: ScriptView | undefined;
  private runView: RunView | undefined;
  private lastRun: RunEnded | undefined;
  private readonly dryTransport: EngineOptions['dryTransport'];
  private readonly wallNow: (() => number) | undefined;
  /** A plan is being checked before its run starts. */
  private checking = false;
  /** Continues a paused script. */
  private continueScript: (() => void) | undefined;
  /** The simulated bench is being rebuilt. */
  private rebuilding = false;
  private benchSetup: Readonly<Record<BenchUnit, UnitSetup>>;
  private extras: readonly ExtraUnit[];
  private tapeB: TapeBType;
  private order: OutputOrder;
  private readonly divergences: Divergence[] = [];
  private readonly monitor: MonitorLine[] = [];
  private readonly notices: string[] = [];
  private checkResults: CheckResult[] = [];
  private lastCommission: CommissionResult | undefined;
  private readonly pendingRescan = new Set<number>();
  private readonly lastRescan = new Map<number, number>();
  private backgroundBusy = false;
  private lastBeat: number;
  /** The watchdog starts with the page's first heartbeat that says it is visible. */
  private pageVisible = false;
  private tick: Cancel | undefined;
  private readonly listeners = new Set<(s: Snapshot) => void>();
  private readonly startListeners = new Set<(f: TxFrame, conn: Conn | undefined) => void>();
  private emitPending: Cancel | undefined;
  private disposed = false;
  private readonly switches: Controller;
  private switchRuns = new Map<string, RunDef>();

  constructor(o: EngineOptions) {
    this.clock = o.clock;
    this.sim = o.sim;
    this.simTransport = o.simTransport;
    this.hardware = o.hardware;
    this.timing = withFloors(o.timing ?? {});
    this.ceiling = o.ceilingArc ?? DEFAULT_CEILING_ARC;
    this.benchSetup = { ...DEFAULT_SETUP, ...o.bench };
    this.extras = o.extras ?? [];
    this.tapeB = o.tapeB ?? 'C5';
    this.order = o.outputs5C ?? DEFAULT_OUTPUTS_5C;
    this.dryTransport = o.dryTransport;
    this.wallNow = o.wallNow;
    this.lastBeat = this.clock.now();
    this.simConn = this.makeConn('simulator');
    if (this.hardware !== undefined) this.standby = this.makeStandby(this.hardware);
    this.coalescer = new Coalescer(this.clock, (key, v) => this.sendLive(key, v));
    this.switches = new Controller(this.clock, this.switchHost(), () => {
      this.emitSoon();
    });
    this.scheduleTick();
    if (o.startScan !== false) void this.inventory(this.simConn);
  }

  /** Stop the engine's own timers. Used by tests and when the worker ends. */
  dispose(): void {
    this.disposed = true;
    this.asked.stop();
    this.tick?.();
    this.emitPending?.();
    this.coalescer.cancel();
    this.switches.reset();
  }

  // -----------------------------------------------------------------------------------------------
  // Connections

  private makeConn(kind: 'simulator' | 'hardware'): Conn {
    const id = ++this.connCount;
    const governor = new Governor({
      target: kind,
      shadow: kind === 'simulator' ? this.sim : new Simulator([]),
      // On hardware the governor predicts later frames at the hasseb's pace (ADR 0026).
      timing: kind === 'hardware' ? { ...this.timing, ...HASSEB_PACE } : this.timing,
      ceilingArc: this.ceiling,
      shadowFedByTransport: kind === 'simulator',
    });
    if (this.latched) governor.latch();
    this.tellFive(governor);
    const transport = kind === 'simulator' ? this.simTransport : this.hardware;
    if (transport === undefined) throw new Error('No hardware transport.');
    const router = new Router({
      transport,
      clock: this.clock,
      issuer: governor,
      onRefused: (reason) => {
        this.notice(`The router refused a frame: ${reason}`);
      },
    });
    // The gate and the scheduler call back into the connection once it exists.
    const ref: { conn?: Conn } = {};
    const gate: Gate =
      kind === 'hardware'
        ? new DivergenceGate(
            governor,
            () => {
              const c = ref.conn;
              return (
                c !== undefined &&
                this.target === 'both' &&
                this.hwConn === c &&
                !this.inventoryRunning(c)
              );
            },
            (d) => {
              if (ref.conn !== undefined) this.divergence(ref.conn, d);
            },
          )
        : governor;
    const scheduler = new Scheduler({
      clock: this.clock,
      sink: router,
      gate,
      timing: this.timing,
      observeAtResult: kind === 'hardware',
      ...(kind === 'hardware' ? { pace: HASSEB_PACE } : {}),
      onFrame: (r) => {
        if (ref.conn !== undefined) this.onFrame(ref.conn, r);
      },
      onStart: (f) => {
        for (const l of this.startListeners) l(f, ref.conn);
      },
    });
    const conn: Conn = {
      id,
      kind,
      governor,
      scheduler,
      router,
      facts: new Map(),
      profiles: new Map(),
      found: [],
      scanned: false,
      prev: undefined,
      nextCheck: 0,
      tapeB:
        kind === 'simulator'
          ? {
              state: 'matches',
              text: 'The simulated driver follows this setting.',
              steps: [],
              held: false,
            }
          : {
              state: 'unknown',
              text: 'Tape B’s driver has not been looked at yet.',
              steps: [],
              held: false,
            },
      turn: Promise.resolve(),
      gone: Promise.resolve(),
      lit: new Set(),
      switchedOn: new Map(),
    };
    ref.conn = conn;
    return conn;
  }

  /**
   * A scheduler for the hardware transport that can only panic. Its gate refuses every transaction
   * and its router's governor has issued no approval, so panic's TERMINATE and OFF are the only
   * frames it can send. Panic uses it when no hardware connection is in use.
   */
  private makeStandby(transport: HardwareTransport): Scheduler {
    const refuseAll: Gate = {
      judge: () => ({ kind: 'refuse', reason: 'The hardware is not in use.' }),
      observe: () => undefined,
      latch: () => undefined,
    };
    const router = new Router({ transport, clock: this.clock, issuer: { issued: () => false } });
    return new Scheduler({ clock: this.clock, sink: router, gate: refuseAll, timing: this.timing });
  }

  /**
   * A hardware connection is replaced or lost: latch its governor, drop its queue, and close its
   * router, so nothing it had queued can reach the bus after a later panic (security review H1).
   */
  private retireHardware(): void {
    const c = this.hwConn;
    if (c === undefined) return;
    this.hwConn = undefined;
    c.governor.latch();
    c.scheduler.close();
    c.router.close();
  }

  private active(): Conn | undefined {
    return this.target === 'simulator' ? this.simConn : this.hwConn;
  }

  private conns(): Conn[] {
    return this.hwConn === undefined ? [this.simConn] : [this.simConn, this.hwConn];
  }

  /** Change the output target (SPEC R1.1). Stops runners first and sends no level. */
  async setTarget(t: OutputTarget, source: Source): Promise<Outcome> {
    if (!isPerson(source)) return no('Only a person changes the output target.');
    if (t !== 'simulator' && this.hardware === undefined)
      return no(
        'Hardware needs the server. Start it with "python -m server" and open the address it prints.',
      );
    this.stopRunners('The output target changed.');
    this.target = t;
    this.feedback.clear();
    if (t === 'simulator') {
      // Anything the hardware connection still had queued must not go out after the change. The
      // server connection stays open and idle, so the real lights are not turned off by this.
      this.retireHardware();
      this.emit();
      return OK;
    }
    this.emit();
    return this.connectHardware();
  }

  /** Connect again after the hardware dropped. */
  async reconnect(source: Source): Promise<Outcome> {
    if (!isPerson(source)) return no('Only a person reconnects.');
    if (this.target === 'simulator') return no('The output target is Simulator.');
    return this.connectHardware();
  }

  private async connectHardware(): Promise<Outcome> {
    const hw = this.hardware;
    if (hw === undefined) return no('There is no server.');
    const attempt = ++this.connectAttempt;
    // Nothing learned before carries over: a new governor, an empty shadow (SPEC R1.1a).
    this.retireHardware();
    this.connection = 'connecting';
    this.connectionReason = undefined;
    this.emit();
    if (hw.state() !== 'ready') {
      try {
        await hw.connect();
      } catch (e) {
        if (attempt !== this.connectAttempt) return no('A newer connection replaced this one.');
        this.connection = 'disconnected';
        this.connectionReason = e instanceof Error ? e.message : String(e);
        this.emit();
        return no(this.connectionReason);
      }
    }
    if (attempt !== this.connectAttempt || this.target === 'simulator')
      return no('The target changed while connecting.');
    if (hw.info()?.attached === false) {
      this.connection = 'no-hasseb';
      this.connectionReason = 'The server has no hasseb attached.';
      this.emit();
      return no(this.connectionReason);
    }
    const conn = this.makeConn('hardware');
    this.hwConn = conn;
    this.connection = 'ready';
    this.emit();
    void this.inventory(conn, true);
    return OK;
  }

  /** The worker reports the server transport's state here. */
  onTransportState(state: string, reason?: string): void {
    if (state !== 'down' && state !== 'fault') return;
    if (this.connection === 'connecting') return; // connectHardware reports its own failure.
    const had = this.hwConn !== undefined;
    this.retireHardware();
    this.connectAttempt++;
    if (this.target !== 'simulator' && had) this.stopRunners('The hardware connection dropped.');
    // SPEC R1.8: show it, stop, and send nothing to the simulator in its place.
    this.connection = 'disconnected';
    this.connectionReason = reason;
    this.emit();
  }

  /** The server says the hasseb came or went. */
  onDevice(attached: boolean): void {
    if (!attached) {
      const had = this.hwConn !== undefined;
      this.retireHardware();
      if (this.target !== 'simulator' && had) this.stopRunners('The hasseb was unplugged.');
      this.connection = 'no-hasseb';
      this.connectionReason = 'The hasseb was unplugged.';
      this.emit();
      return;
    }
    if (this.target !== 'simulator' && this.connection === 'no-hasseb') void this.connectHardware();
  }

  // -----------------------------------------------------------------------------------------------
  // Panic, runners and the page's heartbeat

  /** Panic (SPEC S4): stop every runner, latch every governor, and send TERMINATE and OFF everywhere. */
  async panic(): Promise<void> {
    this.latched = true;
    this.stopRunners('Panic.');
    const all = this.conns();
    for (const c of all) c.governor.latch();
    this.emit();
    const stops = all.map((c) => {
      const off = c.scheduler.panic();
      // What is asked of tape B after a Resume is worked out from outputs that are off by then.
      c.gone = off.catch(() => undefined);
      return off;
    });
    // The server may be connected with no hardware connection in use: after a change to Simulator,
    // or while a connect is under way. Its lights still get panic (DALI re-review).
    if (
      this.hwConn === undefined &&
      this.standby !== undefined &&
      this.hardware?.state() === 'ready'
    )
      stops.push(this.standby.panic());
    await Promise.all(stops);
    this.emit();
  }

  /** Lift the latch. Only a person can. Nothing is sent by resuming. */
  resume(source: Source): Outcome {
    if (!isPerson(source)) return no('Only a person can resume after panic.');
    for (const c of this.conns()) c.governor.resume(source);
    this.latched = false;
    this.emit();
    // Panic may have stopped the check of tape B's driver part way, or be about to: a job ends at its
    // next frame.
    if (this.hwConn !== undefined) void this.recheckWhenFree(this.hwConn, source, true);
    return OK;
  }

  private isLatched(): boolean {
    return this.latched;
  }

  /** Stop every runner: jobs end at their next frame, and waiting live values are dropped. */
  stopRunners(why: string): void {
    this.stops++;
    this.asked.stop();
    this.switches.reset();
    if (this.jobs.size > 0 || this.coalescer.waiting() > 0) this.notice(`Stopped: ${why}`);
    for (const j of this.jobs) this.abort(j, why);
    this.giveUp(this.coalescer.cancel(), 'stopped');
  }

  private abort(j: Job, why: string): void {
    if (!j.aborted) j.why = why;
    j.aborted = true;
    for (const w of j.wakers ?? []) w();
    j.wakers?.clear();
  }

  /** The page's heartbeat, with whether it is visible (SPEC S4.6). */
  heartbeat(visible: boolean): void {
    this.lastBeat = this.clock.now();
    this.pageVisible = visible;
  }

  private scheduleTick(): void {
    if (this.disposed) return;
    this.tick = this.clock.at(this.clock.now() + BACKGROUND_MS, () => {
      this.onTick();
      this.scheduleTick();
    });
  }

  private onTick(): void {
    const now = this.clock.now();
    if (
      this.pageVisible &&
      now - this.lastBeat > HEARTBEAT_LIMIT_MS &&
      (this.jobs.size > 0 || this.switches.holding())
    ) {
      this.stopRunners('The page stopped answering, so it could not offer Panic.');
    }
    this.background();
  }

  // -----------------------------------------------------------------------------------------------
  // Jobs

  private wait(ms: number): Promise<void> {
    return new Promise((resolve) => {
      this.clock.at(this.clock.now() + ms, resolve);
    });
  }

  /** A `Submit` bound to a connection and a job, that returns the first refusal as it is. */
  private rawSubmitter(conn: Conn, job: Job | undefined, c?: Change): Submit {
    return async (tx, priority) => {
      if (job?.aborted === true) return { kind: 'dropped', reason: 'Stopped.' };
      if (conn.kind === 'hardware' && this.hwConn !== conn)
        return { kind: 'dropped', reason: 'The hardware connection changed.' };
      return toSubmitted(
        await conn.scheduler.submit(
          tx,
          priority,
          c === undefined ? undefined : () => this.ended(c, ['off']),
        ),
      );
    };
  }

  /** A `Submit` bound to a connection and a job. Refusals with a retry time are retried (`patient`). */
  private submitter(conn: Conn, job: Job | undefined): Submit {
    return patient(
      this.rawSubmitter(conn, job),
      (ms) => this.wait(ms),
      () => this.clock.now(),
    );
  }

  private async runJob<T>(
    conn: Conn,
    kind: string,
    label: string,
    fn: (job: Job, submit: Submit) => Promise<T>,
  ): Promise<{ ok: true; value: T } | { ok: false; reason: string }> {
    const job: Job = { kind, label, conn, aborted: false, wakers: new Set() };
    this.jobs.add(job);
    this.emit();
    try {
      return { ok: true, value: await fn(job, this.submitter(conn, job)) };
    } catch (e) {
      if (e instanceof StepError || e instanceof ProfileError) {
        this.notice(`${label}: ${e.message}`);
        return { ok: false, reason: e.message };
      }
      throw e;
    } finally {
      this.jobs.delete(job);
      this.emit();
    }
  }

  private inventoryRunning(conn: Conn): boolean {
    for (const j of this.jobs)
      if (j.conn === conn && j.kind !== 'check' && !PERSON_JOBS.includes(j.kind)) return true;
    return false;
  }

  /** Scan, write the safety profile, and read everything each driver reports (SPEC D1, S1.1). */
  private async inventory(conn: Conn, connecting = false): Promise<Outcome> {
    const r = await this.runJob(conn, 'scan', 'Scan and safety profile', async (job, submit) => {
      await this.inventoryIn(conn, job, submit, connecting);
      return !job.aborted;
    });
    await this.holdUnlessSetUp(conn, !r.ok || r.value);
    return r.ok ? OK : no(r.reason);
  }

  private async inventoryIn(
    conn: Conn,
    job: Job,
    submit: Submit,
    connecting = false,
  ): Promise<void> {
    if (conn.kind === 'hardware') await this.checkTapeB(conn, submit);
    const found = await scan(conn.governor, submit);
    conn.found = found;
    conn.scanned = true;
    conn.facts.clear();
    // An address that no longer answers is not on the bus: it is not shown, and not verified.
    for (const n of [...conn.profiles.keys()]) if (!found.includes(n)) conn.profiles.delete(n);
    this.emit();
    await this.settleIn(conn, job, submit, found, connecting);
  }

  /** Write the safety profile to the addresses found and read what each reports. */
  private async settleIn(
    conn: Conn,
    job: Job,
    submit: Submit,
    found: readonly number[],
    offFirst: boolean,
  ): Promise<void> {
    for (const n of found) {
      if (job.aborted) return;
      // While tape B's driver is in the other light type it is left alone, but not left lit, by a
      // scan asked for later too. When the check could not tell, a later scan changes nothing.
      if (conn.tapeB.held && TAPE_B_ADDRESSES.includes(n)) {
        if (offFirst || conn.tapeB.state !== 'unsure') await this.offIfLit(conn, n, submit);
        continue;
      }
      conn.profiles.set(n, await applySafetyProfile(n, conn.governor, submit));
      this.emit();
      if (offFirst) await this.offIfLit(conn, n, submit);
    }
    for (const n of found) {
      if (job.aborted) return;
      conn.facts.set(n, await readFacts(n, conn.governor, submit));
      this.emit();
    }
    if (job.aborted || !conn.governor.fiveFound || conn.tapeB.state !== 'matches') return;
    await groupTapeB(submit, (n) => conn.governor.addressInfo(n)?.groups);
    this.emit();
  }

  // -----------------------------------------------------------------------------------------------
  // Tape B's light type (ADR 0029)

  private tellFive(governor: Governor): void {
    governor.setFive(this.tapeB === '5C' ? TAPE_B_ADDRESSES : undefined, this.order);
  }

  /** Nothing but OFF reaches tape B until its driver has been looked at. */
  private holdTapeB(conn: Conn, text: string): void {
    conn.tapeB = { state: 'checking', text, steps: [], held: true };
    conn.governor.holdAddresses(TAPE_B_ANYWHERE, 'tape B’s light type is being checked', 1000);
    this.emit();
  }

  /**
   * Look at what is at tape B's address, and hold it unless it is what the app is set to. Whatever has
   * to go off goes off before the answer is shown: tape B is still held then, so nothing a person sets
   * can come before it, and Check again can be pressed as soon as there is something to read.
   */
  private async checkTapeB(
    conn: Conn,
    submit: Submit,
    andThen?: (found: Found, held: boolean) => Promise<void>,
  ): Promise<Found> {
    // On a new connection nothing is known yet, so a check without an answer holds there too.
    const was = conn.tapeB.held || conn.tapeB.state === 'unknown';
    this.holdTapeB(conn, 'Looking at tape B’s driver.');
    // Its buttons may have been used, which clears what was written. It is verified again after this.
    for (const n of this.tapeBAddresses()) conn.profiles.delete(n);
    let found: Found = { kind: 'unsure', what: 'the check did not finish' };
    try {
      found = await findTapeB(submit);
      // A driver whose light type was changed comes on at full with no address. OFF reaches it.
      if (found.kind === 'no-address')
        await send(
          submit,
          [{ id: 'OFF', address: { kind: 'unaddressed' } }],
          'profile',
          'off: no address',
        );
      await andThen?.(
        found,
        judgeTapeB(this.tapeB, found).held || (found.kind === 'unsure' && was),
      );
    } finally {
      const judged = judgeTapeB(this.tapeB, found);
      // A check that was stopped, or lost a reply, says nothing new: what was held stays held.
      if (found.kind === 'unsure' && was) this.holdUnsure(conn, found);
      else {
        conn.tapeB = judged;
        conn.governor.releaseAddresses(TAPE_B_ANYWHERE);
        if (judged.held)
          conn.governor.holdAddresses(
            found.kind === 'unsure' || found.kind === 'no-address'
              ? TAPE_B_ANYWHERE
              : this.addressesWith(found),
            found.kind === 'unsure'
              ? 'tape B’s light type is not known yet'
              : `tape B is set to ${this.tapeB} in the app and its driver does not match`,
          );
      }
      this.emit();
    }
    return found;
  }

  /** The addresses tape B has, in the light type the app is set to or the one its driver is in. */
  private addressesWith(found: Found): readonly number[] {
    return this.tapeB === '5C' || found.kind === '5C' ? TAPE_B_ADDRESSES : [TAPE_B];
  }

  /** Hold tape B because the check did not get to an answer. Resume and Check again look once more. */
  private holdUnsure(conn: Conn, found: Extract<Found, { kind: 'unsure' }>): void {
    conn.tapeB = { ...judgeTapeB(this.tapeB, found), held: true };
    conn.governor.releaseAddresses(TAPE_B_ANYWHERE);
    conn.governor.holdAddresses(TAPE_B_ANYWHERE, 'tape B’s light type is not known yet');
    this.emit();
  }

  /**
   * The addresses of tape B that a check or a scan did not set up, because a reply was lost. A driver
   * changed at its buttons has MAX LEVEL 254 until its safety profile is written, so an address counts
   * as set up once MAX LEVEL has read back at the ceiling or under. One that answers with something
   * else after the write is shown as not verified, as any driver is, and is not held for it.
   */
  private notSetUp(conn: Conn): number[] {
    // With nothing at the address there is nothing to set up.
    if (this.hwConn !== conn || conn.tapeB.held || conn.tapeB.state === 'absent') return [];
    return this.tapeBAddresses().filter((n) => {
      const p = conn.profiles.get(n);
      if (p === undefined) return true;
      const max = conn.governor.addressInfo(n)?.maxLevel;
      if (max !== undefined && max <= conn.governor.ceilingArc) return false;
      return !p.mismatches.some((m) => m.what === 'MAX LEVEL' && m.actual !== undefined);
    });
  }

  /**
   * After a check or a scan, tape B is let go only when the work was not stopped and set it all up. If
   * not, it is held and switched off: a job of its own, as a frame that fails stops the others. The
   * answer is shown after that, so Check again can be pressed as soon as there is something to read.
   */
  private async holdUnlessSetUp(conn: Conn, ran: boolean): Promise<void> {
    if (this.hwConn !== conn || conn.tapeB.held) return;
    const missed = this.notSetUp(conn);
    if (ran && missed.length === 0) return;
    this.holdTapeB(conn, 'Switching tape B off.');
    await this.runJob(conn, 'align', 'Tape B off', async (job, submit) => {
      for (const n of this.tapeBAddresses()) if (!job.aborted) await this.offIfLit(conn, n, submit);
    });
    if (this.hwConn !== conn) return;
    const names = missed.map((n) => `A${String(n)}`).join(', ');
    const why = missed.map((n) => conn.profiles.get(n)?.reason).find((x) => x !== undefined);
    this.holdUnsure(conn, {
      kind: 'unsure',
      what: !ran
        ? 'the check did not finish'
        : why === undefined || why === NO_ANSWER
          ? `${names} did not answer when it was set up`
          : `${names} could not be set up. ${why.replace(/\.$/, '')}`,
    });
  }

  /** Look again at tape B's driver, and set it up when it now matches. */
  async recheckTapeB(source: Source): Promise<Outcome> {
    if (!isPerson(source)) return no('Only a person checks tape B’s driver.');
    const conn = this.hwConn;
    if (conn === undefined) return no('Hardware: disconnected.');
    if (this.inventoryRunning(conn)) return no('A scan is running. Try again when it is done.');
    this.stopRunsFor('Tape B’s driver is being checked.');
    this.stopConsoleFor('Tape B’s driver is being checked.');
    // Where it is held, what waits was asked for after it was.
    if (!conn.tapeB.held) this.dropTapeB();
    const r = await this.runJob(conn, 'align', 'Tape B’s light type', async (job, submit) => {
      // Its buttons may have been used since, so what this app lit before does not count.
      for (const n of TAPE_B_ADDRESSES) conn.lit.delete(n);
      await this.checkTapeB(conn, submit, async (found, held) => {
        if (held) {
          // It is left alone, but not left lit: a driver changed at its buttons comes on at full.
          if (found.kind === 'absent' || found.kind === 'no-address') return;
          for (const n of this.addressesWith(found)) await this.offIfLit(conn, n, submit);
          return;
        }
        // The check asks for gear with no address only when address 1 is silent. The answer decides
        // what a group or a broadcast may do, so it is asked here, as a scan does.
        await answers(
          submit,
          [{ id: 'QUERY_MISSING_SHORT_ADDRESS', address: broadcast }],
          'internal',
          'gear with no address',
        );
        // Whatever lit the driver before it matched was not this app, so it goes off first.
        await send(
          submit,
          this.tapeBAddresses().map((n) => ({ id: 'OFF', address: short(n) })),
          'profile',
          'off: tape B was set again',
        );
        delete conn.asked;
      });
      if (job.aborted) return false;
      if (conn.tapeB.held) return true;
      // In C5 only the plain dimmers at 2 to 5 are read again: they were its outputs, and have gone.
      const again = TAPE_B_ADDRESSES.filter((n) => {
        if (this.tapeB === '5C' || n === TAPE_B) return true;
        const types = conn.governor.addressInfo(n)?.deviceTypes;
        return conn.found.includes(n) && types?.length === 1 && types[0] === 6;
      });
      const here: number[] = [];
      const stopped = (): boolean => job.aborted;
      for (const n of again) {
        if (stopped()) return false;
        conn.facts.delete(n);
        conn.profiles.delete(n);
        if (await scanAddress(n, conn.governor, submit)) here.push(n);
      }
      conn.found = [...conn.found.filter((n) => !again.includes(n)), ...here].sort((a, b) => a - b);
      this.emit();
      await this.settleIn(conn, job, submit, here, true);
      return !stopped();
    });
    await this.holdUnlessSetUp(conn, !r.ok || r.value);
    return r.ok ? OK : no(r.reason);
  }

  /**
   * Give up what waits for tape B, before it is switched off to be looked at. A slider value or a look
   * would light it again once the check has passed.
   */
  private dropTapeB(): void {
    this.giveUp(
      this.coalescer
        .drop((key) => TAPE_B_ADDRESSES.some((n) => key.endsWith(`:${String(n)}`)))
        .map(([key]) => key),
      'stopped',
    );
    this.asked.note({ lights: [TAPE_B], sets: BOTH, off: true });
  }

  /** The addresses of tape B that are left alone. */
  private heldTapeB(conn: Conn): number[] {
    return TAPE_B_ADDRESSES.filter((n) => conn.governor.isHeld(n));
  }

  private tapeBAddresses(): readonly number[] {
    return this.tapeB === '5C' ? TAPE_B_ADDRESSES : [TAPE_B];
  }

  /**
   * Set tape B's light type, and what each output lights in 5C. The simulated driver changes with it, as
   * the real one does at its buttons. The real one is looked at again.
   */
  async setTapeB(type: TapeBType, order: OutputOrder, source: Source): Promise<Outcome> {
    if (!isPerson(source)) return no('Only a person changes tape B’s light type.');
    if (this.rebuilding)
      return no('The simulated bench is being rebuilt. Try again when it is done.');
    if (type === this.tapeB && order.every((o, i) => o === this.order[i]))
      return no('Nothing to change.');
    const wanted = type === '5C' ? TAPE_B_ADDRESSES : [TAPE_B];
    const inTheWay = this.sim.all.find(
      (u) => driverOf(u) !== 'B' && wanted.some((n) => n === u.gear.shortAddress),
    );
    if (inTheWay !== undefined)
      return no(
        `In 5C, tape B takes addresses 1 to 5, and a simulated driver is at A${String(inTheWay.gear.shortAddress)}. Move or remove that one first, on this page.`,
      );
    this.stopRunsFor('Tape B’s light type changed.');
    this.stopConsoleFor('Tape B’s light type changed.');
    const hw = this.hwConn;
    if (hw !== undefined) {
      // From here to the end of the rebuild no other change to the bench may start.
      this.rebuilding = true;
      this.dropTapeB();
      this.holdTapeB(hw, 'Tape B’s light type is changing.');
      try {
        await this.tapeBOff(hw, source);
      } finally {
        this.rebuilding = false;
      }
    }
    const changed = await this.rebuild(
      this.sim.unitsOf('B').map((u) => u.id),
      () => undefined,
      source,
      (now) => {
        this.tapeB = type;
        this.order = order;
        // Its outputs at 2 to 5 have gone, and no simulated driver can be there in 5C.
        if (type === 'C5')
          this.simConn.found = this.simConn.found.filter(
            (n) => n === TAPE_B || !TAPE_B_ADDRESSES.includes(n),
          );
        for (const c of this.conns()) {
          this.tellFive(c.governor);
          delete c.asked;
          delete c.last;
          delete c.left;
          if (c.kind === 'hardware')
            this.holdTapeB(c, 'Tape B’s driver has not been looked at yet.');
        }
        this.buildB(this.benchSetup.B, now, TAPE_B);
      },
    );
    if (this.hwConn !== undefined) void this.recheckWhenFree(this.hwConn, source);
    return changed.ok ? OK : changed;
  }

  /** Tape B's real driver off, at the addresses it has in the light type the app is leaving. */
  private async tapeBOff(conn: Conn, source: Source): Promise<void> {
    const off = this.tapeBAddresses().map((n) => ({ id: 'OFF' as const, address: short(n) }));
    await this.runJob(conn, 'align', 'Tape B’s light type', (_job, submit) =>
      send(submit, off, source, 'off: tape B’s light type changed'),
    );
  }

  /**
   * The check, once a scan that is running has finished. Tape B is held until then. With `ifUnsure`, only
   * when what ran before it left tape B without an answer.
   */
  private async recheckWhenFree(conn: Conn, source: Source, ifUnsure = false): Promise<void> {
    const here = (): boolean => this.hwConn === conn;
    while (here() && this.inventoryRunning(conn)) await this.wait(REBUILD_RETRY_MS);
    if (here() && (!ifUnsure || conn.tapeB.state === 'unsure')) await this.recheckTapeB(source);
  }

  /** Build the simulated tape B again, in the light type that is set. */
  private buildB(setup: UnitSetup, at: number, base: number): void {
    const settings = { ...setup.settings, outputs5C: this.order };
    this.sim.replaceDriver(
      'B',
      driverUnits({ unit: 'B', lightType: this.tapeB, setup: { ...setup, settings }, base, at }),
    );
  }

  /** Tape B's five outputs as one light, when it is in 5C and all five have answered. */
  private fitting(conn: Conn): Fitting | undefined {
    if (this.tapeB !== '5C' || conn.tapeB.state !== 'matches') return undefined;
    // The simulated driver is what the app says it is, so it is one light before its scan is over.
    if (conn.kind === 'hardware' && !conn.governor.fiveFound) return undefined;
    return {
      address: TAPE_B,
      outputs: TAPE_B_ADDRESSES,
      order: this.order,
      ...(conn.governor.fiveAlone(TAPE_B_GROUP) ? { group: TAPE_B_GROUP } : {}),
    };
  }

  /** The fitting when an address is the one it goes by. */
  private fittingAt(conn: Conn, address: number): Fitting | undefined {
    return address === TAPE_B ? this.fitting(conn) : undefined;
  }

  /** What tape B shows in 5C. */
  private fiveNow(conn: Conn, f: Fitting): Now {
    return nowOf(f, (n) => conn.governor.heading(n), conn, this.ceiling);
  }

  private keepAsked(conn: Conn, light: LightState, levels: readonly number[]): void {
    conn.asked = { light, levels };
    if (light.arc > 0) conn.last = light;
  }

  /** Run one change to tape B's five outputs after the one before it has gone. */
  private inTurn<T>(conn: Conn, fn: () => Promise<T>): Promise<T> {
    const next = conn.turn.then(fn, fn);
    conn.turn = next.catch(() => undefined);
    return next;
  }

  /**
   * As `inTurn`, for a change that ends if its light is switched off, or everything is stopped, while it
   * waits its turn: it would put the light on again. An OFF that went ahead is let on to the bus first,
   * so that a colour, which is kept, is worked out from a light that is off.
   */
  private inTurnFor<T>(
    conn: Conn,
    c: Change,
    gone: (reason: string) => T,
    fn: () => Promise<T>,
  ): Promise<T> {
    return this.inTurn(conn, async () => {
      const before = this.ended(c);
      if (before !== undefined) return gone(before);
      await conn.gone;
      const after = this.ended(c);
      return after === undefined ? fn() : gone(after);
    });
  }

  /**
   * Do something for tape B at once, ahead of what waits for its turn. Only OFF goes this way. What is
   * asked for after it still goes after it: that is worked out from what the outputs are at by then.
   */
  private ahead<T>(conn: Conn, fn: () => Promise<T>): Promise<T> {
    const now = fn();
    conn.gone = now.catch(() => undefined);
    conn.turn = Promise.allSettled([conn.turn, now]);
    return now;
  }

  /**
   * Queue a change, to be sent unless its lights are switched off before it goes, or it is past its time
   * by then. A stop does not end what the bus has been given.
   */
  private queue(
    conn: Conn,
    tx: Transaction,
    c: Change,
    past: () => boolean = () => false,
  ): Promise<TxResult> {
    return conn.scheduler.submit(
      tx,
      'interactive',
      () => this.ended(c, ['off']) ?? (past() ? OVER_TEXT.newer : undefined),
    );
  }

  /**
   * Send commands as they are. One that changes tape B goes after the changes to its outputs that were
   * asked for before it, or a look would undo it. OFF goes at once, and those are given up.
   */
  private inOrder(
    conn: Conn,
    tx: Transaction,
    commands: readonly Command[],
    c: Change,
  ): Promise<TxResult> {
    const gone = (reason: string): TxResult => ({ kind: 'dropped', reason, results: [] });
    const go = (): Promise<TxResult> => {
      const left = this.standing(conn, c, commands);
      if (left === undefined) return this.queue(conn, tx, c);
      return left.length === 0
        ? Promise.resolve(gone(OVER_TEXT.newer))
        : this.queue(conn, txOf(left, tx.source, tx.label ?? ''), c);
    };
    if (this.fitting(conn) === undefined || !touches(c.lights, TAPE_B)) return go();
    return c.off ? this.ahead(conn, go) : this.inTurnFor(conn, c, gone, go);
  }

  /** The lights of a change that are known by address. */
  private known(c: Change): Change {
    return c.lights === 'all' && this.active()?.scanned === true
      ? { ...c, lights: this.deviceViews().map((d) => d.address) }
      : c;
  }

  /**
   * Of a change to several lights, those that have had nothing newer since, or undefined when that is
   * all of them. The rest keep what was asked for last.
   */
  private left(c: Change): number[] | undefined {
    const { lights } = this.known(c);
    if (lights === 'all') return undefined;
    const left = this.asked.left(c, lights);
    return left.length === lights.length ? undefined : left;
  }

  /**
   * The commands of a change with each that goes to a group or to all sent to the lights it still stands
   * for, or undefined when they can go as they are. `own` is what tape B's address stands for in 5C.
   */
  private standing(
    conn: Conn,
    c: Change,
    commands: readonly Command[],
    own: readonly number[] = this.fitting(conn)?.outputs ?? [TAPE_B],
  ): Command[] | undefined {
    const left = this.left(c);
    const wide = (x: Command): x is Command & { address: Address } =>
      x.address !== undefined && x.address.kind !== 'short' && partsOf(x).length > 0;
    if (left === undefined || !commands.some(wide)) return undefined;
    return commands.flatMap((x) => {
      if (!wide(x)) return [x];
      const mine = this.lightsOf(conn, x.address);
      return left
        .filter((n) => touches(mine, n) && this.surelyIn(n, x.address))
        .flatMap((n) => (n === TAPE_B ? own : [n]))
        .map((n) => ({ ...x, address: short(n) }));
    });
  }

  /** Commands that name lights, worked out for tape B's outputs when they reach it. */
  private forOutputs(
    conn: Conn,
    f: Fitting,
    commands: readonly Command[],
  ): ReturnType<typeof toOutputs> {
    const now = this.fiveNow(conn, f);
    const views = this.deviceViews();
    return toOutputs(
      f,
      now,
      commands,
      this.ceiling,
      (a) => {
        const hit =
          a.kind === 'broadcast'
            ? views
            : a.kind === 'group'
              ? views.filter((d) => d.groups === undefined || (d.groups & (1 << a.n)) !== 0)
              : [];
        return {
          mine: hit.some((d) => d.address === f.address),
          others: hit.filter((d) => d.address !== f.address).map((d) => d.address),
          // Before the scan has read its groups, a group may or may not have tape B in it.
          perhaps:
            a.kind === 'group' &&
            hit.some((d) => d.address === f.address && d.groups === undefined),
        };
      },
      {
        dim: this.dimStep(conn, f),
        // UP and DOWN take 200 ms themselves, so a held dim is not a fade.
        fading: f.outputs.some(
          (n) =>
            (conn.governor.shadow.byShortAddress(n)?.gear.settlesAt() ?? 0) >
            this.clock.now() + UP_DOWN_MS,
        ),
        unfaded: (c) => this.unfaded(conn, f, c),
      },
    );
  }

  /** How many levels UP or DOWN moves tape B's outputs in its 200 ms, at the fade rate they have. */
  private dimStep(conn: Conn, f: Fitting): number {
    const rate = conn.governor.shadow.byShortAddress(f.address)?.gear.snapshot().fadeRate ?? 7;
    return Math.max(1, Math.round((fadeRateStepsPerSecond(rate) * UP_DOWN_MS) / 1000));
  }

  /**
   * Keep up with a light that something else changed: a scene recalled, a raw frame, a DALI command to
   * one output. What a transaction left is taken in when the next one starts, so that switching off in
   * five frames does not leave the last of them as the light to come back to.
   */
  private noteFive(conn: Conn, tx: number | undefined): void {
    const f = this.fitting(conn);
    const { left, asked } = conn;
    delete conn.left;
    if (f === undefined) return;
    const same = (xs: readonly number[], ys: readonly number[]): boolean =>
      ys.every((v, i) => v === xs[i]);
    if (
      left !== undefined &&
      (tx === undefined || left.tx !== tx) &&
      left.levels.some((v) => v > 0)
    ) {
      if (asked !== undefined && same(asked.levels, left.levels)) conn.last = asked.light;
      else this.keepAsked(conn, lightNow(f.order, asked, left.levels, this.ceiling), left.levels);
    }
    const levels = f.outputs.map((n) => conn.governor.heading(n));
    if (levels.every((v) => v !== undefined)) conn.left = { tx, levels };
  }

  /** The colour an intent names, checked, or why it cannot be sent. */
  private colourAsked(i: {
    readonly mirek?: number | undefined;
    readonly channels?: Channels | undefined;
  }): LookColour | string {
    if (i.mirek !== undefined && i.channels !== undefined)
      return 'Apply a colour temperature or channels, not both.';
    if (i.mirek !== undefined)
      return !Number.isInteger(i.mirek) || i.mirek < 1 || i.mirek > 0xfffe
        ? 'A colour temperature is 1 to 65534 mirek.'
        : { kind: 'tc', mirek: i.mirek };
    if (i.channels === undefined) return { kind: 'none' };
    return checkChannels(i.channels) ?? { kind: 'rgbwaf', channels: i.channels };
  }

  /** Apply on tape B in 5C, as commands and what the light will be. */
  private buildApply(
    conn: Conn,
    f: Fitting,
    i: Extract<Intent, { kind: 'apply' }>,
  ): Built | string {
    if (i.fade !== undefined) {
      const bad = fadeProblem(i.fade);
      if (bad !== undefined) return bad;
    }
    if (i.arc !== undefined && (!Number.isInteger(i.arc) || i.arc < 0 || i.arc > 254))
      return 'A level is an arc level from 0 to 254.';
    const colour = this.colourAsked(i);
    if (typeof colour === 'string') return colour;
    const ask = { arc: i.arc, colour, fade: i.fade };
    const again = i.arc !== undefined || colour.kind !== 'none';
    return buildFive(f, this.fiveNow(conn, f), ask, this.ceiling, again);
  }

  /**
   * A driver found lit on a new hardware connection is switched off, straight after its safety
   * profile and before a person has had time to set it. A new connection starts from nothing: the
   * app does not know what lit the driver. It may be power applied at factory settings, a change of
   * light type, which left tape B at full (second bench session, S12-G11), or this app before a
   * change of target. A comfort step, so a refusal or a silent driver is passed over. A scan asked
   * for later never does this.
   */
  private async offIfLit(conn: Conn, n: number, submit: Submit): Promise<void> {
    // What a person has lit since then is theirs. Nothing they send lights a driver that is held.
    const held = conn.governor.isHeld(n);
    if (conn.lit.has(n) && !held) return;
    const a = short(n);
    try {
      // One that is held has no business being lit, so it is not asked: the answer could be lost.
      if (held) {
        await send(submit, [{ id: 'OFF', address: a }], 'profile', 'off: tape B is left alone');
        return;
      }
      const level = await ask(
        submit,
        [{ id: 'QUERY_ACTUAL_LEVEL', address: a }],
        'profile',
        'level',
      );
      if (level === undefined || level === 0) return;
      await send(submit, [{ id: 'OFF', address: a }], 'profile', 'off: lit on connecting');
    } catch (e) {
      if (!(e instanceof StepError)) throw e;
    }
  }

  /** Scan again on request. */
  async rescan(source: Source): Promise<Outcome> {
    if (!isPerson(source)) return no('Only a person starts a scan.');
    const conn = this.active();
    if (conn === undefined) return no('Hardware: disconnected.');
    // A scan from the console runs inside its own line. From anywhere else it stops the console.
    this.stopRunsFor('A scan started.');
    if (source !== 'console') this.stopConsoleFor('A scan started.');
    return this.inventory(conn);
  }

  /** Write the safety profile to every driver again (S1.1), from the Devices page. */
  async reapplyProfile(source: Source): Promise<Outcome> {
    if (!isPerson(source)) return no('Only a person re-applies the profile.');
    const conn = this.active();
    if (conn === undefined) return no('Hardware: disconnected.');
    this.stopRunsFor('The safety profile is being written again.');
    if (source !== 'console') this.stopConsoleFor('The safety profile is being written again.');
    const r = await this.runJob(conn, 'profile', 'Safety profile', async (job, submit) => {
      for (const n of conn.found) {
        if (job.aborted) return;
        conn.profiles.set(n, await applySafetyProfile(n, conn.governor, submit));
        this.emit();
      }
    });
    return r.ok ? OK : no(r.reason);
  }

  /**
   * RESET one driver under the unlock (SPEC section 5): RESET, OFF 350 ms later, then the safety
   * profile written and read back. This is the only way RESET reaches a driver: a bare RESET left the
   * driver at full with MAX LEVEL 254 (DALI review S6-R1).
   */
  async resetAddress(n: number, source: Source): Promise<Outcome> {
    if (!isPerson(source)) return no('Only a person sends RESET.');
    if (!Number.isInteger(n) || n < 0 || n > 63) return no('An address is 0 to 63.');
    const conn = this.active();
    if (conn === undefined) return no('Hardware: disconnected.');
    if (!conn.governor.isUnlocked('reset')) return no('RESET needs the reset unlock.');
    this.stopRunsFor('A RESET started.');
    if (source !== 'console') this.stopConsoleFor('A RESET started.');
    const r = await this.runJob(conn, 'reset', `RESET A${String(n)}`, async (job, submit) =>
      resetAndRestore(
        n,
        conn.governor,
        submit,
        (ms) => this.wait(ms),
        source,
        () => this.panic(),
        this.rawSubmitter(conn, job),
      ),
    );
    if (!r.ok) return no(r.reason);
    if (r.value.profile !== undefined) conn.profiles.set(n, r.value.profile);
    this.emit();
    if (r.value.ok) return OK;
    // The RESET went out but the rest did not finish, perhaps for a panic: the driver may keep MAX
    // LEVEL 254 (security review of ADR 0015, L1).
    const warn =
      r.value.sent === true
        ? ` A${String(n)} was reset, so its MAX LEVEL may be 254: write the safety profile again.`
        : '';
    if (warn !== '') this.notice(warn.trim());
    return no(`${r.value.reason}${warn}`);
  }

  // -----------------------------------------------------------------------------------------------
  // Both: divergence and the background check

  private divergence(conn: Conn, d: Divergence): void {
    this.divergences.push(d);
    if (this.divergences.length > DIVERGENCES) this.divergences.shift();
    if (conn === this.hwConn) this.pendingRescan.add(d.address);
    this.emit();
  }

  private background(): void {
    const hw = this.hwConn;
    if (hw === undefined || this.latched || this.backgroundBusy) return;
    const busy = [...this.jobs].some((j) => !PERSON_JOBS.includes(j.kind));
    if (hw.scheduler.queued > 0 || busy || this.coalescer.waiting() > 0) return;
    // Nothing may come between two device type queries, and the first can be on its way. Other
    // frames are no reason to wait: under a steady run there is nearly always one.
    const onWay = hw.scheduler.sending?.frames.at(-1);
    if (onWay !== undefined && asksForType(onWay.frame)) return;
    const now = this.clock.now();
    const lit = this.toRead(hw, now);
    if (lit !== undefined) {
      this.askLevel(hw, lit);
      return;
    }
    if (this.target !== 'both') return;
    const n = [...this.pendingRescan].find(
      (a) => now - (this.lastRescan.get(a) ?? -Infinity) >= RESCAN_MIN_MS,
    );
    if (n !== undefined) {
      this.pendingRescan.delete(n);
      this.lastRescan.set(n, now);
      // The hardware's values correct the shadow by the safe path: a scan rebuilds its model (ADR 0012).
      // A rescan that cannot model the address (a fade was running) stays pending, and is tried
      // again no sooner than RESCAN_MIN_MS later.
      void this.runJob(hw, 'rescan', `Rescan A${String(n)}`, async (_job, submit) => {
        await scanAddress(n, hw.governor, submit);
      }).then(() => {
        if (this.hwConn === hw && hw.governor.addressInfo(n)?.modelled !== true)
          this.pendingRescan.add(n);
      });
      return;
    }
    const modelled = hw.found.filter((a) => hw.governor.addressInfo(a)?.modelled === true);
    if (modelled.length === 0) return;
    const a = modelled[hw.nextCheck++ % modelled.length];
    if (a === undefined) return;
    this.askLevel(hw, a);
  }

  /**
   * The next light that was switched on at a level the app does not know, once its fade is over. Until
   * the level is read, the flash limit counts each step of that light as a change. It is asked for a
   * few times at most, and not between two device type queries, which would end their list.
   */
  private toRead(hw: Conn, now: number): number | undefined {
    if (hw.prev !== undefined && asksForType(hw.prev)) return undefined;
    for (const [n, tries] of hw.switchedOn) {
      const u = hw.governor.shadow.byShortAddress(n);
      const known = hw.governor.heading(n) !== undefined;
      if (known || tries === 0 || hw.governor.addressInfo(n)?.modelled !== true || u === undefined)
        hw.switchedOn.delete(n);
      else if (u.gear.settlesAt() <= now) {
        hw.switchedOn.set(n, tries - 1);
        return n;
      }
    }
    return undefined;
  }

  private askLevel(hw: Conn, n: number): void {
    this.backgroundBusy = true;
    void hw.scheduler
      .submit(
        txOf([{ id: 'QUERY_ACTUAL_LEVEL', address: short(n) }], 'internal', 'background check'),
        'background',
      )
      .finally(() => {
        this.backgroundBusy = false;
      });
  }

  /** Clear the divergence log. */
  clearDivergences(): void {
    this.divergences.length = 0;
    this.emit();
  }

  // -----------------------------------------------------------------------------------------------
  // Settings

  async setCeiling(arc: number, source: Source, confirmed = false): Promise<Outcome> {
    const lowering = arc < this.ceiling;
    // A rebuilt simulated unit may not have been scanned yet, so its set-up is checked too (SPEC R6.5).
    const benchMin = Math.max(
      ...(['A', 'B'] as const).map(
        (u) => this.benchSetup[u].settings.physicalMinimum ?? DEFAULT_SETTINGS.physicalMinimum,
      ),
    );
    if (lowering && arc < benchMin)
      return no(
        `A simulated driver cannot go below arc level ${String(benchMin)}. That is the lowest ceiling it can hold.`,
      );
    const results = await Promise.all(
      this.conns().map(async (c) => {
        const r = await this.runJob(c, 'ceiling', 'Ceiling', async (job, submit) =>
          lowering
            ? // lowerCeiling waits for the flash limit itself, and works its holds out again before
              // each attempt, so it takes a submit that does not retry (DALI review S5-L4).
              lowerCeiling(
                c.governor,
                arc,
                this.rawSubmitter(c, job),
                source,
                () => this.clock.now(),
                (ms) => this.wait(ms),
                this.mixUnder(c, arc),
              )
            : raiseCeiling(c.governor, arc, submit, source, confirmed),
        );
        if (r.ok && r.value.ok)
          for (const p of r.value.profiles ?? []) c.profiles.set(p.address, p);
        return r.ok ? r.value : { ok: false as const, reason: r.reason };
      }),
    );
    // Report what happened where the lights are: the active connection (security review L1).
    const conns = this.conns();
    const active = this.active();
    const i = active === undefined ? 0 : conns.indexOf(active);
    const mine = results[i] ?? results[0];
    if (mine === undefined) return no('No connection.');
    if (mine.ok) this.ceiling = arc;
    this.emit();
    if (!mine.ok) return mine;
    const failed = (mine.profiles ?? [])
      .filter((p) => !p.verified)
      .map((p) => `A${String(p.address)}`);
    if (failed.length > 0)
      return no(
        `The ceiling is now arc level ${String(arc)}, but MAX LEVEL did not take on ${failed.join(', ')}. Write the safety profile again.`,
      );
    return OK;
  }

  /**
   * What each of tape B's outputs comes down to in 5C when the ceiling is lowered. Cut one by one, the
   * brighter ones would lose more and the colour would change.
   */
  private mixUnder(conn: Conn, ceiling: number): (n: number) => number | undefined {
    return (n) => {
      const f = this.fitting(conn);
      const i = f?.outputs.indexOf(n) ?? -1;
      if (f === undefined || i < 0) return undefined;
      const { light, levels } = this.fiveNow(conn, f);
      if (levels === undefined) return undefined;
      const sum = levels.reduce((s, v) => s + arcToFraction(v), 0);
      if (light.arc <= ceiling && sum <= arcToFraction(ceiling)) return undefined;
      return levelsFor(f.order, light, ceiling).levels[i];
    };
  }

  unlock(u: Unlock, source: Source, confirmed: boolean): Outcome {
    let out: Outcome = OK;
    for (const c of this.conns()) {
      const r = c.governor.unlock(u, source, confirmed);
      if (c === this.active()) out = r;
    }
    this.emit();
    return out;
  }

  lock(u?: Unlock): void {
    for (const c of this.conns()) c.governor.lock(u);
    this.emit();
  }

  // -----------------------------------------------------------------------------------------------
  // Requests

  async request(intent: Intent, source: Source, turn: Turn = {}): Promise<RequestResult> {
    const noted: { change?: Change } = {};
    const r = await this.ask(intent, source, turn, noted);
    // The console asks again when it is told to wait, so its change still stands.
    const again = !r.ok && r.retryAt !== undefined && (source === 'console' || source === 'script');
    if (!again) this.settle(noted.change, r.ok || (r.kind ?? 'refused') !== 'refused');
    return r;
  }

  private async ask(
    intent: Intent,
    source: Source,
    turn: Turn,
    noted: { change?: Change },
  ): Promise<RequestResult> {
    const conn = this.active();
    if (conn === undefined) return { ok: false, reason: 'Hardware: disconnected.' };
    // While tape B is being looked at its outputs are not one light, but OFF for the light is for them all.
    if (intent.kind === 'commands' && intent.light === true && conn.tapeB.held) {
      const all = [...new Set([TAPE_B, ...this.heldTapeB(conn)])];
      const commands = intent.commands.flatMap((c) =>
        c.id === 'OFF' && c.address?.kind === 'short' && c.address.n === TAPE_B
          ? all.map((n) => ({ ...c, address: short(n) }))
          : [c],
      );
      intent = { ...intent, commands };
    }
    // Said here first, or a colour would be refused for what a driver in the other type lacks.
    if ('address' in intent && intent.address === TAPE_B && conn.tapeB.held) {
      // A level of 0 is a way to switch off, which always goes.
      if ((intent.kind === 'level' || intent.kind === 'apply') && intent.arc === 0) {
        const off = this.heldTapeB(conn).map((n) => ({ id: 'OFF', address: short(n) }));
        return this.request({ kind: 'commands', commands: off }, source);
      }
      return { ok: false, reason: this.whyHeld(conn) };
    }
    const reach = this.reachOf(conn, intent) ?? NOTHING;
    if (turn.line !== undefined && turn.place === undefined) {
      // One light of a typed line that names several. An OFF since the line began came after it.
      turn.line.from ??= this.asked.place;
      const off = this.ended({ ...reach, source, place: turn.line.from }, ['off']);
      if (off !== undefined) return dropped(off);
    }
    const slots = commandsOf(intent).flatMap((c) =>
      partsOf(c).length === 0 ? [] : [c.id === 'GO_TO_SCENE' ? c.value : undefined],
    );
    const change = this.noteAsked(reach, source, intent, turn.place, this.keepsLevel(slots));
    noted.change = change;
    if (turn.place !== undefined) {
      const over = this.over(change);
      if (over !== undefined) return dropped(over);
    }
    turn.place = change.place;
    switch (intent.kind) {
      case 'level':
        if (!Number.isInteger(intent.address) || intent.address < 0 || intent.address > 63)
          return { ok: false, reason: 'An address is 0 to 63.' };
        if (!levelOk(intent.arc))
          return { ok: false, reason: 'A level is an arc level from 0 to 254.' };
        this.coalescer.set(`level:${String(intent.address)}`, {
          kind: 'level',
          address: intent.address,
          arc: intent.arc,
          live: intent.live === true,
          source,
          change,
        });
        return { ok: true, answers: [], queued: true };
      case 'tc': {
        const bad =
          this.fittingAt(conn, intent.address) === undefined
            ? this.checkColour(conn, intent.address, 'tc')
            : undefined;
        if (bad !== undefined) return { ok: false, reason: bad };
        if (!Number.isInteger(intent.mirek) || intent.mirek < 1 || intent.mirek > 0xfffe)
          return { ok: false, reason: 'A colour temperature is 1 to 65534 mirek.' };
        this.coalescer.set(`tc:${String(intent.address)}`, {
          kind: 'tc',
          address: intent.address,
          mirek: intent.mirek,
          source,
          change,
        });
        return { ok: true, answers: [], queued: true };
      }
      case 'rgbwaf': {
        const bad =
          (this.fittingAt(conn, intent.address) === undefined
            ? this.checkColour(conn, intent.address, 'rgbwaf')
            : undefined) ?? checkChannels(intent.channels);
        if (bad !== undefined) return { ok: false, reason: bad };
        this.coalescer.set(`rgbwaf:${String(intent.address)}`, {
          kind: 'rgbwaf',
          address: intent.address,
          channels: intent.channels,
          source,
          change,
        });
        return { ok: true, answers: [], queued: true };
      }
      case 'apply': {
        // Tape B in 5C makes more turns for one look than one driver does, so a look for either tape can
        // be held at a pace a person reaches. The console waits by itself, and says so.
        const waits = source === 'ui' && this.fitting(conn) !== undefined;
        const go = () => this.apply(conn, intent, source, change);
        return waits ? this.whenAllowed(conn, change, go) : go();
      }
      case 'raw': {
        const frame: Frame = { a: intent.a & 0xff, b: intent.b & 0xff };
        const s = decodeSpec(frame);
        if (s?.id === 'RESET') return { ok: false, reason: RESET_ALONE };
        const f: TxFrame = {
          frame,
          sendTwice: s?.sendTwice ?? false,
          expectReply: (s?.reply ?? 'none') !== 'none',
        };
        const tx: Transaction = { frames: [f], source, label: `raw ${frameText(frame)}` };
        const cmd = decode(frame);
        const cmds = cmd === undefined ? [] : [cmd];
        return fromTx(await this.inOrder(conn, tx, cmds, change));
      }
      case 'commands': {
        if (intent.commands.some((c) => c.id === 'RESET'))
          return { ok: false, reason: RESET_ALONE };
        for (const c of intent.commands) {
          try {
            spec(c.id);
          } catch {
            return { ok: false, reason: `Unknown command ${c.id}.` };
          }
        }
        const label = intent.label ?? intent.commands.map(commandText).join(', ');
        const f = intent.light === true ? this.fitting(conn) : undefined;
        // A command to all is worked out light by light, so the lights have to be known.
        // OFF is the same for every light, so it goes at any time.
        const wide = intent.commands.some(
          (c) => c.address !== undefined && c.address.kind !== 'short' && c.id !== 'OFF',
        );
        if (f !== undefined && wide && !conn.scanned)
          return {
            ok: false,
            reason: this.inventoryRunning(conn)
              ? 'The drivers are still being read. Try again in a moment.'
              : 'The drivers have not all been read. Choose Scan again on the Devices page.',
          };
        if (f !== undefined && reach.off && intent.commands.every((c) => c.id === 'OFF'))
          return this.offAhead(conn, f, intent.commands, reach.lights, source, label);
        if (f !== undefined) {
          const go = async (): Promise<RequestResult> => {
            const left = this.standing(conn, change, intent.commands, [f.address]);
            if (left?.length === 0) return dropped(OVER_TEXT.newer);
            const o = this.forOutputs(conn, f, left ?? intent.commands);
            if (o.commands.length === 0) {
              // Near the bottom a step can be too small to move any output. It still counts, or the
              // next one would start from the same place and the light would never leave it.
              if (o.light !== undefined && o.levels !== undefined)
                this.keepAsked(conn, o.light, o.levels);
              return { ok: true, answers: [] };
            }
            const tx = txOf(o.commands, source, label);
            return o.light === undefined || o.levels === undefined
              ? fromTx(await this.queue(conn, tx, change))
              : this.sendFive(conn, { light: o.light, levels: o.levels }, () =>
                  this.queue(conn, tx, change),
                );
          };
          // Only what reaches tape B waits its turn. For tape A alone it would go over a newer change.
          return reach.sets.length > 0 && !touches(reach.lights, TAPE_B)
            ? go()
            : this.inTurnFor<RequestResult>(conn, change, dropped, go);
        }
        let tx: Transaction;
        try {
          tx = txOf(intent.commands, source, label);
        } catch (e) {
          return { ok: false, reason: e instanceof Error ? e.message : String(e) };
        }
        return fromTx(await this.inOrder(conn, tx, intent.commands, change));
      }
    }
  }

  private whyHeld(conn: Conn): string {
    return conn.tapeB.state === 'checking'
      ? 'Tape B’s driver is being checked. Try again in a few seconds.'
      : `Tape B is left alone until its driver is in ${this.tapeB}. The Devices page says what to do.`;
  }

  /** Switch lights off now, with tape B in 5C. It keeps the colour it was in for when it is on again. */
  private async offAhead(
    conn: Conn,
    f: Fitting,
    commands: readonly Command[],
    lights: Lights,
    source: Source,
    label: string,
  ): Promise<RequestResult> {
    const tx = txOf(this.forOutputs(conn, f, commands).commands, source, label);
    if (!touches(lights, TAPE_B)) return fromTx(await conn.scheduler.submit(tx));
    return this.ahead(conn, async () => {
      const r = fromTx(await conn.scheduler.submit(tx));
      // Its colour is taken now, not when this was asked for: a look may have been on its way.
      const now = this.fiveNow(conn, f);
      if (r.ok && now.light.arc === 0 && now.levels !== undefined)
        this.keepAsked(conn, now.light, now.levels);
      return r;
    });
  }

  /** Send a look to one light, in one transaction. */
  private async apply(
    conn: Conn,
    intent: Extract<Intent, { kind: 'apply' }>,
    source: Source,
    change: Change,
  ): Promise<RequestResult> {
    const f = this.fittingAt(conn, intent.address);
    if (f !== undefined)
      return this.inTurnFor<RequestResult>(conn, change, dropped, async () => {
        const b = this.buildApply(conn, f, intent);
        if (typeof b === 'string') return { ok: false, reason: b };
        if (b.commands.length === 0) {
          if (b.light.arc > 0) return { ok: false, reason: 'Nothing to apply.' };
          this.keepAsked(conn, b.light, b.levels);
          return {
            ok: true,
            answers: [],
            shown: 'The light is off. It keeps this colour for when it is on.',
          };
        }
        return this.sendFive(conn, b, () =>
          this.queue(conn, eitherWay(b.commands, source, 'apply'), change),
        );
      });
    const cmds = this.compileApply(conn, intent);
    if (typeof cmds === 'string') return { ok: false, reason: cmds };
    if (cmds.length === 0) return { ok: false, reason: 'Nothing to apply.' };
    const r = fromTx(await this.queue(conn, txOf(cmds, source, 'apply'), change));
    if (!r.ok || intent.channels === undefined) return r;
    if (this.near(conn, intent.address, intent.channels)) return { ...r, shown: NEAR_SENT };
    return intent.arc === undefined && this.partWhite(conn, intent.address, intent.channels)
      ? { ...r, shown: WHITE_SENT }
      : r;
  }

  /**
   * Try a look again at the time the flash limit gives, so that it comes a little late and is not lost.
   * A newer change to its light, a stop or a panic ends the wait.
   */
  private async whenAllowed(
    conn: Conn,
    change: Change,
    go: () => Promise<RequestResult>,
  ): Promise<RequestResult> {
    let giveUpAt: number | undefined;
    for (;;) {
      const r = await go();
      if (r.ok || r.retryAt === undefined) return r;
      // From the first answer: before it, the look was only waiting for others to go.
      giveUpAt ??= this.clock.now() + APPLY_PATIENCE_MS;
      if (r.retryAt > giveUpAt) return r;
      await this.wait(Math.max(1, r.retryAt - this.clock.now()));
      const over = this.over(change);
      if (over !== undefined) return dropped(over);
      if (conn.tapeB.held && touches(change.lights, TAPE_B))
        return { ok: false, reason: this.whyHeld(conn) };
    }
  }

  /** Why a change that waited is given up, or undefined when it still stands. */
  private over(c: Change): string | undefined {
    const over = this.asked.since(this.known(c));
    return over === undefined ? undefined : OVER_TEXT[over];
  }

  /**
   * As `over`, for a change that only waits for those before it. A newer one goes after it, so only a
   * light that was switched off ends it, or a stop.
   */
  private ended(c: Change, by: readonly Over[] = ['off', 'stopped']): string | undefined {
    const over = this.asked.since(this.known(c));
    return over !== undefined && by.includes(over) ? OVER_TEXT[over] : undefined;
  }

  /** The lights an address reaches. Tape B in 5C is one light, by whichever of its addresses. */
  private lightsOf(conn: Conn, a: Address): Lights {
    if (a.kind === 'short') return [this.lightAt(a.n)];
    if (a.kind === 'unaddressed') return [];
    if (a.kind === 'broadcast' || !conn.scanned) return 'all';
    const own = a.n === TAPE_B_GROUP && this.tapeB === '5C';
    return this.deviceViews()
      .filter(
        (d) =>
          d.groups === undefined || (d.groups & (1 << a.n)) !== 0 || (own && d.address === TAPE_B),
      )
      .map((d) => d.address);
  }

  /**
   * Whether a light is in a group for certain. One whose groups were not read may be, which matters for
   * what a change can reach. Sent to by its own address, it would hear what the group's frame may not
   * have been for.
   */
  private surelyIn(n: number, a: Address): boolean {
    if (a.kind !== 'group' || (a.n === TAPE_B_GROUP && this.tapeB === '5C' && n === TAPE_B))
      return true;
    const groups = this.deviceViews().find((d) => d.address === n)?.groups;
    return groups !== undefined && (groups & (1 << a.n)) !== 0;
  }

  private lightAt(n: number): number {
    return this.tapeB === '5C' && TAPE_B_ADDRESSES.includes(n) ? TAPE_B : n;
  }

  /** What an intent does to the light, or undefined when it does nothing to it, as a query or a fade. */
  private reachOf(conn: Conn, i: Intent): Reach | undefined {
    if ('address' in i) {
      const lights = [this.lightAt(i.address)];
      const colour =
        i.kind === 'tc' ||
        i.kind === 'rgbwaf' ||
        (i.kind === 'apply' && (i.mirek !== undefined || i.channels !== undefined));
      const level = i.kind === 'level' || (i.kind === 'apply' && i.arc !== undefined);
      if (level && !levelOk(i.arc ?? 0)) return undefined;
      if (!level && !colour) return undefined;
      const sets = level && colour ? BOTH : level ? LEVEL : COLOUR;
      return { lights, sets, off: level && i.arc === 0 };
    }
    const cmds = commandsOf(i);
    const moves = cmds.flatMap((c) =>
      c.address === undefined || !LIGHT_CHANGING.has(c.id) ? [] : [{ c, a: c.address }],
    );
    if (moves.length === 0) return undefined;
    const lights = moves.map((m) => this.lightsOf(conn, m.a));
    return {
      lights: lights.some((x) => x === 'all')
        ? 'all'
        : [...new Set(lights.flatMap((x) => (x === 'all' ? [] : x)))],
      sets: [...new Set(cmds.flatMap(partsOf))],
      off: moves.every((m) => isOff(m.c)),
    };
  }

  /**
   * Note that a change was asked for, so one that waits gives way to it. A control's value that waits to
   * set the same thing on its lights is dropped now, or it would go after this and undo it. A colour is
   * kept when its light is only switched off. `again` is the place of one that is being tried again.
   * `keeps` says whether a light's level stays as it is, as with a scene that has none for it.
   */
  private noteAsked(
    reach: Reach,
    source: Source,
    intent?: Intent,
    again?: number,
    keeps: (light: number) => boolean = () => false,
  ): Change {
    const { lights, sets, off } = reach;
    if (again !== undefined || sets.length === 0)
      return { ...reach, source, place: again ?? this.asked.place };
    const own =
      intent === undefined || !('address' in intent)
        ? undefined
        : `${intent.kind}:${String(intent.address)}`;
    // A step works from where the light is, so it does not take the place of a slider's last value.
    const step = intent !== undefined && isStep(intent);
    const { lights: each } = this.known({ ...reach, source, place: 0 });
    const place = this.asked.note(
      reach,
      true,
      step
        ? { level: [], colour: [] }
        : { level: each === 'all' ? each : each.filter((n) => !keeps(n)), colour: each },
      step ? dimsOf(intent) : undefined,
    );
    const control = intent !== undefined && CONTROL_KINDS.has(intent.kind);
    const change = { ...reach, source, place, ...(control ? { control } : {}) };
    if (step) return change;
    const starts = sets.flatMap((part) => CONTROLS[part]);
    const ended = this.coalescer.drop((key) => {
      const [kind = '', n] = key.split(':');
      const light = this.lightAt(Number(n));
      if (key === own || !starts.includes(kind) || !touches(lights, light)) return false;
      return kind !== 'level' || !keeps(light);
    });
    this.giveUp(
      ended.map(([key]) => key),
      off ? 'off' : 'newer',
    );
    for (const [key, v] of ended) if (v !== undefined) this.gaveWay.set(key, v);
    return change;
  }

  /** Whether scenes leave a light's level as it is: each of these slots holds none for it. */
  private keepsLevel(slots: readonly (number | undefined)[]): (light: number) => boolean {
    if (slots.length === 0 || slots.includes(undefined)) return () => false;
    const views = this.deviceViews();
    return (n) => {
      const own = views.find((d) => d.address === n)?.scenes;
      return slots.every((s) => s !== undefined && own?.[s] === NO_LEVEL);
    };
  }

  /**
   * The answer to a change has come. One that was refused did not happen: what waited and gave way to it
   * stands again, unless something newer has come. That can be another that is refused later, so each
   * refusal looks again.
   */
  private settle(c: Change | undefined, happened: boolean): void {
    if (c === undefined || c.sets.length === 0) return;
    if (happened) {
      this.asked.settle(c.place);
      return;
    }
    this.asked.undo(c.place);
    for (const [key, v] of this.gaveWay) {
      if (this.coalescer.has(key) || this.asked.outdated(v.change)) continue;
      this.gaveWay.delete(key);
      this.givenUp.delete(key);
      this.coalescer.set(key, v);
    }
  }

  /**
   * Say that the values of some controls were given up, where the page says that they wait. One that is
   * on its way may yet be held, so why it is not tried again is kept for then.
   */
  private giveUp(keys: readonly string[], why: Over): void {
    for (const key of keys) {
      this.givenUp.set(key, { place: this.asked.place, why });
      if (this.feedback.get(key)?.state === 'waiting') this.notSent(key, OVER_TEXT[why]);
    }
  }

  private notSent(key: string, why: string): void {
    this.setFeedback(key, this.clock.now(), 'refused', `Not sent. ${why}`);
  }

  /** Send a change to tape B's five outputs, and keep what was asked for once it has gone. */
  private async sendFive(
    conn: Conn,
    b: Pick<Built, 'light' | 'levels' | 'note'>,
    submit: () => Promise<TxResult>,
  ): Promise<RequestResult> {
    const r = fromTx(await submit());
    if (!r.ok) return r;
    this.keepAsked(conn, b.light, b.levels);
    return b.note === undefined || r.note !== undefined ? r : { ...r, note: b.note };
  }

  /** True when a mix of white and colour goes to gear that lights one side at a time. */
  private near(conn: Conn, address: number, channels: Channels | undefined): boolean {
    return (
      channels !== undefined &&
      oneSided(conn.facts.get(address)) &&
      onOneSide({ arc: 0, colour: { kind: 'rgbwaf', channels } }).near
    );
  }

  /** True when whites below full go to gear that has one level for both, so they are not dimmed. */
  private partWhite(conn: Conn, address: number, channels: Channels): boolean {
    if (!oneSided(conn.facts.get(address))) return false;
    const s = onOneSide({ arc: 254, colour: { kind: 'rgbwaf', channels } });
    return s.colour.kind === 'tc' && s.arc < 254;
  }

  /** SPEC D2: drive each address the way it reports it can be driven. */
  private checkColour(conn: Conn, address: number, drive: 'tc' | 'rgbwaf'): string | undefined {
    if (!Number.isInteger(address) || address < 0 || address > 63) return 'An address is 0 to 63.';
    const facts = conn.facts.get(address);
    if (facts === undefined) return `A${String(address)} has not been read yet.`;
    if (!takes(facts, drive))
      return drive === 'tc'
        ? `A${String(address)} does not report colour temperature control.`
        : `A${String(address)} does not report RGBWAF channels.`;
    return undefined;
  }

  private compileApply(conn: Conn, i: Extract<Intent, { kind: 'apply' }>): Command[] | string {
    const n = i.address;
    if (!Number.isInteger(n) || n < 0 || n > 63) return 'An address is 0 to 63.';
    const a = short(n);
    const cmds: Command[] = [];
    if (i.fade !== undefined) {
      const bad = fadeProblem(i.fade);
      if (bad !== undefined) return bad;
      cmds.push(...fadeCommands(a, i.fade));
    }
    // White and colour together, on gear that lights one or the other: the nearest it has.
    if (
      i.channels !== undefined &&
      oneSided(conn.facts.get(n)) &&
      checkChannels(i.channels) === undefined
    ) {
      const { channels, ...rest } = i;
      const s = onOneSide({ arc: i.arc ?? 0, colour: { kind: 'rgbwaf', channels } });
      i = {
        ...rest,
        ...(i.arc === undefined ? {} : { arc: s.arc }),
        ...(s.colour.kind === 'tc' ? { mirek: s.colour.mirek } : {}),
        ...(s.colour.kind === 'rgbwaf' ? { channels: s.colour.channels } : {}),
      };
    }
    if (i.mirek !== undefined && i.channels !== undefined)
      return 'Apply a colour temperature or channels, not both.';
    // The DAPC brings a loaded colour in only if the gear reports automatic activation (gear features
    // bit 0, dali.md section 11). Otherwise, or if it was not read, ACTIVATE is sent as well: before
    // the level when the light is off or getting brighter, so the new colour starts at the dimmer
    // end, and after it when the light is getting dimmer. The light between the two is then never
    // brighter than at the start or the end (DALI review S5-D3).
    const auto = ((conn.facts.get(n)?.gearFeatures ?? 0) & 1) === 1;
    const present = conn.governor.shadow.byShortAddress(n)?.gear.levelAt(this.clock.now()) ?? 0;
    const colourFirst = i.arc === undefined || present <= 0 || i.arc >= present;
    const activate = i.arc === undefined || (!auto && colourFirst);
    const activateAfter = i.arc !== undefined && !auto && !colourFirst;
    if (i.mirek !== undefined) {
      const bad = this.checkColour(conn, n, 'tc');
      if (bad !== undefined) return bad;
      if (!Number.isInteger(i.mirek) || i.mirek < 1 || i.mirek > 0xfffe)
        return 'A colour temperature is 1 to 65534 mirek.';
      cmds.push(...tcCommands(a, i.mirek, activate));
    }
    if (i.channels !== undefined) {
      const bad = this.checkColour(conn, n, 'rgbwaf') ?? checkChannels(i.channels);
      if (bad !== undefined) return bad;
      cmds.push(...rgbwafCommands(a, i.channels, activate, channelsOf(conn.facts.get(n))));
    }
    if (i.arc !== undefined) {
      if (!Number.isInteger(i.arc) || i.arc < 0 || i.arc > 254)
        return 'A level is an arc level from 0 to 254.';
      cmds.push({ id: 'DAPC', address: a, value: i.arc });
      if (activateAfter && (i.mirek !== undefined || i.channels !== undefined))
        cmds.push({ id: 'DT8_ACTIVATE', address: a });
    }
    return cmds;
  }

  /**
   * Whether a light was dimmed past a slider's level before that level went: down to below it, or up to
   * above it. It would go out behind the steps, and the light would jump back. A level further on the way
   * the light is dimmed goes, and so does one behind steps of one level.
   */
  private passed(v: LiveValue, at: number | undefined): boolean {
    if (v.kind !== 'level' || at === undefined) return false;
    const way = this.asked.dimmed(v.change, this.lightAt(v.address));
    return way === 'down' ? v.arc > at : way === 'up' && v.arc < at;
  }

  private async sendLive(key: string, v: LiveValue): Promise<CoalescedResult> {
    const conn = this.active();
    if (conn === undefined) return { ok: false };
    const gone = (reason: string): CoalescedResult => {
      this.notSent(key, reason);
      return { ok: false };
    };
    const f = this.fittingAt(conn, v.address);
    if (f !== undefined) {
      return this.inTurnFor(conn, v.change, gone, () =>
        this.passed(v, this.fiveNow(conn, f).light.arc)
          ? Promise.resolve(gone(OVER_TEXT.newer))
          : this.sendLiveFive(conn, f, key, v),
      );
    }
    const a = short(v.address);
    if (v.change.off && v.address === TAPE_B && conn.tapeB.held) {
      // Let go at off as its driver began to be looked at: its outputs are not one light for now.
      const off = this.heldTapeB(conn).map((n) => ({ id: 'OFF', address: short(n) }) as const);
      const tx = txOf(off, v.source, 'level');
      return this.liveResult(key, v, await this.queue(conn, tx, v.change));
    }
    const now = this.clock.now();
    let cmds: Command[];
    let label: string;
    switch (v.kind) {
      case 'level':
        cmds = [];
        // A moving control keeps a DAPC sequence going: the gear fades over 200 ms between them.
        // The time is taken when the last DAPC finished, which is later than the gear heard it, so a
        // margin keeps a sequence going only while it surely is (DALI review S5-D4).
        if (
          v.live &&
          now - (this.lastLiveDapc.get(v.address) ?? -Infinity) >
            DAPC_SEQUENCE_MS - SEQUENCE_MARGIN_MS
        )
          cmds.push({ id: 'ENABLE_DAPC_SEQUENCE', address: a });
        cmds.push({ id: 'DAPC', address: a, value: v.arc });
        label = 'level';
        break;
      case 'tc':
        cmds = tcCommands(a, v.mirek, true);
        label = 'colour temperature';
        break;
      case 'rgbwaf':
        {
          const facts = conn.facts.get(v.address);
          const s = oneSided(facts)
            ? onOneSide({ arc: 0, colour: { kind: 'rgbwaf', channels: v.channels } }).colour
            : undefined;
          cmds =
            s?.kind === 'tc'
              ? tcCommands(a, s.mirek, true)
              : rgbwafCommands(
                  a,
                  s?.kind === 'rgbwaf' ? s.channels : v.channels,
                  true,
                  channelsOf(facts),
                );
        }
        label = 'colour';
        break;
    }
    const past = () => this.passed(v, conn.governor.heading(v.address));
    const r = await this.queue(conn, txOf(cmds, v.source, label), v.change, past);
    const at = this.clock.now();
    if (r.kind === 'done' && v.kind === 'level') {
      if (v.live) this.lastLiveDapc.set(v.address, at);
      else this.lastLiveDapc.delete(v.address);
    }
    const near = v.kind === 'rgbwaf' && this.near(conn, v.address, v.channels);
    return this.liveResult(key, v, r, near ? NEAR_SENT : undefined);
  }

  /** Say what became of a live control's newest value. */
  private liveResult(key: string, v: LiveValue, r: TxResult, shown?: string): CoalescedResult {
    const at = this.clock.now();
    if (r.kind === 'done') {
      const sent = r.tx.frames.map((f) => decode(f.frame)).filter((c) => c?.id === 'DAPC');
      const what =
        v.kind === 'level'
          ? `level ${String((sent.length === 1 ? sent[0]?.value : undefined) ?? v.arc)}`
          : v.kind === 'tc'
            ? `${String(v.mirek)} mirek`
            : `channels ${v.channels.join(' ')}`;
      const note = r.note !== undefined && r.note !== '' ? r.note : undefined;
      this.setFeedback(
        key,
        at,
        note === undefined ? 'sent' : 'clamped',
        [`Sent ${what}.`, note, shown].filter((x) => x !== undefined).join(' '),
      );
      return { ok: true };
    }
    const given = this.givenUp.get(key);
    if (r.kind === 'dropped') this.notSent(key, r.reason);
    else if (r.kind === 'refused' && r.retryAt !== undefined) {
      if (given === undefined || given.place < v.change.place) {
        this.setFeedback(key, at, 'waiting', `Waiting: ${r.reason}`);
        return { ok: false, retryAt: r.retryAt };
      }
      this.notSent(key, OVER_TEXT[given.why]);
    } else this.setFeedback(key, at, 'refused', `Refused: ${r.reason}`);
    return { ok: false };
  }

  /**
   * A live control on tape B in 5C: only the outputs that change are sent. While a colour control moves,
   * its colours go as a DAPC sequence where the bus is fast enough, so that one output fades up as
   * another fades down. A single choice goes as it is, and so does any with a fade that a person set.
   */
  private async sendLiveFive(
    conn: Conn,
    f: Fitting,
    key: string,
    v: LiveValue,
  ): Promise<CoalescedResult> {
    const ask: Ask =
      v.kind === 'level'
        ? { arc: v.arc }
        : {
            colour:
              v.kind === 'tc'
                ? { kind: 'tc', mirek: v.mirek }
                : { kind: 'rgbwaf', channels: v.channels },
          };
    const b = buildFive(f, this.fiveNow(conn, f), ask, this.ceiling);
    if (b.commands.length === 0) {
      this.keepAsked(conn, b.light, b.levels);
      this.setFeedback(
        key,
        this.clock.now(),
        b.note === undefined ? 'sent' : 'clamped',
        b.note ?? (b.light.arc > 0 ? 'It is there already.' : 'Kept for when the light is on.'),
      );
      return { ok: true };
    }
    let tx: Transaction;
    if (v.kind === 'level')
      tx = txOf(v.live ? this.smoothly(conn, f, b.commands) : b.commands, v.source, 'tape B');
    else {
      const now = this.clock.now();
      const moving = now - this.lastColourFive < MOVING_MS && !this.fades(conn, f);
      this.lastColourFive = now;
      const inOne = moving ? this.inSequence(conn, f, b.commands) : undefined;
      tx = eitherWay(inOne ?? b.commands, v.source, 'tape B');
    }
    const r = await this.queue(conn, tx, v.change);
    if (r.kind === 'done') this.keepAsked(conn, b.light, b.levels);
    return this.liveResult(key, v, r, b.note);
  }

  /**
   * A moving level on five outputs. Where the bus carries them all in the 200 ms a DAPC sequence
   * allows, each output fades between them. Where it does not, as through the hasseb, a fade left on
   * the outputs would drag behind the control, so it is taken off first.
   */
  private smoothly(conn: Conn, f: Fitting, cmds: Command[]): Command[] {
    return this.inSequence(conn, f, cmds) ?? this.unfaded(conn, f, cmds);
  }

  /** The commands in a DAPC sequence, or undefined where the bus is too slow for one. */
  private inSequence(conn: Conn, f: Fitting, cmds: Command[]): Command[] | undefined {
    if (f.group === undefined) return undefined;
    const all: Command[] = [{ id: 'ENABLE_DAPC_SEQUENCE', address: group(f.group) }, ...cmds];
    const end = planFrames(framesForAll(all), 0, conn.governor.timing).at(-1)?.end ?? Infinity;
    return end <= DAPC_SEQUENCE_MS ? all : undefined;
  }

  /** Changes to tape B's outputs, with a fade that is set on any of them taken off first. */
  private unfaded(conn: Conn, f: Fitting, cmds: Command[]): Command[] {
    return this.fades(conn, f)
      ? [...fittingFade(f, { kind: 'extended', value: 0 }), ...cmds]
      : cmds;
  }

  /** True when any of tape B's outputs has a fade set. */
  private fades(conn: Conn, f: Fitting): boolean {
    return f.outputs.some((n) => {
      const g = conn.governor.shadow.byShortAddress(n)?.gear.snapshot();
      return g !== undefined && (g.fadeTime > 0 || g.extendedFade > 0);
    });
  }

  private setFeedback(
    key: string,
    at: number,
    state: ControlFeedback['state'],
    text: string,
  ): void {
    this.feedback.set(key, { key, at, state, text });
    this.emitSoon();
  }

  /**
   * Set up the simulated bench again (SPEC R1.6): each unit is rebuilt with its new profile and
   * starts off, the simulator's governor starts afresh, and the bench is scanned and given its
   * profile again. Nothing here reaches the hardware connection.
   */
  async setBench(setup: Partial<Record<BenchUnit, UnitSetup>>, source: Source): Promise<Outcome> {
    if (!isPerson(source)) return no('Only a person changes the simulator settings.');
    if (setup.A === undefined && setup.B === undefined) return no('Nothing to change.');
    // One rebuild at a time, so one cannot end the other's hold (DALI review S5-D15).
    if (this.rebuilding)
      return no('The simulated bench is being rebuilt. Try again when it is done.');
    const units = (['A', 'B'] as const).filter((u) => setup[u] !== undefined);
    const tooHigh = (): Outcome | undefined => {
      for (const u of units) {
        const min = setup[u]?.settings.physicalMinimum ?? DEFAULT_SETTINGS.physicalMinimum;
        if (min > this.ceiling)
          return no(
            `Unit ${u} could not go as low as the ceiling (arc ${String(this.ceiling)}) with a physical minimum of ${String(min)}. Lower the physical minimum, or raise the ceiling to at least arc ${String(min)} first.`,
          );
      }
      return undefined;
    };
    const early = tooHigh();
    if (early !== undefined) return early;
    const ids = units.flatMap((u) => this.sim.unitsOf(u).map((x) => x.id));
    return this.rebuild(ids, tooHigh, source, (now) => {
      for (const unit of units) {
        const next = setup[unit];
        if (next === undefined) continue;
        const base = this.sim.unitsOf(unit)[0]?.gear.shortAddress ?? BENCH_ADDRESS[unit];
        if (unit === 'B') this.buildB(next, now, base);
        else
          this.sim.replaceDriver(
            unit,
            driverUnits({ unit, lightType: 'C2', setup: next, base, at: now }),
          );
        this.benchSetup = { ...this.benchSetup, [unit]: next };
      }
    });
  }

  /**
   * Add, change or take away the simulated drivers beyond the bench's two (SPEC R14.2, ADR 0020).
   * The list given is the whole list. A driver that goes is turned off first, as in `setBench`.
   */
  async setExtras(extras: readonly ExtraUnit[], source: Source): Promise<Outcome> {
    if (!isPerson(source)) return no('Only a person changes the simulated drivers.');
    if (this.rebuilding)
      return no('The simulated bench is being rebuilt. Try again when it is done.');
    const clash = extraClash(extras, this.tapeB);
    if (clash !== undefined)
      return no(
        `Tape B is in 5C and takes addresses 1 to 5, so A${String(clash.address)} is not free. Choose one from 6 up.`,
      );
    const same = (a: ExtraUnit, b: ExtraUnit) =>
      a.address === b.address && a.lightType === b.lightType;
    const going = this.extras.filter((e) => !extras.some((n) => same(e, n)));
    const coming = extras.filter((n) => !this.extras.some((e) => same(e, n)));
    if (going.length === 0 && coming.length === 0) return no('Nothing to change.');
    const ids = going.map((e) => extraId(e.address));
    // Against where every unit that stays is now: commissioning can have moved any of them.
    const taken = this.sim.all.find(
      (u) => !ids.includes(u.id) && coming.some((n) => n.address === u.gear.shortAddress),
    );
    if (taken !== undefined)
      return no(
        `A driver is at A${String(taken.gear.shortAddress)} already. Choose another address.`,
      );
    return this.rebuild(
      ids,
      () => undefined,
      source,
      (now) => {
        this.sim.remove((u) => ids.includes(u.id));
        for (const n of coming) this.sim.add(extraUnit(n, now));
        this.extras = [...extras];
      },
    );
  }

  /**
   * The shared rebuild: turn the named units off through the governor, make the change, then scan and
   * write the profile again. The units being changed take nothing but OFF meanwhile. The other lights
   * carry on.
   */
  private async rebuild(
    units: readonly string[],
    recheck: () => Outcome | undefined,
    source: Source,
    apply: (now: number) => void,
  ): Promise<Outcome> {
    if (this.target === 'simulator') this.stopRunners('The simulator settings changed.');
    this.rebuilding = true;
    const governor = this.simConn.governor;
    const addresses = units
      .map((u) => this.sim.unit(u)?.gear.shortAddress)
      .filter((n): n is number => typeof n === 'number');
    governor.holdAddresses(addresses, 'the simulated bench is being rebuilt', REBUILD_RETRY_MS);
    // Any way out of the OFF job, a thrown error included, ends the hold.
    const release = () => {
      this.rebuilding = false;
      governor.releaseAddresses(addresses);
    };
    let off: Awaited<ReturnType<typeof this.runJob<void>>>;
    try {
      off = await this.runJob(
        this.simConn,
        'settings',
        'Simulator settings',
        async (_job, submit) => {
          for (const u of units) {
            const g = this.sim.unit(u)?.gear;
            const n = g?.shortAddress;
            if (g === undefined || n === null || n === undefined) continue;
            if (g.finalLevel() <= 0 && g.levelAt(this.clock.now()) <= 0) continue;
            await send(
              submit,
              [{ id: 'OFF', address: short(n) }],
              source,
              'off before the rebuild',
            );
          }
        },
      );
    } catch (e) {
      release();
      throw e;
    }
    const lit = units.filter((u) => {
      const g = this.sim.unit(u)?.gear;
      return g !== undefined && (g.finalLevel() > 0 || g.levelAt(this.clock.now()) > 0);
    });
    if (!off.ok || lit.length > 0) {
      release();
      return no(
        `The simulated units could not be turned off first: ${off.ok ? `unit ${lit.join(', ')} is still lit` : off.reason}`,
      );
    }
    // The ceiling may have been lowered while the units were turned off (DALI review S5-D14).
    const late = recheck();
    if (late !== undefined) {
      release();
      return late;
    }
    const now = this.clock.now();
    apply(now);
    release();
    this.lastLiveDapc.clear();
    this.simConn.facts.clear();
    this.simConn.profiles.clear();
    if (this.target === 'simulator') this.feedback.clear();
    this.emit();
    void this.inventory(this.simConn);
    return OK;
  }

  // -----------------------------------------------------------------------------------------------
  // Commissioning and the hardware check

  /** SPEC D3: behind the `reset` unlock and a typed confirmation, from a person only. */
  async commission(source: Source, typed: string): Promise<Outcome> {
    if (!isPerson(source)) return no('Only a person can commission drivers.');
    const conn = this.active();
    if (conn === undefined) return no('Hardware: disconnected.');
    if (this.tapeB === '5C')
      return no(
        'Tape B is set to 5C. Commissioning gives addresses in a random order, and its five outputs need five in a row. Set the address at the driver’s buttons.',
      );
    if (!conn.governor.isUnlocked('reset')) return no('Commissioning needs the reset unlock.');
    if (typed !== 'commission') return no('Type "commission" to confirm.');
    this.stopRunsFor('Commissioning started.');
    this.stopConsoleFor('Commissioning started.');
    const r = await this.runJob(conn, 'commission', 'Commissioning', async (job, submit) => {
      const result = await commission({
        submit,
        source,
        used: new Set(conn.found),
        wait: (ms) => this.wait(ms),
        stopped: () => job.aborted,
      });
      this.lastCommission = result;
      // New addresses: scan, write the profile and read everything again (SPEC S1.1).
      await this.inventoryIn(conn, job, submit);
      return result;
    });
    await this.holdUnlessSetUp(conn, !this.latched);
    return r.ok ? OK : no(r.reason);
  }

  /**
   * Run or record one step of the hardware check. Manual steps record the note. Confirm steps need
   * `confirmed` and, where named, the unlock.
   */
  async runCheck(
    id: string,
    source: Source,
    opts: { readonly confirmed?: boolean; readonly note?: string; readonly skip?: boolean } = {},
  ): Promise<Outcome> {
    if (!isPerson(source)) return no('Only a person runs the hardware check.');
    const step = checkStep(id);
    if (step === undefined) return no('There is no such step.');
    const conn = this.active();
    if (conn === undefined) return no('Hardware: disconnected.');
    const note = opts.note?.slice(0, 2000);
    const record = (r: Omit<CheckResult, 'id' | 'at'>) => {
      this.checkResults.push({ id, at: this.clock.now(), ...r });
      this.emit();
    };
    if (opts.skip === true) {
      record({ status: 'skipped', ...(note === undefined ? {} : { note }) });
      return OK;
    }
    if (step.kind === 'manual' || step.run === undefined) {
      record({ status: 'recorded', ...(note === undefined ? {} : { note }) });
      return OK;
    }
    if (step.kind === 'confirm' && opts.confirmed !== true)
      return no('This step needs a confirmation.');
    if (step.unlock !== undefined && !conn.governor.isUnlocked(step.unlock))
      return no(`This step needs the ${step.unlock} unlock.`);
    const run = step.run;
    this.stopRunsFor('A hardware check step started.');
    this.stopConsoleFor('A hardware check step started.');
    const r = await this.runJob(conn, 'check', step.title, async (_job, submit) => {
      const ctx: CheckContext = {
        submit,
        governor: conn.governor,
        addresses: conn.found,
        source,
        wait: (ms) => this.wait(ms),
        now: () => this.clock.now(),
        applyProfile: async (n) => {
          const p = await applySafetyProfile(n, conn.governor, submit);
          conn.profiles.set(n, p);
          return p;
        },
        panic: () => this.panic(),
        whenStarted: (match) => {
          let l: ((f: TxFrame, c: Conn | undefined) => void) | undefined;
          const started = new Promise<void>((resolve) => {
            const listener = (f: TxFrame, c: Conn | undefined) => {
              if (c !== conn || !match(f)) return;
              this.startListeners.delete(listener);
              resolve();
            };
            l = listener;
            this.startListeners.add(listener);
          });
          return {
            started,
            cancel: () => {
              if (l !== undefined) this.startListeners.delete(l);
            },
          };
        },
      };
      return run(ctx);
    });
    if (r.ok) record({ status: 'done', values: r.value, ...(note === undefined ? {} : { note }) });
    else record({ status: 'failed', error: r.reason, ...(note === undefined ? {} : { note }) });
    return r.ok ? OK : no(r.reason);
  }

  /** The hardware check's results as JSON for Stage 12. */
  checkReportText(): string {
    const info = this.hardware?.info();
    return checkReport(this.checkResults, {
      target: this.target,
      ...(info === undefined
        ? {}
        : { firmware: `${String(info.fwMajor)}.${String(info.fwMinor)}` }),
      steps: CHECK_STEPS.length,
    });
  }

  clearCheck(): void {
    this.checkResults = [];
    this.emit();
  }

  // -----------------------------------------------------------------------------------------------
  // The console and scripts (SPEC sections 6 and 7, ADR 0014)

  private say(l: ConsoleLine): void {
    this.consoleOut.push({ ...l, seq: ++this.consoleSeq });
    if (this.consoleOut.length > CONSOLE_LINES) this.consoleOut.shift();
    this.emitSoon();
  }

  private consoleBusy(): Job | undefined {
    return [...this.jobs].find((j) => CONSOLE_JOBS.includes(j.kind));
  }

  /** DTR0 to DTR2 as the active connection's governor knows them, undefined where unknown. */
  dtrView(): readonly (number | undefined)[] {
    return this.active()?.governor.dtrView() ?? [];
  }

  /** The engine as the console's executor sees it, for one job. */
  /** True when a temporary colour may be loaded in a driver and not yet activated. */
  private colourWaits(n: number): boolean {
    if (this.target !== 'simulator') return this.hwConn?.governor.colourWaits(n) !== false;
    const gear = this.sim.byShortAddress(n)?.gear;
    return gear !== undefined && gear.snapshot().temp.type !== 'none';
  }

  private consoleHost(job: Job): ConsoleHost {
    const stopped = () => job.aborted;
    return {
      request: async (intent, source, turn) => {
        if (job.aborted) return { ok: false, kind: 'dropped', reason: job.why ?? 'Stopped.' };
        return this.request(intent, source, turn);
      },
      compile: (intent) => this.compile(intent),
      devices: () => this.deviceViews(),
      outputLevels: (n, arc) => {
        const conn = this.active();
        const f = conn === undefined ? undefined : this.fittingAt(conn, n);
        if (conn === undefined || f === undefined) return undefined;
        const { colour } = this.fiveNow(conn, f).light;
        const { levels } = levelsFor(f.order, { arc, colour }, this.ceiling);
        return f.outputs.map((at, i) => [at, levels[i] ?? 0] as const);
      },
      colourWaits: (n) => this.colourWaits(n),
      ceilingArc: () => this.ceiling,
      dtr: () => this.dtrView(),
      target: () => this.target,
      connectionText: () =>
        this.target === 'simulator'
          ? 'The simulated bench is in use.'
          : `Hardware: ${this.connection}${this.connectionReason === undefined ? '' : `, ${this.connectionReason}`}.`,
      setCeiling: (arc, source, confirmed) => this.setCeiling(arc, source, confirmed),
      setTarget: (t, source) => this.setTarget(t, source),
      rescan: (source) => this.rescan(source),
      reapplyProfile: (source) => this.reapplyProfile(source),
      reset: (n, source) => this.resetAddress(n, source),
      unlock: (u, source, confirmed) => this.unlock(u, source, confirmed),
      lock: (u) => {
        this.lock(u);
      },
      resume: (source) => this.resume(source),
      panic: () => this.panic(),
      now: () => this.clock.now(),
      sleep: (ms) => this.sleepIn(job, ms),
      stopped,
    };
  }

  /**
   * An intent as the commands it would be sent as, for the console's `explain` (ADR 0023). It reads
   * the active connection's facts and the shadow's present level, as a real Apply does, and sends
   * nothing, asks the governor nothing and changes nothing.
   */
  compile(intent: Intent): Compiled | string {
    // As `request` answers: with hardware chosen and no connection, there is nothing to build for.
    const conn = this.active();
    if (conn === undefined) return 'Hardware: disconnected.';
    switch (intent.kind) {
      case 'commands':
        for (const c of intent.commands) {
          try {
            spec(c.id);
          } catch {
            return `Unknown command ${c.id}.`;
          }
        }
        {
          const f = intent.light === true ? this.fitting(conn) : undefined;
          return {
            commands:
              f === undefined
                ? [...intent.commands]
                : this.forOutputs(conn, f, intent.commands).commands,
            notes: [],
          };
        }
      case 'raw': {
        const c = decode({ a: intent.a & 0xff, b: intent.b & 0xff });
        return c === undefined
          ? 'That frame is not a supported command on its own.'
          : { commands: [c], notes: [] };
      }
      case 'apply': {
        const f = this.fittingAt(conn, intent.address);
        const built = f === undefined ? undefined : this.buildApply(conn, f, intent);
        if (typeof built === 'string') return built;
        const cmds = built?.commands ?? this.compileApply(conn, intent);
        if (typeof cmds === 'string') return cmds;
        if (cmds.length === 0) return 'Nothing to apply.';
        return { commands: cmds, notes: [] };
      }
      default:
        return 'explain does not cover that.';
    }
  }

  /** A wait that ends early when its job is stopped. */
  private sleepIn(job: Job, ms: number): Promise<void> {
    return new Promise((resolve) => {
      if (job.aborted) {
        resolve();
        return;
      }
      const done = () => {
        cancel();
        job.wakers?.delete(done);
        resolve();
      };
      const cancel = this.clock.at(this.clock.now() + ms, done);
      job.wakers?.add(done);
    });
  }

  /**
   * Run one typed console line with the source `console`. The worker parses the text again with the
   * page's aliases, and never trusts a parse the page did. Output goes to the console stream.
   */
  async console(line: string, ctx: ParseContext, confirmed = false): Promise<Outcome> {
    const busy = this.consoleBusy();
    if (busy !== undefined) {
      const why =
        busy.kind === 'script'
          ? 'A script is running. Ctrl-C stops it.'
          : 'A line is still running. Ctrl-C stops it.';
      this.say({ kind: 'refused', text: `refused: ${why}` });
      return no(why);
    }
    const p = parseLine(line, ctx);
    if (!p.ok) {
      this.say({ kind: 'error', text: p.error });
      this.emit();
      return no(p.error);
    }
    if (p.command === undefined) return OK;
    const command = p.command;
    const conn = this.active() ?? this.simConn;
    const r = await this.runJob(conn, 'console', line.slice(0, 60), async (job) => {
      const exec = new ConsoleExec(this.consoleHost(job), {
        source: 'console',
        confirmed,
        out: (l) => {
          this.say(l);
        },
      });
      const done = await exec.run(command);
      if (job.aborted && command.cmd !== 'panic')
        this.say({ kind: 'note', text: `Stopped: ${job.why ?? 'interrupted'}` });
      return done;
    });
    this.emit();
    return r.ok && r.value ? OK : no(r.ok ? 'The line did not finish.' : r.reason);
  }

  // -----------------------------------------------------------------------------------------------
  // Sequences and effects (SPEC R4, R5.4, S5)

  private autoOf(conn: Conn): (address: number) => boolean {
    return (n) => ((conn.facts.get(n)?.gearFeatures ?? 0) & 1) === 1;
  }

  /** The plan for a definition, for the drivers the active connection has now. */
  private planFor(conn: Conn, def: RunDef): Edit<Plan> {
    const drivers = driversFrom(this.deviceViews(), this.lightOf(conn));
    return def.kind === 'sequence'
      ? planSequence(def.sequence, drivers, this.ceiling)
      : planEffect(def.effect, drivers, this.ceiling);
  }

  /**
   * Run a plan on a copy of the simulated bench. Says where the governor would refuse it, or what it
   * would change.
   */
  private async dry(
    conn: Conn,
    plan: Plan,
    source: Source,
  ): Promise<{ readonly refused: string } | { readonly changes: string }> {
    if (this.dryTransport === undefined || conn !== this.simConn) return { changes: '' };
    const stops = this.stops;
    // The check gives way to other work, a panic above all, whenever it has held the worker for
    // `CHECK_SLICE_MS` of real time, and in any case every `CHECK_SLICE_STEPS` steps. The real time
    // is the worker's wall clock where there is one: the engine's own clock may be a test's.
    const real = this.wallNow ?? (() => this.clock.now());
    let since = real();
    let steps = 0;
    const r = await dryRun(
      {
        sim: this.sim,
        transport: this.dryTransport,
        timing: this.timing,
        ceilingArc: this.ceiling,
        now: this.clock.now(),
        source,
        auto: this.autoOf(conn),
        ...(this.tapeB === '5C'
          ? { five: { addresses: TAPE_B_ADDRESSES, order: this.order, asked: conn.asked } }
          : {}),
        forMs: Math.max(DRY_EFFECT_MS, 2 * (plan.periodMs ?? 0)),
        breathe: () => {
          const go = () => this.stops === stops && !this.latched;
          steps += 1;
          if (real() - since < CHECK_SLICE_MS && steps % CHECK_SLICE_STEPS !== 0) return go();
          return this.wait(0).then(() => {
            since = real();
            return go();
          });
        },
      },
      plan,
    );
    if (r.kind === 'refused') {
      const row = plan.rows[r.row];
      const at = row === undefined ? '' : ` at ${timeText(row.atMs)} for A${String(row.address)}`;
      return { refused: `The governor would refuse the change${at}. ${r.reason}` };
    }
    if (r.kind === 'failed') return { refused: `The plan could not be checked: ${r.reason}` };
    if (r.kind === 'stopped') return { refused: 'The check was stopped.' };
    return { changes: changesText(r.notes, plan.periodMs !== undefined) };
  }

  /** Check a plan without running it (SPEC R4.2, ADR 0005). */
  async planCheck(def: RunDef, source: Source): Promise<PlanChecked> {
    const conn = this.active();
    if (conn === undefined) return no('Hardware: disconnected.');
    const plan = this.planFor(conn, def);
    if (!plan.ok) return no(plan.reason);
    if (plan.value.rows.length === 0) return no('Nothing here would change any light.');
    if (conn !== this.simConn || this.dryTransport === undefined)
      return {
        ok: true,
        text: 'Not checked ahead on hardware. The governor judges each change as it is sent.',
      };
    if (this.checking) return no('A check is running. Wait for it to end.');
    this.checking = true;
    let r;
    try {
      r = await this.dry(conn, plan.value, source);
    } finally {
      this.checking = false;
    }
    if ('refused' in r) return no(r.refused);
    return {
      ok: true,
      text: `Checked against the governor on a copy of the bench: nothing is refused.${r.changes}`,
    };
  }

  /**
   * Start a sequence or an effect as a job. The definition is planned here, from what the drivers
   * are doing now, and checked on a copy of the bench first. The reply comes once it has started.
   */
  async runDesign(def: RunDef, source: Source): Promise<Outcome> {
    const conn = this.active();
    if (conn === undefined) return no('Hardware: disconnected.');
    if (this.latched) return no('Panic is on. Resume first.');
    if ([...this.jobs].some((j) => RUN_JOBS.includes(j.kind)))
      return no('A sequence or an effect is running. Stop it first.');
    if (this.checking) return no('A check is running. Wait for it to end.');
    const made = this.planFor(conn, def);
    if (!made.ok) return no(made.reason);
    const plan = made.value;
    if (plan.rows.length === 0) return no('Nothing here would change any light.');
    // A look that waits gives way to it, or the look would change what the plan was made from.
    const lights = [...new Set(plan.rows.map((r) => r.address))];
    const change = this.noteAsked({ lights, sets: BOTH, off: false }, source);
    const started = await this.start(conn, def, plan, source);
    this.settle(change, started.ok);
    return started;
  }

  /** Check a plan that was made for a run, and start it. */
  private async start(conn: Conn, def: RunDef, plan: Plan, source: Source): Promise<Outcome> {
    this.checking = true;
    let r;
    try {
      r = await this.dry(conn, plan, source);
    } finally {
      this.checking = false;
    }
    if ('refused' in r) return no(r.refused);
    if (this.active() !== conn) return no('The output target changed.');
    // Panic may have come while the check ran.
    if (this.isLatched()) return no('Panic is on. Resume first.');
    // The check took time. If a light was changed meanwhile, the plan was made for a bench that is
    // no longer there, so it is not run.
    // Levels are compared, as planned from each driver's target. Colours are not: a colour that is
    // still fading reads differently from one moment to the next, and the order of colour and
    // level that matters here follows from the levels.
    const levels = (p: Plan) =>
      JSON.stringify(p.rows.map((r) => [r.atMs, r.address, r.arc, r.fromArc, r.fade]));
    const again = this.planFor(conn, def);
    if (!again.ok || levels(again.value) !== levels(plan))
      return no('The lights changed while the plan was being checked. Run it again.');
    const name = def.kind === 'sequence' ? def.sequence.name : def.effect.name;
    const kind = def.kind;
    const label = `${RUN_LABEL[kind]} "${name}"`;
    // Whatever ends the job, the page is not left showing a run that is not there.
    const ended = () => {
      if (this.runView === undefined) return;
      this.runView = undefined;
      this.lastRun = { kind, name, outcome: 'stopped', text: 'Stopped: it could not go on.' };
      this.emit();
    };
    void this.runJob(conn, kind, label, async (job) => {
      const start = this.clock.now();
      const wallStart = this.wallNow?.();
      const view = (row: number, cycle: number, lateMs: number): RunView => ({
        kind,
        name,
        row,
        rows: plan.rows.length,
        cycle,
        startedAt: start,
        ...(plan.periodMs === undefined ? { endMs: plan.endMs } : {}),
        lateMs,
        elapsedMs: 0,
      });
      this.runView = view(0, 0, 0);
      this.lastRun = undefined;
      this.emit();
      let late = 0;
      // The row on its way, and what had been asked for when its time came.
      const due: { row: PlanRow | undefined; place: number } = { row: undefined, place: 0 };
      const r = await runPlan(
        {
          now: () => this.clock.now(),
          until: (time) => this.sleepIn(job, Math.max(0, time - this.clock.now())),
          stopped: () => job.aborted,
          patienceMs: this.tapeB === '5C' ? ROW_PATIENCE_5C_MS : ROW_PATIENCE_MS,
          submitRow: async (row) => {
            // A row that waits is passed over when its light is switched off, or it would put it on
            // again. The next one comes at its own time.
            if (due.row !== row) due.place = this.asked.place;
            due.row = row;
            const change: Change = {
              lights: [row.address],
              sets: BOTH,
              off: row.arc === 0,
              source,
              place: due.place,
            };
            const r = await this.runRow(conn, job, row, change, `${kind} "${name}"`);
            if (r.kind === 'refused') return r;
            due.row = undefined;
            const past = r.kind === 'dropped' && this.ended(change, ['off']) !== undefined;
            return past ? { kind: 'done', results: [] } : r;
          },
          progress: (row, cycle, lateMs) => {
            late = Math.max(late, lateMs);
            this.runView = view(row + 1, cycle, late);
            this.emitSoon();
          },
        },
        plan,
        start,
      );
      this.runView = undefined;
      const took = this.clock.now() - start;
      // By the wall clock, when the worker gave one. More than a second apart means the page was
      // suspended or the computer slept part way through.
      const paused =
        wallStart === undefined || this.wallNow === undefined
          ? 0
          : this.wallNow() - wallStart - took;
      const wall =
        paused > 1000
          ? ` By the wall clock it took ${timeText(took + paused)}: the page or the computer was paused for ${timeText(paused)} of that, so it ended that much late.`
          : '';
      this.lastRun =
        r.kind === 'done'
          ? {
              kind,
              name,
              outcome: 'finished',
              text: `Finished after ${timeText(took)}, ${timeText(Math.max(0, took - plan.endMs))} after its planned end. Every change was sent. The latest went out ${timeText(late)} after its time.${changesText(r.notes)}${conn.tapeB.held ? ' Tape B was left alone.' : ''}${wall}`,
            }
          : r.kind === 'refused'
            ? {
                kind,
                name,
                outcome: 'refused',
                text: `Stopped at a refusal: ${r.reason}${changesText(r.notes)}`,
              }
            : {
                kind,
                name,
                outcome: 'stopped',
                text: `Stopped: ${job.why ?? 'stopped'}${changesText(r.notes)}${wall}`,
              };
      if (r.kind === 'refused') this.notice(`${name}: ${r.reason}`);
    }).then(ended, (e: unknown) => {
      ended();
      this.notice(`${label}: ${e instanceof Error ? e.message : 'stopped with an error'}`);
    });
    return OK;
  }

  /** Send one row of a run. */
  private runRow(
    conn: Conn,
    job: Job,
    row: PlanRow,
    change: Change,
    label: string,
  ): Promise<Submitted> {
    const { source } = change;
    const submit = this.rawSubmitter(conn, job, change);
    const { five } = row;
    if (five === undefined)
      return submit(txOf(rowCommands(row, this.autoOf(conn)(row.address)), source, label));
    const gone = (reason: string): Submitted => ({ kind: 'dropped', reason });
    return this.inTurnFor<Submitted>(conn, change, gone, async () => {
      // From what the five are at now, which a person may have changed since the plan was made.
      const b = rowFive(five.fitting, this.fiveNow(conn, five.fitting), row, this.ceiling);
      const r =
        b.commands.length === 0
          ? ({ kind: 'done', results: [] } as const)
          : await submit(eitherWay(b.commands, source, label));
      if (r.kind === 'done') this.keepAsked(conn, b.light, b.levels);
      return r;
    });
  }

  /** Stop the running sequence or effect. Nothing is sent: the lights stay as they are. */
  stopRun(): void {
    // A look that waits would change them after it. A script goes on.
    this.asked.stop(false);
    for (const j of this.jobs) if (RUN_JOBS.includes(j.kind)) this.abort(j, 'Stopped by a person.');
    this.emit();
  }

  // -----------------------------------------------------------------------------------------------
  // Switch plates (SPEC R16, section 10)

  /**
   * Replace the plates. `runs` are the sequences and effects a plate can name, resolved by the page,
   * because the worker has no library of its own.
   */
  setSwitches(plates: readonly Plate[], runs: readonly RunDef[]): Outcome {
    this.switchRuns = new Map(
      runs.map((r) => [
        r.kind === 'sequence' ? `sequence:${r.sequence.name}` : `effect:${r.effect.name}`,
        r,
      ]),
    );
    this.switches.setPlates(plates);
    this.emit();
    return OK;
  }

  /** A button went down or up. Nothing is sent from here except through the governor. */
  switchInput(plate: string, button: number, down: boolean): Outcome {
    this.switches.input(plate, button, down);
    return OK;
  }

  /** Whether each address a target names is verified, and which are on. Group members come from their bits. */
  private switchTargets(t: Address): DeviceView[] {
    const all = this.deviceViews();
    if (t.kind === 'short') return all.filter((d) => d.address === t.n);
    // A driver whose groups are not read yet might be a member, so it counts.
    if (t.kind === 'group')
      return all.filter((d) => d.groups === undefined || (d.groups & (1 << t.n)) !== 0);
    return all;
  }

  private switchHost(): SwitchHost {
    const result = (r: { readonly ok: boolean; readonly reason?: string }) =>
      r.ok ? ({ ok: true } as const) : ({ ok: false, reason: r.reason ?? 'Refused.' } as const);
    return {
      isOn: (t) => {
        const levels = this.switchTargets(t).map((d) => d.level);
        if (levels.length === 0 || levels.every((l) => l === undefined)) return undefined;
        return levels.some((l) => l !== undefined && l > 0);
      },
      blocked: (t) => {
        if (this.latched) return 'Panic is on. Resume first.';
        if (this.active() === undefined) return 'Hardware: disconnected.';
        const ds = this.switchTargets(t);
        const label = addressText(t);
        if (ds.length === 0) return `${label} has no driver the app knows of.`;
        const bad = ds.find((d) => !d.verified);
        return bad === undefined
          ? undefined
          : `A${String(bad.address)} is not verified yet, so ${label} is left alone.`;
      },
      send: async (commands, label) =>
        result(await this.request({ kind: 'commands', commands, label, light: true }, 'switch')),
      recall: async (a) => result(await this.sceneRecall(a.target, a.slot, a.fade, 'switch')),
      run: async (a) => {
        const def = this.switchRuns.get(`${a.what}:${a.name}`);
        if (def === undefined)
          return { ok: false, reason: `The ${a.what} "${a.name}" is not in the library.` };
        return result(await this.runDesign(def, 'switch'));
      },
      stopRun: () => {
        this.stopRun();
      },
      say: (text) => {
        this.say({ kind: 'note', text });
      },
    };
  }

  // -----------------------------------------------------------------------------------------------
  // Scene slots (SPEC R5.2, R5.3)

  private async sceneJob(
    label: string,
    fn: (conn: Conn, submit: Submit, job: Job) => Promise<void>,
  ): Promise<Outcome> {
    const conn = this.active();
    if (conn === undefined) return no('Hardware: disconnected.');
    const r = await this.runJob(conn, 'look', label, async (job, submit) => {
      await fn(conn, submit, job);
    });
    this.emit();
    return r.ok ? OK : no(r.reason);
  }

  /** Write a look to one slot of one driver, and check the level it reads back. */
  async sceneWrite(address: number, slot: number, look: Look, source: Source): Promise<Outcome> {
    if (!isPerson(source)) return no('Only a person writes a look to a driver.');
    const active = this.active();
    const f = active === undefined ? undefined : this.fittingAt(active, address);
    if (active !== undefined && f !== undefined) {
      const made = fiveLevels(f, look, this.fiveNow(active, f).light.colour, this.ceiling);
      if (typeof made === 'string') return no(made);
      return this.sceneJob(`Look "${look.name}" to tape B`, (_conn, submit) =>
        writeSlotFive(submit, source, f, slot, made),
      );
    }
    const facts = active?.facts.get(address);
    const drive = facts?.drive;
    if (facts === undefined || drive === undefined)
      return no(`A${String(address)} has not been read yet. Scan first.`);
    const unfit = lookFits(look, drive, takes(facts, 'rgbwaf'));
    if (unfit !== undefined) return no(unfit);
    if (oneSided(facts)) {
      const { arc, colour } = onOneSide(look);
      look = { ...look, arc, colour };
    }
    return this.sceneJob(`Look "${look.name}" to A${String(address)}`, (_conn, submit) =>
      writeSlot(
        submit,
        source,
        address,
        slot,
        look,
        drive,
        drive === 'tc' && takes(facts, 'rgbwaf'),
        channelsOf(facts),
        this.colourWaits(address),
      ),
    );
  }

  async sceneRemove(address: number, slot: number, source: Source): Promise<Outcome> {
    if (!isPerson(source)) return no('Only a person removes a look from a driver.');
    return this.sceneJob(`Remove A${String(address)} slot ${String(slot)}`, (_conn, submit) =>
      this.eachOutput(address, (n) => removeSlot(submit, source, n, slot)),
    );
  }

  /** Read a driver's sixteen slots again, for the slot map. */
  async sceneRead(address: number, source: Source): Promise<Outcome> {
    return this.sceneJob(`Read the slots of A${String(address)}`, (_conn, submit) =>
      this.eachOutput(address, (n) => readSlots(submit, source, n)),
    );
  }

  /**
   * Recall a slot by address, group or broadcast, with a fade set first when one is given. A light that
   * was switched off or changed since it was asked for is left out, and the others take it by address.
   * It takes tape B's turn for each try and not for the wait, so nothing waits behind it.
   */
  async sceneRecall(
    target: Address,
    slot: number,
    fade: FadeSetting | undefined,
    source: Source,
  ): Promise<Outcome> {
    const at = this.active();
    const lights = at === undefined ? [] : this.lightsOf(at, target);
    const reach = { lights, sets: BOTH, off: false };
    const change = this.noteAsked(reach, source, undefined, undefined, this.keepsLevel([slot]));
    // Until the scene itself has gone to a light, a recall that fails changed nothing.
    const recalled = { any: false };
    const done = await this.sceneJob(`Recall scene ${String(slot)}`, async (conn, _submit, job) => {
      const f = this.fitting(conn);
      const to = (a: Address): Transaction[] =>
        f !== undefined && a.kind === 'short' && a.n === f.address
          ? recallFive(source, f, slot, fade)
          : recallSlot(source, a, slot, fade);
      const submit = this.rawSubmitter(conn, job, change);
      const steps = to(target).length;
      let label = to(target)[0]?.label ?? 'recall';
      // A try goes on from the one that was held, so what has gone is not sent again.
      let step = 0;
      const went = new Set<number>();
      const go = async (): Promise<Submitted> => {
        while (step < steps) {
          const over = this.over(change);
          if (over !== undefined) return { kind: 'dropped', reason: over };
          const left = this.left(change);
          const one = left?.filter((x) => !went.has(x) && this.surelyIn(x, target));
          for (const n of one ?? [undefined]) {
            // Asked again for each: one can be switched off while the one before it is sent.
            if (n !== undefined && this.asked.left(change, [n]).length === 0) continue;
            const tx = to(n === undefined ? target : short(n))[step];
            if (tx === undefined) continue;
            label = tx.label ?? label;
            const r = await submit(tx);
            if (r.kind !== 'refused' && step === steps - 1) recalled.any = true;
            if (r.kind !== 'done') return r;
            if (n !== undefined) went.add(n);
          }
          step += 1;
          went.clear();
        }
        return { kind: 'done', results: [] };
      };
      const waits = f !== undefined && touches(lights, TAPE_B);
      const r = await whileHeld(
        () => (waits ? this.inTurn(conn, go) : go()),
        (ms) => this.wait(ms),
        () => this.clock.now(),
        () => this.over(change),
      );
      if (r.kind !== 'done') throw new StepError(`${label}: ${r.reason}`);
    });
    this.settle(change, done.ok || recalled.any);
    return done;
  }

  /** Do something for a driver, or for each of tape B's outputs when it is in 5C. */
  private async eachOutput(address: number, fn: (n: number) => Promise<void>): Promise<void> {
    const conn = this.active();
    const f = conn === undefined ? undefined : this.fittingAt(conn, address);
    for (const n of f?.outputs ?? [address]) await fn(n);
  }

  /**
   * Run a script as a job with the source `script` (SPEC section 7). The text is parsed whole first,
   * and nothing runs if any line has an error. Panic, Ctrl-C, a target change and the heartbeat
   * watchdog stop it between steps and during a wait or a pause (S4.6).
   */
  async runScript(name: string, text: string, ctx: ParseContext): Promise<Outcome> {
    if (this.consoleBusy() !== undefined) {
      const why = 'A script or a line is running. Ctrl-C stops it.';
      this.say({ kind: 'refused', text: `refused: ${why}` });
      return no(why);
    }
    const parsed = parseScript(text, ctx);
    if (!parsed.ok) {
      for (const e of parsed.errors)
        this.say({
          kind: 'error',
          text: e.line === 0 ? e.text : `line ${String(e.line)}: ${e.text}`,
        });
      this.emit();
      return no(`The script ${name} has errors, so nothing ran.`);
    }
    const conn = this.active();
    if (conn === undefined) {
      this.say({ kind: 'refused', text: 'refused: Hardware: disconnected.' });
      return no('Hardware: disconnected.');
    }
    const steps = parsed.steps;
    this.say({ kind: 'note', text: `Running ${name}: ${String(steps.length)} steps.` });
    const r = await this.runJob(conn, 'script', `Script ${name}`, async (job) => {
      const exec = new ConsoleExec(this.consoleHost(job), {
        source: 'script',
        out: (l) => {
          this.say(l);
        },
      });
      const stopped = () => job.aborted;
      for (const [i, s] of steps.entries()) {
        if (stopped()) break;
        this.scriptView = { name, line: s.line, step: i + 1, steps: steps.length };
        // A pause shows its own message, so its line is not echoed as well.
        if (s.command.cmd !== 'pause')
          this.say({ kind: 'step', text: `${String(s.line)}: ${s.text}` });
        if (s.command.cmd === 'pause') {
          const text = s.command.text ?? 'Paused.';
          this.scriptView = { ...this.scriptView, paused: text };
          this.say({ kind: 'pause', text: `${text} Press Enter to go on, Ctrl-C to stop.` });
          this.emit();
          await this.pauseIn(job);
          continue;
        }
        this.emit();
        if (!(await exec.run(s.command))) {
          if (!stopped()) {
            this.say({ kind: 'refused', text: `${name} stopped at line ${String(s.line)}.` });
            return false;
          }
          break;
        }
      }
      if (stopped()) {
        this.say({ kind: 'note', text: `${name} stopped: ${job.why ?? 'interrupted'}` });
        return false;
      }
      this.say({ kind: 'note', text: `${name} finished.` });
      return true;
    });
    this.scriptView = undefined;
    this.continueScript = undefined;
    this.emit();
    return r.ok && r.value ? OK : no(r.ok ? `${name} did not finish.` : r.reason);
  }

  private pauseIn(job: Job): Promise<void> {
    return new Promise((resolve) => {
      if (job.aborted) {
        resolve();
        return;
      }
      const done = () => {
        this.continueScript = undefined;
        job.wakers?.delete(done);
        resolve();
      };
      this.continueScript = done;
      job.wakers?.add(done);
    });
  }

  /** Enter at a script's pause. */
  scriptContinue(): Outcome {
    const go = this.continueScript;
    if (go === undefined) return no('No script is waiting.');
    if (this.scriptView !== undefined) {
      const v = this.scriptView;
      this.scriptView = { name: v.name, line: v.line, step: v.step, steps: v.steps };
    }
    go();
    return OK;
  }

  /** Ctrl-C: stop the running console line or script, and nothing else. */
  stopConsole(): void {
    this.stopConsoleFor('Ctrl-C.');
  }

  /**
   * Stop console lines and scripts before work that needs the bus to itself: commissioning, a
   * hardware check step, or a scan or profile write started outside the console (S6-L1).
   */
  private stopConsoleFor(why: string): void {
    let any = false;
    for (const j of this.jobs)
      if (CONSOLE_JOBS.includes(j.kind)) {
        this.abort(j, why);
        any = true;
      }
    if (any) this.emit();
  }

  /**
   * Stop a running sequence or effect before the same kinds of work, whoever started it: a plan was
   * made for the bench as it was, and a scan, a profile write or a RESET changes that.
   */
  private stopRunsFor(why: string): void {
    let any = false;
    for (const j of this.jobs)
      if (RUN_JOBS.includes(j.kind)) {
        this.abort(j, why);
        any = true;
      }
    if (any) this.emit();
  }

  // -----------------------------------------------------------------------------------------------
  // What the page sees

  private onFrame(conn: Conn, r: BusRecord): void {
    // SPEC R1.9: a transport fault stops running work, not only the job that saw it.
    if (r.result.kind === 'fault' && conn === this.active())
      this.stopRunners(`A frame faulted: ${r.result.reason}`);
    const cmd = decode(r.frame.frame, conn.prev);
    conn.prev = r.frame.frame;
    const a = cmd?.address;
    this.noteFive(conn, r.txId);
    if (
      cmd !== undefined &&
      a !== undefined &&
      !OWN_SOURCES.includes(r.source) &&
      LIGHT_CHANGING.has(cmd.id) &&
      r.result.kind === 'sent'
    ) {
      const changed = (n: number): void => {
        conn.lit.add(n);
        if (cmd.id === 'GO_TO_LAST_ACTIVE_LEVEL') conn.switchedOn.set(n, LEVEL_TRIES);
        // Where this ends is not known until the driver gets there.
        else if (cmd.id === 'CONTINUOUS_UP' || cmd.id === 'CONTINUOUS_DOWN')
          conn.switchedOn.delete(n);
      };
      if (a.kind === 'short') changed(a.n);
      else
        for (let n = 0; n < 64; n++) {
          const groups = a.kind === 'group' ? conn.governor.addressInfo(n)?.groups : undefined;
          if (a.kind !== 'group' || groups === undefined || (groups & (1 << a.n)) !== 0) changed(n);
        }
    }
    this.monitor.push({
      seq: ++this.monitorSeq,
      at: r.wireStart,
      ms: Math.max(0, r.end - r.wireStart),
      address:
        a === undefined
          ? ''
          : a.kind === 'short'
            ? `A${String(a.n)}`
            : a.kind === 'group'
              ? `G${String(a.n)}`
              : a.kind === 'broadcast'
                ? 'all'
                : 'unaddressed',
      target: conn.kind,
      source: r.source,
      frame: frameText(r.frame.frame),
      text: cmd === undefined ? 'unknown frame' : commandText(cmd),
      result: resultText(r.result),
    });
    if (this.monitor.length > MONITOR_LINES) this.monitor.shift();
    this.emitSoon();
  }

  private notice(text: string): void {
    this.notices.push(text);
    if (this.notices.length > NOTICES) this.notices.shift();
    this.emitSoon();
  }

  subscribe(fn: (s: Snapshot) => void): () => void {
    this.listeners.add(fn);
    fn(this.snapshot());
    return () => this.listeners.delete(fn);
  }

  private emit(): void {
    this.emitPending?.();
    this.emitPending = undefined;
    if (this.listeners.size === 0) return;
    const s = this.snapshot();
    for (const l of this.listeners) l(s);
    // The bench preview follows a fade at the snapshot rate, and stops when everything settles.
    if (s.light.some((l) => l.fading)) this.emitSoon();
  }

  /** At most ten snapshots a second for frame-by-frame changes. */
  private emitSoon(): void {
    if (this.emitPending !== undefined || this.disposed) return;
    this.emitPending = this.clock.at(this.clock.now() + 100, () => {
      this.emitPending = undefined;
      this.emit();
    });
  }

  snapshot(): Snapshot {
    const conn = this.active();
    const g = conn?.governor;
    const info = this.hardware?.info();
    const devices = this.deviceViews();
    return {
      target: this.target,
      hardwareAvailable: this.hardware !== undefined,
      connection: this.connection,
      ...(this.connectionReason === undefined ? {} : { connectionReason: this.connectionReason }),
      ...(info === undefined
        ? {}
        : { firmware: `${String(info.fwMajor)}.${String(info.fwMinor)}` }),
      latched: this.latched,
      ceilingArc: this.ceiling,
      unlocks: g === undefined ? [] : (['reset', 'expert'] as const).filter((u) => g.isUnlocked(u)),
      inventoryStale: g?.inventoryStale ?? true,
      scanned: conn?.scanned ?? false,
      devices,
      divergences: [...this.divergences],
      jobs: [...this.jobs].map((j) => ({ kind: j.kind, label: j.label })),
      check: [...this.checkResults],
      ...(this.lastCommission === undefined ? {} : { commission: this.lastCommission }),
      monitor: this.monitor.slice(-50),
      console: this.consoleOut.slice(-CONSOLE_SNAPSHOT),
      ...(this.scriptView === undefined ? {} : { script: this.scriptView }),
      ...(this.runView === undefined
        ? {}
        : { run: { ...this.runView, elapsedMs: this.clock.now() - this.runView.startedAt } }),
      ...(this.lastRun === undefined ? {} : { lastRun: this.lastRun }),
      notices: [...this.notices],
      busUse: conn?.scheduler.utilisation() ?? 0,
      light: conn === undefined ? [] : this.lightOf(conn),
      feedback: [...this.feedback.values()],
      bench: (['A', 'B'] as const).map((unit) => ({ unit, setup: this.benchSetup[unit] })),
      extras: this.extras,
      tapeB: {
        type: this.tapeB,
        order: this.order,
        ...(this.target === 'simulator'
          ? this.simConn.tapeB
          : (conn?.tapeB ?? {
              state: 'unknown',
              text: 'Tape B’s driver is looked at when the hardware is connected.',
              steps: [],
              held: false,
            })),
      },
      switches: this.switches.view(),
    };
  }

  private deviceViews(): DeviceView[] {
    const conn = this.active();
    const g = conn?.governor;
    const devices: DeviceView[] = [];
    if (conn === undefined || g === undefined) return devices;
    const addresses = [...new Set([...conn.found, ...conn.profiles.keys()])].sort((x, y) => x - y);
    for (const n of addresses) {
      const i = g.addressInfo(n);
      const profile = conn.profiles.get(n);
      const facts = conn.facts.get(n);
      const verified = i?.verified === true;
      const mismatch = profile !== undefined && !profile.verified;
      const groups = i?.groups ?? facts?.groups;
      const level = g.shadow.byShortAddress(n)?.gear.levelAt(this.clock.now());
      devices.push({
        address: n,
        verified,
        ceiling: verified ? 'verified' : mismatch ? 'mismatch' : 'pending',
        modelled: i?.modelled === true,
        ...(profile === undefined ? {} : { profile }),
        ...(facts === undefined ? {} : { facts }),
        ...(groups === undefined ? {} : { groups }),
        ...(level === undefined ? {} : { level }),
        ...(i?.scenes === undefined ? {} : { scenes: i.scenes }),
      });
    }
    const f = this.fitting(conn);
    if (f === undefined) return devices;
    const now = this.clock.now();
    const levels = f.outputs.map((n) => g.shadow.byShortAddress(n)?.gear.levelAt(now) ?? 0);
    return mergeDevices(f, devices, presentArc(f, this.fiveNow(conn, f), levels));
  }

  private lightOf(conn: Conn): LightView[] {
    const now = this.clock.now();
    const out: LightView[] = [];
    for (const u of conn.governor.shadow.all) {
      const n = u.gear.shortAddress;
      if (n === null) continue;
      const st = u.gear.snapshot();
      const colour = u.gear.colourAt(now);
      const drive = u.gear.outputAt(now);
      const has = channelsOf(conn.facts.get(n));
      out.push({
        address: n,
        unit: u.id,
        level: u.gear.levelAt(now),
        target: u.gear.finalLevel(),
        mirek: colour.tc,
        // A channel the driver does not have reads as full. It is said as "no change", which is what it is.
        channels: colour.ch.map((v, i) => (i < has ? v : 255)),
        ...(colour.active === undefined ? {} : { colourType: colour.active }),
        fadeTime: st.fadeTime,
        extendedFade: st.extendedFade,
        fastFade: st.fastFade,
        fast27Ms: u.gear.profile.settings.fastFade27Ms,
        fading: u.gear.settlesAt() > now,
        terminals: [...drive.terminals],
        labels: [...drive.labels],
      });
    }
    out.sort((x, y) => x.address - y.address);
    const f = this.fitting(conn);
    return f === undefined ? out : mergeLight(f, out, this.fiveNow(conn, f));
  }
}
