/**
 * Tape B's light type (ADR 0029). The driver is set to C5 or 5C at its own buttons: DALI has no command
 * for it. The app has one setting that says which it should be, and this finds out which it is, so
 * the app never drives five outputs as one light, or one light as five, by mistake.
 *
 * In C5 the driver answers at address 1 with device types 6 and 8. In 5C it answers at 1 to 5 with
 * type 6 only, and each output gives its place, 0 to 4, in memory bank 0 (da5-l.md, second bench
 * session). A lost reply is never read as a difference: it is asked again, and then said to be not
 * known.
 */
import { broadcast, short } from '../dali/address.ts';
import type { Command } from '../dali/codec.ts';
import { typeLists, type Submit } from '../safety/profile.ts';
import type { OutputOrder } from '../sim/profile.ts';
import { tapeBAddresses, type TapeBType } from '../sim/settings.ts';
import type { HeldAt } from '../safety/governor.ts';
import { colourFeatures } from './inventory.ts';
import { answers, send } from './submit.ts';

/** Every address tape B can be at in either light type. */
export const TAPE_B_ADDRESSES: readonly number[] = tapeBAddresses('5C');
/** Those, and a driver that lost its address when its light type was changed. */
export const TAPE_B_ANYWHERE: readonly HeldAt[] = [...TAPE_B_ADDRESSES, 'unaddressed'];
/** The address tape B goes by in the app, in both light types. */
export const TAPE_B = TAPE_B_ADDRESSES[0] ?? 1;
/** The group the app keeps the five outputs in. */
export const TAPE_B_GROUP = 15;
/** Where memory bank 0 keeps the place of this output in its driver. */
const PLACE_IN_BANK_0 = 0x1a;
/** How often a silent address is asked before it counts as empty, as a scan does. */
const TRIES = 3;

export type TapeBState =
  /** Not looked at yet. */
  | 'unknown'
  | 'checking'
  /** The driver is in the light type the app is set to. */
  | 'matches'
  /** It is in the other one. */
  | 'differs'
  /** The driver lost its address, as it does when its light type is changed. */
  | 'no-address'
  | 'absent'
  /** Two drivers answer at one address. */
  | 'shared'
  /** Something else is at tape B's address. */
  | 'other'
  /** Replies were lost, so it cannot be said. */
  | 'unsure';

export interface TapeBView {
  /** What the app is set to. */
  readonly type: TapeBType;
  readonly order: OutputOrder;
  readonly state: TapeBState;
  /** What was found, and what to do, in words. */
  readonly text: string;
  /** The button steps that make the driver match, when it does not. */
  readonly steps: readonly string[];
  /** True while nothing but OFF is sent to tape B. */
  readonly held: boolean;
}

/** What was found at tape B's addresses. */
export type Found =
  | { readonly kind: 'C5' }
  | { readonly kind: '5C' }
  | { readonly kind: 'no-address' }
  | { readonly kind: 'absent' }
  | { readonly kind: 'shared'; readonly address: number }
  | { readonly kind: 'other'; readonly what: string }
  | { readonly kind: 'unsure'; readonly what: string };

type Heard = number | 'none' | 'collision';

interface Asked {
  readonly present: boolean;
  readonly shared: boolean;
  /** Undefined when a reply was lost part way. */
  readonly types: readonly number[] | undefined;
}

const LABEL = 'tape B light type';
const ask = async (submit: Submit, ...c: Command[]): Promise<Heard> =>
  (await answers(submit, c, 'internal', LABEL)).at(-1) ?? 'none';

