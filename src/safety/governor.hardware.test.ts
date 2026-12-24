/**
 * U-safety: the hardware target in detail. What `observe` records, what the governor learns from
 * replies, how a scan builds the shadow, when a colour is trusted, and how the flash limit counts gear
 * whose light is not known (ADR 0028).
 */
import { describe, expect, it } from 'vitest';
import { broadcast, group, short, unaddressed, type Address } from '../dali/address.ts';
import type { Command } from '../dali/codec.ts';
import { framesFor, framesForAll, rgbwafCommands, tcCommands } from '../dali/sequences.ts';
import { DEFAULT_OUTPUTS_5C } from '../sim/profile.ts';
import { Simulator } from '../sim/simulator.ts';
import { Governor } from './governor.ts';
import { maxArcForMix } from './mix.ts';
import type { SendResult, Source, Transaction, Verdict } from './types.ts';

const A = short(0);
const B = short(1);
const c = (id: string, address?: Address, value?: number): Command => ({
  id,
  ...(address === undefined ? {} : { address }),
  ...(value === undefined ? {} : { value }),
});
const tx = (cmds: readonly Command[], source: Source = 'ui'): Transaction => ({
  frames: framesForAll(cmds),
  source,
});
const reason = (v: Verdict): string => (v.kind === 'refuse' ? v.reason : '');
const no = (r: string) => ({ ok: false, reason: r });
const reply = (byte: number): SendResult => ({ kind: 'reply', byte });
const NONE: SendResult = { kind: 'no-reply' };
const FAULT: SendResult = { kind: 'fault', reason: 'x' };

const hw = () => new Governor({ target: 'hardware', shadow: new Simulator([]) });
const sim = () => new Governor({ target: 'simulator', shadow: Simulator.bench() });

/** Tell the governor a command went out, as part of transaction `txId` if given. */
function tell(
  g: Governor,
  cmd: Command,
  result: SendResult = { kind: 'sent' },
  at = 100,
  txId?: number,
): void {
  const frames = framesFor(cmd);
  frames.forEach((f, i) => {
    g.observe(
      { frame: f, at: at + i, source: 'internal', ...(txId === undefined ? {} : { tx: txId }) },
      i === frames.length - 1 ? result : { kind: 'sent' },
    );
  });
}

interface Gear {
  types?: number[];
  colour?: number;
  level?: number;
  groups?: number;
  fade?: number;
  scenes?: number[];
  phys?: number;
  curve?: number;
  /** The QUERY STATUS reply: 0x10 says the gear is fading. */
  status?: number;
  /** The DT6 fast fade time. */
  fast?: number;
  /** The extended fade time. */
  ext?: number;
  /** Questions whose replies are lost. */
  lost?: readonly string[];
}

/** Every read-back a scan takes, then `modelAddress`. */
function scanInto(g: Governor, n: number, gear: Gear = {}, at = 100) {
  const a = short(n);
  g.beginScan(n);
  const r = (id: string, v: number, value?: number) => {
    tell(g, c(id, a, value), gear.lost?.includes(id) === true ? NONE : reply(v), at);
  };
  r('QUERY_CONTROL_GEAR_PRESENT', 255);
  const types = gear.types ?? [6];
  if (types.length === 1) r('QUERY_DEVICE_TYPE', types[0] ?? 254);
  else {
    r('QUERY_DEVICE_TYPE', 255);
    for (const t of types) r('QUERY_NEXT_DEVICE_TYPE', t);
    r('QUERY_NEXT_DEVICE_TYPE', 254);
  }
  r('QUERY_PHYSICAL_MINIMUM', gear.phys ?? 85);
  r('QUERY_MIN_LEVEL', 85);
  r('QUERY_MAX_LEVEL', 220);
  r('QUERY_GROUPS_0_7', (gear.groups ?? 0) & 0xff);
  r('QUERY_GROUPS_8_15', (gear.groups ?? 0) >> 8);
  r('QUERY_FADE_TIME_FADE_RATE', gear.fade ?? 0x07);
  r('QUERY_EXTENDED_FADE_TIME', gear.ext ?? 0);
  r('QUERY_ACTUAL_LEVEL', gear.level ?? 0);
  if (types.includes(6)) {
    r('DT6_QUERY_DIMMING_CURVE', gear.curve ?? 0);
    r('DT6_QUERY_FAST_FADE_TIME', gear.fast ?? 0);
  }
  if (types.includes(8)) r('DT8_QUERY_COLOUR_TYPE_FEATURES', gear.colour ?? 0x02);
  for (let k = 0; k < 16; k++) r('QUERY_SCENE_LEVEL', gear.scenes?.[k] ?? 255, k);
  r('QUERY_STATUS', gear.status ?? 0);
  return g.modelAddress(n);
}

const verify = (g: Governor, n = 0) =>
  g.markVerified(n, { max: 220, min: 85, powerOn: 0, systemFailure: 255, linear: false });
const fp = (g: Governor) =>
  JSON.parse(g.fingerprint()) as { deafUntil: number; unaddressedPresent: boolean };

