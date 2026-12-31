import type { PinnedCopy } from '#photos/host-config';
import type { HostCatalogStore } from '#photos/host-worker/catalog-store';
import { copyPathOf } from '#photos/host-worker/pinned-originals/copies-folder';
import { moveInAsCopy } from '#photos/host-worker/pinned-originals/local-copies';
import { isSameFile } from '#photos/host-worker/same-file';
import type { SettledAdd } from '@prism/catalog';
import {
  type ActiveAdjustments,
  activeAdjustments,
  conversions,
  convertedPhoto,
} from '@prism/media';
import {
  debug,
  errorMessage,
  joinEntryId,
  needsConversion,
  type OriginalSize,
  type OriginalToShow,
  parentIdOf,
  pinnedFolderHolding,
} from '@prism/shared';
import { stat } from 'node:fs/promises';

const log = debug('host-worker:pinned');

/**
 * The single copies of pinned originals this Mac holds: finding one to open, converting one for
 * the window, and taking in a file this Mac added as one.
 */
export class HeldCopies {
  readonly #catalogStore: HostCatalogStore;
  readonly #copiesFolder: string;
  readonly #pinnedFolders: () => readonly string[];
  /** Copies converted for the window, as a folder library's worker converts its own. */
  readonly #conversions = conversions((_key, work) => work(new AbortController().signal));

  constructor(options: {
    catalogStore: HostCatalogStore;
    copiesFolder: string;
    /** The folders pinned now. */
    pinnedFolders: () => readonly string[];
  }) {
    this.#catalogStore = options.catalogStore;
    this.#copiesFolder = options.copiesFolder;
    this.#pinnedFolders = options.pinnedFolders;
  }

  /**
   * The copy this Mac keeps of the original `entryId`, if its folder is pinned and a copy is
   * here, even of an older version, which is better than nothing while no host can be reached.
   */
  async copyOf(entryId: string): Promise<PinnedCopy | null> {
    if (!this.#isPinned(parentIdOf(entryId))) {
      return null;
    }
    const file = copyPathOf(this.#copiesFolder, entryId);
    const copy = await stat(file).catch(() => null);
    if (!copy?.isFile()) {
      return null;
    }
    const listed = await this.#listedAt(entryId);
    const isCurrent =
      typeof listed?.size === 'number' &&
      listed.modifiedMs !== null &&
      isSameFile(copy, { modifiedMs: listed.modifiedMs, size: listed.size });
    return {
      file,
      isCurrent,
      needsConversion: needsConversion(entryId, listed?.adjustmentsHash),
    };
  }

  /**
   * What the window shows for the copy of `entryId`: the copy itself, or an image converted from
   * it here, with the edits this Mac's catalog has, so it shows with no host in reach. With
   * `isUnedited` it leaves the edits out.
   */
  async originalToShow(
    entryId: string,
    size: OriginalSize,
    isUnedited = false,
  ): Promise<OriginalToShow> {
    const copy = await this.copyOf(entryId);
    if (!copy) {
      throw new Error(
        'This Mac keeps no copy of that photo: its folder isn’t pinned, or it isn’t here yet.',
      );
    }
    if (!(isUnedited ? needsConversion(entryId) : copy.needsConversion)) {
      return { file: copy.file, kind: 'file' };
    }
    const source = {
      adjustments: isUnedited ? null : await this.#adjustmentsOf(entryId),
      file: copy.file,
      info: await stat(copy.file),
    };
    return { ...(await convertedPhoto(this.#conversions, source, size)), kind: 'bytes' };
  }

  /**
   * Moves in the file this Mac added and the primary host has filed as the copy of its original,
   * if its folder is pinned and the catalog lists it where it was added, with its size, so it
   * isn't downloaded again. Returns whether it did; if not, the caller deletes the file.
   */
  async moveInAddedFile(add: SettledAdd): Promise<boolean> {
    if (!this.#isPinned(add.folderPath)) {
      return false;
    }
    const entryId = joinEntryId(add.folderPath, add.name);
    const listed = await this.#listedAt(entryId);
    if (listed?.size !== add.size || listed.modifiedMs === null) {
      return false;
    }
    try {
      await moveInAsCopy({
        destination: copyPathOf(this.#copiesFolder, entryId),
        modifiedMs: listed.modifiedMs,
        source: add.localPath,
      });
      return true;
    } catch (error) {
      log('kept no copy of an added file: %s', errorMessage(error));
      return false;
    }
  }

  async #adjustmentsOf(entryId: string): Promise<ActiveAdjustments | null> {
    const stored = await this.#catalogStore.withCatalog((catalog) =>
      catalog.call('entryAdjustmentsAt', entryId),
    );
    return activeAdjustments(stored);
  }

  #isPinned(folderId: string): boolean {
    return pinnedFolderHolding(this.#pinnedFolders(), folderId) !== null;
  }

  async #listedAt(entryId: string) {
    const [listed] = await this.#catalogStore.withCatalog((catalog) =>
      catalog.call('catalogEntriesAt', [entryId]),
    );
    return listed;
  }
}
