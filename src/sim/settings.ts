/**
 * Which simulator profile settings a person can change on the Devices page, and the values each may
 * take (SPEC R1.6). These shape the simulated bench only. Every value is checked here, whether it
 * comes from the page, from IndexedDB or from a workspace file.
 */
import {
  da5l,
  DEFAULT_OUTPUTS_5C,
  DEFAULT_SETTINGS,
  OUTPUT_INDEXES,
  type Da5lProfile,
  type Da5lSettings,
  type LightType,
  type OutputIndex,
  type OutputOrder,
  type Presentation,
} from './profile.ts';

export type SettingEdit =
  | { readonly kind: 'choice'; readonly values: readonly (string | number | boolean)[] }
  | { readonly kind: 'range'; readonly min: number; readonly max: number }
  /** Shown with its source, but not changed from the page in this version. */
  | { readonly kind: 'fixed' };

const yesNo = { kind: 'choice', values: [true, false] } as const;
const choice = (...values: readonly (string | number)[]): SettingEdit => ({
  kind: 'choice',
  values,
});
const range = (min: number, max: number): SettingEdit => ({ kind: 'range', min, max });

/** One entry per setting. The first value of a choice is the researched default. */
export const SETTING_EDIT: Readonly<Record<keyof Da5lSettings, SettingEdit>> = {
  physicalMinimum: range(1, 254),
  maxLowerPullsDown: yesNo,
  minRaiseLifts: yesNo,
  fadeFromOff: choice('jump-to-min', 'from-zero'),
  commandDuringFade: choice('from-present', 'from-target'),
  queryDuringFade: choice('present', 'target'),
  dapcZeroWithFade: choice('fade-to-min-then-off', 'immediate'),
  powerUpOutput: choice('off', 'max'),
  systemFailure: choice('step', 'fade'),
  busReturn: choice('stays', 'power-on-level'),
  sendTwiceCancelledByOtherFrame: yesNo,
  enableDeviceTypeForm: choice('both', 'once', 'before-each'),
  temporaryClearedAfterActivate: yesNo,
  colourFade: choice('fade-time', 'instant'),
  tcOutOfLimits: choice('clamp-and-flag', 'ignore'),
  storedColour: choice('temporary-or-mask', 'temporary-or-actual'),
  channelLaw: choice('linear', 'curve'),
  tcMix: choice('constant-total', 'both-high-middle'),
  goToLastActiveWhenOn: choice('no-change', 'go'),
  upDownRounding: choice('accumulate', 'round-each'),
  identify: choice('flash-min-max', 'none'),
  reset: choice('immediate', 'fade'),
  deviceTypes: choice('dt6-and-dt8', 'dt8-only'),
  tcLimits: { kind: 'fixed' },
  pwmSteps: range(0, 65_535),
  acceptsLinearCurve: yesNo,
  autoActivation: yesNo,
  minFastFadeCount: range(0, 27),
  rgbwafControl: range(0, 255),
  c2Terminals: { kind: 'fixed' },
  c5Whites: choice('w-warm-a-cool', 'w-cool-a-warm'),
  outputs5C: { kind: 'fixed' },
  maskedTcStored: choice('to-tc', 'keeps-type'),
  maskedLoad: choice('switches-type', 'no-change'),
  temporaryAfterStore: choice('kept', 'cleared'),
  waitingColourAtRecall: choice('scene-wins', 'waiting-wins'),
  colourStatusNames: choice('loaded', 'lit'),
  colourTypeChange: choice('step', 'fade'),
  factoryPowerOnLevel: range(0, 255),
  factorySystemFailureLevel: range(0, 255),
  factoryMaxLevel: range(1, 254),
  factoryChannelLevel: range(0, 254),
  factoryTc: choice('warmest', 'coolest'),
  tcLimitsStorable: yesNo,
  resetStoredColours: choice('mask', 'kept'),
  lastActiveAfterReset: choice('max', 'unchanged'),
  fastFade27Ms: choice(675, 700),
};

export const PRESENTATIONS: readonly Presentation[] = ['tc', 'rgbwaf'];

/** A simulated unit's set-up: how it presents colour, and the settings that differ from defaults. */
export interface UnitSetup {
  readonly presentation: Presentation;
  readonly settings: Readonly<Partial<Da5lSettings>>;
}

const own = (o: object, k: string) => Object.prototype.hasOwnProperty.call(o, k);

/** Whether one value is allowed for one setting. */
export function settingAllowed(key: string, value: unknown): boolean {
  if (!own(SETTING_EDIT, key)) return false;
  const edit = SETTING_EDIT[key as keyof Da5lSettings];
  switch (edit.kind) {
    case 'choice':
      return edit.values.some((v) => v === value);
    case 'range':
      return (
        typeof value === 'number' &&
        Number.isInteger(value) &&
        value >= edit.min &&
        value <= edit.max
      );
    case 'fixed':
      return false;
  }
}

