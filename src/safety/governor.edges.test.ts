/**
 * U-safety: the governor's settings, read-back checks, rules, limits and ceiling measure, each checked
 * to the exact outcome. Written against the Stage 3 mutation run (`docs/MUTATION.md`), and for ADR 0028.
 */
import { describe, expect, it } from 'vitest';
import { broadcast, group, short, unaddressed, type Address } from '../dali/address.ts';
import { encode, type Command } from '../dali/codec.ts';
import { arcToFraction } from '../dali/curve.ts';
import {
  framesFor,
  framesForAll,
  rgbwafCommands,
  tcCommands,
  type TxFrame,
} from '../dali/sequences.ts';
import { makeBench, type Bench } from '../../tests/harness/bench.ts';
import { maxArcForMix } from './mix.ts';
import { Rig } from '../sim/rig.ts';
import { channelsB, da5l } from '../sim/profile.ts';
import { Simulator } from '../sim/simulator.ts';
import { Governor, RESET_OFF_AFTER_MS } from './governor.ts';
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
const one = (cmd: Command): TxFrame => {
  const e = encode(cmd);
  return { frame: e.frame, sendTwice: e.sendTwice, expectReply: e.reply !== 'none' };
};
const reason = (v: Verdict): string => (v.kind === 'refuse' ? v.reason : '');
const OK = { ok: true };
const no = (r: string) => ({ ok: false, reason: r });

function bare(
  target: 'simulator' | 'hardware' = 'simulator',
  shadow = Simulator.benchWithChannels(),
) {
  return new Governor({ target, shadow });
}

/** Tell the governor a command went out, with what came back for its last frame. */
function tell(g: Governor, cmd: Command, result: SendResult = { kind: 'sent' }, at = 100): void {
  const frames = framesFor(cmd);
  frames.forEach((f, i) => {
    g.observe(
      { frame: f, at: at + i, source: 'internal' },
      i === frames.length - 1 ? result : { kind: 'sent' },
    );
  });
}
const reply = (byte: number): SendResult => ({ kind: 'reply', byte });
const present = (g: Governor, a: Address) => {
  tell(g, c('QUERY_CONTROL_GEAR_PRESENT', a), reply(255));
};

describe('replies to more than one address', () => {
  it('teach nothing about one address, and only QUERY MISSING SHORT ADDRESS finds unaddressed gear', () => {
    const g = bare('hardware', new Simulator([]));
    const unaddressedPresent = () =>
      (JSON.parse(g.fingerprint()) as { unaddressedPresent: boolean }).unaddressedPresent;
    expect(unaddressedPresent()).toBe(false);
    tell(g, c('QUERY_CONTROL_GEAR_PRESENT', broadcast), reply(255));
    tell(g, c('QUERY_STATUS', unaddressed), reply(0));
    expect(g.knownAddresses()).toEqual([]);
    expect(unaddressedPresent()).toBe(false);
    tell(g, c('QUERY_MISSING_SHORT_ADDRESS', broadcast), reply(255));
    expect(unaddressedPresent()).toBe(true);
  });
});

describe('the ceiling measure inside a fade', () => {
  it('finds a peak between breakpoints, where the level fades up as the colour mix fades down', async () => {
    const b = makeBench({ sim: Simulator.benchWithChannels() });
    await b.ready();
    await b.clock.advance(3000);
    const r = new Rig(b.sim, b.clock.now());
    r.run(rgbwafCommands(B, [254, 254, 254, 254, 254, 254]));
    r.to('DAPC', B, 158);
    r.set('SET_FADE_TIME', 1, 7);
    r.wait(100);
    const at = r.t;
    // At every breakpoint the measure is at most 0.92 of the ceiling. Part way through it is 1.07.
    r.run([...rgbwafCommands(B, [0, 0, 0, 0, 0, 0]), { id: 'DAPC', address: B, value: 220 }]);
    expect(b.governor.overCeiling(1, at)).toBe(true);
  });
});

