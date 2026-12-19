import { type PendingEdits, shownEntry } from '#data/edits/pending-edits';
import { followRenames } from '#data/edits/renames';
import { subfoldersIn, type TreeState } from '#data/tree/tree-state';
import {
  isInsideFolder,
  parentIdOf,
  type PhotoEntry,
  type PhotoFolder,
  type PhotoRoot,
} from '@prism/shared';

/** Folders from the library's root down to one inside it. */
export type FolderTrail = PhotoFolder[];

/** What the window knows of the library's folders: the catalog's tree, and the edits made here. */
export interface KnownFolders {
  tree: TreeState;
  edits: PendingEdits;
}

/**
 * The folder at `id` the tree knows. It is looked up among the subfolders of its parent, not in
 * an index of every folder: rebuilding such an index each time the tree changed took as long as
 * rebuilding the tree.
 */
export function folderAt(tree: TreeState, id: string): PhotoEntry | undefined {
  return subfoldersIn(tree, parentIdOf(id)).find((folder) => folder.id === id);
}

function trailTo(root: PhotoRoot, known: KnownFolders, id: string): FolderTrail | null {
  const passed = new Set<string>();
  const trail: PhotoFolder[] = [];
  for (let current = id; current !== root.id;) {
    const folder = folderAt(known.tree, current);
    // However deep, a trail passes each folder once at most.
    if (!folder || passed.has(folder.id)) {
      return null;
    }
    passed.add(folder.id);
    trail.push(shownEntry(known.edits, folder));
    current = folder.parentId;
  }
  return [root, ...trail.toReversed()];
}

/**
 * The folders from `root` down to `id`, or `null` if it is not a known folder, each as the
 * window shows it: a folder being renamed shows its new name at once, and its old one again if
 * the rename fails. A folder renamed in this window, or one inside it, is found under its new
 * name.
 */
export function trailIn(root: PhotoRoot, known: KnownFolders, id: string): FolderTrail | null {
  return trailTo(root, known, followRenames(known.edits.renames, id)) ?? trailTo(root, known, id);
}

/**
 * Whether `id` is the folder `folderId` or inside it, however deep. IDs are paths from the
 * library's root, `rootId`.
 */
export function isWithin(rootId: string, folderId: string, id: string): boolean {
  return folderId === rootId || id === folderId || isInsideFolder(id, folderId);
}

/**
 * The folders of `inner` below the last folder of `outer`: the way down from an open folder to a
 * folder inside it. Empty if `inner` does not pass through that folder.
 */
export function trailBelow(outer: FolderTrail, inner: FolderTrail): FolderTrail {
  const last = outer.length - 1;
  return inner[last]?.id === outer[last]?.id ? inner.slice(outer.length) : [];
}