describe('what observe remembers', () => {
  it('a frame reported after the deaf time, which may have gone out inside it, was not heard', () => {
    // On a slow transport `at` is when the result came back and `earliest` when the frame can first
    // have gone out (ADR 0026, Stage 12 security review L1).
    const g = hw();
    tell(g, c('RESET', A), undefined, 1000);
    const dtr = framesFor(c('DTR0', undefined, 5))[0];
    if (dtr === undefined) throw new Error('no frame');
    g.observe({ frame: dtr, at: 1400, earliest: 1260, source: 'internal' }, { kind: 'sent' });
    expect(g.dtrView()[0]).toBeUndefined();
    g.observe({ frame: dtr, at: 1500, earliest: 1360, source: 'internal' }, { kind: 'sent' });
    expect(g.dtrView()[0]).toBe(5);
  });
  it('a RESET or SAVE PERSISTENT VARIABLES makes the gear deaf to registers for 350 ms', () => {
    for (const id of ['RESET', 'SAVE_PERSISTENT_VARIABLES']) {
      const g = hw();
      tell(g, c(id, A), undefined, 1000);
      expect(fp(g).deafUntil).toBe(1000 + 350);
      tell(g, c('DTR0', undefined, 5), undefined, 1349);
      expect(g.dtrView()[0]).toBeUndefined();
      tell(g, c('DTR0', undefined, 6), undefined, 1350);
      expect(g.dtrView()[0]).toBe(6);
      tell(g, c('DTR0', undefined, 7), FAULT, 1400);
      expect(g.dtrView()[0]).toBeUndefined();
    }
  });
  it('new short addresses unverify everything and, on hardware, unmodel it', () => {
    for (const id of ['PROGRAM_SHORT_ADDRESS', 'SET_SHORT_ADDRESS']) {
      const h = hw();
      scanInto(h, 0);
      const s = sim();
      tell(s, c('QUERY_CONTROL_GEAR_PRESENT', A), reply(255));
      for (const g of [h, s]) {
        if (id === 'SET_SHORT_ADDRESS') tell(g, c('DTR0', undefined, 3));
        tell(g, id === 'SET_SHORT_ADDRESS' ? c(id, A) : c(id, undefined, 3));
        expect(g.inventoryStale).toBe(true);
      }
      expect(h.addressInfo(0)?.modelled).toBe(false);
      expect(s.addressInfo(0)?.modelled).toBe(true);
    }
  });
  it('a fault makes the address unknown on hardware, and only unverified in the Simulator target', () => {
    const s = sim();
    tell(s, c('QUERY_CONTROL_GEAR_PRESENT', A), reply(255));
    tell(s, c('DAPC', A, 100), FAULT);
    const si = s.addressInfo(0);
    expect([si?.verified, si?.modelled, si?.levelKnown, si?.colourKnown]).toEqual([
      false,
      true,
      true,
      true,
    ]);
    const h = hw();
    scanInto(h, 0);
    tell(h, c('DAPC', A, 100), FAULT);
    const hi = h.addressInfo(0);
    expect([hi?.modelled, hi?.levelKnown, hi?.colourKnown, hi?.lastActiveKnown]).toEqual([
      false,
      false,
      false,
      false,
    ]);
  });
  it('the last active level is known after a level command that sets it', () => {
    const after = (id: string, level: number, first: readonly Command[] = []) => {
      const g = hw();
      expect(scanInto(g, 0, { level }).ok).toBe(true);
      expect(g.addressInfo(0)?.lastActiveKnown).toBe(false);
      for (const cmd of first) tell(g, cmd);
      tell(g, c(id, A));
      return [id, g.addressInfo(0)?.lastActiveKnown];
    };
    for (const id of ['RECALL_MAX_LEVEL', 'RECALL_MIN_LEVEL', 'ON_AND_STEP_UP'])
      for (const level of [0, 100]) expect(after(id, level)).toEqual([id, true]);
    // These do nothing to a light that is off, so they leave the last level as it was.
    for (const id of ['UP', 'DOWN', 'STEP_UP', 'STEP_DOWN', 'CONTINUOUS_UP', 'CONTINUOUS_DOWN']) {
      expect(after(id, 100)).toEqual([id, true]);
      expect(after(id, 0)).toEqual([id, false]);
      // A step from a level that is not known ends at another one.
      expect(after(id, 0, [c('GO_TO_LAST_ACTIVE_LEVEL', A)])).toEqual([id, false]);
    }
    const g = hw();
    scanInto(g, 0);
    for (const cmd of [c('DAPC', A, 0), c('DAPC', A, 255), c('OFF', A), c('STEP_DOWN_AND_OFF', A)])
      tell(g, cmd);
    expect(g.addressInfo(0)?.lastActiveKnown).toBe(false);
    tell(g, c('DAPC', A, 100), FAULT);
    expect(g.addressInfo(0)?.lastActiveKnown).toBe(false);
    tell(g, c('DAPC', A, 100));
    expect(g.addressInfo(0)?.lastActiveKnown).toBe(true);
  });
  it('GO TO LAST ACTIVE LEVEL leaves the level unknown on hardware until a level command set it', () => {
    const g = hw();
    scanInto(g, 0);
    tell(g, c('GO_TO_LAST_ACTIVE_LEVEL', A));
    expect(g.addressInfo(0)?.levelKnown).toBe(false);
    tell(g, c('DAPC', A, 100));
    expect(g.addressInfo(0)?.levelKnown).toBe(true);
    tell(g, c('GO_TO_LAST_ACTIVE_LEVEL', A));
    expect(g.addressInfo(0)?.levelKnown).toBe(true);
    const s = sim();
    tell(s, c('QUERY_CONTROL_GEAR_PRESENT', A), reply(255));
    tell(s, c('GO_TO_LAST_ACTIVE_LEVEL', A));
    expect(s.addressInfo(0)?.levelKnown).toBe(true);
  });
  it('a level read part way through a fade is not taken as where the light is going', () => {
    const g = hw();
    expect(scanInto(g, 0, { level: 0, fade: 0x47 }).ok).toBe(true);
    tell(g, c('GO_TO_LAST_ACTIVE_LEVEL', A), undefined, 5000);
    tell(g, c('QUERY_ACTUAL_LEVEL', A), reply(100), 5500);
    expect(g.heading(0)).toBeUndefined();
    // The fade takes 2 s.
    tell(g, c('QUERY_ACTUAL_LEVEL', A), reply(120), 7500);
    expect(g.heading(0)).toBe(120);
  });
  it('gear whose MAX LEVEL reads above the ceiling is not verified any more', () => {
    const g = hw();
    expect(scanInto(g, 0).ok).toBe(true);
    expect(verify(g).ok).toBe(true);
    // At the ceiling, and with no answer, it stays as it was.
    tell(g, c('QUERY_MAX_LEVEL', A), reply(220));
    tell(g, c('QUERY_MAX_LEVEL', A), NONE);
    expect(g.addressInfo(0)?.verified).toBe(true);
    // A reset at its buttons puts MAX LEVEL back to 254.
    tell(g, c('QUERY_MAX_LEVEL', A), reply(254));
    expect(g.addressInfo(0)?.verified).toBe(false);
    expect(g.judge(tx([c('RECALL_MAX_LEVEL', A)]), 60_000)).toMatchObject({
      kind: 'refuse',
      reason: 'RECALL MAX LEVEL: Address 0 is not verified.',
    });
  });
  it('a level is known after DAPC or OFF, but not after DAPC 255 or a fault', () => {
    const g = hw();
    tell(g, c('QUERY_CONTROL_GEAR_PRESENT', A), reply(255));
    tell(g, c('DAPC', A, 255));
    expect(g.addressInfo(0)?.levelKnown).toBe(false);
    tell(g, c('OFF', A), FAULT);
    expect(g.addressInfo(0)?.levelKnown).toBe(false);
    tell(g, c('DAPC', A, 100), FAULT);
    expect(g.addressInfo(0)?.levelKnown).toBe(false);
    tell(g, c('OFF', A));
    expect(g.addressInfo(0)?.levelKnown).toBe(true);
    const h = hw();
    tell(h, c('QUERY_CONTROL_GEAR_PRESENT', A), reply(255));
    tell(h, c('DAPC', A, 0));
    expect(h.addressInfo(0)?.levelKnown).toBe(true);
  });
  it('RESET puts the registers back to their reset values', () => {
    const g = hw();
    tell(g, c('QUERY_PHYSICAL_MINIMUM', A), reply(60));
    tell(g, c('QUERY_MAX_LEVEL', A), reply(200));
    tell(g, c('DT6_QUERY_DIMMING_CURVE', A), reply(1));
    tell(g, c('QUERY_GROUPS_0_7', A), reply(3));
    tell(g, c('RESET', A), undefined, 1000);
    const i = g.addressInfo(0);
    expect([i?.verified, i?.maxLevel, i?.minLevel, i?.linearCurve, i?.groups]).toEqual([
      false,
      254,
      60,
      false,
      0,
    ]);
  });
  it('a curve change and limit writes clear what they change', () => {
    const g = hw();
    tell(g, c('QUERY_MAX_LEVEL', A), reply(200));
    tell(g, c('QUERY_MIN_LEVEL', A), reply(90));
    tell(g, c('DT6_QUERY_DIMMING_CURVE', A), reply(0));
    tell(g, c('DTR0', undefined, 0));
    tell(g, c('DT6_SELECT_DIMMING_CURVE', A));
    expect(g.addressInfo(0)?.linearCurve).toBeUndefined();
    tell(g, c('SET_MAX_LEVEL', A));
    expect([g.addressInfo(0)?.maxLevel, g.addressInfo(0)?.minLevel]).toEqual([undefined, 90]);
    tell(g, c('QUERY_MAX_LEVEL', A), reply(200));
    tell(g, c('SET_MIN_LEVEL', A));
    expect([g.addressInfo(0)?.maxLevel, g.addressInfo(0)?.minLevel]).toEqual([200, undefined]);
  });
  it('a fade setting is taken from DTR0 as the gear stores it, and changes no other (ADR 0028)', () => {
    const g = hw();
    tell(g, c('QUERY_FADE_TIME_FADE_RATE', A), reply(0x47));
    tell(g, c('QUERY_EXTENDED_FADE_TIME', A), reply(3));
    const write = (id: string, value: number, result?: SendResult) => {
      tell(g, c('DTR0', undefined, value));
      tell(g, c(id, A), result);
      const i = g.addressInfo(0);
      return [i?.fadeTime, i?.fadeRate, i?.extendedFade];
    };
    expect(write('SET_FADE_TIME', 5)).toEqual([5, 7, 3]);
    expect(write('SET_FADE_TIME', 20)).toEqual([15, 7, 3]);
    expect(write('SET_FADE_RATE', 9)).toEqual([15, 9, 3]);
    expect(write('SET_FADE_RATE', 0)).toEqual([15, 1, 3]);
    expect(write('SET_FADE_RATE', 200)).toEqual([15, 15, 3]);
    expect(write('SET_EXTENDED_FADE_TIME', 0x4f)).toEqual([15, 15, 0x4f]);
    expect(write('SET_EXTENDED_FADE_TIME', 0x50)).toEqual([15, 15, 0]);
    // A write that may not have arrived leaves the setting not known.
    expect(write('SET_FADE_TIME', 2, FAULT)).toEqual([undefined, 15, 0]);
    expect(write('SET_FADE_RATE', 2, FAULT)).toEqual([undefined, undefined, 0]);
    expect(write('SET_EXTENDED_FADE_TIME', 2, FAULT)).toEqual([undefined, undefined, undefined]);
    expect(write('SET_FADE_TIME', 4)).toEqual([4, undefined, undefined]);
    // So does one from a register that is not known, or sent while the gear is deaf after a RESET.
    tell(g, c('STORE_ACTUAL_LEVEL_IN_DTR0', A));
    tell(g, c('SET_FADE_TIME', A));
    expect(g.addressInfo(0)?.fadeTime).toBeUndefined();
    expect(write('SET_FADE_TIME', 6)[0]).toBe(6);
    tell(g, c('RESET', A), undefined, 1000);
    tell(g, c('SET_FADE_TIME', A), undefined, 1200);
    expect(g.addressInfo(0)?.fadeTime).toBeUndefined();
  });
  it('scene and group writes change only the scene or group they name', () => {
    const g = hw();
    tell(g, c('DTR0', undefined, 100));
    tell(g, c('SET_SCENE', A, 3));
    tell(g, c('ADD_TO_GROUP', A, 3));
    expect([g.addressInfo(0)?.scenes, g.addressInfo(0)?.groups]).toEqual([undefined, undefined]);
    for (let k = 0; k < 16; k++) tell(g, c('QUERY_SCENE_LEVEL', A, k), reply(k));
    for (const id of ['SET_SCENE', 'REMOVE_FROM_SCENE']) {
      tell(g, c('QUERY_SCENE_LEVEL', A, 3), reply(3));
      tell(g, c(id, A, 3));
      const s = g.addressInfo(0)?.scenes ?? [];
      expect([id, s[0], s[2], s[3], s[4]]).toEqual([id, 0, 2, undefined, 4]);
    }
    tell(g, c('QUERY_GROUPS_0_7', A), reply(1));
    tell(g, c('QUERY_GROUPS_8_15', A), reply(0));
    tell(g, c('ADD_TO_GROUP', A, 3));
    expect(g.addressInfo(0)?.groups).toBe(0b1001);
    tell(g, c('REMOVE_FROM_GROUP', A, 0));
    expect(g.addressInfo(0)?.groups).toBe(0b1000);
    tell(g, c('REMOVE_FROM_GROUP', A, 3));
    expect(g.addressInfo(0)?.groups).toBe(0);
  });
  it('replies are learned only from a single address and only without a fault', () => {
    const g = hw();
    tell(g, c('QUERY_MAX_LEVEL', A), reply(200));
    tell(g, c('QUERY_MAX_LEVEL', A), FAULT);
    expect(g.addressInfo(0)?.maxLevel).toBe(200);
    tell(g, c('QUERY_MAX_LEVEL', broadcast), reply(100));
    expect(g.addressInfo(0)?.maxLevel).toBe(200);
  });
  it('gear without a short address is noted from a broadcast or unaddressed query only', () => {
    const g = hw();
    const q = (a: Address, r: SendResult) => {
      tell(g, c('QUERY_MISSING_SHORT_ADDRESS', a), r);
      return fp(g).unaddressedPresent;
    };
    expect(q(broadcast, reply(255))).toBe(true);
    expect(q(broadcast, NONE)).toBe(false);
    expect(q(unaddressed, { kind: 'framing-error' })).toBe(true);
    expect(q(unaddressed, FAULT)).toBe(true);
    expect(q(A, NONE)).toBe(true);
    expect(q(group(1), NONE)).toBe(true);
  });
});

