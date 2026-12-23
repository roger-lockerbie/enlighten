/**
 * P-rate through the console (S6-L3): typed lines and scripts, with repeats, raw frames and the
 * console's wait for the flash limit, run through the engine. The light the simulated drivers put out
 * keeps to three flashes a second (S3).
 */
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { flushMicrotasks, VirtualClock } from '../../src/bus/clock.ts';
import { withFloors } from '../../src/bus/timing.ts';
import { Engine } from '../../src/engine/engine.ts';
import { SimTransport } from '../../src/transport/sim.ts';
import { Simulator } from '../../src/sim/simulator.ts';
import { rateProblems, TraceRecorder } from '../harness/checker.ts';
import { consoleSteps } from '../harness/console-gen.ts';
import { timeout } from '../harness/gen.ts';

const RUNS = Number(process.env['PROP_RUNS'] ?? 25);
/** A case runs whole scripts on the bench: about 1.6 s each at 1,000 runs with the other files. */
const SCRIPT_MS = 4000;

async function check(): Promise<void> {
  const ctx = { aliases: new Map<string, number>() };
  await fc.assert(
    fc.asyncProperty(consoleSteps({ panic: false }), async (stream) => {
      const clock = new VirtualClock(1000);
      const sim = Simulator.bench({ at: 1000 });
      const transport = new SimTransport(sim, clock, withFloors({}), { keepLog: true });
      const engine = new Engine({
        clock,
        sim,
        simTransport: transport,
      });
      // The recorder starts once the room is quiet. Until then the drive loop has none.
      const live: { rec?: TraceRecorder } = {};
      const drive = async (p: Promise<unknown>) => {
        const st = { done: false };
        const done = () => st.done;
        void p.then(() => {
          st.done = true;
        });
        for (let i = 0; i < 100_000 && !done(); i++) {
          await flushMicrotasks();
          if (done()) break;
          const n = clock.next();
          if (n === undefined) break;
          await clock.advanceTo(n);
          live.rec?.record();
        }
      };
      // The start-up scan and safety profile, then a quiet room.
      await drive(
        (async () => {
          while (engine.snapshot().jobs.length > 0) await Promise.resolve();
        })(),
      );
      await clock.advance(3000);
      const rec = new TraceRecorder(sim, transport.log);
      live.rec = rec;
      for (const s of stream) {
        if (s.kind === 'line') await drive(engine.console(s.text, ctx));
        else await drive(engine.runScript('p', s.lines.join('\n'), ctx));
        rec.record();
      }
      const end = Math.min(sim.settlesAt(), clock.now() + 20_000);
      while (clock.now() < end) {
        await clock.advance(Math.min(1000, end - clock.now()));
        rec.record();
      }
      engine.dispose();
      expect(rateProblems(rec)).toEqual([]);
    }),
    {
      numRuns: RUNS,
      examples: [
        // A fade to 0 cut short by a step back on, then a scene, a DAPC, UP and ON: found at 25 runs.
        [
          [
            { kind: 'script', lines: ['level 0 0 fade 300ms', 'level 0 115'] },
            { kind: 'line', text: 'scene 0 recall 0' },
            { kind: 'line', text: 'dapc 0,1 154' },
            { kind: 'line', text: 'up g0' },
            { kind: 'line', text: 'on 0' },
          ],
        ],
      ],
    },
  );
}

describe('P-rate for console lines and script steps', () => {
  it('keeps to three flashes a second', check, timeout(RUNS, SCRIPT_MS));
});
