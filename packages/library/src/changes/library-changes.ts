import type { AdjustmentsReader } from '#adjustments/adjustments-reader';
import {
  changedFolders,
  describeChanges,
  observeChanges,
  type PathChange,
} from '#changes/describe-changes';
import {
  type ContentInfo,
  moveShownFiles,
  noteRewritten,
  type ShownFiles,
  updateShownFiles,
} from '#changes/shown-files';
import {
  applySidecarChanges,
  mergeSidecarChanges,
  splitSidecarChanges,
} from '#changes/sidecar-changes';
import type { DetailsReader } from '#details/details-reader';
import type { Share } from '#disk/share/share';
import type { ListedSidecar } from '#disk/sidecar-file';
import type { Indexer } from '#indexer/indexer';
import { sidecarMetadataOf } from '#indexer/pair-sidecars';
import { ALWAYS_VISIBLE } from '#scheduler/scheduler';
import type { Catalog, ReadDetails } from '@prism/catalog';
import {
  type FolderChange,
  OneAfterAnother,
  OneAfterAnotherPerKey,
  parentIdOf,
  type PhotoEntry,
} from '@prism/shared';

export interface LibraryChangeSources {
  root: string;
  adjustments: AdjustmentsReader;
  catalog: Catalog;
  details: DetailsReader;
  indexer: Indexer;
  /** Whether the library's folder can be reached, which a change that seems to remove asks. */
  share: Share;
  /** Files whose contents the window was shown, which a change then shows again. */
  shownFiles: ShownFiles;
  /** Stops the reads of folders that changes bring in, as the library closes. */
  signal: AbortSignal;
}

/** What is on the disk after a move. */
export interface MovedOnDisk {
  /** The entry at its new place, or `null` if nothing is there to list. */
  entry: PhotoEntry | null;
  /** The photo's sidecar as it is now, if one moved along. */
  sidecar: ListedSidecar | null;
}

/**
 * Writes what changes in a library's folder to the catalog, whether the watcher saw it or the app
 * made it. Changes on disk are compared with what the catalog holds, and the app's own moves move
 * the catalog's rows along with the files.
 */
export class LibraryChanges {
  /**
   * The moves the app is making, one after another, which the watcher's reports wait for; see
   * `move`.
   */
  private readonly moves = new OneAfterAnother();
  /** The files the app is rewriting, by ID, which the watcher's reports wait for; see `rewrite`. */
  private readonly rewrites = new OneAfterAnotherPerKey<string>();

  constructor(private readonly sources: LibraryChangeSources) {}

  /**
   * Looks at what the paths the watcher saw are now, writes the changes to the catalog, and
   * settles with them once the catalog has them. Paths that changed nothing shown are left out.
   * Folders whose contents changed, and the folders holding them, are read again when next asked
   * for.
   */
  async describe(changes: PathChange[]): Promise<FolderChange[]> {
    // The watcher may have seen a move or rewrite the app is making, which the catalog then has
    // already.
    await this.ownChangesDone(changes.map(({ id }) => id));
    return this.write(changes);
  }

  /**
   * Runs `task`, which rewrites the file of `entryId`, or the sidecar with that ID, without changing
   * what it shows, as a rating does, after the rewrites before it of the same file. The watcher can
   * see the new file before `task` has given it the old one's thumbnail and stored it. Its report
   * waits until then, and finds nothing changed. Told earlier, the window would look for a thumbnail
   * not there yet, and show an icon while the photo was read again to make it.
   */
  rewrite<Result>(entryId: string, task: () => Promise<Result>): Promise<Result> {
    return this.rewrites.run(entryId, task);
  }

  /**
   * Notes that the file of `entry` was rewritten without changing what it shows, and stores it as
   * listed now, with the details read from it. The watcher's report of the rewrite then changes
   * nothing, so its thumbnail and original are not read again. Settles once the catalog has it,
   * so whoever hears the file is rewritten reads the new details, not the old ones.
   */
  storeRewrite(entry: PhotoEntry, info: ContentInfo, read: ReadDetails): Promise<void> {
    const { catalog, shownFiles } = this.sources;
    noteRewritten(shownFiles, entry.id, info);
    catalog.write({ entries: [entry], kind: 'list' });
    catalog.write({ details: [read], kind: 'storeDetails' });
    return catalog.committed();
  }

  /**
   * Settles once the moves the app is making, and its rewrites of the files `ids`, are done, and
   * the catalog has them.
   */
  async ownChangesDone(ids: readonly string[]): Promise<void> {
    await this.moves.done();
    await Promise.all(ids.map((id) => this.rewrites.done(id)));
  }

