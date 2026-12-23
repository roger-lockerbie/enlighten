/**
 * Workspace version 5 to 6 (Stage 12b). Version 6 only adds optional keys, `tapeB` and `tapeBPwm`. A
 * version 5 file does not say which light type it was made in, and needs none: a design plays in
 * either (ADR 0029). The file needs nothing but its new number, and leaves the setting as it is.
 */
import type { Migration } from '../migrate.ts';

export const workspaceTo6: Migration = {
  to: 6,
  run: (data) =>
    typeof data === 'object' && data !== null && !Array.isArray(data)
      ? { ...data, version: 6 }
      : data,
};