describe('the ceiling setting', () => {
  it('takes whole arc levels from 1 to 254 only', () => {
    const g = bare();
    const bad = no('The ceiling must be an arc level from 1 to 254.');
    expect(g.setCeiling(0, 'ui')).toEqual(bad);
    expect(g.setCeiling(255, 'ui', true)).toEqual(bad);
    expect(g.setCeiling(1.5, 'ui')).toEqual(bad);
    expect(g.setCeiling(254, 'ui', true)).toEqual(OK);
    expect(g.setCeiling(1, 'ui')).toEqual(OK);
    expect(g.ceilingArc).toBe(1);
  });
  it('a governor cannot start with a ceiling outside 1 to 254', () => {
    const make = (ceilingArc: number) => () =>
      new Governor({ target: 'simulator', shadow: Simulator.benchWithChannels(), ceilingArc });
    for (const bad of [0, 255, 1.5, Number.NaN]) {
      expect(make(bad)).toThrow('The ceiling must be an arc level from 1 to 254.');
    }
    expect(make(1)().ceilingArc).toBe(1);
    expect(make(254)().ceilingArc).toBe(254);
  });
  it('raising needs a confirmed person, and setting the same value does not', () => {
    const g = bare();
    const raise = no('Raising the ceiling needs a confirmation from a person.');
    expect(g.setCeiling(230, 'script', true)).toEqual(raise);
    expect(g.setCeiling(230, 'ui')).toEqual(raise);
    expect(g.setCeiling(220, 'script')).toEqual(OK);
    expect(g.setCeiling(230, 'console', true)).toEqual(OK);
  });
  it('the lowest ceiling is the highest physical minimum of gear that is present', () => {
    const g = bare();
    present(g, A);
    tell(g, c('QUERY_PHYSICAL_MINIMUM', A), reply(85));
    // An address that has not answered QUERY CONTROL GEAR PRESENT does not count.
    tell(g, c('QUERY_PHYSICAL_MINIMUM', short(5)), reply(170));
    expect(g.setCeiling(85, 'ui')).toEqual(OK);
    const pct = (arcToFraction(85) * 100).toFixed(2);
    expect(g.setCeiling(84, 'ui')).toEqual(
      no(
        `A driver cannot go below arc level 85 (${pct}%). That is the lowest ceiling it can hold.`,
      ),
    );
  });
  it('an address stays verified only while its MAX LEVEL is known and at or under the ceiling', async () => {
    const b = makeBench();
    await b.ready();
    const g = b.governor;
    expect(g.setCeiling(220, 'ui')).toEqual(OK);
    expect([g.addressInfo(0)?.verified, g.addressInfo(1)?.verified]).toEqual([true, true]);
    // MAX LEVEL is known again only once read back.
    tell(g, c('SET_MAX_LEVEL', A), { kind: 'sent' }, b.clock.now());
    expect(g.addressInfo(0)?.maxLevel).toBeUndefined();
    expect(g.setCeiling(220, 'ui')).toEqual(OK);
    expect([g.addressInfo(0)?.verified, g.addressInfo(1)?.verified]).toEqual([false, true]);
    expect(g.setCeiling(219, 'ui')).toEqual(OK);
    expect(g.addressInfo(1)?.verified).toBe(false);
  });
});

describe('unlocks and resume', () => {
  it('an unlock needs a confirmed person', () => {
    const g = bare();
    const conf = no('An unlock needs a typed confirmation from a person.');
    expect(g.unlock('reset', 'script', true)).toEqual(conf);
    expect(g.unlock('reset', 'ui', false)).toEqual(conf);
    expect(g.isUnlocked('reset')).toBe(false);
    expect(g.unlock('reset', 'ui', true)).toEqual(OK);
    expect(g.unlock('expert', 'console', true)).toEqual(OK);
    expect([g.isUnlocked('reset'), g.isUnlocked('expert')]).toEqual([true, true]);
  });
  it('only a person can resume', () => {
    const g = bare();
    g.latch();
    expect(g.resume('script')).toEqual(no('Only a person can resume after panic.'));
    expect(g.resume('ui')).toEqual(OK);
  });
});

describe('verifying an address from its read-backs', () => {
  const good = { max: 200, min: 90, powerOn: 0, systemFailure: 255, linear: false };
  const seen = () => {
    const g = bare();
    tell(g, c('QUERY_MAX_LEVEL', A), reply(200));
    tell(g, c('QUERY_MIN_LEVEL', A), reply(90));
    return g;
  };
  it('refuses each read-back that shows the profile is not in place', () => {
    const g = seen();
    expect(g.markVerified(0, { ...good, linear: true })).toEqual(
      no('The dimming curve is not standard.'),
    );
    expect(g.markVerified(0, { ...good, max: 230 })).toEqual(
      no('MAX LEVEL reads 230, above the ceiling.'),
    );
    expect(g.markVerified(0, { ...good, min: 201 })).toEqual(
      no('MIN LEVEL reads above MAX LEVEL.'),
    );
    expect(g.markVerified(0, { ...good, powerOn: 5 })).toEqual(
      no('POWER ON LEVEL reads 5, not 0.'),
    );
    expect(g.markVerified(0, { ...good, systemFailure: 0 })).toEqual(
      no('SYSTEM FAILURE LEVEL reads 0, not 255.'),
    );
    expect(g.addressInfo(0)?.verified).toBe(false);
  });
  it('refuses read-backs that differ from what the governor saw on the bus', () => {
    const g = seen();
    const mismatch = no('The read-back does not match what the governor saw on the bus.');
    expect(g.markVerified(0, { ...good, max: 210 })).toEqual(mismatch);
    expect(g.markVerified(0, { ...good, min: 85 })).toEqual(mismatch);
    tell(g, c('DT6_QUERY_DIMMING_CURVE', A), reply(1));
    expect(g.markVerified(0, good)).toEqual(mismatch);
    tell(g, c('DT6_QUERY_DIMMING_CURVE', A), reply(0));
    expect(g.markVerified(0, good)).toEqual(OK);
    expect(g.addressInfo(0)?.verified).toBe(true);
  });
  it('accepts MIN LEVEL equal to MAX LEVEL', () => {
    const g = bare();
    tell(g, c('QUERY_MAX_LEVEL', B), reply(150));
    tell(g, c('QUERY_MIN_LEVEL', B), reply(150));
    expect(g.markVerified(1, { ...good, max: 150, min: 150 })).toEqual(OK);
  });
});

