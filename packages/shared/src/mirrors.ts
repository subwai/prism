// Making a paired host a mirror, which keeps its own copy of the library the primary holds, and
// how that copy is doing. Library Hosts shows both.

/** What an owner chose for a host's copy of the library. */
export interface MakeMirrorInput {
  /** The host to make a mirror. */
  hostId: string;
  /** The primary whose library it copies, which this computer is paired with as an owner too. */
  primaryHostId: string;
  /** The folder on the mirror's disks to make the copy's folder in. */
  location: string;
}

/** How a mirror's copy is doing. */
export interface MirrorStatus {
  /** When the mirror last had every change the primary had made, or `null` before the first time. */
  caughtUpAtMs: number | null;
  /** The library paths of a few of the missing files. */
  firstMissingFiles: readonly string[];
  /** Whether the mirror knows which files it lacks; until then `missingFiles` isn't all of them. */
  hasCompared: boolean;
  /** How many files are still to be copied from the primary. */
  missingFiles: number;
  /** The public-key fingerprint of the host it copies, which may not be the primary any more. */
  primaryKey: string | null;
  /** What stopped the mirror, or `null` if nothing did. */
  problem: MirrorProblemInfo | null;
}

/** What stopped a mirror. */
export interface MirrorProblemInfo {
  /** Whether nothing answers at the primary's address, so that it may have a new one. */
  isPrimaryUnreachable: boolean;
  /** What is wrong and what to do about it, to show as it is. */
  message: string;
  /**
   * For a change to so many files that the mirror waits for an owner, what to approve it with;
   * `null` for any other problem.
   */
  approvableThroughSequence: number | null;
}

/**
 * How far a mirror's copy is, in a sentence, or `null` when only its problem is worth saying.
 */
export function describeMirrorProgress(mirror: {
  hasCompared: boolean;
  missingFiles: number;
  /** What stopped the mirror, or `null` if nothing did. */
  problem: object | null;
}): string | null {
  const { hasCompared, missingFiles, problem } = mirror;
  if (!hasCompared) {
    return problem ? null : 'Finding out which files to copy from the primary…';
  }
  if (missingFiles === 0) {
    return problem ? null : 'Every file is copied.';
  }
  const noun = missingFiles === 1 ? 'file' : 'files';
  return `${missingFiles.toLocaleString()} ${noun} still to copy.`;
}

/** A mirror and its primary, for what an owner asks of the two together. */
export interface MirrorAndPrimary {
  /** The mirror. */
  hostId: string;
  /** Its primary, as this computer knows it. */
  primaryHostId: string;
}

/** An owner's go-ahead for the mass change a mirror stopped at. */
export interface ApproveMassChangeInput {
  hostId: string;
  /** The problem's `approvableThroughSequence`. */
  throughSequence: number;
}
