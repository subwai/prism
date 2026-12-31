import { type CatalogDatabase, catalogDatabase } from '#database/catalog-database';
import type { CatalogConnections } from '#database/connections';
import { type CatalogMeta, readCatalogMeta } from '#repositories/catalog-meta';
import {
  catalogEntriesAt,
  type CatalogEntry,
  entryNumberOf,
  type NumberedCatalogEntry,
  numberedEntriesAt,
  numberedEntriesIn,
} from '#repositories/entries/entries';
import { subfoldersOf } from '#repositories/entries/folder-contents';
import type { StoredSummary } from '#repositories/entries/folder-summaries';
import { entryAt } from '#repositories/entries/photo-entries';
import { foldersWithMediaChangedSince } from '#repositories/entries/sync-entries';
import {
  entryAdjustmentsAt,
  entryAdjustmentsByNumber,
  type EntryAdjustmentsRow,
} from '#repositories/entry-adjustments';
import { isIndexed } from '#repositories/indexed-folders';
import { type FullReads, fullReads } from '#repositories/libraries';
import { type ReadChangesOptions, readChangesSince } from '#services/catch-up/read-changes';
import { recommendCatchUp, type RecommendCatchUpOptions } from '#services/catch-up/recommend';
import type { CatchUpPageResult, CatchUpRecommendation } from '#services/catch-up/types';
import { type Overlay, overlayOf } from '#services/outbox/overlay';
import { overlayTreeListing, overlayTreeText } from '#services/outbox/overlay-tree';
import { entryWithPendingEdits } from '#services/outbox/pending-edits';
import {
  type StoredRatings,
  storedRatingsOf,
  withStoredRatings,
} from '#services/ratings/stored-ratings';
import { filterTreeListing, filterTreeText } from '#services/tree/hidden-summaries';
import { tileOf } from '#services/tree/read-summaries';
import { listFoldersById, listSubfolders, storedTreeListing } from '#services/tree/tree-listing';
import {
  CatalogViews,
  type ViewFileRange,
  viewSources,
  type ViewVersion,
} from '#services/views/catalog-views';
import type { ViewQueue, ViewThread } from '#services/views/view-queue';
import type { CatalogReaderAPI, ReaderEvent } from '#threads/reader-api';
import { createReaderQueue, sameFolderList } from '#threads/reader-queue';
import {
  isPathHidden,
  type PhotoEntry,
  type SerializedTreeListing,
  topLevelHiddenFolders,
  type TrashChoices,
  type ViewFacets,
  type ViewSpec,
} from '@prism/shared';

export { type CatalogReaderAPI, READER_METHODS, type ReaderEvent } from '#threads/reader-api';

const VIEWS_DISABLED = 'Views are disabled on this catalog.';

/**
 * Reads the catalog of the library numbered `library` for the window (or for Prism Host's read
 * endpoints when `thread` is `null` and views are disabled).
 *
 * Its public methods are what its thread answers, so everything else is private.
 */
export class CatalogReader implements CatalogReaderAPI {
  readonly #db: CatalogDatabase;
  readonly #stored: StoredRatings;
  readonly #overlay: Overlay;
  readonly #library: number;
  readonly #emit: (event: ReaderEvent) => void;
  readonly #views: CatalogViews;
  readonly #queue: ViewQueue | null;
  readonly #thread: ViewThread | null;
  #libraryUnread: number | undefined;
  #excludedFolders: string[] = [];
  #excludedSet = new Set<string>();

  constructor(
    connections: CatalogConnections,
    root: string,
    library: number,
    emit: (event: ReaderEvent) => void,
    thread: ViewThread | null,
  ) {
    this.#db = catalogDatabase(connections.index);
    this.#stored = storedRatingsOf(connections, root, library);
    this.#overlay = overlayOf(connections, library);
    this.#library = library;
    this.#emit = emit;
    this.#views = new CatalogViews(viewSources(connections, root, library));
    this.#thread = thread;
    this.#queue = thread
      ? createReaderQueue({
          emit: this.#emit,
          excludedFolders: () => this.#excludedFolders,
          libraryUnread: () => this.#libraryUnread,
          tellOrders: () => this.#tellOrders(),
          thread,
          views: this.#views,
        })
      : null;
  }

