import {
  itemsOf,
  libraryPathOf,
  MANIFEST,
  type PrismTrashManifest,
  readManifestIfAny,
  saveManifestToDisk,
} from '#disk/trash/batch-manifest';
import { claimFreeBatchFolder, dropEmptyBatch, libraryTrashOf } from '#disk/trash/prism-trash';
import { moveWithoutReplacing } from '@prism/fs-native';
import { isNotFoundOrNotAFolder } from '@prism/shared/fs-errors';
import { lstat } from 'node:fs/promises';
import path from 'node:path';

// Before a library had an ID file, the share connection kept Prism's Trash at the top of the
// share. A batch there holds its items by their paths from the share's top, so a library in the
// share's `Photos` folder has its items in the batch's own `Photos` folder. Once the library has
// an ID file, its Trash is inside the library, where a host keeps it too, and holds items by their
// entry IDs. Moving a batch across is then one rename of that `Photos` folder into the library's
// Trash, with a new manifest inside it.
//
// The move must survive a crash, a quit or the share going offline at any step, so each step
// leaves a state the next try can finish from:
// 1. The batch's manifest at the share's top is saved listing every item, and marked as moving.
//    From then on, a manifest inside its `Photos` folder can only be the move's own.
// 2. The new manifest, version 2 by library paths, is saved inside the `Photos` folder, so the
//    batch is whole the moment it appears in the library's Trash.
// 3. The `Photos` folder is renamed into the library's Trash, never over another batch.
// 4. What is left of the batch at the share's top, its manifest and empty folders, is removed.
// A marked batch whose `Photos` folder is gone has done step 3, and only needs step 4.

/** What moving one batch of the share's Trash into the library's Trash did. */
export type ShareBatchMove =
  /** It moved, to the batch folder `to` in the library's Trash. */
  | { kind: 'moved'; to: string }
  /** An earlier move had already brought its items over; only its leftovers were cleared. */
  | { kind: 'finished' }
  /** It stayed at the share's top, unchanged, for `reason`. */
  | { kind: 'left'; reason: string };

/** The batch being moved, and the library it moves into. */
interface BatchToMove {
  /** The batch's folder in the Trash at the top of the share. */
  batch: string;
  /** The library's root, a real path inside the share. */
  libraryRoot: string;
  /** The library's root as a path from the top of the share, such as `Photos`. */
  libraryFolder: string;
  /** The batch's own folder for the library's root, which holds all its items. */
  itemsFolder: string;
}

/** What marking a batch for its move found: that it may move, with its full manifest, or not. */
type Marking = { kind: 'marked'; manifest: PrismTrashManifest } | { kind: 'left'; reason: string };

/** Whether `at`, a path from the top of the share, is inside the library's folder there. */
function isInsideLibrary(libraryFolder: string, at: string) {
  return at.startsWith(`${libraryFolder}${path.sep}`);
}

/** Whether the library's Trash can record `entryId` by its library path; see `libraryPathOf`. */
function hasLibraryPath(entryId: string) {
  try {
    libraryPathOf(entryId);
    return true;
  } catch {
    return false;
  }
}

/** Whether a folder is at `dir`, as a batch's items folder is until it moves. */
async function isFolderThere(dir: string) {
  try {
    return (await lstat(dir)).isDirectory();
  } catch (error) {
    if (isNotFoundOrNotAFolder(error)) {
      return false;
    }
    throw error;
  }
}

/**
 * A manifest for a batch saved before its run's first save, which records nothing yet. Its time
 * is when its folder last changed, the nearest the disk knows to when its run began.
 */
async function manifestForUnrecordedBatch(
  batch: string,
  libraryRoot: string,
): Promise<PrismTrashManifest> {
  const { mtime } = await lstat(batch);
  return {
    items: [],
    library: libraryRoot,
    top: path.dirname(path.dirname(batch)),
    trashedAt: mtime.toISOString(),
    version: 1,
  };
}

/**
 * Step 1: saves the batch's manifest listing every item it holds, marked as moving, if every item
 * is inside the library. A batch with items from elsewhere on the share, or none, stays as it is.
 */
