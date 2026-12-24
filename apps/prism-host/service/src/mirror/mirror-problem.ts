/** A change to so many files that an owner has to confirm it. */
export type MassChangeKind = 'mass-delete' | 'mass-rewrite';

/** Why a mirror isn't following its primary. Each check finds it again until it is settled. */
export type MirrorProblem =
  /** The mirror's folder isn't there, such as when its disk is unplugged. */
  | { kind: 'folder-missing' }
  /** Nothing answers at the primary's address with its key. The next check tries again. */
  | { kind: 'unreachable'; message: string }
  /** Something else failed. The next check tries again. */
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
  /**
   * The primary no longer has the folder at `path`, a library path, and this host can't read it,
   * so nobody knows how many files would go with it.
   */
  | { kind: 'unreadable-folder'; path: string }
  /**
   * So many files were deleted, or rewritten from outside Prism, within a day or since the last
   * comparison, that an owner has to confirm it. They approve the log through `throughSequence`,
   * the newest entry it had, or the last one applied when a comparison found the files.
   */
  | { fileCount: number; kind: MassChangeKind; throughSequence: number };

/** Says what stopped the mirror, and what to do about it, for the host's log and its owners. */
export function describeMirrorProblem(problem: MirrorProblem): string {
  switch (problem.kind) {
    case 'folder-missing': {
      return 'The mirror’s folder isn’t there. Is its disk connected?';
    }
    case 'unreachable': {
      return `Can’t reach the primary: ${problem.message}`;
    }
    case 'failed': {
      return `Couldn’t follow the primary: ${problem.message}`;
    }
    case 'low-on-space': {
      return 'The mirror’s disk is nearly full, so no more files are copied until it has room.';
    }
    case 'not-the-primary': {
      return 'The host this mirror copies is no longer the library’s primary. An owner can have it follow the new one, in Library Hosts in Prism.';
    }
    case 'untrusted-primary': {
      return `The mirror stopped, as it can’t be sure which host is the primary. ${problem.reason}`;
    }
    case 'needs-update': {
      return 'The primary runs a newer version. Update Prism Host on this mirror.';
    }
    case 'broken-log': {
      return 'The mirror stopped, as the primary’s list of changes doesn’t fit the one it followed.';
    }
    case 'unreadable-folder': {
      return `The mirror stopped before deleting the folder “${problem.path}”, which the primary no longer has, as it can’t read what is in it. Let Prism Host read that folder, or delete it yourself. The mirror looks again within 6 hours.`;
    }
    case 'mass-delete': {
      return `The mirror stopped before deleting ${problem.fileCount} files the primary no longer has. An owner has to confirm it.`;
    }
    case 'mass-rewrite': {
      return `The mirror stopped before replacing ${problem.fileCount} files that were changed on the primary. An owner has to confirm it.`;
    }
    // No default
  }
}
