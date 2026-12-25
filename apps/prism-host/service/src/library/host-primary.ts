import type { LoadedHostIdentity } from '#auth/identity';
import type { HostDatabase } from '#database/open';
import type { HostDetailsPass } from '#library/details-pass';
import { filingLibraryOf } from '#library/filing-library';
import { notesLibraryOf } from '#library/notes-library';
import { cleanUpFormerMirror } from '#mirror/files/clean-up-former-mirror';
import { type HostFinder, tellOldPrimary } from '#mirror/take-over/tell-old-primary';
import { NoteApplier } from '#notes/note-applier';
import { HostUploads } from '#notes/uploads/host-uploads';
import { keepLogTrimmed } from '#operations/log-trimming';
import { logChanges } from '#operations/operation-log';
import { OutsideChangeQueue } from '#operations/outside-changes/outside-change-queue';
import type { CatalogLookup } from '@prism/catalog';
import type { PhotoLibrary } from '@prism/library';
import type { PackedThumbnailStore } from '@prism/media';

/** What only a primary host has, as the one host that writes into its library. */
export interface HostPrimary {
  /** The uploads waiting to be filed. */
  uploads: HostUploads;
  /** The devices' notes it applies. */
  notes: NoteApplier;
  /** Trims its operation log, which mirrors pull. */
  logTrimming: ReturnType<typeof keepLogTrimmed>;
  /** Holds changes made outside Prism for a quiet time, then logs them. */
  outsideChanges: OutsideChangeQueue;
  /** Deletes what this host kept while it was a mirror, as its time comes. */
  formerMirrorCleanUp: ReturnType<typeof cleanUpFormerMirror>;
  /** Tells the primary this host replaced, while that hasn't heard yet; `null` otherwise. */
  tellingOldPrimary: ReturnType<typeof tellOldPrimary>;
}

/** What a primary's parts work with, from the host's library runtime. */
export interface HostPrimarySources {
  db: HostDatabase;
  /** This host, whose key a primary record names to make it the primary. */
  host: LoadedHostIdentity;
  /** Finds the primary this host replaced, should its address change; tests pass their own. */
  hostFinder?: HostFinder;
  library: PhotoLibrary;
  lookupDb: CatalogLookup;
  detailsPass: HostDetailsPass;
  packedStore: PackedThumbnailStore;
  nowMs: () => number;
  /** Hears that the host wrote into the library and its catalog. */
  onLibraryWritten: () => void;
  /** Override for the outside-change quiet-time window (defaults to 10 s); for tests. */
  outsideQuietTimeMs?: number;
  /** How often to try the primary this host replaced; tests make it short. */
  tryOldPrimaryIntervalMs?: number;
}

/** Opens a primary's uploads, notes and operation log, so applied notes are logged. */
export async function openHostPrimary(sources: HostPrimarySources): Promise<HostPrimary> {
  const { db, host, library, lookupDb, nowMs, onLibraryWritten } = sources;
  const uploads = await HostUploads.open({
    db,
    library: filingLibraryOf({
      detailsPass: sources.detailsPass,
      library,
      lookupDb,
      onEntriesAdded: onLibraryWritten,
    }),
  });
  const hostKey = host.spkiFingerprint;
  const outsideChanges = new OutsideChangeQueue({
    db,
    hostKey,
    nowMs,
    quietTimeMs: sources.outsideQuietTimeMs,
  });
  const notes = new NoteApplier({
    db,
    library: notesLibraryOf({
      library,
      lookupDb,
      onCatalogChanged: onLibraryWritten,
      packedStore: sources.packedStore,
      uploads,
    }),
    log: {
      add: (changes) => logChanges(db, { changes, hostKey, nowMs: nowMs(), source: 'prism' }),
      addEarlierOutsideChanges: (changes) => outsideChanges.logTouchedBy(changes),
    },
  });
  const tellingOldPrimary = tellOldPrimary({
    db,
    host,
    hostFinder: sources.hostFinder,
    tryIntervalMs: sources.tryOldPrimaryIntervalMs,
  });
  const formerMirrorCleanUp = cleanUpFormerMirror({ db, folder: library.root, nowMs });
  return {
    formerMirrorCleanUp,
    logTrimming: keepLogTrimmed(db, nowMs),
    notes,
    outsideChanges,
    tellingOldPrimary,
    uploads,
  };
}

/** Stops a primary's notes, logs the outside changes still waiting, then stops the rest. */
export async function closeHostPrimary(primary: HostPrimary): Promise<void> {
  await primary.formerMirrorCleanUp.close();
  await primary.tellingOldPrimary?.close();
  await primary.notes.close();
  primary.outsideChanges.close();
  primary.logTrimming.close();
  primary.uploads.close();
}
