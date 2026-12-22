import type { FileState, FoundEntry } from '#notes/applying/notes-library';
import type { ChangedByteRange, PendingChange, PendingTarget } from '#operations/pending-change';

// What a note changed in the library's files, as the operation log takes it. Only the paths,
// sizes, modified times, and written byte ranges known while applying: the logger hashes later.

/** A file written where it is, or nothing if the write left it as it was. */
export function writeOf(options: {
  after: FoundEntry | null;
  before: FileState;
  changedRanges?: ChangedByteRange[] | null;
  path: string;
}): PendingChange[] {
  const { after, before, changedRanges, path } = options;
  if (after?.kind !== 'file' || isSameFile(before, after)) {
    return [];
  }
  return [
    {
      after: seenFileOf(after),
      before: seenFileOf(before),
      ...(changedRanges && changedRanges.length > 0 ? { changedRanges } : {}),
      kind: 'file-written',
      path,
    },
  ];
}

/** What is at a path, as a move's or a Trash run's target: a file, or a folder of files. */
export function targetOf(found: FoundEntry, countFilesInside: () => number): PendingTarget {
  switch (found.kind) {
    case 'file': {
      return { file: seenFileOf(found), kind: 'file' };
    }
    case 'folder': {
      return { fileCount: countFilesInside(), kind: 'folder' };
    }
    default: {
      return found satisfies never;
    }
  }
}

/** Only the size and time, whatever else a look found. */
function seenFileOf(file: FileState): FileState {
  return { modifiedTimeMs: file.modifiedTimeMs, sizeBytes: file.sizeBytes };
}

function isSameFile(before: FileState, after: FileState): boolean {
  return before.sizeBytes === after.sizeBytes && before.modifiedTimeMs === after.modifiedTimeMs;
}
