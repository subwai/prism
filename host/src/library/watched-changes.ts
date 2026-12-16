import type { CatalogLookupConnection } from '#database/open';
import type { ChangedPhoto, HostNotes } from '#notes/host-notes';
import type { ListedFileState } from '#notes/writing/whole-rewrite';
import { findCatalogEntryInFolder } from '#repositories/catalog-entries';
import type { PathChanges, PhotoLibrary } from '@prism/library';
import { mediaKind } from '@prism/media';
import { placeOf } from '@prism/shared';

/** What writing the watcher's changes works with. */
interface WatchedSources {
  library: PhotoLibrary;
  /** The read-only catalog connection, for how the catalog lists a photo. */
  lookupDb: CatalogLookupConnection;
  /** A primary's notes, or `null` on any other host. */
  notes: HostNotes | null;
}

/**
 * Writes the paths the watcher saw change into the catalog. On a primary, it compares how the
 * catalog listed the photos among them before and after, and pauses writing if one was rewritten
 * whole in place; see `HostNotes.checkForWholeRewrites`. That costs one catalog read a photo
 * before and after, and no look at the disk.
 */
export async function describeWatchedChanges(
  { library, lookupDb, notes }: WatchedSources,
  changed: PathChanges['changed'],
): Promise<void> {
  const photos = notes ? changed.filter(({ id }) => mediaKind(id) === 'image') : [];
  const before = photos.map(({ id }) => listedStateOf(lookupDb, id));
  await library.describeChanges(changed);
  if (!notes || photos.length === 0) {
    return;
  }
  await library.catalog.committed();
  const changedPhotos: ChangedPhoto[] = photos.map(({ id }, index) => ({
    after: listedStateOf(lookupDb, id),
    before: before[index] ?? { fileId: null, modifiedMs: null, sizeBytes: null },
    path: id,
  }));
  notes.checkForWholeRewrites(changedPhotos);
}

/** How the catalog lists the file at `id`: its file ID, size and time, or nulls if it lists none. */
function listedStateOf(lookupDb: CatalogLookupConnection, id: string): ListedFileState {
  const { name, parentId } = placeOf(id);
  const entry = findCatalogEntryInFolder(lookupDb, { folderId: parentId, name });
  return {
    fileId: entry?.inode ?? null,
    modifiedMs: entry?.modifiedMs ?? null,
    sizeBytes: entry?.size ?? null,
  };
}