describe('what the governor learns from replies', () => {
  it('device types, and whether gear without colour has a colour to be unknown', () => {
    const g = hw();
    const types = (r: SendResult) => {
      tell(g, c('QUERY_DEVICE_TYPE', A), r);
      return [g.addressInfo(0)?.deviceTypes, g.addressInfo(0)?.colourKnown];
    };
    expect(types(NONE)).toEqual([[], false]);
    expect(types(reply(255))).toEqual([[], false]);
    expect(types(reply(8))).toEqual([[8], false]);
    expect(types(reply(254))).toEqual([[], true]);
    const h = hw();
    tell(h, c('QUERY_DEVICE_TYPE', A), reply(6));
    expect(h.addressInfo(0)?.colourKnown).toBe(true);
    tell(h, c('QUERY_NEXT_DEVICE_TYPE', A), NONE);
    tell(h, c('QUERY_NEXT_DEVICE_TYPE', A), reply(254));
    expect(h.addressInfo(0)?.deviceTypes).toEqual([6]);
  });
  it('a reply that does not come leaves nothing read, but the fading bit (Stage 11 review N1)', () => {
    const g = hw();
    tell(g, c('QUERY_EXTENDED_FADE_TIME', A), reply(5));
    tell(g, c('QUERY_STATUS', A), reply(0x10));
    tell(g, c('QUERY_GROUPS_0_7', A), reply(1));
    tell(g, c('QUERY_GROUPS_8_15', A), reply(2));
    for (const id of [
      'QUERY_EXTENDED_FADE_TIME',
      'QUERY_STATUS',
      'QUERY_GROUPS_0_7',
      'QUERY_GROUPS_8_15',
    ])
      tell(g, c(id, A), NONE);
    const i = g.addressInfo(0);
    // An older answer may be other gear's, so a lost reply does not leave it standing.
    expect([i?.extendedFade, i?.fading, i?.groups]).toEqual([undefined, true, undefined]);
    tell(g, c('QUERY_FADE_TIME_FADE_RATE', A), reply(0x47));
    expect([g.addressInfo(0)?.fadeTime, g.addressInfo(0)?.fadeRate]).toEqual([4, 7]);
    tell(g, c('QUERY_FADE_TIME_FADE_RATE', A), NONE);
    expect([g.addressInfo(0)?.fadeTime, g.addressInfo(0)?.fadeRate]).toEqual([
      undefined,
      undefined,
    ]);
    tell(g, c('QUERY_SCENE_LEVEL', A, 3), reply(9));
    expect(g.addressInfo(0)?.scenes).toHaveLength(16);
  });
  it('an actual level seeds the model only while its level is unknown', () => {
    const g = hw();
    scanInto(g, 0, { level: 100 });
    const level = () => g.shadow.byShortAddress(0)?.gear.levelAt(5000);
    tell(g, c('QUERY_ACTUAL_LEVEL', A), reply(150), 200);
    expect(level()).toBe(100);
    expect(g.addressInfo(0)?.level).toBe(150);
    tell(g, c('GO_TO_LAST_ACTIVE_LEVEL', A), undefined, 300);
    expect(g.addressInfo(0)?.levelKnown).toBe(false);
    tell(g, c('QUERY_ACTUAL_LEVEL', A), reply(255), 400);
    tell(g, c('QUERY_ACTUAL_LEVEL', A), NONE, 400);
    expect(g.addressInfo(0)?.levelKnown).toBe(false);
    tell(g, c('QUERY_ACTUAL_LEVEL', A), reply(120), 500);
    expect(g.addressInfo(0)?.levelKnown).toBe(true);
    expect(level()).toBe(120);
    // Unmodelled gear keeps the reading for its scan, and nothing is seeded.
    const h = hw();
    tell(h, c('QUERY_ACTUAL_LEVEL', A), reply(90));
    expect([h.addressInfo(0)?.level, h.addressInfo(0)?.levelKnown]).toEqual([90, false]);
  });
});

describe('building the shadow from a scan', () => {
  it('a scan starts clean: sends before it no longer count', () => {
    const g = hw();
    tell(g, c('DAPC', A, 10));
    tell(g, c('QUERY_STATUS', A), reply(0x10));
    expect([g.addressInfo(0)?.dirty, g.addressInfo(0)?.fading]).toEqual([true, true]);
    g.beginScan(0);
    expect([g.addressInfo(0)?.dirty, g.addressInfo(0)?.fading]).toEqual([false, undefined]);
  });
  it('needs presence, device types, every value and every scene', () => {
    const answered = no('The gear has not answered a scan.');
    let g = hw();
    g.beginScan(0);
    tell(g, c('QUERY_STATUS', A), reply(0));
    tell(g, c('QUERY_DEVICE_TYPE', A), reply(6));
    expect(g.modelAddress(0)).toEqual(answered);
    g = hw();
    g.beginScan(0);
    tell(g, c('QUERY_STATUS', A), reply(0));
    tell(g, c('QUERY_CONTROL_GEAR_PRESENT', A), reply(255));
    expect(g.modelAddress(0)).toEqual(answered);
    g = hw();
    scanInto(g, 0);
    tell(g, c('SET_EXTENDED_FADE_TIME', A));
    g.beginScan(0);
    tell(g, c('QUERY_STATUS', A), reply(0));
    expect(g.modelAddress(0)).toEqual(no('A value the model needs was not read back.'));
    g = hw();
    scanInto(g, 0);
    tell(g, c('DTR0', undefined, 9));
    tell(g, c('SET_SCENE', A, 4));
    g.beginScan(0);
    tell(g, c('QUERY_STATUS', A), reply(0));
    // A new scan starts from nothing read (Stage 11 review N1).
    expect(g.modelAddress(0)).toEqual(no('A value the model needs was not read back.'));
    // One scene level whose reply was lost.
    g = hw();
    scanInto(g, 0);
    tell(g, c('QUERY_SCENE_LEVEL', A, 4), NONE);
    expect(g.modelAddress(0)).toEqual(no('The scene levels were not read back.'));
    tell(g, c('DAPC', A, 5));
    expect(g.modelAddress(0)).toEqual(
      no('Something was sent to the gear during the scan. Scan it again.'),
    );
  });
  it('one unit per address, rebuilt on each scan, with what was read back', () => {
    const g = hw();
    scanInto(g, 0, { scenes: [10, 20, 30], curve: 1 });
    scanInto(g, 0, { scenes: [10, 20, 30], curve: 1 });
    expect(g.shadow.all.map((u) => u.id)).toEqual(['hw0']);
    scanInto(g, 1, { types: [8] });
    expect(g.shadow.all.map((u) => u.id)).toEqual(['hw0', 'hw1']);
    const s = g.shadow.unit('hw0')?.gear.snapshot();
    expect([s?.scenes.slice(0, 4), s?.linearCurve]).toEqual([[10, 20, 30, 255], true]);
    expect(g.shadow.unit('hw1')?.gear.snapshot().linearCurve).toBe(false);
    expect([g.addressInfo(0)?.lastActiveKnown, g.addressInfo(0)?.colourKnown]).toEqual([
      false,
      true,
    ]);
    expect(g.addressInfo(1)?.colourKnown).toBe(false);
  });
  it('the light type and colour presentation match the colour features read back', () => {
    for (const [byte, light, presentation] of [
      [0x02, 'C2', 'tc'],
      [0x40, 'C2', 'rgbwaf'],
      [0x62, 'C5', 'tc'],
      [0xa0, 'C5', 'rgbwaf'],
    ] as const) {
      const g = hw();
      scanInto(g, 1, { types: [8], colour: byte });
      const p = g.shadow.byShortAddress(1)?.gear.profile;
      expect([byte, p?.lightType, p?.presentation]).toEqual([byte, light, presentation]);
    }
    // DT6 gear is C1 whatever colour features it reported.
    const g = hw();
    tell(g, c('DT8_QUERY_COLOUR_TYPE_FEATURES', A), reply(0x02));
    scanInto(g, 0);
    expect(g.shadow.byShortAddress(0)?.gear.profile.lightType).toBe('C1');
  });
});

