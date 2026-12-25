import {
  EMPTY_TREE,
  type TreeState,
  withChangedTiles,
  withSubfolders,
  withWholeTree,
} from '#data/tree/tree-state';
import {
  OneAfterAnother,
  type PhotosAPI,
  type SerializedTreeListing,
  treeListingFromText,
} from '@prism/shared';

// Past this many folders changed at once, the tree reads every folder again rather than each one.
const MAX_FOLDERS_TO_REREAD = 4096;

// The most folders the tree asks the catalog for in one call. The catalog's reader answers one
// call at a time, so the window's other reads wait while it works on a tree read. Larger
// refreshes go in calls of this size, one after another, so those reads get their turn between
// them. Measured on a copy of a 43,000-folder catalog: reading 64 folders' tiles takes about
// 2 ms, one catalog read's budget, where 4,096 took 70–80 ms. A call's time follows the folders
// it returns, so reading the subfolders of one folder that holds 7,000 still takes about 90 ms.
const FOLDERS_PER_CALL = 64;

// How long the tree waits after a folder opens or closes before saving which are open. Opening
// folder after folder with the arrow keys then saves once, and never inside the keypress's own
// task. When the window goes away it saves at once (`saveOpenedFoldersNow`).
const SAVE_OPENED_DELAY_MS = 250;

/**
 * Reads the listings of `ids`, `FOLDERS_PER_CALL` at a time, each call once the one before it
 * has answered. Returns each group of ids with its listing.
 */
async function readInGroups(
  ids: string[],
  read: (group: string[]) => Promise<SerializedTreeListing>,
) {
  const groups: { ids: string[]; treeListing: SerializedTreeListing }[] = [];
  for (let start = 0; start < ids.length; start += FOLDERS_PER_CALL) {
    const group = ids.slice(start, start + FOLDERS_PER_CALL);
    groups.push({ ids: group, treeListing: await read(group) });
  }
  return groups;
}

/**
 * The store behind the sidebar's tree, for `useSyncExternalStore`. It holds every folder of the
 * library the catalog knows, and which folders the tree has open, so opening and closing a folder
 * never calls another process.
 *
 * The catalog also knows folders from earlier sessions. As the worker reads folders again, the
 * window rereads the subfolders of those that changed (`rereadSubfolders`). The main process
 * saves which folders were open for each library, so its next session opens them again.
 */
export function createFolderTreeStore(session: string, api: PhotosAPI) {
  let state = EMPTY_TREE;
  let reading: Promise<unknown> | null = null;
  let saveTimer: ReturnType<typeof setTimeout> | undefined;
  const listeners = new Set<() => void>();
  // Refreshes run one after another, so an older one never lands over a newer one.
  const refreshes = new OneAfterAnother();

  /** Every folder. The worker sends them as text, because text crosses processes far quicker. */
  async function readWholeTree() {
    return treeListingFromText(await api.listWholeTree());
  }

  /** Saves which folders the tree has open, for the next session. */
  function saveOpenedFolders() {
    clearTimeout(saveTimer);
    saveTimer = undefined;
    // Losing them only costs opening them again.
    api.rememberOpenedFolders(session, [...state.opened]).catch(() => null);
  }

  function setState(next: TreeState) {
    state = next;
    for (const listener of listeners) {
      listener();
    }
  }

  /** Reads every folder again from the catalog. Settles once the tree has them. */
  async function rereadWholeTree() {
    try {
      // Applied to the state as it is once the read is in, as other reads may have changed it
      // meanwhile.
      const treeListing = await readWholeTree();
      setState(withWholeTree(state, treeListing));
    } catch {
      // The tree shows the folders as it knew them until the next change reads them again.
    }
  }

  /**
   * Reads `folderIds` again with `read`, `FOLDERS_PER_CALL` at a time, and applies every group to
   * the tree with `applyGroups`, all at once, in one change. Past `MAX_FOLDERS_TO_REREAD`, it
   * reads every folder instead. Settles once the tree has them.
   */
  async function refreshInGroups(
    folderIds: Iterable<string>,
    read: (group: string[]) => Promise<SerializedTreeListing>,
    applyGroups: (
      state: TreeState,
      groups: { ids: string[]; treeListing: SerializedTreeListing }[],
    ) => TreeState,
  ) {
    const ids = [...new Set(folderIds)];
    if (ids.length === 0) {
      return;
    }
    if (ids.length > MAX_FOLDERS_TO_REREAD) {
      await refreshes.run(rereadWholeTree);
      return;
    }
    await refreshes.run(async () => {
      try {
        const groups = await readInGroups(ids, read);
        // Applied to the state as it is once the reads are in, not as it was when they started.
        // The whole tree read at launch, or a folder opened by hand, may have landed meanwhile,
        // and an older copy would put back a tree without them.
        setState(applyGroups(state, groups));
      } catch {
        // The tree shows the folders as it knew them until the next change reads them again.
      }
    });
  }

  /**
   * Reads the subfolders of `parentIds` again from the catalog, after changes on disk or the
   * worker's reads changed them. Settles once the tree has them.
   */
  function rereadSubfolders(parentIds: Iterable<string>) {
    return refreshInGroups(
      parentIds,
      (group) => api.listSubfolders(group),
      (next, groups) =>
        withSubfolders(
          next,
          groups.map(({ ids, treeListing }) => ({ parentIds: ids, treeListing })),
        ),
    );
  }

  /**
   * Reads the folders at `folderIds` again from the catalog, because their tiles changed, and
   * puts them in place. Settles once the tree has them.
   */
  function refreshFolderTiles(folderIds: Iterable<string>) {
    return refreshInGroups(
      folderIds,
      (group) => api.listFoldersById(group),
      (next, groups) =>
        withChangedTiles(
          next,
          groups.map(({ treeListing }) => treeListing),
        ),
    );
  }

  return {
    getSnapshot: (): TreeState => state,

    /**
     * Reads the library's folders, and which folders were open when it was last open. It reads
     * them once a session, and neither waits for the disk.
     */
    readOnce(): Promise<unknown> {
      reading ??= Promise.all([
        // Without them, the tree opens as it would the first time.
        api.openedFolders().then(
          (saved) => new Map(saved),
          () => null,
        ),
        // Without them, the tree shows the folders as the worker reads them.
        readWholeTree().catch(() => null),
      ]).then(([opened, treeListing]) => {
        const next = treeListing ? withWholeTree(state, treeListing) : state;
        setState(opened ? { ...next, opened } : next);
      });
      return reading;
    },

    refreshFolderTiles,

    rereadSubfolders,

    rereadWholeTree,

    /** Saves at once which folders are open, if any opened or closed since the last save. */
    saveOpenedFoldersNow() {
      if (saveTimer !== undefined) {
        saveOpenedFolders();
      }
    },

    /** Opens and closes folders in the tree, and saves them for the next session. */
    setOpened(opened: ReadonlyMap<string, boolean>) {
      setState({ ...state, opened });
      clearTimeout(saveTimer);
      saveTimer = setTimeout(saveOpenedFolders, SAVE_OPENED_DELAY_MS);
    },

    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

export type FolderTreeStore = ReturnType<typeof createFolderTreeStore>;