/** The device types at an address. Undefined when a reply was lost. */
async function typesAt(submit: Submit, n: number): Promise<number[] | 'shared' | undefined> {
  const address = short(n);
  const first = await ask(submit, { id: 'QUERY_DEVICE_TYPE', address });
  if (first === 'collision') return 'shared';
  if (first === 'none') return undefined;
  if (first !== 255) return first === 254 ? [] : [first];
  for (const list of typeLists(address)) {
    const heard = await answers(submit, list, 'internal', LABEL);
    if (heard.includes('collision')) return 'shared';
    const end = heard.indexOf(254);
    const types = heard.slice(1, Math.max(end, 1)).filter((x) => typeof x === 'number');
    // One lost on the way makes the list short of what came before its end.
    if (heard[0] === 255 && end > 0 && types.length === end - 1) return types;
  }
  return undefined;
}

async function look(submit: Submit, n: number): Promise<Asked> {
  const address = short(n);
  let present = false;
  for (let i = 0; i < TRIES && !present; i++) {
    const r = await ask(submit, { id: 'QUERY_CONTROL_GEAR_PRESENT', address });
    if (r === 'collision') return { present: true, shared: true, types: undefined };
    present = r !== 'none';
  }
  if (!present) return { present: false, shared: false, types: undefined };
  // One lost reply in the list of types is asked for again before it is called lost.
  for (let i = 0; i < 2; i++) {
    const types = await typesAt(submit, n);
    if (types === 'shared') return { present: true, shared: true, types: undefined };
    if (types !== undefined) return { present: true, shared: false, types };
  }
  return { present: true, shared: false, types: undefined };
}

const isDimmer = (a: Asked): boolean => a.types?.length === 1 && a.types[0] === 6;

/** Ask addresses 1 to 5 what is there. It reads only, and takes about 2 to 4 s through the hasseb. */
export async function findTapeB(submit: Submit): Promise<Found> {
  const first = await look(submit, TAPE_B);
  if (first.shared) return { kind: 'shared', address: TAPE_B };
  if (!first.present) {
    const missing = await ask(submit, { id: 'QUERY_MISSING_SHORT_ADDRESS', address: broadcast });
    return missing === 'none' ? { kind: 'absent' } : { kind: 'no-address' };
  }
  if (first.types === undefined)
    return { kind: 'unsure', what: `A${String(TAPE_B)} did not finish saying what it is` };
  if (first.types.includes(8)) {
    let byte: Heard = 'none';
    for (let i = 0; i < 2 && typeof byte !== 'number'; i++)
      byte = await ask(submit, {
        id: 'DT8_QUERY_COLOUR_TYPE_FEATURES',
        address: short(TAPE_B),
      });
    if (typeof byte !== 'number')
      return { kind: 'unsure', what: `A${String(TAPE_B)} did not say which colours it takes` };
    const c = colourFeatures(byte);
    return c.tc && c.channels > 0
      ? { kind: 'C5' }
      : { kind: 'other', what: c.tc ? 'a driver with whites only' : 'a driver with colours only' };
  }
  if (!isDimmer(first)) return { kind: 'other', what: 'a driver that is neither' };
  const silent: number[] = [];
  for (const n of TAPE_B_ADDRESSES.slice(1)) {
    const a = await look(submit, n);
    if (a.shared) return { kind: 'shared', address: n };
    if (!a.present) silent.push(n);
    else if (a.types === undefined)
      return { kind: 'unsure', what: `A${String(n)} did not finish saying what it is` };
    else if (!isDimmer(a))
      return { kind: 'other', what: `a plain dimmer, with a different driver at A${String(n)}` };
  }
  if (silent.length === TAPE_B_ADDRESSES.length - 1)
    return { kind: 'other', what: 'a single plain dimmer' };
  if (silent.length > 0)
    return {
      kind: 'unsure',
      what: `${silent.map((n) => `A${String(n)}`).join(', ')} did not answer`,
    };
  // Five plain dimmers in a row could be five drivers. The place each gives says they are one.
  for (const [place, n] of TAPE_B_ADDRESSES.entries()) {
    let said: Heard = 'none';
    for (let i = 0; i < 2 && typeof said !== 'number'; i++)
      said = await ask(
        submit,
        { id: 'DTR1', value: 0 },
        { id: 'DTR0', value: PLACE_IN_BANK_0 },
        { id: 'READ_MEMORY_LOCATION', address: short(n) },
      );
    if (typeof said !== 'number')
      return { kind: 'unsure', what: `A${String(n)} did not say which output it is` };
    if (said !== place)
      return {
        kind: 'other',
        what: `five plain dimmers that are not the outputs of one driver in order (A${String(n)} says it is output ${String(said + 1)})`,
      };
  }
  return { kind: '5C' };
}

