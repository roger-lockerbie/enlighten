/**
 * P-bus: on a transport that takes its own time, the gate is never told a frame arrived before the
 * transport said it was done, whatever the delay (ADR 0026). What the gate holds after a frame is
 * counted from that time, so a slow transport cannot shorten it.
 */
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { short } from '../dali/address.ts';
import type { Command } from '../dali/codec.ts';
import { framesForAll } from '../dali/sequences.ts';
import { makeBench } from '../../tests/harness/bench.ts';
import { Scheduler } from './scheduler.ts';

const A = short(0);
const COMMANDS: readonly Command[] = [
  { id: 'OFF', address: A },
  { id: 'QUERY_ACTUAL_LEVEL', address: A },
  { id: 'DTR0', value: 0 },
  { id: 'QUERY_STATUS', address: A },
];

describe('a slow transport and the time the gate is told', () => {
  it('is never before the result, and never before one frame time', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(
          fc.record({
            cmd: fc.constantFrom(...COMMANDS),
            delay: fc.integer({ min: 0, max: 400 }),
          }),
          { minLength: 1, maxLength: 6 },
        ),
        fc.boolean(),
        async (steps, late) => {
          const b = makeBench();
          const told: number[] = [];
          const done: number[] = [];
          const starts: number[] = [];
          let k = 0;
          const scheduler = new Scheduler({
            clock: b.clock,
            sink: {
              send: (f, a) => {
                const delay = steps[k++]?.delay ?? 0;
                starts.push(b.clock.now());
                return new Promise((resolve) => {
                  b.clock.at(b.clock.now() + delay, () => {
                    void b.sink.send(f, a).then((r) => {
                      done.push(b.clock.now());
                      resolve(r);
                    });
                  });
                });
              },
              sendPanic: (f) => b.sink.sendPanic(f),
            },
            gate: {
              judge: (t, now) => b.governor.judge(t, now),
              observe: (sent, result) => {
                told.push(sent.at);
                b.governor.observe(sent, result);
              },
              latch: () => {
                b.governor.latch();
              },
            },
            timing: b.timing,
            observeAtResult: late,
          });
          for (const s of steps)
            await b.drive(scheduler.submit({ frames: framesForAll([s.cmd]), source: 'ui' }));
          expect(told).toHaveLength(steps.length);
          for (let i = 0; i < told.length; i++) {
            expect(told[i]).toBeGreaterThanOrEqual((starts[i] ?? 0) + 14.2 - 1e-9);
            if (late) expect(told[i]).toBeGreaterThanOrEqual(done[i] ?? Infinity);
            if (i > 0) expect(told[i]).toBeGreaterThan(told[i - 1] ?? Infinity);
          }
        },
      ),
      { numRuns: 60 },
    );
  });
});
