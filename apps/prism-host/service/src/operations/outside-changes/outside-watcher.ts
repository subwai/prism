import type { OutsideChange } from '#operations/outside-changes/coalesce-outside-change';
import type { OutsideChangeQueue } from '#operations/outside-changes/outside-change-queue';
import {
  findRecordedSidecars,
  findSidecarChanges,
} from '#operations/outside-changes/outside-sidecars';
import {
  type CatalogLookup,
  countCatalogFilesInside,
  findCatalogEntryInFolder,
} from '@prism/catalog';
import type { PhotoLibrary } from '@prism/library';
import { isIgnored } from '@prism/media';
import { type FolderChange, joinEntryId, nameOf } from '@prism/shared';
import { fileOfEntry } from '@prism/shared/entry-files';
import type { FileState } from '@prism/sync';
import { lstat, readdir } from 'node:fs/promises';

/** What the catalog held at a watched path right before `describeChanges` ran. */
type WatchedEntryBefore = { fileCount: number; kind: 'folder' } | { file: FileState; kind: 'file' };

/** Whether a library path should never be logged as an outside change (root or ignored segment). */
function isSkippedLibraryPath(id: string): boolean {
  return id === '.' || id === '' || id.split('/').some((part) => isIgnored(part));
}

/**
 * Updates the catalog for a watcher batch and, on a primary host (`outsideChanges` present),
 * records any real outside file/folder changes into the quiet-time queue for the operation log.
 */
export async function describeAndRecordWatcherChanges(options: {
  changed: readonly { id: string; parentId: string }[];
  library: PhotoLibrary;
  lookupDb: CatalogLookup;
  outsideChanges: OutsideChangeQueue | null;
}): Promise<void> {
  const { changed, library, lookupDb, outsideChanges } = options;
  if (!outsideChanges) {
    await library.describeChanges([...changed]);
    return;
  }
  // Once a change Prism is making is done, the catalog has a moved sidecar's new name, and one it
  // rated as it is now, so neither is taken for a change made outside.
  await library.ownChangesDone(changed.map(({ id }) => id));
  const before = await snapshotWatchedEntries({ changes: changed, lookupDb, root: library.root });
  const sidecarsBefore = findRecordedSidecars(changed, lookupDb);
  const changedIds = new Set(changed.map(({ id }) => id));
  // A changed sidecar is described as a change of its photo, whose own file didn't change.
  const described = (await library.describeChanges([...changed])).filter(({ id }) =>
    changedIds.has(id),
  );
  outsideChanges.record([
    ...(await outsideChangesFromDescribed({ before, described, root: library.root })),
    ...(await findSidecarChanges(library, sidecarsBefore)),
  ]);
}

/**
 * Snapshots what the catalog knows at each watched path right before `describeChanges` updates
 * the catalog. For a folder that is no longer a folder on disk, also counts its catalog files
 * while those rows still exist, so a `delete` entry carries the folder's file count.
 */
async function snapshotWatchedEntries(options: {
  changes: readonly { id: string; parentId: string }[];
  lookupDb: CatalogLookup;
  root: string;
}): Promise<Map<string, WatchedEntryBefore>> {
  const { changes, lookupDb, root } = options;
  const before = new Map<string, WatchedEntryBefore>();
  for (const { id, parentId } of changes) {
    if (isSkippedLibraryPath(id) || before.has(id)) {
      continue;
    }
    const entry = findCatalogEntryInFolder(lookupDb, { folderId: parentId, name: nameOf(id) });
    if (!entry) {
      continue;
    }
    if (entry.kind === 'directory') {
      // Only pay for counting files inside a folder when it actually disappeared or changed kind.
      // oxlint-disable-next-line no-await-in-loop -- small watcher batch, only runs for folders
      const stats = await lstat(fileOfEntry(root, id)).catch(() => null);
      const fileCount = stats?.isDirectory() ? 0 : countCatalogFilesInside(lookupDb, id);
      before.set(id, { fileCount, kind: 'folder' });
    } else if (entry.size !== null && entry.modifiedMs !== null) {
      before.set(id, {
        file: { modifiedTimeMs: entry.modifiedMs, sizeBytes: entry.size },
        kind: 'file',
      });
    }
  }
  return before;
}