/**
 * Check settings from anywhere: a plain object whose keys are editable settings and whose values are
 * allowed. Returns a fresh object with only the values that differ from the defaults, or a reason.
 */
export function parseSettings(input: unknown): Partial<Da5lSettings> | string {
  if (typeof input !== 'object' || input === null || Array.isArray(input))
    return 'Settings are an object.';
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(input)) {
    const value: unknown = (input as Record<string, unknown>)[key];
    if (!settingAllowed(key, value)) return `The setting ${key.slice(0, 40)} has no such value.`;
    if (DEFAULT_SETTINGS[key as keyof Da5lSettings] !== value) out[key] = value;
  }
  // Gear built with its factory MAX LEVEL under its physical minimum has no level it can hold.
  const min = (out['physicalMinimum'] as number | undefined) ?? DEFAULT_SETTINGS.physicalMinimum;
  const max = (out['factoryMaxLevel'] as number | undefined) ?? DEFAULT_SETTINGS.factoryMaxLevel;
  if (max < min) return 'The factory MAX LEVEL is below the physical minimum.';
  return out;
}

/** Check a unit set-up from anywhere. */
export function parseUnitSetup(input: unknown): UnitSetup | string {
  if (typeof input !== 'object' || input === null || Array.isArray(input))
    return 'A unit set-up is an object.';
  const o = input as Record<string, unknown>;
  for (const k of Object.keys(o))
    if (k !== 'presentation' && k !== 'settings') return `Unknown key ${k.slice(0, 40)}.`;
  const presentation = o['presentation'];
  if (presentation !== 'tc' && presentation !== 'rgbwaf') return 'A presentation is tc or rgbwaf.';
  const settings = parseSettings(o['settings'] ?? {});
  if (typeof settings === 'string') return settings;
  return { presentation, settings };
}

/**
 * The bench's two drivers (SPEC R14.1): A is a DA5-L in C2, B a DA5-L in C5 or 5C. In C5, B presents
 * as the bench measured it: Tc beside three RGBWAF channels (ADR 0025).
 */
export type BenchUnit = 'A' | 'B';

/** The first short address of each bench driver. */
export const BENCH_ADDRESS: Readonly<Record<BenchUnit, number>> = { A: 0, B: 1 };

/** Tape B's light type, chosen in the app: one colour light, or five plain dimmers. */
export type TapeBType = 'C5' | '5C';

/** The first is the default. */
export const TAPE_B_TYPES: readonly TapeBType[] = ['C5', '5C'];

/** Tape B's light type, with what each of its outputs lights in 5C (ADR 0029). */
export interface TapeBSetting {
  readonly lightType: TapeBType;
  readonly order: OutputOrder;
}

export const DEFAULT_TAPE_B: TapeBSetting = { lightType: 'C5', order: DEFAULT_OUTPUTS_5C };

/** Check tape B's setting from anywhere: a light type, and the five outputs each named once. */
export function parseTapeB(input: unknown): TapeBSetting | string {
  if (typeof input !== 'object' || input === null || Array.isArray(input))
    return 'Tape B’s setting is an object.';
  const o = input as Record<string, unknown>;
  for (const k of Object.keys(o))
    if (k !== 'lightType' && k !== 'order') return `Unknown key ${k.slice(0, 40)}.`;
  const lightType = TAPE_B_TYPES.find((t) => t === o['lightType']);
  if (lightType === undefined) return 'Tape B’s light type is C5 or 5C.';
  const order: readonly unknown[] = Array.isArray(o['order']) ? (o['order'] as unknown[]) : [];
  if (
    order.length !== DEFAULT_OUTPUTS_5C.length ||
    !DEFAULT_OUTPUTS_5C.every((x) => order.includes(x))
  )
    return 'The output order names red, green, blue, warm white and cool white once each.';
  return { lightType, order: [...order] as unknown as OutputOrder };
}

/** The highest first address a driver in 5C can have: it takes this one and the four after it. */
export const MAX_BASE_5C = 63 - (OUTPUT_INDEXES.length - 1);

/**
 * The short addresses a driver takes in a light type, from its first one: five in a row in 5C, one
 * in every other type. Throws a RangeError when they do not fit in 0 to 63.
 */
export function driverAddresses(lightType: LightType, base: number): number[] {
  const max = lightType === '5C' ? MAX_BASE_5C : 63;
  if (!Number.isInteger(base) || base < 0 || base > max)
    throw new RangeError(
      lightType === '5C'
        ? `A driver in 5C takes five addresses in a row, so the first is from 0 to ${String(max)}, not ${String(base)}.`
        : `A short address is from 0 to 63, not ${String(base)}.`,
    );
  return lightType === '5C' ? OUTPUT_INDEXES.map((n) => base + n) : [base];
}

