import type { CatalogLookupConnection, HostDatabase } from '#database/open';
import { filingLibraryOf } from '#library/filing-library';
import type { HostMediaPass } from '#library/media-pass';
import { notesLibraryOf } from '#library/notes-library';
import { HostNotes } from '#notes/host-notes';
import { HostUploads } from '#notes/uploads/host-uploads';
import { OperationLogger } from '#operations/operation-logger';
import type { PhotoLibrary } from '@prism/library';
import type { PackedThumbnailStore } from '@prism/media';

/** What only a primary host has, as the one host that writes into its library. */
export interface HostPrimary {
  /** The uploads waiting to be filed. */
  uploads: HostUploads;
  /** The devices' notes it applies. */
  notes: HostNotes;
  /** Its operation log, which mirrors pull. */
  operations: OperationLogger;
}

/** What a primary's parts work with, from the host's library runtime. */
export interface HostPrimarySources {
  db: HostDatabase;
  /** This host's public-key fingerprint, which a primary record names to make it the primary. */
  hostKey: string;
  library: PhotoLibrary;
  lookupDb: CatalogLookupConnection;
  mediaPass: HostMediaPass;
  packedStore: PackedThumbnailStore;
  nowMs: () => number;
  /** Closes the library's apply journal, which only the note applier's writes open. */
  closeApplyJournal: () => void;
  /** Hears that the host wrote into the library and its catalog. */
  onLibraryWritten: () => void;
}

/** Opens a primary's uploads, notes and operation log, so applied notes are logged. */
export async function openHostPrimary(sources: HostPrimarySources): Promise<HostPrimary> {
  const { db, library, lookupDb, nowMs, onLibraryWritten } = sources;
  const uploads = await HostUploads.open({
    db,
    library: filingLibraryOf({
      library,
      lookupDb,
      mediaPass: sources.mediaPass,
      onEntriesAdded: onLibraryWritten,
    }),
  });
  const operations = new OperationLogger({
    db,
    hostKey: sources.hostKey,
    nowMs,
    root: library.root,
  });
  const notes = new HostNotes({
    closeApplyJournal: sources.closeApplyJournal,
    db,
    library: notesLibraryOf({
      library,
      lookupDb,
      onCatalogChanged: onLibraryWritten,
      packedStore: sources.packedStore,
      uploads,
    }),
    nowMs,
    onChangesToLog: () => operations.wake(),
  });
  return { notes, operations, uploads };
}

/** Stops a primary's notes, then its log, then its uploads. */
export async function closeHostPrimary(primary: HostPrimary): Promise<void> {
  await primary.notes.close();
  await primary.operations.close();
  primary.uploads.close();
}