describe('rules, to the exact outcome', () => {
  it('a DAPC clamp carries one note, and other values above the ceiling are not touched', async () => {
    const b = makeBench({ sim: Simulator.benchWithChannels() });
    await b.ready();
    const v = b.governor.judge(tx([c('DAPC', A, 254)]), b.clock.now() + 5000);
    expect(v.kind === 'clamp' ? v.note : v.kind).toBe('DAPC 254 clamped to the ceiling, 220.');
    expect(b.governor.judge(tx([c('DTR0', undefined, 254)]), b.clock.now()).kind).toBe('allow');
    const two = b.governor.judge(tx([c('DAPC', A, 254), c('DAPC', B, 230)]), b.clock.now() + 5000);
    expect(two.kind === 'clamp' ? two.note : two.kind).toBe(
      'DAPC 254 clamped to the ceiling, 220. DAPC 230 clamped to the ceiling, 220.',
    );
  });
  it('a frame whose flags do not match its command is refused with the reason', () => {
    const g = bare();
    const off = one(c('OFF', A));
    const bad = 'OFF: the send-twice or reply flag does not match the command.';
    expect(reason(g.judge({ frames: [{ ...off, sendTwice: true }], source: 'ui' }, 0))).toBe(bad);
    expect(reason(g.judge({ frames: [{ ...off, expectReply: true }], source: 'ui' }, 0))).toBe(bad);
  });
  it('commands behind an unlock are judged by the unlock, even on unverified gear', () => {
    const g = bare();
    present(g, A);
    const d = [c('DTR0', undefined, 1), c('DTR1', undefined, 1), c('DTR2', undefined, 1)];
    expect(reason(g.judge(tx([c('RESET', A)], 'console'), 0))).toBe(
      'RESET: needs the reset unlock.',
    );
    expect(reason(g.judge(tx([...d, c('DT8_STORE_TC_LIMIT', A)], 'console'), 0))).toMatch(
      /: needs the expert unlock\.$/,
    );
    expect(reason(g.judge(tx([...d, c('DT6_SELECT_DIMMING_CURVE', A)], 'console'), 0))).toBe(
      'SELECT DIMMING CURVE: needs the expert unlock.',
    );
    g.unlock('reset', 'ui', true);
    expect(reason(g.judge(tx([c('RESET', A)], 'script'), 0))).toBe(
      'RESET: accepted only from a person at the console or the UI.',
    );
    expect(reason(g.judge(tx([c('DOWN', A)]), 0))).toBe('DOWN: Address 0 is not verified.');
    expect(reason(g.judge(tx([c('RESET', A)], 'console'), 0))).not.toMatch(/not verified/);
    expect(
      reason(g.judge(tx([c('DTR0', undefined, 5), c('SET_SHORT_ADDRESS', A)], 'console'), 0)),
    ).not.toMatch(/not verified/);
  });
  it('SET MAX LEVEL counts 255 as 254, and limits equal to the ceiling pass', () => {
    const g = bare();
    g.setCeiling(254, 'ui', true);
    const above = /the value is above the ceiling/;
    expect(
      reason(g.judge(tx([c('DTR0', undefined, 255), c('SET_MAX_LEVEL', A)], 'profile'), 0)),
    ).not.toMatch(above);
    g.setCeiling(200, 'ui');
    for (const id of ['SET_MIN_LEVEL', 'SET_POWER_ON_LEVEL', 'SET_MAX_LEVEL']) {
      expect(reason(g.judge(tx([c('DTR0', undefined, 200), c(id, A)], 'profile'), 0))).not.toMatch(
        above,
      );
      expect(reason(g.judge(tx([c('DTR0', undefined, 201), c(id, A)], 'profile'), 0))).toMatch(
        above,
      );
    }
  });
  it('colour commands to gear that has not reported colour are refused, short or group', () => {
    const g = bare();
    present(g, A);
    present(g, B);
    expect(reason(g.judge(tx(tcCommands(short(5), 250, false), 'profile'), 0))).toMatch(
      /the gear does not report Tc\.$/,
    );
    expect(
      reason(g.judge(tx(rgbwafCommands(short(5), [1, 1, 1, 1, 1, 1], false), 'profile'), 0)),
    ).toMatch(/the gear does not report RGBWAF\.$/);
    expect(reason(g.judge(tx(tcCommands(group(1), 250, false), 'profile'), 0))).toMatch(
      /not every addressed gear reports Tc\.$/,
    );
    expect(
      reason(g.judge(tx(rgbwafCommands(group(1), [1, 1, 1, 1, 1, 1], false), 'profile'), 0)),
    ).toMatch(/not every addressed gear reports RGBWAF\.$/);
  });
  it('colour commands to a group are allowed when every member supports them', async () => {
    const real = Simulator.benchWithChannels();
    const r = new Rig(real);
    r.to('ADD_TO_GROUP', 0, 3);
    r.to('ADD_TO_GROUP', 1, 3);
    r.to('ADD_TO_GROUP', 0, 4);
    r.to('ADD_TO_GROUP', 1, 5);
    const b = makeBench({ sim: real });
    await b.ready();
    const at = b.clock.now();
    expect(reason(b.governor.judge(tx(tcCommands(group(4), 250, false)), at))).toBe('');
    expect(reason(b.governor.judge(tx(tcCommands(group(3), 250, false)), at))).toMatch(
      /not every addressed gear reports Tc/,
    );
    const ch = [1, 1, 1, 1, 1, 1] as const;
    expect(reason(b.governor.judge(tx(rgbwafCommands(group(5), ch, false)), at))).toBe('');
    expect(reason(b.governor.judge(tx(rgbwafCommands(group(3), ch, false)), at))).toMatch(
      /not every addressed gear reports RGBWAF/,
    );
  });
  it('a group reaches its members and gear whose groups are not known', () => {
    const g = bare();
    present(g, A);
    present(g, B);
    tell(g, c('QUERY_GROUPS_0_7', A), reply(0b1000));
    tell(g, c('QUERY_GROUPS_8_15', A), reply(0));
    tell(g, c('QUERY_GROUPS_0_7', B), reply(0));
    tell(g, c('QUERY_GROUPS_8_15', B), reply(0));
    g.markInventoryFresh(false);
    expect(reason(g.judge(tx([c('DOWN', group(3))]), 0))).toBe('DOWN: Address 0 is not verified.');
    expect(reason(g.judge(tx([c('DOWN', group(5))]), 0))).not.toMatch(/not verified/);
    present(g, short(2));
    expect(reason(g.judge(tx([c('DOWN', group(5))]), 0))).toBe('DOWN: Address 2 is not verified.');
  });
  it('a frame to gear without a short address reaches no known address', () => {
    const g = bare();
    present(g, A);
    const before = JSON.parse(g.fingerprint()) as { info: unknown };
    tell(g, c('OFF', unaddressed));
    expect((JSON.parse(g.fingerprint()) as { info: unknown }).info).toEqual(before.info);
  });
  it('new addresses start known in the Simulator target and unknown on hardware', () => {
    const s = bare();
    present(s, A);
    const si = s.addressInfo(0);
    expect([si?.levelKnown, si?.colourKnown, si?.modelled]).toEqual([true, true, true]);
    const h = bare('hardware');
    present(h, A);
    const hi = h.addressInfo(0);
    expect([hi?.levelKnown, hi?.colourKnown, hi?.modelled]).toEqual([false, false, false]);
  });
});

