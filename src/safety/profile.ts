/**
 * The inventory scan (SPEC D1, the parts the governor needs) and the gear safety profile (SPEC S1).
 * Both send ordinary transactions through the scheduler and the governor.
 */
import { broadcast, short, type Address } from '../dali/address.ts';
import type { Command } from '../dali/codec.ts';
import { framesForAll, rgbwafCommands, tcCommands } from '../dali/sequences.ts';
import { RESET_OFF_AFTER_MS, type Governor, type Outcome } from './governor.ts';
import type { SendResult, Source, Transaction } from './types.ts';

/** The scheduler's answer to a transaction, as much of it as these runners need. */
export type Submitted =
  | {
      readonly kind: 'done';
      readonly results: readonly SendResult[];
      /** What the governor changed in it, in words. */
      readonly note?: string;
    }
  | { readonly kind: 'refused'; readonly reason: string; readonly retryAt?: number }
  | { readonly kind: 'dropped' | 'fault'; readonly reason: string };

/** `urgent` goes to the head of the queue: only the OFF after an unlocked RESET uses it. */
export type SubmitPriority = 'urgent' | 'interactive' | 'background';

export type Submit = (tx: Transaction, priority?: SubmitPriority) => Promise<Submitted>;

/**
 * Do something again at the time the governor gives, a few times, while the governor holds it. After
 * each wait, `over` says whether something else has made it pointless, and why.
 */
export async function whileHeld(
  go: () => Promise<Submitted>,
  wait: (ms: number) => Promise<void>,
  now: () => number,
  over: () => string | undefined = () => undefined,
): Promise<Submitted> {
  for (let i = 0; ; i++) {
    const r = await go();
    if (r.kind !== 'refused' || i >= 5 || r.retryAt === undefined) return r;
    await wait(Math.max(1, r.retryAt - now()));
    const reason = over();
    if (reason !== undefined) return { kind: 'dropped', reason };
  }
}

/**
 * Wrap a `Submit` so a transaction the governor held is sent again at the time it gives, a few times.
 * Used by the internal runners (the profile, the ceiling), which must not give up at the first refusal.
 */
export function patient(
  submit: Submit,
  wait: (ms: number) => Promise<void>,
  now: () => number,
): Submit {
  return (tx, priority) => whileHeld(() => submit(tx, priority), wait, now);
}

function tx(cmds: readonly Command[], source: Source, label: string): Transaction {
  return { frames: framesForAll(cmds), source, label };
}

/** The reply byte to the last frame of a transaction, or undefined for no reply. Throws on refusal or fault. */
async function ask(
  submit: Submit,
  cmds: readonly Command[],
  source: Source,
  label: string,
): Promise<number | undefined> {
  const r = await submit(tx(cmds, source, label));
  if (r.kind !== 'done') throw new ProfileError(`${label}: ${r.reason}`);
  // A fault ends the transaction as 'fault', not 'done', so the last result here is a real answer.
  const last = r.results[r.results.length - 1];
  return last?.kind === 'reply' ? last.byte : undefined;
}

/**
 * As `ask`, of gear that is there and has to answer: a reply that is lost is asked for again. One lost
 * reply would leave a driver not verified, and tape B held.
 */
async function askAgain(
  submit: Submit,
  cmds: readonly Command[],
  source: Source,
  label: string,
): Promise<number | undefined> {
  for (let i = 1; i < ANSWER_TRIES; i++) {
    const v = await ask(submit, cmds, source, label);
    if (v !== undefined) return v;
  }
  return ask(submit, cmds, source, label);
}

async function send(
  submit: Submit,
  cmds: readonly Command[],
  source: Source,
  label: string,
): Promise<void> {
  const r = await submit(tx(cmds, source, label));
  if (r.kind !== 'done') throw new ProfileError(`${label}: ${r.reason}`);
}

