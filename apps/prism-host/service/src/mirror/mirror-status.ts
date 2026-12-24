import type { HostDatabase } from '#database/open';
import { describeMirrorProblem, type MirrorProblem } from '#mirror/mirror-problem';
import { findKeptDays } from '#repositories/kept-files-setting';
import { findMirrorProgress } from '#repositories/mirror-progress';
import { findMirrorSource } from '#repositories/mirror-source';
import { countMissingFiles, listFirstMissingPaths } from '#repositories/missing-files';
import type { MirrorStatus } from '@prism/shared';

/** How many missing files to name, so an owner can tell what kind they are. */
const NAMED_MISSING_FILES = 5;

/**
 * How this mirror's copy is doing, for an owner. Counting the missing files takes about 20 ms for 2
 * million, so this is for when someone looks, not for a status sent many times a second.
 */
export function readMirrorStatus(db: HostDatabase, problem: MirrorProblem | null): MirrorStatus {
  const { caughtUpAtMs, comparedAtMs, lastApplied } = findMirrorProgress(db);
  return {
    caughtUpAtMs,
    firstMissingFiles: listFirstMissingPaths(db, NAMED_MISSING_FILES),
    hasCompared: comparedAtMs !== null,
    keptDays: findKeptDays(db),
    lastApplied: lastApplied && { hash: lastApplied.hash, sequence: lastApplied.sequence },
    missingFiles: countMissingFiles(db),
    primaryKey: findMirrorSource(db)?.hostKey ?? null,
    problem: problem && toProblemOnWire(problem),
  };
}

function toProblemOnWire(problem: MirrorProblem): MirrorStatus['problem'] {
  const isMassChange = problem.kind === 'mass-delete' || problem.kind === 'mass-rewrite';
  return {
    approvableThroughSequence: isMassChange ? problem.throughSequence : null,
    isPrimaryUnreachable: problem.kind === 'unreachable',
    message: describeMirrorProblem(problem),
  };
}
