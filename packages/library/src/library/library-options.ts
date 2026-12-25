import type { DetailsHandOver } from '#details/details-hand-over';
import type { VolumeIdentity } from '#disk/library-identity';
import type { DirectoryReaderOption } from '#disk/read-folder';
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
   * Optional "missing is not empty" guard for Prism Host: checks the volume and root-folder
   * identity it saved. Leave unset for plain desktop folders and SMB shares.
   */
  identityCheck?: VolumeIdentity;
  /**
   * How folders are read from disk: `'node'` (default, `readdir` + `stat`), `'native'`
   * (`@prism/fs-native`'s `listDirectory`, avoiding per-file `stat` opens on local disks), or a
   * custom folder reader function.
   */
  directoryReader?: DirectoryReaderOption;
  /**
   * Keeps the thumbnail a hand-over from another connection's catalog brought for a photo under
   * the key its file has here: the desktop app copies it in its thumbnail cache. By default it is
   * left, and made again when shown.
   */
  carryThumbnail?: CarryThumbnail;
  /**
   * Overrides how the library's details reader adopts and reclaims catalog hand-overs. By default
   * it adopts rows from the catalog, carries their thumbnails with `carryThumbnail`, and prunes
   * quiet hand-overs.
   */
  detailsHandOver?: DetailsHandOver;
  /**
   * Called whenever the details reader writes to the catalog (read, reused, adopted, or marked
   * unreadable).
   */
  onDetailsWritten?: () => void;
}

/** Resolved options with defaults filled in, passed to `PhotoLibrary`'s constructor. */
export interface ResolvedLibraryOptions {
  connect: CatalogFactory;
  details: {
    carryThumbnail: CarryThumbnail;
    handOver: DetailsHandOver | undefined;
    onDetailsWritten: (() => void) | undefined;
  };
  directoryReader: DirectoryReaderOption;
  files: CatalogFiles;
  now: () => number;
  share: Share;
  verifyIdentityBeforeRead: boolean;
  /** Writes into the library's originals. */
  writer: SafeWriter;
}

/** Files kept for this session only, as tests keep them. */
const IN_MEMORY: CatalogFiles = { index: ':memory:', ratings: ':memory:' };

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
    connect: options.connect ?? Catalog.inProcess,
    details: {
      carryThumbnail: options.carryThumbnail ?? leaveThumbnail,
      handOver: options.detailsHandOver,
      onDetailsWritten: options.onDetailsWritten,
    },
    directoryReader: options.directoryReader ?? 'node',
    files: options.files ?? IN_MEMORY,
    now: options.now ?? Date.now,
    share: options.share ?? new Share(createShareCheck(root, { identity: options.identityCheck })),
    verifyIdentityBeforeRead: options.identityCheck !== undefined,
    writer: new SafeWriter(),
  };
}