/** True when anything answered the last frame: a reply or a framing error from several at once. */
async function answered(
  submit: Submit,
  cmds: readonly Command[],
  source: Source,
  label: string,
): Promise<boolean> {
  const r = await submit(tx(cmds, source, label));
  if (r.kind !== 'done') throw new ProfileError(`${label}: ${r.reason}`);
  const last = r.results[r.results.length - 1];
  return last?.kind === 'reply' || last?.kind === 'framing-error';
}

export class ProfileError extends Error {}

const q = (id: string, a: Address): Command => ({ id, address: a });

/** How often a scan asks an address whether gear is there before calling it empty. */
export const PRESENT_TRIES = 3;
/** How often the safety profile asks for a value before taking it as not answered. */
export const ANSWER_TRIES = 3;
/** Why a profile was not written: a value it needs was not answered. */
export const NO_ANSWER = 'The gear did not answer.';

/**
 * What asks for the list of device types. Gear with more than one answers QUERY DEVICE TYPE with 255,
 * and then gives its list one by one until 254. Any other frame ends the list, so it goes in one
 * transaction: first as long as a driver with two types needs, and then once more, longer, for when the
 * first reply or the end was not heard.
 */
export function typeLists(a: Address): readonly (readonly Command[])[] {
  return [3, 8].map((more) => [
    q('QUERY_DEVICE_TYPE', a),
    ...Array<Command>(more).fill(q('QUERY_NEXT_DEVICE_TYPE', a)),
  ]);
}

/** The device types of one address, as far as they were heard. */
async function readTypes(submit: Submit, a: Address, source: Source): Promise<number[]> {
  const one = await askAgain(submit, [q('QUERY_DEVICE_TYPE', a)], source, 'device type');
  if (one !== 255) return one === undefined || one === 254 ? [] : [one];
  let types: number[] = [];
  for (const list of typeLists(a)) {
    const r = await submit(tx(list, source, 'device types'));
    if (r.kind !== 'done') throw new ProfileError(`device types: ${r.reason}`);
    // With the first reply lost, the governor does not take the list as read.
    if (r.results[0]?.kind !== 'reply') continue;
    const bytes = r.results.slice(1).map((x) => (x.kind === 'reply' ? x.byte : undefined));
    const end = bytes.findIndex((b) => b === undefined || b === 254);
    types = bytes.slice(0, end < 0 ? bytes.length : end).filter((b) => b !== undefined);
    if (bytes[end] === 254) break;
  }
  return types;
}

/** Read what the governor needs about one address. Returns false when nothing answers. */
export async function scanAddress(
  n: number,
  governor: Governor,
  submit: Submit,
  source: Source = 'internal',
): Promise<boolean> {
  const a = short(n);
  governor.beginScan(n);
  // Two gear sharing an address answer at once: a framing error still means gear is there.
  // One lost reply would make gear look absent, so an address is empty after three (S8b-R2-H2).
  let present = false;
  for (let i = 0; i < PRESENT_TRIES && !present; i++)
    present = await answered(
      submit,
      [q('QUERY_CONTROL_GEAR_PRESENT', a)],
      source,
      `scan A${String(n)}`,
    );
  if (!present) {
    governor.markEmpty(n);
    return false;
  }
  const types = await readTypes(submit, a, source);
  const reads = [
    'QUERY_PHYSICAL_MINIMUM',
    'QUERY_MIN_LEVEL',
    'QUERY_MAX_LEVEL',
    'QUERY_FADE_TIME_FADE_RATE',
    'QUERY_EXTENDED_FADE_TIME',
    'QUERY_GROUPS_0_7',
    'QUERY_GROUPS_8_15',
  ];
  for (const id of reads) await ask(submit, [q(id, a)], source, id);
  if (types.includes(6)) {
    await ask(submit, [q('DT6_QUERY_DIMMING_CURVE', a)], source, 'dimming curve');
    await ask(submit, [q('DT6_QUERY_FAST_FADE_TIME', a)], source, 'fast fade time');
  }
  if (types.includes(8))
    await ask(submit, [q('DT8_QUERY_COLOUR_TYPE_FEATURES', a)], source, 'colour type features');
  for (let k = 0; k < 16; k++) {
    await ask(submit, [{ id: 'QUERY_SCENE_LEVEL', address: a, value: k }], source, 'scene level');
  }
  // Whether a fade is running, then the level last, so the hardware shadow starts where the gear is.
  await ask(submit, [q('QUERY_STATUS', a)], source, 'status');
  await ask(submit, [q('QUERY_ACTUAL_LEVEL', a)], source, 'actual level');
  governor.modelAddress(n);
  return true;
}

