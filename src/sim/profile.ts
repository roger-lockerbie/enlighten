/**
 * The Skydance DA5-L profile (`docs/research/da5-l.md`, `docs/research/dali.md` section 16).
 *
 * Every behaviour the research could not confirm is a setting here, with a default, the source of
 * that default and the hardware-day check that settles it. Nothing below is a hard-coded guess in
 * the model. These settings shape the simulated bench only (SPEC R1.6): the governor never takes
 * its assumptions about hardware from them.
 */

/**
 * 5C is five plain dimmers in one driver: five short addresses in a row from the one set on the
 * buttons, one for each output, each device type 6 only (da5-l.md, second bench session). One
 * `Da5lProfile` in 5C is one of the five.
 */
export type LightType = 'C1' | 'C2' | 'C3' | 'C4' | 'C5' | '5C';

/**
 * How a colour light type presents colour on the bus.
 * - C2: `tc` (Tc capable) or `rgbwaf` (two linked RGBWAF channels).
 * - C5: `rgbwaf` (five channels, W warm and A cool) or `tc` (Tc beside three RGB channels).
 * C1 has no colour. C3 and C4 are RGBWAF with three and four channels.
 */
export type Presentation = 'tc' | 'rgbwaf';

/** What each of the five output terminals carries. */
export type Terminal = 'R' | 'G' | 'B' | 'W' | 'WW' | 'CW' | 'mono' | 'unused';

/** What an output of a DA5-L in 5C can carry. */
export type OutputLabel = 'R' | 'G' | 'B' | 'WW' | 'CW';

/** Which of the five outputs a gear in 5C is, by its place in the row of addresses. */
export type OutputIndex = 0 | 1 | 2 | 3 | 4;

/** The label of each output in 5C, in address order. */
export type OutputOrder = readonly [
  OutputLabel,
  OutputLabel,
  OutputLabel,
  OutputLabel,
  OutputLabel,
];

export const OUTPUT_INDEXES: readonly OutputIndex[] = [0, 1, 2, 3, 4];

/** The five output terminals in the order printed on the unit (da5-l.md light types). */
export const TERMINAL_ORDER: OutputOrder = ['R', 'G', 'B', 'WW', 'CW'];

/**
 * The order the five addresses in 5C are taken to drive the outputs in, until the bench settles it:
 * the terminal order on the label. The DA4-L manual gives its channels consecutive addresses the
 * same way.
 */
export const DEFAULT_OUTPUTS_5C: OutputOrder = TERMINAL_ORDER;

export interface TcLimits {
  /** Mirek. Coolest is the smallest number. */
  readonly coolest: number;
  readonly warmest: number;
  readonly physicalCoolest: number;
  readonly physicalWarmest: number;
}

