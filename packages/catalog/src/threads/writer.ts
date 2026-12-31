import { type CatalogDatabase, catalogDatabase } from '#database/catalog-database';
import { type CatalogConnections, STANDALONE_ROOT } from '#database/connections';
import { type CatalogMeta, ensureCatalogMeta, rotateEpoch } from '#repositories/catalog-meta';
import { countDetailsReadOnly, detailsCount, keepDetailsCount } from '#repositories/details-count';
import type { UnreadPhoto } from '#repositories/entries/details';
import { type UnreadAdjustments, unreadAdjustmentsAfter } from '#repositories/entry-adjustments';
import type { LastFolderRead } from '#repositories/indexed-folders';
import { firstLibrary, registerLibrary } from '#repositories/libraries';
import { applyCatchUpPages } from '#services/catch-up/apply-changes';
import { pruneRemovedRows, type PruneRemovedRowsResult } from '#services/catch-up/prune-tombstones';
import type { CatchUpApplyResult, CatchUpPage } from '#services/catch-up/types';
import {
  detailsQueue,
  nextUnread,
  type QueuedView,
  skip,
  stopSkipping,
  stopSkippingAll,
  updateQueuedViews,
} from '#services/details/details-queue';
import { forgetStatus } from '#services/details/forget-details';
import { type PhotoFile, pruneRemovedDetails } from '#services/details/reusable-details';
import { type Overlay, overlayOf } from '#services/outbox/overlay';
import { overlayTreeText } from '#services/outbox/overlay-tree';
import {
  moveStored,
  rateStored,
  type StoredRatings,
  storedRatingsOf,
} from '#services/ratings/stored-ratings';
import {
  buildSnapshot,
  type BuildSnapshotOptions,
  type SnapshotMetadata,
} from '#services/snapshots/build-snapshot';
import { storeTreeListing, wholeTreeListingText } from '#services/tree/tree-listing';
import type { ViewOrder } from '#services/views/catalog-views';
import {
  type FolderBeforeRead,
  folderBeforeRead,
  lastReadsToWalk,
} from '#services/walks/walk-reads';
import { moveInCatalog } from '#services/writes/moves';
import { pruneCatalog } from '#services/writes/pruning';
import { type CatalogWrite, writeCatalog } from '#services/writes/write-catalog';
import type { TreeChanges, WriteResult } from '#services/writes/write-result';
import { openOutboxWriter, type OutboxWriter } from '#threads/outbox-writer';
import { RepeatBetweenTasks } from '#threads/repeat-between-tasks';
import type { CatalogWriterAPI, WriterEvent } from '#threads/writer-api';
import type { DetailsProgress, Rating } from '@prism/shared';

const TREE_LISTING_QUIET_MS = 5000;
/** A change views may show, such as a rating, which leaves the tree as it is. */
const VIEWS_ONLY_CHANGE = { folders: [], onlyDetails: false, tiles: [] };
const READ_ONLY_ERROR =
  'This catalog is open read-only because it requires a newer version of Prism.';

/**
 * The catalog's writer for the library at `root`. Applies indexer, details, edit, and catch-up
 * writes in order, reporting each committed change before answering so the reader sees it first.
 */
export class CatalogWriter implements CatalogWriterAPI {
  readonly #db: CatalogDatabase;
  readonly #stored: StoredRatings;
  readonly #library: number;
  readonly #readOnly: boolean;
  readonly #overlay: Overlay;
  /** Writes the outbox, on this thread, reporting its writes as the catalog's; see `OutboxWriter`. */
  readonly outbox: OutboxWriter;
  readonly #emit: (event: WriterEvent) => void;
  readonly #details = detailsQueue();
  #views: QueuedView[] = [];
  #storeTimer: ReturnType<typeof setTimeout> | undefined;
  readonly #forget = new RepeatBetweenTasks(() => this.#forgetNextBatch());
  #counted: DetailsProgress | undefined;