/** Scan a set of addresses, then ask whether gear without a short address is present. */
export async function scan(
  governor: Governor,
  submit: Submit,
  addresses: readonly number[] = range64(),
): Promise<number[]> {
  const found: number[] = [];
  for (const n of addresses) if (await scanAddress(n, governor, submit)) found.push(n);
  // Several unaddressed gear answer at once: a framing error means they are there (review H3).
  const unaddressed = await answered(
    submit,
    [q('QUERY_MISSING_SHORT_ADDRESS', broadcast)],
    'internal',
    'unaddressed gear',
  );
  governor.markInventoryFresh(unaddressed);
  return found;
}

function range64(): number[] {
  return Array.from({ length: 64 }, (_, i) => i);
}

export interface ProfileResult {
  readonly address: number;
  readonly verified: boolean;
  readonly reason?: string;
  readonly mismatches: readonly {
    readonly what: string;
    readonly expected: number;
    readonly actual: number | undefined;
  }[];
  /** Steps that rest on behaviour not yet confirmed on hardware (SPEC S1.4). */
  readonly unconfirmed: readonly string[];
}

/** Warm colour temperature for the stored power-on colour, in mirek (2700 K). */
export const WARM_MIREK = 370;
/** 65535 (MASK) as a stored colour temperature: the colour does not change. */
export const NO_CHANGE_MIREK = 0xffff;

/**
 * Write and read back the gear safety profile (SPEC S1.1): MIN LEVEL lowered if it is above the
 * ceiling, MAX LEVEL at the ceiling, POWER ON LEVEL 0 with a warm colour on DT8 gear, and SYSTEM
 * FAILURE LEVEL 255 with "no change" as its colour on Tc gear. Verified only when every read-back matches and the curve is standard.
 */