describe('verifying on hardware', () => {
  it('needs the device types, and the curve of gear with a DT6 part (Stage 11 DALI review)', () => {
    const g = hw();
    tell(g, c('QUERY_MAX_LEVEL', A), reply(220));
    tell(g, c('QUERY_MIN_LEVEL', A), reply(85));
    expect(verify(g)).toEqual(no('The device types were not all read back.'));
    tell(g, c('QUERY_DEVICE_TYPE', A), reply(6));
    expect(verify(g)).toEqual(no('The dimming curve was not read back.'));
    tell(g, c('DT6_QUERY_DIMMING_CURVE', A), reply(0));
    expect(verify(g)).toEqual({ ok: true });
    // Gear with no DT6 part has no curve to read.
    tell(g, c('QUERY_MAX_LEVEL', B), reply(220));
    tell(g, c('QUERY_MIN_LEVEL', B), reply(85));
    tell(g, c('QUERY_DEVICE_TYPE', B), reply(8));
    expect(verify(g, 1)).toEqual({ ok: true });
  });
  it('a device type list with a reply lost is not read, so the gear is not modelled (S8b-D2)', () => {
    const g = hw();
    g.beginScan(0);
    tell(g, c('QUERY_CONTROL_GEAR_PRESENT', A), reply(255));
    tell(g, c('QUERY_DEVICE_TYPE', A), reply(255));
    tell(g, c('QUERY_NEXT_DEVICE_TYPE', A), reply(6));
    // The reply that would have said 8 is lost, and the list then ends.
    tell(g, c('QUERY_NEXT_DEVICE_TYPE', A), NONE);
    tell(g, c('QUERY_NEXT_DEVICE_TYPE', A), reply(254));
    tell(g, c('QUERY_STATUS', A), reply(0));
    expect(g.addressInfo(0)?.typesRead).toBe(false);
    expect(g.modelAddress(0)).toEqual(no('The device types were not all read back.'));
    // With no reply to the first question, no types are read either.
    tell(g, c('QUERY_DEVICE_TYPE', A), NONE);
    expect(g.addressInfo(0)?.typesRead).toBe(false);
    // Read whole, it is modelled.
    expect(scanInto(g, 0, { types: [6, 8], colour: 0x60 }, 6000).ok).toBe(true);
    expect(g.addressInfo(0)?.typesRead).toBe(true);
  });
});

describe('gear that changed since it was read', () => {
  const rgb = { types: [6, 8], colour: 0x60, level: 100, groups: 1 };
  const bench = () => {
    const g = hw();
    expect(scanInto(g, 0, rgb).ok).toBe(true);
    g.markInventoryFresh(false);
    expect(verify(g).ok).toBe(true);
    return g;
  };
  it('a rescan with replies lost does not rest on what was read before (Stage 11 review N1)', () => {
    for (const [id, field] of [
      ['QUERY_FADE_TIME_FADE_RATE', 'fadeTime'],
      ['QUERY_EXTENDED_FADE_TIME', 'extendedFade'],
      ['QUERY_GROUPS_8_15', 'groups'],
      ['QUERY_PHYSICAL_MINIMUM', 'physicalMinimum'],
      ['QUERY_MAX_LEVEL', 'maxLevel'],
      ['DT8_QUERY_COLOUR_TYPE_FEATURES', 'colour'],
      ['DT6_QUERY_FAST_FADE_TIME', 'fastFade'],
      ['DT6_QUERY_DIMMING_CURVE', 'linearCurve'],
    ] as const) {
      const g = bench();
      expect(g.addressInfo(0)?.[field], id).toBeDefined();
      expect(scanInto(g, 0, { ...rgb, lost: [id] }, 30_000).ok, id).toBe(false);
      expect(g.addressInfo(0)?.[field], id).toBeUndefined();
      expect(g.addressInfo(0)?.modelled, id).toBe(false);
    }
    // The same scan with every reply heard reads the new gear's fade time.
    const heard = bench();
    expect(scanInto(heard, 0, { ...rgb, fade: 0x57 }, 30_000).ok).toBe(true);
    expect(heard.addressInfo(0)?.fadeTime).toBe(5);
  });
  it('something sent to the gear during a scan leaves it unmodelled', () => {
    const g = bench();
    g.beginScan(0);
    tell(g, c('DTR0', undefined, 5), undefined, 9000);
    tell(g, c('SET_FADE_RATE', A), undefined, 9000);
    expect(g.modelAddress(0)).toEqual(
      no('Something was sent to the gear during the scan. Scan it again.'),
    );
    expect(g.addressInfo(0)?.modelled).toBe(false);
  });
  it('a rescan does not open the ceiling’s floor while the physical minimum is unread (Stage 11 close review L4)', () => {
    const g = bench();
    const floor = /A driver cannot go below arc level 85/;
    const lower = () => {
      const r = g.setCeiling(50, 'ui');
      return r.ok ? '' : r.reason;
    };
    expect(lower()).toMatch(floor);
    g.beginScan(0);
    expect(g.addressInfo(0)?.physicalMinimum).toBeUndefined();
    expect(lower()).toMatch(floor);
    // An address move forgets it too, and the floor still stands until the rescan.
    tell(g, c('DTR0', undefined, 3), undefined, 9000);
    tell(g, c('SET_SHORT_ADDRESS', B), undefined, 9000);
    expect(lower()).toMatch(floor);
  });
  it('an address move forgets what was read at every address (Stage 11 DALI review)', () => {
    const g = bench();
    // A5 was asked and never answered, so the scan called it empty. Gear may be moved onto it.
    tell(g, c('QUERY_CONTROL_GEAR_PRESENT', short(5)), NONE, 200);
    g.markEmpty(5);
    expect(g.addressInfo(5)?.empty).toBe(true);
    tell(g, c('DTR0', undefined, 11), undefined, 9000);
    tell(g, c('SET_SHORT_ADDRESS', B), undefined, 9000);
    expect(g.addressInfo(5)?.empty).toBe(false);
    const i = g.addressInfo(0);
    expect([i?.fadeTime, i?.groups, i?.colour, i?.deviceTypes, i?.levelKnown]).toEqual([
      undefined,
      undefined,
      undefined,
      undefined,
      false,
    ]);
    expect([i?.verified, i?.modelled]).toEqual([false, false]);
    // On the simulator target too, it forgets the colour features read at an address.
    const s = sim();
    tell(s, c('DT8_QUERY_COLOUR_TYPE_FEATURES', B), reply(0x60), 200);
    expect(s.colourFacts(1)).toEqual({ tc: false, channels: 3 });
    tell(s, c('DTR0', undefined, 11), undefined, 9000);
    tell(s, c('SET_SHORT_ADDRESS', A), undefined, 9000);
    expect(s.colourFacts(1)).toBeUndefined();
  });
  it('a group write does not mend a half of the groups that was not read (Stage 11 DALI review)', () => {
    // The low half read as group 3 and the high half lost, then REMOVE FROM GROUP 3: the low half is
    // no longer what was read, so reading the high half alone does not make the groups known.
    const h = bench();
    tell(h, c('QUERY_GROUPS_0_7', A), reply(0x08), 200);
    tell(h, c('QUERY_GROUPS_8_15', A), NONE, 200);
    expect(h.addressInfo(0)?.groups).toBeUndefined();
    tell(h, c('REMOVE_FROM_GROUP', A, 3), undefined, 300);
    tell(h, c('QUERY_GROUPS_8_15', A), reply(0), 400);
    expect(h.addressInfo(0)?.groups).toBeUndefined();
    tell(h, c('QUERY_GROUPS_0_7', A), reply(0), 500);
    expect(h.addressInfo(0)?.groups).toBe(0);
  });
});

describe('the ceiling during a scan', () => {
  const COLOUR = { types: [6, 8], colour: 0x62, level: 100 };
  const sent = (g: Governor): unknown => {
    const v = g.judge(tx([c('DAPC', A, 220)]), 50_000);
    // Allowed as it was sent, or lowered to what the ceiling lets through.
    if (v.kind === 'refuse') return v.reason;
    return v.kind === 'clamp' ? v.tx.frames[0]?.frame.b : 220;
  };
  it('goes by the colours read before until they are asked for again', () => {
    const g = hw();
    expect(scanInto(g, 0, COLOUR).ok).toBe(true);
    const before = sent(g);
    g.beginScan(0);
    expect(g.addressInfo(0)?.colour).toBeUndefined();
    expect(sent(g)).toBe(before);
    // A second scan before the first got that far does not lose them.
    g.beginScan(0);
    expect(sent(g)).toBe(before);
    // Asked, and not answered: what it can do is not known, and the brightest is taken.
    tell(g, c('DT8_QUERY_COLOUR_TYPE_FEATURES', A), NONE, 9000);
    expect(sent(g)).not.toBe(before);
  });
  it('lets a colour through that the driver said it has', () => {
    const g = hw();
    expect(scanInto(g, 0, COLOUR).ok).toBe(true);
    expect(verify(g).ok).toBe(true);
    const white = tx(tcCommands(A, 370, true));
    g.beginScan(0);
    expect(g.judge(white, 50_000)).toMatchObject({ kind: 'allow' });
    tell(g, c('DT8_QUERY_COLOUR_TYPE_FEATURES', A), NONE, 9000);
    expect(reason(g.judge(white, 50_000))).toContain('does not report Tc');
  });
  it('does not keep them past the end of a scan, or for other gear', () => {
    for (const end of [
      (g: Governor) => g.modelAddress(0),
      (g: Governor) => {
        tell(g, c('QUERY_CONTROL_GEAR_PRESENT', A), NONE, 9000);
        g.markEmpty(0);
      },
      (g: Governor) => {
        tell(g, c('SET_SHORT_ADDRESS', broadcast), undefined, 9000);
      },
    ]) {
      const g = hw();
      expect(scanInto(g, 0, COLOUR).ok).toBe(true);
      g.beginScan(0);
      expect(g.addressInfo(0)?.colourBefore).toEqual({ tc: true, channels: 3 });
      end(g);
      expect(g.addressInfo(0)?.colourBefore).toBeUndefined();
    }
  });
});

