/** U-bus: the scheduler's timing, transactions kept whole, priorities, utilisation, faults and panic. */
import { describe, expect, it } from 'vitest';
import { broadcast, short } from '../dali/address.ts';
import type { Command } from '../dali/codec.ts';
import { framesForAll } from '../dali/sequences.ts';
import { makeBench } from '../../tests/harness/bench.ts';
import type { Source, Transaction, Verdict } from '../safety/types.ts';
import { Scheduler, type BusRecord } from './scheduler.ts';
import { FLOOR_TIMING } from './timing.ts';

const A = short(0);
const tx = (cmds: readonly Command[], source: Source = 'ui', label?: string): Transaction => ({
  frames: framesForAll(cmds),
  source,
  ...(label === undefined ? {} : { label }),
});

function recordingBench(timing?: Parameters<typeof makeBench>[0]) {
  const b = makeBench(timing);
  const log: BusRecord[] = [];
  const scheduler = new Scheduler({
    clock: b.clock,
    sink: b.sink,
    gate: b.governor,
    timing: b.timing,
    onFrame: (r) => log.push(r),
  });
  return { b, log, scheduler, run: (t: Transaction) => b.drive(scheduler.submit(t)) };
}

describe('a transport that takes its own time (ADR 0026)', () => {
  // A sink that answers 150 ms after it is handed a frame, as the hasseb does.
  function slow(observeAtResult: boolean) {
    const b = makeBench();
    const seen: number[] = [];
    const earliest: (number | undefined)[] = [];
    const starts: number[] = [];
    const scheduler = new Scheduler({
      clock: b.clock,
      sink: {
        send: (f, a) => {
          starts.push(b.clock.now());
          return new Promise((resolve) => {
            b.clock.at(b.clock.now() + 150, () => {
              void b.sink.send(f, a).then(resolve);
            });
          });
        },
        sendPanic: (f) => b.sink.sendPanic(f),
      },
      gate: {
        judge: (t, now) => b.governor.judge(t, now),
        observe: (sent, result) => {
          seen.push(sent.at);
          earliest.push(sent.earliest);
          b.governor.observe(sent, result);
        },
        latch: () => {
          b.governor.latch();
        },
      },
      timing: b.timing,
      observeAtResult,
    });
    return { b, seen, earliest, starts, run: (t: Transaction) => b.drive(scheduler.submit(t)) };
  }
  it('tells the gate a frame arrived when its result came back, never before', async () => {
    const { seen, earliest, starts, run } = slow(true);
    await run(tx([{ id: 'OFF', address: A }]));
    expect(seen).toHaveLength(1);
    expect(seen[0]).toBeGreaterThanOrEqual((starts[0] ?? 0) + 150);
    // The earliest it can have gone out rides along, for the checks that need that side.
    expect(earliest[0]).toBeCloseTo((starts[0] ?? 0) + 14.2, 6);
  });
  it('the simulated bus keeps the true time, one frame after the start', async () => {
    const { seen, earliest, starts, run } = slow(false);
    await run(tx([{ id: 'OFF', address: A }]));
    expect(seen[0]).toBeCloseTo((starts[0] ?? 0) + 14.2, 6);
    expect(earliest[0]).toBeUndefined();
  });
});