const addressStep =
  'Press one button once to show the address, set 01 with up or down, and leave the buttons alone until the display settles.';

/** How to set the driver at its buttons (da5-l.md, second bench session). */
function buttonSteps(type: TapeBType): string[] {
  return [
    'On tape B’s driver, hold both buttons for about two seconds until the light type shows.',
    `Press up or down until it shows ${type}, then leave the buttons alone until the display settles. The driver resets: it comes on at full and the display shows FF.`,
    addressStep,
    'Choose Check again.',
  ];
}

const other = (t: TapeBType): TapeBType => (t === 'C5' ? '5C' : 'C5');

/** What a finding means for the app's setting. */
export function judgeTapeB(
  type: TapeBType,
  found: Found,
): Pick<TapeBView, 'state' | 'text' | 'steps' | 'held'> {
  const at = type === 'C5' ? 'address 1' : 'addresses 1 to 5';
  switch (found.kind) {
    case 'C5':
    case '5C':
      return found.kind === type
        ? {
            state: 'matches',
            text: `Tape B’s driver is in ${type}, at ${at}.`,
            steps: [],
            held: false,
          }
        : {
            state: 'differs',
            text: `The app is set to ${type}, and tape B’s driver is in ${found.kind}. Tape B is left alone until they agree. Change the driver, or set the app to ${other(type)}.`,
            steps: buttonSteps(type),
            held: true,
          };
    case 'no-address':
      return {
        state: 'no-address',
        text: 'Nothing answers at address 1, and a driver on the bus has no address. A driver loses its address when its light type is changed, and its display shows FF.',
        steps: [addressStep, 'Choose Check again.'],
        held: true,
      };
    case 'absent':
      return {
        state: 'absent',
        text: 'Nothing answers at address 1. Tape B’s driver may have no power, or be at another address.',
        steps: ['Check the driver’s power and the DALI pair.', addressStep, 'Choose Check again.'],
        held: type === '5C',
      };
    case 'shared':
      return {
        state: 'shared',
        text: `Two drivers answer at address ${String(found.address)}. In 5C, tape B takes five addresses in a row from the one on its display, so it has to be set to 01 with nothing else at 1 to 5.`,
        steps: [addressStep, 'Choose Check again.'],
        held: true,
      };
    case 'other':
      return {
        state: 'other',
        text: `The app is set to ${type}, and at address 1 there is ${found.what}.`,
        steps: buttonSteps(type),
        // In C5 the address is driven as whatever it says it is, as before this setting.
        held: type === '5C',
      };
    case 'unsure':
      return {
        state: 'unsure',
        text: `Not known yet: ${found.what}. Choose Check again.`,
        steps: ['Choose Check again.'],
        held: type === '5C',
      };
  }
}

/**
 * Put the five outputs in the app's group and read it back. Returns false when it did not take, or
 * when other gear is in the group: the app then uses single addresses.
 */
export async function groupTapeB(
  submit: Submit,
  groupsOf: (n: number) => number | undefined,
): Promise<void> {
  const bit = 1 << TAPE_B_GROUP;
  const out = TAPE_B_ADDRESSES.filter((n) => ((groupsOf(n) ?? 0) & bit) === 0);
  for (const n of out)
    await send(
      submit,
      [
        { id: 'ADD_TO_GROUP', address: short(n), value: TAPE_B_GROUP },
        { id: 'QUERY_GROUPS_8_15', address: short(n) },
      ],
      'internal',
      'tape B group',
    );
}
