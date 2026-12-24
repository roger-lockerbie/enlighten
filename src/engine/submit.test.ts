import { describe, expect, it } from 'vitest';
import { short } from '../dali/address.ts';
import type { Command } from '../dali/codec.ts';
import { framesForAll } from '../dali/sequences.ts';
import { eitherWay } from './submit.ts';

const to = (n: number, value: number): Command => ({ id: 'DAPC', address: short(n), value });

describe('a change sent in either order', () => {
  const set: Command = { id: 'DTR0', value: 4 };

  it('has the outputs that fall first as its other order, and what comes before stays first', () => {
    expect(eitherWay([set, to(4, 200), to(5, 0)], 'ui', 'swap')).toEqual({
      frames: framesForAll([set, to(4, 200), to(5, 0)]),
      orElse: framesForAll([set, to(5, 0), to(4, 200)]),
      source: 'ui',
      label: 'swap',
    });
  });

  it('has no other order for one level', () => {
    expect(eitherWay([set, to(4, 200)], 'ui', 'one')).not.toHaveProperty('orElse');
  });
});