describe('scheduler timing', () => {
  it('spaces frames with the default settling times', async () => {
    const { log, run } = recordingBench();
    await run(tx([{ id: 'QUERY_ACTUAL_LEVEL', address: A }]));
    await run(tx([{ id: 'OFF', address: A }]));
    const [q, off] = log;
    expect(q?.end).toBeCloseTo((q?.wireStart ?? 0) + 14.2 + 15.5, 6);
    expect((off?.wireStart ?? 0) - (q?.end ?? 0)).toBeCloseTo(17.0, 6);
  });
  it('never goes under the floors, even with timing set to zero', async () => {
    const { log, run } = recordingBench({
      timing: { settleFirstMs: 0, settleLaterMs: 0, replyMs: 0 },
    });
    await run(
      tx([
        { id: 'DTR0', value: 1 },
        { id: 'DTR1', value: 2 },
        { id: 'QUERY_CONTENT_DTR0', address: A },
      ]),
    );
    await run(tx([{ id: 'OFF', address: A }]));
    for (let i = 1; i < log.length; i++) {
      const gap = (log[i]?.wireStart ?? 0) - (log[i - 1]?.end ?? 0);
      expect(gap).toBeGreaterThanOrEqual(FLOOR_TIMING.settleLaterMs - 1e-9);
    }
    const q = log[2];
    expect((q?.end ?? 0) - (q?.wireStart ?? 0)).toBeGreaterThanOrEqual(
      14.2 + FLOOR_TIMING.replyMs - 1e-9,
    );
    const first = log[3];
    expect((first?.wireStart ?? 0) - (log[2]?.end ?? 0)).toBeGreaterThanOrEqual(
      FLOOR_TIMING.settleFirstMs - 1e-9,
    );
  });
  it('sends a send-twice frame as one frame with both copies', async () => {
    const { b, log, run } = recordingBench();
    await b.ready();
    await run(
      tx([
        { id: 'DTR0', value: 200 },
        { id: 'SET_MAX_LEVEL', address: A },
      ]),
    );
    const pair = log.find((r) => r.frame.sendTwice);
    expect((pair?.end ?? 0) - (pair?.wireStart ?? 0)).toBeCloseTo(14.2 + 14.0 + 14.2, 6);
  });
});