/**
 * Turns the `FolderChange[]` returned by `library.describeChanges` (compared against the
 * pre-update `before` snapshot) into changes for the operation log. Prism's own
 * edits already updated the catalog before the watcher ran, so `describeChanges` omits them.
 */
async function outsideChangesFromDescribed(options: {
  before: ReadonlyMap<string, WatchedEntryBefore>;
  described: readonly FolderChange[];
  root: string;
}): Promise<OutsideChange[]> {
  const { before, described, root } = options;
  const result: OutsideChange[] = [];

  for (const change of described) {
    if (isSkippedLibraryPath(change.id)) {
      continue;
    }
    const previous = before.get(change.id);

    if (change.entry === null) {
      const deleted = deletedOf(change.id, previous);
      if (deleted) {
        result.push(deleted);
      }
      continue;
    }

    if (change.entry.kind === 'directory') {
      if (previous?.kind === 'file') {
        result.push({
          kind: 'delete',
          path: change.id,
          target: { file: previous.file, kind: 'file' },
        });
      }
      if (previous?.kind !== 'folder') {
        // A newly moved-in folder may already contain files the watcher didn't report individually.
        // oxlint-disable-next-line no-await-in-loop -- walks only brand-new folders
        const added = await collectNewFolderChanges(root, change.id);
        result.push(...added);
      }
      continue;
    }

    if (!change.entry.metadata) {
      continue;
    }
    const after: FileState = {
      modifiedTimeMs: change.entry.metadata.modifiedMs,
      sizeBytes: change.entry.metadata.size,
    };
    if (!previous) {
      result.push({ file: after, kind: 'add-file', path: change.id });
    } else if (previous.kind === 'folder') {
      result.push(
        {
          kind: 'delete',
          path: change.id,
          target: { fileCount: previous.fileCount, kind: 'folder' },
        },
        { file: after, kind: 'add-file', path: change.id },
      );
    } else if (
      previous.file.sizeBytes !== after.sizeBytes ||
      previous.file.modifiedTimeMs !== after.modifiedTimeMs
    ) {
      result.push({
        after,
        before: previous.file,
        changedRanges: null,
        kind: 'change-file',
        path: change.id,
      });
    }
  }

  return result;
}

function deletedOf(path: string, previous: WatchedEntryBefore | undefined): OutsideChange | null {
  if (!previous) {
    return null;
  }
  return previous.kind === 'folder'
    ? { kind: 'delete', path, target: { fileCount: previous.fileCount, kind: 'folder' } }
    : { kind: 'delete', path, target: { file: previous.file, kind: 'file' } };
}

/**
 * Walks a newly appeared folder on disk, emitting `add-file` for every file inside it and
 * `add-folder` for any empty folder (matching the operation log schema: non-empty folders arrive
 * with their first file's add). Ignores symlinks and hidden/ignored names.
 */
async function collectNewFolderChanges(root: string, folderPath: string): Promise<OutsideChange[]> {
  const entries = await readdir(fileOfEntry(root, folderPath), { withFileTypes: true }).catch(
    () => null,
  );
  if (!entries) {
    return [];
  }
  const results: OutsideChange[] = [];
  for (const dirent of entries) {
    if (dirent.isSymbolicLink() || isIgnored(dirent.name)) {
      continue;
    }
    const childPath = joinEntryId(folderPath, dirent.name);
    if (dirent.isDirectory()) {
      // oxlint-disable-next-line no-await-in-loop -- bounded walk of a newly appeared folder
      results.push(...(await collectNewFolderChanges(root, childPath)));
    } else if (dirent.isFile()) {
      // oxlint-disable-next-line no-await-in-loop -- stat one new file
      const stats = await lstat(fileOfEntry(root, childPath)).catch(() => null);
      if (stats?.isFile()) {
        results.push({
          file: { modifiedTimeMs: stats.mtimeMs, sizeBytes: stats.size },
          kind: 'add-file',
          path: childPath,
        });
      }
    }
  }
  if (results.length === 0) {
    return [{ kind: 'add-folder', path: folderPath }];
  }
  return results;
}