describe('addresses held for now', () => {
  const HELD = 'A0 is held: the bench is being rebuilt.';
  const ready = async () => {
    const real = Simulator.bench();
    new Rig(real).to('ADD_TO_GROUP', 0, 3);
    const b = makeBench({ sim: real });
    await b.ready();
    return b;
  };
  it('takes no light change by any address that reaches them, and leaves others alone', async () => {
    const b = await ready();
    b.governor.holdAddresses([0], 'the bench is being rebuilt');
    const judge = (...cmds: Command[]) => b.governor.judge(tx(cmds), b.clock.now());
    for (const cmd of [
      c('DAPC', A, 100),
      c('DAPC', group(3), 100),
      c('DAPC', broadcast, 100),
      c('GO_TO_SCENE', A, 2),
      c('RECALL_MIN_LEVEL', group(3)),
      c('DT8_ACTIVATE', A),
    ])
      expect(reason(judge(cmd)), cmd.id).toBe(HELD);
    expect(reason(judge(c('DTR0', undefined, 100), c('SET_MAX_LEVEL', A)))).toBe(HELD);
    expect(reason(judge(c('DAPC', B, 100), c('DAPC', A, 100)))).toBe(HELD);
    expect(judge(c('DAPC', B, 100)).kind).toBe('allow');
    // A group the held gear is not in.
    expect(judge(c('DAPC', group(4), 100)).kind).toBe('allow');
  });
  it('lets OFF through, on its own or beside a change to other gear, and all that changes no light', async () => {
    const b = await ready();
    b.governor.holdAddresses([0, 1], 'the bench is being rebuilt');
    const judge = (...cmds: Command[]) => b.governor.judge(tx(cmds), b.clock.now()).kind;
    for (const cmd of [
      c('OFF', A),
      c('OFF', group(3)),
      c('OFF', broadcast),
      c('DAPC', A, 0),
      c('QUERY_STATUS', A),
      c('DTR0', undefined, 4),
    ])
      expect(judge(cmd), cmd.id).toBe('allow');
    expect(judge(...tcCommands(A, 300, false))).toBe('allow');
    b.governor.releaseAddresses([1]);
    expect(judge(c('OFF', A), c('DAPC', B, 100))).toBe('allow');
  });
  it('gives a time to ask again only when the hold has one', async () => {
    const b = await ready();
    const now = b.clock.now() + 0.4;
    b.governor.holdAddresses([0], 'the bench is being rebuilt');
    expect(b.governor.judge(tx([c('DAPC', A, 100)]), now)).toEqual({
      kind: 'refuse',
      reason: HELD,
    });
    b.governor.holdAddresses([0], 'the bench is being rebuilt', 250);
    expect(b.governor.judge(tx([c('DAPC', A, 100)]), now)).toEqual({
      kind: 'refuse',
      reason: HELD,
      retryAt: Math.ceil(now + 250),
    });
  });
  it('are let go one by one, or all at once', async () => {
    const b = await ready();
    const held = () =>
      [A, B].map((a) => b.governor.judge(tx([c('DAPC', a, 100)]), b.clock.now()).kind === 'refuse');
    b.governor.holdAddresses([0, 1], 'x');
    expect(held()).toEqual([true, true]);
    b.governor.releaseAddresses([1]);
    expect(held()).toEqual([true, false]);
    b.governor.releaseAddresses([1]);
    expect(held()).toEqual([true, false]);
    b.governor.holdAddresses([1], 'x');
    b.governor.releaseAddresses();
    expect(held()).toEqual([false, false]);
  });
});