export interface Da5lSettings {
  physicalMinimum: number;
  maxLowerPullsDown: boolean;
  minRaiseLifts: boolean;
  fadeFromOff: 'jump-to-min' | 'from-zero';
  commandDuringFade: 'from-present' | 'from-target';
  queryDuringFade: 'present' | 'target';
  dapcZeroWithFade: 'fade-to-min-then-off' | 'immediate';
  powerUpOutput: 'off' | 'max';
  systemFailure: 'step' | 'fade';
  busReturn: 'stays' | 'power-on-level';
  sendTwiceCancelledByOtherFrame: boolean;
  enableDeviceTypeForm: 'both' | 'once' | 'before-each';
  temporaryClearedAfterActivate: boolean;
  colourFade: 'fade-time' | 'instant';
  tcOutOfLimits: 'clamp-and-flag' | 'ignore';
  storedColour: 'temporary-or-mask' | 'temporary-or-actual';
  channelLaw: 'linear' | 'curve';
  tcMix: 'constant-total' | 'both-high-middle';
  goToLastActiveWhenOn: 'no-change' | 'go';
  upDownRounding: 'accumulate' | 'round-each';
  identify: 'flash-min-max' | 'none';
  reset: 'immediate' | 'fade';
  deviceTypes: 'dt6-and-dt8' | 'dt8-only';
  tcLimits: TcLimits;
  pwmSteps: number;
  acceptsLinearCurve: boolean;
  autoActivation: boolean;
  minFastFadeCount: number;
  rgbwafControl: number;
  c2Terminals: readonly Terminal[];
  c5Whites: 'w-warm-a-cool' | 'w-cool-a-warm';
  /** What each of the five addresses drives in 5C, first address first. */
  outputs5C: OutputOrder;
  /** A stored Tc of 65535 (no change) applied while the RGBWAF channels are lit. */
  maskedTcStored: 'keeps-type' | 'to-tc';
  /** A temporary colour of "no change" (Tc 65535, or every channel 255), then ACTIVATE, on gear with both. */
  maskedLoad: 'switches-type' | 'no-change';
  /** The temporary colour after SET SCENE, SET POWER ON LEVEL or SET SYSTEM FAILURE LEVEL. */
  temporaryAfterStore: 'cleared' | 'kept';
  /** Which colour GO TO SCENE shows when the scene has one and a temporary colour is loaded too. */
  waitingColourAtRecall: 'scene-wins' | 'waiting-wins';
  /** Which side QUERY COLOUR STATUS names while a temporary colour is loaded and not activated. */
  colourStatusNames: 'loaded' | 'lit';
  /** A change of colour type (whites to colours or back) on gear with both, when a fade is set. */
  colourTypeChange: 'step' | 'fade';
  factoryPowerOnLevel: number;
  factorySystemFailureLevel: number;
  factoryMaxLevel: number;
  factoryChannelLevel: number;
  factoryTc: 'warmest' | 'coolest';
  tcLimitsStorable: boolean;
  resetStoredColours: 'mask' | 'kept';
  lastActiveAfterReset: 'max' | 'unchanged';
  fastFade27Ms: 675 | 700;
}

export interface SettingInfo {
  readonly key: keyof Da5lSettings;
  readonly unknown: string;
  readonly default: string;
  readonly alternative: string;
  readonly source: string;
  readonly hardwareDay: string;
}

/** Defaults until hardware day, each from the research. */
export const DEFAULT_SETTINGS: Readonly<Da5lSettings> = {
  physicalMinimum: 1,
  maxLowerPullsDown: true,
  minRaiseLifts: true,
  fadeFromOff: 'jump-to-min',
  commandDuringFade: 'from-present',
  queryDuringFade: 'present',
  dapcZeroWithFade: 'fade-to-min-then-off',
  powerUpOutput: 'off',
  systemFailure: 'step',
  busReturn: 'stays',
  sendTwiceCancelledByOtherFrame: true,
  enableDeviceTypeForm: 'both',
  temporaryClearedAfterActivate: true,
  colourFade: 'fade-time',
  tcOutOfLimits: 'clamp-and-flag',
  storedColour: 'temporary-or-mask',
  channelLaw: 'linear',
  tcMix: 'constant-total',
  goToLastActiveWhenOn: 'no-change',
  upDownRounding: 'accumulate',
  identify: 'flash-min-max',
  reset: 'immediate',
  deviceTypes: 'dt6-and-dt8',
  tcLimits: { coolest: 160, warmest: 400, physicalCoolest: 160, physicalWarmest: 400 },
  pwmSteps: 0,
  acceptsLinearCurve: true,
  autoActivation: true,
  minFastFadeCount: 1,
  rgbwafControl: 192,
  c2Terminals: ['WW', 'CW', 'WW', 'CW', 'unused'],
  c5Whites: 'w-warm-a-cool',
  outputs5C: DEFAULT_OUTPUTS_5C,
  maskedTcStored: 'to-tc',
  maskedLoad: 'switches-type',
  temporaryAfterStore: 'kept',
  waitingColourAtRecall: 'scene-wins',
  colourStatusNames: 'loaded',
  colourTypeChange: 'step',
  factoryPowerOnLevel: 254,
  factorySystemFailureLevel: 254,
  factoryMaxLevel: 254,
  factoryChannelLevel: 254,
  factoryTc: 'warmest',
  tcLimitsStorable: true,
  resetStoredColours: 'mask',
  lastActiveAfterReset: 'max',
  fastFade27Ms: 675,
};

