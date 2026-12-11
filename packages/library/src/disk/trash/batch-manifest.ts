import { isNotFound } from '#disk/fs-errors';
import { isIgnored } from '@prism/media';
import { emptyFilter, type TrashedView } from '@prism/shared';
import { open, readdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

/** The name of the file beside a batch's items that records them. */
export const MANIFEST = 'manifest.json';

/** What a batch of Prism's Trash records of what it holds, beside it in `manifest.json`. */
export interface PrismTrashManifest {
  version: 1;
  /** When the run that filled it began. */
  trashedAt: string;
  /** The folder Prism had open, whose view the run was of. */
  library: string;
  /** Each item, by where it was and where it is in the batch, relative to the batch. */
  items: { from: string; at: string }[];
  /** What the run was of; batches made before Prism remembered it lack it. */
  view?: TrashedView;
  /**
   * Set on a batch at the top of a share once its manifest lists every item, as its items move
   * into the library's own Trash; see `share-batch-move.ts`.
   */
  movingIntoLibrary?: true;
}

/**
 * What the batch at `dir` holds and where it came from. A view's filter recorded before Prism
 * filtered by a field, such as a site's counts, lacks that field, which is taken as unused.
 */
export async function readManifest(dir: string): Promise<PrismTrashManifest> {
  const manifest = JSON.parse(
    await readFile(path.join(dir, MANIFEST), 'utf8'),
  ) as PrismTrashManifest;
  const { view } = manifest;
  return view
    ? { ...manifest, view: { ...view, filter: { ...emptyFilter(), ...view.filter } } }
    : manifest;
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
  // A batch is in the Trash folder at the top of its volume.
  const top = path.dirname(path.dirname(dir));
  const unlisted = unlistedFiles(
    files,
    listed.map(({ at }) => at),
  ).map((at) => ({ at, from: path.join(top, at) }));
  return [...listed, ...unlisted];
}

/** Saves `manifest` beside the batch's items. */
export async function saveManifest(dir: string, manifest: PrismTrashManifest) {
  await writeFile(path.join(dir, MANIFEST), `${JSON.stringify(manifest, null, 2)}\n`);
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
    await file.writeFile(`${JSON.stringify(manifest, null, 2)}\n`);
    await file.sync();
  } finally {
    await file.close();
  }
}
