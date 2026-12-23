/**
 * Preferences version 4 to 5 (Stage 12b): tape B's light type, C5 as it always was, and what each of
 * its outputs lights in 5C, with no PWM frequency noted (ADR 0029).
 */
import { DEFAULT_TAPE_B } from '../../sim/settings.ts';
import type { Migration } from '../migrate.ts';

export const preferencesTo5: Migration = {
  to: 5,
  run: (data) =>
    typeof data === 'object' && data !== null && !Array.isArray(data)
      ? { ...data, tapeB: DEFAULT_TAPE_B, tapeBPwm: 'unknown' }
      : data,
};