/** Where each default comes from and how hardware day settles it. The Devices page lists these. */
export const SETTINGS_INFO: readonly SettingInfo[] = [
  {
    key: 'physicalMinimum',
    unknown: 'The physical minimum',
    default: '1 (0.1%)',
    alternative: '85 (about 1%, as the manual says)',
    source:
      'da5-l.md, measured: both drivers report 1, and level 43 is visibly dimmer than level 85',
    hardwareDay: 'QUERY PHYSICAL MINIMUM (TEST_PLAN 10 part 2)',
  },
  {
    key: 'maxLowerPullsDown',
    unknown: 'Lowering MAX LEVEL pulls the level down',
    default: 'yes, at once',
    alternative: 'no',
    source: 'dali.md section 16; python-dali tests/fakes.py:228-230',
    hardwareDay: 'DAPC 200, SET MAX LEVEL 150, query (part 4)',
  },
  {
    key: 'minRaiseLifts',
    unknown: 'Raising MIN LEVEL lifts the level',
    default: 'yes, at once',
    alternative: 'no',
    source: 'dali.md section 16',
    hardwareDay: 'Level 100, SET MIN LEVEL 150, query (part 5)',
  },
  {
    key: 'fadeFromOff',
    unknown: 'Fade up from off',
    default: 'jump to MIN, then fade',
    alternative: 'fade from level 0',
    source: 'dali.md section 7 and 16',
    hardwareDay: 'Fade time 8 s, DAPC 254 from off, query every 100 ms (part 5)',
  },
  {
    key: 'commandDuringFade',
    unknown: 'A new command during a fade',
    default: 'stops where it is and starts from there',
    alternative: 'starts from the old target',
    source: 'dali.md section 7 and 16',
    hardwareDay: 'A second DAPC mid-fade, and DAPC 255 mid-fade (part 5)',
  },
  {
    key: 'queryDuringFade',
    unknown: 'QUERY ACTUAL LEVEL during a fade',
    default: 'the present level',
    alternative: 'the target',
    source: 'dali.md section 7 and 16',
    hardwareDay: 'The same log (part 5)',
  },
  {
    key: 'dapcZeroWithFade',
    unknown: 'DAPC 0 with a fade time',
    default: 'fade to MIN over the fade time, then off',
    alternative: 'off at once',
    source: 'dali.md section 7 (KL against the DALI-2 text)',
    hardwareDay: 'Fade time 4 s, DAPC 0, log (part 5)',
  },
  {
    key: 'powerUpOutput',
    unknown: 'Output in the first 0.6 s after power-up',
    default: 'off',
    alternative: 'MAX LEVEL',
    source: 'dali.md section 4 and 16; DiiA does not tick "first light under 500 ms"',
    hardwareDay: 'Power-cycle with POWER ON LEVEL 0 and 254, and film it (part 4)',
  },
  {
    key: 'systemFailure',
    unknown: 'System failure: step or fade',
    default: 'step',
    alternative: 'fade',
    source: 'dali.md section 4 and 16',
    hardwareDay: 'Unplug the bus supply for a second (part 4)',
  },
  {
    key: 'busReturn',
    unknown: 'What happens when the bus returns',
    default: 'the level stays',
    alternative: 'POWER ON LEVEL',
    source: 'dali.md section 16',
    hardwareDay: 'Unplug the bus supply for a second (part 4)',
  },
  {
    key: 'sendTwiceCancelledByOtherFrame',
    unknown: 'Does a frame to another address cancel a send-twice pair',
    default: 'yes',
    alternative: 'no',
    source: 'dali.md section 6 (Beckhoff TC3 [9837733003])',
    hardwareDay: 'SET MAX LEVEL, a DAPC to the other driver, SET MAX LEVEL again (part 5)',
  },
  {
    key: 'enableDeviceTypeForm',
    unknown: 'ENABLE DEVICE TYPE before each copy of a send-twice DT8 command',
    default: 'accept both forms, and log which arrived',
    alternative: 'only once, or only before each copy',
    source: 'dali.md section 6; hasseb.md section 2',
    hardwareDay: 'STORE GEAR FEATURES/STATUS through the hasseb, then read back (part 3)',
  },
  {
    key: 'temporaryClearedAfterActivate',
    unknown: 'Temporary colour after ACTIVATE',
    default: 'cleared to MASK',
    alternative: 'kept',
    source: 'dali.md section 11 and 16',
    hardwareDay: 'QUERY COLOUR VALUE selector 208 before and after (part 5)',
  },
  {
    key: 'colourFade',
    unknown: 'Colour fades',
    default: 'use the fade time',
    alternative: 'instant',
    source: 'dali.md section 11 and 16 (Ozuno, Dynalite)',
    hardwareDay: 'Fade time 4 s, ACTIVATE a new Tc, watch (part 5)',
  },
  {
    key: 'tcOutOfLimits',
    unknown: 'Tc outside the limits',
    default: 'clamped, with colour status bit 1 set',
    alternative: 'ignored',
    source: 'dali.md section 11; python-dali tests/fakes.py:442-448',
    hardwareDay: 'Request 1000 mirek, then read Tc and the status (part 5)',
  },
  {
    key: 'storedColour',
    unknown: 'What SET SCENE, SET POWER ON LEVEL and SET SYSTEM FAILURE LEVEL store as colour',
    default: 'the temporary colour if set, otherwise MASK',
    alternative: 'the temporary colour if set, otherwise the actual colour',
    source: 'dali.md section 9 and 16',
    hardwareDay: 'Store each with and without a temporary colour (part 5)',
  },
  {
    key: 'channelLaw',
    unknown: 'RGBWAF channel level against arc level',
    default: 'output = curve(arc level) x channel / 254',
    alternative: 'output = curve(arc level) x curve(channel)',
    source: 'dali.md section 11; da5-l.md unknowns',
    hardwareDay: 'Lux sweeps of one channel (part 6)',
  },
  {
    key: 'tcMix',
    unknown: 'Tc mixing law',
    default: 'linear cross-fade at constant total (placeholder)',
    alternative: 'both channels high in the middle',
    source: 'da5-l.md profile defaults',
    hardwareDay: 'Sweep Tc at a fixed level with a lux meter (part 6)',
  },
  {
    key: 'goToLastActiveWhenOn',
    unknown: 'GO TO LAST ACTIVE LEVEL when already on',
    default: 'no change',
    alternative: 'goes to the last active level',
    source: 'dali.md section 16',
    hardwareDay: 'Send it at a known level and query (part 5)',
  },
  {
    key: 'upDownRounding',
    unknown: 'UP and DOWN step rounding',
    default: 'accumulate fractions',
    alternative: 'round each command',
    source: 'dali.md section 7 and 16',
    hardwareDay: 'Twenty UPs at fade rate 15, query after each (part 5)',
  },
  {
    key: 'identify',
    unknown: 'IDENTIFY DEVICE on the DA5-L',
    default: 'flash between MIN and MAX for 10 s',
    alternative: 'nothing visible',
    source: 'dali.md section 13 and 16',
    hardwareDay: 'Only with the tapes covered, once (part 5)',
  },
  {
    key: 'reset',
    unknown: 'RESET: immediate or faded',
    default: 'immediate',
    alternative: 'faded over the old fade time',
    source: 'dali.md section 5 and 16',
    hardwareDay: 'Covered tapes, once (part 5)',
  },
  {
    key: 'deviceTypes',
    unknown: 'Device types reported in the colour light types',
    default: 'DT6 and DT8 (certified to parts 207 and 209)',
    alternative: 'DT8 only',
    source: 'da5-l.md certification and unknowns',
    hardwareDay: 'QUERY DEVICE TYPE and QUERY NEXT DEVICE TYPE (part 2)',
  },
  {
    key: 'tcLimits',
    unknown: 'Tc limits',
    default: '2500 to 6250 K (400 to 160 mirek), as both drivers report them',
    alternative: 'any limits',
    source: 'da5-l.md, measured on hardware day',
    hardwareDay: 'QUERY COLOUR VALUE 128 to 131 (part 2)',
  },
  {
    key: 'pwmSteps',
    unknown: 'PWM steps at FA',
    default: 'no quantisation (0)',
    alternative: 'about 750 steps for FA (16 kHz), or about 6,000 for F2 (2 kHz)',
    source:
      'da5-l.md, second bench session: 750 fits what was seen at FA, where a 4000 K white is dark at level 1 and lit at level 5, and one channel alone is lit at level 1. Not a measured step count',
    hardwareDay: 'Count distinct lux readings at the bottom of the range (part 6)',
  },
  {
    key: 'acceptsLinearCurve',
    unknown: 'Whether SELECT DIMMING CURVE to linear is honoured',
    default: 'yes (the worse case for the ceiling)',
    alternative: 'no',
    source: 'dali.md section 12; da5-l.md',
    hardwareDay: 'QUERY DIMMING CURVE (part 2). The app never sends the command.',
  },
  {
    key: 'autoActivation',
    unknown: 'Automatic activation as shipped',
    default: 'on (the reset value)',
    alternative: 'off',
    source: 'dali.md section 5 and 11',
    hardwareDay: 'QUERY GEAR FEATURES/STATUS bit 0 (part 2)',
  },
  {
    key: 'minFastFadeCount',
    unknown: 'Fast fade time support',
    default: '1',
    alternative: '0 (not supported), or a higher minimum count up to 27',
    source: 'da5-l.md, measured: both drivers answer 1 to QUERY MIN FAST FADE TIME',
    hardwareDay: 'QUERY MIN FAST FADE TIME (part 2)',
  },
  {
    key: 'rgbwafControl',
    unknown: 'RGBWAF control as shipped',
    default: '192',
    alternative: 'any control byte',
    source: 'da5-l.md, measured: driver B answers 192 as shipped and after a change of light type',
    hardwareDay: 'QUERY RGBWAF CONTROL (part 2)',
  },
  {
    key: 'c2Terminals',
    unknown: 'C2 terminal order',
    default: 'WW, CW, WW, CW, unused (from the DA4-L sibling)',
    alternative: 'any order',
    source: 'da5-l.md light types; DA4-L manual',
    hardwareDay: 'Light each white in turn and look (part 6)',
  },
  {
    key: 'c5Whites',
    unknown: 'Channel to colour mapping in C5',
    default: 'W warm, A cool (the label order R, G, B, WW, CW)',
    alternative: 'W cool, A warm',
    source: 'da5-l.md colour accounts and unknowns',
    hardwareDay: 'QUERY ASSIGNED COLOUR, then light each white in turn (part 2 and part 6)',
  },
  {
    key: 'outputs5C',
    unknown: 'Which address drives which output in 5C',
    default: 'R, G, B, WW, CW from the first address up (the label order)',
    alternative: 'any order',
    source:
      'da5-l.md light types: the terminal order on the label. The DA4-L manual gives CH1 address A and CH2 address A+1',
    hardwareDay:
      'In 5C, light one address at a time and see which output comes on (TEST_PLAN part 10)',
  },
  {
    key: 'maskedTcStored',
    unknown: 'A stored colour temperature of 65535 applied while RGB is lit (C5)',
    default: 'the colour type goes to Tc, and the whites light at the last colour temperature',
    alternative: 'no change: the colours stay lit',
    source:
      'da5-l.md, second bench session: tape B on red went to white as the bus dropped, with 65535 stored as the failure colour',
    hardwareDay: 'On driver B with RGB lit, pull the bus supply with the profile written (part 4)',
  },
  {
    key: 'maskedLoad',
    unknown: 'A temporary colour of "no change", then ACTIVATE (C5)',
    default: 'the gear goes to the side that was loaded, at the colour that side last had',
    alternative: 'nothing changes',
    source:
      'da5-l.md, second bench session: a Tc of 65535 and ACTIVATE took tape B from red to its whites, and RGB levels of 255 and ACTIVATE took it back to red',
    hardwareDay:
      'Settled at the second bench session (part 4 of its walk-through). Not tried with a fade set',
  },
  {
    key: 'temporaryAfterStore',
    unknown: 'The temporary colour after SET SCENE, SET POWER ON LEVEL or SET SYSTEM FAILURE LEVEL',
    default: 'it stays loaded, and the next ACTIVATE or level command brings it in',
    alternative: 'the store uses it up, and nothing is left waiting',
    source:
      'IEC 62386-209 as read in dali.md section 11: only ACTIVATE and a level command use the temporary colour. The bench points the other way and has not settled it: on hardware day, with a colour loaded, POWER ON LEVEL stored and then SYSTEM FAILURE LEVEL stored, the failure colour stayed as shipped, as if the second store had no colour to take (S12-D2)',
    hardwareDay:
      'Load a colour, send SET SCENE, then a level, and see whether the colour comes in (TEST_PLAN part 9)',
  },
  {
    key: 'waitingColourAtRecall',
    unknown: 'GO TO SCENE to a scene with a colour, while a temporary colour is loaded',
    default: 'the scene’s colour shows, and the temporary colour stays loaded',
    alternative:
      'the temporary colour comes in with the level, and the scene’s colour does not show',
    source:
      'No source. A look written from the Looks page lost its colour on tape A at the second bench session, with a "no change" colour left loaded after the store (S12-G5). This is one of three readings that fit',
    hardwareDay:
      'Store a scene with a colour, load a Tc of 65535 with no ACTIVATE, then GO TO SCENE (BENCH_SESSION_3 part 2f)',
  },
  {
    key: 'colourStatusNames',
    unknown: 'QUERY COLOUR STATUS while a temporary colour is loaded and not activated',
    default: 'it names the side of the loaded colour, not the side that is lit',
    alternative: 'it names the side that is lit',
    source:
      'da5-l.md, second bench session: with red loaded and the whites lit the status read 128, and the other way round it read 32',
    hardwareDay:
      'Settled at the second bench session (part 9 of its walk-through), for a change of side on driver B',
  },
  {
    key: 'colourTypeChange',
    unknown: 'A change between the whites and the colours with a fade time set (C5)',
    default: 'a step: the new side lights at once at its new colour',
    alternative: 'a fade from the values the new side last held, lit or not',
    source:
      'da5-l.md, measured on hardware day: the whites went out at the ACTIVATE, with no fade set',
    hardwareDay:
      'Driver B at a white, fade time 4 s, then rgb: watch for a step or a fade (part 5)',
  },
  {
    key: 'factoryPowerOnLevel',
    unknown: 'POWER ON LEVEL as shipped',
    default: '254 (the DALI reset value)',
    alternative: 'any level, or 255 (MASK) as Lunatone ships',
    source: 'dali.md section 4 (LUNA); da5-l.md profile defaults',
    hardwareDay: 'QUERY POWER ON LEVEL before any write (part 2)',
  },
  {
    key: 'factorySystemFailureLevel',
    unknown: 'SYSTEM FAILURE LEVEL as shipped',
    default: '254 (the DALI reset value)',
    alternative: 'any level, or 255',
    source: 'dali.md section 4; da5-l.md profile defaults',
    hardwareDay: 'QUERY SYSTEM FAILURE LEVEL before any write (part 2)',
  },
  {
    key: 'factoryMaxLevel',
    unknown: 'MAX LEVEL as shipped',
    default: '254 (the DALI reset value)',
    alternative: 'any level',
    source: 'dali.md section 3; da5-l.md profile defaults',
    hardwareDay: 'QUERY MAX LEVEL before any write (part 2)',
  },
  {
    key: 'factoryChannelLevel',
    unknown: 'RGBWAF channel levels as shipped',
    default: '254 on every channel (the worst case for the ceiling)',
    alternative: 'any level',
    source: 'No source. Chosen as the worst case.',
    hardwareDay: 'QUERY COLOUR VALUE selectors 233 to 238 before any write (part 2)',
  },
  {
    key: 'factoryTc',
    unknown: 'Colour temperature as shipped',
    default: 'the physical warmest limit',
    alternative: 'the physical coolest limit',
    source: 'No source.',
    hardwareDay: 'QUERY COLOUR VALUE selector 226 before any write (part 2)',
  },
  {
    key: 'tcLimitsStorable',
    unknown: 'Whether Tc limits can be stored',
    default: 'yes',
    alternative: 'no',
    source: 'da5-l.md unknowns',
    hardwareDay:
      'STORE COLOUR TEMPERATURE Tc LIMIT, then read back (part 2, with the expert unlock)',
  },
  {
    key: 'resetStoredColours',
    unknown: 'DT8 power-on and failure colours after RESET',
    default: 'MASK',
    alternative: 'kept',
    source: 'dali.md section 5 ("manufacturer dependent")',
    hardwareDay: 'Read them back after the covered-tape RESET (part 5)',
  },
  {
    key: 'lastActiveAfterReset',
    unknown: 'The DALI-2 last active level after RESET',
    default: 'MAX LEVEL (254)',
    alternative: 'unchanged',
    source: 'dali.md section 5',
    hardwareDay: 'GO TO LAST ACTIVE LEVEL after the covered-tape RESET and OFF (part 5)',
  },
  {
    key: 'fastFade27Ms',
    unknown: 'Fast fade time at a count of 27',
    default: '675 ms (25 ms a count)',
    alternative: "700 ms (Beckhoff's table)",
    source: 'dali.md section 7 (PD gear/led.py against TC3)',
    hardwareDay: 'Only if QUERY MIN FAST FADE TIME shows support: time a fade at count 27 (part 5)',
  },
];