describe('the flash limit (ADR 0028)', () => {
  const FLASHES = (scope: string) => `Flash limit: more than three flashes a second (${scope}).`;
  const retryAt = (v: Verdict): number => {
    if (v.kind !== 'refuse' || v.retryAt === undefined) throw new Error('no time to try again');
    return v.retryAt;
  };
  /** Both drivers in group 3, with a scene stored. The first change comes with no history. */
  const ready = async () => {
    const real = Simulator.bench();
    const r = new Rig(real);
    for (const n of [0, 1]) {
      r.to('ADD_TO_GROUP', n, 3);
      r.set('SET_SCENE', n, 200, 2);
    }
    const b = makeBench({ sim: real });
    await b.ready();
    await b.clock.advance(3000);
    return b;
  };
  const done = async (b: Bench, t: Transaction) => {
    expect((await b.run(t)).kind).toBe('done');
  };
  const raw = (a: number, data: number): Transaction => ({
    frames: [{ frame: { a, b: data }, sendTwice: false, expectReply: false }],
    source: 'console',
  });

  it.each([
    ['a short address', tx([c('DAPC', A, 200)])],
    ['a group', tx([c('DAPC', group(3), 200)])],
    ['a broadcast', tx([c('DAPC', broadcast, 200)])],
    ['a scene', tx([c('GO_TO_SCENE', A, 2)])],
    ['a scene recalled by a group', tx([c('GO_TO_SCENE', group(3), 2)])],
    ['RECALL MAX LEVEL', tx([c('RECALL_MAX_LEVEL', A)])],
    ['a raw frame', raw(0x00, 200)],
  ])('allows three flashes by %s, then gives the time the next may start', async (_, on) => {
    const b = await ready();
    const off = tx([c('OFF', broadcast)]);
    const start = b.clock.now();
    for (let k = 0; k < 3; k++) {
      await done(b, on);
      await done(b, off);
    }
    const v = b.governor.judge(on, b.clock.now());
    expect(reason(v)).toBe(FLASHES('A0'));
    const at = retryAt(v);
    expect(at).toBeGreaterThanOrEqual(start + 1000);
    expect(at).toBeLessThan(start + 1040);
    expect(b.governor.judge(on, at - 5).kind).toBe('refuse');
    expect(b.governor.judge(on, at).kind).toBe('allow');
    // The scheduler gives the time to the caller, and the change goes then.
    const r = await b.run(on);
    expect(r.kind === 'refused' ? r.retryAt : r.kind).toBe(at);
    await b.clock.advanceTo(at);
    await done(b, on);
  });

  it('never refuses OFF, which ends a flash and cannot start one', async () => {
    const b = await ready();
    await done(b, tx([c('DAPC', broadcast, 200)]));
    await b.clock.advance(3000);
    for (let k = 0; k < 3; k++) {
      await done(b, tx([c('OFF', broadcast)]));
      await done(b, tx([c('DAPC', broadcast, 200)]));
    }
    // Six turns, and the lights are on. A dimmer level would be the seventh.
    const judge = (...cmds: Command[]) => b.governor.judge(tx(cmds), b.clock.now());
    expect(reason(judge(c('DAPC', A, 100)))).toBe(FLASHES('A0'));
    for (const a of [A, B, group(3), broadcast]) {
      expect(judge(c('OFF', a)).kind).toBe('allow');
      expect(judge(c('DAPC', a, 0)).kind).toBe('allow');
    }
    expect(judge(c('OFF', A), c('OFF', B)).kind).toBe('allow');
    // An OFF does not carry a light change through with it.
    expect(reason(judge(c('OFF', A), c('DAPC', B, 100)))).toBe(FLASHES('A0'));
    await done(b, tx([c('OFF', broadcast)]));
    expect(judge(c('DAPC', A, 200)).kind).toBe('refuse');
  });

  it('counts the room as well as each light', async () => {
    const b = await ready();
    for (const a of [A, B, A]) {
      await done(b, tx([c('DAPC', a, 200)]));
      await done(b, tx([c('OFF', a)]));
    }
    // B has flashed once. The room has flashed three times.
    expect(reason(b.governor.judge(tx([c('DAPC', B, 200)]), b.clock.now()))).toBe(FLASHES('room'));
  });

  it('counts strong red on its own, at a steady brightness', async () => {
    const real = Simulator.of([{ id: 'B', profile: channelsB(), opts: { shortAddress: 1 } }]);
    const b = makeBench({ sim: real });
    await b.ready();
    const g = b.governor;
    const at = b.clock.now() + 5000;
    const colour = (r: number, green: number) => rgbwafCommands(B, [r, green, 0, 0, 0, 0]);
    // Green 76 is as bright as red 254, so only the red comes and goes.
    const red = colour(254, 0);
    const green = colour(0, 76);
    const show = (cmds: readonly Command[], t: number, n: number) => {
      cmds.forEach((cmd, k) => {
        for (const f of framesFor(cmd)) {
          real.send(f, t + k, 0);
          g.observe({ frame: f, at: t + k, source: 'ui', tx: n }, { kind: 'sent' });
        }
      });
    };
    show([...green, c('DAPC', B, 150)], at - 3000, 1000);
    for (let k = 0; k < 6; k++) show(k % 2 === 0 ? red : green, at + 100 * k, 1001 + k);
    const v = g.judge(tx(red), at + 600);
    expect(reason(v)).toBe('Flash limit: more than three red flashes a second (A1).');
    expect(g.judge(tx(red), retryAt(v)).kind).toBe('allow');
    // The same count of swaps between two colours of one brightness is not held.
    expect(g.judge(tx(colour(0, 74)), at + 600).kind).toBe('allow');
  });

  it('does not hold a slider moved one way, or small changes either way', async () => {
    const b = await ready();
    for (let v = 100; v <= 200; v += 5) await done(b, tx([c('DAPC', A, v)]));
    for (let k = 0; k < 20; k++) await done(b, tx([c('DAPC', A, k % 2 === 0 ? 198 : 200)]));
    expect(b.sim.unit('A')?.gear.levelAt(b.clock.now())).toBe(200);
  });

  it('gives no time to try again for a transaction that flashes too much in itself', async () => {
    const b = await ready();
    const levels = [200, 0, 200, 0, 200, 0, 200].map((v) => c('DAPC', A, v));
    const v = b.governor.judge(tx(levels), b.clock.now());
    expect(v).toEqual({ kind: 'refuse', reason: FLASHES('A0') });
    expect(b.governor.judge(tx(levels.slice(0, 6)), b.clock.now()).kind).toBe('allow');
  });
});