export async function applySafetyProfile(
  n: number,
  governor: Governor,
  submit: Submit,
): Promise<ProfileResult> {
  const a = short(n);
  const src: Source = 'profile';
  const unconfirmed = [
    'POWER ON LEVEL 0 means off (a DALI-2 feature)',
    'The power-on colour is stored with POWER ON LEVEL',
  ];
  const fail = (reason: string): ProfileResult => ({
    address: n,
    verified: false,
    reason,
    mismatches: [],
    unconfirmed,
  });
  try {
    const physMin = await askAgain(
      submit,
      [q('QUERY_PHYSICAL_MINIMUM', a)],
      src,
      'physical minimum',
    );
    const min = await askAgain(submit, [q('QUERY_MIN_LEVEL', a)], src, 'min level');
    if (physMin === undefined || min === undefined) return fail(NO_ANSWER);
    const ceiling = governor.ceilingArc;
    if (ceiling < physMin)
      return fail(
        `The ceiling is below this driver's physical minimum (arc level ${String(physMin)}).`,
      );
    if (min > ceiling)
      await send(
        submit,
        [{ id: 'DTR0', value: physMin }, q('SET_MIN_LEVEL', a)],
        src,
        'lower MIN LEVEL',
      );
    await send(submit, [{ id: 'DTR0', value: ceiling }, q('SET_MAX_LEVEL', a)], src, 'MAX LEVEL');
    // A scan that was stopped part way leaves these unread. Taken as gear with no colour, a driver
    // would lose its stored colours and still read as verified.
    if (governor.addressInfo(n)?.typesRead !== true) await readTypes(submit, a, src);
    const isColour = governor.addressInfo(n)?.deviceTypes?.includes(8) === true;
    if (isColour && governor.addressInfo(n)?.colour === undefined)
      await askAgain(submit, [q('DT8_QUERY_COLOUR_TYPE_FEATURES', a)], src, 'colour type features');
    const info = governor.addressInfo(n);
    const types = info?.deviceTypes ?? [];
    if (info?.typesRead !== true || (types.includes(8) && info.colour === undefined))
      return fail('What kind of driver it is was not read.');
    const colour = info.colour;
    // Gear with whites and colours (the DA5-L in C5) is asked which side is lit before any colour is
    // loaded: once one is, the status names the loaded side (da5-l.md, second bench session).
    const both = types.includes(8) && colour?.tc === true && colour.channels > 0;
    const side = both
      ? await ask(submit, [q('DT8_QUERY_COLOUR_STATUS', a)], src, 'which side is lit')
      : undefined;
    if (types.includes(8) && colour !== undefined) {
      if (colour.tc)
        await send(submit, tcCommands(a, WARM_MIREK, false), src, 'warm power-on colour');
      else if (colour.channels > 0) {
        const warm = colour.channels >= 4 ? 3 : 0;
        const mix = [0, 0, 0, 0, 0, 0].map((_, i) => (i === warm ? 254 : 0)) as [
          number,
          number,
          number,
          number,
          number,
          number,
        ];
        await send(
          submit,
          rgbwafCommands(a, mix, false, colour.channels),
          src,
          'warm power-on colour',
        );
      }
    }
    await send(
      submit,
      [{ id: 'DTR0', value: 0 }, q('SET_POWER_ON_LEVEL', a)],
      src,
      'POWER ON LEVEL',
    );
    // A colour driver keeps a failure colour beside the failure level, and uses it when the bus
    // goes even at level 255. 65535 as that colour means no change, which the DA5-L honours
    // (hardware day). It is loaded and stored in one transaction, so nothing can use the temporary
    // colour up between the two (Stage 12 DALI review).
    //
    // Gear with RGBWAF channels and no Tc gets no such load: nothing on the bench is of that kind.
    // If its driver keeps the temporary colour through a store, the warm power-on mix above is
    // stored as its failure colour too. Whether a store clears the temporary colour is not known.
    const noChange =
      types.includes(8) && colour?.tc === true ? tcCommands(a, NO_CHANGE_MIREK, false) : [];
    // If that store leaves the "no change" of the whites loaded, the next level command would take
    // lit colours to the whites. A "no change" of the colours is left in its place (Stage 12 DALI
    // review). Where the side could not be read, nothing more is sent.
    const lit = side === undefined ? 0 : side & 0xa0;
    await send(
      submit,
      [...noChange, { id: 'DTR0', value: 255 }, q('SET_SYSTEM_FAILURE_LEVEL', a)],
      src,
      'SYSTEM FAILURE LEVEL',
    );
    if (lit === 0x80)
      await send(
        submit,
        rgbwafCommands(a, [255, 255, 255, 255, 255, 255], false, colour?.channels),
        src,
        'leave the colours as they are',
      );

    const rb = {
      min: await askAgain(submit, [q('QUERY_MIN_LEVEL', a)], src, 'read back MIN'),
      max: await askAgain(submit, [q('QUERY_MAX_LEVEL', a)], src, 'read back MAX'),
      powerOn: await askAgain(submit, [q('QUERY_POWER_ON_LEVEL', a)], src, 'read back POWER ON'),
      systemFailure: await askAgain(
        submit,
        [q('QUERY_SYSTEM_FAILURE_LEVEL', a)],
        src,
        'read back SYSTEM FAILURE',
      ),
      curve: types.includes(6)
        ? await askAgain(submit, [q('DT6_QUERY_DIMMING_CURVE', a)], src, 'read back curve')
        : 0,
    };
    const expectedMin = min > ceiling ? physMin : min;
    const mismatches: { what: string; expected: number; actual: number | undefined }[] = [];
    const check = (what: string, expected: number, actual: number | undefined) => {
      if (actual !== expected) mismatches.push({ what, expected, actual });
    };
    check('MAX LEVEL', ceiling, rb.max);
    check('MIN LEVEL', expectedMin, rb.min);
    check('POWER ON LEVEL', 0, rb.powerOn);
    check('SYSTEM FAILURE LEVEL', 255, rb.systemFailure);
    check('dimming curve', 0, rb.curve);
    if (mismatches.length > 0) return { address: n, verified: false, mismatches, unconfirmed };
    // Every read-back matched, so it equals what was expected.
    const marked = governor.markVerified(n, {
      max: ceiling,
      min: expectedMin,
      powerOn: 0,
      systemFailure: 255,
      linear: false,
    });
    if (!marked.ok)
      return { address: n, verified: false, reason: marked.reason, mismatches, unconfirmed };
    // The "no change" left waiting is of the side that is lit, or of the only side there is, so
    // activating it changes no light and clears it. Left waiting, it would take the gear back to that
    // side at the first level after a scene of the other was recalled. An ACTIVATE stops a colour fade,
    // so it is left out while one runs. The profile stands whether or not it goes.
    if (lit === 0x20 || lit === 0x80 || (noChange.length > 0 && !both)) {
      const r = await submit(tx([q('QUERY_STATUS', a)], src, 'is a fade running'));
      const said = r.kind === 'done' ? r.results.at(-1) : undefined;
      if (said?.kind === 'reply' && (said.byte & 0x10) === 0)
        await submit({
          frames: framesForAll([q('DT8_ACTIVATE', a)]),
          source: src,
          label: 'clear the waiting colour',
        });
    }
    return { address: n, verified: true, mismatches, unconfirmed };
  } catch (e) {
    return fail(e instanceof Error ? e.message : String(e));
  }
}