describe('an address a scan finds empty', () => {
  const bench = () => {
    const g = hw();
    for (const n of [0, 1]) {
      expect(scanInto(g, n, { groups: 1, level: 100 }).ok).toBe(true);
      expect(verify(g, n).ok).toBe(true);
    }
    g.markInventoryFresh(false);
    return g;
  };
  const vanish = (g: Governor, n: number) => {
    g.beginScan(n);
    tell(g, c('QUERY_CONTROL_GEAR_PRESENT', short(n)), NONE, 9000);
    g.markEmpty(n);
  };
  it('is no longer verified or modelled, and the shadow has no gear for it', () => {
    const g = bench();
    vanish(g, 1);
    const i = g.addressInfo(1);
    expect([i?.present, i?.empty, i?.verified, i?.modelled]).toEqual([false, true, false, false]);
    expect(g.shadow.all.map((u) => u.id)).toEqual(['hw0']);
    expect(g.knownAddresses()).toEqual([0]);
    expect(reason(g.judge(tx([c('RECALL_MIN_LEVEL', B)]), 10_000))).toBe(
      'RECALL MIN LEVEL: Address 1 is not verified.',
    );
    // A group it was in is judged by the gear that is still there.
    expect(g.judge(tx([c('RECALL_MIN_LEVEL', group(0))]), 10_000).kind).toBe('allow');
    // Gear that answers again is there again, and has to be scanned and verified.
    tell(g, c('QUERY_CONTROL_GEAR_PRESENT', B), reply(255), 11_000);
    expect([g.addressInfo(1)?.empty, g.addressInfo(1)?.verified]).toEqual([false, false]);
  });
  it('is not empty after one lost reply, or while it answers', () => {
    const g = bench();
    g.markEmpty(1);
    expect(g.addressInfo(1)?.verified).toBe(true);
    g.markEmpty(9);
    expect(g.addressInfo(9)).toBeUndefined();
    // One reply lost: the gear still counts in its groups (S8b-R3-6).
    tell(g, c('QUERY_CONTROL_GEAR_PRESENT', B), NONE, 9000);
    g.setCeiling(219, 'ui');
    expect(g.judge(tx([c('RECALL_MIN_LEVEL', group(0))]), 10_000).kind).toBe('refuse');
    expect(g.shadow.all.map((u) => u.id)).toEqual(['hw0', 'hw1']);
  });
  it('in the Simulator target is no longer verified, and the simulated gear stays', () => {
    const g = sim();
    tell(g, c('QUERY_MAX_LEVEL', A), reply(220));
    tell(g, c('QUERY_MIN_LEVEL', A), reply(85));
    expect(verify(g).ok).toBe(true);
    vanish(g, 0);
    expect([g.addressInfo(0)?.verified, g.addressInfo(0)?.modelled]).toEqual([false, true]);
    expect(g.shadow.byShortAddress(0)?.id).toBe('A');
  });
});

describe('the colour on hardware, which the ceiling rests on (SPEC R6.6)', () => {
  /** A0 as the DA5-L in C5 reports itself: whites, or three colours, never both. */
  const c5 = { types: [6, 8], colour: 0x62, level: 100, groups: 1 };
  const bench = (gear: Gear = {}) => {
    const g = hw();
    expect(scanInto(g, 0, { ...c5, ...gear }).ok).toBe(true);
    g.markInventoryFresh(false);
    expect(verify(g).ok).toBe(true);
    return g;
  };
  const load = (r: number, gr: number, b: number) => rgbwafCommands(A, [r, gr, b, 0, 0, 0], false);
  const ACT = c('DT8_ACTIVATE', A);
  const sendAll = (g: Governor, cmds: readonly Command[], at = 5000) => {
    cmds.forEach((cmd, k) => {
      tell(g, cmd, undefined, at + k * 30);
    });
  };
  /** The level that goes out when the ceiling's own level is asked for. */
  const top = (g: Governor, first: readonly Command[] = []): number | string => {
    const v = g.judge(tx([...first, c('DAPC', A, 220)]), 20_000);
    if (v.kind === 'refuse') return v.reason;
    return v.approval.tx.frames.at(-1)?.frame.b ?? 0;
  };
  /** All three colours at full. */
  const third = maxArcForMix(220, 3);
  const known = (g: Governor) => g.addressInfo(0)?.colourKnown;

  it('counts every channel as full until this session sets a colour', () => {
    const g = bench();
    expect([known(g), top(g)]).toEqual([false, third]);
    sendAll(g, [...load(254, 0, 0), ACT]);
    expect([known(g), top(g)]).toEqual([true, 220]);
    sendAll(g, [...load(254, 254, 0), ACT], 7000);
    expect(top(g)).toBe(maxArcForMix(220, 2));
    // On its whites, the colours do not count.
    sendAll(g, tcCommands(A, 300), 9000);
    expect(top(g)).toBe(220);
  });

  it('judges a colour and its level as the pair, before either has gone', () => {
    expect(top(bench(), load(254, 0, 0))).toBe(220);
    expect(top(bench(), [...load(254, 0, 0), ACT])).toBe(220);
    expect(top(bench(), load(254, 254, 254))).toBe(third);
    expect(top(bench(), tcCommands(A, 300))).toBe(220);
  });

  it('knows a loaded colour once anything brings it in, and not before', () => {
    for (const by of [ACT, c('DAPC', A, 90), c('DAPC', A, 255), c('OFF', A), c('UP', A)]) {
      const g = bench();
      sendAll(g, load(254, 0, 0));
      expect([known(g), g.colourWaits(0)], by.id).toEqual([false, true]);
      // A query and a register write bring nothing in.
      sendAll(g, [c('QUERY_STATUS', A), c('DTR0', undefined, 1)], 6000);
      expect(known(g), by.id).toBe(false);
      sendAll(g, [by], 7000);
      expect([known(g), g.colourWaits(0)], by.id).toEqual([true, false]);
    }
    // With nothing loaded this session, an ACTIVATE brings in what is not known.
    const g = bench();
    expect(g.colourWaits(0)).toBe(true);
    sendAll(g, [ACT]);
    expect([known(g), g.colourWaits(0)]).toEqual([false, false]);
    expect(g.colourWaits(9)).toBe(false);
  });

  it('does not know a colour from a part of one', () => {
    // Five channels: the red, green and blue alone leave the whites as they were.
    const five = { colour: 0xa0 };
    const mix = rgbwafCommands(A, [254, 0, 0, 0, 0, 0], false);
    const g = bench(five);
    sendAll(g, [...mix.slice(0, 4), ACT]);
    expect(known(g)).toBe(false);
    sendAll(g, [...mix, ACT], 7000);
    expect(known(g)).toBe(true);
    // 255 leaves a channel as it was, and 65535 a colour temperature.
    // Gear with three channels takes no white, amber and free colour, so that part alone is nothing.
    const waf = load(254, 0, 0).slice(4);
    for (const cmds of [load(254, 255, 0), tcCommands(A, 0xffff, false), waf]) {
      const h = bench();
      sendAll(h, [...cmds, ACT]);
      expect([known(h), top(h)]).toEqual([false, third]);
    }
  });

  it('knows nothing of the colour after a fault, or after a scan', () => {
    const g = bench();
    sendAll(g, [...load(254, 0, 0), ACT]);
    tell(g, c('DAPC', A, 100), FAULT, 7000);
    expect([known(g), g.colourWaits(0), top(g)]).toEqual([false, true, third]);
    // An ACTIVATE that may not have arrived brings nothing in.
    const h = bench();
    sendAll(h, load(254, 0, 0));
    tell(h, ACT, FAULT, 7000);
    expect(known(h)).toBe(false);
    const s = bench();
    sendAll(s, [...load(254, 0, 0), ACT]);
    expect(scanInto(s, 0, c5, 9000).ok).toBe(true);
    expect([known(s), s.colourWaits(0), top(s)]).toEqual([false, true, third]);
  });

  it('knows the colour of a scene stored with one this session, and of no other', () => {
    const recalled = (g: Governor, scene: number, at = 9000) => {
      tell(g, c('GO_TO_SCENE', A, scene), undefined, at);
      return known(g);
    };
    const store = (scene: number) => [c('DTR0', undefined, 90), c('SET_SCENE', A, scene)];
    const g = bench();
    sendAll(g, [...store(4), ...load(254, 0, 0), ...store(3), ACT]);
    expect(recalled(g, 4)).toBe(false);
    expect(recalled(g, 3)).toBe(true);
    expect(top(g)).toBe(220);
    // Stored again with nothing loaded, the scene holds no colour this session knows.
    sendAll(g, store(3), 11_000);
    expect(recalled(g, 3, 13_000)).toBe(false);
    // A part of a colour is no better.
    sendAll(g, [...load(254, 255, 0), ...store(5)], 15_000);
    expect(recalled(g, 5, 17_000)).toBe(false);
    // A rescan forgets which scenes were stored.
    const s = bench();
    sendAll(s, [...load(254, 0, 0), ...store(3)]);
    expect(scanInto(s, 0, c5, 9000).ok).toBe(true);
    expect(recalled(s, 3, 11_000)).toBe(false);
  });

  it('keeps what it knows of the colour when a slot read back as empty is recalled', () => {
    const g = bench();
    sendAll(g, [...load(254, 0, 0), ACT, c('DAPC', A, 200)]);
    const recall = tx([c('GO_TO_SCENE', A, 4)]);
    expect(g.judge(recall, 9000).kind).toBe('allow');
    tell(g, c('GO_TO_SCENE', A, 4), undefined, 9000);
    expect([known(g), top(g)]).toEqual([true, 220]);
    // The side the gear named stands as well.
    const w = bench();
    tell(w, c('DT8_QUERY_COLOUR_STATUS', A), reply(0x20), 4000);
    tell(w, c('GO_TO_SCENE', A, 4), undefined, 9000);
    expect([w.addressInfo(0)?.sideRead, top(w)]).toEqual(['tc', 220]);
    // Written since it was read, the slot is not known to be empty.
    sendAll(g, [c('DTR0', undefined, 255), c('SET_SCENE', A, 4), c('GO_TO_SCENE', A, 4)], 11_000);
    expect(known(g)).toBe(false);
  });

  it('refuses a scene whose level is over the ceiling with every channel full, and allows a lower one', () => {
    const scenes = [0, 0, 200, third];
    const g = bench({ scenes });
    const recall = (n: number) => g.judge(tx([c('GO_TO_SCENE', A, n)]), 20_000);
    expect(reason(recall(2))).toBe('This would take the light above the ceiling.');
    expect(recall(3).kind).toBe('allow');
  });

  it('counts the side the gear says it lights by, until a colour is set or a scene recalled', () => {
    const g = bench();
    const status = (r: SendResult) => {
      tell(g, c('DT8_QUERY_COLOUR_STATUS', A), r, 4000);
      return [g.addressInfo(0)?.sideRead, top(g)];
    };
    expect(status(reply(0x20))).toEqual(['tc', 220]);
    expect(status(reply(0x80))).toEqual(['rgbwaf', third]);
    expect(status(reply(0x02))).toEqual([undefined, third]);
    expect(status(reply(0x22))).toEqual(['tc', 220]);
    // A lost reply leaves the older answer behind.
    expect(status(NONE)).toEqual([undefined, third]);
    status(reply(0x20));
    // An ordinary level brings in no colour, so the answer stands.
    sendAll(g, [c('DAPC', A, 120)]);
    expect(g.addressInfo(0)?.sideRead).toBe('tc');
    sendAll(g, [...load(254, 254, 254), ACT], 6000);
    expect([g.addressInfo(0)?.sideRead, top(g)]).toEqual([undefined, third]);
    status(reply(0x20));
    sendAll(g, [c('DTR0', undefined, 90), c('SET_SCENE', A, 2), c('GO_TO_SCENE', A, 2)], 8000);
    expect([g.addressInfo(0)?.sideRead, top(g)]).toEqual([undefined, third]);
  });

  it('is not known from a loaded colour that a RESET threw away', () => {
    const g = bench();
    sendAll(g, [...load(254, 0, 0), c('RESET', A)]);
    expect([known(g), top(g)]).toEqual([false, third]);
  });

  it('is not known from a copy of a colour that was not known', () => {
    const copy = [c('DT8_COPY_REPORT_TO_TEMPORARY', A), ACT];
    const g = bench();
    sendAll(g, copy);
    expect([known(g), top(g)]).toEqual([false, third]);
    sendAll(g, [...load(254, 0, 0), ACT, ...copy], 7000);
    expect([known(g), top(g)]).toEqual([true, 220]);
  });

  it('counts both sides once part of a colour may have changed the side', () => {
    const onWhites = (r?: SendResult) => {
      const g = bench();
      tell(g, c('DT8_QUERY_COLOUR_STATUS', A), reply(0x20), 4000);
      expect(top(g)).toBe(220);
      sendAll(g, load(254, 254, r === undefined ? 255 : 254));
      tell(g, ACT, r, 6000);
      return top(g);
    };
    expect(onWhites()).toBe(third);
    // An ACTIVATE that faulted may have arrived all the same.
    expect(onWhites(FAULT)).toBe(third);
    // "No change" to the side it is on, which the safety profile leaves waiting, changes nothing.
    const g = bench();
    tell(g, c('DT8_QUERY_COLOUR_STATUS', A), reply(0x20), 4000);
    sendAll(g, tcCommands(A, 0xffff));
    expect(top(g)).toBe(220);
    // A scan asks again, so its answer has to come before the older one counts.
    expect(scanInto(g, 0, c5, 9000).ok).toBe(true);
    expect(top(g)).toBe(third);
  });

  it('is not known from a scene whose stored colour may be gone', () => {
    const store = [...load(254, 0, 0), c('DTR0', undefined, 90), c('SET_SCENE', A, 3)];
    for (const [what, r] of [
      [c('REMOVE_FROM_SCENE', A, 3)],
      [c('RESET', A)],
      [c('SET_SCENE', A, 3), FAULT],
    ] as [Command, SendResult?][]) {
      const g = bench();
      sendAll(g, store);
      tell(g, what, r, 7000);
      tell(g, c('GO_TO_SCENE', A, 3), undefined, 9000);
      expect(known(g), what.id).toBe(false);
    }
  });

  it('is not known at an address after gear was moved between addresses', () => {
    const g = bench();
    sendAll(g, [...load(254, 0, 0), ACT, c('DTR0', undefined, 3), c('SET_SHORT_ADDRESS', B)]);
    expect(known(g)).toBe(false);
  });

  it('is always known for gear with none, and for the simulated bench', () => {
    const g = hw();
    expect(scanInto(g, 0).ok).toBe(true);
    tell(g, c('GO_TO_SCENE', A, 3), undefined, 5000);
    expect([known(g), top(g)]).toEqual([true, 220]);
    const s = sim();
    tell(s, c('QUERY_DEVICE_TYPE', B), reply(8));
    tell(s, c('GO_TO_SCENE', B, 3));
    expect(s.addressInfo(1)?.colourKnown).toBe(true);
  });
});

