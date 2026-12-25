import { entriesFromTreeListing } from '#data/tree/tree-listing-entries';
import type { FolderSummary, PhotoEntry, SerializedTreeListing } from '@prism/shared';

/** What the sidebar's tree shows: the folders the catalog knows, and which the tree has open. */
export interface TreeState {
  /** Each folder's subfolders, by name, under its ID. A folder with none known has no entry. */
  children: ReadonlyMap<string, readonly PhotoEntry[]>;
  /**
   * Folders opened (`true`) or closed by hand. The rest are open if they hold the current folder.
   */
  opened: ReadonlyMap<string, boolean>;
  /**
   * The tile of the library's own folder, which no folder holds. None until the catalog is read.
   */
  root?: FolderSummary;
}

const NONE: readonly PhotoEntry[] = [];

export const EMPTY_TREE: TreeState = { children: new Map(), opened: new Map() };

/** The subfolders of `id` the tree knows, by name. */
export function subfoldersIn(state: TreeState, id: string): readonly PhotoEntry[] {
  return state.children.get(id) ?? NONE;
}

/** `state` with every folder taken from `treeListing`, which holds the whole tree. */
export function withWholeTree(state: TreeState, treeListing: SerializedTreeListing): TreeState {
  return { ...state, ...entriesFromTreeListing(treeListing) };
}

/** A chunk of parent IDs and the tree listing returned for them. */
export interface SubfolderGroup {
  parentIds: Iterable<string>;
  treeListing: SerializedTreeListing;
}

/**
 * `state` with the subfolders of each group's `parentIds` replaced by those in its
 * `treeListing`. Folders that are no longer there are removed with everything the tree knew
 * inside them. The library folder's tile comes from the last group's listing, as every tree
 * listing has it.
 */
export function withSubfolders(state: TreeState, groups: readonly SubfolderGroup[]): TreeState {
  if (groups.length === 0) {
    return state;
  }
  // Clone once for the whole batch: a large refresh lands up to 64 groups, and cloning a
  // 44,000-folder map per group would repeat millions of insertions in a single frame.
  const children = new Map(state.children);
  let { root } = state;
  function removeWithContents(id: string) {
    for (const folder of children.get(id) ?? NONE) {
      removeWithContents(folder.id);
    }
    children.delete(id);
  }
  for (const { parentIds, treeListing } of groups) {
    const { children: found, root: nextRoot } = entriesFromTreeListing(treeListing);
    root = nextRoot;
    for (const parentId of parentIds) {
      const now = found.get(parentId) ?? [];
      const ids = new Set(now.map((folder) => folder.id));
      for (const folder of children.get(parentId) ?? NONE) {
        if (!ids.has(folder.id)) {
          removeWithContents(folder.id);
        }
      }
      if (now.length > 0) {
        children.set(parentId, now);
      } else {
        children.delete(parentId);
      }
    }
  }
  return { ...state, children, root };
}

/**
 * `state` with the folders in `treeListings`, whose tiles changed, put in place of the ones with
 * the same IDs, and the library folder's tile taken from the last listing. Folders the tree does
 * not know yet are left out: they arrive with their parent's subfolders.
 */
export function withChangedTiles(
  state: TreeState,
  treeListings: readonly SerializedTreeListing[],
): TreeState {
  if (treeListings.length === 0) {
    return state;
  }
  // Merge every group's changed tiles by parent first so both `state.children` and any parent's
  // sibling array are copied at most once across the whole batch.
  const changedByParent = new Map<string, Map<string, PhotoEntry>>();
  let { root } = state;
  for (const treeListing of treeListings) {
    const { children: found, root: nextRoot } = entriesFromTreeListing(treeListing);
    root = nextRoot;
    for (const [parentId, now] of found) {
      let changed = changedByParent.get(parentId);
      if (!changed) {
        changed = new Map();
        changedByParent.set(parentId, changed);
      }
      for (const folder of now) {
        changed.set(folder.id, folder);
      }
    }
  }
  const children = new Map(state.children);
  for (const [parentId, changed] of changedByParent) {
    const siblings = children.get(parentId);
    if (siblings) {
      children.set(
        parentId,
        siblings.map((folder) => changed.get(folder.id) ?? folder),
      );
    }
  }
  return { ...state, children, root };
}

/**
 * The folders the tree knows inside `rootId` that have subfolders of their own: the root's own
 * first, then down a level at a time, the order "expand all" opens them in.
 */
export function foldersWithSubfolders(state: TreeState, rootId: string): string[] {
  return foldersInside(state, rootId).filter((id) => state.children.has(id));
}

/**
 * The folders the tree knows inside `id`, however deep: its own first, then down a level at a time.
 */
export function foldersInside(state: TreeState, id: string): string[] {
  const found: string[] = [];
  let level = [id];
  while (level.length > 0) {
    level = level.flatMap((parentId) => subfoldersIn(state, parentId).map((folder) => folder.id));
    found.push(...level);
  }
  return found;
}