/**
 * RESET under the unlock (SPEC section 5): send it, wait `RESET_OFF_AFTER_MS` (the gear's 300 ms and
 * a margin), send OFF, then re-apply the safety profile and read it back. The caller warns first that the tape will go to full output.
 *
 * `once` sends the RESET and the OFF without retrying: a refused RESET is refused at once, so it can
 * never go out seconds after a person stopped the line, and a refused OFF goes straight to panic's
 * OFF (security review of ADR 0015, M1 and M2). `sent` says the RESET went out, so a caller can warn
 * that MAX LEVEL may be 254 when the rest did not finish.
 */
export async function resetAndRestore(
  n: number,
  governor: Governor,
  submit: Submit,
  wait: (ms: number) => Promise<void>,
  source: Source,
  emergencyOff: () => Promise<void>,
  once: Submit = submit,
): Promise<Outcome & { profile?: ProfileResult; sent?: true }> {
  const a = short(n);
  const r = await once(tx([q('RESET', a)], source, 'RESET'));
  if (r.kind !== 'done') return { ok: false, reason: r.reason };
  await wait(RESET_OFF_AFTER_MS);
  // The tape is at full output: the OFF goes ahead of anything queued, and if it fails, panic's
  // ungated OFF follows (security review M2).
  const off = await once(tx([q('OFF', a)], source, 'OFF after RESET'), 'urgent');
  if (off.kind !== 'done') {
    await emergencyOff();
    return {
      ok: false,
      reason: `OFF after RESET: ${off.reason}. Panic sent OFF instead.`,
      sent: true,
    };
  }
  await scanAddress(n, governor, submit);
  const profile = await applySafetyProfile(n, governor, submit);
  return profile.verified
    ? { ok: true, profile, sent: true }
    : {
        ok: false,
        reason: profile.reason ?? 'The safety profile did not verify.',
        profile,
        sent: true,
      };
}