describe('the flash limit on hardware (ADR 0028)', () => {
  const FLASHES = (scope: string) => `Flash limit: more than three flashes a second (${scope}).`;
  /** Judge and send a command six times, 100 ms apart, then judge it a seventh time. */
  const seventh = (g: Governor, cmds: readonly Command[], from = 10_000): Verdict => {
    for (let k = 0; k < 6; k++) {
      const cmd = cmds[k % cmds.length] ?? c('TERMINATE');
      expect(g.judge(tx([cmd]), from + 100 * k).kind, `${cmd.id} ${String(k)}`).not.toBe('refuse');
      tell(g, cmd, undefined, from + 100 * k + 32, k);
    }
    return g.judge(tx([cmds[0] ?? c('TERMINATE')]), from + 600);
  };
  /** The brightness turns the limit has counted for a light or the room. */
  const turnsIn = (g: Governor, scope: string): number[] =>
    (
      JSON.parse(g.fingerprint()) as {
        flashes: { scope: string; what: string; times: number[] }[];
      }
    ).flashes.find((f) => f.scope === scope && f.what === 'brightness')?.times ?? [];
  const heard = (g: Governor, n: number) => {
    tell(g, c('QUERY_CONTROL_GEAR_PRESENT', short(n)), reply(255));
  };

  it('counts what the model predicts for gear a scan read', () => {
    const g = hw();
    expect(scanInto(g, 0, { level: 100 }).ok).toBe(true);
    // The same level again and again changes nothing.
    expect(seventh(g, [c('DAPC', A, 100)]).kind).toBe('allow');
    expect(reason(seventh(g, [c('DAPC', A, 200), c('OFF', A)], 20_000))).toBe(FLASHES('A0'));
  });

  it('counts every command to gear whose light is not known as one turn', () => {
    const never = hw();
    const answered = hw();
    heard(answered, 0);
    const failed = hw();
    expect(scanInto(failed, 0, { status: 0x10 }).ok).toBe(false);
    const faulted = hw();
    expect(scanInto(faulted, 0, { level: 100 }).ok).toBe(true);
    tell(faulted, c('DAPC', A, 100), FAULT, 5000);
    for (const g of [never, answered, failed, faulted]) {
      const v = seventh(g, [c('DAPC', A, 100)]);
      expect(reason(v)).toBe(FLASHES('A0'));
      const at = v.kind === 'refuse' ? (v.retryAt ?? 0) : 0;
      expect(at).toBeGreaterThanOrEqual(11_000);
      expect(at).toBeLessThan(11_050);
      expect(g.judge(tx([c('DAPC', A, 100)]), at).kind).not.toBe('refuse');
      // OFF is never held.
      expect(g.judge(tx([c('OFF', A)]), 10_600).kind).toBe('allow');
    }
  });

  it('counts a colour with its level as one turn there, and a second level as another', () => {
    const g = hw();
    heard(g, 0);
    const levels = (n: number) => Array.from({ length: n }, () => c('DAPC', A, 100));
    expect(g.judge(tx(levels(6)), 10_000).kind).not.toBe('refuse');
    // Seven in one transaction never go, so there is no time to try again.
    expect(g.judge(tx(levels(7)), 10_000)).toEqual({ kind: 'refuse', reason: FLASHES('A0') });
    // Two lights not known, changed once each in one transaction, are one turn of the room.
    for (let k = 0; k < 6; k++)
      for (const a of [A, B]) tell(g, c('DAPC', a, 100), undefined, 20_000 + 100 * k, 100 + k);
    expect(turnsIn(g, 'room')).toEqual([0, 1, 2, 3, 4, 5].map((k) => 20_000 + 100 * k));
    expect(turnsIn(g, 'A1')).toEqual(turnsIn(g, 'room'));
  });

  it('adds up the room without a light that is not known, so it cannot hide the others', () => {
    const turns = (fault: boolean) => {
      const g = hw();
      expect(scanInto(g, 0, { level: 0 }).ok).toBe(true);
      expect(scanInto(g, 1, { level: 254 }).ok).toBe(true);
      g.markInventoryFresh(false);
      // A1 is taken to be at full. When this frame fails, it may be, and it may be dark.
      tell(g, c('DAPC', B, 254), fault ? FAULT : undefined, 9000, 1);
      for (let k = 0; k < 4; k++)
        tell(g, c('DAPC', A, k % 2 === 0 ? 90 : 0), undefined, 10_000 + 100 * k, 10 + k);
      return turnsIn(g, 'room').filter((t) => t >= 10_000);
    };
    // Beside a light at full, a dim one coming and going is under 10% of the room.
    expect(turns(false)).toEqual([]);
    expect(turns(true)).toEqual([10_000, 10_100, 10_200, 10_300]);
  });

  it('adds it up again as modelled, so a light not known cannot make flashes that are not seen', () => {
    // A1 fades up over 0.7 s, and A0 goes down in steps. Each step is a fall of the room, and the fade
    // brings the light back before the next.
    const during = (fault: boolean) => {
      const g = hw();
      for (const n of [0, 1])
        expect(scanInto(g, n, { level: n === 0 ? 215 : 0, fade: n === 0 ? 0x07 : 0x17 }).ok).toBe(
          true,
        );
      g.markInventoryFresh(false);
      if (fault) tell(g, c('QUERY_STATUS', B), FAULT, 9000);
      tell(g, c('DAPC', B, 215), undefined, 10_000, 1);
      for (const [k, v] of [205, 195, 185, 175].entries())
        tell(g, c('DAPC', A, v), undefined, 10_120 + 120 * k, 10 + k);
      return g;
    };
    const known = during(false);
    const not = during(true);
    // Added up without A1, the room only gets darker, after the one turn its command counts for.
    expect(turnsIn(known, 'room').length).toBeGreaterThan(5);
    expect(turnsIn(not, 'room').length).toBeLessThan(3);
    expect(turnsIn(not, 'room as modelled')).toEqual(turnsIn(known, 'room'));
    // Both are the room to a person.
    const next = tx([c('DAPC', A, 160), c('DAPC', B, 85), c('DAPC', A, 215)]);
    for (const g of [known, not]) expect(reason(g.judge(next, 10_600))).toBe(FLASHES('room'));
  });

  it('does not take scene 0 for switching off', () => {
    const g = hw();
    expect(scanInto(g, 0, { level: 0, scenes: [220] }).ok).toBe(true);
    expect(verify(g).ok).toBe(true);
    g.markInventoryFresh(false);
    const recall: Command = { id: 'GO_TO_SCENE', address: A, value: 0 };
    expect(reason(seventh(g, [recall, c('OFF', A)]))).toBe(FLASHES('A0'));
  });

  it('counts "On" at a level that is not known, though the light is taken to be there already', () => {
    const g = hw();
    expect(scanInto(g, 0, { level: 220 }).ok).toBe(true);
    g.markInventoryFresh(false);
    tell(g, c('GO_TO_LAST_ACTIVE_LEVEL', A), undefined, 9000, 1);
    // The level that makes it known again counts too, and the same level once more does not.
    tell(g, c('DAPC', A, 220), undefined, 9500, 2);
    tell(g, c('DAPC', A, 220), undefined, 10_000, 3);
    for (const scope of ['A0', 'room'])
      expect([scope, turnsIn(g, scope)]).toEqual([scope, [9000, 9500]]);
  });

  it('counts a second level in one transaction as another change when the first made the light known', () => {
    const g = hw();
    expect(scanInto(g, 0, { level: 0 }).ok).toBe(true);
    g.markInventoryFresh(false);
    // Its last active level is not known, so neither is the light. OFF makes it known.
    tell(g, c('GO_TO_LAST_ACTIVE_LEVEL', A), undefined, 9000, 1);
    tell(g, c('OFF', A), undefined, 9100, 2);
    tell(g, c('DAPC', A, 215), undefined, 9130, 2);
    for (const scope of ['A0', 'room', 'room as modelled'])
      expect([scope, turnsIn(g, scope)]).toEqual([scope, [9000, 9100, 9130]]);
  });

  it('counts a colour loaded in gear that is not known as coming in with its next level', () => {
    const g = hw();
    heard(g, 0);
    const load = c('DT8_SET_TEMPORARY_TC', A);
    // The level brings the first colour in, so the second is another change.
    for (const [k, cmd] of [load, c('DAPC', A, 100), load, c('DT8_ACTIVATE', A)].entries())
      tell(g, cmd, undefined, 9000 + 30 * k, 1);
    expect(turnsIn(g, 'A0')).toEqual([9030, 9091]);
    // A colour and its level are one.
    for (const [k, cmd] of [load, c('DT8_ACTIVATE', A), c('DAPC', A, 100)].entries())
      tell(g, cmd, undefined, 12_000 + 30 * k, 2);
    expect(turnsIn(g, 'A0').filter((t) => t >= 12_000)).toEqual([12_031]);
  });

  it('counts commands that name an address a scan heard nothing at', () => {
    const g = hw();
    heard(g, 0);
    // Its supply was off for the scan, and is on again.
    tell(g, c('QUERY_CONTROL_GEAR_PRESENT', B), NONE, 200);
    g.markEmpty(1);
    expect(g.addressInfo(1)?.empty).toBe(true);
    for (let k = 0; k < 6; k++)
      tell(g, c('DAPC', B, k % 2 === 0 ? 220 : 1), undefined, 9000 + 100 * k, k);
    expect(turnsIn(g, 'A1')).toHaveLength(6);
    expect(turnsIn(g, 'room')).toHaveLength(6);
    // A broadcast does not count what is most likely not there.
    tell(g, c('DAPC', broadcast, 1), undefined, 9700, 9);
    expect(turnsIn(g, 'A1')).toHaveLength(6);
  });

  it('takes all five outputs as not known while one of them is', () => {
    const five = (fault: boolean) => {
      const g = hw();
      g.setFive([1, 2, 3, 4, 5], DEFAULT_OUTPUTS_5C);
      expect(scanInto(g, 0, { level: 0 }).ok).toBe(true);
      for (const n of [1, 2, 3, 4, 5])
        expect(scanInto(g, n, { level: n === 2 || n === 4 ? 220 : 0 }).ok).toBe(true);
      g.markInventoryFresh(false);
      tell(g, c('DAPC', short(5), 0), fault ? FAULT : undefined, 5000, 1);
      return g;
    };
    // The level output 2 is at already: nothing changes, unless another output is not known.
    for (const [fault, turns] of [
      [false, []],
      [true, [10_000, 10_100, 10_200]],
    ] as [boolean, number[]][]) {
      const g = five(fault);
      for (let k = 0; k < 3; k++)
        tell(g, c('DAPC', short(2), 220), undefined, 10_000 + 100 * k, 10 + k);
      expect(turnsIn(g, 'A1').filter((t) => t >= 10_000)).toEqual(turns);
      expect(turnsIn(g, 'A2')).toEqual([]);
      // The room is added up without any of the five, so a dim light beside them is seen.
      tell(g, c('DAPC', A, 90), undefined, 12_000, 20);
      tell(g, c('OFF', A), undefined, 12_100, 21);
      expect(turnsIn(g, 'room').filter((t) => t >= 12_000)).toEqual(fault ? [12_000, 12_100] : []);
    }
  });

  it('models an output of the five only when a plain dimmer answers there', () => {
    const g = hw();
    g.setFive([1, 2, 3, 4, 5], DEFAULT_OUTPUTS_5C);
    expect(scanInto(g, 0).ok).toBe(true);
    expect(scanInto(g, 1, { types: [6, 8], colour: 0x02 }).ok).toBe(true);
    expect(scanInto(g, 2).ok).toBe(true);
    expect(
      [0, 1, 2].map((n) => g.shadow.all.find((u) => u.id === `hw${String(n)}`)?.output),
    ).toEqual([undefined, undefined, 1]);
    expect(g.fiveFound).toBe(false);
    for (const n of [1, 3, 4]) expect(scanInto(g, n).ok).toBe(true);
    expect(g.fiveFound).toBe(false);
    expect(scanInto(g, 5, { types: [8], colour: 0x02 }).ok).toBe(true);
    expect(g.fiveFound).toBe(false);
    expect(scanInto(g, 5).ok).toBe(true);
    expect(g.fiveFound).toBe(true);
  });

  it('says a group holds the five alone only when it has read that of each', () => {
    const g = hw();
    g.setFive([1, 2, 3, 4, 5], DEFAULT_OUTPUTS_5C);
    const groups = (of: Record<number, number | undefined>) => {
      for (const n of [0, 1, 2, 3, 4, 5])
        expect(
          scanInto(g, n, {
            groups: of[n] ?? 0,
            ...(n in of && of[n] === undefined ? { lost: ['QUERY_GROUPS_8_15'] } : {}),
          }).ok,
        ).toBe(!(n in of && of[n] === undefined));
      g.markInventoryFresh(false);
      return g.fiveAlone(15);
    };
    const in15 = 1 << 15;
    const all = { 1: in15, 2: in15, 3: in15, 4: in15, 5: in15 };
    expect(groups(all)).toBe(true);
    expect(groups({ ...all, 0: in15 })).toBe(false);
    // Five in the group, and one of them is another light.
    expect(groups({ ...all, 0: in15, 3: 0 })).toBe(false);
    // An output whose groups were not read may be in it, and may not.
    expect(groups({ ...all, 4: undefined })).toBe(false);
  });

  it('starts a light again from what a scan reads, after it was not known', () => {
    const g = hw();
    expect(scanInto(g, 0, { level: 0 }).ok).toBe(true);
    expect(scanInto(g, 1, { level: 0 }).ok).toBe(true);
    g.markInventoryFresh(false);
    tell(g, c('DAPC', B, 200), FAULT, 9000, 1);
    // The frame was lost: the scan finds the light off, where the limit had it at 200.
    expect(scanInto(g, 1, { level: 0 }, 9100).ok).toBe(true);
    const before = [turnsIn(g, 'A1').length, turnsIn(g, 'room').length];
    tell(g, c('DAPC', B, 200), undefined, 9200, 2);
    expect(turnsIn(g, 'A1').length).toBe((before[0] ?? 0) + 1);
    expect(turnsIn(g, 'room').length).toBe((before[1] ?? 0) + 1);
    // It is known again, so going on up is the same way, and only coming down is another turn.
    tell(g, c('DAPC', B, 215), undefined, 9300, 3);
    expect(turnsIn(g, 'A1').length).toBe((before[0] ?? 0) + 1);
    expect(turnsIn(g, 'room').length).toBe((before[1] ?? 0) + 1);
    tell(g, c('OFF', B), undefined, 9400, 4);
    expect(turnsIn(g, 'A1').length).toBe((before[0] ?? 0) + 2);
    expect(turnsIn(g, 'room').length).toBe((before[1] ?? 0) + 2);
  });

  it('counts a change as a turn when a light stops being known part way through it', () => {
    const turns = (fault: boolean) => {
      const g = hw();
      expect(scanInto(g, 0, { level: 100 }).ok).toBe(true);
      expect(scanInto(g, 1, { level: 100, types: [6, 8], colour: 0x02 }).ok).toBe(true);
      g.markInventoryFresh(false);
      // One transaction, and neither command changes the light it is known to give.
      tell(g, c('DAPC', B, 100), fault ? FAULT : undefined, 9000, 1);
      tell(g, c('DAPC', A, 100), undefined, 9030, 1);
      return turnsIn(g, 'room');
    };
    expect(turns(false)).toEqual([]);
    expect(turns(true)).toEqual([9000]);
  });

  it('takes the last active level as not known until this session has set a level', () => {
    const g = hw();
    expect(scanInto(g, 0, { level: 0 }).ok).toBe(true);
    expect(scanInto(g, 1, { level: 0 }).ok).toBe(true);
    g.markInventoryFresh(false);
    const at = [
      c('GO_TO_LAST_ACTIVE_LEVEL', broadcast),
      c('OFF', A),
      // A1 may have come on dim, and then this is a rise.
      c('RECALL_MAX_LEVEL', B),
      c('GO_TO_LAST_ACTIVE_LEVEL', B),
    ].map((cmd, k) => {
      tell(g, cmd, undefined, 10_000 + 100 * k, k);
      return turnsIn(g, 'room').length;
    });
    // Its last active level is now the one it is at, so the last of them changes nothing.
    expect(at).toEqual([1, 2, 3, 3]);
  });

  it('knows the level again after one that is set, and not after a step or a scene without one', () => {
    const scenes = Array.from({ length: 16 }, (_, k) => (k === 1 ? 150 : 255));
    const heading = (cmd: Command, r?: SendResult) => {
      const g = hw();
      expect(scanInto(g, 0, { level: 0, scenes }).ok).toBe(true);
      tell(g, c('GO_TO_LAST_ACTIVE_LEVEL', A), undefined, 5000);
      expect(g.heading(0)).toBeUndefined();
      tell(g, cmd, r, 9000);
      return g.heading(0);
    };
    expect(heading(c('DAPC', A, 90))).toBe(90);
    expect(heading(c('OFF', A))).toBe(0);
    expect(heading(c('RECALL_MAX_LEVEL', A))).toBe(220);
    expect(heading(c('RECALL_MIN_LEVEL', A))).toBe(85);
    expect(heading(c('GO_TO_SCENE', A, 1))).toBe(150);
    for (const cmd of [c('GO_TO_SCENE', A, 2), c('STEP_UP', A), c('DAPC', A, 255)])
      expect(heading(cmd), cmd.id).toBeUndefined();
    for (const cmd of [c('RECALL_MAX_LEVEL', A), c('GO_TO_SCENE', A, 1)])
      expect(heading(cmd, FAULT), cmd.id).toBeUndefined();
  });

  it('counts gear no scan found for a group or a broadcast, while the inventory is in doubt', () => {
    const unfound = FLASHES('gear without a known address');
    const bench = () => {
      const g = hw();
      expect(scanInto(g, 0, { level: 100, groups: 1 }).ok).toBe(true);
      return g;
    };
    // The level A0 is at, so only the gear that was not found can be what is counted.
    for (const a of [group(0), group(5), broadcast]) {
      expect(reason(seventh(bench(), [c('DAPC', a, 100)]))).toBe(unfound);
      const found = bench();
      found.markInventoryFresh(true);
      expect(reason(seventh(found, [c('DAPC', a, 100)]))).toBe(unfound);
      const fresh = bench();
      fresh.markInventoryFresh(false);
      expect(seventh(fresh, [c('DAPC', a, 100)]).kind).toBe('allow');
      // A short address reaches only its own gear.
      expect(seventh(bench(), [c('DAPC', A, 100)]).kind).toBe('allow');
    }
    const fresh = bench();
    fresh.markInventoryFresh(false);
    expect(reason(seventh(fresh, [c('DAPC', unaddressed, 100)]))).toBe(unfound);
  });

  it('does not count an address a scan found empty in a broadcast, and one lost reply does not make it so', () => {
    const g = hw();
    expect(scanInto(g, 0, { level: 100, groups: 1 }).ok).toBe(true);
    heard(g, 1);
    tell(g, c('QUERY_CONTROL_GEAR_PRESENT', B), NONE, 200);
    g.markInventoryFresh(false);
    expect(reason(seventh(g, [c('DAPC', broadcast, 100)]))).toBe(FLASHES('A1'));
    g.markEmpty(1);
    expect(seventh(g, [c('DAPC', broadcast, 100)], 20_000).kind).toBe('allow');
    // Named, it counts: its supply may be back since the scan.
    expect(reason(seventh(g, [c('DAPC', B, 100)], 30_000))).toBe(FLASHES('A1'));
  });

  it('follows the groups the app writes, with no scan between', () => {
    const g = hw();
    expect(scanInto(g, 0, { level: 0 }).ok).toBe(true);
    expect(verify(g).ok).toBe(true);
    g.markInventoryFresh(false);
    const blink = [c('DAPC', group(5), 200), c('OFF', group(5))];
    // A0 is not in group 5, so the group lights nothing.
    expect(seventh(g, blink).kind).toBe('allow');
    tell(g, c('ADD_TO_GROUP', A, 5), undefined, 15_000);
    expect(g.inventoryStale).toBe(false);
    expect(g.addressInfo(0)?.groups).toBe(1 << 5);
    expect(reason(seventh(g, blink, 20_000))).toBe(FLASHES('A0'));
    // Its verified gear takes an indirect level from the group too.
    expect(g.judge(tx([c('RECALL_MAX_LEVEL', group(5))]), 25_000).kind).toBe('allow');
    g.setCeiling(200, 'ui');
    expect(reason(g.judge(tx([c('RECALL_MAX_LEVEL', group(5))]), 25_000))).toBe(
      'RECALL MAX LEVEL: Address 0 is not verified.',
    );
    tell(g, c('REMOVE_FROM_GROUP', A, 5), undefined, 26_000);
    expect(g.addressInfo(0)?.groups).toBe(0);
    expect(seventh(g, blink, 30_000).kind).toBe('allow');
  });

  it('counts gear in every group once a command that changes groups may have been lost', () => {
    for (const lost of [c('REMOVE_FROM_GROUP', A, 3), c('ADD_TO_GROUP', A, 1), c('RESET', A)]) {
      const g = hw();
      expect(scanInto(g, 0, { groups: 1 << 3 }).ok).toBe(true);
      expect(verify(g).ok).toBe(true);
      g.markInventoryFresh(false);
      tell(g, lost, FAULT, 5000);
      expect(g.addressInfo(0)?.groups, lost.id).toBeUndefined();
      const blink = [c('DAPC', group(3), 200), c('OFF', group(3))];
      expect(reason(seventh(g, blink, 20_000)), lost.id).toMatch(/^Flash limit/);
      expect(reason(g.judge(tx([c('RECALL_MIN_LEVEL', group(3))]), 25_000)), lost.id).toBe(
        'RECALL MIN LEVEL: Address 0 is not verified.',
      );
    }
  });

  it('takes one RESET at a time', () => {
    const g = hw();
    g.unlock('reset', 'console', true);
    expect(g.judge(tx([c('RESET', A)], 'console'), 20_000).kind).toBe('allow');
    for (const other of [A, B])
      expect(reason(g.judge(tx([c('RESET', A), c('RESET', other)], 'console'), 20_000))).toBe(
        'Only one RESET in 10 s. Send them apart.',
      );
  });

  it('counts a change of side with nothing else loaded, as the bench saw it (S12-G2)', () => {
    // A load of "no change" and ACTIVATE took driver B from red to its whites, and back.
    const g = hw();
    expect(scanInto(g, 1, { types: [6, 8], colour: 0x62, level: 170 }).ok).toBe(true);
    expect(verify(g, 1).ok).toBe(true);
    const send = (cmds: readonly Command[], at: number, n: number) => {
      cmds.forEach((cmd, k) => {
        tell(g, cmd, undefined, at + 2 * k, n);
      });
    };
    send(rgbwafCommands(B, [254, 0, 0, 0, 0, 0]), 5000, 0);
    const whites = tcCommands(B, 0xffff);
    const colours = rgbwafCommands(B, [255, 255, 255, 255, 255, 255]);
    for (let k = 0; k < 6; k++) send(k % 2 === 0 ? whites : colours, 10_000 + 100 * k, k + 1);
    expect(reason(g.judge(tx(whites), 10_600))).toBe(FLASHES('A1'));
  });
});
