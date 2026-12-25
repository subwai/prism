import { countUnread } from '#repositories/entries/details';
import { largestEntryNumber } from '#repositories/entries/entries';
import { excludedEntryNumbers } from '#repositories/entries/hidden-entries';
import { type ScopeOrder, scopeOrder } from '#repositories/entries/scope-orders';
import type { PendingAdd } from '#repositories/outbox/adds';
import type { Scope } from '#repositories/queries/scope';
import type { ViewChanges } from '#services/outbox/overlay';
import { listViewTrashFiles, planViewTrash } from '#services/trash/view-trash';
import {
  applyFilters,
  countUnsupported,
  filterSets,
  passingAdds,
  shownKinds,
} from '#services/views/apply-filters';
import type { ViewSources } from '#services/views/catalog-views';
import { entrySetOf } from '#services/views/entry-set';
import { facetsOf } from '#services/views/facets';
import { overlayOrder } from '#services/views/overlay-order';
import { siteCountOrder } from '#services/views/site-count-orders';
import {
  isInsideFolder,
  isPathHidden,
  isSiteCount,
  type SortOrder,
  topLevelHiddenFolders,
  type TrashChoices,
  type TrashFileList,
  type TrashPlan,
  type ViewFacets,
  type ViewSpec,
} from '@prism/shared';
import { LRUCache } from 'lru-cache';

// A scope is the folders a view or query covers: one folder, or it and every folder inside it.
// Facets are the values a view can be filtered by, such as its cameras, with how many photos have
// each.

// Bounds cached scope orders per generation so switching sorts or scopes while the catalog is
// quiet or offline cannot grow memory indefinitely. On a 2M-entry library one whole-library order
// is ~10 MB (4 bytes/entry + 1 byte/kind), so 64 MiB holds about six whole-library sorts or
// thousands of folder scopes.
const DEFAULT_MAX_ORDER_CACHE_BYTES = 64 * 1024 * 1024;

/** Options for `ViewOrders`. */
export interface ViewOrdersOptions {
  /** Byte cap for each of the raw and overlaid order caches; defaults to 64 MiB. */
  maxOrderCacheBytes?: number;
}

/** A view's order as the catalog was at one of the reader's generations. */
export interface MadeOrder {
  /** In memory every thread shares, so handing it to the reader copies none of it. */
  entries: Int32Array;
  /** The reader's generation it was asked for at, which its writes were all in by. */
  generation: number;
  /** Files of its scope that no view shows, whatever its search and filters. */
  unsupported: number;
}

/** What the thread that makes views' orders answers. */
export interface ViewOrdersAPI {
  make: (spec: ViewSpec, generation: number) => MadeOrder;
  /** How many photos the view's scope holds still lack details. */
  unread: (spec: ViewSpec) => number;
  /** What the view's scope holds of each value to filter by, whatever else filters it. */
  facets: (spec: ViewSpec) => ViewFacets['fields'];
  /** What moving `matches` inside `folderId` to the Trash would move, as `choices` decide. */
  trashPlan: (folderId: string, matches: Int32Array, choices: TrashChoices) => TrashPlan;
  /** Every entry `trashPlan` would move, one by one. */
  trashFiles: (folderId: string, matches: Int32Array, choices: TrashChoices) => TrashFileList;
  /** Updates which folders are excluded from views, facets, unread counts and Trash plans while locked. */
  setExcludedFolders: (folders: string[]) => void;
}

function scopeOf(spec: ViewSpec) {
  return { directoryId: spec.directoryId, recursive: spec.recursive };
}

/** `entries` in memory another thread can read too. */
function copyToSharedMemory(entries: Int32Array) {
  const copy = new Int32Array(new SharedArrayBuffer(entries.byteLength));
  copy.set(entries);
  return copy;
}

/** A scope's order as the outbox leaves it, with the pending adds into its folders. */
interface OverlaidOrder {
  order: ScopeOrder;
  adds: PendingAdd[];
}

/** Byte footprint of `order`'s typed arrays, at least 1 so `LRUCache` accepts empty scopes. */
function orderByteSize(order: ScopeOrder): number {
  return Math.max(1, order.entries.byteLength + order.kinds.byteLength);
}

/**
 * Makes views' orders, counts their photos still to read and their values to filter by, and
 * plans bulk Trash moves on a thread and connection of its own, so the reader answers the window
 * while a view of a million entries is made, a whole library's search suggestions are counted, or
 * a bulk Trash plan scans a large folder tree. Scopes' orders are cached up to a byte cap within
 * each generation and shared; a view filters them to what it shows (see `apply-filters.ts`). The
 * outbox's pending notes and adds are laid over both, read once a generation too, as an outbox
 * write bumps the generation like any other.
 */
export class ViewOrders implements ViewOrdersAPI {
  /** The scopes' orders read at `#generation`, bounded by bytes and cleared on generation change. */
  readonly #orders: LRUCache<string, ScopeOrder>;
  /** The same orders as the outbox leaves them, bounded by bytes and cleared on generation change. */
  readonly #overlaid: LRUCache<string, OverlaidOrder>;
  /** What the outbox changes of the library, read at `#generation`. */
  #changes: ViewChanges | null = null;
  /** Top-level hidden folder IDs currently excluded while locked. */
  #excludedFolders: string[] = [];
  #excludedSet = new Set<string>();
  /** Entry-number bitmap for `#excludedFolders`, built at most once per generation. */
  #excludedBitmap: Uint8Array | null | undefined = undefined;
  #generation = -1;

