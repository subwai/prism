// Making a paired host a mirror, which keeps its own copy of the library the primary holds, and
// how that copy is doing. Library Hosts shows both.

/** What an owner chose for a host's copy of the library. */
export interface MakeMirrorInput {
  /** The host to make a mirror. */
  hostId: string;
  /** The primary whose library it copies, which this computer is paired with as an owner too. */
  primaryHostId: string;
  /**
   * Whether `location` is itself a copy of the library, made by hand, and the owner confirmed that
   * the mirror may change it.
   */
  isExistingCopy: boolean;
  /** The folder on the mirror's disks to make the copy's folder in, or the copy itself. */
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
  /** How many days the mirror keeps a file it replaced or deleted. */
  keptDays: number;
  /** The last entry of the primary's log this mirror applied, or `null` before the first. */
  lastApplied: { hash: string; sequence: number } | null;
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

/** How many days an owner can have a mirror keep the files it replaces or deletes. */
export const KEPT_DAYS_CHOICES = [7, 30, 90, 365] as const;
export type KeptDays = (typeof KEPT_DAYS_CHOICES)[number];

/** How long a mirror keeps those files until an owner chooses. */
export const DEFAULT_KEPT_DAYS: KeptDays = 30;

/** `days` in words, as in “for 30 days”. */
export function describeKeptDays(days: number): string {
  return days === 365 ? '1 year' : `${days} days`;
}

/** What an owner chose for how long a mirror keeps the files it replaces or deletes. */
export interface KeptDaysInput {
  /** The mirror. */
  hostId: string;
  keptDays: KeptDays;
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

/** What a mirror does to a folder someone says is a copy of the library, for them to confirm. */
export function describeTakingOverCopy(folderPath: string): string {
  return `The mirror will change “${folderPath}” to match the primary, and copies only the files that differ. Files the primary doesn’t have are taken out of the folder, and after a while they are gone for good. If that is more than 500 files, the mirror stops and asks first.`;
}