describe('RESET', () => {
  const unlocked = async () => {
    const b = makeBench();
    await b.ready();
    await b.clock.advance(3000);
    b.governor.unlock('reset', 'console', true);
    return b;
  };
  it('goes once in 10 s, and a refusal says when the next may go', async () => {
    const b = await unlocked();
    const sent = b.clock.now();
    expect((await b.run(tx([c('RESET', A)], 'console'))).kind).toBe('done');
    await b.clock.advance(3000);
    const reset = tx([c('RESET', B)], 'console');
    const v = b.governor.judge(reset, b.clock.now());
    expect(reason(v)).toBe('Only one RESET in 10 s.');
    const at = v.kind === 'refuse' ? (v.retryAt ?? 0) : 0;
    expect(at).toBeGreaterThanOrEqual(sent + 10_000);
    expect(b.governor.judge(reset, at).kind).toBe('allow');
    // With a register write in the same transaction too.
    const mixed = tx([c('DTR0', undefined, 1), c('RESET', A)], 'console');
    expect(reason(b.governor.judge(mixed, b.clock.now()))).toBe('Only one RESET in 10 s.');
  });
  it('is counted as a flash, and the OFF after it is not held', async () => {
    const b = await unlocked();
    for (let k = 0; k < 3; k++) {
      expect((await b.run(tx([c('DAPC', A, 200)]))).kind).toBe('done');
      expect((await b.run(tx([c('OFF', A)]))).kind).toBe('done');
    }
    const reset = tx([c('RESET', A)], 'console');
    const v = b.governor.judge(reset, b.clock.now());
    expect(reason(v)).toBe('Flash limit: more than three flashes a second (A0).');
    await b.clock.advanceTo(v.kind === 'refuse' ? (v.retryAt ?? 0) : 0);
    expect((await b.run(reset)).kind).toBe('done');
    await b.clock.advance(RESET_OFF_AFTER_MS);
    expect((await b.run(tx([c('OFF', A)], 'console'))).kind).toBe('done');
    expect(b.sim.unit('A')?.gear.levelAt(b.clock.now())).toBe(0);
  });
});