  constructor(
    private readonly sources: ViewSources,
    options: ViewOrdersOptions = {},
  ) {
    const maxSize = options.maxOrderCacheBytes ?? DEFAULT_MAX_ORDER_CACHE_BYTES;
    this.#orders = new LRUCache<string, ScopeOrder>({
      maxSize,
      sizeCalculation: orderByteSize,
    });
    this.#overlaid = new LRUCache<string, OverlaidOrder>({
      maxSize,
      sizeCalculation: ({ order }) => orderByteSize(order),
    });
  }

  setExcludedFolders(folders: string[]): void {
    this.#excludedFolders = topLevelHiddenFolders(folders);
    this.#excludedSet = new Set(this.#excludedFolders);
    this.#excludedBitmap = undefined;
  }

  make(spec: ViewSpec, generation: number): MadeOrder {
    if (generation !== this.#generation) {
      this.#orders.clear();
      this.#overlaid.clear();
      this.#changes = null;
      this.#excludedBitmap = undefined;
      this.#generation = generation;
    }
    if (isPathHidden(this.#excludedSet, spec.directoryId)) {
      return {
        entries: copyToSharedMemory(new Int32Array(0)),
        generation,
        unsupported: 0,
      };
    }
    const scope = scopeOf(spec);
    const { order, adds } = this.#overlaidOrderOf(scope, spec.sort);
    const changes = this.#changesNow();
    const excluded = this.#excludedBitmapNow();
    const entries = applyFilters(order, {
      adds: passingAdds(spec, adds, this.#excludedSet),
      descending: spec.descending,
      excluded,
      sets: filterSets({ changes, scope, sources: this.sources, spec }),
      shown: shownKinds(spec),
    });
    return {
      entries: copyToSharedMemory(entries),
      generation,
      unsupported: countUnsupported(order, excluded),
    };
  }

  /** Entry bitmap of locked hidden folders, resolved once per generation when non-empty. */
  #excludedBitmapNow(): Uint8Array | null {
    if (this.#excludedFolders.length === 0) {
      return null;
    }
    if (this.#excludedBitmap === undefined) {
      const { db, library } = this.sources;
      const numbers = excludedEntryNumbers(db, library, this.#excludedFolders);
      this.#excludedBitmap =
        numbers.length > 0 ? entrySetOf(numbers, largestEntryNumber(db)) : null;
    }
    return this.#excludedBitmap;
  }

  /** What the outbox changes of the library, read once a generation. */
  #changesNow(): ViewChanges {
    this.#changes ??= this.sources.overlay.viewChanges();
    return this.#changes;
  }

  /** `scope`'s order by `sort` as the outbox leaves it, cached within the generation's byte cap. */
  #overlaidOrderOf(scope: Scope, sort: SortOrder): OverlaidOrder {
    const key = JSON.stringify([scope.directoryId, scope.recursive, sort]);
    let overlaid = this.#overlaid.get(key);
    if (overlaid) {
      // Keep raw order recency aligned with overlaid hits so both caches evict the same keys.
      this.#orders.get(key);
      return overlaid;
    }
    const adds = this.sources.overlay.addsIn(scope);
    const changes = this.#changesNow();
    const order = overlayOrder(this.sources.db, this.#orderOf(scope, sort), {
      adds,
      changes,
      scope,
      sort,
    });
    overlaid = { adds, order };
    this.#overlaid.set(key, overlaid);
    return overlaid;
  }

  /** `scope`'s order by `sort` as the catalog has it, cached within the generation's byte cap. */
  #orderOf(scope: Scope, sort: SortOrder): ScopeOrder {
    const { db, library } = this.sources;
    const key = JSON.stringify([scope.directoryId, scope.recursive, sort]);
    let order = this.#orders.get(key);
    if (!order) {
      order = isSiteCount(sort)
        ? siteCountOrder(db, { count: sort, library, scope }, this.#orderOf(scope, 'name'))
        : scopeOrder(db, library, scope, sort);
      this.#orders.set(key, order);
    }
    return order;
  }

  unread(spec: ViewSpec): number {
    const { db, library } = this.sources;
    const scope = scopeOf(spec);
    if (isPathHidden(this.#excludedSet, scope.directoryId)) {
      return 0;
    }
    let total = countUnread(db, library, scope);
    if (scope.recursive && this.#excludedFolders.length > 0) {
      for (const directoryId of this.#excludedFolders) {
        if (isInsideFolder(directoryId, scope.directoryId)) {
          total -= countUnread(db, library, { directoryId, recursive: true });
        }
      }
    }
    return Math.max(0, total);
  }

  facets(spec: ViewSpec): ViewFacets['fields'] {
    const { db, library, stored } = this.sources;
    return facetsOf(db, library, scopeOf(spec), stored, this.#excludedFolders);
  }

  trashPlan(folderId: string, matches: Int32Array, choices: TrashChoices): TrashPlan {
    return planViewTrash(this.sources, folderId, matches, choices, this.#excludedFolders);
  }

  trashFiles(folderId: string, matches: Int32Array, choices: TrashChoices): TrashFileList {
    return listViewTrashFiles(this.sources, folderId, matches, choices, this.#excludedFolders);
  }
}
