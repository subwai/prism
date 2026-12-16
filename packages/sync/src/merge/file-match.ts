import type { FileIdentity } from '#notes/note-schema';

/**
 * How far two modified times may differ and still count as the same. Systems keep times at
 * different precisions: NTFS to 100 ns, HFS+ to 1 s and FAT to 2 s, so the same unchanged file
 * can report times up to 2 s apart.
 */
export const MODIFIED_TIME_TOLERANCE_MS = 2000;

/** A file as the primary finds it now, at the note's exact path. */
export interface CurrentFile {
  /** A fingerprint of its content, or `null` if the primary has none for it. */
  contentFingerprint: string | null;
  modifiedTimeMs: number;
  sizeBytes: number;
}

/** How the primary's last applied note left a file, which the primary keeps for each entry. */
export interface LastPrismWrite {
  modifiedTimeMs: number;
  /** The op ID of the note that wrote it. */
  opId: string;
  sizeBytes: number;
}

export type FileMatch =
  /** The file is as the note expects: apply the note. */
  | { kind: 'matches' }
  /**
   * Another Prism note changed the file since this note was made. The notes merge by clock, as
   * the merge rules say.
   */
  | { kind: 'changed-by-prism' }
  /** Something outside Prism changed the file. Set the note aside and show it; never apply it. */
  | { kind: 'changed-outside' }
  /** No file is at the note's path. Set the note aside; never apply it to a different file. */
  | { kind: 'missing' };

/**
 * Checks that a note is about the file now at its path: by size, modified time and, when both
 * sides have one, content fingerprint. A file ID is only a hint and is not compared here.
 */
export function matchNoteToFile(options: {
  /** The file now at the note's exact path, or `null` if there is none. */
  current: CurrentFile | null;
  /** How Prism's last applied note left this file, or `null` if no note has changed it. */
  lastPrismWrite: LastPrismWrite | null;
  /** The file as the note saw it. */
  saw: FileIdentity;
}): FileMatch {
  const { current, lastPrismWrite, saw } = options;
  if (current === null) {
    return { kind: 'missing' };
  }
  if (isSameFileState(current, saw) && haveSameContent(current, saw)) {
    return { kind: 'matches' };
  }
  if (lastPrismWrite !== null && isSameFileState(current, lastPrismWrite)) {
    // The device made this note right after one of its own that changed the file, so it expects
    // the file as that note left it.
    if (saw.afterOwnNote === lastPrismWrite.opId) {
      return { kind: 'matches' };
    }
    return { kind: 'changed-by-prism' };
  }
  return { kind: 'changed-outside' };
}

/**
 * Whether two looks at a file found it in the same state: the same size, and modified times no
 * further apart than systems' different precisions explain. Never by file ID, which differs
 * between a share and the host's own disk.
 */
export function isSameFileState(
  first: { modifiedTimeMs: number; sizeBytes: number },
  second: { modifiedTimeMs: number; sizeBytes: number },
): boolean {
  return (
    first.sizeBytes === second.sizeBytes &&
    Math.abs(first.modifiedTimeMs - second.modifiedTimeMs) <= MODIFIED_TIME_TOLERANCE_MS
  );
}

function haveSameContent(current: CurrentFile, saw: FileIdentity): boolean {
  if (current.contentFingerprint === null || saw.contentFingerprint === null) {
    return true;
  }
  return current.contentFingerprint === saw.contentFingerprint;
}
