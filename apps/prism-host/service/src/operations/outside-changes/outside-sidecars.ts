import type { OutsideChange } from '#operations/outside-changes/coalesce-outside-change';
import { type CatalogLookup, findCatalogSidecarInFolder } from '@prism/catalog';
import { isSidecarName, type PhotoLibrary } from '@prism/library';
import { isIgnored } from '@prism/media';
import { nameOf } from '@prism/shared';
import { fileOfEntry } from '@prism/shared/entry-files';
import { isNotFoundOrNotAFolder } from '@prism/shared/fs-errors';
import { type FileState, isSameFileVersion } from '@prism/sync';
import { lstat } from 'node:fs/promises';

// The catalog keeps a photo's `.xmp` sidecar with the photo, never as an entry, so
// `describeChanges` says that the photo changed, not which file did. Mirrors need the file, so
// sidecars are compared here: what the catalog had before with what is on the disk after.

/** The changed `.xmp` files, by library path, as the catalog has them; `null` if it doesn't. */
export function findRecordedSidecars(
  changes: readonly { id: string; parentId: string }[],
  lookupDb: CatalogLookup,
): Map<string, FileState | null> {
  const recorded = new Map<string, FileState | null>();
  for (const { id, parentId: folderId } of changes) {
    const sidecarName = nameOf(id);
    if (!isSidecarName(sidecarName) || id.split('/').some((part) => isIgnored(part))) {
      continue;
    }
    const sidecar = findCatalogSidecarInFolder(lookupDb, { folderId, sidecarName });
    recorded.set(id, sidecar && { modifiedTimeMs: sidecar.modifiedMs, sizeBytes: sidecar.size });
  }
  return recorded;
}

/**
 * What changed about the sidecars in `before`, as `findRecordedSidecars` found them. One that Prism
 * itself moved is in the catalog as it is on the disk, so it isn't a change. An `.xmp` file with no
 * photo isn't in the catalog, so it counts as added each time it changes, and its deletion goes
 * unnoticed until a mirror compares itself with this host.
 */
export async function findSidecarChanges(
  library: PhotoLibrary,
  before: ReadonlyMap<string, FileState | null>,
): Promise<OutsideChange[]> {
  const changes: OutsideChange[] = [];
  for (const [path, recorded] of before) {
    // oxlint-disable-next-line no-await-in-loop -- small watcher batch, one look a sidecar
    const change = changeOf(path, recorded, await fileStateAt(fileOfEntry(library.root, path)));
    if (change) {
      changes.push(change);
    }
  }
  // With the library's disk gone every sidecar looks deleted, which mirrors must never hear.
  const hasDelete = changes.some(({ kind }) => kind === 'delete');
  return hasDelete && !(await library.share.isVolumeThere()) ? [] : changes;
}

function changeOf(
  path: string,
  before: FileState | null,
  after: FileState | null,
): OutsideChange | null {
  if (!after) {
    return before && { kind: 'delete', path, target: { file: before, kind: 'file' } };
  }
  if (!before) {
    return { file: after, kind: 'add-file', path };
  }
  return isSameFileVersion(before, after)
    ? null
    : { after, before, changedRanges: null, kind: 'change-file', path };
}

/** The size and time of the file at `file`, or `null` if no file is there. */
async function fileStateAt(file: string): Promise<FileState | null> {
  try {
    const stats = await lstat(file);
    return stats.isFile() ? { modifiedTimeMs: stats.mtimeMs, sizeBytes: stats.size } : null;
  } catch (error) {
    if (isNotFoundOrNotAFolder(error)) {
      return null;
    }
    throw error;
  }
}
