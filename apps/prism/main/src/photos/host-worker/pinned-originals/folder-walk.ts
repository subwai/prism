import type { HostCatalogStore } from '#photos/host-worker/catalog-store';
import { copyPathOf } from '#photos/host-worker/pinned-originals/copies-folder';
import {
  type FolderPlan,
  type LocalItem,
  planFolder,
} from '#photos/host-worker/pinned-originals/folder-plan';
import { listLocalItems } from '#photos/host-worker/pinned-originals/local-copies';

// Going through the pinned folders, a folder at a time, comparing what the catalog lists in each
// with what its folder of copies holds.

/** A folder a pass reads: where its copies are, what they are, and what to do there. */
export interface VisitedFolder {
  folderId: string;
  /** The folder of copies on this Mac's disk. */
  folder: string;
  local: LocalItem[];
  plan: FolderPlan;
}

/** Reads the folder `folderId` of the library: what the catalog lists and what is held. */
export type ReadFolder = (folderId: string) => Promise<VisitedFolder>;

/** Reads folders of the library in `catalogStore`, with their copies in `copiesFolder`. */
export function folderReader(catalogStore: HostCatalogStore, copiesFolder: string): ReadFolder {
  return async (folderId) => {
    const listed = await catalogStore.withCatalog((catalog) =>
      catalog.call('numberedEntriesIn', folderId),
    );
    const folder = copyPathOf(copiesFolder, folderId);
    const local = await listLocalItems(folder);
    return { folder, folderId, local, plan: planFolder(listed, local) };
  };
}

/**
 * Goes through the folders `roots` and those inside them, one folder at a time, depth first:
 * `visit` gets each folder and says which folders to go into next.
 */
export async function walkDown({
  read,
  roots,
  signal,
  visit,
}: {
  read: ReadFolder;
  roots: readonly string[];
  signal: AbortSignal;
  visit: (visited: VisitedFolder) => Promise<readonly string[]>;
}): Promise<void> {
  const waiting = [...roots];
  for (let folderId = waiting.pop(); folderId !== undefined; folderId = waiting.pop()) {
    signal.throwIfAborted();
    waiting.push(...(await visit(await read(folderId))));
  }
}

/** Goes through each of `folders` on its own, without going into the folders inside. */
export async function walkEach({
  folders,
  read,
  signal,
  visit,
}: {
  folders: readonly string[];
  read: ReadFolder;
  signal: AbortSignal;
  visit: (visited: VisitedFolder) => Promise<void>;
}): Promise<void> {
  for (const folderId of folders) {
    signal.throwIfAborted();
    await visit(await read(folderId));
  }
}
