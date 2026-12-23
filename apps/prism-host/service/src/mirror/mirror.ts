import type { HostDatabase } from '#database/open';
import type { MirrorIdentity } from '#mirror/mirror-folder';

/** This host's own copy of the primary's library. */
export interface Mirror {
  db: HostDatabase;
  /** The copy's folder, which `claimMirrorFolder` made this mirror's. */
  folder: string;
  identity: MirrorIdentity;
  /** How many days a file the mirror replaced or deleted is kept; 0 keeps none. */
  keptDays: number;
  /** What copying a file must leave free on the disk. */
  minimumFreeBytes: number;
  nowMs: () => number;
}

/** Why a mirror isn't following its primary. Each check finds it again until it is settled. */
export type MirrorProblem =
  /** The mirror's folder isn't there, such as when its disk is unplugged. */
  | { kind: 'folder-missing' }
  /** Something failed, such as reaching the primary. The next check tries again. */
  | { kind: 'failed'; message: string }
  /** The disk has too little room for the next file. The log is still followed. */
  | { kind: 'low-on-space' }
  /** The host it is connected to is no longer the library's primary. */
  | { kind: 'not-the-primary' }
  /** The primary's signed records can't be trusted; `reason` says why. */
  | { kind: 'untrusted-primary'; reason: string }
  /** The log has an entry this version of Prism Host can't read. */
  | { kind: 'needs-update' }
  /** The log is damaged, or isn't the one this mirror followed. */
  | { kind: 'broken-log' }
  /** A new primary took over without the entries this mirror applied after `afterSequence`. */
  | { afterSequence: number; kind: 'forked' }
  /**
   * The log alone can't bring the mirror up to date: the primary has dropped entries it lacks, or
   * it never had a folder the log moves. It has to be compared with the primary's catalog.
   */
  | { kind: 'out-of-step' }
  /**
   * The primary deleted, or rewrote from outside Prism, so many files in a day that an owner has
   * to confirm it, by approving the log through `throughSequence`, the newest entry it had.
   */
  | { fileCount: number; kind: 'mass-delete' | 'mass-rewrite'; throughSequence: number };