/** The short addresses tape B uses on the bench: 1 in C5, 1 to 5 in 5C. */
export function tapeBAddresses(type: TapeBType): number[] {
  return driverAddresses(type, BENCH_ADDRESS.B);
}

export const DEFAULT_SETUP: Readonly<Record<BenchUnit, UnitSetup>> = {
  A: { presentation: 'tc', settings: {} },
  B: { presentation: 'tc', settings: {} },
};

/**
 * A bench set-up the session can start with: a unit whose physical minimum is above the starting
 * ceiling falls back to its default set-up, since nothing may raise the ceiling to suit it.
 */
export function fitBench(
  bench: Partial<Record<BenchUnit, UnitSetup>>,
  ceiling: number,
): Record<BenchUnit, UnitSetup> {
  const fit = (u: BenchUnit): UnitSetup => {
    const s = bench[u] ?? DEFAULT_SETUP[u];
    return (s.settings.physicalMinimum ?? DEFAULT_SETTINGS.physicalMinimum) > ceiling
      ? DEFAULT_SETUP[u]
      : s;
  };
  return { A: fit('A'), B: fit('B') };
}

/**
 * The profile a bench unit is built from, for a set-up and a light type: C2 for A and C5 for B unless
 * given. In 5C it is the profile of one output, the first unless given.
 */
export function unitProfile(
  unit: BenchUnit,
  setup: UnitSetup,
  lightType: LightType = unit === 'A' ? 'C2' : 'C5',
  output: OutputIndex = 0,
): Da5lProfile {
  return da5l(lightType, setup.presentation, setup.settings, output);
}

/**
 * A simulated driver beyond the bench's two (SPEC R14.2, ADR 0020): a DA5-L with the default
 * settings, at a short address the bench does not use. It exists in the Simulator target only.
 */
export interface ExtraUnit {
  readonly address: number;
  readonly lightType: 'C2' | 'C5';
}

/** Six drivers in all, to match the visualiser's six mounts. */
export const MAX_EXTRAS = 4;
/**
 * The lowest address an extra may have. It stays at 2 so that extras saved at 2 to 5 still load. In
 * 5C tape B uses those addresses too: `extraClash` finds an extra that is in its way.
 */
export const EXTRA_MIN_ADDRESS = 2;
/** The first address clear of the bench in either light type of tape B. */
export const EXTRA_SUGGESTED_FROM = 6;

/** The stable name of the extra unit at an address. */
export const extraId = (address: number): string => `X${String(address)}`;

/**
 * The profile an extra unit is built from, as the bench's are: C2 presents Tc, and C5 presents Tc
 * beside three RGBWAF channels (ADR 0025).
 */
export function extraProfile(extra: ExtraUnit): Da5lProfile {
  return da5l(extra.lightType, 'tc');
}

/** Check a list of extra units from anywhere. Returns them in address order, or a reason. */
export function parseExtras(input: unknown): ExtraUnit[] | string {
  if (!Array.isArray(input)) return 'Extra drivers are a list.';
  if (input.length > MAX_EXTRAS)
    return `At most ${String(MAX_EXTRAS)} simulated drivers can be added.`;
  const out: ExtraUnit[] = [];
  for (const item of input as unknown[]) {
    if (typeof item !== 'object' || item === null || Array.isArray(item))
      return 'An extra driver is an object.';
    const o = item as Record<string, unknown>;
    for (const k of Object.keys(o))
      if (k !== 'address' && k !== 'lightType') return `Unknown key ${k.slice(0, 40)}.`;
    const address = o['address'];
    const lightType = o['lightType'];
    if (
      typeof address !== 'number' ||
      !Number.isInteger(address) ||
      address < EXTRA_MIN_ADDRESS ||
      address > 63
    )
      return `An extra driver's address is from ${String(EXTRA_MIN_ADDRESS)} to 63.`;
    if (lightType !== 'C2' && lightType !== 'C5') return 'An extra driver is a C2 or a C5.';
    if (out.some((e) => e.address === address))
      return `Two drivers cannot share address ${String(address)}.`;
    out.push({ address, lightType });
  }
  return out.sort((a, b) => a.address - b.address);
}

/** The first extra that sits on an address tape B uses in this light type, or undefined for none. */
export function extraClash(extras: readonly ExtraUnit[], type: TapeBType): ExtraUnit | undefined {
  const taken = tapeBAddresses(type);
  return extras.find((e) => taken.includes(e.address));
}

/**
 * The address to offer for the next extra: the lowest free one from 6 up, which suits tape B in
 * either light type. Undefined when none is free.
 */
export function suggestExtraAddress(extras: readonly ExtraUnit[]): number | undefined {
  for (let n = EXTRA_SUGGESTED_FROM; n <= 63; n++)
    if (!extras.some((e) => e.address === n)) return n;
  return undefined;
}
