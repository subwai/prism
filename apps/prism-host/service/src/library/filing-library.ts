import type { CatalogLookupConnection } from '#database/open';
import type { HostDetailsPass } from '#library/details-pass';
import type { LibraryFile } from '#notes/uploads/duplicate-check';
import type { FilingLibrary } from '#notes/uploads/upload-filer';
import { findCatalogEntryInFolder, findCatalogFilesOfSize } from '#repositories/catalog-entries';
import type { PhotoLibrary } from '@prism/library';
import { parentIdOf, placeOf } from '@prism/shared';
import type { FiledAdd } from '@prism/sync';

/**
 * How many files of one size are read from the catalog at a time while checking an upload. A size
 * nearly always has none or one, but uncompressed scans of one size can share it by the thousand.
 */
const SAME_SIZE_PAGE = 256;

/** The parts of a host's library runtime the upload filer works through. */
interface FilingSources {
  library: PhotoLibrary;
  /** The read-only catalog connection, for lookups that never wait for the writer. */
  lookupDb: CatalogLookupConnection;
  detailsPass: HostDetailsPass;
  /** Tells clients that entries were added; see `HostLibraryRuntime.scheduleCatalogChangeCheck`. */
  onEntriesAdded: () => void;
}

/** What the upload filer needs of a host's library: its folder, and its catalog. */
export function filingLibraryOf(sources: FilingSources): FilingLibrary {
  const { library, lookupDb } = sources;
  return {
    addToCatalog: (ids) => addToCatalog(sources, ids),
    checkOnline: async () => (await library.share.check()) === 'online',
    currentChange: () => currentChange(library),
    entryAt: (id) => {
      const { name, parentId } = placeOf(id);
      return findCatalogEntryInFolder(lookupDb, { folderId: parentId, name });
    },
    filesOfSize: (sizeBytes) => filesOfSize(lookupDb, sizeBytes),
    root: library.root,
  };
}

/** The catalog's files of exactly `sizeBytes`, read a page at a time. */
async function* filesOfSize(
  lookupDb: CatalogLookupConnection,
  sizeBytes: number,
): AsyncGenerator<LibraryFile> {
  for (let after = 0; ;) {
    const page = findCatalogFilesOfSize(lookupDb, { after, limit: SAME_SIZE_PAGE, sizeBytes });
    yield* page;
    const last = page.at(-1);
    if (!last || page.length < SAME_SIZE_PAGE) {
      return;
    }
    after = last.entry;
  }
}

/**
 * Writes entries just made on disk into the catalog, in order, so a new folder is there before
 * what is in it, then wakes the thumbnail pass and tells clients of the change.
 */
async function addToCatalog(sources: FilingSources, ids: string[]): Promise<FiledAdd['change']> {
  const { library, detailsPass, onEntriesAdded } = sources;
  await library.describeChanges(ids.map((id) => ({ id, parentId: parentIdOf(id) })));
  await library.catalog.committed();
  detailsPass.wake();
  onEntriesAdded();
  return currentChange(library);
}

/** The catalog's epoch and change number now. */
async function currentChange(library: PhotoLibrary): Promise<FiledAdd['change']> {
  const meta = await library.catalog.call('catalogMeta');
  if (!meta) {
    throw new Error('The host catalog has no epoch yet.');
  }
  return { changeNumber: meta.changeNumber, epoch: meta.epoch };
}
