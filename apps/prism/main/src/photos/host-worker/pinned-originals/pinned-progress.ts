import type { HostCatalogStore } from '#photos/host-worker/catalog-store';
import {
  countsOfOneCopy,
  countsOfOneDownload,
  isFullyHeld,
  NO_COUNTS,
  sumOfCounts,
} from '#photos/host-worker/pinned-originals/pinned-counts';
import type { PassProgress } from '#photos/host-worker/pinned-originals/saved-pins';
import type { FolderRename } from '@prism/catalog';
import {
  isInsideFolder,
  LIBRARY_FOLDER_ID,
  parentIdOf,
  type PinnedCounts,
  pinnedFolderHolding,
} from '@prism/shared';

/** Where the catalog is: its epoch and its last change number. */
export interface CatalogPoint {
  epoch: string;
  changeNumber: number;
}

/** Whether a pinned folder was renamed or removed on the host, leaving its pin on nothing. */
export async function hasLostPins(
  catalogStore: HostCatalogStore,
  pinned: readonly string[],
): Promise<boolean> {
  const pins = pinned.filter((folder) => folder !== LIBRARY_FOLDER_ID);
  const found = await catalogStore.withCatalog((reader) => reader.call('catalogEntriesAt', pins));
  return found.length < pins.length;
}

/** Where the catalog in `catalogStore` is now. */
export async function catalogPointOf(catalogStore: HostCatalogStore): Promise<CatalogPoint> {
  const meta = await catalogStore.withCatalog((reader) => reader.call('catalogMeta'));
  return { changeNumber: meta?.changeNumber ?? 0, epoch: meta?.epoch ?? '' };
}

/** What a count of folders found: how the totals change, and the folders' new counts. */
export interface FoldersCounted {
  change: PinnedCounts;
  /** Each folder's counts if it still has downloads to do, or `null` once it has none. */
  unfinished: ReadonlyMap<string, PinnedCounts | null>;
}

/**
 * How far the copies of the pinned folders are up to date with the catalog, and what they add up
 * to. Every folder not listed as unfinished counted as exactly the copies it holds, so a pass need
 * only look at the folders that changed since, the ones photos left, and the unfinished ones.
 * Until that is known, as after a pin change or a new catalog, the next pass looks at them all.
 */
export class PinnedProgress {
  #counts: PinnedCounts | null = null;
  readonly #unfinished = new Map<string, PinnedCounts>();
  /** Folders that need a look: photos left them, a folder was renamed to them, or they changed. */
  readonly #vacated = new Set<string>();
  #renames: FolderRename[] = [];
  /** `null` while the next pass must look at every pinned folder. */
  #checkedChangeNumber: number | null = null;
  #seenChangeNumber = 0;
  #epoch = '';

  /** What the pinned folders hold and this Mac holds of it; `null` until first counted. */
  get counts(): PinnedCounts | null {
    return this.#counts;
  }

  /**
   * Picks up from `saved`, if it is about the catalog at `catalog`: the same epoch, and no
   * catch-up since that it didn't see, whose vacated folders it wouldn't know.
   */
  restore(saved: PassProgress | null, catalog: CatalogPoint): void {
    if (!saved || saved.epoch !== catalog.epoch || catalog.changeNumber > saved.seenChangeNumber) {
      return;
    }
    this.#counts = saved.counts;
    this.#checkedChangeNumber = saved.checkedChangeNumber;
    this.#seenChangeNumber = saved.seenChangeNumber;
    this.#epoch = saved.epoch;
    for (const [folderId, counts] of Object.entries(saved.unfinishedFolders)) {
      this.#unfinished.set(folderId, counts);
    }
    for (const folderId of saved.vacatedFolders) {
      this.#vacated.add(folderId);
    }
    this.#renames = saved.renamedFolders;
  }

