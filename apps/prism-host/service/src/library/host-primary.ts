import type { CatalogLookupConnection, HostDatabase } from '#database/open';
import type { HostDetailsPass } from '#library/details-pass';
import { filingLibraryOf } from '#library/filing-library';
import { notesLibraryOf } from '#library/notes-library';
import { HostNotes } from '#notes/host-notes';
import { HostUploads } from '#notes/uploads/host-uploads';
import { ByteRateLimiter } from '#operations/byte-rate-limiter';
import { OperationLogger } from '#operations/operation-logger';
import { OutsideChangeQueue } from '#operations/outside-change-queue';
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
  /** Quiet-time buffer turning watcher-detected outside edits into pending operation-log entries. */
  outsideChanges: OutsideChangeQueue;
  /** Throttles background mirror byte reads when live clients read the disks recently. */
  mirrorRateLimiter: ByteRateLimiter;
}

/** What a primary's parts work with, from the host's library runtime. */
export interface HostPrimarySources {
  db: HostDatabase;
  /** This host's public-key fingerprint, which a primary record names to make it the primary. */
  hostKey: string;
  library: PhotoLibrary;
  lookupDb: CatalogLookupConnection;
  detailsPass: HostDetailsPass;
  packedStore: PackedThumbnailStore;
  nowMs: () => number;
  /** Hears that the host wrote into the library and its catalog. */
  onLibraryWritten: () => void;
  /** Override for the outside-change quiet-time window (defaults to 10 s); for tests. */
  outsideQuietTimeMs?: number;
}

/** Opens a primary's uploads, notes and operation log, so applied notes are logged. */
export async function openHostPrimary(sources: HostPrimarySources): Promise<HostPrimary> {
  const { db, library, lookupDb, nowMs, onLibraryWritten } = sources;
  const uploads = await HostUploads.open({
    db,
    library: filingLibraryOf({
      detailsPass: sources.detailsPass,
      library,
      lookupDb,
      onEntriesAdded: onLibraryWritten,
    }),
  });
  const operations = new OperationLogger({
    db,
    hostKey: sources.hostKey,
    library,
    nowMs,
  });
  const notes = new HostNotes({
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
  const outsideChanges = new OutsideChangeQueue({
    db,
    nowMs,
    onFlushed: () => operations.wake(),
    quietTimeMs: sources.outsideQuietTimeMs,
  });
  const mirrorRateLimiter = new ByteRateLimiter({ nowMs });
  return { mirrorRateLimiter, notes, operations, outsideChanges, uploads };
}

/** Stops a primary's notes, flushes buffered outside changes, then stops its log and uploads. */
export async function closeHostPrimary(primary: HostPrimary): Promise<void> {
  await primary.notes.close();
  primary.outsideChanges.close();
  await primary.operations.close();
  primary.uploads.close();
}
