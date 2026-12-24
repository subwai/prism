import { isPathHidden, type ScreenContents, topLevelHiddenFolders } from '@prism/shared';

const NOT_FOUND = 'Entry not found.';

/**
 * Tracks the folders currently hidden and locked in a library worker, blocking direct entry
 * lookups and stripping hidden IDs from screen-contents reports.
 */
export class HiddenGuard {
  #excluded: string[] = [];
  #excludedSet = new Set<string>();

  /** Replaces the excluded folder list and returns the normalized top-level list. */
  setExcluded(folders: string[]): string[] {
    this.#excluded = topLevelHiddenFolders(folders);
    this.#excludedSet = new Set(this.#excluded);
    return this.#excluded;
  }

  /** Whether `entryId` is hidden while locked. */
  isHidden(entryId: string): boolean {
    return isPathHidden(this.#excludedSet, entryId);
  }

  /** Throws if `entryId` is hidden while locked. */
  assertVisible(entryId: string): void {
    if (this.isHidden(entryId)) {
      throw new Error(NOT_FOUND);
    }
  }

  /** Removes hidden entries and folders from what the window reports as on screen. */
  filterScreenContents(contents: ScreenContents): ScreenContents {
    if (this.#excludedSet.size === 0) {
      return contents;
    }
    return {
      foldersToRead: contents.foldersToRead.filter((id) => !this.isHidden(id)),
      shown: contents.shown.filter((id) => !this.isHidden(id)),
      views: contents.views,
    };
  }
}