  /** What to save, or `null` while it isn't known, so a launch looks at every pinned folder. */
  toSave(): PassProgress | null {
    if (this.#checkedChangeNumber === null || this.#counts === null) {
      return null;
    }
    return {
      checkedChangeNumber: this.#checkedChangeNumber,
      counts: this.#counts,
      epoch: this.#epoch,
      renamedFolders: this.#renames,
      seenChangeNumber: this.#seenChangeNumber,
      unfinishedFolders: Object.fromEntries(this.#unfinished),
      vacatedFolders: [...this.#vacated],
    };
  }

  /**
   * The change number after which folders whose photos changed need a look, in the catalog of
   * `epoch`; `null` when the next pass must look at every pinned folder.
   */
  checkedFor(epoch: string): number | null {
    return this.#counts === null || epoch !== this.#epoch ? null : this.#checkedChangeNumber;
  }

  /**
   * Makes the next pass look at every pinned folder: after a pin change or a new catalog, or
   * while a count is under way, which an interruption would leave half done.
   */
  forgetChecks(): void {
    this.#checkedChangeNumber = null;
  }

  /** Forgets the counts too, after a pin change, so the window shows them being counted. */
  forgetCounts(): void {
    this.forgetChecks();
    this.#counts = null;
  }

  /**
   * Notes the folders a catch-up vacated inside `pinned`, which the next pass looks at, and those
   * it renamed, whose copies the next pass moves along first. Returns whether it vacated a folder
   * above a pin, which may mean the pinned folder itself was renamed or removed.
   */
  noteCatchUp(
    {
      renamedFolders,
      vacatedFolders,
    }: { renamedFolders: FolderRename[]; vacatedFolders: string[] },
    pinned: readonly string[],
  ): boolean {
    const isPinned = (folder: string) => pinnedFolderHolding(pinned, folder) !== null;
    for (const folderId of vacatedFolders.filter((folder) => isPinned(folder))) {
      this.#vacated.add(folderId);
    }
    const renames = renamedFolders.filter(({ from, to }) => isPinned(from) || isPinned(to));
    this.#renames = [...this.#renames, ...renames];
    return vacatedFolders.some((folder) => pinned.some((pin) => isInsideFolder(pin, folder)));
  }

  /** The renames to make, in order, which are then forgotten. */
  takeRenames(): FolderRename[] {
    const renames = this.#renames;
    this.#renames = [];
    return renames;
  }

  /**
   * Notes that the copies of the folder `from` moved to `to`, with what was counted for them, and
   * that `to` needs a look, as `from` was renamed there.
   */
  movedFolder({ from, to }: FolderRename, isMoved: boolean): void {
    this.#vacated.add(to);
    if (!isMoved) {
      return;
    }
    const moving = [...this.#unfinished].filter(
      ([folderId]) => folderId === from || isInsideFolder(folderId, from),
    );
    for (const [folderId, counts] of moving) {
      this.#unfinished.delete(folderId);
      this.#unfinished.set(`${to}${folderId.slice(from.length)}`, counts);
    }
  }

  /** Notes that the vacated folders of every catch-up up to `changeNumber` are noted. */
  sawChangesUpTo(changeNumber: number): void {
    this.#seenChangeNumber = Math.max(this.#seenChangeNumber, changeNumber);
  }

  /** The folders noted for a look by the next pass, besides those whose photos changed. */
  foldersToRevisit(): string[] {
    return [...this.#vacated];
  }

  /** Notes that `folderId` changed since it was counted, so the next pass counts it again. */
  revisitLater(folderId: string): void {
    this.#vacated.add(folderId);
  }

  /** What `folderId` was counted as, if it has downloads still to do. */
  unfinishedCounts(folderId: string): PinnedCounts | undefined {
    return this.#unfinished.get(folderId);
  }

  unfinishedFolders(): string[] {
    return [...this.#unfinished.keys()];
  }

  /** Takes in a count of every pinned folder made at `catalog`, vacated folders aside. */
  countedEverything(counted: FoldersCounted, catalog: CatalogPoint, vacated: readonly string[]) {
    this.#counts = counted.change;
    this.#unfinished.clear();
    this.#checked(counted, catalog, vacated);
  }

  /** Takes in a count of some folders made at `catalog`, adding how they changed. */
  countedSome(counted: FoldersCounted, catalog: CatalogPoint, vacated: readonly string[]) {
    this.#counts = sumOfCounts(this.#counts ?? NO_COUNTS, counted.change);
    this.#checked(counted, catalog, vacated);
  }

  /** Counts the file of `size` bytes downloaded into `folderId`. */
  downloaded(folderId: string, size: number): void {
    const before = this.#unfinished.get(folderId);
    if (!before || !this.#counts) {
      return;
    }
    const after = sumOfCounts(before, countsOfOneDownload(size));
    this.#counts = sumOfCounts(this.#counts, countsOfOneDownload(size));
    if (isFullyHeld(after)) {
      this.#unfinished.delete(folderId);
    } else {
      this.#unfinished.set(folderId, after);
    }
  }

  /**
   * Counts a file of `size` bytes put in place in `entryId`'s folder by other means, such as one
   * this Mac added. Its folder hadn't counted it, as the catalog didn't hold it yet.
   */
  addedCopy(entryId: string, size: number): void {
    if (this.#counts) {
      this.#counts = sumOfCounts(this.#counts, countsOfOneCopy(size));
    }
    const before = this.#unfinished.get(parentIdOf(entryId));
    if (before) {
      this.#unfinished.set(parentIdOf(entryId), sumOfCounts(before, countsOfOneCopy(size)));
    }
  }

  #checked(counted: FoldersCounted, catalog: CatalogPoint, vacated: readonly string[]) {
    for (const [folderId, counts] of counted.unfinished) {
      if (counts) {
        this.#unfinished.set(folderId, counts);
      } else {
        this.#unfinished.delete(folderId);
      }
    }
    for (const folderId of vacated) {
      this.#vacated.delete(folderId);
    }
    this.#checkedChangeNumber = catalog.changeNumber;
    this.#seenChangeNumber = Math.max(this.#seenChangeNumber, catalog.changeNumber);
    this.#epoch = catalog.epoch;
  }
}
