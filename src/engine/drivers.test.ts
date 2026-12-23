import { describe, expect, it } from 'vitest';
import { simEngine } from '../../tests/harness/engine.ts';
import { driversFrom } from './drivers.ts';
import type { DeviceView } from './engine.ts';

describe('what the planner knows about each driver', () => {
  it('comes from the scan and the light, for verified drivers that have been read', async () => {
    const b = simEngine({ extras: [{ address: 9, lightType: 'C2' }] });
    // Before the scan there is nothing to plan for.
    expect(driversFrom(b.engine.snapshot().devices, b.engine.snapshot().light)).toEqual([]);
    await b.settle();
    await b.clock.advance(3000);
    await b.drive(b.engine.request({ kind: 'apply', address: 0, arc: 150, mirek: 200 }, 'ui'));
    await b.clock.advance(3000);
    const s = b.engine.snapshot();
    const drivers = driversFrom(s.devices, s.light);
    // Driver B takes colour temperature and channels both (ADR 0025).
    expect(drivers.map((d) => [d.address, d.drive, d.channels === true])).toEqual([
      [0, 'tc', false],
      [1, 'tc', true],
      [9, 'tc', false],
    ]);
    expect(drivers[0]).toMatchObject({ arc: 150, colour: { kind: 'tc', mirek: 200 }, groups: 0 });
    expect(drivers[0]?.minArc).toBeGreaterThan(0);
    expect(drivers[0]?.auto).toBe(true);
    // Driver B starts on its whites. Once its colours are lit, the planner sees those: it has three
    // channels, and the rest are "no change".
    expect(drivers[1]?.colour.kind).toBe('tc');
    expect(drivers[1]?.arc).toBe(0);
    await b.drive(
      b.engine.request({ kind: 'rgbwaf', address: 1, channels: [9, 8, 7, 0, 0, 255] }, 'ui'),
    );
    await b.clock.advance(3000);
    const after = b.engine.snapshot();
    expect(driversFrom(after.devices, after.light)[1]?.colour).toEqual({
      kind: 'rgbwaf',
      channels: [9, 8, 7, 255, 255, 255],
    });
  });

  it('leaves out a driver with no facts, and gives no colour without a light to read', async () => {
    const b = simEngine();
    await b.settle();
    const s = b.engine.snapshot();
    const [first, second] = s.devices;
    if (first?.facts === undefined || second === undefined) throw new Error('no devices');
    const bare: DeviceView = {
      address: first.address,
      verified: true,
      ceiling: 'verified',
      modelled: first.modelled,
    };
    expect(driversFrom([bare, { ...second, verified: false }], s.light)).toEqual([]);
    const alone = driversFrom([first], []);
    expect(alone[0]).toMatchObject({ arc: 0, colour: { kind: 'none' } });
    // Gear that takes only a level has no colour.
    const plain = driversFrom([{ ...first, facts: { ...first.facts, drive: 'level' } }], s.light);
    expect(plain[0]?.colour).toEqual({ kind: 'none' });
  });
});