describe('scheduler queue', () => {
  it('keeps transactions whole and puts interactive work ahead of background work', async () => {
    const { b, log, scheduler } = recordingBench();
    const order: string[] = [];
    const ps = [
      scheduler
        .submit(tx([{ id: 'QUERY_STATUS', address: A }], 'internal', 'bg1'), 'background')
        .then(() => order.push('bg1')),
      scheduler
        .submit(
          tx(
            [
              { id: 'DTR0', value: 1 },
              { id: 'DTR1', value: 2 },
            ],
            'ui',
            'i1',
          ),
        )
        .then(() => order.push('i1')),
      scheduler
        .submit(
          tx(
            [
              { id: 'DTR2', value: 3 },
              { id: 'DTR0', value: 4 },
            ],
            'ui',
            'i2',
          ),
        )
        .then(() => order.push('i2')),
    ];
    await b.drive(Promise.all(ps));
    // The first submit starts at once; after it the interactive queue goes first.
    expect(order).toEqual(['bg1', 'i1', 'i2']);
    expect(log.map((r) => r.frame.frame.a)).toEqual([0x01, 0xa3, 0xc3, 0xc5, 0xa3]);
    expect(scheduler.queued).toBe(0);
  });
  it('passes over a transaction that is no longer wanted when its turn comes', async () => {
    const { b, log, scheduler } = recordingBench();
    const now: { over?: string } = {};
    const asked: string[] = [];
    const level = (value: number) => tx([{ id: 'DAPC', address: A, value }], 'ui', String(value));
    const unless = (name: string) => () => {
      asked.push(name);
      return now.over;
    };
    const first = scheduler.submit(level(100), 'interactive', unless('first'));
    const second = scheduler.submit(level(120), 'interactive', unless('second'));
    const third = scheduler.submit(level(140));
    // It is asked as each one starts, and not when it is queued.
    expect(asked).toEqual(['first']);
    now.over = 'Not wanted.';
    expect((await b.drive(first)).kind).toBe('done');
    expect(await b.drive(second)).toEqual({ kind: 'dropped', reason: 'Not wanted.', results: [] });
    expect((await b.drive(third)).kind).toBe('done');
    expect(asked).toEqual(['first', 'second']);
    expect(log.map((r) => r.frame.frame.b)).toEqual([100, 140]);
  });

  it('reports a refusal with its reason and sends nothing', async () => {
    const { log, run } = recordingBench();
    const r = await run(tx([{ id: 'IDENTIFY_DEVICE', address: A }]));
    expect(r.kind).toBe('refused');
    expect(log).toHaveLength(0);
  });
  describe('with another order to fall back on', () => {
    /** A gate that answers by the first frame's opcode, and notes what it was asked. */
    const gated = (answers: Record<number, Verdict | undefined>) => {
      const b = makeBench();
      const asked: number[] = [];
      const scheduler = new Scheduler({
        clock: b.clock,
        sink: b.sink,
        gate: {
          judge: (t, now) => {
            const n = t.frames[0]?.frame.b ?? -1;
            asked.push(n);
            expect(t).not.toHaveProperty('orElse');
            return answers[n] ?? b.governor.judge(t, now);
          },
          observe: (sent, result) => void b.governor.observe(sent, result),
          latch: () => {
            b.governor.latch();
          },
        },
        timing: b.timing,
      });
      const level = (value: number) => tx([{ id: 'DAPC', address: A, value }]);
      const either = { ...level(10), orElse: level(20).frames };
      return { b, asked, scheduler, level, either };
    };
    const held = (retryAt?: number): Verdict => ({
      kind: 'refuse',
      reason: 'held',
      ...(retryAt === undefined ? {} : { retryAt }),
    });
    const sent = (b: ReturnType<typeof makeBench>) => b.sink.log.map((l) => l.frame.frame.b);

    it('sends the first order when it passes, and asks about no other', async () => {
      const { b, asked, scheduler, either } = gated({});
      expect((await b.drive(scheduler.submit(either))).kind).toBe('done');
      expect(asked).toEqual([10]);
      expect(sent(b)).toEqual([10]);
    });

    it('sends the other order when the first is held, before anything else that waits', async () => {
      const { b, asked, scheduler, level, either } = gated({ 10: held(9000) });
      const all = [
        scheduler.submit(level(5)),
        scheduler.submit(either),
        scheduler.submit(level(7)),
      ];
      const kinds = (await b.drive(Promise.all(all))).map((r) => r.kind);
      expect(kinds).toEqual(['done', 'done', 'done']);
      expect(asked).toEqual([5, 10, 20, 7]);
      expect(sent(b)).toEqual([5, 20, 7]);
    });

    it('sends the other order when no wait would help the first', async () => {
      const { b, asked, scheduler, either } = gated({ 10: held() });
      expect((await b.drive(scheduler.submit(either))).kind).toBe('done');
      expect(asked).toEqual([10, 20]);
      expect(sent(b)).toEqual([20]);
    });

    it('gives the sooner of two times to try again', async () => {
      const at = async (first: Verdict, other?: Verdict) => {
        const { b, scheduler, either } = gated({ 10: first, 20: other });
        const r = await b.drive(scheduler.submit(either));
        expect(sent(b)).toEqual([]);
        return r;
      };
      expect(await at(held(9), held(7))).toMatchObject({ kind: 'refused', retryAt: 7 });
      expect(await at(held(7), held(9))).toMatchObject({ kind: 'refused', retryAt: 7 });
      expect(await at(held(7), held())).toMatchObject({ kind: 'refused', retryAt: 7 });
      expect(await at(held(), held(9))).toMatchObject({ kind: 'refused', retryAt: 9 });
      expect(await at(held(), held())).not.toHaveProperty('retryAt');
    });
  });

  it('reports a clamp with its note', async () => {
    const { b, run } = recordingBench();
    await b.ready();
    const r = await run(tx([{ id: 'DAPC', address: A, value: 254 }]));
    expect(r.kind === 'done' ? r.note : '').toMatch(/clamped/);
  });
  it('stops a transaction at a fault', async () => {
    const { b, log, run } = recordingBench();
    b.sink.fault = (f) => (f.frame.a === 0xc3 ? { reached: false } : undefined);
    const r = await run(
      tx([
        { id: 'DTR0', value: 1 },
        { id: 'DTR1', value: 2 },
        { id: 'DTR2', value: 3 },
      ]),
    );
    expect(r.kind).toBe('fault');
    expect(log).toHaveLength(2);
  });
  it('reports utilisation over the last second', async () => {
    const { b, scheduler } = recordingBench();
    const ps = Array.from({ length: 10 }, () =>
      scheduler.submit(tx([{ id: 'QUERY_STATUS', address: A }])),
    );
    await b.drive(Promise.all(ps));
    expect(scheduler.utilisation()).toBeCloseTo(0.467, 2);
    await b.clock.advance(2000);
    expect(scheduler.utilisation()).toBe(0);
  });
});