export interface Da5lProfile {
  readonly lightType: LightType;
  readonly presentation: Presentation;
  readonly settings: Readonly<Da5lSettings>;
  /** In 5C only: which of the driver's five outputs this gear is. */
  readonly output?: OutputIndex;
}

/** A DA5-L's profile. `output` counts in 5C only, where it is 0 unless given. */
export function da5l(
  lightType: LightType,
  presentation: Presentation = 'tc',
  settings: Partial<Da5lSettings> = {},
  output: OutputIndex = 0,
): Da5lProfile {
  const defaultPresentation: Presentation = lightType === 'C2' ? 'tc' : 'rgbwaf';
  return {
    lightType,
    presentation: lightType === 'C2' || lightType === 'C5' ? presentation : defaultPresentation,
    settings: { ...DEFAULT_SETTINGS, ...settings },
    ...(lightType === '5C' ? { output } : {}),
  };
}

/**
 * Driver A on the bench: C2 with tape A. Driver B: C5 with tape B (SPEC R14.1). As measured, C5
 * reports Tc beside three RGBWAF channels and lights one side at a time (ADR 0025).
 */
export const benchA = (s: Partial<Da5lSettings> = {}) => da5l('C2', 'tc', s);
export const benchB = (s: Partial<Da5lSettings> = {}) => da5l('C5', 'tc', s);
/** C5 presenting five RGBWAF channels and no Tc: not what the bench measured, kept for tests. */
export const channelsB = (s: Partial<Da5lSettings> = {}) => da5l('C5', 'rgbwaf', s);