  #tellOrders() {
    this.#emit({ kind: 'orders', orders: this.#views.byUse() });
  }

  async setExcludedFolders(folders: string[]): Promise<void> {
    const next = topLevelHiddenFolders(folders);
    if (sameFolderList(next, this.#excludedFolders)) {
      return;
    }
    this.#excludedFolders = next;
    this.#excludedSet = new Set(next);
    this.#views.setExcludedFolders(next);
    await this.#thread?.setExcludedFolders?.(next);
    this.#queue?.changed(false);
  }

  catalogMeta(): CatalogMeta | null {
    return readCatalogMeta(this.#db);
  }

  readChangesSince(options: ReadChangesOptions): CatchUpPageResult {
    return readChangesSince(this.#db, this.#library, options);
  }

  recommendCatchUp(options: RecommendCatchUpOptions): CatchUpRecommendation {
    return recommendCatchUp(this.#db, this.#library, options);
  }

  changed(onlyDetails: boolean, unread: number | undefined): void {
    this.#libraryUnread = unread;
    this.#queue?.changed(onlyDetails);
  }

  close(): void {
    if (!this.#queue) {
      return;
    }
    this.#queue.stop();
    for (const { viewId } of this.#views.byUse()) {
      this.#views.close(viewId);
      this.#queue.forget(viewId);
    }
  }

  closeView(viewId: string): void {
    this.#views.close(viewId);
    this.#queue?.forget(viewId);
    this.#tellOrders();
  }

  #ifVisible<Value>(id: string, read: () => Value): Value | null {
    return isPathHidden(this.#excludedSet, id) ? null : read();
  }

  entryAt(entryId: string): PhotoEntry | null {
    const found = this.#ifVisible(entryId, () => entryAt(this.#db, this.#library, entryId));
    const rated = found && (withStoredRatings(this.#stored, [found])[0] ?? null);
    return entryWithPendingEdits(this.#overlay, entryId, rated);
  }
  entryNumber(entryId: string): number | null {
    return this.#ifVisible(entryId, () => entryNumberOf(this.#db, this.#library, entryId) ?? null);
  }
  entryAdjustmentsAt(entryId: string): EntryAdjustmentsRow | null {
    return this.#ifVisible(entryId, () => entryAdjustmentsAt(this.#db, this.#library, entryId));
  }
  entryAdjustmentsByNumber(entry: number): EntryAdjustmentsRow | null {
    return entryAdjustmentsByNumber(this.#db, entry);
  }

  #visibleListing(
    ids: string[],
    read: (db: CatalogDatabase, library: number, visible: string[]) => SerializedTreeListing,
  ): SerializedTreeListing {
    const visible = ids.filter((id) => !isPathHidden(this.#excludedSet, id));
    const listed = overlayTreeListing(this.#overlay, read(this.#db, this.#library, visible));
    return filterTreeListing(this.#db, this.#library, listed, this.#excludedFolders);
  }

  listSubfolders(parentIds: string[]): SerializedTreeListing {
    return this.#visibleListing(parentIds, listSubfolders);
  }

  listFoldersById(folderIds: string[]): SerializedTreeListing {
    return this.#visibleListing(folderIds, listFoldersById);
  }

  fullReads(): FullReads {
    return fullReads(this.#db, this.#library);
  }
  isIndexed(directoryId: string): boolean {
    return isIndexed(this.#db, this.#library, directoryId);
  }
  storedTreeListing(): string | null {
    const text = storedTreeListing(this.#db, this.#library);
    return text === null ? null : this.filterTreeListingText(overlayTreeText(this.#overlay, text));
  }
  filterTreeListingText(text: string): string {
    return filterTreeText(this.#db, this.#library, text, this.#excludedFolders);
  }

  catalogEntriesAt(ids: string[]): CatalogEntry[] {
    return catalogEntriesAt(this.#db, this.#library, ids);
  }
  numberedEntriesAt(ids: string[]): NumberedCatalogEntry[] {
    return numberedEntriesAt(this.#db, this.#library, ids);
  }
  foldersWithMediaChangedSince(changeNumber: number): string[] {
    return foldersWithMediaChangedSince(this.#db, this.#library, changeNumber);
  }
  numberedEntriesIn(directoryId: string): NumberedCatalogEntry[] {
    return numberedEntriesIn(this.#db, this.#library, directoryId);
  }

  async openView(viewId: string, spec: ViewSpec): Promise<ViewVersion> {
    if (!this.#queue) {
      throw new Error(VIEWS_DISABLED);
    }
    this.#views.open(viewId, spec);
    const version = await this.#queue.want(viewId).catch((error: unknown) => {
      this.closeView(viewId);
      throw error;
    });
    if (!version) {
      throw new Error('The view is closed.');
    }
    return version;
  }

  refreshView(viewId: string): Promise<ViewVersion | null> {
    if (!this.#queue) {
      return Promise.reject(new Error(VIEWS_DISABLED));
    }
    return this.#queue.want(viewId);
  }

  subfolderIds(directoryIds: string[]): string[] {
    return directoryIds
      .filter((id) => !isPathHidden(this.#excludedSet, id))
      .flatMap((id) => subfoldersOf(this.#db, this.#library, id))
      .filter((id) => !isPathHidden(this.#excludedSet, id));
  }

  tile(directoryId: string): StoredSummary | null {
    return this.#ifVisible(directoryId, () =>
      tileOf(this.#db, this.#library, directoryId, this.#excludedFolders),
    );
  }

  #requireThread(): ViewThread {
    if (!this.#thread) {
      throw new Error(VIEWS_DISABLED);
    }
    return this.#thread;
  }

  async viewFacets(viewId: string): Promise<ViewFacets | null> {
    const thread = this.#requireThread();
    const spec = this.#views.specOf(viewId);
    const fields = spec && (await thread.facets(spec));
    const version = this.#views.versionOf(viewId);
    return fields && version ? { fields, unread: version.unread } : null;
  }

  viewIndexOf(viewId: string, version: number, entryId: string): number | null {
    return this.#views.indexOf(viewId, version, entryId);
  }
  viewFiles(viewId: string, start: number, end: number, limit: number): ViewFileRange | null {
    return this.#views.files(viewId, start, end, limit);
  }

  async viewTrashFiles(viewId: string, version: number, choices: TrashChoices) {
    const thread = this.#requireThread();
    const order = this.#views.orderAt(viewId, version);
    return order ? await thread.trashFiles(order.directoryId, order.entries, choices) : null;
  }

  async viewTrashPlan(viewId: string, version: number, choices: TrashChoices) {
    const thread = this.#requireThread();
    const order = this.#views.orderAt(viewId, version);
    return order ? await thread.trashPlan(order.directoryId, order.entries, choices) : null;
  }

  viewRows(viewId: string, version: number, start: number, count: number): PhotoEntry[] | null {
    const rows = this.#views.rows(viewId, version, start, count);
    this.#tellOrders();
    return rows;
  }
}