  constructor(connections: CatalogConnections, root: string, emit: (event: WriterEvent) => void) {
    this.#db = catalogDatabase(connections.index);
    this.#readOnly = connections.kind === 'standalone' && connections.readOnly;
    this.#emit = emit;
    if (this.#readOnly) {
      this.#library = firstLibrary(this.#db) ?? 1;
    } else if (connections.kind === 'standalone') {
      pruneRemovedDetails(this.#db);
      this.#library = firstLibrary(this.#db) ?? registerLibrary(this.#db, STANDALONE_ROOT);
      ensureCatalogMeta(this.#db);
    } else {
      pruneCatalog(this.#db, root);
      pruneRemovedDetails(this.#db);
      this.#library = registerLibrary(this.#db, root);
    }
    this.#stored = storedRatingsOf(connections, root, this.#library);
    this.#overlay = overlayOf(connections, this.#library);
    this.outbox = this.#outboxWriter(connections);
    if (!this.#readOnly) {
      this.#storeTreeListingLater();
      if (forgetStatus(this.#db)) {
        this.#forget.start();
      }
    }
  }

  #assertWritable(): void {
    if (this.#readOnly) {
      throw new Error(READ_ONLY_ERROR);
    }
  }

  #outboxWriter(connections: CatalogConnections) {
    const report = (changes: TreeChanges) =>
      this.#reportChanged({ ...changes, onlyDetails: false });
    return openOutboxWriter(connections, { db: this.#db, library: this.#library, report });
  }

  #storeTreeListingLater() {
    clearTimeout(this.#storeTimer);
    this.#storeTimer = setTimeout(() => this.storeTreeListingNow(), TREE_LISTING_QUIET_MS);
  }

  storeTreeListingNow(): void {
    if (this.#readOnly) {
      return;
    }
    clearTimeout(this.#storeTimer);
    this.#emit({ activity: 'rebuildingTree', busy: true, kind: 'busy' });
    try {
      storeTreeListing(this.#db, this.#library);
    } catch {
      // Without a stored listing, the tree is built from the folders' rows on each read.
    } finally {
      this.#emit({ activity: 'rebuildingTree', busy: false, kind: 'busy' });
    }
  }

  close(): void {
    clearTimeout(this.#storeTimer);
    this.#forget.stop();
  }

  forgetDetails(): void {
    this.#assertWritable();
    this.#writeAndReport([{ kind: 'startForgettingDetails' }]);
    this.#forget.start();
  }

  #forgetNextBatch(): boolean {
    this.#writeAndReport([{ kind: 'forgetDetailsBatch' }]);
    const progress = forgetStatus(this.#db);
    if (progress) {
      this.#emit({ kind: 'forgetting', progress });
      return true;
    }
    stopSkippingAll(this.#details);
    this.#emit({ kind: 'detailsForgotten' });
    return false;
  }

  #writeAndReport(writes: CatalogWrite[]): WriteResult {
    const result = writeCatalog(this.#db, this.#library, writes);
    this.#report(result);
    return result;
  }

  #report(result: WriteResult) {
    skip(this.#details, result.changedSinceRead);
    stopSkipping(this.#details, result.newlyUnread);
    if (this.#counted) {
      this.#reportDetails();
    }
    if (result.changed) {
      this.#reportChanged(result);
    }
    if (result.treeChanged) {
      this.#storeTreeListingLater();
    }
  }

  #reportChanged({ folders, onlyDetails, tiles }: TreeChanges & { onlyDetails: boolean }) {
    const unread = this.#counted && this.#counted.photos - this.#counted.read;
    this.#emit({ folders, kind: 'changed', onlyDetails, tiles, unread });
  }

  #reportDetails() {
    const count = this.#readOnly
      ? countDetailsReadOnly(this.#db, this.#library)
      : detailsCount(this.#db);
    const was = this.#counted;
    if (
      count.read === was?.read &&
      count.photos === was.photos &&
      count.unreadable === was.unreadable
    ) {
      return;
    }
    this.#counted = count;
    this.#emit({ details: count, kind: 'details' });
  }

  countDetails(): void {
    if (!this.#readOnly) {
      keepDetailsCount(this.#db, this.#library);
    }
    this.#reportDetails();
  }

  lastReadsToWalk(directoryId: string): LastFolderRead[] {
    return lastReadsToWalk(this.#db, this.#library, directoryId);
  }

  library(): number {
    return this.#library;
  }

  folderBeforeRead(directoryId: string): FolderBeforeRead {
    return folderBeforeRead(this.#db, this.#library, directoryId);
  }
  move(from: string, to: string): boolean {
    this.#assertWritable();
    moveStored(this.#stored, from, to);
    const result = moveInCatalog(this.#db, this.#library, from, to);
    if (result) {
      this.#report(result);
    } else {
      this.#reportChanged(VIEWS_ONLY_CHANGE);
    }
    return result !== null;
  }

  moveRatings(from: string, to: string): void {
    this.#assertWritable();
    moveStored(this.#stored, from, to);
    this.#reportChanged(VIEWS_ONLY_CHANGE);
  }

  rate(id: string, rating: Rating | null): void {
    this.#assertWritable();
    rateStored(this.#stored, id, rating);
    this.#reportChanged(VIEWS_ONLY_CHANGE);
  }

  reuseDetails(photos: PhotoFile[]): string[] {
    this.#assertWritable();
    return photos.length > 0 ? this.#writeAndReport([{ kind: 'reuseDetails', photos }]).toRead : [];
  }

  skip(entries: number[]): void {
    skip(this.#details, entries);
  }

  useOrders(orders: ViewOrder[]): void {
    this.#views = updateQueuedViews(this.#views, orders);
  }

  photosToRead(limit: number): UnreadPhoto[] {
    return nextUnread(this.#db, this.#library, { limit, queue: this.#details, views: this.#views });
  }

  unreadAdjustments(after: number, limit: number): UnreadAdjustments[] {
    return unreadAdjustmentsAfter(this.#db, this.#library, after, limit);
  }

  listWholeTree(): string {
    return overlayTreeText(this.#overlay, wholeTreeListingText(this.#db, this.#library));
  }

  /** Applies `writes`, and returns what they changed, or `null` for none. */
  write(writes: CatalogWrite[]): WriteResult | null {
    this.#assertWritable();
    return writes.length > 0 ? this.#writeAndReport(writes) : null;
  }

  applyCatchUpPages(pages: CatchUpPage[]): CatchUpApplyResult {
    this.#assertWritable();
    const result = applyCatchUpPages(this.#db, this.#library, pages);
    this.outbox.dropSettledNotes();
    if (this.#counted) {
      this.#reportDetails();
    }
    if (result.appliedRows > 0) {
      this.#reportChanged({ folders: [], onlyDetails: result.onlyDetails, tiles: [] });
    }
    if (result.treeChanged) {
      this.#storeTreeListingLater();
    }
    return result;
  }

  pruneRemovedRows(nowMs?: number): PruneRemovedRowsResult {
    this.#assertWritable();
    return pruneRemovedRows(this.#db, nowMs === undefined ? {} : { nowMs });
  }
  rotateEpoch(): CatalogMeta {
    this.#assertWritable();
    return rotateEpoch(this.#db);
  }
  buildSnapshot(options: BuildSnapshotOptions): Promise<SnapshotMetadata> {
    this.#assertWritable();
    return buildSnapshot(this.#db, options);
  }
}
