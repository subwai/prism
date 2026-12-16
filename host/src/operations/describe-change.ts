import {
  type ContentSources,
  findKeptContentHash,
  readContentHash,
} from '#operations/content-hashes';
import type { PendingChange, PendingTarget, SeenFile } from '#operations/pending-change';
import type { FileState, OperationChange, OperationTarget } from '@prism/sync';

/**
 * Describes a change waiting to be logged as an operation-log change, with the content hashes a
 * mirror checks its copies against. Returns `null` for a file added or written that has changed
 * again since: its hash would not be of the bytes the change left, and the later change covers
 * it, as a mirror whose copy doesn't match an entry pulls the file whole.
 *
 * A file is read whole only when it was added or written and isn't read already. A move or a
 * Trash run reads nothing, as a rename of a folder of videos must stay cheap: a file in it that
 * was never read has no hash in the entry.
 */
export async function describeChange(
  sources: ContentSources,
  change: PendingChange,
): Promise<OperationChange | null> {
  switch (change.kind) {
    case 'file-added': {
      const contentHash = await readContentHash(sources, change);
      return contentHash
        ? { file: { ...change.file, contentHash }, kind: 'add-file', path: change.path }
        : null;
    }
    case 'file-written': {
      return describeWrite(sources, change);
    }
    case 'moved': {
      return {
        fromPath: change.fromPath,
        kind: 'move',
        target: describeTarget(sources, { path: change.fromPath, target: change.target }),
        toPath: change.toPath,
      };
    }
    case 'trashed': {
      return {
        fromPath: change.fromPath,
        kind: 'trash',
        target: describeTarget(sources, { path: change.fromPath, target: change.target }),
        trashPath: change.trashPath,
      };
    }
    default: {
      return change satisfies never;
    }
  }
}

/** A file written where it is: its hash before, as kept, and after, read now. */
async function describeWrite(
  sources: ContentSources,
  change: Extract<PendingChange, { kind: 'file-written' }>,
): Promise<OperationChange | null> {
  // Found before the file is read, since the read keeps the new hash in place of the old.
  const before = fileStateOf(
    change.before,
    findKeptContentHash(sources, { file: change.before, path: change.path }),
  );
  const contentHash = await readContentHash(sources, { file: change.after, path: change.path });
  if (!contentHash) {
    return null;
  }
  return {
    after: { ...change.after, contentHash },
    before,
    kind: 'change-file',
    patch: null,
    path: change.path,
  };
}

/** What a move or a Trash run acted on, a file with the hash kept of it, if any. */
function describeTarget(
  sources: ContentSources,
  options: { path: string; target: PendingTarget },
): OperationTarget {
  const { path, target } = options;
  switch (target.kind) {
    case 'file': {
      const contentHash = findKeptContentHash(sources, { file: target.file, path });
      return { file: fileStateOf(target.file, contentHash), kind: 'file' };
    }
    case 'folder': {
      return target;
    }
    default: {
      return target satisfies never;
    }
  }
}

function fileStateOf(file: SeenFile, contentHash: string | null): FileState {
  return { contentHash, modifiedTimeMs: file.modifiedTimeMs, sizeBytes: file.sizeBytes };
}