async function markForMove(move: BatchToMove): Promise<Marking> {
  const { batch, libraryFolder, libraryRoot } = move;
  const items = await itemsOf(batch);
  if (items.length === 0) {
    return { kind: 'left', reason: 'It holds nothing.' };
  }
  if (!items.every(({ at }) => isInsideLibrary(libraryFolder, at))) {
    return { kind: 'left', reason: 'It holds entries from outside the library.' };
  }
  // The new manifest goes there, so an item there would be written over.
  if (items.some(({ at }) => at === path.join(libraryFolder, MANIFEST))) {
    return { kind: 'left', reason: `It holds a ${MANIFEST} from the library’s top folder.` };
  }
  if (!items.every(({ at }) => hasLibraryPath(path.relative(libraryFolder, at)))) {
    return { kind: 'left', reason: 'It holds a name the library’s Trash can’t record.' };
  }
  const recorded =
    (await readManifestIfAny(batch)) ?? (await manifestForUnrecordedBatch(batch, libraryRoot));
  const manifest: PrismTrashManifest = { ...recorded, items, movingIntoLibrary: true };
  await saveManifestToDisk(batch, manifest);
  return { kind: 'marked', manifest };
}

/** `manifest`'s view, with its folder as an entry ID, or none if it was outside the library. */
function viewInLibrary(manifest: PrismTrashManifest, libraryFolder: string) {
  const { view } = manifest;
  if (!view) {
    return {};
  }
  if (view.folder === libraryFolder) {
    return { view: { ...view, folder: '' } };
  }
  if (!isInsideLibrary(libraryFolder, view.folder)) {
    return {};
  }
  return { view: { ...view, folder: path.relative(libraryFolder, view.folder) } };
}

/**
 * The manifest of the batch once in the library's Trash, version 2: each item by its path from
 * the library's folder, and where it goes back to in the library, which is where it came from on the share.
 */
function manifestInLibrary(manifest: PrismTrashManifest, move: BatchToMove): PrismTrashManifest {
  const { libraryFolder, libraryRoot } = move;
  return {
    items: manifest.items.map((item) => {
      const inLibrary = path.relative(libraryFolder, item.at);
      return { ...item, at: inLibrary, from: path.join(libraryRoot, inLibrary) };
    }),
    top: libraryRoot,
    trashedAt: manifest.trashedAt,
    version: 2,
    ...viewInLibrary(manifest, libraryFolder),
  };
}

/**
 * Moves the batch of Prism's Trash at `batch`, at the top of a share, into the Trash inside the
 * library at `libraryRoot`, if every item it holds is inside the library. It takes renames only,
 * never replaces a file, and finishes a move that stopped part-way; see the steps above.
 * `libraryRoot` must be a real path inside the share, below its top.
 */
export async function moveBatchIntoLibraryTrash(
  batch: string,
  libraryRoot: string,
): Promise<ShareBatchMove> {
  // A batch is in the Trash folder at the top of its share.
  const libraryFolder = path.relative(path.dirname(path.dirname(batch)), libraryRoot);
  const move = { batch, itemsFolder: path.join(batch, libraryFolder), libraryFolder, libraryRoot };
  let manifest = await readManifestIfAny(batch);
  if (!manifest?.movingIntoLibrary) {
    const marking = await markForMove(move);
    if (marking.kind === 'left') {
      return marking;
    }
    ({ manifest } = marking);
  }
  if (!(await isFolderThere(move.itemsFolder))) {
    await dropEmptyBatch(batch);
    return { kind: 'finished' };
  }
  // Step 2. Any manifest there is the move's own, from a try that stopped; see step 1.
  await saveManifestToDisk(move.itemsFolder, manifestInLibrary(manifest, move));
  // Step 3.
  const to = await claimFreeBatchFolder(
    libraryTrashOf(libraryRoot).trash,
    path.basename(batch),
    (dir) => moveWithoutReplacing(move.itemsFolder, dir),
  );
  // Step 4.
  await dropEmptyBatch(batch);
  return { kind: 'moved', to };
}