export interface ColourModel {
  readonly dt8: boolean;
  readonly tc: boolean;
  /** RGBWAF channels the gear reports (0 to 6). */
  readonly channels: number;
  /** QUERY ASSIGNED COLOUR for channels 0 to 5: 0 not assigned, 1 red, 2 green, 3 blue, 4 white, 5 amber, 255 no such channel. */
  readonly assigned: readonly number[];
  /** What each terminal carries. */
  readonly terminals: readonly Terminal[];
  /** For each terminal: the RGBWAF channel it follows, 'warm' or 'cool' for Tc, 'arc' for C1 and 5C, or none. */
  readonly sources: readonly (number | 'warm' | 'cool' | 'arc' | null)[];
}

export function colourModel(p: Da5lProfile): ColourModel {
  const none = [255, 255, 255, 255, 255, 255];
  switch (p.lightType) {
    case 'C1':
      return {
        dt8: false,
        tc: false,
        channels: 0,
        assigned: none,
        terminals: ['mono', 'mono', 'mono', 'mono', 'mono'],
        sources: ['arc', 'arc', 'arc', 'arc', 'arc'],
      };
    case 'C2': {
      const t = p.settings.c2Terminals;
      if (p.presentation === 'tc') {
        return {
          dt8: true,
          tc: true,
          channels: 0,
          assigned: none,
          terminals: t,
          sources: t.map((x) => (x === 'WW' ? 'warm' : x === 'CW' ? 'cool' : null)),
        };
      }
      return {
        dt8: true,
        tc: false,
        channels: 2,
        assigned: [4, 5, 255, 255, 255, 255],
        terminals: t,
        sources: t.map((x) => (x === 'WW' ? 0 : x === 'CW' ? 1 : null)),
      };
    }
    case 'C3':
      return {
        dt8: true,
        tc: false,
        channels: 3,
        assigned: [1, 2, 3, 255, 255, 255],
        terminals: ['R', 'G', 'B', 'unused', 'unused'],
        sources: [0, 1, 2, null, null],
      };
    case 'C4':
      return {
        dt8: true,
        tc: false,
        channels: 4,
        assigned: [1, 2, 3, 4, 255, 255],
        terminals: ['R', 'G', 'B', 'W', 'unused'],
        sources: [0, 1, 2, 3, null],
      };
    case 'C5':
      if (p.presentation === 'tc') {
        return {
          dt8: true,
          tc: true,
          channels: 3,
          // The bench read no colour assigned to any of the three (hardware day).
          assigned: [0, 0, 0, 255, 255, 255],
          terminals: TERMINAL_ORDER,
          sources: [0, 1, 2, 'warm', 'cool'],
        };
      }
      return {
        dt8: true,
        tc: false,
        channels: 5,
        assigned: [1, 2, 3, 4, 5, 255],
        terminals: TERMINAL_ORDER,
        sources: p.settings.c5Whites === 'w-warm-a-cool' ? [0, 1, 2, 3, 4] : [0, 1, 2, 4, 3],
      };
    case '5C': {
      // The one output keeps its own place among the driver's five terminals, so five of these line
      // up with one gear in C5.
      const mine = p.settings.outputs5C[p.output ?? 0];
      return {
        dt8: false,
        tc: false,
        channels: 0,
        assigned: none,
        terminals: TERMINAL_ORDER.map((t) => (t === mine ? t : 'unused')),
        sources: TERMINAL_ORDER.map((t) => (t === mine ? 'arc' : null)),
      };
    }
  }
}

