import { describe, expect, it } from 'vitest';
import { colourFeatures, takes } from './inventory.ts';

describe('takes', () => {
  it('gear that reports Tc and RGBWAF channels both takes either (the DA5-L in C5)', () => {
    const f = { drive: 'tc' as const, colour: colourFeatures(98) };
    expect(takes(f, 'tc')).toBe(true);
    expect(takes(f, 'rgbwaf')).toBe(true);
  });
  it('gear that reports one control takes that one only', () => {
    expect(takes({ drive: 'tc', colour: colourFeatures(2) }, 'rgbwaf')).toBe(false);
    expect(takes({ drive: 'rgbwaf', colour: colourFeatures(0xa0) }, 'tc')).toBe(false);
    expect(takes({ drive: 'rgbwaf', colour: colourFeatures(0xa0) }, 'rgbwaf')).toBe(true);
  });
  it('gear with no colour, or not read yet, takes neither', () => {
    expect(takes({ drive: 'level', colour: colourFeatures(98) }, 'rgbwaf')).toBe(false);
    expect(takes({ drive: 'level', colour: undefined }, 'tc')).toBe(false);
    expect(takes(undefined, 'tc')).toBe(false);
  });
});
