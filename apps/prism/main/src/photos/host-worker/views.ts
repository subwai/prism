import type { HostCatalogStore } from '#photos/host-worker/catalog-store';
import {
  requireString,
  requireTrashChoices,
  requireViewRange,
  requireViewSpec,
} from '#photos/validate';
import type { Catalog, ViewVersion } from '@prism/catalog';
import {
  isTrashPlanView,
  Listeners,
  type PhotoEntry,
  type ReadError,
  type TrashChoices,
  type TrashFileList,
  type TrashPlan,
  type ViewFacets,
  type ViewSpec,
  type ViewState,
} from '@prism/shared';
import { randomUUID } from 'node:crypto';

// Views the window may keep open at once, matching `LibraryViews`.
const MAX_VIEWS = 16;
// Number of recent external versions retained per view, matching `CatalogViews`.
const KEPT_VERSIONS = 2;

interface CatalogVersionRef {
  catalogVersion: number;
  generation: number;
}

interface OpenHostView {
  spec: ViewSpec;
  version: ViewVersion;
  externalVersion: number;
  /** Maps external monotonic version numbers to the catalog generation and version that built them. */
  versions: Map<number, CatalogVersionRef>;
  viewId: string;
}

function viewStateOf(view: OpenHostView): ViewState {
  return {
    count: view.version.count,
    error: null,
    errorCount: 0,
    loading: false,
    unread: view.version.unread,
    unsupported: view.version.unsupported,
    version: view.externalVersion,
    viewId: view.viewId,
  };
}

/**
 * Manages the views a window has open over a per-host standalone catalog.
 *
 * Unlike `LibraryViews`, there is no local disk indexer: rows come from the synced host catalog.
 * Because snapshot restores and copy-on-write catch-up swaps open a fresh `Catalog` whose internal
 * version numbers restart at 1, `HostViews` assigns strictly monotonic external version numbers so
 * the renderer's `GalleryView` always sees a higher version and reloads smoothly without flicker.
 */
export class HostViews {
  readonly #catalogStore: HostCatalogStore;
  readonly #views = new Map<string, OpenHostView>();
  readonly #listeners = new Listeners<ViewState>();
  readonly #unsubscribeView: () => void;
  #nextExternalVersion = 0;