/** How a level is shared between the two whites, each 0 to 1. */
export interface WhiteShares {
  readonly warm: number;
  readonly cool: number;
}

/**
 * The law for sharing a level between the warm and cool whites at a colour temperature: linear in
 * mirek between the physical limits. At constant total the two shares add up to 1. The other law,
 * `both-high-middle`, runs both whites high in the middle. Which one the DA5-L follows is a
 * placeholder until it is measured (the `tcMix` setting).
 */
export function whiteShares(
  mirek: number,
  limits: Pick<TcLimits, 'physicalCoolest' | 'physicalWarmest'> = DEFAULT_SETTINGS.tcLimits,
  law: Da5lSettings['tcMix'] = 'constant-total',
): WhiteShares {
  const span = limits.physicalWarmest - limits.physicalCoolest;
  const warm = span > 0 ? Math.min(1, Math.max(0, (mirek - limits.physicalCoolest) / span)) : 0.5;
  const cool = 1 - warm;
  return law === 'constant-total'
    ? { warm, cool }
    : { warm: Math.min(1, 2 * warm), cool: Math.min(1, 2 * cool) };
}

/** The device types QUERY DEVICE TYPE reports. */
export function deviceTypes(p: Da5lProfile): number[] {
  if (p.lightType === 'C1' || p.lightType === '5C') return [6];
  return p.settings.deviceTypes === 'dt6-and-dt8' ? [6, 8] : [8];
}

/**
 * Relative luminance weight of each terminal, for the flash limit (SPEC S3.1).
 * Placeholders until the tapes are measured: Rec. 709 weights for R, G and B, 1 for whites.
 */
export const LUMINANCE_WEIGHT: Readonly<Record<Terminal, number>> = {
  R: 0.2126,
  G: 0.7152,
  B: 0.0722,
  W: 1,
  WW: 1,
  CW: 1,
  mono: 1,
  unused: 0,
};