  private async write(changes: PathChange[]): Promise<FolderChange[]> {
    const { adjustments, catalog, indexer, root, share, shownFiles } = this.sources;
    // Compared with every write so far, such as a rating's rewrite, which then changes nothing.
    await catalog.committed();
    const { regular, sidecars } = splitSidecarChanges(changes);
    let described: FolderChange[] = [];
    const removedFolders = new Set<string>();
    if (regular.length > 0) {
      const observed = await observeChanges({
        changes: regular,
        lookup: (ids) => catalog.call('catalogEntriesAt', ids),
        root,
        shown: shownFiles,
      });
      // Paths the watcher saw just before the volume went away cannot be looked at, and that says
      // nothing about whether they are gone. When it comes back, that is sent as a change to
      // everything.
      if (observed.some(({ entry }) => entry === null) && !(await share.isVolumeThere())) {
        return [];
      }
      for (const { entry, id, known } of observed) {
        if (entry === null && known?.kind === 'directory') {
          removedFolders.add(id);
        }
      }
      described = describeChanges(observed);
      updateShownFiles(shownFiles, described);
      indexer.forget(changedFolders(described));
      this.writeToCatalog(described);
    }
    const sidecarDriven =
      sidecars.length > 0
        ? await applySidecarChanges({ adjustments, catalog, root, share }, sidecars, removedFolders)
        : [];
    const merged = mergeSidecarChanges(described, sidecarDriven);
    return catalog.committed().then(() => merged);
  }

  /**
   * Moves the entry `from` to `to`: on disk with `onDisk`, which returns what is at `to` after,
   * and in the catalog.
   * - The catalog's rows of the entry and everything inside it move in place, with their
   *   ratings, so nothing inside is read again. A moved folder is read again itself, to confirm.
   * - If the catalog cannot move them, as when it has something at `to` already, it learns of the
   *   move as of any change on disk, and reads what arrived in full.
   * - A photo's sidecar that moved along stays paired with it, under the name it has now.
   * Returns the changes the window applies, or `null` if there is nothing at `to` to list.
   */
  move(
    from: string,
    to: string,
    onDisk: () => Promise<MovedOnDisk>,
  ): Promise<{
    changes: FolderChange[];
    entry: PhotoEntry;
    sidecar: ListedSidecar | null;
  } | null> {
    return this.moves.run(async () => {
      const { entry, sidecar } = await onDisk();
      if (!entry) {
        return null;
      }
      const left = { contentChanged: false, entry: null, id: from, parentId: parentIdOf(from) };
      const changes: FolderChange[] = [
        { ...left, folderContentsChanged: true },
        {
          contentChanged: false,
          entry,
          folderContentsChanged: true,
          id: to,
          parentId: entry.parentId,
        },
      ];
      await this.moveRows(from, entry, changes);
      if (sidecar) {
        await this.recordSidecar(entry.id, sidecar);
      }
      return { changes, entry, sidecar };
    });
  }

  /** Pairs `sidecar` with the photo `photoId` in the catalog, and has its adjustments read. */
  private recordSidecar(photoId: string, sidecar: ListedSidecar): Promise<void> {
    const { adjustments, catalog } = this.sources;
    catalog.write({ kind: 'upsertSidecars', sidecars: [sidecarMetadataOf(photoId, sidecar)] });
    adjustments.wake();
    return catalog.committed();
  }

  private async moveRows(from: string, entry: PhotoEntry, changes: FolderChange[]) {
    const { catalog, indexer, shownFiles } = this.sources;
    if (!(await catalog.call('move', from, entry.id).catch(() => false))) {
      await this.write(changes);
      return;
    }
    moveShownFiles(shownFiles, from, entry.id);
    indexer.moved(from, entry.id);
    // Listed as the disk has it now, because a move may change a folder's times.
    catalog.write({ entries: [entry], kind: 'list' });
    // The folders it left and arrived in changed, so they are read again when next asked for.
    indexer.forget(changedFolders(changes));
    if (entry.kind === 'directory') {
      indexer.forget([entry.id]);
      indexer.readIntoCatalog(entry.id, ALWAYS_VISIBLE).catch(() => null);
    }
    await catalog.committed();
  }

  /**
   * Writes what changed on disk to the catalog, so views show it without reading their folders
   * again. A folder that appeared, as one moved in does, raises no events for what it holds, so
   * it is read in full.
   */
  private writeToCatalog(described: FolderChange[]): void {
    const { catalog, details, indexer, signal } = this.sources;
    const listed = described.flatMap(({ entry }) => (entry ? [entry] : []));
    const removed = described.filter(({ entry }) => !entry).map(({ id }) => id);
    if (listed.length > 0) {
      catalog.write({ entries: listed, kind: 'list' });
      details.wake();
    }
    if (removed.length > 0) {
      catalog.write({ ids: removed, kind: 'remove' });
      for (const id of removed) {
        indexer.forgetInside(id);
      }
    }
    for (const { entry, folderContentsChanged } of described) {
      if (entry?.kind === 'directory' && folderContentsChanged) {
        indexer.forgetInside(entry.id);
        indexer.index({ directoryId: entry.id, recursive: true }, signal, { fullRead: true });
      }
    }
  }
}