describe('the fingerprint', () => {
  it('shows the unlocks', () => {
    const g = bare();
    const before = g.fingerprint();
    g.unlock('expert', 'console', true);
    expect(g.fingerprint()).not.toBe(before);
  });
});

describe('the ceiling measure', () => {
  const fullB = async () => {
    const b = makeBench();
    await b.ready();
    await b.run(tx(rgbwafCommands(B, [254, 254, 254, 254, 254, 255])));
    await b.clock.advance(3000);
    return b;
  };
  it('lowers only the DAPCs to gear that is over, each to what its own mix allows', async () => {
    const b = await fullB();
    const v = b.governor.judge(tx([c('DAPC', A, 200), c('DAPC', B, 200)]), b.clock.now());
    expect(v.kind).toBe('clamp');
    const levels = v.kind === 'clamp' ? v.tx.frames.map((f) => f.frame.b) : [];
    expect(levels[0]).toBe(200);
    expect(levels[1]).toBeLessThan(200);
  });
  it('says only that levels were lowered when it lowered them to more than one', async () => {
    const real = Simulator.of([
      { id: 'A', profile: channelsB(), opts: { shortAddress: 0 } },
      { id: 'B', profile: channelsB(), opts: { shortAddress: 1 } },
    ]);
    const b = makeBench({ sim: real });
    await b.ready();
    await b.run(tx(rgbwafCommands(A, [254, 254, 0, 0, 0, 255])));
    await b.run(tx(rgbwafCommands(B, [254, 254, 254, 0, 0, 255])));
    const v = b.governor.judge(tx([c('DAPC', A, 220), c('DAPC', B, 220)]), b.clock.now());
    expect(v.kind === 'clamp' ? v.tx.frames.map((f) => f.frame.b) : v.kind).toEqual([
      maxArcForMix(220, 2),
      maxArcForMix(220, 3),
    ]);
    expect(v.kind === 'clamp' ? v.note : '').toBe(
      'Level lowered so the colour mix stays under the ceiling.',
    );
  });
  it('leaves a DAPC 255 alone, and refuses when only it could bring a mix under the ceiling', async () => {
    const b = makeBench();
    await b.ready();
    await b.run(tx(rgbwafCommands(B, [30, 0, 0, 0, 0, 0])));
    await b.run(tx([c('DAPC', B, 200)]));
    await b.clock.advance(3000);
    const full = rgbwafCommands(B, [254, 254, 254, 254, 254, 255]);
    expect(reason(b.governor.judge(tx([...full, c('DAPC', B, 255)]), b.clock.now()))).toBe(
      'This would take the light above the ceiling.',
    );
  });
  it('does not lower a DAPC to off when even level 1 is over the ceiling', () => {
    // No colour read back: every channel counts as full, so level 1 measures 7 times the ceiling.
    const g = bare();
    expect(g.setCeiling(1, 'ui')).toEqual(OK);
    expect(reason(g.judge(tx([c('DAPC', B, 100)]), 5000))).toBe(
      'This would take the light above the ceiling.',
    );
  });
  it('a pending Tc on gear with Tc and RGB is not judged as an RGBWAF mix', async () => {
    const real = Simulator.of([{ id: 'X', profile: da5l('C5', 'tc'), opts: { shortAddress: 0 } }]);
    const b = makeBench({ sim: real });
    await b.ready();
    await b.run(tx(tcCommands(A, 250, false)));
    const v = b.governor.judge(
      tx([c('DTR0', undefined, 220), c('SET_SCENE', A, 3)]),
      b.clock.now(),
    );
    expect(reason(v)).toBe('');
  });
  it('gear with Tc and RGB counts the side that is lit, when its colour is known (ADR 0025)', async () => {
    // The measured bench: driver B lights its whites or its three colours, never both.
    const b = makeBench();
    await b.ready();
    await b.clock.advance(3000);
    // On its whites, the unlit colour channels do not count: the level goes to the ceiling.
    await b.run(tx([...tcCommands(B, 300), c('DAPC', B, 220)]));
    await b.clock.advance(3000);
    expect(b.sim.unit('B')?.gear.levelAt(b.clock.now())).toBe(220);
    expect(b.governor.overCeiling(1, b.clock.now())).toBe(false);
    // All three colours at full, at that level, would be three times the ceiling: refused.
    const full = b.governor.judge(tx(rgbwafCommands(B, [254, 254, 254, 0, 0, 0])), b.clock.now());
    expect(reason(full)).toBe('This would take the light above the ceiling.');
    // One colour at full is one channel, as the whites are.
    const red = b.governor.judge(tx(rgbwafCommands(B, [254, 0, 0, 0, 0, 0])), b.clock.now());
    expect(red.kind).not.toBe('refuse');
    // Once the level is low enough for three channels, all three at full are allowed.
    await b.run(tx([c('DAPC', B, maxArcForMix(220, 3))]));
    await b.clock.advance(3000);
    const low = b.governor.judge(tx(rgbwafCommands(B, [254, 254, 254, 0, 0, 0])), b.clock.now());
    expect(low.kind).not.toBe('refuse');
  });
  it('gear that reported no device types is measured as every channel, gear without DT8 as one', () => {
    const g = bare();
    present(g, B);
    tell(g, c('QUERY_DEVICE_TYPE', B), reply(254));
    expect(g.judge(tx([c('DAPC', B, 220)]), 0).kind).toBe('clamp');
    tell(g, c('QUERY_DEVICE_TYPE', B), reply(6));
    expect(g.judge(tx([c('DAPC', B, 220)]), 0).kind).toBe('allow');
  });
  it('is over the ceiling only above it, not at it', () => {
    const sim = Simulator.benchWithChannels();
    const g = bare('simulator', sim);
    present(g, A);
    tell(g, c('QUERY_DEVICE_TYPE', A), reply(6));
    const r = new Rig(sim, 0);
    r.to('DAPC', 0, 220);
    expect(g.overCeiling(0, r.t + 1000)).toBe(false);
    r.to('DAPC', 0, 221);
    expect(g.overCeiling(0, r.t + 1000)).toBe(true);
    expect(g.overCeiling(9, r.t + 1000)).toBe(false);
  });
  it('a DAPC of 255 is not changed when the gear is over, and a fitted DAPC carries its note', async () => {
    const b = makeBench({ sim: Simulator.benchWithChannels() });
    await b.ready();
    await b.run(tx(rgbwafCommands(B, [254, 254, 254, 254, 254, 255])));
    await b.clock.advance(3000);
    await b.run(tx([c('DAPC', B, 150)]));
    await b.clock.advance(3000);
    b.governor.setCeiling(200, 'script');
    expect(b.governor.overCeiling(1, b.clock.now())).toBe(true);
    expect(b.governor.judge(tx([c('DAPC', B, 255)]), b.clock.now()).kind).toBe('allow');
    const v = b.governor.judge(tx([c('DAPC', B, 160)]), b.clock.now());
    // The note carries the level that goes out, which is the one the frame carries.
    const sent = v.kind === 'clamp' ? v.tx.frames.at(-1)?.frame.b : undefined;
    expect(sent).toBeLessThan(160);
    expect(v.kind === 'clamp' ? v.note : v.kind).toBe(
      `Level lowered to ${String(sent)} so the colour mix stays under the ceiling.`,
    );
  });
  it('unknown-colour gear that reports Tc and three channels is held to a third, not a quarter', () => {
    // The DA5-L in C5 on hardware: its whites or its three channels light, never both (ADR 0025).
    const g = bare();
    present(g, B);
    tell(g, c('QUERY_DEVICE_TYPE', B), reply(8));
    tell(g, c('DT8_QUERY_COLOUR_TYPE_FEATURES', B), reply(0x62));
    const lowered = (level: number): number | undefined => {
      const v = g.judge(tx([c('DAPC', B, level)]), 200);
      return v.kind === 'clamp' ? v.tx.frames.at(-1)?.frame.b : v.kind === 'allow' ? level : -1;
    };
    const third = maxArcForMix(g.ceilingArc, 3);
    expect(third).toBeGreaterThan(maxArcForMix(g.ceilingArc, 4));
    expect(lowered(third)).toBe(third);
    expect(lowered(third + 1)).toBe(third);
    expect(lowered(254)).toBe(third);
  });
});

