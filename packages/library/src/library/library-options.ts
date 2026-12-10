import type { ExpectedLibraryIdentity } from '#disk/library-identity';
import type { DirectoryReaderOption } from '#disk/read-folder';
import type { Share } from '#disk/share/share';
import type { Catalog, CatalogFiles } from '@prism/catalog';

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
}

/** Resolved options with defaults filled in, passed to `PhotoLibrary`'s constructor. */
export interface ResolvedLibraryOptions {
  connect: CatalogFactory;
  directoryReader: DirectoryReaderOption;
  files: CatalogFiles;
  now: () => number;
  share: Share;
  verifyIdentityBeforeRead: boolean;
}

/** Files kept for this session only, as tests keep them. */
export const IN_MEMORY: CatalogFiles = { index: ':memory:', ratings: ':memory:' };
