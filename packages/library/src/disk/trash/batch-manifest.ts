import { isIgnored } from '@prism/media';
import { emptyFilter, type TrashedView } from '@prism/shared';
import { isNotFound } from '@prism/shared/fs-errors';
import { requireLibraryPath } from '@prism/sync';
import { open, readdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

/** The name of the file beside a batch's items that records them. */
export const MANIFEST = 'manifest.json';

/** A file or folder in a batch, and where it came from. */
export interface TrashedItem {
  /** Its path where it was: a full path, or a library path in a version 2 file. */
  from: string;
  /** Its place in the batch, as a path from the batch's folder. */
  at: string;
  /**
   * The name of the photo's sidecar, the `.xmp` file with its Lightroom edits, which went into the
   * batch beside it. Older Prism builds don't know this field; they find the sidecar as a file the
   * manifest doesn't list, by its place in the batch, and still put it back.
   */
  sidecarName?: string;
}

/**
 * A batch's manifest as the code works with it, whichever version is on the disk, with every path
 * as this connection names it.
 */
export interface PrismTrashManifest {
  /** How it is kept on the disk; see `ManifestFile`. */
  version: 1 | 2;
  /** The folder the items' places in the batch are paths from: the share's top, or the library's. */
  top: string;
  /** When the run that filled it began. */
  trashedAt: string;
  /** The folder Prism had open, whose view the run was of. Only version 1 records it. */
  library?: string;
  /**
   * Each item, by its full path where it was, and its place in the batch, a path from the batch,
   * both with this system's separators.
   */
  items: TrashedItem[];
  /** What the run was of, its folder a path from `top`; batches made before this lack it. */
  view?: TrashedView;
  /**
   * Set on a batch at the top of a share once its manifest lists every item, as its items move
   * into the library's own Trash; see `share-batch-move.ts`.
   */
  movingIntoLibrary?: true;
}

/**
 * A manifest as it is kept on the disk.
 * - Version 1, at the top of a share: full paths as the connection that trashed them named them,
 *   and places in the batch with that system's separators. Older Prism builds write it there.
 * - Version 2, in the library's own Trash, which a Mac over the share and a Windows host both
 *   read: library paths only, with `/` between folders, and no full paths. Each connection puts an
 *   item back under its own name for the library's root. Names keep their exact characters, never
 *   normalized, as the plan's notes do: a normalized name only matches a file, and could name
 *   another on a disk that tells the two forms apart.
 */
type ManifestFile =
  | {
      version: 1;
      trashedAt: string;
      library: string;
      items: TrashedItem[];
      view?: TrashedView;
      movingIntoLibrary?: true;
    }
  | {
      version: 2;
      trashedAt: string;
      /**
       * Always empty. Older Prism builds read `items` without looking at `version`; with none
       * listed, they find each item by its place in the batch, which is right in the library's
       * Trash, rather than taking a library path for a full one.
       */
      items: [];
      /** Each item, by its library path where it was and its library path in the batch. */
      libraryItems: TrashedItem[];
      /** What the run was of, its folder a library path, or `''` for the library's top. */
      view?: TrashedView;
    };

/**
 * `relative`, a path from the library's root with `paths`' separators, as a library path. Rejects
 * a name with a slash of either kind in it, which Windows can't hold and a library path can't
 * tell from a separator.
 */
export function libraryPathOf(relative: string, paths: path.PlatformPath = path): string {
  const names = relative.split(paths.sep);
  if (names.some((name) => name.includes('/') || name.includes('\\'))) {
    throw new Error(`“${relative}” has a slash in a name, so Prism’s Trash can’t keep it here.`);
  }
  return requireLibraryPath(names.join('/')).exact;
}

/** `libraryPath` as a path from the library's root with `paths`' separators, once checked. */
function relativePathOf(libraryPath: string, paths: path.PlatformPath) {
  // Rejects full paths, `..` and empty names, so an item never goes back outside the library.
  requireLibraryPath(libraryPath);
  return paths.join(...libraryPath.split('/'));
}

/** `item` with `sidecarName`, once checked to be a plain name, or as it is if there is none. */
function withSidecarName(item: TrashedItem, sidecarName: string | undefined): TrashedItem {
  if (sidecarName === undefined) {
    return item;
  }
  if (requireLibraryPath(sidecarName).exact.includes('/')) {
    throw new Error(`“${sidecarName}” isn’t the name of a file.`);
  }
  return { ...item, sidecarName };
}

/** `view` with its folder turned by `turn`, the library's top staying `''`. */
function withViewFolder(view: TrashedView | undefined, turn: (folder: string) => string) {
  return view ? { view: { ...view, folder: view.folder === '' ? '' : turn(view.folder) } } : {};
}

/** `manifest` as it is kept on the disk, using `paths` for this system's separators. */
export function encodeManifest(
  manifest: PrismTrashManifest,
  paths: path.PlatformPath = path,
): ManifestFile {
  const {
    items,
    library = manifest.top,
    movingIntoLibrary,
    top,
    trashedAt,
    version,
    view,
  } = manifest;
  switch (version) {
    case 1: {
      return {
        items,
        library,
        trashedAt,
        version,
        ...(view && { view }),
        ...(movingIntoLibrary && { movingIntoLibrary }),
      };
    }
    case 2: {
      return {
        items: [],
        libraryItems: items.map(({ at, from, sidecarName }) =>
          withSidecarName(
            {
              at: libraryPathOf(at, paths),
              from: libraryPathOf(paths.relative(top, from), paths),
            },
            sidecarName,
          ),
        ),
        trashedAt,
        version,
        ...withViewFolder(view, (folder) => libraryPathOf(folder, paths)),
      };
    }
    // No default
  }
}

/**
 * `file`, a manifest as kept on the disk of a batch whose items' places are paths from `top`, as
 * this connection names everything, using `paths` for this system's separators. A view's filter
 * recorded before Prism filtered by a field, such as a site's counts, lacks that field, which is
 * taken as unused.
 */
export function decodeManifest(
  file: ManifestFile,
  top: string,
  paths: path.PlatformPath = path,
): PrismTrashManifest {
  const view = file.view && { ...file.view, filter: { ...emptyFilter(), ...file.view.filter } };
  switch (file.version) {
    case 1: {
      return { ...file, top, ...(view && { view }) };
    }
    case 2: {
      return {
        items: file.libraryItems.map(({ at, from, sidecarName }) =>
          withSidecarName(
            { at: relativePathOf(at, paths), from: paths.join(top, relativePathOf(from, paths)) },
            sidecarName,
          ),
        ),
        top,
        trashedAt: file.trashedAt,
        version: 2,
        ...withViewFolder(view, (folder) => relativePathOf(folder, paths)),
      };
    }
    default: {
      throw new Error(
        `This batch of Prism’s Trash was written by a newer Prism (version ${String((file as { version: unknown }).version)}).`,
      );
    }
  }
}

/**
 * What the batch at `dir` holds and where it came from. A batch is in the Trash folder at the top
 * of its share or library, whose paths its items' places in it are.
 */
export async function readManifest(dir: string): Promise<PrismTrashManifest> {
  const file = JSON.parse(await readFile(path.join(dir, MANIFEST), 'utf8')) as ManifestFile;
  return decodeManifest(file, path.dirname(path.dirname(dir)));
}

/**
 * What the batch at `dir` holds, or `null` if it has no manifest yet, as a run that stopped
 * before its first save leaves it.
 */
export async function readManifestIfAny(dir: string): Promise<PrismTrashManifest | null> {
  try {
    return await readManifest(dir);
  } catch (error) {
    if (isNotFound(error)) {
      return null;
    }
    throw error;
  }
}

/** Whether `at` is `item` or inside it, both paths in a batch. */
function isWithinItem(item: string, at: string) {
  return at === item || at.startsWith(`${item}${path.sep}`);
}

/**
 * Of the files a batch holds, those its manifest does not list as items or inside one, as a run
 * that stopped between saves leaves them. Folders are left out: one emptied by an earlier Undo
 * must not come back, and a folder moved in whole comes back by its files.
 */
export function unlistedFiles(files: string[], listed: string[]): string[] {
  return files.filter((at) => !listed.some((item) => isWithinItem(item, at)));
}

/**
 * The items of the batch at `dir`, with where each came from: those its manifest lists, then
 * files it does not, found by their place in the batch, which mirrors where they were under the
 * top of the volume. A run saves its manifest only now and then, so one that stopped between
 * saves, as when the app was quit, leaves such files.
 */
export async function itemsOf(dir: string): Promise<PrismTrashManifest['items']> {
  const manifest = await readManifestIfAny(dir);
  const listed = manifest?.items ?? [];
  const files = (await readdir(dir, { recursive: true, withFileTypes: true }))
    .filter((entry) => !entry.isDirectory())
    .map((entry) => path.relative(dir, path.join(entry.parentPath, entry.name)))
    .filter((at) => at !== MANIFEST && !isIgnored(path.basename(at)));
  // A batch is in the Trash folder at the top of its share or library.
  const top = path.dirname(path.dirname(dir));
  const unlisted = unlistedFiles(
    files,
    listed.flatMap(({ at, sidecarName }) =>
      sidecarName === undefined ? [at] : [at, path.join(path.dirname(at), sidecarName)],
    ),
  ).map((at) => ({ at, from: path.join(top, at) }));
  return [...listed, ...unlisted];
}

/** `manifest` as the text of its file. */
function manifestText(manifest: PrismTrashManifest) {
  return `${JSON.stringify(encodeManifest(manifest), null, 2)}\n`;
}

/** Saves `manifest` beside the batch's items. */
export async function saveManifest(dir: string, manifest: PrismTrashManifest) {
  await writeFile(path.join(dir, MANIFEST), manifestText(manifest));
}

/**
 * Saves `manifest` beside the batch's items as `saveManifest` does, and waits until the disk
 * itself holds it, for a save a rename follows: after a power cut, the rename must never be on the
 * disk without the manifest. Runs and Put Back save with `saveManifest`, as they save often and
 * each wait for the disk on a share of spinning disks would add up.
 */
export async function saveManifestToDisk(dir: string, manifest: PrismTrashManifest) {
  const file = await open(path.join(dir, MANIFEST), 'w');
  try {
    await file.writeFile(manifestText(manifest));
    await file.sync();
  } finally {
    await file.close();
  }
}