describe('what the governor reports', () => {
  it('colour facts as read back', () => {
    const g = bare();
    tell(g, c('DT8_QUERY_COLOUR_TYPE_FEATURES', A), reply(0x62));
    expect(g.colourFacts(0)).toEqual({ tc: true, channels: 3 });
    expect(g.colourFacts(9)).toBeUndefined();
  });
  it('panic frames are recorded like any other', () => {
    const g = bare('hardware');
    present(g, A);
    expect(g.addressInfo(0)?.levelKnown).toBe(false);
    g.observe({ frame: one(c('OFF', broadcast)), at: 100, source: 'panic' }, { kind: 'sent' });
    expect(g.addressInfo(0)?.levelKnown).toBe(true);
  });
  it('the fingerprint covers unlocks in any order, the facts and the shadow', () => {
    const sim = Simulator.benchWithChannels();
    const g = bare('simulator', sim);
    const h = bare('simulator', Simulator.benchWithChannels());
    g.unlock('reset', 'ui', true);
    g.unlock('expert', 'ui', true);
    h.unlock('expert', 'ui', true);
    h.unlock('reset', 'ui', true);
    expect(g.fingerprint()).toBe(h.fingerprint());
    tell(g, c('QUERY_MAX_LEVEL', A), reply(200));
    tell(g, c('QUERY_MIN_LEVEL', A), reply(90));
    const f1 = g.fingerprint();
    g.markVerified(0, { max: 200, min: 90, powerOn: 0, systemFailure: 255, linear: false });
    const f2 = g.fingerprint();
    expect(f2).not.toBe(f1);
    new Rig(sim, 200).to('DAPC', 1, 100);
    expect(g.fingerprint()).not.toBe(f2);
  });
});