describe('panic', () => {
  it('when idle: TERMINATE then broadcast OFF, the OFF within 100 ms', async () => {
    const { b, log, scheduler } = recordingBench();
    await b.ready();
    await b.clock.advance(1000);
    const t0 = b.clock.now();
    await b.drive(scheduler.panic());
    const ids = log.slice(-2).map((r) => [r.frame.frame.a, r.frame.frame.b]);
    expect(ids).toEqual([
      [0xa1, 0x00],
      [0xff, 0x00],
    ]);
    expect((log[log.length - 1]?.deliverAt ?? Infinity) - t0).toBeLessThan(100);
    expect(log.slice(-2).every((r) => r.source === 'panic')).toBe(true);
  });
  it('drops the queue, lets the frame on the wire finish, and latches until a person resumes', async () => {
    const { b, log, scheduler } = recordingBench();
    await b.ready();
    const before = log.length;
    const running = scheduler.submit(
      tx([
        { id: 'DTR0', value: 1 },
        { id: 'DTR1', value: 2 },
        { id: 'DTR2', value: 3 },
      ]),
    );
    const queued = scheduler.submit(tx([{ id: 'OFF', address: A }]));
    await b.clock.advance(20);
    const p = scheduler.panic();
    const [r1, r2] = await b.drive(Promise.all([running, queued, p]));
    expect(r1.kind).toBe('dropped');
    expect(r2.kind).toBe('dropped');
    const sent = log.slice(before).map((r) => r.frame.frame.a);
    expect(sent).toEqual([0xa3, 0xa1, 0xff]);
    expect(b.governor.isLatched).toBe(true);
    const after = await b.drive(scheduler.submit(tx([{ id: 'QUERY_STATUS', address: A }])));
    expect(after.kind).toBe('refused');
    b.governor.resume('ui');
    const ok = await b.drive(scheduler.submit(tx([{ id: 'QUERY_STATUS', address: A }])));
    expect(ok.kind).toBe('done');
  });
  it('a second panic while one runs returns the same work', async () => {
    const { b, scheduler } = recordingBench();
    const p1 = scheduler.panic();
    const p2 = scheduler.panic();
    expect(p1).toBe(p2);
    await b.drive(p1);
    expect(b.sim.unit('A')?.gear.levelAt(b.clock.now())).toBe(0);
  });
  it('a second panic while one runs latches again, and drops what was queued after a resume', async () => {
    const { b, scheduler } = recordingBench();
    await b.ready();
    const p1 = scheduler.panic();
    b.governor.resume('ui');
    const queued = scheduler.submit(tx([{ id: 'DAPC', address: A, value: 150 }]));
    await b.clock.advance(5);
    const p2 = scheduler.panic();
    expect(p2).toBe(p1);
    await b.drive(p1);
    await b.clock.advance(1000);
    expect((await queued).kind).toBe('dropped');
    expect(b.governor.isLatched).toBe(true);
    expect(b.sim.unit('A')?.gear.levelAt(b.clock.now())).toBe(0);
  });
  it('is not delayed by the flash limit', async () => {
    const { b, scheduler, log } = recordingBench();
    await b.ready();
    await b.drive(scheduler.submit(tx([{ id: 'DAPC', address: broadcast, value: 150 }])));
    const t0 = b.clock.now();
    await b.drive(scheduler.panic());
    expect((log[log.length - 1]?.deliverAt ?? Infinity) - t0).toBeLessThan(100);
  });
});
