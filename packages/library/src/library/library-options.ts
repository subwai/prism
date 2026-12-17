import type { ExpectedLibraryIdentity } from '#disk/library-identity';
import type { DirectoryReaderOption } from '#disk/read-folder';
import { ApplyJournal } from '#disk/safe-write/journal/apply-journal';
import { SafeWriter } from '#disk/safe-write/safe-writer';
import { createShareCheck, Share } from '#disk/share/share';
import type { CarryThumbnail } from '#edits/rating';
import { Catalog, type CatalogFiles } from '@prism/catalog';

/** Makes the catalog a library's folder keeps, in `files`. */
type CatalogFactory = (files: CatalogFiles, root: string) => Catalog;

/** How `PhotoLibrary.open` opens a folder. Tests set the ones the app leaves out. */
export interface LibraryOptions {
  /** Where the catalog is kept; see `prepareIndex` and `prepareRatings`. In memory by default. */
  files?: CatalogFiles;
  /** Makes the catalog. The app keeps it on a thread of its own, and tests keep it on theirs. */
  connect?: CatalogFactory;
  /** The time now, which the catalog notes each folder was read at. */
  now?: () => number;
  /** Whether the folder can be reached, or its volume, such as a share, is offline. */
  share?: Share;
  /**
   * Optional "missing is not empty" guard for Prism Host: checks either a `.prism-library.json`
   * file or a saved volume and root-folder identity. Leave unset for plain desktop folders and
   * SMB shares, which write nothing to the library.
   */
  identityCheck?: ExpectedLibraryIdentity;
  /**
   * How folders are read from disk: `'node'` (default, `readdir` + `stat`), `'native'`
   * (`@prism/fs-native`'s `listDirectory`, avoiding per-file `stat` opens on local disks), or a
   * custom folder reader function.
   */
  directoryReader?: DirectoryReaderOption;
  /**
   * Opens the journal where writes into originals are recorded before they start, on a disk other
   * than the library's; see `SafeWriterOptions.openJournal`. Whoever opens it closes it. One for
   * this session only, in memory, by default, as tests keep it.
   */
  openApplyJournal?: () => Promise<ApplyJournal>;
  /**
   * Opens an existing apply journal for startup recovery without creating a new file when none
   * exists yet; see `SafeWriterOptions.openExistingJournal`.
   */
  openExistingApplyJournal?: () => Promise<ApplyJournal | null>;
  /**
   * Keeps the thumbnail a hand-over from another connection's catalog brought for a photo under
   * the key its file has here: the desktop app copies it in its thumbnail cache. By default it is
   * left, and made again when shown.
   */
  carryThumbnail?: CarryThumbnail;
}

/** Resolved options with defaults filled in, passed to `PhotoLibrary`'s constructor. */
export interface ResolvedLibraryOptions {
  carryThumbnail: CarryThumbnail;
  connect: CatalogFactory;
  directoryReader: DirectoryReaderOption;
  files: CatalogFiles;
  now: () => number;
  share: Share;
  verifyIdentityBeforeRead: boolean;
  /** Writes into the library's originals, recording each write in its journal first. */
  writer: SafeWriter;
}

/** Files kept for this session only, as tests keep them. */
const IN_MEMORY: CatalogFiles = { index: ':memory:', ratings: ':memory:' };

/** A journal kept in memory, for a library opened without one. */
function openJournalInMemory(): Promise<ApplyJournal> {
  const opening = ApplyJournal.open(':memory:');
  if (opening.kind !== 'opened') {
    throw new Error('A journal in memory is never in use elsewhere.');
  }
  return Promise.resolve(opening.journal);
}

/** Leaves a handed-over thumbnail where it is, for a library opened with nowhere to keep it. */
function leaveThumbnail(): Promise<void> {
  return Promise.resolve();
}

/** `options` for the folder at `root`, with the app's defaults for those left out. */
export function resolveLibraryOptions(
  root: string,
  options: LibraryOptions,
): ResolvedLibraryOptions {
  return {
    carryThumbnail: options.carryThumbnail ?? leaveThumbnail,
    connect: options.connect ?? Catalog.inProcess,
    directoryReader: options.directoryReader ?? 'node',
    files: options.files ?? IN_MEMORY,
    now: options.now ?? Date.now,
    share: options.share ?? new Share(createShareCheck(root, { identity: options.identityCheck })),
    verifyIdentityBeforeRead: options.identityCheck !== undefined,
    writer: new SafeWriter({
      openExistingJournal: options.openExistingApplyJournal,
      openJournal: options.openApplyJournal ?? openJournalInMemory,
      root,
    }),
  };
}
