import type { FileState, FoundEntry } from '#notes/applying/notes-library';
import { mergeWrittenRanges } from '#notes/applying/written-ranges';
import type { ByteSlice, OperationChange, OperationTarget } from '@prism/sync';

// What a note changed in the library's files, as the operation log takes it.

/** A file written where it is, or nothing if the write left it as it was. */
export function writeOf(options: {
  after: FoundEntry | null;
  before: FileState;
  /** The bytes the write changed, or `null` if the file was written anew. */
  changedRanges: ByteSlice[] | null;
  path: string;
}): OperationChange[] {
  const { after, before, changedRanges, path } = options;
  if (after?.kind !== 'file' || isSameFile(before, after)) {
    return [];
  }
  return [
    {
      after: seenFileOf(after),
      before: seenFileOf(before),
      // A file that changed though the edit wrote nothing was changed by something else.
      changedRanges: changedRanges?.length
        ? mergeWrittenRanges(changedRanges, {
            afterBytes: after.sizeBytes,
            beforeBytes: before.sizeBytes,
          })
        : null,
      kind: 'change-file',
      path,
    },
  ];
}

/** What is at a path, as a move's or a Trash run's target: a file, or a folder of files. */
export function targetOf(found: FoundEntry, countFilesInside: () => number): OperationTarget {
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
