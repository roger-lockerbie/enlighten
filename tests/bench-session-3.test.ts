/**
 * Bench session 3 (docs/BENCH_SESSION_3.md) on the simulated bench: every console line in it is taken,
 * the workspace it imports is a good file, and every sequence and effect in that file plays in both
 * of tape B's light types.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { DEFAULT_OUTPUTS_5C } from '../src/sim/profile.ts';
import { parseLook, parseRunDef } from '../src/design/schema.ts';
import { readWorkspace, type ImportPlan } from '../src/store/store.ts';
import { simEngine } from './harness/engine.ts';

const DOCS = resolve(import.meta.dirname, '../docs');
const session = readFileSync(resolve(DOCS, 'BENCH_SESSION_3.md'), 'utf8');
const file = readFileSync(resolve(DOCS, 'bench/session-3.json'), 'utf8');

/** The lines of every block marked `console`, in order. */
const lines = [...session.matchAll(/^ *```console\n([\s\S]*?)^ *```/gm)].flatMap((m) =>
  (m[1] ?? '')
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l !== ''),
);

function good<T>(r: { ok: true; value: T } | { ok: false; error: string }): T {
  if (!r.ok) throw new Error(r.error);
  return r.value;
}

/** The effects the session gives a colour first. */
const TINTS = new Set(['4 Hue drift', '6 Accent tint']);

const read = (lightType: 'C5' | '5C'): ImportPlan => {
  const tapeB = { lightType, order: DEFAULT_OUTPUTS_5C };
  return good(readWorkspace(file, { ceilingArc: 220, tapeB }));
};

const NEAR = expect.stringContaining('it shows the nearest colour') as string;
/** The pastels are white and colour together, which C5 shows as the nearest colour. */
const near = (look: { name: string }, tapeB: string): boolean =>
  tapeB === 'C5' && look.name.startsWith('Pastel');

describe.each(['C5', '5C'] as const)('bench session 3 with tape B in %s', (tapeB) => {
  const bench = async () => {
    const b = simEngine({ tapeB });
    await b.settle();
    const say = async (line: string) => {
      const from = b.engine.snapshot().console.length;
      await b.drive(b.engine.console(line, { aliases: new Map() }, false));
      await b.clock.advance(1500);
      return b.engine.snapshot().console.slice(from);
    };
    return { ...b, say };
  };

  it('takes every console line', async () => {
    expect(lines.length).toBeGreaterThan(15);
    const b = await bench();
    for (const line of lines)
      expect(
        (await b.say(line)).filter((l) => l.kind === 'error'),
        line,
      ).toEqual([]);
    b.engine.dispose();
  });

  it('plays every sequence and effect in the file', async () => {
    const { workspace } = read(tapeB);
    const defs = [
      ...(workspace.sequences ?? []).map((sequence) => ({ kind: 'sequence', sequence })),
      ...(workspace.effects ?? []).map((effect) => ({ kind: 'effect', effect })),
    ].map((d) => good(parseRunDef(d)));
    expect(defs).toHaveLength(16);
    const b = await bench();
    for (const def of defs) {
      const name = def.kind === 'sequence' ? def.sequence.name : def.effect.name;
      await b.say('tc 0 3000K 20%');
      await b.say(TINTS.has(name) ? 'rgb 1 254 90 0' : 'tc 1 3000K 20%');
      if (name === '10 Sunrise') await b.say('off all');
      expect(await b.drive(b.engine.planCheck(def, 'ui')), name).toMatchObject({ ok: true });
      expect(await b.drive(b.engine.runDesign(def, 'ui')), name).toEqual({ ok: true });
      await b.clock.advance(30_000);
      if (b.engine.snapshot().run !== undefined) b.engine.stopRun();
      await b.settle();
      expect(b.engine.snapshot().lastRun?.outcome, name).not.toBe('refused');
    }
    b.engine.dispose();
  });

  it('previews every look in the file', async () => {
    const b = await bench();
    for (const look of (read(tapeB).workspace.looks ?? []).map((l) => good(parseLook(l)))) {
      expect(
        await b.drive(
          b.engine.request(
            {
              kind: 'apply',
              address: 1,
              arc: look.arc,
              ...(look.colour.kind === 'tc' ? { mirek: look.colour.mirek } : {}),
              ...(look.colour.kind === 'rgbwaf' ? { channels: look.colour.channels } : {}),
            },
            'ui',
          ),
        ),
        look.name,
      ).toEqual({ ok: true, answers: [], ...(near(look, tapeB) ? { shown: NEAR } : {}) });
      // As fast as a person can go from one to the next. In 5C, three colours a second is the limit.
      if (tapeB === '5C') await b.clock.advance(400);
    }
    b.engine.dispose();
  });
});
