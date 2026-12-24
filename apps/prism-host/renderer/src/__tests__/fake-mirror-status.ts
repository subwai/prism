/** A mirror that has every file, and that nothing stopped. */
export const FINISHED_MIRROR: MirrorStatus = {
  caughtUpAtMs: null,
  firstMissingFiles: [],
  hasCompared: true,
  keptDays: 30,
  lastApplied: null,
  missingFiles: 0,
  primaryKey: null,
  problem: null,
};
import type { MirrorStatus } from '@prism/shared';
