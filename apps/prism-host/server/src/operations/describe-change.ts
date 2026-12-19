import {
  type ContentSources,
  findKeptContentHash,
  findKeptFileContents,
  readContentHash,
  readKeptFileContents,
  readPatchedFileContents,
} from '#operations/content-hashes';
import { normalizePatchSpans } from '#operations/patch-ranges';
import type { PendingChange, PendingTarget, SeenFile } from '#operations/pending-change';
import { fileOfEntry } from '@prism/shared/entry-files';
import {
  type BlockHashTable,
  decodeBlockHashTable,
  type FilePatch,
  type FileState,
  hasBlockHashTable,
  type OperationChange,
  type OperationTarget,
  planBlockPatch,
} from '@prism/sync';
import { lstat } from 'node:fs/promises';

/**
 * Describes a change waiting to be logged as an operation-log change, with the content hashes and
 * optional byte-range patch a mirror checks its copies against. Returns `null` for a file added
 * or written that has changed again since: its hash would not be of the bytes the change left,
 * and the later change covers it.
 *
 * A file is read only when it was added or written. A move or a Trash run reads nothing, as a
 * rename of a folder of videos must stay cheap: a file in it that was never read has no hash in
 * the entry.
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
    case 'folder-added': {
      const stats = await lstat(fileOfEntry(sources.library.root, change.path)).catch(() => null);
      return stats?.isDirectory() ? { kind: 'add-folder', path: change.path } : null;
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
    case 'deleted': {
      return {
        kind: 'delete',
        path: change.path,
        target: describeTarget(sources, { path: change.path, target: change.target }),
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

/**
 * A file written where it is: builds an exact patch when Prism recorded its written ranges, or a
 * 4 MiB block patch when both before and after have block tables (>16 MiB), else `patch: null`.
 */
async function describeWrite(
  sources: ContentSources,
  change: Extract<PendingChange, { kind: 'file-written' }>,
): Promise<OperationChange | null> {
  // Looked up before reading the file, since reading saves the new contents in place of the old.
  const beforeKept = findKeptFileContents(sources, { file: change.before, path: change.path });
  const before = fileStateOf(change.before, beforeKept?.contentHash ?? null);
  const beforeTable = decodeTable(beforeKept?.blockTable ?? null);

  const spans = change.changedRanges
    ? normalizePatchSpans({
        ranges: change.changedRanges,
        sizeAfterBytes: change.after.sizeBytes,
        sizeBeforeBytes: change.before.sizeBytes,
      })
    : null;

  if (spans) {
    // Only use incremental block hashing when both versions keep a 4 MiB block table (>16 MiB).
    const incrementalTable = hasBlockHashTable(change.after.sizeBytes) ? beforeTable : null;
    const patched = await readPatchedFileContents(sources, {
      beforeTable: incrementalTable,
      file: change.after,
      path: change.path,
      sizeBeforeBytes: change.before.sizeBytes,
      spans,
    });
    if (!patched) {
      return null;
    }
    return {
      after: { ...change.after, contentHash: patched.contents.contentHash },
      before,
      kind: 'change-file',
      patch: patched.patch,
      path: change.path,
    };
  }

  const afterKept = await readKeptFileContents(sources, { file: change.after, path: change.path });
  if (!afterKept) {
    return null;
  }
  const patch = blockPatchBetween(beforeTable, decodeTable(afterKept.blockTable));
  return {
    after: { ...change.after, contentHash: afterKept.contentHash },
    before,
    kind: 'change-file',
    patch,
    path: change.path,
  };
}

function decodeTable(bytes: Uint8Array | null): BlockHashTable | null {
  if (!bytes) {
    return null;
  }
  const decoded = decodeBlockHashTable(bytes);
  return decoded.kind === 'valid' ? decoded.table : null;
}

function blockPatchBetween(
  before: BlockHashTable | null,
  after: BlockHashTable | null,
): FilePatch | null {
  if (!before || !after) {
    return null;
  }
  const plan = planBlockPatch({ after, before });
  return plan.kind === 'patch' ? plan.patch : null;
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