  constructor(catalogStore: HostCatalogStore) {
    this.#catalogStore = catalogStore;
    this.#unsubscribeView = catalogStore.onViewEvent(({ event: { view }, generation }) => {
      const open = this.#views.get(view.viewId);
      if (!open) {
        return;
      }
      const currentRef = open.versions.get(open.externalVersion);
      if (
        currentRef &&
        currentRef.generation === generation &&
        view.version <= currentRef.catalogVersion
      ) {
        return;
      }
      this.#recordVersion(open, view, generation);
      this.#listeners.tell(viewStateOf(open));
    });
  }

  /** Subscribes to new versions of open views; returns the unsubscribe function. */
  onNewVersion(listener: (state: ViewState) => void): () => void {
    return this.#listeners.add(listener);
  }

  /** Opens a new view of `spec` against the local per-host catalog without waiting on the network. */
  async open(spec: ViewSpec): Promise<ViewState> {
    requireViewSpec(spec);
    for (const viewId of this.#views.keys()) {
      if (this.#views.size < MAX_VIEWS) {
        break;
      }
      await this.close(viewId);
    }
    const viewId = randomUUID();
    const { generation, version } = await this.#catalogStore.withCatalog(async (catalog, gen) => ({
      generation: gen,
      version: await catalog.call('openView', viewId, spec),
    }));
    const open: OpenHostView = {
      externalVersion: 0,
      spec,
      version,
      versions: new Map(),
      viewId,
    };
    this.#recordVersion(open, version, generation);
    this.#views.set(viewId, open);
    return viewStateOf(open);
  }

  /** Reads `count` rows from `viewId` at `externalVersion`, or `null` if that version is gone. */
  async rows(
    viewId: string,
    externalVersion: number,
    start: number,
    count: number,
  ): Promise<PhotoEntry[] | null> {
    requireViewRange(externalVersion, start, count);
    return await this.#readAtVersion(viewId, externalVersion, (catalog, version) =>
      catalog.call('viewRows', viewId, version, start, count),
    );
  }

  /** Returns the index of `entryId` in `viewId` at `externalVersion`, or `null` if stale. */
  async indexOf(viewId: string, externalVersion: number, entryId: string): Promise<number | null> {
    requireString(entryId);
    return await this.#readAtVersion(viewId, externalVersion, (catalog, version) =>
      catalog.call('viewIndexOf', viewId, version, entryId),
    );
  }

  /**
   * What moving the entries `viewId` shows at `externalVersion` to the Trash would move, or
   * `null` if that version is gone. Only a view of everything inside a folder has one.
   */
  trashPlan(
    viewId: string,
    externalVersion: number,
    choices: TrashChoices,
  ): Promise<TrashPlan | null> {
    this.#requireTrashPlanView(viewId, choices);
    return this.#readAtVersion(viewId, externalVersion, (catalog, version) =>
      catalog.call('viewTrashPlan', viewId, version, choices),
    );
  }

  /** Every entry `trashPlan` with the same arguments would move, one by one. */
  trashFiles(
    viewId: string,
    externalVersion: number,
    choices: TrashChoices,
  ): Promise<TrashFileList | null> {
    this.#requireTrashPlanView(viewId, choices);
    return this.#readAtVersion(viewId, externalVersion, (catalog, version) =>
      catalog.call('viewTrashFiles', viewId, version, choices),
    );
  }

  #requireTrashPlanView(viewId: string, choices: TrashChoices): void {
    requireTrashChoices(choices);
    if (!isTrashPlanView(this.#requireOpen(viewId).spec)) {
      throw new Error('Only a view of everything inside a folder can be moved to the Trash.');
    }
  }

  /**
   * Reads `viewId` at `externalVersion` with `read`, given the catalog's own version number for
   * it; `null` if that version is gone, as after a catalog swap.
   */
  async #readAtVersion<Result>(
    viewId: string,
    externalVersion: number,
    read: (catalog: Catalog, version: number) => Promise<Result>,
  ): Promise<Result | null> {
    requireViewRange(externalVersion, 0, 0);
    const ref = this.#requireOpen(viewId).versions.get(externalVersion);
    if (!ref) {
      return null;
    }
    return await this.#catalogStore.withCatalog((catalog, generation) =>
      generation === ref.generation ? read(catalog, ref.catalogVersion) : Promise.resolve(null),
    );
  }

  /** Returns filter facets for `viewId` from the local catalog. */
  async facets(viewId: string): Promise<ViewFacets> {
    this.#requireOpen(viewId);
    const facets = await this.#catalogStore.withCatalog((catalog) =>
      catalog.call('viewFacets', viewId),
    );
    if (!facets) {
      throw new Error('The view is closed.');
    }
    return facets;
  }

  /** Returns the `ViewSpec` of an open view. */
  specOf(viewId: string): ViewSpec {
    return this.#requireOpen(viewId).spec;
  }

  /** Host catalogs index on the host disk, so local views report no local disk read errors. */
  errors(viewId: string): ReadError[] {
    this.#requireOpen(viewId);
    return [];
  }

  /** Closes `viewId` locally and in the active catalog. */
  async close(viewId: string): Promise<void> {
    requireString(viewId);
    if (!this.#views.delete(viewId)) {
      return;
    }
    await this.#catalogStore.withCatalog((catalog) => catalog.call('closeView', viewId));
  }

  /**
   * Re-opens every currently open view after the underlying catalog file was swapped (snapshot
   * restore or catch-up), returning their fresh `ViewState`s with higher external version numbers.
   */
  async reloadAfterCatalogSwap(): Promise<ViewState[]> {
    const openViews = [...this.#views.values()];
    if (openViews.length === 0) {
      return [];
    }
    const states: ViewState[] = [];
    for (const view of openViews) {
      if (this.#views.get(view.viewId) !== view) {
        continue;
      }
      const reopened = await this.#catalogStore.withCatalog(async (catalog, generation) => ({
        generation,
        version: await catalog.call('openView', view.viewId, view.spec),
      }));
      if (this.#views.get(view.viewId) !== view) {
        await this.#catalogStore
          .withCatalog((catalog) => catalog.call('closeView', view.viewId))
          .catch(() => null);
        continue;
      }
      this.#recordVersion(view, reopened.version, reopened.generation);
      states.push(viewStateOf(view));
    }
    return states;
  }

  /** Unsubscribes from catalog events and forgets all tracked views. */
  closeAll(): void {
    this.#unsubscribeView();
    this.#views.clear();
  }

  #requireOpen(viewId: unknown): OpenHostView {
    requireString(viewId);
    const view = this.#views.get(viewId);
    if (!view) {
      throw new Error('The view is closed.');
    }
    return view;
  }

  #recordVersion(view: OpenHostView, version: ViewVersion, generation: number): void {
    this.#nextExternalVersion += 1;
    const externalVersion = this.#nextExternalVersion;
    view.version = version;
    view.externalVersion = externalVersion;
    view.versions.set(externalVersion, { catalogVersion: version.version, generation });
    while (view.versions.size > KEPT_VERSIONS) {
      const oldest = view.versions.keys().next().value;
      if (oldest === undefined) {
        break;
      }
      view.versions.delete(oldest);
    }
  }
}
