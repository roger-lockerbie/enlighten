/**
 * The ceiling's measure of output (SPEC R6.6, ADR 0004): the arc level's share of full output times
 * the sum of channel fractions. Tc counts as one channel at constant total (the profile's mixing law
 * until measured). Gear with no colour counts as one channel.
 */
import { arcToFraction, fractionToArcFloor } from '../dali/curve.ts';

export interface ColourFacts {
  readonly tc: boolean;
  /** RGBWAF channels (0 to 6). */
  readonly channels: number;
  /**
   * Count Tc and the channels as lit together. Only the worst case does. Gear that reports both
   * lights one colour type at a time: its whites under Tc or its channels under RGBWAF, as the DA5-L
   * in C5 showed on hardware day (ADR 0025).
   */
  readonly together?: boolean;
}

/** What the governor assumes when the gear has not said: every channel present, all lit together. */
export const WORST_FACTS: ColourFacts = { tc: true, channels: 6, together: true };

/** Which side gear with Tc and channels both lights by: its whites (Tc) or its channels. */
export type Side = 'tc' | 'rgbwaf';

/**
 * The sum of channel fractions for a colour state. Channels beyond `facts.channels` do not count.
 * Gear that reports Tc and channels both lights one side at a time. When the side in force is known
 * it alone counts: the whites as one channel, or the channels' sum. When it is not known, as on
 * hardware, the gear counts as the brighter of its two sides.
 */
export function mixSum(facts: ColourFacts, ch: readonly number[], side?: Side): number {
  if (!facts.tc && facts.channels <= 0) return 1;
  let channels = 0;
  for (let i = 0; i < facts.channels; i++)
    channels += Math.min(254, Math.max(0, ch[i] ?? 254)) / 254;
  if (!facts.tc) return channels;
  if (facts.channels > 0 && facts.together !== true) {
    if (side === 'tc') return 1;
    if (side === 'rgbwaf') return channels;
    return Math.max(1, channels);
  }
  return 1 + channels;
}

export function measure(
  arcFraction: number,
  facts: ColourFacts,
  ch: readonly number[],
  side?: Side,
): number {
  return arcFraction * mixSum(facts, ch, side);
}

/** The highest arc level whose measure stays at or under the ceiling for a given mix sum. */
export function maxArcForMix(ceilingArc: number, sum: number): number {
  const ceiling = arcToFraction(ceilingArc);
  if (sum <= 1) return ceilingArc;
  return Math.min(ceilingArc, fractionToArcFloor(ceiling / sum));
}
